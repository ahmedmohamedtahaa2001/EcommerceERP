import { orderHandedOver } from "../../finance/payments/collection-sql";
import { messageAmount } from "@saturn/shared";
import type { Pool } from "pg";

import { digitsOnly, type Channel, type OrgMessenger } from "../../integration/connections/messaging";
import type { OrderLifecycleService } from "../orders/lifecycle-service";
import { defaultDueAt } from "../orders/exception-sla";
import type { ExceptionStore } from "../orders/types";
import { CodError, parseConfirmationReply, type CodOutcome, type CodService } from "../risk/service";
import { withOrg } from "../../../infrastructure/supabase/with-org";
import {
  AWAITING_ANSWER, followUpAfter, UNREACHED, withinCallingHours, type CallResult, type RecordedCancelReason,
} from "@saturn/domain";

/**
 * COD order confirmation (Bosla comparison, batch 1).
 *
 * A validated COD order gets a confirmation task. The team sends the request
 * (WhatsApp through the configured sender; a stub until a provider is
 * connected), and the outcome moves the order: confirmed → `confirmed`,
 * cancelled → `cancelled` (its stock goes back), "wants a change" → a problem
 * for a person. A customer's typed reply goes through the same path.
 */

type Actor = { type: "user" | "api_key"; id: string } | null;

export interface AnswerResult {
  taskId: string;
  outcome: CallResult;
  orderStatus: string;
  status: string;
  nextCallAt: string | null;
}

export interface ConfirmationRow {
  taskId: string;
  orderId: string;
  orderNumber: string;
  orderStatus: string;
  customerName: string | null;
  phone: string;
  amountMinor: number;
  currency: string;
  status: string;
  outcome: CodOutcome | null;
  source: "customer_reply" | "agent" | null;
  confirmedByName: string | null;
  attempts: number;
  sends: number;
  lastSentAt: Date | null;
  lastChannel: Channel | null;
  createdAt: Date;
  resolvedAt: Date | null;
}

export interface ConfirmationsReport {
  from: string;
  to: string;
  totals: {
    tasks: number;
    confirmed: number;
    cancelled: number;
    changed: number;
    noAnswer: number;
    open: number;
  };
  /** Median minutes from the first request (or task creation) to a confirmed answer. */
  medianMinutesToConfirm: number | null;
  /** Of confirmed orders that reached the end of delivery, how many were delivered (not refused). */
  confirmedDeliveredRate: number | null;
  bySource: { customer: number; agent: number };
  byAgent: { userId: string; name: string | null; calls: number; confirmed: number; cancelled: number }[];
  /** Every order cancelled in the period, wherever it was; "not_recorded" when nobody said why. */
  cancelReasons: { reason: string; orders: number }[];
}

export class ConfirmationService {
  constructor(
    private readonly deps: {
      pool: Pool;
      cod: CodService;
      lifecycle: OrderLifecycleService;
      exceptions: ExceptionStore;
      messenger: OrgMessenger;
      clock: { now(): Date };
    },
  ) {}

  /** Opens a task for a validated COD order (no-op if one is already open). */
  async openFor(tenantId: string, orderId: string): Promise<string | null> {
    const existing = await withOrg(this.deps.pool, tenantId, async (c) =>
      (
        await c.query<{ id: string }>(
          `select id from cod_tasks where organization_id = $1 and order_id = $2
             and status in ('pending','needs_agent') limit 1`,
          [tenantId, orderId],
        )
      ).rows[0]?.id ?? null,
    );
    if (existing) return existing;
    const task = await this.deps.cod.createTask(tenantId, { orderId, channel: "whatsapp" });
    return task.id;
  }

