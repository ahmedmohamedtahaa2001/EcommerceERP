import { apiFetch } from "./client";

export type ScanResult =
  | "added" | "already_here" | "other_handover" | "not_packed" | "wrong_courier" | "no_parcel"
  | "several_parcels" | "already_gone" | "order_cancelled" | "order_waiting" | "unknown";

/** Mirrors apps/api/src/contexts/inventory/warehouse/handover-service.ts. */
export interface HandoverSummary {
  id: string;
  carrier: string | null;
  status: "open" | "closed" | "void";
  openedAt: string;
  openedBy: string | null;
  closedAt: string | null;
  closedBy: string | null;
  receiverName: string | null;
  voidReason: string | null;
  parcels: number;
  refused: number;
  notScannedByCourier: number;
}
export interface HandoverDetail extends HandoverSummary {
  proofPhoto: string | null;
  items: { orderId: string; orderNumber: string; trackingNumber: string; shipmentStatus: string; scannedAt: string; scannedBy: string | null }[];
}
export interface ScanAnswer {
  result: ScanResult;
  orderNumber: string | null;
  carrier: string | null;
  parcels: number;
}

const at = (id: string) => `/v1/warehouse/handovers/${encodeURIComponent(id)}`;
export const listHandovers = () => apiFetch<{ handovers: HandoverSummary[] }>("/v1/warehouse/handovers");
export const getHandover = (id: string) => apiFetch<HandoverDetail>(at(id));
export const openHandover = () => apiFetch<HandoverDetail>("/v1/warehouse/handovers", { method: "POST", body: {} });
export const scanHandover = (id: string, code: string) => apiFetch<ScanAnswer>(`${at(id)}/scans`, { method: "POST", body: { code } });
export const removeHandoverParcel = (id: string, orderId: string) =>
  apiFetch<HandoverDetail>(`${at(id)}/parcels/${encodeURIComponent(orderId)}/remove`, { method: "POST", body: {} });
export const closeHandover = (id: string, body: { parcels: number; receiverName: string; proofPhoto: string | null }) =>
  apiFetch<HandoverDetail>(`${at(id)}/close`, { method: "POST", body });
export const voidHandover = (id: string, reason: string) => apiFetch<HandoverDetail>(`${at(id)}/void`, { method: "POST", body: { reason } });
