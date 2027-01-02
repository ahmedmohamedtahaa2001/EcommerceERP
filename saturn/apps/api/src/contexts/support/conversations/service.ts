import type { Pool, PoolClient } from "pg";
import type { PhoneAccess } from "@saturn/shared";

import { runAsServer } from "../../../infrastructure/supabase/request-context";
import { withOrg } from "../../../infrastructure/supabase/with-org";
import { failureOf, type MessagingError, type OrgMessenger } from "../../integration/connections/messaging";
import type { InboxService } from "../inbox/service";
import { HAS_NUMBER, MAY_ANSWER, openThread, refresh } from "./thread-keeper";
import {
  cleanParam, cleanText, ConversationError, hideNumbers, MAX_TEXT, notFound, shorten, stateOf, templateWords, windowUntil, withoutDigits,
  type ConversationRow, type MessageView, type OwnState, type SendableTemplate, type View,
} from "./types";

/** Who does it. Only signed-in people write to customers. */
export interface Person { id: string; phones: PhoneAccess }

export interface SendInput {
  requestId: string;
  text?: string;
  template?: string;
  params?: string[];
  /** The last message on this person's screen. Null: they did not see the thread (a reply from a ticket). */
  seen: number | null;
  /** A colleague answered meanwhile; send it all the same. */
  anyway?: boolean;
}

interface Draft { kind: "text" | "template"; body: string; template: { name: string; params: string[] } | null; marketing: boolean }
interface Target { id: string; contact_phone: string | null; last_inbound_at: Date | null }

const LIST = `select v.id, v.contact_name, v.contact_phone, v.customer_id, cu.full_name as customer_name, v.status, v.assigned_to, app_member_name(v.organization_id, v.assigned_to) as assigned_name,
    v.waiting_since, v.unread_count, v.last_message_at, l.direction, l.kind, left(l.body, 400) as last_text, l.sender, l.status as last_status
  from conversations v left join customers cu on cu.id = v.customer_id and cu.organization_id = v.organization_id
  left join lateral (select direction, kind, body, sender, case when status = 'accepted' and error_code is not null then 'failed' else status end as status from conversation_messages m where m.conversation_id = v.id order by m.seq desc limit 1) l on true`;

const wordsFor = (text: string | null, kind: unknown, phones: PhoneAccess): string | null => (text === null ? null : phones !== "full" && kind === "contacts" ? hideNumbers(text) : text);

const toRow = (r: Record<string, unknown>, phones: PhoneAccess): ConversationRow => ({
  id: r.id as string, contactName: r.contact_name as string | null, contactPhone: r.contact_phone as string | null,
  customerId: r.customer_id as string | null, customerName: r.customer_name as string | null, status: r.status as "open" | "closed",
  assignedTo: r.assigned_to as string | null, assignedName: r.assigned_name as string | null, waitingSince: r.waiting_since as Date | null,
  unread: Number(r.unread_count), lastMessageAt: r.last_message_at as Date,
  last: r.direction ? { direction: r.direction as "in", kind: r.kind as string, text: r.last_text === null ? null : shorten(wordsFor(r.last_text as string, r.kind, phones)!, 160), sender: r.sender as string, status: r.last_status as string | null } : null,
});

/** The list's filters; `$2` is who asks. */
const VIEW: Record<View, string> = {
  all: "v.status = 'open'", waiting: "v.waiting_since is not null", unread: "v.unread_count > 0", mine: "v.assigned_to = $2::uuid and v.status = 'open'",
  unassigned: "v.assigned_to is null and v.waiting_since is not null", closed: "v.status = 'closed'",
};

/** What people do with customers' conversations. */
export class ConversationService {
  constructor(private readonly deps: {
    pool: Pool;
    clock: { now(): Date };
    messenger: Pick<OrgMessenger, "send" | "hasWhatsApp" | "whatsapp">;
    /** Templates Meta approved and SATURN can fill. */
    templates: (tenantId: string) => Promise<SendableTemplate[]>;
    tickets: Pick<InboxService, "createTicket">;
    changed: (tenantId: string) => void;
    /** Looks again at what the provider has said about these messages. */
    reported: (tenantId: string, messageIds: string[]) => Promise<void>;
  }) {}

  private server<T>(tenantId: string, work: (c: PoolClient) => Promise<T>): Promise<T> {
    return runAsServer(() => withOrg(this.deps.pool, tenantId, work));
  }