  async list(tenantId: string, view: "open" | "resolved", limit = 100): Promise<ConfirmationRow[]> {
    return withOrg(this.deps.pool, tenantId, async (c) => {
      const { rows } = await c.query(
        `select t.id as task_id, t.order_id, o.order_number, o.status as order_status,
                cu.full_name, cu.phone, coalesce(p.amount_minor, o.total_minor) as amount_minor, o.currency,
                t.status, t.outcome, t.source, u.full_name as confirmed_by_name,
                t.attempts, t.sends, t.last_sent_at, t.last_channel, t.created_at, t.resolved_at
           from cod_tasks t
           join orders o on o.id = t.order_id
           left join customers cu on cu.id = o.customer_id
           left join payments p on p.order_id = o.id and p.method = 'cod'
           left join users u on u.id = t.confirmed_by
          where t.organization_id = $1
            and (($2 = 'open' and t.status in ('pending','needs_agent')
                  and o.status in ('pending','on_hold','validated'))
              or ($2 = 'resolved' and t.status = 'resolved'))
          order by case when $2 = 'open' then t.created_at end asc,
                   case when $2 = 'resolved' then t.resolved_at end desc
          limit $3`,
        [tenantId, view, limit],
      );
      return rows.map((r) => ({
        taskId: r.task_id,
        orderId: r.order_id,
        orderNumber: r.order_number,
        orderStatus: r.order_status,
        customerName: r.full_name,
        // Hidden from roles that may not read customers.
        phone: r.phone ?? "",
        amountMinor: Number(r.amount_minor),
        currency: r.currency,
        status: r.status,
        outcome: r.outcome,
        source: r.source,
        confirmedByName: r.confirmed_by_name,
        attempts: r.attempts,
        sends: r.sends,
        lastSentAt: r.last_sent_at,
        lastChannel: r.last_channel,
        createdAt: r.created_at,
        resolvedAt: r.resolved_at,
      }));
    });
  }

  /** Sends (or resends) the confirmation request to the customer. */
  async send(
    tenantId: string,
    taskId: string,
  ): Promise<{ taskId: string; sends: number; channel: Channel }> {
    const task = await this.taskWithOrder(tenantId, taskId);
    if (task.status === "resolved") throw new CodError("This order is already answered.");
    this.assertAwaiting(task);
    // The order's own currency, in each language (never an assumed one).
    const amountEn = messageAmount(task.amount_minor, task.currency, "en");
    const amountAr = messageAmount(task.amount_minor, task.currency, "ar");
    const name = task.full_name ? ` ${task.full_name}` : "";
    const sent = await this.deps.messenger.send(tenantId, {
      to: task.phone,
      templateParams: [task.full_name ?? "", task.order_number, amountEn],
      buttons: [
        { id: "cod_confirm", title: "✅ تأكيد الطلب" },
        { id: "cod_cancel", title: "❌ إلغاء الطلب" },
      ],
      body:
        `أهلاً${name}، طلبك ${task.order_number} بقيمة ${amountAr} جاهز للشحن. ` +
        `ابعت 1 للتأكيد أو 2 للإلغاء.\n` +
        `Hi${name}, your order ${task.order_number} (${amountEn}) is ready to ship. ` +
        `Reply 1 to confirm or 2 to cancel.`,
    });
    const sends = await withOrg(this.deps.pool, tenantId, async (c) =>
      (
        await c.query<{ sends: number }>(
          `update cod_tasks set sends = sends + 1, last_sent_at = now(), last_channel = $3,
                  first_sent_at = coalesce(first_sent_at, now())
            where organization_id = $1 and id = $2 returning sends`,
          [tenantId, taskId, sent.channel],
        )
      ).rows[0]!.sends,
    );
    return { taskId, sends, channel: sent.channel };
  }

