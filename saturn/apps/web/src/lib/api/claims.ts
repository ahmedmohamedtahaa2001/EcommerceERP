import { apiFetch } from "./client";

/** Mirrors apps/api/src/contexts/fulfillment/returns/claim-service.ts. */
export interface Claim {
  id: string;
  carrier: string;
  type: string;
  status: "open" | "sent" | "accepted" | "refused" | "dropped" | "closed";
  description: string;
  orderId: string | null;
  orderNumber: string | null;
  trackingNumber: string | null;
  returnId: string | null;
  claimedMinor: number | null;
  agreedMinor: number | null;
  currency: string | null;
  answer: string | null;
  createdBy: string | null;
  createdAt: string;
  sentAt: string | null;
  closedAt: string | null;
}

export interface ClaimToOpen {
  returnId: string;
  orderId: string;
  orderNumber: string;
  carrier: string | null;
  units: number;
  inspectedAt: string;
}

export const listClaims = () => apiFetch<{ claims: Claim[]; toOpen: ClaimToOpen[] }>("/v1/claims");
export const createClaim = (body: { orderId: string; type: string; description: string; amountMinor: number | null; returnId: string | null }) =>
  apiFetch<Claim>("/v1/claims", { method: "POST", body });
export const stepClaim = (id: string, body: { to: "sent" | "accepted" | "refused" | "dropped"; amountMinor?: number; answer?: string }) =>
  apiFetch<Claim>(`/v1/claims/${encodeURIComponent(id)}/step`, { method: "POST", body });
