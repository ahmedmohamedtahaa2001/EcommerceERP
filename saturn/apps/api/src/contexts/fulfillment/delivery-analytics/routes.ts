import type { FastifyInstance } from "fastify";

import { requirePermission, type RequestAuthenticator } from "../../platform/auth/context";
import { actorAndTenant, requirePrincipal } from "../../platform/auth/context";
import type { DeliveryAnalyticsService } from "./service";

const DAY_MS = 24 * 3600 * 1000;

/** GET /v1/analytics/delivery?from=&to= (MR-09, MR-10). Defaults to 30 days. */
export function registerDeliveryAnalyticsRoutes(
  app: FastifyInstance,
  options: { analytics: DeliveryAnalyticsService; requestAuth: RequestAuthenticator },
): void {
  app.get(
    "/v1/analytics/delivery",
    { preHandler: requirePermission(options.requestAuth, "orders:read") },
    async (request, reply) => {
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      const query = request.query as { from?: string; to?: string };
      const to = query.to ? new Date(query.to) : new Date();
      const from = query.from ? new Date(query.from) : new Date(to.getTime() - 30 * DAY_MS);
      if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || from >= to) {
        reply.status(422);
        return { error: "from and to must be valid dates with from before to." };
      }
      return options.analytics.kpis(tenantId, { from, to });
    },
  );
}
