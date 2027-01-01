import { createHash } from "node:crypto";

import { currentPhoneAccess, runAsServer } from "../../../infrastructure/supabase/request-context";
import { addressProblems, AWAITING_ANSWER, DEFAULT_QUEUE_RULES, planMoves, queueRulesProblem, type AddressProblem, type MoveHow, type QueueRules } from "@saturn/domain";
import type { Pool, PoolClient } from "pg";

import { withOrg } from "../../../infrastructure/supabase/with-org";
import { writeAudit } from "../../platform/audit/pg";
import { askedOfCustomer } from "../../finance/payments/collection-sql";
import { LOCK_TTL_SECONDS } from "../../support/work-locks/service";
import { latinDigits } from "../orders/window";
import { CodError } from "../risk/service";

/**
 * The call queue over the confirmation tasks: who calls whom, and when.
 * What a call ends in is `ConfirmationService.answer`.
 * Design: docs/product/saturn-v2/CALL_QUEUE.md
 */

/** `mine`: taken by me. `free`: nobody's. `due`: may be called now. `late`: a promised call that did not happen. `decide`: calling won't help. */
export const QUEUE_FILTERS = ["mine", "free", "due", "late", "later", "decide", "overdue", "all"] as const;
export type QueueFilter = (typeof QUEUE_FILTERS)[number];

/** `$1` organization, `$2` the person asking. A call that led nowhere has no next time: a person decides. */
const DECIDE = `(t.last_result is not null and t.next_attempt_at is null)`;
/** The customer was promised a call, and this many minutes later nobody made it. */
const LATE_AFTER_MINUTES = 15;
const PROMISED = `(t.last_result = 'call_back')`;
const LATE = `(${PROMISED} and t.next_attempt_at < now() - interval '${LATE_AFTER_MINUTES} minutes')`;
const FILTER_SQL: Record<QueueFilter, string> = {
  mine: `t.assigned_to = $2`,
  free: `t.assigned_to is null`,
  due: `not ${DECIDE} and (t.next_attempt_at is null or t.next_attempt_at <= now())`,
  late: LATE,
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
/** One customer has one caller: whatever they ordered twice stays together. An order without a customer stands alone. */
const WHO = (task = "t", order = "o") => `coalesce(${order}.customer_id, ${task}.id)`;
/** Somebody has this question open on their screen. `$n`: seconds a silent screen still counts. */
const LIVE_LOCK = (task: string, ttl: string) => `select w.user_id from work_locks w
  where w.organization_id = ${task}.organization_id and w.object_type = 'cod_task' and w.object_id = ${task}.id
    and w.heartbeat_at > now() - make_interval(secs => ${ttl})`;
const LAST_CALL = (task: string) => `(select max(a.created_at) from cod_attempts a where a.organization_id = ${task}.organization_id and a.task_id = ${task}.id)`;
/** Writes down what was done, saved together with it or not at all. */
type Note<T> = (c: PoolClient, done: T) => Promise<void>;
export interface Taken { taskId: string; from: string[] }
export interface Assigned { taskId: string; from: string | null; to: string | null; orders: number }
export const QUEUE_RULES = "confirmations.queue_rules";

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
  /** Goods after discount, and what delivery costs the customer. */
  totalMinor: number;
  shippingMinor: number;
  tags: { name: string; tone: string }[];
  /** What colleagues wrote on the order, newest first. */
  notes: { note: string; by: string | null; at: string }[];
  /** This customer's other orders that wait for an answer too. */
  alsoWaiting: { taskId: string; orderNumber: string; assignedTo: string | null; assignedName: string | null }[];
}

export interface TeamMember {
  userId: string;
  name: string | null;
  /** Orders waiting for an answer that are theirs. */
  open: number;
  due: number;
  late: number;
  decide: number;
  /** The order they have open right now. */
  onCall: string | null;
  callsToday: number;
  confirmedToday: number;
  cancelledToday: number;
  lastCallAt: Date | null;
}
export interface Team {
  people: TeamMember[];
  /** Nobody's. Null for someone who only sees their own line. */
  free: { open: number; due: number; late: number } | null;
}

