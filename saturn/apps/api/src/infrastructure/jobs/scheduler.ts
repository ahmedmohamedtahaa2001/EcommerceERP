import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";

import { runAsServer } from "../supabase/request-context";
import type { JobLock } from "./exclusive";

/**
 * SATURN's own timetable. The database says what is due and keeps how every
 * run ended; the timer in here only wakes up to look. So a restart loses
 * nothing: what became due meanwhile runs once (not once per turn missed),
 * and a run that died with its server is closed as failed.
 *
 * Several servers may run this at once. Each job runs in one of them at a
 * time (`JobLock`), and whether it is still due is looked at again under the
 * lock. A job that fails is tried later each time, up to an hour apart.
 *
 * What a job does must still be safe to repeat: a server can die after the
 * work and before writing that down.
 */
export interface JobContext {
  /** One business's part failed; the rest went on. */
  problem(tenantId: string, error: unknown): void;
  /** The server is going down: take nothing new. */
  stopping(): boolean;
}
export interface Job {
  key: string;
  everySeconds: number;
  /** Switched off on this server. It stays on the list, so people see it. */
  off?: boolean;
  /** What it did, as a few numbers. */
  run(ctx: JobContext): Promise<object | number | void | null>;
}
export type JobState = "off" | "waiting" | "running" | "late" | "stuck" | "failing";
export interface JobView {
  key: string;
  everySeconds: number;
  state: JobState;
  nextDueAt: Date;
  lastStartedAt: Date | null;
  lastSuccessAt: Date | null;
  lastFailedAt: Date | null;
  lastError: string | null;
  failures: number;
  runs: { id: string; status: string; startedAt: Date; finishedAt: Date | null; missed: number; error: string | null; problem: string | null }[];
}
interface Log {
  info(o: object, m: string): void;
  warn(o: object, m: string): void;
}

const TICK_MS = 15_000;
const SIGN_OF_LIFE_MS = 30_000;
/** No sign of life for so long: whoever ran it is gone, or cut off from the database. */
const SILENT_SECONDS = 150;
/** Whatever the server says, a run that takes this long needs a person. */
const TOO_LONG_SECONDS = 2 * 3600;
const AT_ONCE = 3;
const LONGEST_WAIT_SECONDS = 3600;
/** From here on a person should look. */
export const FAILING_FROM = 3;
const words = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 500);

/** How long to wait after so many failures in a row. */
export const waitAfterFailure = (everySeconds: number, failures: number): number =>
  Math.max(everySeconds, Math.min(LONGEST_WAIT_SECONDS, everySeconds * 2 ** Math.min(failures - 1, 12)));

export class JobScheduler {
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;
  private registered = false;
  private readonly inHand = new Map<string, Promise<unknown>>();

  constructor(
    private readonly deps: { pool: Pool; lock: JobLock; jobs: readonly Job[]; log: Log; signOfLifeMs?: number },
  ) {}

  start(tickMs = TICK_MS): void {
    const wake = () => void this.tick().catch((error: unknown) => this.deps.log.warn({ err: error }, "the timetable could not be read"));
    this.timer = setInterval(wake, tickMs);
    this.timer.unref();
    setTimeout(wake, 5_000).unref();
  }

