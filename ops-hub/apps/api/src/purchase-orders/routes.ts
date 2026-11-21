import { actorAndTenant, requirePermission, requirePrincipal } from "../auth/context";
import { recordAudit } from "../audit/record";
import { paginationOf, toPage } from "../platform/list-contract";
import { routeTenantId as tenantOf } from "../auth/route-helpers";
import type { AuditWriter } from "../audit/types";
import type { FastifyInstance } from "fastify";
import type { RequestAuthenticator } from "../auth/context";
import { ScorecardService } from "../scorecards/service";
import { SourcingService } from "../suppliers/service";

export interface PurchasingRouteDeps {
  requestAuth: RequestAuthenticator;
  audit: AuditWriter;
  sourcing: SourcingService;
  scorecards: ScorecardService;
}

export function registerPurchasingRoutes(
  app: FastifyInstance,
  deps: PurchasingRouteDeps,
): void {
  const { requestAuth, audit, sourcing, scorecards } = deps;

  app.post(
    "/v1/suppliers",
    { preHandler: requirePermission(requestAuth, "settings:write") },
    async (request, reply) => {
      const tenantId = tenantOf(request);
      const body = (request.body ?? {}) as Record<string, unknown>;
      const supplier = await sourcing.createSupplier(tenantId, {
        name: String(body.name ?? ""),
        contactName: (body.contactName as string) ?? null,
        contactEmail: (body.contactEmail as string) ?? null,
        contactPhone: (body.contactPhone as string) ?? null,
        leadTimeDays: Number(body.leadTimeDays ?? 0),
        moq: Number(body.moq ?? 1),
        paymentTermsDays: Number(body.paymentTermsDays ?? 0),
      });
      await recordAudit(request, audit, {
        action: "supplier.created",
        objectType: "supplier",
        objectId: supplier.id,
        after: supplier,
      });
      reply.status(201);
      return supplier;
    },
  );

  app.get(
    "/v1/suppliers",
    { preHandler: requirePermission(requestAuth, "settings:write") },
    async (request) => {
      const tenantId = tenantOf(request);
      const { limit, cursor } = paginationOf(request);
      const rows = await sourcing.listSuppliers(tenantId, {
        limit: limit + 1,
        cursor,
      });
      const page = toPage(rows, limit);
      return { suppliers: page.items, nextCursor: page.nextCursor };
    },
  );

  app.get(
    "/v1/reorder/suggestions",
    { preHandler: requirePermission(requestAuth, "inventory:read") },
    async (request) => {
      const tenantId = tenantOf(request);
      const query = request.query as { safetyStockDays?: string };
      return {
        suggestions: await sourcing.reorderSuggestions(tenantId, {
          ...(query.safetyStockDays !== undefined
            ? { safetyStockDays: Number(query.safetyStockDays) }
            : {}),
        }),
      };
    },
  );

  app.post(
    "/v1/purchase-orders",
    { preHandler: requirePermission(requestAuth, "inventory:write") },
    async (request, reply) => {
      const tenantId = tenantOf(request);
      const body = (request.body ?? {}) as Record<string, unknown>;
      const po = await sourcing.createPurchaseOrder(tenantId, {
        supplierId: String(body.supplierId ?? ""),
        lines: (body.lines ?? []) as {
          variantId: string;
          quantity: number;
          unitCostMinor: number;
        }[],
      });
      await recordAudit(request, audit, {
        action: "purchase_order.created",
        objectType: "purchase_order",
        objectId: po.id,
        after: po,
      });
      reply.status(201);
      return po;
    },
  );

  app.get(
    "/v1/purchase-orders",
    { preHandler: requirePermission(requestAuth, "inventory:read") },
    async (request) => {
      const tenantId = tenantOf(request);
      const query = request.query as { status?: string };
      const { limit, cursor } = paginationOf(request);
      const rows = await sourcing.listPurchaseOrders(tenantId, {
        ...(query.status !== undefined ? { status: query.status } : {}),
        limit: limit + 1,
        cursor,
      });
      const page = toPage(rows, limit);
      return {
        purchaseOrders: page.items,
        nextCursor: page.nextCursor,
      };
    },
  );

  app.get(
    "/v1/purchase-orders/:id",
    { preHandler: requirePermission(requestAuth, "inventory:read") },
    async (request) => {
      const { id } = request.params as { id: string };
      const tenantId = tenantOf(request);
      return sourcing.getPurchaseOrder(tenantId, id);
    },
  );

  app.post(
    "/v1/purchase-orders/:id/transition",
    { preHandler: requirePermission(requestAuth, "inventory:write") },
    async (request) => {
      const { id } = request.params as { id: string };
      const { actor, tenantId } = actorAndTenant(requirePrincipal(request));
      const body = (request.body ?? {}) as Record<string, unknown>;
      const po = await sourcing.transition(
        tenantId,
        id,
        String(body.status ?? "") as Parameters<typeof sourcing.transition>[2],
        { id: actor.id },
      );
      await recordAudit(request, audit, {
        action: "purchase_order.transitioned",
        objectType: "purchase_order",
        objectId: id,
        after: po,
      });
      return po;
    },
  );

  app.post(
    "/v1/purchase-orders/:id/lines/:lineId/receive",
    { preHandler: requirePermission(requestAuth, "inventory:write") },
    async (request) => {
      const { id, lineId } = request.params as { id: string; lineId: string };
      const tenantId = tenantOf(request);
      const body = (request.body ?? {}) as Record<string, unknown>;
      const po = await sourcing.receiveLine(tenantId, {
        poId: id,
        poLineId: lineId,
        quantity: Number(body.quantity ?? 0),
      });
      await recordAudit(request, audit, {
        action: "purchase_order.received",
        objectType: "purchase_order",
        objectId: id,
        after: po,
      });
      return po;
    },
  );

  // ---- Scorecards ----------------------------------------------------------

  app.post(
    "/v1/purchase-orders/:id/landed-cost",
    { preHandler: requirePermission(requestAuth, "reports:read") },
    async (request) => {
      const { id } = request.params as { id: string };
      const tenantId = tenantOf(request);
      const body = (request.body ?? {}) as Record<string, unknown>;
      const allocations = await scorecards.allocateLandedCost(tenantId, {
        poId: id,
        freightMinor: Number(body.freightMinor ?? 0),
        dutiesMinor: Number(body.dutiesMinor ?? 0),
        surchargesMinor: Number(body.surchargesMinor ?? 0),
        ...(body.basis ? { basis: body.basis as "value" } : {}),
      });
      await recordAudit(request, audit, {
        action: "landed_cost.allocated",
        objectType: "purchase_order",
        objectId: id,
        after: allocations,
      });
      return { allocations };
    },
  );
}
