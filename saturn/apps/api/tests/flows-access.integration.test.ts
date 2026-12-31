import { randomBytes, randomUUID } from "node:crypto";

import Redis from "ioredis";
import { ROLES, type Role } from "@saturn/domain";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { argon2Hasher } from "../src/contexts/platform/auth/passwords";
import { PgOrderEventStore } from "../src/contexts/sales/orders/pg-order-event-store";
import { OperixPool } from "../src/infrastructure/supabase/pool";
import { buildFullApp } from "../src/wiring";
import { addTestMember, removeTestMembers } from "./helpers/act-as";

/**
 * Who may do what with automation flows, by the real app: every role signs in
 * and tries each route, under today's access rules and under the approved ones.
 */
const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const PASSWORD = "correct-horse-battery";
const WORDS = "Hello Mona Ali, 12 Example Street";

describe.skipIf(process.env.RUN_DB_TESTS !== "1").each(["current", "approved"] as const)("automation access, %s rules", (policy) => {
  const org = randomUUID();
  const foreign = randomUUID();
  const pool = new OperixPool({ connectionString: databaseUrl });
  const db = new Client({ connectionString: databaseUrl });
  let app: ReturnType<typeof buildFullApp>;
  let redis: Redis;
  let key: string | undefined;
  // The database refuses the new roles until the owner switches.
  const roles = ROLES.filter((r) => policy === "approved" || !["customer_service", "supervisor", "finance_manager", "procurement"].includes(r));
  const tokens = {} as Record<Role, string>;
  const ids: Record<string, string> = {};
  const call = async (role: Role | null, method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object) =>
    app.inject({ method, url, ...(role ? { headers: { authorization: `Bearer ${tokens[role]}` } } : {}), ...(payload ? { payload } : {}) });
  /** The roles that get past the permission check of a route. */
  const allowed = async (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object) => {
    const out: Role[] = [];
    for (const role of roles) if (![401, 403].includes((await call(role, method, url, payload)).statusCode)) out.push(role);
    return out;
  };
  const graph = { nodes: [{ id: "t", kind: "trigger", config: { type: "order_status", is: "confirmed" } }, { id: "s", kind: "ship", config: {} }], edges: [{ from: "t", exit: "next", to: "s" }] };

  beforeAll(async () => {
    key = process.env.OPERIX_SECRETS_KEY;
    process.env.OPERIX_SECRETS_KEY = randomBytes(32).toString("base64");
    await db.connect();
    for (const [id, access] of [[org, policy], [foreign, "current"]]) {
      await db.query("insert into organizations (id, slug, name, access_policy) values ($1, $2, 'FA', $3)", [id, `fa-${id}`, access]);
    }
    redis = new Redis(process.env.REDIS_URL ?? "redis://localhost:6379", { maxRetriesPerRequest: 1 });
    app = buildFullApp(pool, redis, { logger: false });
    await app.ready();
    const hash = await argon2Hasher.hash(PASSWORD);
    for (const role of roles) {
      const id = await addTestMember(db, org, role);
      await db.query("update users set password_hash = $2 where id = $1", [id, hash]);
      tokens[role] = (await app.inject({ method: "POST", url: "/v1/auth/login", payload: { email: `${id}@test.invalid`, password: PASSWORD } })).json<{ token: string }>().token;
      expect(tokens[role], role).toBeTruthy();
    }
    for (const o of [org, foreign]) {
      const flow = (await db.query("insert into flows (organization_id, name, status, live_version, latest_version, published_at) values ($1, 'F', 'published', 1, 1, now()) returning id", [o])).rows[0].id;
      await db.query("insert into flow_versions (organization_id, flow_id, version, graph) values ($1, $2, 1, $3)", [o, flow, JSON.stringify(graph)]);
      const customer = (await db.query("insert into customers (organization_id, phone, full_name) values ($1, $2, 'Mona Ali') returning id", [o, `+2012${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`])).rows[0].id;
      const order = (await db.query("insert into orders (organization_id, order_number, customer_id, status, subtotal_minor, total_minor) values ($1, $2, $3, 'confirmed', 1, 1) returning id", [o, `FA-${randomUUID().slice(0, 6)}`, customer])).rows[0].id;
      await db.query("insert into payments (organization_id, order_id, method, amount_minor, currency, status) values ($1, $2, 'cod', 1, 'EGP', 'pending')", [o, order]);
      const run = (await db.query("insert into flow_runs (organization_id, flow_id, version, order_id, source_id, node_id, status, error_code, finished_at) values ($1, $2, 1, $3, $4, 's', 'failed', 'not_shipped', now()) returning id", [o, flow, order, randomUUID()])).rows[0].id;
      await db.query("insert into flow_run_steps (organization_id, run_id, node_id, kind, status, output) values ($1, $2, 's', 'message', 'failed', $3)", [o, run, JSON.stringify({ text: WORDS, exitHint: "kept" })]);
      Object.assign(ids, o === org ? { flow, run } : { foreignFlow: flow, foreignRun: run });
    }
  }, 60_000);
  afterAll(async () => {
    await app?.close();
    await removeTestMembers(db);
    await db.query("delete from organizations where id = any($1)", [[org, foreign]]);
    await db.end();
    await pool.end();
    redis?.disconnect();
    if (key === undefined) delete process.env.OPERIX_SECRETS_KEY; else process.env.OPERIX_SECRETS_KEY = key;
  });

  it("only the owner makes, publishes, pauses, archives or stops flows, and sets offers and tag rules", async () => {
    const routes: ["POST" | "PUT" | "DELETE", string][] = [
      ["POST", "/v1/flows"], ["PUT", `/v1/flows/${randomUUID()}`], ["POST", "/v1/flows/preview"],
      ...["publish", "pause", "archive", "restore", "duplicate", "stop-runs"].map((x): ["POST", string] => ["POST", `/v1/flows/${randomUUID()}/${x}`]),
      ["POST", "/v1/upsell-offers"], ["PUT", `/v1/upsell-offers/${randomUUID()}`],
      ["POST", "/v1/tag-rules"], ["POST", "/v1/tag-rules/try"], ["PUT", `/v1/tag-rules/${randomUUID()}`], ["DELETE", `/v1/tag-rules/${randomUUID()}`],
    ];
    for (const [method, url] of routes) expect([url, await allowed(method, url, {})]).toEqual([url, ["owner"]]);
    expect(await allowed("PUT", "/v1/tag-rules/settings", {})).toEqual(["owner"]);
  });

  it("without signing in nothing opens", async () => {
    for (const url of ["/v1/flows", "/v1/flow-runs", `/v1/flow-runs/${ids.run}`, "/v1/upsell-offers", "/v1/tag-rules"]) expect((await call(null, "GET", url)).statusCode).toBe(401);
  });

  it("who may read a run sees what was written to the customer only with the right to see customers", async () => {
    const seen: Role[] = [];
    const hidden: Role[] = [];
    for (const role of roles) {
      const r = await call(role, "GET", `/v1/flow-runs/${ids.run}`);
      if (r.statusCode === 403) continue;
      expect(r.statusCode, role).toBe(200);
      expect(r.body).toContain("exitHint");
      (r.body.includes("Mona") ? seen : hidden).push(role);
      const customers = (await call(role, "GET", "/v1/customers")).statusCode;
      expect([role, r.body.includes("Mona")]).toEqual([role, customers !== 403]);
    }
    expect(hidden).toEqual(["warehouse_supervisor", "warehouse", "production_manager"]);
    expect(seen).toEqual(["owner", "manager", "sales_agent", "finance", "support", "viewer", ...(policy === "approved" ? ["customer_service", "supervisor", "finance_manager"] : [])]);
  });

  it("the same holds for problems a flow opened and for the customer's words on the order", async () => {
    const order = (await db.query("select order_id from flow_runs where id = $1", [ids.run])).rows[0].order_id;
    await db.query("insert into exceptions (organization_id, order_id, reason_code, due_at, metadata) values ($1, $2, 'FLOW_ISSUE', now(), $3)", [org, order, JSON.stringify({ title: "Call", note: WORDS, messageId: "wamid.secret" })]);
    await db.query("insert into order_events (organization_id, order_id, event_type, note, source) values ($1, $2, 'note', $3, 'customer')", [org, order, `Customer wrote "${WORDS}". SATURN did not change the order.`]);
    await new PgOrderEventStore(pool).addAutomatedNote(org, order, `F: ${WORDS}`, "run step");
    for (const role of roles) {
      const mayRead = (await call(role, "GET", "/v1/customers")).statusCode !== 403;
      for (const url of ["/v1/exceptions", `/v1/orders/${order}/events`]) {
        const r = await call(role, "GET", url);
        expect([200, 403], url).toContain(r.statusCode);
        if (r.statusCode === 200) expect([role, url, r.body.includes("12 Example Street")]).toEqual([role, url, mayRead]);
        expect([role, url, r.body.includes("wamid.secret")]).toEqual([role, url, false]);
      }
    }
  });

  it("the provider's own words, which can name a number, are for who may see customers", async () => {
    await db.query("update flow_runs set error_detail = 'To +201234500000 is invalid' where id = $1", [ids.run]);
    for (const role of roles) {
      const mayRead = (await call(role, "GET", "/v1/customers")).statusCode !== 403;
      for (const url of ["/v1/flow-runs", `/v1/flow-runs/${ids.run}`]) {
        const r = await call(role, "GET", url);
        if (r.statusCode === 200 && !mayRead) expect([role, r.body.includes("is invalid")]).toEqual([role, false]);
      }
    }
  });

  it("saying a message arrived, with a parcel step ahead, needs the right to create parcels", async () => {
    const may: Role[] = [];
    for (const role of roles) {
      await db.query("update flow_runs set status = 'failed', error_code = 'no_answer' where id = $1", [ids.run]);
      const r = await call(role, "POST", `/v1/flow-runs/${ids.run}/settle`, { outcome: "arrived" });
      if (r.statusCode !== 403) may.push(role);
      const open = await call(role, "GET", `/v1/flow-runs/${ids.run}`);
      if (open.statusCode === 200) expect([role, open.json().needsMoreRights]).toEqual([role, !["owner", "manager", "warehouse_supervisor", "warehouse"].includes(role) || !(await allowed("POST", "/v1/shipments", {})).includes(role)]);
    }
    expect(may).toEqual(["owner", "manager"]);
  });

  it("going on with a run somebody started by hand, with a call to give out ahead, needs who leads the callers", async () => {
    const order = (await db.query("select order_id from flow_runs where id = $1", [ids.run])).rows[0].order_id;
    const make = async (type: string) => {
      const flow = (await db.query("insert into flows (organization_id, name, status, live_version, latest_version, published_at) values ($1, 'Hand', 'published', 1, 1, now()) returning id", [org])).rows[0].id;
      const drawn = { nodes: [{ id: "t", kind: "trigger", config: { type, is: "confirmed" } }, { id: "m", kind: "message", config: { text: "Hi" } }, { id: "a", kind: "assign", config: {} }], edges: [{ from: "t", exit: "next", to: "m" }, { from: "m", exit: "sent", to: "a" }] };
      await db.query("insert into flow_versions (organization_id, flow_id, version, graph) values ($1, $2, 1, $3)", [org, flow, JSON.stringify(drawn)]);
      return (await db.query("insert into flow_runs (organization_id, flow_id, version, order_id, source_id, node_id, status, error_code, finished_at) values ($1, $2, 1, $3, $4, 'm', 'failed', 'no_answer', now()) returning id", [org, flow, order, randomUUID()])).rows[0].id as string;
    };
    const leads = (role: Role) => ["owner", "manager", "supervisor"].includes(role);
    const mayWrite = await allowed("POST", `/v1/flow-runs/${randomUUID()}/stop`, {});
    const [byHand, bySelf] = [await make("manual"), await make("order_status")];
    // Started by hand, then moved to a version that starts by itself: still somebody's run.
    const moved = await make("order_status");
    await db.query("update flow_runs set started_by = (select user_id from memberships where organization_id = $2 and role = 'owner' limit 1) where id = $1", [moved, org]);
    for (const [run, mine] of [[byHand, true], [moved, true], [bySelf, false]] as const) {
      for (const role of mayWrite) {
        const page = await call(role, "GET", `/v1/flow-runs/${run}`);
        if (page.statusCode === 200) expect([role, page.json().needsMoreRights, page.json().liveNeedsMoreRights]).toEqual([role, mine && !leads(role), mine && !leads(role)]);
        for (const [path, payload] of [["retry", { mayRepeat: true }], ["settle", { outcome: "arrived" }]] as const) {
          await db.query("update flow_runs set status = 'failed', node_id = 'm', error_code = 'no_answer', waiting_for = null where id = $1", [run]);
          expect([role, path, (await call(role, "POST", `/v1/flow-runs/${run}/${path}`, payload)).statusCode === 403]).toEqual([role, path, mine && !leads(role)]);
        }
      }
    }
    expect(mayWrite).toContain("sales_agent");
    await db.query("delete from flows where organization_id = $1 and name = 'Hand'", [org]);
  });

  it("trying a run with a parcel step again needs the right to create parcels", async () => {
    const may: Role[] = [];
    for (const role of roles) {
      await db.query("update flow_runs set status = 'failed', error_code = 'not_shipped' where id = $1", [ids.run]);
      const r = await call(role, "POST", `/v1/flow-runs/${ids.run}/retry`, {});
      expect([200, 403], `${role}: ${r.body}`).toContain(r.statusCode);
      if (r.statusCode === 200) may.push(role);
      else expect((await db.query("select status from flow_runs where id = $1", [ids.run])).rows[0].status).toBe("failed");
    }
    // Leave nothing for a runner of this app to pick up.
    await db.query("update flow_runs set status = 'cancelled' where id = $1", [ids.run]);
    expect(may).toEqual(["owner", "manager"]);
  });

  it("another business's flows and runs are not there", async () => {
    for (const [method, url] of [["GET", `/v1/flows/${ids.foreignFlow}`], ["POST", `/v1/flows/${ids.foreignFlow}/pause`], ["POST", `/v1/flows/${ids.foreignFlow}/publish`],
      ["GET", `/v1/flow-runs/${ids.foreignRun}`], ["POST", `/v1/flow-runs/${ids.foreignRun}/retry`]] as const) {
      expect([url, (await call("owner", method, url, method === "POST" ? {} : undefined)).statusCode]).toEqual([url, 404]);
    }
    await call("owner", "POST", `/v1/flows/${ids.foreignFlow}/stop-runs`, {});
    await call("owner", "POST", `/v1/flow-runs/${ids.foreignRun}/stop`, {});
    expect((await db.query("select f.status as flow, r.status as run from flows f join flow_runs r on r.flow_id = f.id where f.id = $1", [ids.foreignFlow])).rows).toEqual([{ flow: "published", run: "failed" }]);
    expect((await call("owner", "GET", "/v1/flows")).body).not.toContain(ids.foreignFlow);
  });

  it("each change is in the audit trail with who made it", async () => {
    const made = (await call("owner", "POST", "/v1/flows", { name: "Audited", graph })).json<{ id: string }>();
    for (const x of ["publish", "pause", "archive", "restore"]) expect((await call("owner", "POST", `/v1/flows/${made.id}/${x}`, {})).statusCode, x).toBe(200);
    const rows = (await db.query("select action, actor_id from audit_log where organization_id = $1 and object_id = $2 order by created_at", [org, made.id])).rows;
    expect(rows.map((r) => r.action)).toEqual(["flow.created", "flow.published", "flow.paused", "flow.archived", "flow.restored"]);
    expect(new Set(rows.map((r) => r.actor_id)).size).toBe(1);
  });
});
