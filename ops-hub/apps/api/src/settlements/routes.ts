import { requirePermission } from "../auth/context";
import { recordAudit } from "../audit/record";
import { routeActor as actor } from "../auth/route-helpers";
import type { AuditWriter } from "../audit/types";
import type { FastifyInstance } from "fastify";
import type { RequestAuthenticator } from "../auth/context";
import { SettlementService } from "../settlements/service";

export interface SettlementsRouteDeps {
  requestAuth: RequestAuthenticator;
  audit: AuditWriter;
  settlements: SettlementService;
}

export function registerSettlementRoutes(
  app: FastifyInstance,
  deps: SettlementsRouteDeps,
): void {
  const { requestAuth, audit, settlements } = deps;

  // ---- Settlement ----------------------------------------------------------
  app.post(
    "/v1/settlements/import",
    { preHandler: requirePermission(requestAuth, "reports:read") },
    async (request, reply) => {
      const { tenantId } = actor(request);
      const body = (request.body ?? {}) as Record<string, unknown>;
      const result = await settlements.importFile(tenantId, {
        content: String(body.content ?? ""),
        carrier: String(body.carrier ?? ""),
      });
      await recordAudit(request, audit, {
        action: "settlement.imported",
        objectType: "settlement_file",
        objectId: result.fileId,
        after: result,
      });
      reply.status(201);
      return result;
    },
  );
}
