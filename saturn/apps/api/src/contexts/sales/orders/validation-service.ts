import { canTransition, type OrderState } from "@saturn/domain";
import { normalizePhone } from "@saturn/shared";

import { ItemsChangedError } from "../../inventory/stock/hold-order";
import { InsufficientStockError } from "../../inventory/stock/reservation-errors";
import type { ReservationService } from "../../inventory/stock/reservation-service";
import { InvalidOrderTransitionError, OrderError, OrderNotFoundError } from "./errors";
import { defaultDueAt } from "./exception-sla";
import type {
  ExceptionStore,
  OrderStore,
  OrderWithDetails,
  ProductStatusLookup,
  VariantLookup,
} from "./types";

export const VALIDATION_RESERVATION_TTL_SECONDS = 15 * 60;

export type ValidationReasonCode =
  | "ADDRESS_INCOMPLETE"
  | "INVALID_PHONE"
  | "PRODUCT_NOT_FOUND"
  | "PRODUCT_NOT_ACTIVE"
  | "INSUFFICIENT_STOCK"
  | "PAYMENT_METHOD_NOT_ALLOWED";

export interface ValidationResult {
  status: "validated" | "on_hold";
  reasonCode: ValidationReasonCode | null;
  exceptionId: string | null;
}

const ALLOWED_PAYMENT_METHODS = new Set(["cod", "prepaid"]);

/** Every reason this service can hold an order for: a later successful
 * validation closes any of these still open on the order. */
export const VALIDATION_REASON_CODES: readonly ValidationReasonCode[] = [
  "ADDRESS_INCOMPLETE",
  "INVALID_PHONE",
  "PRODUCT_NOT_FOUND",
  "PRODUCT_NOT_ACTIVE",
  "INSUFFICIENT_STOCK",
  "PAYMENT_METHOD_NOT_ALLOWED",
];

export interface OrderValidationDeps {
  store: OrderStore;
  exceptions: ExceptionStore;
  variants: VariantLookup;
  products: ProductStatusLookup;
  reservations: ReservationService;
  clock: { now(): Date };
  /** See OrderLifecycleService: an order whose cancellation waits is not taken on. */
  cancelGate?: (tenantId: string, orderId: string) => Promise<{ waiting: boolean }>;
  /** Runs after an order is validated (e.g. opens its COD confirmation task). */
  onValidated?: (tenantId: string, order: OrderWithDetails) => Promise<void>;
}

type Actor = { type: "user" | "api_key"; id: string } | null;

/**
 * Checks an order (address, phone, products, payment method, stock) and stops
 * at the first thing wrong, one `reasonCode` a run. A good order holds its
 * stock and becomes `validated`; any other waits `on_hold` with one open
 * problem that says why. Checking an order that is already on hold again just
 * says what is wrong now.
 *
 * One check at a time per order. The order's state and items are compared
 * again when it is written, in the transaction that also holds the stock: if
 * it moved meanwhile (cancelled, say), that stays and nothing is held.
 */
export class OrderValidationService {
  constructor(private readonly deps: OrderValidationDeps) {}

  async validate(tenantId: string, orderId: string, locationId: string, actor: Actor): Promise<ValidationResult> {
    return this.deps.reservations.forOrder(tenantId, orderId, () => this.check(tenantId, orderId, locationId, actor));
  }

  private async check(tenantId: string, orderId: string, locationId: string, actor: Actor, tries = 3): Promise<ValidationResult> {
    const order = await this.deps.store.getById(tenantId, orderId);
    if (!order) throw new OrderNotFoundError();
    const from = order.order.status as OrderState;
    if (!canTransition(from, "validated")) throw new InvalidOrderTransitionError(from, "validated");
    if (actor !== null && (await this.deps.cancelGate?.(tenantId, orderId))?.waiting) {
      throw new OrderError("cancel-waiting", "A cancellation of this order is waiting. Settle it first.", 409);
    }

    const reasonCode = await this.firstProblem(tenantId, order);
    if (reasonCode) return this.hold(tenantId, orderId, from, reasonCode, actor);

    // The stock is held and the order moves in one transaction: both or neither.
    let moved: boolean;
    try {
      moved = await this.deps.store.updateStatus(tenantId, orderId, "validated", actor, undefined,
        { expectedFrom: from, hold: { locationId, lines: order.lines, ttlSeconds: VALIDATION_RESERVATION_TTL_SECONDS } });
    } catch (error) {
      // Somebody changed the items since they were read: what was checked is not what would be sold.
      // Or the database had to stop one of two that waited for each other: nothing was saved, so do it again.
      if ((error instanceof ItemsChangedError || (error as { code?: string }).code === "40P01") && tries > 1) return this.check(tenantId, orderId, locationId, actor, tries - 1);
      if (!(error instanceof InsufficientStockError)) throw error;
      return this.hold(tenantId, orderId, from, "INSUFFICIENT_STOCK", actor);
    }
    if (!moved) throw new InvalidOrderTransitionError(from, "validated");
    // A held order that now passes: its earlier problems are fixed, so they
    // must not stay open in the queue and on the dashboard.
    await this.deps.exceptions.resolveOpenForOrder(tenantId, orderId, VALIDATION_REASON_CODES, "auto: order validated");
    await this.deps.onValidated?.(tenantId, order);
    return { status: "validated", reasonCode: null, exceptionId: null };
  }

  private async hold(tenantId: string, orderId: string, from: OrderState, reasonCode: ValidationReasonCode, actor: Actor): Promise<ValidationResult> {
    if (from !== "on_hold" && !(await this.deps.store.updateStatus(tenantId, orderId, "on_hold", actor, `Held: ${reasonCode}`, { expectedFrom: from }))) {
      throw new InvalidOrderTransitionError(from, "on_hold");
    }
    await this.deps.exceptions.resolveOpenForOrder(
      tenantId, orderId, VALIDATION_REASON_CODES.filter((c) => c !== reasonCode), "auto: fixed; the next check found something else");
    const open = (await this.deps.exceptions.list(tenantId, { orderId, status: "open" })).find((e) => e.reasonCode === reasonCode);
    const exception = open ?? (await this.deps.exceptions.createWhileOnHold(tenantId, orderId, reasonCode, defaultDueAt(this.deps.clock.now())));
    // Cancelled or passed meanwhile: that newer state stays, without a problem of ours on it.
    if (!exception) throw new InvalidOrderTransitionError("on_hold", "validated");
    return { status: "on_hold", reasonCode, exceptionId: exception.id };
  }

  /** What is wrong with the order itself, before any stock is held. */
  private async firstProblem(tenantId: string, order: OrderWithDetails): Promise<ValidationReasonCode | null> {
    // A resolvable governorate is required.
    if (!order.address || !order.address.governorateCode) return "ADDRESS_INCOMPLETE";
    try {
      normalizePhone(order.customer.phone);
    } catch {
      return "INVALID_PHONE";
    }
    // Every line's product must still exist and be on sale. Looked up by the
    // product itself: its SKU may have been renamed since the order was placed.
    for (const line of order.lines) {
      const variant = await this.deps.variants.getById(tenantId, line.variantId);
      if (!variant) return "PRODUCT_NOT_FOUND";
      const product = await this.deps.products.getById(tenantId, variant.productId);
      if (!product || product.status !== "active") return "PRODUCT_NOT_ACTIVE";
    }
    return ALLOWED_PAYMENT_METHODS.has(order.payment.method) ? null : "PAYMENT_METHOD_NOT_ALLOWED";
  }
}
