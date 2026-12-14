import { checkMaterialMove, toStockUnits } from "@saturn/domain";
import type { MfgMaterialIssueInput, MfgMaterialReceiptInput, MfgRollUpdateInput } from "@saturn/contracts";
import type { Pool, PoolClient } from "pg";

import { withOrg } from "../../../infrastructure/supabase/with-org";
import {
  isUniqueViolation,
  ManufacturingConflictError,
  ManufacturingNotFoundError,
  ManufacturingValidationError,
} from "../engineering/errors";
import type { Actor } from "../engineering/types";
import * as store from "./pg-store";
import type { FabricRoll, MaterialIssue, MaterialLocation, MaterialStockAt, MaterialStockLedger } from "./types";

export interface MaterialsActor extends Actor {
  isUser: boolean;
}

export interface MaterialsServiceDeps {
  pool: Pool;
  /** The inventory context's StockService: every quantity change is a stock movement. */
  stock: MaterialStockLedger;
}

/** Who moved the stock, as the stock ledger records it. */
function ledgerActor(actor: MaterialsActor): { type: "user" | "api_key"; id: string } {
  return { type: actor.isUser ? "user" : "api_key", id: actor.id };
}

/** Postgres check violation: a database rule refused the row (e.g. material stock at a Shopify location). */
function isCheckViolation(error: unknown): boolean {
  return (error as { code?: string }).code === "23514";
}

const ISSUE_STATUSES = new Set(["released", "in_progress"]);
const RETURN_STATUSES = new Set(["released", "in_progress", "completed", "cancelled"]);

/**
 * The materials store: receiving materials (fabric as individual rolls),
 * issuing them to manufacturing orders and taking back what is left. Each
 * quantity change is a movement in SATURN's one stock ledger, written in the
 * same transaction as the factory's own record, so the two never disagree.
 * Materials are never at a Shopify location and never reach the store.
 */
export class MaterialsService {
  constructor(private readonly deps: MaterialsServiceDeps) {}

  private run<T>(org: string, work: (c: PoolClient) => Promise<T>): Promise<T> {
    return withOrg(this.deps.pool, org, work);
  }

  // ---- Reading -----------------------------------------------------------------

  listLocations(org: string): Promise<MaterialLocation[]> {
    return this.run(org, (c) => store.listLocations(c, org));
  }

  async materialStock(org: string, materialId: string): Promise<{ locations: MaterialStockAt[]; rolls: FabricRoll[] }> {
    return this.run(org, async (c) => {
      const material = await c.query<{ variant_id: string | null; stock_factor: number }>(
        `select variant_id, stock_factor from mfg_materials where organization_id = $1 and id = $2`,
        [org, materialId],
      );
      const row = material.rows[0];
      if (!row) throw new ManufacturingNotFoundError("Material");
      const locations = row.variant_id ? await store.stockByLocation(c, org, row.variant_id, Number(row.stock_factor) || 1) : [];
      const rolls = await store.listRolls(c, org, { materialId, status: "open" });
      return { locations, rolls };
    });
  }

  listRolls(org: string, filter: { materialId?: string; status?: string; search?: string }): Promise<FabricRoll[]> {
    const search = filter.search?.trim().slice(0, 100);
    return this.run(org, (c) =>
      store.listRolls(c, org, {
        ...(filter.materialId ? { materialId: filter.materialId } : {}),
        ...(filter.status ? { status: filter.status } : {}),
        ...(search ? { search } : {}),
      }),
    );
  }

  listIssues(org: string, moId: string): Promise<MaterialIssue[]> {
    return this.run(org, (c) => store.listIssues(c, org, moId));
  }

  // ---- Receiving -------------------------------------------------------------------

