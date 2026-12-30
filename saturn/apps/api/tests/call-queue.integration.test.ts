import { randomUUID } from "node:crypto";

import Redis from "ioredis";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { argon2Hasher } from "../src/contexts/platform/auth/passwords";
import { ConfirmationService } from "../src/contexts/sales/confirmations/service";
import { OperixPool } from "../src/infrastructure/supabase/pool";
import { buildFullApp } from "../src/wiring";

/**
 * Order → taken by an agent → call → outcome → next call → confirmed, or
 * cancelled with a reason → timeline and audit; through the API, as people do it.
 */
const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const [ORG, OTHER] = [randomUUID(), randomUUID()];
const PASSWORD = "correct-horse-battery";

interface Task { taskId: string; orderId: string; assignedTo: string | null; assignedName: string | null; nextCallAt: string | null; phone: string; unanswered: number }

describe.skipIf(process.env.RUN_DB_TESTS !== "1")("Call queue", () => {
  const pool = new OperixPool({ connectionString: databaseUrl });
  const db = new Client({ connectionString: databaseUrl });
  let app: ReturnType<typeof buildFullApp>;
  let redis: Redis;
  let hash = "";
  const tokens: Record<string, string> = {};
  const ids: Record<string, string> = {};
  let seq = 0;

  const call = (who: string, method: "GET" | "POST", url: string, payload?: object) =>
    app.inject({ method, url, headers: { authorization: `Bearer ${tokens[who]}` }, ...(payload ? { payload } : {}) });
  const queue = async (who: string, params = "") => {
    const r = await call(who, "GET", `/v1/confirmations/queue?${params}`);
    expect(r.statusCode, r.body).toBe(200);
    return r.json<{ rows: Task[]; total: number; counts: Record<string, number> }>();
  };
  const next = async (who: string) => (await call(who, "POST", "/v1/confirmations/next")).json<{ task: Task | null }>().task;
  const record = (who: string, taskId: string, payload: object) => call(who, "POST", `/v1/confirmations/${taskId}/calls`, payload);
  const status = async (orderId: string) => (await db.query("select status, cancel_reason from orders where id = $1", [orderId])).rows[0];
  const task = async (taskId: string) => (await db.query("select * from cod_tasks where id = $1", [taskId])).rows[0];

  async function member(who: string, role: string, org = ORG) {
    const id = randomUUID();
    ids[who] = id;
    await db.query("insert into users (id, email, password_hash, full_name) values ($1, $2, $3, $4)", [id, `${id}@cq.test`, hash, who]);
    await db.query("insert into memberships (organization_id, user_id, role) values ($1, $2, $3)", [org, id, role]);
    const login = await app.inject({ method: "POST", url: "/v1/auth/login", payload: { email: `${id}@cq.test`, password: PASSWORD } });
    tokens[who] = login.json<{ token: string }>().token;
  }
  async function place(options: { status?: string; org?: string; name?: string } = {}) {
    const org = options.org ?? ORG;
    const [orderId, taskId, customer, address] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const n = (seq += 1);
    await db.query("insert into customers (id, organization_id, phone, full_name) values ($1, $2, $3, $4)", [customer, org, `+2010${String(10_000_000 + n)}`, options.name ?? `Customer ${n}`]);
    await db.query("insert into addresses (id, organization_id, customer_id, line1, governorate_code, city) values ($1, $2, $3, '1 Street', 'CAI', 'Cairo')", [address, org, customer]);
    await db.query(
      `insert into orders (id, organization_id, order_number, customer_id, address_id, status, currency, subtotal_minor, total_minor)
       values ($1, $2, $3, $4, $5, $6, 'EGP', 10000, 10000)`, [orderId, org, `CQ-${n}`, customer, address, options.status ?? "validated"]);
    await db.query("insert into payments (organization_id, order_id, method, amount_minor, currency, status) values ($1, $2, 'cod', 10000, 'EGP', 'pending')", [org, orderId]);
    await db.query("insert into cod_tasks (id, organization_id, order_id, due_at, created_at) values ($1, $2, $3, now() + interval '1 day', now() + $4 * interval '1 second' - interval '1 hour')", [taskId, org, orderId, n]);
    return { orderId, taskId, number: `CQ-${n}`, phone: `+2010${String(10_000_000 + n)}` };
  }

  /** Another order of the customer behind `orderId`, ended as `status`. */
  async function another(orderId: string, status: string, cameBack = false) {
    const { rows } = await db.query(
      `insert into orders (organization_id, order_number, customer_id, address_id, status, currency, subtotal_minor, total_minor)
       select organization_id, $2, customer_id, address_id, $3, 'EGP', 100, 100 from orders where id = $1 returning id`,
      [orderId, `CQ-X${(seq += 1)}`, status]);
    if (cameBack) await db.query("insert into order_events (organization_id, order_id, event_type, to_status) values ($1, $2, 'status_changed', 'returned_to_sender')", [ORG, rows[0].id]);
  }

  beforeAll(async () => {
    await db.connect();
    hash = await argon2Hasher.hash(PASSWORD);
    for (const org of [ORG, OTHER]) await db.query("insert into organizations (id, slug, name) values ($1, $2, 'CQ')", [org, `cq-${org}`]);
    redis = new Redis(process.env.REDIS_URL ?? "redis://localhost:6379", { maxRetriesPerRequest: 1 });
    app = buildFullApp(pool, redis, { logger: false });
    await app.ready();
    for (const [who, role] of [["owner", "owner"], ["manager", "manager"], ["sara", "sales_agent"], ["omar", "sales_agent"], ["finance", "finance"], ["warehouse", "warehouse"], ["viewer", "viewer"]] as const) await member(who, role);
    await member("stranger", "owner", OTHER);
  }, 60_000);
  beforeEach(async () => {
    await db.query("delete from work_locks where organization_id = $1", [ORG]);
    await db.query("delete from cod_tasks where organization_id = $1", [ORG]);
  });
  afterAll(async () => {
    await app?.close();
    await db.query("delete from organizations where id = any($1)", [[ORG, OTHER]]);
    await db.query("delete from users where id = any($1)", [Object.values(ids)]);
    await db.end();
    await pool.end();
    redis?.disconnect();
  });

  it("shows the caller how the customer's other orders ended, and nobody else's", async () => {
    const mine = await place();
    const stranger = await place();
    const buyer = async (who: string, taskId = mine.taskId) => (await call(who, "GET", `/v1/confirmations/${taskId}/calls`)).json<{ buyer: unknown }>().buyer;
    expect(await buyer("sara")).toMatchObject({ orders: 0, delivered: 0, returned: 0, lastOrderAt: null });

    for (const s of ["delivered", "closed", "returned_to_sender", "cancelled", "shipped"]) await another(mine.orderId, s);
    await another(mine.orderId, "closed", true);
    expect(await buyer("sara")).toMatchObject({ orders: 6, delivered: 2, returned: 2, cancelled: 1, open: 1 });
    expect(await buyer("sara", stranger.taskId)).toMatchObject({ orders: 0 });
    expect(await buyer("stranger")).toBeNull();
  });

  it("the whole way: take, no answer, call back, confirmed; everything on the timeline and in the audit", async () => {
    const o = await place();
    const mine = (await next("sara"))!;
    expect(mine).toMatchObject({ taskId: o.taskId, assignedTo: ids.sara, assignedName: "sara", phone: o.phone });
    const first = await record("sara", o.taskId, { result: "no_answer" });
    expect(first.statusCode, first.body).toBe(200);
    expect(new Date(first.json<{ nextCallAt: string }>().nextCallAt).getTime()).toBeGreaterThan(Date.now() + 2.9 * 3600_000);
    expect(await next("sara")).toBeNull(); // not before its time
    const at = new Date(Date.now() + 3600_000).toISOString();
    expect((await record("sara", o.taskId, { result: "call_back", callbackAt: at, note: "After work" })).json()).toMatchObject({ nextCallAt: at });
    expect(await task(o.taskId)).toMatchObject({ unanswered: 0, attempts: 2, status: "needs_agent" });
    await db.query("update cod_tasks set next_attempt_at = now() - interval '1 minute' where id = $1", [o.taskId]);
    expect((await next("sara"))!.taskId).toBe(o.taskId);
    expect((await record("sara", o.taskId, { result: "confirmed" })).json()).toMatchObject({ orderStatus: "confirmed", status: "resolved" });
    expect((await status(o.orderId)).status).toBe("confirmed");
    expect(await task(o.taskId)).toMatchObject({ status: "resolved", outcome: "confirmed", source: "agent", confirmed_by: ids.sara });

    const { events } = (await call("viewer", "GET", `/v1/orders/${o.orderId}/events`)).json<{ events: Record<string, unknown>[] }>();
    expect(events.filter((e) => e.eventType === "call")).toMatchObject([
      { callResult: "no_answer", actorName: "sara" }, { callResult: "call_back", nextCallAt: at, note: "After work" }]);
    expect(events.at(-1)).toMatchObject({ toStatus: "confirmed", actorName: "sara" });
    const audit = await db.query("select action from audit_log where organization_id = $1 and object_id = $2", [ORG, o.taskId]);
    expect(audit.rows.map((r) => r.action).sort()).toEqual(["confirmation.call_recorded", "confirmation.call_recorded", "confirmation.call_recorded", "confirmation.taken", "confirmation.taken"]);
    const { calls } = (await call("sara", "GET", `/v1/confirmations/${o.taskId}/calls`)).json<{ calls: { result: string; by: string }[] }>();
    expect(calls.map((c) => c.result)).toEqual(["confirmed", "call_back", "no_answer"]);
    expect(calls[0]!.by).toBe("sara");
  });

  it("cancelling needs a reason, which is kept on the order, the event and in the report", async () => {
    const o = await place();
    for (const bad of [{}, { cancelReason: "because" }, { cancelReason: "other" }]) {
      expect((await record("sara", o.taskId, { result: "cancelled", ...bad })).statusCode).toBe(422);
    }
    expect((await status(o.orderId)).status).toBe("validated");
    expect((await record("sara", o.taskId, { result: "cancelled", cancelReason: "shipping_cost", note: "Too much" })).statusCode).toBe(200);
    expect(await status(o.orderId)).toEqual({ status: "cancelled", cancel_reason: "shipping_cost" });
    const event = await db.query("select note, metadata from order_events where order_id = $1 and to_status = 'cancelled'", [o.orderId]);
    expect(event.rows).toEqual([{ note: "Too much", metadata: { cancelReason: "shipping_cost" } }]);
    // The same from the order page; without a reason nothing is guessed.
    const [p, q] = [await place(), await place()];
    await call("sara", "POST", `/v1/orders/${p.orderId}/transition`, { to: "cancelled", cancelReason: "duplicate" });
    await call("sara", "POST", `/v1/orders/${q.orderId}/transition`, { to: "cancelled" });
    expect((await call("sara", "POST", `/v1/orders/${q.orderId}/transition`, { to: "cancelled", cancelReason: "x" })).statusCode).toBe(422);
    expect((await status(p.orderId)).cancel_reason).toBe("duplicate");
    expect((await status(q.orderId)).cancel_reason).toBeNull();
    const report = (await call("manager", "GET", "/v1/reports/confirmations")).json<{ cancelReasons: { reason: string; orders: number }[]; byAgent: { name: string; calls: number }[] }>();
    expect(report.cancelReasons).toEqual(expect.arrayContaining([{ reason: "duplicate", orders: 1 }, { reason: "not_recorded", orders: 1 }, { reason: "shipping_cost", orders: 1 }]));
    expect(report.byAgent.find((a) => a.name === "sara")!.calls).toBeGreaterThan(0);
  });

  it("people asking for the next customer at the same moment never get the same one", async () => {
    const made = await Promise.all(Array.from({ length: 4 }, () => place()));
    const got = await Promise.all(["sara", "omar", "manager", "owner"].map(next));
    expect(new Set(got.map((g) => g?.taskId)).size).toBe(4);
    expect(got.map((g) => g?.taskId).sort()).toEqual(made.map((m) => m.taskId).sort());
    // Asking again gives the one you still have.
    expect((await next("sara"))!.taskId).toBe(got[0]!.taskId);
  });

  it("two answers at once: one counts, and the order and the record agree", async () => {
    for (let i = 0; i < 5; i++) {
      const o = await place();
      const both = await Promise.all([record("sara", o.taskId, { result: "confirmed" }), record("omar", o.taskId, { result: "cancelled", cancelReason: "price" })]);
      expect(both.filter((r) => r.statusCode === 200)).toHaveLength(1);
      expect(both.find((r) => r.statusCode !== 200)!.statusCode).toBeLessThan(500);
      expect((await task(o.taskId)).outcome).toBe((await status(o.orderId)).status);
    }
    // A call that led nowhere, saved while the order is confirmed elsewhere: no deadlock, no reopened question.
    for (let i = 0; i < 10; i++) {
      const o = await place();
      const both = await Promise.all([record("sara", o.taskId, { result: "no_answer" }), call("omar", "POST", `/v1/orders/${o.orderId}/transition`, { to: "confirmed" })]);
      expect(both.map((r) => r.statusCode).every((c) => c < 500)).toBe(true);
      expect(both[1]!.statusCode).toBe(200);
      expect((await task(o.taskId)).status).toBe("resolved");
    }
  });

  it("a double click saves one call", async () => {
    const o = await place();
    const requestId = randomUUID();
    const r = await Promise.all([1, 2, 3].map(() => record("sara", o.taskId, { result: "busy", requestId })));
    expect(r.map((x) => x.statusCode)).toEqual([200, 200, 200]);
    expect(await task(o.taskId)).toMatchObject({ attempts: 1, unanswered: 1 });
    expect((await db.query("select 1 from order_events where order_id = $1 and event_type = 'call'", [o.orderId])).rowCount).toBe(1);
    const c = await place();
    const id = randomUUID();
    await record("sara", c.taskId, { result: "confirmed", requestId: id });
    expect((await record("sara", c.taskId, { result: "confirmed", requestId: id })).statusCode).toBe(200);
  });

  it("the question closes when the order is decided anywhere else, and nobody is messaged about it", async () => {
    const [a, b] = [await place(), await place()];
    await call("sara", "POST", `/v1/orders/${a.orderId}/transition`, { to: "confirmed" });
    await call("sara", "POST", `/v1/orders/${b.orderId}/transition`, { to: "cancelled", cancelReason: "price" });
    for (const o of [a, b]) expect(await task(o.taskId)).toMatchObject({ status: "resolved", outcome: "closed_elsewhere", confirmed_by: null });
    expect((await queue("sara")).total).toBe(0);
    expect((await record("sara", a.taskId, { result: "cancelled", cancelReason: "price" })).statusCode).toBeLessThan(500);
    expect((await status(a.orderId)).status).toBe("confirmed");
    // On hold is still waiting for an answer.
    const c = await place();
    await call("sara", "POST", `/v1/orders/${c.orderId}/transition`, { to: "on_hold" });
    expect((await task(c.taskId)).status).toBe("pending");
    expect((await record("sara", c.taskId, { result: "confirmed" })).statusCode).toBe(409);
    expect(await next("sara")).toBeNull();
  });

  it("what a call can't settle goes to a person to decide: wrong number, a change, six tries", async () => {
    const [w, c, s] = [await place(), await place(), await place()];
    await record("sara", w.taskId, { result: "wrong_number" });
    expect((await record("sara", c.taskId, { result: "changed" })).statusCode).toBe(422);
    await record("sara", c.taskId, { result: "changed", note: "Size L" });
    await record("sara", c.taskId, { result: "changed", note: "Size XL" });
    for (let i = 0; i < 6; i++) await record("sara", s.taskId, { result: "no_answer" });
    const { rows, counts } = await queue("sara", "filter=decide");
    expect(rows.map((r) => r.taskId).sort()).toEqual([w.taskId, c.taskId, s.taskId].sort());
    expect(counts).toMatchObject({ decide: 3, due: 0, all: 3, mine: 3, free: 0 });
    expect(await next("sara")).toBeNull();
    const open = await db.query("select metadata from exceptions where order_id = $1 and reason_code = 'CONFIRMATION_CHANGE_REQUESTED' and status = 'open'", [c.orderId]);
    expect(open.rows).toHaveLength(1);
    // Decided: the order is still the person's to confirm or cancel.
    expect((await record("sara", s.taskId, { result: "cancelled", cancelReason: "unreachable" })).statusCode).toBe(200);
  });

  it("agents take and give back their own; only a manager moves someone else's, to someone who can call", async () => {
    const o = await place();
    const assign = (who: string, to: string | null, from: string | null) => call(who, "POST", `/v1/confirmations/${o.taskId}/assign`, { to, from });
    expect((await assign("sara", ids.sara!, null)).statusCode).toBe(200);
    expect((await assign("omar", ids.omar!, null)).statusCode).toBe(409); // someone was faster
    expect((await assign("omar", ids.omar!, ids.sara!)).statusCode).toBe(403);
    expect((await assign("sara", ids.omar!, ids.sara!)).statusCode).toBe(403);
    expect((await assign("manager", ids.finance!, ids.sara!)).statusCode).toBe(422);
    expect((await assign("manager", ids.stranger!, ids.sara!)).statusCode).toBe(422);
    expect((await assign("manager", ids.omar!, ids.sara!)).statusCode).toBe(200);
    expect((await queue("omar", "filter=mine")).total).toBe(1);
    expect((await assign("omar", null, ids.omar!)).statusCode).toBe(200);
    expect((await task(o.taskId)).assigned_to).toBeNull();
    const { callers } = (await call("manager", "GET", "/v1/confirmations/callers")).json<{ callers: { userId: string }[] }>();
    expect(callers.map((c) => c.userId)).toEqual(expect.arrayContaining([ids.sara, ids.omar, ids.manager]));
    expect(callers.map((c) => c.userId)).not.toContain(ids.finance);
  });

  it("who may not: other businesses, finance, warehouse and viewers", async () => {
    const o = await place();
    for (const who of ["finance", "warehouse", "viewer"]) {
      expect((await record(who, o.taskId, { result: "confirmed" })).statusCode, who).toBe(403);
      expect((await call(who, "POST", "/v1/confirmations/next")).statusCode, who).toBe(403);
      expect((await call(who, "POST", `/v1/confirmations/${o.taskId}/assign`, { to: ids[who], from: null })).statusCode, who).toBe(403);
    }
    expect((await queue("warehouse")).rows[0]!.phone).toBe("");
    expect((await queue("stranger")).total).toBe(0);
    expect((await record("stranger", o.taskId, { result: "confirmed" })).statusCode).toBe(404);
    expect((await call("stranger", "POST", `/v1/confirmations/${o.taskId}/assign`, { to: ids.stranger, from: null })).statusCode).toBe(404);
    expect(await next("stranger")).toBeNull();
    expect((await call("stranger", "GET", `/v1/confirmations/${o.taskId}/calls`)).json()).toEqual({ calls: [], buyer: null });
    expect((await status(o.orderId)).status).toBe("validated");
  });

  it("finds by order, name or phone, takes % literally, and pages without repeats", async () => {
    const made = [await place({ name: "Mona 100%" }), await place(), await place()];
    expect((await queue("sara", `q=${made[1]!.number}`)).rows.map((r) => r.taskId)).toEqual([made[1]!.taskId]);
    expect((await queue("sara", `q=${encodeURIComponent("%")}`)).total).toBe(1);
    expect((await queue("sara", `q=0${made[2]!.phone.slice(3)}`)).rows.map((r) => r.taskId)).toEqual([made[2]!.taskId]);
    const pages = [await queue("sara", "pageSize=2&page=1"), await queue("sara", "pageSize=2&page=2")];
    expect(new Set(pages.flatMap((p) => p.rows.map((r) => r.taskId))).size).toBe(3);
    expect(pages[0]!.total).toBe(3);
    expect((await call("sara", "GET", "/v1/confirmations/queue?filter=x")).statusCode).toBe(422);
  });

  it("a colleague on the phone with the customer keeps others from recording or taking it", async () => {
    const o = await place();
    await call("omar", "POST", `/v1/work-locks/cod_task/${o.taskId}`);
    expect((await record("sara", o.taskId, { result: "confirmed" })).statusCode).toBe(409);
    expect(await next("sara")).toBeNull();
  });

  it("someone who leaves gives their customers back; the call history can't be changed", async () => {
    const o = await place();
    expect((await next("omar"))!.taskId).toBe(o.taskId);
    await db.query("update memberships set active = false where user_id = $1", [ids.omar]);
    try {
      expect(await task(o.taskId)).toMatchObject({ assigned_to: null });
      expect((await next("sara"))!.taskId).toBe(o.taskId);
    } finally {
      await db.query("update memberships set active = true where user_id = $1", [ids.omar]);
    }
    // Another role that may call keeps them; one that may not gives them back.
    for (const [role, owner] of [["support", ids.sara], ["warehouse", null]] as const) {
      await db.query("update memberships set role = $2 where user_id = $1", [ids.sara, role]);
      expect(await task(o.taskId), role).toMatchObject({ assigned_to: owner });
    }
    await db.query("update memberships set role = 'sales_agent' where user_id = $1", [ids.sara]);
    const right = await db.query("select has_table_privilege('ops_app', 'cod_tasks', 'delete') t,  has_table_privilege('ops_app', 'cod_attempts', 'update') u, has_table_privilege('ops_app', 'cod_attempts', 'delete') d, has_table_privilege('ops_app', 'cod_attempts', 'insert') i");
    expect(right.rows[0]).toEqual({ t: false, u: false, d: false, i: true });
  });

  it("a request id used for another customer or answer is refused before anything moves", async () => {
    const [a, b] = [await place(), await place()];
    const requestId = randomUUID();
    expect((await record("sara", a.taskId, { result: "no_answer", requestId })).statusCode).toBe(200);
    expect((await record("sara", b.taskId, { result: "confirmed", requestId })).statusCode).toBe(409);
    expect((await record("sara", a.taskId, { result: "confirmed", requestId })).statusCode).toBe(409);
    expect([(await status(a.orderId)).status, (await status(b.orderId)).status]).toEqual(["validated", "validated"]);
  });

  it("a change request whose problem could not be opened opens it when tried again", async () => {
    const o = await place();
    const requestId = randomUUID();
    const body = { result: "changed", note: "Size L", requestId };
    await db.query(`create or replace function zz_fail() returns trigger language plpgsql as $$ begin if new.order_id = '${o.orderId}' then raise exception 'down'; end if; return new; end $$`);
    await db.query("create trigger zz_fail before insert on exceptions for each row execute function zz_fail()");
    try {
      expect((await record("sara", o.taskId, body)).statusCode).toBe(500);
    } finally {
      await db.query("drop trigger zz_fail on exceptions");
      await db.query("drop function zz_fail()");
    }
    for (let i = 0; i < 2; i++) expect((await record("sara", o.taskId, body)).statusCode).toBe(200);
    expect((await db.query("select metadata->>'reply' as wish from exceptions where order_id = $1 and status = 'open'", [o.orderId])).rows).toEqual([{ wish: "Size L" }]);
  });

  it("automatic messages skip what was taken or planned while the batch was sending, and orders a yes can't confirm", async () => {
    const [first, taken, planned, held] = [await place(), await place(), await place(), await place()];
    await db.query("update orders set status = 'on_hold' where id = $1", [held.orderId]);
    const to: string[] = [];
    const messenger = {
      canReach: async (org: string) => org === ORG,
      send: async (_org: string, m: { to: string }) => {
        to.push(m.to);
        await db.query("update cod_tasks set assigned_to = $2 where id = $1", [taken.taskId, ids.sara]);
        await db.query("update cod_tasks set next_attempt_at = now() + interval '1 hour' where id = $1", [planned.taskId]);
        return { channel: "whatsapp" as const };
      },
    };
    const service = new ConfirmationService({ pool, messenger, clock: { now: () => new Date() } } as never);
    expect(await service.runFollowUps()).toMatchObject({ sent: 1, failed: 0 });
    expect(to).toEqual([first.phone]);
  });

  it("odd input is refused or cleaned, never a server error", async () => {
    const o = await place();
    expect((await call("sara", "GET", "/v1/confirmations/queue?q=a&q=b")).statusCode).toBe(200);
    expect((await call("sara", "GET", "/v1/confirmations/queue?q=%00")).statusCode).toBe(200);
    expect((await record("sara", o.taskId, { result: "busy", note: "a\0b" })).statusCode).toBe(200);
  });

  it("validating an order twice at once opens one question", async () => {
    const o = await place();
    await db.query("delete from cod_tasks where id = $1", [o.taskId]);
    const made = await Promise.all([1, 2, 3, 4].map(() => call("sara", "POST", "/v1/cod-tasks", { orderId: o.orderId })));
    expect(made.every((m) => m.statusCode < 300), made[0]!.body).toBe(true);
    expect((await db.query("select 1 from cod_tasks where order_id = $1", [o.orderId])).rowCount).toBe(1);
  });
});
