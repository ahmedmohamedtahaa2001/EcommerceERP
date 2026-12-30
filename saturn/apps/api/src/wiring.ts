import type { Pool } from "pg";
import Redis from "ioredis";

import type { FastifyInstance } from "fastify";

import { InboxService as WebhookInboxService } from "./contexts/integration/webhook-inbox/service";
import { InboxWorker } from "./contexts/integration/webhook-inbox/worker";
import { IntegrationHealthService } from "./contexts/integration/health/service";
import { IntegrationHealthCenterService } from "./contexts/integration/health/center-service";
import { InboxRetryLater } from "./contexts/integration/webhook-inbox/types";
import type { ShopifyOrderPayload } from "./contexts/integration/integrations/shopify/inbound";
import { tenantSyncLock } from "./contexts/integration/sync/tenant-lock";
import { countingFetch, SHOPIFY_ADMIN_URL } from "./infrastructure/net/call-counter";
import { ShopifyWebhookRegistrar } from "./contexts/integration/integrations/shopify/webhook-registration";
import { ShopifyAppLifecycle } from "./contexts/integration/integrations/shopify/app-lifecycle";
import { storeChangeHandler } from "./contexts/integration/integrations/shopify/store-change-handler";
import { buildApp, type BuildAppOptions } from "./app";
import { ApiKeyService } from "./contexts/platform/api-keys/service";
import { PgApiKeyStore } from "./contexts/platform/api-keys/pg-store";
import { AuthService, type AuthProvider } from "./contexts/platform/auth/service";
import { PgProfileLoader, SupabaseAuthService } from "./infrastructure/supabase/auth";
import { authProvider, supabaseSettings } from "./infrastructure/supabase/config";
import { registerSupabaseRoutes } from "./infrastructure/supabase/routes";
import { PgUserDirectory } from "./contexts/platform/auth/pg-directory";
import { pgWorkspaceLookup } from "./contexts/platform/auth/workspace";
import { argon2Hasher } from "./contexts/platform/auth/passwords";
import { RedisRateLimiter } from "./contexts/platform/auth/redis-rate-limiter";
import { RedisSessionStore } from "./contexts/platform/auth/redis-session-store";
import {
  LOGIN_ATTEMPT_LIMIT,
  LOGIN_WINDOW_SECONDS,
  SESSION_TTL_SECONDS,
} from "./contexts/platform/auth/types";
import { PgAuditReader, PgAuditWriter } from "./contexts/platform/audit/pg";
import { StarterAutomationService } from "./contexts/automation/automations/starter";
import { CatalogChangeService } from "./contexts/catalog/catalog/changes";
import { CatalogImportService } from "./contexts/catalog/catalog/import-service";
import { PgProductStore, PgVariantStore } from "./contexts/catalog/catalog/pg-store";
import { ProductSalesService } from "./contexts/catalog/catalog/sales";
import { CatalogService } from "./contexts/catalog/catalog/service";
import { CodService } from "./contexts/sales/risk/service";
import { CrmService } from "./contexts/customers/crm/service";
import { ReconcilerService } from "./contexts/finance/reconciliation/reconciler-service";
import { RiskGateService } from "./contexts/sales/risk/gate-service";
import { DlqService } from "./contexts/platform/dlq/service";
import { AvailabilityService } from "./contexts/catalog/availability/service";
import { PgTenantPolicyReader } from "./contexts/catalog/availability/pg-tenant-policy";
import { ConnectorHealthService } from "./contexts/integration/integrations/connectors/health";
import { BostaAdapter } from "./contexts/integration/integrations/bosta/adapter";
import { PostaAdapter, JtAdapter } from "./contexts/integration/integrations/http-carrier-adapter";
import { ExceptionService } from "./contexts/sales/orders/exception-service";
import { DuplicateDetectionService } from "./contexts/sales/orders/duplicate-detection-service";
import { PgExceptionStore } from "./contexts/sales/orders/pg-exception-store";
import { PgOrderEventStore } from "./contexts/sales/orders/pg-order-event-store";
import { PgOrderStore } from "./contexts/sales/orders/pg-store";
import { OrderService } from "./contexts/sales/orders/service";
import { OrderValidationService } from "./contexts/sales/orders/validation-service";
import { InventoryService } from "./contexts/inventory/inventory/service";
import { PgBinStore, PgLocationStore } from "./contexts/inventory/inventory/pg-store";
import { KpiService } from "./contexts/analytics/kpis/service";
import {
  NotificationService,
  SmtpSender,
  MessengerWhatsAppSender,
} from "./contexts/automation/notifications/service";
import {
  PgReservationBalanceReader,
  PgReservationStore,
} from "./contexts/inventory/stock/pg-reservation-store";
import { PgStockStore } from "./contexts/inventory/stock/pg-store";
import { RedisLock } from "./contexts/inventory/stock/redis-lock";
import { AdjustmentService } from "./contexts/inventory/stock/adjustment-service";
import { ReservationService } from "./contexts/inventory/stock/reservation-service";
import { StockService } from "./contexts/inventory/stock/service";
import type { OrderEventStore } from "./contexts/sales/orders/types";
import { StockCountService } from "./contexts/inventory/inventory/count-service";
import { PlaybookService } from "./contexts/automation/playbooks/service";
import { SandboxService, SafetyGuard } from "./contexts/platform/platform/service";
import { ReportsService } from "./contexts/analytics/reports/service";
import { ReceivingService } from "./contexts/inventory/receiving/service";
import { ReturnsService } from "./contexts/fulfillment/returns/service";
import { LeadService } from "./contexts/customers/leads/service";
import { assertCarrierSettings } from "./contexts/integration/integrations/carrier-config";
import {
  DEFAULT_ESCALATE_AFTER_ATTEMPTS,
  ESCALATE_AFTER_KEY,
  routeDeliveryException,
} from "./contexts/fulfillment/delivery-analytics/exception-routing";
import { DeliveryAnalyticsService } from "./contexts/fulfillment/delivery-analytics/service";
import { FinanceService } from "./contexts/finance/finance/service";
import { DashboardService } from "./contexts/analytics/dashboard/service";
import { CallQueueService } from "./contexts/sales/confirmations/queue-service";
import { ASK_BY_MESSAGE } from "./contexts/sales/confirmations/routes";
import { ConfirmationService } from "./contexts/sales/confirmations/service";
import { TemplateRegistry } from "./contexts/integration/connections/templates";
import { MessageLog } from "./contexts/integration/connections/message-log";
import { OrgMessenger } from "./contexts/integration/connections/messaging";
import { ConnectionService } from "./contexts/integration/connections/service";
import { SecretVault } from "./contexts/integration/connections/vault";
import { encryptLegacyColumns } from "./contexts/integration/connections/legacy";
import { ReportLibraryService } from "./contexts/analytics/report-library/service";
import { ApprovalService } from "./contexts/automation/approvals/service";
import { QuoteService } from "./contexts/sales/quotes/service";
import { DigestService } from "./contexts/analytics/digest/service";
import { FulfillmentService } from "./contexts/fulfillment/fulfillment/service";
import { CustomerInsightsService } from "./contexts/customers/customer-insights/service";
import { SupportService } from "./contexts/support/support/service";
import { RecipeService } from "./contexts/automation/recipes/service";
import { ChannelImportService } from "./contexts/sales/channels/service";
import { HandoverService } from "./contexts/inventory/warehouse/handover-service";
import { WarehouseService } from "./contexts/inventory/warehouse/service";
import { ModuleAnalyticsService } from "./contexts/platform/observability/module-analytics";
import { RoutingService } from "./contexts/sales/routing/service";
import { ScorecardService } from "./contexts/analytics/scorecards/service";
import { ClaimService } from "./contexts/fulfillment/returns/claim-service";
import { AlertWatchService } from "./contexts/analytics/kpis/watch-service";
import { OrderTagService } from "./contexts/sales/orders/tag-service";
import { CashService } from "./contexts/finance/cash/service";
import { SupplierAccountService } from "./contexts/finance/supplier-accounts/service";
import { SupplierBillSteps } from "./contexts/finance/supplier-accounts/bill-steps-service";
import { PayoutService } from "./contexts/finance/settlements/payout-service";
import { SettlementService, csvSettlementParser } from "./contexts/finance/settlements/service";
import { ShipmentService } from "./contexts/fulfillment/shipments/service";
import { PgShipmentStore } from "./contexts/fulfillment/shipments/pg-store";
import { CustomerService } from "./contexts/customers/customers/service";
import { PutawayService } from "./contexts/inventory/putaway/service";
import { EngineeringService } from "./contexts/manufacturing/engineering/service";
import { PlanningService } from "./contexts/manufacturing/planning/service";
import { CuttingService } from "./contexts/manufacturing/cutting/service";
import { FloorService } from "./contexts/manufacturing/floor/service";
import { WorkforceService } from "./contexts/manufacturing/workforce/service";
import { MaterialsService } from "./contexts/manufacturing/materials/service";
import { ProductionService } from "./contexts/manufacturing/production/service";
import { ExportService } from "./contexts/analytics/exports/service";
import { BulkService } from "./contexts/catalog/bulk/service";
import { UserAdminService } from "./contexts/platform/users/service";
import { businessCurrencyReader } from "./contexts/platform/company/business-currency";
import { CompanyService } from "./contexts/platform/company/service";
import { ShopifyService } from "./contexts/integration/integrations/shopify/service";
import { AdminTokenManager } from "./contexts/integration/integrations/shopify/admin-token";
import { ShopifyProductSync } from "./contexts/integration/integrations/shopify/product-sync";
import { ShopifyOrderBackfill } from "./contexts/integration/integrations/shopify/order-backfill";
import { ShopifyStockSync } from "./contexts/integration/integrations/shopify/stock-sync";
import { ShopifyOrderSync } from "./contexts/integration/integrations/shopify/order-sync";
import { ShopifyOrderEdits } from "./contexts/integration/integrations/shopify/order-edits";
import { OrderEditService } from "./contexts/sales/orders/edit-service";
import { ShopifyPendingWrites } from "./contexts/integration/integrations/shopify/pending-writes";
import { ShopifyCostSync } from "./contexts/integration/integrations/shopify/cost-sync";
import { ShopifyCustomerSync } from "./contexts/integration/integrations/shopify/customer-sync";
import { ActivityRecorder } from "./contexts/platform/audit/activity";
import { EventBus } from "./infrastructure/realtime/event-bus";
import { SyncScheduler } from "./contexts/integration/sync/scheduler";
import { SyncService } from "./contexts/integration/sync/sync-service";
import { CustomerTimelineService } from "./contexts/customers/customers/timeline";

