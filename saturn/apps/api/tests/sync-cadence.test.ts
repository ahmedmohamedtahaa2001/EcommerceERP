import type { Pool } from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { pageBringsNew } from "../src/contexts/integration/integrations/bosta/service";
import { fieldsAfterTake, sameFields } from "../src/contexts/integration/integrations/shopify/customer-sync";
import { SyncScheduler } from "../src/contexts/integration/sync/scheduler";
import { HISTORY_ONLY, stepArea, type SyncService } from "../src/contexts/integration/sync/sync-service";

/**
 * Sync cadence: unread history continues with only the history steps, never
 * a full Shopify sync, and the full sync stays once an interval.
 */
describe("sync cadence", () => {
  it("the history steps form one area; every other step is its own", () => {
    expect(stepArea("deliveries")).toBe("history");
    expect(stepArea("order-history")).toBe("history");
    expect(stepArea("orders")).toBe("orders");
    expect(stepArea("customers")).toBe("customers");
    expect(stepArea("edits")).toBe("edits");
    expect([...HISTORY_ONLY]).toEqual(["history"]);
  });

  describe("scheduler tick", () => {
    const TENANT = "33333333-3333-4333-8333-333333333333";
    let runs: Array<string[] | "all">;
    let last: Date | null;
    let pending: string[];
    let sync: SyncService;
    let recovered: () => string[];

    beforeEach(() => {
      vi.useFakeTimers();
      runs = [];
      recovered = () => [];
      sync = {
        run: vi.fn(async (_t: string, _trigger: string, _by: string | null, areas: ReadonlySet<string> | null) => {
          runs.push(areas === null ? "all" : [...areas]);
          return { status: "success", durationMs: 1, continues: false };
        }),
        lastFinishedAt: vi.fn(async () => last),
        syncableTenants: vi.fn(async () => [TENANT]),
        historyPendingTenants: vi.fn(async () => pending),
        recoverAbandonedRuns: vi.fn(async () => recovered()),
      } as unknown as SyncService;
    });
    afterEach(() => vi.useRealTimers());

    const start = () => {
      const s = new SyncScheduler(sync, { query: vi.fn(async () => ({ rows: [] })) } as unknown as Pool, {
        autoSync: true,
        intervalMinutes: 60,
        debounceSeconds: 20,
        minGapSeconds: 60,
      });
      s.start();
      return s;
    };

    it("history still unread, full sync 10 minutes ago: only the history steps", async () => {
      last = new Date(Date.now() - 10 * 60_000);
      pending = [TENANT];
      const s = start();
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(runs.length).toBeGreaterThan(0);
      expect(runs.every((r) => r !== "all" && r.join() === "history")).toBe(true);
      s.stop();
    });

    it("an hour since the last full sync: a full sync, history or not", async () => {
      last = new Date(Date.now() - 61 * 60_000);
      pending = [TENANT];
      const s = start();
      await vi.advanceTimersByTimeAsync(6 * 60_000);
      expect(runs[0]).toBe("all");
      s.stop();
    });

    it("nothing unread and a recent full sync: nothing runs", async () => {
      last = new Date(Date.now() - 10 * 60_000);
      pending = [];
      const s = start();
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(runs).toEqual([]);
      s.stop();
    });

    it("every tick (and the start) checks for abandoned runs", async () => {
      last = new Date();
      pending = [];
      const s = start();
      await vi.advanceTimersByTimeAsync(15 * 60_000);
      // start + 3 ticks of 5 minutes
      expect((sync.recoverAbandonedRuns as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThanOrEqual(4);
      s.stop();
    });

    it("a failing check never stops the sync schedule", async () => {
      last = new Date(Date.now() - 61 * 60_000);
      pending = [];
      recovered = () => {
        throw new Error("database blip");
      };
      const s = start();
      await vi.advanceTimersByTimeAsync(6 * 60_000);
      expect(runs[0]).toBe("all");
      s.stop();
    });

    it("a run that leaves history unread continues with only the history steps", async () => {
      last = new Date();
      pending = [];
      (sync.run as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
        runs.push("all");
        return { status: "success", durationMs: 1, continues: true };
      });
      const s = start();
      await s.runNow(TENANT, "manual", null);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(runs[0]).toBe("all");
      expect(runs[1]).toEqual(["history"]);
      s.stop();
    });
  });
});

describe("Bosta paging", () => {
  it("a page of deliveries already read brings nothing new", () => {
    const seen = new Set(["1", "2"]);
    expect(pageBringsNew([{ trackingNumber: "1" }, { trackingNumber: "2" }], seen)).toBe(false);
    expect(pageBringsNew([{ trackingNumber: "1" }, { trackingNumber: "3" }], seen)).toBe(true);
    expect(pageBringsNew([], seen)).toBe(false);
  });
});

describe("customers: what taking Shopify's details leaves", () => {
  const mine = { id: "me", fullName: "Mona", email: "mona@example.com", phone: "+201000000001" };

  it("keeps off a phone or email another customer has", () => {
    const after = fieldsAfterTake(mine, { fullName: "Mona", email: "x@example.com", phone: "+201000000002" }, { phoneOwner: "other", emailOwner: "other" });
    expect(sameFields(after, mine)).toBe(true);
  });

  it("takes free values, and its own email in another case", () => {
    expect(fieldsAfterTake(mine, { fullName: "Mona A", email: "new@example.com", phone: "+201000000002" }, { phoneOwner: null, emailOwner: null }))
      .toEqual({ fullName: "Mona A", email: "new@example.com", phone: "+201000000002" });
    expect(fieldsAfterTake({ ...mine, email: "Mona@Example.com" }, { fullName: "Mona", email: "mona@example.com", phone: mine.phone }, { phoneOwner: "me", emailOwner: "me" }).email)
      .toBe("Mona@Example.com");
  });

  it("a missing name or phone in Shopify keeps SATURN's", () => {
    expect(fieldsAfterTake(mine, { fullName: null, email: null, phone: null }, { phoneOwner: null, emailOwner: null })).toEqual({
      fullName: "Mona", email: "mona@example.com", phone: "+201000000001",
    });
  });
});
