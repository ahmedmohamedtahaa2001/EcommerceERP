import { requirePermission } from "../../platform/auth/context";
import { recordAudit } from "../../platform/audit/record";
import { routeActor as actor } from "../../platform/auth/route-helpers";
import type { AuditWriter } from "../../platform/audit/types";
import type { FastifyInstance } from "fastify";
import type { RequestAuthenticator } from "../../platform/auth/context";
import { SettlementService } from "./service";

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
  app.get(
    "/v1/settlements/report",
    { preHandler: requirePermission(requestAuth, "finance:read") },
    async (request) => {
      const { tenantId } = actor(request);
      const q = (request.query ?? {}) as { from?: string; to?: string };
      const today = new Date().toISOString().slice(0, 10);
      const monthAgo = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);
      const valid = (d: string | undefined) => (d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : undefined);
      return settlements.report(tenantId, { from: valid(q.from) ?? monthAgo, to: valid(q.to) ?? today });
    },
  );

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
