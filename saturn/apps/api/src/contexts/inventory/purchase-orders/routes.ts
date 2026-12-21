import { actorAndTenant, requirePermission, requirePrincipal } from "../../platform/auth/context";
import { recordAudit } from "../../platform/audit/record";
import { paginationOf, toPage } from "../../platform/platform/list-contract";
import { routeTenantId as tenantOf } from "../../platform/auth/route-helpers";
import type { AuditWriter } from "../../platform/audit/types";
import type { FastifyInstance } from "fastify";
import type { RequestAuthenticator } from "../../platform/auth/context";
import { ScorecardService } from "../../analytics/scorecards/service";
import { SourcingService } from "../suppliers/service";
import type { ReceivingService } from "../receiving/service";

export interface PurchasingRouteDeps {
  requestAuth: RequestAuthenticator;
  audit: AuditWriter;
  sourcing: SourcingService;
  scorecards: ScorecardService;
  /** When present, received goods are booked into stock (quarantine) through a receipt. */
  receiving?: ReceivingService;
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

  app.post(
    "/v1/suppliers/:id/products",
    { preHandler: requirePermission(requestAuth, "settings:write") },
    async (request) => {
      const { id } = request.params as { id: string };
      const tenantId = tenantOf(request);
      const body = (request.body ?? {}) as { skus?: unknown };
      const skus = Array.isArray(body.skus) ? body.skus.map(String) : [];
      const result = await sourcing.linkProducts(tenantId, id, skus);
      await recordAudit(request, audit, {
        action: "supplier.products_linked",
        objectType: "supplier",
        objectId: id,
        after: result,
      });
      return result;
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
      const { actor, tenantId } = actorAndTenant(requirePrincipal(request));
      const body = (request.body ?? {}) as Record<string, unknown>;
      const po = await sourcing.createPurchaseOrder(tenantId, {
        supplierId: String(body.supplierId ?? ""),
        createdBy: actor.kind === "user" ? actor.id : null,
        ...(body.currency !== undefined ? { currency: body.currency } : {}),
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
    async (request, reply) => {
      const { id, lineId } = request.params as { id: string; lineId: string };
      const { actor, tenantId } = actorAndTenant(requirePrincipal(request));
      const body = (request.body ?? {}) as Record<string, unknown>;
      const quantity = Number(body.quantity ?? 0);
      const locationId = typeof body.locationId === "string" ? body.locationId : "";
      if (deps.receiving && !locationId) {
        reply.status(422);
        return { error: "Choose the location the goods arrived at." };
      }
      const detail = await sourcing.getPurchaseOrder(tenantId, id);
      const line = detail.lines.find((l) => l.id === lineId);
      // Count it on the PO first: this refuses receiving more than was ordered.
      const po = await sourcing.receiveLine(tenantId, { poId: id, poLineId: lineId, quantity });
      // Then book the goods: a receipt puts them in quarantine at the location,
      // where they're released to sellable stock by scanning SKU and shelf.
      let receiptId: string | null = null;
      if (deps.receiving && line) {
        const receipt = await deps.receiving.createReceipt(
          tenantId,
          {
            locationId,
            poId: id,
            lines: [{ variantId: line.variantId, sku: line.sku ?? "", expectedQty: line.quantity, receivedQty: quantity }],
          },
          { type: actor.kind === "user" ? "user" : "api_key", id: actor.id },
        );
        receiptId = receipt.receipt.id;
      }
      await recordAudit(request, audit, {
        action: "purchase_order.received",
        objectType: "purchase_order",
        objectId: id,
        after: { ...po, receiptId, quantity, locationId },
      });
      return { ...po, receiptId };
    },
  );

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
