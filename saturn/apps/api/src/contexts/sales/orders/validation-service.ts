import { transition, type OrderState } from "@saturn/domain";
import { normalizePhone } from "@saturn/shared";

import { InsufficientStockError } from "../../inventory/stock/reservation-errors";
import type { ReservationService } from "../../inventory/stock/reservation-service";
import { OrderNotFoundError } from "./errors";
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
  /** Runs after an order is validated (e.g. opens its COD confirmation task). */
  onValidated?: (tenantId: string, order: OrderWithDetails) => Promise<void>;
}

/**
 * Runs the checks from the AC in order (address, phone, product existence,
 * stock, payment method) and stops at the first failure — a single
 * `reasonCode` per run, as the AC asks for. Success moves the order to
 * `validated`; any failure moves it to `on_hold` with an exception row
 * recording why.
 */
export class OrderValidationService {
  constructor(private readonly deps: OrderValidationDeps) {}

  async validate(
    tenantId: string,
    orderId: string,
    locationId: string,
    actor: { type: "user" | "api_key"; id: string } | null,
  ): Promise<ValidationResult> {
    const order = await this.deps.store.getById(tenantId, orderId);
    if (!order) {
      throw new OrderNotFoundError();
    }

    // Checked before any stock is held: an order already past this step must
    // not end up with a reservation nobody releases.
    const currentState = order.order.status as OrderState;
    transition(currentState, "validated");

    const reasonCode = await this.runChecks(tenantId, order, locationId, actor);

    if (!reasonCode) {
      await this.deps.store.updateStatus(tenantId, orderId, "validated", actor);
      // A held order that now passes: its earlier validation problems are
      // fixed, so they must not stay open in the queue and on the dashboard.
      await this.deps.exceptions.resolveOpenForOrder(
        tenantId,
        orderId,
        VALIDATION_REASON_CODES,
        "auto: order validated",
      );
      await this.deps.onValidated?.(tenantId, order);
      return { status: "validated", reasonCode: null, exceptionId: null };
    }

    transition(currentState, "on_hold");
    await this.deps.store.updateStatus(tenantId, orderId, "on_hold", actor, `Held: ${reasonCode}`);
    const exception = await this.deps.exceptions.create(
      tenantId,
      orderId,
      reasonCode,
      defaultDueAt(this.deps.clock.now()),
    );
    return { status: "on_hold", reasonCode, exceptionId: exception.id };
  }

  private async runChecks(
    tenantId: string,
    order: OrderWithDetails,
    locationId: string,
    actor: { type: "user" | "api_key"; id: string } | null,
  ): Promise<ValidationReasonCode | null> {
    // 1. Address completeness: a resolvable governorate is required.
    if (!order.address || !order.address.governorateCode) {
      return "ADDRESS_INCOMPLETE";
    }

    // 2. Phone validity (defensive re-check; createOrder already normalizes).
    try {
      normalizePhone(order.customer.phone);
    } catch {
      return "INVALID_PHONE";
    }

    // 3. Every line's product must still exist, and be on sale (draft and
    // archived products can't be ordered).
    for (const line of order.lines) {
      const variant = await this.deps.variants.getBySku(tenantId, line.sku);
      if (!variant) {
        return "PRODUCT_NOT_FOUND";
      }
      const product = await this.deps.products.getById(tenantId, variant.productId);
      if (!product || product.status !== "active") {
        return "PRODUCT_NOT_ACTIVE";
      }
    }

    // 4. Payment method must be one this tenant accepts (before stock is held).
    if (!ALLOWED_PAYMENT_METHODS.has(order.payment.method)) {
      return "PAYMENT_METHOD_NOT_ALLOWED";
    }

    // 5. Stock must be available — allocate a real reservation per line, so
    // a validated order actually holds its stock. Roll back any
    // reservations made in this same run if a later line can't be filled.
    const madeReservationIds: string[] = [];
    for (const line of order.lines) {
      try {
        const reservation = await this.deps.reservations.reserve(
          {
            variantId: line.variantId,
            locationId,
            quantity: line.quantity,
            ttlSeconds: VALIDATION_RESERVATION_TTL_SECONDS,
            orderId: order.order.id,
          },
          tenantId,
          actor,
        );
        madeReservationIds.push(reservation.id);
      } catch (error) {
        if (error instanceof InsufficientStockError) {
          for (const id of madeReservationIds) {
            await this.deps.reservations.release(tenantId, id, actor);
          }
          return "INSUFFICIENT_STOCK";
        }
        throw error;
      }
    }

    return null;
  }
}