  /* ── Reading ────────────────────────────────────────────────────────── */

  async list(tenantId: string, me: { id: string | null; phones: PhoneAccess }, f: { view: View; search?: string; limit: number; cursor: { createdAt: string; id: string } | null }): Promise<ConversationRow[]> {
    const q = f.search?.trim().slice(0, 80) ?? "";
    const params: unknown[] = [tenantId, me.id];
    const where = ["v.organization_id = $1", "v.contact_key is not null", "($2::uuid is null or true)"];
    // A search looks everywhere, also in what is closed.
    if (!q) where.push(VIEW[f.view]);
    else {
      const like = `%${q.replace(/[\\%_]/g, "\\$&")}%`;
      params.push(like);
      const n = `$${params.length}`;
      const order = `exists (select 1 from orders o where o.organization_id = $1 and o.customer_id = v.customer_id and o.order_number ilike ${n})`;
      // Looking for digits is a way to find out a hidden number, also one written in a name: they are compared with order numbers only.
      if (me.phones !== "full") {
        const name = withoutDigits(q);
        const bare = (column: string) => `regexp_replace(${column}, '[0-9٠-٩۰-۹]', '', 'g')`;
        const byName = /\p{L}/u.test(name) ? `$${params.push(`%${name.replace(/[\\%_]/g, "\\$&")}%`)}` : null;
        where.push(byName ? `(${bare("v.contact_name")} ilike ${byName} or ${bare("cu.full_name")} ilike ${byName} or ${order})` : order);
      } else {
        const digits = q.replace(/[٠-٩۰-۹]/g, (d) => String(d.charCodeAt(0) & 0xf)).replace(/\D/g, "").replace(/^0+/, "");
        const byPhone = digits.length >= 4 ? ` or v.contact_phone like $${params.push(`%${digits}%`)}` : "";
        where.push(`(v.contact_name ilike ${n} or cu.full_name ilike ${n} or ${order}${byPhone})`);
      }
    }
    // Who waits longest comes first; everywhere else the newest.
    const oldest = !q && (f.view === "waiting" || f.view === "unassigned");
    const by = oldest ? "v.waiting_since" : "v.last_message_at";
    if (f.cursor) where.push(`(${by}, v.id) ${oldest ? ">" : "<"} ($${params.push(f.cursor.createdAt)}::timestamptz, $${params.push(f.cursor.id)}::uuid)`);
    return withOrg(this.deps.pool, tenantId, async (c) =>
      (await c.query(`${LIST} where ${where.join(" and ")} order by ${by} ${oldest ? "asc" : "desc"}, v.id ${oldest ? "asc" : "desc"} limit $${params.push(f.limit)}`, params)).rows.map((r) => toRow(r, me.phones)));
  }

  async counts(tenantId: string, me: string | null): Promise<Record<Exclude<View, "closed">, number>> {
    return withOrg(this.deps.pool, tenantId, async (c) => (await c.query(
      `select ${(["all", "waiting", "unread", "mine", "unassigned"] as const).map((v) => `count(*) filter (where ${VIEW[v]})::int as "${v}"`).join(", ")}
         from conversations v where v.organization_id = $1 and v.contact_key is not null and ($2::uuid is null or true)`, [tenantId, me])).rows[0]);
  }

