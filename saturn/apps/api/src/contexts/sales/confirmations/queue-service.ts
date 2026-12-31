import { currentPhoneAccess } from "../../../infrastructure/supabase/request-context";
import { addressProblems, AWAITING_ANSWER, type AddressProblem } from "@saturn/domain";
import type { Pool } from "pg";

import { withOrg } from "../../../infrastructure/supabase/with-org";
import { askedOfCustomer } from "../../finance/payments/collection-sql";
import { LOCK_TTL_SECONDS } from "../../support/work-locks/service";
import { CodError } from "../risk/service";

/**
 * The call queue over the confirmation tasks: who calls whom, and when.
 * What a call ends in is `ConfirmationService.answer`.
 * Design: docs/product/saturn-v2/CALL_QUEUE.md
 */

/** `mine`: taken by me. `free`: nobody's. `due`: may be called now. `decide`: calling won't help. */
export const QUEUE_FILTERS = ["mine", "free", "due", "later", "decide", "overdue", "all"] as const;
export type QueueFilter = (typeof QUEUE_FILTERS)[number];

/** `$1` organization, `$2` the person asking. A call that led nowhere has no next time: a person decides. */
const DECIDE = `(t.last_result is not null and t.next_attempt_at is null)`;
const FILTER_SQL: Record<QueueFilter, string> = {
  mine: `t.assigned_to = $2`,
  free: `t.assigned_to is null`,
  due: `not ${DECIDE} and (t.next_attempt_at is null or t.next_attempt_at <= now())`,
  later: `t.next_attempt_at > now()`,
  decide: DECIDE,
  overdue: `t.due_at < now()`,
  all: `true`,
};
const OPEN = `from cod_tasks t
   join orders o on o.organization_id = t.organization_id and o.id = t.order_id
   left join customers cu on cu.organization_id = o.organization_id and cu.id = o.customer_id
  where t.organization_id = $1 and ($2::uuid is null or true)
    and t.status in ('pending', 'needs_agent') and o.status = any($3::text[])`;

export interface QueueRow {
  taskId: string;
  orderId: string;
  orderNumber: string;
  orderStatus: string;
  customerName: string | null;
  /** Empty for roles that may not read customers. */
  phone: string;
  /** Their other numbers, for when the main one does not answer. */
  otherPhones: { phone: string; label: string | null }[];
  governorateCode: string | null;
  city: string | null;
  /** Street line as the customer wrote it. */
  address: string | null;
  /** What a courier would miss. Empty also when this person may not see the address. */
  addressProblems: AddressProblem[];
  /** To pay on delivery; 0 when the order is paid. */
  amountMinor: number;
  /** Paid before delivery. */
  paidMinor: number;
  currency: string;
  items: { name: string; sku: string; quantity: number }[];
  status: string;
  lastResult: string | null;
  attempts: number;
  unanswered: number;
  sends: number;
  lastSentAt: Date | null;
  /** What the provider reported about the last message; null when nothing was sent or it says nothing. */
  messageStatus: string | null;
  /** Why the last message did not go out, or did not arrive. */
  messageProblem: string | null;
  assignedTo: string | null;
  assignedName: string | null;
  nextCallAt: Date | null;
  dueAt: Date;
  createdAt: Date;
}

export interface CallRecord {
  id: string;
  result: string;
  channel: string;
  note: string | null;
  by: string | null;
  nextCallAt: Date | null;
  createdAt: Date;
}

/** What became of this customer's other orders, for the person calling them. */
export interface BuyerRecord {
  orders: number;
  delivered: number;
  /** Left the warehouse and came back: refused, or never reached. */
  returned: number;
  cancelled: number;
  /** Neither finished nor cancelled yet. */
  open: number;
  lastOrderAt: Date | null;
}

export class CallQueueService {
  constructor(private readonly pool: Pool) {}

