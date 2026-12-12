import type { Pool } from "pg";
import Redis from "ioredis";

import type { FastifyInstance } from "fastify";

import { tenantSyncLock } from "./sync/tenant-lock";
import { ShopifyWebhookRegistrar } from "./integrations/shopify/webhook-registration";
import { buildApp, type BuildAppOptions } from "./app";
import { ApiKeyService } from "./api-keys/service";
import { PgApiKeyStore } from "./api-keys/pg-store";
import { AuthService, type AuthProvider } from "./auth/service";
import { PgProfileLoader, SupabaseAuthService } from "./supabase/auth";
import { authProvider, supabaseSettings } from "./supabase/config";
import { registerSupabaseRoutes } from "./supabase/routes";
import { PgUserDirectory } from "./auth/pg-directory";
import { pgWorkspaceLookup } from "./auth/workspace";
import { argon2Hasher } from "./auth/passwords";
import { RedisRateLimiter } from "./auth/redis-rate-limiter";
import { RedisSessionStore } from "./auth/redis-session-store";
import {
  LOGIN_ATTEMPT_LIMIT,
  LOGIN_WINDOW_SECONDS,
  SESSION_TTL_SECONDS,
} from "./auth/types";
import { PgAuditReader, PgAuditWriter } from "./audit/pg";
import { StarterAutomationService } from "./automations/starter";
import { CatalogImportService } from "./catalog/import-service";
import { PgProductStore, PgVariantStore } from "./catalog/pg-store";
import { ProductSalesService } from "./catalog/sales";
import { CatalogService } from "./catalog/service";
import { CodService } from "./risk/service";
import { CrmService } from "./crm/service";
import { ExchangeService } from "./returns/exchange-service";
import { ReconcilerService } from "./reconciliation/reconciler-service";
import { RiskGateService } from "./risk/gate-service";
import { DlqService } from "./dlq/service";
import { AvailabilityService } from "./availability/service";
import { PgTenantPolicyReader } from "./availability/pg-tenant-policy";
import { ConnectorHealthService } from "./integrations/connectors/health";
import { BostaAdapter } from "./integrations/bosta/adapter";
import { PostaAdapter, JtAdapter } from "./integrations/http-carrier-adapter";
import { ExceptionService } from "./orders/exception-service";
import { DuplicateDetectionService } from "./orders/duplicate-detection-service";
import { PgExceptionStore } from "./orders/pg-exception-store";
import { PgOrderEventStore } from "./orders/pg-order-event-store";
import { PgOrderStore } from "./orders/pg-store";
import { OrderService } from "./orders/service";
import { OrderValidationService } from "./orders/validation-service";
import { InventoryService } from "./inventory/service";
import { PgBinStore, PgLocationStore } from "./inventory/pg-store";
import { KpiService } from "./kpis/service";
import {
  NotificationService,
  SmtpSender,
  MessengerWhatsAppSender,
} from "./notifications/service";
import {
  PgReservationBalanceReader,
  PgReservationStore,
} from "./stock/pg-reservation-store";
import { PgStockStore } from "./stock/pg-store";
import { RedisLock } from "./stock/redis-lock";
import { AdjustmentService } from "./stock/adjustment-service";
import { ReservationService } from "./stock/reservation-service";
import { StockService } from "./stock/service";
import type { OrderEventStore } from "./orders/types";
import { CycleCountGenerator as CycleCounts } from "./inventory/cycle-count-generator";
import { PlaybookService } from "./playbooks/service";
import { SandboxService, SafetyGuard } from "./platform/service";
import { ReportsService } from "./reports/service";
import { ReceivingService } from "./receiving/service";
import { ReturnsService } from "./returns/service";
import { LeadService } from "./leads/service";
import { assertCarrierSettings } from "./integrations/carrier-config";
import {
  DEFAULT_ESCALATE_AFTER_ATTEMPTS,
  ESCALATE_AFTER_KEY,
  routeDeliveryException,
} from "./delivery-analytics/exception-routing";
import { DeliveryAnalyticsService } from "./delivery-analytics/service";
import { FinanceService } from "./finance/service";
import { DashboardService } from "./dashboard/service";
import { ConfirmationService } from "./confirmations/service";
import { OrgMessenger } from "./connections/messaging";
import { ConnectionService } from "./connections/service";
import { SecretVault } from "./connections/vault";
import { encryptLegacyColumns } from "./connections/legacy";
import { ReportLibraryService } from "./report-library/service";
import { ApprovalService } from "./approvals/service";
import { QuoteService } from "./quotes/service";
import { DigestService } from "./digest/service";
import { FulfillmentService } from "./fulfillment/service";
import { CustomerInsightsService } from "./customer-insights/service";
import { SupportService } from "./support/service";
import { RecipeService } from "./recipes/service";
import { ChannelImportService } from "./channels/service";
import { WarehouseService } from "./warehouse/service";
import { ModuleAnalyticsService } from "./observability/module-analytics";
import { RoutingService } from "./routing/service";
import { ScorecardService } from "./scorecards/service";
import { SettlementService, csvSettlementParser } from "./settlements/service";
import { ShipmentService } from "./shipments/service";
import { PgShipmentStore } from "./shipments/pg-store";
import { CustomerService } from "./customers/service";
import { PutawayService } from "./putaway/service";
import { ExportService } from "./exports/service";
import { BulkService } from "./bulk/service";
import { UserAdminService } from "./users/service";
import { CompanyService } from "./company/service";
import { ShopifyService } from "./integrations/shopify/service";
import { AdminTokenManager } from "./integrations/shopify/admin-token";
import { ShopifyProductSync } from "./integrations/shopify/product-sync";
import { ShopifyOrderBackfill } from "./integrations/shopify/order-backfill";
import { ShopifyStockSync } from "./integrations/shopify/stock-sync";
import { ShopifyOrderSync } from "./integrations/shopify/order-sync";
import { ShopifyOrderEdits } from "./integrations/shopify/order-edits";
import { OrderEditService } from "./orders/edit-service";
import { ShopifyPendingWrites } from "./integrations/shopify/pending-writes";
import { ShopifyCostSync } from "./integrations/shopify/cost-sync";
import { ShopifyCustomerSync } from "./integrations/shopify/customer-sync";
import { ActivityRecorder } from "./audit/activity";
import { EventBus } from "./realtime/event-bus";
import { SyncScheduler } from "./sync/scheduler";
import { SyncService } from "./sync/sync-service";
import { CustomerTimelineService } from "./customers/timeline";

