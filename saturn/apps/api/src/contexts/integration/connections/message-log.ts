import type { Pool, PoolClient } from "pg";

import { runAsServer } from "../../../infrastructure/supabase/request-context";

import type { Reader } from "./threads";

/**
 * What providers say about messages they took. "accepted" is written when the
 * provider answers with a message id; the rest comes only from its signed
 * webhook. Twilio is not asked for reports yet, so an SMS stays "accepted".
 */
export type DeliveryStatus = "accepted" | "sent" | "failed" | "delivered" | "read";

export interface DeliveryUpdate {
  messageId: string;
  status: Exclude<DeliveryStatus, "accepted">;
  errorCode: string | null;
  errorDetail: string | null;
}

/** Reports can arrive in any order: a later stage is never replaced by an earlier one. */
const RANK = "array_position(array['accepted', 'sent', 'failed', 'delivered', 'read'], %)";
const rank = (column: string) => RANK.replace("%", column);

export class MessageLog {
  constructor(private readonly pool: Pool) {}

  async accepted(tenantId: string, channel: "whatsapp" | "sms", messageId: string, provider: string | null = null): Promise<void> {
    await runAsServer(() => this.pool.query(
      // A report that overtook this row did not know who sent it.
      `insert into message_deliveries as d (organization_id, channel, provider_message_id, provider) values ($1, $2, $3, $4)
       on conflict (organization_id, channel, provider_message_id) do update set provider = excluded.provider where d.provider is null`,
      [tenantId, channel, messageId, provider]));
  }

  /**
   * A customer's message, taken for reading once. Or: it was read before, or is being read now.
   * Meta may deliver one message twice, and "2" read again later could answer
   * another question. A copy is read only when the first reading was cut off.
   */
  async take(tenantId: string, messageId: string): Promise<"read it" | "read before" | "being read"> {
    const mine = await runAsServer(() => this.pool.query(
      `insert into inbound_messages as m (organization_id, message_id) values ($1, $2)
       on conflict (organization_id, message_id) do update set taken_at = now(), tries = m.tries + 1
          where m.done_at is null and m.taken_at < now() - interval '2 minutes'`, [tenantId, messageId.slice(0, 300)]));
    if (mine.rowCount) return "read it";
    const { rows } = await runAsServer(() => this.pool.query<{ done: boolean }>(
      "select done_at is not null as done from inbound_messages where organization_id = $1 and message_id = $2", [tenantId, messageId.slice(0, 300)]));
    return rows[0]?.done ? "read before" : "being read";
  }

  /** Reading it broke down. True: Meta may bring it again; after some tries it is given up. */
  async unread(tenantId: string, messageId: string): Promise<boolean> {
    const { rows } = await runAsServer(() => this.pool.query<{ again: boolean }>(
      `update inbound_messages set taken_at = now() - interval '1 hour', done_at = case when tries >= 5 then now() end
        where organization_id = $1 and message_id = $2 returning done_at is null as again`, [tenantId, messageId.slice(0, 300)]));
    return rows[0]?.again ?? false;
  }

  /** Done, and by whom: a copy that comes later needs to know. */
  async taken(tenantId: string, messageId: string, by: Reader | null = null): Promise<void> {
    await runAsServer(() => this.pool.query(
      "update inbound_messages set done_at = now(), reader = $3 where organization_id = $1 and message_id = $2", [tenantId, messageId.slice(0, 300), by]));
  }

  async readerOf(tenantId: string, messageId: string): Promise<Reader | null> {
    return (await runAsServer(() => this.pool.query<{ reader: Reader | null }>(
      "select reader from inbound_messages where organization_id = $1 and message_id = $2", [tenantId, messageId.slice(0, 300)]))).rows[0]?.reader ?? null;
  }

  /** A report can overtake our own row, so it may create it. Returns how many reports changed something. */
  async report(tenantId: string, updates: DeliveryUpdate[], provider: string | null = null): Promise<number> {
    let changed = 0;
    for (const u of updates) {
      const r = await runAsServer(() => this.pool.query(
        `insert into message_deliveries as d (organization_id, channel, provider_message_id, status, error_code, error_detail, provider)
         values ($1, 'whatsapp', $2, $3, $4, $5, $6)
         on conflict (organization_id, channel, provider_message_id) do update
            set status = excluded.status, error_code = excluded.error_code, error_detail = excluded.error_detail, updated_at = now()
          where ${rank("excluded.status")} > ${rank("d.status")}`,
        [tenantId, u.messageId.slice(0, 300), u.status, u.errorCode, u.errorDetail, provider]));
      changed += r.rowCount ?? 0;
    }
    return changed;
  }
}

/** The order an earlier, broken-off reading of this message had begun to act on. As the server. */
export async function readFor(c: PoolClient, tenantId: string, messageId: string): Promise<{ orderId: string; by: "flow" | "flow_saved" | "usual" } | null> {
  const r = (await c.query("select order_id, read_by from inbound_messages where organization_id = $1 and message_id = $2 and order_id is not null", [tenantId, messageId.slice(0, 300)])).rows[0];
  return r ? { orderId: r.order_id, by: r.read_by } : null;
}

/** Written before a typed message changes an order: read again, it can reach no other. The first one counts. */
export async function readAs(c: PoolClient, tenantId: string, messageId: string, orderId: string, by: "flow" | "usual"): Promise<void> {
  await c.query("update inbound_messages set order_id = $3, read_by = $4 where organization_id = $1 and message_id = $2 and order_id is null", [tenantId, messageId.slice(0, 300), orderId, by]);
}

/** What it answered is kept: another reading of it must not ask a person about it as well. */
export async function readAnswerKept(c: PoolClient, tenantId: string, messageId: string): Promise<void> {
  await c.query("update inbound_messages set read_by = 'flow_saved' where organization_id = $1 and message_id = $2 and read_by = 'flow'", [tenantId, messageId.slice(0, 300)]);
}

/** Delivery reports in a WhatsApp Cloud API webhook (`value.statuses`). Pure. */
export function deliveryReports(body: unknown): DeliveryUpdate[] {
  const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => typeof x === "object" && x !== null) : []);
  return list((body as { entry?: unknown } | null)?.entry)
    .flatMap((e) => list(e.changes))
    .flatMap((c) => list((c.value as { statuses?: unknown } | undefined)?.statuses))
    .flatMap((s) => {
      if (typeof s.id !== "string" || !["sent", "delivered", "read", "failed"].includes(String(s.status))) return [];
      const error = list(s.errors)[0];
      const detail = (error?.error_data as { details?: unknown } | undefined)?.details ?? error?.message ?? error?.title;
      return [{
        messageId: s.id,
        status: s.status as DeliveryUpdate["status"],
        errorCode: error?.code === undefined ? null : String(error.code).slice(0, 40),
        errorDetail: typeof detail === "string" ? detail.slice(0, 300) : null,
      }];
    });
}
