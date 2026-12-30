import { randomUUID } from "node:crypto";

import type { PoolClient } from "pg";

import { InsufficientStockError, NegativeStockError, StockReferenceNotFoundError, StockValidationError } from "./errors";
import {
  NegativeBalance,
  STOCK_BUCKETS,
  type CreateMovementRequest,
  type MovementActor,
  type StockBalanceRecord,
  type StockMovementRecord,
  type StockOverviewQuery,
  type StockOverviewRow,
  type StockServiceDeps,
  type StockTransferRequest,
  type StockTransferResult,
} from "./types";

const MAX_REASON_LENGTH = 200;
const MAX_REFERENCE_LENGTH = 200;

function isText(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

/** Quantities are stored as 32-bit integers. */
const MAX_QUANTITY = 2_147_483_647;

function isOutOfRange(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === "22003";
}

function isForeignKeyViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "23503"
  );
}

/**
 * The stock ledger primitive: every balance change is recorded here as a
 * movement, and `stock_balances` is only ever updated as a side effect of
 * recording one. No other code path writes to `stock_balances`.
 */
export class StockService {
  constructor(private readonly deps: StockServiceDeps) {}

  async recordMovement(
    request: CreateMovementRequest,
    tenantId: string,
    actor: MovementActor | null,
  ): Promise<{ movement: StockMovementRecord; balance: StockBalanceRecord }> {
    const record = this.toRecord(request, tenantId, actor);
    try {
      return await this.deps.store.recordMovement(record);
    } catch (error) {
      if (isForeignKeyViolation(error)) {
        throw new StockReferenceNotFoundError();
      }
      throw error;
    }
  }

  /**
   * A change a person or an API key asks for (adjustments, raw movements).
   * Same ledger write, plus the rule that a removal never leaves a bucket
   * below zero unless the business allows negative stock. The store checks it
   * against the balance the write itself produced, under that row's lock, so
   * two removals at the same moment cannot both pass; a refusal rolls the
   * movement back together with the Shopify edit its trigger queued.
   *
   * On-hand is what is physically there, so it may drop below what is
   * reserved (a count found fewer): only going below zero is refused.
   */
  async recordRequested(
    request: CreateMovementRequest,
    tenantId: string,
    actor: MovementActor | null,
  ): Promise<{ movement: StockMovementRecord; balance: StockBalanceRecord }> {
    const record = this.toRecord(request, tenantId, actor);
    if (record.bucket === "incoming") {
      throw new StockValidationError("Incoming goods change only by receiving, shelving or undoing a receipt.");
    }
    // A malformed id is refused by the database (22P02) and answered as bad input.
    if (!isText(record.variantId) || !isText(record.locationId)) {
      throw new StockValidationError("variantId and locationId are required.");
    }
    const allowNegative =
      record.delta > 0 || ((await this.deps.policy?.allowsNegativeStock(tenantId)) ?? false);
    try {
      return await this.deps.store.recordMovement(record, { refuseNegative: !allowNegative });
    } catch (error) {
      if (isForeignKeyViolation(error)) throw new StockReferenceNotFoundError();
      if (error instanceof NegativeBalance) throw new NegativeStockError(error.before, -record.delta);
      if (isOutOfRange(error)) throw new StockValidationError("delta makes the quantity larger than can be stored.");
      throw error;
    }
  }

  /**
   * Records a movement inside the caller's open transaction (`client` runs
   * under withOrg). With `requireAvailable`, the balance row is locked first
   * and a removal larger than what is available is refused.
   */
  async recordInTransaction(
    client: PoolClient,
    request: CreateMovementRequest & { requireAvailable?: boolean },
    tenantId: string,
    actor: MovementActor | null,
  ): Promise<{ movement: StockMovementRecord; balance: StockBalanceRecord }> {
    const tx = this.deps.transactions;
    if (!tx) throw new Error("StockService was built without a transaction store.");
    const record = this.toRecord(request, tenantId, actor);
    if (request.requireAvailable && record.delta < 0 && record.locationId) {
      const available = await tx.lockAvailable(client, tenantId, record.variantId, record.locationId);
      if (available < -record.delta) throw new InsufficientStockError(available, -record.delta);
    }
    try {
      return await tx.recordMovementWith(client, record);
    } catch (error) {
      if (isForeignKeyViolation(error)) {
        throw new StockReferenceNotFoundError();
      }
      throw error;
    }
  }