  /**
   * Material arriving at a store location. A material kept as rolls needs
   * the roll's details: one receipt is one roll. Sending the same request
   * key again records nothing more.
   */
  async receive(
    org: string,
    materialId: string,
    input: MfgMaterialReceiptInput,
    actor: MaterialsActor,
  ): Promise<{ replayed: boolean; roll: FabricRoll | null }> {
    try {
      return await this.run(org, async (c) => {
        const material = await store.readMaterial(c, org, materialId);
        if (!material) throw new ManufacturingNotFoundError("Material");
        if (await store.receiptExists(c, org, input.idempotencyKey)) return { replayed: true, roll: null };
        if (!material.variantId) {
          throw new ManufacturingConflictError("mfg-material-no-item", "Save this material once to create its inventory item.");
        }
        await this.requireStoreLocation(c, org, input.locationId);
        const units = this.unitsOf(input.quantity, material.unit);
        if (material.tracksRolls && !input.roll) {
          throw new ManufacturingValidationError("This material is kept as rolls: give the roll's code.", { field: "roll" });
        }
        if (!material.tracksRolls && input.roll) {
          throw new ManufacturingValidationError("This material isn't kept as rolls.", { field: "roll" });
        }

        const reason = input.roll ? `Fabric roll received: ${input.roll.rollCode}` : `Material received: ${material.code}`;
        const { movement } = await this.deps.stock.recordInTransaction(
          c,
          {
            variantId: material.variantId,
            locationId: input.locationId,
            bucket: "on_hand",
            delta: units,
            reason,
            reference: `mfg-receipt:${input.idempotencyKey}`,
          },
          org,
          ledgerActor(actor),
        );
        if (!input.roll) return { replayed: false, roll: null };
        const rollId = await store.insertRoll(c, org, {
          materialId,
          rollCode: input.roll.rollCode,
          supplierRef: input.roll.supplierRef,
          lot: input.roll.lot,
          dyeLot: input.roll.dyeLot,
          shade: input.roll.shade,
          widthCm: input.roll.widthCm,
          gsm: input.roll.gsm,
          grade: input.roll.grade,
          locationId: input.locationId,
          units,
          notes: input.notes,
          by: actor.isUser ? actor.id : null,
        });
        await store.insertRollMovement(c, org, {
          rollId,
          kind: "receipt",
          delta: units,
          issueId: null,
          stockMovementId: movement.id,
          reason: null,
          by: actor.isUser ? actor.id : null,
        });
        return { replayed: false, roll: await store.getRoll(c, org, rollId) };
      });
    } catch (error) {
      throw this.translate(error, "roll");
    }
  }

  // ---- Issuing to orders -----------------------------------------------------------

