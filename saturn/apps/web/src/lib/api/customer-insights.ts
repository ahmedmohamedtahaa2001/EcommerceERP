import { apiFetch, downloadFile } from "./client";

export interface LifecycleRules {
  vipOrders: number;
  vipSpendMinor: number;
  atRiskDays: number;
  lostDays: number;
  reorderFromDays: number;
  reorderToDays: number;
}
export interface InsightCustomer {
  customerId: string;
  name: string | null;
  phone: string;
  email: string | null;
  stage: string;
  deliveredOrders: number;
  spentMinor: number;
  currency?: string;
  lastOrderAt: string | null;
  daysSinceLastOrder: number | null;
  openOrders: number;
  reason: { ar: string; en: string } | null;
}
export interface DuplicatePair {
  keep: { id: string; name: string | null; phone: string };
  merge: { id: string; name: string | null; phone: string };
  reason: "same_email" | "same_name_and_street";
}
export const getLifecycle = () =>
  apiFetch<{ rules: LifecycleRules; stages: Record<string, number>; lists: Record<string, number> }>("/v1/customer-lifecycle");
export const saveLifecycleRules = (r: LifecycleRules) =>
  apiFetch<LifecycleRules>("/v1/customer-lifecycle/rules", { method: "PUT", body: r });
export const getCustomerList = (key: string) => apiFetch<{ customers: InsightCustomer[] }>(`/v1/customer-lists/${key}`);
export const downloadCustomerList = (key: string) => downloadFile(`/v1/customer-lists/${key}?format=csv`);
export const getDuplicates = () => apiFetch<{ pairs: DuplicatePair[] }>("/v1/customers-duplicates");
export const mergeCustomers = (sourceId: string, targetId: string) =>
  apiFetch<{ targetId: string; moved: Record<string, number> }>("/v1/customers-merge", { method: "POST", body: { sourceId, targetId } });
