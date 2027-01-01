import { withOrg } from "../../../infrastructure/supabase/with-org";
import { randomUUID } from "node:crypto";

import { currentUserId } from "../../../infrastructure/supabase/request-context";

import type { Pool, PoolClient } from "pg";
import { normalizePhone } from "@saturn/shared";

export type TicketPriority = "critical" | "high" | "normal" | "low";

export class InboxError extends Error {
  readonly statusCode: number;
  constructor(message: string, statusCode = 422) {
    super(message);
    this.name = "InboxError";
    this.statusCode = statusCode;
  }
}

/** SLA targets in hours, per priority. */
export const SLA_HOURS: Record<TicketPriority, number> = {
  critical: 1,
  high: 4,
  normal: 24,
  low: 72,
};

/** Priority derived from the ticket type. */
export function priorityForType(type: string): TicketPriority {
  switch (type) {
    case "complaint":
    case "refund_request":
      return "high";
    case "delivery_issue":
    case "wismo":
      return "normal";
    case "question":
      return "low";
    default:
      return "normal";
  }
}

/**
 * "Where is my order?" intent detection (roadmap P3-S11-T04), Arabic and
 * English keyword rules.
 */
export function detectWismoIntent(text: string): boolean {
  const t = text.toLowerCase();
  const arabic = [
    "فين طلب",
    "فين الطلب",
    "وصلني",
    "فين هيتوصل",
    "تتبع",
    "شحنتي",
    "طلبي",
  ];
  const english = [
    "where is my order",
    "where is my parcel",
    "track my order",
    "track my shipment",
    "when will it arrive",
    "not delivered",
    "still not received",
  ];
  return (
    arabic.some((k) => t.includes(k)) || english.some((k) => t.includes(k))
  );
}

export interface TicketRecord {
  id: string;
  tenantId: string;
  customerId: string | null;
  orderId: string | null;
  shipmentId: string | null;
  type: string;
  priority: TicketPriority;
  status: string;
  ownerId: string | null;
  slaDueAt: Date;
  escalated: boolean;
  createdAt: Date;
  resolvedAt: Date | null;
}

/**
 * Tickets, the unified inbox, channels, macros and SLA escalation
 * (roadmap Sprint 11).
 */
export class InboxService {
  constructor(
    private readonly deps: {
      pool: Pool;
      clock: { now(): Date };
      /**
       * Sends a reply on WhatsApp and keeps it in the customer's conversation;
       * `also` runs in the transaction that keeps it. Null: nothing can be
       * sent from here, so the reply is only written down.
       */
      sendReply?: (
        tenantId: string,
        reply: { customerId: string; userId: string; mayAnswer: boolean; seen: number | null; body: string; requestId: string },
        also: (client: PoolClient, messageId: string) => Promise<void>,
      ) => Promise<{ state: string | null; errorDetail: string | null } | null>;
    },
  ) {}

