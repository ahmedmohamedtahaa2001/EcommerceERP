import type { Pool, PoolClient } from "pg";

import { runAsServer } from "../../../infrastructure/supabase/request-context";
import { withOrg } from "../../../infrastructure/supabase/with-org";
import type { InboundMessage, ThreadPort } from "../../integration/connections/threads";

export interface Contact { phone: string | null; userId?: string | null; name?: string | null }
export const contactKey = (c: Contact): string | null => c.phone ?? (c.userId ? `wa:${c.userId}` : null);

/** Times are kept to the millisecond: the list is paged by them, and JavaScript knows no less. */
export const refresh = (c: PoolClient, tenantId: string, id: string) => c.query("select conversation_refresh($1, $2)", [tenantId, id]);

/** A number belongs to the customer who has it as the main one, or to the only one who has it as another. */
export const CUSTOMER_OF = (org: string, phone: string) => `coalesce((select id from customers where organization_id = ${org} and phone = ${phone}),
  (select (array_agg(customer_id))[1] from customer_phones where organization_id = ${org} and phone = ${phone} having count(distinct customer_id) = 1))`;

/** Whether the conversation's number is the customer's today: an extra one that is somebody else's main number is not. */
export const HAS_NUMBER = (v: string) => `(${v}.contact_phone in (select phone from customers where organization_id = ${v}.organization_id and id = ${v}.customer_id
  union select p.phone from customer_phones p where p.organization_id = ${v}.organization_id and p.customer_id = ${v}.customer_id
    and not exists (select 1 from customers o where o.organization_id = p.organization_id and o.phone = p.phone and o.id <> p.customer_id)))`;

/** The contact's one conversation, made when there is none, and locked until the transaction ends. As the server. */
export async function openThread(c: PoolClient, tenantId: string, contact: Contact, at: Date): Promise<string> {
  const { rows } = await c.query<{ id: string }>(
    `insert into conversations as v (organization_id, contact_key, contact_phone, contact_name, customer_id, last_message_at)
     values ($1, $2, $3, $4, ${CUSTOMER_OF("$1", "$3")}, $5)
     on conflict (organization_id, contact_key) where contact_key is not null do update
        set contact_name = coalesce(excluded.contact_name, v.contact_name),
            customer_id = case when v.linked_by_hand then v.customer_id else
              -- Whoever has the number today; else who had it, if they are still there.
              coalesce(excluded.customer_id, (select id from customers where organization_id = v.organization_id and id = v.customer_id)) end
     returning id`,
    [tenantId, contactKey(contact), contact.phone, contact.name ?? null, at]);
  return rows[0]!.id;
}

/**
 * Keeps the threads from the providers' side: what customers wrote, what
 * SATURN wrote by itself, and who waits. Always the server, never a person.
 */
export class ThreadKeeper implements ThreadPort {
  constructor(private readonly deps: { pool: Pool; clock: { now(): Date }; changed: (tenantId: string) => void }) {}

  private server<T>(tenantId: string, work: (c: PoolClient) => Promise<T>): Promise<T> {
    return runAsServer(() => withOrg(this.deps.pool, tenantId, work));
  }

  async received(tenantId: string, m: InboundMessage): Promise<void> {
    if (!m.phone && !m.userId) m = { ...m, userId: `message:${m.messageId}`.slice(0, 200) };
    const fresh = await this.server(tenantId, async (c) => {
      const id = await openThread(c, tenantId, m, m.at);
      const made = await c.query(
        `insert into conversation_messages (organization_id, conversation_id, direction, channel, kind, body, file, sender, provider_message_id, answers_to, handled, occurred_at)
         values ($1, $2, 'in', 'whatsapp', $3, $4, $5, 'customer', $6, $7, $8, $9)
         on conflict (organization_id, channel, provider_message_id) where provider_message_id is not null do nothing`,
        [tenantId, id, m.kind, m.text, m.file ? JSON.stringify(m.file) : null, m.messageId, m.answersTo,
          // A heart under our message asks for nothing.
          m.reading ? "reading" : m.kind === "reaction" ? "none" : "needs_person", m.at]);
      if (!made.rowCount) return false;
      await c.query(
        "update conversations set last_message_at = greatest(last_message_at, $3), last_inbound_at = greatest(last_inbound_at, $3) where organization_id = $1 and id = $2", [tenantId, id, m.at]);
      await refresh(c, tenantId, id);
      return true;
    });
    if (fresh) this.deps.changed(tenantId);
  }

