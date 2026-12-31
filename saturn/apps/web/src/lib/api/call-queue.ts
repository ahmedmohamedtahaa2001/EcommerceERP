import type { Cancellation } from "./cancellations";
import type { CallResult, CancelReason } from "../call-queue";
import { apiFetch } from "./client";

/** Wire shapes of apps/api/src/contexts/sales/confirmations/queue-service.ts. */
export const QUEUE_FILTERS = ["due", "mine", "free", "later", "decide", "overdue", "all"] as const;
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
}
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
export const getCallQueue = (p: { filter: QueueFilter; q: string; page: number; pageSize: number }) =>
  apiFetch<{ rows: QueueRow[]; total: number; counts: Record<QueueFilter, number>; page: number; pageSize: number }>(
    `/v1/confirmations/queue?${new URLSearchParams({ filter: p.filter, q: p.q, page: String(p.page), pageSize: String(p.pageSize) })}`);
export const takeNextCustomer = () => apiFetch<{ task: QueueRow | null }>("/v1/confirmations/next", { method: "POST", body: {} });
export const assignCustomer = (taskId: string, to: string | null, from: string | null) =>
  apiFetch<{ taskId: string }>(`${one(taskId)}/assign`, { method: "POST", body: { to, from } });
export const listCallers = () => apiFetch<{ callers: { userId: string; name: string | null; open: number }[] }>("/v1/confirmations/callers");
export const listCalls = (taskId: string) => apiFetch<{ calls: CallRecord[]; buyer: BuyerRecord | null }>(`${one(taskId)}/calls`);
export const recordCall = (taskId: string, input: CallInput) =>
  apiFetch<{ orderStatus: string; status: string; nextCallAt: string | null; cancellation?: Cancellation }>(`${one(taskId)}/calls`, { method: "POST", body: input });
