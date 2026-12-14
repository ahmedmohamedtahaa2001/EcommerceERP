import { mfgDemandFromOrderSchema, mfgDemandInputSchema } from "@saturn/contracts";
import type { FastifyInstance } from "fastify";

import { recordAudit } from "../../platform/audit/record";
import type { AuditWriter } from "../../platform/audit/types";
import { actorAndTenant, requirePermission, requirePrincipal, type RequestAuthenticator } from "../../platform/auth/context";
import { routeTenantId as tenantOf } from "../../platform/auth/route-helpers";
import { parseInput } from "../engineering/errors";
import type { PlanningService } from "./service";

export interface PlanningRouteDeps {
  requestAuth: RequestAuthenticator;
  audit: AuditWriter;
  planning: PlanningService;
}

/** Production demand and the planning board. */
export function registerPlanningRoutes(app: FastifyInstance, deps: PlanningRouteDeps): void {
  const { requestAuth, audit, planning } = deps;
  const read = { preHandler: requirePermission(requestAuth, "manufacturing:read") };
  const write = { preHandler: requirePermission(requestAuth, "manufacturing:write") };

  app.get("/v1/manufacturing/demands", read, async (request) => {
    const q = request.query as { status?: string; variantId?: string; productId?: string };
    return {
      demands: await planning.listDemands(tenantOf(request), {
        ...(q.status ? { status: q.status } : {}),
        ...(q.variantId ? { variantId: q.variantId } : {}),
        ...(q.productId ? { productId: q.productId } : {}),
      }),
    };
  });

  app.post("/v1/manufacturing/demands", write, async (request, reply) => {
    const input = parseInput(mfgDemandInputSchema, request.body);
    const { actor, tenantId } = actorAndTenant(requirePrincipal(request));
    const demand = await planning.createDemand(tenantId, input, { id: actor.id });
    await recordAudit(request, audit, { action: "mfg_demand.created", objectType: "mfg_demand", objectId: demand.id, after: demand });
    reply.status(201);
    return demand;
  });

  app.post("/v1/manufacturing/demands/from-order", write, async (request, reply) => {
    const input = parseInput(mfgDemandFromOrderSchema, request.body);
    const { actor, tenantId } = actorAndTenant(requirePrincipal(request));
    const demands = await planning.createFromOrder(tenantId, input, { id: actor.id });
    await recordAudit(request, audit, {
      action: "mfg_demand.created_from_order",
      objectType: "order",
      objectId: demands[0]?.orderId ?? input.orderId ?? null,
      after: { demands: demands.map((d) => ({ id: d.id, number: d.number, sku: d.sku, quantity: d.quantity })) },
    });
    reply.status(201);
    return { demands };
  });

  app.post("/v1/manufacturing/demands/:id/cancel", write, async (request) => {
    const { id } = request.params as { id: string };
    const demand = await planning.cancelDemand(tenantOf(request), id);
    await recordAudit(request, audit, { action: "mfg_demand.cancelled", objectType: "mfg_demand", objectId: id, after: demand });
    return demand;
  });

  app.get("/v1/manufacturing/planning", read, async (request) => ({
    rows: await planning.planningBoard(tenantOf(request)),
  }));
}
