import { apiFetch } from "./client";

export type PayoutState = "open" | "matched" | "explained" | "reversed" | "reversal";
export const PAYOUT_CARRIERS = ["bosta", "posta", "jt", "other"] as const;

/** Mirrors apps/api/src/contexts/finance/settlements/payout-service.ts. */
export interface Payout {
  id: string;
  carrier: string;
  receivedOn: string;
  amountMinor: number;
  currency: string;
  reference: string | null;
  note: string | null;
  state: PayoutState;
  linkedMinor: number;
  statements: { fileId: string; amountMinor: number }[];
  reversesId: string | null;
  reverseReason: string | null;
  explanation: string | null;
  explainedBy: string | null;
  createdBy: string | null;
  createdAt: string;
}
export interface PayoutStatement {
  fileId: string;
  carrier: string;
  currency: string;
  importedAt: string;
  lines: number;
  expectedMinor: number;
  receivedMinor: number;
  differenceMinor: number;
}
export interface PayoutOverview {
  payouts: Payout[];
  statements: PayoutStatement[];
  totals: { carrier: string; currency: string; receivedMinor: number; payouts: number; expectedMinor: number | null; differenceMinor: number | null }[];
}
export interface PayoutInput {
  carrier: string;
  receivedOn: string;
  amountMinor: number;
  reference: string;
  note: string;
  confirmSame?: boolean;
}

const at = (id: string) => `/v1/finance/payouts/${encodeURIComponent(id)}`;
export const listPayouts = () => apiFetch<PayoutOverview>("/v1/finance/payouts");
export const createPayout = (body: PayoutInput, key: string) =>
  apiFetch<Payout>("/v1/finance/payouts", { method: "POST", body, extraHeaders: { "idempotency-key": key } });
export const reversePayout = (id: string, reason: string) => apiFetch<Payout>(`${at(id)}/reverse`, { method: "POST", body: { reason } });
export const explainPayout = (id: string, reason: string) => apiFetch<Payout>(`${at(id)}/explain`, { method: "POST", body: { reason } });
export const linkPayout = (id: string, fileId: string, amountMinor: number) =>
  apiFetch<Payout>(`${at(id)}/statements`, { method: "POST", body: { fileId, amountMinor } });
export const unlinkPayout = (id: string, fileId: string) =>
  apiFetch<Payout>(`${at(id)}/statements/${encodeURIComponent(fileId)}/remove`, { method: "POST", body: {} });