  async get(tenantId: string, id: string, phones: PhoneAccess) {
    const now = this.deps.clock.now();
    const found = await withOrg(this.deps.pool, tenantId, async (c) => {
      const row = (await c.query(`${LIST} where v.organization_id = $1 and v.id = $2 and v.contact_key is not null`, [tenantId, id])).rows[0];
      if (!row) throw notFound();
      const more = (await c.query<{ last_inbound_at: Date | null; linked_by_hand: boolean }>("select last_inbound_at, linked_by_hand from conversations where organization_id = $1 and id = $2", [tenantId, id])).rows[0]!;
      const customerId = row.customer_id as string | null;
      const orders = customerId ? (await c.query(
        "select id, order_number, status, total_minor, currency, created_at from orders where organization_id = $1 and customer_id = $2 order by created_at desc, id desc limit 5", [tenantId, customerId])).rows : [];
      const totals = customerId ? (await c.query(
        "select count(*)::int as orders, count(*) filter (where status = 'delivered')::int as delivered from orders where organization_id = $1 and customer_id = $2", [tenantId, customerId])).rows[0] : { orders: 0, delivered: 0 };
      const tickets = customerId ? (await c.query(
        "select id, subject, type, status, created_at from tickets where organization_id = $1 and customer_id = $2 and status not in ('resolved', 'closed') order by created_at desc limit 5", [tenantId, customerId])).rows : [];
      return { row, more, orders, totals, tickets };
    });
    const phone = found.row.contact_phone as string | null;
    const whatsapp = await this.deps.messenger.whatsapp(tenantId);
    const refused = phone ? await this.server(tenantId, async (c) => (await c.query<{ no: boolean }>("select marketing_refused($1, $2) as no", [tenantId, phone])).rows[0]!.no) : false;
    return {
      ...toRow(found.row, phones),
      linkedByHand: found.more.linked_by_hand,
      noOffers: refused,
      /** The provider knows no such window: free words may always be sent. */
      freeAlways: whatsapp !== null && whatsapp.can.freeWindowHours === null,
      usesTemplates: whatsapp === null || whatsapp.can.templates,
      /** Free words may be sent until then; null: only an approved template. */
      freeUntil: windowUntil(found.more.last_inbound_at, now),
      canReceive: phone !== null,
      whatsappConnected: whatsapp !== null,
      totals: found.totals as { orders: number; delivered: number },
      orders: found.orders.map((o) => ({ id: o.id as string, number: o.order_number as string, status: o.status as string, totalMinor: Number(o.total_minor), currency: o.currency as string, createdAt: o.created_at as Date })),
      tickets: found.tickets.map((t) => ({ id: t.id as string, subject: t.subject as string | null, type: t.type as string, status: t.status as string, createdAt: t.created_at as Date })),
    };
  }

  /** Newest last; `before` a message's place gives the ones above it. */
  async messages(tenantId: string, id: string, me: string | null, page: { before?: number; limit: number; only?: string; phones?: PhoneAccess }): Promise<{ messages: MessageView[]; more: boolean }> {
    const rows = await withOrg(this.deps.pool, tenantId, async (c) => {
      if (!(await c.query("select 1 from conversations where organization_id = $1 and id = $2 and contact_key is not null", [tenantId, id])).rowCount) throw notFound();
      return (await c.query(
        `select m.*, app_member_name(m.organization_id, m.author_id) as author_name, a.body as answers_body, a.kind as answers_kind, a.direction as answers_direction,
                exists (select 1 from conversation_messages r where r.retry_of = m.id) as retried
           from conversation_messages m
           left join conversation_messages a on m.answers_to is not null and a.organization_id = m.organization_id and a.channel = m.channel and a.provider_message_id = m.answers_to and a.conversation_id = m.conversation_id
          where m.organization_id = $1 and m.conversation_id = $2 and ($3::bigint is null or m.seq < $3) and ($5::uuid is null or m.id = $5)
          order by m.seq desc limit $4`, [tenantId, id, page.before ?? null, page.limit + 1, page.only ?? null])).rows;
    });
    const ids = rows.filter((r) => r.direction === "out" && r.provider_message_id).map((r) => r.provider_message_id as string);
    // The provider's word is kept with the orders' rights; whoever reads the chat may see it for these messages.
    const said = ids.length === 0 ? [] : await this.server(tenantId, async (c) => (await c.query<{ channel: string; id: string; status: string; error_code: string | null; error_detail: string | null }>(
      "select channel, provider_message_id as id, status, error_code, error_detail from message_deliveries where organization_id = $1 and provider_message_id = any($2::text[])", [tenantId, ids])).rows);
    const more = rows.length > page.limit;
    const phones = page.phones ?? "full";
    return {
      more,
      messages: rows.slice(0, page.limit).reverse().map((m): MessageView => {
        const d = said.find((x) => x.channel === m.channel && x.id === m.provider_message_id);
        return {
          id: m.id, seq: Number(m.seq), direction: m.direction, kind: m.kind, channel: m.channel, text: wordsFor(m.body, m.kind, phones),
          hasFile: typeof m.file?.id === "string", fileName: phones === "full" ? m.file?.name ?? null : null, fileMime: m.file?.mime ?? null,
          sender: m.sender, authorName: m.author_name, mine: me !== null && m.author_id === me,
          state: m.direction === "out" ? stateOf(m.status as OwnState, d?.status ?? null) : null,
          errorCode: m.error_code ?? d?.error_code ?? null, errorDetail: m.error_detail ?? d?.error_detail ?? null,
          retried: m.retried, handled: m.handled,
          answersTo: m.answers_kind ? { text: m.answers_body === null ? null : shorten(wordsFor(String(m.answers_body), m.answers_kind, phones)!, 160), kind: m.answers_kind, direction: m.answers_direction } : null,
          at: m.occurred_at,
        };
      }),
    };
  }