/** A non-negative number from the environment, or the fallback. */
function numberEnv(name: string, fallback: number): number {
  const value = Number(process.env[name] ?? fallback);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}
import { CartRecoveryService } from "./contexts/sales/cart-recovery/service";
import { ShopifyCheckoutSource } from "./contexts/sales/cart-recovery/shopify-source";
import { BostaService } from "./contexts/integration/integrations/bosta/service";
import { cancelGate, CancellationService } from "./contexts/sales/orders/cancellation-service";
import { OrderLifecycleService } from "./contexts/sales/orders/lifecycle-service";
import { PgProcessedEventStore } from "./infrastructure/events/pg-processed-event-store";
import { BOSTA_STATUS_MAP } from "./contexts/fulfillment/shipments/normalize";
import { CustomerPhoneService } from "./contexts/customers/customers/phone-service";
import { PgCustomerStore } from "./contexts/customers/customers/pg-store";
import { SourcingService } from "./contexts/inventory/suppliers/service";
import { TenantSettingsService } from "./contexts/platform/settings/service";
import { OutboundWebhookService } from "./contexts/integration/webhooks/outbound-service";
import { InboxService } from "./contexts/support/inbox/service";
import { systemClock } from "@saturn/shared";
import { WorkLockService } from "./contexts/support/work-locks/service";
import { PlatformAdminService } from "./contexts/platform/platform-admin/service";
import { advisoryJobLock, type JobLock } from "./infrastructure/jobs/exclusive";

