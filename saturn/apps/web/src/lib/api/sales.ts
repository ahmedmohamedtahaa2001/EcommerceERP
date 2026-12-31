import type { Cancellation } from "./cancellations";
import { apiFetch, downloadFile } from "./client";

export type QuoteStatus = "draft" | "pending_approval" | "approved" | "sent" | "accepted" | "lost" | "expired";
export interface QuoteLine {
  id: string;
  variantId: string;
  sku: string;
  description: string | null;
  quantity: number;
  unitPriceMinor: number;
  lineTotalMinor: number;
}
export interface Quote {
  id: string;
  quoteNumber: string;
  customerId: string | null;
  customerName: string | null;
  customerPhone: string | null;
  leadId: string | null;
  status: QuoteStatus;
  currency: string;
  subtotalMinor: number;
  discountMinor: number;
  totalMinor: number;
  validUntil: string | null;
  notes: string | null;
  lostReason: string | null;
  orderId: string | null;
  approvalId: string | null;
  sentAt: string | null;
  createdAt: string;
  lines?: QuoteLine[];
}
export interface QuoteInput {
  customerId?: string;
  leadId?: string;
  lines: { sku: string; quantity: number; unitPriceMinor?: number }[];
  discountMinor?: number;
  validUntil?: string;
  notes?: string;
}

export const listQuotes = (status?: string) =>
  apiFetch<{ quotes: Quote[] }>(`/v1/quotes${status ? `?status=${encodeURIComponent(status)}` : ""}`);
export const getQuote = (id: string) => apiFetch<Quote>(`/v1/quotes/${encodeURIComponent(id)}`);
export const createQuote = (input: QuoteInput) => apiFetch<Quote>("/v1/quotes", { method: "POST", body: input });
export const updateQuote = (id: string, input: Partial<QuoteInput>) =>
  apiFetch<Quote>(`/v1/quotes/${encodeURIComponent(id)}`, { method: "PATCH", body: input });
export const sendQuote = (id: string) => apiFetch<Quote>(`/v1/quotes/${encodeURIComponent(id)}/send`, { method: "POST", body: {} });
export const acceptQuote = (id: string, input: { address: { line1: string; governorate: string; city?: string }; payment: "cod" | "prepaid" }) =>
  apiFetch<Quote>(`/v1/quotes/${encodeURIComponent(id)}/accept`, { method: "POST", body: input });
export const loseQuote = (id: string, reason: string) =>
  apiFetch<Quote>(`/v1/quotes/${encodeURIComponent(id)}/lost`, { method: "POST", body: { reason } });
export const exportQuote = (id: string, lang: "ar" | "en") =>
  downloadFile(`/v1/quotes/${encodeURIComponent(id)}/export?lang=${lang}`);

export interface ApprovalRequest {
  id: string;
  kind: string;
  subjectType: string;
  subjectId: string | null;
  summary: string;
  amountMinor: number | null;
  status: "pending" | "approved" | "rejected" | "cancelled";
  requestedByName: string | null;
  decidedByName: string | null;
  decisionReason: string | null;
  createdAt: string;
  decidedAt: string | null;
}
export const listApprovals = (status?: string) =>
  apiFetch<{ approvals: ApprovalRequest[] }>(`/v1/approvals${status ? `?status=${status}` : ""}`);
export const decideApproval = (id: string, decision: "approved" | "rejected", reason?: string) =>
  apiFetch<ApprovalRequest & { cancellation?: Cancellation | null }>(`/v1/approvals/${encodeURIComponent(id)}/decide`, {
    method: "POST",
    body: reason ? { decision, reason } : { decision },
  });

export interface DigestSettings {
  enabled: boolean;
  hour: number;
  lang: "ar" | "en";
  telegram: boolean;
  emails: string[];
  whatsappPhones: string[];
}
export interface DigestReport { day: string; channels: Record<string, { state: "sending" | "sent" | "accepted" | "off" | "failed" | "uncertain"; tries: number; at: string; error: string | null }> }
export const getDigestSettings = () => apiFetch<DigestSettings & { lastReport: DigestReport | null }>("/v1/digest/settings");
export const saveDigestSettings = (s: DigestSettings) => apiFetch<DigestSettings>("/v1/digest/settings", { method: "PUT", body: s });
export const previewDigest = (lang?: "ar" | "en") =>
  apiFetch<{ text: string }>("/v1/digest/preview", { searchParams: { lang } });
export const sendDigestNow = () => apiFetch<{ sent: string[]; skipped: string[]; failed: string[] }>("/v1/digest/send-now", { method: "POST", body: {} });
