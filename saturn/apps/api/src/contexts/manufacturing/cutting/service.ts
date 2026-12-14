import { bundleCode, checkRollUse, layNumber, splitBundles, toStockUnits } from "@saturn/domain";
import type { MfgCutLayInput, MfgLayInput, MfgMarkerInput } from "@saturn/contracts";
import type { Pool, PoolClient } from "pg";

import { withOrg } from "../../../infrastructure/supabase/with-org";
import {
  isForeignKeyViolation,
  isUniqueViolation,
  ManufacturingConflictError,
  ManufacturingError,
  ManufacturingNotFoundError,
  ManufacturingValidationError,
} from "../engineering/errors";
import * as materialStore from "../materials/pg-store";
import type { MaterialsActor } from "../materials/service";
import type { MaterialStockLedger } from "../materials/types";
import * as store from "./pg-store";
import type { Bundle, HeldRoll, Lay, Marker } from "./types";

export interface CuttingServiceDeps {
  pool: Pool;
  /** The inventory context's StockService: a remnant going back to the store is a stock movement. */
  stock: MaterialStockLedger;
}

const CUTTABLE = new Set(["released", "in_progress"]);

/**
 * Cutting: markers (how a product is laid out on a fabric), lays planned for
 * an order, and the cut itself. A cut consumes fabric the order already
 * holds (issued from the store), sends any reusable remnant back to the store
 * as a child roll, and ties the cut pieces into bundles, one shade per bundle.
 */
export class CuttingService {
  constructor(private readonly deps: CuttingServiceDeps) {}

  private run<T>(org: string, work: (c: PoolClient) => Promise<T>): Promise<T> {
    return withOrg(this.deps.pool, org, work);
  }

  // ---- Markers -------------------------------------------------------------------

  listMarkers(org: string, productId?: string): Promise<Marker[]> {
    return this.run(org, (c) => store.listMarkers(c, org, productId));
  }

  async saveMarker(org: string, input: MfgMarkerInput, id?: string): Promise<Marker> {
    try {
      return await this.run(org, async (c) => {
        const material = await store.materialUnit(c, org, input.materialId);
        if (!material) throw new ManufacturingNotFoundError("Material");
        const plyLength = toStockUnits(input.plyLength, material.unit);
        if (!plyLength) throw new ManufacturingValidationError("Give the ply length.", { field: "plyLength" });
        if (!(await store.isMakeableProduct(c, org, input.productId))) {
          throw new ManufacturingValidationError("Pick a product the factory makes.", { field: "productId" });
        }
        const ids = input.ratios.map((r) => r.variantId);
        if (new Set(ids).size !== ids.length) {
          throw new ManufacturingValidationError("Each variant appears once in the ratio.", { field: "ratios" });
        }
        const own = await store.variantsOfProduct(c, org, input.productId, ids);
        if (own.size !== ids.length) {
          throw new ManufacturingValidationError("Every variant in the ratio must belong to the product.", { field: "ratios" });
        }
        const values = { ...input, plyLength, ratios: input.ratios.map((r) => ({ variantId: r.variantId, pieces: r.pieces })) };
        let markerId = id;
        if (markerId) {
          if (!(await store.updateMarker(c, org, markerId, values))) throw new ManufacturingNotFoundError("Marker");
        } else {
          markerId = await store.insertMarker(c, org, values);
        }
        return (await store.getMarker(c, org, markerId))!;
      });
    } catch (error) {
      throw this.translate(error, "marker");
    }
  }

  // ---- Lays ----------------------------------------------------------------------

  listLays(org: string, filter: { moId?: string; status?: string }): Promise<Lay[]> {
    return this.run(org, (c) => store.listLays(c, org, filter));
  }

  async getLay(org: string, id: string): Promise<{ lay: Lay; bundles: Bundle[] }> {
    return this.run(org, async (c) => {
      const lay = await store.getLay(c, org, id);
      if (!lay) throw new ManufacturingNotFoundError("Lay");
      return { lay, bundles: await store.listBundles(c, org, { layId: id }) };
    });
  }

  listBundles(org: string, filter: { layId?: string; moId?: string }): Promise<Bundle[]> {
    return this.run(org, (c) => store.listBundles(c, org, filter));
  }

