import { z } from "zod";

import { syncRunSchema, syncStatusResponseSchema } from "./sync";

/**
 * Integration Health Center (`/v1/integrations/health/*`). Read-only views
 * over data the sync already stores: `sync_runs`, the Shopify and Bosta
 * links, people's edits waiting for Shopify, the webhook inbox and failed
 * order imports. Rules: `saturn/docs/architecture/integration-health-center.md`.
 *
 * A count the caller is not allowed to see (row security) is `null`, never 0.
 */

export const healthProviderSchema = z.enum(["shopify", "bosta"]);
export type HealthProvider = z.infer<typeof healthProviderSchema>;

/** The one overall state of an integration (precedence: disconnected, unknown, attention, degraded, syncing, healthy). */
export const healthStateSchema = z.enum(["healthy", "syncing", "degraded", "attention", "disconnected", "unknown"]);
export type HealthState = z.infer<typeof healthStateSchema>;

/** Whether the link itself works (separate from whether syncing works). */
export const connectionStateSchema = z.enum(["connected", "error", "disconnected", "not-set-up"]);
export type ConnectionState = z.infer<typeof connectionStateSchema>;

/** The provider's own part of the newest sync results. */
export const providerSyncStateSchema = z.enum(["running", "success", "partial", "failed", "interrupted", "never"]);
export type ProviderSyncState = z.infer<typeof providerSyncStateSchema>;

/** How fresh one area's data is, against its target. */
export const freshnessLevelSchema = z.enum(["fresh", "late", "stale", "never", "unknown"]);
export type FreshnessLevel = z.infer<typeof freshnessLevelSchema>;

export const freshnessDomainSchema = z.enum(["products", "costs", "orders", "customers", "stock", "deliveries"]);
export type FreshnessDomain = z.infer<typeof freshnessDomainSchema>;

/** One area of data (orders, products, deliveries…) and how up to date it is. */
export const domainFreshnessSchema = z.object({
  provider: healthProviderSchema,
  domain: freshnessDomainSchema,
  /** The sync step that refreshes this area. */
  step: z.string(),
  /** When the newest successful refresh finished (null: none in the window). */
  lastSuccessAt: z.string().nullable(),
  /** The run of that refresh, when it was a sync run (Bosta's own pass has none). */
  lastSuccessRunId: z.string().uuid().nullable(),
  /**
   * What made that refresh: a sync run (full or targeted), or Bosta's own
   * background refresh (every few minutes, outside sync runs, not in the
   * history). Null when there is none.
   */
  lastSuccessSource: z.enum(["sync-run", "bosta-refresh"]).nullable(),
  /** The newest attempt that finished, and how it went. */
  lastAttemptAt: z.string().nullable(),
  lastAttemptStatus: z.enum(["success", "failed"]).nullable(),
  lastAttemptError: z.string().nullable(),
  /** Shopify changes made up to this time have been read (Shopify's own pull mark; null when the area has none). */
  sourceReadUpTo: z.string().nullable(),
  /** Age of the data in ms: now minus the START of the newest successful refresh (conservative). Null when unknown. */
  ageMs: z.number().nullable(),
  targetMs: z.number(),
  level: freshnessLevelSchema,
  /** The step failed this many times in a row (newest attempts first). */
  failureStreak: z.number().int().nonnegative(),
});
export type DomainFreshness = z.infer<typeof domainFreshnessSchema>;

export const issueSeveritySchema = z.enum(["critical", "warning"]);
export const issueCategorySchema = z.enum([
  "disconnected",
  "connection-error",
  "sync-failed",
  "sync-partial",
  "sync-interrupted",
  "repeated-failure",
  "never-synced",
  "data-stale",
  "data-late",
  "failed-edits",
  "slow-edits",
  "dead-webhooks",
  "slow-webhooks",
  "failed-imports",
  "currency-mismatch",
  "currency-unknown",
  "api-version-ending",
  "webhooks-missing",
  "webhooks-missed",
  "webhooks-unchecked",
]);
export type IssueCategory = z.infer<typeof issueCategorySchema>;

/** What a person can do about an issue; only actions the API really supports. */
export const issueActionSchema = z.enum([
  "open-run",
  "retry-edits",
  "retry-webhooks",
  "sync-now",
  "open-integrations",
  "ask-platform-admin",
  "wait-next-sync",
]);

