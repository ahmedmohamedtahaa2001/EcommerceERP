import type { FastifyInstance } from "fastify";

import type { AuditWriter } from "../contexts/platform/audit/types";
import type { RequestAuthenticator } from "../contexts/platform/auth/context";
import { registerConfirmationRoutes } from "../contexts/sales/confirmations/routes";
import { registerCartRecoveryRoutes } from "../contexts/sales/cart-recovery/routes";
import { WhatsAppGateway } from "../contexts/integration/whatsapp/gateway";
import { type InboundDeps, WhatsAppInbound } from "../contexts/integration/whatsapp/inbound";
import { registerWhatsAppRoutes } from "../contexts/integration/whatsapp/routes";
import { registerConnectionRoutes } from "../contexts/integration/connections/routes";
import { registerReportLibraryRoutes } from "../contexts/analytics/report-library/routes";
import { registerRoleRoutes } from "../contexts/platform/roles/routes";
import { RoleService } from "../contexts/platform/roles/service";
import { registerAccessPolicyRoutes } from "../contexts/platform/auth/access-policy";
import { registerCancellationRoutes } from "../contexts/sales/orders/cancellation-routes";
import { registerQuoteAndApprovalRoutes } from "../contexts/sales/quotes/routes";
import { registerDigestRoutes } from "../contexts/analytics/digest/routes";
import { registerFulfillmentRoutes } from "../contexts/fulfillment/fulfillment/routes";
import { registerCustomerInsightRoutes } from "../contexts/customers/customer-insights/routes";
import { registerSupportRoutes } from "../contexts/support/support/routes";
import { registerRecipeRoutes } from "../contexts/automation/recipes/routes";
import { registerMessageRulesRoutes, type MessageRulesService } from "./message-rules";
import { registerJobRoutes } from "./background-jobs";
import { registerFlowRoutes } from "../contexts/automation/flows/routes";
import type { FlowRunner, InboundAnswer } from "../contexts/automation/flows/runner";
import { registerDashboardRoutes } from "../contexts/analytics/dashboard/routes";
import { registerFinanceRoutes } from "../contexts/finance/finance/routes";
import { registerDepositRoutes } from "../contexts/finance/payments/deposit-routes";
import { registerReceivingRoutes, type ReceivingRouteDeps } from "../contexts/inventory/receiving/routes";
import { registerCycleCountRoutes, type CycleCountRouteDeps } from "../contexts/inventory/inventory/cycle-count-routes";
import { registerCodRoutes, type CodRouteDeps } from "../contexts/finance/cod/routes";
import { registerRiskRoutes, type RiskRouteDeps } from "../contexts/sales/risk/routes";
import { registerReturnsRoutes, type ReturnsRouteDeps } from "../contexts/fulfillment/returns/routes";
import { registerClaimRoutes } from "../contexts/fulfillment/returns/claim-routes";
import { registerOrderTagRoutes } from "../contexts/sales/orders/tag-routes";
import { registerCashRoutes } from "../contexts/finance/cash/routes";
import { registerSupplierAccountRoutes } from "../contexts/finance/supplier-accounts/routes";
import { registerPayoutRoutes } from "../contexts/finance/settlements/payout-routes";
import { registerSettlementRoutes, type SettlementsRouteDeps } from "../contexts/finance/settlements/routes";
import { registerReconciliationRoutes, type ReconciliationRouteDeps } from "../contexts/finance/reconciliation/routes";
import { registerDlqRoutes, type DlqRouteDeps } from "../contexts/platform/dlq/routes";
import { registerRoutingRoutes, type RoutingRouteDeps } from "../contexts/sales/routing/routes";
import { registerPurchasingRoutes, type PurchasingRouteDeps } from "../contexts/inventory/purchase-orders/routes";
import { registerScorecardRoutes, type ScorecardRouteDeps } from "../contexts/analytics/scorecards/routes";
import { registerConversationRoutes } from "../contexts/support/conversations/routes";
import { registerInboxRoutes, type InboxRouteDeps } from "../contexts/support/inbox/routes";
import { registerCrmRoutes, type CrmRouteDeps } from "../contexts/customers/crm/routes";
import { registerAutomationRoutes, type AutomationRouteDeps } from "../contexts/automation/automations/routes";
import { registerKpiRoutes, type KpiRouteDeps } from "../contexts/analytics/kpis/routes";
import { registerPlaybookRoutes, type PlaybookRouteDeps } from "../contexts/automation/playbooks/routes";
import { registerSandboxRoutes, type SandboxRouteDeps } from "../contexts/platform/sandbox/routes";
import { registerLeadRoutes } from "../contexts/customers/leads/routes";
import { registerTenantSettingsRoutes } from "../contexts/platform/settings/tenant-settings-routes";
import { registerHandoverRoutes } from "../contexts/inventory/warehouse/handover-routes";
import { registerWarehouseRoutes } from "../contexts/inventory/warehouse/routes";
import { registerDeliveryAnalyticsRoutes } from "../contexts/fulfillment/delivery-analytics/routes";
import { registerEngineeringRoutes } from "../contexts/manufacturing/engineering/routes";
import { registerPlanningRoutes } from "../contexts/manufacturing/planning/routes";
import { registerCuttingRoutes } from "../contexts/manufacturing/cutting/routes";
import { registerFloorRoutes } from "../contexts/manufacturing/floor/routes";
import { registerWorkforceRoutes } from "../contexts/manufacturing/workforce/routes";
import { registerMaterialsRoutes } from "../contexts/manufacturing/materials/routes";
import { registerProductionRoutes } from "../contexts/manufacturing/production/routes";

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
  claims?: Parameters<typeof registerClaimRoutes>[1]["claims"];
  orderTags?: Parameters<typeof registerOrderTagRoutes>[1]["tags"];
  cash?: Parameters<typeof registerCashRoutes>[1]["cash"];
  billSteps?: import("../contexts/finance/supplier-accounts/bill-steps-service").SupplierBillSteps;
  supplierAccounts?: Parameters<typeof registerSupplierAccountRoutes>[1]["supplierAccounts"];
  payouts?: Parameters<typeof registerPayoutRoutes>[1]["payouts"];
  handovers?: Parameters<typeof registerHandoverRoutes>[1]["handovers"];
  warehouse?: Parameters<typeof registerWarehouseRoutes>[1]["warehouse"];
  deliveryAnalytics?: Parameters<typeof registerDeliveryAnalyticsRoutes>[1]["analytics"];
  finance?: Parameters<typeof registerFinanceRoutes>[1]["finance"];
  deposits?: Parameters<typeof registerDepositRoutes>[1]["deposits"];
  dashboard?: Parameters<typeof registerDashboardRoutes>[1]["dashboard"];
  confirmations?: Parameters<typeof registerConfirmationRoutes>[1]["confirmations"];
  callQueue?: Parameters<typeof registerConfirmationRoutes>[1]["queue"];
  cartRecovery?: Parameters<typeof registerCartRecoveryRoutes>[1]["cartRecovery"];
  connections?: Parameters<typeof registerConnectionRoutes>[1]["connections"];
  /** The Inbox: the threads themselves, what people do with them, and customers' files. */
  conversations?: {
    service: Parameters<typeof registerConversationRoutes>[1]["conversations"];
    threads: NonNullable<InboundDeps["threads"]>;
    file: Parameters<typeof registerConversationRoutes>[1]["file"];
  };
  messageLog?: InboundDeps["messageLog"];
  /** Who carries WhatsApp messages, the shared queue, and how the connection stands. */
  whatsapp?: Omit<Parameters<typeof registerWhatsAppRoutes>[1], "requestAuth" | "audit" | "settings"> & { inbound: WhatsAppInbound };
  /** The durable webhook inbox; absent in tests. */
  webhookInbox?: Parameters<typeof registerConnectionRoutes>[1]["inbox"];
  messageRules?: MessageRulesService;
  teamNotices?: import("../contexts/automation/notifications/team-notices").TeamNoticeService;
  jobs?: Parameters<typeof registerJobRoutes>[1]["jobs"];
  marketing?: InboundDeps["marketing"];
  templates?: Parameters<typeof registerConnectionRoutes>[1]["templates"];
  reportLibrary?: Parameters<typeof registerReportLibraryRoutes>[1]["library"];
  quotes?: import("../contexts/sales/quotes/service").QuoteService;
  approvals?: import("../contexts/automation/approvals/service").ApprovalService;
  cancellations?: import("../contexts/sales/orders/cancellation-service").CancellationService;
  digest?: import("../contexts/analytics/digest/service").DigestService;
  fulfillment?: import("../contexts/fulfillment/fulfillment/service").FulfillmentService;
  customerInsights?: import("../contexts/customers/customer-insights/service").CustomerInsightsService;
  support?: import("../contexts/support/support/service").SupportService;
  recipes?: import("../contexts/automation/recipes/service").RecipeService;
  automation?: Omit<Parameters<typeof registerFlowRoutes>[1], "requestAuth" | "audit"> & { runner: import("../contexts/automation/flows/runner").FlowRunner };
  pool?: import("pg").Pool;
  channels?: import("../contexts/sales/channels/service").ChannelImportService;
  workLocks?: import("../contexts/support/work-locks/service").WorkLockService;
  /** The factory: engineering, planning and production (docs/plans/2026-12-14-manufacturing.md). */
  manufacturing?: {
    engineering: import("../contexts/manufacturing/engineering/service").EngineeringService;
    planning: import("../contexts/manufacturing/planning/service").PlanningService;
    production: import("../contexts/manufacturing/production/service").ProductionService;
    materials?: import("../contexts/manufacturing/materials/service").MaterialsService;
    cutting?: import("../contexts/manufacturing/cutting/service").CuttingService;
    floor?: import("../contexts/manufacturing/floor/service").FloorService;
    workforce?: import("../contexts/manufacturing/workforce/service").WorkforceService;
  };
};

