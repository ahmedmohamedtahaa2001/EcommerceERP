import { askedOfCustomer, orderHandedOver } from "../../finance/payments/collection-sql";
import { messageAmount } from "@saturn/shared";
import type { Pool, PoolClient } from "pg";

import { callTimeOn, daysToOffer, readTap, REASONS_TO_ASK, requestIdOf, type Tap } from "./by-message";
import { readAs, readFor } from "../../integration/connections/message-log";
import { ACCOUNT_WAIT_MINUTES, digitsOnly, failureOf, MAX_TRIES, retryAfterMinutes, type Channel, type OrgMessenger } from "../../integration/connections/messaging";
import type { Asker, Cancellation, CancellationService } from "../orders/cancellation-service";
import type { OrderLifecycleService } from "../orders/lifecycle-service";
import { defaultDueAt } from "../orders/exception-sla";
import type { ExceptionStore } from "../orders/types";
import { CodError, mentionsCancel, parseConfirmationReply, startsWithNo, type CodOutcome, type CodService } from "../risk/service";
import { writeAudit } from "../../platform/audit/pg";
import { callsToPeople } from "./to-people";
import { runAsServer } from "../../../infrastructure/supabase/request-context";
import { withOrg } from "../../../infrastructure/supabase/with-org";
import {
  AWAITING_ANSWER, callbackProblem, canTransition, followUpAfter, UNREACHED, withinCallingHours, type CallResult, type OrderState, type RecordedCancelReason,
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
  /** Under the approved policy: where the cancellation stands. The order may still be open. */
  cancellation?: Cancellation;
}

export interface ConfirmationRow {
  taskId: string;
  orderId: string;
  orderNumber: string;
  orderStatus: string;
  customerName: string | null;
  phone: string;
  /** To pay on delivery; 0 when the order is paid. */
  amountMinor: number;
  /** Paid before delivery. */
  paidMinor: number;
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

/** `cu` is the customer: this number is theirs now, main or extra. */
const THEIR_PHONE = (digits: string) => `(regexp_replace(cu.phone, '[^0-9]', '', 'g') = ${digits}
  or exists (select 1 from customer_phones cp where cp.organization_id = cu.organization_id and cp.customer_id = cu.id and regexp_replace(cp.phone, '[^0-9]', '', 'g') = ${digits}))`;

/** Whether words written then can answer this question: asked before, and nobody here wrote in between. Pure. */
export function isAnswerTo(question: { since: Date | null; last: Date | null }, writtenAt: Date, personWroteAt: Date | null): boolean {
  // Clocks differ a little.
  const latest = writtenAt.getTime() + 5_000;
  if (question.since && question.since.getTime() > latest) return false;
  const asked = question.last && question.last.getTime() <= latest ? question.last : question.since;
  return !personWroteAt || !asked || asked >= personWroteAt;
}

/** An automation asks this customer itself, or did: not the same question twice. `off`: automations stand still, so only what was asked counts. */
const FLOW_ASKS = (orderId: string, off: string) => `exists (select 1 from flow_runs f where f.order_id = ${orderId}
  and (f.asked_at is not null or (f.asks_confirmation and not ${off}::boolean and f.status in ('pending', 'running', 'waiting'))))`;

const UNCLEAR_IN_A_ROW = 3;

type AnswerInput = Parameters<ConfirmationService["answerOnce"]>[2];

export class ConfirmationService {
  constructor(
    private readonly deps: {
      pool: Pool;
      cod: CodService;
      lifecycle: OrderLifecycleService;
      /** Cancelling under the approved access policy. */
      cancellations?: CancellationService;
      /** Frees what a cancelled order still holds; repeating it changes nothing. */
      releaseStock: (tenantId: string, orderId: string, actor: Actor) => Promise<unknown>;
      exceptions: ExceptionStore;
      messenger: OrgMessenger;
      clock: { now(): Date };
      /** Whether this business also asks for another day and for the reason by message. Off unless it says so. */
      asksByMessage?: (tenantId: string) => Promise<boolean>;
      /** Automations are switched off on this server. */
      flowsOff?: boolean;
      /** Unanswered calls before a person decides, as this business chose. */
      maxTries?: (tenantId: string) => Promise<number>;
    },
  ) {}

  private async asks(tenantId: string): Promise<boolean> {
    return (await this.deps.asksByMessage?.(tenantId)) ?? false;
  }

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

