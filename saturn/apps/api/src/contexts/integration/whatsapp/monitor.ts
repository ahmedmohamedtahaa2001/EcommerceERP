import type { Pool } from "pg";

import { runApart, runAsServer } from "../../../infrastructure/supabase/request-context";
import { withOrg } from "../../../infrastructure/supabase/with-org";
import type { AuditWriter } from "../../platform/audit/types";
import { eachOf, inTime } from "../../../infrastructure/jobs/each-of";
import { failureOf } from "./errors";
import type { ActiveWhatsApp, WhatsAppGateway } from "./gateway";
import type { WhatsAppInbound } from "./inbound";
import { type ConnectionHealth, type LiveState, WHATSAPP_PROVIDERS, type WhatsAppProviderId } from "./types";

/** Nothing can be sent, and it will not pass by itself. */
const NEEDS_A_PERSON: readonly LiveState[] = ["needs_login", "stopped", "blocked", "misconfigured"];
const CAN_SEND: readonly LiveState[] = ["ready", "limited"];
/** One slow gateway must not keep the others waiting. */
export const AT_ONCE = 4;
const LOOK_MS = 90_000;
/** Looked back a little further than needed: a message can be written down late. What is read twice counts once. */
const OVERLAP_MS = 5 * 60_000;
/** Longer ago than this nobody waits for an answer from an automation. */
const LOOK_BACK_MS = 24 * 3_600_000;

export interface LiveView {
  connectionId: string;
  provider: WhatsAppProviderId;
  live: (ConnectionHealth & { checkedAt: Date; since: Date }) | null;
}

/**
 * Looks at every WhatsApp connection on a timetable, and at once when a
 * webhook says that something changed. It only looks: it starts no session
 * and sends nothing. Afterwards it fetches what came in while webhooks could
 * not reach us, for a provider that gives them up quickly.
 */
export class WhatsAppMonitor {
  constructor(private readonly deps: {
    pool: Pool;
    gateway: WhatsAppGateway;
    inbound: Pick<WhatsAppInbound, "process">;
    audit: AuditWriter;
    clock: { now(): Date };
  }) {}

  async runAll(problem: (tenantId: string, error: unknown) => void = () => undefined, stopping: () => boolean = () => false): Promise<{ looked: number; down: number }> {
    const rows = await runAsServer(async () => (await this.deps.pool.query<{ organization_id: string; provider: WhatsAppProviderId }>(
      "select distinct organization_id, provider from provider_connections where active and provider = any($1)", [WHATSAPP_PROVIDERS])).rows);
    let down = 0;
    await eachOf(rows, AT_ONCE, async (row) => {
      if (stopping()) return;
      try {
        const now = await inTime(this.check(row.organization_id, row.provider), LOOK_MS);
        if (now && now.state !== "ready" && now.state !== "limited") down++;
      } catch (error) {
        problem(row.organization_id, error);
      }
    });
    return { looked: rows.length, down };
  }

  /** In a moment, once, however many webhooks ask for it. */
  soon(tenantId: string, provider: WhatsAppProviderId, failed: (error: unknown) => void = () => undefined): void {
    const key = `${tenantId} ${provider}`;
    if (this.waiting.has(key)) return;
    this.waiting.add(key);
    // Not part of the webhook that asked.
    setTimeout(() => {
      this.waiting.delete(key);
      void runApart(() => this.check(tenantId, provider)).catch(failed);
    }, 3_000).unref();
  }
  private readonly waiting = new Set<string>();

  /** Null: this provider is not connected. */
  async check(tenantId: string, provider: WhatsAppProviderId): Promise<ConnectionHealth | null> {
    return runAsServer(async () => {
      const now = await this.deps.gateway.account(tenantId, provider);
      if (!now) return null;
      const health = await now.adapter.health(now.account);
      await this.keep(tenantId, now, health);
      if (health.state === "ready" || health.state === "limited") await this.catchUp(tenantId, now);
      return health;
    });
  }

