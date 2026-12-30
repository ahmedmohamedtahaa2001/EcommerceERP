import { apiFetch } from "./client";

/** Mirrors apps/api/src/contexts/finance/cash/service.ts. */
export const CASH_KINDS = ["cash", "bank", "wallet", "staff"] as const;
export const HAND_KINDS = ["owner_in", "owner_out", "expense", "bank_fee", "opening"] as const;
export interface CashAccount {
  id: string;
  name: string;
  kind: (typeof CASH_KINDS)[number];
  currency: string;
  holder: string | null;
  active: boolean;
  balanceMinor: number;
  lastOn: string | null;
}
export interface CashMovement {
  id: string;
  accountId: string;
  amountMinor: number;
  kind: string;
  occurredOn: string;
  note: string | null;
  otherAccount: string | null;
  payoutId: string | null;
  supplierEntryId: string | null;
  reversesId: string | null;
  reverseReason: string | null;
  reversed: boolean;
  createdBy: string | null;
  createdAt: string;
}
export interface WaitingPayout {
  id: string;
  carrier: string;
  receivedOn: string;
  amountMinor: number;
  currency: string;
}

const base = "/v1/finance/cash";
const post = <T>(path: string, body: unknown, key?: string) =>
  apiFetch<T>(`${base}${path}`, { method: "POST", body, ...(key ? { extraHeaders: { "idempotency-key": key } } : {}) });
export const getCash = () => apiFetch<{ accounts: CashAccount[]; waitingPayouts: WaitingPayout[] }>(base);
export const getCashMovements = (id: string) => apiFetch<{ movements: CashMovement[] }>(`${base}/accounts/${encodeURIComponent(id)}/movements`);
export const createCashAccount = (body: { name: string; kind: string; holder: string }) => post<CashAccount>("/accounts", body);
export const updateCashAccount = (id: string, body: { name: string; holder: string; active: boolean }) =>
  apiFetch<CashAccount>(`${base}/accounts/${encodeURIComponent(id)}`, { method: "PUT", body });
export const recordCash = (body: { accountId: string; kind: string; amountMinor: number; occurredOn: string; note: string }, key: string) =>
  post<CashMovement>("/movements", body, key);
export const countCash = (body: { accountId: string; countedMinor: number; note: string }) => post<CashMovement>("/counts", body);
export const transferCash = (body: { fromId: string; toId: string; amountMinor: number; occurredOn: string; note: string }, key: string) =>
  post<CashMovement>("/transfers", body, key);
export const placePayout = (body: { payoutId: string; accountId: string }) => post<CashMovement>("/payouts", body);
export const reverseCash = (id: string, reason: string) => post<CashMovement>(`/movements/${encodeURIComponent(id)}/reverse`, { reason });
