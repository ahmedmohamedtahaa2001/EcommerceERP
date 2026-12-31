/**
 * Integration Health Center rules. Pure: no database, no clock of its own.
 * Every state the console shows is decided here, once; the console only
 * turns the codes into words. Documented in
 * `saturn/docs/architecture/integration-health-center.md`.
 *
 * Ground rules:
 * - a fact the caller cannot see is `null`, never 0, and never "healthy";
 * - the connection (does the link work?) and the sync (did reading work?)
 *   are separate facts; a connected store can still fail to sync;
 * - a run that succeeded and changed nothing is still a success;
 * - an interrupted run is not a success;
 * - a run is "running" only while its business's sync lock is held, however
 *   long it takes (the caller passes that in).
 */
import type {
  ConnectionState,
  DomainFreshness,
  FreshnessDomain,
  FreshnessLevel,
  HealthIssue,
  HealthProvider,
  HealthState,
  ProviderSyncState,
} from "@saturn/contracts";

import { apiVersionNotice } from "../integrations/shopify/admin-api";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** Sync steps that read or write each provider. */
export const PROVIDER_STEPS: Record<HealthProvider, readonly string[]> = {
  shopify: ["edits", "products", "costs", "orders", "customers", "order-status", "stock", "order-history"],
  bosta: ["deliveries"],
};

export function providerOfStep(step: string): HealthProvider {
  return PROVIDER_STEPS.bosta.includes(step) ? "bosta" : "shopify";
}

/**
 * Areas whose freshness is measured, the step that refreshes each, and its
 * target. Every area is read by the full sync, which runs hourly; the
 * target allows one missed slot's worth of slack for a long run.
 */
export const FRESHNESS_AREAS: ReadonlyArray<{ provider: HealthProvider; domain: FreshnessDomain; step: string; targetMs: number }> = [
  { provider: "shopify", domain: "orders", step: "orders", targetMs: 2 * HOUR },
  { provider: "shopify", domain: "products", step: "products", targetMs: 2 * HOUR },
  { provider: "shopify", domain: "stock", step: "stock", targetMs: 2 * HOUR },
  { provider: "shopify", domain: "customers", step: "customers", targetMs: 2 * HOUR },
  { provider: "shopify", domain: "costs", step: "costs", targetMs: 2 * HOUR },
  { provider: "bosta", domain: "deliveries", step: "deliveries", targetMs: 2 * HOUR },
];

/** Within target: fresh. Up to 3× target: late. Beyond: stale. */
export const STALE_FACTOR = 3;
/** People's edits waiting longer than this are slow (the sync runs at most hourly). */
export const SLOW_EDIT_MS = 90 * MINUTE;
/** Webhooks are processed within seconds; waiting longer than this is slow. */
export const SLOW_WEBHOOK_MS = 10 * MINUTE;
/** A step that failed this many times in a row is a repeated failure. */
export const REPEATED_FAILURES = 3;

export function freshnessLevel(ageMs: number | null, targetMs: number, measured: boolean): FreshnessLevel {
  if (!measured) return "unknown";
  if (ageMs === null) return "never";
  if (ageMs <= targetMs) return "fresh";
  return ageMs <= STALE_FACTOR * targetMs ? "late" : "stale";
}

/** One step's track record over the window, newest first (from the database). */
export interface StepRecord {
  step: string;
  lastSuccess: { runId: string | null; startedAt: string; finishedAt: string } | null;
  lastAttempt: { finishedAt: string; status: "success" | "failed"; error: string | null } | null;
  /** Failed attempts since the newest success (or in the whole window). */
  failureStreak: number;
  /** When the oldest failure of that streak started. */
  streakSince: string | null;
}

/**
 * Freshness of one area. Age counts from the START of the newest successful
 * refresh: the data reflects the source at some moment during that step, so
 * the start is the safe bound. Bosta's own pass (outside sync runs) counts
 * when it ended without error.
 */
