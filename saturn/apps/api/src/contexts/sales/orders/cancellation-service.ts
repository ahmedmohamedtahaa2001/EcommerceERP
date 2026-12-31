import { canTransition, type OrderState, type Permission, type RecordedCancelReason } from "@saturn/domain";
import type { Pool } from "pg";

import { withOrg } from "../../../infrastructure/supabase/with-org";
import type { ApprovalService } from "../../automation/approvals/service";
import { cancellationFacts } from "./cancellation-facts";
import { OrderError, OrderNotFoundError, OrderValidationError } from "./errors";
import type { OrderLifecycleService } from "./lifecycle-service";

/**
 * Cancelling under the approved access policy (G02). Every wish to cancel is
 * a row first: who said so, how and when. The order is cancelled only when
 * the wish is authorized and nothing stands against it: the order's own
 * state, a live parcel, money already paid, and what Shopify says at that
 * moment. A cancellation can't be undone, in SATURN or in Shopify, and it
 * never refunds money.
 */

/** What a customer says themselves. Any other reason is the business's own and needs an approval. */
const CUSTOMER_REASONS: readonly RecordedCancelReason[] = ["changed_mind", "price", "shipping_cost", "delivery_time", "ordered_by_mistake", "customer_reply"];

export type Blocker = "order_state" | "parcel" | "parcel_unknown" | "paid" | "shopify_fulfilled" | "shopify_unknown";
export type CancellationStatus = "waiting_approval" | "blocked" | "authorized" | "done" | "rejected" | "withdrawn";

/** Who asks, and what they may do. `null` as the actor is the customer. */
export interface Asker {
  actor: { type: "user" | "api_key"; id: string } | null;
  can(permission: Permission): boolean;
}

export interface CancelInput {
  reason: RecordedCancelReason;
  source: "call" | "message" | "console" | "duplicate" | "program";
  /** The message or call it came from. */
  sourceRef?: string | undefined;
  note?: string | undefined;
  expectedFrom?: string | undefined;
}

export interface Cancellation {
  id: string;
  orderId: string;
  orderNumber: string;
  orderStatus: string;
  kind: "refusal" | "request";
  source: CancelInput["source"];
  sourceRef: string | null;
  reason: string;
  note: string | null;
  actorName: string | null;
  status: CancellationStatus;
  blockers: Blocker[];
  approvalId: string | null;
  paymentDisposition: "refunded" | "not_paid" | null;
  paymentReference: string | null;
  closedReason: string | null;
  createdAt: Date;
  closedAt: Date | null;
}

/** What Shopify says about the order right now. Null: the order is not from Shopify. */
export interface ShopifyOrderNow {
  cancelled: boolean;
  fulfilled: boolean;
  /** Money the customer paid and did not get back. */
  paid: boolean;
  /** Shopify says there is no money of the customer's any more. */
  settled: boolean;
}

export class CancellationError extends OrderError {}

const OPEN = "('waiting_approval', 'blocked', 'authorized')";
const SELECT = `
  select x.*, o.order_number, o.status as order_status, app_member_name(x.organization_id, x.actor_id) as actor_name
    from order_cancellations x join orders o on o.id = x.order_id`;

function toCancellation(r: Record<string, unknown>): Cancellation {
  return {
    id: r.id as string, orderId: r.order_id as string, orderNumber: r.order_number as string, orderStatus: r.order_status as string,
    kind: r.kind as Cancellation["kind"], source: r.source as CancelInput["source"], sourceRef: r.source_ref as string | null,
    reason: r.reason as string, note: r.note as string | null, actorName: r.actor_name as string | null,
    status: r.status as CancellationStatus, blockers: r.blockers as Blocker[], approvalId: r.approval_id as string | null,
    paymentDisposition: r.payment_disposition as Cancellation["paymentDisposition"], paymentReference: r.payment_reference as string | null,
    closedReason: r.closed_reason as string | null, createdAt: r.created_at as Date, closedAt: r.closed_at as Date | null,
  };
}