export const healthIssueSchema = z.object({
  /** Stable while the problem lasts (category, provider, area). */
  id: z.string(),
  severity: issueSeveritySchema,
  provider: healthProviderSchema,
  category: issueCategorySchema,
  firstSeenAt: z.string().nullable(),
  lastSeenAt: z.string().nullable(),
  /** How many (edits, webhooks, failures in a row…); null when not countable. */
  count: z.number().int().nullable(),
  /** Area or steps concerned. */
  domain: freshnessDomainSchema.nullable(),
  steps: z.array(z.string()),
  runId: z.string().uuid().nullable(),
  /** Raw error text from the provider or step, when stored. */
  error: z.string().nullable(),
  action: issueActionSchema,
  /** currency-mismatch / currency-unknown: the business currency and the store's. */
  currency: z.object({ business: z.string(), shop: z.string().nullable() }).optional(),
});
export type HealthIssue = z.infer<typeof healthIssueSchema>;

export const providerOverviewSchema = z.object({
  provider: healthProviderSchema,
  state: healthStateSchema,
  /** Stable reason codes behind `state`. */
  reasons: z.array(z.string()),
  connection: z.object({
    state: connectionStateSchema,
    /** Shopify: the store domain. Bosta: null (no public account name is stored). */
    identity: z.string().nullable(),
    connectedSince: z.string().nullable(),
    lastCheckedAt: z.string().nullable(),
    lastError: z.string().nullable(),
  }),
  sync: z.object({
    state: providerSyncStateSchema,
    /** The run behind `state` (the active run while running). */
    runId: z.string().uuid().nullable(),
    lastResultAt: z.string().nullable(),
    lastSuccessAt: z.string().nullable(),
    failedSteps: z.array(z.string()),
    /**
     * This provider's steps the last full sync did not run (switched off,
     * e.g. order status for a store that does not accept changes). Nothing
     * they handle was read or sent in that run.
     */
    skippedSteps: z.array(z.string()),
    /** Running now: ms since the active run started (server clock). */
    activeElapsedMs: z.number().nullable(),
  }),
  history: z.object({
    /** True when all older history (Shopify orders, Bosta deliveries) has been read, and it is known to be all. */
    complete: z.boolean().nullable(),
    /** Shopify: orders read back to this date. Bosta: null. */
    readBackTo: z.string().nullable(),
    /**
     * Bosta: complete, running, partial (paging stopped moving), failed.
     * Shopify: complete, running, limited (Shopify gives the last 60 days
     * only), unknown (read to the end, not known whether that was all).
     */
    status: z.enum(["not_started", "running", "partial", "complete", "failed", "limited", "unknown"]).nullish(),
    /** Shopify: the oldest order date actually read. */
    oldestReadAt: z.string().nullish(),
  }),
  pending: z.object({
    editsWaiting: z.number().int().nullable(),
    editsFailed: z.number().int().nullable(),
    oldestWaitingEditAt: z.string().nullable(),
    webhooksWaiting: z.number().int().nullable(),
    webhooksDead: z.number().int().nullable(),
    oldestWaitingWebhookAt: z.string().nullable(),
    lastWebhookAt: z.string().nullable(),
    failedImports: z.number().int().nullable(),
  }),
  /** Shopify only: the subscriptions SATURN asked for, as last found there. Null: hidden, or never looked at. */
  webhookWatch: z.object({
    checkedAt: z.string().nullable(),
    /** Topics Shopify no longer sends. */
    missing: z.array(z.string()),
    restoredAt: z.string().nullable(),
    /** Orders of the last 24 hours that only the sync brought: their webhook never came. */
    missedOrders: z.number().int(),
    error: z.string().nullable(),
  }).nullish(),
  freshness: z.array(domainFreshnessSchema),
});
export type ProviderOverview = z.infer<typeof providerOverviewSchema>;

/** `GET /v1/integrations/health/overview`. */
export const healthOverviewResponseSchema = z.object({
  checkedAt: z.string(),
  summary: z.object({
    integrations: z.number().int(),
    connected: z.number().int(),
    needingAttention: z.number().int(),
    activeRuns: z.number().int(),
    /** Failed edits + given-up webhooks + failed imports; null when some of them are hidden from you. */
    failedItems: z.number().int().nullable(),
    /** The oldest data among connected areas (worst freshness); null when nothing is measured. */
    oldestData: z
      .object({ provider: healthProviderSchema, domain: freshnessDomainSchema, ageMs: z.number().nullable(), level: freshnessLevelSchema })
      .nullable(),
  }),
  sync: syncStatusResponseSchema.pick({ activeRun: true, lastCompletedRun: true, lastInterruption: true, inProgress: true, nextScheduledAt: true }),
  providers: z.array(providerOverviewSchema),
  issues: z.array(healthIssueSchema),
  /**
   * What the caller may see; hidden facts are null above. The dead-letter
   * queue is deliberately not reported: nothing writes to it today, so its
   * empty count would prove nothing.
   */
  visibility: z.object({ webhooks: z.boolean() }),
  /** Freshness looks back this many days of sync runs. */
  windowDays: z.number().int(),
});
export type HealthOverviewResponse = z.infer<typeof healthOverviewResponseSchema>;

