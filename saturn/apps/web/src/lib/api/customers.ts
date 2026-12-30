import { apiFetch } from "./client";
import type { Address } from "./orders";

/** Matches `CustomerRecord` in apps/api/src/customers/types.ts. */
export interface CustomerStats {
  ordersCount: number;
  totalSpentMinor: number;
  currency: string | null;
  lastOrderAt: string | null;
}

export interface CustomerSummary {
  total: number;
  withOrders: number;
  repeat: number;
  newThisMonth: number;
}

/** `GET /v1/customers/summary`. */
export function getCustomerSummary(): Promise<CustomerSummary> {
  return apiFetch("/v1/customers/summary");
}

export interface CustomerRecord {
  id: string;
  tenantId: string;
  phone: string;
  fullName: string | null;
  email: string | null;
  /** Order history (list results only). */
  stats?: CustomerStats;
  createdAt: string;
  updatedAt: string;
}

export interface CustomerDetail {
  customer: CustomerRecord;
  addresses: Address[];
}

/** A number beside the main one. */
export interface CustomerPhone {
  id: string;
  phone: string;
  label: string | null;
  source: "person" | "merge" | "was_main";
  sharedWith: { id: string; name: string | null }[];
}
const phonesPath = (id: string) => `/v1/customers/${encodeURIComponent(id)}/phones`;
export const getCustomerPhones = (id: string) => apiFetch<{ phones: CustomerPhone[] }>(phonesPath(id));
export const addCustomerPhone = (id: string, body: { phone: string; label: string }) => apiFetch<{ added: boolean }>(phonesPath(id), { method: "POST", body });
export const removeCustomerPhone = (id: string, phoneId: string) => apiFetch(`${phonesPath(id)}/${encodeURIComponent(phoneId)}`, { method: "DELETE" });
export const makeMainPhone = (id: string, phoneId: string) => apiFetch(`${phonesPath(id)}/${encodeURIComponent(phoneId)}/main`, { method: "POST", body: {} });

export interface CreateCustomerRequest {
  phone: string;
  fullName?: string | null;
  email?: string | null;
}

export interface UpdateCustomerRequest {
  phone?: string;
  fullName?: string | null;
  email?: string | null;
}

/** `GET /v1/customers`: searched by name, email or phone; keyset-paged. */
/** Optional filters of `GET /v1/customers`. */
export interface CustomerFilters {
  /** none: no orders; new: one order; repeat: two or more. */
  kind?: "none" | "new" | "repeat" | undefined;
  minOrders?: number | undefined;
  /** Total spent, minor units. */
  minSpentMinor?: number | undefined;
  governorate?: string | undefined;
  /** Last order at or after / before these instants (ISO). */
  lastOrderSince?: string | undefined;
  lastOrderUntil?: string | undefined;
  firstOrderSince?: string | undefined;
  firstOrderUntil?: string | undefined;
  maxOrders?: number | undefined;
  /** Lifetime value range (cancelled orders left out), minor units. */
  maxSpentMinor?: number | undefined;
  /** Average order value range, minor units. */
  minAvgMinor?: number | undefined;
  maxAvgMinor?: number | undefined;
  /** Customers with a cancelled / a refunded order. */
  has?: "cancelled" | "refunded" | undefined;
}

export function listCustomers(params: {
  q?: string | undefined;
  cursor?: string | undefined;
} & CustomerFilters): Promise<{ customers: CustomerRecord[]; nextCursor: string | null }> {
  return apiFetch("/v1/customers", {
    searchParams: {
      q: params.q,
      cursor: params.cursor,
      kind: params.kind,
      minOrders: params.minOrders !== undefined ? String(params.minOrders) : undefined,
      minSpent: params.minSpentMinor !== undefined ? String(params.minSpentMinor) : undefined,
      governorate: params.governorate,
      lastOrderSince: params.lastOrderSince,
      lastOrderUntil: params.lastOrderUntil,
      firstOrderSince: params.firstOrderSince,
      firstOrderUntil: params.firstOrderUntil,
      maxOrders: params.maxOrders !== undefined ? String(params.maxOrders) : undefined,
      maxSpent: params.maxSpentMinor !== undefined ? String(params.maxSpentMinor) : undefined,
      minAvg: params.minAvgMinor !== undefined ? String(params.minAvgMinor) : undefined,
      maxAvg: params.maxAvgMinor !== undefined ? String(params.maxAvgMinor) : undefined,
      has: params.has,
    },
  });
}

export function getCustomer(id: string): Promise<CustomerDetail> {
  return apiFetch<CustomerDetail>(`/v1/customers/${encodeURIComponent(id)}`);
}

export function createCustomer(
  body: CreateCustomerRequest,
): Promise<CustomerRecord> {
  return apiFetch<CustomerRecord>("/v1/customers", { method: "POST", body });
}

export function updateCustomer(
  id: string,
  body: UpdateCustomerRequest,
): Promise<CustomerRecord> {
  return apiFetch<CustomerRecord>(`/v1/customers/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body,
  });
}
