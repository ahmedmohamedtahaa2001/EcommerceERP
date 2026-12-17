export interface CustomerRecord {
  id: string;
  tenantId: string;
  phone: string;
  fullName: string | null;
  email: string | null;
  createdAt: Date;
  updatedAt: Date;
  /** Order history, on list results only. Cancelled orders don't count toward spend. */
  stats?: CustomerStats;
}

export interface CustomerStats {
  ordersCount: number;
  totalSpentMinor: number;
  currency: string | null;
  lastOrderAt: Date | null;
}

/** Headline numbers for the customers page. */
export interface CustomerSummary {
  total: number;
  withOrders: number;
  repeat: number;
  newThisMonth: number;
}

export interface CustomerAddressRecord {
  id: string;
  tenantId: string;
  customerId: string;
  line1: string;
  line2: string | null;
  city: string | null;
  governorateCode: string | null;
  rawGovernorate: string | null;
  createdAt: Date;
}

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

export interface CustomerStore {
  summary(tenantId: string): Promise<CustomerSummary>;
  create(record: CustomerRecord): Promise<void>;
  getById(tenantId: string, id: string): Promise<CustomerRecord | null>;
  update(
    tenantId: string,
    id: string,
    fields: Partial<Pick<CustomerRecord, "phone" | "fullName" | "email">>,
    updatedAt: Date,
  ): Promise<CustomerRecord | null>;
  list(
    tenantId: string,
    filter: {
      q?: string;
      limit: number;
      cursor?: { createdAt: string; id: string } | null;
    } & CustomerListFilter,
  ): Promise<CustomerRecord[]>;
  listAddresses(
    tenantId: string,
    customerId: string,
  ): Promise<CustomerAddressRecord[]>;
}

export interface CustomerServiceDeps {
  store: CustomerStore;
  clock: { now(): Date };
}

/** Optional filters of the customers list. */
export interface CustomerListFilter {
  /** none: no orders; new: exactly one; repeat: two or more. */
  kind?: "none" | "new" | "repeat";
  minOrders?: number;
  /** Total spent (cancelled orders left out), minor units. */
  minSpentMinor?: number;
  /** Governorate code of any of the customer's addresses. */
  governorate?: string;
  /** Last order placed at or after / before these instants (ISO). */
  lastOrderSince?: string;
  lastOrderUntil?: string;
  /** First order placed at or after / before these instants (ISO). */
  firstOrderSince?: string;
  firstOrderUntil?: string;
  maxOrders?: number;
  /** Lifetime value range (cancelled orders left out), minor units. */
  maxSpentMinor?: number;
  /** Average order value range (total spent / orders not cancelled), minor units. */
  minAvgMinor?: number;
  maxAvgMinor?: number;
  /** Has at least one cancelled order. */
  hasCancelled?: boolean;
  /** Has at least one order refunded (fully or partly) in Shopify. */
  hasRefunded?: boolean;
}

/** Whole-number filters of the customers list. */
export const CUSTOMER_COUNT_FILTERS = [
  "minOrders",
  "maxOrders",
  "minSpentMinor",
  "maxSpentMinor",
  "minAvgMinor",
  "maxAvgMinor",
] as const;
/** Date filters of the customers list. */
export const CUSTOMER_DATE_FILTERS = [
  "lastOrderSince",
  "lastOrderUntil",
  "firstOrderSince",
  "firstOrderUntil",
] as const;