/** A non-negative number from the environment, or the fallback. */
function numberEnv(name: string, fallback: number): number {
  const value = Number(process.env[name] ?? fallback);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}
import { CartRecoveryService } from "./cart-recovery/service";
import { ShopifyCheckoutSource } from "./cart-recovery/shopify-source";
import { BostaService } from "./integrations/bosta/service";
import { OrderLifecycleService } from "./orders/lifecycle-service";
import { PgProcessedEventStore } from "./events/pg-processed-event-store";
import { BOSTA_STATUS_MAP } from "./shipments/normalize";
import { PgCustomerStore } from "./customers/pg-store";
import { SourcingService } from "./suppliers/service";
import { TenantSettingsService } from "./settings/service";
import { OutboundWebhookService } from "./webhooks/outbound-service";
import { InboxService } from "./inbox/service";
import { systemClock } from "@saturn/shared";
import { WorkLockService } from "./work-locks/service";
import { PlatformAdminService } from "./platform-admin/service";
import { advisoryJobLock, type JobLock } from "./jobs/exclusive";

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
  const catalog = new CatalogService({
    products: productStore,
    variants: variantStore,
    clock: systemClock,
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
  const duplicateDetection = new DuplicateDetectionService(
    orderStore,
    exceptionStore,
    systemClock,
  );
  const orders = new OrderService({
    store: orderStore,
    variants: variantStore,
    duplicateDetection,
    events: eventStore,
  });
  const shopifyService = new ShopifyService(pool, orders);
  // Bound once the confirmation service exists (it needs the lifecycle and COD services below).
  let confirmations: ConfirmationService | null = null;
  // Credentials center: provider secrets are encrypted with OPERIX_SECRETS_KEY.
  const connections = new ConnectionService({ pool, vault: SecretVault.fromEnv() });
  const messenger = new OrgMessenger(connections);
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
  const finance = new FinanceService(pool);
  const shopifyTokens = new AdminTokenManager(pool);
  const shipmentStore = new PgShipmentStore(pool);
  const orderLifecycle = new OrderLifecycleService({
    store: orderStore,
    stock: reservations,
    shipments: {
      hasShipment: async (tenantId, orderId) =>
        (await shipmentStore.list(tenantId, { orderId, limit: 1 })).length > 0,
    },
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

  const receiving = new ReceivingService({
    pool,
    stock,
    store: stockStore,
    clock: systemClock,
  });
  const cod = new CodService({ pool, clock: systemClock });
  confirmations = new ConfirmationService({
    pool,
    cod,
    lifecycle: orderLifecycle,
    exceptions: exceptionStore,
    messenger,
    clock: systemClock,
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
  const approvals = new ApprovalService(pool);
  const quotes = new QuoteService({ pool, approvals, orders, settings });
  const leads = new LeadService(pool, settings);
  const riskGate = new RiskGateService({ pool, cod });
  const exchanges = new ExchangeService({ pool, clock: systemClock });
  const reconciler = new ReconcilerService({ pool, clock: systemClock });
  const cycleCounts = new CycleCounts({ pool, clock: systemClock });

  const sourcing = new SourcingService({
    pool,
    clock: systemClock,
    approvalThresholdMinor: Number(
      process.env.PO_APPROVAL_THRESHOLD_MINOR ?? 500000,
    ),
  });
  const scorecards = new ScorecardService({ pool, clock: systemClock });
  const inbox = new InboxService({ pool, clock: systemClock });
  const kpiService = new KpiService({ pool, clock: systemClock });
  const crm = new CrmService({ pool, clock: systemClock, kpis: kpiService });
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
  );

  // Whole-system sync: one orchestrator, one schedule, one live event bus.
  const productSync = new ShopifyProductSync(pool, shopifyTokens);
  const shopifyOrderSync = new ShopifyOrderSync(pool, shopifyTokens, orderStore, reservations);
  const orderBackfill = new ShopifyOrderBackfill(pool, shopifyTokens, shopifyService, fetch, shopifyOrderSync);
  const stockSync = new ShopifyStockSync(pool, shopifyTokens, inventory, adjustments);
  const events =
    process.env.NODE_ENV === "test" ? new EventBus(null) : new EventBus(controlPool, pool);
  const costSync = new ShopifyCostSync(pool, shopifyTokens, finance);
  const customerSync = new ShopifyCustomerSync(pool, shopifyTokens);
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
    pendingWrites: new ShopifyPendingWrites(pool, shopifyTokens, {
      orders: shopifyOrderSync,
      customers: customerSync,
      costs: costSync,
      products: productSync,
      orderEdits: new ShopifyOrderEdits(pool, shopifyTokens),
    }),
  });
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
  const digest = new DigestService({ pool, messenger, settings });
  const app = buildApp({
    ...options,
    sync: { service: syncService, scheduler: syncScheduler, events, activity },
    syncLock: tenantSyncLock(controlPool),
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
    customers,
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
    orderBackfill,
    stockSync,
    bosta,
    orderLifecycle,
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
      exchanges,
      reconciler,
      cycleCounts,
      settings,
      sourcing,
      scorecards,
      inbox,
      crm,
      starterAutomations,
      leads,
      deliveryAnalytics: new DeliveryAnalyticsService(pool),
      finance,
      dashboard: new DashboardService(pool),
      confirmations,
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
      fulfillment: new FulfillmentService(pool, settings),
      customerInsights: new CustomerInsightsService(pool, settings),
      support: new SupportService(pool),
      recipes,
      digest,
      pool,
      channels: new ChannelImportService(pool, orders),
      warehouse: new WarehouseService(pool),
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
  startRecipes(app, recipes, jobLock);
  startMorningDigest(app, digest, jobLock);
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
