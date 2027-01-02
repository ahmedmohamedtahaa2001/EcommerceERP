import type { FastifyInstance } from "fastify";

import type { DigestService } from "../contexts/analytics/digest/service";
import { writableShops } from "../contexts/integration/integrations/shopify/write-guard";
import type { AlertWatchService } from "../contexts/analytics/kpis/watch-service";
import type { FlowRunner } from "../contexts/automation/flows/runner";
import type { MessageRulesService } from "./message-rules";
import type { TeamNoticeService } from "../contexts/automation/notifications/team-notices";
import type { TagRuleService } from "../contexts/automation/flows/tag-rules";
import type { RecipeService } from "../contexts/automation/recipes/service";
import type { CatalogChangeService } from "../contexts/catalog/catalog/changes";
import type { LeadService } from "../contexts/customers/leads/service";
import type { BostaService } from "../contexts/integration/integrations/bosta/service";
import type { ThreadKeeper } from "../contexts/support/conversations/thread-keeper";
import type { ShopifyWebhookWatch } from "../contexts/integration/integrations/shopify/webhook-watch";
import type { MessageOutbox } from "../contexts/integration/whatsapp/outbox";
import type { WhatsAppMonitor } from "../contexts/integration/whatsapp/monitor";
import type { TypedChoices } from "../contexts/integration/whatsapp/typed-choices";
import type { ReservationService } from "../contexts/inventory/stock/reservation-service";
import { actorAndTenant, requirePermission, requirePrincipal, type RequestAuthenticator } from "../contexts/platform/auth/context";
import type { CartRecoveryService } from "../contexts/sales/cart-recovery/service";
import type { CallQueueService } from "../contexts/sales/confirmations/queue-service";
import type { ConfirmationService } from "../contexts/sales/confirmations/service";
import type { EventLog } from "../infrastructure/events/event-log";
import type { Job, JobScheduler } from "../infrastructure/jobs/scheduler";

const MINUTE = 60;
const HOUR = 60 * MINUTE;

