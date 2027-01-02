import type { Pool } from "pg";
import { PgOrderRelatedStore } from "./contexts/sales/orders/related-store";
import Redis from "ioredis";

import type { FastifyInstance } from "fastify";

import { InboxService as WebhookInboxService } from "./contexts/integration/webhook-inbox/service";
import { InboxWorker } from "./contexts/integration/webhook-inbox/worker";
import { IntegrationHealthService } from "./contexts/integration/health/service";
import { IntegrationHealthCenterService } from "./contexts/integration/health/center-service";
import { InboxRetryLater } from "./contexts/integration/webhook-inbox/types";
import type { ShopifyOrderPayload } from "./contexts/integration/integrations/shopify/inbound";
import { pruneItemProblems } from "./contexts/integration/sync/item-problems";
import { tenantSyncLock } from "./contexts/integration/sync/tenant-lock";
import { countingFetch, SHOPIFY_ADMIN_URL } from "./infrastructure/net/call-counter";
import { ShopifyWebhookRegistrar } from "./contexts/integration/integrations/shopify/webhook-registration";
import { ShopifyWebhookWatch } from "./contexts/integration/integrations/shopify/webhook-watch";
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
import { DepositService } from "./contexts/finance/payments/deposit-service";
import { DashboardService } from "./contexts/analytics/dashboard/service";
import { CallQueueService, QUEUE_RULES } from "./contexts/sales/confirmations/queue-service";
import { DEFAULT_QUEUE_RULES, queueRulesProblem } from "@saturn/domain";
import { ASK_BY_MESSAGE } from "./contexts/sales/confirmations/routes";
import { ConfirmationService } from "./contexts/sales/confirmations/service";
import { TemplateRegistry } from "./contexts/integration/connections/templates";
import { flowReply } from "./operations/register";
import { customerFile } from "./contexts/integration/whatsapp/customer-file";
import { WhatsAppGateway } from "./contexts/integration/whatsapp/gateway";
import { storedWebhook, WhatsAppInbound } from "./contexts/integration/whatsapp/inbound";
import { WhatsAppMonitor } from "./contexts/integration/whatsapp/monitor";
import { MessageOutbox } from "./contexts/integration/whatsapp/outbox";
import { TypedChoices } from "./contexts/integration/whatsapp/typed-choices";
import { MessageLog } from "./contexts/integration/connections/message-log";
import { MarketingGate } from "./contexts/integration/connections/marketing-gate";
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
import { MessageRulesService } from "./operations/message-rules";
import { TeamNoticeService } from "./contexts/automation/notifications/team-notices";
import { RecipeService } from "./contexts/automation/recipes/service";
import { OfferService } from "./contexts/automation/flows/offers";
import { FlowRunner } from "./contexts/automation/flows/runner";
import { FlowService } from "./contexts/automation/flows/service";
import { FlowWhy } from "./contexts/automation/flows/why";
import { TagRuleService } from "./contexts/automation/flows/tag-rules";
import { flowPorts, flowWords, watchPorts } from "./operations/flow-ports";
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
import { AdminTokenManager, noticeRefusedToken } from "./contexts/integration/integrations/shopify/admin-token";
import { ShopifyProductSync } from "./contexts/integration/integrations/shopify/product-sync";
import { ShopifyOrderBackfill } from "./contexts/integration/integrations/shopify/order-backfill";
import { ShopifyStockSync } from "./contexts/integration/integrations/shopify/stock-sync";
import { ShopifyOrderSync } from "./contexts/integration/integrations/shopify/order-sync";
import { ShopifyOrderEdits } from "./contexts/integration/integrations/shopify/order-edits";
import { OrderEditService } from "./contexts/sales/orders/edit-service";
import { ShopifyOrderLink } from "./contexts/integration/integrations/shopify/order-link";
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
import { EVENT_DEAD_LETTER, EventLog } from "./infrastructure/events/event-log";
import { PgProcessedEventStore } from "./infrastructure/events/pg-processed-event-store";
import { BOSTA_STATUS_MAP } from "./contexts/fulfillment/shipments/normalize";
import { CustomerPhoneService } from "./contexts/customers/customers/phone-service";
import { PgCustomerStore } from "./contexts/customers/customers/pg-store";
import { SourcingService } from "./contexts/inventory/suppliers/service";
import { TenantSettingsService } from "./contexts/platform/settings/service";
import { OutboundWebhookService } from "./contexts/integration/webhooks/outbound-service";
import { InboxService } from "./contexts/support/inbox/service";
import { ConversationService } from "./contexts/support/conversations/service";
import { ThreadKeeper } from "./contexts/support/conversations/thread-keeper";
import { systemClock } from "@saturn/shared";
import { WorkLockService } from "./contexts/support/work-locks/service";
import { PlatformAdminService } from "./contexts/platform/platform-admin/service";
import { sharedJobLock } from "./infrastructure/jobs/exclusive";
import { JobScheduler } from "./infrastructure/jobs/scheduler";
import { backgroundJobs } from "./operations/background-jobs";

