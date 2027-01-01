import type { Cancellation } from "./cancellations";
import type { CancelReason } from "../call-queue";
import { apiFetch } from "./client";
import { fetchAllPages } from "./pages";

/**
 * Wire shapes for `/v1/orders*` and `/v1/exceptions*`, matching
 * `apps/api/src/orders/{types,routes,exception-routes}.ts`. Dates arrive as
 * ISO strings.
 *
 * Deviations from UI_PLAN §8, taken from the real API source:
 * - Exceptions live at `/v1/exceptions` (not `/v1/order-exceptions`).
 * - No `GET /v1/orders` list endpoint exists server-side yet; `listOrders`
 *   is typed per the wrapped `{ orders: [...] }` convention used by every
 *   other list endpoint and will 404 until the API adds the route.
 */

/** Matches `OrderRecord` in apps/api/src/orders/types.ts. */
export interface Order {
  id: string;
  tenantId: string;
  orderNumber: string;
  customerId: string;
  addressId: string | null;
  /** One of the 12 order states (pending → delivered, cancelled, returned). */
  status: string;
  currency: string;
  channel: string;
  externalOrderId: string | null;
  /** The order's number in Shopify ("#1234"), for orders imported from it. */
  sourceOrderName?: string | null;
  idempotencyKey: string | null;
  idempotencyBodyHash: string | null;
  createdAt: string;
  updatedAt: string;
  /** Stored money (Shopify's figures for imported orders), minor units. */
  amounts?: {
    subtotalMinor: number;
    discountMinor: number;
    shippingMinor: number;
    taxMinor: number;
    totalMinor: number;
  };
}

export interface OrderLine {
  id: string;
  tenantId: string;
  orderId: string;
  variantId: string;
  sku: string;
  quantity: number;
  /** Integer minor units (piastres). */
  unitPriceMinor: number;
  currency: string;
  /** What the item is; absent for someone who may not see products. */
  product?: { id: string; nameAr: string; nameEn: string; options: string | null; imageUrl: string | null; unknown: boolean };
}

export interface Payment {
  id: string;
  tenantId: string;
  orderId: string;
  /** "cod" | "prepaid" (server-side allowlist). */
  method: string;
  /** COD: what the courier collects, without the deposit. Prepaid: the order's total. */
  amountMinor: number;
  /** COD: paid before delivery (a deposit). Absent from an older server. */
  prepaidMinor?: number;
  /** COD: cash the courier's statements report. Not proof it reached the business. */
  collectedMinor: number;
  /** When it was recorded as collected in full; null otherwise. */
  collectedAt: string | null;
  currency: string;
  status: string;
  createdAt: string;
  updatedAt: string;
}