  /** Starts nothing more, and gives what runs a moment to end and be written down. */
  async stop(graceMs = 10_000): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    await Promise.race([Promise.allSettled(this.inHand.values()), new Promise((r) => setTimeout(r, graceMs).unref())]);
  }

  /** Starts what is due, as far as there is room. Resolves when it is started, not when it ended. */
  async tick(): Promise<string[]> {
    if (this.stopped) return [];
    if (!this.registered) await this.register();
    const mine = this.deps.jobs.filter((j) => !j.off && !this.inHand.has(j.key));
    if (mine.length === 0) return [];
    const due = (await this.db((c) => c.query<{ key: string }>(
      "select key from job_schedules where key = any($1) and next_due_at <= now() order by next_due_at", [mine.map((j) => j.key)]))).rows;
    const started: string[] = [];
    for (const { key } of due) {
      if (this.stopped || this.inHand.size >= AT_ONCE) break;
      if (this.inHand.has(key)) continue;
      const work = this.deps.lock(key, () => this.runIfDue(mine.find((j) => j.key === key)!))
        .catch((error: unknown) => this.deps.log.warn({ err: error, job: key }, "a background job could not be started or written down"))
        .finally(() => this.inHand.delete(key));
      this.inHand.set(key, work);
      started.push(key);
    }
    return started;
  }

  /** Until nothing is in hand. For tests. */
  async settled(): Promise<void> {
    while (this.inHand.size > 0) await Promise.allSettled(this.inHand.values());
  }

  private db = <T>(work: (c: PoolClient) => Promise<T>): Promise<T> => runAsServer(async () => {
    const c = await this.deps.pool.connect();
    let broken = false;
    try {
      await c.query("begin");
      const r = await work(c);
      await c.query("commit");
      return r;
    } catch (error) {
      await c.query("rollback").catch(() => { broken = true; });
      throw error;
    } finally {
      c.release(broken || undefined);
    }
  });

  private async register(): Promise<void> {
    await this.db(async (c) => {
      for (const j of this.deps.jobs) {
        await c.query(
          `insert into job_schedules (key, every_seconds, switched_off) values ($1, $2, $3)
           on conflict (key) do update set every_seconds = excluded.every_seconds, switched_off = excluded.switched_off, updated_at = now(),
             -- It comes round more often than before: it need not wait for the old turn.
             next_due_at = least(job_schedules.next_due_at, now() + make_interval(secs => greatest(excluded.every_seconds, case when job_schedules.failures > 0 then ${LONGEST_WAIT_SECONDS} else 0 end)))`,
          [j.key, j.everySeconds, j.off === true]);
      }
    });
    this.registered = true;
  }

  /** Under the job's lock: nobody else is running it, whatever the table says. */
  private async runIfDue(job: Job): Promise<void> {
    const id = randomUUID();
    const begun = await this.db(async (c) => {
      const s = (await c.query<{ due: Date; missed: number }>(
        `select next_due_at as due, greatest(0, floor(extract(epoch from now() - next_due_at) / every_seconds))::int as missed
           from job_schedules where key = $1 and next_due_at <= now() for update`, [job.key])).rows[0];
      if (!s) return null;
      // Whoever ran this one is gone, or it would still hold the lock.
      const died = (await c.query(
        "update job_runs set status = 'failed', error = 'cut_off', finished_at = now() where key = $1 and status = 'running'", [job.key])).rowCount ?? 0;
      await c.query("insert into job_runs (id, key, status, due_at, missed) values ($1, $2, 'running', $3, $4)", [id, job.key, s.due, s.missed]);
      const { failures } = (await c.query<{ failures: number }>(
        `update job_schedules set running_run = $2, heartbeat_at = now(), last_started_at = now(), updated_at = now(),
                failures = failures + $3::int, last_failed_at = case when $3::int > 0 then now() else last_failed_at end,
                last_error = case when $3::int > 0 then 'cut_off' else last_error end
          where key = $1 returning failures`, [job.key, id, died > 0 ? 1 : 0])).rows[0]!;
      return { failures };
    });
    if (!begun) return;

    const alive = setInterval(() => {
      void this.db((c) => c.query("update job_schedules set heartbeat_at = now() where key = $1 and running_run = $2", [job.key, id])).catch(() => undefined);
    }, this.deps.signOfLifeMs ?? SIGN_OF_LIFE_MS);
    alive.unref();
    const problems: { tenantId: string; error: string }[] = [];
    let summary: object = {};
    let fault: string | null = null;
    try {
      const did = await job.run({
        stopping: () => this.stopped,
        problem: (tenantId, error) => {
          this.deps.log.warn({ err: error, tenantId, job: job.key }, "a background job failed for one business");
          if (problems.length < 100) problems.push({ tenantId, error: words(error) });
        },
      });
      summary = typeof did === "number" ? { count: did } : (did ?? {});
    } catch (error) {
      fault = words(error);
      this.deps.log.warn({ err: error, job: job.key }, "a background job failed");
    } finally {
      clearInterval(alive);
    }
    if (Object.values(summary).some((v) => typeof v === "number" && v > 0)) this.deps.log.info({ job: job.key, ...summary }, "a background job did something");

    const failures = fault === null ? 0 : begun.failures + 1;
    const wait = fault === null ? job.everySeconds : waitAfterFailure(job.everySeconds, failures);
    const write = () => this.db(async (c) => {
      const mine = await c.query("update job_runs set status = $2, summary = $3::jsonb, problems = $4::jsonb, error = $5, finished_at = now() where id = $1 and status = 'running'",
        [id, fault === null ? "completed" : "failed", JSON.stringify(summary), JSON.stringify(problems), fault]);
      // Cut off from the database for a while, and another server took over: its word counts.
      if (!mine.rowCount) return;
      await c.query(
        `update job_schedules set running_run = null, heartbeat_at = null, failures = $2, updated_at = now(),
                next_due_at = greatest(now(), case when $3::text is null then last_started_at else now() end + make_interval(secs => $4)),
                last_success_at = case when $3::text is null then now() else last_success_at end,
                last_failed_at = case when $3::text is null then last_failed_at else now() end,
                last_error = coalesce($3, last_error)
          where key = $1`, [job.key, failures, fault, wait]);
    });
    // A blink of the database must not turn a finished run into a lost one.
    await write().catch(async () => { await new Promise((r) => setTimeout(r, 1_000)); await write(); });
  }

  /**
   * How every job stands. Of other businesses nothing is told: only whether
   * this one's own part failed. The words of a fault stay in the server's log.
   */
  async view(tenantId: string): Promise<JobView[]> {
    return this.db(async (c) => (await c.query(
      `select s.*, coalesce(r.runs, '[]'::json) as runs,
              case when s.switched_off then 'off'
                   when s.running_run is not null and s.heartbeat_at < now() - make_interval(secs => ${SILENT_SECONDS}) then 'stuck'
                   -- Signs of life come from the server, not from the work: a run this long is not getting anywhere.
                   when s.running_run is not null and s.last_started_at < now() - make_interval(secs => ${TOO_LONG_SECONDS}) then 'stuck'
                   when s.failures >= ${FAILING_FROM} then 'failing'
                   when s.running_run is not null then 'running'
                   when s.next_due_at < now() - make_interval(secs => ${SILENT_SECONDS}) then 'late'
                   else 'waiting' end as state
         from job_schedules s
         left join lateral (
           select json_agg(x order by x."startedAt" desc) as runs from (
             select id, status, started_at as "startedAt", finished_at as "finishedAt", missed, case when error is null or error = 'cut_off' then error else 'fault' end as error,
                    (select 'fault' from jsonb_array_elements(problems) p where p ->> 'tenantId' = $2 limit 1) as problem
               from job_runs where key = s.key order by started_at desc limit 10) x) r on true
        where s.key = any($1) order by s.key`, [this.deps.jobs.map((j) => j.key), tenantId])).rows.map((s): JobView => ({
          key: s.key, everySeconds: s.every_seconds, state: s.state, nextDueAt: s.next_due_at, lastStartedAt: s.last_started_at,
          lastSuccessAt: s.last_success_at, lastFailedAt: s.last_failed_at, lastError: s.last_error === null || s.last_error === "cut_off" ? s.last_error : "fault", failures: s.failures, runs: s.runs,
        })));
  }

  /** Ordinary runs are kept three days, those that say something thirty. */
  async clean(): Promise<number> {
    return this.db(async (c) => (await c.query(
      `delete from job_runs where status <> 'running' and (started_at < now() - interval '30 days'
          or (started_at < now() - interval '3 days' and status = 'completed' and problems = '[]'::jsonb))`)).rowCount ?? 0);
  }
}
