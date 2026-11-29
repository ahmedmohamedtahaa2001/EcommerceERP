import type { FastifyInstance } from "fastify";

import {
  actorAndTenant,
  requirePermission,
  requirePrincipal,
  type RequestAuthenticator,
} from "../../auth/context";
import { recordAudit } from "../../audit/record";
import type { AuditWriter } from "../../audit/types";
import type { ShopifyProductSync } from "./product-sync";
import type { ShopifyOrderBackfill } from "./order-backfill";
import type { ShopifyStockSync } from "./stock-sync";
import {
  ShopifyImportNotFoundError,
  ShopifyNotConnectedError,
  ShopifySettingsError,
  type ShopifyService,
} from "./service";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function header(value: string | string[] | undefined): string {
  return typeof value === "string" ? value : "";
}

export function registerShopifyRoutes(
  app: FastifyInstance,
  options: {
    service: ShopifyService;
    requestAuth: RequestAuthenticator;
    audit: AuditWriter;
    productSync?: ShopifyProductSync;
    orderBackfill?: ShopifyOrderBackfill;
    stockSync?: ShopifyStockSync;
  },
): void {
  const { service, requestAuth, audit, productSync, orderBackfill, stockSync } = options;

  /**
   * Shopify `orders/create` webhook. Public, but every call must carry a
   * valid signature from the connected store. Orders that can't be imported
   * are still acknowledged (and logged as failed) so Shopify doesn't retry
   * them for two days and then switch the webhook off.
   */
  app.post("/v1/webhooks/shopify/:tenantId/orders", async (request, reply) => {
    const { tenantId } = request.params as { tenantId: string };
    if (!UUID_PATTERN.test(tenantId)) {
      reply.status(404);
      return { error: "unknown business" };
    }
    const outcome = await service.receiveWebhook(
      tenantId,
      {
        hmac: header(request.headers["x-shopify-hmac-sha256"]),
        shopDomain: header(request.headers["x-shopify-shop-domain"]),
        topic: header(request.headers["x-shopify-topic"]),
      },
      request.rawBody ?? "",
    );
    switch (outcome.kind) {
      case "not-connected":
        reply.status(404);
        return { error: "no Shopify store is connected" };
      case "bad-signature":
        reply.status(401);
        return { error: "invalid signature" };
      case "ignored":
        return { ok: true, ignored: outcome.topic };
      case "processed":
        await recordAudit(
          request,
          audit,
          {
            action:
              outcome.import.status === "imported"
                ? "shopify.order_imported"
                : "shopify.order_import_failed",
            objectType: "shopify_order_import",
            objectId: outcome.import.id,
            after: outcome.import,
          },
          { tenantId, actorType: "system", actorId: null },
        );
        return {
          ok: true,
          status: outcome.import.status,
          orderId: outcome.import.orderId,
        };
    }
  });

  app.get(
    "/v1/integrations/shopify",
    { preHandler: requirePermission(requestAuth, "settings:read") },
    async (request) => {
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      const connection = await service.getConnection(tenantId);
      return {
        connection,
        webhookPath: `/v1/webhooks/shopify/${tenantId}/orders`,
      };
    },
  );

  app.put(
    "/v1/integrations/shopify",
    { preHandler: requirePermission(requestAuth, "settings:write") },
    async (request) => {
      const body = request.body;
      if (typeof body !== "object" || body === null || Array.isArray(body)) {
        throw new ShopifySettingsError("A JSON object body is required.");
      }
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      const before = await service.getConnection(tenantId);
      const after = await service.saveConnection(
        tenantId,
        body as {
          shopDomain?: unknown;
          webhookSecret?: unknown;
          active?: unknown;
          adminAuth?: unknown;
        },
      );
      await recordAudit(request, audit, {
        action: before ? "shopify.connection_updated" : "shopify.connected",
        objectType: "shopify_connection",
        objectId: tenantId,
        before,
        after,
      });
      return { connection: after };
    },
  );

  app.post(
    "/v1/integrations/shopify/test-connection",
    { preHandler: requirePermission(requestAuth, "settings:write") },
    async (request) => {
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      const result = await service.testConnection(tenantId);
      await recordAudit(request, audit, {
        action: "shopify.admin_connection_tested",
        objectType: "shopify_connection",
        objectId: tenantId,
        after: result,
      });
      return result;
    },
  );

  app.delete(
    "/v1/integrations/shopify",
    { preHandler: requirePermission(requestAuth, "settings:write") },
    async (request, reply) => {
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      const before = await service.getConnection(tenantId);
      if (!(await service.deleteConnection(tenantId))) {
        throw new ShopifyNotConnectedError();
      }
      await recordAudit(request, audit, {
        action: "shopify.disconnected",
        objectType: "shopify_connection",
        objectId: tenantId,
        before,
      });
      reply.status(204);
      return null;
    },
  );

  app.get(
    "/v1/integrations/shopify/imports",
    { preHandler: requirePermission(requestAuth, "orders:read") },
    async (request) => {
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      const { status } = request.query as { status?: string };
      return {
        imports: await service.listImports(tenantId, status ? { status } : {}),
      };
    },
  );

  app.post(
    "/v1/integrations/shopify/imports/:id/retry",
    { preHandler: requirePermission(requestAuth, "orders:write") },
    async (request) => {
      const { id } = request.params as { id: string };
      if (!UUID_PATTERN.test(id)) throw new ShopifyImportNotFoundError();
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      const result = await service.retryImport(tenantId, id);
      await recordAudit(request, audit, {
        action: "shopify.import_retried",
        objectType: "shopify_order_import",
        objectId: id,
        after: result,
      });
      return result;
    },
  );

  /** Full two-way product sync with the connected store. */
  app.post(
    "/v1/integrations/shopify/product-sync",
    { preHandler: requirePermission(requestAuth, "products:write") },
    async (request, reply) => {
      if (!productSync) {
        reply.status(503);
        return { error: "product sync is not configured" };
      }
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      const report = await productSync.runFullSync(tenantId);
      await recordAudit(request, audit, {
        action: "shopify.product_sync_run",
        objectType: "shopify_product_sync",
        objectId: report.runId,
        after: { status: report.status, fetched: report.fetched, error: report.error },
      });
      return report;
    },
  );

  /** Pushes one ERP product to Shopify now (used by automations on each change). */
  app.post(
    "/v1/integrations/shopify/products/:id/push",
    { preHandler: requirePermission(requestAuth, "products:write") },
    async (request, reply) => {
      if (!productSync) {
        reply.status(503);
        return { error: "product sync is not configured" };
      }
      const { id } = request.params as { id: string };
      if (!UUID_PATTERN.test(id)) {
        reply.status(404);
        return { error: "unknown product" };
      }
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      const report = await productSync.pushProduct(tenantId, id);
      await recordAudit(request, audit, {
        action: "shopify.product_pushed",
        objectType: "product",
        objectId: id,
        after: report,
      });
      if (report === null) {
        reply.status(409);
        return { error: "the Shopify store is not connected" };
      }
      return report;
    },
  );

  /** Imports the store's existing orders into the ERP (safe to rerun). */
  app.post(
    "/v1/integrations/shopify/orders/backfill",
    { preHandler: requirePermission(requestAuth, "orders:write") },
    async (request, reply) => {
      if (!orderBackfill) {
        reply.status(503);
        return { error: "order import is not configured" };
      }
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      const report = await orderBackfill.run(tenantId);
      await recordAudit(request, audit, {
        action: "shopify.orders_backfilled",
        objectType: "shopify_connection",
        objectId: tenantId,
        after: report,
      });
      return report;
    },
  );

  /** Mirrors Shopify locations and available stock into SATURN (safe to rerun). */
  app.post(
    "/v1/integrations/shopify/stock/sync",
    { preHandler: requirePermission(requestAuth, "inventory:write") },
    async (request, reply) => {
      if (!stockSync) {
        reply.status(503);
        return { error: "stock sync is not configured" };
      }
      const { actor, tenantId } = actorAndTenant(requirePrincipal(request));
      const report = await stockSync.run(tenantId, actor.kind === "user" ? actor.id : null);
      await recordAudit(request, audit, {
        action: "shopify.stock_synced",
        objectType: "shopify_connection",
        objectId: tenantId,
        after: report,
      });
      return report;
    },
  );

  app.get(
    "/v1/integrations/shopify/product-syncs",
    { preHandler: requirePermission(requestAuth, "products:read") },
    async (request) => {
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      if (!productSync) return { runs: [] };
      return { runs: await productSync.listRuns(tenantId) };
    },
  );
}