export interface Customer {
  id: string;
  tenantId: string;
  phone: string;
  fullName: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Address {
  id: string;
  tenantId: string;
  customerId: string;
  line1: string;
  line2: string | null;
  city: string | null;
  governorateCode: string | null;
  rawGovernorate: string | null;
  createdAt: string;
}

/** `GET /v1/orders/:id` → 200. Matches `OrderWithDetails`. */
export interface OrderDetail {
  order: Order;
  lines: OrderLine[];
  payment: Payment;
  customer: Customer;
  address: Address | null;
  /** What this person may do to the order now, and why not. The server's answer; screens don't work it out again. */
  actions?: OrderAction[];
}

export interface OrderAction {
  /** `move` goes to the status in `to`. */
  action: "validate" | "move" | "cancel" | "edit_items" | "edit_address" | "start_return";
  to?: string;
  allowed: boolean;
  reason?: "permission" | "status" | "cancel_waiting" | "shipment_required";
}

export const mayDo = (detail: Pick<OrderDetail, "actions">, action: OrderAction["action"]): boolean =>
  (detail.actions ?? []).some((a) => a.action === action && a.allowed);

/** `GET /v1/orders/:id/related`. A part this person may not see is null. */
export interface OrderRelated {
  problems: Array<{ id: string; reasonCode: string; since: string; dueAt: string | null; waitingFor: string | null; ownerName: string | null }>;
  returns: Array<{ id: string; status: string; reasonCode: string; kind: string; createdAt: string; units: number; sellable: number; notSellable: number }>;
  refunds: Array<{ id: string; status: string; amountMinor: number; currency: string; createdAt: string }> | null;
  call: { status: string; attempts: number; lastResult: string | null; assignedName: string | null; nextAt: string | null; messages: number; lastMessageAt: string | null; messageStatus: string | null } | null;
  tickets: Array<{ id: string; subject: string | null; type: string; status: string; priority: string; createdAt: string }> | null;
  otherOrders: { total: number; latest: Array<{ id: string; orderNumber: string; status: string; totalMinor: number; currency: string; createdAt: string }> } | null;
}

/** `GET /v1/orders/:id/sync`: null for an order that is not from a store. */
export interface OrderSync {
  shop: string | null;
  storeOrderName: string | null;
  storeOrderId: string;
  storeStatus: string | null;
  storePayment: string | null;
  readAt: string | null;
  statusError: string | null;
  /** Items the catalog doesn't have, and what a person said they are. */
  items: Array<{ sku: string; item: string; title: string; size: string | null; matchedTo: string | null }>;
  edits: Array<{ id: string; what: "order" | "order_address" | "order_lines"; status: "pending" | "failed"; attempts: number; error: string | null; changedInStore: boolean; since: string; nextAt: string | null }>;
}

const orderPath = (id: string) => `/v1/orders/${encodeURIComponent(id)}`;
export const getOrderRelated = (id: string) => apiFetch<OrderRelated>(`${orderPath(id)}/related`);
export const getOrderSync = (id: string) => apiFetch<{ sync: OrderSync | null }>(`${orderPath(id)}/sync`);
export const decideOrderEdit = (id: string, editId: string, decision: "send" | "drop") =>
  apiFetch(`${orderPath(id)}/sync/edits/${encodeURIComponent(editId)}`, { method: "POST", body: { decision } });
export const addOrderNote = (id: string, note: string) => apiFetch(`${orderPath(id)}/events`, { method: "POST", body: { note } });
/** The warehouses an order can be checked against (names only; no warehouse rights needed). */
export const listCheckLocations = () => apiFetch<{ locations: Array<{ id: string; name: string; code: string | null }> }>("/v1/orders/check-locations");
/** Says which product an unknown store item is. Orders still waiting for their check get it now. */
export const matchStoreItem = (orderId: string, what: { sku: string; item: string }, variantId: string) =>
  apiFetch<{ sku: string; orders: Array<{ id: string; orderNumber: string }> }>("/v1/integrations/shopify/product-matches", { method: "POST", body: { ...what, orderId, variantId } });

/** Who or what caused a timeline event (apps/api/src/contexts/sales/orders/types.ts). */
export type OrderEventSource =
  | "user"
  | "api_key"
  | "shopify"
  | "carrier"
  | "customer"
  | "automation"
  | "system";

export interface OrderEvent {
  id: string;
  eventType: string;
  fromStatus: string | null;
  toStatus: string | null;
  note: string | null;
  actorType: string | null;
  /** The person's name when a signed-in person did it. */
  actorName?: string | null;
  source?: OrderEventSource | null;
  /** A step only passed through on the way to a later one (not an action). */
  implied?: boolean;
  /** Why it was cancelled; how a call ended and when the next one is. */
  cancelReason?: string;
  callResult?: string;
  nextCallAt?: string;
  /** When it happened. */
  createdAt: string;
  /** When SATURN recorded it (later for Shopify and courier events). */
  recordedAt?: string;
}

/** Matches `DuplicateChecker` return shape in apps/api/src/orders/types.ts. */
export interface DuplicateMatch {
  duplicateOfOrderId: string;
  exceptionId: string;
  matchType: "external_order_id" | "sku_set";
}

/** Matches `ValidationResult` in apps/api/src/orders/validation-service.ts. */
export interface OrderValidationResult {
  status: "validated" | "on_hold";
  reasonCode:
    | "ADDRESS_INCOMPLETE"
    | "INVALID_PHONE"
    | "PRODUCT_NOT_FOUND"
    | "PRODUCT_NOT_ACTIVE"
    | "INSUFFICIENT_STOCK"
    | "PAYMENT_METHOD_NOT_ALLOWED"
    | null;
  exceptionId: string | null;
}

export const WAITING_FOR = ["staff", "customer", "courier", "warehouse", "supplier"] as const;
export type WaitingFor = (typeof WAITING_FOR)[number];

/** Matches `ExceptionRecord` in apps/api/src/orders/types.ts. */
export interface OrderException {
  id: string;
  tenantId: string;
  orderId: string;
  reasonCode: string;
  /** "open" until resolved (server sets "resolved"). */
  status: string;
  metadata: Record<string, unknown> | null;
  ownerId: string | null;
  dueAt: string;
  resolution: string | null;
  overdueNotifiedAt: string | null;
  waitingFor?: WaitingFor | null;
  waitingSince?: string | null;
  ownerName?: string | null;
  createdAt: string;
  /** The order's number ("#1148"), sent by the list endpoint; absent on older servers. */
  orderNumber?: string | null;
}

/** A line of a new order. The server prices it from the catalog; a price or
 * currency, if sent, must equal the catalog's (otherwise 422). */
export interface OrderLineInput {
  sku: string;
  quantity: number;
  unitPriceMinor?: number;
  currency?: string;
}

export interface CreateOrderRequest {
  customer: { phone: string; fullName?: string };
  address: {
    line1: string;
    line2?: string;
    city?: string;
    governorate: string;
  };
  lines: OrderLineInput[];
  payment: { method: "cod" | "prepaid" };
  channel?: string;
  externalOrderId?: string;
}

/** A row of `GET /v1/orders`: the order plus what the list displays. */
export interface OrderListItem extends Order {
  customerName: string | null;
  customerPhone: string;
  governorate: string | null;
  totalMinor: number;
  itemsCount: number;
  paymentMethod: string | null;
  tags?: { id: string; name: string; tone: string }[];
}

/** `GET /v1/orders`: filter by status, order number or the customer's phone. */
export async function listOrders(params: {
  status?: string | undefined;
  phone?: string | undefined;
  cursor?: string | undefined;
}): Promise<{ orders: OrderListItem[]; nextCursor: string | null }> {
  const fetchPage = (page: { limit: number; cursor?: string | undefined }) =>
    apiFetch<{ orders: OrderListItem[]; nextCursor: string | null }>(
      "/v1/orders",
      {
        searchParams: { status: params.status, phone: params.phone, ...page },
      },
    );
  if (params.cursor !== undefined) {
    return fetchPage({ limit: 100, cursor: params.cursor });
  }
  return { orders: await fetchAllPages("orders", fetchPage), nextCursor: null };
}

/** A date window and filters for the orders list and its summary. */
export interface OrderWindow {
  /** Orders placed at or after this instant (ISO); omitted = all time. */
  since?: string | undefined;
  statuses?: readonly string[] | undefined;
  channel?: string | undefined;
  /** Order number, Shopify order name, phone or customer name. */
  q?: string | undefined;
  /** Orders placed before this instant (ISO). */
  until?: string | undefined;
  /** Governorate code of the delivery address. */
  governorate?: string | undefined;
  /** Payment method: "cod" or "prepaid". */
  payment?: string | undefined;
  /** Order total range, minor units. */
  minTotalMinor?: number | undefined;
  maxTotalMinor?: number | undefined;
  /** SKU or product name. */
  product?: string | undefined;
  /** Shopify payment status: paid, pending, partially_refunded, refunded, voided… */
  financial?: string | undefined;
  /** "bosta" | "other" | "none" */
  courier?: string | undefined;
  /** "yes": has a team note; "no": has none. */
  notes?: string | undefined;
  /** Tag id. */
  tag?: string | undefined;
}

/** The orders list's filters as the API names them. */
export function windowParams(w: OrderWindow): Record<string, string | undefined> {
  return {
    since: w.since,
    statuses: w.statuses && w.statuses.length > 0 ? w.statuses.join(",") : undefined,
    channel: w.channel || undefined,
    q: w.q?.trim() || undefined,
    until: w.until,
    governorate: w.governorate || undefined,
    payment: w.payment || undefined,
    minTotal: w.minTotalMinor !== undefined ? String(w.minTotalMinor) : undefined,
    maxTotal: w.maxTotalMinor !== undefined ? String(w.maxTotalMinor) : undefined,
    product: w.product?.trim() || undefined,
    financial: w.financial || undefined,
    courier: w.courier || undefined,
    notes: w.notes || undefined,
    tag: w.tag || undefined,
  };
}

/** One page of `GET /v1/orders` for a window, newest first. */
export function listOrdersPage(
  window: OrderWindow,
  page: { cursor?: string | undefined; limit?: number },
): Promise<{ orders: OrderListItem[]; nextCursor: string | null }> {
  return apiFetch<{ orders: OrderListItem[]; nextCursor: string | null }>("/v1/orders", {
    searchParams: { ...windowParams(window), limit: page.limit ?? 50, cursor: page.cursor },
  });
}

export interface OrderSummary {
  currency: string;
  statuses: Array<{
    status: string;
    count: number;
    totalMinor: number;
    codCount: number;
    codMinor: number;
    staleCount: number;
  }>;
}

/** `GET /v1/orders/summary`: exact counts and money per status for a window. */
export function getOrdersSummary(window: Omit<OrderWindow, "statuses">): Promise<OrderSummary> {
  return apiFetch<OrderSummary>("/v1/orders/summary", { searchParams: windowParams(window) });
}

/** `GET /v1/orders/:id` → 200. */
export function getOrder(id: string): Promise<OrderDetail> {
  return apiFetch<OrderDetail>(`/v1/orders/${encodeURIComponent(id)}`);
}

/** `POST /v1/orders` → 201 (200 when replaying an idempotency key). */
export function createOrder(
  body: CreateOrderRequest,
  idempotencyKey: string,
): Promise<OrderDetail & { duplicate: DuplicateMatch | null }> {
  return apiFetch<OrderDetail & { duplicate: DuplicateMatch | null }>(
    "/v1/orders",
    {
      method: "POST",
      body,
      extraHeaders: { "idempotency-key": idempotencyKey },
    },
  );
}

/** `GET /v1/orders/:id/events` → 200: the order's history, oldest first. */
export function listOrderEvents(id: string): Promise<{ events: OrderEvent[] }> {
  return apiFetch<{ events: OrderEvent[] }>(
    `/v1/orders/${encodeURIComponent(id)}/events`,
  );
}

/** `POST /v1/orders/:id/transition` → 200. Cancelling releases reserved stock; shipping deducts it. */
export function transitionOrder(
  id: string,
  body: { to: string; note?: string | undefined; cancelReason?: CancelReason | undefined; /** The status on screen: an order that moved since is not moved again. */ expectedFrom?: string },
): Promise<{ to: string; cancellation?: Cancellation }> {
  return apiFetch<{ to: string; cancellation?: Cancellation }>(
    `/v1/orders/${encodeURIComponent(id)}/transition`,
    { method: "POST", body },
  );
}

/** `POST /v1/orders/:id/validate` → 200. */
export function validateOrder(
  id: string,
  locationId: string,
): Promise<OrderValidationResult> {
  return apiFetch<OrderValidationResult>(
    `/v1/orders/${encodeURIComponent(id)}/validate`,
    { method: "POST", body: { locationId } },
  );
}

/** `GET /v1/exceptions?status&orderId` → 200. */
/** Open and overdue exception counts, without downloading the list. */
export function countOpenExceptions(): Promise<{ open: number; overdue: number }> {
  return apiFetch<{ open: number; overdue: number }>("/v1/exceptions/count");
}

export async function listExceptions(params: {
  status?: string;
  orderId?: string;
  waitingFor?: string;
}): Promise<{ exceptions: OrderException[] }> {
  const exceptions = await fetchAllPages("exceptions", (page) =>
    apiFetch<{ exceptions: OrderException[]; nextCursor: string | null }>(
      "/v1/exceptions",
      {
        searchParams: {
          status: params.status,
          orderId: params.orderId,
          waitingFor: params.waitingFor,
          ...page,
        },
      },
    ),
  );
  return { exceptions };
}

/** `GET /v1/exceptions/:id` → 200. */
export function getException(id: string): Promise<OrderException> {
  return apiFetch<OrderException>(`/v1/exceptions/${encodeURIComponent(id)}`);
}

/** `POST /v1/exceptions/:id/assign` → 200. */
export function assignException(
  id: string,
  ownerId: string,
): Promise<OrderException> {
  return apiFetch<OrderException>(
    `/v1/exceptions/${encodeURIComponent(id)}/assign`,
    { method: "POST", body: { ownerId } },
  );
}

export const setExceptionWaiting = (id: string, waitingFor: WaitingFor | null) =>
  apiFetch<OrderException>(`/v1/exceptions/${encodeURIComponent(id)}/waiting`, { method: "POST", body: { waitingFor } });

/** What a person found out about a parcel; must match the server's list. */
export const PARCEL_OUTCOMES = [
  "delivered", "returned", "cancelled", "in_transit", "not_found", "other_courier", "cod_unknown", "lost", "other",
  "not_this_order",
] as const;
export type ParcelOutcome = (typeof PARCEL_OUTCOMES)[number];

/** `POST /v1/exceptions/:id/resolve` → 200 (fails if not open). */
export function resolveException(
  id: string,
  resolution: string,
  /** Needed for problems about where a parcel is; recorded only. */
  outcome?: ParcelOutcome,
): Promise<OrderException> {
  return apiFetch<OrderException>(
    `/v1/exceptions/${encodeURIComponent(id)}/resolve`,
    { method: "POST", body: { resolution, ...(outcome ? { outcome } : {}) } },
  );
}

/** `POST /v1/order-exceptions/:id/duplicate-review` → 200. */
export function reviewDuplicate(
  id: string,
  action: "accept" | "merge",
): Promise<{ action: string }> {
  return apiFetch<{ action: string }>(
    `/v1/order-exceptions/${encodeURIComponent(id)}/duplicate-review`,
    { method: "POST", body: { action } },
  );
}

/** `PUT /v1/orders/:id/address` → the order. A Shopify order is changed in Shopify too. */
export function updateOrderAddress(
  id: string,
  body: {
    line1: string; line2?: string | null; city?: string | null; governorate: string;
    /** What was on screen: the server refuses when somebody changed it since. */
    seen?: { line1: string; line2: string | null; city: string | null; governorate: string | null };
  },
): Promise<OrderDetail> {
  return apiFetch<OrderDetail>(`/v1/orders/${encodeURIComponent(id)}/address`, { method: "PUT", body });
}

/** `PUT /v1/orders/:id/lines` → the order. A Shopify order is edited in Shopify too. */
export function updateOrderLines(
  id: string,
  body: { lines: Array<{ sku: string; quantity: number }>; seen?: Array<{ sku: string; quantity: number }> },
): Promise<OrderDetail> {
  return apiFetch<OrderDetail>(`/v1/orders/${encodeURIComponent(id)}/lines`, { method: "PUT", body });
}

/** Queues the cancellation of an order cancelled here for the store. */
export const sendShopifyCancellation = (orderId: string) => apiFetch(`/v1/orders/${encodeURIComponent(orderId)}/shopify-cancel`, { method: "POST", body: {} });
