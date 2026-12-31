import type { Pool } from "pg";

import { runAsServer } from "../../../infrastructure/supabase/request-context";
import { withOrg } from "../../../infrastructure/supabase/with-org";

/**
 * What a sync could not bring over, record by record. Every step that reads a
 * whole list passes its records through one of these: failures are written,
 * a record that went through closes its own old failure, and nothing is
 * written for the thousands that were fine.
 */
export type ItemEntity = "customer" | "cost" | "stock" | "product";
export type ItemProblemKind = "temporary" | "data" | "unclear";

/** Closed problems are kept this long, like processed webhooks. */
const KEEP_CLOSED_DAYS = 30;
/** A whole list failing for one reason says it in the step's own error; this many are named one by one. */
const MOST_PER_RUN = 500;

/** Whether trying again can help. `wrote`: the failed call was asking the provider to change something. Pure. */
export function itemProblem(error: unknown, wrote = false): { kind: ItemProblemKind; error: string } {
  const e = error as { name?: string; message?: string; code?: unknown; constraint?: string; cause?: { code?: unknown } } | null;
  const code = typeof e?.code === "string" ? e.code : "";
  // Postgres: classes 22 and 23 are about the record itself. Its text can name a phone or an email, so only the rule is kept.
  if (/^2[23][0-9A-Z]{3}$/.test(code)) return { kind: "data", error: `Refused by the database${e?.constraint ? ` (${e.constraint})` : ` (${code})`}.` };
  const text = (e?.message ?? String(error)).slice(0, 300) || "Unknown error.";
  // The connection was never made: nothing can have arrived.
  if (["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT"].includes(String(e?.cause?.code ?? code))) return { kind: "temporary", error: text };
  const silent = e?.name === "TimeoutError" || e?.name === "AbortError" || e?.message === "fetch failed" || /HTTP 5\d\d/.test(text)
    || ["ECONNRESET", "UND_ERR_SOCKET", "UND_ERR_HEADERS_TIMEOUT"].includes(String(e?.cause?.code ?? code));
  if (silent) return { kind: wrote ? "unclear" : "temporary", error: text };
  if (/^(40|53|55|57|08)/.test(code) || /HTTP 429|throttl/i.test(text)) return { kind: "temporary", error: text };
  return { kind: "data", error: text };
}

export class ItemProblems {
  private readonly failures = new Map<string, { internalId: string | null; kind: ItemProblemKind; error: string }>();
  private readonly fine = new Set<string>();
  private open: Set<string> | null = null;

  constructor(
    private readonly pool: Pool,
    private readonly tenantId: string,
    private readonly what: { provider: "shopify" | "bosta"; entity: ItemEntity; operation: "pull" | "push" },
  ) {}

  /** The open ones, read once at the start; so a record that is fine costs one lookup. Never in the way of the sync. */
  async begin(): Promise<this> {
    try {
      const r = await runAsServer(() => withOrg(this.pool, this.tenantId, (client) => client.query<{ external_id: string }>(
        `select external_id from sync_item_problems
          where organization_id = $1 and provider = $2 and entity = $3 and operation = $4 and closed_at is null`,
        [this.tenantId, this.what.provider, this.what.entity, this.what.operation])));
      this.open = new Set(r.rows.map((x) => x.external_id));
    } catch { this.open = null; }
    return this;
  }

  failed(externalId: string, error: unknown, options: { internalId?: string | null; wrote?: boolean } = {}): void {
    this.fine.delete(externalId);
    if (this.failures.size < MOST_PER_RUN || this.failures.has(externalId)) {
      this.failures.set(externalId, { internalId: options.internalId ?? null, ...itemProblem(error, options.wrote) });
    }
  }

  ok(externalId: string): void {
    if (this.open?.has(externalId) && !this.failures.has(externalId)) this.fine.add(externalId);
  }

  /**
   * Writes it down. `whole`: the provider's list was read to its end, so an
   * open problem about a record that did not appear is about one that is gone.
   */
  async save(options: { whole: boolean; seen?: ReadonlySet<string> }): Promise<void> {
    const gone = options.whole && options.seen && this.open ? [...this.open].filter((id) => !options.seen!.has(id) && !this.failures.has(id)) : [];
    if (this.failures.size + this.fine.size + gone.length === 0) return;
    const key = [this.tenantId, this.what.provider, this.what.entity, this.what.operation];
    const rows = [...this.failures];
    await runAsServer(() => withOrg(this.pool, this.tenantId, async (client) => {
      if (rows.length > 0) {
        await client.query(
          `insert into sync_item_problems as p (organization_id, provider, entity, operation, external_id, internal_id, kind, error)
           select $1, $2, $3, $4, t.id, t.internal_id, t.kind, t.error
             from unnest($5::text[], $6::uuid[], $7::text[], $8::text[]) as t(id, internal_id, kind, error)
           on conflict (organization_id, provider, entity, operation, external_id) do update
              set internal_id = coalesce(excluded.internal_id, p.internal_id), kind = excluded.kind, error = excluded.error,
                  last_attempt_at = now(), closed_at = null, closed_as = null,
                  attempts = case when p.closed_at is null then p.attempts + 1 else 1 end,
                  first_failed_at = case when p.closed_at is null then p.first_failed_at else now() end`,
          [...key, rows.map(([id]) => id.slice(0, 300)), rows.map(([, r]) => r.internalId), rows.map(([, r]) => r.kind), rows.map(([, r]) => r.error)]);
      }
      if (this.fine.size + gone.length > 0) {
        await client.query(
          `update sync_item_problems set closed_at = now(), closed_as = case when external_id = any($5) then 'succeeded' else 'gone' end,
                  last_attempt_at = case when external_id = any($5) then now() else last_attempt_at end
            where organization_id = $1 and provider = $2 and entity = $3 and operation = $4 and closed_at is null and external_id = any($5 || $6::text[])`,
          [...key, [...this.fine], gone]);
      }
      // A log that can't be written must not make the sync look failed.
    })).catch(() => undefined);
  }
}

export async function pruneItemProblems(pool: Pool): Promise<number> {
  const r = await runAsServer(() => pool.query("delete from sync_item_problems where closed_at < now() - make_interval(days => $1)", [KEEP_CLOSED_DAYS]));
  return r.rowCount ?? 0;
}