  private async keep(tenantId: string, { adapter, account }: ActiveWhatsApp, h: ConnectionHealth): Promise<void> {
    const at = this.deps.clock.now();
    const down = NEEDS_A_PERSON.includes(h.state);
    const good = CAN_SEND.includes(h.state);
    const before = (await this.deps.pool.query<{ live_state: LiveState | null }>(
      `update provider_connections c set live_state = $3, live_problems = $4, live_detail = $5, live_identity = coalesce($6, c.live_identity), live_facts = $7, live_checked_at = $8,
              live_since = case when c.live_state is null or (c.live_state = any($11)) <> $10 then $8 else c.live_since end,
              -- A look sees no paused template. What sending wrote down ends when the connection comes back, or a message went out since.
              status = case when $9 then 'failed' when w.well then 'ok' else c.status end,
              last_error = case when $9 then coalesce($5, $3) when w.well then null else c.last_error end
         from provider_connections b cross join lateral (select $10 and (b.live_state is null or b.live_state <> all($11) or b.last_error is null or exists (
                select 1 from message_deliveries d where d.organization_id = b.organization_id and d.provider = b.provider and d.status <> 'failed' and d.accepted_at > b.last_tested_at)) as well) w
        where c.organization_id = $1 and c.id = $2 and b.id = c.id returning b.live_state`,
      [tenantId, account.connectionId, h.state, h.problems.slice(0, 10), h.detail?.slice(0, 300) ?? null, h.identity?.slice(0, 200) ?? null, JSON.stringify(h.facts), at, down, good, CAN_SEND])).rows[0];
    if (before && before.live_state !== h.state) {
      await this.deps.audit.record({
        tenantId, actorType: "system", actorId: null, action: "whatsapp.state_changed", objectType: "provider_connection", objectId: account.connectionId,
        before: { state: before.live_state }, after: { provider: adapter.id, state: h.state, problems: h.problems },
      });
    }
  }

  private async catchUp(tenantId: string, { adapter, account }: ActiveWhatsApp): Promise<void> {
    if (!adapter.catchUp) return;
    const now = this.deps.clock.now();
    const done = (await this.deps.pool.query<{ caught_up_to: Date | null }>("select caught_up_to from provider_connections where organization_id = $1 and id = $2", [tenantId, account.connectionId])).rows[0];
    if (!done) return;
    // The first look begins now: chats from before SATURN are not its business.
    if (done.caught_up_to) {
      const since = new Date(Math.max(done.caught_up_to.getTime() - OVERLAP_MS, now.getTime() - LOOK_BACK_MS));
      let news;
      try {
        news = await adapter.catchUp(account, since, now);
      } catch (error) {
        // Tried again from the same place next time; an account problem shows in the state.
        if (failureOf(error) === "account") return;
        throw error;
      }
      // Going on from the same place would bring the same ones again. So it is said out loud: they are in WhatsApp itself.
      if (news.cutShort) {
        await this.deps.audit.record({
          tenantId, actorType: "system", actorId: null, action: "whatsapp.messages_missed", objectType: "provider_connection", objectId: account.connectionId,
          before: null, after: { provider: adapter.id, since: since.toISOString(), read: news.messages.length },
        });
      }
      // Something could not be read: next time from the same place, not from now.
      if ((await this.deps.inbound.process({ tenantId, connectionId: account.connectionId, provider: adapter.id, numbered: !adapter.capabilities.choices }, { ...news, lookAgain: false, accountProblem: null })).again) return;
    }
    await this.deps.pool.query("update provider_connections set caught_up_to = $3 where organization_id = $1 and id = $2", [tenantId, account.connectionId, now]);
  }

  /** The connection in use of each provider, newest first as the vault picks it. */
  async view(tenantId: string): Promise<LiveView[]> {
    const rows = await withOrg(this.deps.pool, tenantId, async (c) => (await c.query(
      `select distinct on (provider) id, provider, live_state, live_problems, live_detail, live_identity, live_facts, live_checked_at, live_since
         from provider_connections where organization_id = $1 and active and provider = any($2) order by provider, updated_at desc`, [tenantId, WHATSAPP_PROVIDERS])).rows);
    return rows.map((r) => ({
      connectionId: r.id, provider: r.provider,
      live: r.live_state ? { state: r.live_state, problems: r.live_problems, detail: r.live_detail, identity: r.live_identity, facts: r.live_facts, checkedAt: r.live_checked_at, since: r.live_since } : null,
    }));
  }
}
