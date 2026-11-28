import { requirePermission } from "../auth/context";
import { recordAudit } from "../audit/record";
import { riskThresholds } from "../settings/service";
import { routeActor as actor } from "../auth/route-helpers";
import type { AuditWriter } from "../audit/types";
import { CodService } from "../risk/service";
import type { FastifyInstance } from "fastify";
import type { RequestAuthenticator } from "../auth/context";
import { RiskGateService } from "../risk/gate-service";
import { TenantSettingsService } from "../settings/service";

export interface RiskRouteDeps {
  requestAuth: RequestAuthenticator;
  audit: AuditWriter;
  cod: CodService;
  riskGate: RiskGateService;
  settings: TenantSettingsService;
}

export function registerRiskRoutes(
  app: FastifyInstance,
  deps: RiskRouteDeps,
): void {
  const { requestAuth, audit, cod, riskGate, settings } = deps;

  app.get(
    "/v1/orders/:id/risk-score",
    { preHandler: requirePermission(requestAuth, "orders:read") },
    async (request) => {
      const { id } = request.params as { id: string };
      const { tenantId } = actor(request);
      const existing = await cod.getLatestScore(tenantId, id);
      return existing ?? cod.scoreOrder(tenantId, id);
    },
  );

  app.post(
    "/v1/orders/:id/risk-gate",
    { preHandler: requirePermission(requestAuth, "orders:write") },
    async (request) => {
      const { id } = request.params as { id: string };
      const { tenantId } = actor(request);
      const thresholds = await riskThresholds(settings, tenantId);
      const decision = await riskGate.gate(tenantId, id, { thresholds });
      await recordAudit(request, audit, {
        action: "order.risk_gated",
        objectType: "order",
        objectId: id,
        after: decision,
      });
      return decision;
    },
  );
}
