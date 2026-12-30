import { apiFetch } from "./client";

/** Mirrors apps/api/src/contexts/finance/supplier-accounts/service.ts. */
export const EXTRA_KINDS = ["freight", "customs", "tax", "other", "discount"] as const;
export interface SupplierSummary {
  supplierId: string;
  name: string;
  paymentTermsDays: number;
  currency: string;
  balanceMinor: number;
  unpaidMinor: number;
  overdueMinor: number;
  creditMinor: number;
  receivedNotBilledMinor: number;
  lastOn: string | null;
}
export interface SupplierEntry {
  id: string;
  supplierId: string;
  kind: "opening" | "bill" | "payment" | "return" | "credit_note" | "refund" | "adjustment";
  amountMinor: number;
  openMinor: number;
  currency: string;
  occurredOn: string;
  dueOn: string | null;
  documentNumber: string | null;
  billId: string | null;
  note: string | null;
  cashAccount: string | null;
  reversesId: string | null;
  reverseReason: string | null;
  reversed: boolean;
  createdBy: string | null;
  createdAt: string;
}
export interface SupplierLine {
  id: string;
  kind: string;
  poNumber: string | null;
  sku: string | null;
  description: string | null;
  quantity: number | null;
  unitCostMinor: number | null;
  amountMinor: number;
  returnedQty: number;
}
export interface OrderLineToBill {
  poLineId: string;
  poId: string;
  poNumber: string;
  sku: string;
  currency: string;
  orderedQty: number;
  receivedQty: number;
  billedQty: number;
  orderCostMinor: number;
  billedCostMinor: { min: number; max: number } | null;
  beforeOpening: boolean;
}
export interface SupplierAccount {
  supplier: { id: string; name: string; paymentTermsDays: number };
  currency: string;
  balances: { currency: string; balanceMinor: number }[];
  entryCount: number;
  entries: SupplierEntry[];
  open: SupplierEntry[];
  allocations: { creditId: string; debitId: string; amountMinor: number }[];
  orderLines: OrderLineToBill[];
  orderCosts: { poId: string; poNumber: string; currency: string; writtenMinor: number; billedMinor: number }[];
  checks: { id: string; asOf: string; currency: string; theirMinor: number; ourMinor: number; note: string | null; createdBy: string | null; createdAt: string }[];
}

const of = (id: string) => `/v1/finance/suppliers/${encodeURIComponent(id)}`;
export const getSupplierBalances = () => apiFetch<{ suppliers: SupplierSummary[] }>("/v1/finance/suppliers");
export const getSupplierAccount = (id: string) => apiFetch<SupplierAccount>(of(id));
export const getSupplierLines = (entryId: string) => apiFetch<{ lines: SupplierLine[] }>(`/v1/finance/supplier-entries/${encodeURIComponent(entryId)}/lines`);
/** A new row: the same key saves it once however often it is sent. */
export const addSupplierRow = (id: string, what: "bills" | "payments" | "credits" | "refunds" | "corrections", body: object, key: string) =>
  apiFetch<SupplierEntry>(`${of(id)}/${what}`, { method: "POST", body, extraHeaders: { "idempotency-key": key } });
export const checkSupplier = (id: string, body: { asOf: string; theirMinor: number; note: string }) => apiFetch(`${of(id)}/checks`, { method: "POST", body });
export const spendSupplierCredit = (body: { creditId: string; debitId: string; amountMinor: number; overrideReason?: string }) =>
  apiFetch("/v1/finance/supplier-allocations", { method: "POST", body });
export const freeSupplierCredit = (body: { creditId: string; debitId: string; reason: string }) =>
  apiFetch("/v1/finance/supplier-allocations/undo", { method: "POST", body });
export const reverseSupplierRow = (entryId: string, reason: string) =>
  apiFetch<SupplierEntry>(`/v1/finance/supplier-entries/${encodeURIComponent(entryId)}/reverse`, { method: "POST", body: { reason } });

/** Spreads an amount over open rows, the first (oldest due) before the next. */
export function coverOldestFirst(amountMinor: number, open: { id: string; openMinor: number }[]): { debitId: string; amountMinor: number }[] {
  let left = amountMinor;
  return open.flatMap((e) => {
    const use = Math.min(left, e.openMinor);
    left -= Math.max(0, use);
    return use > 0 ? [{ debitId: e.id, amountMinor: use }] : [];
  });
}