export function domainFreshness(
  area: (typeof FRESHNESS_AREAS)[number],
  record: StepRecord | null,
  extra: { sourceReadUpTo: string | null; ownPass?: { at: string; error: string | null } | null },
  now: Date,
): DomainFreshness {
  let success = record?.lastSuccess ?? null;
  let source: DomainFreshness["lastSuccessSource"] = success ? "sync-run" : null;
  let attempt = record?.lastAttempt ?? null;
  const own = extra.ownPass ?? null;
  if (own) {
    if (own.error === null && (!success || Date.parse(own.at) > Date.parse(success.finishedAt))) {
      // The pass records its end time only; use it as both bounds.
      success = { runId: null, startedAt: own.at, finishedAt: own.at };
      source = "bosta-refresh";
    }
    if (!attempt || Date.parse(own.at) > Date.parse(attempt.finishedAt)) {
      attempt = { finishedAt: own.at, status: own.error === null ? "success" : "failed", error: own.error };
    }
  }
  const ageMs = success ? Math.max(0, now.getTime() - Date.parse(success.startedAt)) : null;
  return {
    provider: area.provider,
    domain: area.domain,
    step: area.step,
    lastSuccessAt: success?.finishedAt ?? null,
    lastSuccessRunId: success?.runId ?? null,
    lastSuccessSource: source,
    lastAttemptAt: attempt?.finishedAt ?? null,
    lastAttemptStatus: attempt?.status ?? null,
    lastAttemptError: attempt?.status === "failed" ? attempt.error : null,
    sourceReadUpTo: extra.sourceReadUpTo,
    ageMs,
    targetMs: area.targetMs,
    level: freshnessLevel(ageMs, area.targetMs, true),
    // A success from Bosta's own pass, newer than the last attempt in a sync run, ends the streak.
    failureStreak:
      own && own.error === null && (!record?.lastAttempt || Date.parse(own.at) > Date.parse(record.lastAttempt.finishedAt))
        ? 0
        : (record?.failureStreak ?? 0),
  };
}

/** A sync run as far as one provider is concerned. */
export interface RunView {
  id: string;
  status: "running" | "success" | "partial" | "failed" | "interrupted";
  startedAt: string;
  finishedAt: string | null;
  steps: ReadonlyArray<{ name: string; status: "success" | "failed" | "skipped"; error: string | null }>;
}

/**
 * The provider's part of a run: success when all its steps that ran
 * succeeded, failed when all failed, partial otherwise; null when none of
 * its steps ran (the run says nothing about this provider). An interrupted
 * run counts for every provider (its steps are not recorded).
 */
export function providerRunResult(provider: HealthProvider, run: RunView): Exclude<ProviderSyncState, "running" | "never"> | null {
  if (run.status === "interrupted") return "interrupted";
  if (run.status === "running") return null;
  const mine = run.steps.filter((s) => PROVIDER_STEPS[provider].includes(s.name) && s.status !== "skipped");
  if (mine.length === 0) return null;
  const failed = mine.filter((s) => s.status === "failed").length;
  if (failed === 0) return "success";
  return failed === mine.length ? "failed" : "partial";
}

export function failedStepsOf(provider: HealthProvider | null, run: RunView): string[] {
  return run.steps
    .filter((s) => s.status === "failed" && (provider === null || PROVIDER_STEPS[provider].includes(s.name)))
    .map((s) => s.name);
}

export interface ProviderFacts {
  provider: HealthProvider;
  connection: { state: ConnectionState; lastError: string | null; uninstalledAt: string | null };
  /** True while this business's sync lock is held and the provider takes part. */
  running: boolean;
  /** The newest finished run that concerns this provider (interrupted included), with its result. */
  lastResult: { run: RunView; result: Exclude<ProviderSyncState, "running" | "never"> } | null;
  freshness: DomainFreshness[];
  /**
   * The provider's steps that refresh no measured area (edits, order status,
   * order history): only their failure streaks, for repeated failures.
   */
  otherSteps?: ReadonlyArray<{ step: string; failureStreak: number; lastAttemptAt: string | null; lastAttemptError: string | null }>;
  editsFailed: number | null;
  editsWaiting: number | null;
  oldestWaitingEditAt: string | null;
  newestFailedEditAt: string | null;
  oldestFailedEditAt: string | null;
  webhooksDead: number | null;
  webhooksWaiting: number | null;
  oldestWaitingWebhookAt: string | null;
  newestDeadWebhookAt: string | null;
  oldestDeadWebhookAt: string | null;
  failedImports: number | null;
  oldestFailedImportAt: string | null;
  newestFailedImportAt: string | null;
  /** Shopify: the business currency and the shop's (null until read). Prices and costs go to Shopify only when they agree. */
  webhookWatch?: WebhookWatchFacts | null;
  currency?: { business: string; shop: string | null; seenAt: string | null } | null;
}

/** The last look at the store's webhooks. */
export interface WebhookWatchFacts {
  checkedAt: string | null;
  missing: string[];
  restoredAt: string | null;
  missedOrders: number;
  /** Looks that failed in a row. */
  failures: number;
  error: string | null;
}

function olderThan(at: string | null, ms: number, now: Date): boolean {
  return at !== null && now.getTime() - Date.parse(at) > ms;
}