  /**
   * The automatic part of confirmation, run on a timer for every business
   * with WhatsApp or SMS connected:
   *  - new tasks get their first request;
   *  - unanswered ones are resent every `gapHours`, up to `maxSends` times;
   *  - after the last one goes unanswered, the task goes to a person to call.
   */
  async runFollowUps(
    options: { gapHours?: number; maxSends?: number; firstDelayMinutes?: number; quietHours?: boolean; maxOrderAgeDays?: number } = {},
  ): Promise<{ sent: number; escalated: number; failed: number }> {
    // Nobody is woken up by a message.
    if (options.quietHours && !withinCallingHours(this.deps.clock.now())) return { sent: 0, escalated: 0, failed: 0 };
    const gap = options.gapHours ?? 4;
    const max = options.maxSends ?? 3;
    const firstDelay = options.firstDelayMinutes ?? 2;
    const client = await this.deps.pool.connect();
    let due: { id: string; organization_id: string; sends: number }[];
    try {
      due = (
        await client.query(
          // Only orders a "yes" can confirm, and only while nobody here is calling.
          `select t.id, t.organization_id, t.sends from cod_tasks t
             join orders o on o.organization_id = t.organization_id and o.id = t.order_id and o.status = 'validated'
            where t.status = 'pending' and t.assigned_to is null and t.next_attempt_at is null
              -- An old order validated in a clean-up must not message its customer.
              and o.created_at > now() - make_interval(days => $3)
              and ((t.sends = 0 and t.created_at < now() - make_interval(mins => $1))
                or (t.sends > 0 and t.last_sent_at < now() - make_interval(hours => $2)))
            order by t.created_at limit 500`,
          [firstDelay, gap, options.maxOrderAgeDays ?? 14],
        )
      ).rows;
    } finally {
      client.release();
    }
    let sent = 0;
    let escalated = 0;
    let failed = 0;
    const reachable = new Map<string, boolean>();
    for (const task of due) {
      if (!reachable.has(task.organization_id)) {
        reachable.set(task.organization_id, await this.deps.messenger.canReach(task.organization_id));
      }
      if (!reachable.get(task.organization_id)) continue;
      try {
        // The batch takes a while to send: someone may have taken or answered this one meanwhile.
        if (!(await this.stillAutomatic(task.organization_id, task.id))) continue;
        if (task.sends >= max) {
          await withOrg(this.deps.pool, task.organization_id, (c) =>
            c.query(
              `update cod_tasks set status = 'needs_agent' where organization_id = $1 and id = $2 and status = 'pending'`,
              [task.organization_id, task.id],
            ),
          );
          escalated++;
        } else {
          await this.send(task.organization_id, task.id);
          sent++;
        }
      } catch {
        failed++;
      }
    }
    return { sent, escalated, failed };
  }

  private async stillAutomatic(tenantId: string, taskId: string): Promise<boolean> {
    return withOrg(this.deps.pool, tenantId, async (c) =>
      (await c.query(
        `select 1 from cod_tasks t join orders o on o.organization_id = t.organization_id and o.id = t.order_id and o.status = 'validated'
          where t.organization_id = $1 and t.id = $2 and t.status = 'pending' and t.assigned_to is null and t.next_attempt_at is null`,
        [tenantId, taskId])).rowCount! > 0);
  }

  /**
   * A reply that arrived on WhatsApp from a phone number: applies it to that
   * customer's open confirmation (oldest first). Null when there's none.
   */
  async replyFromPhone(
    tenantId: string,
    phone: string,
    text: string,
  ): Promise<{ taskId: string; understood: boolean; outcome: CodOutcome | null } | null> {
    const digits = digitsOnly(phone);
    if (digits.length < 8) return null;
    const taskId = await withOrg(this.deps.pool, tenantId, async (c) =>
      (
        await c.query<{ id: string }>(
          `select t.id from cod_tasks t
             join orders o on o.id = t.order_id
             join customers cu on cu.id = o.customer_id
            where t.organization_id = $1 and t.status in ('pending','needs_agent') and o.status in ('pending','on_hold','validated')
              and regexp_replace(cu.phone, '[^0-9]', '', 'g') = $2
            order by t.created_at asc limit 1`,
          [tenantId, digits],
        )
      ).rows[0]?.id ?? null,
    );
    if (!taskId) return null;
    const result = await this.reply(tenantId, taskId, text);
    return { taskId, understood: result.understood, outcome: result.outcome };
  }

  /** An answer counts only while the order still waits for one. */
  private assertAwaiting(task: { order_status: string }): void {
    if (!(AWAITING_ANSWER as readonly string[]).includes(task.order_status)) {
      throw new CodError(`This order is already ${task.order_status.replaceAll("_", " ")}.`, 409);
    }
  }

  /**
   * Records the outcome and moves the order. `customer_reply` comes from the
   * customer's own answer; `agent` from a person on the team.
   */
  async resolve(
    tenantId: string,
    taskId: string,
    outcome: unknown,
    by: { source: "customer_reply" | "agent"; actor: Actor; response?: string },
  ): Promise<AnswerResult> {
    if (!["confirmed", "cancelled", "changed", "no_answer"].includes(outcome as string)) {
      throw new CodError("outcome must be confirmed, cancelled, changed or no_answer.");
    }
    return this.answer(tenantId, taskId, { result: outcome as CodOutcome, ...by });
  }