  async personWroteAt(tenantId: string, phone: string, until: Date): Promise<Date | null> {
    return this.server(tenantId, async (c) => (await c.query<{ at: Date | null }>(
      // Two branches, each with its own index: an "or" would read every business's messages.
      `select max(m.occurred_at) as at from conversation_messages m
        where m.conversation_id in (
                select id from conversations where organization_id = $1 and contact_key = $2
                -- Also to another number of theirs.
                union select id from conversations where organization_id = $1 and contact_key is not null and customer_id = any(array(
                  select id from customers where organization_id = $1 and phone = $2
                  union select customer_id from customer_phones where organization_id = $1 and phone = $2)))
          and m.direction = 'out' and m.sender = 'person' and m.status is distinct from 'failed'
          -- Providers give whole seconds, and clocks differ a little: in doubt the words are for the person.
          and m.occurred_at <= $3::timestamptz + interval '5 seconds'`,
      [tenantId, `+${phone.replace(/\D/g, "")}`, until])).rows[0]?.at ?? null);
  }

  readBy(tenantId: string, messageId: string, by: Parameters<ThreadPort["readBy"]>[2]): Promise<void> {
    return this.handled(tenantId, messageId, by === "nobody" ? "needs_person" : by, false);
  }

  readBefore(tenantId: string, messageId: string, by: Parameters<ThreadPort["readBefore"]>[2]): Promise<void> {
    return this.handled(tenantId, messageId, by === null || by === "nobody" ? "needs_person" : by, true);
  }

  private async handled(tenantId: string, messageId: string, as: string, onlyUnread: boolean): Promise<void> {
    const moved = await this.server(tenantId, async (c) => {
      const { rows } = await c.query<{ conversation_id: string }>(
        `update conversation_messages set handled = $3
          where organization_id = $1 and channel = 'whatsapp' and provider_message_id = $2 and direction = 'in' and handled <> $3 and ($4 = false or handled = 'reading')
          returning conversation_id`, [tenantId, messageId, as, onlyUnread]);
      if (rows[0]) await refresh(c, tenantId, rows[0].conversation_id);
      return rows.length > 0;
    });
    if (moved) this.deps.changed(tenantId);
  }

  async sent(tenantId: string, m: Parameters<ThreadPort["sent"]>[1]): Promise<void> {
    const digits = m.to.replace(/\D/g, "");
    if (digits.length < 6 || digits.length > 15) return;
    const now = this.deps.clock.now();
    await this.server(tenantId, async (c) => {
      const id = await openThread(c, tenantId, { phone: `+${digits}` }, now);
      await c.query(
        `insert into conversation_messages (organization_id, conversation_id, direction, channel, kind, body, sender, provider_message_id, status, occurred_at)
         values ($1, $2, 'out', $3, $4, $5, 'automation', $6, $7, $8)
         on conflict (organization_id, channel, provider_message_id) where provider_message_id is not null do nothing`,
        [tenantId, id, m.channel, m.template ? "template" : "text", m.body.replaceAll("\u0000", "").slice(0, 8000), m.messageId, m.messageId ? "accepted" : "uncertain", now]);
      await c.query("update conversations set last_message_at = greatest(last_message_at, $3) where organization_id = $1 and id = $2", [tenantId, id, now]);
    });
    this.deps.changed(tenantId);
  }

  async reported(tenantId: string, messageIds: string[]): Promise<void> {
    const touched = await this.server(tenantId, async (c) => {
      const { rows } = await c.query<{ id: string; conversation_id: string; channel: string; sender: string; failed: boolean }>(
        `select m.id, m.conversation_id, m.channel, m.sender, d.status = 'failed' as failed from conversation_messages m
           join message_deliveries d on d.organization_id = m.organization_id and d.channel = m.channel and d.provider_message_id = m.provider_message_id
          where m.organization_id = $1 and m.channel = 'whatsapp' and m.provider_message_id = any($2::text[]) and m.direction = 'out' order by m.conversation_id`, [tenantId, messageIds]);
      for (const m of rows.filter((x) => x.sender === "person")) {
        await c.query("select 1 from conversations where organization_id = $1 and id = $2 for update", [tenantId, m.conversation_id]);
        if (!m.failed) {
          // It arrived after all.
          await c.query("update conversation_messages set error_code = null, error_detail = null, unsent_since = null where id = $1 and status = 'accepted' and error_code is not null", [m.id]);
          await refresh(c, tenantId, m.conversation_id);
          continue;
        }
        // The first time it is heard the answer waits for somebody; once dealt with, the same report changes nothing.
        await c.query(
          `update conversation_messages m set error_code = coalesce(d.error_code, 'failed'), error_detail = d.error_detail, unsent_since = $2 from message_deliveries d
            where m.id = $1 and m.error_code is null and d.organization_id = m.organization_id and d.channel = m.channel and d.provider_message_id = m.provider_message_id`, [m.id, this.deps.clock.now()]);
        await refresh(c, tenantId, m.conversation_id);
        // Reported twice, it is still one event: the message is its source.
        await c.query(
          `select emit_domain_event($1, 'conversation.message_failed', 'support', 'conversation', v.id, conversation_order($1, v.customer_id), jsonb_build_object('channel', $3::text), $4)
             from conversations v where v.organization_id = $1 and v.id = $2`, [tenantId, m.conversation_id, m.channel, m.id]);
      }
      return rows.length;
    });
    if (touched > 0) this.deps.changed(tenantId);
  }