/**
 * Builds the whole application from a pool and a Redis client. `server.ts`
 * uses it to serve; the integration tests use it to exercise every route.
 */
export function buildFullApp(
  pool: Pool,
  redis: Redis,
  options: BuildAppOptions = {},
  /**
   * Long-lived connections (the LISTEN connection, sync advisory locks).
   * Kept apart so they never starve request traffic; defaults to `pool`.
   */
  controlPool: Pool = pool,
): FastifyInstance {
  const loginLimiter = new RedisRateLimiter(
    redis,
    LOGIN_ATTEMPT_LIMIT,
    LOGIN_WINDOW_SECONDS,
  );
  // Who issues staff tokens: the API itself (any PostgreSQL) or Supabase Auth.
  const supabaseAuth =
    authProvider() === "supabase"
      ? new SupabaseAuthService({
          settings: supabaseSettings(),
          profiles: new PgProfileLoader(pool),
          limiter: loginLimiter,
          clock: systemClock,
        })
      : null;
  const sessionStore = new RedisSessionStore(redis);
  const auth: AuthProvider =
    supabaseAuth ??
    new AuthService({
      users: new PgUserDirectory(pool),
      passwords: argon2Hasher,
      sessions: sessionStore,
      limiter: loginLimiter,
      clock: systemClock,
      sessionTtlSeconds: SESSION_TTL_SECONDS,
    });

  const apiKeys = new ApiKeyService({
    store: new PgApiKeyStore(pool),
    clock: systemClock,
  });
  const audit = new PgAuditWriter(pool);
  const auditReader = new PgAuditReader(pool);

  const productStore = new PgProductStore(pool);
  const variantStore = new PgVariantStore(pool);
  const businessCurrency = businessCurrencyReader(pool);
  const catalog = new CatalogService({
    products: productStore,
    variants: variantStore,
    clock: systemClock,
    businessCurrency,
  });
  const catalogImport = new CatalogImportService(pool);
  const customers = new CustomerService({
    store: new PgCustomerStore(pool),
    clock: systemClock,
  });

  const inventory = new InventoryService({
    locations: new PgLocationStore(pool),
    bins: new PgBinStore(pool),
    clock: systemClock,
  });

  const stockStore = new PgStockStore(pool);
  const stock = new StockService({
    store: stockStore,
    transactions: stockStore,
    clock: systemClock,
    policy: new PgTenantPolicyReader(pool),
  });

  const availability = new AvailabilityService({
    variants: variantStore,
    balances: stockStore,
    policy: new PgTenantPolicyReader(pool),
  });

  const reservations = new ReservationService({
    store: new PgReservationStore(pool),
    balances: new PgReservationBalanceReader(pool),
    movements: stock,
    lock: new RedisLock(redis),
    clock: systemClock,
  });
  const adjustments = new AdjustmentService(stock);

  const orderStore = new PgOrderStore(pool);
  const exceptionStore = new PgExceptionStore(pool);
  const eventStore: OrderEventStore = new PgOrderEventStore(pool);
  const approvals = new ApprovalService(pool);
  const duplicateDetection = new DuplicateDetectionService(
    orderStore,
    exceptionStore,
    systemClock,
    reservations,
    () => cancellations,
  );
  const orders = new OrderService({
    store: orderStore,
    variants: variantStore,
    duplicateDetection,
    events: eventStore,
    businessCurrency,
  });
  const shopifyService = new ShopifyService(pool, orders);
  // Bound once the confirmation service exists (it needs the lifecycle and COD services below).
  let confirmations: ConfirmationService | null = null;
  // Credentials center: provider secrets are encrypted with OPERIX_SECRETS_KEY.
  const connections = new ConnectionService({ pool, vault: SecretVault.fromEnv() });
  const messageLog = new MessageLog(pool);
  const catalogChanges = new CatalogChangeService(pool);
  const messenger = new OrgMessenger(connections, undefined, messageLog);
  const orderValidation = new OrderValidationService({
    onValidated: async (tenantId, order) => {
      if (order.payment.method === "cod" && confirmations) {
        await confirmations.openFor(tenantId, order.order.id);
      }
    },
    store: orderStore,
    exceptions: exceptionStore,
    variants: variantStore,
    products: productStore,
    reservations,
    clock: systemClock,
  });
  const exceptions = new ExceptionService({
    store: exceptionStore,
    clock: systemClock,
  });

  assertCarrierSettings(process.env);
  const bostaAdapter = new BostaAdapter({
    apiKey: process.env.BOSTA_API_KEY ?? "placeholder",
    baseUrl: process.env.BOSTA_BASE_URL ?? "http://localhost:4010",
    environment: "test",
  });
  const carriers = {
    bosta: bostaAdapter,
    posta: new PostaAdapter({
      apiKey: process.env.POSTA_API_KEY ?? "placeholder",
      baseUrl: process.env.POSTA_BASE_URL ?? "http://localhost:4011",
      environment: "test",
    }),
    jt: new JtAdapter({
      apiKey: process.env.JT_API_KEY ?? "placeholder",
      baseUrl: process.env.JT_BASE_URL ?? "http://localhost:4012",
      environment: "test",
    }),
  };

  // Stateless services shared by every consumer (one instance each).
  const settings = new TenantSettingsService(pool);
  const cash = new CashService(pool);
  const supplierAccounts = new SupplierAccountService(pool, cash);
  const finance = new FinanceService(pool);
  const shopifyTokens = new AdminTokenManager(pool);
  const shipmentStore = new PgShipmentStore(pool);
  const orderLifecycle = new OrderLifecycleService({
    store: orderStore,
    stock: reservations,
    shipments: {
      hasShipment: async (tenantId, orderId) =>
        (await shipmentStore.list(tenantId, { orderId })).some((s) => s.status !== "cancelled"),
    },
    cancelGate: cancelGate(pool),
  });

  const shipments = new ShipmentService({
    store: shipmentStore,
    carrier: bostaAdapter,
    clock: systemClock,
    lifecycle: orderLifecycle,
    onDeliveryException: async (tenantId, shipment, carrierStatus, now) => {
      const escalateAfter = await settings.get<number>(
        tenantId,
        ESCALATE_AFTER_KEY,
        DEFAULT_ESCALATE_AFTER_ATTEMPTS,
      );
      await routeDeliveryException(pool, tenantId, {
        shipmentId: shipment.id,
        orderId: shipment.orderId,
        carrierStatus,
        escalateAfter,
        now,
      });
    },
  });

  const outboundWebhooks = new OutboundWebhookService(pool);
  const reports = new ReportsService(pool);

  const cod = new CodService({ pool, clock: systemClock });
  const cancellations: CancellationService = new CancellationService({
    pool,
    lifecycle: orderLifecycle,
    approvals,
    shopifyNow: (tenantId, orderId) => shopifyOrderSync.now(tenantId, orderId),
  });
  confirmations = new ConfirmationService({
    pool,
    cod,
    lifecycle: orderLifecycle,
    cancellations,
    exceptions: exceptionStore,
    messenger,
    clock: systemClock,
    asksByMessage: async (tenantId) => (await settings.get(tenantId, ASK_BY_MESSAGE, { enabled: false })).enabled,
  });
  const returns = new ReturnsService({
    pool,
    stock,
    clock: systemClock,
    refundApprovalThresholdMinor: Number(
      process.env.REFUND_APPROVAL_THRESHOLD_MINOR ?? 100000,
    ),
    settings,
  });
  const settlements = new SettlementService({
    pool,
    clock: systemClock,
    parsers: [
      csvSettlementParser("bosta"),
      csvSettlementParser("posta"),
      csvSettlementParser("jt"),
    ],
  });
  const dlq = new DlqService({ pool, clock: systemClock });
  const routing = new RoutingService(pool);
  const quotes = new QuoteService({ pool, approvals, orders, settings });
  const leads = new LeadService(pool);
  const riskGate = new RiskGateService({ pool, cod });
  const reconciler = new ReconcilerService({ pool, clock: systemClock });
  const cycleCounts = new StockCountService({ pool, stock });

  const sourcing = new SourcingService({
    pool,
    clock: systemClock,
    approvalThresholdMinor: Number(
      process.env.PO_APPROVAL_THRESHOLD_MINOR ?? 500000,
    ),
  });
  const receiving = new ReceivingService({
    pool,
    stock,
    store: stockStore,
    clock: systemClock,
    orders: sourcing,
  });
  const scorecards = new ScorecardService({ pool, clock: systemClock });
  const engineering = new EngineeringService(pool);
  const production = new ProductionService({ pool, clock: systemClock, engineering });
  const manufacturing = {
    engineering,
    planning: new PlanningService({ pool, clock: systemClock }),
    production,
    materials: new MaterialsService({ pool, stock }),
    cutting: new CuttingService({ pool, stock }),
    floor: new FloorService({ pool, production }),
    workforce: new WorkforceService({ pool }),
  };
  const inbox = new InboxService({ pool, clock: systemClock });
  const kpiService = new KpiService({ pool, clock: systemClock });
  const crm = new CrmService({ pool, clock: systemClock, kpis: kpiService });
  const alertWatch = new AlertWatchService({ pool, settings });
  const starterAutomations = new StarterAutomationService({
    pool,
    clock: systemClock,
  });

  const playbooks = new PlaybookService({ pool, clock: systemClock });
  const sandbox = new SandboxService({ pool });
  const safety = new SafetyGuard({
    approvalThresholdMinor: Number(
      process.env.APPROVAL_THRESHOLD_MINOR ?? 100000,
    ),
    volumeCapPerHour: Number(process.env.VOLUME_CAP_PER_HOUR ?? 1000),
  });
  const notifications = new NotificationService({
    pool,
    clock: systemClock,
    senders: [
      new SmtpSender({
        host: process.env.SMTP_HOST ?? "localhost",
        port: Number(process.env.SMTP_PORT ?? 1025),
        from: process.env.SMTP_FROM ?? "saturn@localhost",
        user: process.env.SMTP_USER,
        password: process.env.SMTP_PASSWORD,
      }),
      new MessengerWhatsAppSender(messenger),
    ],
  });
  const connectors = new ConnectorHealthService({ pool, clock: systemClock });

  const bosta = new BostaService(
    pool,
    shipmentStore,
    orderLifecycle,
    undefined,
    // Shared by the Bosta timer, the sync's deliveries step and the button.
    tenantSyncLock(controlPool, "saturn-bosta"),
    // One "create delivery" per order at a time (key = order id).
    tenantSyncLock(controlPool, "saturn-bosta-create"),
  );

  // Whole-system sync: one orchestrator, one schedule, one live event bus.
  // Counts Shopify Admin calls inside a sync run (shown in its audit entry).
  // Looks up the global fetch on every call, so it always goes through the
  // Shopify write guard installed on it (`installShopifyWriteGuard`).
  const shopifyFetch = countingFetch((input, init) => globalThis.fetch(input, init), SHOPIFY_ADMIN_URL);
  const productSync = new ShopifyProductSync(pool, shopifyTokens, shopifyFetch, controlPool);
  const shopifyOrderSync = new ShopifyOrderSync(pool, shopifyTokens, orderStore, reservations, shopifyFetch);
  const orderBackfill = new ShopifyOrderBackfill(pool, shopifyTokens, shopifyService, shopifyFetch, shopifyOrderSync);
  const stockSync = new ShopifyStockSync(pool, shopifyTokens, inventory, adjustments, shopifyFetch);
  const events =
    process.env.NODE_ENV === "test" ? new EventBus(null) : new EventBus(controlPool, pool);
  const costSync = new ShopifyCostSync(pool, shopifyTokens, finance, shopifyFetch);
  const customerSync = new ShopifyCustomerSync(pool, shopifyTokens, shopifyFetch);
  const pendingWrites = new ShopifyPendingWrites(pool, shopifyTokens, {
    orders: shopifyOrderSync,
    customers: customerSync,
    costs: costSync,
    products: productSync,
    orderEdits: new ShopifyOrderEdits(pool, shopifyTokens, shopifyFetch),
  });
  const syncService = new SyncService({
    pool,
    lockPool: controlPool,
    events,
    audit,
    productSync,
    stockSync,
    orderBackfill,
    shopifyOrderSync,
    costSync,
    customerSync,
    bosta,
    pendingWrites,
  });
  // Same advisory lock the sync engine holds: a webhook's targeted work never
  // runs alongside a sync of the same business.
  const shopifySyncLock = tenantSyncLock(controlPool);
  const testing = process.env.NODE_ENV === "test";
  const syncScheduler = new SyncScheduler(syncService, pool, {
    autoSync: !testing,
    intervalMinutes: numberEnv("SYNC_INTERVAL_MINUTES", 60),
    debounceSeconds: numberEnv("SYNC_DEBOUNCE_SECONDS", 20),
    minGapSeconds: numberEnv("SYNC_MIN_GAP_SECONDS", 60),
  });
  const activity = new ActivityRecorder(testing ? null : pool);

  const userAdmin = new UserAdminService(pool, argon2Hasher, systemClock);
  const recipes = new RecipeService({ pool, messenger, settings });
  const templates = new TemplateRegistry({ pool, connections, uses: (tenantId) => recipes.templateUses(tenantId) });
  const digest = new DigestService({ pool, messenger, settings });
  // Durable webhook inbox: Shopify order and Bosta status webhooks are stored
  // once and answered at once; this worker processes them with retries.
  const webhookInbox = new WebhookInboxService(pool);
  const inboxWorker = new InboxWorker(
    webhookInbox,
    {
      "shopify:orders/create": async (event) => {
        const imported = await shopifyService.importPayload(event.organizationId, event.payload as ShopifyOrderPayload);
        await audit.record({
          tenantId: event.organizationId,
          actorType: "system",
          actorId: null,
          action: imported.status === "imported" ? "shopify.order_imported" : "shopify.order_import_failed",
          objectType: "shopify_order_import",
          objectId: imported.id,
          after: imported,
        });
        // The webhook was answered before this ran: tell consoles now.
        events.changed(event.organizationId, "orders", null);
      },
      // A store change (product, stock, order, customer) only asks for a
      // sync soon; the sync reads the data itself. A product delete is acted
      // on at once (the incremental pull cannot see deletes): the product is
      // archived only if Shopify no longer returns it.
      // Optional instant updates (store-change webhooks); see the module.
      "shopify:store-change": storeChangeHandler({
        isLinked: async (tenantId) => (await syncService.connections(tenantId)).shopify,
        requestSoon: (tenantId, areas) => syncScheduler.requestSoon(tenantId, null, areas),
        lock: shopifySyncLock,
        archiveDeleted: (tenantId, gid) => productSync.archiveDeletedInShopify(tenantId, gid),
        changed: (tenantId, area) => events.changed(tenantId, area, null),
      }),
      "bosta:delivery-state": async (event) => {
        const outcome = await bosta.applyWebhook(event.organizationId, event.payload);
        if (outcome === "busy") throw new InboxRetryLater("A Bosta pass for this business is running.");
        if (outcome === "applied") events.changed(event.organizationId, "shipments", null);
      },
    },
  );
  const app = buildApp({
    ...options,
    // Unit and DB tests keep the in-request path; the inbox has its own tests.
    ...(testing ? {} : { webhookInbox: { service: webhookInbox, kick: () => inboxWorker.kick() } }),
    integrationHealth: new IntegrationHealthService(pool),
    integrationHealthCenter: new IntegrationHealthCenterService({
      pool,
      observe: (tenantId) => syncService.observe(tenantId),
      nextScheduledAt: (tenantId) => syncScheduler.nextScheduledAt(tenantId),
    }),
    sync: { service: syncService, scheduler: syncScheduler, events, activity },
    syncLock: tenantSyncLock(controlPool),
    shopifyLifecycle: new ShopifyAppLifecycle(pool),
    customerTimeline: new CustomerTimelineService(pool),
    workLocks: new WorkLockService(pool),
    observability: options.observability ?? {
      analytics: new ModuleAnalyticsService(pool),
    },
    auth,
    apiKeys,
    audit,
    auditReader,
    catalog,
    productSales: new ProductSalesService(pool),
    catalogChanges,
    customers,
    customerPhones: new CustomerPhoneService(pool),
    putaway: new PutawayService(pool),
    exports: new ExportService(pool, systemClock),
    bulk: new BulkService(pool),
    userAdmin,
    platformAdmin: new PlatformAdminService({
      pool,
      shopify: shopifyService,
      users: userAdmin,
      hasher: argon2Hasher,
      sessions: sessionStore,
      webhooks: new ShopifyWebhookRegistrar(shopifyTokens),
    }),
    company: new CompanyService(pool),
    shopify: shopifyService,
    productSync,
    pendingWrites,
    orderBackfill,
    stockSync,
    bosta,
    orderLifecycle,
    cancellations,
    orderEdits: new OrderEditService(pool),
    carrierEvents: new PgProcessedEventStore(pool),
    carrierStatusMappings: { bosta: BOSTA_STATUS_MAP },
    catalogImport,
    inventory,
    stock,
    availability,
    reservations,
    adjustments,
    orders,
    duplicateDetection,
    orderValidation,
    exceptions,
    shipments,
    carriers,
    carrierWebhookSecrets: {
      bosta: process.env.BOSTA_WEBHOOK_SECRET,
      posta: process.env.POSTA_WEBHOOK_SECRET,
      jt: process.env.JT_WEBHOOK_SECRET,
    },
    outboundWebhooks,
    trackingPool: pool,
    workspaceLookup: pgWorkspaceLookup(pool),
    reports,
    operations: {
      receiving,
      cod,
      returns,
      settlements,
      dlq,
      routing,
      riskGate,
      reconciler,
      cycleCounts,
      settings,
      sourcing,
      scorecards,
      manufacturing,
      inbox,
      crm,
      starterAutomations,
      leads,
      deliveryAnalytics: new DeliveryAnalyticsService(pool),
      finance,
      dashboard: new DashboardService(pool),
      confirmations,
      callQueue: new CallQueueService(pool),
      cartRecovery: new CartRecoveryService({
        pool,
        source: new ShopifyCheckoutSource(pool, shopifyTokens),
        messenger,
        clock: systemClock,
      }),
      connections,
      reportLibrary: new ReportLibraryService(pool),
      quotes,
      approvals,
      cancellations,
      fulfillment: new FulfillmentService(pool, settings),
      customerInsights: new CustomerInsightsService(pool, settings),
      support: new SupportService(pool),
      recipes,
      messageLog,
      templates,
      digest,
      pool,
      channels: new ChannelImportService(pool, orders),
      warehouse: new WarehouseService(pool),
      handovers: new HandoverService(pool),
      cash,
      supplierAccounts,
      billSteps: new SupplierBillSteps(pool, supplierAccounts, settings),
      payouts: new PayoutService(pool),
      orderTags: new OrderTagService(pool),
      alertWatch,
      claims: new ClaimService(pool),
      playbooks,
      sandbox,
      safety,
    },
    notifications,
    connectors,
  });

  if (supabaseAuth) {
    registerSupabaseRoutes(app, { pool, auth: supabaseAuth });
  }
  // The whole-system sync now also refreshes Bosta deliveries; the Bosta
  // timer stays as the quick path for businesses that only use Bosta.
  // One process at a time per job, across every API instance.
  const jobLock = advisoryJobLock(controlPool);
  startBostaSync(app, bosta, jobLock);
  if (process.env.NODE_ENV !== "test") {
    inboxWorker.setLogger(app.log);
    app.addHook("onReady", async () => inboxWorker.start());
    app.addHook("onClose", async () => inboxWorker.stop());
    syncScheduler.setLogger(app.log);
    app.addHook("onReady", async () => {
      await events.start();
      syncScheduler.start();
    });
    app.addHook("onClose", async () => {
      syncScheduler.stop();
      await activity.flush();
      await events.close();
    });
  }
  startConfirmationFollowUps(app, confirmations!, jobLock);
  startLeadResponseSweep(app, leads, jobLock);
  startReservationExpiry(app, reservations, jobLock);
  startRecipes(app, recipes, jobLock);
  startCatalogChangeCleaning(app, catalogChanges, jobLock);
  startMorningDigest(app, digest, jobLock);
  startAlertWatch(app, alertWatch, jobLock);
  if (process.env.NODE_ENV !== "test") {
    app.addHook("onReady", async () => {
      try {
        const changed = await encryptLegacyColumns(pool);
        if (changed > 0) app.log.info({ changed }, "encrypted stored Shopify/Bosta secrets");
      } catch (error) {
        app.log.warn({ err: error }, "could not encrypt stored secrets");
      }
    });
  }
  return app;
}

