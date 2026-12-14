import { checkRouting, type RoutingProblem } from "@saturn/domain";
import type {
  MfgBomDraft,
  MfgMaterialInput,
  MfgOperationInput,
  MfgRoutingDraft,
  MfgWorkCenterInput,
} from "@saturn/contracts";
import type { Pool, PoolClient } from "pg";

import { withOrg } from "../../../infrastructure/supabase/with-org";
import {
  ManufacturingConflictError,
  ManufacturingNotFoundError,
  ManufacturingValidationError,
  isForeignKeyViolation,
  isUniqueViolation,
} from "./errors";
import * as store from "./pg-store";
import type {
  Actor,
  Bom,
  EngineeringProduct,
  EngineeringSnapshot,
  Material,
  OperationTemplate,
  ProductEngineering,
  Routing,
  WorkCenter,
} from "./types";

/** Turns a routing problem into one readable sentence (the screen shows it as is). */
export function describeRoutingProblem(p: RoutingProblem): string {
  switch (p.code) {
    case "empty":
      return "The routing has no steps.";
    case "duplicate_step":
      return `Step "${p.step}" appears twice.`;
    case "unknown_step":
      return `A link names step "${p.step}", which isn't in the routing.`;
    case "self_link":
      return `Step "${p.step}" links to itself.`;
    case "duplicate_link":
      return `The link ${p.from} → ${p.to} appears twice.`;
    case "cycle":
      return `These steps go round in a circle: ${p.steps.join(", ")}.`;
  }
}

/**
 * Engineering: how each product is made. Work centers, operation templates,
 * the materials list, and versioned BOMs and routings. A version is edited
 * only as a draft; activating it archives the previous active one, and
 * manufacturing orders copy the active versions when released.
 */
export class EngineeringService {
  constructor(private readonly pool: Pool) {}

  private run<T>(org: string, work: (c: PoolClient) => Promise<T>): Promise<T> {
    return withOrg(this.pool, org, work);
  }