function issue(
  provider: HealthProvider,
  category: HealthIssue["category"],
  severity: HealthIssue["severity"],
  action: HealthIssue["action"],
  fields: Partial<Omit<HealthIssue, "provider" | "category" | "severity" | "action">> = {},
): HealthIssue {
  const domain = fields.domain ?? null;
  // A repeated failure of a step outside the measured areas is told apart by its step.
  const subject = domain ?? (category === "repeated-failure" ? (fields.steps?.[0] ?? null) : null);
  return {
    id: [category, provider, subject].filter(Boolean).join(":"),
    severity,
    provider,
    category,
    firstSeenAt: fields.firstSeenAt ?? null,
    lastSeenAt: fields.lastSeenAt ?? null,
    count: fields.count ?? null,
    domain,
    steps: fields.steps ?? [],
    runId: fields.runId ?? null,
    error: fields.error ?? null,
    action,
    ...(fields.currency ? { currency: fields.currency } : {}),
  };
}

/** Every open problem of one provider, most severe first. */
export function issuesOf(f: ProviderFacts, now: Date): HealthIssue[] {
  const p = f.provider;
  const out: HealthIssue[] = [];
  if (f.connection.state === "not-set-up") return out;
  if (f.connection.state === "disconnected") {
    out.push(
      issue(p, "disconnected", "critical", p === "shopify" ? "ask-platform-admin" : "open-integrations", {
        firstSeenAt: f.connection.uninstalledAt,
      }),
    );
    return out;
  }
  if (f.connection.state === "error") {
    out.push(
      issue(p, "connection-error", "critical", p === "shopify" ? "ask-platform-admin" : "open-integrations", {
        error: f.connection.lastError,
      }),
    );
  }
  if (f.currency) {
    const { business, shop, seenAt } = f.currency;
    if (shop === null) {
      // Read by the next product sync; until then no price or cost is sent.
      out.push(issue(p, "currency-unknown", "warning", f.running ? "wait-next-sync" : "sync-now", { currency: { business, shop } }));
    } else if (shop !== business) {
      out.push(issue(p, "currency-mismatch", "critical", "ask-platform-admin", { lastSeenAt: seenAt, currency: { business, shop } }));
    }
  }
  const version = p === "shopify" ? apiVersionNotice(now) : null;
  if (version) out.push(issue(p, "api-version-ending", version === "ended" ? "critical" : "warning", "ask-platform-admin"));
  // Orders still arrive with the hourly sync, so none of these is critical.
  const watch = f.webhookWatch;
  if (watch && watch.missing.length > 0) {
    out.push(issue(p, "webhooks-missing", "warning", "ask-platform-admin", { count: watch.missing.length, lastSeenAt: watch.checkedAt, error: watch.missing.join(", ") }));
  } else if (watch && watch.missedOrders > 0) {
    out.push(issue(p, "webhooks-missed", "warning", "ask-platform-admin", { count: watch.missedOrders }));
  }
  if (watch && watch.failures >= REPEATED_FAILURES) {
    out.push(issue(p, "webhooks-unchecked", "warning", "ask-platform-admin", { count: watch.failures, lastSeenAt: watch.checkedAt, error: watch.error }));
  }
  const last = f.lastResult;
  if (last === null && !f.running && f.freshness.every((d) => d.lastSuccessAt === null)) {
    out.push(issue(p, "never-synced", "critical", "sync-now"));
  }
  if (last) {
    const at = last.run.finishedAt ?? last.run.startedAt;
    const steps = failedStepsOf(p, last.run);
    const error = last.run.steps.find((s) => s.status === "failed" && PROVIDER_STEPS[p].includes(s.name))?.error ?? null;
    if (last.result === "failed") out.push(issue(p, "sync-failed", "critical", "open-run", { lastSeenAt: at, steps, runId: last.run.id, error }));
    if (last.result === "partial") out.push(issue(p, "sync-partial", "warning", "open-run", { lastSeenAt: at, steps, runId: last.run.id, error }));
    if (last.result === "interrupted" && !f.running) {
      out.push(issue(p, "sync-interrupted", "warning", "sync-now", { lastSeenAt: at, runId: last.run.id }));
    }
  }
  for (const d of f.freshness) {
    if (d.failureStreak >= REPEATED_FAILURES) {
      out.push(
        issue(p, "repeated-failure", "critical", "open-run", {
          domain: d.domain,
          steps: [d.step],
          count: d.failureStreak,
          lastSeenAt: d.lastAttemptAt,
          error: d.lastAttemptError,
        }),
      );
    }
    if (d.level === "stale" || (d.level === "never" && last !== null)) {
      out.push(issue(p, "data-stale", "critical", f.running ? "wait-next-sync" : "sync-now", { domain: d.domain, lastSeenAt: d.lastSuccessAt }));
    } else if (d.level === "late") {
      out.push(issue(p, "data-late", "warning", f.running ? "wait-next-sync" : "sync-now", { domain: d.domain, lastSeenAt: d.lastSuccessAt }));
    }
  }
  for (const s of f.otherSteps ?? []) {
    if (s.failureStreak >= REPEATED_FAILURES) {
      out.push(
        issue(p, "repeated-failure", "critical", "open-run", {
          steps: [s.step],
          count: s.failureStreak,
          lastSeenAt: s.lastAttemptAt,
          error: s.lastAttemptError,
        }),
      );
    }
  }
  if (f.editsFailed !== null && f.editsFailed > 0) {
    out.push(
      issue(p, "failed-edits", "critical", "retry-edits", {
        count: f.editsFailed,
        firstSeenAt: f.oldestFailedEditAt,
        lastSeenAt: f.newestFailedEditAt,
      }),
    );
  }
  if (olderThan(f.oldestWaitingEditAt, SLOW_EDIT_MS, now)) {
    out.push(issue(p, "slow-edits", "warning", "sync-now", { count: f.editsWaiting, firstSeenAt: f.oldestWaitingEditAt }));
  }
  if (f.webhooksDead !== null && f.webhooksDead > 0) {
    out.push(
      issue(p, "dead-webhooks", "critical", "retry-webhooks", {
        count: f.webhooksDead,
        firstSeenAt: f.oldestDeadWebhookAt,
        lastSeenAt: f.newestDeadWebhookAt,
      }),
    );
  }
  if (olderThan(f.oldestWaitingWebhookAt, SLOW_WEBHOOK_MS, now)) {
    out.push(issue(p, "slow-webhooks", "warning", "wait-next-sync", { count: f.webhooksWaiting, firstSeenAt: f.oldestWaitingWebhookAt }));
  }
  if (f.failedImports !== null && f.failedImports > 0) {
    out.push(
      issue(p, "failed-imports", "critical", "wait-next-sync", {
        count: f.failedImports,
        firstSeenAt: f.oldestFailedImportAt,
        lastSeenAt: f.newestFailedImportAt,
      }),
    );
  }
  return sortIssues(out);
}