/**
 * Brings every linked business's Bosta deliveries up to date on a timer
 * (BOSTA_SYNC_MINUTES, default 10; 0 turns it off). Webhooks give the fast
 * path; this catches anything a webhook missed. Not started under tests.
 */
function startBostaSync(
  app: ReturnType<typeof buildApp>,
  bosta: BostaService,
  lock: JobLock,
): void {
  const minutes = Number(process.env.BOSTA_SYNC_MINUTES ?? 10);
  if (
    process.env.NODE_ENV === "test" ||
    !Number.isFinite(minutes) ||
    minutes <= 0
  )
    return;
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await lock("bosta-sync", async () => {
        for (const tenantId of await bosta.connectedTenants()) {
          try {
            const summary = await bosta.sync(tenantId);
            app.log.info({ tenantId, ...summary }, "bosta sync finished");
          } catch (error) {
            app.log.warn({ tenantId, err: error }, "bosta sync failed");
          }
        }
      });
    } catch (error) {
      app.log.warn({ err: error }, "bosta sync could not list businesses");
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void tick(), minutes * 60_000);
  timer.unref();
  app.addHook("onReady", async () => {
    setTimeout(() => void tick(), 5_000).unref();
  });
  app.addHook("onClose", async () => clearInterval(timer));
}

