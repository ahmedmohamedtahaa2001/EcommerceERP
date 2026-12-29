import { orderHandedOver } from "../../finance/payments/collection-sql";
import { messageAmount } from "@saturn/shared";
import type { Pool } from "pg";

import { digitsOnly, type Channel, type OrgMessenger } from "../../integration/connections/messaging";
import type { OrderLifecycleService } from "../orders/lifecycle-service";
import { defaultDueAt } from "../orders/exception-sla";
import type { ExceptionStore } from "../orders/types";
import { CodError, parseConfirmationReply, type CodOutcome, type CodService } from "../risk/service";
import { withOrg } from "../../../infrastructure/supabase/with-org";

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
  byAgent: { userId: string; name: string | null; confirmed: number; cancelled: number }[];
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
    options: { gapHours?: number; maxSends?: number; firstDelayMinutes?: number } = {},
  ): Promise<{ sent: number; escalated: number; failed: number }> {
    const gap = options.gapHours ?? 4;
    const max = options.maxSends ?? 3;
    const firstDelay = options.firstDelayMinutes ?? 2;
    const client = await this.deps.pool.connect();
    let due: { id: string; organization_id: string; sends: number }[];
    try {
      due = (
        await client.query(
          `select id, organization_id, sends from cod_tasks
            where status = 'pending'
              and ((sends = 0 and created_at < now() - make_interval(mins => $1))
                or (sends > 0 and last_sent_at < now() - make_interval(hours => $2)))
            order by created_at limit 500`,
          [firstDelay, gap],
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
            where t.organization_id = $1 and t.status in ('pending','needs_agent')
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

  /**
   * Records the outcome and moves the order. `customer_reply` comes from the
   * customer's own answer; `agent` from a person on the team.
   */
  async resolve(
    tenantId: string,
    taskId: string,
    outcome: unknown,
    by: { source: "customer_reply" | "agent"; actor: Actor; response?: string },
  ): Promise<{ taskId: string; outcome: CodOutcome; orderStatus: string; status: string }> {
    if (!["confirmed", "cancelled", "changed", "no_answer"].includes(outcome as string)) {
      throw new CodError("outcome must be confirmed, cancelled, changed or no_answer.");
    }
    const result = outcome as CodOutcome;
    const task = await this.taskWithOrder(tenantId, taskId);
    if (task.status === "resolved") throw new CodError("This order is already answered.");
    if (result === "confirmed" && task.order_status !== "validated") {
      throw new CodError(
        `Only a validated order can be confirmed (this one is "${task.order_status}").`,
        409,
      );
    }

    const recorded = await this.deps.cod.recordAttempt(tenantId, taskId, {
      channel: by.source === "agent" ? "call" : "whatsapp",
      outcome: result,
      ...(by.response ? { response: by.response } : {}),
    });
    const actorId = by.actor?.type === "user" ? by.actor.id : null;
    await withOrg(this.deps.pool, tenantId, (c) =>
      c.query(
        `update cod_tasks set source = $3, confirmed_by = $4 where organization_id = $1 and id = $2`,
        [tenantId, taskId, by.source, result === "no_answer" ? null : actorId],
      ),
    );

    let orderStatus = task.order_status;
    const note = by.source === "customer_reply" ? "Customer answered the confirmation" : "Confirmed by the team";
    // A customer's own reply is theirs, not the team's.
    const event = by.source === "customer_reply" ? { source: "customer" as const } : undefined;
    if (result === "confirmed") {
      orderStatus = (await this.deps.lifecycle.transition(tenantId, task.order_id, "confirmed", by.actor, note, event)).to;
    } else if (result === "cancelled") {
      orderStatus = (
        await this.deps.lifecycle.transition(tenantId, task.order_id, "cancelled", by.actor, "Customer cancelled at confirmation", event)
      ).to;
    } else if (result === "changed") {
      await this.deps.exceptions.create(
        tenantId,
        task.order_id,
        "CONFIRMATION_CHANGE_REQUESTED",
        defaultDueAt(this.deps.clock.now()),
        by.response ? { reply: by.response } : undefined,
      );
    }
    return { taskId, outcome: result, orderStatus, status: recorded.status };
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
                count(*) filter (where t.status = 'needs_agent')::int as no_answer,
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
        `select t.confirmed_by, u.full_name,
                count(*) filter (where t.outcome = 'confirmed')::int as confirmed,
                count(*) filter (where t.outcome = 'cancelled')::int as cancelled
           from cod_tasks t left join users u on u.id = t.confirmed_by
          where ${window} and t.confirmed_by is not null
          group by t.confirmed_by, u.full_name
          order by confirmed desc`,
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
          userId: a.confirmed_by,
          name: a.full_name,
          confirmed: a.confirmed,
          cancelled: a.cancelled,
        })),
      };
    });
  }

  private async taskWithOrder(tenantId: string, taskId: string) {
    const row = await withOrg(this.deps.pool, tenantId, async (c) =>
      (
        await c.query<{
          status: string; order_id: string; order_number: string; order_status: string;
          phone: string; full_name: string | null; amount_minor: number; currency: string;
        }>(
          `select t.status, t.order_id, o.order_number, o.status as order_status, cu.phone,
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
