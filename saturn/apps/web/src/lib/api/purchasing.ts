import { apiFetch } from "./client";

export type PoStatus =
  | "draft" | "pending_approval" | "sent" | "acknowledged" | "confirmed" | "partially_shipped" | "shipped"
  | "in_transit" | "arrived" | "partially_received" | "received" | "closed" | "cancelled" | "exception";

/** Same map as the API (apps/api/src/suppliers/service.ts). */
export const PO_TRANSITIONS: Record<PoStatus, PoStatus[]> = {
  draft: ["pending_approval", "cancelled"],
  pending_approval: ["sent", "cancelled"],
  sent: ["acknowledged", "cancelled", "exception"],
  acknowledged: ["confirmed", "exception"],
  confirmed: ["partially_shipped", "shipped", "exception"],
  partially_shipped: ["shipped", "exception"],
  shipped: ["in_transit", "exception"],
  in_transit: ["arrived", "exception"],
  arrived: ["partially_received", "received", "exception"],
  partially_received: ["received", "exception"],
  received: ["closed"],
  closed: [],
  cancelled: [],
  exception: ["cancelled"],
};

export interface Supplier {
  id: string;
  name: string;
  contactName: string | null;
  contactPhone: string | null;
  contactEmail: string | null;
  leadTimeDays: number;
  actualLeadTimeDays: number;
  moq: number;
  paymentTermsDays: number;
}
export interface PurchaseOrder {
  id: string;
  supplierId: string;
  number: string;
  status: PoStatus;
  currency: string;
  totalMinor: number;
  expectedAt: string | null;
  createdAt: string;
}
export interface PoLine {
  id: string;
  variantId: string;
  sku?: string | null;
  quantity: number;
  unitCostMinor: number;
  receivedQty: number;
}
export interface Suggestion {
  supplierId: string;
  supplierName: string;
  lines: { variantId: string; sku: string; quantity: number; unitCostMinor: number; reason: string; available?: number; reorderPoint?: number }[];
  totalMinor: number;
}

export const listSuppliers = () => apiFetch<{ suppliers: Supplier[] }>("/v1/suppliers?limit=200");
export const createSupplier = (s: { name: string; contactName?: string; contactPhone?: string; leadTimeDays: number; moq: number; paymentTermsDays: number }) =>
  apiFetch<Supplier>("/v1/suppliers", { method: "POST", body: s });
export const listPurchaseOrders = (status?: string) =>
  apiFetch<{ purchaseOrders: PurchaseOrder[] }>(`/v1/purchase-orders?limit=200${status ? `&status=${status}` : ""}`);
export const getPurchaseOrder = (id: string) => apiFetch<{ order: PurchaseOrder; lines: PoLine[] }>(`/v1/purchase-orders/${id}`);
export const createPurchaseOrder = (supplierId: string, lines: { variantId: string; quantity: number; unitCostMinor: number }[]) =>
  apiFetch<PurchaseOrder>("/v1/purchase-orders", { method: "POST", body: { supplierId, lines } });
export const transitionPurchaseOrder = (id: string, status: PoStatus) =>
  apiFetch<PurchaseOrder>(`/v1/purchase-orders/${id}/transition`, { method: "POST", body: { status } });
export const receivePoLine = (id: string, lineId: string, quantity: number, locationId: string, requestKey: string) =>
  apiFetch(`/v1/purchase-orders/${id}/lines/${lineId}/receive`, { method: "POST", body: { quantity, locationId }, extraHeaders: { "Idempotency-Key": requestKey } });
export interface PendingReceiptLine {
  receiptId: string;
  lineId: string;
  sku: string;
  waiting: number;
  /** Units of the whole receipt already on a shelf: above 0 it can no longer be undone. */
  shelved: number;
  locationName: string;
  poNumber: string | null;
  receivedAt: string;
}
export const listPendingReceipts = () => apiFetch<{ lines: PendingReceiptLine[] }>("/v1/receipts/pending-lines");
export const releaseReceiptLine = (receiptId: string, lineId: string, input: { scannedSku: string; binCode: string; quantity: number }, requestKey: string) =>
  apiFetch(`/v1/receipts/${receiptId}/lines/${lineId}/release`, { method: "POST", body: input, extraHeaders: { "Idempotency-Key": requestKey } });
export const voidReceipt = (receiptId: string, reason: string) =>
  apiFetch(`/v1/receipts/${receiptId}/void`, { method: "POST", body: { reason } });
export const linkSupplierProducts = (supplierId: string, skus: string[]) =>
  apiFetch<{ linked: number; alreadyLinked: number; notFound: string[] }>(`/v1/suppliers/${supplierId}/products`, {
    method: "POST",
    body: { skus },
  });
export const getReorderSuggestions = () => apiFetch<{ suggestions: Suggestion[] }>("/v1/reorder/suggestions");