/**
 * Sends first confirmation requests and follow-ups on a timer
 * (CONFIRMATION_FOLLOWUP_MINUTES, default 5; 0 turns it off). Only
 * businesses with WhatsApp or SMS connected are messaged. Not under tests.
 */
function startConfirmationFollowUps(
  app: ReturnType<typeof buildApp>,
  confirmations: ConfirmationService,
  lock: JobLock,
): void {
  const minutes = Number(process.env.CONFIRMATION_FOLLOWUP_MINUTES ?? 5);
  if (process.env.NODE_ENV === "test" || !Number.isFinite(minutes) || minutes <= 0) return;
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const summary = await lock("confirmation-follow-ups", () =>
        confirmations.runFollowUps({
          gapHours: Number(process.env.CONFIRMATION_FOLLOWUP_HOURS ?? 4),
          maxSends: Number(process.env.CONFIRMATION_MAX_SENDS ?? 3),
          quietHours: true,
        }),
      );
      if (summary && summary.sent + summary.escalated + summary.failed > 0) {
        app.log.info(summary, "confirmation follow-ups");
      }
    } catch (error) {
      app.log.warn({ err: error }, "confirmation follow-ups failed");
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void tick(), minutes * 60_000);
  timer.unref();
  app.addHook("onClose", async () => clearInterval(timer));
}

