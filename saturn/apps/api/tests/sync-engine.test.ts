import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";

import { activityIdOf, resourceOf } from "../src/contexts/platform/audit/activity";
import { EventBus, type SystemEvent } from "../src/infrastructure/realtime/event-bus";
import { SyncScheduler } from "../src/contexts/integration/sync/scheduler";
import {
  mergeSyncAreas,
  overallStatus,
  syncAreasForTopic,
  type SyncService,
  SyncService as SyncServiceImpl,
  type SyncStep,
} from "../src/contexts/integration/sync/sync-service";
import { countCalls, countingFetch, SHOPIFY_ADMIN_URL } from "../src/infrastructure/net/call-counter";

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

  it("asks again when something else held the business's lock", async () => {
    let busy = true;
    const areas: unknown[] = [];
    (sync as unknown as { run: unknown }).run = vi.fn(async (_t: string, _trigger: string, _by: string | null, a: ReadonlySet<string> | null) => {
      if (busy) return null;
      areas.push(a === null ? "all" : [...a]);
      return { status: "success", durationMs: 1 };
    });
    const s = scheduler();
    s.requestSoon(TENANT, "user-a", ["orders"]);
    await vi.advanceTimersByTimeAsync(21_000);
    expect(areas).toEqual([]);
    busy = false;
    await vi.advanceTimersByTimeAsync(61_000);
    expect(areas).toEqual([["orders"]]);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(areas).toHaveLength(1);
    s.stop();
  });

  it("keeps a waiting change when the hourly run takes it along and cannot run", async () => {
    let busy = true;
    const areas: unknown[] = [];
    (sync as unknown as { run: unknown }).run = vi.fn(async (_t: string, _trigger: string, _by: string | null, a: ReadonlySet<string> | null) => {
      if (busy) throw new Error("the database did not answer");
      areas.push(a === null ? "all" : [...a]);
      return { status: "success", durationMs: 1 };
    });
    const s = scheduler();
    s.requestSoon(TENANT, "user-a", ["orders"]);
    await s.runNow(TENANT, "scheduled", null);
    busy = false;
    await vi.advanceTimersByTimeAsync(61_000);
    expect(areas).toEqual([["orders"]]);
    s.stop();
  });

  it("reads the rest of a very large change soon, not an hour later", async () => {
    let left = 2;
    const areas: unknown[] = [];
    (sync as unknown as { run: unknown }).run = vi.fn(async (_t: string, _trigger: string, _by: string | null, a: ReadonlySet<string> | null) => {
      areas.push(a === null ? "all" : [...a]);
      left -= 1;
      return { status: "success", durationMs: 1, ...(left > 0 ? { moreOrders: true } : {}) };
    });
    const s = scheduler();
    await s.runNow(TENANT, "scheduled", null);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(areas).toEqual(["all", ["orders"]]);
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

describe("targeted syncs from store-change webhooks", () => {
  it("maps each webhook topic to the steps it touches", () => {
    expect(syncAreasForTopic("products/update")).toEqual(["products"]);
    expect(syncAreasForTopic("products/create")).toEqual(["products", "costs", "stock"]);
    expect(syncAreasForTopic("inventory_levels/update")).toEqual(["stock"]);
    expect(syncAreasForTopic("inventory_items/update")).toEqual(["costs", "stock"]);
    expect(syncAreasForTopic("orders/updated")).toEqual(["orders"]);
    expect(syncAreasForTopic("refunds/create")).toEqual(["orders"]);
    expect(syncAreasForTopic("customers/update")).toEqual(["customers"]);
    // Unknown topic: a full sync, never less.
    expect(syncAreasForTopic("collections/update")).toBeNull();
    expect(syncAreasForTopic("")).toBeNull();
  });

  it("folds requests: a full one wins, otherwise the union", () => {
    expect(mergeSyncAreas(new Set(["stock"]), null)).toBeNull();
    expect(mergeSyncAreas(null, new Set(["stock"]))).toBeNull();
    expect([...mergeSyncAreas(new Set(["stock"]), new Set(["orders", "stock"]))!].sort()).toEqual(["orders", "stock"]);
  });

  describe("scheduler", () => {
    const TENANT = "11111111-1111-4111-8111-111111111111";
    let runs: Array<{ trigger: string; areas: string[] | "all" }>;
    let release: (() => void) | null;
    let sync: SyncService;

    beforeEach(() => {
      vi.useFakeTimers();
      runs = [];
      release = null;
      sync = {
        run: vi.fn(async (_t: string, trigger: string, _by: string | null, areas: ReadonlySet<string> | null) => {
          runs.push({ trigger, areas: areas === null ? "all" : [...areas].sort() });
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

    it("a burst of webhooks makes one run limited to their areas", async () => {
      const s = scheduler();
      s.requestSoon(TENANT, null, ["stock"]);
      s.requestSoon(TENANT, null, ["orders"]);
      s.requestSoon(TENANT, null, ["stock"]);
      await vi.advanceTimersByTimeAsync(21_000);
      expect(runs).toEqual([{ trigger: "change", areas: ["orders", "stock"] }]);
      release?.();
    });

    it("a person's change in the same window makes it a full sync", async () => {
      const s = scheduler();
      s.requestSoon(TENANT, null, ["stock"]);
      s.requestSoon(TENANT, "user-a");
      s.requestSoon(TENANT, null, ["orders"]);
      await vi.advanceTimersByTimeAsync(21_000);
      expect(runs).toEqual([{ trigger: "change", areas: "all" }]);
      release?.();
    });

    it("webhooks during a run make one targeted follow-up", async () => {
      const s = scheduler();
      s.requestSoon(TENANT, null, ["products"]);
      await vi.advanceTimersByTimeAsync(21_000);
      s.requestSoon(TENANT, null, ["customers"]);
      s.requestSoon(TENANT, null, ["stock"]);
      release?.();
      await vi.advanceTimersByTimeAsync(61_000);
      expect(runs).toEqual([
        { trigger: "change", areas: ["products"] },
        { trigger: "change", areas: ["customers", "stock"] },
      ]);
      release?.();
    });

    it("a manual run takes over a waiting targeted request as a full sync", async () => {
      const s = scheduler();
      s.requestSoon(TENANT, null, ["stock"]);
      void s.runNow(TENANT, "manual", "user-a");
      await vi.advanceTimersByTimeAsync(30_000);
      expect(runs).toEqual([{ trigger: "manual", areas: "all" }]);
      release?.();
    });
  });

  describe("engine", () => {
    const TENANT = "22222222-2222-4222-8222-222222222222";

    function engine(orders: object = {}) {
      const queries: string[] = [];
      let savedSteps: SyncStep[] = [];
      const pool = {
        query: vi.fn(async (sql: string, params: unknown[] = []) => {
          queries.push(sql);
          if (sql.includes("from shopify_connections") && sql.includes("exists(")) {
            return { rows: [{ shopify: true, bosta: true, shop_domain: "x.myshopify.com" }] };
          }
          if (sql.includes("returning id, trigger")) {
            savedSteps = JSON.parse(String(params[3])) as SyncStep[];
            return {
              rows: [{ id: params[0], trigger: "change", status: params[1], requested_by: null, started_at: new Date(), finished_at: new Date(), duration_ms: 1, steps: savedSteps, error: null }],
            };
          }
          return { rows: [] };
        }),
        connect: vi.fn(async () => ({ query: vi.fn(async () => ({ rows: [{ ok: true }] })), release: vi.fn(), on: vi.fn(), off: vi.fn() })),
      } as unknown as Pool;
      const shopifyFetch = countingFetch(async () => new Response("{}"), SHOPIFY_ADMIN_URL);
      const ran: string[] = [];
      const ok = (name: string, extra: object = {}) =>
        vi.fn(async () => {
          ran.push(name);
          await shopifyFetch("https://x.myshopify.com/admin/api/2026-01/graphql.json");
          return { status: "success", failed: 0, errors: [], historyComplete: true, moreChanges: false, moreToRecheck: false, coverage: { verdict: "complete", access: "all", finishedAt: null, oldestReadAt: null }, ...extra };
        });
      const deps = {
        pool,
        events: new EventBus(null),
        audit: { record: vi.fn(async () => undefined) },
        pendingWrites: { run: ok("edits", { sent: 0, skipped: 0 }) },
        productSync: { runFullSync: ok("products") },
        costSync: { run: ok("costs") },
        orderBackfill: { run: ok("orders", orders) },
        customerSync: { run: ok("customers") },
        shopifyOrderSync: { push: ok("order-status"), checkCancelled: vi.fn(async () => undefined), checkPresence: vi.fn(async () => undefined), settleAttempts: vi.fn(async () => new Set()) },
        stockSync: { run: ok("stock") },
        bosta: { sync: ok("deliveries") },
      };
      const service = new SyncServiceImpl(deps as unknown as ConstructorParameters<typeof SyncServiceImpl>[0]);
      return { service, ran, queries, steps: () => savedSteps, audit: deps.audit };
    }

    it("a targeted run does people's edits, then only its areas", async () => {
      const e = engine();
      const run = await e.service.run(TENANT, "change", null, new Set(["stock"] as const));
      expect(e.ran).toEqual(["edits", "stock"]);
      expect(e.steps().map((s) => s.name)).toEqual(["edits", "stock"]);
      expect(run?.shopifyCalls).toBe(2);
      expect(e.audit.record).toHaveBeenCalledWith(expect.objectContaining({ after: expect.objectContaining({ shopifyCalls: 2, areas: ["stock"] }) }));
    });

    it("a full run records every step, ending with order-history (what the schedule looks for)", async () => {
      const e = engine();
      const run = await e.service.run(TENANT, "scheduled", null);
      expect(e.steps().map((s) => s.name)).toEqual([
        "edits", "products", "costs", "orders", "customers", "order-status", "stock", "deliveries", "order-history",
      ]);
      expect(run?.shopifyCalls).toBeGreaterThanOrEqual(8);
    });

    it("the schedule counts only full runs", async () => {
      const e = engine();
      await e.service.lastFinishedAt(TENANT);
      expect(e.queries.at(-1)).toContain(`steps @> '[{"name":"products"},{"name":"costs"},{"name":"orders"},{"name":"customers"},{"name":"stock"},{"name":"order-history"}]'::jsonb`);
    });

    it("a step that stopped at the limit of one run says so, and is read on", async () => {
      const e = engine({ moreChanges: true, moreToRecheck: true, coverage: { verdict: "limited_60_days", access: "last_60_days", finishedAt: null, oldestReadAt: null } });
      const run = await e.service.run(TENANT, "scheduled", null);
      const step = (name: string) => e.steps().find((s) => s.name === name)!;
      for (const name of ["orders", "order-history"]) {
        expect(step(name)).toMatchObject({ status: "success", partial: true });
        expect(step(name).summary).toContain("partial: more waiting in Shopify");
      }
      expect(step("order-history").summary).toContain("only the last 60 days");
      expect(run).toMatchObject({ moreOrders: true, continues: true });
      const whole = engine();
      await whole.service.run(TENANT, "scheduled", null);
      expect(whole.steps().some((s) => s.partial)).toBe(false);
    });

    it("a history run does people's edits, then only the two history steps", async () => {
      const e = engine();
      await e.service.run(TENANT, "scheduled", null, new Set(["history"] as const));
      expect(e.ran).toEqual(["edits", "deliveries", "orders"]);
      expect(e.steps().map((s) => s.name)).toEqual(["edits", "deliveries", "order-history"]);
    });
  });

  it("counts only Shopify Admin calls, only inside a counted scope", async () => {
    const f = countingFetch(async () => new Response("{}"), SHOPIFY_ADMIN_URL);
    await f("https://x.myshopify.com/admin/api/2026-01/graphql.json"); // outside: not counted
    const { calls } = await countCalls(async () => {
      await f("https://x.myshopify.com/admin/api/2026-01/graphql.json");
      await f("https://app.bosta.co/api/v2/deliveries");
      await Promise.all([f("https://y.myshopify.com/admin/oauth/access_token"), f("https://x.myshopify.com/admin/api/2026-01/graphql.json")]);
    });
    expect(calls).toBe(3);
  });
});
