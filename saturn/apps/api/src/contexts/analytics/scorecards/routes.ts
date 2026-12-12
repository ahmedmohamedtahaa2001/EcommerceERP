import { requirePermission } from "../../platform/auth/context";
import { routeTenantId as tenantOf } from "../../platform/auth/route-helpers";
import type { FastifyInstance } from "fastify";
import type { RequestAuthenticator } from "../../platform/auth/context";
import { ScorecardService } from "./service";

export interface ScorecardRouteDeps {
  requestAuth: RequestAuthenticator;
  scorecards: ScorecardService;
}

export function registerScorecardRoutes(
  app: FastifyInstance,
  deps: ScorecardRouteDeps,
): void {
  const { requestAuth, scorecards } = deps;

  app.get(
    "/v1/suppliers/:id/scorecard",
    { preHandler: requirePermission(requestAuth, "reports:read") },
    async (request) => {
      const { id } = request.params as { id: string };
      const tenantId = tenantOf(request);
      const query = request.query as { start?: string; end?: string };
      const end = query.end ? new Date(query.end) : new Date();
      const start = query.start
        ? new Date(query.start)
        : new Date(end.getTime() - 30 * 24 * 3600 * 1000);
      return scorecards.supplierScorecard(tenantId, id, { start, end });
    },
  );

  app.get(
    "/v1/carriers/:carrier/scorecard",
    { preHandler: requirePermission(requestAuth, "reports:read") },
    async (request) => {
      const { carrier } = request.params as { carrier: string };
      const tenantId = tenantOf(request);
      const query = request.query as {
        governorate?: string;
        service?: string;
        start?: string;
        end?: string;
      };
      const end = query.end ? new Date(query.end) : new Date();
      const start = query.start
        ? new Date(query.start)
        : new Date(end.getTime() - 30 * 24 * 3600 * 1000);
      return scorecards.carrierScorecard(tenantId, {
        carrier,
        governorateCode: query.governorate ?? "C",
        ...(query.service !== undefined ? { service: query.service } : {}),
        period: { start, end },
      });
    },
  );
}
