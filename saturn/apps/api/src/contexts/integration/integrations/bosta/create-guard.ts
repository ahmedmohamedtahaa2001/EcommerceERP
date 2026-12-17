/**
 * Bosta has no documented idempotency key or "find by our reference" lookup
 * (docs.bosta.co, checked 2026-12-17), so SATURN keeps its own record of each
 * "create delivery" request in `shipment_requests`, keyed per order, and
 * decides from it whether sending again is safe. Pure: unit-tested.
 */

export type CreateRequestStatus = "pending" | "succeeded" | "failed" | "unknown";

export interface CreateRequestRecord {
  status: CreateRequestStatus;
  createdAt: Date;
  /** Bosta's answer when it succeeded: `{ id, trackingNumber }`. */
  delivery: { id: string; trackingNumber: string } | null;
}

/** After this long, an unanswered request is assumed not to have made a parcel: the Bosta sync would have linked it by then. */
export const UNCERTAIN_HOLD_MS = 30 * 60_000;

export type CreateDecision =
  | { kind: "send" }
  /** Bosta already made the parcel; record it instead of making another one. */
  | { kind: "reuse"; delivery: { id: string; trackingNumber: string } }
  /** A request may be in flight or may have gone through: don't send again yet. */
  | { kind: "hold"; until: Date };

export function createDecision(last: CreateRequestRecord | null, now: Date): CreateDecision {
  if (!last || last.status === "failed") return { kind: "send" };
  if (last.status === "succeeded" && last.delivery) return { kind: "reuse", delivery: last.delivery };
  const until = new Date(last.createdAt.getTime() + UNCERTAIN_HOLD_MS);
  if (now.getTime() < until.getTime()) return { kind: "hold", until };
  return { kind: "send" };
}

export function createRequestKey(orderId: string): string {
  return `bosta-create:${orderId}`;
}
