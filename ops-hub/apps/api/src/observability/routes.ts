import type { FastifyInstance } from "fastify";

import {
  actorAndTenant,
  requirePermission,
  requirePrincipal,
  type RequestAuthenticator,
} from "../auth/context";
import type { RequestMetrics } from "./request-metrics";
import type { ModuleAnalyticsService } from "./module-analytics";

/** System performance (requests, errors, latency, backlogs) and module analysis. */
export function registerObservabilityRoutes(
  app: FastifyInstance,
  options: {
    metrics: RequestMetrics;
    analytics: ModuleAnalyticsService;
    requestAuth: RequestAuthenticator;
    startedAt: Date;
  },
): void {
  const { metrics, analytics, requestAuth, startedAt } = options;

  app.get(
    "/v1/system/performance",
    { preHandler: requirePermission(requestAuth, "reports:read") },
    async (request) => {
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      const summary = await analytics.summary(tenantId);
      const backlog = summary.backlog;
      return {
        process: {
          startedAt: startedAt.toISOString(),
          uptimeSeconds: Math.round((Date.now() - startedAt.getTime()) / 1000),
          note: "Request figures are in memory for this process and reset on restart.",
        },
        requests: metrics.totals(),
        routes: metrics.snapshot().slice(0, 50),
        backlog,
        health: summary.health,
      };
    },
  );

  app.get(
    "/v1/analytics/modules",
    { preHandler: requirePermission(requestAuth, "reports:read") },
    async (request) => {
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      return analytics.summary(tenantId);
    },
  );
}