  private toRecord(
    request: CreateMovementRequest,
    tenantId: string,
    actor: MovementActor | null,
  ): StockMovementRecord {
    if (!(STOCK_BUCKETS as readonly string[]).includes(request.bucket)) {
      throw new StockValidationError(
        `bucket must be one of: ${STOCK_BUCKETS.join(", ")}.`,
      );
    }
    if (!Number.isInteger(request.delta) || request.delta === 0) {
      throw new StockValidationError("delta must be a non-zero integer.");
    }
    if (Math.abs(request.delta) > MAX_QUANTITY) {
      throw new StockValidationError(`delta must be between -${MAX_QUANTITY} and ${MAX_QUANTITY}.`);
    }
    const reason = typeof request.reason === "string" ? request.reason.trim() : "";
    if (reason === "" || reason.length > MAX_REASON_LENGTH) {
      throw new StockValidationError(
        `reason is required and must be at most ${MAX_REASON_LENGTH} characters.`,
      );
    }
    if (
      request.reference !== undefined &&
      request.reference !== null &&
      (typeof request.reference !== "string" || request.reference.length > MAX_REFERENCE_LENGTH)
    ) {
      throw new StockValidationError(
        `reference must be text of at most ${MAX_REFERENCE_LENGTH} characters.`,
      );
    }

    const record: StockMovementRecord = {
      id: randomUUID(),
      tenantId,
      variantId: request.variantId,
      locationId: request.locationId,
      bucket: request.bucket,
      delta: request.delta,
      reason,
      reference: request.reference ?? null,
      actorType: actor?.type ?? null,
      actorId: actor?.id ?? null,
      createdAt: this.deps.clock.now(),
    };
    return record;
  }

  async transfer(
    request: StockTransferRequest,
    tenantId: string,
    actor: MovementActor | null,
  ): Promise<StockTransferResult> {
    if (!Number.isInteger(request.quantity) || request.quantity <= 0) {
      throw new StockValidationError("quantity must be a positive integer.");
    }
    if (request.fromLocationId === request.toLocationId) {
      throw new StockValidationError(
        "fromLocationId and toLocationId must differ.",
      );
    }
    const reason = request.reason?.trim() ?? "";
    if (reason === "" || reason.length > MAX_REASON_LENGTH) {
      throw new StockValidationError(
        `reason is required and must be at most ${MAX_REASON_LENGTH} characters.`,
      );
    }

    const allowNegative =
      (await this.deps.policy?.allowsNegativeStock(tenantId)) ?? false;
    try {
      return await this.deps.store.transfer({
        ...request,
        reason,
        tenantId,
        transferId: randomUUID(),
        actor,
        createdAt: this.deps.clock.now(),
        allowNegative,
      });
    } catch (error) {
      if (isForeignKeyViolation(error)) {
        throw new StockReferenceNotFoundError();
      }
      throw error;
    }
  }

  async listMovements(
    tenantId: string,
    filter: {
      variantId?: string;
      locationId?: string;
      limit?: number;
      cursor?: { createdAt: string; id: string } | null;
      /** Oldest first (default, the ledger order) or newest first (screens). */
      order?: "asc" | "desc";
    },
  ): Promise<StockMovementRecord[]> {
    return this.deps.store.listMovements(tenantId, filter);
  }

  async stockOverview(tenantId: string, query: StockOverviewQuery): Promise<StockOverviewRow[]> {
    if (!this.deps.store.stockOverview) throw new Error("stock overview is not available");
    return this.deps.store.stockOverview(tenantId, query);
  }

  async listBalances(
    tenantId: string,
    filter: {
      variantId?: string;
      locationId?: string;
      limit?: number;
      cursor?: { createdAt: string; id: string } | null;
    },
  ): Promise<StockBalanceRecord[]> {
    return this.deps.store.listBalances(tenantId, filter);
  }
}
