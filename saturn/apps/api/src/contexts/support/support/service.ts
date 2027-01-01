import type { Pool } from "pg";

import { SLA_HOURS, type TicketPriority } from "../inbox/service";
import type { ConversationService } from "../conversations/service";
import { stateOf } from "../conversations/types";
import { withOrg } from "../../../infrastructure/supabase/with-org";

/**
 * Customer service desk (Nexus comparison): a ticket with its conversation
 * and linked customer / order, status and priority changes with reopen
 * tracking, and the CS manager numbers — first response and resolution
 * P50/P90, first-contact resolution, oldest waiting, SLA at risk / breached,
 * and per-agent figures.
 */

export const TICKET_STATUSES = ["open", "assigned", "pending", "waiting", "resolved", "closed"] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];
const PRIORITIES: TicketPriority[] = ["critical", "high", "normal", "low"];

export class SupportError extends Error {
  readonly statusCode: number;
  constructor(message: string, statusCode = 422) {
    super(message);
    this.statusCode = statusCode;
  }
}

const num = (v: unknown) => Number(v ?? 0);
const round1 = (v: unknown) => (v === null || v === undefined ? null : Math.round(Number(v) * 10) / 10);

export class SupportService {
  /** `beside`: whether a reply can go out on WhatsApp from here, and what the customer's chat still waits for. */
  constructor(private readonly pool: Pool, private readonly beside?: ConversationService["besideTicket"]) {}

  /** The ticket, its conversation, and who / what it's about. */
  async get(tenantId: string, id: string) {
    const ticket = await withOrg(this.pool, tenantId, async (c) => {
      const t = (
        await c.query(
          `select t.*, cu.full_name as customer_name, cu.phone as customer_phone, o.order_number,
                  coalesce(u.full_name, u.email) as owner_name
             from tickets t
             left join customers cu on cu.id = t.customer_id and cu.organization_id = t.organization_id
             left join orders o on o.id = t.order_id and o.organization_id = t.organization_id
             left join users u on u.id = t.owner_id
               and exists (select 1 from memberships m
                            where m.user_id = u.id and m.organization_id = t.organization_id)
            where t.organization_id = $1 and t.id = $2`,
          [tenantId, id],
        )
      ).rows[0];
      if (!t) throw new SupportError("Ticket not found.", 404);
      const messages = (
        await c.query(
          `select m.id, m.body, m.internal, m.direction, m.channel, m.created_at, x.conversation_id, x.status as own_state, x.provider_message_id,
                  d.status as said from ticket_messages m
             left join conversation_messages x on x.id = m.conversation_message_id
             left join message_deliveries d on d.organization_id = x.organization_id and d.channel = x.channel and d.provider_message_id = x.provider_message_id
            where m.organization_id = $1 and m.ticket_id = $2 order by m.created_at`,
          [tenantId, id],
        )
      ).rows;
      return {
        id: t.id,
        subject: t.subject,
        type: t.type,
        priority: t.priority,
        status: t.status,
        ownerId: t.owner_id,
        ownerName: t.owner_name,
        customerId: t.customer_id,
        customerName: t.customer_name,
        customerPhone: t.customer_phone,
        orderId: t.order_id,
        orderNumber: t.order_number,
        slaDueAt: t.sla_due_at,
        escalated: t.escalated,
        firstResponseAt: t.first_response_at,
        reopenedCount: t.reopened_count,
        createdAt: t.created_at,
        resolvedAt: t.resolved_at,
        messages: messages.map((m) => ({
          id: m.id, body: m.body, internal: m.internal, direction: m.direction, channel: m.channel, createdAt: m.created_at,
          /** Sent from SATURN: what became of it, and where the conversation is. Null: only written down. */
          state: m.own_state ? stateOf(m.own_state, m.said) : null, conversationId: m.conversation_id,
        })),
      };
    });
    const beside = ticket.customerId && this.beside ? await this.beside(tenantId, ticket.customerId as string) : { canSend: false, chat: null };
    return { ...ticket, ...beside };
  }

