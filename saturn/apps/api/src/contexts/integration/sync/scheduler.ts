import type { Pool } from "pg";

import { runAsServer } from "../../../infrastructure/supabase/request-context";
import { HISTORY_ONLY, mergeSyncAreas, type SyncArea, type SyncService, type SyncTrigger } from "./sync-service";

export interface SchedulerOptions {
  /** Off under tests: no change-triggered or scheduled runs. */
  autoSync: boolean;
  /** Full sync for every connected business this often (minutes; 0 = off). */
  intervalMinutes: number;
  /** After a change, wait this long for more changes before syncing (seconds). */
  debounceSeconds: number;
  /** Never start change-triggered syncs closer together than this (seconds). */
  minGapSeconds: number;
  log?: { info: (o: object, m: string) => void; warn: (o: object, m: string) => void };
}

/** Pause between two chunks of order history. */
const CONTINUE_AFTER_MS = 5_000;

interface Pending {
  timer: NodeJS.Timeout;
  requestedBy: string | null;
  /** Only these areas (store-change webhooks); null: a full sync. */
  areas: ReadonlySet<SyncArea> | null;
}

/**
 * Decides when the whole-system sync runs:
 *
 * - every `intervalMinutes`, for each business that has an integration and
 *   hasn't finished a sync in that time (the check reads `sync_runs`, so it
 *   survives restarts and several API processes don't double up);
 * - shortly after a change made in SATURN (`requestSoon`): changes within
 *   `debounceSeconds` are folded into one run, runs are kept at least
 *   `minGapSeconds` apart, and a change that arrives while a run is going
 *   schedules exactly one follow-up run.
 */
export class SyncScheduler {
  private readonly pending = new Map<string, Pending>();
  private readonly dirty = new Map<string, { requestedBy: string | null; areas: ReadonlySet<SyncArea> | null }>();
  private readonly running = new Set<string>();
  private readonly lastStart = new Map<string, number>();
  private interval: NodeJS.Timeout | null = null;
  private stopped = false;

  constructor(
    private readonly sync: SyncService,
    private readonly pool: Pool,
    private readonly options: SchedulerOptions,
  ) {}

  start(): void {
    void this.recoverStaleRuns();
    if (!this.options.autoSync || this.options.intervalMinutes <= 0) return;
    // Check often; each business is synced only when its hour is up.
    const everyMs = Math.min(this.options.intervalMinutes, 5) * 60_000;
    this.interval = setInterval(() => void this.tick(), everyMs);
    this.interval.unref();
    setTimeout(() => void this.tick(), 15_000).unref();
  }

  /** Sends scheduler progress and failures to the server log. */
  setLogger(log: NonNullable<SchedulerOptions["log"]>): void {
    this.options.log = log;
  }

  stop(): void {
    this.stopped = true;
    if (this.interval) clearInterval(this.interval);
    for (const p of this.pending.values()) clearTimeout(p.timer);
    this.pending.clear();
  }

  /**
   * The store link was switched off (the app was removed from Shopify):
   * drop this business's waiting and follow-up sync requests. A run already
   * going finishes on its own; its Shopify calls fail at once because the
   * token lookup needs an active link. Scheduled runs skip the business
   * because `syncableTenants` lists active links only.
   */
  forget(tenantId: string): void {
    const pending = this.pending.get(tenantId);
    if (pending) clearTimeout(pending.timer);
    this.pending.delete(tenantId);
    this.dirty.delete(tenantId);
  }

  /**
   * A change was made: sync this business soon. `areas` limits the run to
   * what a store-change webhook named (omitted: a full sync). Requests that
   * meet before the run starts are folded: any full request makes it full.
   */
  requestSoon(tenantId: string, requestedBy: string | null, areas: readonly SyncArea[] | null = null): void {
    if (this.stopped || !this.options.autoSync) return;
    let want: ReadonlySet<SyncArea> | null = areas === null ? null : new Set(areas);
    if (this.running.has(tenantId)) {
      const dirty = this.dirty.get(tenantId);
      this.dirty.set(tenantId, {
        requestedBy: requestedBy ?? dirty?.requestedBy ?? null,
        areas: dirty ? mergeSyncAreas(dirty.areas, want) : want,
      });
      return;
    }
    const existing = this.pending.get(tenantId);
    if (existing) {
      clearTimeout(existing.timer);
      want = mergeSyncAreas(existing.areas, want);
      requestedBy = requestedBy ?? existing.requestedBy;
    }
    const sinceLast = Date.now() - (this.lastStart.get(tenantId) ?? 0);
    const gapWait = Math.max(0, this.options.minGapSeconds * 1000 - sinceLast);
    const wait = Math.max(this.options.debounceSeconds * 1000, gapWait);
    // The timer must not inherit the request's signed-in user.
    const by = requestedBy;
    const timer = runAsServer(() =>
      setTimeout(() => {
        this.pending.delete(tenantId);
        void this.runNow(tenantId, "change", by, want);
      }, wait),
    );
    timer.unref();
    this.pending.set(tenantId, { timer, requestedBy: by, areas: want });
  }

