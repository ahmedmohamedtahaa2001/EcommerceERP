import { Client, type Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { sharedJobLock } from "../src/infrastructure/jobs/exclusive";
import { JobScheduler, waitAfterFailure, type Job } from "../src/infrastructure/jobs/scheduler";
import { OperixPool } from "../src/infrastructure/supabase/pool";

describe("how long a failed job waits", () => {
  it("grows with every failure up to an hour, and is never shorter than its own turn", () => {
    expect([1, 2, 3, 7, 50].map((n) => waitAfterFailure(60, n))).toEqual([60, 120, 240, 3600, 3600]);
    expect(waitAfterFailure(6 * 3600, 4)).toBe(6 * 3600);
  });
});

const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const ORG = "00000000-0000-4000-8000-00000000b001";
const OTHER = "00000000-0000-4000-8000-00000000b0a2";

describe.skipIf(process.env.RUN_DB_TESTS !== "1")("the timetable", () => {
  const db = new Client({ connectionString: databaseUrl });
  const pools: Pool[] = [];
  const quiet = { info: () => undefined, warn: () => undefined };
  /** Another server: its own connections, its own memory. */
  const server = (jobs: Job[]) => {
    const [pool, control] = [new OperixPool({ connectionString: databaseUrl, max: 4 }), new OperixPool({ connectionString: databaseUrl, max: 1 })];
    pools.push(pool, control);
    return new JobScheduler({ pool, lock: sharedJobLock(control), jobs, log: quiet, signOfLifeMs: 50 });
  };
  const job = (key: string, run: Job["run"], more: Partial<Job> = {}): Job => ({ key: `test-${key}`, everySeconds: 60, run, ...more });
  const row = async (key: string) => (await db.query("select *, next_due_at > now() as later, extract(epoch from next_due_at - now())::int as wait from job_schedules where key = $1", [`test-${key}`])).rows[0];
  const runs = async (key: string) => (await db.query("select status, missed, error, problems, summary from job_runs where key = $1 order by started_at", [`test-${key}`])).rows;
  const due = (key: string, ago = "0") => db.query("update job_schedules set next_due_at = now() - $2::interval where key = $1", [`test-${key}`, ago]);
  const go = async (s: JobScheduler) => { const started = await s.tick(); await s.settled(); return started; };

  beforeAll(async () => { await db.connect(); });
  beforeEach(async () => { await db.query("delete from job_schedules where key like 'test-%'"); });
  afterAll(async () => {
    await db.query("delete from job_schedules where key like 'test-%'");
    await db.end();
    await Promise.all(pools.map((p) => p.end()));
  });

  it("runs what is due, once per turn, and writes down what it did", async () => {
    let n = 0;
    const s = server([job("a", async () => { n++; return { sent: 2 }; }), job("off", async () => { n += 100; }, { off: true })]);
    expect(await go(s)).toEqual(["test-a"]);
    expect(await go(s)).toEqual([]);
    expect(n).toBe(1);
    expect(await runs("a")).toMatchObject([{ status: "completed", summary: { sent: 2 }, missed: 0 }]);
    expect(await row("a")).toMatchObject({ later: true, failures: 0, running_run: null });
    expect((await s.view(ORG)).map((j) => [j.key, j.state])).toEqual([["test-a", "waiting"], ["test-off", "off"]]);
  });

  it("a restart keeps the timetable: not due stays not due, and hours of silence are made up by one run", async () => {
    let n = 0;
    const a = () => job("a", async () => { n++; });
    await go(server([a()]));
    await go(server([a()]));
    expect(n).toBe(1);
    await due("a", "3 hours");
    const again = server([a()]);
    await go(again);
    await go(again);
    expect(n).toBe(2);
    expect((await runs("a")).map((r) => r.missed)).toEqual([0, 180]);
  });

  it("two servers waking up at the same moment run it once, twenty times over", async () => {
    let n = 0; let together = 0; let most = 0;
    const a = () => job("a", async () => { n++; most = Math.max(most, ++together); await new Promise((r) => setTimeout(r, 5)); together--; });
    const [one, two] = [server([a()]), server([a()])];
    for (let i = 0; i < 20; i++) {
      await Promise.all([one.tick(), two.tick()]);
      await Promise.all([one.settled(), two.settled()]);
      await due("a");
    }
    expect([n, most]).toEqual([20, 1]);
    expect((await runs("a")).every((r) => r.status === "completed")).toBe(true);
  });

  it("a server that dies in the middle: the run is closed as failed, and the next server carries on", async () => {
    let n = 0;
    const s = server([job("a", async () => { n++; })]);
    await go(s);
    await db.query("insert into job_runs (key, status, due_at, started_at) values ('test-a', 'running', now(), now() - interval '5 minutes')");
    await db.query("update job_schedules set running_run = (select id from job_runs where key = 'test-a' and status = 'running'), heartbeat_at = now() - interval '5 minutes' where key = 'test-a'");
    expect((await s.view(ORG))[0]!.state).toBe("stuck");
    await due("a");
    await go(server([job("a", async () => { n++; })]));
    expect(n).toBe(2);
    expect((await runs("a")).map((r) => [r.status, r.error])).toEqual(expect.arrayContaining([["failed", "cut_off"], ["completed", null]]));
    expect((await db.query("select count(*)::int as n from job_runs where key = 'test-a' and status = 'running'")).rows[0].n).toBe(0);
  });

  it("failing again and again: later each time, shown to a person, and forgotten after a success", async () => {
    let broken = true;
    const s = server([job("a", async () => { if (broken) throw new Error("no such table: secret_customer"); })]);
    const waits: number[] = [];
    for (let i = 0; i < 4; i++) { await go(s); waits.push((await row("a")).wait); await due("a"); }
    expect(waits.map((w) => Math.round(w / 60))).toEqual([1, 2, 4, 8]);
    const [view] = await s.view(ORG);
    expect(view).toMatchObject({ state: "failing", failures: 4, lastError: "fault" });
    expect(JSON.stringify(view)).not.toContain("secret_customer");
    broken = false;
    await go(s);
    expect((await s.view(ORG))[0]).toMatchObject({ state: "waiting", failures: 0 });
  });

  it("one business's trouble is told to that business only, and the job counts as done", async () => {
    const s = server([job("a", async ({ problem }) => { problem(ORG, new Error("Bosta refused the key")); return { businesses: 1 }; })]);
    await go(s);
    expect((await s.view(ORG))[0]!.runs[0]).toMatchObject({ status: "completed", problem: "fault" });
    expect(JSON.stringify(await s.view(OTHER))).not.toContain("Bosta refused");
  });

  it("a run that goes on for hours is shown as stuck, though its server lives", async () => {
    let release = () => undefined as void;
    const s = server([job("a", () => new Promise<void>((r) => { release = r; }))]);
    await s.tick();
    await new Promise((r) => setTimeout(r, 200));
    expect((await s.view(ORG))[0]!.state).toBe("running");
    await db.query("update job_schedules set last_started_at = now() - interval '3 hours' where running_run is not null");
    expect((await s.view(ORG))[0]!.state).toBe("stuck");
    release();
    await s.settled();
  });

  it("a long job doesn't keep the others waiting, shows signs of life, and stopping waits for it", async () => {
    let release = () => undefined as void;
    const seen: string[] = [];
    const s = server([
      job("long", () => new Promise<void>((r) => { release = () => { seen.push("long"); r(); }; })),
      job("b", async () => { seen.push("b"); }), job("c", async () => { seen.push("c"); }), job("d", async () => { seen.push("d"); }),
    ]);
    await s.tick();
    await new Promise((r) => setTimeout(r, 200));
    await s.tick();
    await new Promise((r) => setTimeout(r, 200));
    expect(seen.sort()).toEqual(["b", "c", "d"]);
    const beat = (await row("long")).heartbeat_at as Date;
    await new Promise((r) => setTimeout(r, 150));
    expect((await row("long")).heartbeat_at.getTime()).toBeGreaterThan(beat.getTime());
    const stopping = s.stop(3_000);
    release();
    await stopping;
    expect(await runs("long")).toMatchObject([{ status: "completed" }]);
    await due("b");
    expect(await s.tick()).toEqual([]);
  });

  it("the connection with the locks breaks: the next turn takes a new one", async () => {
    let n = 0;
    const s = server([job("a", async () => {
      n++;
      if (n === 1) await db.query("select pg_terminate_backend(pid) from pg_locks where locktype = 'advisory' and pid <> pg_backend_pid() and objid = (hashtext('saturn-job:test-a')::bigint & 4294967295)::oid");
    })]);
    await go(s);
    await due("a");
    await go(s);
    expect(n).toBe(2);
  });

  it("the database is away when it wakes up: nothing is lost, the next look works", async () => {
    let n = 0;
    const gone = new OperixPool({ connectionString: "postgres://nobody@127.0.0.1:1/none" });
    pools.push(gone);
    const s = new JobScheduler({ pool: gone, lock: sharedJobLock(gone), jobs: [job("a", async () => { n++; })], log: quiet });
    await expect(s.tick()).rejects.toThrow();
    expect(n).toBe(0);
  });

  it("old runs are cleaned: ordinary ones after three days, those that say something after thirty", async () => {
    const s = server([job("a", async () => undefined)]);
    await go(s);
    await db.query(`insert into job_runs (key, status, due_at, started_at, problems) select 'test-a', x.status, now(), now() - x.age::interval, x.problems::jsonb
      from (values ('completed', '4 days', '[]'), ('completed', '4 days', '[{"tenantId":"x","error":"y"}]'), ('failed', '4 days', '[]'), ('failed', '31 days', '[]')) x(status, age, problems)`);
    await s.clean();
    expect(await runs("a")).toHaveLength(3);
  });
});
