import { apiFetch } from "./client";
import type { MessageState } from "./conversations";

export const TICKET_STATUSES = ["open", "assigned", "pending", "waiting", "resolved", "closed"] as const;
export const PRIORITIES = ["critical", "high", "normal", "low"] as const;
export interface TicketRow {
  id: string;
  subject: string | null;
  type: string;
  priority: string;
  status: string;
  customerName: string | null;
  customerPhone: string | null;
  orderNumber: string | null;
  ownerName: string | null;
  createdAt: string;
  slaDueAt: string;
  answered: boolean;
  breached: boolean;
}
export interface TicketDetail {
  id: string;
  subject: string | null;
  type: string;
  priority: string;
  status: string;
  ownerId: string | null;
  ownerName: string | null;
  customerId: string | null;
  customerName: string | null;
  customerPhone: string | null;
  orderId: string | null;
  orderNumber: string | null;
  slaDueAt: string;
  reopenedCount: number;
  /** A reply goes to the customer on WhatsApp; false: it is only written down. */
  canSend: boolean;
  /** The customer's chat: what waits there, and up to where it is shown here. */
  chat: { id: string; seen: number; waiting: { id: string; kind: string; text: string | null; at: string }[] } | null;
  messages: { id: string; body: string; internal: boolean; direction: string; channel: string; createdAt: string; state: MessageState | null; conversationId: string | null }[];
}
export interface CsMetrics {
  created: number;
  resolved: number;
  firstResponseMinutes: { p50: number | null; p90: number | null };
  resolutionHours: { p50: number | null; p90: number | null };
  firstContactResolutionRate: number | null;
  backlog: number;
  slaBreached: number;
  slaAtRisk: number;
  oldestWaitingMinutes: number | null;
  agents: { name: string; handled: number; resolved: number; firstResponseP50Minutes: number | null; reopened: number }[];
}
export const listTickets = (f: { status?: string; mine?: boolean }) =>
  apiFetch<{ tickets: TicketRow[] }>(
    `/v1/support/tickets?${new URLSearchParams({ ...(f.status ? { status: f.status } : {}), ...(f.mine ? { mine: "1" } : {}) })}`,
  );
export const getTicket = (id: string) => apiFetch<TicketDetail>(`/v1/support/tickets/${id}`);
export const setTicketStatus = (id: string, status: string) =>
  apiFetch(`/v1/support/tickets/${id}/status`, { method: "POST", body: { status } });
export const setTicketPriority = (id: string, priority: string) =>
  apiFetch(`/v1/support/tickets/${id}/priority`, { method: "POST", body: { priority } });
/** `key` names one reply: asked twice, it goes out once. */
export const replyTicket = (id: string, body: string, internal: boolean, key: string, more: { recordOnly?: boolean; seen?: number } = {}) =>
  apiFetch<{ id: string; sent: boolean; state: MessageState | "recorded" | null; detail?: string }>(`/v1/tickets/${id}/reply`, { method: "POST", extraHeaders: { "idempotency-key": key }, body: { body, internal, channel: internal ? "internal" : "whatsapp", ...more } });
export const createTicket = (input: {
  subject: string;
  body: string;
  type: string;
  customerId?: string;
  orderId?: string;
  unknownCustomer?: boolean;
}) =>
  apiFetch<{ id: string }>("/v1/tickets", { method: "POST", body: input });
export const getCsMetrics = () => apiFetch<CsMetrics>("/v1/support/metrics");

/** Gives a ticket to a teammate (or yourself); it moves to "assigned". */
export const assignTicket = (id: string, ownerId: string) =>
  apiFetch(`/v1/tickets/${id}/assign`, { method: "POST", body: { ownerId } });

export interface Macro {
  id: string;
  key: string;
  name: string;
  ar: string;
  en: string;
  variables: string[];
}

/** Saved replies for the reply box. */
export const listMacros = () => apiFetch<{ macros: Macro[] }>("/v1/macros");

/** A saved reply filled in for this ticket (fails if a variable can't be filled). */
export const renderMacro = (key: string, locale: "ar" | "en", orderNumber?: string) =>
  apiFetch<{ text: string }>(`/v1/macros/${encodeURIComponent(key)}/render`, {
    searchParams: { locale, orderNumber },
  });
