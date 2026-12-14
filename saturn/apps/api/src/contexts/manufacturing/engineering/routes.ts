import {
  mfgBomDraftSchema,
  mfgMaterialInputSchema,
  mfgNewVersionSchema,
  mfgOperationInputSchema,
  mfgRoutingDraftSchema,
  mfgWorkCenterInputSchema,
} from "@saturn/contracts";
import type { FastifyInstance } from "fastify";

import { recordAudit } from "../../platform/audit/record";
import type { AuditWriter } from "../../platform/audit/types";
import { actorAndTenant, requirePermission, requirePrincipal, type RequestAuthenticator } from "../../platform/auth/context";
import { routeTenantId as tenantOf } from "../../platform/auth/route-helpers";
import { parseInput } from "./errors";
import type { EngineeringService } from "./service";

export interface EngineeringRouteDeps {
  requestAuth: RequestAuthenticator;
  audit: AuditWriter;
  engineering: EngineeringService;
}

/** Factory setup and product engineering (BOM and routing versions). */
export function registerEngineeringRoutes(app: FastifyInstance, deps: EngineeringRouteDeps): void {
  const { requestAuth, audit, engineering } = deps;
  const read = { preHandler: requirePermission(requestAuth, "manufacturing:read") };
  const write = { preHandler: requirePermission(requestAuth, "manufacturing:write") };
  const approve = { preHandler: requirePermission(requestAuth, "manufacturing:approve") };
  const actorOf = (request: Parameters<typeof requirePrincipal>[0]) => {
    const { actor, tenantId } = actorAndTenant(requirePrincipal(request));
    return { tenantId, actor: { id: actor.id } };
  };

  // ---- Work centers ----------------------------------------------------------
  app.get("/v1/manufacturing/work-centers", read, async (request) => ({
    workCenters: await engineering.listWorkCenters(tenantOf(request)),
  }));

  app.post("/v1/manufacturing/work-centers", write, async (request, reply) => {
    const input = parseInput(mfgWorkCenterInputSchema, request.body);
    const row = await engineering.createWorkCenter(tenantOf(request), input);
    await recordAudit(request, audit, { action: "mfg_work_center.created", objectType: "mfg_work_center", objectId: row.id, after: row });
    reply.status(201);
    return row;
  });

  app.put("/v1/manufacturing/work-centers/:id", write, async (request) => {
    const { id } = request.params as { id: string };
    const input = parseInput(mfgWorkCenterInputSchema, request.body);
    const row = await engineering.updateWorkCenter(tenantOf(request), id, input);
    await recordAudit(request, audit, { action: "mfg_work_center.updated", objectType: "mfg_work_center", objectId: id, after: row });
    return row;
  });

  // ---- Operation templates ---------------------------------------------------
  app.get("/v1/manufacturing/operations", read, async (request) => ({
    operations: await engineering.listOperations(tenantOf(request)),
  }));

  app.post("/v1/manufacturing/operations", write, async (request, reply) => {
    const input = parseInput(mfgOperationInputSchema, request.body);
    const row = await engineering.createOperation(tenantOf(request), input);
    await recordAudit(request, audit, { action: "mfg_operation.created", objectType: "mfg_operation", objectId: row.id, after: row });
    reply.status(201);
    return row;
  });

  app.put("/v1/manufacturing/operations/:id", write, async (request) => {
    const { id } = request.params as { id: string };
    const input = parseInput(mfgOperationInputSchema, request.body);
    const row = await engineering.updateOperation(tenantOf(request), id, input);
    await recordAudit(request, audit, { action: "mfg_operation.updated", objectType: "mfg_operation", objectId: id, after: row });
    return row;
  });

  // ---- Materials -------------------------------------------------------------
  app.get("/v1/manufacturing/materials", read, async (request) => ({
    materials: await engineering.listMaterials(tenantOf(request)),
  }));

  app.post("/v1/manufacturing/materials", write, async (request, reply) => {
    const input = parseInput(mfgMaterialInputSchema, request.body);
    const row = await engineering.createMaterial(tenantOf(request), input);
    await recordAudit(request, audit, { action: "mfg_material.created", objectType: "mfg_material", objectId: row.id, after: row });
    reply.status(201);
    return row;
  });

  app.put("/v1/manufacturing/materials/:id", write, async (request) => {
    const { id } = request.params as { id: string };
    const input = parseInput(mfgMaterialInputSchema, request.body);
    const row = await engineering.updateMaterial(tenantOf(request), id, input);
    await recordAudit(request, audit, { action: "mfg_material.updated", objectType: "mfg_material", objectId: id, after: row });
    return row;
  });

  // ---- Products: BOM and routing versions -------------------------------------
  app.get("/v1/manufacturing/products", read, async (request) => {
    const q = request.query as { search?: string; configured?: string };
    return {
      products: await engineering.listProducts(tenantOf(request), {
        search: q.search ?? null,
        onlyConfigured: q.configured === "true",
      }),
    };
  });

  app.get("/v1/manufacturing/products/:productId", read, async (request) => {
    const { productId } = request.params as { productId: string };
    return engineering.getProduct(tenantOf(request), productId);
  });

  app.post("/v1/manufacturing/boms", write, async (request, reply) => {
    const input = parseInput(mfgNewVersionSchema, request.body);
    const { tenantId, actor } = actorOf(request);
    const bom = await engineering.createBomVersion(tenantId, input.productId, input.copyFromId, actor);
    await recordAudit(request, audit, { action: "mfg_bom.created", objectType: "mfg_bom", objectId: bom.id, after: bom });
    reply.status(201);
    return bom;
  });

  app.put("/v1/manufacturing/boms/:id", write, async (request) => {
    const { id } = request.params as { id: string };
    const draft = parseInput(mfgBomDraftSchema, request.body);
    const bom = await engineering.saveBomDraft(tenantOf(request), id, draft);
    await recordAudit(request, audit, { action: "mfg_bom.updated", objectType: "mfg_bom", objectId: id, after: bom });
    return bom;
  });

  app.post("/v1/manufacturing/boms/:id/activate", approve, async (request) => {
    const { id } = request.params as { id: string };
    const { tenantId, actor } = actorOf(request);
    const bom = await engineering.activateBom(tenantId, id, actor);
    await recordAudit(request, audit, { action: "mfg_bom.activated", objectType: "mfg_bom", objectId: id, after: bom });
    return bom;
  });

  app.post("/v1/manufacturing/boms/:id/archive", approve, async (request) => {
    const { id } = request.params as { id: string };
    const bom = await engineering.archiveBom(tenantOf(request), id);
    await recordAudit(request, audit, { action: "mfg_bom.archived", objectType: "mfg_bom", objectId: id, after: bom });
    return bom;
  });

  app.post("/v1/manufacturing/routings", write, async (request, reply) => {
    const input = parseInput(mfgNewVersionSchema, request.body);
    const { tenantId, actor } = actorOf(request);
    const routing = await engineering.createRoutingVersion(tenantId, input.productId, input.copyFromId, actor);
    await recordAudit(request, audit, { action: "mfg_routing.created", objectType: "mfg_routing", objectId: routing.id, after: routing });
    reply.status(201);
    return routing;
  });

  app.put("/v1/manufacturing/routings/:id", write, async (request) => {
    const { id } = request.params as { id: string };
    const draft = parseInput(mfgRoutingDraftSchema, request.body);
    const routing = await engineering.saveRoutingDraft(tenantOf(request), id, draft);
    await recordAudit(request, audit, { action: "mfg_routing.updated", objectType: "mfg_routing", objectId: id, after: routing });
    return routing;
  });

  app.post("/v1/manufacturing/routings/:id/activate", approve, async (request) => {
    const { id } = request.params as { id: string };
    const { tenantId, actor } = actorOf(request);
    const routing = await engineering.activateRouting(tenantId, id, actor);
    await recordAudit(request, audit, { action: "mfg_routing.activated", objectType: "mfg_routing", objectId: id, after: routing });
    return routing;
  });

  app.post("/v1/manufacturing/routings/:id/archive", approve, async (request) => {
    const { id } = request.params as { id: string };
    const routing = await engineering.archiveRouting(tenantOf(request), id);
    await recordAudit(request, audit, { action: "mfg_routing.archived", objectType: "mfg_routing", objectId: id, after: routing });
    return routing;
  });
}