  async createTicket(
    tenantId: string,
    input: {
      customerId?: string | null;
      orderId?: string | null;
      shipmentId?: string | null;
      type?: string;
      subject?: string;
      body?: string;
      channel?: string;
      /** An unknown customer must be explicit. */
      unknownCustomer?: boolean;
      /** Our own words, never shown as the customer's. */
      internal?: boolean;
      /** Who asks with the same key again gets the ticket that is there. */
      requestKey?: string;
    },
    /** Written down in the same transaction, when one is made. */
    record?: (client: PoolClient, ticket: TicketRecord) => Promise<void>,
  ): Promise<TicketRecord & { already?: true }> {
    if (!input.customerId && !input.unknownCustomer) {
      throw new InboxError(
        "A ticket needs a customer, or the explicit `unknownCustomer` flag.",
      );
    }
    const type = input.type ?? "general";
    const priority = priorityForType(type);
    const id = randomUUID();
    const now = this.deps.clock.now();
    const slaDueAt = new Date(
      now.getTime() + SLA_HOURS[priority] * 3600 * 1000,
    );

    return withOrg(this.deps.pool, tenantId, async (client) => {
      // Every referenced record must belong to this business: the foreign
      // keys alone don't check that, and API keys don't run under RLS.
      const refs = await client.query<{ customer_ok: boolean; order_ok: boolean; shipment_ok: boolean }>(
        `select ($2::uuid is null or exists (select 1 from customers where organization_id = $1 and id = $2)) as customer_ok,
                ($3::uuid is null or exists (select 1 from orders where organization_id = $1 and id = $3)) as order_ok,
                ($4::uuid is null or exists (select 1 from shipments where organization_id = $1 and id = $4)) as shipment_ok`,
        [tenantId, input.customerId ?? null, input.orderId ?? null, input.shipmentId ?? null],
      );
      const ok = refs.rows[0]!;
      if (!ok.customer_ok || !ok.order_ok || !ok.shipment_ok) {
        throw new InboxError("The customer, order or shipment was not found.");
      }
      const r = await client.query<Record<string, unknown>>(
        `insert into tickets
           (id, organization_id, customer_id, order_id, shipment_id, type, priority, status, sla_due_at, subject, request_key)
         values ($1,$2,$3,$4,$5,$6,$7,'open',$8,$9,$10)
         on conflict (organization_id, request_key) where request_key is not null do nothing returning *`,
        [
          id,
          tenantId,
          input.customerId ?? null,
          input.orderId ?? null,
          input.shipmentId ?? null,
          type,
          priority,
          slaDueAt,
          input.subject?.trim().slice(0, 200) || null,
          input.requestKey ?? null,
        ],
      );
      if (!r.rows[0]) {
        const there = await client.query<Record<string, unknown>>("select * from tickets where organization_id = $1 and request_key = $2", [tenantId, input.requestKey]);
        return { ...this.toTicket(there.rows[0]!), already: true as const };
      }
      if (input.body) {
        await client.query(
          `insert into ticket_messages (organization_id, ticket_id, channel, direction, body, internal)
           values ($1,$2,$3,$5,$4,$6)`,
          [tenantId, id, input.channel ?? "internal", input.body, input.internal ? "outbound" : "inbound", input.internal === true],
        );
      }
      const ticket = this.toTicket(r.rows[0]);
      await record?.(client, ticket);
      return ticket;
    });
  }

  async listTickets(
    tenantId: string,
    filter: {
      status?: string;
      priority?: string;
      ownerId?: string;
      limit?: number;
      cursor?: { createdAt: string; id: string } | null;
    } = {},
  ): Promise<TicketRecord[]> {
    return withOrg(this.deps.pool, tenantId, async (client) => {
      const conditions = ["organization_id = $1"];
      const params: unknown[] = [tenantId];
      if (filter.status) {
        params.push(filter.status);
        conditions.push(`status = $${params.length}`);
      }
      if (filter.priority) {
        params.push(filter.priority);
        conditions.push(`priority = $${params.length}`);
      }
      if (filter.ownerId) {
        params.push(filter.ownerId);
        conditions.push(`owner_id = $${params.length}`);
      }
      if (filter.cursor) {
        params.push(filter.cursor.createdAt, filter.cursor.id);
        conditions.push(
          `(created_at, id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`,
        );
      }
      const limitClause =
        filter.limit === undefined
          ? ""
          : ` limit $${(params.push(filter.limit), params.length)}`;
      const r = await client.query<Record<string, unknown>>(
        `select * from tickets where ${conditions.join(" and ")}
          order by created_at desc, id desc${limitClause}`,
        params,
      );
      return r.rows.map((row) => this.toTicket(row));
    });
  }

  async assignTicket(
    tenantId: string,
    ticketId: string,
    ownerId: string,
  ): Promise<TicketRecord> {
    return withOrg(this.deps.pool, tenantId, async (client) => {
      const r = await client.query<Record<string, unknown>>(
        `update tickets set owner_id=$3, status='assigned'
          where organization_id=$1 and id=$2 returning *`,
        [tenantId, ticketId, ownerId],
      );
      if (!r.rows[0]) throw new InboxError("Ticket not found.", 404);
      return this.toTicket(r.rows[0]);
    });
  }