  /**
   * Issues material to a released order, or takes back what was not used.
   * An issue can't take more than is available at the location (or on the
   * roll); a return can't give back more than is still out on the order (or
   * than came from that roll). The same request key records once.
   */
  async move(org: string, moId: string, input: MfgMaterialIssueInput, actor: MaterialsActor): Promise<MaterialIssue> {
    try {
      return await this.run(org, async (c) => {
        const order = await store.lockOrderForMaterials(c, org, moId);
        if (!order) throw new ManufacturingNotFoundError("Manufacturing order");
        const replay = await store.issueByKey(c, org, input.idempotencyKey);
        if (replay) {
          if (replay.moId !== moId) {
            throw new ManufacturingConflictError("mfg-request-reused", "This request key was already used for another order.");
          }
          return replay;
        }
        const allowed = input.kind === "issue" ? ISSUE_STATUSES : RETURN_STATUSES;
        if (!allowed.has(order.status)) {
          throw new ManufacturingConflictError(
            "mfg-wrong-status",
            input.kind === "issue"
              ? "Materials are issued only to released orders."
              : "Materials can't be returned from a draft order.",
            { status: order.status },
          );
        }
        if (!order.bomMaterialIds.has(input.materialId)) {
          throw new ManufacturingValidationError("This material isn't in the order's bill of materials.", { field: "materialId" });
        }
        const material = await store.readMaterial(c, org, input.materialId);
        if (!material?.variantId) throw new ManufacturingNotFoundError("Material");
        await this.requireStoreLocation(c, org, input.locationId);
        const units = this.unitsOf(input.quantity, material.unit);

        const totals = await store.issueTotals(c, org, moId, material.id);
        const problem = checkMaterialMove(input.kind, units, totals);
        if (problem === "return-exceeds-issued") {
          throw new ManufacturingConflictError("mfg-return-exceeds-issued", "That is more than is still out on this order.");
        }
        if (problem) throw new ManufacturingValidationError("The quantity must be more than zero.", { field: "quantity" });

        // Rolls: which roll it comes from, or goes back to.
        let roll: Awaited<ReturnType<typeof store.lockRoll>> = null;
        if (material.tracksRolls) {
          if (!input.rollId) {
            throw new ManufacturingValidationError("This material is kept as rolls: choose the roll.", { field: "rollId" });
          }
          roll = await store.lockRoll(c, org, input.rollId);
          if (!roll || roll.materialId !== material.id) throw new ManufacturingNotFoundError("Roll");
          if (roll.locationId !== input.locationId) {
            throw new ManufacturingValidationError("That roll is kept at another location.", { field: "rollId" });
          }
          if (input.kind === "issue") {
            if (roll.status !== "available") {
              throw new ManufacturingConflictError("mfg-roll-unavailable", "That roll is on hold or finished.", { status: roll.status });
            }
            if (units > roll.balance) {
              throw new ManufacturingConflictError("mfg-roll-short", "That is more than is left on the roll.");
            }
          } else {
            const fromRoll = await store.issueTotals(c, org, moId, material.id, roll.id);
            if (units > fromRoll.issued - fromRoll.returned) {
              throw new ManufacturingConflictError("mfg-return-exceeds-issued", "That is more than this order took from the roll.");
            }
          }
        } else if (input.rollId) {
          throw new ManufacturingValidationError("This material isn't kept as rolls.", { field: "rollId" });
        }

        const issue = input.kind === "issue";
        const { movement } = await this.deps.stock.recordInTransaction(
          c,
          {
            variantId: material.variantId,
            locationId: input.locationId,
            bucket: "on_hand",
            delta: issue ? -units : units,
            reason: issue ? `Issued to ${order.number}` : `Returned from ${order.number}`,
            reference: order.number,
            requireAvailable: issue,
          },
          org,
          ledgerActor(actor),
        );
        if (!issue && roll?.status === "quarantined") {
          // Going back onto a roll that is on hold: it is held too.
          await this.deps.stock.recordInTransaction(
            c,
            {
              variantId: material.variantId,
              locationId: input.locationId,
              bucket: "quarantined",
              delta: units,
              reason: `Returned from ${order.number} to a held roll`,
              reference: order.number,
            },
            org,
            ledgerActor(actor),
          );
        }
        const by = actor.isUser ? actor.id : null;
        const issueId = await store.insertIssue(c, org, {
          moId,
          materialId: material.id,
          rollId: roll?.id ?? null,
          locationId: input.locationId,
          kind: input.kind,
          units,
          stockMovementId: movement.id,
          idempotencyKey: input.idempotencyKey,
          notes: input.notes,
          by,
        });
        if (roll) {
          const balance = roll.balance + (issue ? -units : units);
          // A roll in quarantine stays there; otherwise an empty roll is finished and a returned one is available again.
          const status = roll.status === "quarantined" ? "quarantined" : balance === 0 ? "finished" : "available";
          await store.setRollBalance(c, org, roll.id, balance, status);
          await store.insertRollMovement(c, org, {
            rollId: roll.id,
            kind: input.kind,
            delta: issue ? -units : units,
            issueId,
            stockMovementId: movement.id,
            reason: null,
            by,
          });
        }
        await store.touchOrder(c, org, moId);
        return (await store.getIssue(c, org, issueId))!;
      });
    } catch (error) {
      throw this.translate(error, "issue");
    }
  }

  // ---- Rolls ------------------------------------------------------------------------

