import { orderWindowSql } from "./contexts/sales/orders/window";
import type { PgOrderRelatedStore } from "./contexts/sales/orders/related-store";
import { randomUUID } from "node:crypto";

import Fastify, {
  type FastifyError,
  type FastifyInstance,
  type FastifyServerOptions,
} from "fastify";

import { registerApiKeyRoutes } from "./contexts/platform/api-keys/routes";
import type { ApiKeyService } from "./contexts/platform/api-keys/service";
import { buildOpenApiDocument } from "@saturn/contracts";
import { registerAuditRoutes } from "./contexts/platform/audit/routes";
import type { AuditReader, AuditWriter } from "./contexts/platform/audit/types";
import { registerAuthRoutes } from "./contexts/platform/auth/routes";
import type { WorkspaceLookup } from "./contexts/platform/auth/workspace";
import { registerCatalogRoutes } from "./contexts/catalog/catalog/routes";
import type { CatalogChangeService } from "./contexts/catalog/catalog/changes";
import type { CatalogImportService } from "./contexts/catalog/catalog/import-service";
import type { CatalogService } from "./contexts/catalog/catalog/service";
import type { AuthProvider } from "./contexts/platform/auth/service";
import { CompositeRequestAuthenticator } from "./contexts/platform/auth/request-authenticator";
import { currentUserId, openRequestScope } from "./infrastructure/supabase/request-context";
import { asPersonEdit } from "./contexts/integration/integrations/shopify/write-guard";
import { registerInventoryRoutes } from "./contexts/inventory/inventory/routes";
import type { InventoryService } from "./contexts/inventory/inventory/service";
import { registerGeoRoutes } from "./contexts/platform/geo/routes";
import { registerStockRoutes } from "./contexts/inventory/stock/routes";
import type { StockService } from "./contexts/inventory/stock/service";
import { registerAvailabilityRoutes } from "./contexts/catalog/availability/routes";
import type { AvailabilityService } from "./contexts/catalog/availability/service";
import { registerReservationRoutes } from "./contexts/inventory/stock/reservation-routes";
import type { ReservationService } from "./contexts/inventory/stock/reservation-service";
import { registerAdjustmentRoutes } from "./contexts/inventory/stock/adjustment-routes";
import type { AdjustmentService } from "./contexts/inventory/stock/adjustment-service";
import { registerMetaRoutes } from "./contexts/platform/meta/routes";
import { maskPhones, maskPhonesInText } from "@saturn/shared";
import { phoneAccessFor } from "./contexts/platform/auth/access";
import type { CancellationService } from "./contexts/sales/orders/cancellation-service";
import { registerOrderRoutes } from "./contexts/sales/orders/routes";
import type { OrderEditService } from "./contexts/sales/orders/edit-service";
import { registerExceptionRoutes } from "./contexts/sales/orders/exception-routes";
import type { ExceptionService } from "./contexts/sales/orders/exception-service";
import { registerShipmentRoutes } from "./contexts/fulfillment/shipments/routes";
import type { ShipmentService } from "./contexts/fulfillment/shipments/service";
import {
  registerShipmentWebhookRoutes,
  type ProcessedEvents,
} from "./contexts/fulfillment/shipments/webhook-routes";
import type { StatusMapping } from "./contexts/fulfillment/shipments/normalize";
import { registerCustomerRoutes } from "./contexts/customers/customers/routes";
import { registerPutawayRoutes } from "./contexts/inventory/putaway/routes";
import { registerExportRoutes } from "./contexts/analytics/exports/routes";
import { registerBulkRoutes } from "./contexts/catalog/bulk/routes";
import { registerUserRoutes } from "./contexts/platform/users/routes";
import type { ProductSalesService } from "./contexts/catalog/catalog/sales";
import { registerPlatformAdminRoutes } from "./contexts/platform/platform-admin/routes";
import type { PlatformAdminService } from "./contexts/platform/platform-admin/service";
import { registerCompanyRoutes } from "./contexts/platform/company/routes";
import type { CompanyService } from "./contexts/platform/company/service";
import { registerShopifyRoutes } from "./contexts/integration/integrations/shopify/routes";
import { registerBostaRoutes } from "./contexts/integration/integrations/bosta/routes";
import { registerWebhookInboxRoutes } from "./contexts/integration/webhook-inbox/routes";
import { registerIntegrationHealthRoutes } from "./contexts/integration/health/routes";
import type { IntegrationHealthService } from "./contexts/integration/health/service";
import type { IntegrationHealthCenterService } from "./contexts/integration/health/center-service";
import type { InboxService as WebhookInboxService } from "./contexts/integration/webhook-inbox/service";
import type { BostaService } from "./contexts/integration/integrations/bosta/service";
import type { ShopifyService } from "./contexts/integration/integrations/shopify/service";
import type { RemovedByPerson, ShopifyProductSync } from "./contexts/integration/integrations/shopify/product-sync";
import type { ShopifyOrderLink } from "./contexts/integration/integrations/shopify/order-link";
import type { ShopifyPendingWrites } from "./contexts/integration/integrations/shopify/pending-writes";
import type { ShopifyOrderBackfill } from "./contexts/integration/integrations/shopify/order-backfill";
import type { ShopifyStockSync } from "./contexts/integration/integrations/shopify/stock-sync";
import { changeTracker, registerSyncRoutes, type SyncWiring } from "./contexts/integration/sync/routes";
import { registerClientErrorRoutes } from "./contexts/platform/client-errors/routes";
import { type CustomerTimelineService, registerCustomerTimelineRoutes } from "./contexts/customers/customers/timeline";
import type { OrderLifecycleService } from "./contexts/sales/orders/lifecycle-service";
import type { UserAdminService } from "./contexts/platform/users/service";
import type { BulkService } from "./contexts/catalog/bulk/service";
import type { ExportService } from "./contexts/analytics/exports/service";
import type { PutawayService } from "./contexts/inventory/putaway/service";
import type { CustomerPhoneService } from "./contexts/customers/customers/phone-service";
import type { CustomerService } from "./contexts/customers/customers/service";
import type { ShippingCarrier } from "@saturn/integrations";
import { registerOutboundWebhookRoutes } from "./contexts/integration/webhooks/routes";
import type { OutboundWebhookService } from "./contexts/integration/webhooks/outbound-service";
import { registerTrackingRoutes } from "./contexts/fulfillment/tracking/routes";
import { registerReportRoutes } from "./contexts/analytics/reports/routes";
import type { ReportsService } from "./contexts/analytics/reports/service";
import {
  registerOperationRoutes,
  type OperationsServices,
} from "./operations/register";
import { registerRateLimit, type RateLimitOptions } from "./contexts/platform/platform/service";
import { registerPagination } from "./contexts/platform/platform/list-contract";
import { registerNotificationRoutes } from "./contexts/automation/notifications/routes";
import type { NotificationService } from "./contexts/automation/notifications/service";
import { registerConnectorRoutes } from "./contexts/integration/integrations/connectors/routes";
import type { ConnectorHealthService } from "./contexts/integration/integrations/connectors/health";
import type { Pool } from "pg";
import type { OrderValidationService } from "./contexts/sales/orders/validation-service";
import type { DuplicateDetectionService } from "./contexts/sales/orders/duplicate-detection-service";
import type { OrderService } from "./contexts/sales/orders/service";
import { RequestMetrics } from "./contexts/platform/observability/request-metrics";
import { registerObservabilityRoutes } from "./contexts/platform/observability/routes";
import { installWorkLockGuard } from "./contexts/support/work-locks/guard";
import { registerWorkLockRoutes } from "./contexts/support/work-locks/routes";
import type { WorkLockService } from "./contexts/support/work-locks/service";

