import type { Pool } from "pg";

import { runAsServer } from "../../../infrastructure/supabase/request-context";

/**
 * What stands between an offer and a customer. News about their own order
 * does not pass here; anything meant to sell does, whoever sends it. Two
 * things stop it: the number asked for no more, or it had enough lately.
 */

export const MARKETING_KEY = "messages.marketing";
export interface MarketingLimits {
  /** Offers and cart reminders one number may get in 24 hours, and in 7 days. */
  perDay: number;
  perWeek: number;
}
export const DEFAULT_MARKETING: MarketingLimits = { perDay: 1, perWeek: 3 };

export function resolveMarketing(stored: unknown): MarketingLimits {
  const s = (stored ?? {}) as Partial<MarketingLimits>;
  const whole = (v: unknown, max: number, fallback: number) => (Number.isInteger(v) && (v as number) >= 1 && (v as number) <= max ? (v as number) : fallback);
  return { perDay: whole(s.perDay, 5, DEFAULT_MARKETING.perDay), perWeek: whole(s.perWeek, 14, DEFAULT_MARKETING.perWeek) };
}

export type MarketingRefusal = "opted_out" | "marketing_limit";

/** One spelling for a number: +201012345678. */
const spelled = (phone: string) => `+${phone.replace(/\D/g, "")}`;

export class MarketingGate {
  constructor(private readonly pool: Pool) {}

  /** Takes a place for one offer, or says why not. In one transaction per number, so two senders can't both take the last place. */
  async take(tenantId: string, phone: string, source: string): Promise<{ id: string } | { refused: MarketingRefusal }> {
    const number = spelled(phone);
    return runAsServer(async () => {
      const c = await this.pool.connect();
      try {
        await c.query("begin");
        await c.query("select pg_advisory_xact_lock(hashtextextended($1, 11))", [`${tenantId}:${number}`]);
        const now = (await c.query<{ refused: boolean; day: number; week: number; limits: unknown }>(
          `select marketing_refused($1, $2) as refused,
                  count(m.id) filter (where m.sent_at > now() - interval '24 hours')::int as day, count(m.id)::int as week,
                  (select value from tenant_settings where organization_id = $1 and key = $3) as limits
             from (select 1) one left join marketing_sends m on m.organization_id = $1 and m.phone = $2 and m.sent_at > now() - interval '7 days'`,
          [tenantId, number, MARKETING_KEY])).rows[0]!;
        const limits = resolveMarketing(now.limits);
        const refused = now.refused ? "opted_out" as const : now.day >= limits.perDay || now.week >= limits.perWeek ? "marketing_limit" as const : null;
        const id = refused ? null : (await c.query<{ id: string }>(
          "insert into marketing_sends (organization_id, phone, source) values ($1, $2, $3) returning id", [tenantId, number, source])).rows[0]!.id;
        await c.query("commit");
        return refused ? { refused } : { id: id! };
      } catch (error) {
        await c.query("rollback").catch(() => undefined);
        throw error;
      } finally {
        c.release();
      }
    });
  }

  /** It clearly did not go out. */
  async giveBack(id: string): Promise<void> {
    await runAsServer(() => this.pool.query("delete from marketing_sends where id = $1", [id]));
  }

  /** The customer asked for no more offers. True the first time this message says so. */
  async optOut(tenantId: string, phone: string, source: string, messageId: string | null): Promise<boolean> {
    const r = await runAsServer(() => this.pool.query(
      "insert into marketing_opt_outs (organization_id, phone, source, message_id) values ($1, $2, $3, $4) on conflict do nothing",
      [tenantId, spelled(phone), source, messageId?.slice(0, 300) ?? null]));
    return r.rowCount === 1;
  }
}