export interface MoveInput {
  /** Whose customers move; null: nobody's. Not used with `taskIds`. */
  from: string | null;
  /** Exactly these, whoever has them. */
  taskIds?: string[];
  to: string[];
  how: MoveHow;
  /** Also customers who were already called. */
  started: boolean;
  /** Only say what would happen. */
  preview: boolean;
  /** `seen` of the preview: if other orders would move now, or have another owner, it must be looked at again. */
  seen?: string;
}
export interface MoveResult {
  customers: number;
  orders: number;
  /** Customers of the giver (or chosen) before moving. */
  total: number;
  /** Why the others stay. */
  stayed: { onCall: number; started: number; already: number };
  people: { userId: string; name: string | null; before: number; after: number }[];
  /** Which orders move, and who had them. */
  seen: string;
  /** Per giver and receiver. */
  moved: { from: string | null; to: string; taskIds: string[] }[];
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
  constructor(
    private readonly pool: Pool,
    private readonly deps: { rules?: (tenantId: string) => Promise<unknown> } = {},
  ) {}

  /** What this business chose; anything unreadable counts as not chosen. */
  async rules(tenantId: string): Promise<QueueRules> {
    const chosen = await this.deps.rules?.(tenantId);
    return chosen && !queueRulesProblem(chosen) ? (chosen as QueueRules) : DEFAULT_QUEUE_RULES;
  }

  /**
   * Handing out runs one at a time per business: two people can't each get one
   * order of the same customer. When the database had to stop one of two that
   * waited for each other, nothing was saved, and it is done again.
   */
  private async alone<T>(tenantId: string, work: (c: PoolClient) => Promise<T>): Promise<T> {
    for (let tries = 1; ; tries++) {
      try {
        return await withOrg(this.pool, tenantId, async (c) => {
          await c.query("select pg_advisory_xact_lock(hashtextextended('call-queue:' || $1::text, 0))", [tenantId]);
          return work(c);
        });
      } catch (error) {
        if ((error as { code?: string }).code !== "40P01" || tries >= 3) throw error;
      }
    }
  }

