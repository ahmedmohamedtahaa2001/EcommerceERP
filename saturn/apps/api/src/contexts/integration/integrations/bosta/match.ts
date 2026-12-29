import type { PoolClient } from "pg";
import { normalizePhone } from "@saturn/shared";

import type { ShipmentLinkMethod } from "../../../fulfillment/shipments/types";
import type { BostaDelivery } from "./client";

/** An order placed longer ago than this is history: only a person links it when it has no result yet. */
export const HISTORICAL_DAYS = 60;

export interface MatchCandidate {
  id: string;
  status: string;
  createdAt: Date;
}

export type MatchResult =
  | { kind: "match"; orderId: string; method: ShipmentLinkMethod }
  /** More than one possible order, or one that contradicts the parcel: a person chooses. */
  | { kind: "conflict"; orderIds: string[]; reason: string }
  /** The right order, but an old one marked as sent: a person decides whether this is its parcel. */
  | { kind: "historical"; orderId: string }
  | { kind: "none" };

type Parcel = Pick<BostaDelivery, "trackingNumber" | "businessReference" | "receiverPhone" | "codMinor" | "createdAt" | "updatedAt">;

/**
 * Decides from what each clue found. The number saved from Shopify is the
 * strongest clue, then the reference, then phone with the exact amount. Two
 * clues that name different orders, or a clue that names several, are never
 * settled by a guess. Pure.
 */
export function decideMatch(
  found: { byTracking: MatchCandidate[]; byReference: MatchCandidate[]; byPhone: Array<MatchCandidate & { sameAmount: boolean }> },
  now: Date,
): MatchResult {
  const ids = (list: MatchCandidate[]) => [...new Set(list.map((c) => c.id))];
  const strong = ids([...found.byTracking, ...found.byReference]);
  if (strong.length > 1) return { kind: "conflict", orderIds: strong, reason: "several_orders" };
  let chosen: MatchCandidate | undefined = found.byTracking[0] ?? found.byReference[0];
  let method: ShipmentLinkMethod = found.byTracking[0] ? "shopify_tracking" : "reference";
  if (!chosen) {
    if (found.byPhone.length === 0) return { kind: "none" };
    const same = found.byPhone.filter((c) => c.sameAmount);
    if (same.length !== 1) {
      return { kind: "conflict", orderIds: ids(same.length > 1 ? same : found.byPhone), reason: same.length > 1 ? "several_orders" : "amount_differs" };
    }
    chosen = same[0]!;
    method = "phone_and_amount";
  }
  if (chosen.status === "cancelled") return { kind: "conflict", orderIds: [chosen.id], reason: "order_cancelled" };
  const old = now.getTime() - chosen.createdAt.getTime() > HISTORICAL_DAYS * 86_400_000;
  // An old order that wasn't sent is linked, so nobody sends a second parcel;
  // the sync still doesn't move it (`advanceOrder`).
  if (old && ["shipped", "out_for_delivery"].includes(chosen.status)) return { kind: "historical", orderId: chosen.id };
  return { kind: "match", orderId: chosen.id, method };
}

/**
 * Shopify order names a Bosta reference may hold: "store:#1234", "#1234",
 * "1234" or "Order 1234" all name Shopify order #1234.
 */
export function referenceNames(reference: string): string[] {
  const ref = reference.trim();
  const tail = ref.includes(":") ? ref.slice(ref.lastIndexOf(":") + 1).trim() : ref;
  const names = new Set<string>([tail]);
  const digits = /#?\s*(\d{3,})\s*$/.exec(tail)?.[1];
  if (digits) {
    names.add(`#${digits}`);
    names.add(digits);
  }
  return [...names].filter(Boolean);
}

type Row = { id: string; status: string; created_at: Date };
const toCandidate = (r: Row): MatchCandidate => ({ id: r.id, status: r.status, createdAt: r.created_at });

/** Looks up every clue the parcel carries. Reads only. */
export async function findMatch(client: PoolClient, tenantId: string, parcel: Parcel, now = new Date()): Promise<MatchResult> {
  const byTracking = await client.query<Row>(
    `select distinct o.id, o.status, o.created_at from shopify_order_imports i
       join orders o on o.organization_id = i.organization_id and o.id = i.order_id
      where i.organization_id = $1 and i.tracking_number = $2 limit 5`,
    [tenantId, parcel.trackingNumber],
  );
  let byReference: Row[] = [];
  const reference = parcel.businessReference?.trim();
  if (reference) {
    const names = referenceNames(reference);
    // SATURN's own number, written exactly: "OP-10012" is not Shopify's #10012.
    byReference = (await client.query<Row>(
      `select id, status, created_at from orders where organization_id = $1 and order_number = $2 limit 5`,
      [tenantId, reference],
    )).rows;
    if (byReference.length === 0) byReference = (await client.query<Row>(
      `select distinct o.id, o.status, o.created_at from shopify_order_imports i
         join orders o on o.organization_id = i.organization_id and o.id = i.order_id
        where i.organization_id = $1 and i.shopify_order_name = any($2::text[]) limit 5`,
      [tenantId, names],
    )).rows;
    if (byReference.length === 0) {
      byReference = (await client.query<Row>(
        `select id, status, created_at from orders
          where organization_id = $1
            and (order_number = any($2::text[]) or previous_order_number = any($2::text[])) limit 5`,
        [tenantId, [...new Set([reference, ...names])]],
      )).rows;
    }
  }
  let byPhone: Array<Row & { due: number }> = [];
  if (byTracking.rows.length === 0 && byReference.length === 0 && parcel.receiverPhone && parcel.codMinor != null) {
    let phone: string | null = null;
    try {
      phone = normalizePhone(parcel.receiverPhone);
    } catch {
      // Not a number SATURN can compare.
    }
    const at = parcel.createdAt ?? parcel.updatedAt;
    if (phone && at) {
      byPhone = (await client.query<Row & { due: number }>(
        `select o.id, o.status, o.created_at,
                coalesce((select sum(p.amount_minor) from payments p
                           where p.organization_id = o.organization_id and p.order_id = o.id and p.method = 'cod'), 0)::float8 as due
           from orders o
           join customers c on c.id = o.customer_id
          where o.organization_id = $1 and c.phone = $2 and o.status <> 'cancelled'
            and o.created_at between $3::timestamptz - interval '14 days' and $3::timestamptz + interval '1 day'
            and not exists (select 1 from shipments s
                             where s.organization_id = o.organization_id and s.order_id = o.id and s.status <> 'cancelled')
          order by o.created_at desc limit 5`,
        [tenantId, phone, at.toISOString()],
      )).rows;
    }
  }
  return decideMatch(
    {
      byTracking: byTracking.rows.map(toCandidate),
      byReference: byReference.map(toCandidate),
      byPhone: byPhone.map((r) => ({ ...toCandidate(r), sameAmount: r.due === parcel.codMinor })),
    },
    now,
  );
}
