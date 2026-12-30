import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import {
  actorAndTenant,
  requirePermission,
  requirePrincipal,
  type RequestAuthenticator,
} from "../../platform/auth/context";
import { allowed, phoneAccess } from "../../platform/auth/access";
import { ForbiddenError } from "../../platform/auth/errors";
import { recordAudit } from "../../platform/audit/record";
import type { AuditWriter } from "../../platform/audit/types";
import type { ExportFile, ExportService } from "./service";

/** Each export downloads a CSV file and is recorded in the audit log. */
export function registerExportRoutes(
  app: FastifyInstance,
  options: {
    service: ExportService;
    requestAuth: RequestAuthenticator;
    audit: AuditWriter;
    /** The orders list's own filters, so a file holds what the list shows. */
    ordersFilter: (query: Record<string, unknown>, params: unknown[]) => string[];
  },
): void {
  const { service, requestAuth, audit, ordersFilter } = options;

  const send = async (
    request: FastifyRequest,
    reply: FastifyReply,
    file: ExportFile,
    filters: Record<string, unknown> = {},
  ): Promise<string> => {
    const { actor } = actorAndTenant(requirePrincipal(request));
    await recordAudit(request, audit, {
      action: "export.created",
      objectType: "export",
      objectId: file.resource,
      after: { resource: file.resource, rowCount: file.rowCount, by: actor.id, columns: file.csv.split("\n", 1)[0]!.replace(/^\uFEFF/, "").trim(), ...(Object.keys(filters).length > 0 ? { filters } : {}) },
    });
    reply.header("content-type", "text/csv; charset=utf-8");
    reply.header(
      "content-disposition",
      `attachment; filename="${file.filename}"`,
    );
    reply.header("cache-control", "no-store");
    return file.csv;
  };

  app.get(
    "/v1/exports/orders.csv",
    { preHandler: requirePermission(requestAuth, "orders:read") },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!allowed(principal, "orders:export", "orders:read")) throw new ForbiddenError("orders:export");
      const query = request.query as Record<string, unknown>;
      const file = await service.exportOrders(actorAndTenant(principal).tenantId, phoneAccess(principal) === "full", (params) => ordersFilter(query, params));
      // A search may hold a customer's name or phone: the audit log says that there was one, not what it was.
      return send(request, reply, file, { ...query, ...(query.q ? { q: "(search)" } : {}) });
    },
  );

  app.get(
    "/v1/exports/products.csv",
    { preHandler: requirePermission(requestAuth, "products:read") },
    async (request, reply) => {
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      return send(request, reply, await service.exportProducts(tenantId));
    },
  );

  app.get(
    "/v1/exports/inventory.csv",
    { preHandler: requirePermission(requestAuth, "inventory:read") },
    async (request, reply) => {
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      return send(request, reply, await service.exportInventory(tenantId));
    },
  );

  app.get(
    "/v1/exports/customers.csv",
    { preHandler: requirePermission(requestAuth, "customers:read") },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!allowed(principal, "customers:export", "customers:read")) throw new ForbiddenError("customers:export");
      return send(request, reply, await service.exportCustomers(actorAndTenant(principal).tenantId, phoneAccess(principal) === "full"));
    },
  );
}
