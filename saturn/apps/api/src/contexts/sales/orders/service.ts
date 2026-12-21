import { resolveGovernorate } from "@saturn/domain";
import { priceFromCatalog, priceFromSource, type OrderPricing, type PricedOrderRequest, type PricedVariant } from "./pricing";
import {
  createOrderRequestSchema,
  type CreateOrderRequest,
} from "@saturn/contracts";
import { normalizePhone } from "@saturn/shared";

import {
  IdempotencyConflictError,
  IdempotencyKeyRequiredError,
  OrderNotFoundError,
  OrderValidationError,
  UnknownSkuError,
} from "./errors";
import { hashRequestBody } from "./idempotency-hash";
import { ORDER_COURIER_FILTERS, ORDER_FINANCIAL_STATUSES } from "./types";
import type {
  OrderEventRecord,
  OrderListItem,
  OrderServiceDeps,
  OrderSummary,
  OrderWindowFilter,
  OrderWithDetails,
} from "./types";

/** Normalizes a phone for filtering; an invalid phone matches nothing rather
 * than throwing, so a bad query param returns an empty list. */
function normalizePhoneOrNull(phone: string): string | null {
  try {
    return normalizePhone(phone);
  } catch {
    return null;
  }
}

export class OrderService {
  constructor(private readonly deps: OrderServiceDeps) {}

