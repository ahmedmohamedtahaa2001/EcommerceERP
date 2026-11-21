import { apiFetch } from "./client";

/** Wire shapes of apps/api/src/finance, dashboard and confirmations. */

export type MoneySource = "orders" | "courier" | "your_costs" | "calculated";
export interface MoneyChainLine {
  key: "placed" | "delivered" | "collected" | "courier_fees" | "due_to_you" | "product_cost" | "business_costs" | "real_profit";
  amountMinor: number;
  count: number | null;
  source: MoneySource;
}
export interface MoneyChain {
  from: string;
  to: string;
  currency: string;
  lines: MoneyChainLine[];
  linesMissingCost: number;
  deliveredNotSettled: number;
}
export interface CashPosition {
  asOf: string;
  currency: string;
  courierOwesMinor: number;
  courierOwesOrders: number;
  outForDeliveryMinor: number;
  outForDeliveryOrders: number;
  withCourierMinor: number;
  withCourierOrders: number;
}
export interface ProductProfitRow {
  productId: string;
  nameAr: string;
  nameEn: string;
  unitsDelivered: number;
  revenueMinor: number;
  productCostMinor: number;
  grossProfitMinor: number;
  unitsReturned: number;
  missingCostUnits: number;
}
export interface GovernorateRow {
  governorateCode: string | null;
  orders: number;
  delivered: number;
  returnedToSender: number;
  cancelled: number;
  rtoRate: number | null;
  revenueMinor: number;
  productCostMinor: number;
  courierFeesMinor: number;
  grossProfitMinor: number;
}
export const COST_CATEGORIES = [
  "salaries", "rent", "ads", "packaging", "return_shipping", "courier_fee", "cod_fee", "software", "other",
] as const;
export type CostCategory = (typeof COST_CATEGORIES)[number];
export interface BusinessCost {
  id: string;
  periodMonth: string;
  category: CostCategory;
  amountMinor: number;
  currency: string;
  note: string | null;
}
export interface UnitCostRow {
  variantId: string;
  sku: string;
  productName: string;
  priceMinor: number | null;
  unitCostMinor: number | null;
}

const range = (r: { from?: string; to?: string }) => {
  const s = new URLSearchParams();
  if (r.from) s.set("from", r.from);
  if (r.to) s.set("to", r.to);
  const q = s.toString();
  return q ? `?${q}` : "";
};

export const getMoneyChain = (r: { from?: string; to?: string }) =>
  apiFetch<MoneyChain>(`/v1/finance/money-chain${range(r)}`);
export const getCashPosition = () => apiFetch<CashPosition>("/v1/finance/cash-position");
export const getProfitByProduct = (r: { from?: string; to?: string }) =>
  apiFetch<{ rows: ProductProfitRow[] }>(`/v1/finance/profit/by-product${range(r)}`);
export const getByGovernorate = (r: { from?: string; to?: string }) =>
  apiFetch<{ rows: GovernorateRow[] }>(`/v1/finance/by-governorate${range(r)}`);
export const listBusinessCosts = (month: string) =>
  apiFetch<{ costs: BusinessCost[] }>(`/v1/finance/business-costs?month=${encodeURIComponent(month)}`);
export const setBusinessCost = (input: { month: string; category: CostCategory; amountMinor: number; note?: string }) =>
  apiFetch<BusinessCost>("/v1/finance/business-costs", { method: "PUT", body: input });
export const deleteBusinessCost = (id: string) =>
  apiFetch<null>(`/v1/finance/business-costs/${encodeURIComponent(id)}`, { method: "DELETE" });
export const listUnitCosts = () => apiFetch<{ variants: UnitCostRow[] }>("/v1/finance/unit-costs");
export const setUnitCost = (variantId: string, unitCostMinor: number) =>
  apiFetch(`/v1/variants/${encodeURIComponent(variantId)}/cost`, { method: "PUT", body: { unitCostMinor } });

// --- Dashboard ---------------------------------------------------------------
export interface WaitingOrder {
  orderId: string;
  orderNumber: string;
  status: string;
  totalMinor: number;
  since: string;
  waitingHours: number;
}
export interface AttentionQueue {
  count: number;
  oldest: WaitingOrder[];
}
export interface Attention {
  toConfirm: AttentionQueue;
  toShip: AttentionQueue;
  onHold: AttentionQueue;
  problems: {
    count: number;
    overdue: number;
    oldest: { exceptionId: string; orderId: string; orderNumber: string; reasonCode: string; dueAt: string }[];
  };
}
export interface SetupChecklist {
  items: { key: string; done: boolean; href: string }[];
  doneCount: number;
  total: number;
}
export const getAttention = () => apiFetch<Attention>("/v1/dashboard/attention");
export const getSetupChecklist = () => apiFetch<SetupChecklist>("/v1/dashboard/setup");

// --- Confirmations -----------------------------------------------------------
export type ConfirmationOutcome = "confirmed" | "cancelled" | "changed" | "no_answer";
export interface ConfirmationRow {
  taskId: string;
  orderId: string;
  orderNumber: string;
  orderStatus: string;
  customerName: string | null;
  phone: string;
  amountMinor: number;
  status: string;
  outcome: ConfirmationOutcome | null;
  source: "customer_reply" | "agent" | null;
  confirmedByName: string | null;
  attempts: number;
  sends: number;
  lastSentAt: string | null;
  createdAt: string;
  resolvedAt: string | null;
}
export interface ConfirmationsReport {
  totals: { tasks: number; confirmed: number; cancelled: number; changed: number; noAnswer: number; open: number };
  medianMinutesToConfirm: number | null;
  confirmedDeliveredRate: number | null;
  bySource: { customer: number; agent: number };
  byAgent: { userId: string; name: string | null; confirmed: number; cancelled: number }[];
}
export const listConfirmations = (view: "open" | "resolved") =>
  apiFetch<{ confirmations: ConfirmationRow[] }>(`/v1/confirmations?view=${view}`);
export const sendConfirmation = (taskId: string) =>
  apiFetch<{ sends: number; channel: "whatsapp" | "sms" | "simulated" }>(`/v1/confirmations/${encodeURIComponent(taskId)}/send`, { method: "POST", body: {} });
export const bulkSendConfirmations = (taskIds: string[]) =>
  apiFetch<{ results: { taskId: string; sent: boolean }[] }>("/v1/confirmations/bulk-send", {
    method: "POST",
    body: { taskIds },
  });
export const resolveConfirmation = (taskId: string, outcome: ConfirmationOutcome, note?: string) =>
  apiFetch<{ orderStatus: string }>(`/v1/confirmations/${encodeURIComponent(taskId)}/resolve`, {
    method: "POST",
    body: note ? { outcome, note } : { outcome },
  });
export const replyConfirmation = (taskId: string, text: string) =>
  apiFetch<{ understood: boolean; outcome: ConfirmationOutcome | null }>(
    `/v1/confirmations/${encodeURIComponent(taskId)}/reply`,
    { method: "POST", body: { text } },
  );
export const getConfirmationsReport = (r: { from?: string; to?: string }) =>
  apiFetch<ConfirmationsReport>(`/v1/reports/confirmations${range(r)}`);
