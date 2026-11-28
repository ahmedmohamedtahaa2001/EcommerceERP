import { apiFetch } from "./client";

/** Mirrors apps/api/src/leads/service.ts (MR-05 to MR-08). */
export const LEAD_STAGES = [
  "new", "assigned", "in_contact", "qualified", "follow_up",
  "quote", "order_created", "payment_pending", "won", "lost",
] as const;
export type LeadStage = (typeof LEAD_STAGES)[number];

export const LEAD_TRANSITIONS: Record<LeadStage, LeadStage[]> = {
  new: ["assigned", "lost"],
  assigned: ["in_contact", "lost"],
  in_contact: ["qualified", "follow_up", "lost"],
  follow_up: ["in_contact", "qualified", "lost"],
  qualified: ["quote", "follow_up", "lost"],
  quote: ["order_created", "follow_up", "lost"],
  order_created: ["payment_pending", "won", "lost"],
  payment_pending: ["won", "lost"],
  won: [],
  lost: [],
};

export const LOST_REASONS = ["purchased_elsewhere", "price", "stock", "delivery", "no_response"] as const;

export interface Lead {
  id: string;
  channel: string;
  customerId: string | null;
  productInterest: string | null;
  stage: LeadStage;
  assigneeId: string | null;
  orderId: string | null;
  lostReason: string | null;
  source: string | null;
  summary: string | null;
  quantity: number | null;
  nextStep: string | null;
  nextStepAt: string | null;
  assignedAt: string | null;
  firstResponseAt: string | null;
  returningCustomer: boolean;
  reassignCount: number;
  createdAt: string;
  updatedAt: string;
}

/** What to record from a chat (Botopia): source, the request, the next step and its date. */
export interface LeadDetails {
  source?: string | null;
  summary?: string | null;
  quantity?: number | null;
  nextStep?: string | null;
  nextStepAt?: string | null;
  productInterest?: string | null;
}

export async function updateLeadDetails(id: string, input: LeadDetails) {
  return apiFetch<Lead>(`/v1/leads/${encodeURIComponent(id)}`, { method: "PATCH", body: input });
}

export interface Scorecard {
  assigneeId: string;
  assigned: number;
  won: number;
  lost: number;
  open: number;
  conversionRate: number;
}

export async function listLeads(params: { stage?: string; cursor?: string }) {
  const search = new URLSearchParams({ limit: "50" });
  if (params.stage) search.set("stage", params.stage);
  if (params.cursor) search.set("cursor", params.cursor);
  return apiFetch<{ leads: Lead[]; nextCursor: string | null }>(`/v1/leads?${search}`);
}

export async function createLead(input: { channel: string; productInterest?: string; customerId?: string } & LeadDetails) {
  return apiFetch<Lead>("/v1/leads", { method: "POST", body: input });
}

export async function moveLead(
  id: string,
  body: { to: LeadStage; orderId?: string; lostReason?: string; assigneeId?: string },
) {
  return apiFetch<Lead>(`/v1/leads/${encodeURIComponent(id)}/stage`, { method: "POST", body });
}

export async function getScorecards() {
  return apiFetch<{ scorecards: Scorecard[] }>("/v1/leads/scorecards");
}
