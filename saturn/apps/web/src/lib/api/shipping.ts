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
export const listUnmatchedOrders = (signal?: AbortSignal) =>
  apiFetch<{ orders: { orderId: string; orderNumber: string; status: string; since: string }[] }>(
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
