import type { Asker, Cancellation, CancellationService } from "./cancellation-service";
import type { OrderStockReleaser } from "./lifecycle-service";
import { canTransition, type OrderState } from "@saturn/domain";

import {
  ExceptionAlreadyResolvedError,
  ExceptionNotFoundError,
  NotADuplicateExceptionError,
} from "./duplicate-errors";
import { InvalidOrderTransitionError } from "./errors";
import { defaultDueAt } from "./exception-sla";
import type { ExceptionStore, OrderStore, OrderWithDetails } from "./types";

/** Not yet tenant-configurable — there's no tenant-settings store for it yet. */
export const DUPLICATE_DETECTION_WINDOW_HOURS = 24;

export const DUPLICATE_SUSPECTED_REASON = "DUPLICATE_SUSPECTED";

export interface DuplicateFlag {
  duplicateOfOrderId: string;
  exceptionId: string;
  matchType: "external_order_id" | "sku_set";
}

export interface DuplicateReviewResult {
  action: "accept" | "merge";
  cancelledOrderId: string | null;
  /** Set under the approved policy: where the cancellation stands. */
  cancellation?: Cancellation;
}

function sortedUnique(values: readonly string[]): string[] {
  return [...new Set(values)].sort();
}

function sameSkuSet(a: readonly string[], b: readonly string[]): boolean {
  const left = sortedUnique(a);
  const right = sortedUnique(b);
  return (
    left.length === right.length && left.every((sku, i) => sku === right[i])
  );
}

export class DuplicateDetectionService {
  constructor(
    private readonly store: OrderStore,
    private readonly exceptions: ExceptionStore,
    private readonly clock: { now(): Date },
    private readonly stock?: Pick<OrderStockReleaser, "releaseForOrder">,
    private readonly cancellations?: () => CancellationService,
  ) {}

  /**
   * Checks a just-created order against recent orders for the same
   * customer. Never blocks creation or merges anything itself — it only
   * flags (writes a DUPLICATE_SUSPECTED exception) so a human can review.
   */
  async checkAndFlag(
    tenantId: string,
    order: OrderWithDetails,
  ): Promise<DuplicateFlag | null> {
    if (order.order.externalOrderId) {
      const match = await this.store.findByExternalOrderId(
        tenantId,
        order.order.channel,
        order.order.externalOrderId,
        order.order.id,
      );
      if (match) {
        return this.flag(
          tenantId,
          order.order.id,
          match.id,
          "external_order_id",
        );
      }
    }

    // Around the day the order was placed: one brought in later is compared
    // with the orders of its own time, not with today's.
    const placed = order.order.createdAt.getTime();
    const reach = DUPLICATE_DETECTION_WINDOW_HOURS * 60 * 60 * 1000;
    const candidates = await this.store.findRecentOrdersForCustomer(
      tenantId,
      order.order.customerId,
      order.order.id,
      new Date(placed - reach),
      new Date(placed + reach),
    );
    const orderSkus = order.lines.map((line) => line.sku);
    for (const candidate of candidates) {
      if (sameSkuSet(candidate.skus, orderSkus)) {
        return this.flag(tenantId, order.order.id, candidate.id, "sku_set");
      }
    }

    return null;
  }

  private async flag(
    tenantId: string,
    orderId: string,
    duplicateOfOrderId: string,
    matchType: DuplicateFlag["matchType"],
  ): Promise<DuplicateFlag> {
    const exception = await this.exceptions.create(
      tenantId,
      orderId,
      DUPLICATE_SUSPECTED_REASON,
      defaultDueAt(this.clock.now()),
      { suspectedDuplicateOfOrderId: duplicateOfOrderId, matchType },
    );
    return { duplicateOfOrderId, exceptionId: exception.id, matchType };
  }

  /**
   * `accept` keeps both orders and just closes the exception. `merge`
   * additionally cancels the flagged (newer) order — it never silently
   * combines line items or deletes anything; a human chose this explicitly.
   */
  async review(
    tenantId: string,
    exceptionId: string,
    action: "accept" | "merge",
    actor: { type: "user" | "api_key"; id: string } | null = null,
    by?: Asker,
  ): Promise<DuplicateReviewResult> {
    const exception = await this.exceptions.getById(tenantId, exceptionId);
    if (!exception) {
      throw new ExceptionNotFoundError();
    }
    if (exception.reasonCode !== DUPLICATE_SUSPECTED_REASON) {
      throw new NotADuplicateExceptionError();
    }
    if (exception.status !== "open") {
      throw new ExceptionAlreadyResolvedError();
    }

    let cancelledOrderId: string | null = null;
    let cancellation: Cancellation | undefined;
    if (action === "merge" && by && (await this.cancellations?.().approved(tenantId))) {
      cancellation = await this.cancellations!().ask(tenantId, exception.orderId, by,
        { reason: "duplicate", source: "duplicate", sourceRef: exceptionId, note: "Duplicate: merged into the earlier order" });
      if (cancellation.status === "done") cancelledOrderId = exception.orderId;
    } else if (action === "merge") {
      const order = await this.store.getById(tenantId, exception.orderId);
      if (order) {
        const from = order.order.status as OrderState;
        // Someone may have sent or cancelled it since this screen was opened: that stays.
        const moved = canTransition(from, "cancelled") &&
          (await this.store.updateStatus(tenantId, exception.orderId, "cancelled", actor, "Duplicate: merged into the earlier order", { cancelReason: "duplicate", expectedFrom: from }));
        if (!moved) throw new InvalidOrderTransitionError(from, "cancelled");
        // Its reserved stock is free again.
        await this.stock?.releaseForOrder(tenantId, exception.orderId, actor);
        cancelledOrderId = exception.orderId;
      }
    }

    // Waiting for an approval, or stopped: the duplicate is still there, so its problem stays open.
    if (cancellation && cancellation.status !== "done") return { action, cancelledOrderId, cancellation };

    const resolved = await this.exceptions.resolve(
      tenantId,
      exceptionId,
      `duplicate_review:${action}`,
    );
    if (!resolved) {
      throw new ExceptionAlreadyResolvedError();
    }

    return { action, cancelledOrderId, ...(cancellation ? { cancellation } : {}) };
  }
}