/** Read before an order moves: whether cancelling needs a row first, and whether one is waiting. */
export const cancelGate = (pool: Pool) => (tenantId: string, orderId: string): Promise<{ asked: boolean; waiting: boolean }> =>
  withOrg(pool, tenantId, async (c) => (await c.query<{ asked: boolean; waiting: boolean }>(
    `select coalesce((select access_policy = 'approved' from organizations where id = $1), false) as asked,
            -- After going back to today's rules an old wish stops nobody.
            exists (select 1 from order_cancellations c join organizations g on g.id = c.organization_id and g.access_policy = 'approved'
                     where c.organization_id = $1 and c.order_id = $2 and c.status in ${OPEN}) as waiting`, [tenantId, orderId])).rows[0]!);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class CancellationService {
  constructor(private readonly deps: {
    pool: Pool;
    lifecycle: Pick<OrderLifecycleService, "transition">;
    approvals: ApprovalService;
    /** Reads the order in Shopify now; throws when Shopify does not answer. */
    shopifyNow: (tenantId: string, orderId: string) => Promise<ShopifyOrderNow | null>;
  }) {
    deps.approvals.onDecided("order.cancel", async (tenantId, request, client) => {
      const yes = request.status === "approved";
      const row = (await client.query<{ order_id: string }>(
        `update order_cancellations
            set status = $3, authorized_at = case when $4 then now() end,
                closed_at = case when $4 then null else now() end, closed_by = case when $4 then null else $5::uuid end,
                closed_reason = case when $4 then null else $6 end
          where organization_id = $1 and approval_id = $2 and status = 'waiting_approval' returning order_id`,
        [tenantId, request.id, yes ? "authorized" : "rejected", yes, request.decidedBy, request.decisionReason])).rows[0];
      if (!row) throw new CancellationError("cancel-closed", "This cancellation was already closed.", 409);
    });
  }

  async approved(tenantId: string): Promise<boolean> {
    return withOrg(this.deps.pool, tenantId, async (c) =>
      (await c.query("select 1 from organizations where id = $1 and access_policy = 'approved'", [tenantId])).rowCount === 1);
  }

  /** Records the wish and, when it is allowed and safe, cancels the order. */
  async ask(tenantId: string, orderId: string, by: Asker, input: CancelInput): Promise<Cancellation> {
    const byCustomer = by.actor === null;
    if (input.sourceRef) {
      const same = await withOrg(this.deps.pool, tenantId, async (c) => (await c.query<{ id: string }>(
        "select id from order_cancellations where organization_id = $1 and order_id = $2 and source_ref = $3 and status <> 'withdrawn' limit 1", [tenantId, orderId, input.sourceRef])).rows[0]?.id);
      if (same) {
        const before = await this.get(tenantId, same);
        // Broken off between writing the wish down and carrying it out: everything is looked at again.
        return before.status === "authorized" ? this.carryOut(tenantId, same, by.actor) : before;
      }
    }
    const refusal = byCustomer || (CUSTOMER_REASONS.includes(input.reason) && input.source !== "duplicate");
    if (!byCustomer) {
      const may = by.can("orders:cancel") || by.can("orders:request_cancel") || (refusal && by.can("orders:record_refusal"));
      if (!may) throw new CancellationError("forbidden", "You may not ask for a cancellation.", 403);
    }
    // A program never approves for the business; it records or asks.
    const authority = by.actor?.type === "user" && by.can("orders:cancel");
    const authorized = authority || (refusal && (byCustomer || by.can("orders:record_refusal")));
    const id = await withOrg(this.deps.pool, tenantId, async (c) => {
      const order = (await c.query<{ order_number: string; status: string }>(
        "select order_number, status from orders where organization_id = $1 and id = $2 for update", [tenantId, orderId])).rows[0];
      if (!order) throw new OrderNotFoundError();
      if (order.status === "cancelled") throw new CancellationError("invalid-transition", "This order is already cancelled.", 409);
      if (input.expectedFrom && input.expectedFrom !== order.status) throw new CancellationError("invalid-transition", "The order moved meanwhile. Look again.", 409);
      const open = (await c.query<{ id: string; kind: string; approval_id: string | null; status: string }>(
        `select id, kind, approval_id, status from order_cancellations where organization_id = $1 and order_id = $2 and status in ${OPEN} for update`, [tenantId, orderId])).rows[0];
      if (open) {
        // The customer's own word, or someone with the authority, settles a question that was waiting.
        if (open.status !== "waiting_approval" || !authorized) throw new CancellationError("cancel-open", "A cancellation of this order is already waiting.", 409);
        await c.query("update order_cancellations set status = 'withdrawn', closed_at = now(), closed_reason = 'replaced' where id = $1", [open.id]);
      }
      const approvalId = authorized ? null : await this.deps.approvals.raise(c, tenantId, {
        kind: "order.cancel", subjectType: "order", subjectId: orderId,
        summary: `${order.order_number}: ${input.reason.replaceAll("_", " ")}${input.note ? ` (${input.note})` : ""}`,
        payload: { reason: input.reason, source: input.source, orderNumber: order.order_number, note: input.note ?? null },
        requestedBy: by.actor?.type === "user" ? by.actor.id : null,
      });
      return (await c.query<{ id: string }>(
        `insert into order_cancellations (organization_id, order_id, kind, source, source_ref, reason, note, actor_type, actor_id, status, approval_id, authorized_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, case when $10 = 'authorized' then now() end) returning id`,
        [tenantId, orderId, refusal ? "refusal" : "request", input.source, input.sourceRef ?? null, input.reason, input.note ?? null,
          by.actor?.type ?? null, by.actor?.id ?? null, authorized ? "authorized" : "waiting_approval", approvalId])).rows[0]!.id;
    });
    return authorized ? this.carryOut(tenantId, id, by.actor) : this.get(tenantId, id);
  }

  /** Looks at everything that matters again, then cancels or says what is in the way. */
  async carryOut(tenantId: string, id: string, actor: Asker["actor"]): Promise<Cancellation> {
    const row = await this.get(tenantId, id);
    if (row.status !== "authorized" && row.status !== "blocked") throw new CancellationError("cancel-closed", "This cancellation is not waiting to be carried out.", 409);
    const blockers = await this.blockers(tenantId, row);
    if (blockers.length > 0) {
      await this.set(tenantId, id, "blocked", blockers);
      return this.get(tenantId, id);
    }
    if (row.status === "blocked") await this.set(tenantId, id, "authorized", []);
    try {
      await this.deps.lifecycle.transition(tenantId, row.orderId, "cancelled", actor, row.note ?? undefined, {
        expectedFrom: row.orderStatus, cancelReason: row.reason as RecordedCancelReason, cancellationId: id,
        ...(row.source === "message" && !actor ? { source: "customer" as const } : {}),
      });
    } catch (error) {
      // Something changed in between: the order, a payment, a parcel or the wish itself. It stays, visibly not carried out.
      if (!(error instanceof OrderError)) throw error;
      const now = await this.get(tenantId, id);
      if (now.status === "authorized") {
        const found = await this.blockers(tenantId, now);
        await this.set(tenantId, id, "blocked", found.length > 0 ? found : ["order_state"]);
      }
    }
    return this.get(tenantId, id);
  }

  private async set(tenantId: string, id: string, status: "blocked" | "authorized", blockers: Blocker[]): Promise<void> {
    await withOrg(this.deps.pool, tenantId, (c) => c.query(
      "update order_cancellations set status = $3, blockers = $4 where organization_id = $1 and id = $2 and status in ('blocked', 'authorized')", [tenantId, id, status, blockers]));
  }

  /** What stands against cancelling this order now, under either access policy. Changes nothing. */
  async standsAgainst(tenantId: string, orderId: string): Promise<Blocker[]> {
    return this.blockers(tenantId, { orderId, paymentDisposition: null });
  }

  private async blockers(tenantId: string, row: Pick<Cancellation, "orderId" | "paymentDisposition">): Promise<Blocker[]> {
    const facts = await withOrg(this.deps.pool, tenantId, async (c) => {
      const order = (await c.query<{ status: string }>("select status from orders where organization_id = $1 and id = $2", [tenantId, row.orderId])).rows[0];
      return { status: order?.status ?? "", ...(await cancellationFacts(c, tenantId, row.orderId)) };
    });
    const out: Blocker[] = [];
    if (!canTransition(facts.status as OrderState, "cancelled")) out.push("order_state");
    if (facts.parcel) out.push("parcel");
    if (facts.parcel_unknown) out.push("parcel_unknown");
    let paidNow = facts.collected;
    let paid = facts.prepaid;
    let fulfilled = facts.shopify_status !== null && !["open", "cancelled"].includes(facts.shopify_status);
    try {
      const now = await this.deps.shopifyNow(tenantId, row.orderId);
      // "Pending" on an order that was to be paid in advance may be money on its way.
      if (now) { paid = now.paid || (facts.prepaid && !now.settled); fulfilled = now.fulfilled; paidNow ||= now.paid; }
    } catch {
      out.push("shopify_unknown");
    }
    if (fulfilled) out.push("shopify_fulfilled");
    // "Nothing was paid" was true when it was written; money seen since then, or against it, asks again.
    if (row.paymentDisposition === null ? paid || facts.collected : row.paymentDisposition === "not_paid" && paidNow) out.push("paid");
    return out;
  }

  /** What was decided about the customer's money. SATURN moves none; it records who settled it and how. */
  async settlePayment(tenantId: string, id: string, by: Asker, input: { disposition: unknown; reference: unknown }): Promise<Cancellation> {
    if (by.actor?.type !== "user" || !by.can("refunds:approve")) throw new CancellationError("forbidden", "Only who approves refunds may settle the money.", 403);
    if (input.disposition !== "refunded" && input.disposition !== "not_paid") throw new OrderValidationError("disposition must be refunded or not_paid.");
    const reference = typeof input.reference === "string" ? input.reference.trim().slice(0, 300) : "";
    if (reference === "") throw new OrderValidationError("Write the refund's reference, or how you know nothing was paid.");
    await this.get(tenantId, id);
    const saved = await withOrg(this.deps.pool, tenantId, (c) => c.query(
      `update order_cancellations set payment_disposition = $3, payment_reference = $4, payment_by = $5, payment_at = now()
        where organization_id = $1 and id = $2 and status in ${OPEN}`, [tenantId, id, input.disposition, reference, by.actor!.id]));
    if (!saved.rowCount) throw new CancellationError("cancel-closed", "This cancellation is already closed.", 409);
    return this.get(tenantId, id);
  }

  /** The customer wants the order after all, or it was a mistake. */
  async withdraw(tenantId: string, id: string, by: Asker, why: unknown): Promise<Cancellation> {
    this.mayAct(by);
    const reason = typeof why === "string" ? why.trim().slice(0, 300) : "";
    if (reason === "") throw new OrderValidationError("Write why the order goes on.");
    await this.get(tenantId, id);
    // Closing it also closes the question to the approver and opens the call again (trigger).
    await withOrg(this.deps.pool, tenantId, async (c) => {
      const done = await c.query(
        `update order_cancellations set status = 'withdrawn', closed_at = now(), closed_by = $3, closed_reason = $4
          where organization_id = $1 and id = $2 and status in ${OPEN}`, [tenantId, id, by.actor?.type === "user" ? by.actor.id : null, reason]);
      if (!done.rowCount) throw new CancellationError("cancel-closed", "This cancellation is already closed.", 409);
    });
    return this.get(tenantId, id);
  }

  mayAct(by: Asker): void {
    if (!by.can("orders:cancel") && !by.can("orders:record_refusal") && !by.can("orders:request_cancel")) {
      throw new CancellationError("forbidden", "You may not change a cancellation.", 403);
    }
  }

  async byApproval(tenantId: string, approvalId: string): Promise<Cancellation | null> {
    return withOrg(this.deps.pool, tenantId, async (c) => {
      const r = (await c.query(`${SELECT} where x.organization_id = $1 and x.approval_id = $2`, [tenantId, approvalId])).rows[0];
      return r ? toCancellation(r) : null;
    });
  }

  async get(tenantId: string, id: string): Promise<Cancellation> {
    const row = UUID.test(id) ? await withOrg(this.deps.pool, tenantId, async (c) =>
      (await c.query(`${SELECT} where x.organization_id = $1 and x.id = $2`, [tenantId, id])).rows[0]) : undefined;
    if (!row) throw new CancellationError("cancel-missing", "Cancellation not found.", 404);
    return toCancellation(row);
  }

  async list(tenantId: string, filter: { orderId?: string | undefined; open: boolean }): Promise<Cancellation[]> {
    if (filter.orderId !== undefined && !UUID.test(filter.orderId)) return [];
    return withOrg(this.deps.pool, tenantId, async (c) => (await c.query(
      `${SELECT} where x.organization_id = $1 and ($2::uuid is null or x.order_id = $2) and (not $3::boolean or x.status in ${OPEN})
        order by x.created_at desc limit 200`, [tenantId, filter.orderId ?? null, filter.open])).rows.map(toCancellation));
  }
}
