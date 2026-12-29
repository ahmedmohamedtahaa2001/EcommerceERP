import type { FastifyInstance } from "fastify";

import {
  actorAndTenant,
  requirePermission,
  requirePrincipal,
  type RequestAuthenticator,
} from "../../platform/auth/context";
import { paginationOf, toPage } from "../../platform/platform/list-contract";
import type { ShipmentService } from "./service";

export function registerShipmentRoutes(
  app: FastifyInstance,
  options: {
    service: ShipmentService;
    requestAuth: RequestAuthenticator;
  },
): void {
  const { service, requestAuth } = options;

  // Parcels are created in one place only, /v1/shipping/bosta/bulk-create,
  // which can't make two for one order.
  app.get(
    "/v1/shipments",
    { preHandler: requirePermission(requestAuth, "orders:read") },
    async (request) => {
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      const query = request.query as { orderId?: string; status?: string };
      const { limit, cursor } = paginationOf(request);
      const rows = await service.list(tenantId, {
        ...(query.orderId !== undefined ? { orderId: query.orderId } : {}),
        ...(query.status !== undefined ? { status: query.status } : {}),
        limit: limit + 1,
        cursor,
      });
      const page = toPage(rows, limit);
      return { shipments: page.items, nextCursor: page.nextCursor };
    },
  );

  app.get(
    "/v1/shipments/:id",
    { preHandler: requirePermission(requestAuth, "orders:read") },
    async (request) => {
      const { id } = request.params as { id: string };
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      return service.getById(tenantId, id);
    },
  );

  app.get(
    "/v1/shipments/tracking/:trackingNumber",
    { preHandler: requirePermission(requestAuth, "orders:read") },
    async (request) => {
      const { trackingNumber } = request.params as { trackingNumber: string };
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      return service.getStatusByTrackingNumber(tenantId, trackingNumber);
    },
  );

  app.get(
    "/v1/shipments/:id/status",
    { preHandler: requirePermission(requestAuth, "orders:read") },
    async (request) => {
      const { id } = request.params as { id: string };
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      return service.getStatus(tenantId, id);
    },
  );
}