  /** Runs a sync now unless one is already going for this business. */
  async runNow(
    tenantId: string,
    trigger: SyncTrigger,
    requestedBy: string | null,
    areas: ReadonlySet<SyncArea> | null = null,
  ): Promise<Awaited<ReturnType<SyncService["run"]>>> {
    if (this.running.has(tenantId)) return null;
    const pending = this.pending.get(tenantId);
    if (pending) {
      clearTimeout(pending.timer);
      this.pending.delete(tenantId);
      // The waiting request is done by this run (folded into it).
      areas = mergeSyncAreas(areas, pending.areas);
    }
    const askAgain = () => {
      if (trigger === "change") this.requestSoon(tenantId, requestedBy, areas === null ? null : [...areas]);
      else if (pending) this.requestSoon(tenantId, pending.requestedBy, pending.areas === null ? null : [...pending.areas]);
    };
    this.running.add(tenantId);
    this.lastStart.set(tenantId, Date.now());
    try {
      const run = await this.sync.run(tenantId, trigger, requestedBy, areas);
      if (run) {
        this.options.log?.info(
          { tenantId, trigger, areas: areas === null ? "all" : [...areas], status: run.status, ms: run.durationMs, shopifyCalls: run.shopifyCalls },
          "sync finished",
        );
      }
      if (run?.continues) this.continueSoon(tenantId);
      if (run?.moreOrders) this.requestSoon(tenantId, null, ["orders"]);
      // Something else holds this business's lock (a manual import, another
      // server): what was asked for is still to be done.
      // The hourly run comes back by itself; a change folded into it does not.
      if (!run) askAgain();
      return run;
    } catch (error) {
      this.options.log?.warn({ tenantId, trigger, err: error }, "sync failed");
      askAgain();
      return null;
    } finally {
      this.running.delete(tenantId);
      const dirty = this.dirty.get(tenantId);
      if (dirty) {
        this.dirty.delete(tenantId);
        this.requestSoon(tenantId, dirty.requestedBy, dirty.areas === null ? null : [...dirty.areas]);
      }
    }
  }

  /**
   * Order and delivery history are read a chunk per run (newest first);
   * while some is left, the next chunk starts a few seconds after this run
   * ends: only the history steps, not a full Shopify sync.
   */
  private continueSoon(tenantId: string): void {
    if (this.stopped || !this.options.autoSync) return;
    const timer = runAsServer(() =>
      setTimeout(() => void this.runNow(tenantId, "scheduled", null, HISTORY_ONLY), CONTINUE_AFTER_MS),
    );
    timer.unref();
  }

  isRunning(tenantId: string): boolean {
    return this.running.has(tenantId);
  }

  /** When the next scheduled sync is due for a business (ISO), or null. */
  async nextScheduledAt(tenantId: string): Promise<string | null> {
    if (this.options.intervalMinutes <= 0) return null;
    const last = await this.sync.lastFinishedAt(tenantId);
    const base = last ? last.getTime() : Date.now();
    return new Date(base + this.options.intervalMinutes * 60_000).toISOString();
  }

  /** True while a tick walks the businesses: a slow walk never overlaps the next tick. */
  private ticking = false;

  private async tick(): Promise<void> {
    if (this.stopped || this.ticking) return;
    this.ticking = true;
    try {
      await this.recoverStaleRuns();
      const tenants = await this.sync.syncableTenants();
      const unfinished = new Set(await this.sync.historyPendingTenants());
      for (const tenantId of tenants) {
        if (this.stopped) return;
        const last = await this.sync.lastFinishedAt(tenantId);
        // A full sync once an interval. Between them, unread order or
        // delivery history continues (a restart loses the in-memory
        // "continue soon" timer) with only the history steps.
        const due = !last || Date.now() - last.getTime() >= this.options.intervalMinutes * 60_000;
        if (due) await this.runNow(tenantId, "scheduled", null);
        else if (unfinished.has(tenantId)) await this.runNow(tenantId, "scheduled", null, HISTORY_ONLY);
      }
    } catch (error) {
      this.options.log?.warn({ err: error }, "scheduled sync could not list businesses");
    } finally {
      this.ticking = false;
    }
  }

  /**
   * A server that stopped mid-run leaves a "running" row; close the ones no
   * server's sync lock covers any more (`SyncService.recoverAbandonedRuns`).
   * At start and on every tick; never fatal to the tick.
   */
  private async recoverStaleRuns(): Promise<void> {
    try {
      const closed = await this.sync.recoverAbandonedRuns();
      if (closed.length) this.options.log?.info({ runs: closed }, "closed interrupted sync runs");
    } catch (error) {
      this.options.log?.warn({ err: error }, "could not check for interrupted sync runs");
    }
  }
}