  /**
   * One answer or call. The order moves first and only from the state it was
   * read in, so of two people answering at once one is refused; the call is
   * saved after that. A call can't claim a result the order doesn't have.
   */
  async answer(
    tenantId: string,
    taskId: string,
    input: {
      result: CallResult;
      source: "customer_reply" | "agent";
      actor: Actor;
      response?: string;
      callbackAt?: Date | null;
      cancelReason?: RecordedCancelReason;
      /** One press of a button; repeating it saves nothing. */
      requestId?: string;
    },
  ): Promise<AnswerResult> {
    const { result } = input;
    const task = await this.taskWithOrder(tenantId, taskId);
    if (input.requestId && (await this.alreadySaved(tenantId, taskId, input.requestId, result))) {
      // The first try may have stopped between saving the call and opening the problem.
      if (result === "changed") await this.askForChange(tenantId, task.order_id, input.response);
      return { taskId, outcome: result, orderStatus: task.order_status, status: task.status, nextCallAt: task.next_attempt_at?.toISOString() ?? null };
    }
    if (task.status === "resolved") throw new CodError("This order is already answered.");
    this.assertAwaiting(task);
    if (result === "confirmed" && task.order_status !== "validated") {
      throw new CodError(`Only a validated order can be confirmed (this one is "${task.order_status}").`, 409);
    }
    const byCustomer = input.source === "customer_reply";
    // A customer's own reply is theirs, not the team's.
    const event = { expectedFrom: task.order_status, ...(byCustomer ? { source: "customer" as const } : {}) };
    let orderStatus = task.order_status;
    if (result === "confirmed") {
      const note = byCustomer ? "Customer answered the confirmation" : (input.response ?? "Confirmed by the team");
      orderStatus = (await this.deps.lifecycle.transition(tenantId, task.order_id, "confirmed", input.actor, note, event)).to;
    } else if (result === "cancelled") {
      const cancelReason = input.cancelReason ?? (byCustomer ? ("customer_reply" as const) : undefined);
      const note = byCustomer ? "Customer cancelled at confirmation" : (input.response ?? "Cancelled at confirmation");
      orderStatus = (await this.deps.lifecycle.transition(tenantId, task.order_id, "cancelled", input.actor, note,
        { ...event, ...(cancelReason ? { cancelReason } : {}) })).to;
    }
    const saved = await this.saveCall(tenantId, task.order_id, taskId, input);
    if (result === "changed") await this.askForChange(tenantId, task.order_id, input.response);
    return { taskId, outcome: result, orderStatus, ...saved };
  }

  /** One open problem per order, for whoever edits it. */
  private async askForChange(tenantId: string, orderId: string, wish: string | undefined): Promise<void> {
    const open = (await this.deps.exceptions.list(tenantId, { status: "open", orderId }))
      .some((e) => e.reasonCode === "CONFIRMATION_CHANGE_REQUESTED");
    if (!open) {
      await this.deps.exceptions.create(
        tenantId, orderId, "CONFIRMATION_CHANGE_REQUESTED", defaultDueAt(this.deps.clock.now()),
        wish ? { reply: wish } : undefined,
      );
    }
  }

  /** Whether this press was saved. The same id for another customer or answer is a mistake, never a repeat. */
  private async alreadySaved(tenantId: string, taskId: string, requestId: string, result: CallResult): Promise<boolean> {
    const saved = await withOrg(this.deps.pool, tenantId, async (c) =>
      (await c.query<{ task_id: string; outcome: string }>(
        `select task_id, outcome from cod_attempts where organization_id = $1 and request_id = $2`, [tenantId, requestId])).rows[0]);
    if (saved && (saved.task_id !== taskId || saved.outcome !== result)) {
      throw new CodError("This requestId was already used for another call.", 409);
    }
    return saved !== undefined;
  }