  /** Rolls this order holds fabric from (issued, not returned, not yet cut). */
  heldRolls(org: string, moId: string, materialId?: string): Promise<HeldRoll[]> {
    return this.run(org, async (c) =>
      (await store.heldRolls(c, org, moId, materialId)).map(({ heldUnits: _h, locationId: _l, ...rest }) => rest),
    );
  }

  /** Plans a lay for a released order from one of its product's markers. */
  async planLay(org: string, moId: string, input: MfgLayInput, actor: MaterialsActor): Promise<Lay> {
    return this.run(org, async (c) => {
      const order = await materialStore.lockOrderForMaterials(c, org, moId);
      if (!order) throw new ManufacturingNotFoundError("Manufacturing order");
      if (!CUTTABLE.has(order.status)) {
        throw new ManufacturingConflictError("mfg-wrong-status", "Lays are planned for released orders.", { status: order.status });
      }
      const marker = await store.markerRow(c, org, input.markerId);
      if (!marker) throw new ManufacturingNotFoundError("Marker");
      if (!marker.active) throw new ManufacturingConflictError("mfg-marker-inactive", "That marker is no longer in use.");
      const product = await c.query<{ product_id: string }>(`select product_id from mfg_orders where organization_id = $1 and id = $2`, [org, moId]);
      if (product.rows[0]?.product_id !== marker.productId) {
        throw new ManufacturingValidationError("That marker is for another product.", { field: "markerId" });
      }
      if (!order.bomMaterialIds.has(marker.materialId)) {
        throw new ManufacturingValidationError("The marker's fabric isn't in the order's bill of materials.", { field: "markerId" });
      }
      const sequence = await store.nextLayNumberSequence(c, org, moId);
      const id = await store.insertLay(c, org, {
        moId,
        number: layNumber(order.number, sequence),
        markerId: input.markerId,
        materialId: marker.materialId,
        plyLength: marker.plyLength,
        ratios: marker.ratios,
        plannedPlies: input.plannedPlies,
        bundleSize: input.bundleSize,
        notes: input.notes,
        by: actor.isUser ? actor.id : null,
      });
      return (await store.getLay(c, org, id))!;
    });
  }

  async cancelLay(org: string, id: string): Promise<Lay> {
    return this.run(org, async (c) => {
      const lay = await store.lockLay(c, org, id);
      if (!lay) throw new ManufacturingNotFoundError("Lay");
      if (lay.status !== "planned") {
        throw new ManufacturingConflictError("mfg-lay-not-planned", "Only a planned lay can be cancelled.", { status: lay.status });
      }
      await store.cancelLay(c, org, id);
      return (await store.getLay(c, org, id))!;
    });
  }