/**
 * Lead SLA (Botopia): a lead nobody answered within LEAD_RESPONSE_MINUTES
 * (default 30; 0 turns it off) goes to the next on-shift agent. Not under tests.
 */
function startLeadResponseSweep(
  app: ReturnType<typeof buildApp>,
  leads: LeadService,
  lock: JobLock,
): void {
  const minutes = Number(process.env.LEAD_RESPONSE_MINUTES ?? 30);
  if (process.env.NODE_ENV === "test" || !Number.isFinite(minutes) || minutes <= 0) return;
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    lock("lead-response-sweep", () => leads.reassignUnanswered(minutes))
      .then((moved) => {
        if (moved && moved.length > 0) app.log.info({ moved: moved.length }, "unanswered leads reassigned");
      })
      .catch((error: unknown) => app.log.warn({ err: error }, "lead response sweep failed"))
      .finally(() => {
        running = false;
      });
  }, 60_000);
  timer.unref();
  app.addHook("onClose", async () => clearInterval(timer));
}

/** Gives stock back when a reservation made by hand passes its time (checked every minute). Not under tests. */
function startReservationExpiry(
  app: ReturnType<typeof buildApp>,
  reservations: ReservationService,
  lock: JobLock,
): void {
  if (process.env.NODE_ENV === "test") return;
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    lock("reservation-expiry", () => reservations.expireDueEverywhere())
      .then((released) => {
        if (released) app.log.info({ released }, "expired reservations released");
      })
      .catch((error: unknown) => app.log.warn({ err: error }, "reservation expiry failed"))
      .finally(() => {
        running = false;
      });
  }, 60_000);
  timer.unref();
  app.addHook("onClose", async () => clearInterval(timer));
}