  async resolveTicket(
    tenantId: string,
    ticketId: string,
  ): Promise<TicketRecord> {
    return withOrg(this.deps.pool, tenantId, async (client) => {
      const r = await client.query<Record<string, unknown>>(
        `update tickets set status='resolved', resolved_at=now()
          where organization_id=$1 and id=$2 returning *`,
        [tenantId, ticketId],
      );
      if (!r.rows[0]) throw new InboxError("Ticket not found.", 404);
      return this.toTicket(r.rows[0]);
    });
  }

  /**
   * Replies to a ticket. Internal notes are never sent to the customer. A reply
   * goes out on WhatsApp when it is connected, and then counts as an answer
   * only when WhatsApp took it. Without WhatsApp it is the record of an answer
   * the person gave themselves.
   */
  async reply(
    tenantId: string,
    ticketId: string,
    input: { body: string; internal?: boolean; channel?: string; requestId?: string | null; /** The person answered in another way, e.g. by phone. */ recordOnly?: boolean; /** May write to customers. */ mayAnswer?: boolean; /** The last message of the chat this person had on the screen. */ seen?: number | null },
  ): Promise<{ id: string; sent: boolean; state: string | null; detail?: string | null }> {
    // The database takes no zero character and no half emoji.
    input = { ...input, body: input.body.replaceAll("\u0000", "").replace(/\p{Surrogate}/gu, "") };
    const internal = input.internal ?? true;
    const userId = currentUserId();
    if (!internal && !input.recordOnly && userId && this.deps.sendReply) {
      const customerId = await withOrg(this.deps.pool, tenantId, async (client) => {
        const ticket = (await client.query<{ customer_id: string | null }>("select customer_id from tickets where organization_id = $1 and id = $2", [tenantId, ticketId])).rows[0];
        if (!ticket) throw new InboxError("Ticket not found.", 404);
        return ticket.customer_id;
      });
      const sent = customerId === null ? null : await this.deps.sendReply(tenantId, { customerId, userId, mayAnswer: input.mayAnswer === true, seen: input.seen ?? null, body: input.body, requestId: input.requestId ?? randomUUID() }, async (client, messageId) => {
        await client.query(
          `insert into ticket_messages (organization_id, ticket_id, channel, direction, body, internal, conversation_message_id)
           values ($1, $2, 'whatsapp', 'outbound', $3, false, $4)`, [tenantId, ticketId, input.body, messageId]);
      });
      if (sent) return { id: ticketId, sent: !["failed", "uncertain", "sending"].includes(sent.state ?? "failed"), state: sent.state, detail: sent.errorDetail };
    }
    await withOrg(this.deps.pool, tenantId, async (client) => {
      await client.query(
        `insert into ticket_messages (organization_id, ticket_id, channel, direction, body, internal)
         values ($1,$2,$3,'outbound',$4,$5)`,
        [tenantId, ticketId, input.channel ?? "internal", input.body, internal],
      );
      if (!internal) {
        // The first customer-facing answer is the first response (CS metrics).
        await client.query(
          `update tickets set first_response_at = coalesce(first_response_at, now())
            where organization_id = $1 and id = $2`,
          [tenantId, ticketId],
        );
      }
    });
    return { id: ticketId, sent: false, state: null };
  }

  async listMessages(
    tenantId: string,
    ticketId: string,
  ): Promise<
    {
      id: string;
      body: string;
      internal: boolean;
      direction: string;
      createdAt: Date;
    }[]
  > {
    return withOrg(this.deps.pool, tenantId, async (client) => {
      const r = await client.query<Record<string, unknown>>(
        `select * from ticket_messages where organization_id=$1 and ticket_id=$2
          order by created_at asc`,
        [tenantId, ticketId],
      );
      return r.rows.map((row) => ({
        id: String(row.id),
        body: String(row.body),
        internal: Boolean(row.internal),
        direction: String(row.direction),
        createdAt: new Date(row.created_at as string),
      }));
    });
  }