  /**
   * A person calls this customer about the confirmation, asked for by an
   * automation. Only for an order that waits for an answer and is paid on
   * delivery: the call list knows no other calls. An open task is used again.
   */
  async requestCall(tenantId: string, orderId: string): Promise<{ ok: true; id: string; already: boolean } | { ok: false; reason: "order_gone" | "order_not_waiting" | "cancellation_waiting" | "not_cod" }> {
    return withOrg(this.deps.pool, tenantId, async (c) => {
      // Held, so the order can't move on between looking and opening.
      const order = (await c.query<{ status: string }>("select status from orders where organization_id = $1 and id = $2 for update", [tenantId, orderId])).rows[0];
      if (!order) return { ok: false, reason: "order_gone" };
      if (!(AWAITING_ANSWER as readonly string[]).includes(order.status)) return { ok: false, reason: "order_not_waiting" };
      if ((await c.query("select 1 from order_cancellations where organization_id = $1 and order_id = $2 and status in ('waiting_approval', 'blocked', 'authorized') limit 1", [tenantId, orderId])).rowCount) return { ok: false, reason: "cancellation_waiting" };
      if (!(await c.query("select 1 from payments where organization_id = $1 and order_id = $2 and method = 'cod' limit 1", [tenantId, orderId])).rowCount) return { ok: false, reason: "not_cod" };
      const open = (await c.query<{ id: string }>("select id from cod_tasks where organization_id = $1 and order_id = $2 and status in ('pending', 'needs_agent') limit 1", [tenantId, orderId])).rows[0];
      const task = open ?? (await this.deps.cod.createTaskIn(c, tenantId, { orderId, channel: "call" }));
      await callsToPeople(c, tenantId, [orderId]);
      if (!open) await writeAudit(c, { tenantId, actorType: "system", actorId: null, action: "confirmation.opened", objectType: "cod_task", objectId: task.id, after: { orderId, by: "automation" } });
      return { ok: true, id: task.id, already: open !== undefined };
    });
  }

  async list(
    tenantId: string, view: "open" | "resolved",
    options: { q?: string; outcome?: string; by?: string; page?: number; pageSize?: number } = {},
  ): Promise<{ rows: ConfirmationRow[]; total: number }> {
    const { page = 1, pageSize = 100 } = options;
    const q = (options.q ?? "").trim();
    const found = await withOrg(this.deps.pool, tenantId, async (c) => {
      const { rows } = await c.query(
        // The page first, its details after: far pages stay fast.
        `with page as materialized (
           select t.id, count(*) over ()::int as total
             from cod_tasks t join orders o on o.id = t.order_id left join customers cu on cu.id = o.customer_id
            where t.organization_id = $1
              and (($2 = 'open' and t.status in ('pending','needs_agent') and o.status in ('pending','on_hold','validated'))
                or ($2 = 'resolved' and t.status = 'resolved'))
              and ($5 = '' or o.order_number ilike $6 or cu.full_name ilike $6)
              and ($7::text is null or t.outcome = $7) and ($8::uuid is null or t.confirmed_by = $8)
            order by case when $2 = 'open' then t.created_at end, case when $2 = 'resolved' then t.resolved_at end desc, t.id
            limit $3 offset $4)
         select t.id as task_id, t.order_id, o.order_number, o.status as order_status,
                cu.full_name, cu.phone, ${askedOfCustomer("o", "p")}, o.currency,
                t.status, t.outcome, t.source, app_member_name(t.organization_id, t.confirmed_by) as confirmed_by_name,
                t.attempts, t.sends, t.last_sent_at, t.last_channel, t.created_at, t.resolved_at, page.total
           from page join cod_tasks t on t.id = page.id
           join orders o on o.id = t.order_id
           left join customers cu on cu.id = o.customer_id
           left join lateral (select * from payments x where x.organization_id = o.organization_id and x.order_id = o.id and x.method = 'cod' order by x.id limit 1) p on true
          where t.organization_id = $1
          order by case when $2 = 'open' then t.created_at end asc,
                   case when $2 = 'resolved' then t.resolved_at end desc, t.id`,
        [tenantId, view, pageSize, (page - 1) * pageSize, q, `%${q.replace(/[\\%_]/g, "\\$&")}%`, options.outcome ?? null, options.by ?? null],
      );
      return { total: rows[0]?.total ?? 0, rows: rows.map((r) => ({
        taskId: r.task_id,
        orderId: r.order_id,
        orderNumber: r.order_number,
        orderStatus: r.order_status,
        customerName: r.full_name,
        // Hidden from roles that may not read customers.
        phone: r.phone ?? "",
        amountMinor: Number(r.amount_minor),
        paidMinor: Number(r.paid_minor),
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
      })) };
    });
    // Past the end there is no row to carry the total.
    if (found.rows.length > 0 || page === 1) return found;
    return { rows: [], total: (await this.list(tenantId, view, { ...options, page: 1, pageSize: 1 })).total };
  }

