import { randomUUID } from "node:crypto";

import Redis from "ioredis";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { argon2Hasher } from "../src/contexts/platform/auth/passwords";
import { OperixPool } from "../src/infrastructure/supabase/pool";
import { buildFullApp } from "../src/wiring";

/** One customer has one caller; no answer is lost; a manager can move work and see who is behind. */
const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const [ORG, OTHER] = [randomUUID(), randomUUID()];
const PASSWORD = "correct-horse-battery";

describe.skipIf(process.env.RUN_DB_TESTS !== "1")("Call centre", () => {
  const pool = new OperixPool({ connectionString: databaseUrl });
  const db = new Client({ connectionString: databaseUrl });
  let app: ReturnType<typeof buildFullApp>;
  let redis: Redis;
  let hash = "";
  const tokens: Record<string, string> = {};
  const ids: Record<string, string> = {};
  let seq = 0;

  const call = (who: string, method: "GET" | "POST" | "PUT", url: string, payload?: object) =>
    app.inject({ method, url, headers: { authorization: `Bearer ${tokens[who]}` }, ...(payload ? { payload } : {}) });
  const next = async (who: string) => (await call(who, "POST", "/v1/confirmations/next")).json<{ task: { taskId: string } | null }>().task?.taskId ?? null;
  const record = (who: string, taskId: string, payload: object) => call(who, "POST", `/v1/confirmations/${taskId}/calls`, payload);
  /** With `expected`: looks first, like the screen does, and then does what it saw. */
  const move = async (who: string, payload: { expected?: number } & Record<string, unknown>) => {
    const send = (body: object) => call(who, "POST", "/v1/confirmations/move", body);
    const { expected, ...rest } = payload;
    if (expected === undefined) return send(payload);
    const shown = await send({ ...rest, preview: true });
    if (shown.statusCode !== 200) return shown;
    const { total, seen } = shown.json<{ total: number; seen: string }>();
    return send({ ...rest, seen: total === expected ? seen : "changed" });
  };
  const task = async (taskId: string) => (await db.query("select * from cod_tasks where id = $1", [taskId])).rows[0];
  const owners = async (...taskIds: string[]) => Promise.all(taskIds.map(async (t) => (await task(t)).assigned_to));
  const give = (who: string, ...taskIds: string[]) => db.query("update cod_tasks set assigned_to = $2, assigned_at = now() where id = any($1)", [taskIds, ids[who]]);

  async function member(who: string, role: string, org = ORG) {
    const id = randomUUID();
    ids[who] = id;
    await db.query("insert into users (id, email, password_hash, full_name) values ($1, $2, $3, $4)", [id, `${id}@callcentre.test`, hash, who]);
    await db.query("insert into memberships (organization_id, user_id, role) values ($1, $2, $3)", [org, id, role]);
    tokens[who] = (await app.inject({ method: "POST", url: "/v1/auth/login", payload: { email: `${id}@callcentre.test`, password: PASSWORD } })).json<{ token: string }>().token;
  }
  /** `customer`: another order of the same customer. */
  async function place(options: { customer?: string; org?: string; governorate?: string } = {}) {
    const org = options.org ?? ORG;
    const [orderId, taskId, address] = [randomUUID(), randomUUID(), randomUUID()];
    const n = (seq += 1);
    const customer = options.customer ?? randomUUID();
    if (!options.customer) await db.query("insert into customers (id, organization_id, phone, full_name) values ($1, $2, $3, $4)", [customer, org, `+2011${String(10_000_000 + n)}`, `Buyer ${n}`]);
    await db.query("insert into addresses (id, organization_id, customer_id, line1, governorate_code, city) values ($1, $2, $3, '1 Street', $4, 'Cairo')", [address, org, customer, options.governorate ?? "CAI"]);
    await db.query(
      `insert into orders (id, organization_id, order_number, customer_id, address_id, status, currency, subtotal_minor, shipping_fee_minor, total_minor)
       values ($1, $2, $3, $4, $5, 'validated', 'EGP', 10000, 500, 10500)`, [orderId, org, `CC-${n}`, customer, address]);
    await db.query("insert into payments (organization_id, order_id, method, amount_minor, currency, status) values ($1, $2, 'cod', 10500, 'EGP', 'pending')", [org, orderId]);
    await db.query("insert into cod_tasks (id, organization_id, order_id, due_at, created_at) values ($1, $2, $3, now() + interval '1 day', now() + $4 * interval '1 second' - interval '1 hour')", [taskId, org, orderId, n]);
    return { orderId, taskId, customer, number: `CC-${n}` };
  }
  const orderStatus = async (id: string) => (await db.query("select status from orders where id = $1", [id])).rows[0].status;

  beforeAll(async () => {
    await db.connect();
    hash = await argon2Hasher.hash(PASSWORD);
    for (const org of [ORG, OTHER]) await db.query("insert into organizations (id, slug, name) values ($1, $2, 'CC')", [org, `cc-${org}`]);
    redis = new Redis(process.env.REDIS_URL ?? "redis://localhost:6379", { maxRetriesPerRequest: 1 });
    app = buildFullApp(pool, redis, { logger: false });
    await app.ready();
    for (const [who, role] of [["owner", "owner"], ["manager", "manager"], ["sara", "sales_agent"], ["omar", "sales_agent"], ["nour", "sales_agent"], ["finance", "finance"], ["viewer", "viewer"]] as const) await member(who, role);
    await member("stranger", "owner", OTHER);
  }, 60_000);
  beforeEach(async () => {
    await db.query("delete from work_locks where organization_id = $1", [ORG]);
    await db.query("delete from cod_tasks where organization_id = any($1)", [[ORG, OTHER]]);
    await db.query("delete from tenant_settings where organization_id = $1", [ORG]);
  });
  afterAll(async () => {
    await app?.close();
    await db.query("delete from organizations where id = any($1)", [[ORG, OTHER]]);
    await db.query("delete from users where id = any($1)", [Object.values(ids)]);
    await db.end();
    await pool.end();
    redis?.disconnect();
  });

  it("two orders of one customer never go to two callers, also when everybody asks at once", async () => {
    for (let round = 0; round < 5; round++) {
      const a = await place();
      const b = await place({ customer: a.customer });
      const got = await Promise.all(["sara", "omar", "nour", "manager"].map(next));
      expect(got.filter(Boolean)).toHaveLength(1);
      expect(new Set(await owners(a.taskId, b.taskId)).size).toBe(1);
      await db.query("delete from cod_tasks where organization_id = $1", [ORG]);
    }
  });

  it("an answer cut off after the order moved is completed by the retry, not refused", async () => {
    for (const [result, extra, status] of [["confirmed", {}, "confirmed"], ["cancelled", { cancelReason: "price" }, "cancelled"]] as const) {
      const o = await place();
      const body = { result, note: "Said it twice", requestId: randomUUID(), ...extra };
      await db.query(`create or replace function zz_cut() returns trigger language plpgsql as $$ begin if new.task_id = '${o.taskId}' then raise exception 'cut'; end if; return new; end $$`);
      await db.query("create trigger zz_cut before insert on cod_attempts for each row execute function zz_cut()");
      try {
        expect((await record("sara", o.taskId, body)).statusCode).toBe(500);
      } finally {
        await db.query("drop trigger zz_cut on cod_attempts");
        await db.query("drop function zz_cut()");
      }
      expect(await orderStatus(o.orderId)).toBe(status);
      // Another press is still too late; the same one is completed, once.
      expect((await record("omar", o.taskId, { ...body, requestId: randomUUID() })).statusCode).toBe(422);
      for (let i = 0; i < 2; i++) expect((await record("sara", o.taskId, body)).statusCode).toBe(200);
      expect(await task(o.taskId)).toMatchObject({ outcome: result, source: "agent", confirmed_by: ids.sara, attempts: 1 });
      expect((await db.query("select response from cod_attempts where task_id = $1", [o.taskId])).rows).toEqual([{ response: "Said it twice" }]);
    }
  });

  it("20 people asking at once: 20 customers, and everything a customer waits for comes along", async () => {
    const made = [];
    for (let i = 0; i < 24; i++) {
      const o = await place();
      made.push([o.taskId, (await place({ customer: o.customer })).taskId]);
    }
    const crew: string[] = [];
    for (let i = 0; i < 20; i++) { crew.push(`c${i}`); if (!ids[`c${i}`]) await member(`c${i}`, "sales_agent"); }
    const got = await Promise.all(crew.map(next));
    expect(new Set(got).size).toBe(20);
    expect(got).not.toContain(null);
    for (const pair of made) expect(new Set(await owners(...pair)).size).toBe(1);
    expect((await db.query("select count(distinct o.customer_id)::int n, count(*)::int t from cod_tasks t join orders o on o.id = t.order_id where t.organization_id = $1 and assigned_to is not null", [ORG])).rows[0]).toEqual({ n: 20, t: 40 });
    await db.query("update memberships set active = false where user_id = any($1)", [crew.map((c) => ids[c])]);
  }, 60_000);

  it("a new order of a customer goes to their caller; an absent caller doesn't keep it for ever", async () => {
    const a = await place();
    expect(await next("sara")).toBe(a.taskId);
    await record("sara", a.taskId, { result: "no_answer" });
    const b = await place({ customer: a.customer });
    expect(await next("omar")).toBeNull();
    const refused = await call("omar", "POST", `/v1/confirmations/${b.taskId}/assign`, { to: ids.omar, from: null });
    expect([refused.statusCode, refused.body.includes("customer-taken")]).toEqual([409, true]);
    expect(await next("sara")).toBe(b.taskId);
    await db.query("update cod_tasks set assigned_to = null where id = $1", [b.taskId]);
    await db.query("update cod_tasks set assigned_at = now() - interval '3 days', next_attempt_at = now() - interval '25 hours' where id = $1", [a.taskId]);
    await db.query("update cod_attempts set created_at = now() - interval '25 hours' where task_id = $1", [a.taskId]);
    // Whole: the old order comes along, so nobody else calls the same person.
    expect(await next("omar")).toBe(b.taskId);
    expect(await owners(a.taskId, b.taskId)).toEqual([ids.omar, ids.omar]);
  });

  it("nobody gets a customer a colleague is talking to about another order", async () => {
    const a = await place();
    const b = await place({ customer: a.customer });
    await call("omar", "POST", `/v1/work-locks/cod_task/${a.taskId}`);
    expect(await next("sara")).toBeNull();
    const r = await call("sara", "POST", `/v1/confirmations/${b.taskId}/assign`, { to: ids.sara, from: null });
    expect([r.statusCode, r.body.includes("customer-busy")]).toEqual([409, true]);
    expect(await owners(a.taskId, b.taskId)).toEqual([null, null]);
  });

  it("taking, giving back and moving act on the customer, not on one order", async () => {
    const a = await place();
    const b = await place({ customer: a.customer });
    const assign = (who: string, to: string | null, from: string | null) => call(who, "POST", `/v1/confirmations/${a.taskId}/assign`, { to, from });
    expect((await assign("sara", ids.sara!, null)).json()).toMatchObject({ orders: 2 });
    expect((await assign("manager", ids.omar!, ids.sara!)).statusCode).toBe(200);
    expect(await owners(a.taskId, b.taskId)).toEqual([ids.omar, ids.omar]);
    expect((await assign("omar", null, ids.omar!)).json()).toMatchObject({ orders: 2 });
    expect(await owners(a.taskId, b.taskId)).toEqual([null, null]);
  });

  it("a promised call comes before other planned ones, and shows as late after 15 minutes", async () => {
    const [retry, promise] = [await place(), await place()];
    await db.query("update cod_tasks set last_result = 'no_answer', next_attempt_at = now() - interval '2 hours' where id = $1", [retry.taskId]);
    await db.query("update cod_tasks set last_result = 'call_back', next_attempt_at = now() - interval '10 minutes' where id = $1", [promise.taskId]);
    const late = async () => (await call("sara", "GET", "/v1/confirmations/queue?filter=late")).json<{ total: number; counts: { late: number } }>();
    expect(await late()).toMatchObject({ total: 0, counts: { late: 0 } });
    await db.query("update cod_tasks set next_attempt_at = now() - interval '20 minutes' where id = $1", [promise.taskId]);
    expect(await late()).toMatchObject({ total: 1, counts: { late: 1 } });
    expect(await next("sara")).toBe(promise.taskId);
    expect(await next("omar")).toBe(retry.taskId);
  });

  it("moving many: the preview changes nothing, the real one does exactly that, and a repeat nothing", async () => {
    const made = [];
    for (let i = 0; i < 6; i++) made.push(await place());
    const twin = await place({ customer: made[0]!.customer });
    await give("sara", twin.taskId, ...made.map((m) => m.taskId));
    await db.query("update cod_tasks set attempts = 1, last_result = 'no_answer', next_attempt_at = now() + interval '1 hour', unanswered = 1 where id = $1", [made[1]!.taskId]);
    await call("sara", "POST", `/v1/work-locks/cod_task/${made[2]!.taskId}`);
    const body = { from: ids.sara, to: [ids.omar, ids.nour], how: "all" };
    const seen = (await move("manager", { ...body, preview: true })).json<{ total: number; customers: number; people: unknown[] }>();
    expect(seen).toMatchObject({ total: 6, customers: 5, orders: 6, stayed: { onCall: 1, started: 0, already: 0 } });
    expect(seen.people).toEqual(expect.arrayContaining([expect.objectContaining({ userId: ids.sara, before: 6, after: 1 })]));
    expect((await db.query("select count(*)::int n from cod_tasks where assigned_to = $1", [ids.sara])).rows[0].n).toBe(7);
    expect((await move("manager", body)).statusCode).toBe(422); // not without having looked
    const twice = await Promise.all([1, 2].map(() => move("manager", { ...body, expected: 6 })));
    expect(twice.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    expect(await owners(made[2]!.taskId)).toEqual([ids.sara]);
    expect(new Set(await owners(made[0]!.taskId, twin.taskId)).size).toBe(1);
    const count = async (who: string) => (await db.query("select count(distinct o.customer_id)::int n from cod_tasks t join orders o on o.id = t.order_id where assigned_to = $1", [ids[who]])).rows[0].n;
    expect([await count("omar"), await count("nour")].sort()).toEqual([2, 3]);
    // Tries and the planned time go along.
    expect(await task(made[1]!.taskId)).toMatchObject({ attempts: 1, unanswered: 1, last_result: "no_answer" });
    const audit = await db.query("select after from audit_log where organization_id = $1 and action = 'confirmation.moved_many' order by created_at desc limit 1", [ORG]);
    expect(audit.rows[0].after).toMatchObject({ how: "all", customers: 5 });
    const moved = audit.rows[0].after.moved as { from: string; to: string; taskIds: string[] }[];
    expect(moved.flatMap((m) => m.taskIds)).toHaveLength(6);
    expect(moved.every((m) => m.from === ids.sara)).toBe(true);
  });

  it("evening out, a number, only untouched ones, and handing out free customers", async () => {
    const made = [];
    for (let i = 0; i < 7; i++) made.push((await place()).taskId);
    await give("sara", ...made);
    await db.query("update cod_tasks set attempts = 1 where id = any($1)", [made.slice(0, 5)]);
    const preview = async (payload: object) => (await move("manager", { from: ids.sara, to: [ids.omar], preview: true, ...payload })).json<{ customers: number; stayed: { started: number } }>();
    expect(await preview({ how: "balance" })).toMatchObject({ customers: 3 });
    expect(await preview({ how: "balance", started: false })).toMatchObject({ customers: 2, stayed: { started: 5 } });
    expect(await preview({ how: "count", count: 4 })).toMatchObject({ customers: 4 });
    expect((await move("manager", { from: ids.sara, to: [ids.omar], how: "count", count: 2, expected: 7 })).statusCode).toBe(200);
    // The untouched went first.
    expect(await owners(made[5]!, made[6]!, made[0]!)).toEqual([ids.omar, ids.omar, ids.sara]);
    const [f, g] = [await place(), await place()];
    expect((await move("manager", { from: null, to: [ids.nour], how: "all", expected: 2 })).json()).toMatchObject({ customers: 2 });
    expect(await owners(f.taskId, g.taskId)).toEqual([ids.nour, ids.nour]);
    // Chosen rows, twice: the second time they are already there.
    const chosen = { taskIds: [f.taskId, g.taskId], to: [ids.sara], how: "all", expected: 2 };
    expect((await move("manager", chosen)).json()).toMatchObject({ customers: 2, stayed: { already: 0 } });
    expect((await move("manager", chosen)).json()).toMatchObject({ customers: 0, stayed: { already: 2 } });
  });

  it("moving many while people take and record: every customer ends with exactly one owner, and no call is lost", async () => {
    const made = [];
    for (let i = 0; i < 12; i++) made.push((await place()).taskId);
    await give("sara", ...made.slice(0, 8));
    const all = await Promise.all([
      move("manager", { from: ids.sara, to: [ids.omar, ids.nour], how: "all", expected: 8 }),
      move("owner", { from: ids.sara, to: [ids.manager], how: "count", count: 5, expected: 8 }),
      ...made.slice(0, 4).map((t) => record("sara", t, { result: "busy", requestId: randomUUID() })),
      next("omar"), next("nour"), next("sara"),
    ]);
    expect(all.slice(0, 6).map((r) => (r as { statusCode: number }).statusCode).every((c) => c < 500)).toBe(true);
    expect(all.slice(2, 6).map((r) => (r as { statusCode: number }).statusCode)).toEqual([200, 200, 200, 200]);
    for (const t of made.slice(0, 4)) expect(await task(t)).toMatchObject({ attempts: 1, last_result: "busy" });
    expect((await owners(...made.slice(0, 8))).every(Boolean)).toBe(true);
  });

  it("a call made while the customer was moved away is kept, and the new owner stays", async () => {
    const o = await place();
    await give("sara", o.taskId);
    await move("manager", { from: ids.sara, to: [ids.omar], how: "all", expected: 1 });
    expect((await record("sara", o.taskId, { result: "no_answer", note: "Rang out" })).statusCode).toBe(200);
    expect(await task(o.taskId)).toMatchObject({ assigned_to: ids.omar, attempts: 1 });
  });

  it("who may move: not callers, not other businesses, not to people who can't call; a supervisor may", async () => {
    const o = await place();
    await give("sara", o.taskId);
    const body = { from: ids.sara, to: [ids.omar], how: "all", expected: 1 };
    for (const who of ["sara", "omar", "finance", "viewer"]) expect((await move(who, body)).statusCode, who).toBe(403);
    expect((await move("stranger", { ...body, to: [ids.stranger], expected: 0 })).json()).toMatchObject({ customers: 0, total: 0 });
    expect((await move("stranger", body)).statusCode).toBe(422);
    for (const to of [[ids.finance], [ids.stranger], [ids.omar, ids.viewer]]) expect((await move("manager", { ...body, to })).statusCode).toBe(422);
    for (const bad of [{ how: "x" }, { how: "count" }, { how: "count", count: 0 }, { to: [] }, { to: "omar" }, { to: [ids.sara] }, { from: "me" }, { from: null, how: "balance" }]) {
      expect((await move("manager", { ...body, ...bad })).statusCode, JSON.stringify(bad)).toBe(422);
    }
    expect(await owners(o.taskId)).toEqual([ids.sara]);
    await db.query("update organizations set access_policy = 'approved' where id = $1", [ORG]);
    try {
      if (!ids.lead) await member("lead", "supervisor");
      expect((await move("lead", body)).statusCode).toBe(200);
      expect((await call("lead", "POST", `/v1/confirmations/${o.taskId}/assign`, { to: ids.sara, from: ids.omar })).statusCode).toBe(200);
      expect(await owners(o.taskId)).toEqual([ids.sara]);
    } finally {
      await db.query("delete from memberships where user_id = $1", [ids.lead]);
      await db.query("update organizations set access_policy = 'current' where id = $1", [ORG]);
    }
  });

  it("the team: load, late promises, who is on the phone and today's results; a caller sees only their own line", async () => {
    const [a, b, c] = [await place(), await place(), await place(), await place()];
    await give("sara", a.taskId, b.taskId);
    await record("sara", a.taskId, { result: "confirmed" });
    await record("sara", b.taskId, { result: "call_back", callbackAt: new Date(Date.now() + 3600_000).toISOString() });
    await db.query("update cod_tasks set next_attempt_at = now() - interval '1 hour' where id = $1", [b.taskId]);
    await call("omar", "POST", `/v1/work-locks/cod_task/${c.taskId}`);
    const team = async (who: string) => (await call(who, "GET", "/v1/confirmations/team")).json<{ people: Record<string, unknown>[]; free: unknown }>();
    const seen = await team("manager");
    const line = (who: string) => seen.people.find((p) => p.userId === ids[who]);
    expect(line("sara")).toMatchObject({ name: "sara", open: 1, due: 1, late: 1, callsToday: 2, confirmedToday: 1 });
    expect(line("omar")).toMatchObject({ open: 0, onCall: c.number });
    expect(seen.free).toEqual({ open: 2, due: 2, late: 0 });
    expect(line("finance")).toBeUndefined();
    const own = await team("sara");
    expect(own).toMatchObject({ free: null, people: [{ userId: ids.sara }] });
    expect(own.people).toHaveLength(1);
    expect((await team("stranger")).people.map((p) => p.userId)).toEqual([ids.stranger]);
  });

  it("untouched customers go back after the chosen hours, never planned, recent or open ones; off until chosen", async () => {
    const jobs = async () => (await import("../src/contexts/sales/confirmations/queue-service")).CallQueueService;
    const Service = await jobs();
    const run = async () => {
      const problems: unknown[] = [];
      const r = await new Service(pool, {
        rules: async (t) => (await db.query("select value from tenant_settings where organization_id = $1 and key = 'confirmations.queue_rules'", [t])).rows[0]?.value,
      }).giveBackIdle((_o, e) => problems.push(e));
      expect(problems).toEqual([]);
      return r.givenBack;
    };
    const [idle, planned, recent, open, half, decide] = [await place(), await place(), await place(), await place(), await place(), await place()];
    const other = await place({ customer: half.customer });
    await give("sara", ...[idle, planned, recent, open, half, other, decide].map((o) => o.taskId));
    await db.query("update cod_tasks set assigned_at = now() - interval '9 hours' where organization_id = $1 and id <> all($2)", [ORG, [recent.taskId, other.taskId]]);
    await db.query("update cod_tasks set next_attempt_at = now() + interval '1 day' where id = $1", [planned.taskId]);
    await db.query("update cod_tasks set last_result = 'wrong_number', next_attempt_at = null where id = $1", [decide.taskId]);
    await call("sara", "POST", `/v1/work-locks/cod_task/${open.taskId}`);
    expect(await run()).toBe(0);
    for (const bad of [{ maxTries: 1, giveBackAfterHours: 4 }, { maxTries: 6, giveBackAfterHours: 0 }, { maxTries: 6, giveBackAfterHours: "4" }, {}]) {
      expect((await call("owner", "PUT", "/v1/confirmations/rules", bad)).statusCode, JSON.stringify(bad)).toBe(422);
    }
    expect((await call("sara", "PUT", "/v1/confirmations/rules", { maxTries: 3, giveBackAfterHours: 4 })).statusCode).toBe(403);
    expect((await call("owner", "PUT", "/v1/confirmations/rules", { maxTries: 3, giveBackAfterHours: 4 })).statusCode).toBe(200);
    expect(await run()).toBe(1);
    expect(await owners(idle.taskId, planned.taskId, recent.taskId, open.taskId, half.taskId, other.taskId, decide.taskId)).toEqual([null, ...Array(6).fill(ids.sara)]);
    const audits = await db.query("select object_id, before, actor_type from audit_log where organization_id = $1 and action = 'confirmation.given_back_idle'", [ORG]);
    expect(audits.rows).toEqual([{ object_id: idle.taskId, before: { assignedTo: ids.sara }, actor_type: "system" }]);
    expect(await run()).toBe(0);
    // The same rules decide how often to try.
    for (let i = 0; i < 3; i++) await record("sara", recent.taskId, { result: "no_answer" });
    expect(await task(recent.taskId)).toMatchObject({ unanswered: 3, next_attempt_at: null });
  });

  it("filters by person, last result and governorate; the call shows notes, tags, delivery fee and the customer's other orders", async () => {
    const a = await place({ governorate: "ALX" });
    const b = await place({ customer: a.customer });
    const c = await place();
    await give("omar", b.taskId);
    await db.query("update cod_tasks set last_result = 'busy', next_attempt_at = now() where id = $1", [c.taskId]);
    await call("sara", "POST", `/v1/orders/${a.orderId}/notes`, { note: "Leave at the door" });
    await db.query("insert into order_events (organization_id, order_id, event_type, note, actor_type, actor_id) values ($1, $2, 'note', 'Second floor', 'user', $3)", [ORG, a.orderId, ids.omar]);
    const tag = (await db.query("insert into tags (organization_id, name, tone) values ($1, $2, 'info') returning id", [ORG, `VIP-${seq}`])).rows[0].id;
    await db.query("insert into order_tags (order_id, tag_id, organization_id) values ($1, $2, $3)", [a.orderId, tag, ORG]);
    const rows = async (params: string, who = "sara") => (await call(who, "GET", `/v1/confirmations/queue?${params}`)).json<{ rows: Record<string, unknown>[] }>().rows;
    const found = async (params: string) => (await rows(params)).map((r) => r.taskId);
    expect(await found(`owner=${ids.omar}`)).toEqual([b.taskId]);
    expect((await found("owner=none")).sort()).toEqual([a.taskId, c.taskId].sort());
    expect(await found("result=busy")).toEqual([c.taskId]);
    expect((await found("result=never")).sort()).toEqual([a.taskId, b.taskId].sort());
    expect(await found("governorate=ALX")).toEqual([a.taskId]);
    expect((await call("sara", "GET", "/v1/confirmations/queue?owner=x")).statusCode).toBe(422);
    const [row] = await rows("governorate=ALX");
    expect(row).toMatchObject({ totalMinor: 10500, shippingMinor: 500, tags: [{ name: `VIP-${seq}`, tone: "info" }], alsoWaiting: [{ taskId: b.taskId, orderNumber: b.number, assignedTo: ids.omar, assignedName: "omar" }] });
    expect((row!.notes as { note: string; by: string }[])[0]).toMatchObject({ note: "Second floor", by: "omar" });
  });

  it("answered calls: search, result, person and pages, only of this business", async () => {
    const made = [];
    for (let i = 0; i < 5; i++) made.push(await place());
    for (const m of made.slice(0, 3)) await record("sara", m.taskId, { result: "confirmed" });
    await record("omar", made[3]!.taskId, { result: "cancelled", cancelReason: "price" });
    const list = async (params: string, who = "manager") => (await call(who, "GET", `/v1/confirmations?view=resolved&${params}`)).json<{ confirmations: { taskId: string; confirmedByName: string }[]; total: number }>();
    expect((await list("")).total).toBe(4);
    const pages = [await list("pageSize=3&page=1"), await list("pageSize=3&page=2")];
    expect(new Set(pages.flatMap((p) => p.confirmations.map((c) => c.taskId))).size).toBe(4);
    expect((await list("outcome=cancelled")).confirmations.map((c) => c.taskId)).toEqual([made[3]!.taskId]);
    // Also for people who can't see the user list.
    expect((await list(`by=${ids.sara}`, "sara")).confirmations.map((c) => c.confirmedByName)).toEqual(["sara", "sara", "sara"]);
    expect((await list(`q=${made[1]!.number}`)).confirmations.map((c) => c.taskId)).toEqual([made[1]!.taskId]);
    expect((await list("q=%25")).total).toBe(0);
    expect((await list("", "stranger")).total).toBe(0);
  });

  /** While `work` runs, writing to this table fails for this order or task. */
  async function broken(table: string, column: string, id: string, work: () => Promise<unknown>) {
    await db.query(`create or replace function zz_break() returns trigger language plpgsql as $$ begin if new.${column} = '${id}' then raise exception 'cut'; end if; return new; end $$`);
    await db.query(`create trigger zz_break before insert or update on ${table} for each row execute function zz_break()`);
    try {
      await work();
    } finally {
      await db.query(`drop trigger zz_break on ${table}`);
      await db.query("drop function zz_break()");
    }
  }

  it("a cancellation that could not free the stock is never reported as done: the retry frees it", async () => {
    const [product, variant, location] = [randomUUID(), randomUUID(), randomUUID()];
    await db.query("insert into products (id, organization_id, name_ar, name_en) values ($1, $2, 'p', 'p')", [product, ORG]);
    await db.query("insert into variants (id, organization_id, product_id, sku, price_minor, currency) values ($1, $2, $3, $4, 100, 'EGP')", [variant, ORG, product, `S-${variant}`]);
    await db.query("insert into locations (id, organization_id, code, name, type) values ($1, $2, $3, 'L', 'warehouse')", [location, ORG, `L-${location}`]);
    await db.query("insert into stock_balances (organization_id, variant_id, location_id, bucket, quantity) values ($1, $2, $3, 'on_hand', 5), ($1, $2, $3, 'reserved', 2)", [ORG, variant, location]);
    const o = await place();
    await db.query("insert into stock_reservations (organization_id, order_id, variant_id, location_id, quantity, status, expires_at) values ($1, $2, $3, $4, 2, 'active', now() + interval '1 day')", [ORG, o.orderId, variant, location]);
    const held = async () => (await db.query("select 1 from stock_reservations where order_id = $1 and status = 'active'", [o.orderId])).rowCount;
    const body = { result: "cancelled", cancelReason: "price", requestId: randomUUID() };
    await broken("stock_reservations", "order_id", o.orderId, async () => {
      expect((await record("sara", o.taskId, body)).statusCode).toBe(500);
      expect((await record("sara", o.taskId, body)).statusCode).toBe(500);
    });
    expect([await orderStatus(o.orderId), await held()]).toEqual(["cancelled", 1]);
    expect((await record("sara", o.taskId, body)).statusCode).toBe(200);
    expect(await held()).toBe(0);
    expect((await db.query("select quantity from stock_balances where variant_id = $1 and bucket = 'reserved'", [variant])).rows).toEqual([{ quantity: 0 }]);
    expect(await task(o.taskId)).toMatchObject({ outcome: "cancelled", attempts: 1 });
  });

  it("one press sent five times at once is told the same truth and counted once", async () => {
    for (const result of ["confirmed", "no_answer"]) {
      const o = await place();
      const body = { result, requestId: randomUUID() };
      const answers = await Promise.all([1, 2, 3, 4, 5].map(() => record("sara", o.taskId, body)));
      expect(answers.map((a) => a.statusCode)).toEqual([200, 200, 200, 200, 200]);
      expect((await task(o.taskId)).attempts).toBe(1);
    }
  });

  it("someone else's press never completes my broken-off answer", async () => {
    const o = await place();
    const body = { result: "confirmed", requestId: randomUUID() };
    await broken("cod_attempts", "task_id", o.taskId, async () => void (await record("sara", o.taskId, body)));
    expect((await record("omar", o.taskId, body)).statusCode).toBe(422);
    expect((await record("sara", o.taskId, body)).statusCode).toBe(200);
  });

  it("chosen customers taken by a colleague after the preview stay with the colleague; a different case of an id is the same person", async () => {
    const o = await place();
    const body = { taskIds: [o.taskId], to: [ids.nour!.toUpperCase()], how: "all" };
    const { seen } = (await move("manager", { ...body, preview: true })).json<{ seen: string }>();
    expect(await next("omar")).toBe(o.taskId);
    expect((await move("manager", { ...body, seen })).statusCode).toBe(409);
    expect(await owners(o.taskId)).toEqual([ids.omar]);
    expect((await move("manager", { ...body, expected: 1 })).statusCode).toBe(200);
    expect(await owners(o.taskId)).toEqual([ids.nour]);
    expect((await move("manager", { from: ids.nour!.toUpperCase(), to: [ids.nour], how: "all", preview: true })).statusCode).toBe(422);
  });

  it("a call saved while customers are given back keeps its customer", async () => {
    const o = await place();
    await give("sara", o.taskId);
    await db.query("update cod_tasks set assigned_at = now() - interval '9 hours' where id = $1", [o.taskId]);
    await call("owner", "PUT", "/v1/confirmations/rules", { maxTries: 6, giveBackAfterHours: 4 });
    const other = new Client({ connectionString: databaseUrl });
    await other.connect();
    await other.query("begin");
    await other.query("update cod_tasks set last_result = 'call_back', attempts = 1, next_attempt_at = now() + interval '1 day' where id = $1", [o.taskId]);
    const { CallQueueService } = await import("../src/contexts/sales/confirmations/queue-service");
    const job = new CallQueueService(pool, { rules: async () => ({ maxTries: 6, giveBackAfterHours: 4 }) }).giveBackIdle(() => undefined);
    await new Promise((done) => setTimeout(done, 300));
    await other.query("commit");
    await other.end();
    await job;
    expect(await owners(o.taskId)).toEqual([ids.sara]);
  });

  it("customers of someone who left go back, and nothing is given back without its record", async () => {
    const o = await place();
    await member("gone", "sales_agent");
    await db.query("update memberships set active = false where user_id = $1", [ids.gone]);
    await give("gone", o.taskId);
    const { CallQueueService } = await import("../src/contexts/sales/confirmations/queue-service");
    const job = () => new CallQueueService(pool).giveBackIdle(() => undefined);
    await broken("audit_log", "object_id", o.taskId, job);
    expect(await owners(o.taskId)).toEqual([ids.gone]);
    await job();
    expect(await owners(o.taskId)).toEqual([null]);
  });

  it("a page past the end still knows the total, and one order can be asked for", async () => {
    const [a, b] = [await place(), await place()];
    for (const o of [a, b]) await record("sara", o.taskId, { result: "confirmed" });
    expect((await call("manager", "GET", "/v1/confirmations?view=resolved&page=9")).json()).toMatchObject({ total: 2, confirmations: [] });
    const c = await place();
    await place();
    expect((await call("sara", "GET", `/v1/confirmations/queue?filter=all&taskId=${c.taskId}`)).json<{ rows: { taskId: string }[] }>().rows.map((r) => r.taskId)).toEqual([c.taskId]);
  });

  it("who may not read customers sees no notes, no other orders and no words of the customer", async () => {
    const a = await place();
    await place({ customer: a.customer });
    await db.query("insert into order_events (organization_id, order_id, event_type, note, actor_type, actor_id) values ($1, $2, 'note', 'Lives behind the mosque', 'user', $3)", [ORG, a.orderId, ids.omar]);
    await db.query("insert into cod_attempts (organization_id, task_id, channel, outcome, response) values ($1, $2, 'whatsapp', 'changed', 'My new address is')", [ORG, a.taskId]);
    if (!ids.packer) await member("packer", "warehouse");
    const see = async (who: string) => {
      const row = (await call(who, "GET", `/v1/confirmations/queue?filter=all&taskId=${a.taskId}`)).json<{ rows: { notes: unknown[]; alsoWaiting: unknown[] }[] }>().rows[0]!;
      const [said] = (await call(who, "GET", `/v1/confirmations/${a.taskId}/calls`)).json<{ calls: { note: string | null }[] }>().calls;
      return [row.notes.length, row.alsoWaiting.length, said!.note];
    };
    expect(await see("sara")).toEqual([1, 1, "My new address is"]);
    expect(await see("packer")).toEqual([0, 0, null]);
  });

  it("taking, giving and moving are saved together with their record, or not at all", async () => {
    const o = await place();
    await broken("audit_log", "organization_id", ORG, async () => {
      expect((await call("sara", "POST", "/v1/confirmations/next")).statusCode).toBe(500);
      expect((await call("sara", "POST", `/v1/confirmations/${o.taskId}/assign`, { to: ids.sara, from: null })).statusCode).toBe(500);
      expect((await move("manager", { from: null, to: [ids.omar], how: "all", expected: 1 })).statusCode).toBe(500);
    });
    expect(await owners(o.taskId)).toEqual([null]);
  });

  it("a colleague who called a minute ago keeps the customer, also when a decision is waiting", async () => {
    const a = await place();
    await give("sara", a.taskId);
    await db.query("update cod_tasks set assigned_at = now() - interval '2 days' where id = $1", [a.taskId]);
    await record("sara", a.taskId, { result: "wrong_number" });
    const b = await place({ customer: a.customer });
    expect(await next("omar")).toBeNull();
    expect(await owners(a.taskId, b.taskId)).toEqual([ids.sara, null]);
  });

  it("a preview to one person can't be used to move to another", async () => {
    await place();
    const { seen } = (await move("manager", { from: null, to: [ids.omar], how: "all", preview: true })).json<{ seen: string }>();
    expect((await move("manager", { from: null, to: [ids.nour], how: "all", seen })).statusCode).toBe(409);
  });

  it("switching a person off while customers are moved never blocks either, and leaves them nothing", async () => {
    await member("temp", "sales_agent");
    const made = [];
    for (let i = 0; i < 15; i++) made.push((await place()).taskId);
    for (let round = 0; round < 12; round++) {
      await db.query("update memberships set active = true where user_id = $1", [ids.temp]);
      await give("temp", ...made);
      const off = new Client({ connectionString: databaseUrl });
      await off.connect();
      const both = await Promise.allSettled([
        call("manager", "POST", "/v1/confirmations/move", { from: ids.temp, to: [ids.omar], how: "all", seen: "x" }),
        move("manager", { from: ids.temp, to: [ids.omar], how: "all", expected: 15 }),
        off.query("update memberships set active = false where user_id = $1", [ids.temp]),
      ]);
      await off.end();
      expect(both.map((r) => r.status)).toEqual(["fulfilled", "fulfilled", "fulfilled"]);
      expect((both[1] as PromiseFulfilledResult<{ statusCode: number }>).value.statusCode).toBeLessThan(500);
      expect((await db.query("select 1 from cod_tasks where assigned_to = $1 and status = 'pending'", [ids.temp])).rowCount).toBe(0);
    }
  });
});