  /** Escalates tickets that are past their SLA. */
  async sweepOverdue(tenantId: string): Promise<{ escalated: number }> {
    return withOrg(this.deps.pool, tenantId, async (client) => {
      const r = await client.query(
        `update tickets set priority='critical', escalated=true
          where organization_id=$1 and status not in ('resolved','closed')
            and sla_due_at < now() and not escalated
          returning id`,
        [tenantId],
      );
      return { escalated: r.rowCount ?? 0 };
    });
  }

  // ---- Channels ------------------------------------------------------------

  async createChannel(
    tenantId: string,
    input: {
      type: "whatsapp" | "instagram" | "facebook" | "email";
      name: string;
      maxAttachmentBytes?: number;
    },
  ): Promise<{
    id: string;
    type: string;
    name: string;
    maxAttachmentBytes: number;
  }> {
    const id = randomUUID();
    return withOrg(this.deps.pool, tenantId, async (client) => {
      const r = await client.query<Record<string, unknown>>(
        `insert into channels (id, organization_id, type, name, max_attachment_bytes)
         values ($1,$2,$3,$4,$5) returning *`,
        [
          id,
          tenantId,
          input.type,
          input.name,
          input.maxAttachmentBytes ?? 10_485_760,
        ],
      );
      return {
        id: String(r.rows[0]!.id),
        type: String(r.rows[0]!.type),
        name: String(r.rows[0]!.name),
        maxAttachmentBytes: Number(r.rows[0]!.max_attachment_bytes),
      };
    });
  }

  /** Ingests an inbound message: finds the customer by phone, appends to the
   * open conversation and opens or updates a ticket. */
  async ingestInbound(
    tenantId: string,
    input: {
      channelId: string;
      phone: string;
      body: string;
      attachmentBytes?: number;
    },
  ): Promise<{
    ticketId: string;
    customerId: string | null;
    intent: "wismo" | "general";
  }> {
    let customerId: string | null = null;
    try {
      const phone = normalizePhone(input.phone);
      customerId = await withOrg(
        this.deps.pool,
        tenantId,
        async (client) => {
          const r = await client.query<{ id: string }>(
            // Another number counts only when it points at one customer.
            `select coalesce((select id from customers where organization_id=$1 and phone=$2),
                             (select (array_agg(customer_id))[1] from customer_phones where organization_id=$1 and phone=$2 having count(*) = 1)) as id`,
            [tenantId, phone],
          );
          return r.rows[0]?.id ?? null;
        },
      );
    } catch {
      customerId = null;
    }

    const channel = await withOrg(
      this.deps.pool,
      tenantId,
      async (client) => {
        const r = await client.query<{ max_attachment_bytes: number }>(
          `select max_attachment_bytes from channels where organization_id=$1 and id=$2`,
          [tenantId, input.channelId],
        );
        return r.rows[0];
      },
    );
    if (!channel) throw new InboxError("Channel not found.", 404);
    if (
      input.attachmentBytes !== undefined &&
      input.attachmentBytes > channel.max_attachment_bytes
    ) {
      throw new InboxError(
        `Attachment exceeds the ${channel.max_attachment_bytes} byte limit.`,
        413,
      );
    }

    const intent = detectWismoIntent(input.body) ? "wismo" : "general";
    const type = intent === "wismo" ? "wismo" : "general";

    return withOrg(this.deps.pool, tenantId, async (client) => {
      const conversation = await client.query<{ id: string }>(
        `select id from conversations
          where organization_id=$1 and customer_id=$2 and channel_id=$3
          order by last_message_at desc limit 1`,
        [tenantId, customerId ?? "", input.channelId],
      );
      if (conversation.rows[0]) {
        await client.query(
          `update conversations set last_message_at=now() where organization_id=$1 and id=$2`,
          [tenantId, conversation.rows[0].id],
        );
      } else if (customerId) {
        await client.query(
          `insert into conversations (organization_id, customer_id, channel_id)
           values ($1,$2,$3)`,
          [tenantId, customerId, input.channelId],
        );
      }

      const open = await client.query<{ id: string }>(
        `select id from tickets
          where organization_id=$1 and customer_id=$2 and status not in ('resolved','closed')
          order by created_at desc limit 1`,
        [tenantId, customerId ?? ""],
      );
      if (open.rows[0]) {
        await client.query(
          `insert into ticket_messages (organization_id, ticket_id, channel, direction, body, internal)
           values ($1,$2,'inbox','inbound',$3,false)`,
          [tenantId, open.rows[0].id, input.body],
        );
        return { ticketId: open.rows[0].id, customerId, intent };
      }

      const ticket = await this.createTicket(tenantId, {
        customerId,
        unknownCustomer: customerId === null,
        type,
        body: input.body,
        channel: "inbox",
      });
      return { ticketId: ticket.id, customerId, intent };
    });
  }