  /** Saves the call, plans the next one, and shows it on the order's timeline. */
  private async saveCall(
    tenantId: string,
    orderId: string,
    taskId: string,
    input: Parameters<ConfirmationService["answer"]>[2],
  ): Promise<{ status: string; nextCallAt: string | null }> {
    const { result } = input;
    const final = result === "confirmed" || result === "cancelled";
    const now = this.deps.clock.now();
    const userId = input.actor?.type === "user" ? input.actor.id : null;
    return withOrg(this.deps.pool, tenantId, async (c) => {
      // The order first, then the task: the same way round as when the order
      // moves (its trigger closes the task), so the two can't block each other.
      const order = (await c.query<{ status: string }>(
        `select status from orders where organization_id = $1 and id = $2 for share`, [tenantId, orderId])).rows[0];
      if (!final) this.assertAwaiting({ order_status: order?.status ?? "missing" });
      const task = (await c.query<{ status: string; outcome: string | null; unanswered: number; next_attempt_at: Date | null }>(
        `select status, outcome, unanswered, next_attempt_at from cod_tasks where organization_id = $1 and id = $2 for update`,
        [tenantId, taskId])).rows[0];
      if (!task) throw new CodError("Confirmation task not found.", 404);
      // Moving the order closed the question; anything else means someone was faster.
      if (task.status === "resolved" && !(final && task.outcome === "closed_elsewhere")) {
        throw new CodError("This order is already answered.");
      }
      const unanswered = UNREACHED.includes(result) ? task.unanswered + 1 : 0;
      const follow = followUpAfter(result, unanswered, now, input.callbackAt ?? null);
      const next = follow.kind === "call" ? follow.at : null;
      const added = await c.query(
        `insert into cod_attempts (organization_id, task_id, channel, outcome, response, actor_id, next_attempt_at, request_id)
         values ($1, $2, $3, $4, $5, $6, $7, $8)
         on conflict (organization_id, request_id) where request_id is not null do nothing`,
        [tenantId, taskId, input.source === "agent" ? "call" : "whatsapp", result, input.response ?? null, userId, next, input.requestId ?? null]);
      if (!added.rowCount) return { status: task.status, nextCallAt: task.next_attempt_at?.toISOString() ?? null };
      const status = final ? "resolved" : "needs_agent";
      await c.query(
        `update cod_tasks
            set attempts = attempts + 1, status = $3, last_result = $4, unanswered = $5, next_attempt_at = $6,
                outcome = case when $4 in ('confirmed', 'cancelled', 'changed') then $4 end,
                source = case when $4 in ('confirmed', 'cancelled', 'changed') then $7 else source end,
                confirmed_by = case when $4 in ('confirmed', 'cancelled', 'changed') then $8::uuid else confirmed_by end,
                resolved_at = case when $3 = 'resolved' then now() end,
                assigned_to = coalesce(assigned_to, $8::uuid),
                assigned_at = case when assigned_to is null and $8::uuid is not null then now() else assigned_at end
          where organization_id = $1 and id = $2`,
        [tenantId, taskId, status, result, unanswered, next, input.source, userId]);
      // A final answer is on the timeline as the order's own step.
      if (!final) {
        await c.query(
          `insert into order_events (organization_id, order_id, event_type, note, customer_visible, actor_type, actor_id, source, metadata)
           values ($1, $2, 'call', $3, false, $4, $5, $6, $7::jsonb)`,
          [tenantId, orderId, input.response ?? null, input.actor?.type ?? null, input.actor?.id ?? null,
            input.source === "customer_reply" ? "customer" : (input.actor?.type ?? "system"),
            JSON.stringify({ callResult: result, ...(next ? { nextCallAt: next.toISOString() } : {}) })]);
      }
      return { status, nextCallAt: next?.toISOString() ?? null };
    });
  }

  /** A customer's typed reply (from WhatsApp or SMS) for the task. */
  async reply(
    tenantId: string,
    taskId: string,
    text: unknown,
  ): Promise<{ understood: boolean; outcome: CodOutcome | null; orderStatus?: string }> {
    if (typeof text !== "string" || text.trim() === "") {
      throw new CodError("text is required.");
    }
    const outcome = parseConfirmationReply(text);
    if (!outcome) return { understood: false, outcome: null };
    const resolved = await this.resolve(tenantId, taskId, outcome, {
      source: "customer_reply",
      actor: null,
      response: text.trim().slice(0, 500),
    });
    return { understood: true, outcome, orderStatus: resolved.orderStatus };
  }