  /**
   * Records the cut. Each roll must be one the order holds fabric from; what
   * the plies, end bit and remnant take can't exceed what the order holds of
   * that roll. Remnants go back to the store as child rolls (this needs the
   * materials permission: `mayReturn`). Bundles are made per roll and
   * variant, so a bundle never mixes shades.
   */
  async cutLay(
    org: string,
    id: string,
    input: MfgCutLayInput,
    actor: MaterialsActor & { mayReturn: boolean },
  ): Promise<{ lay: Lay; bundles: Bundle[] }> {
    try {
      return await this.run(org, async (c) => {
        const lay = await store.lockLay(c, org, id);
        if (!lay) throw new ManufacturingNotFoundError("Lay");
        if (lay.status !== "planned") {
          throw new ManufacturingConflictError("mfg-lay-not-planned", "This lay was already cut or cancelled.", { status: lay.status });
        }
        if (!CUTTABLE.has(lay.moStatus)) {
          throw new ManufacturingConflictError("mfg-wrong-status", "The order isn't running.", { status: lay.moStatus });
        }
        const material = await store.materialUnit(c, org, lay.materialId);
        if (!material) throw new ManufacturingNotFoundError("Material");
        const rollIds = input.rolls.map((r) => r.rollId);
        if (new Set(rollIds).size !== rollIds.length) {
          throw new ManufacturingValidationError("Each roll appears once.", { field: "rolls" });
        }
        const held = new Map((await store.heldRolls(c, org, lay.moId, lay.materialId)).map((r) => [r.rollId, r]));
        const by = actor.isUser ? actor.id : null;
        const bundleSize = input.bundleSize ?? lay.bundleSize;
        const moNumber = lay.number.replace(/-L\d+$/, "");

        let cutPlies = 0;
        let pieces = 0;
        let sequence = 0;
        for (const [index, r] of input.rolls.entries()) {
          const roll = held.get(r.rollId);
          if (!roll) {
            throw new ManufacturingValidationError("That roll wasn't issued to this order (or nothing of it is left).", {
              field: `rolls.${index}.rollId`,
            });
          }
          const endBit = toStockUnits(r.endBit, material.unit);
          const remnant = toStockUnits(r.remnant, material.unit);
          if (endBit === null || remnant === null) {
            throw new ManufacturingValidationError("Give lengths as numbers.", { field: `rolls.${index}` });
          }
          const problem = checkRollUse({ plies: r.plies, plyLength: lay.plyLength, endBit, remnant, heldByOrder: roll.heldUnits });
          if (problem === "exceeds-issued") {
            throw new ManufacturingConflictError("mfg-roll-overused", `Roll ${roll.rollCode}: that is more fabric than this order holds of it.`, {
              roll: roll.rollCode,
            });
          }
          if (problem) throw new ManufacturingValidationError("Check the plies and lengths.", { field: `rolls.${index}` });

          let remnantRollId: string | null = null;
          if (remnant > 0) {
            if (!actor.mayReturn) {
              throw new ManufacturingError(
                "mfg-remnant-needs-store",
                "Sending a remnant back to the store needs the materials permission. Leave it at 0 and ask the store keeper.",
                403,
              );
            }
            const child = await store.insertRemnantRoll(c, org, roll.rollId, remnant, by);
            remnantRollId = child.id;
            const variant = await c.query<{ variant_id: string }>(`select variant_id from mfg_materials where organization_id = $1 and id = $2`, [org, lay.materialId]);
            const variantId = variant.rows[0]?.variant_id;
            if (!variantId) throw new ManufacturingNotFoundError("Material");
            const { movement } = await this.deps.stock.recordInTransaction(
              c,
              {
                variantId,
                locationId: roll.locationId,
                bucket: "on_hand",
                delta: remnant,
                reason: `Remnant from ${lay.number}: ${child.code}`,
                reference: moNumber,
              },
              org,
              { type: actor.isUser ? "user" : "api_key", id: actor.id },
            );
            // Counted as a return from the parent roll, so the order's net issue stays right.
            const issueId = await materialStore.insertIssue(c, org, {
              moId: lay.moId,
              materialId: lay.materialId,
              rollId: roll.rollId,
              locationId: roll.locationId,
              kind: "return",
              units: remnant,
              stockMovementId: movement.id,
              idempotencyKey: `lay:${id}:${roll.rollId}`,
              notes: `Remnant ${child.code} from ${lay.number}`,
              by,
            });
            await materialStore.insertRollMovement(c, org, {
              rollId: child.id,
              kind: "receipt",
              delta: remnant,
              issueId,
              stockMovementId: movement.id,
              reason: `Remnant from ${lay.number}`,
              by,
            });
          }

          await store.insertAllocation(c, org, {
            layId: id,
            rollId: roll.rollId,
            plies: r.plies,
            used: r.plies * lay.plyLength,
            endBit,
            remnant,
            remnantRollId,
          });

          cutPlies += r.plies;
          for (const ratio of lay.ratios) {
            for (const quantity of splitBundles(ratio.pieces * r.plies, bundleSize)) {
              sequence += 1;
              await store.insertBundle(c, org, {
                code: bundleCode(lay.number, sequence),
                moId: lay.moId,
                layId: id,
                variantId: ratio.variantId,
                rollId: roll.rollId,
                dyeLot: roll.dyeLot,
                shade: roll.shade,
                quantity,
              });
              pieces += quantity;
            }
          }
        }

        await store.markLayCut(c, org, id, { cutPlies, pieces, bundleSize, by });
        await materialStore.touchOrder(c, org, lay.moId);
        return { lay: (await store.getLay(c, org, id))!, bundles: await store.listBundles(c, org, { layId: id }) };
      });
    } catch (error) {
      throw this.translate(error, "lay");
    }
  }

  private translate(error: unknown, what: string): unknown {
    if (isUniqueViolation(error)) {
      return new ManufacturingConflictError("mfg-duplicate-code", `Another ${what} already uses this code.`, { what });
    }
    if (isForeignKeyViolation(error)) {
      return new ManufacturingValidationError(`The ${what} names something that doesn't exist in this business.`, { what });
    }
    return error;
  }
}
