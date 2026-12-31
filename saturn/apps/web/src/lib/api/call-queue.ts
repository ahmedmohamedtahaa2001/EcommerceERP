import type { Cancellation } from "./cancellations";
import type { CallResult, CancelReason } from "../call-queue";
import { apiFetch } from "./client";

/** Wire shapes of apps/api/src/contexts/sales/confirmations/queue-service.ts. */
export const QUEUE_FILTERS = ["due", "mine", "free", "late", "later", "decide", "overdue", "all"] as const;
export type QueueFilter = (typeof QUEUE_FILTERS)[number];

/** The same list as packages/domain/src/address.ts. */
export type AddressProblem = "no_governorate" | "too_short" | "no_area" | "no_street_or_landmark";

export interface QueueRow {
  taskId: string;
  orderId: string;
  orderNumber: string;
  orderStatus: string;
  customerName: string | null;
  phone: string;
  governorateCode: string | null;
  city: string | null;
  address: string | null;
  addressProblems: AddressProblem[];
  /** To pay on delivery; 0 when the order is paid. */
  amountMinor: number;
  /** Paid before delivery. */
  paidMinor: number;
  currency: string;
  items: { name: string; sku: string; quantity: number }[];
  status: string;
  lastResult: CallResult | null;
  attempts: number;
  unanswered: number;
  sends: number;
  lastSentAt: string | null;
  otherPhones: { phone: string; label: string | null }[];
  messageStatus: string | null;
  messageProblem: string | null;
  assignedTo: string | null;
  assignedName: string | null;
  nextCallAt: string | null;
  dueAt: string;
  createdAt: string;
  totalMinor: number;
  shippingMinor: number;
  tags: { name: string; tone: "neutral" | "primary" | "secondary" | "success" | "warning" | "alert" | "info" }[];
  /** What colleagues wrote on the order, newest first. */
  notes: { note: string; by: string | null; at: string }[];
  /** The customer's other orders that wait for an answer too. */
  alsoWaiting: { taskId: string; orderNumber: string; assignedTo: string | null; assignedName: string | null }[];
}
export interface CallTeam {
  people: {
    userId: string; name: string | null; open: number; due: number; late: number; decide: number;
    onCall: string | null; callsToday: number; confirmedToday: number; cancelledToday: number; lastCallAt: string | null;
  }[];
  /** Nobody's; null for someone who only sees their own line. */
  free: { open: number; due: number; late: number } | null;
}
export interface MoveRequest {
  from?: string | null;
  taskIds?: string[];
  to: string[];
  how: "all" | "count" | "balance";
  count?: number;
  started: boolean;
}
export interface MoveResult {
  customers: number;
  orders: number;
  total: number;
  /** Sent back to do exactly what was shown. */
  seen: string;
  stayed: { onCall: number; started: number; already: number };
  people: { userId: string; name: string | null; before: number; after: number }[];
}
export interface QueueRules { maxTries: number; giveBackAfterHours: number | null }
export interface CallRecord {
  id: string;
  result: CallResult;
  channel: string;
  note: string | null;
  by: string | null;
  nextCallAt: string | null;
  createdAt: string;
}
/** What became of the customer's other orders. */
export interface BuyerRecord {
  orders: number;
  delivered: number;
  returned: number;
  cancelled: number;
  open: number;
  lastOrderAt: string | null;
}
export interface CallInput {
  result: CallResult;
  note?: string;
  callbackAt?: string;
  cancelReason?: CancelReason;
  requestId: string;
}

const one = (taskId: string) => `/v1/confirmations/${encodeURIComponent(taskId)}`;
export const getCallQueue = (p: { filter: QueueFilter; q: string; page: number; pageSize: number; owner?: string; result?: string; governorate?: string }) =>
  apiFetch<{ rows: QueueRow[]; total: number; counts: Record<QueueFilter, number>; page: number; pageSize: number }>(
    `/v1/confirmations/queue?${new URLSearchParams({ filter: p.filter, q: p.q, page: String(p.page), pageSize: String(p.pageSize),
      ...(p.owner ? { owner: p.owner } : {}), ...(p.result ? { result: p.result } : {}), ...(p.governorate ? { governorate: p.governorate } : {}) })}`);
/** One waiting order; null when it was answered. */
export const getCallTask = async (taskId: string) =>
  (await apiFetch<{ rows: QueueRow[] }>(`/v1/confirmations/queue?${new URLSearchParams({ filter: "all", taskId, pageSize: "1" })}`)).rows[0] ?? null;
export const getCallTeam = () => apiFetch<CallTeam>("/v1/confirmations/team");
export const moveCustomers = (body: MoveRequest & ({ preview: true } | { preview: false; seen: string })) =>
  apiFetch<MoveResult>("/v1/confirmations/move", { method: "POST", body });
export const getQueueRules = () => apiFetch<QueueRules>("/v1/confirmations/rules");
export const saveQueueRules = (rules: QueueRules) => apiFetch<QueueRules>("/v1/confirmations/rules", { method: "PUT", body: rules });
export const takeNextCustomer = () => apiFetch<{ task: QueueRow | null }>("/v1/confirmations/next", { method: "POST", body: {} });
export const assignCustomer = (taskId: string, to: string | null, from: string | null) =>
  apiFetch<{ taskId: string }>(`${one(taskId)}/assign`, { method: "POST", body: { to, from } });
export const listCallers = () => apiFetch<{ callers: { userId: string; name: string | null; open: number }[] }>("/v1/confirmations/callers");
export const listCalls = (taskId: string) => apiFetch<{ calls: CallRecord[]; buyer: BuyerRecord | null }>(`${one(taskId)}/calls`);
export const recordCall = (taskId: string, input: CallInput) =>
  apiFetch<{ orderStatus: string; status: string; nextCallAt: string | null; cancellation?: Cancellation }>(`${one(taskId)}/calls`, { method: "POST", body: input });
