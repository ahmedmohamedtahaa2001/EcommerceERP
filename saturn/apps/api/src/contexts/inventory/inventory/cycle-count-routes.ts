import { requirePermission } from "../../platform/auth/context";
import { recordAudit } from "../../platform/audit/record";
import { routeActor as actor } from "../../platform/auth/route-helpers";
import type { AuditWriter } from "../../platform/audit/types";
import { CycleCountGenerator } from "./cycle-count-generator";
import type { FastifyInstance } from "fastify";
import { ReceivingService } from "../receiving/service";
import type { RequestAuthenticator } from "../../platform/auth/context";

export interface CycleCountRouteDeps {
  requestAuth: RequestAuthenticator;
  audit: AuditWriter;
  receiving: ReceivingService;
  cycleCounts: CycleCountGenerator;
}

export function registerCycleCountRoutes(
  app: FastifyInstance,
  deps: CycleCountRouteDeps,
): void {
  const { requestAuth, audit, receiving, cycleCounts } = deps;

  app.get(
    "/v1/cycle-counts",
    { preHandler: requirePermission(requestAuth, "inventory:read") },
    async (request) => {
      const { tenantId } = actor(request);
      const query = request.query as { status?: string; locationId?: string };
      return {
        cycleCounts: await receiving.listCycleCounts(tenantId, {
          ...(query.status !== undefined ? { status: query.status } : {}),
          ...(query.locationId !== undefined
            ? { locationId: query.locationId }
            : {}),
        }),
      };
    },
  );

  app.post(
    "/v1/cycle-counts/:id/count",
    { preHandler: requirePermission(requestAuth, "inventory:write") },
    async (request) => {
      const { id } = request.params as { id: string };
      const { tenantId } = actor(request);
      const body = (request.body ?? {}) as Record<string, unknown>;
      const result = await receiving.submitCycleCount(tenantId, {
        cycleCountId: id,
        countedQty: Number(body.countedQty ?? -1),
      });
      await recordAudit(request, audit, {
        action: "cycle_count.submitted",
        objectType: "cycle_count",
        objectId: id,
        after: result,
      });
      return result;
    },
  );

  app.post(
    "/v1/cycle-counts/:id/approve",
    { preHandler: requirePermission(requestAuth, "inventory:write") },
    async (request) => {
      const { id } = request.params as { id: string };
      const { tenantId, actor: who } = actor(request);
      const result = await receiving.approveCycleCount(
        tenantId,
        id,
        who.id,
        who,
      );
      await recordAudit(request, audit, {
        action: "cycle_count.approved",
        objectType: "cycle_count",
        objectId: id,
        after: result,
      });
      return result;
    },
  );

  app.post(
    "/v1/cycle-counts/generate",
    { preHandler: requirePermission(requestAuth, "inventory:write") },
    async (request) => {
      const { tenantId } = actor(request);
      const body = (request.body ?? {}) as Record<string, unknown>;
      const result = await cycleCounts.generate(
        tenantId,
        String(body.locationId ?? ""),
      );
      await recordAudit(request, audit, {
        action: "cycle_count.generated",
        objectType: "location",
        objectId: String(body.locationId ?? ""),
        after: result,
      });
      return result;
    },
  );
}
