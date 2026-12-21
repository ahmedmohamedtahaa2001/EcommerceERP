import { describe, expect, it } from "vitest";

import {
  decodeRunCursor,
  domainFreshness,
  encodeRunCursor,
  FRESHNESS_AREAS,
  freshnessLevel,
  issuesOf,
  percentile,
  providerRunResult,
  providerSyncState,
  REPEATED_FAILURES,
  stateOf,
  successRate,
  type ProviderFacts,
  type RunView,
} from "../src/contexts/integration/health/center-rules";
import { HealthInputError, parseRange, toHealthRun } from "../src/contexts/integration/health/center-service";

const NOW = new Date("2026-12-20T12:00:00Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
const MIN = 60_000;
const HOUR = 60 * MIN;
const orders = FRESHNESS_AREAS.find((a) => a.domain === "orders")!;
const deliveries = FRESHNESS_AREAS.find((a) => a.domain === "deliveries")!;

function facts(over: Partial<ProviderFacts> = {}): ProviderFacts {
  return {
    provider: "shopify",
    connection: { state: "connected", lastError: null, uninstalledAt: null },
    running: false,
    lastResult: {
      run: { id: "00000000-0000-4000-8000-000000000001", status: "success", startedAt: ago(30 * MIN), finishedAt: ago(20 * MIN), steps: [] },
      result: "success",
    },
    freshness: [domainFreshness(orders, { step: "orders", lastSuccess: { runId: null, startedAt: ago(30 * MIN), finishedAt: ago(20 * MIN) }, lastAttempt: { finishedAt: ago(20 * MIN), status: "success", error: null }, failureStreak: 0, streakSince: null }, { sourceReadUpTo: null }, NOW)],
    editsFailed: 0,
    editsWaiting: 0,
    oldestWaitingEditAt: null,
    newestFailedEditAt: null,
    oldestFailedEditAt: null,
    webhooksDead: 0,
    webhooksWaiting: 0,
    oldestWaitingWebhookAt: null,
    newestDeadWebhookAt: null,
    oldestDeadWebhookAt: null,
    failedImports: 0,
    oldestFailedImportAt: null,
    newestFailedImportAt: null,
    ...over,
  };
}

describe("freshness", () => {
  it("is fresh within target, late up to 3×, stale beyond; never and unknown apart", () => {
    expect(freshnessLevel(HOUR, 2 * HOUR, true)).toBe("fresh");
    expect(freshnessLevel(3 * HOUR, 2 * HOUR, true)).toBe("late");
    expect(freshnessLevel(7 * HOUR, 2 * HOUR, true)).toBe("stale");
    expect(freshnessLevel(null, 2 * HOUR, true)).toBe("never");
    expect(freshnessLevel(HOUR, 2 * HOUR, false)).toBe("unknown");
  });

  it("counts age from the start of the newest successful refresh, not from a later failed attempt", () => {
    const d = domainFreshness(
      orders,
      {
        step: "orders",
        lastSuccess: { runId: "r1", startedAt: ago(5 * HOUR), finishedAt: ago(4 * HOUR) },
        lastAttempt: { finishedAt: ago(10 * MIN), status: "failed", error: "boom" },
        failureStreak: 2,
        streakSince: ago(2 * HOUR),
      },
      { sourceReadUpTo: ago(5 * HOUR) },
      NOW,
    );
    expect(d).toMatchObject({ ageMs: 5 * HOUR, level: "late", lastAttemptStatus: "failed", lastAttemptError: "boom", failureStreak: 2 });
  });

  it("takes Bosta's own pass when newer; a clean pass ends a failure streak", () => {
    const d = domainFreshness(
      deliveries,
      {
        step: "deliveries",
        lastSuccess: { runId: "r1", startedAt: ago(6 * HOUR), finishedAt: ago(6 * HOUR) },
        lastAttempt: { finishedAt: ago(2 * HOUR), status: "failed", error: "x" },
        failureStreak: 4,
        streakSince: ago(5 * HOUR),
      },
      { sourceReadUpTo: null, ownPass: { at: ago(5 * MIN), error: null } },
      NOW,
    );
    expect(d).toMatchObject({ level: "fresh", lastSuccessRunId: null, lastSuccessSource: "bosta-refresh", failureStreak: 0, lastAttemptStatus: "success" });
  });

  it("a successful step that changed nothing is a successful refresh, from a sync run", () => {
    const d = domainFreshness(
      orders,
      { step: "orders", lastSuccess: { runId: "r2", startedAt: ago(20 * MIN), finishedAt: ago(19 * MIN) }, lastAttempt: { finishedAt: ago(19 * MIN), status: "success", error: null }, failureStreak: 0, streakSince: null },
      { sourceReadUpTo: null },
      NOW,
    );
    expect(d).toMatchObject({ level: "fresh", ageMs: 20 * MIN, lastSuccessSource: "sync-run", lastSuccessRunId: "r2" });
  });

  it("an older clean Bosta pass does not replace a newer sync-run success", () => {
    const d = domainFreshness(
      deliveries,
      { step: "deliveries", lastSuccess: { runId: "r3", startedAt: ago(10 * MIN), finishedAt: ago(9 * MIN) }, lastAttempt: { finishedAt: ago(9 * MIN), status: "success", error: null }, failureStreak: 0, streakSince: null },
      { sourceReadUpTo: null, ownPass: { at: ago(30 * MIN), error: null } },
      NOW,
    );
    expect(d).toMatchObject({ lastSuccessSource: "sync-run", lastSuccessRunId: "r3", ageMs: 10 * MIN });
  });

  it("a failed own pass is an attempt, not a success", () => {
    const d = domainFreshness(deliveries, null, { sourceReadUpTo: null, ownPass: { at: ago(5 * MIN), error: "401" } }, NOW);
    expect(d).toMatchObject({ level: "never", lastAttemptStatus: "failed", lastAttemptError: "401", lastSuccessAt: null });
  });
});

describe("provider result of a run", () => {
  const run = (steps: RunView["steps"], status: RunView["status"] = "partial"): RunView => ({
    id: "r",
    status,
    startedAt: ago(HOUR),
    finishedAt: ago(50 * MIN),
    steps,
  });
  it("judges only the provider's own steps", () => {
    const r = run([
      { name: "products", status: "failed", error: "x" },
      { name: "orders", status: "success", error: null },
      { name: "deliveries", status: "success", error: null },
    ]);
    expect(providerRunResult("shopify", r)).toBe("partial");
    expect(providerRunResult("bosta", r)).toBe("success");
  });
  it("says nothing when none of its steps ran; interrupted counts for both", () => {
    expect(providerRunResult("bosta", run([{ name: "orders", status: "success", error: null }]))).toBeNull();
    expect(providerRunResult("bosta", run([{ name: "deliveries", status: "skipped", error: null }]))).toBeNull();
    expect(providerRunResult("bosta", run([], "interrupted"))).toBe("interrupted");
  });
  it("a successful run that changed nothing is still a success", () => {
    expect(providerRunResult("shopify", run([{ name: "orders", status: "success", error: null }], "success"))).toBe("success");
  });
});

describe("health state", () => {
  it("is healthy with nothing wrong, syncing while a run holds the lock", () => {
    const f = facts();
    expect(stateOf(f, issuesOf(f, NOW), false).state).toBe("healthy");
    const r = facts({ running: true });
    expect(stateOf(r, issuesOf(r, NOW), false).state).toBe("syncing");
    expect(providerSyncState(r)).toBe("running");
  });

  it("a running sync never hides a problem", () => {
    const f = facts({ running: true, editsFailed: 2 });
    expect(stateOf(f, issuesOf(f, NOW), false)).toMatchObject({ state: "attention", reasons: ["failed-edits"] });
  });

  it("connected but failing to sync is attention, not healthy (two separate facts)", () => {
    const f = facts({
      lastResult: {
        run: { id: "00000000-0000-4000-8000-000000000002", status: "failed", startedAt: ago(HOUR), finishedAt: ago(50 * MIN), steps: [{ name: "orders", status: "failed", error: "401" }] },
        result: "failed",
      },
    });
    const issues = issuesOf(f, NOW);
    expect(f.connection.state).toBe("connected");
    expect(issues[0]).toMatchObject({ category: "sync-failed", severity: "critical", steps: ["orders"], error: "401", action: "open-run" });
    expect(stateOf(f, issues, false).state).toBe("attention");
  });

  it("partial and late data are degraded; an interruption waits while a new run goes", () => {
    const partial = facts({
      lastResult: { run: { id: "00000000-0000-4000-8000-000000000003", status: "partial", startedAt: ago(HOUR), finishedAt: ago(50 * MIN), steps: [{ name: "stock", status: "failed", error: null }, { name: "orders", status: "success", error: null }] }, result: "partial" },
    });
    expect(stateOf(partial, issuesOf(partial, NOW), false).state).toBe("degraded");
    const interrupted = facts({
      running: true,
      lastResult: { run: { id: "00000000-0000-4000-8000-000000000004", status: "interrupted", startedAt: ago(HOUR), finishedAt: ago(50 * MIN), steps: [] }, result: "interrupted" },
    });
    expect(issuesOf(interrupted, NOW).map((i) => i.category)).not.toContain("sync-interrupted");
    expect(issuesOf({ ...interrupted, running: false }, NOW).map((i) => i.category)).toContain("sync-interrupted");
  });

  it("hidden counts make an otherwise clean provider unknown, never healthy", () => {
    const f = facts({ webhooksDead: null });
    expect(stateOf(f, issuesOf(f, NOW), true)).toEqual({ state: "unknown", reasons: ["hidden-facts"] });
  });

  it("disconnected and never set up are disconnected, with no other issues", () => {
    const gone = facts({ connection: { state: "disconnected", lastError: null, uninstalledAt: ago(HOUR) }, editsFailed: 3 });
    expect(issuesOf(gone, NOW).map((i) => [i.category, i.action])).toEqual([["disconnected", "ask-platform-admin"]]);
    expect(stateOf(gone, issuesOf(gone, NOW), false).state).toBe("disconnected");
    const none = facts({ connection: { state: "not-set-up", lastError: null, uninstalledAt: null } });
    expect(issuesOf(none, NOW)).toEqual([]);
  });

  it("flags a step failing many times in a row, a never-synced link, slow edits", () => {
    const streak = facts({ freshness: [{ ...facts().freshness[0]!, failureStreak: REPEATED_FAILURES }] });
    expect(issuesOf(streak, NOW).map((i) => i.category)).toContain("repeated-failure");
    // Steps outside the measured areas (edits, order status, order history) too, each its own issue.
    const other = facts({
      otherSteps: [
        { step: "order-history", failureStreak: REPEATED_FAILURES, lastAttemptAt: ago(MIN), lastAttemptError: "page failed" },
        { step: "edits", failureStreak: REPEATED_FAILURES + 1, lastAttemptAt: ago(MIN), lastAttemptError: null },
        { step: "order-status", failureStreak: 1, lastAttemptAt: ago(MIN), lastAttemptError: null },
      ],
    });
    expect(issuesOf(other, NOW).filter((i) => i.category === "repeated-failure").map((i) => [i.id, i.count])).toEqual([
      ["repeated-failure:shopify:order-history", REPEATED_FAILURES],
      ["repeated-failure:shopify:edits", REPEATED_FAILURES + 1],
    ]);
    const never = facts({ lastResult: null, freshness: [domainFreshness(orders, null, { sourceReadUpTo: null }, NOW)] });
    expect(issuesOf(never, NOW).map((i) => i.category)).toEqual(["never-synced"]);
    const slow = facts({ editsWaiting: 4, oldestWaitingEditAt: ago(3 * HOUR) });
    expect(issuesOf(slow, NOW)).toEqual([expect.objectContaining({ category: "slow-edits", severity: "warning", count: 4 })]);
  });
});

describe("metrics helpers", () => {
  it("success rate: successes over finished runs; interrupted is not a success; none finished is null", () => {
    expect(successRate({ success: 6, partial: 1, failed: 1, interrupted: 2 })).toBeCloseTo(0.6);
    expect(successRate({ success: 0, partial: 0, failed: 0, interrupted: 0 })).toBeNull();
  });
  it("percentile is nearest-rank", () => {
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 50)).toBe(5);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95)).toBe(10);
    expect(percentile([], 50)).toBeNull();
  });
  it("cursor round-trips and refuses garbage", () => {
    const c = encodeRunCursor("2026-12-20T10:00:00.000Z", "00000000-0000-4000-8000-000000000009");
    expect(decodeRunCursor(c)).toEqual({ startedAt: "2026-12-20T10:00:00.000Z", id: "00000000-0000-4000-8000-000000000009" });
    expect(decodeRunCursor("garbage")).toBeNull();
  });
  it("date ranges: defaults, order, limit, time zone", () => {
    expect(parseRange({ tz: "Africa/Cairo" }, NOW, 14)).toEqual({ from: "2026-12-07", to: "2026-12-20", tz: "Africa/Cairo" });
    expect(() => parseRange({ from: "2026-12-10", to: "2026-12-01" }, NOW, 14)).toThrow(HealthInputError);
    expect(() => parseRange({ from: "2026-01-01", to: "2026-12-01" }, NOW, 14)).toThrow(/92/);
    expect(() => parseRange({ tz: "Mars/Olympus" }, NOW, 14)).toThrow(/time zone/);
    expect(() => parseRange({ from: "20-12-2026" }, NOW, 14)).toThrow(/YYYY-MM-DD/);
  });
});

