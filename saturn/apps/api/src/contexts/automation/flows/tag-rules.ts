import { flowField, MAX_TAG_RULES, ruleProblem, rulesHold, type FlowRule } from "@saturn/contracts";
import type { Pool, PoolClient, QueryResultRow } from "pg";

import { runAsServer } from "../../../infrastructure/supabase/request-context";
import { withOrg } from "../../../infrastructure/supabase/with-org";
import { FlowError, UUID, uuidOr404 } from "./errors";
import { ordersNow } from "./facts";

/**
 * Tags that rules put on orders. A rule takes off only a tag that a rule put
 * on; what a person or a flow tagged stays. Rules look at orders that changed
 * since they were switched on, never at the whole past.
 */
export interface TagRule {
  id: string;
  name: string;
  tagId: string;
  tag: string;
  match: "all" | "any";
  rules: FlowRule[];
  priority: number;
  enabled: boolean;
}
export interface TagRuleSettings {
  /** One: only the matching rule with the highest priority puts its tag. */
  mode: "one" | "many";
  /** Take a rule's tag off when the order no longer matches. */
  removeUnmatched: boolean;
}
export const TAG_RULES_KEY = "automation.tag_rules";
const PER_PASS = 500;
const PAGES_A_PASS = 20;
const LOOK_AT = 200;

/** Which tags rules want on an order. Pure. */
export function tagsWanted(rules: readonly Pick<TagRule, "tagId" | "match" | "rules" | "priority">[], mode: TagRuleSettings["mode"], facts: Parameters<typeof rulesHold>[2]): string[] {
  const matching = rules.filter((r) => rulesHold(r.match, r.rules, facts));
  if (mode === "many") return [...new Set(matching.map((r) => r.tagId))];
  const [first] = [...matching].sort((a, b) => b.priority - a.priority);
  return first ? [first.tagId] : [];
}

const SQL = "select r.id, r.name, r.tag_id, t.name as tag, r.match, r.rules, r.priority, r.enabled from tag_rules r join tags t on t.id = r.tag_id where r.organization_id = $1";
const toRule = (r: QueryResultRow): TagRule => ({ id: r.id, name: r.name, tagId: r.tag_id, tag: r.tag, match: r.match, rules: r.rules, priority: r.priority, enabled: r.enabled });

export class TagRuleService {
  constructor(private readonly deps: { pool: Pool; settings: { get<T>(tenantId: string, key: string, fallback: T): Promise<T>; set<T>(tenantId: string, key: string, value: T): Promise<T> } }) {}

  async settings(tenantId: string): Promise<TagRuleSettings> {
    const s = await this.deps.settings.get<Partial<TagRuleSettings>>(tenantId, TAG_RULES_KEY, {});
    return { mode: s.mode === "one" ? "one" : "many", removeUnmatched: s.removeUnmatched !== false };
  }

  async saveSettings(tenantId: string, body: unknown): Promise<TagRuleSettings> {
    const b = (body ?? {}) as Partial<TagRuleSettings>;
    return this.deps.settings.set(tenantId, TAG_RULES_KEY, { mode: b.mode === "one" ? "one" as const : "many" as const, removeUnmatched: b.removeUnmatched !== false });
  }

  async list(tenantId: string): Promise<TagRule[]> {
    return withOrg(this.deps.pool, tenantId, async (c) => (await c.query(`${SQL} order by r.priority desc, lower(r.name)`, [tenantId])).rows.map(toRule));
  }

  async save(tenantId: string, userId: string | null, id: string | null, body: unknown): Promise<{ before: TagRule | null; rule: TagRule }> {
    const input = readRule(body);
    return withOrg(this.deps.pool, tenantId, async (c) => {
      const before = id ? await this.one(c, tenantId, id) : null;
      const tag = await c.query("select 1 from tags where organization_id = $1 and id = $2 and archived_at is null", [tenantId, input.tagId]);
      if (!tag.rowCount) throw new FlowError("Choose a tag.", 422, "tag-rule-tag");
      const values = [tenantId, input.name, input.tagId, input.match, JSON.stringify(input.rules), input.priority, input.enabled];
      const saved = id
        ? await c.query<{ id: string }>("update tag_rules set name = $2, tag_id = $3, match = $4, rules = $5::jsonb, priority = $6, enabled = $7, updated_at = now() where organization_id = $1 and id = $8 returning id", [...values, id])
        : await c.query<{ id: string }>("insert into tag_rules (organization_id, name, tag_id, match, rules, priority, enabled, created_by) values ($1, $2, $3, $4, $5::jsonb, $6, $7, $8) returning id", [...values, userId]);
      return { before, rule: await this.one(c, tenantId, saved.rows[0]!.id) };
    });
  }

  async remove(tenantId: string, id: string): Promise<TagRule> {
    return withOrg(this.deps.pool, tenantId, async (c) => {
      const rule = await this.one(c, tenantId, id);
      await c.query("delete from tag_rules where organization_id = $1 and id = $2", [tenantId, id]);
      return rule;
    });
  }

  /** How many of the newest orders a rule would tag. Changes nothing. */
  async tryOut(tenantId: string, body: unknown): Promise<{ looked: number; matching: number; orders: string[] }> {
    const { match, rules } = readRule({ name: "x", tagId: "00000000-0000-4000-8000-000000000000", ...((body ?? {}) as object) });
    return withOrg(this.deps.pool, tenantId, async (c) => {
      const ids = (await c.query<{ id: string }>(`select id from orders where organization_id = $1 order by created_at desc, id desc limit ${LOOK_AT}`, [tenantId])).rows.map((r) => r.id);
      const now = await ordersNow(c, tenantId, ids);
      const hits = ids.flatMap((id) => { const o = now.get(id); return o && rulesHold(match, rules, o.facts) ? [o.orderNumber] : []; });
      return { looked: ids.length, matching: hits.length, orders: hits.slice(0, 10) };
    });
  }

