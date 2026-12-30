import { apiFetch } from "./client";

/** Mirrors apps/api/src/contexts/inventory/inventory/count-service.ts. */
export interface StockCount {
  id: string;
  locationId: string;
  locationName: string;
  variantId: string;
  sku: string;
  nameAr: string;
  nameEn: string;
  classification: "A" | "B" | "C";
  status: "open" | "counted" | "approved" | "adjusted" | "rejected";
  countedQty: number | null;
  /** Null while the count is open: people count without seeing it. */
  stockQty: number | null;
  variance: number | null;
  movedSince: number | null;
  countedBy: string | null;
  countedById: string | null;
  countedAt: string | null;
  approvedBy: string | null;
  approvedAt: string | null;
  rejectReason: string | null;
  createdAt: string;
}

const at = (id: string) => `/v1/cycle-counts/${encodeURIComponent(id)}`;
export const listCounts = (locationId: string) =>
  apiFetch<{ cycleCounts: StockCount[]; canApprove: boolean }>(`/v1/cycle-counts?locationId=${encodeURIComponent(locationId)}`);
export const openDueCounts = (locationId: string) =>
  apiFetch<{ created: number; stillDue: number }>("/v1/cycle-counts/generate", { method: "POST", body: { locationId } });
export const openCount = (locationId: string, sku: string) =>
  apiFetch<StockCount>("/v1/cycle-counts", { method: "POST", body: { locationId, sku } });
export const submitCount = (id: string, countedQty: number) => apiFetch<StockCount>(`${at(id)}/count`, { method: "POST", body: { countedQty } });
export const approveCount = (id: string) => apiFetch<{ cycleCount: StockCount; variance: number }>(`${at(id)}/approve`, { method: "POST", body: {} });
export const askRecount = (id: string, reason: string) => apiFetch<StockCount>(`${at(id)}/recount`, { method: "POST", body: { reason } });