  async list(
    tenantId: string,
    userId: string | null,
    input: {
      filter: QueueFilter; q?: string; page: number; pageSize: number; taskId?: string;
      /** A person, or "none". */
      owner?: string; result?: string; governorate?: string;
      /** Whether the reader may know customers: notes and their other orders say things about a person. */
      people?: boolean;
    },
  ): Promise<{ rows: QueueRow[]; total: number; counts: Record<QueueFilter, number> }> {
    const q = latinDigits(input.q?.trim() ?? "");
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
        and ($7::uuid is null or t.id = $7)
        and ($8::text is null or case when $8 = 'none' then t.assigned_to is null else t.assigned_to::text = $8 end)
        and ($9::text is null or case when $9 = 'never' then t.last_result is null else t.last_result = $9 end)
        and ($10::text is null or exists (select 1 from addresses ga where ga.organization_id = o.organization_id and ga.id = o.address_id and ga.governorate_code = $10))`;
      const params = [...base, q, like, digits, input.taskId ?? null, input.owner ?? null, input.result ?? null, input.governorate ?? null];
      const total = (await c.query<{ n: number }>(`select count(*)::int as n ${OPEN} ${search}`, params)).rows[0]!.n;
      const order = `order by ${DECIDE} desc, ${LATE} desc, coalesce(t.next_attempt_at, t.created_at), t.id`;
      const { rows } = await c.query(
        // The page first, its details after: far pages stay fast.
        `with page as materialized (select t.id ${OPEN} ${search} ${order} limit $11 offset $12)
         select t.id, t.order_id, o.order_number, o.status as order_status, cu.full_name, cu.phone, o.currency,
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
                t.next_attempt_at, t.due_at, t.created_at, o.total_minor, o.shipping_fee_minor,
                (select coalesce(jsonb_agg(jsonb_build_object('name', g.name, 'tone', g.tone) order by g.name), '[]')
                   from order_tags ot join tags g on g.id = ot.tag_id where ot.organization_id = $1 and ot.order_id = o.id) as tags,
                (select coalesce(jsonb_agg(n order by n.at desc), '[]') from (
                   select e.note, app_member_name(e.organization_id, e.actor_id) as by, e.created_at as at from order_events e
                    where e.organization_id = $1 and e.order_id = o.id and e.event_type = 'note' and e.actor_type = 'user' and e.note is not null
                    order by e.created_at desc limit 3) n) as notes,
                (select coalesce(jsonb_agg(jsonb_build_object('taskId', t2.id, 'orderNumber', o2.order_number, 'assignedTo', t2.assigned_to,
                                                              'assignedName', app_member_name(t2.organization_id, t2.assigned_to)) order by t2.created_at), '[]')
                   from orders o2 join cod_tasks t2 on t2.organization_id = o2.organization_id and t2.order_id = o2.id and t2.status in ('pending', 'needs_agent')
                  where o2.organization_id = $1 and o2.customer_id = o.customer_id and o2.id <> o.id and o2.status = any($3::text[])) as also_waiting
           ${OPEN.replace("  where", "   left join addresses a on a.id = o.address_id\n   left join lateral (select * from payments c where c.organization_id = o.organization_id and c.order_id = o.id and c.method = 'cod' order by c.id limit 1) p on true\n   left join message_deliveries d on d.organization_id = t.organization_id and d.provider_message_id = t.last_message_id and d.channel = t.last_channel\n  where")} and t.id in (select id from page)
          ${order}`,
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
          totalMinor: Number(r.total_minor), shippingMinor: Number(r.shipping_fee_minor), tags: r.tags,
          notes: input.people ? r.notes : [], alsoWaiting: input.people ? r.also_waiting : [],
        })),
      };
    });
  }

  /**
   * Gives this person their next customer: their own that may be called now,
   * then promised calls, then other planned ones, then customers automatic
   * messages gave up on, then the oldest. Everything that customer waits for
   * comes along. A customer someone else has, or is talking to, is not given;
   * one left alone for a day is, whole, so that no order waits for an absent colleague.
   * `from`: who had part of it. `record` writes the audit in the same transaction.
   */
  async takeNext(tenantId: string, userId: string, record?: Note<Taken>): Promise<Taken | null> {
    return this.alone(tenantId, async (c) => {
      const { rows } = await c.query<{ id: string; who: string; free: boolean }>(
        `select t.id, ${WHO()} as who, t.assigned_to is null as free from cod_tasks t
           join orders o on o.organization_id = t.organization_id and o.id = t.order_id and o.status = 'validated'
          where t.organization_id = $1 and t.status in ('pending', 'needs_agent')
            and (t.assigned_to is null or t.assigned_to = $2) and ${FILTER_SQL.due}
            and not exists (${LIVE_LOCK("t", "$3")} and w.user_id <> $2)
            and (o.customer_id is null or not exists (
              select 1 from orders o2 join cod_tasks t2 on t2.organization_id = o2.organization_id and t2.order_id = o2.id and t2.status in ('pending', 'needs_agent')
               where o2.organization_id = $1 and o2.customer_id = o.customer_id and o2.id <> o.id and o2.status = any($4::text[])
                 and ((t.assigned_to is null and t2.assigned_to <> $2 and greatest(t2.assigned_at, t2.next_attempt_at, ${LAST_CALL("t2")}) > now() - interval '1 day')
                      or exists (${LIVE_LOCK("t2", "$3")} and w.user_id <> $2))))
          order by (t.assigned_to is not null) desc, ${PROMISED} desc nulls last, t.next_attempt_at nulls last, (t.status = 'needs_agent') desc, t.created_at, t.id
          limit 1 for update of t skip locked`,
        [tenantId, userId, LOCK_TTL_SECONDS, AWAITING_ANSWER]);
      const [found] = rows;
      if (!found) return null;
      const along = (await c.query<{ id: string; was: string | null }>(
        `select t.id, t.assigned_to as was from cod_tasks t join orders o on o.organization_id = t.organization_id and o.id = t.order_id
          where t.organization_id = $1 and t.status in ('pending', 'needs_agent') and o.status = any($4::text[]) and (t.id = $3 or o.customer_id = $5)
            and (t.assigned_to is null or ($6 and t.assigned_to <> $2)) order by t.id for update of t`,
        [tenantId, userId, found.id, AWAITING_ANSWER, found.who, found.free])).rows;
      await c.query("update cod_tasks set assigned_to = $2, assigned_at = now() where organization_id = $1 and id = any($3::uuid[])", [tenantId, userId, along.map((a) => a.id)]);
      const taken = { taskId: found.id, from: [...new Set(along.flatMap((a) => a.was ?? []))] };
      await record?.(c, taken);
      return taken;
    });
  }

  /**
   * Gives a customer, with everything they wait for, to someone or to nobody
   * (`to` null). `from` is the owner the person saw: if it changed meanwhile,
   * nothing happens.
   */
  async assign(
    tenantId: string,
    taskId: string,
    input: { to: string | null; from: string | null; by: string | null; manager: boolean },
    record?: Note<Assigned>,
  ): Promise<Assigned> {
    const { to, from, by } = input;
    const own = (to === by || to === null) && (from === null || from === by) && by !== null;
    if (!own && !input.manager) throw new CodError("Only a manager can move a customer from or to someone else.", 403);
    return this.alone(tenantId, async (c) => {
      if (to !== null) await this.assertCanCall(c, tenantId, [to]);
      const task = (await c.query<{ open: boolean; assigned_to: string | null; customer_id: string | null }>(
        `select t.status in ('pending', 'needs_agent') as open, t.assigned_to, o.customer_id
           from cod_tasks t join orders o on o.organization_id = t.organization_id and o.id = t.order_id
          where t.organization_id = $1 and t.id = $2 for update of t`, [tenantId, taskId])).rows[0];
      if (!task) throw new CodError("Confirmation task not found.", 404);
      if (!task.open || task.assigned_to !== from) throw new CodError("Someone else took or answered this one meanwhile.", 409, "call-taken");
      const others = (await c.query<{ id: string; assigned_to: string | null; live: string | null }>(
        `select t.id, t.assigned_to, (${LIVE_LOCK("t", "$4")} limit 1) as live from cod_tasks t join orders o on o.organization_id = t.organization_id and o.id = t.order_id
          where t.organization_id = $1 and o.customer_id = $2 and t.id <> $3 and t.status in ('pending', 'needs_agent') and o.status = any($5::text[])
          order by t.id for update of t`, [tenantId, task.customer_id, taskId, LOCK_TTL_SECONDS, AWAITING_ANSWER])).rows;
      if (others.some((o) => o.live !== null && o.live !== by)) throw new CodError("A colleague is talking to this customer about another order.", 409, "customer-busy");
      if (to !== null && !input.manager && others.some((o) => o.assigned_to !== null && o.assigned_to !== to)) {
        throw new CodError("A colleague already has another order of this customer.", 409, "customer-taken");
      }
      // Giving back gives back what was theirs; taking brings everything.
      const along = others.filter((o) => (to === null ? o.assigned_to === from : o.assigned_to !== to)).map((o) => o.id);
      const moved = await c.query(
        `update cod_tasks set assigned_to = $3, assigned_at = case when $3::uuid is null then null else now() end where organization_id = $1 and id = any($2::uuid[])`,
        [tenantId, [taskId, ...along], to]);
      const assigned = { taskId, from, to, orders: moved.rowCount! };
      await record?.(c, assigned);
      return assigned;
    });
  }

  private async assertCanCall(c: PoolClient, tenantId: string, people: string[]): Promise<void> {
    const able = await c.query(
      `select distinct m.user_id from memberships m
         join roles r on r.organization_id = m.organization_id and r.name = m.role
         join role_permissions rp on rp.organization_id = r.organization_id and rp.role_id = r.id and rp.permission_key = 'orders:update'
        where m.organization_id = $1 and m.user_id = any($2::uuid[]) and m.active`, [tenantId, people]);
    if (able.rowCount !== people.length) throw new CodError("This person can't call customers: they are not active, or their role can't change orders.", 422, "cannot-call");
  }

  /**
   * Moves many customers at once, or only says what would happen. A customer
   * somebody has open right now stays. Untouched customers go first.
   */
  async move(tenantId: string, input: MoveInput, record?: Note<MoveResult>): Promise<MoveResult> {
    const { from, how, preview } = input;
    const to = [...new Set(input.to)];
    const chosen = input.taskIds ? [...new Set(input.taskIds)] : null;
    if (to.length === 0) throw new CodError("Choose who receives the customers.");
    if (!chosen && from !== null && to.includes(from)) throw new CodError("Giver and receiver must be different people.");
    if (how.kind === "balance" && (chosen || from === null)) throw new CodError("Evening out needs one person to take from.");
    return this.alone(tenantId, async (c) => {
      await this.assertCanCall(c, tenantId, to);
      const { rows } = await c.query<{ id: string; who: string; assigned_to: string | null; started: boolean; live: boolean }>(
        `select t.id, ${WHO()} as who, t.assigned_to, t.attempts > 0 as started, exists (${LIVE_LOCK("t", "$2")}) as live
           from cod_tasks t join orders o on o.organization_id = t.organization_id and o.id = t.order_id
          where t.organization_id = $1 and t.status in ('pending', 'needs_agent') and o.status = any($3::text[])
            and ${WHO()} in (select ${WHO("tx", "ox")} from cod_tasks tx join orders ox on ox.organization_id = tx.organization_id and ox.id = tx.order_id
                              where tx.organization_id = $1 and tx.status in ('pending', 'needs_agent') and ox.status = any($3::text[])
                                and case when $4::uuid[] is null then tx.assigned_to is not distinct from $5::uuid else tx.id = any($4::uuid[]) end)
          order by coalesce(t.next_attempt_at, t.created_at), t.id ${preview ? "" : "for update of t"}`,
        [tenantId, LOCK_TTL_SECONDS, AWAITING_ANSWER, chosen, from]);
      const customers = new Map<string, typeof rows>();
      for (const r of rows) customers.set(r.who, [...(customers.get(r.who) ?? []), r]);
      const stayed = { onCall: 0, started: 0, already: 0 };
      const movable: string[] = [];
      const begun: string[] = [];
      for (const [who, tasks] of customers) {
        if (tasks.some((t) => t.live)) stayed.onCall++;
        // Chosen by hand and already with a receiver: sending it twice changes nothing.
        else if (chosen && tasks.every((t) => t.assigned_to !== null && to.includes(t.assigned_to) && t.assigned_to === tasks[0]!.assigned_to)) stayed.already++;
        else if (!tasks.some((t) => t.started)) movable.push(who);
        else if (input.started) begun.push(who);
        else stayed.started++;
      }
      const givers = from !== null && !chosen ? [from] : [];
      const load = new Map((await c.query<{ user_id: string; name: string | null; load: number }>(
        `select p.user_id, app_member_name($1, p.user_id) as name,
                (select count(distinct ${WHO()})::int from cod_tasks t join orders o on o.organization_id = t.organization_id and o.id = t.order_id
                  where t.organization_id = $1 and t.assigned_to = p.user_id and t.status in ('pending', 'needs_agent') and o.status = any($3::text[])) as load
           from unnest($2::uuid[]) as p(user_id)`, [tenantId, [...givers, ...to], AWAITING_ANSWER])).rows.map((r) => [r.user_id, r]));
      const moves = planMoves([...movable, ...begun], customers.size, to.map((userId) => ({ userId, load: load.get(userId)!.load })), how);
      // Exactly the customers that were shown, from and to exactly those people, or nothing.
      const seen = createHash("sha256")
        .update(moves.flatMap((m) => customers.get(m.customer)!.map((t) => `${t.id}:${t.assigned_to ?? ""}`)).sort().join())
        .update(`>${[...to].sort().join()}`).digest("base64url");
      if (!preview && input.seen !== seen) throw new CodError("This changed meanwhile. Look at the result again.", 409, "move-changed");
      const change = new Map<string, number>();
      const taskIds: string[] = [];
      const receivers: string[] = [];
      const moved = new Map<string, MoveResult["moved"][number]>();
      for (const m of moves) {
        const tasks = customers.get(m.customer)!;
        for (const owner of new Set(tasks.map((t) => t.assigned_to))) if (owner && owner !== m.to) change.set(owner, (change.get(owner) ?? 0) - 1);
        if (!tasks.some((t) => t.assigned_to === m.to)) change.set(m.to, (change.get(m.to) ?? 0) + 1);
        for (const t of tasks) if (t.assigned_to !== m.to) {
          taskIds.push(t.id);
          receivers.push(m.to);
          const key = `${t.assigned_to}:${m.to}`;
          if (!moved.has(key)) moved.set(key, { from: t.assigned_to, to: m.to, taskIds: [] });
          moved.get(key)!.taskIds.push(t.id);
        }
      }
      if (!preview && taskIds.length > 0) {
        await c.query(
          `update cod_tasks t set assigned_to = m.receiver, assigned_at = now()
             from unnest($2::uuid[], $3::uuid[]) as m(id, receiver) where t.organization_id = $1 and t.id = m.id`, [tenantId, taskIds, receivers]);
      }
      const result: MoveResult = {
        customers: moves.length, orders: taskIds.length, total: customers.size, stayed, seen, moved: [...moved.values()],
        people: [...load.values()].map((p) => ({ userId: p.user_id, name: p.name, before: p.load, after: p.load + (change.get(p.user_id) ?? 0) })),
      };
      if (!preview) await record?.(c, result);
      return result;
    });
  }

  /** Who has what, who is behind, and what everybody did today (Cairo). `only`: just this person's line. */
  async team(tenantId: string, only: string | null): Promise<Team> {
    return withOrg(this.pool, tenantId, async (c) => {
      const params = [tenantId, only, AWAITING_ANSWER, LOCK_TTL_SECONDS];
      const { rows } = await c.query(
        `with open as (
           select t.assigned_to, count(*)::int as open, count(*) filter (where ${FILTER_SQL.due})::int as due,
                  count(*) filter (where ${LATE})::int as late, count(*) filter (where ${DECIDE})::int as decide
             from cod_tasks t join orders o on o.organization_id = t.organization_id and o.id = t.order_id
            where t.organization_id = $1 and t.status in ('pending', 'needs_agent') and o.status = any($3::text[])
            group by 1),
         today as (
           select a.actor_id, count(*)::int as calls, count(*) filter (where a.outcome = 'confirmed')::int as confirmed,
                  count(*) filter (where a.outcome = 'cancelled')::int as cancelled, max(a.created_at) as last_at
             from cod_attempts a
            where a.organization_id = $1 and a.actor_id is not null
              and a.created_at >= date_trunc('day', now() at time zone 'Africa/Cairo') at time zone 'Africa/Cairo'
            group by 1),
         callers as (
           select m.user_id from memberships m join roles r on r.organization_id = m.organization_id and r.name = m.role
            where m.organization_id = $1 and m.active
              and exists (select 1 from role_permissions rp where rp.organization_id = r.organization_id and rp.role_id = r.id and rp.permission_key = 'orders:update'))
         select p.user_id, app_member_name($1, p.user_id) as name, coalesce(o.open, 0) as open, coalesce(o.due, 0) as due, coalesce(o.late, 0) as late,
                coalesce(o.decide, 0) as decide, coalesce(d.calls, 0) as calls, coalesce(d.confirmed, 0) as confirmed, coalesce(d.cancelled, 0) as cancelled, d.last_at,
                (select ord.order_number from work_locks w join cod_tasks t on t.organization_id = w.organization_id and t.id = w.object_id
                   join orders ord on ord.organization_id = t.organization_id and ord.id = t.order_id
                  where w.organization_id = $1 and w.object_type = 'cod_task' and w.user_id = p.user_id and w.heartbeat_at > now() - make_interval(secs => $4)
                  order by w.started_at desc limit 1) as on_call
           from (select user_id from callers union select assigned_to from open where assigned_to is not null union select actor_id from today) p
           left join open o on o.assigned_to = p.user_id left join today d on d.actor_id = p.user_id
          where $2::uuid is null or p.user_id = $2
          order by coalesce(o.late, 0) desc, coalesce(o.open, 0) desc, 2, 1`, params);
      const free = only ? null : (await c.query<{ open: number; due: number; late: number }>(
        `select count(*)::int as open, count(*) filter (where ${FILTER_SQL.due})::int as due, count(*) filter (where ${LATE})::int as late
           from cod_tasks t join orders o on o.organization_id = t.organization_id and o.id = t.order_id
          where t.organization_id = $1 and t.assigned_to is null and t.status in ('pending', 'needs_agent') and o.status = any($2::text[])`, [tenantId, AWAITING_ANSWER])).rows[0]!;
      return {
        free,
        people: rows.map((r) => ({
          userId: r.user_id, name: r.name, open: r.open, due: r.due, late: r.late, decide: r.decide, onCall: r.on_call,
          callsToday: r.calls, confirmedToday: r.confirmed, cancelledToday: r.cancelled, lastCallAt: r.last_at,
        })),
      };
    });
  }

  private async noteGivenBack(c: PoolClient, tenantId: string, back: { id: string; was: string }[], why: object): Promise<void> {
    for (const t of back) {
      await writeAudit(c, {
        tenantId, actorType: "system", actorId: null, action: "confirmation.given_back_idle", objectType: "cod_task", objectId: t.id,
        before: { assignedTo: t.was }, after: { assignedTo: null, ...why },
      });
    }
  }

  /**
   * Leaving the team gives a person's customers back; one handed to them in
   * that same moment is given back here.
   */
  private async giveBackFromGone(problem: (organizationId: string, error: unknown) => void): Promise<number> {
    const gone = `t.assigned_to is not null and t.status in ('pending', 'needs_agent') and not exists (
      select 1 from memberships m join roles r on r.organization_id = m.organization_id and r.name = m.role
        join role_permissions rp on rp.organization_id = r.organization_id and rp.role_id = r.id and rp.permission_key = 'orders:update'
       where m.organization_id = t.organization_id and m.user_id = t.assigned_to and m.active)`;
    let n = 0;
    for (const { organization_id: org } of (await this.pool.query<{ organization_id: string }>(`select distinct t.organization_id from cod_tasks t where ${gone}`)).rows) {
      try {
        n += await this.alone(org, async (c) => {
          await c.query(`select 1 from orders o where o.organization_id = $1 and o.id in (select t.order_id from cod_tasks t where t.organization_id = $1 and ${gone}) order by o.id for key share`, [org]);
          const left = (await c.query<{ id: string; was: string }>(`select t.id, t.assigned_to as was from cod_tasks t where t.organization_id = $1 and ${gone} order by t.id for update of t`, [org])).rows;
          await c.query("update cod_tasks set assigned_to = null, assigned_at = null where organization_id = $1 and id = any($2::uuid[])", [org, left.map((t) => t.id)]);
          await this.noteGivenBack(c, org, left, { left: true });
          return left.length;
        });
      } catch (error) {
        problem(org, error);
      }
    }
    return n;
  }

  /**
   * Customers whose time came and whom their caller did not touch for the
   * chosen hours go back to everyone. Only where the business chose hours;
   * a customer with anything recent, planned or waiting for a decision stays with their caller.
   */
  async giveBackIdle(problem: (organizationId: string, error: unknown) => void): Promise<{ givenBack: number }> {
    return runAsServer(async () => {
      const orgs = (await this.pool.query<{ organization_id: string }>("select organization_id from tenant_settings where key = $1", [QUEUE_RULES])).rows;
      let givenBack = await this.giveBackFromGone(problem);
      for (const { organization_id: org } of orgs) {
        try {
          const { giveBackAfterHours: hours } = await this.rules(org);
          if (hours === null) continue;
          givenBack += await this.alone(org, async (c) => {
            // The order before its task, as when an order moves, so the two can't block each other.
            await c.query(
              `select 1 from orders o where o.organization_id = $1 and o.id in (select t.order_id from cod_tasks t where t.organization_id = $1 and t.assigned_to is not null
                  and t.status in ('pending', 'needs_agent') and t.assigned_at < now() - make_interval(hours => $2)) order by o.id for key share`, [org, hours]);
            // Locked first and judged after: a call being saved right now is waited for, and then counts.
            const held = (await c.query<{ id: string }>(
              `select id from cod_tasks where organization_id = $1 and assigned_to is not null and status in ('pending', 'needs_agent')
                  and assigned_at < now() - make_interval(hours => $2) order by id for update`, [org, hours])).rows.map((r) => r.id);
            const back = (await c.query<{ id: string; was: string }>(
              `with held as (
                 select t.id, t.assigned_to, ${WHO()} as who,
                        t.id = any($4::uuid[]) and not ${DECIDE}
                          and greatest(t.assigned_at, t.next_attempt_at, ${LAST_CALL("t")})
                            < now() - make_interval(hours => $2) and not exists (${LIVE_LOCK("t", "$3")}) as idle
                   from cod_tasks t join orders o on o.organization_id = t.organization_id and o.id = t.order_id
                  where t.organization_id = $1 and t.assigned_to is not null and t.status in ('pending', 'needs_agent')),
               idle as (select who from held group by who having bool_and(coalesce(idle, false)))
               update cod_tasks t set assigned_to = null, assigned_at = null from held h
                where t.organization_id = $1 and t.id = h.id and h.who in (select who from idle)
                returning t.id, h.assigned_to as was`, [org, hours, LOCK_TTL_SECONDS, held])).rows;
            await this.noteGivenBack(c, org, back, { afterHours: hours });
            return back.length;
          });
        } catch (error) {
          problem(org, error);
        }
      }
      return { givenBack };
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
  async calls(tenantId: string, taskId: string, people: boolean): Promise<CallRecord[]> {
    return withOrg(this.pool, tenantId, async (c) =>
      (await c.query(
        `select a.id, a.outcome, a.channel, a.response, app_member_name(a.organization_id, a.actor_id) as by, a.next_attempt_at, a.created_at
           from cod_attempts a where a.organization_id = $1 and a.task_id = $2 order by a.created_at desc, a.id limit 100`,
        [tenantId, taskId])).rows.map((r) => ({
        id: r.id, result: r.outcome, channel: r.channel,
        // The customer's own words, for whoever may read customers.
        note: people || r.channel === "call" ? r.response : null, by: r.by, nextCallAt: r.next_attempt_at, createdAt: r.created_at,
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