  /** The list for the desk: open first by SLA, with customer and order. */
  async list(tenantId: string, filter: { status?: unknown; priority?: unknown; mine?: string | null }) {
    const status = typeof filter.status === "string" && filter.status ? filter.status : null;
    const priority = typeof filter.priority === "string" && filter.priority ? filter.priority : null;
    return withOrg(this.pool, tenantId, async (c) => {
      const { rows } = await c.query(
        `select t.id, t.subject, t.type, t.priority, t.status, t.sla_due_at, t.created_at, t.first_response_at,
                t.escalated, cu.full_name as customer_name, cu.phone as customer_phone, o.order_number,
                coalesce(u.full_name, u.email) as owner_name,
                (select m.body from ticket_messages m
                  where m.organization_id = t.organization_id and m.ticket_id = t.id
                  order by m.created_at limit 1) as first_message
           from tickets t
           left join customers cu on cu.id = t.customer_id and cu.organization_id = t.organization_id
           left join orders o on o.id = t.order_id and o.organization_id = t.organization_id
           left join users u on u.id = t.owner_id
             and exists (select 1 from memberships m
                          where m.user_id = u.id and m.organization_id = t.organization_id)
          where t.organization_id = $1
            and ($2::text is null or ($2 = 'active' and t.status not in ('resolved','closed')) or t.status = $2)
            and ($3::text is null or t.priority = $3)
            and ($4::uuid is null or t.owner_id = $4)
          order by case when t.status in ('resolved','closed') then 1 else 0 end, t.sla_due_at asc
          limit 300`,
        [tenantId, status, priority, filter.mine ?? null],
      );
      const now = Date.now();
      return rows.map((r) => ({
        id: r.id,
        subject: r.subject ?? (r.first_message ? String(r.first_message).slice(0, 80) : null),
        type: r.type,
        priority: r.priority,
        status: r.status,
        customerName: r.customer_name,
        customerPhone: r.customer_phone,
        orderNumber: r.order_number,
        ownerName: r.owner_name,
        createdAt: r.created_at,
        slaDueAt: r.sla_due_at,
        answered: r.first_response_at !== null,
        breached: !["resolved", "closed"].includes(r.status) && new Date(r.sla_due_at).getTime() < now,
      }));
    });
  }

  /** Moves a ticket. Reopening a resolved / closed ticket counts against first-contact resolution. */
  async setStatus(tenantId: string, id: string, status: unknown) {
    if (!(TICKET_STATUSES as readonly string[]).includes(status as string)) {
      throw new SupportError(`status must be one of: ${TICKET_STATUSES.join(", ")}.`);
    }
    return withOrg(this.pool, tenantId, async (c) => {
      const cur = (await c.query<{ status: string; priority: TicketPriority }>(
        "select status, priority from tickets where organization_id = $1 and id = $2 for update", [tenantId, id])).rows[0];
      if (!cur) throw new SupportError("Ticket not found.", 404);
      const reopening = ["resolved", "closed"].includes(cur.status) && !["resolved", "closed"].includes(status as string);
      await c.query(
        `update tickets set status = $3,
                resolved_at = case when $3 = 'resolved' then coalesce(resolved_at, now())
                                   when $4 then null else resolved_at end,
                closed_at = case when $3 = 'closed' then now() when $4 then null else closed_at end,
                reopened_count = reopened_count + case when $4 then 1 else 0 end,
                sla_due_at = case when $4 then now() + make_interval(hours => $5) else sla_due_at end
          where organization_id = $1 and id = $2`,
        [tenantId, id, status, reopening, SLA_HOURS[cur.priority] ?? 24],
      );
      return { id, status: status as TicketStatus, reopened: reopening };
    });
  }

