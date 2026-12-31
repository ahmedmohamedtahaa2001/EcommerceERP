import type { PoolClient } from "pg";

/** One COD payment before and after its collected amount was recomputed. */
export interface CollectionChange {
  paymentId: string;
  orderId: string;
  currency: string;
  amountMinor: number;
  before: { status: string; collectedMinor: number };
  after: { status: string; collectedMinor: number };
}

interface PaymentRow {
  id: string;
  order_id: string;
  status: string;
  amount_minor: number;
  collected_minor: number;
  currency: string;
}

/**
 * Sets `payments.collected_minor` of these orders' COD payments to the sum of
 * their statement lines in the payment's currency. The status follows in the
 * database (`trg_payment_collection_status`). Recomputed, never incremented, so
 * running it again changes nothing.
 *
 * Every writer of `settlement_lines` must call this in the same transaction,
 * after its lines are saved. Orders with no COD payment are left out.
 */
export async function recomputeCollections(
  client: PoolClient,
  tenantId: string,
  orderIds: readonly string[],
): Promise<CollectionChange[]> {
  if (orderIds.length === 0) return [];
  // Always locked in id order, so two writers can't wait for each other.
  const locked = await client.query<{ id: string; collected_minor: number; status: string }>(
    `select id, collected_minor, status
       from payments
      where organization_id = $1 and method = 'cod' and order_id = any($2::uuid[])
      order by id
        for update`,
    [tenantId, orderIds],
  );
  if (locked.rows.length === 0) return [];
  // A separate statement: it sees every line committed before the locks were granted.
  const updated = await client.query<PaymentRow>(
    `update payments p
        set collected_minor = coalesce((
              select sum(sl.amount_minor) from settlement_lines sl
               where sl.organization_id = p.organization_id
                 and sl.order_id = p.order_id
                 and sl.currency = p.currency), 0)::integer,
            updated_at = now()
      where p.organization_id = $1 and p.id = any($2::uuid[])
     returning p.id, p.order_id, p.status, p.amount_minor, p.collected_minor, p.currency`,
    [tenantId, locked.rows.map((r) => r.id)],
  );
  if (updated.rows.length !== locked.rows.length) {
    // Row security let us lock a payment but not change it: save nothing.
    throw new Error("Some payments of this statement could not be updated.");
  }
  const before = new Map(locked.rows.map((r) => [r.id, r]));
  // A collected payment keeps its due when the order's total goes down
  // (trg_payment_follows_total). Once reopened it follows the total less the
  // deposit again, so it catches up now, except for a Shopify refund: that never lowers what the
  // courier must hand over.
  const reopened = updated.rows
    .filter((r) => before.get(r.id)!.status === "collected" && r.status !== "collected")
    .map((r) => r.id);
  const caughtUp = reopened.length === 0 ? [] : (await client.query<PaymentRow>(
    `update payments p
        set amount_minor = greatest(o.total_minor - p.prepaid_minor, least(o.total_minor, 0)), updated_at = now()
       from orders o
      where p.organization_id = $1 and p.id = any($2::uuid[])
        and o.organization_id = p.organization_id and o.id = p.order_id
        and p.amount_minor is distinct from greatest(o.total_minor - p.prepaid_minor, least(o.total_minor, 0))
        and not (greatest(o.total_minor - p.prepaid_minor, least(o.total_minor, 0)) < p.amount_minor and exists (
              select 1 from shopify_order_imports i
               where i.organization_id = o.organization_id and i.order_id = o.id and i.refunded_minor > 0))
        and not exists (select 1 from payments other
                         where other.organization_id = p.organization_id
                           and other.order_id = p.order_id and other.id <> p.id)
     returning p.id, p.order_id, p.status, p.amount_minor, p.collected_minor, p.currency`,
    [tenantId, reopened],
  )).rows;
  const latest = new Map([...updated.rows, ...caughtUp].map((r) => [r.id, r]));
  return [...latest.values()].map((r) => {
    const old = before.get(r.id)!;
    return {
      paymentId: r.id,
      orderId: r.order_id,
      currency: r.currency,
      amountMinor: r.amount_minor,
      before: { status: old.status, collectedMinor: old.collected_minor },
      after: { status: r.status, collectedMinor: r.collected_minor },
    };
  });
}