/**
 * Builds the whole application from a pool and a Redis client. `server.ts`
 * uses it to serve; the integration tests use it to exercise every route.
 */
export function buildFullApp(
  pool: Pool,
  redis: Redis,
  /** `storeWebhooks`: also in a test, webhooks are stored first and read by the workers, as in production. */
  options: BuildAppOptions & { storeWebhooks?: boolean } = {},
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
  const marketingGate = new MarketingGate(pool);
  const catalogChanges = new CatalogChangeService(pool);
  const threads = new ThreadKeeper({ pool, clock: systemClock, changed: (tenantId) => events.changed(tenantId, "conversations", null) });
  const settings = new TenantSettingsService(pool);
  // Who carries WhatsApp messages is the business's choice; modules only know the messenger and the outbox.
  const whatsappGateway = new WhatsAppGateway({ connections, settings });
  const typedChoices = new TypedChoices(pool);
  const messenger = new OrgMessenger(connections, undefined, messageLog, marketingGate, threads, { gateway: whatsappGateway, choices: typedChoices });
  const messageOutbox = new MessageOutbox({ pool, messenger, clock: systemClock });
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
    cancelGate: cancelGate(pool),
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
  const cash = new CashService(pool);
  const supplierAccounts = new SupplierAccountService(pool, cash);
  const finance = new FinanceService(pool);
  const shopifyTokens = new AdminTokenManager(pool);
  const webhookRegistrar = new ShopifyWebhookRegistrar(shopifyTokens);
  const webhookWatch = new ShopifyWebhookWatch({ pool, registrar: webhookRegistrar, audit, repair: process.env.SHOPIFY_WEBHOOK_REPAIR === "1" });
  const shipmentStore = new PgShipmentStore(pool);
  const hasShipment = async (tenantId: string, orderId: string) =>
    (await shipmentStore.list(tenantId, { orderId })).some((s) => s.status !== "cancelled");
  const orderLifecycle = new OrderLifecycleService({
    store: orderStore,
    stock: reservations,
    shipments: { hasShipment },
    cancelGate: cancelGate(pool),
  });
  const orderActionFacts = async (tenantId: string, orderId: string) => {
    const [gate, shipped] = await Promise.all([cancelGate(pool)(tenantId, orderId), hasShipment(tenantId, orderId)]);
    return { cancelWaiting: gate.waiting, hasShipment: shipped };
  };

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
    releaseStock: (tenantId, orderId, actor) => reservations.releaseForOrder(tenantId, orderId, actor),
    exceptions: exceptionStore,
    messenger,
    clock: systemClock,
    flowsOff: process.env.FLOWS_DISABLED === "1",
    asksByMessage: async (tenantId) => (await settings.get(tenantId, ASK_BY_MESSAGE, { enabled: false })).enabled,
    maxTries: async (tenantId) => {
      const rules = await settings.get(tenantId, QUEUE_RULES, DEFAULT_QUEUE_RULES);
      return (queueRulesProblem(rules) ? DEFAULT_QUEUE_RULES : rules).maxTries;
    },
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
  const eventLog = new EventLog(pool);
  const dlq = new DlqService({
    pool, clock: systemClock,
    handler: async (source, payload, tenantId) => source === EVENT_DEAD_LETTER && (await eventLog.again(tenantId, String((payload as { eventId?: unknown } | null)?.eventId ?? ""))),
  });
  const routing = new RoutingService(pool);
  const quotes = new QuoteService({ pool, approvals, orders, settings });
  const leads = new LeadService(pool);
  const riskGate = new RiskGateService({ pool, cod });
  const reconciler = new ReconcilerService({ pool });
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
  const inbox: InboxService = new InboxService({
    pool, clock: systemClock,
    sendReply: (tenantId, r, also) => conversations.replyForTicket(tenantId, r.customerId, r, r.body, r.requestId, also),
  });
  const conversations: ConversationService = new ConversationService({
    pool, clock: systemClock, messenger, tickets: inbox, changed: (tenantId) => events.changed(tenantId, "conversations", null),
    reported: (tenantId, messageIds) => threads.reported(tenantId, messageIds),
    templates: async (tenantId) => {
      const known = await templates.overview(tenantId);
      return known.templates.filter((x) => x.status === "APPROVED" && x.language === known.language && !x.needsMore && x.body !== null)
        .map((x) => ({ name: x.name, category: x.category, body: x.body!, values: x.values }));
    },
  });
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
  const shopifyFetch = noticeRefusedToken(
    countingFetch((input, init) => globalThis.fetch(input, init), SHOPIFY_ADMIN_URL),
    (shop, token) => shopifyTokens.forgetRefused(shop, token),
  );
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
  }, shopifyFetch);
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
  const cartRecovery = new CartRecoveryService({
    pool, messenger, settings, source: new ShopifyCheckoutSource(pool, shopifyTokens), clock: systemClock,
    missing: async (tenantId) => !(await messenger.hasWhatsApp(tenantId)) ? ["whatsapp"] : (await messenger.hasTemplate(tenantId, "cart_recovery_template")) ? [] : ["template"],
  });
  const teamNotices = new TeamNoticeService({ pool, messenger, settings });
  const messageRules = new MessageRulesService({ pool, settings });
  const recipes = new RecipeService({ pool, messenger, settings, clock: systemClock });
  const flows = new FlowService(pool, watchPorts(exceptionStore));
  const templates = new TemplateRegistry({
    pool, connections, uses: async (tenantId) => [...(await recipes.templateUses(tenantId)), ...(await flows.templateUses(tenantId))],
  });
  const callQueue = new CallQueueService(pool, { rules: (tenantId) => settings.get(tenantId, QUEUE_RULES, null) });
  const orderTags = new OrderTagService(pool);
  const flowRunner = new FlowRunner({
    pool, messenger, words: flowWords, clock: systemClock, off: process.env.FLOWS_DISABLED === "1",
    ports: flowPorts({ pool, confirmations: confirmations!, queue: callQueue, cancellations, lifecycle: orderLifecycle, exceptions: exceptionStore, tickets: inbox, chats: threads, returns, tags: orderTags, notes: eventStore, bosta, clock: systemClock }),
  });
  const tagRules = new TagRuleService({ pool, settings });
  const digest = new DigestService({ pool, messenger, settings });
  // Durable webhook inbox: Shopify order and Bosta status webhooks are stored
  // once and answered at once; this worker processes them with retries.
  const webhookInbox = new WebhookInboxService(pool);
  const whatsappInbound: WhatsAppInbound = new WhatsAppInbound({
    audit, connections, messageLog, marketing: marketingGate, threads, outbox: messageOutbox, choices: typedChoices, confirmations: confirmations!,
    automationReply: flowReply(flowRunner), log: { warn: (o, m) => app.log.warn(o, m) },
    // A test must never look at a real provider.
    ...(testing ? {} : { lookAgain: (tenantId, provider) => whatsappMonitor.soon(tenantId, provider, (error) => app.log.warn({ err: error, tenantId }, "could not look at the WhatsApp connection")) }),
  });
  const whatsappMonitor: WhatsAppMonitor = new WhatsAppMonitor({ pool, gateway: whatsappGateway, inbound: whatsappInbound, audit, clock: systemClock });
  const whatsappWebhook = storedWebhook({ connections, gateway: whatsappGateway, inbound: whatsappInbound });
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
    { only: ["shopify", "bosta"] },
  );
  // Customers' messages have a lane of their own: they never hold up orders, nor orders them.
  const whatsappWorker = new InboxWorker(webhookInbox, { "whatsapp:whatsapp_cloud": whatsappWebhook, "whatsapp:whatsapp_openwa": whatsappWebhook }, { only: ["whatsapp"] });
  // Before going back to a program that can't read stored WhatsApp webhooks (it would throw them away): switch storing off, wait until none waits.
  const readAtOnce = testing && options.storeWebhooks !== true;
  const store = process.env.WHATSAPP_INBOX_DISABLED !== "1";
  const kickInbox = () => { inboxWorker.kick(); whatsappWorker.kick(); };
  const app = buildApp({
    ...options,
    // Unit and DB tests keep the in-request path; the inbox has its own tests.
    ...(readAtOnce ? {} : { webhookInbox: { service: webhookInbox, kick: kickInbox } }),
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
      webhooks: webhookRegistrar,
      webhookWatch,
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
    shopifyOrderLink: new ShopifyOrderLink(pool),
    orderActionFacts,
    orderRelated: new PgOrderRelatedStore(pool),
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
      conversations: { service: conversations, threads, file: (tenantId, fileId) => customerFile({ connections }, tenantId, fileId) },
      crm,
      starterAutomations,
      leads,
      deliveryAnalytics: new DeliveryAnalyticsService(pool),
      finance,
      deposits: new DepositService(pool),
      dashboard: new DashboardService(pool),
      confirmations,
      callQueue,
      cartRecovery,
      connections,
      reportLibrary: new ReportLibraryService(pool),
      quotes,
      approvals,
      cancellations,
      fulfillment: new FulfillmentService(pool, settings),
      customerInsights: new CustomerInsightsService(pool, settings),
      support: new SupportService(pool, (tenantId, customerId) => conversations.besideTicket(tenantId, customerId)),
      recipes,
      automation: { flows, why: new FlowWhy(pool), offers: new OfferService(pool), tagRules, runner: flowRunner, canReach: (tenantId) => messenger.hasWhatsApp(tenantId) },
      messageLog,
      whatsapp: { gateway: whatsappGateway, monitor: whatsappMonitor, outbox: messageOutbox, inbound: whatsappInbound },
      ...(readAtOnce || !store ? {} : { webhookInbox: { store: webhookInbox, kick: kickInbox } }),
      marketing: marketingGate,
      teamNotices,
      messageRules,
      jobs: { view: (tenantId) => jobs.view(tenantId) },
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
      orderTags,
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
  const jobs: JobScheduler = new JobScheduler({
    pool,
    lock: sharedJobLock(controlPool),
    log: { info: (o, m) => app.log.info(o, m), warn: (o, m) => app.log.warn(o, m) },
    jobs: backgroundJobs({ outbox: messageOutbox, whatsapp: whatsappMonitor, typedChoices, eventLog, threads, callQueue, webhookWatch, bosta, confirmations: confirmations!, leads, reservations, recipes, flowRunner, tagRules, catalogChanges, digest, alertWatch, cartRecovery, teamNotices, messageRules, notifications }, async () => (await pruneItemProblems(pool)) + (await jobs.clean())),
  });
  if (process.env.NODE_ENV !== "test") {
    app.addHook("onReady", async () => jobs.start());
    // Before anything closes: the pool goes first, and a message sent by then could not be written down.
    app.addHook("preClose", async () => {
      await Promise.all([flowRunner.close(), jobs.stop()]);
    });
  }
  if (process.env.NODE_ENV !== "test") {
    for (const worker of [inboxWorker, whatsappWorker]) {
      worker.setLogger(app.log);
      app.addHook("onReady", async () => worker.start());
      app.addHook("onClose", async () => worker.stop());
    }
    syncScheduler.setLogger(app.log);
    app.addHook("onReady", async () => {
      await events.start();
      syncScheduler.start();
      // New orders, calls and parcels start their flows within seconds; the job every minute stays as the net.
      events.watch((event) => {
        if (event.type === "changed") flowRunner.wake(event.tenantId, (error) => app.log.warn({ err: error, tenantId: event.tenantId }, "a flow pass after a change failed"));
      });
    });
    app.addHook("onClose", async () => {
      syncScheduler.stop();
      await activity.flush();
      await events.close();
    });
  }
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