  /** Maps a duplicate code or an unknown id to a clear 409/422. */
  private async guarded<T>(what: string, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ManufacturingConflictError("mfg-duplicate-code", `Another ${what} already uses this code.`, { what });
      }
      if (isForeignKeyViolation(error)) {
        throw new ManufacturingValidationError(`The ${what} names something that doesn't exist in this business.`, { what });
      }
      throw error;
    }
  }

  // ---- Setup ---------------------------------------------------------------

  listWorkCenters(org: string): Promise<WorkCenter[]> {
    return this.run(org, (c) => store.listWorkCenters(c, org));
  }

  createWorkCenter(org: string, input: MfgWorkCenterInput): Promise<WorkCenter> {
    return this.guarded("work center", () => this.run(org, (c) => store.insertWorkCenter(c, org, input)));
  }

  async updateWorkCenter(org: string, id: string, input: MfgWorkCenterInput): Promise<WorkCenter> {
    const row = await this.guarded("work center", () => this.run(org, (c) => store.updateWorkCenter(c, org, id, input)));
    if (!row) throw new ManufacturingNotFoundError("Work center");
    return row;
  }

  listOperations(org: string): Promise<OperationTemplate[]> {
    return this.run(org, (c) => store.listOperations(c, org));
  }

  createOperation(org: string, input: MfgOperationInput): Promise<OperationTemplate> {
    return this.guarded("operation", () => this.run(org, (c) => store.insertOperation(c, org, input)));
  }

  async updateOperation(org: string, id: string, input: MfgOperationInput): Promise<OperationTemplate> {
    const row = await this.guarded("operation", () => this.run(org, (c) => store.updateOperation(c, org, id, input)));
    if (!row) throw new ManufacturingNotFoundError("Operation");
    return row;
  }

  listMaterials(org: string): Promise<Material[]> {
    return this.run(org, (c) => store.listMaterials(c, org));
  }

  createMaterial(org: string, input: MfgMaterialInput): Promise<Material> {
    return this.guarded("material", () => this.run(org, (c) => store.insertMaterial(c, org, input)));
  }

  async updateMaterial(org: string, id: string, input: MfgMaterialInput): Promise<Material> {
    const row = await this.guarded("material", () => this.run(org, (c) => store.updateMaterial(c, org, id, input)));
    if (!row) throw new ManufacturingNotFoundError("Material");
    if (row === "unit-locked") {
      throw new ManufacturingConflictError(
        "mfg-unit-locked",
        "This material already has stock, so its unit can't change. Create a new material for the new unit.",
      );
    }
    return row;
  }

  // ---- Products --------------------------------------------------------------

  listProducts(org: string, opts: { search?: string | null; onlyConfigured?: boolean }): Promise<EngineeringProduct[]> {
    const search = opts.search?.trim() ? opts.search.trim().slice(0, 100) : null;
    return this.run(org, (c) => store.listEngineeringProducts(c, org, search, opts.onlyConfigured === true));
  }

  getProduct(org: string, productId: string): Promise<ProductEngineering> {
    return this.run(org, async (c) => {
      const product = await store.getProduct(c, org, productId);
      if (!product) throw new ManufacturingNotFoundError("Product");
      return {
        product,
        variants: await store.listProductVariants(c, org, productId),
        boms: await store.listBoms(c, org, productId),
        routings: await store.listRoutings(c, org, productId),
      };
    });
  }

  // ---- BOM versions ----------------------------------------------------------

  async createBomVersion(org: string, productId: string, copyFromId: string | undefined, actor: Actor): Promise<Bom> {
    return this.run(org, async (c) => {
      if (!(await store.getProduct(c, org, productId))) throw new ManufacturingNotFoundError("Product");
      let source: Bom | undefined;
      if (copyFromId) {
        source = (await store.listBoms(c, org, productId, copyFromId))[0];
        if (!source) throw new ManufacturingNotFoundError("BOM version to copy");
      }
      const { version, draftExists } = await store.nextVersion(c, "mfg_boms", org, productId);
      if (draftExists) {
        throw new ManufacturingConflictError("mfg-draft-exists", "This product already has a draft BOM. Edit or discard it first.");
      }
      const id = await store.insertBom(c, org, productId, version, source?.notes ?? null, actor.id);
      if (source) {
        await store.replaceBomLines(c, org, id, {
          notes: source.notes,
          lines: source.lines.map((l) => ({
            materialId: l.materialId,
            quantityPerPiece: l.quantityPerPiece,
            wastePercent: l.wastePercent,
            variantId: l.variantId,
            notes: l.notes,
          })),
        });
      }
      return (await store.listBoms(c, org, productId, id))[0]!;
    });
  }

  async saveBomDraft(org: string, bomId: string, draft: MfgBomDraft): Promise<Bom> {
    return this.guarded("BOM line", () =>
      this.run(org, async (c) => {
        const head = await store.lockBom(c, org, bomId);
        if (!head) throw new ManufacturingNotFoundError("BOM");
        if (head.status !== "draft") {
          throw new ManufacturingConflictError("mfg-version-locked", "Only a draft version can be edited. Make a new version instead.");
        }
        const variants = new Set((await store.listProductVariants(c, org, head.productId)).map((v) => v.id));
        for (const line of draft.lines) {
          if (line.variantId !== null && !variants.has(line.variantId)) {
            throw new ManufacturingValidationError("A BOM line names a variant of another product.");
          }
        }
        await store.replaceBomLines(c, org, bomId, draft);
        return (await store.listBoms(c, org, head.productId, bomId))[0]!;
      }),
    );
  }

  async activateBom(org: string, bomId: string, actor: Actor): Promise<Bom> {
    return this.run(org, async (c) => {
      const head = await store.lockBom(c, org, bomId);
      if (!head) throw new ManufacturingNotFoundError("BOM");
      if (head.status !== "draft") {
        throw new ManufacturingConflictError("mfg-version-not-draft", "Only a draft version can be activated.");
      }
      const bom = (await store.listBoms(c, org, head.productId, bomId))[0]!;
      if (bom.lines.length === 0) throw new ManufacturingValidationError("A BOM needs at least one material.");
      await store.lockProductVersions(c, "mfg_boms", head.productId);
      await store.archiveActive(c, "mfg_boms", org, head.productId);
      await store.setVersionStatus(c, "mfg_boms", org, bomId, "active", actor.id);
      return (await store.listBoms(c, org, head.productId, bomId))[0]!;
    });
  }

  async archiveBom(org: string, bomId: string): Promise<Bom> {
    return this.run(org, async (c) => {
      const head = await store.lockBom(c, org, bomId);
      if (!head) throw new ManufacturingNotFoundError("BOM");
      if (head.status === "archived") throw new ManufacturingConflictError("mfg-version-archived", "This version is already archived.");
      await store.setVersionStatus(c, "mfg_boms", org, bomId, "archived", null);
      return (await store.listBoms(c, org, head.productId, bomId))[0]!;
    });
  }

  // ---- Routing versions ------------------------------------------------------

  async createRoutingVersion(org: string, productId: string, copyFromId: string | undefined, actor: Actor): Promise<Routing> {
    return this.run(org, async (c) => {
      if (!(await store.getProduct(c, org, productId))) throw new ManufacturingNotFoundError("Product");
      let source: Routing | undefined;
      if (copyFromId) {
        source = (await store.listRoutings(c, org, productId, copyFromId))[0];
        if (!source) throw new ManufacturingNotFoundError("Routing version to copy");
      }
      const { version, draftExists } = await store.nextVersion(c, "mfg_routings", org, productId);
      if (draftExists) {
        throw new ManufacturingConflictError("mfg-draft-exists", "This product already has a draft routing. Edit or discard it first.");
      }
      const id = await store.insertRouting(c, org, productId, version, source?.notes ?? null, actor.id);
      if (source) {
        await store.replaceRoutingContent(c, org, id, source.notes, source.steps, source.links);
      }
      return (await store.listRoutings(c, org, productId, id))[0]!;
    });
  }

  async saveRoutingDraft(org: string, routingId: string, draft: MfgRoutingDraft): Promise<Routing> {
    return this.guarded("routing step", () =>
      this.run(org, async (c) => {
        const head = await store.lockRouting(c, org, routingId);
        if (!head) throw new ManufacturingNotFoundError("Routing");
        if (head.status !== "draft") {
          throw new ManufacturingConflictError("mfg-version-locked", "Only a draft version can be edited. Make a new version instead.");
        }
        // An empty draft can be saved while it's being built; everything else must hold.
        const problems = checkRouting(draft.steps.map((s) => s.key), draft.links).filter((p) => p.code !== "empty");
        if (problems.length > 0) {
          throw new ManufacturingValidationError(problems.map(describeRoutingProblem).join(" "), { problem: problems[0]!.code });
        }
        const operations = new Map(
          (await store.getOperations(c, org, [...new Set(draft.steps.map((s) => s.operationId))])).map((o) => [o.id, o]),
        );
        const steps = draft.steps.map((s) => {
          const op = operations.get(s.operationId);
          if (!op) throw new ManufacturingValidationError(`Step "${s.key}" names an operation that doesn't exist.`);
          return {
            key: s.key,
            name: s.name,
            operationId: s.operationId,
            // The operation's defaults, unless the step overrides them.
            workCenterId: s.workCenterId ?? op.defaultWorkCenterId,
            department: op.department,
            executionType: s.executionType ?? op.executionType,
            standardMinutes: s.standardMinutes ?? op.standardMinutes,
            qcGate: s.qcGate || op.qcRequired,
            optional: s.optional,
          };
        });
        await store.replaceRoutingContent(c, org, routingId, draft.notes, steps, draft.links);
        return (await store.listRoutings(c, org, head.productId, routingId))[0]!;
      }),
    );
  }

  async activateRouting(org: string, routingId: string, actor: Actor): Promise<Routing> {
    return this.run(org, async (c) => {
      const head = await store.lockRouting(c, org, routingId);
      if (!head) throw new ManufacturingNotFoundError("Routing");
      if (head.status !== "draft") {
        throw new ManufacturingConflictError("mfg-version-not-draft", "Only a draft version can be activated.");
      }
      const routing = (await store.listRoutings(c, org, head.productId, routingId))[0]!;
      const problems = checkRouting(routing.steps.map((s) => s.key), routing.links);
      if (problems.length > 0) {
        throw new ManufacturingValidationError(problems.map(describeRoutingProblem).join(" "), { problem: problems[0]!.code });
      }
      await store.lockProductVersions(c, "mfg_routings", head.productId);
      await store.archiveActive(c, "mfg_routings", org, head.productId);
      await store.setVersionStatus(c, "mfg_routings", org, routingId, "active", actor.id);
      return (await store.listRoutings(c, org, head.productId, routingId))[0]!;
    });
  }

  async archiveRouting(org: string, routingId: string): Promise<Routing> {
    return this.run(org, async (c) => {
      const head = await store.lockRouting(c, org, routingId);
      if (!head) throw new ManufacturingNotFoundError("Routing");
      if (head.status === "archived") throw new ManufacturingConflictError("mfg-version-archived", "This version is already archived.");
      await store.setVersionStatus(c, "mfg_routings", org, routingId, "archived", null);
      return (await store.listRoutings(c, org, head.productId, routingId))[0]!;
    });
  }

  /**
   * The product's active BOM and routing, read inside the caller's
   * transaction (used when a manufacturing order is released).
   */
  async activeSnapshot(c: PoolClient, org: string, productId: string): Promise<EngineeringSnapshot> {
    const bom = (await store.listBoms(c, org, productId)).find((b) => b.status === "active");
    const routing = (await store.listRoutings(c, org, productId)).find((r) => r.status === "active");
    if (!bom) {
      throw new ManufacturingConflictError("mfg-no-active-bom", "This product has no active BOM. Activate one first.");
    }
    if (!routing) {
      throw new ManufacturingConflictError("mfg-no-active-routing", "This product has no active routing. Activate one first.");
    }
    return { bom, routing };
  }
}