  async fileOf(tenantId: string, id: string, messageId: string): Promise<{ id: string; name: string | null }> {
    const file = await withOrg(this.deps.pool, tenantId, async (c) => (await c.query<{ file: { id?: string; name?: string | null } | null }>(
      "select file from conversation_messages where organization_id = $1 and conversation_id = $2 and id = $3 and direction = 'in'", [tenantId, id, messageId])).rows[0]?.file);
    if (!file?.id) throw new ConversationError("This message has no file.", 404, "file-gone");
    return { id: file.id, name: file.name ?? null };
  }

  templates(tenantId: string): Promise<SendableTemplate[]> {
    return runAsServer(async () => ((await this.deps.messenger.whatsapp(tenantId))?.can.templates === false ? [] : this.deps.templates(tenantId)));
  }

  /** Who may be given a conversation. */
  async people(tenantId: string): Promise<{ userId: string; name: string | null }[]> {
    return this.server(tenantId, async (c) => (await c.query<{ userId: string; name: string | null }>(
      `select x.user_id as "userId", app_member_name(x.organization_id, x.user_id) as name from memberships x where x.organization_id = $1 and x.active and ${MAY_ANSWER("$1", "x.user_id")} order by 2`, [tenantId])).rows);
  }

  /* ── Changing ───────────────────────────────────────────────────────── */

  /** Runs as this person, with the conversation locked. */
  private change<T>(tenantId: string, id: string, work: (c: PoolClient, now: { status: string; assigned_to: string | null; customer_id: string | null }) => Promise<T>): Promise<T> {
    return withOrg(this.deps.pool, tenantId, async (c) => {
      const row = (await c.query<{ status: string; assigned_to: string | null; customer_id: string | null }>(
        "select status, assigned_to, customer_id from conversations where organization_id = $1 and id = $2 and contact_key is not null for update", [tenantId, id])).rows[0];
      if (!row) throw notFound();
      const result = await work(c, row);
      await refresh(c, tenantId, id);
      return result;
    });
  }

  /** The conversation of a customer, an order or a number; an empty one when they never wrote. */
  async open(tenantId: string, by: { customerId?: string; orderId?: string; phone?: string }, ownNumbersOnly = false): Promise<{ id: string }> {
    const target = by.phone !== undefined ? { phone: by.phone, customerId: null } : await withOrg(this.deps.pool, tenantId, async (c) => {
      const row = (await c.query<{ id: string; phone: string }>(
        by.orderId ? "select cu.id, cu.phone from orders o join customers cu on cu.id = o.customer_id where o.organization_id = $1 and o.id = $2"
          : "select id, phone from customers where organization_id = $1 and id = $2", [tenantId, by.orderId ?? by.customerId ?? null])).rows[0];
      if (!row) throw new ConversationError("The customer was not found.", 404, "not-found");
      return { phone: row.phone, customerId: row.id };
    });
    return this.server(tenantId, async (c) => {
      if (target.customerId) {
        // A number the customer no longer has may be somebody else's now.
        const there = (await c.query<{ id: string }>(
          `select id from conversations v where organization_id = $1 and contact_key is not null and customer_id = $2
              and (${HAS_NUMBER("v")} ${ownNumbersOnly ? "" : "or linked_by_hand"})
            order by (contact_phone = $3) desc nulls last, last_message_at desc limit 1`, [tenantId, target.customerId, target.phone])).rows[0];
        if (there) return there;
      }
      if (!/^\+[0-9]{6,15}$/.test(target.phone)) throw new ConversationError("There is no usable phone number.", 422, "no-number");
      return { id: await openThread(c, tenantId, { phone: target.phone }, this.deps.clock.now()) };
    });
  }