  async list(
    tenantId: string,
    userId: string | null,
    input: { filter: QueueFilter; q?: string; page: number; pageSize: number; taskId?: string },
  ): Promise<{ rows: QueueRow[]; total: number; counts: Record<QueueFilter, number> }> {
    const q = input.q?.trim() ?? "";
    // "%" and "_" typed by a person are letters, not wildcards.
    const like = `%${q.replace(/[\\%_]/g, "\\$&")}%`;
    // Whoever may not read a phone may not find it out by searching either.
    const digits = currentPhoneAccess() === "full" ? q.replace(/\D/g, "").replace(/^0+/, "") : "";
    const base = [tenantId, userId, AWAITING_ANSWER];
    return withOrg(this.pool, tenantId, async (c) => {
      const counts = (await c.query<Record<QueueFilter, number>>(
        `select ${QUEUE_FILTERS.map((f) => `count(*) filter (where ${FILTER_SQL[f]})::int as "${f}"`).join(", ")} ${OPEN}`, base)).rows[0]!;
      const search = `and ${FILTER_SQL[input.filter]}
        and ($4 = '' or o.order_number ilike $5 or cu.full_name ilike $5
             or (length($6) >= 4 and (regexp_replace(cu.phone, '\\D', '', 'g') like '%' || $6 || '%'
                  or cu.id in (select cp.customer_id from customer_phones cp where cp.organization_id = $1 and cp.phone like '%' || $6 || '%'))))
        and ($7::uuid is null or t.id = $7)`;
      const params = [...base, q, like, digits, input.taskId ?? null];
      const total = (await c.query<{ n: number }>(`select count(*)::int as n ${OPEN} ${search}`, params)).rows[0]!.n;
      const { rows } = await c.query(
        `select t.id, t.order_id, o.order_number, o.status as order_status, cu.full_name, cu.phone, o.currency,
                ${askedOfCustomer("o", "p")},
                a.governorate_code, a.city, a.id as address_id, a.line1, a.line2,
                (select coalesce(jsonb_agg(jsonb_build_object('name', coalesce(pr.name_ar, pr.name_en, l.sku), 'sku', l.sku, 'quantity', l.quantity)
                                           order by l.id), '[]')
                   from order_lines l left join variants v on v.id = l.variant_id left join products pr on pr.id = v.product_id
                  where l.organization_id = t.organization_id and l.order_id = o.id) as items,
                (select coalesce(jsonb_agg(jsonb_build_object('phone', cp.phone, 'label', cp.label) order by cp.created_at), '[]')
                   from customer_phones cp where cp.organization_id = $1 and cp.customer_id = cu.id and cp.phone <> cu.phone) as other_phones,
                t.status, t.last_result, t.attempts, t.unanswered, t.sends, t.last_sent_at, t.assigned_to, d.status as message_status,
                coalesce(t.last_send_error, case when d.status = 'failed' then coalesce(d.error_detail, '') end) as message_problem,
                app_member_name(t.organization_id, t.assigned_to) as assigned_name,
                t.next_attempt_at, t.due_at, t.created_at
           ${OPEN.replace("  where", "   left join addresses a on a.id = o.address_id\n   left join lateral (select * from payments c where c.organization_id = o.organization_id and c.order_id = o.id and c.method = 'cod' order by c.id limit 1) p on true\n   left join message_deliveries d on d.organization_id = t.organization_id and d.provider_message_id = t.last_message_id and d.channel = t.last_channel\n  where")} ${search}
          order by ${DECIDE} desc, coalesce(t.next_attempt_at, t.created_at), t.id
          limit $8 offset $9`,
        [...params, input.pageSize, (input.page - 1) * input.pageSize]);
      return {
        counts, total,
        rows: rows.map((r) => ({
          taskId: r.id, orderId: r.order_id, orderNumber: r.order_number, orderStatus: r.order_status,
          customerName: r.full_name, phone: r.phone ?? "", otherPhones: r.other_phones, governorateCode: r.governorate_code, city: r.city,
          address: [r.line1, r.line2].filter(Boolean).join("، ") || null,
          addressProblems: r.address_id ? addressProblems({ governorateCode: r.governorate_code, city: r.city, line1: r.line1, line2: r.line2 }) : [],
          amountMinor: Number(r.amount_minor), paidMinor: Number(r.paid_minor), currency: r.currency, items: r.items,
          status: r.status, lastResult: r.last_result, attempts: r.attempts, unanswered: r.unanswered,
          sends: r.sends, lastSentAt: r.last_sent_at, messageStatus: r.message_status, messageProblem: r.message_problem, assignedTo: r.assigned_to, assignedName: r.assigned_name,
          nextCallAt: r.next_attempt_at, dueAt: r.due_at, createdAt: r.created_at,
        })),
      };
    });
  }

  /**
   * Gives this person their next customer: their own that may be called now,
   * then promised callbacks, then customers automatic messages gave up on,
   * then the oldest. Two people asking at once never get the same one.
   */
  async takeNext(tenantId: string, userId: string): Promise<string | null> {
    return withOrg(this.pool, tenantId, async (c) => {
      const { rows } = await c.query<{ id: string }>(
        `update cod_tasks set assigned_to = $2,
                assigned_at = case when assigned_to = $2 then assigned_at else now() end
          where id = (
            select t.id from cod_tasks t
              join orders o on o.organization_id = t.organization_id and o.id = t.order_id and o.status = 'validated'
             where t.organization_id = $1 and t.status in ('pending', 'needs_agent')
               and (t.assigned_to is null or t.assigned_to = $2) and ${FILTER_SQL.due}
               and not exists (select 1 from work_locks w
                                where w.organization_id = $1 and w.object_type = 'cod_task' and w.object_id = t.id
                                  and w.user_id <> $2 and w.heartbeat_at > now() - make_interval(secs => $3))
             order by (t.assigned_to is not null) desc, t.next_attempt_at nulls last, (t.status = 'needs_agent') desc, t.created_at, t.id
             limit 1 for update of t skip locked)
          returning id`,
        [tenantId, userId, LOCK_TTL_SECONDS]);
      return rows[0]?.id ?? null;
    });
  }