export interface OperationsRouteOptions {
  services: OperationsServices;
  requestAuth: RequestAuthenticator;
  audit: AuditWriter;
  /** The tenant that is treated as the sandbox. */
  sandboxTenantId?: string;
}

/** A customer's message for a flow: kept, then the run goes on without making Meta wait. */
export const flowReply = (runner: FlowRunner) => async (tenantId: string, message: InboundAnswer): ReturnType<FlowRunner["reply"]> => {
  const ours = await runner.reply(tenantId, message);
  // What this pass doesn't reach, the timer does.
  if (ours) void runner.runDue(tenantId).catch(() => undefined);
  return ours;
};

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
  if (deps.conversations) {
    registerConversationRoutes(app, { conversations: deps.conversations.service, file: deps.conversations.file, requestAuth: deps.requestAuth, audit: deps.audit });
  }
  registerCrmRoutes(app, deps);
  registerAutomationRoutes(app, deps);
  registerKpiRoutes(app, deps);

  if (services.pool) {
    registerAccessPolicyRoutes(app, { pool: services.pool, requestAuth, audit });
    registerRoleRoutes(app, { roles: new RoleService(services.pool), requestAuth, audit });
  }
  if (services.leads) {
    registerLeadRoutes(app, { leads: services.leads, requestAuth, audit });
  }
  if (services.settings) {
    registerTenantSettingsRoutes(app, { settings: services.settings, requestAuth, audit });
  }
  if (services.claims) {
    registerClaimRoutes(app, { claims: services.claims, requestAuth, audit });
  }
  if (services.orderTags) {
    registerOrderTagRoutes(app, { tags: services.orderTags, requestAuth, audit });
  }
  if (services.cash) {
    registerCashRoutes(app, { cash: services.cash, requestAuth, audit });
  }
  if (services.supplierAccounts) {
    registerSupplierAccountRoutes(app, { supplierAccounts: services.supplierAccounts, ...(services.billSteps ? { billSteps: services.billSteps } : {}), requestAuth, audit });
  }
  if (services.payouts) {
    registerPayoutRoutes(app, { payouts: services.payouts, requestAuth, audit });
  }
  if (services.handovers) {
    registerHandoverRoutes(app, { handovers: services.handovers, requestAuth, audit });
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
    registerQuoteAndApprovalRoutes(app, { quotes: services.quotes, approvals: services.approvals, ...(services.cancellations ? { cancellations: services.cancellations } : {}), requestAuth, audit });
  }
  if (services.cancellations) {
    registerCancellationRoutes(app, { cancellations: services.cancellations, requestAuth, audit });
  }
  if (services.recipes) {
  if (services.messageRules) registerMessageRulesRoutes(app, { rules: services.messageRules, requestAuth, audit });
    registerRecipeRoutes(app, { recipes: services.recipes, notices: services.teamNotices, requestAuth, audit });
  }
  if (services.jobs) registerJobRoutes(app, { jobs: services.jobs, requestAuth });
  if (services.automation) {
    const { runner } = services.automation;
    registerFlowRoutes(app, { ...services.automation, started: (tenantId) => runner.wake(tenantId, (error) => app.log.warn({ err: error, tenantId }, "a flow started by hand waits for the next pass")), requestAuth, audit });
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
    registerReportLibraryRoutes(app, { library: services.reportLibrary, requestAuth, audit });
  }
  if (services.connections) {
    registerConnectionRoutes(app, {
      connections: services.connections,
      gateway: services.whatsapp?.gateway ?? new WhatsAppGateway({ connections: services.connections }),
      inbound: services.whatsapp?.inbound ?? new WhatsAppInbound({
        audit, connections: services.connections, log: app.log,
        ...(deps.conversations ? { threads: deps.conversations.threads } : {}),
        ...(services.messageLog ? { messageLog: services.messageLog } : {}),
        ...(services.marketing ? { marketing: services.marketing } : {}),
        ...(services.confirmations ? { confirmations: services.confirmations } : {}),
        ...(services.automation ? { automationReply: flowReply(services.automation.runner) } : {}),
      }),
      ...(services.webhookInbox ? { inbox: services.webhookInbox } : {}),
      ...(services.templates ? { templates: services.templates } : {}),
      ...(services.channels ? { channels: services.channels } : {}),
      requestAuth,
      audit,
    });
  }
  if (services.whatsapp && services.settings) {
    registerWhatsAppRoutes(app, { ...services.whatsapp, settings: services.settings, requestAuth, audit });
  }
  if (services.cartRecovery) {
    registerCartRecoveryRoutes(app, { cartRecovery: services.cartRecovery, requestAuth, audit });
  }
  if (services.confirmations && services.callQueue) {
    registerConfirmationRoutes(app, {
      confirmations: services.confirmations,
      queue: services.callQueue,
      ...(services.workLocks ? { workLocks: services.workLocks } : {}),
      ...(services.settings ? { settings: services.settings } : {}),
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
  if (services.deposits) {
    registerDepositRoutes(app, { deposits: services.deposits, requestAuth, audit });
  }
  if (services.manufacturing) {
    const { engineering, planning, production } = services.manufacturing;
    registerEngineeringRoutes(app, { engineering, requestAuth, audit });
    registerPlanningRoutes(app, { planning, requestAuth, audit });
    registerProductionRoutes(app, { production, requestAuth, audit });
    if (services.manufacturing.materials) {
      registerMaterialsRoutes(app, { materials: services.manufacturing.materials, requestAuth, audit });
    }
    if (services.manufacturing.cutting) {
      registerCuttingRoutes(app, { cutting: services.manufacturing.cutting, requestAuth, audit });
    }
    if (services.manufacturing.floor) {
      registerFloorRoutes(app, { floor: services.manufacturing.floor, requestAuth, audit });
    }
    if (services.manufacturing.workforce) {
      registerWorkforceRoutes(app, { workforce: services.manufacturing.workforce, requestAuth, audit });
    }
  }

  registerPlaybookRoutes(app, deps);
  registerSandboxRoutes(app, {
    ...deps,
    ...(sandboxTenantId !== undefined ? { sandboxTenantId } : {}),
  });
}