/** Sends each business's morning report at its chosen hour (checked every 10 minutes). Not under tests. */
function startMorningDigest(
  app: ReturnType<typeof buildApp>,
  digest: DigestService,
  lock: JobLock,
): void {
  if (process.env.NODE_ENV === "test" || process.env.DIGEST_DISABLED === "1") return;
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    lock("morning-digest", () => digest.runDue())
      .then((n) => {
        if (n && n > 0) app.log.info({ sent: n }, "morning reports sent");
      })
      .catch((error: unknown) => app.log.warn({ err: error }, "morning report failed"))
      .finally(() => {
        running = false;
      });
  }, 10 * 60_000);
  timer.unref();
  app.addHook("onClose", async () => clearInterval(timer));
}

/** Counts each business's alert limits every 10 minutes (ALERT_CHECKS_DISABLED=1 turns it off). Not under tests. */
function startAlertWatch(
  app: ReturnType<typeof buildApp>,
  watch: AlertWatchService,
  lock: JobLock,
): void {
  if (process.env.NODE_ENV === "test" || process.env.ALERT_CHECKS_DISABLED === "1") return;
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    lock("alert-checks", () => watch.checkAll((tenantId, error) => app.log.warn({ tenantId, err: error }, "alert check failed")))
      .then((r) => {
        if (r && r.raised + r.closed > 0) app.log.info(r, "alert checks");
      })
      .catch((error: unknown) => app.log.warn({ err: error }, "alert checks failed"))
      .finally(() => {
        running = false;
      });
  }, 10 * 60_000);
  timer.unref();
  app.addHook("onClose", async () => clearInterval(timer));
}