  /**
   * Holds a roll back (quality) or releases it, and corrects its length after
   * a re-measure. A held roll's balance sits in the quarantined stock bucket,
   * so it is not available to issue anywhere.
   */
  async updateRoll(org: string, rollId: string, input: MfgRollUpdateInput, actor: MaterialsActor): Promise<FabricRoll> {
    if (input.status === undefined && input.measuredQuantity === undefined) {
      throw new ManufacturingValidationError("Nothing to change.", { field: "status" });
    }
    if (input.measuredQuantity !== undefined && !input.reason) {
      throw new ManufacturingValidationError("Say why the length changed.", { field: "reason" });
    }
    try {
      return await this.run(org, async (c) => {
        const roll = await store.lockRoll(c, org, rollId);
        if (!roll) throw new ManufacturingNotFoundError("Roll");
        const material = await store.readMaterial(c, org, roll.materialId);
        if (!material?.variantId) throw new ManufacturingNotFoundError("Material");
        const by = actor.isUser ? actor.id : null;
        const who = ledgerActor(actor);
        let balance = roll.balance;
        let status = roll.status;
        const wasHeld = roll.status === "quarantined";

        // Re-measure first (while the hold, if any, still covers the old length).
        if (input.measuredQuantity !== undefined) {
          const measured = toStockUnits(input.measuredQuantity, material.unit);
          if (measured === null) throw new ManufacturingValidationError("Give the measured length as a number.", { field: "measuredQuantity" });
          const delta = measured - balance;
          if (delta !== 0) {
            if (wasHeld) {
              await this.deps.stock.recordInTransaction(
                c,
                { variantId: material.variantId, locationId: roll.locationId, bucket: "quarantined", delta, reason: `Roll re-measured (held)`, reference: `mfg-roll:${roll.id}` },
                org,
                who,
              );
            }
            const { movement } = await this.deps.stock.recordInTransaction(
              c,
              {
                variantId: material.variantId,
                locationId: roll.locationId,
                bucket: "on_hand",
                delta,
                reason: `Roll re-measured: ${input.reason ?? ""}`.slice(0, 200),
                reference: `mfg-roll:${roll.id}`,
                requireAvailable: !wasHeld && delta < 0,
              },
              org,
              who,
            );
            await store.insertRollMovement(c, org, {
              rollId: roll.id,
              kind: "adjust",
              delta,
              issueId: null,
              stockMovementId: movement.id,
              reason: input.reason ?? null,
              by,
            });
            balance = measured;
            if (!wasHeld) status = balance === 0 ? "finished" : "available";
          }
        }

        if (input.status !== undefined && input.status !== (status === "finished" ? "available" : status)) {
          if (status === "finished" && input.status === "quarantined") {
            throw new ManufacturingConflictError("mfg-roll-unavailable", "An empty roll can't be put on hold.", { status });
          }
          const hold = input.status === "quarantined";
          if (balance > 0) {
            await this.deps.stock.recordInTransaction(
              c,
              {
                variantId: material.variantId,
                locationId: roll.locationId,
                bucket: "quarantined",
                delta: hold ? balance : -balance,
                reason: hold ? `Roll put on hold: ${input.reason ?? ""}`.slice(0, 200) : "Roll released from hold",
                reference: `mfg-roll:${roll.id}`,
              },
              org,
              who,
            );
          }
          status = hold ? "quarantined" : balance === 0 ? "finished" : "available";
        } else if (wasHeld && status === "quarantined" && balance === 0) {
          // Re-measured to nothing while held: release the (now empty) hold.
          status = "finished";
        }
        await store.setRollBalance(c, org, roll.id, balance, status);
        return (await store.getRoll(c, org, roll.id))!;
      });
    } catch (error) {
      throw this.translate(error, "roll");
    }
  }

  // ---- Helpers ------------------------------------------------------------------------

  private unitsOf(quantity: string, unit: Parameters<typeof toStockUnits>[1]): number {
    const units = toStockUnits(quantity, unit);
    if (units === null || units <= 0) {
      throw new ManufacturingValidationError("The quantity must be more than zero.", { field: "quantity" });
    }
    return units;
  }

  private async requireStoreLocation(c: PoolClient, org: string, locationId: string): Promise<void> {
    const kind = await store.locationKind(c, org, locationId);
    if (kind === "missing") throw new ManufacturingNotFoundError("Location");
    if (kind === "shopify") {
      throw new ManufacturingValidationError("Materials can't be kept at a Shopify location; choose a store or factory location.", {
        field: "locationId",
      });
    }
  }

  private translate(error: unknown, what: string): unknown {
    if (isUniqueViolation(error)) {
      return new ManufacturingConflictError("mfg-duplicate-code", `Another ${what} already uses this code.`, { what });
    }
    if (isCheckViolation(error)) {
      return new ManufacturingValidationError("The database refused this change (a materials rule).", { what });
    }
    return error;
  }
}