  async markRead(tenantId: string, id: string, upTo: number): Promise<void> {
    await this.change(tenantId, id, (c) => c.query(
      `update conversations set read_seq = greatest(read_seq, least($3, (select coalesce(max(seq), 0) from conversation_messages where conversation_id = $2))) where organization_id = $1 and id = $2`, [tenantId, id, upTo]));
  }

  /** Dealt with without an answer, up to what this person has on the screen. */
  async settle(tenantId: string, id: string, upTo: number): Promise<void> {
    await this.change(tenantId, id, (c) => this.settled(c, tenantId, id, upTo));
  }
  private async settled(c: PoolClient, tenantId: string, id: string, upTo: number) {
    await c.query("select conversation_lost_done($1, $2, $3)", [tenantId, id, upTo]);
    await c.query(
      `update conversations v set settled_seq = greatest(settled_seq, x.seq), read_seq = greatest(read_seq, x.seq)
         from (select least($3, coalesce(max(seq), 0)) as seq from conversation_messages where conversation_id = $2) x where v.organization_id = $1 and v.id = $2`, [tenantId, id, upTo]);
  }

  /** Closing settles what was on the screen. If something newer waits, it stays open, and the answer says so. */
  async setStatus(tenantId: string, id: string, status: "open" | "closed", upTo: number): Promise<{ status: string; before: string }> {
    const before = await this.change(tenantId, id, async (c, now) => {
      if (status === "closed") await this.settled(c, tenantId, id, upTo);
      await refresh(c, tenantId, id);
      await c.query("update conversations set status = $3 where organization_id = $1 and id = $2 and status <> $3 and ($3 = 'open' or waiting_since is null)", [tenantId, id, status]);
      return now.status;
    });
    const after = await withOrg(this.deps.pool, tenantId, async (c) => (await c.query<{ status: string }>("select status from conversations where organization_id = $1 and id = $2", [tenantId, id])).rows[0]!);
    return { status: after.status, before };
  }

  /** `from` is who had it on this person's screen: two people can't take it at once. */
  async assign(tenantId: string, id: string, to: string | null, from: string | null): Promise<{ from: string | null; to: string | null }> {
    return this.change(tenantId, id, async (c, now) => {
      if (now.assigned_to === to) return { from: now.assigned_to, to };
      if (now.assigned_to !== from) throw new ConversationError("Somebody else has just changed who has this conversation.", 409, "assigned-meanwhile");
      if (to !== null && !(await c.query(`select 1 where ${MAY_ANSWER("$1", "$2::uuid")}`, [tenantId, to])).rowCount) throw new ConversationError("This person may not answer customers.", 422, "person-may-not");
      await c.query("update conversations set assigned_to = $3 where organization_id = $1 and id = $2", [tenantId, id, to]);
      return { from: now.assigned_to, to };
    });
  }

  /** A person's choice counts more than the number. It changes the chat, never the customer. */
  async link(tenantId: string, id: string, customerId: string | null): Promise<{ from: string | null; to: string | null }> {
    return this.change(tenantId, id, async (c, now) => {
      if (customerId && !(await c.query("select 1 from customers where organization_id = $1 and id = $2", [tenantId, customerId])).rowCount) throw new ConversationError("The customer was not found.", 404, "not-found");
      await c.query("update conversations set customer_id = $3, linked_by_hand = true where organization_id = $1 and id = $2", [tenantId, id, customerId]);
      return { from: now.customer_id, to: customerId };
    });
  }

  async note(tenantId: string, id: string, me: Person, input: { requestId: string; text: unknown }): Promise<MessageView> {
    const body = cleanText(input.text, MAX_TEXT);
    if (!body) throw new ConversationError(`A note has 1 to ${MAX_TEXT} characters.`, 422, "bad-text");
    const noteId = await this.change(tenantId, id, async (c) => {
      const there = await this.asked(c, tenantId, id, me.id, input.requestId, body);
      if (there) return there.id;
      return (await c.query<{ id: string }>(
        `insert into conversation_messages (organization_id, conversation_id, direction, kind, body, sender, author_id, request_id, occurred_at)
         values ($1, $2, 'note', 'note', $3, 'person', $4, $5, $6) returning id`, [tenantId, id, body, me.id, input.requestId, this.deps.clock.now()])).rows[0]!.id;
    });
    return this.view(tenantId, id, me.id, noteId);
  }