/** Deletes catalog changes older than their keeping time, every 6 hours. Not under tests. */
function startCatalogChangeCleaning(app: ReturnType<typeof buildApp>, changes: CatalogChangeService, lock: JobLock): void {
  if (process.env.NODE_ENV === "test") return;
  const timer = setInterval(() => {
    lock("catalog-change-cleaning", () => changes.prune())
      .catch((error: unknown) => app.log.warn({ err: error }, "cleaning old catalog changes failed"));
  }, 6 * 60 * 60_000);
  timer.unref();
  app.addHook("onClose", async () => clearInterval(timer));
}

/** Runs automation recipes every 2 minutes (RECIPES_DISABLED=1 turns it off). Not under tests. */
function startRecipes(
  app: ReturnType<typeof buildApp>,
  recipes: RecipeService,
  lock: JobLock,
): void {
  if (process.env.NODE_ENV === "test" || process.env.RECIPES_DISABLED === "1") return;
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    lock("automation-recipes", () => recipes.runAll())
      .then((r) => {
        if (r && r.runs > 0) app.log.info(r, "automation recipes ran");
      })
      .catch((error: unknown) => app.log.warn({ err: error }, "automation recipes failed"))
      .finally(() => {
        running = false;
      });
  }, 2 * 60_000);
  timer.unref();
  app.addHook("onClose", async () => clearInterval(timer));
}