/** A number of minutes from the environment; 0, or nonsense, means off. */
function minutes(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const n = Number(env[name] ?? fallback);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * Everything SATURN does by itself on a timetable, in one list. The full
 * Shopify sync and the webhook inbox keep their own (`SyncScheduler`,
 * `InboxWorker`): both already store what is due in the database.
 */
export function backgroundJobs(
  s: {
    eventLog: EventLog; callQueue: CallQueueService; bosta: BostaService; confirmations: ConfirmationService; leads: LeadService; reservations: ReservationService; recipes: RecipeService;
    flowRunner: FlowRunner; tagRules: TagRuleService; catalogChanges: CatalogChangeService; digest: DigestService; alertWatch: AlertWatchService;
    cartRecovery: CartRecoveryService; teamNotices: TeamNoticeService; messageRules: MessageRulesService;
    notifications: { closeCutOff(): Promise<number> };
    webhookWatch: Pick<ShopifyWebhookWatch, "runAll">;
    threads: Pick<ThreadKeeper, "sweep">;
    outbox: Pick<MessageOutbox, "runAll">;
    whatsapp: Pick<WhatsAppMonitor, "runAll">;
    typedChoices: Pick<TypedChoices, "clean">;
  },
  cleanRuns: () => Promise<number>,
  env: NodeJS.ProcessEnv = process.env,
): Job[] {
  const bosta = minutes(env, "BOSTA_SYNC_MINUTES", 10);
  const followUps = minutes(env, "CONFIRMATION_FOLLOWUP_MINUTES", 5);
  const leadWait = minutes(env, "LEAD_RESPONSE_MINUTES", 30);
  return [
    // Also for businesses without an automation: nothing may wait unread, and a bad event must be seen.
    { key: "domain-events", everySeconds: MINUTE, run: async () => ({ ...(await s.eventLog.accept()) }) },
    {
      // Webhooks give the fast path; this catches what a webhook missed.
      key: "bosta-sync", everySeconds: (bosta || 10) * MINUTE, off: !bosta,
      run: async ({ problem }) => {
        let businesses = 0;
        for (const tenantId of await s.bosta.connectedTenants()) {
          try { await s.bosta.sync(tenantId); businesses++; } catch (error) { problem(tenantId, error); }
        }
        return { businesses };
      },
    },
    {
      key: "confirmation-follow-ups", everySeconds: (followUps || 5) * MINUTE, off: !followUps,
      run: ({ stopping }) => s.confirmations.runFollowUps({
        stopping,
        gapHours: Number(env.CONFIRMATION_FOLLOWUP_HOURS ?? 4), maxSends: Number(env.CONFIRMATION_MAX_SENDS ?? 3), quietHours: true,
      }),
    },
    // Only businesses that chose after how many hours.
    { key: "idle-calls", everySeconds: 10 * MINUTE, run: ({ problem }) => s.callQueue.giveBackIdle(problem) },
    { key: "lead-response-sweep", everySeconds: MINUTE, off: !leadWait, run: async () => (await s.leads.reassignUnanswered(leadWait)).length },
    { key: "reservation-expiry", everySeconds: MINUTE, run: () => s.reservations.expireDueEverywhere() },
    // Finishes orders that left while the server stopped half-way.
    { key: "shipped-stock-repair", everySeconds: 10 * MINUTE, run: async ({ problem }) => ({ orders: await s.reservations.finishShipped(problem, writableShops(env)) }) },
    { key: "automation-recipes", everySeconds: 2 * MINUTE, off: env.RECIPES_DISABLED === "1", run: ({ problem, stopping }) => s.recipes.runAll(problem, stopping) },
    {
      key: "automation-flows", everySeconds: MINUTE, off: env.FLOWS_DISABLED === "1",
      run: async ({ problem }) => ({ ...(await s.flowRunner.runAll(problem)), tagged: await s.tagRules.runAll(problem) }),
    },
    // Only businesses whose owner switched it on, like the carts below.
    { key: "team-notices", everySeconds: MINUTE, off: env.TEAM_NOTICES_DISABLED === "1", run: ({ problem }) => s.teamNotices.runAll(problem) },
    // Only businesses whose owner switched it on.
    { key: "abandoned-carts", everySeconds: 15 * MINUTE, off: env.CARTS_DISABLED === "1", run: ({ problem, stopping }) => s.cartRecovery.runAll(problem, stopping) },
    // Only looks, unless SHOPIFY_WEBHOOK_REPAIR=1. Shopify drops a webhook after failed deliveries and tells nobody.
    { key: "webhook-watch", everySeconds: 6 * HOUR, off: env.WEBHOOK_WATCH_DISABLED === "1", run: ({ problem, stopping }) => s.webhookWatch.runAll(problem, stopping) },
    { key: "catalog-change-cleaning", everySeconds: 6 * HOUR, run: async () => { await s.catalogChanges.prune(); } },
    { key: "morning-digest", everySeconds: 10 * MINUTE, off: env.DIGEST_DISABLED === "1", run: ({ problem }) => s.digest.runDue(new Date(), problem) },
    { key: "alert-checks", everySeconds: 10 * MINUTE, off: env.ALERT_CHECKS_DISABLED === "1", run: ({ problem }) => s.alertWatch.checkAll(problem) },
    // Messages to customers from modules without a queue of their own.
    { key: "message-outbox", everySeconds: MINUTE, off: env.MESSAGE_OUTBOX_DISABLED === "1", run: ({ problem, stopping }) => s.outbox.runAll(problem, stopping) },
    // Only looks at the providers; sends nothing and starts nothing.
    { key: "whatsapp-health", everySeconds: 10 * MINUTE, off: env.WHATSAPP_HEALTH_DISABLED === "1", run: ({ problem, stopping }) => s.whatsapp.runAll(problem, stopping) },
    // Messages the server was reading or sending when it stopped.
    { key: "conversations-sweep", everySeconds: 2 * MINUTE, run: ({ problem }) => s.threads.sweep(problem) },
    // Order news whose sender was cut off half-way.
    { key: "cut-off-notices", everySeconds: 10 * MINUTE, run: async () => ({ closed: await s.notifications.closeCutOff() }) },
    { key: "old-messages-cleaning", everySeconds: 6 * HOUR, run: async ({ problem }) => { await s.typedChoices.clean(); return s.messageRules.clean(problem); } },
    { key: "job-history-cleaning", everySeconds: 6 * HOUR, run: cleanRuns },
  ];
}

/** Whether SATURN's own work is being done: read-only, part of Integration Health. */
export function registerJobRoutes(app: FastifyInstance, options: { jobs: Pick<JobScheduler, "view">; requestAuth: RequestAuthenticator }): void {
  app.get("/v1/integrations/health/jobs", { preHandler: requirePermission(options.requestAuth, "settings:read") }, async (request) =>
    ({ checkedAt: new Date(), jobs: await options.jobs.view(actorAndTenant(requirePrincipal(request)).tenantId) }));
}
