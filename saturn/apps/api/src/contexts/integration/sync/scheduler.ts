import type { Pool } from "pg";

import { runAsServer } from "../../../infrastructure/supabase/request-context";
import type { SyncService, SyncTrigger } from "./sync-service";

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
  private readonly dirty = new Map<string, string | null>();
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

  /** A change was made in SATURN: sync this business soon. */
  requestSoon(tenantId: string, requestedBy: string | null): void {
    if (this.stopped || !this.options.autoSync) return;
    if (this.running.has(tenantId)) {
      this.dirty.set(tenantId, requestedBy);
      return;
    }
    const existing = this.pending.get(tenantId);
    if (existing) {
      clearTimeout(existing.timer);
    }
    const sinceLast = Date.now() - (this.lastStart.get(tenantId) ?? 0);
    const gapWait = Math.max(0, this.options.minGapSeconds * 1000 - sinceLast);
    const wait = Math.max(this.options.debounceSeconds * 1000, gapWait);
    // The timer must not inherit the request's signed-in user.
    const timer = runAsServer(() =>
      setTimeout(() => {
        this.pending.delete(tenantId);
        void this.runNow(tenantId, "change", requestedBy);
      }, wait),
    );
    timer.unref();
    this.pending.set(tenantId, { timer, requestedBy });
  }

  /** Runs a sync now unless one is already going for this business. */
  async runNow(
    tenantId: string,
    trigger: SyncTrigger,
    requestedBy: string | null,
  ): Promise<Awaited<ReturnType<SyncService["run"]>>> {
    if (this.running.has(tenantId)) return null;
    const pending = this.pending.get(tenantId);
    if (pending) {
      clearTimeout(pending.timer);
      this.pending.delete(tenantId);
    }
    this.running.add(tenantId);
    this.lastStart.set(tenantId, Date.now());
    try {
      const run = await this.sync.run(tenantId, trigger, requestedBy);
      if (run) this.options.log?.info({ tenantId, trigger, status: run.status, ms: run.durationMs }, "sync finished");
      if (run?.continues) this.continueSoon(tenantId);
      return run;
    } catch (error) {
      this.options.log?.warn({ tenantId, trigger, err: error }, "sync failed");
      return null;
    } finally {
      this.running.delete(tenantId);
      if (this.dirty.has(tenantId)) {
        const by = this.dirty.get(tenantId) ?? null;
        this.dirty.delete(tenantId);
        this.requestSoon(tenantId, by);
      }
    }
  }

  /**
   * Order history is read a chunk per run (newest first); while some is
   * left, the next chunk starts a few seconds after this run ends.
   */
  private continueSoon(tenantId: string): void {
    if (this.stopped || !this.options.autoSync) return;
    const timer = runAsServer(() =>
      setTimeout(() => void this.runNow(tenantId, "scheduled", null), CONTINUE_AFTER_MS),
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
      const tenants = await this.sync.syncableTenants();
      const unfinished = new Set(await this.sync.historyPendingTenants());
      for (const tenantId of tenants) {
        if (this.stopped) return;
        const last = await this.sync.lastFinishedAt(tenantId);
        // Unread order or delivery history continues now (a restart loses
        // the in-memory "continue soon" timer); otherwise once an interval.
        const due =
          unfinished.has(tenantId) ||
          !last ||
          Date.now() - last.getTime() >= this.options.intervalMinutes * 60_000;
        if (due) await this.runNow(tenantId, "scheduled", null);
      }
    } catch (error) {
      this.options.log?.warn({ err: error }, "scheduled sync could not list businesses");
    } finally {
      this.ticking = false;
    }
  }

  /** A process that died mid-run leaves a "running" row; close those. */
  private async recoverStaleRuns(): Promise<void> {
    try {
      await this.pool.query(
        `update sync_runs
            set status = 'failed', finished_at = now(), error = 'Interrupted (the server restarted).'
          where status = 'running' and started_at < now() - interval '30 minutes'`,
      );
    } catch {
      // the table may not exist yet on an old database; the next start retries
    }
  }
}