export const REDACT_PATHS = [
  "req.headers.authorization",
  'req.headers["x-api-key"]',
  "req.headers.cookie",
  "headers.authorization",
  'headers["x-api-key"]',
  "headers.cookie",
  // A refused row is quoted there whole, with the customer's words.
  "err.detail",
  "err.where",
  "error.detail",
  "body.apiKey",
  "body.password",
  "body.phone",
  "body.email",
  "apiKey",
  "password",
  "phone",
  "email",
  "*.apiKey",
  "*.password",
  "*.phone",
  "*.email",
];

export const CENSOR = "[REDACTED]";

const PROBLEM_BASE = "https://saturn.local/problems";

function problemType(code: string): string {
  const slug = code
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-");
  return `${PROBLEM_BASE}/${slug}`;
}

export interface BuildAppOptions {
  logger?: FastifyServerOptions["logger"];
  /** Module analysis and system performance (observability). */
  observability?: {
    analytics: import("./contexts/platform/observability/module-analytics").ModuleAnalyticsService;
  };
  /** Observability hook: called for every registered route. Used by the
   * OpenAPI coverage check to assert that no route is missing from the
   * published spec. */
  onRoute?: (route: { method: string; url: string }) => void;
  auth?: AuthProvider;
  apiKeys?: ApiKeyService;
  audit?: AuditWriter;
  auditReader?: AuditReader;
  catalog?: CatalogService;
  catalogImport?: CatalogImportService;
  inventory?: InventoryService;
  stock?: StockService;
  availability?: AvailabilityService;
  reservations?: ReservationService;
  adjustments?: AdjustmentService;
  orders?: OrderService;
  orderValidation?: OrderValidationService;
  duplicateDetection?: DuplicateDetectionService;
  exceptions?: ExceptionService;
  shipments?: ShipmentService;
  customers?: CustomerService;
  customerPhones?: CustomerPhoneService;
  putaway?: PutawayService;
  exports?: ExportService;
  bulk?: BulkService;
  userAdmin?: UserAdminService;
  /** Super-admin routes (`/v1/platform/*`): businesses, accounts, store links. */
  platformAdmin?: PlatformAdminService;
  company?: CompanyService;
  shopify?: ShopifyService;
  productSync?: ShopifyProductSync;
  /** SATURN → Shopify edit queue: listed and retried from the console. */
  pendingWrites?: ShopifyPendingWrites;
  shopifyOrderLink?: ShopifyOrderLink;
  productSales?: ProductSalesService;
  catalogChanges?: CatalogChangeService;
  orderBackfill?: ShopifyOrderBackfill;
  stockSync?: ShopifyStockSync;
  /** Per-business sync lock: manual sync buttons wait their turn like scheduled runs. */
  syncLock?: import("./contexts/integration/sync/tenant-lock").TenantSyncLock;
  /** Shopify app lifecycle (`app/uninstalled`). */
  shopifyLifecycle?: import("./contexts/integration/integrations/shopify/app-lifecycle").ShopifyAppLifecycle;
  bosta?: BostaService;
  /** Durable webhook inbox (stored deliveries, processed by its worker). */
  webhookInbox?: { service: WebhookInboxService; kick: () => void };
  /** Read-only health of the Shopify and Bosta links (Integration Health screen). */
  integrationHealth?: IntegrationHealthService;
  /** The Integration Health Center reads (overview, run history, metrics). */
  integrationHealthCenter?: IntegrationHealthCenterService;
  orderLifecycle?: OrderLifecycleService;
  cancellations?: CancellationService;
  orderEdits?: OrderEditService;
  /** See `orderActions`. */
  orderRelated?: PgOrderRelatedStore;
  orderActionFacts?: (tenantId: string, orderId: string) => Promise<{ cancelWaiting: boolean; hasShipment: boolean }>;
  carrierEvents?: ProcessedEvents;
  carrierStatusMappings?: Record<string, StatusMapping>;
  carriers?: Record<string, ShippingCarrier>;
  /** Per-carrier HMAC secrets for inbound carrier webhooks. */
  carrierWebhookSecrets?: Record<string, string | undefined>;
  outboundWebhooks?: OutboundWebhookService;
  /** Pool used by the public tracking route (it reads across tenants by
   * order number and then verifies the phone). */
  trackingPool?: Pool;
  /** Adds the account's business and linked store to login and `/v1/auth/me`. */
  workspaceLookup?: WorkspaceLookup;
  /** The tenant treated as the sandbox by `POST /v1/sandbox/reset`. */
  sandboxTenantId?: string;
  /** Per-principal rate limiting (one or more limiters, each may match a subset of routes). */
  rateLimit?: RateLimitOptions | RateLimitOptions[];
  /**
   * Readiness probe: resolves when the database and Redis answer. `/readyz`
   * answers 503 while it fails, so the platform stops routing traffic here.
   */
  readiness?: () => Promise<void>;
  /** Proxy hops in front of the app (Railway/Render: 1). Decides `request.ip`. */
  trustProxyHops?: number;
  reports?: ReportsService;
  /** Operations domains (receiving, returns, purchasing, CRM, playbooks, ...). */
  operations?: OperationsServices;
  notifications?: NotificationService;
  connectors?: ConnectorHealthService;
  /** Whole-system sync, live events and the activity trail. */
  sync?: SyncWiring;
  customerTimeline?: CustomerTimelineService;
  /** "Someone is working on this": one person at a time on a ticket, problem or COD task. */
  workLocks?: WorkLockService;
}

