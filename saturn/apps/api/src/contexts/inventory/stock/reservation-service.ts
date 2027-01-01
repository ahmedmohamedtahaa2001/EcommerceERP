import { randomUUID } from "node:crypto";

import {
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
/** Checking a long order takes some seconds. */
const ORDER_LOCK_MS = 60_000;

/**
 * Holds against available stock. The store checks and writes each one under
 * the balance rows' locks, in one transaction, so two requests racing for the
 * last unit can never both succeed and no hold exists without its movement.
 * An order's own stock is held by `holdOrderStock` (hold-order.ts).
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
    await this.deps.store.create(record, actor);
    return record;
  }

  /** Runs `work` while nobody else holds or frees stock for the same order this way. */
  async forOrder<T>(tenantId: string, orderId: string, work: () => Promise<T>): Promise<T> {
    return this.deps.lock.withLock(`order-stock:${tenantId}:${orderId}`, work, ORDER_LOCK_MS);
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
    if (!(await this.deps.store.closeActive(existing, status, releasedAt, reason, actor))) {
      throw new ReservationAlreadyClosedError();
    }
    return { ...existing, status, releasedAt };
  }
}