  async runAll(onError?: (tenantId: string, error: unknown) => void): Promise<number> {
    const orgs = await runAsServer(async () => (await this.deps.pool.query<{ id: string }>(
      "select organization_id as id from tag_rules where enabled union select organization_id from tag_rule_state")).rows);
    let changed = 0;
    for (const { id } of orgs) {
      try { changed += await this.runFor(id); } catch (error) { onError?.(id, error); }
    }
    return changed;
  }

  /** Looks at the orders that changed since the last time. Returns how many tags it put on or took off. */
  async runFor(tenantId: string): Promise<number> {
    let count = 0;
    for (let page = 0; page < PAGES_A_PASS; page++) {
      const r = await this.page(tenantId);
      count += r.count;
      if (r.last) break;
    }
    return count;
  }

  /** One page of changed orders, oldest change first. Where it stopped is kept, however many changed at once. */
  private async page(tenantId: string): Promise<{ count: number; last: boolean }> {
    return runAsServer(async () => {
      const { mode, removeUnmatched } = await this.settings(tenantId);
      return withOrg(this.deps.pool, tenantId, async (c) => {
        const rules = (await c.query(`${SQL} and r.enabled and t.archived_at is null`, [tenantId])).rows.map(toRule);
        if (rules.length === 0) {
          // Switched on again later, they start from then.
          await c.query("delete from tag_rule_state where organization_id = $1", [tenantId]);
          return { count: 0, last: true };
        }
        await c.query("insert into tag_rule_state (organization_id) values ($1) on conflict do nothing", [tenantId]);
        const state = (await c.query<{ from: string; at: string | null; id: string | null }>(
          "select checked_to::text as from, cursor_at::text as at, cursor_id as id from tag_rule_state where organization_id = $1 for update", [tenantId])).rows[0]!;
        // A minute back: a change that was being saved while we last looked.
        const changed = (await c.query<{ id: string; at: string }>(
          `select id, max(at)::text as at from (
             select id, greatest(created_at, updated_at) as at from orders where organization_id = $1 and updated_at > $2::timestamptz - interval '1 minute'
             union all select order_id, recorded_at from order_events where organization_id = $1 and recorded_at > $2::timestamptz - interval '1 minute'
             union all select order_id, updated_at from shipments where organization_id = $1 and updated_at > $2::timestamptz - interval '1 minute') x
            group by id having $3::timestamptz is null or (max(at), id) > ($3::timestamptz, $4::uuid) order by max(at), id limit ${PER_PASS}`, [tenantId, state.from, state.at, state.id])).rows;
        const now = await ordersNow(c, tenantId, changed.map((o) => o.id));
        const managed = [...new Set(rules.map((r) => r.tagId))];
        let count = 0;
        for (const [id, order] of now) {
          const wanted = tagsWanted(rules, mode, order.facts);
          count += (await c.query(
            "insert into order_tags (order_id, tag_id, organization_id, source) select $2, t, $1, 'rule' from unnest($3::uuid[]) t on conflict do nothing", [tenantId, id, wanted])).rowCount ?? 0;
          if (removeUnmatched || mode === "one") {
            count += (await c.query(
              "delete from order_tags where organization_id = $1 and order_id = $2 and source = 'rule' and tag_id = any($3::uuid[]) and not tag_id = any($4::uuid[])", [tenantId, id, managed, wanted])).rowCount ?? 0;
          }
        }
        const end = changed.at(-1);
        const last = changed.length < PER_PASS || !end;
        // Only a pass that saw everything moves the mark; until then the next page follows this one.
        await c.query(`update tag_rule_state set checked_to = case when $2 then coalesce($3::timestamptz, now()) else checked_to end,
                              cursor_at = case when $2 then null else $3::timestamptz end, cursor_id = case when $2 then null else $4::uuid end where organization_id = $1`,
          [tenantId, last, last && state.at === null ? null : end?.at ?? state.at, end?.id ?? null]);
        return { count, last };
      });
    });
  }

  private async one(c: PoolClient, tenantId: string, id: string): Promise<TagRule> {
    const row = (await c.query(`${SQL} and r.id = $2`, [tenantId, uuidOr404(id, "Rule")])).rows[0];
    if (!row) throw new FlowError("Rule not found.", 404, "flow-missing");
    return toRule(row);
  }
}

function readRule(body: unknown): Omit<TagRule, "id" | "tag"> {
  const b = (body ?? {}) as Record<string, unknown>;
  const name = typeof b.name === "string" ? b.name.trim().slice(0, 80) : "";
  if (!name) throw new FlowError("Give the rule a name.", 422, "tag-rule-name");
  if (typeof b.tagId !== "string" || !UUID.test(b.tagId)) throw new FlowError("Choose a tag.", 422, "tag-rule-tag");
  const rules = (Array.isArray(b.rules) ? b.rules : []).map((r: Record<string, unknown>) => ({ field: String(r?.field ?? ""), op: String(r?.op ?? ""), value: String(r?.value ?? "").slice(0, 500) }));
  if (rules.length < 1 || rules.length > MAX_TAG_RULES || rules.some((r) => ruleProblem(r) !== null || flowField(r.field)?.flowsOnly)) throw new FlowError(`Give 1 to ${MAX_TAG_RULES} complete conditions.`, 422, "tag-rule-rules");
  const priority = Number.isInteger(b.priority) ? Math.min(100, Math.max(0, b.priority as number)) : 0;
  return { name, tagId: b.tagId, match: b.match === "any" ? "any" : "all", rules, priority, enabled: b.enabled === true };
}