  async ticket(tenantId: string, id: string, input: { requestId: string; type: string; subject: string; body?: string }) {
    const about = await withOrg(this.deps.pool, tenantId, async (c) => (await c.query<{ customer_id: string | null; order_id: string | null }>(
      "select customer_id, conversation_order(organization_id, customer_id) as order_id from conversations where organization_id = $1 and id = $2 and contact_key is not null", [tenantId, id])).rows[0]);
    if (!about) throw notFound();
    return this.deps.tickets.createTicket(tenantId, {
      type: input.type, subject: input.subject, requestKey: `conversation ${id} ${input.requestId}`.slice(0, 200), ...(input.body ? { body: input.body } : {}),
      ...(about.customer_id ? { customerId: about.customer_id } : { unknownCustomer: true }), ...(about.order_id ? { orderId: about.order_id } : {}), channel: "whatsapp",
    });
  }

  /* ── Sending ────────────────────────────────────────────────────────── */

  async send(tenantId: string, id: string, me: Person, input: SendInput): Promise<MessageView> {
    const draft = await this.draft(tenantId, input);
    return this.deliver(tenantId, id, me, draft, input, null);
  }

  /** The same words again, as a new message. Once for each failed one. */
  async retry(tenantId: string, id: string, messageId: string, me: Person, input: { requestId: string; seen: number | null; notArrived: boolean; anyway?: boolean }): Promise<MessageView> {
    const old = (await this.messages(tenantId, id, me.id, { limit: 1, only: messageId })).messages[0];
    if (!old || old.direction !== "out" || old.sender !== "person") throw notFound();
    if (old.state !== "failed" && old.state !== "uncertain") throw new ConversationError("This message did not fail.", 409, "did-not-fail");
    // Nobody knows whether it arrived. Only a person who looked may say so.
    if (old.state === "uncertain" && !input.notArrived) throw new ConversationError("It may have arrived. Check in WhatsApp first.", 409, "may-have-arrived");
    const kept = await withOrg(this.deps.pool, tenantId, async (c) => (await c.query<{ body: string | null; template: { name: string; params: string[] } | null }>(
      "select body, template from conversation_messages where organization_id = $1 and id = $2", [tenantId, messageId])).rows[0]!);
    const draft = await this.draft(tenantId, kept.template ? { template: kept.template.name, params: kept.template.params } : { ...(kept.body ? { text: kept.body } : {}) });
    return this.deliver(tenantId, id, me, draft, input, messageId);
  }

  /**
   * A ticket's reply, sent on WhatsApp and kept in the customer's thread. Null:
   * there is no WhatsApp or no number, so nothing can be sent from here.
   * `also` runs in the transaction that keeps it.
   */
  async replyForTicket(tenantId: string, customerId: string, by: { userId: string; mayAnswer: boolean; seen: number | null }, body: string, requestId: string, also: (c: PoolClient, messageId: string) => Promise<void>): Promise<MessageView | null> {
    if (!(await this.deps.messenger.hasWhatsApp(tenantId))) return null;
    if (!by.mayAnswer) throw new ConversationError("Writing to customers needs the right to change customers.", 403, "may-not-answer");
    let id: string;
    try {
      id = (await this.open(tenantId, { customerId }, true)).id;
    } catch (error) {
      if (error instanceof ConversationError && error.code === "no-number") return null;
      throw error;
    }
    const draft = await this.draft(tenantId, { text: body });
    return this.deliver(tenantId, id, { id: by.userId, phones: "none" }, draft, { requestId, seen: by.seen }, null, also);
  }

  /** What a ticket shows of the customer's chat: what still waits there, and up to where it was shown. Null: no WhatsApp, or no chat. */
  async besideTicket(tenantId: string, customerId: string): Promise<{ canSend: boolean; chat: { id: string; seen: number; waiting: { id: string; kind: string; text: string | null; at: Date }[] } | null }> {
    if (!(await this.deps.messenger.hasWhatsApp(tenantId))) return { canSend: false, chat: null };
    const chat = await withOrg(this.deps.pool, tenantId, async (c) => {
      const v = (await c.query<{ id: string; seen: string; waiting_since: Date | null }>(
        `select v.id, v.waiting_since, coalesce((select max(seq) from conversation_messages where conversation_id = v.id), 0) as seen from conversations v join customers cu on cu.id = v.customer_id
          where v.organization_id = $1 and v.customer_id = $2 and v.contact_key is not null and ${HAS_NUMBER("v")} order by (v.contact_phone = cu.phone) desc, v.last_message_at desc limit 1`, [tenantId, customerId])).rows[0];
      if (!v) return null;
      const waiting = v.waiting_since === null ? [] : (await c.query<{ id: string; kind: string; text: string | null; at: Date }>(
        `select id, kind, case when kind in ('text', 'button') then body end as text, occurred_at as at from conversation_messages
          where conversation_id = $1 and direction = 'in' and handled = 'needs_person' and occurred_at >= $2 order by seq desc limit 5`, [v.id, v.waiting_since])).rows.reverse();
      return { id: v.id, seen: Number(v.seen), waiting };
    });
    return { canSend: true, chat };
  }

