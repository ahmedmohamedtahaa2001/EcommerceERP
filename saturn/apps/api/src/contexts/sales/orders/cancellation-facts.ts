import type { PoolClient } from "pg";

export interface CancellationFacts {
  /** The open wish's state; null when there is none. */
  wish: string | null;
  disposition: "refunded" | "not_paid" | null;
  parcel: boolean;
  parcel_unknown: boolean;
  collected: boolean;
  prepaid: boolean;
  shopify_status: string | null;
}

/** What SATURN itself knows against cancelling, also what this person may not see. Locks the open wish until the transaction ends. */
export async function cancellationFacts(c: PoolClient, tenantId: string, orderId: string): Promise<CancellationFacts> {
  return (await c.query<CancellationFacts>("select * from cancellation_facts($1, $2)", [tenantId, orderId])).rows[0]!;
}

/** Nothing SATURN knows stands against it: no parcel, perhaps-parcel or money, and Shopify has not sent it. */
export const freeToCancel = (f: CancellationFacts): boolean =>
  !f.parcel && !f.parcel_unknown && !f.collected && !f.prepaid && (f.shopify_status === null || ["open", "cancelled"].includes(f.shopify_status));

/** The last look, in the transaction that cancels: nothing may have changed since the wish was checked. */
export const mayStillCancel = (f: CancellationFacts): boolean =>
  f.wish === "authorized" && !f.parcel && !f.parcel_unknown && (!f.collected || f.disposition === "refunded");
