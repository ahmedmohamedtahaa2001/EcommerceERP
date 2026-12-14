import { mfgCutLaySchema, mfgLayInputSchema, mfgMarkerInputSchema } from "@saturn/contracts";
import type { FastifyInstance, FastifyRequest } from "fastify";

import { recordAudit } from "../../platform/audit/record";
import type { AuditWriter } from "../../platform/audit/types";
import {
  actorAndTenant,
  principalCan,
  requirePermission,
  requirePrincipal,
  type RequestAuthenticator,
} from "../../platform/auth/context";
import { routeTenantId as tenantOf } from "../../platform/auth/route-helpers";
import { parseInput } from "../engineering/errors";
import type { MaterialsActor } from "../materials/service";
import type { CuttingService } from "./service";

export interface CuttingRouteDeps {
  requestAuth: RequestAuthenticator;
  audit: AuditWriter;
  cutting: CuttingService;
}

function actorOf(request: FastifyRequest): { tenantId: string; actor: MaterialsActor & { mayReturn: boolean } } {
  const principal = requirePrincipal(request);
  const { actor, tenantId } = actorAndTenant(principal);
  return {
    tenantId,
    actor: { id: actor.id, isUser: actor.kind === "user", mayReturn: principalCan(principal, "manufacturing:materials") },
  };
}

/** Cutting: markers, lays and bundles. */
export function registerCuttingRoutes(app: FastifyInstance, deps: CuttingRouteDeps): void {
  const { requestAuth, audit, cutting } = deps;
  const read = { preHandler: requirePermission(requestAuth, "manufacturing:read") };
  const write = { preHandler: requirePermission(requestAuth, "manufacturing:write") };
  const execute = { preHandler: requirePermission(requestAuth, "manufacturing:execute") };

  app.get("/v1/manufacturing/markers", read, async (request) => {
    const q = request.query as { productId?: string };
    return { markers: await cutting.listMarkers(tenantOf(request), q.productId) };
  });

  app.post("/v1/manufacturing/markers", write, async (request, reply) => {
    const input = parseInput(mfgMarkerInputSchema, request.body);
    const marker = await cutting.saveMarker(tenantOf(request), input);
    await recordAudit(request, audit, { action: "mfg_marker.created", objectType: "mfg_marker", objectId: marker.id, after: marker });
    reply.status(201);
    return marker;
  });

  app.put("/v1/manufacturing/markers/:id", write, async (request) => {
    const { id } = request.params as { id: string };
    const input = parseInput(mfgMarkerInputSchema, request.body);
    const marker = await cutting.saveMarker(tenantOf(request), input, id);
    await recordAudit(request, audit, { action: "mfg_marker.updated", objectType: "mfg_marker", objectId: id, after: marker });
    return marker;
  });

  app.get("/v1/manufacturing/lays", read, async (request) => {
    const q = request.query as { moId?: string; status?: string };
    return {
      lays: await cutting.listLays(tenantOf(request), {
        ...(q.moId ? { moId: q.moId } : {}),
        ...(q.status ? { status: q.status } : {}),
      }),
    };
  });

  app.get("/v1/manufacturing/lays/:id", read, async (request) => {
    const { id } = request.params as { id: string };
    return cutting.getLay(tenantOf(request), id);
  });

  app.get("/v1/manufacturing/orders/:id/held-rolls", read, async (request) => {
    const { id } = request.params as { id: string };
    const q = request.query as { materialId?: string };
    return { rolls: await cutting.heldRolls(tenantOf(request), id, q.materialId) };
  });

  app.get("/v1/manufacturing/orders/:id/bundles", read, async (request) => {
    const { id } = request.params as { id: string };
    return { bundles: await cutting.listBundles(tenantOf(request), { moId: id }) };
  });

  // Planning a lay twice makes two lays (L1, L2) on purpose; the form is sent once.
  app.post("/v1/manufacturing/orders/:id/lays", write, async (request, reply) => {
    const { id } = request.params as { id: string };
    const input = parseInput(mfgLayInputSchema, request.body);
    const { tenantId, actor } = actorOf(request);
    const lay = await cutting.planLay(tenantId, id, input, actor);
    await recordAudit(request, audit, { action: "mfg_lay.planned", objectType: "mfg_lay", objectId: lay.id, after: { number: lay.number, plannedPlies: lay.plannedPlies } });
    reply.status(201);
    return lay;
  });

  app.post("/v1/manufacturing/lays/:id/cancel", write, async (request) => {
    const { id } = request.params as { id: string };
    const lay = await cutting.cancelLay(tenantOf(request), id);
    await recordAudit(request, audit, { action: "mfg_lay.cancelled", objectType: "mfg_lay", objectId: id, after: { number: lay.number } });
    return lay;
  });

  // Safe to repeat: a lay is cut once (the second attempt is refused as already cut).
  app.post("/v1/manufacturing/lays/:id/cut", execute, async (request) => {
    const { id } = request.params as { id: string };
    const input = parseInput(mfgCutLaySchema, request.body);
    const { tenantId, actor } = actorOf(request);
    const result = await cutting.cutLay(tenantId, id, input, actor);
    await recordAudit(request, audit, {
      action: "mfg_lay.cut",
      objectType: "mfg_lay",
      objectId: id,
      after: { number: result.lay.number, plies: result.lay.cutPlies, pieces: result.lay.pieces, rolls: result.lay.rolls, bundles: result.bundles.length },
    });
    return result;
  });
}