  private async draft(tenantId: string, input: Pick<SendInput, "text" | "template" | "params">): Promise<Draft> {
    if (!input.template) {
      const body = cleanText(input.text, MAX_TEXT);
      if (!body) throw new ConversationError(`A message has 1 to ${MAX_TEXT} characters.`, 422, "bad-text");
      return { kind: "text", body, template: null, marketing: false };
    }
    const found = (await this.templates(tenantId)).find((t) => t.name === input.template);
    if (!found) throw new ConversationError("This template can't be sent now.", 409, "template-not-ready");
    const params = (input.params ?? []).map(cleanParam);
    const body = templateWords(found, params);
    if (body === null) throw new ConversationError(`This template needs ${found.values} values.`, 422, "template-values");
    return { kind: "template", body: body.slice(0, 8000), template: { name: found.name, params }, marketing: found.category?.toUpperCase() === "MARKETING" };
  }

  /** The message this request made before, if it did. Another message with the same id is a mistake of the caller. */
  private async asked(c: PoolClient, tenantId: string, id: string, userId: string, requestId: string, body: string): Promise<{ id: string } | undefined> {
    const there = (await c.query<{ id: string; conversation_id: string; author_id: string | null; body: string | null }>(
      "select id, conversation_id, author_id, body from conversation_messages where organization_id = $1 and request_id = $2", [tenantId, requestId])).rows[0];
    if (there && (there.conversation_id !== id || there.author_id !== userId || (there.body !== null && there.body !== body))) throw new ConversationError("This request id was used for another message.", 409, "request-id-used");
    return there;
  }

  private async deliver(
    tenantId: string, id: string, me: Person, draft: Draft, input: Pick<SendInput, "requestId" | "seen" | "anyway">, retryOf: string | null,
    also?: (c: PoolClient, messageId: string) => Promise<void>,
  ): Promise<MessageView> {
    const now = this.deps.clock.now();
    const whatsapp = await this.deps.messenger.whatsapp(tenantId);
    // First on record, then sent: what the server was doing when it stopped is known.
    const kept = await this.change(tenantId, id, async (c) => {
      const before = await this.asked(c, tenantId, id, me.id, input.requestId, draft.body);
      if (before) return { id: before.id, to: null };
      const to = (await c.query<Target>("select id, contact_phone, last_inbound_at from conversations where organization_id = $1 and id = $2", [tenantId, id])).rows[0]!;
      if (!to.contact_phone) throw new ConversationError("WhatsApp gave no number for this person. Answer in the WhatsApp app.", 409, "no-number");
      if (!whatsapp) throw new ConversationError("Connect WhatsApp first. Nothing was sent.", 409, "not-connected");
      if (draft.kind === "text" && whatsapp.can.freeWindowHours !== null && !windowUntil(to.last_inbound_at, now)) throw new ConversationError("More than 24 hours since the customer's last message: only an approved template can be sent.", 409, "window-closed");
      if (retryOf && (await c.query("select 1 from conversation_messages where retry_of = $1", [retryOf])).rowCount) throw new ConversationError("This message was already tried again.", 409, "already-retried");
      if (input.seen !== null && !input.anyway && (await c.query(
        `select 1 from conversation_messages m where conversation_id = $1 and direction = 'out' and sender = 'person' and seq > $2 and author_id is distinct from $3
            and (status in ('sending', 'accepted') or (status = 'uncertain' and not exists (select 1 from conversation_messages r where r.retry_of = m.id))) limit 1`,
        [id, input.seen, me.id])).rowCount) throw new ConversationError("A colleague has just answered. Read it first.", 409, "answered-meanwhile");
      const made = (await c.query<{ id: string }>(
        `insert into conversation_messages (organization_id, conversation_id, direction, channel, kind, body, template, sender, author_id, request_id, status, retry_of, settles, occurred_at)
         values ($1, $2, 'out', 'whatsapp', $3, $4, $5, 'person', $6, $7, 'sending', $8, (select least($9::bigint, max(seq)) from conversation_messages where conversation_id = $2 having $9::bigint is not null), $10) returning id`,
        [tenantId, id, draft.kind, draft.body, draft.template ? JSON.stringify(draft.template) : null, me.id, input.requestId, retryOf, input.seen, now])).rows[0]!;
      await c.query("update conversations set last_message_at = greatest(last_message_at, $3), read_seq = greatest(read_seq, coalesce($4, 0)) where organization_id = $1 and id = $2", [tenantId, id, now, input.seen]);
      await also?.(c, made.id);
      return { id: made.id, to: to.contact_phone };
    });
    if (kept.to) await this.carryOut(tenantId, id, kept.id, kept.to, draft);
    this.deps.changed(tenantId);
    return this.view(tenantId, id, me.id, kept.id);
  }