  /** Returns the order and whether this call actually created it (`true`)
   * or returned an existing one from a replayed Idempotency-Key (`false`).
   * `duplicate` is set only on a real creation that looked like a repeat of
   * a recent order — the order is still created either way; this never
   * blocks or merges anything on its own. */
  async createOrder(
    tenantId: string,
    idempotencyKey: string | undefined,
    rawBody: unknown,
    /** `catalog` (default, and always over HTTP) or `source` for orders sold elsewhere; see pricing.ts. */
    options: { pricing?: OrderPricing } = {},
  ): Promise<{
    result: OrderWithDetails;
    created: boolean;
    duplicate: {
      duplicateOfOrderId: string;
      exceptionId: string;
      matchType: "external_order_id" | "sku_set";
    } | null;
  }> {
    if (!idempotencyKey || idempotencyKey.trim() === "") {
      throw new IdempotencyKeyRequiredError();
    }

    const parsed = createOrderRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new OrderValidationError(
        parsed.error.issues
          .map(
            (issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`,
          )
          .join("; "),
      );
    }
    const request: CreateOrderRequest = parsed.data;
    const bodyHash = hashRequestBody(request);

    const existing = await this.deps.store.getByIdempotencyKey(
      tenantId,
      idempotencyKey,
    );
    if (existing) {
      if (existing.order.idempotencyBodyHash !== bodyHash) {
        throw new IdempotencyConflictError();
      }
      return { result: existing, created: false, duplicate: null };
    }

    // normalizePhone throws InvalidPhoneError for a malformed number; let
    // it propagate — it's a DomainError the app's error handler already
    // maps to a sensible status via its own statusCode-less path... but it
    // has no statusCode, so wrap it as a validation error instead.
    let normalizedPhone: string;
    try {
      normalizedPhone = normalizePhone(request.customer.phone);
    } catch {
      throw new OrderValidationError(
        `customer.phone is not a valid Egyptian mobile number: ${request.customer.phone}`,
      );
    }

    const resolvedVariants = new Map<string, { variantId: string }>();
    const catalogPrices = new Map<string, PricedVariant>();
    for (const line of request.lines) {
      if (resolvedVariants.has(line.sku)) {
        continue;
      }
      const variant = await this.deps.variants.getBySku(tenantId, line.sku);
      if (!variant) {
        throw new UnknownSkuError(line.sku);
      }
      resolvedVariants.set(line.sku, { variantId: variant.id });
      catalogPrices.set(line.sku, { priceMinor: variant.priceMinor, currency: variant.currency });
    }

    // Prices and currency: the catalog's for orders made here (the browser's
    // are never trusted), the channel's for orders sold elsewhere. One
    // currency per order either way.
    let priced: PricedOrderRequest;
    if ((options.pricing ?? "catalog") === "catalog") {
      priced = priceFromCatalog(request, catalogPrices, await this.deps.businessCurrency(tenantId));
    } else {
      priced = priceFromSource(request);
    }

    const governorateCode = resolveGovernorate(request.address.governorate);

    const created = await this.deps.store.createOrder(
      tenantId,
      { ...priced, customer: { ...priced.customer, phone: normalizedPhone } },
      idempotencyKey,
      bodyHash,
      resolvedVariants,
      governorateCode,
    );

    const duplicate = this.deps.duplicateDetection
      ? await this.deps.duplicateDetection.checkAndFlag(tenantId, created)
      : null;

    return { result: created, created: true, duplicate };
  }

  async getById(tenantId: string, id: string): Promise<OrderWithDetails> {
    const order = await this.deps.store.getById(tenantId, id);
    if (!order) {
      throw new OrderNotFoundError();
    }
    return order;
  }

  async list(
    tenantId: string,
    filter: {
      status?: string;
      phone?: string;
      orderNumber?: string;
      externalOrderId?: string;
      limit?: number;
      cursor?: { createdAt: string; id: string } | null;
    } & OrderWindowFilter,
  ): Promise<OrderListItem[]> {
    // 101: the largest page (100) plus the one look-ahead row the route asks
    // for to know whether another page exists. Capping at 100 hid the next
    // page whenever a caller asked for 100 at a time.
    const limit = Math.min(Math.max(filter.limit ?? 25, 1), 101);
    const orders = await this.deps.store.list(tenantId, {
      ...windowOf(filter),
      limit,
      cursor: filter.cursor ?? null,
      ...(filter.status !== undefined ? { status: filter.status } : {}),
      ...(filter.phone !== undefined
        ? { phone: normalizePhoneOrNull(filter.phone) }
        : {}),
      ...(filter.orderNumber !== undefined
        ? { orderNumber: filter.orderNumber }
        : {}),
      ...(filter.externalOrderId !== undefined
        ? { externalOrderId: filter.externalOrderId }
        : {}),
    });
    return orders;
  }

  /** Exact counts and money per status for a window (no rows sent). */
  async summary(tenantId: string, filter: OrderWindowFilter): Promise<OrderSummary> {
    return this.deps.store.summary(tenantId, windowOf(filter));
  }

  async listEvents(
    tenantId: string,
    orderId: string,
    filter: { customerVisible?: boolean } = {},
  ): Promise<OrderEventRecord[]> {
    const order = await this.deps.store.getById(tenantId, orderId);
    if (!order) {
      throw new OrderNotFoundError();
    }
    if (!this.deps.events) {
      return [];
    }
    return this.deps.events.list(tenantId, orderId, filter);
  }

  async addNote(
    tenantId: string,
    orderId: string,
    note: string,
    customerVisible: boolean,
    actor: { type: "user" | "api_key"; id: string } | null,
  ): Promise<OrderEventRecord> {
    const order = await this.deps.store.getById(tenantId, orderId);
    if (!order) {
      throw new OrderNotFoundError();
    }
    if (!this.deps.events) {
      throw new OrderValidationError("Order event store is not configured.");
    }
    return this.deps.events.addNote(
      tenantId,
      orderId,
      note,
      customerVisible,
      actor,
    );
  }
}

/** Keeps only the window filter's set fields, validated. */
function windowOf(filter: OrderWindowFilter): OrderWindowFilter {
  const out: OrderWindowFilter = {};
  if (filter.since !== undefined) {
    if (Number.isNaN(Date.parse(filter.since))) {
      throw new OrderValidationError("since must be an ISO 8601 date-time.");
    }
    out.since = new Date(filter.since).toISOString();
  }
  if (filter.statuses && filter.statuses.length > 0) out.statuses = filter.statuses.slice(0, 20);
  if (filter.channel) out.channel = filter.channel;
  if (filter.search && filter.search.trim()) out.search = filter.search.trim().slice(0, 100);
  if (filter.until !== undefined) {
    if (Number.isNaN(Date.parse(filter.until))) {
      throw new OrderValidationError("until must be an ISO 8601 date-time.");
    }
    out.until = new Date(filter.until).toISOString();
  }
  if (filter.governorate) out.governorate = filter.governorate.slice(0, 20);
  if (filter.paymentMethod) out.paymentMethod = filter.paymentMethod.slice(0, 30);
  for (const key of ["minTotalMinor", "maxTotalMinor"] as const) {
    const value = filter[key];
    if (value === undefined) continue;
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new OrderValidationError(`${key} must be a whole number of minor units, 0 or more.`);
    }
    out[key] = value;
  }
  if (filter.product && filter.product.trim()) out.product = filter.product.trim().slice(0, 100);
  if (filter.financialStatuses && filter.financialStatuses.length > 0) {
    const known = new Set<string>(ORDER_FINANCIAL_STATUSES);
    for (const status of filter.financialStatuses) {
      if (!known.has(status)) {
        throw new OrderValidationError(`financial must be one of: ${ORDER_FINANCIAL_STATUSES.join(", ")}.`);
      }
    }
    out.financialStatuses = [...new Set(filter.financialStatuses)];
  }
  if (filter.courier !== undefined) {
    if (!(ORDER_COURIER_FILTERS as readonly string[]).includes(filter.courier)) {
      throw new OrderValidationError(`courier must be one of: ${ORDER_COURIER_FILTERS.join(", ")}.`);
    }
    out.courier = filter.courier;
  }
  if (filter.hasNote !== undefined) out.hasNote = filter.hasNote;
  return out;
}
