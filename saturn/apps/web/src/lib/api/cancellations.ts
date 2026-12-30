import { apiFetch } from "./client";

/** Mirrors apps/api/src/contexts/sales/orders/cancellation-service.ts. */
export interface Cancellation {
  id: string;
  orderId: string;
  orderNumber: string;
  orderStatus: string;
  kind: "refusal" | "request";
  source: "call" | "message" | "console" | "duplicate" | "program";
  reason: string;
  note: string | null;
  actorName: string | null;
  status: "waiting_approval" | "blocked" | "authorized" | "done" | "rejected" | "withdrawn";
  blockers: ("order_state" | "parcel" | "paid" | "shopify_fulfilled" | "shopify_unknown")[];
  paymentDisposition: "refunded" | "not_paid" | null;
  paymentReference: string | null;
  closedReason: string | null;
  createdAt: string;
}

export const listCancellations = (orderId: string) =>
  apiFetch<{ cancellations: Cancellation[] }>(`/v1/cancellations?orderId=${encodeURIComponent(orderId)}`);
export const actOnCancellation = (id: string, what: "retry" | "payment" | "withdraw", body: object = {}) =>
  apiFetch<Cancellation>(`/v1/cancellations/${encodeURIComponent(id)}/${what}`, { method: "POST", body });
