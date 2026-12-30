import { canTransition, ORDER_STATES, type OrderState } from "@saturn/domain";

import { OrderError, OrderNotFoundError, OrderValidationError } from "./errors";
import type { OrderEventContext, OrderStore } from "./types";

export class InvalidOrderTransitionError extends OrderError {
  constructor(from: string, to: string) {
    super(
      "invalid-transition",
      `An order cannot move from ${from} to ${to}.`,
      409,
    );
  }
}

/** The label step needs a real shipment (a linked Bosta delivery or a carrier booking). */
export class ShipmentRequiredError extends OrderError {
  constructor() {
    super(
      "shipment-required",
      "Create the shipment with the courier and link its tracking number first.",
      409,
    );
  }
}

type Actor = { type: "user" | "api_key"; id: string } | null;

/** Whether an order has at least one shipment record. */
export interface OrderShipmentLookup {
  hasShipment(tenantId: string, orderId: string): Promise<boolean>;
}

/** Releases the stock an order holds; implemented by the reservation service. */
export interface OrderStockReleaser {
  releaseForOrder(
    tenantId: string,
    orderId: string,
    actor: Actor,
  ): Promise<number>;
  fulfillForOrder(
    tenantId: string,
    orderId: string,
    actor: Actor,
  ): Promise<number>;
}

/**
 * Moves an order through the state machine. Validation has its own path
 * (it reserves stock); everything else goes through here. Cancelling gives the
 * order's reserved stock back.
 */
export class OrderLifecycleService {
  constructor(
    private readonly deps: {
      store: OrderStore;
      stock: OrderStockReleaser;
      /** When set, `label_created` requires an existing shipment. */
      shipments?: OrderShipmentLookup;
      /** See `cancelGate`: under the approved policy an order is cancelled only through CancellationService. */
      cancelGate?: (tenantId: string, orderId: string) => Promise<{ asked: boolean; waiting: boolean }>;
    },
  ) {}

  async transition(
    tenantId: string,
    orderId: string,
    to: unknown,
    actor: Actor,
    note?: string,
    /** Who or what caused it when no person did, its real time, implied steps. */
    event?: OrderEventContext,
  ): Promise<{
    from: string;
    to: OrderState;
    releasedReservations: number;
    shippedReservations: number;
  }> {
    if (
      typeof to !== "string" ||
      !(ORDER_STATES as readonly string[]).includes(to)
    ) {
      throw new OrderValidationError(
        `to must be one of: ${ORDER_STATES.join(", ")}.`,
      );
    }
    if (to === "validated") {
      throw new OrderValidationError(
        "Use the validate action, which checks stock and reserves it.",
      );
    }
    const order = await this.deps.store.getById(tenantId, orderId);
    if (!order) throw new OrderNotFoundError();
    const from = order.order.status as OrderState;
    // The caller decided from an older state: someone was faster.
    if (event?.expectedFrom !== undefined && event.expectedFrom !== from) throw new InvalidOrderTransitionError(from, to);
    if (!canTransition(from, to as OrderState)) {
      throw new InvalidOrderTransitionError(from, to);
    }
    if (this.deps.cancelGate && !event?.cancellationId) {
      const gate = await this.deps.cancelGate(tenantId, orderId);
      if (to === "cancelled" && gate.asked) throw new OrderError("cancel-needs-request", "This cancellation has to be asked for first.", 409);
      // A person doesn't send out what the customer refused. The courier's and Shopify's own news still counts.
      if (to !== "cancelled" && to !== "on_hold" && gate.waiting && actor !== null && !event?.source) {
        throw new OrderError("cancel-waiting", "A cancellation of this order is waiting. Settle it first.", 409);
      }
    }
    // "Label created" must mean a label exists: the courier booking (or the
    // linked Bosta delivery) creates the shipment first, then moves the order.
    if (
      to === "label_created" &&
      this.deps.shipments &&
      !(await this.deps.shipments.hasShipment(tenantId, orderId))
    ) {
      throw new ShipmentRequiredError();
    }

    const moved = await this.deps.store.updateStatus(tenantId, orderId, to, actor, note, { ...event, expectedFrom: from });
    // Another request changed the order in between: its stock was handled there.
    if (!moved) throw new InvalidOrderTransitionError(from, to);
    const releasedReservations =
      to === "cancelled"
        ? await this.deps.stock.releaseForOrder(tenantId, orderId, actor)
        : 0;
    const shippedReservations =
      to === "shipped"
        ? await this.deps.stock.fulfillForOrder(tenantId, orderId, actor)
        : 0;
    return {
      from,
      to: to as OrderState,
      releasedReservations,
      shippedReservations,
    };
  }
}