export function sortIssues(issues: HealthIssue[]): HealthIssue[] {
  const rank = (i: HealthIssue) => (i.severity === "critical" ? 0 : 1);
  return [...issues].sort((a, b) => rank(a) - rank(b));
}

/**
 * The one state of a provider, in this order:
 * 1. disconnected: no working link (never set up, or uninstalled/turned off);
 * 2. unknown: something needed to judge it is hidden from the caller;
 * 3. attention: any critical issue;
 * 4. degraded: any warning;
 * 5. syncing: a run is going on and nothing is wrong;
 * 6. healthy.
 * A run going on never hides a problem: the sync state is shown beside it.
 */
export function stateOf(f: ProviderFacts, issues: HealthIssue[], hiddenFacts: boolean): { state: HealthState; reasons: string[] } {
  if (f.connection.state === "not-set-up" || f.connection.state === "disconnected") {
    return { state: "disconnected", reasons: f.connection.state === "disconnected" ? ["disconnected"] : ["not-set-up"] };
  }
  const reasons = [...new Set(issues.map((i) => i.category))];
  if (issues.some((i) => i.severity === "critical")) return { state: "attention", reasons };
  if (issues.length > 0) return { state: "degraded", reasons };
  if (hiddenFacts) return { state: "unknown", reasons: ["hidden-facts"] };
  if (f.running) return { state: "syncing", reasons: [] };
  return { state: "healthy", reasons: [] };
}

/** The provider's sync state for the card: running wins, then the newest result, else never. */
export function providerSyncState(f: Pick<ProviderFacts, "running" | "lastResult">): ProviderSyncState {
  if (f.running) return "running";
  return f.lastResult?.result ?? "never";
}

/** Percentile (nearest-rank) of sorted values; null when empty. */
export function percentile(sorted: readonly number[], p: number): number | null {
  if (sorted.length === 0) return null;
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length, Math.max(1, rank)) - 1]!;
}

/** Success rate: successes over finished runs (interrupted runs count as not successful); null with none finished. */
export function successRate(c: { success: number; partial: number; failed: number; interrupted: number }): number | null {
  const finished = c.success + c.partial + c.failed + c.interrupted;
  return finished === 0 ? null : c.success / finished;
}

/** Keyset cursor for the run list: the last row's start time and id. */
export function encodeRunCursor(startedAt: string, id: string): string {
  return Buffer.from(`${startedAt}|${id}`, "utf8").toString("base64url");
}

export function decodeRunCursor(cursor: string): { startedAt: string; id: string } | null {
  try {
    const [startedAt, id] = Buffer.from(cursor, "base64url").toString("utf8").split("|");
    if (!startedAt || !id || Number.isNaN(Date.parse(startedAt))) return null;
    if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
    return { startedAt, id };
  } catch {
    return null;
  }
}
