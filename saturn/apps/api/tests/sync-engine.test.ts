import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";

import { activityIdOf, resourceOf } from "../src/contexts/platform/audit/activity";
import { EventBus, type SystemEvent } from "../src/infrastructure/realtime/event-bus";
import { SyncScheduler } from "../src/contexts/integration/sync/scheduler";
import { overallStatus, type SyncService, type SyncStep } from "../src/contexts/integration/sync/sync-service";

const step = (status: SyncStep["status"]): SyncStep => ({
  name: "products",
  status,
  durationMs: 1,
  summary: "",
  error: status === "failed" ? "x" : null,
});

describe("overall sync status", () => {
  it("is success when every step that ran succeeded (skipped steps don't count)", () => {
    expect(overallStatus([step("success"), step("skipped")])).toBe("success");
    expect(overallStatus([step("skipped")])).toBe("success");
  });
  it("is partial when some steps failed and failed when all did", () => {
    expect(overallStatus([step("success"), step("failed")])).toBe("partial");
    expect(overallStatus([step("failed"), step("failed"), step("skipped")])).toBe("failed");
  });
});

describe("activity helpers", () => {
  it("names the API area a route belongs to", () => {
    expect(resourceOf("/v1/orders/:id/validate")).toBe("orders");
    expect(resourceOf("/v1/inventory/adjustments")).toBe("inventory");
  });
  it("takes the :id parameter as the object acted on", () => {
    expect(activityIdOf({ id: "abc" })).toBe("abc");
    expect(activityIdOf({ tenantId: "t1" })).toBe("t1");
    expect(activityIdOf(undefined)).toBeNull();
  });
});

describe("sync scheduler", () => {
  const TENANT = "11111111-1111-4111-8111-111111111111";
  let calls: Array<{ trigger: string; by: string | null }>;
  let release: (() => void) | null;
  let sync: SyncService;

  beforeEach(() => {
    vi.useFakeTimers();
    calls = [];
    release = null;
    sync = {
      run: vi.fn(async (_t: string, trigger: string, by: string | null) => {
        calls.push({ trigger, by });
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return { status: "success", durationMs: 1 };
      }),
      lastFinishedAt: vi.fn(async () => null),
      syncableTenants: vi.fn(async () => []),
      historyPendingTenants: vi.fn(async () => []),
    } as unknown as SyncService;
  });
  afterEach(() => vi.useRealTimers());

  const scheduler = () =>
    new SyncScheduler(sync, { query: vi.fn(async () => ({ rows: [] })) } as unknown as Pool, {
      autoSync: true,
      intervalMinutes: 0,
      debounceSeconds: 20,
      minGapSeconds: 60,
    });

  it("folds a burst of changes into one run after the quiet period", async () => {
    const s = scheduler();
    for (let i = 0; i < 25; i += 1) s.requestSoon(TENANT, "user-a");
    await vi.advanceTimersByTimeAsync(19_000);
    expect(calls).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(calls).toEqual([{ trigger: "change", by: "user-a" }]);
    release?.();
    s.stop();
  });

  it("runs exactly one follow-up when changes arrive during a run", async () => {
    const s = scheduler();
    void s.runNow(TENANT, "manual", "user-a");
    await vi.advanceTimersByTimeAsync(0);
    expect(s.isRunning(TENANT)).toBe(true);
    s.requestSoon(TENANT, "user-b");
    s.requestSoon(TENANT, "user-c");
    release?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(s.isRunning(TENANT)).toBe(false);
    // the follow-up waits for the minimum gap since the manual run started
    await vi.advanceTimersByTimeAsync(61_000);
    expect(calls.map((c) => c.trigger)).toEqual(["manual", "change"]);
    expect(calls[1]?.by).toBe("user-c");
    release?.();
    s.stop();
  });

  it("does nothing when automatic sync is off (tests)", async () => {
    const s = new SyncScheduler(sync, {} as Pool, {
      autoSync: false,
      intervalMinutes: 60,
      debounceSeconds: 1,
      minGapSeconds: 0,
    });
    s.requestSoon(TENANT, null);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(calls).toHaveLength(0);
  });
});

describe("event bus (single process)", () => {
  it("coalesces a burst of changes into one event per business", async () => {
    vi.useFakeTimers();
    const bus = new EventBus(null);
    const got: SystemEvent[] = [];
    bus.subscribe("t1", (e) => got.push(e));
    bus.changed("t1", "orders", "u1");
    bus.changed("t1", "inventory", "u1");
    bus.changed("t1", "orders", "u2");
    bus.changed("t2", "orders", "u9");
    await vi.advanceTimersByTimeAsync(500);
    expect(got).toHaveLength(1);
    const e = got[0]!;
    expect(e.type).toBe("changed");
    if (e.type === "changed") expect(e.resources.sort()).toEqual(["inventory", "orders"]);
    vi.useRealTimers();
  });
});