describe("run view", () => {
  const base = {
    id: "00000000-0000-4000-8000-000000000010",
    trigger: "scheduled" as const,
    requested_by: null,
    started_at: new Date(ago(HOUR)),
    finished_at: new Date(ago(50 * MIN)),
    duration_ms: 600_000,
  };
  it("names full, targeted and unknown runs, and the providers that took part", () => {
    const full = ["edits", "products", "costs", "orders", "customers", "order-status", "stock", "deliveries", "order-history"].map((name) => ({
      name,
      status: name === "deliveries" ? "skipped" : "success",
      durationMs: 1,
      summary: "",
      error: null,
    })) as never;
    expect(toHealthRun({ ...base, status: "success", steps: full, error: null })).toMatchObject({ kind: "full", providers: ["shopify"] });
    expect(
      toHealthRun({ ...base, status: "success", steps: [{ name: "orders", status: "success", durationMs: 1, summary: "", error: null }], error: null }),
    ).toMatchObject({ kind: "targeted" });
    expect(toHealthRun({ ...base, status: "running", finished_at: null, steps: [], error: null, lock_held: true })).toMatchObject({ kind: "unknown", lockHeld: true });
  });
  it("shows a run stored the older way as interrupted", () => {
    expect(toHealthRun({ ...base, status: "failed", steps: [], error: "Interrupted (the server restarted)." }).status).toBe("interrupted");
  });
});