  async setPriority(tenantId: string, id: string, priority: unknown) {
    if (!PRIORITIES.includes(priority as TicketPriority)) {
      throw new SupportError(`priority must be one of: ${PRIORITIES.join(", ")}.`);
    }
    return withOrg(this.pool, tenantId, async (c) => {
      const r = await c.query(
        `update tickets set priority = $3,
                sla_due_at = created_at + make_interval(hours => $4)
          where organization_id = $1 and id = $2 and status not in ('resolved','closed') returning id`,
        [tenantId, id, priority, SLA_HOURS[priority as TicketPriority]],
      );
      if (r.rowCount === 0) throw new SupportError("Ticket not found or already closed.", 404);
      return { id, priority };
    });
  }

  /** The CS manager view for tickets created in the range, plus the live backlog. */
  async metrics(tenantId: string, range: { from: string; to: string }) {
    return withOrg(this.pool, tenantId, async (c) => {
      const window = `t.organization_id = $1 and t.created_at >= $2::date and t.created_at < ($3::date + 1)`;
      const { rows: [m] } = await c.query(
        `select count(*) as created,
                count(*) filter (where t.status in ('resolved','closed')) as resolved,
                percentile_cont(0.5) within group (order by extract(epoch from t.first_response_at - t.created_at) / 60)
                  filter (where t.first_response_at is not null) as frt_p50,
                percentile_cont(0.9) within group (order by extract(epoch from t.first_response_at - t.created_at) / 60)
                  filter (where t.first_response_at is not null) as frt_p90,
                percentile_cont(0.5) within group (order by extract(epoch from t.resolved_at - t.created_at) / 3600)
                  filter (where t.resolved_at is not null) as res_p50,
                percentile_cont(0.9) within group (order by extract(epoch from t.resolved_at - t.created_at) / 3600)
                  filter (where t.resolved_at is not null) as res_p90,
                count(*) filter (where t.status in ('resolved','closed') and t.reopened_count = 0) as fcr
           from tickets t where ${window}`,
        [tenantId, range.from, range.to],
      );
      const { rows: [b] } = await c.query(
        `select count(*) filter (where status not in ('resolved','closed')) as backlog,
                count(*) filter (where status not in ('resolved','closed') and sla_due_at < now()) as breached,
                count(*) filter (where status not in ('resolved','closed') and sla_due_at >= now()
                                   and sla_due_at < now() + interval '2 hours') as at_risk,
                min(created_at) filter (where status not in ('resolved','closed') and first_response_at is null) as oldest_waiting
           from tickets where organization_id = $1`,
        [tenantId],
      );
      const { rows: agents } = await c.query(
        `select coalesce(u.full_name, u.email, '—') as name,
                count(*) as handled,
                count(*) filter (where t.status in ('resolved','closed')) as resolved,
                percentile_cont(0.5) within group (order by extract(epoch from t.first_response_at - t.created_at) / 60)
                  filter (where t.first_response_at is not null) as frt_p50,
                count(*) filter (where t.reopened_count > 0) as reopened
           from tickets t join users u on u.id = t.owner_id
          where ${window}
          group by 1 order by handled desc`,
        [tenantId, range.from, range.to],
      );
      const resolved = num(m.resolved);
      return {
        from: range.from,
        to: range.to,
        created: num(m.created),
        resolved,
        firstResponseMinutes: { p50: round1(m.frt_p50), p90: round1(m.frt_p90) },
        resolutionHours: { p50: round1(m.res_p50), p90: round1(m.res_p90) },
        firstContactResolutionRate: resolved > 0 ? Math.round((num(m.fcr) / resolved) * 1000) / 10 : null,
        backlog: num(b.backlog),
        slaBreached: num(b.breached),
        slaAtRisk: num(b.at_risk),
        oldestWaitingMinutes: b.oldest_waiting ? Math.round((Date.now() - new Date(b.oldest_waiting).getTime()) / 60_000) : null,
        agents: agents.map((a) => ({
          name: a.name,
          handled: num(a.handled),
          resolved: num(a.resolved),
          firstResponseP50Minutes: round1(a.frt_p50),
          reopened: num(a.reopened),
        })),
      };
    });
  }
}
