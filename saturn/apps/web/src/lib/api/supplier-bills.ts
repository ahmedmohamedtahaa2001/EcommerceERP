import { apiFetch } from "./client";

/** Mirrors apps/api/src/contexts/finance/supplier-accounts/bill-steps-service.ts. */
export interface BillDraft {
  id: string;
  supplierId: string;
  supplierName: string;
  documentNumber: string;
  totalMinor: number;
  body: { occurredOn: string; goods: { description: string | null; quantity: number; unitCostMinor: number }[] };
  status: "submitted" | "reviewed" | "approved" | "returned";
  submittedBy: string | null;
  submittedAt: string;
  reviewedBy: string | null;
  decidedBy: string | null;
  decisionReason: string | null;
  overrideReason: string | null;
}
export const listBillDrafts = () => apiFetch<{ drafts: BillDraft[]; limitMinor: number | null }>("/v1/supplier-bills");
export const submitBill = (body: object, key: string) =>
  apiFetch<BillDraft>("/v1/supplier-bills", { method: "POST", body, extraHeaders: { "idempotency-key": key } });
export const moveBill = (id: string, step: "review" | "approve" | "return", body: object = {}) =>
  apiFetch<BillDraft>(`/v1/supplier-bills/${encodeURIComponent(id)}/${step}`, { method: "POST", body });
export const setBillLimit = (limitMinor: number | null) =>
  apiFetch<{ limitMinor: number | null }>("/v1/supplier-bills/limit", { method: "PUT", body: { limitMinor } });
