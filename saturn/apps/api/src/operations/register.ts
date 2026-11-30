import type { FastifyInstance } from "fastify";

import type { AuditWriter } from "../audit/types";
import type { RequestAuthenticator } from "../auth/context";
import { registerConfirmationRoutes } from "../confirmations/routes";
import { registerCartRecoveryRoutes } from "../cart-recovery/routes";
import { registerConnectionRoutes } from "../connections/routes";
import { registerReportLibraryRoutes } from "../report-library/routes";
import { registerQuoteAndApprovalRoutes } from "../quotes/routes";
import { registerDigestRoutes } from "../digest/routes";
import { registerFulfillmentRoutes } from "../fulfillment/routes";
import { registerCustomerInsightRoutes } from "../customer-insights/routes";
import { registerSupportRoutes } from "../support/routes";
import { registerRecipeRoutes } from "../recipes/routes";
import { registerDashboardRoutes } from "../dashboard/routes";
import { registerFinanceRoutes } from "../finance/routes";
import { registerReceivingRoutes, type ReceivingRouteDeps } from "../receiving/routes";
import { registerCycleCountRoutes, type CycleCountRouteDeps } from "../inventory/cycle-count-routes";
import { registerCodRoutes, type CodRouteDeps } from "../cod/routes";
import { registerRiskRoutes, type RiskRouteDeps } from "../risk/routes";
import { registerReturnsRoutes, type ReturnsRouteDeps } from "../returns/routes";
import { registerSettlementRoutes, type SettlementsRouteDeps } from "../settlements/routes";
import { registerReconciliationRoutes, type ReconciliationRouteDeps } from "../reconciliation/routes";
import { registerDlqRoutes, type DlqRouteDeps } from "../dlq/routes";
import { registerRoutingRoutes, type RoutingRouteDeps } from "../routing/routes";
import { registerPurchasingRoutes, type PurchasingRouteDeps } from "../purchase-orders/routes";
import { registerScorecardRoutes, type ScorecardRouteDeps } from "../scorecards/routes";
import { registerInboxRoutes, type InboxRouteDeps } from "../inbox/routes";
import { registerCrmRoutes, type CrmRouteDeps } from "../crm/routes";
import { registerAutomationRoutes, type AutomationRouteDeps } from "../automations/routes";
import { registerKpiRoutes, type KpiRouteDeps } from "../kpis/routes";
import { registerPlaybookRoutes, type PlaybookRouteDeps } from "../playbooks/routes";
import { registerSandboxRoutes, type SandboxRouteDeps } from "../sandbox/routes";
import { registerLeadRoutes } from "../leads/routes";
import { registerTenantSettingsRoutes } from "../settings/tenant-settings-routes";
import { registerWarehouseRoutes } from "../warehouse/routes";
import { registerDeliveryAnalyticsRoutes } from "../delivery-analytics/routes";

type SharedDeps = "requestAuth" | "audit" | "sandboxTenantId";

/** Every service the operations routes need, one object (composition root). */
export type OperationsServices = Omit<
  ReceivingRouteDeps &
    CycleCountRouteDeps &
    CodRouteDeps &
    RiskRouteDeps &
    ReturnsRouteDeps &
    SettlementsRouteDeps &
    ReconciliationRouteDeps &
    DlqRouteDeps &
    RoutingRouteDeps &
    PurchasingRouteDeps &
    ScorecardRouteDeps &
    InboxRouteDeps &
    CrmRouteDeps &
    AutomationRouteDeps &
    KpiRouteDeps &
    PlaybookRouteDeps &
    SandboxRouteDeps,
  SharedDeps
> & {
  /** Optional modules: routes are registered only when provided. */
  leads?: Parameters<typeof registerLeadRoutes>[1]["leads"];
  settings?: Parameters<typeof registerTenantSettingsRoutes>[1]["settings"];
  warehouse?: Parameters<typeof registerWarehouseRoutes>[1]["warehouse"];
  deliveryAnalytics?: Parameters<typeof registerDeliveryAnalyticsRoutes>[1]["analytics"];
  finance?: Parameters<typeof registerFinanceRoutes>[1]["finance"];
  dashboard?: Parameters<typeof registerDashboardRoutes>[1]["dashboard"];
  confirmations?: Parameters<typeof registerConfirmationRoutes>[1]["confirmations"];
  cartRecovery?: Parameters<typeof registerCartRecoveryRoutes>[1]["cartRecovery"];
  connections?: Parameters<typeof registerConnectionRoutes>[1]["connections"];
  reportLibrary?: Parameters<typeof registerReportLibraryRoutes>[1]["library"];
  quotes?: import("../quotes/service").QuoteService;
  approvals?: import("../approvals/service").ApprovalService;
  digest?: import("../digest/service").DigestService;
  fulfillment?: import("../fulfillment/service").FulfillmentService;
  customerInsights?: import("../customer-insights/service").CustomerInsightsService;
  support?: import("../support/service").SupportService;
  recipes?: import("../recipes/service").RecipeService;
  pool?: import("pg").Pool;
  channels?: import("../channels/service").ChannelImportService;
  workLocks?: import("../work-locks/service").WorkLockService;
};

