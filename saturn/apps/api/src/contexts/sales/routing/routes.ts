import { requirePermission } from "../../platform/auth/context";
import { routeActor as actor } from "../../platform/auth/route-helpers";
import type { FastifyInstance } from "fastify";
import type { RequestAuthenticator } from "../../platform/auth/context";
import { RoutingService } from "./service";

export interface RoutingRouteDeps {
  requestAuth: RequestAuthenticator;
  routing: RoutingService;
}

export function registerRoutingRoutes(
  app: FastifyInstance,
  deps: RoutingRouteDeps,
): void {
  const { requestAuth, routing } = deps;

  // ---- Routing -------------------------------------------------------------
  app.get(
    "/v1/routing/preview",
    { preHandler: requirePermission(requestAuth, "orders:read") },
    async (request) => {
      const { tenantId } = actor(request);
      const query = request.query as { order_id?: string; orderId?: string };
      const orderId = query.order_id ?? query.orderId ?? "";
      return routing.preview(tenantId, orderId);
    },
  );
}