/** One run in the history list, with what the console needs to show it. */
export const healthRunSchema = syncRunSchema.extend({
  /**
   * Full: every step ran or was skipped. Targeted: only some areas (a
   * store-change webhook or history catch-up). Unknown: the run recorded no
   * steps (still running, or interrupted).
   */
  kind: z.enum(["full", "targeted", "unknown"]),
  providers: z.array(healthProviderSchema),
  failedSteps: z.array(z.string()),
  /** Running only: the business's sync lock is held right now. */
  lockHeld: z.boolean().optional(),
});
export type HealthRun = z.infer<typeof healthRunSchema>;

/** `GET /v1/integrations/health/runs` (newest first, keyset paged). */
export const healthRunsResponseSchema = z.object({
  items: z.array(healthRunSchema),
  nextCursor: z.string().nullable(),
});
export type HealthRunsResponse = z.infer<typeof healthRunsResponseSchema>;

/** One record that is not in step, wherever its story is kept. */
export const healthItemSchema = z.object({
  source: z.enum(["record", "import", "order-status", "edit", "webhook", "parcel"]),
  /** For the retry of that source; null where the next sync does it. */
  id: z.string().uuid().nullable(),
  provider: healthProviderSchema,
  /** customer, cost, stock, product, order, parcel, or the webhook's topic. */
  entity: z.string(),
  operation: z.enum(["pull", "push", "import", "receive"]),
  externalId: z.string().nullable(),
  internalId: z.string().uuid().nullable(),
  /** The order's number, where there is one. */
  label: z.string().nullable(),
  /** unclear: it may have arrived; look there before sending again. */
  state: z.enum(["failed", "unclear"]),
  /** The reason is one that can pass by itself (no answer, too many requests). */
  mayPass: z.boolean(),
  /** Null: this source does not count tries. */
  attempts: z.number().int().nullable(),
  firstFailedAt: z.string().nullable(),
  lastAttemptAt: z.string().nullable(),
  lastSuccessAt: z.string().nullable(),
  nextAttemptAt: z.string().nullable(),
  error: z.string().nullable(),
  /** The reason's name, where the source keeps one. */
  code: z.string().nullable(),
  /** next-sync: tried again by itself. person: waits for somebody. */
  next: z.enum(["next-sync", "person"]),
});
export type HealthItem = z.infer<typeof healthItemSchema>;

/** `GET /v1/integrations/health/items`. Unclear ones first, then the newest. */
export const healthItemsResponseSchema = z.object({ total: z.number().int(), webhooksHidden: z.boolean(), items: z.array(healthItemSchema) });
export type HealthItemsResponse = z.infer<typeof healthItemsResponseSchema>;

/** `GET /v1/integrations/health/runs/:id`. */
export const healthRunResponseSchema = z.object({ run: healthRunSchema });

const durationStatsSchema = z.object({
  /** Completed full runs measured (success, partial, failed). */
  runs: z.number().int(),
  p50Ms: z.number().nullable(),
  p95Ms: z.number().nullable(),
  maxMs: z.number().nullable(),
});

/** `GET /v1/integrations/health/metrics`. */
export const healthMetricsResponseSchema = z.object({
  from: z.string(),
  to: z.string(),
  timeZone: z.string(),
  days: z.array(
    z.object({
      day: z.string(),
      success: z.number().int(),
      partial: z.number().int(),
      failed: z.number().int(),
      interrupted: z.number().int(),
      running: z.number().int(),
      full: durationStatsSchema,
    }),
  ),
  totals: z.object({
    runs: z.number().int(),
    success: z.number().int(),
    partial: z.number().int(),
    failed: z.number().int(),
    interrupted: z.number().int(),
    running: z.number().int(),
    /** success / finished runs (success + partial + failed + interrupted); null with no finished run. */
    successRate: z.number().nullable(),
    full: durationStatsSchema,
  }),
  /** Per step: how often it ran (not skipped) and failed in the range. */
  steps: z.array(
    z.object({
      step: z.string(),
      provider: healthProviderSchema,
      attempts: z.number().int(),
      failed: z.number().int(),
    }),
  ),
});
export type HealthMetricsResponse = z.infer<typeof healthMetricsResponseSchema>;