export interface OperationsRouteOptions {
  services: OperationsServices;
  requestAuth: RequestAuthenticator;
  audit: AuditWriter;
  /** The tenant that is treated as the sandbox. */
  sandboxTenantId?: string;
}

/** Registers every operations domain's routes. Domain files own their routes. */
export function registerOperationRoutes(
  app: FastifyInstance,
  options: OperationsRouteOptions,
): void {
  const { services, requestAuth, audit, sandboxTenantId } = options;
  const deps = { ...services, requestAuth, audit };

  registerReceivingRoutes(app, deps);
  registerCycleCountRoutes(app, deps);
  registerCodRoutes(app, deps);
  registerRiskRoutes(app, deps);
  registerReturnsRoutes(app, deps);
  registerSettlementRoutes(app, deps);
  registerReconciliationRoutes(app, deps);
  registerDlqRoutes(app, deps);
  registerRoutingRoutes(app, deps);
  registerPurchasingRoutes(app, deps);
  registerScorecardRoutes(app, deps);
  registerInboxRoutes(app, deps);
  registerCrmRoutes(app, deps);
  registerAutomationRoutes(app, deps);
  registerKpiRoutes(app, deps);

  if (services.leads) {
    registerLeadRoutes(app, { leads: services.leads, requestAuth, audit });
  }
  if (services.settings) {
    registerTenantSettingsRoutes(app, { settings: services.settings, requestAuth, audit });
  }
  if (services.warehouse && services.settings) {
    registerWarehouseRoutes(app, {
      warehouse: services.warehouse,
      settings: services.settings,
      requestAuth,
      audit,
    });
  }
  if (services.deliveryAnalytics) {
    registerDeliveryAnalyticsRoutes(app, { analytics: services.deliveryAnalytics, requestAuth });
  }
  if (services.quotes && services.approvals) {
    registerQuoteAndApprovalRoutes(app, { quotes: services.quotes, approvals: services.approvals, requestAuth, audit });
  }
  if (services.recipes) {
    registerRecipeRoutes(app, { recipes: services.recipes, requestAuth, audit });
  }
  if (services.support) {
    registerSupportRoutes(app, { support: services.support, requestAuth, audit });
  }
  if (services.customerInsights) {
    registerCustomerInsightRoutes(app, { insights: services.customerInsights, requestAuth, audit });
  }
  if (services.fulfillment) {
    registerFulfillmentRoutes(app, { fulfillment: services.fulfillment, requestAuth, audit });
  }
  if (services.digest && services.pool) {
    registerDigestRoutes(app, { digest: services.digest, pool: services.pool, requestAuth, audit });
  }
  if (services.reportLibrary) {
    registerReportLibraryRoutes(app, { library: services.reportLibrary, requestAuth });
  }
  if (services.connections) {
    registerConnectionRoutes(app, {
      connections: services.connections,
      ...(services.confirmations ? { confirmations: services.confirmations } : {}),
      ...(services.channels ? { channels: services.channels } : {}),
      requestAuth,
      audit,
    });
  }
  if (services.cartRecovery) {
    registerCartRecoveryRoutes(app, { cartRecovery: services.cartRecovery, requestAuth, audit });
  }
  if (services.confirmations) {
    registerConfirmationRoutes(app, {
      confirmations: services.confirmations,
      ...(services.workLocks ? { workLocks: services.workLocks } : {}),
      requestAuth,
      audit,
    });
  }
  if (services.dashboard) {
    registerDashboardRoutes(app, { dashboard: services.dashboard, requestAuth });
  }
  if (services.finance) {
    registerFinanceRoutes(app, { finance: services.finance, requestAuth, audit });
  }

  registerPlaybookRoutes(app, deps);
  registerSandboxRoutes(app, {
    ...deps,
    ...(sandboxTenantId !== undefined ? { sandboxTenantId } : {}),
  });
}