  // ---- Macros --------------------------------------------------------------

  async createMacro(
    tenantId: string,
    input: {
      key: string;
      name: string;
      ar: string;
      en: string;
      variables?: string[];
    },
  ): Promise<{ id: string; key: string; variables: string[] }> {
    const id = randomUUID();
    await withOrg(this.deps.pool, tenantId, async (client) => {
      await client.query(
        `insert into macros (id, organization_id, key, name, ar, en, variables)
         values ($1,$2,$3,$4,$5,$6,$7)`,
        [
          id,
          tenantId,
          input.key,
          input.name,
          input.ar,
          input.en,
          JSON.stringify(input.variables ?? []),
        ],
      );
    });
    return { id, key: input.key, variables: input.variables ?? [] };
  }

  /** Saved replies for the reply box, alphabetical by name. */
  async listMacros(
    tenantId: string,
  ): Promise<Array<{ id: string; key: string; name: string; ar: string; en: string; variables: string[] }>> {
    return withOrg(this.deps.pool, tenantId, async (client) => {
      const r = await client.query<{
        id: string;
        key: string;
        name: string;
        ar: string;
        en: string;
        variables: string[] | null;
      }>(
        `select id, key, name, ar, en, variables from macros
          where organization_id = $1 order by name asc limit 200`,
        [tenantId],
      );
      return r.rows.map((row) => ({ ...row, variables: row.variables ?? [] }));
    });
  }

  /** Renders a macro. A macro with an unfilled variable is an error. */
  async renderMacro(
    tenantId: string,
    key: string,
    locale: "ar" | "en",
    vars: Record<string, string>,
  ): Promise<string> {
    return withOrg(this.deps.pool, tenantId, async (client) => {
      const r = await client.query<{
        ar: string;
        en: string;
        variables: string[];
      }>(`select ar, en, variables from macros where organization_id=$1 and key=$2`, [
        tenantId,
        key,
      ]);
      const row = r.rows[0];
      if (!row) throw new InboxError("Macro not found.", 404);
      const template = locale === "ar" ? row.ar : row.en;
      const missing = (row.variables ?? []).filter((v) => !vars[v]);
      if (missing.length > 0) {
        throw new InboxError(
          `Macro "${key}" is missing: ${missing.join(", ")}.`,
        );
      }
      return template.replace(/\{(\w+)\}/g, (_, name) => vars[name] ?? "");
    });
  }

  private toTicket(row: Record<string, unknown>): TicketRecord {
    return {
      id: String(row.id),
      tenantId: String(row.organization_id),
      customerId: (row.customer_id as string | null) ?? null,
      orderId: (row.order_id as string | null) ?? null,
      shipmentId: (row.shipment_id as string | null) ?? null,
      type: String(row.type),
      priority: row.priority as TicketPriority,
      status: String(row.status),
      ownerId: (row.owner_id as string | null) ?? null,
      slaDueAt: new Date(row.sla_due_at as string),
      escalated: Boolean(row.escalated),
      createdAt: new Date(row.created_at as string),
      resolvedAt: row.resolved_at ? new Date(row.resolved_at as string) : null,
    };
  }
}
