import { apiFetch, downloadFile } from "./client";

export const INBOX_VIEWS = ["waiting", "unassigned", "mine", "unread", "all", "closed"] as const;
export type InboxView = (typeof INBOX_VIEWS)[number];
export type MessageState = "sending" | "accepted" | "sent" | "delivered" | "read" | "failed" | "uncertain";

export interface ConversationRow {
  id: string;
  contactName: string | null;
  contactPhone: string | null;
  customerId: string | null;
  customerName: string | null;
  status: "open" | "closed";
  assignedTo: string | null;
  assignedName: string | null;
  waitingSince: string | null;
  unread: number;
  lastMessageAt: string;
  last: { direction: "in" | "out" | "note"; kind: string; text: string | null; sender: string; status: string | null } | null;
}
export interface ConversationDetail extends ConversationRow {
  linkedByHand: boolean;
  noOffers: boolean;
  /** Free words may be sent until then; null: only an approved template. */
  freeUntil: string | null;
  /** Free words may always be written: no 24-hour rule. Missing from an older server. */
  freeAlways?: boolean;
  /** Approved templates exist. Missing from an older server, which always had them. */
  usesTemplates?: boolean;
  canReceive: boolean;
  whatsappConnected: boolean;
  totals: { orders: number; delivered: number };
  orders: { id: string; number: string; status: string; totalMinor: number; currency: string; createdAt: string }[];
  tickets: { id: string; subject: string | null; type: string; status: string; createdAt: string }[];
}
export interface ConversationMessage {
  id: string;
  /** Its place in the conversation; the larger the newer. */
  seq: number;
  direction: "in" | "out" | "note";
  kind: string;
  channel: string | null;
  text: string | null;
  hasFile: boolean;
  fileName: string | null;
  fileMime: string | null;
  sender: "customer" | "person" | "automation";
  authorName: string | null;
  mine: boolean;
  state: MessageState | null;
  errorCode: string | null;
  errorDetail: string | null;
  retried: boolean;
  handled: string | null;
  answersTo: { text: string | null; kind: string; direction: string } | null;
  at: string;
}
export interface SendableTemplate { name: string; category: string | null; body: string; values: number }

const at = (id: string, rest = "") => `/v1/conversations/${id}${rest}`;

export const listConversations = (q: { view: InboxView; search?: string; cursor?: string | undefined }) =>
  apiFetch<{ conversations: ConversationRow[]; nextCursor: string | null }>("/v1/conversations", { searchParams: { view: q.view, search: q.search, cursor: q.cursor, limit: 40 } });
export const conversationCounts = () => apiFetch<Record<Exclude<InboxView, "closed">, number>>("/v1/conversations/counts");
export const conversationPeople = () => apiFetch<{ people: { userId: string; name: string | null }[] }>("/v1/conversations/people");
export const conversationTemplates = () => apiFetch<{ templates: SendableTemplate[] }>("/v1/conversations/templates");
export const getConversation = (id: string) => apiFetch<ConversationDetail>(at(id));
export const listMessages = (id: string, before?: number) =>
  apiFetch<{ messages: ConversationMessage[]; more: boolean }>(at(id, "/messages"), { searchParams: { before } });
export const messageFile = (id: string, messageId: string) => downloadFile(at(id, `/messages/${messageId}/file`));

export const openConversation = (by: { customerId: string } | { orderId: string } | { phone: string }) =>
  apiFetch<{ id: string }>("/v1/conversations/open", { method: "POST", body: by });

/** `requestId` names one message: sent twice with the same one, it goes out once. */
export interface Sending { requestId: string; seen: number; anyway?: boolean }
export const sendMessage = (id: string, body: Sending & ({ text: string } | { template: string; params: string[] })) =>
  apiFetch<ConversationMessage>(at(id, "/messages"), { method: "POST", body });
export const retryMessage = (id: string, messageId: string, body: Sending & { notArrived?: boolean }) =>
  apiFetch<ConversationMessage>(at(id, `/messages/${messageId}/retry`), { method: "POST", body });
export const addConversationNote = (id: string, body: { requestId: string; text: string }) =>
  apiFetch<ConversationMessage>(at(id, "/notes"), { method: "POST", body });
export const markConversationRead = (id: string, upTo: number) => apiFetch(at(id, "/read"), { method: "POST", body: { upTo } });
export const settleConversation = (id: string, upTo: number) => apiFetch(at(id, "/settle"), { method: "POST", body: { upTo } });
export const setConversationStatus = (id: string, status: "open" | "closed", upTo: number) =>
  apiFetch<{ status: "open" | "closed" }>(at(id, "/status"), { method: "POST", body: { status, upTo } });
export const assignConversation = (id: string, userId: string | null, from: string | null) =>
  apiFetch<{ assignedTo: string | null }>(at(id, "/assign"), { method: "POST", body: { userId, from } });
export const linkConversation = (id: string, customerId: string | null) =>
  apiFetch<{ customerId: string | null }>(at(id, "/customer"), { method: "POST", body: { customerId } });
export const ticketFromConversation = (id: string, body: { requestId: string; type: string; subject: string; body?: string }) =>
  apiFetch<{ id: string }>(at(id, "/ticket"), { method: "POST", body });
