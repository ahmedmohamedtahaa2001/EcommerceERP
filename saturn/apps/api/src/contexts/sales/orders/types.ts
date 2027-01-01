import type { OrderHold } from "../../inventory/stock/hold-order";
import type { RecordedCancelReason } from "@saturn/domain";
import type { PricedOrderRequest } from "./pricing";

export interface CustomerRecord {
  id: string;
  tenantId: string;
  phone: string;
  fullName: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface AddressRecord {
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

export interface OrderLineRecord {
  id: string;
  tenantId: string;
  orderId: string;
  variantId: string;
  sku: string;
  quantity: number;
  unitPriceMinor: number;
  currency: string;
  /** What the item is, for a screen; absent when this person may not see products. */
  product?: {
    id: string;
    nameAr: string;
    nameEn: string;
    /** "M / Blue"; null for a product without options. */
    options: string | null;
    imageUrl: string | null;
    /** A store item nobody has matched to a product yet. */
    unknown: boolean;
  };
}

export interface PaymentRecord {
  id: string;
  tenantId: string;
  orderId: string;
  method: string;
  /** COD: the cash the courier collects, without the deposit. Prepaid: the order's total. */
  amountMinor: number;
  /** COD: what the customer paid before delivery (a deposit); 0 without one. */
  prepaidMinor: number;
  /** COD: net cash the courier's statements report. Not proof it was transferred to the business. */
  collectedMinor: number;
  currency: string;
  status: string;
  /** When SATURN recorded it as collected in full; null otherwise. */
  collectedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface OrderRecord {
  id: string;
  tenantId: string;
  orderNumber: string;
  customerId: string;
  addressId: string | null;
  status: string;
  currency: string;
  channel: string;
  externalOrderId: string | null;
  /** The order's number in its source store, as staff know it there (Shopify "#1234"). */
  sourceOrderName?: string | null;
  idempotencyKey: string | null;
  idempotencyBodyHash: string | null;
  createdAt: Date;
  updatedAt: Date;
  /**
   * The order's money as stored (for Shopify orders: Shopify's own figures,
   * after discounts, shipping, tax, edits and refunds). Integer minor units.
   */
  amounts?: OrderAmounts;
}

export interface OrderAmounts {
  subtotalMinor: number;
  discountMinor: number;
  shippingMinor: number;
  taxMinor: number;
  totalMinor: number;
}

/** A row in the orders list: the order plus the display fields the list shows. */
export interface OrderListItem extends OrderRecord {
  customerName: string | null;
  customerPhone: string;
  governorate: string | null;
  totalMinor: number;
  itemsCount: number;
  paymentMethod: string | null;
  tags: { id: string; name: string; tone: string }[];
}

export interface OrderWithDetails {
  order: OrderRecord;
  lines: OrderLineRecord[];
  payment: PaymentRecord;
  customer: CustomerRecord;
  address: AddressRecord | null;
}

/** Narrows a list to a date window, statuses, channel and a search. */
export interface OrderWindowFilter {
  /** Orders placed at or after this instant (ISO 8601). */
  since?: string;
  statuses?: string[];
  channel?: string;
  /** Matches order number, Shopify order name, phone or customer name. */
  search?: string;
  /** Orders placed before this instant (ISO 8601). */
  until?: string;
  /** Governorate code (packages/domain geo) of the delivery address. */
  governorate?: string;
  /** Payment method, e.g. "cod". */
  paymentMethod?: string;
  /** Order total range, inclusive, minor units. */
  minTotalMinor?: number;
  maxTotalMinor?: number;
  /** Orders with an item whose SKU or product name contains this. */
  product?: string;
  /** Shopify's payment status: pending, paid, partially_paid, partially_refunded, refunded, voided, authorized. */
  financialStatuses?: string[];
  /** Courier: "bosta", "other" (another courier's tracking), "none" (no courier yet). */
  courier?: "bosta" | "other" | "none";
  /** true: orders with a note written by the team; false: without one. */
  hasNote?: boolean;
  /** Orders carrying any of these tags (ids). */
  tagIds?: string[];
}

export const ORDER_FINANCIAL_STATUSES = [
  "pending",
  "authorized",
  "paid",
  "partially_paid",
  "partially_refunded",
  "refunded",
  "voided",
] as const;
export const ORDER_COURIER_FILTERS = ["bosta", "other", "none"] as const;

export interface OrderSummary {
  /** The most used currency in the window. */
  currency: string;
  statuses: Array<{
    status: string;
    count: number;
    totalMinor: number;
    codCount: number;
    codMinor: number;
    /** Orders older than three days (for "waiting too long"). */
    staleCount: number;
  }>;
}

export interface OrderStore {
  getByIdempotencyKey(
    tenantId: string,
    idempotencyKey: string,
  ): Promise<OrderWithDetails | null>;
  getById(tenantId: string, id: string): Promise<OrderWithDetails | null>;
  /** Lists orders, newest first. Filters are all optional and combine with
   * AND. `limit` is capped by the caller. */
  list(
    tenantId: string,
    filter: {
      status?: string;
      /** Normalized E.164 phone, or null to match nothing. */
      phone?: string | null;
      orderNumber?: string;
      limit: number;
      cursor: { createdAt: string; id: string } | null;
    } & OrderWindowFilter,
  ): Promise<OrderListItem[]>;
  /** Counts and money per status for the orders matching a window filter. */
  summary(tenantId: string, filter: OrderWindowFilter): Promise<OrderSummary>;
  /** Everything below runs in one transaction: customer upsert, address
   * insert, order number allocation, order + lines + payment insert. */
  createOrder(
    tenantId: string,
    request: PricedOrderRequest,
    idempotencyKey: string,
    idempotencyBodyHash: string,
    resolvedVariants: ReadonlyMap<string, { variantId: string }>,
    governorateCode: string | null,
  ): Promise<OrderWithDetails>;
  /** Also appends an `order_events` row (status_changed) in the SAME
   * transaction as the status update. */
  /** Whether the status changed; false when it was already there or had moved on (`expectedFrom`). */
  updateStatus(
    tenantId: string,
    orderId: string,
    status: string,
    actor?: { type: "user" | "api_key"; id: string } | null,
    note?: string,
    /** Who or what caused it, when, and whether it was only passed through. */
    event?: OrderEventContext,
  ): Promise<boolean>;
  /** Other non-cancelled orders for this customer, created within the
   * window, excluding `excludeOrderId`, with their SKU sets — candidates
   * for the "same SKU set" duplicate check. */
  findRecentOrdersForCustomer(
    tenantId: string,
    customerId: string,
    excludeOrderId: string,
    createdAfter: Date,
    createdBefore: Date,
  ): Promise<{ id: string; orderNumber: string; skus: string[] }[]>;
  findByExternalOrderId(
    tenantId: string,
    channel: string,
    externalOrderId: string,
    excludeOrderId: string,
  ): Promise<{ id: string; orderNumber: string } | null>;
}

/** Whom an open problem waits for. It explains; the limit keeps running. */
export const WAITING_FOR = ["staff", "customer", "courier", "warehouse", "supplier"] as const;
export type WaitingFor = (typeof WAITING_FOR)[number];

export interface ExceptionRecord {
  id: string;
  tenantId: string;
  orderId: string;
  reasonCode: string;
  status: string;
  metadata: Record<string, unknown> | null;
  ownerId: string | null;
  dueAt: Date;
  resolution: string | null;
  /** What a person found out about the parcel; recorded only, changes nothing. */
  outcome?: string | null;
  resolvedAt?: Date | null;
  overdueNotifiedAt: Date | null;
  createdAt: Date;
  waitingFor?: WaitingFor | null;
  waitingSince?: Date | null;
  /** The owner's name, filled by list queries for display. */
  ownerName?: string | null;
  /** The order's human number (e.g. "#1148"), filled by list queries for display. */
  orderNumber?: string | null;
}

export interface ExceptionStore {
  create(
    tenantId: string,
    orderId: string,
    reasonCode: string,
    dueAt: Date,
    metadata?: Record<string, unknown>,
  ): Promise<ExceptionRecord>;
  /** Like `create`, for an order on hold; null when it isn't any more. */
  createWhileOnHold(tenantId: string, orderId: string, reasonCode: string, dueAt: Date): Promise<ExceptionRecord | null>;
  getById(tenantId: string, id: string): Promise<ExceptionRecord | null>;
  /**
   * Closes this order's still-open exceptions with one of `reasonCodes`
   * (used when a later validation succeeds). Returns how many were closed.
   */
  resolveOpenForOrder(
    tenantId: string,
    orderId: string,
    reasonCodes: readonly string[],
    resolution: string,
  ): Promise<number>;
  list(
    tenantId: string,
    filter: {
      status?: string;
      orderId?: string;
      /** "none": nobody has said whom it waits for. */
      waitingFor?: WaitingFor | "none";
      limit?: number;
      cursor?: { createdAt: string; id: string } | null;
    },
  ): Promise<ExceptionRecord[]>;
  /** How many exceptions are open, and how many of those are past due. */
  countOpen?(tenantId: string, now: Date): Promise<{ open: number; overdue: number }>;
  assign(
    tenantId: string,
    id: string,
    ownerId: string,
  ): Promise<ExceptionRecord | null>;
  /** Null if the exception isn't `open`. The same answer again keeps its date. */
  setWaiting?(tenantId: string, id: string, waitingFor: WaitingFor | null, now: Date): Promise<ExceptionRecord | null>;
  /** No-op (returns false) if the exception isn't `open`. */
  resolve(
    tenantId: string,
    id: string,
    resolution: string,
    decision?: { outcome: string; by: string },
  ): Promise<boolean>;
  /** Open exceptions past due and not yet notified; marks them notified in
   * the same call so a re-run of the sweep never double-counts them. */
  claimOverdue(tenantId: string, asOf: Date): Promise<ExceptionRecord[]>;
}

export interface VariantLookup {
  getById(tenantId: string, id: string): Promise<{ id: string; productId: string } | null>;
  getBySku(
    tenantId: string,
    sku: string,
  ): Promise<{ id: string; productId: string; priceMinor: number | null; currency: string } | null>;
}

/** Whether a product may be sold: only `active` products can be ordered. */
export interface ProductStatusLookup {
  getById(tenantId: string, id: string): Promise<{ status: string } | null>;
}

export interface DuplicateChecker {
  checkAndFlag(
    tenantId: string,
    order: OrderWithDetails,
  ): Promise<{
    duplicateOfOrderId: string;
    exceptionId: string;
    matchType: "external_order_id" | "sku_set";
  } | null>;
}

export interface OrderServiceDeps {
  store: OrderStore;
  variants: VariantLookup;
  /** The business currency; orders made in SATURN must be in it (see pricing.ts). */
  businessCurrency: (tenantId: string) => Promise<string>;
  duplicateDetection?: DuplicateChecker;
  events?: OrderEventStore;
}

/**
 * Who or what caused a timeline event:
 * - `user` / `api_key`: a signed-in person / an API key (the actor says who);
 * - `shopify`: seen in Shopify (imported order, cancelled or fulfilled there);
 * - `carrier`: reported by the courier (Bosta tracking);
 * - `customer`: the customer's answer (confirmation reply);
 * - `automation`: a SATURN rule or playbook;
 * - `system`: SATURN itself (checks, duplicate merge, notes it writes).
 */
export const ORDER_EVENT_SOURCES = [
  "user",
  "api_key",
  "shopify",
  "carrier",
  "customer",
  "automation",
  "system",
] as const;
export type OrderEventSource = (typeof ORDER_EVENT_SOURCES)[number];

/** How a status change came about; every field is optional. */
export interface OrderEventContext {
  /** Defaults to the actor's type, or `system` without an actor. */
  source?: OrderEventSource;
  /**
   * When the change really happened, if not now (Shopify's or the courier's
   * own time). Clamped to [order placed, now].
   */
  at?: Date | null;
  /**
   * A step the order only passed through on the way to a later state (the
   * state machine walks every step; e.g. a courier reporting "picked up" for
   * an order that was only validated). Shown as such, never as an action.
   */
  implied?: boolean;
  /**
   * The status the caller based its decision on. If the order has another one
   * by the time it is written, nothing is written (a late update from Shopify
   * must not replace a newer state).
   */
  expectedFrom?: string;
  /** Hold this stock in the same transaction. If that fails, the order doesn't move. */
  hold?: OrderHold;
  /** Cancel only if no parcel, money or sending stands against it, looked at again in the same transaction. */
  onlyIfFree?: boolean;
  /** Why it is cancelled (`CANCEL_REASONS`); used only for `cancelled`. */
  cancelReason?: RecordedCancelReason;
  /** The call or message whose answer moved it, so a retry can finish what broke off after this step. */
  callId?: string;
  /** The authorized cancellation it carries out (approved access policy). */
  cancellationId?: string;
}

/** The source an event gets when the caller names none. Pure. */
export function eventSourceOf(
  actor: { type: "user" | "api_key"; id: string } | null | undefined,
  event: OrderEventContext | undefined,
): OrderEventSource {
  return event?.source ?? actor?.type ?? "system";
}

export interface OrderEventRecord {
  id: string;
  tenantId: string;
  orderId: string;
  eventType: string;
  fromStatus: string | null;
  toStatus: string | null;
  note: string | null;
  customerVisible: boolean;
  actorType: string | null;
  actorId: string | null;
  /** The person's display name when `actorType` is "user". */
  actorName?: string | null;
  source: OrderEventSource | null;
  /** A step only passed through (see OrderEventContext.implied). */
  implied: boolean;
  /** Written by an automation from the order's data: it can name the customer or their address. */
  automated?: boolean;
  /** Why it was cancelled, when someone said (`CANCEL_REASONS`). */
  cancelReason?: string;
  /** For a `call`: how it ended, and when the customer is called again. */
  callResult?: string;
  nextCallAt?: string;
  /** When it happened. */
  createdAt: Date;
  /** When SATURN wrote it (later than createdAt for Shopify / courier events). */
  recordedAt?: Date;
}

export interface OrderEventStore {
  list(
    tenantId: string,
    orderId: string,
    filter: { customerVisible?: boolean },
  ): Promise<OrderEventRecord[]>;
  addNote(
    tenantId: string,
    orderId: string,
    note: string,
    customerVisible: boolean,
    actor: { type: "user" | "api_key"; id: string } | null,
  ): Promise<OrderEventRecord>;
  /** A note an automation fills in from the order. `step` names the step that writes it: the same one twice is one note. */
  addAutomatedNote(tenantId: string, orderId: string, note: string, step: string): Promise<void>;
}