  /** Who confirms, how fast, and whether confirmed orders really get delivered. */
  async report(tenantId: string, range: { from: string; to: string }): Promise<ConfirmationsReport> {
    return withOrg(this.deps.pool, tenantId, async (c) => {
      const p = [tenantId, range.from, range.to];
      const window = `t.organization_id = $1 and t.created_at >= $2::date and t.created_at < ($3::date + 1)`;
      const { rows: [t] } = await c.query(
        `select count(*)::int as tasks,
                count(*) filter (where t.outcome = 'confirmed')::int as confirmed,
                count(*) filter (where t.outcome = 'cancelled')::int as cancelled,
                count(*) filter (where t.outcome = 'changed')::int as changed,
                count(*) filter (where t.status = 'needs_agent'
                                   and coalesce(t.last_result, 'no_answer') in ('no_answer', 'busy', 'switched_off'))::int as no_answer,
                count(*) filter (where t.status in ('pending','needs_agent')
                                   and o.status in ('pending','on_hold','validated'))::int as open,
                count(*) filter (where t.source = 'customer_reply')::int as by_customer,
                count(*) filter (where t.source = 'agent')::int as by_agent,
                percentile_cont(0.5) within group (
                  order by extract(epoch from (t.resolved_at - coalesce(t.first_sent_at, t.created_at))) / 60
                ) filter (where t.outcome = 'confirmed') as median_minutes,
                count(*) filter (where t.outcome = 'confirmed' and ${orderHandedOver("o")})::int as delivered,
                count(*) filter (where t.outcome = 'confirmed'
                                   and o.status in ('delivered','closed','returned_to_sender'))::int as finished
           from cod_tasks t join orders o on o.id = t.order_id
          where ${window}`,
        p,
      );
      const { rows: agents } = await c.query(
        // app_member_name, not a join on users: row security hides coworkers from agents.
        `select a.actor_id, app_member_name($1, a.actor_id) as full_name, count(*)::int as calls,
                count(*) filter (where a.outcome = 'confirmed')::int as confirmed,
                count(*) filter (where a.outcome = 'cancelled')::int as cancelled
           from cod_attempts a
          where a.organization_id = $1 and a.created_at >= $2::date and a.created_at < ($3::date + 1) and a.actor_id is not null
          group by a.actor_id
          order by confirmed desc, calls desc`,
        p,
      );
      const { rows: reasons } = await c.query<{ reason: string; orders: number }>(
        `select coalesce(o.cancel_reason, 'not_recorded') as reason, count(distinct o.id)::int as orders
           from order_events e join orders o on o.organization_id = e.organization_id and o.id = e.order_id
          where e.organization_id = $1 and e.to_status = 'cancelled' and o.status = 'cancelled'
            and e.created_at >= $2::date and e.created_at < ($3::date + 1)
          group by 1 order by 2 desc, 1`,
        p,
      );
      return {
        from: range.from,
        to: range.to,
        totals: {
          tasks: t.tasks,
          confirmed: t.confirmed,
          cancelled: t.cancelled,
          changed: t.changed,
          noAnswer: t.no_answer,
          open: t.open,
        },
        medianMinutesToConfirm: t.median_minutes === null ? null : Math.round(Number(t.median_minutes)),
        confirmedDeliveredRate: t.finished > 0 ? Math.round((t.delivered / t.finished) * 1000) / 10 : null,
        bySource: { customer: t.by_customer, agent: t.by_agent },
        byAgent: agents.map((a) => ({
          userId: a.actor_id,
          name: a.full_name,
          calls: a.calls,
          confirmed: a.confirmed,
          cancelled: a.cancelled,
        })),
        cancelReasons: reasons,
      };
    });
  }

  private async taskWithOrder(tenantId: string, taskId: string) {
    const row = await withOrg(this.deps.pool, tenantId, async (c) =>
      (
        await c.query<{
          status: string; order_id: string; order_number: string; order_status: string;
          phone: string; full_name: string | null; amount_minor: number; currency: string; next_attempt_at: Date | null;
        }>(
          `select t.status, t.next_attempt_at, t.order_id, o.order_number, o.status as order_status, cu.phone,
                  cu.full_name, coalesce(p.amount_minor, o.total_minor) as amount_minor, o.currency
             from cod_tasks t
             join orders o on o.id = t.order_id
             join customers cu on cu.id = o.customer_id
             left join payments p on p.order_id = o.id and p.method = 'cod'
            where t.organization_id = $1 and t.id = $2`,
          [tenantId, taskId],
        )
      ).rows[0],
    );
    if (!row) throw new CodError("Confirmation task not found.", 404);
    return { ...row, amount_minor: Number(row.amount_minor) };
  }
}
