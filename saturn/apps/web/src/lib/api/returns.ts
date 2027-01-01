import { apiFetch } from "./client";

/**
 * Wire shapes for `/v1/returns` and `/v1/refunds`, matching the list and
 * transition handlers in `apps/api/src/returns/routes.ts`.
 */

export const RETURN_STATUSES = [
  "requested",
  "approved",
  "label_issued",
  "in_transit_back",
  "received",
  "inspected",
  "dispositioned",
  "closed",
] as const;
export type ReturnStatus = (typeof RETURN_STATUSES)[number];

/** The next status each return moves to, following the server's state flow. */
export const NEXT_RETURN_STATUS: Partial<Record<ReturnStatus, ReturnStatus>> = {
  requested: "approved",
  approved: "label_issued",
  label_issued: "in_transit_back",
  in_transit_back: "received",
  // received and inspected: the inspection dialog decides each unit.
  dispositioned: "closed",
};

/** Standard return reasons (MR-04); must match the server's list. */
export const STANDARD_RETURN_REASONS = [
  "too_small",
  "too_large",
  "color_mismatch",
  "quality",
  "changed_mind",
  "damaged",
  "late_delivery",
] as const;
export type ReturnReason = (typeof STANDARD_RETURN_REASONS)[number];

export interface CreateReturnInput {
  orderId: string;
  reasonCode: string;
  lines: { orderLineId: string; quantity: number }[];
}

export async function createReturn(
  input: CreateReturnInput,
): Promise<{ id: string; status: ReturnStatus; amountMinor: number }> {
  return apiFetch("/v1/returns", { method: "POST", body: input });
}

export interface ReturnListItem {
  id: string;
  orderId: string;
  orderNumber: string | null;
  status: ReturnStatus;
  reasonCode: string;
  disposition: string | null;
  createdAt: string;
}

export interface RefundListItem {
  id: string;
  orderId: string;
  orderNumber: string | null;
  returnId: string | null;
  byAutomation: boolean;
  amountMinor: number;
  status: string;
  requestedBy: string | null;
  approvedBy: string | null;
  createdAt: string;
}

export async function listReturns(params: {
  status?: string;
  cursor?: string;
}): Promise<{ returns: ReturnListItem[]; nextCursor: string | null }> {
  const search = new URLSearchParams({ limit: "50" });
  if (params.status) search.set("status", params.status);
  if (params.cursor) search.set("cursor", params.cursor);
  return apiFetch(`/v1/returns?${search.toString()}`);
}

export async function listRefunds(params: {
  status?: string;
  cursor?: string;
}): Promise<{ refunds: RefundListItem[]; nextCursor: string | null }> {
  const search = new URLSearchParams({ limit: "50" });
  if (params.status) search.set("status", params.status);
  if (params.cursor) search.set("cursor", params.cursor);
  return apiFetch(`/v1/refunds?${search.toString()}`);
}

export async function transitionReturn(
  returnId: string,
  status: ReturnStatus,
): Promise<{ id: string; status: ReturnStatus }> {
  return apiFetch(`/v1/returns/${encodeURIComponent(returnId)}/transition`, {
    method: "POST",
    body: { status },
  });
}

export const INSPECTION_OUTCOMES = ["sellable", "damaged", "needs_repair", "rejected"] as const;
export type InspectionOutcome = (typeof INSPECTION_OUTCOMES)[number];

export const DAMAGE_CAUSES = ["courier", "warehouse", "customer", "supplier", "unknown"] as const;
export type DamageCause = (typeof DAMAGE_CAUSES)[number];

export interface ReturnDetail {
  id: string;
  orderId: string;
  status: ReturnStatus;
  refundedInShopify: boolean;
  lines: { orderLineId: string; quantity: number; amountMinor: number; sku: string | null; nameAr: string | null; nameEn: string | null }[];
  inspections: { orderLineId: string; outcome: string; quantity: number; afterRepair: boolean; note: string | null; cause: string | null; createdAt: string }[];
}

export const getReturn = (id: string) => apiFetch<ReturnDetail>(`/v1/returns/${encodeURIComponent(id)}`);

export const inspectReturn = (
  id: string,
  results: { orderLineId: string; outcome: InspectionOutcome; quantity: number; locationId: string | null; note: string | null; cause: DamageCause | null }[],
) =>
  apiFetch<{ id: string; status: ReturnStatus; restocked: number; awaitingRepair: number }>(
    `/v1/returns/${encodeURIComponent(id)}/inspection`,
    { method: "POST", body: { results } },
  );

export const receiveRefused = (orderId: string) =>
  apiFetch<{ id: string; status: ReturnStatus }>("/v1/returns/refused", { method: "POST", body: { orderId } });

export const rejectRefund = (refundId: string) => apiFetch<unknown>(`/v1/refunds/${encodeURIComponent(refundId)}/reject`, { method: "POST", body: {} });
export const requestRefund = (body: { orderId: string; returnId: string; amountMinor: number }) => apiFetch<{ id: string; needsApproval: boolean }>("/v1/refunds", { method: "POST", body });

export async function approveRefund(refundId: string): Promise<unknown> {
  return apiFetch(`/v1/refunds/${encodeURIComponent(refundId)}/approve`, {
    method: "POST",
    body: {},
  });
}

export async function getReturnSummary(): Promise<{
  byReason: { reasonCode: string; returns: number }[];
  bySku: { sku: string; units: number; returns: number }[];
  byCause: { cause: string | null; units: number }[];
}> {
  return apiFetch("/v1/returns/summary");
}
