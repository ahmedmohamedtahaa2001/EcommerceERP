import { randomUUID } from "node:crypto";

import {
  InsufficientStockError,
  ReservationAlreadyClosedError,
  ReservationNotFoundError,
  ReservationValidationError,
} from "./reservation-errors";
import type {
  CreateReservationRequest,
  ReservationServiceDeps,
  StockReservationRecord,
} from "./reservation-types";

const MAX_TTL_SECONDS = 24 * 60 * 60;

function lockKey(
  tenantId: string,
  variantId: string,
  locationId: string,
): string {
  return `stock-lock:${tenantId}:${variantId}:${locationId}`;
}

/**
 * Short-lived holds against available stock. `withLock` serializes
 * concurrent allocation attempts for the same variant+location so two
 * requests racing for the last unit can never both succeed.
 */
export class ReservationService {
  constructor(private readonly deps: ReservationServiceDeps) {}

  async reserve(
    request: CreateReservationRequest,
    tenantId: string,
    actor: { type: "user" | "api_key"; id: string } | null,
  ): Promise<StockReservationRecord> {
    if (!Number.isInteger(request.quantity) || request.quantity <= 0) {
      throw new ReservationValidationError(
        "quantity must be a positive integer.",
      );
    }
    if (
      !Number.isInteger(request.ttlSeconds) ||
      request.ttlSeconds <= 0 ||
      request.ttlSeconds > MAX_TTL_SECONDS
    ) {
      throw new ReservationValidationError(
        `ttlSeconds must be a positive integer up to ${MAX_TTL_SECONDS}.`,
      );
    }

    return this.deps.lock.withLock(
      lockKey(tenantId, request.variantId, request.locationId),
      async () => {
        const buckets = await this.deps.balances.getBucketQuantities(
          tenantId,
          request.variantId,
          request.locationId,
        );
        const atp =
          buckets.onHand -
          buckets.reserved -
          buckets.quarantined -
          buckets.damaged;
        const available = Math.max(0, atp);
        if (request.quantity > available) {
          throw new InsufficientStockError(available, request.quantity);
        }

        const now = this.deps.clock.now();
        const record: StockReservationRecord = {
          id: randomUUID(),
          tenantId,
          variantId: request.variantId,
          locationId: request.locationId,
          quantity: request.quantity,
          status: "active",
          orderId: request.orderId ?? null,
          expiresAt: new Date(now.getTime() + request.ttlSeconds * 1000),
          createdAt: now,
          releasedAt: null,
        };

        await this.deps.store.create(record);
        await this.deps.movements.recordMovement(
          {
            variantId: record.variantId,
            locationId: record.locationId,
            bucket: "reserved",
            delta: record.quantity,
            reason: "RESERVATION_CREATED",
            reference: record.id,
          },
          tenantId,
          actor,
        );

        return record;
      },
    );
  }

  /** Releases every active reservation held for an order; returns how many were released. */
  async releaseForOrder(
    tenantId: string,
    orderId: string,
    actor: { type: "user" | "api_key"; id: string } | null,
  ): Promise<number> {
    return this.deps.store.releaseByOrder(tenantId, orderId, actor);
  }

  /**
   * The order has left the warehouse: each held reservation closes and the
   * units come off on-hand, all of them or none, so stock and availability stay
   * true after shipping.
   */
  async fulfillForOrder(
    tenantId: string,
    orderId: string,
    actor: { type: "user" | "api_key"; id: string } | null,
  ): Promise<number> {
    return this.deps.store.shipByOrder(tenantId, orderId, actor);
  }

  /**
   * Orders that left in the last two days while their stock is still held:
   * the server stopped, or the database failed, between moving the order and
   * taking its stock. A cancelled order that still holds stock is freed. Returns how many orders were put right. Older ones are
   * not touched: changing history is a person's decision.
   */
  async finishShipped(
    problem: (tenantId: string, error: unknown) => void = () => undefined,
    /** Stores whose stock is merged both ways: a lower number from there is never this order's own. */
    twoWay: (shop: string) => boolean = () => false,
  ): Promise<number> {
    let done = 0;
    for (const o of await this.deps.store.shippedStillHeld()) {
      try {
        // Shopify's own number already lost the stock, and SATURN took that number.
        if (o.byShopify || (o.mirrored && !(o.shop && twoWay(o.shop)))) await this.releaseForOrder(o.tenantId, o.orderId, null);
        else await this.fulfillForOrder(o.tenantId, o.orderId, null);
        done += 1;
      } catch (error) {
        problem(o.tenantId, error);
      }
    }
    return done;
  }

  async release(
    tenantId: string,
    id: string,
    actor: { type: "user" | "api_key"; id: string } | null,
  ): Promise<StockReservationRecord> {
    return this.close(tenantId, id, "released", "RESERVATION_RELEASED", actor);
  }

  /**
   * Releases every reservation made by hand whose `expiresAt` has passed.
   * Called every minute for each business (`startReservationExpiry`, wiring.ts).
   */
  async expireDue(
    tenantId: string,
    now: Date,
  ): Promise<{ expiredCount: number }> {
    const due = await this.deps.store.listExpiredActive(tenantId, now);
    let expiredCount = 0;
    for (const reservation of due) {
      try {
        await this.close(
          tenantId,
          reservation.id,
          "expired",
          "RESERVATION_EXPIRED",
          null,
        );
        expiredCount += 1;
      } catch {
        // Already closed by a concurrent release/expire; skip.
      }
    }
    return { expiredCount };
  }

  /** `expireDue` for every business that has something due; returns how many were released. */
  async expireDueEverywhere(): Promise<number> {
    const now = this.deps.clock.now();
    let released = 0;
    for (const tenantId of await this.deps.store.businessesWithExpired(now)) {
      released += (await this.expireDue(tenantId, now)).expiredCount;
    }
    return released;
  }

  private async close(
    tenantId: string,
    id: string,
    status: "released" | "expired",
    reason: string,
    actor: { type: "user" | "api_key"; id: string } | null,
  ): Promise<StockReservationRecord> {
    const existing = await this.deps.store.getById(tenantId, id);
    if (!existing) {
      throw new ReservationNotFoundError();
    }
    if (existing.status !== "active") {
      throw new ReservationAlreadyClosedError();
    }

    const releasedAt = this.deps.clock.now();
    const closed = await this.deps.store.closeActive(
      tenantId,
      id,
      status,
      releasedAt,
    );
    if (!closed) {
      throw new ReservationAlreadyClosedError();
    }

    await this.deps.movements.recordMovement(
      {
        variantId: existing.variantId,
        locationId: existing.locationId,
        bucket: "reserved",
        delta: -existing.quantity,
        reason,
        reference: existing.id,
      },
      tenantId,
      actor,
    );

    return { ...existing, status, releasedAt };
  }
}
