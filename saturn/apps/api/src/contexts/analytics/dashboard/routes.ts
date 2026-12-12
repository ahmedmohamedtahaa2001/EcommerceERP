import type { FastifyInstance } from "fastify";

import {
  actorAndTenant,
  requirePermission,
  requirePrincipal,
  type RequestAuthenticator,
} from "../../platform/auth/context";
import type { DashboardService } from "./service";

/**
 * GET /v1/dashboard/attention — orders to confirm / to ship / on hold and open
 *   problems, longest-waiting first (anyone who reads orders).
 * GET /v1/dashboard/setup — the setup checklist (owners: settings:write).
 */
export function registerDashboardRoutes(
  app: FastifyInstance,
  options: { dashboard: DashboardService; requestAuth: RequestAuthenticator },
): void {
  app.get(
    "/v1/dashboard/today",
    { preHandler: requirePermission(options.requestAuth, "orders:read") },
    async (request) => {
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      return options.dashboard.today(tenantId);
    },
  );

  app.get(
    "/v1/dashboard/attention",
    { preHandler: requirePermission(options.requestAuth, "orders:read") },
    async (request) => {
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      return options.dashboard.attention(tenantId);
    },
  );
  app.get(
    "/v1/dashboard/setup",
    { preHandler: requirePermission(options.requestAuth, "settings:write") },
    async (request) => {
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      return options.dashboard.checklist(tenantId);
    },
  );
}
