import { apiFetch } from "./client";

/** Wire shapes of apps/api/src/finance, dashboard and confirmations. */

export type MoneySource = "orders" | "courier" | "your_costs" | "calculated";
export interface MoneyChainLine {
  key: "placed" | "delivered" | "collected" | "courier_fees" | "due_to_you" | "refunds" | "product_cost" | "business_costs" | "real_profit";
  /** Null: can't be known until every product cost is entered. */
  amountMinor: number | null;
  count: number | null;
  source: MoneySource;
}
export interface MoneyChain {
  from: string;
  to: string;
  currency: string;
  currencies: string[];
  lines: MoneyChainLine[];
  linesMissingCost: number;
  deliveredLines: number;
  /** The profit without the missing costs: the real one is lower. */
  profitBeforeMissingCostsMinor: number | null;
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
  /** Marked as sent, but no linked shipment has the parcel. */
  unconfirmedMinor: number;
  unconfirmedOrders: number;
  /** Marked as delivered, but no linked shipment says so. */
  deliveredUnconfirmedMinor: number;
  deliveredUnconfirmedOrders: number;
}
export interface ProductProfitRow {
  productId: string;
  nameAr: string;
  nameEn: string;
  unitsDelivered: number;
  revenueMinor: number;
  productCostMinor: number | null;
  grossProfitMinor: number | null;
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
  productCostMinor: number | null;
  courierFeesMinor: number;
  grossProfitMinor: number | null;
  missingCostUnits: number;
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
  currency: string;
}

const range = (r: { from?: string; to?: string; currency?: string }) => {
  const s = new URLSearchParams();
  if (r.from) s.set("from", r.from);
  if (r.to) s.set("to", r.to);
  if (r.currency) s.set("currency", r.currency);
  const q = s.toString();
  return q ? `?${q}` : "";
};

type Range = { from?: string; to?: string; currency?: string };
export const getMoneyChain = (r: Range) => apiFetch<MoneyChain>(`/v1/finance/money-chain${range(r)}`);
export const getCashPosition = (currency?: string) =>
  apiFetch<CashPosition>(`/v1/finance/cash-position${range(currency ? { currency } : {})}`);
export const getProfitByProduct = (r: Range) =>
  apiFetch<{ rows: ProductProfitRow[] }>(`/v1/finance/profit/by-product${range(r)}`);
export const getByGovernorate = (r: Range) =>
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
export type ConfirmationOutcome = "confirmed" | "cancelled" | "changed" | "no_answer" | "closed_elsewhere";
export interface ConfirmationRow {
  taskId: string;
  orderId: string;
  orderNumber: string;
  orderStatus: string;
  customerName: string | null;
  phone: string;
  /** To pay on delivery; 0 when the order is paid. */
  amountMinor: number;
  /** Paid before delivery. */
  paidMinor: number;
  currency: string;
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
  byAgent: { userId: string; name: string | null; calls: number; confirmed: number; cancelled: number }[];
  cancelReasons: { reason: string; orders: number }[];
}
export const listConfirmations = (view: "open" | "resolved", p: { q: string; outcome: string; by: string; page: number; pageSize: number }) =>
  apiFetch<{ confirmations: ConfirmationRow[]; total: number }>(
    `/v1/confirmations?${new URLSearchParams({ view, q: p.q, outcome: p.outcome, by: p.by, page: String(p.page), pageSize: String(p.pageSize) })}`);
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

export interface OrderProfit {
  orderId: string;
  orderNumber: string;
  status: string;
  createdAt: string;
  customerName: string | null;
  currency: string;
  paymentMethod: string | null;
  revenueMinor: number;
  refundsMinor: number;
  productCostMinor: number | null;
  shippingMinor: number;
  codFeeMinor: number;
  profitMinor: number | null;
  marginPercent: number | null;
  feesEstimated: boolean;
  linesMissingCost: number;
}
export interface FeeEstimates {
  shippingMinor: number;
  codFeePercent: number;
}
export const getOrderProfits = (r: Range) =>
  apiFetch<{ orders: OrderProfit[]; estimates: FeeEstimates; hasMore: boolean }>(`/v1/finance/profit/by-order${range(r)}`);
export const getOrderProfit = (orderId: string) => apiFetch<OrderProfit>(`/v1/orders/${orderId}/profit`);
export const importUnitCosts = (csv: string) =>
  apiFetch<{ updated: number; unchanged: number; unknownSkus: string[]; invalidRows: number[] }>(
    "/v1/finance/unit-costs/import",
    { method: "POST", body: { csv } },
  );
export const getFeeEstimates = async (): Promise<FeeEstimates> => {
  const r = await apiFetch<{ value: FeeEstimates | null }>("/v1/settings/operations/finance.estimates");
  return r.value ?? { shippingMinor: 0, codFeePercent: 0 };
};
/** Whether a deposit paid in the shop comes off what the courier collects (packages/contracts/src/deposits.ts). */
export const getDeposits = () => apiFetch<{ enabled: boolean }>("/v1/finance/deposits");
export const setDeposits = (enabled: boolean) =>
  apiFetch<{ enabled: boolean; ordersChanged: number; ordersToRead: number }>("/v1/finance/deposits", { method: "PUT", body: { enabled } });
export const saveFeeEstimates = (value: FeeEstimates) =>
  apiFetch("/v1/settings/operations/finance.estimates", { method: "PUT", body: { value } });

export interface CodOrderRow {
  orderId: string;
  orderNumber: string;
  customerName: string | null;
  trackingNumber: string | null;
  currency: string;
  deliveredAt: string;
  daysWaiting: number;
  expectedMinor: number;
  paidMinor: number;
  /** Null: no statement gives this order's fee. */
  feesMinor: number | null;
  differenceMinor: number;
  outstandingMinor: number;
  overMinor: number;
  /** Statement lines in another currency: not in any amount here. */
  otherCurrencyLines: number;
  status: "paid" | "short" | "over" | "unpaid";
}
export interface CodSummary {
  currency: string;
  orders: number;
  expectedMinor: number;
  paidMinor: number;
  feesMinor: number;
  feesUnknownOrders: number;
  netMinor: number;
  unpaidOrders: number;
  unpaidMinor: number;
  shortOrders: number;
  shortMinor: number;
  overOrders: number;
  overMinor: number;
}
export interface CodReport {
  summary: CodSummary;
  otherCurrencies: CodSummary[];
  orders: CodOrderRow[];
  unmatched: Array<{ trackingNumber: string; currency: string; amountMinor: number; feeMinor: number; importedAt: string }>;
  importsAllowedFor: string[];
}
export const getCodReport = (r: { from?: string; to?: string }) =>
  apiFetch<CodReport>(`/v1/settlements/report${range(r)}`);

export type RepeatChoice = "skip" | "count";
export interface SettlementImportResult {
  /** Null when nothing was saved: every line with money was skipped. */
  fileId: string | null;
  imported: number;
  matched: number;
  unmatched: number;
  duplicate: boolean;
  totalDeductionMinor: number;
  collected: number;
  partial: number;
  reopened: number;
  overCollected: number;
  otherCurrency: number;
  noCodPayment: number;
  skippedRepeats: number;
  addedToEarlier: number;
  rowsWithoutTracking: number;
}
/** `repeats` answers a 409 `settlement-repeats`. */
export const importSettlement = (input: { carrier: string; content: string; repeats?: RepeatChoice }) =>
  apiFetch<SettlementImportResult>("/v1/settlements/import", { method: "POST", body: input });
