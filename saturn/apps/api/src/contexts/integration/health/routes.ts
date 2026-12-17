import type { FastifyInstance } from "fastify";

import {
  actorAndTenant,
  requirePermission,
  requirePrincipal,
  type RequestAuthenticator,
} from "../../platform/auth/context";
import type { IntegrationHealthService } from "./service";

/** Read-only: whether the Shopify and Bosta links are working, and what is stuck. */
export function registerIntegrationHealthRoutes(
  app: FastifyInstance,
  options: { health: IntegrationHealthService; requestAuth: RequestAuthenticator },
): void {
  app.get(
    "/v1/integrations/health",
    { preHandler: requirePermission(options.requestAuth, "settings:read") },
    async (request) => {
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      return options.health.read(tenantId);
    },
  );
}
