/**
 * Decides whether an order may be sent to Bosta. SATURN keeps its own record
 * of each "create delivery" request in `shipment_requests`. A request without
 * a clear answer (timeout, cut connection, 5xx, a crash) may have made a real
 * parcel, and time passing proves nothing: it stays unclear until its parcel
 * is found or a signed-in person decides. Pure: unit-tested.
 * Design: docs/integrations/BOSTA_CREATE_GUARANTEES.md
 */

export type CreateRequestStatus = "pending" | "succeeded" | "failed" | "unknown" | "released" | "superseded";

export interface CreateRequestRecord {
  status: CreateRequestStatus;
  createdAt: Date;
  /** Bosta's answer when it succeeded: `{ id, trackingNumber }`. */
  delivery: { id: string; trackingNumber: string } | null;
  /** The parcel was found afterwards; Bosta's answer never named it. */
  matched?: boolean;
  /** Shopify's tracking number that a person ruled out. */
  dismissed?: string | null;
}

/** Longer than one request can take, with its waits for Bosta's rate limit. */
export const IN_FLIGHT_MS = 5 * 60_000;
/** A person may say "there is no parcel" only after this long: Bosta may list a new one late. */
export const DECIDE_AFTER_MS = 30 * 60_000;

export type CreateDecision =
  | { kind: "send" }
  /** Bosta already made the parcel; record it instead of making another one. */
  | { kind: "reuse"; delivery: { id: string; trackingNumber: string } }
  | { kind: "in_flight" }
  /** The parcel may exist. Never sent again without a found parcel or a person's decision. */
  | { kind: "unclear"; since: Date };

export function createDecision(last: CreateRequestRecord | null, now: Date): CreateDecision {
  if (!last || last.status === "failed" || last.status === "released") return { kind: "send" };
  if (last.status === "succeeded" && last.delivery) return { kind: "reuse", delivery: last.delivery };
  if (last.status === "pending" && now.getTime() - last.createdAt.getTime() < IN_FLIGHT_MS) return { kind: "in_flight" };
  return { kind: "unclear", since: last.createdAt };
}

export function createRequestKey(orderId: string): string {
  return `bosta-create:${orderId}`;
}