  /** What the server left half done when it stopped: an unread message goes to a person, and nobody claims to know about an unfinished send. */
  async sweep(problem: (tenantId: string, error: unknown) => void): Promise<{ toPeople: number; unclear: number }> {
    const done = { toPeople: 0, unclear: 0 };
    const now = this.deps.clock.now();
    const orgs = await runAsServer(() => this.deps.pool.query<{ id: string }>(
      `select distinct organization_id as id from conversation_messages
        where (status = 'sending' and created_at < $1::timestamptz - interval '5 minutes') or (handled = 'reading' and created_at < $1::timestamptz - interval '10 minutes')`, [now]));
    for (const org of orgs.rows) {
      try {
        await this.server(org.id, async (c) => {
          const { rows } = await c.query<{ conversation_id: string; direction: string }>(
            `update conversation_messages set status = case when direction = 'out' then 'uncertain' end, handled = case when direction = 'in' then 'needs_person' end,
                    error_code = case when direction = 'out' then 'interrupted' end, unsent_since = case when direction = 'out' and sender = 'person' then $2::timestamptz end
              where organization_id = $1 and ((status = 'sending' and created_at < $2::timestamptz - interval '5 minutes') or (handled = 'reading' and created_at < $2::timestamptz - interval '10 minutes'))
              returning conversation_id, direction`, [org.id, now]);
          for (const id of [...new Set(rows.map((r) => r.conversation_id))].sort()) await refresh(c, org.id, id);
          for (const r of rows) done[r.direction === "in" ? "toPeople" : "unclear"]++;
        });
        this.deps.changed(org.id);
      } catch (error) {
        problem(org.id, error);
      }
    }
    return done;
  }

  /**
   * An automation gives the chat about this order to a person. The same `key`
   * twice is one hand-over. `record` is written down in the same transaction.
   */
  async handOver(
    tenantId: string, orderId: string, ask: { key: string; userId: string | null; why: string },
    record?: (c: PoolClient, id: string) => Promise<void>,
  ): Promise<{ ok: true; id: string; already?: boolean } | { ok: false; reason: string }> {
    const now = this.deps.clock.now();
    const done = await this.server(tenantId, async (c) => {
      const { rows } = await c.query<{ id: string; assigned_to: string | null }>(
        `select v.id, v.assigned_to from orders o join customers cu on cu.id = o.customer_id
           join conversations v on v.organization_id = $1 and v.contact_key is not null and ((v.customer_id = cu.id and (v.linked_by_hand or ${HAS_NUMBER("v")})) or (v.contact_key = cu.phone and not v.linked_by_hand))
          where o.organization_id = $1 and o.id = $2 order by v.last_inbound_at desc nulls last, v.last_message_at desc limit 1 for update of v`, [tenantId, orderId]);
      const thread = rows[0];
      if (!thread) return null;
      const made = await c.query(
        `insert into conversation_messages (organization_id, conversation_id, direction, kind, body, sender, request_id, handled, occurred_at)
         values ($1, $2, 'note', 'handover', $3, 'automation', $4, 'needs_person', $5) on conflict (organization_id, request_id) where request_id is not null do nothing`,
        [tenantId, thread.id, ask.why.slice(0, 2000) || null, `handover ${ask.key}`.slice(0, 200), now]);
      if (!made.rowCount) return { id: thread.id, already: true };
      if (ask.userId && !thread.assigned_to) {
        // Someone who left the team, or may not answer, can't have it: then it is for whoever opens the page.
        await c.query(`update conversations set assigned_to = $3 where organization_id = $1 and id = $2 and ${MAY_ANSWER("$1", "$3")}`, [tenantId, thread.id, ask.userId]);
      }
      await refresh(c, tenantId, thread.id);
      await record?.(c, thread.id);
      return { id: thread.id, already: false };
    });
    if (!done) return { ok: false, reason: "no_conversation" };
    if (!done.already) this.deps.changed(tenantId);
    return { ok: true, id: done.id, already: done.already };
  }
}

/** Whether this member may write to customers. */
export const MAY_ANSWER = (org: string, user: string) => `exists (select 1 from memberships m join roles r on r.organization_id = m.organization_id and r.name = m.role
   join role_permissions rp on rp.organization_id = r.organization_id and rp.role_id = r.id and rp.permission_key = 'customers:update'
  where m.organization_id = ${org} and m.user_id = ${user} and m.active)`;