describe("store currency", () => {
  it("is critical when the store sells in another currency than the business", () => {
    const issues = issuesOf(facts({ currency: { business: "EGP", shop: "USD", seenAt: ago(HOUR) } }), NOW);
    const mismatch = issues.find((i) => i.category === "currency-mismatch");
    expect(mismatch).toMatchObject({
      severity: "critical",
      action: "ask-platform-admin",
      currency: { business: "EGP", shop: "USD" },
      lastSeenAt: ago(HOUR),
    });
    expect(stateOf(facts(), issues, false).state).toBe("attention");
  });

  it("warns while the store's currency has not been read, and is quiet when they agree", () => {
    const unknown = issuesOf(facts({ currency: { business: "USD", shop: null, seenAt: null } }), NOW);
    expect(unknown.map((i) => [i.category, i.severity, i.action])).toEqual([["currency-unknown", "warning", "sync-now"]]);
    expect(issuesOf(facts({ currency: { business: "USD", shop: "USD", seenAt: ago(HOUR) } }), NOW)).toEqual([]);
    expect(issuesOf(facts({ currency: null }), NOW)).toEqual([]);
  });

  it("says nothing about currency for a disconnected store", () => {
    const issues = issuesOf(
      facts({ connection: { state: "disconnected", lastError: null, uninstalledAt: null }, currency: { business: "EGP", shop: "USD", seenAt: null } }),
      NOW,
    );
    expect(issues.map((i) => i.category)).toEqual(["disconnected"]);
  });
});
