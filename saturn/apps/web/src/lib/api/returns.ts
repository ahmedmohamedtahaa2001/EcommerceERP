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
  received: "inspected",
  inspected: "dispositioned",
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
  returnId: string | null;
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

export async function approveRefund(refundId: string): Promise<unknown> {
  return apiFetch(`/v1/refunds/${encodeURIComponent(refundId)}/approve`, {
    method: "POST",
    body: {},
  });
}

export async function getReturnSummary(): Promise<{
  byReason: { reasonCode: string; returns: number }[];
  bySku: { sku: string; units: number; returns: number }[];
}> {
  return apiFetch("/v1/returns/summary");
}