  /**
   * Gives a customer to someone, or to nobody (`to` null). `from` is the owner
   * the person saw: if it changed meanwhile, nothing happens.
   */
  async assign(
    tenantId: string,
    taskId: string,
    input: { to: string | null; from: string | null; by: string | null; manager: boolean },
  ): Promise<{ taskId: string; from: string | null; to: string | null }> {
    const { to, from, by } = input;
    const own = (to === by || to === null) && (from === null || from === by) && by !== null;
    if (!own && !input.manager) throw new CodError("Only a manager can move a customer from or to someone else.", 403);
    return withOrg(this.pool, tenantId, async (c) => {
      if (to !== null) {
        const able = await c.query(
          `select 1 from memberships m
             join roles r on r.organization_id = m.organization_id and r.name = m.role
             join role_permissions rp on rp.organization_id = r.organization_id and rp.role_id = r.id and rp.permission_key = 'orders:update'
            where m.organization_id = $1 and m.user_id = $2 and m.active`, [tenantId, to]);
        if (!able.rowCount) throw new CodError("This person can't call customers: they are not active, or their role can't change orders.");
      }
      const { rowCount } = await c.query(
        `update cod_tasks set assigned_to = $3, assigned_at = case when $3::uuid is null then null else now() end
          where organization_id = $1 and id = $2 and status in ('pending', 'needs_agent') and assigned_to is not distinct from $4`,
        [tenantId, taskId, to, from]);
      if (!rowCount) {
        const exists = await c.query(`select 1 from cod_tasks where organization_id = $1 and id = $2`, [tenantId, taskId]);
        throw exists.rowCount
          ? new CodError("Someone else took or answered this one meanwhile.", 409)
          : new CodError("Confirmation task not found.", 404);
      }
      return { taskId, from, to };
    });
  }

  /** People who may be given customers, with how many each has now. */
  async callers(tenantId: string): Promise<{ userId: string; name: string | null; open: number }[]> {
    return withOrg(this.pool, tenantId, async (c) =>
      (await c.query(
        `select m.user_id, app_member_name(m.organization_id, m.user_id) as name,
                (select count(*)::int from cod_tasks t
                  where t.organization_id = m.organization_id and t.assigned_to = m.user_id and t.status in ('pending', 'needs_agent')) as open
           from memberships m
           join roles r on r.organization_id = m.organization_id and r.name = m.role
          where m.organization_id = $1 and m.active
            and exists (select 1 from role_permissions rp where rp.organization_id = r.organization_id and rp.role_id = r.id and rp.permission_key = 'orders:update')
          order by 2`, [tenantId])).rows.map((r) => ({ userId: r.user_id, name: r.name, open: r.open })));
  }

  /** The calls made about an order's confirmation, newest first. */
  async calls(tenantId: string, taskId: string): Promise<CallRecord[]> {
    return withOrg(this.pool, tenantId, async (c) =>
      (await c.query(
        `select a.id, a.outcome, a.channel, a.response, app_member_name(a.organization_id, a.actor_id) as by, a.next_attempt_at, a.created_at
           from cod_attempts a where a.organization_id = $1 and a.task_id = $2 order by a.created_at desc, a.id limit 100`,
        [tenantId, taskId])).rows.map((r) => ({
        id: r.id, result: r.outcome, channel: r.channel, note: r.response, by: r.by, nextCallAt: r.next_attempt_at, createdAt: r.created_at,
      })));
  }

  /**
   * The customer's other orders by how they ended. Null when the task is
   * unknown or the reader's role may not read customers.
   */
  async buyer(tenantId: string, taskId: string): Promise<BuyerRecord | null> {
    return withOrg(this.pool, tenantId, async (c) => {
      const { rows } = await c.query(
        `select count(x.id)::int as orders,
                count(x.id) filter (where x.status in ('delivered', 'closed') and not x.came_back)::int as delivered,
                count(x.id) filter (where x.status in ('returned_to_sender', 'closed') and x.came_back)::int as returned,
                count(x.id) filter (where x.status = 'cancelled')::int as cancelled,
                max(x.created_at) as last_order_at
           from cod_tasks t
           join orders o on o.organization_id = t.organization_id and o.id = t.order_id
           join customers cu on cu.organization_id = o.organization_id and cu.id = o.customer_id
           left join lateral (
             select r.id, r.status, r.created_at,
                    r.status = 'returned_to_sender' or (r.status = 'closed' and exists (
                      select 1 from order_events e
                       where e.organization_id = r.organization_id and e.order_id = r.id and e.to_status = 'returned_to_sender')) as came_back
               from orders r
              where r.organization_id = o.organization_id and r.customer_id = cu.id and r.id <> o.id) x on true
          where t.organization_id = $1 and t.id = $2
          group by cu.id`,
        [tenantId, taskId]);
      const r = rows[0];
      if (!r) return null;
      return {
        orders: r.orders, delivered: r.delivered, returned: r.returned, cancelled: r.cancelled,
        open: r.orders - r.delivered - r.returned - r.cancelled, lastOrderAt: r.last_order_at,
      };
    });
  }
}