declare module "fastify" {
  interface FastifyRequest {
    rawBody?: string;
  }
}

export function buildApp(options: BuildAppOptions = {}): FastifyInstance {
  const app = Fastify({
    logger: options.logger ?? {
      level: "info",
      redact: { paths: REDACT_PATHS, censor: CENSOR },
    },
    // Only the platform's own proxy is trusted for X-Forwarded-For, so
    // request.ip cannot be spoofed by a client-supplied header.
    // (0 = no proxy: the socket address is the client.)
    trustProxy: (_address: string, hop: number) => hop < (options.trustProxyHops ?? 0),
    // A client must finish sending its request within a minute.
    requestTimeout: 60_000,
    genReqId: (request) => {
      const supplied = request.headers["x-request-id"];
      // Accept a caller's id only if it is short and plain (it is logged and echoed).
      return typeof supplied === "string" && /^[A-Za-z0-9._-]{1,64}$/.test(supplied)
        ? supplied
        : randomUUID();
    },
  });

  // Per-request scope for the signed-in user. On the Supabase backend,
  // `withOrg` reads it to run queries as that user under RLS. It must be a
  // callback-style hook so everything after it runs inside the scope.
  // What one request changes is one story on the event log; reading changes nothing.
  app.addHook("onRequest", (request, _reply, done) => openRequestScope(done, request.method === "GET" ? undefined : { correlationId: randomUUID() }));

  const hsts = process.env.NODE_ENV === "production";
  // The one place that hides customers' phones, whichever route answers: the
  // whole answer here, texts such as CSV below. Files are built without them.
  app.addHook("preSerialization", async (request, _reply, payload) =>
    request.principal ? maskPhones(payload, phoneAccessFor(request.principal, request.url)) : payload);
  app.addHook("onSend", async (request, reply, payload) =>
    request.principal && typeof payload === "string" && /csv|text\/plain/.test(String(reply.getHeader("content-type")))
      ? maskPhonesInText(payload, phoneAccessFor(request.principal, request.url)) : payload);

  app.addHook("onSend", async (request, reply) => {
    reply.header("x-request-id", request.id);
    // Baseline security headers for the API and the console it serves.
    reply.header("x-content-type-options", "nosniff");
    reply.header("x-frame-options", "DENY");
    reply.header("referrer-policy", "strict-origin-when-cross-origin");
    reply.header("cross-origin-opener-policy", "same-origin");
    if (hsts) reply.header("strict-transport-security", "max-age=31536000; includeSubDomains");
    // API answers carry business data: never cached by browsers or proxies.
    if (request.url.startsWith("/v1/") && !reply.hasHeader("cache-control")) {
      reply.header("cache-control", "no-store");
    }
  });

  if (options.sync) {
    app.addHook("onResponse", changeTracker(options.sync));
  }

  const requestMetrics = new RequestMetrics();
  const startedAt = new Date();
  app.addHook("onResponse", async (request, reply) => {
    const route =
      (request.routeOptions?.url as string | undefined) ?? "unmatched";
    requestMetrics.record(
      `${request.method} ${route}`,
      reply.statusCode,
      reply.elapsedTime,
    );
  });

  if (options.onRoute) {
    const onRoute = options.onRoute;
    app.addHook("onRoute", (routeOptions) => {
      onRoute({
        method: Array.isArray(routeOptions.method)
          ? (routeOptions.method[0] ?? "GET")
          : routeOptions.method,
        url: routeOptions.url,
      });
    });
  }

  // Must come before the routes it guards are registered.
  if (options.workLocks) {
    installWorkLockGuard(app, options.workLocks);
  }

  // Fastify's default JSON parser rejects an empty body outright
  // (FST_ERR_CTP_EMPTY_JSON_BODY), which breaks any bodiless POST (e.g.
  // reservation release) whenever the caller still sets
  // `Content-Type: application/json` out of habit. Treat an empty body as
  // `{}` instead; routes that need fields still validate them themselves.
  app.addContentTypeParser(
    "application/json",
    { parseAs: "string" },
    (request, body: string, done) => {
      request.rawBody = body;
      if (body.length === 0) {
        done(null, {});
        return;
      }
      try {
        done(null, JSON.parse(body));
      } catch {
        done(
          Object.assign(new Error("Body is not valid JSON."), {
            statusCode: 400,
            code: "FST_ERR_CTP_INVALID_JSON_BODY",
          }),
          undefined,
        );
      }
    },
  );

  for (const limiter of [options.rateLimit ?? []].flat()) {
    registerRateLimit(app, limiter);
  }

  // Every list route shares the same pagination contract.
  registerPagination(app);

  app.get("/healthz", async () => ({ status: "ok" }));

  app.get("/readyz", async (request, reply) => {
    if (options.readiness) {
      try {
        await options.readiness();
      } catch (error) {
        request.log.warn({ err: error }, "readiness check failed");
        reply.status(503);
        return { status: "unavailable" };
      }
    }
    return { status: "ok", uptimeSeconds: Math.round(process.uptime()) };
  });

  app.get("/v1/openapi.json", async () => buildOpenApiDocument());

  if (options.trackingPool) {
    registerTrackingRoutes(app, { pool: options.trackingPool });
  }

  app.get("/docs", async (_request, reply) => {
    reply.type("text/html");
    return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>SATURN API</title>
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <style>
      body { font-family: system-ui, sans-serif; margin: 2rem; color: #1a1a1a; }
      code { background: #f5f5f3; padding: 0.15rem 0.35rem; border-radius: 4px; }
      li { margin: 0.35rem 0; }
    </style>
  </head>
  <body>
    <h1>SATURN API</h1>
    <p>OpenAPI 3.1 spec: <a href="/v1/openapi.json"><code>/v1/openapi.json</code></a></p>
    <ul>
${Object.entries(buildOpenApiDocument().paths)
  .map(
    ([path, item]) =>
      `      <li><code>${Object.keys(item)
        .map((m) => m.toUpperCase())
        .join(" | ")}</code> ${path}</li>`,
  )
  .join("\n")}
    </ul>
  </body>
</html>`;
  });

  if (options.observability && (options.auth || options.apiKeys)) {
    registerObservabilityRoutes(app, {
      metrics: requestMetrics,
      analytics: options.observability.analytics,
      requestAuth: new CompositeRequestAuthenticator(options.auth, options.apiKeys),
      startedAt,
    });
  }

  if (options.auth || options.apiKeys || options.audit) {
    const requestAuth = new CompositeRequestAuthenticator(
      options.auth,
      options.apiKeys,
    );

    registerGeoRoutes(app, { requestAuth });
    registerMetaRoutes(app, { requestAuth });

    if (options.availability) {
      registerAvailabilityRoutes(app, {
        service: options.availability,
        requestAuth,
      });
    }

    if (options.auth) {
      registerAuthRoutes(app, options.auth, options.audit, options.workspaceLookup);
    }
    if (options.apiKeys) {
      if (!options.audit) {
        throw new Error(
          "api-keys routes mutate state and require an audit writer.",
        );
      }
      registerApiKeyRoutes(app, {
        service: options.apiKeys,
        requestAuth,
        audit: options.audit,
      });
    }
    if (options.audit && options.auditReader) {
      registerAuditRoutes(app, {
        reader: options.auditReader,
        requestAuth,
      });
    }
    if (options.catalog) {
      if (!options.audit) {
        throw new Error(
          "catalog routes mutate state and require an audit writer.",
        );
      }
      const productSync = options.productSync;
      registerCatalogRoutes(app, {
        service: options.catalog,
        requestAuth,
        audit: options.audit,
        ...(options.catalogImport
          ? { importService: options.catalogImport }
          : {}),
        ...(productSync
          ? {
              // A person changed the catalog: their edit goes to Shopify.
              beforeCatalogChange: (tenantId: string, productId: string) => productSync.noteEdit(tenantId, productId, currentUserId()),
              onCatalogChange: async (tenantId: string, productId: string, removed: RemovedByPerson = {}) => {
                const by = currentUserId();
                const report = await asPersonEdit(by, () => productSync.pushOrQueue(tenantId, productId, by, removed));
                // Shopify has variants SATURN didn't: they are in now, so try again soon.
                if (report?.errorCode === "variants-missing-in-saturn") options.sync?.scheduler.requestSoon(tenantId, by);
                return report;
              },
              onProductDelete: (tenantId: string, shopifyProductId: string) =>
                asPersonEdit(currentUserId(), () => productSync.deleteRemoteProduct(tenantId, shopifyProductId)),
            }
          : {}),
        ...(options.productSales ? { sales: options.productSales } : {}),
        ...(options.catalogChanges ? { changes: options.catalogChanges } : {}),
      });
    }
    if (options.inventory) {
      if (!options.audit) {
        throw new Error(
          "inventory routes mutate state and require an audit writer.",
        );
      }
      registerInventoryRoutes(app, {
        service: options.inventory,
        requestAuth,
        audit: options.audit,
      });
    }
    if (options.stock) {
      if (!options.audit) {
        throw new Error(
          "stock routes mutate state and require an audit writer.",
        );
      }
      registerStockRoutes(app, {
        service: options.stock,
        requestAuth,
        audit: options.audit,
      });
    }
    if (options.reservations) {
      if (!options.audit) {
        throw new Error(
          "reservation routes mutate state and require an audit writer.",
        );
      }
      registerReservationRoutes(app, {
        service: options.reservations,
        requestAuth,
        audit: options.audit,
      });
    }
    if (options.adjustments) {
      if (!options.audit) {
        throw new Error(
          "adjustment routes mutate state and require an audit writer.",
        );
      }
      registerAdjustmentRoutes(app, {
        service: options.adjustments,
        requestAuth,
        audit: options.audit,
      });
    }
    if (options.orders) {
      if (!options.audit) {
        throw new Error(
          "order routes mutate state and require an audit writer.",
        );
      }
      if (!options.orderValidation) {
        throw new Error("order routes require an order validation service.");
      }
      if (!options.duplicateDetection) {
        throw new Error("order routes require a duplicate detection service.");
      }
      registerOrderRoutes(app, {
        service: options.orders,
        validation: options.orderValidation,
        duplicateDetection: options.duplicateDetection,
        ...(options.orderLifecycle
          ? { lifecycle: options.orderLifecycle }
          : {}),
        ...(options.orderEdits ? { edits: options.orderEdits } : {}),
        ...(options.orderActionFacts ? { actionFacts: options.orderActionFacts } : {}),
        ...(options.cancellations ? { cancellations: options.cancellations } : {}),
        ...(options.orderRelated ? { related: options.orderRelated } : {}),
        requestAuth,
        audit: options.audit,
      });
    }
    if (options.exceptions) {
      if (!options.audit) {
        throw new Error(
          "exception routes mutate state and require an audit writer.",
        );
      }
      registerExceptionRoutes(app, {
        service: options.exceptions,
        requestAuth,
        audit: options.audit,
      });
    }
    if (options.company) {
      if (!options.audit) {
        throw new Error("company profile changes must be audited.");
      }
      registerCompanyRoutes(app, {
        service: options.company,
        requestAuth,
        audit: options.audit,
      });
    }
    if (options.shopify) {
      if (!options.audit) {
        throw new Error("Shopify connection changes must be audited.");
      }
      registerShopifyRoutes(app, {
        service: options.shopify,
        requestAuth,
        audit: options.audit,
        ...(options.productSync ? { productSync: options.productSync } : {}),
        ...(options.pendingWrites ? { pendingWrites: options.pendingWrites } : {}),
        ...(options.shopifyOrderLink ? { orderLink: options.shopifyOrderLink } : {}),
        ...(options.webhookInbox
          ? { inbox: { store: options.webhookInbox.service, kick: options.webhookInbox.kick } }
          : {}),
        ...(options.orderBackfill ? { orderBackfill: options.orderBackfill } : {}),
        ...(options.stockSync ? { stockSync: options.stockSync } : {}),
        ...(options.syncLock ? { syncLock: options.syncLock } : {}),
        ...(options.sync
          ? { onStoreChange: (tenantId: string) => options.sync!.scheduler.requestSoon(tenantId, null) }
          : {}),
        ...(options.shopifyLifecycle ? { lifecycle: options.shopifyLifecycle } : {}),
        ...(options.sync
          ? {
              onUninstalled: (tenantId: string) => {
                options.sync!.scheduler.forget(tenantId);
                // Every console of the business shows the link is off.
                options.sync!.events.changed(tenantId, "*", null);
              },
            }
          : {}),
      });
    }
    if (options.audit) {
      registerClientErrorRoutes(app, { requestAuth, audit: options.audit });
    }
    if (options.customerTimeline) {
      registerCustomerTimelineRoutes(app, { requestAuth, timeline: options.customerTimeline });
    }
    if (options.sync) {
      if (!options.audit) {
        throw new Error("Sync runs must be audited.");
      }
      registerSyncRoutes(app, { requestAuth, audit: options.audit, sync: options.sync });
    }
    if (options.bosta) {
      if (!options.audit) {
        throw new Error("Bosta changes must be audited.");
      }
      registerBostaRoutes(app, {
        service: options.bosta,
        requestAuth,
        audit: options.audit,
        ...(options.webhookInbox
          ? { inbox: { store: options.webhookInbox.service, kick: options.webhookInbox.kick } }
          : {}),
      });
    }
    if (options.integrationHealth) {
      registerIntegrationHealthRoutes(app, {
        health: options.integrationHealth,
        center: options.integrationHealthCenter,
        requestAuth,
      });
    }
    if (options.webhookInbox) {
      if (!options.audit) {
        throw new Error("webhook inbox retries must be audited.");
      }
      registerWebhookInboxRoutes(app, {
        inbox: options.webhookInbox.service,
        requestAuth,
        audit: options.audit,
        kick: options.webhookInbox.kick,
      });
    }
    if (options.platformAdmin) {
      if (!options.audit) {
        throw new Error("platform administration must be audited.");
      }
      registerPlatformAdminRoutes(app, {
        service: options.platformAdmin,
        requestAuth,
        audit: options.audit,
      });
    }
    if (options.userAdmin) {
      if (!options.audit) {
        throw new Error("user administration must be audited.");
      }
      registerUserRoutes(app, {
        service: options.userAdmin,
        requestAuth,
        audit: options.audit,
      });
    }
    if (options.bulk) {
      if (!options.audit) {
        throw new Error("bulk routes mutate state and must be audited.");
      }
      const productSync = options.productSync;
      registerBulkRoutes(app, {
        service: options.bulk,
        requestAuth,
        audit: options.audit,
        ...(productSync
          ? {
              // A person's bulk price or status change goes to Shopify too:
              // queued as their edits, sent by the next sync (started soon).
              onProductsChanged: async (tenantId: string, productIds: string[]) => {
                await productSync.queueEdits(tenantId, productIds, currentUserId());
                options.sync?.scheduler.requestSoon(tenantId, currentUserId());
              },
            }
          : {}),
      });
    }
    if (options.exports) {
      if (!options.audit) {
        throw new Error("export routes must be audited.");
      }
      registerExportRoutes(app, {
        service: options.exports,
        requestAuth,
        audit: options.audit,
        ordersFilter: orderWindowSql,
      });
    }
    if (options.putaway) {
      if (!options.audit) {
        throw new Error(
          "putaway routes mutate state and require an audit writer.",
        );
      }
      registerPutawayRoutes(app, {
        service: options.putaway,
        requestAuth,
        audit: options.audit,
      });
    }
    if (options.customers) {
      if (!options.audit) {
        throw new Error(
          "customer routes mutate state and require an audit writer.",
        );
      }
      registerCustomerRoutes(app, {
        service: options.customers,
        ...(options.customerPhones ? { phones: options.customerPhones } : {}),
        requestAuth,
        audit: options.audit,
      });
    }
    if (options.shipments) {
      if (!options.audit) {
        throw new Error(
          "shipment routes mutate state and require an audit writer.",
        );
      }
      registerShipmentRoutes(app, {
        service: options.shipments,
        requestAuth,
      });
      if (options.carriers) {
        registerShipmentWebhookRoutes(app, {
          carriers: options.carriers,
          shipments: options.shipments,
          processed: options.carrierEvents ?? {
            tryMarkProcessed: async () => {
              throw new Error("carrier webhooks need a durable event store");
            },
            release: async () => undefined,
          },
          mappings: options.carrierStatusMappings ?? {},
          webhookSecrets: options.carrierWebhookSecrets ?? {},
        });
      }
    }
    if (options.reports) {
      registerReportRoutes(app, {
        service: options.reports,
        requestAuth,
      });
    }
    if (options.operations) {
      if (!options.audit) {
        throw new Error(
          "operations routes mutate state and require an audit writer.",
        );
      }
      registerOperationRoutes(app, {
        services: options.workLocks
          ? { ...options.operations, workLocks: options.workLocks }
          : options.operations,
        requestAuth,
        audit: options.audit,
        ...(options.sandboxTenantId !== undefined
          ? { sandboxTenantId: options.sandboxTenantId }
          : {}),
      });
    }
    if (options.workLocks) {
      if (!options.audit) {
        throw new Error("work lock take-overs must be audited.");
      }
      registerWorkLockRoutes(app, {
        workLocks: options.workLocks,
        requestAuth,
        audit: options.audit,
      });
    }
    if (options.notifications) {
      registerNotificationRoutes(app, {
        service: options.notifications,
        requestAuth,
        ...(options.audit !== undefined ? { audit: options.audit } : {}),
      });
    }
    if (options.connectors) {
      if (!options.audit) {
        throw new Error(
          "connector routes mutate state and require an audit writer.",
        );
      }
      registerConnectorRoutes(app, {
        service: options.connectors,
        requestAuth,
        audit: options.audit,
      });
    }
    if (options.outboundWebhooks) {
      if (!options.audit) {
        throw new Error(
          "outbound webhook routes mutate state and require an audit writer.",
        );
      }
      registerOutboundWebhookRoutes(app, {
        service: options.outboundWebhooks,
        requestAuth,
        audit: options.audit,
      });
    }
  }

  app.setNotFoundHandler((request, reply) => {
    reply
      .status(404)
      .type("application/problem+json")
      .send({
        type: problemType("not-found"),
        title: "Not Found",
        status: 404,
        detail: `Route ${request.method} ${request.url} not found.`,
        instance: request.url,
        requestId: request.id,
      });
  });

  app.setErrorHandler((error: FastifyError, request, reply) => {
    // The database refused the operation: row-level security, a missing
    // privilege or an RBAC guard (Postgres 42501). It is the final permission
    // check, so it answers 403; its own message is not echoed.
    if ((error as { code?: unknown }).code === "42501" && error.statusCode === undefined) {
      reply
        .status(403)
        .type("application/problem+json")
        .send({
          type: problemType("forbidden"),
          title: "Forbidden",
          status: 403,
          detail: "Your role or location assignment does not allow this.",
          instance: request.url,
          requestId: request.id,
        });
      return;
    }
    // Postgres rejected a malformed value (e.g. "abc" where an id belongs,
    // 22P02) or an out-of-range number (22003): the caller's input, not a fault.
    const pgCode = (error as { code?: unknown }).code;
    if ((pgCode === "22P02" || pgCode === "22003") && error.statusCode === undefined) {
      reply
        .status(400)
        .type("application/problem+json")
        .send({
          type: problemType("invalid-request"),
          title: "Bad Request",
          status: 400,
          detail: "A value in the request is not valid (for example, an id).",
          instance: request.url,
          requestId: request.id,
        });
      return;
    }
    // A row that isn't there (23503 on writing), or one that others still use (on deleting).
    if (pgCode === "23503" && error.statusCode === undefined) {
      const used = /still referenced/.test(String((error as { detail?: unknown }).detail ?? ""));
      reply
        .status(used ? 409 : 400)
        .type("application/problem+json")
        .send({
          type: problemType(used ? "conflict" : "invalid-request"),
          title: used ? "Conflict" : "Bad Request",
          status: used ? 409 : 400,
          detail: used ? "Something else still uses this, so it can't be removed." : "The request names something that does not exist.",
          instance: request.url,
          requestId: request.id,
        });
      return;
    }
    const status = error.statusCode ?? 500;
    const exposed = status < 500;
    // A custom error handler replaces Fastify's own logging: without this,
    // a 500 would leave no trace in the logs.
    if (status >= 500) {
      request.log.error({ err: error }, "request failed");
    }
    const retryAfterSeconds = (error as { retryAfterSeconds?: unknown })
      .retryAfterSeconds;
    if (typeof retryAfterSeconds === "number") {
      reply.header("retry-after", String(retryAfterSeconds));
    }
    reply
      .status(status)
      .type("application/problem+json")
      .send({
        type: problemType(
          exposed ? (error.code ?? error.name) : "internal-error",
        ),
        title: exposed ? error.name : "Internal Server Error",
        status,
        detail: exposed ? error.message : "An unexpected error occurred.",
        instance: request.url,
        requestId: request.id,
        // Short values a screen can put into its own translated message
        // (e.g. which orders weren't ready). Only on client errors.
        ...(exposed && isParams((error as { problemParams?: unknown }).problemParams)
          ? { params: (error as unknown as { problemParams: Record<string, string> }).problemParams }
          : {}),
      });
  });

  return app;
}

function isParams(value: unknown): value is Record<string, string> {
  return (
    typeof value === "object" && value !== null && !Array.isArray(value) &&
    Object.values(value).every((v) => typeof v === "string" && v.length <= 500)
  );
}