  /** Sends (or resends) the confirmation request to the customer. */
  async send(
    tenantId: string,
    taskId: string,
    /** Not again within so many minutes. */
    notWithin = 2,
  ): Promise<{ taskId: string; sends: number; channel: Channel }> {
    const task = await this.taskWithOrder(tenantId, taskId);
    if (task.status === "resolved") throw new CodError("This order is already answered.");
    this.assertAwaiting(task);
    await this.assertNotAskedByFlow(tenantId, task.order_id);
    const mine = await withOrg(this.deps.pool, tenantId, (c) => c.query(
      "update cod_tasks set sending_at = now() where organization_id = $1 and id = $2 and (sending_at is null or sending_at < now() - make_interval(mins => $3))", [tenantId, taskId, notWithin]));
    if (!mine.rowCount) throw new CodError(notWithin > 2 ? "This question was already sent within the last hour." : "This question was sent a moment ago.", 409, "just-sent");
    // The order's own currency, in each language (never an assumed one).
    const amountEn = messageAmount(task.amount_minor, task.currency, "en");
    const amountAr = messageAmount(task.amount_minor, task.currency, "ar");
    const name = task.full_name ? ` ${task.full_name}` : "";
    // A customer who paid is never asked for that money again.
    const [ar, en] = task.amount_minor === 0
      ? [`طلبك ${task.order_number} مدفوع بالكامل وجاهز للشحن.`, `your order ${task.order_number} is fully paid and ready to ship.`]
      : task.paid_minor > 0
        ? [`طلبك ${task.order_number} جاهز للشحن. دفعت ${messageAmount(task.paid_minor, task.currency, "ar")}، والباقي عند الاستلام ${amountAr}.`,
          `your order ${task.order_number} is ready to ship. You paid ${messageAmount(task.paid_minor, task.currency, "en")}; ${amountEn} is left to pay on delivery.`]
        : [`طلبك ${task.order_number} بقيمة ${amountAr} جاهز للشحن.`, `your order ${task.order_number} (${amountEn}) is ready to ship.`];
    const request = {
      to: task.phone,
      purpose: "transactional" as const,
      templateParams: [task.full_name ?? "", task.order_number, amountEn],
      buttons: [
        { id: `cod_confirm:${taskId}`, title: "✅ تأكيد الطلب" },
        { id: `cod_cancel:${taskId}`, title: "❌ إلغاء الطلب" },
        ...((await this.asks(tenantId)) ? [{ id: `cod_later:${taskId}`, title: "📅 يوم تاني" }] : []),
      ],
      body:
        `أهلاً${name}، ${ar} ` +
        `ابعت 1 للتأكيد أو 2 للإلغاء.\n` +
        `Hi${name}, ${en} ` +
        `Reply 1 to confirm or 2 to cancel.`,
    };
    const sent = await this.deps.messenger.send(tenantId, request).catch(async (error: unknown) => {
      // It may have arrived: it counts as sent, so it isn't repeated at once.
      const uncertain = failureOf(error) === "uncertain";
      await withOrg(this.deps.pool, tenantId, (c) =>
        c.query(
          `update cod_tasks set last_send_error = $3, sends = sends + $4::int, sending_at = case when $4::int = 1 then sending_at end,
                  last_sent_at = case when $4::int = 1 then now() else last_sent_at end
            where organization_id = $1 and id = $2`,
          [tenantId, taskId, (error as Error).message.slice(0, 300), uncertain ? 1 : 0]));
      throw error;
    });
    const sends = await withOrg(this.deps.pool, tenantId, async (c) =>
      (
        await c.query<{ sends: number }>(
          `update cod_tasks set sends = sends + 1, last_sent_at = now(), last_channel = $3,
                  first_sent_at = coalesce(first_sent_at, now()), last_message_id = $4, message_ids = array_append(message_ids, $4), last_send_error = null, send_failures = 0, next_send_at = null
            where organization_id = $1 and id = $2 returning sends`,
          [tenantId, taskId, sent.channel, sent.providerMessageId],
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
   *  - after the last one goes unanswered, the task goes to a person to call;
   *  - so does one whose message was refused or reported as not delivered:
   *    nobody can answer what never arrived. Outages are retried first.
   */
  async runFollowUps(
    options: { gapHours?: number; maxSends?: number; firstDelayMinutes?: number; quietHours?: boolean; maxOrderAgeDays?: number; stopping?: () => boolean } = {},
  ): Promise<{ sent: number; escalated: number; failed: number }> {
    // Nobody is woken up by a message.
    if (options.quietHours && !withinCallingHours(this.deps.clock.now())) return { sent: 0, escalated: 0, failed: 0 };
    const gap = options.gapHours ?? 4;
    const max = options.maxSends ?? 3;
    const firstDelay = options.firstDelayMinutes ?? 2;
    const client = await this.deps.pool.connect();
    let due: { id: string; organization_id: string; sends: number; undelivered: boolean }[];
    try {
      due = (
        await client.query(
          // Only orders a "yes" can confirm, and only while nobody here is calling.
          `select t.id, t.organization_id, t.sends, coalesce(d.status = 'failed', false) as undelivered from cod_tasks t
             left join message_deliveries d on d.organization_id = t.organization_id and d.provider_message_id = t.last_message_id and d.channel = t.last_channel
             join orders o on o.organization_id = t.organization_id and o.id = t.order_id and o.status = 'validated'
            where t.status = 'pending' and t.assigned_to is null and t.next_attempt_at is null
              -- An old order validated in a clean-up must not message its customer.
              and o.created_at > now() - make_interval(days => $3)
              and (t.next_send_at is null or t.next_send_at <= now())
              and not ${FLOW_ASKS("t.order_id", "$4")}
              and (d.status = 'failed' or (t.sends = 0 and t.created_at < now() - make_interval(mins => $1))
                or (t.sends > 0 and t.last_sent_at < now() - make_interval(hours => $2)))
            order by t.created_at limit 500`,
          [firstDelay, gap, options.maxOrderAgeDays ?? 14, this.deps.flowsOff === true],
        )
      ).rows;
    } finally {
      client.release();
    }
    let sent = 0;
    let escalated = 0;
    let failed = 0;
    const reachable = new Map<string, boolean>();
    const unclear = new Map<string, number>();
    for (const task of due) {
      // The batch takes a while: it may be evening by now, or the server is going down.
      if (options.stopping?.() || (options.quietHours && !withinCallingHours(this.deps.clock.now()))) break;
      if (!reachable.has(task.organization_id)) {
        // One business whose connection can't even be read must not stop the others' questions.
        reachable.set(task.organization_id, await this.deps.messenger.canReach(task.organization_id).catch(() => { failed++; return false; }));
      }
      if (!reachable.get(task.organization_id)) continue;
      try {
        // The batch takes a while to send: someone may have taken or answered this one meanwhile.
        if (!(await this.claimAutomatic(task.organization_id, task.id, gap))) continue;
        if (task.undelivered || task.sends >= max) {
          await this.toPerson(task.organization_id, task.id);
          escalated++;
        } else {
          await this.send(task.organization_id, task.id);
          sent++;
          unclear.delete(task.organization_id);
        }
      } catch (error) {
        failed++;
        const failure = failureOf(error);
        // Someone or something else has just asked them.
        if (error instanceof CodError) continue;
        // It may have arrived: a program doesn't ask a second time, a person calls. An answer to it still counts.
        if (failure === "uncertain") {
          const row = (unclear.get(task.organization_id) ?? 0) + 1;
          unclear.set(task.organization_id, row);
          // Nobody is answering there: this business's other questions wait for the next round.
          if (row >= UNCLEAR_IN_A_ROW) reachable.set(task.organization_id, false);
          await this.toPerson(task.organization_id, task.id);
          escalated++;
          continue;
        }
        if (failure === "account") {
          // Nobody can be reached until the account is fixed: the orders wait, visibly not asked.
          reachable.set(task.organization_id, false);
          await withOrg(this.deps.pool, task.organization_id, (c) =>
            c.query("update cod_tasks set next_send_at = now() + make_interval(mins => $3) where organization_id = $1 and id = $2", [task.organization_id, task.id, ACCOUNT_WAIT_MINUTES]));
          continue;
        }
        const tries = await withOrg(this.deps.pool, task.organization_id, async (c) =>
          (await c.query<{ n: number }>(
            "update cod_tasks set send_failures = send_failures + 1 where organization_id = $1 and id = $2 returning send_failures as n",
            [task.organization_id, task.id])).rows[0]?.n ?? MAX_TRIES);
        const wait = failure === "refused" ? null : retryAfterMinutes(tries);
        if (wait === null) {
          await this.toPerson(task.organization_id, task.id);
          escalated++;
        } else {
          await withOrg(this.deps.pool, task.organization_id, (c) =>
            c.query("update cod_tasks set next_send_at = now() + make_interval(mins => $3) where organization_id = $1 and id = $2", [task.organization_id, task.id, wait]));
        }
      }
    }
    return { sent, escalated, failed };
  }

  private async toPerson(tenantId: string, taskId: string): Promise<void> {
    await withOrg(this.deps.pool, tenantId, (c) =>
      c.query("update cod_tasks set status = 'needs_agent' where organization_id = $1 and id = $2 and status = 'pending'", [tenantId, taskId]));
  }

  /**
   * Still for the machine, and taken by this run: if the server stops in the
   * middle of a send, the next one waits the normal gap and does not repeat it.
   */
  private async claimAutomatic(tenantId: string, taskId: string, gapHours: number): Promise<boolean> {
    return withOrg(this.deps.pool, tenantId, async (c) => {
      // Locked first, then looked at: an automation that asks takes the same lock.
      await c.query("select 1 from cod_tasks where organization_id = $1 and id = $2 for update", [tenantId, taskId]);
      return (await c.query(
        `update cod_tasks t set next_send_at = now() + make_interval(hours => $3) from orders o
          where o.organization_id = t.organization_id and o.id = t.order_id and o.status = 'validated'
            and t.organization_id = $1 and t.id = $2 and t.status = 'pending' and t.assigned_to is null and t.next_attempt_at is null
            and (t.next_send_at is null or t.next_send_at <= now())
            and not ${FLOW_ASKS("t.order_id", "$4")}`,
        [tenantId, taskId, gapHours, this.deps.flowsOff === true])).rowCount! > 0;
    });
  }

  /**
   * A reply that arrived on WhatsApp from a phone number. A tapped button
   * names its own order. A typed answer goes to the message it answers, else
   * to that customer's only open question: one that was really asked, before
   * they wrote, and with no message of a person in between. When it isn't
   * sure, nothing is confirmed or cancelled and a person sees the words.
   * Null when nothing was applied.
   */
  async replyFromPhone(
    tenantId: string,
    phone: string,
    text: string,
    message: { messageId?: string; choiceId?: string; answersTo?: string; writtenAt?: Date; personWroteAt?: Date | null } = {},
  ): Promise<{ taskId: string; understood: boolean; outcome: CallResult | null } | null> {
    const digits = digitsOnly(phone);
    if (digits.length < 8) return null;
    const tap = readTap(message.choiceId);
    if (tap) return this.tapped(tenantId, digits, tap, message.messageId ?? "");
    const requestId = message.messageId ? requestIdOf(message.messageId) : undefined;
    const said = parseConfirmationReply(text);
    const { messageId } = message;
    // Broken off before: only the order it was about then may be changed.
    const before = messageId ? await this.server((c) => readFor(c, tenantId, messageId)) : null;
    const { repeated, tasks: found } = await withOrg(this.deps.pool, tenantId, async (c) => ({
      // Meta may deliver one message twice; the second must not reach another order.
      repeated: requestId ? (await c.query<{ task_id: string; outcome: CallResult }>(
        "select task_id, outcome from cod_attempts where organization_id = $1 and request_id = $2", [tenantId, requestId])).rows[0] : undefined,
      tasks: (await c.query<{ id: string; order_id: string; order_status: string; open: boolean; asked: boolean; since: Date | null; last: Date | null }>(
        // A quick customer answers before the provider told us that the question is out.
        `select t.id, t.order_id, o.status as order_status, t.sends > 0 or coalesce(t.sending_at > now() - interval '2 minutes', false) as asked,
                least(t.first_sent_at, t.sending_at, t.last_sent_at) as since, t.last_sent_at as last,
                t.status in ('pending','needs_agent') and o.status in ('pending','on_hold','validated') as open
           from cod_tasks t join orders o on o.id = t.order_id join customers cu on cu.id = o.customer_id
          where t.organization_id = $1 and ${THEIR_PHONE("$2")}
            and case when $3::text is null then t.status in ('pending','needs_agent') and o.status in ('pending','on_hold','validated')
                     else $3 = any(t.message_ids) end
          order by t.created_at limit 50`, [tenantId, digits, message.answersTo ?? null])).rows,
    }));
    if (repeated) return { taskId: repeated.task_id, understood: true, outcome: repeated.outcome };
    if (before && requestId && said) {
      // These words already moved the order and then broke off: the same answer is completed, nobody else is bothered.
      const done = await this.finish(tenantId, before.orderId, said, requestId, text.trim().slice(0, 500));
      if (done) return { taskId: done.taskId, understood: true, outcome: done.outcome };
    }
    const tasks = before ? found.filter((t) => t.order_id === before.orderId) : found;
    const asked = tasks.filter((t) => t.asked);
    const candidates = asked.length > 0 ? asked : tasks;
    const [task] = candidates;
    if (!task) return null;
    if (candidates.length > 1 || !task.open) {
      // Every open question they may mean goes to a person, readable or not.
      for (const t of candidates) {
        const readable = said || startsWithNo(text) || mentionsCancel(text);
        // Never asked about: it keeps its turn to be asked.
        if (t.open && !t.asked) { if (readable) await this.notAsked(tenantId, t, text, messageId); }
        else if (readable || t.open) await this.leaveToPerson(tenantId, t, text, messageId ?? "");
      }
      return null;
    }
    // Nobody asked about this order: "no" may be meant for anything, and a cancelled order does not come back.
    if (!task.asked) {
      if (said || startsWithNo(text) || mentionsCancel(text)) await this.notAsked(tenantId, task, text, messageId);
      return null;
    }
    if (!before && !message.answersTo && !isAnswerTo(task, message.writtenAt ?? this.deps.clock.now(), message.personWroteAt ?? null)) {
      await this.leaveToPerson(tenantId, task, text, messageId ?? "");
      return null;
    }
    if (messageId) await this.server((c) => readAs(c, tenantId, messageId, task.order_id, "usual"));
    const result = await this.reply(tenantId, task.id, text, undefined, requestId);
    // They answered our question in words we can't read: a person does, and nobody asks them the same again.
    if (!result.understood && (task.asked || startsWithNo(text) || mentionsCancel(text))) await this.leaveWords(tenantId, task.order_id, text, messageId ?? "");
    return { taskId: task.id, understood: result.understood, outcome: result.outcome };
  }

  private server<T>(work: (c: PoolClient) => Promise<T>): Promise<T> {
    return runAsServer(async () => {
      const client = await this.deps.pool.connect();
      try {
        return await work(client);
      } finally {
        client.release();
      }
    });
  }

  /** "Stop", or a number that fits no one question, can still be meant for an open one: the orders are left alone, and a person reads it. */
  async leaveWithAll(tenantId: string, phone: string, text: string, messageId: string): Promise<void> {
    const digits = digitsOnly(phone);
    if (digits.length < 8) return;
    const asked = await withOrg(this.deps.pool, tenantId, (c) => c.query<{ order_id: string }>(
      `select o.id as order_id from orders o join customers cu on cu.id = o.customer_id
        where o.organization_id = $1 and ${THEIR_PHONE("$2")} and o.status in ('pending','on_hold','validated')
          and (exists (select 1 from cod_tasks t where t.order_id = o.id and t.sends > 0 and t.status in ('pending','needs_agent'))
               -- An automation asked, and waits for the answer.
               or exists (select 1 from flow_runs r where r.organization_id = o.organization_id and r.order_id = o.id and r.asked_at is not null and r.status in ('running','waiting')))
        order by o.created_at limit 50`, [tenantId, digits]));
    for (const t of asked.rows) await this.leaveWords(tenantId, t.order_id, text, messageId);
  }

  /** Words an automation could not place: kept on the order, and a person takes its open question. */
  async leaveWords(tenantId: string, orderId: string, text: string, messageId: string): Promise<void> {
    // The note is written once; the question is handed over again if that broke off.
    await this.note(tenantId, orderId, `Customer wrote "${text.trim().slice(0, 200)}". SATURN did not change the order.`, messageId);
    await withOrg(this.deps.pool, tenantId, (c) =>
      c.query("update cod_tasks set status = 'needs_agent' where organization_id = $1 and order_id = $2 and status = 'pending'", [tenantId, orderId]));
  }

  /** While an automation waits for this customer's answer, asking again would only confuse. */
  private async assertNotAskedByFlow(tenantId: string, orderId: string): Promise<void> {
    const asked = await withOrg(this.deps.pool, tenantId, (c) => c.query(
      "select 1 from flow_runs where organization_id = $1 and order_id = $2 and asked_at is not null and status in ('running', 'waiting') limit 1", [tenantId, orderId]));
    if (asked.rowCount) throw new CodError("An automation has just asked this customer and waits for the answer.", 409, "flow-asked");
  }

  /** The words are kept on the order. An open question goes to a person; "cancel" after the answer opens a problem. */
  private async leaveToPerson(tenantId: string, task: { id: string; order_id: string; order_status: string; open: boolean }, text: string, messageId: string): Promise<void> {
    const first = await this.note(tenantId, task.order_id, `Customer wrote "${text.trim().slice(0, 200)}". SATURN did not change the order: it was not clear that this answers its question.`, messageId);
    if (task.open) await this.toPerson(tenantId, task.id);
    else if (first && (mentionsCancel(text) || parseConfirmationReply(text) === "cancelled") && canTransition(task.order_status as OrderState, "cancelled")) {
      await this.askForChange(tenantId, task.order_id, text.trim().slice(0, 200));
    }
  }

  /** A bare "no" or "2" may be meant for anything: a note. "Cancel the order" is a wish of its own: a person reads it. */
  private async notAsked(tenantId: string, task: { id: string; order_id: string }, text: string, messageId = ""): Promise<void> {
    await this.note(tenantId, task.order_id, `Customer wrote "${text.trim().slice(0, 200)}". SATURN did not change the order: it had not asked about it.`, messageId);
    if (mentionsCancel(text)) await this.toPerson(tenantId, task.id);
  }

  /** A note from the customer's message, once per message. */
  private async note(tenantId: string, orderId: string, words: string, messageId: string): Promise<boolean> {
    return withOrg(this.deps.pool, tenantId, async (c) => {
      // Two servers at once write one.
      if (messageId) await c.query("select pg_advisory_xact_lock(hashtextextended($1, 14))", [messageId]);
      return (await c.query(
        `insert into order_events (organization_id, order_id, event_type, note, customer_visible, source, metadata)
         select $1, $2, 'note', $3, false, 'customer', $4::jsonb
          where $5 = '' or not exists (select 1 from order_events e where e.organization_id = $1 and e.order_id = $2 and e.metadata ->> 'messageId' = $5)`,
        [tenantId, orderId, words, JSON.stringify(messageId ? { messageId } : {}), messageId])).rowCount! > 0;
    });
  }

  /** A tapped choice, only from a phone of that customer. The next question goes to the phone that tapped. */
  private async tapped(tenantId: string, digits: string, tap: Tap, messageId: string) {
    const { taskId } = tap;
    const task = await withOrg(this.deps.pool, tenantId, async (c) =>
      (await c.query<{ order_id: string }>(
        `select t.order_id from cod_tasks t join orders o on o.id = t.order_id join customers cu on cu.id = o.customer_id
          where t.organization_id = $1 and t.id = $2 and ${THEIR_PHONE("$3")}`, [tenantId, taskId, digits])).rows[0]);
    if (!task) return null;
    const phone = `+${digits}`;
    const nothing = { taskId, understood: true, outcome: null };

    if (tap.kind === "why") return { ...nothing, understood: await this.saveReason(tenantId, task.order_id, tap.reason) };
    if (tap.kind === "later") {
      const now = await this.taskWithOrder(tenantId, taskId);
      if (now.status === "resolved") throw new CodError("This order is already answered.");
      this.assertAwaiting(now);
      // Kept before asking which day: if that question fails, or gets no answer, a person still calls.
      if (!(await this.note(tenantId, task.order_id, "Customer asked by message for a call on another day.", messageId))) return nothing;
      await this.toPerson(tenantId, taskId);
      await this.ask(tenantId, {
        to: phone,
        body: "تحب نكلمك يوم إيه؟\nWhich day should we call you?",
        buttons: daysToOffer(this.deps.clock.now()).map((d) => ({ id: `cod_day:${taskId}:${d.day}`, title: d.title })),
      });
      return nothing;
    }
    if (tap.kind === "day") {
      const callbackAt = callTimeOn(tap.day);
      // A tap on an old message: that day has passed.
      if (callbackProblem(callbackAt, this.deps.clock.now())) return { ...nothing, understood: false };
      const before = await this.alreadySaved(tenantId, taskId, requestIdOf(messageId), "call_back");
      await this.answer(tenantId, taskId, {
        result: "call_back", source: "customer_reply", actor: null, callbackAt, response: "Customer chose the day by message", requestId: requestIdOf(messageId),
      });
      if (!before) await this.ask(tenantId, { to: phone, body: "تمام، هنكلمك في اليوم ده.\nDone, we will call you that day." });
      return { taskId, understood: true, outcome: "call_back" as const };
    }
    const requestId = requestIdOf(messageId);
    const outcome = tap.kind === "confirm" ? "confirmed" : "cancelled";
    const repeated = await this.alreadySaved(tenantId, taskId, requestId, outcome);
    const result = await this.answer(tenantId, taskId, { result: outcome, source: "customer_reply", actor: null, requestId });
    if (tap.kind === "cancel" && !repeated && result.orderStatus !== "cancelled") {
      // Never tell a customer it is cancelled while it is not.
      await this.ask(tenantId, { to: phone, body: "وصلنا طلبك بإلغاء الأوردر، وهنراجعه ونكلمك.\nWe got your wish to cancel. We will check it and contact you." });
    } else if (tap.kind === "cancel" && !repeated && (await this.asks(tenantId))) {
      await this.ask(tenantId, {
        to: phone,
        body: "الطلب اتلغى. ممكن تقولنا السبب؟\nYour order is cancelled. May we ask why?",
        list: { open: "اختار السبب", rows: REASONS_TO_ASK.map((r) => ({ id: `cod_why:${taskId}:${r.reason}`, title: r.title })) },
      });
    }
    return { taskId, understood: true, outcome: result.outcome };
  }

  /** A second question. The answer before it is already saved, so not getting through changes nothing. */
  private async ask(tenantId: string, message: Omit<Parameters<OrgMessenger["send"]>[1], "purpose">): Promise<void> {
    await this.deps.messenger.send(tenantId, { ...message, purpose: "reply" }).catch(() => undefined);
  }

  /** The first reason given counts, and never replaces one a person here chose. */
  async saveReason(tenantId: string, orderId: string, reason: string): Promise<boolean> {
    return withOrg(this.deps.pool, tenantId, async (c) => {
      const saved = await c.query(
        "update orders set cancel_reason = $3 where organization_id = $1 and id = $2 and status = 'cancelled' and cancel_reason = 'customer_reply'",
        [tenantId, orderId, reason]);
      if (!saved.rowCount) return false;
      await c.query(
        `insert into order_events (organization_id, order_id, event_type, note, customer_visible, source, metadata)
         values ($1, $2, 'note', $3, false, 'customer', $4::jsonb)`,
        [tenantId, orderId, `Customer gave a reason by message: ${reason.replaceAll("_", " ")}`, JSON.stringify({ cancelReason: reason })]);
      return true;
    });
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
    by: { source: "customer_reply" | "agent"; actor: Actor; response?: string; asker?: Asker; requestId?: string },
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
  async answer(tenantId: string, taskId: string, input: AnswerInput): Promise<AnswerResult> {
    try {
      return await this.answerOnce(tenantId, taskId, input);
    } catch (error) {
      const refusal = error as { statusCode?: number; status?: number };
      // A fault stays a fault: asking again finishes it. A refusal may only mean that the same press, sent twice, was faster.
      if (!input.requestId || (refusal.statusCode ?? refusal.status ?? 500) >= 500) throw error;
      const task = await this.taskWithOrder(tenantId, taskId);
      const same = (await this.alreadySaved(tenantId, taskId, input.requestId, input.result))
        || (task.status === "resolved" && (await this.brokeOff(tenantId, task.order_id, input)));
      if (!same) throw error;
      return this.answerOnce(tenantId, taskId, input);
    }
  }

  private async answerOnce(
    tenantId: string,
    taskId: string,
    input: {
      result: CallResult;
      source: "customer_reply" | "agent";
      actor: Actor;
      response?: string;
      callbackAt?: Date | null;
      cancelReason?: RecordedCancelReason;
      /** Who wrote it down and what they may do; absent when the customer answered SATURN directly. */
      asker?: Asker;
      /** One press of a button; repeating it saves nothing. */
      requestId?: string;
      /** See OrderEventContext. */
      onlyIfFree?: boolean;
    },
  ): Promise<AnswerResult> {
    const { result } = input;
    const task = await this.taskWithOrder(tenantId, taskId);
    if (input.requestId && (await this.alreadySaved(tenantId, taskId, input.requestId, result))) {
      // The first try may have stopped between saving the call and opening the problem.
      if (result === "changed") await this.askForChange(tenantId, task.order_id, input.response);
      return { taskId, outcome: result, orderStatus: task.order_status, status: task.status, nextCallAt: task.next_attempt_at?.toISOString() ?? null };
    }
    if (input.requestId && task.status === "resolved" && (await this.brokeOff(tenantId, task.order_id, input))) {
      // This very answer moved the order and then broke off: its stock may still be held, and its record is missing.
      if (result === "cancelled" && task.order_status === "cancelled") await this.deps.releaseStock(tenantId, task.order_id, input.actor);
      return { taskId, outcome: result, orderStatus: task.order_status, ...(await this.saveCall(tenantId, task.order_id, taskId, input)) };
    }
    if (task.status === "resolved") throw new CodError("This order is already answered.");
    this.assertAwaiting(task);
    if (result === "confirmed" && task.order_status !== "validated") {
      throw new CodError(`Only a validated order can be confirmed (this one is "${task.order_status}").`, 409);
    }
    const byCustomer = input.source === "customer_reply";
    // A customer's own reply is theirs, not the team's.
    const event = { expectedFrom: task.order_status, ...(byCustomer ? { source: "customer" as const } : {}), ...(input.requestId ? { callId: input.requestId } : {}) };
    let orderStatus = task.order_status;
    let cancellation: Cancellation | undefined;
    if (result === "confirmed") {
      const note = byCustomer ? "Customer answered the confirmation" : (input.response ?? "Confirmed by the team");
      orderStatus = (await this.deps.lifecycle.transition(tenantId, task.order_id, "confirmed", input.actor, note, event)).to;
    } else if (result === "cancelled") {
      const cancelReason = input.cancelReason ?? (byCustomer ? ("customer_reply" as const) : undefined);
      const note = byCustomer ? "Customer cancelled at confirmation" : (input.response ?? "Cancelled at confirmation");
      if (this.deps.cancellations && (await this.deps.cancellations.approved(tenantId))) {
        cancellation = await this.deps.cancellations.ask(tenantId, task.order_id, input.asker ?? { actor: null, can: () => false }, {
          reason: cancelReason ?? "other", source: byCustomer ? "message" : "call", sourceRef: input.requestId, note, expectedFrom: task.order_status,
        });
        orderStatus = cancellation.orderStatus;
      } else orderStatus = (await this.deps.lifecycle.transition(tenantId, task.order_id, "cancelled", input.actor, note,
        { ...event, ...(cancelReason ? { cancelReason } : {}), ...(input.onlyIfFree ? { onlyIfFree: true } : {}) })).to;
    }
    const saved = await this.saveCall(tenantId, task.order_id, taskId, input);
    if (result === "changed") await this.askForChange(tenantId, task.order_id, input.response);
    return { taskId, outcome: result, orderStatus, ...saved, ...(cancellation ? { cancellation } : {}) };
  }

  /** Completes the customer's own answer that moved the order and then broke off. Null when there is none. */
  async finish(tenantId: string, orderId: string, result: CallResult, requestId: string, response?: string): Promise<AnswerResult | null> {
    const half = (await withOrg(this.deps.pool, tenantId, (c) => c.query<{ id: string }>(
      "select id from cod_tasks where organization_id = $1 and order_id = $2 and status = 'resolved' order by created_at desc limit 1", [tenantId, orderId]))).rows[0];
    if (!half || !(await this.brokeOff(tenantId, orderId, { result, requestId, actor: null }))) return null;
    return this.answer(tenantId, half.id, { result, source: "customer_reply", actor: null, requestId, ...(response ? { response } : {}) });
  }

  /** Whether the order was moved to this answer by this same press of this same person. */
  private async brokeOff(tenantId: string, orderId: string, { result, requestId, actor }: Pick<AnswerInput, "result" | "requestId" | "actor">): Promise<boolean> {
    if (!requestId || (result !== "confirmed" && result !== "cancelled")) return false;
    return withOrg(this.deps.pool, tenantId, async (c) => (await c.query(
      `select 1 from order_events where organization_id = $1 and order_id = $2 and to_status = $3 and metadata ->> 'callId' = $4 and actor_id is not distinct from $5
       union all
       select 1 from order_cancellations where organization_id = $1 and order_id = $2 and source_ref = $4 and status = 'done' and $3 = 'cancelled' and actor_id is not distinct from $5
       limit 1`, [tenantId, orderId, result, requestId, actor?.id ?? null])).rowCount! > 0);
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
    input: AnswerInput,
  ): Promise<{ status: string; nextCallAt: string | null }> {
    const { result } = input;
    const final = result === "confirmed" || result === "cancelled";
    const now = this.deps.clock.now();
    const userId = input.actor?.type === "user" ? input.actor.id : null;
    const maxTries = UNREACHED.includes(result) ? await this.deps.maxTries?.(tenantId) : undefined;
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
      const follow = followUpAfter(result, unanswered, now, input.callbackAt ?? null, maxTries);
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
    asker?: Asker,
    requestId?: string,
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
      ...(asker ? { asker } : {}),
      ...(requestId ? { requestId } : {}),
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
          phone: string; full_name: string | null; amount_minor: number; paid_minor: number; currency: string; next_attempt_at: Date | null;
        }>(
          `select t.status, t.next_attempt_at, t.order_id, o.order_number, o.status as order_status, cu.phone,
                  cu.full_name, ${askedOfCustomer("o", "p")}, o.currency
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
    return { ...row, amount_minor: Number(row.amount_minor), paid_minor: Number(row.paid_minor) };
  }
}
