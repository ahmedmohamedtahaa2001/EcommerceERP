import { apiFetch, downloadFile } from "./client";

export interface ToShipRow {
  orderId: string;
  orderNumber: string;
  status: string;
  customerName: string | null;
  phone: string;
  governorateCode: string | null;
  city: string | null;
  codMinor: number;
  currency: string;
  items: number;
  trackingNumber: string | null;
  createdAt: string;
}

export const listToShip = () => apiFetch<{ orders: ToShipRow[] }>("/v1/shipping/to-ship");
export const bulkCreateBosta = (orderIds: string[]) =>
  apiFetch<{ results: { orderId: string; ok: boolean; trackingNumber?: string; error?: string }[] }>(
    "/v1/shipping/bosta/bulk-create",
    { method: "POST", body: { orderIds } },
  );
export const downloadBostaLabels = (trackingNumbers: string[], lang: "ar" | "en") =>
  downloadFile("/v1/shipping/bosta/labels", { trackingNumbers, lang });

export interface BostaDeliveryRow {
  trackingNumber: string;
  stateValue: string;
  businessReference: string | null;
  updatedAt: string | null;
  orderId: string | null;
  linked: boolean;
}
/** An order marked as sent that no shipment proves. */
export interface UnmatchedOrder {
  orderId: string;
  orderNumber: string;
  status: string;
  since: string;
  placedAt: string;
  /** From Shopify: a number to check, not a confirmed shipment. */
  savedTrackingNumber: string | null;
  savedCarrier: string | null;
  exceptionId: string | null;
  recordedOutcome: string | null;
}
/** Bosta's answer about one order's parcel (`GET /v1/orders/:id/bosta-check`); nothing is saved. */
export interface BostaOrderCheck {
  trackingNumber: string | null;
  alreadyLinked: boolean;
  linkedElsewhere: boolean;
  result: "found" | "ambiguous" | "not_found" | "no_number" | "not_a_bosta_number";
  bosta: {
    state: string;
    outcome: "delivered" | "returned" | "cancelled" | "in_transit" | "manual_review";
    updatedAt: string | null;
    codToCollectMinor: number | null;
  } | null;
}
export const checkBostaOrder = (orderId: string, trackingNumber?: string) =>
  apiFetch<{ check: BostaOrderCheck }>(
    `/v1/orders/${encodeURIComponent(orderId)}/bosta-check`,
    trackingNumber ? { searchParams: { trackingNumber } } : {},
  ).then((r) => r.check);

export const listUnmatchedOrders = (signal?: AbortSignal) =>
  apiFetch<{ orders: UnmatchedOrder[] }>(
    "/v1/shipping/unmatched-orders",
    signal ? { signal } : {},
  );
export const listBostaDeliveries = (page = 1, signal?: AbortSignal) =>
  apiFetch<{ page: number; deliveries: BostaDeliveryRow[] }>(
    `/v1/integrations/bosta/deliveries?page=${page}`,
    signal ? { signal } : {},
  );
export const attachBostaTracking = (orderId: string, trackingNumber: string) =>
  apiFetch(`/v1/orders/${encodeURIComponent(orderId)}/bosta-tracking`, { method: "POST", body: { trackingNumber } });