  /** Asks WhatsApp once, and writes down what it said. */
  private async carryOut(tenantId: string, id: string, messageId: string, to: string, draft: Draft): Promise<void> {
    let status: OwnState = "accepted";
    let [providerId, code, detail]: (string | null)[] = [null, null, null];
    try {
      const sent = await this.deps.messenger.send(tenantId, {
        to, body: draft.body, purpose: draft.marketing ? "marketing" : "reply", only: "whatsapp", inThread: true,
        ...(draft.template ? { templateName: draft.template.name, templateParams: draft.template.params } : {}),
      });
      providerId = sent.providerMessageId;
      // WhatsApp was disconnected this very moment: nobody got it.
      if (sent.channel !== "whatsapp") [status, code] = ["failed", "not-connected"];
    } catch (error) {
      const failure = failureOf(error);
      status = failure === "uncertain" ? "uncertain" : "failed";
      code = (error as MessagingError).providerCode ?? failure;
      detail = (error as Error).message.slice(0, 300);
    }
    try {
      await this.server(tenantId, async (c) => {
        await c.query("select 1 from conversations where organization_id = $1 and id = $2 for update", [tenantId, id]);
        await c.query(
          `update conversation_messages set status = $3, provider_message_id = $4, error_code = $5, error_detail = $6, unsent_since = $7
            where organization_id = $1 and id = $2 and status in ('sending', 'uncertain')`, [tenantId, messageId, status, providerId, code?.slice(0, 60) ?? null, detail,
            // An offer that may not go out is no answer anybody waits for.
            status === "accepted" || code === "opted_out" || code === "marketing_limit" ? null : this.deps.clock.now()]);
        // This one takes the place of the one it repeats, and, when it got through, of lost ones its writer had seen fail.
        await c.query(
          `update conversation_messages l set unsent_since = null from conversation_messages a
            where a.id = $1 and l.conversation_id = a.conversation_id and l.unsent_since is not null and l.id <> a.id
              and (l.id = a.retry_of or (a.status = 'accepted' and l.seq <= a.settles and l.unsent_since <= a.occurred_at))`, [messageId]);
        // A customer who was answered: the ticket's clock stops only when WhatsApp took it.
        if (status === "accepted") await c.query(
          `update tickets t set first_response_at = coalesce(t.first_response_at, now()) from ticket_messages m
            where m.organization_id = $1 and m.conversation_message_id = $2 and t.id = m.ticket_id and t.organization_id = $1`, [tenantId, messageId]);
        await refresh(c, tenantId, id);
      });
    } catch {
      // It stays "sending", and the sweep turns it into "nobody knows". Never sent twice.
      return;
    }
    // Meta's report can be quicker than our own writing, and then found no message to belong to.
    if (providerId) await this.deps.reported(tenantId, [providerId]).catch(() => undefined);
  }

  private async view(tenantId: string, id: string, userId: string, messageId: string): Promise<MessageView> {
    const m = (await this.messages(tenantId, id, userId, { limit: 1, only: messageId })).messages[0];
    if (!m) throw notFound();
    return m;
  }
}
