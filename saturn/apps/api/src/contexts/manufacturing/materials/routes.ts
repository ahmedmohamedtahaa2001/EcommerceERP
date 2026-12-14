import { mfgMaterialIssueSchema, mfgMaterialReceiptSchema, mfgRollUpdateSchema } from "@saturn/contracts";
import type { FastifyInstance, FastifyRequest } from "fastify";

import { recordAudit } from "../../platform/audit/record";
import type { AuditWriter } from "../../platform/audit/types";
import { actorAndTenant, requirePermission, requirePrincipal, type RequestAuthenticator } from "../../platform/auth/context";
import { routeTenantId as tenantOf } from "../../platform/auth/route-helpers";
import { parseInput } from "../engineering/errors";
import type { MaterialsActor, MaterialsService } from "./service";

export interface MaterialsRouteDeps {
  requestAuth: RequestAuthenticator;
  audit: AuditWriter;
  materials: MaterialsService;
}

function actorOf(request: FastifyRequest): { tenantId: string; actor: MaterialsActor } {
  const { actor, tenantId } = actorAndTenant(requirePrincipal(request));
  return { tenantId, actor: { id: actor.id, isUser: actor.kind === "user" } };
}

/** The materials store: store locations, fabric rolls, and issuing materials to manufacturing orders. */
export function registerMaterialsRoutes(app: FastifyInstance, deps: MaterialsRouteDeps): void {
  const { requestAuth, audit, materials } = deps;
  const read = { preHandler: requirePermission(requestAuth, "manufacturing:read") };
  const store = { preHandler: requirePermission(requestAuth, "manufacturing:materials") };

  app.get("/v1/manufacturing/store-locations", read, async (request) => ({
    locations: await materials.listLocations(tenantOf(request)),
  }));

  app.get("/v1/manufacturing/materials/:id/stock", read, async (request) => {
    const { id } = request.params as { id: string };
    return materials.materialStock(tenantOf(request), id);
  });

  // Safe to repeat: the body's idempotencyKey (one per form) records the receipt once.
  app.post("/v1/manufacturing/materials/:id/receipts", store, async (request, reply) => {
    const { id } = request.params as { id: string };
    const input = parseInput(mfgMaterialReceiptSchema, request.body);
    const { tenantId, actor } = actorOf(request);
    const result = await materials.receive(tenantId, id, input, actor);
    if (!result.replayed) {
      await recordAudit(request, audit, {
        action: "mfg_material.received",
        objectType: "mfg_material",
        objectId: id,
        after: { locationId: input.locationId, quantity: input.quantity, rollId: result.roll?.id ?? null, rollCode: input.roll?.rollCode ?? null },
      });
    }
    reply.status(result.replayed ? 200 : 201);
    return result;
  });

  app.get("/v1/manufacturing/rolls", read, async (request) => {
    const q = request.query as { materialId?: string; status?: string; search?: string };
    return {
      rolls: await materials.listRolls(tenantOf(request), {
        ...(q.materialId ? { materialId: q.materialId } : {}),
        ...(q.status ? { status: q.status } : {}),
        ...(q.search ? { search: q.search } : {}),
      }),
    };
  });

  app.patch("/v1/manufacturing/rolls/:id", store, async (request) => {
    const { id } = request.params as { id: string };
    const input = parseInput(mfgRollUpdateSchema, request.body);
    const { tenantId, actor } = actorOf(request);
    const roll = await materials.updateRoll(tenantId, id, input, actor);
    await recordAudit(request, audit, {
      action: "mfg_roll.updated",
      objectType: "mfg_roll",
      objectId: id,
      after: { status: roll.status, balance: roll.balance, reason: input.reason ?? null },
    });
    return roll;
  });

  app.get("/v1/manufacturing/orders/:id/material-issues", read, async (request) => {
    const { id } = request.params as { id: string };
    return { issues: await materials.listIssues(tenantOf(request), id) };
  });

  // Safe to repeat: the body's idempotencyKey (one per form) records the issue once.
  app.post("/v1/manufacturing/orders/:id/material-issues", store, async (request, reply) => {
    const { id } = request.params as { id: string };
    const input = parseInput(mfgMaterialIssueSchema, request.body);
    const { tenantId, actor } = actorOf(request);
    const issue = await materials.move(tenantId, id, input, actor);
    await recordAudit(request, audit, {
      action: input.kind === "issue" ? "mfg_material.issued" : "mfg_material.returned",
      objectType: "mfg_order",
      objectId: id,
      after: issue,
    });
    reply.status(201);
    return issue;
  });
}
