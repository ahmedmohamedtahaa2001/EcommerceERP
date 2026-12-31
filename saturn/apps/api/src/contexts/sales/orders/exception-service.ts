import {
  ExceptionAlreadyResolvedError,
  ExceptionNotFoundError,
} from "./duplicate-errors";
import { OrderValidationError } from "./errors";
import { WAITING_FOR, type ExceptionRecord, type ExceptionStore, type WaitingFor } from "./types";

/** Problems about where a parcel is; closing one records what the person found. */
const SHIPMENT_REVIEWS = ["SHIPMENT_NOT_LINKED", "SHIPMENT_MATCH_CONFLICT", "SHIPMENT_BEFORE_CONFIRMATION", "DELIVERY_RESULT_CONFLICT", "FINAL_RESULT_UNKNOWN", "SHIPMENT_DUPLICATE", "SHIPMENT_OF_CANCELLED_ORDER", "SHIPMENT_LOST"];
export const isShipmentReview = (code: string): boolean => SHIPMENT_REVIEWS.includes(code);

/**
 * What a person can find out about a parcel. Recorded on the problem only: it
 * never moves the order, its stock or its cash.
 */
export const PARCEL_OUTCOMES = [
  "delivered", "returned", "cancelled", "in_transit", "not_found", "other_courier", "cod_unknown", "lost", "other",
  // Only for SHIPMENT_MATCH_CONFLICT: that parcel no longer stops this order.
  "not_this_order",
] as const;

export const isWaitingFor = (v: unknown): v is WaitingFor => (WAITING_FOR as readonly unknown[]).includes(v);

export interface ExceptionServiceDeps {
  store: ExceptionStore;
  clock: { now(): Date };
}

export class ExceptionService {
  constructor(private readonly deps: ExceptionServiceDeps) {}

  async list(
    tenantId: string,
    filter: {
      status?: string;
      orderId?: string;
      waitingFor?: WaitingFor | "none";
      limit?: number;
      cursor?: { createdAt: string; id: string } | null;
    },
  ): Promise<ExceptionRecord[]> {
    return this.deps.store.list(tenantId, filter);
  }

  /** Counts for badges (top bar, dashboard) without sending the list. */
  async countOpen(tenantId: string): Promise<{ open: number; overdue: number }> {
    const now = this.deps.clock.now();
    if (this.deps.store.countOpen) return this.deps.store.countOpen(tenantId, now);
    const open = await this.deps.store.list(tenantId, { status: "open", limit: 5000 });
    return { open: open.length, overdue: open.filter((e) => new Date(e.dueAt).getTime() < now.getTime()).length };
  }

  async getById(tenantId: string, id: string): Promise<ExceptionRecord> {
    const exception = await this.deps.store.getById(tenantId, id);
    if (!exception) {
      throw new ExceptionNotFoundError();
    }
    return exception;
  }

  async assign(
    tenantId: string,
    id: string,
    ownerId: string,
  ): Promise<ExceptionRecord> {
    if (!ownerId || ownerId.trim() === "") {
      throw new OrderValidationError("ownerId is required.");
    }
    const updated = await this.deps.store.assign(tenantId, id, ownerId);
    if (!updated) {
      throw new ExceptionNotFoundError();
    }
    return updated;
  }

  /** Says whom an open problem waits for; null takes the answer away. The limit is untouched. */
  async setWaiting(tenantId: string, id: string, waitingFor: unknown): Promise<ExceptionRecord> {
    if (waitingFor !== null && !isWaitingFor(waitingFor)) {
      throw new OrderValidationError(`waitingFor must be null or one of: ${WAITING_FOR.join(", ")}.`);
    }
    const updated = await this.deps.store.setWaiting?.(tenantId, id, waitingFor, this.deps.clock.now());
    if (updated) return updated;
    await this.getById(tenantId, id);
    throw new ExceptionAlreadyResolvedError();
  }

  async resolve(
    tenantId: string,
    id: string,
    resolution: string,
    decision?: { outcome: unknown; by: string | null },
  ): Promise<ExceptionRecord> {
    if (!resolution || resolution.trim() === "") {
      throw new OrderValidationError("resolution is required.");
    }
    const current = await this.getById(tenantId, id);
    if (current.reasonCode === "SHIPMENT_CREATE_UNCLEAR") {
      // Closing the note would hide that the order still can't be sent.
      throw new OrderValidationError("Decide this one on the To ship page: check Bosta, link the parcel, or say there is none.");
    }
    const outcome = decision?.outcome;
    if (isShipmentReview(current.reasonCode)) {
      // The answer is kept as data, so the 71st order can be counted like the first.
      if (typeof outcome !== "string" || !(PARCEL_OUTCOMES as readonly string[]).includes(outcome)) {
        throw new OrderValidationError(`outcome must be one of: ${PARCEL_OUTCOMES.join(", ")}.`);
      }
      if (outcome === "not_this_order" && current.reasonCode !== "SHIPMENT_MATCH_CONFLICT") {
        throw new OrderValidationError("not_this_order is only for a parcel that may belong to more than one order.");
      }
      if (!decision?.by) throw new OrderValidationError("Only a signed-in person can record what happened to a parcel.");
    }
    const resolved = await this.deps.store.resolve(
      tenantId, id, resolution,
      typeof outcome === "string" && decision?.by ? { outcome, by: decision.by } : undefined,
    );
    if (!resolved) {
      const exists = await this.deps.store.getById(tenantId, id);
      throw exists
        ? new ExceptionAlreadyResolvedError()
        : new ExceptionNotFoundError();
    }
    return this.getById(tenantId, id);
  }

  /**
   * The SLA sweep: claims every open, past-due, not-yet-notified exception
   * for a tenant and emits `exception.overdue` for each (via the outbox, in
   * the same transaction as claiming — see PgExceptionStore.claimOverdue).
   * A callable sweep, not a running worker, same as ReservationService's
   * expireDue — wire a scheduled call to it once a real job runner exists.
   */
  async sweepOverdue(tenantId: string): Promise<{ overdueCount: number }> {
    const claimed = await this.deps.store.claimOverdue(
      tenantId,
      this.deps.clock.now(),
    );
    return { overdueCount: claimed.length };
  }
}
