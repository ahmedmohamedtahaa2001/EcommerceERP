import { randomUUID } from "node:crypto";

import Redis from "ioredis";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { argon2Hasher } from "../src/contexts/platform/auth/passwords";
import { OperixPool } from "../src/infrastructure/supabase/pool";
import { buildFullApp } from "../src/wiring";

/**
 * Manufacturing Phase 3b: lines, workers and skills, shifts, who did a run
 * (a team shares its good pieces), line targets, downtime and handovers, and
 * the line board that adds them up.
 */
const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";
const ORG = "00000000-0000-4000-8000-00000000f005";
const PASSWORD = "correct-horse-battery";

type Json = Record<string, unknown>;

describe.skipIf(!runDbTests)("manufacturing: people, lines, shifts and downtime", () => {
  const pool = new OperixPool({ connectionString: databaseUrl });
  const client = new Client({ connectionString: databaseUrl });
  let app: ReturnType<typeof buildFullApp>;
  let redis: Redis;
  const tokens: Record<string, string> = {};
  const ids: Record<string, string> = {};
  const tag = randomUUID().slice(0, 6);

  const call = async (who: string, method: string, url: string, payload?: unknown) => {
    const res = await app.inject({
      method: method as "GET",
      url,
      headers: { authorization: `Bearer ${tokens[who]}` },
      ...(payload !== undefined ? { payload: payload as Json } : {}),
    });
    return { status: res.statusCode, body: res.body ? (res.json() as Json) : {} };
  };
  const person = async (role: string) => {
    const uid = randomUUID();
    const email = `${role}-${uid}@mfgpeople.test`;
    await client.query("insert into users (id, email, full_name, password_hash) values ($1, $2, $3, $4)", [
      uid, email, role, await argon2Hasher.hash(PASSWORD),
    ]);
    await client.query("insert into memberships (organization_id, user_id, role) values ($1, $2, $3)", [ORG, uid, role]);
    const login = await app.inject({ method: "POST", url: "/v1/auth/login", payload: { email, password: PASSWORD } });
    tokens[role] = login.json<{ token: string }>().token;
    ids[role] = uid;
  };
  beforeAll(async () => {
    await client.connect();
    await client.query("delete from organizations where id = $1", [ORG]);
    await client.query("insert into organizations (id, slug, name) values ($1, $2, 'People Test')", [ORG, `mfgpeople-${tag}`]);
    redis = new Redis(process.env.REDIS_URL ?? "redis://localhost:6379", { maxRetriesPerRequest: 1 });
    app = buildFullApp(pool, redis, { logger: false });
    await app.ready();
    for (const role of ["owner", "production_manager", "warehouse", "production_supervisor", "production_operator"]) await person(role);

    const store = await client.query<{ id: string }>(
      "insert into locations (organization_id, type, name, code) values ($1, 'warehouse', 'Fabric store', 'FAB-STORE') returning id", [ORG]);
    ids.store = store.rows[0]!.id;
    const shopify = await client.query<{ id: string }>(
      "insert into locations (organization_id, type, name, code) values ($1, 'warehouse', 'Shop', 'SHOPIFY-1') returning id", [ORG]);
    ids.shopify = shopify.rows[0]!.id;
    // Both people who move stock work at the fabric store (location scope).
    for (const role of ["production_manager", "warehouse", "production_supervisor"]) {
      await client.query("insert into user_locations (organization_id, user_id, location_id) values ($1, $2, $3)", [ORG, ids[role], ids.store]);
      await client.query("insert into user_locations (organization_id, user_id, location_id) values ($1, $2, $3)", [ORG, ids[role], ids.shopify]);
    }

    const product = await call("owner", "POST", "/v1/products", { nameAr: "هودي", nameEn: "Hoodie" });
    ids.product = product.body.id as string;
    for (const size of ["M", "L"]) {
      const v = await call("owner", "POST", "/v1/variants", { productId: ids.product, sku: `HD-${tag}-${size}`, attributes: { Size: size } });
      ids[size] = v.body.id as string;
    }
  }, 90_000);

  afterAll(async () => {
    await app?.close();
    await client.query("delete from organizations where id = $1", [ORG]);
    await client.query("delete from users where email like '%@mfgpeople.test'");
    await client.end();
    await pool.end();
    redis?.disconnect();
  });

  it("sets up an order with one sewing step", async () => {
    const label = await call("production_manager", "POST", "/v1/manufacturing/materials", { code: "LBL", name: "Label", category: "label", unit: "piece" });
    const bom = await call("production_manager", "POST", "/v1/manufacturing/boms", { productId: ids.product });
    await call("production_manager", "PUT", `/v1/manufacturing/boms/${bom.body.id as string}`, { lines: [{ materialId: label.body.id, quantityPerPiece: 1 }] });
    await call("production_manager", "POST", `/v1/manufacturing/boms/${bom.body.id as string}/activate`);
    const op = await call("production_manager", "POST", "/v1/manufacturing/operations", { code: "SEW", name: "Sew", department: "sewing" });
    ids.sewOp = op.body.id as string;
    const cutOp = await call("production_manager", "POST", "/v1/manufacturing/operations", { code: "CUT", name: "Cut", department: "cutting" });
    ids.cutOp = cutOp.body.id as string;
    const routing = await call("production_manager", "POST", "/v1/manufacturing/routings", { productId: ids.product });
    await call("production_manager", "PUT", `/v1/manufacturing/routings/${routing.body.id as string}`, {
      steps: [{ key: "sew", name: "Sew", operationId: ids.sewOp }], links: [] });
    await call("production_manager", "POST", `/v1/manufacturing/routings/${routing.body.id as string}/activate`);
    const mo = await call("production_manager", "POST", "/v1/manufacturing/orders", { productId: ids.product, lines: [{ variantId: ids.M, plannedQty: 30 }] });
    ids.mo = mo.body.id as string;
    const released = await call("production_manager", "POST", `/v1/manufacturing/orders/${ids.mo}/release`);
    expect(released.status, JSON.stringify(released.body)).toBe(200);
    ids.sew = (released.body.jobs as Json[]).find((j) => j.stepKey === "sew")!.id as string;
  });

  it("keeps lines, workers, skills and shifts", async () => {
    const line = await call("production_manager", "POST", "/v1/manufacturing/lines", { code: "L1", name: "Line 1", department: "sewing" });
    expect(line.status, JSON.stringify(line.body)).toBe(201);
    ids.line = line.body.id as string;
    expect((await call("production_manager", "POST", "/v1/manufacturing/lines", { code: "L1", name: "Again", department: "sewing" })).status).toBe(409);
    expect((await call("production_operator", "POST", "/v1/manufacturing/lines", { code: "L2", name: "No", department: "sewing" })).status).toBe(403);
    const onLine = await call("production_manager", "PUT", `/v1/manufacturing/jobs/${ids.sew}/line`, { lineId: ids.line });
    expect(onLine.status, JSON.stringify(onLine.body)).toBe(200);

    for (const [code, name] of [["W1", "Mona"], ["W2", "Sara"], ["W3", "Hany"], ["W4", "Left"]] as const) {
      const w = await call("production_manager", "POST", "/v1/manufacturing/workers", { code, name, department: "sewing", lineId: ids.line });
      expect(w.status, JSON.stringify(w.body)).toBe(201);
      ids[code] = w.body.id as string;
    }
    await call("production_manager", "PUT", `/v1/manufacturing/workers/${ids.W4}`, { code: "W4", name: "Left", lineId: ids.line, active: false });
    // Someone who isn't a member of this business can't be linked.
    expect((await call("production_manager", "PUT", `/v1/manufacturing/workers/${ids.W1}`, { code: "W1", name: "Mona", userId: randomUUID() })).status).toBe(422);
    const linked = await call("production_manager", "PUT", `/v1/manufacturing/workers/${ids.W1}`, {
      code: "W1", name: "Mona", department: "sewing", lineId: ids.line, userId: ids.production_operator });
    expect(linked.body.userId).toBe(ids.production_operator);

    const twice = await call("production_manager", "PUT", `/v1/manufacturing/workers/${ids.W1}/skills`, {
      skills: [{ operationId: ids.sewOp, level: "skilled" }, { operationId: ids.sewOp, level: "able" }] });
    expect(twice.status).toBe(422);
    const skills = await call("production_manager", "PUT", `/v1/manufacturing/workers/${ids.W1}/skills`, {
      skills: [{ operationId: ids.sewOp, level: "skilled" }, { operationId: ids.cutOp, level: "learning" }] });
    expect((skills.body.skills as Json[]).length).toBe(2);

    const lines = await call("production_operator", "GET", "/v1/manufacturing/lines");
    expect((lines.body.items as Json[])[0]).toMatchObject({ code: "L1", workerCount: 3 });

    expect((await call("production_manager", "POST", "/v1/manufacturing/shifts", { code: "X", name: "X", startsAt: "08:00", endsAt: "08:00" })).status).toBe(422);
    expect((await call("production_manager", "POST", "/v1/manufacturing/shifts", { code: "A", name: "Day", startsAt: "06:00", endsAt: "14:00" })).status).toBe(201);
    const night = await call("production_manager", "POST", "/v1/manufacturing/shifts", { code: "N", name: "Night", startsAt: "22:00", endsAt: "06:00" });
    expect(night.body).toMatchObject({ startsAt: "22:00", endsAt: "06:00" });
    ids.shift = night.body.id as string;
  });

  it("records who did a run; a team shares its good pieces", async () => {
    const team = await call("production_operator", "POST", `/v1/manufacturing/jobs/${ids.sew}/runs`, { good: 10, rework: 1, workerIds: [ids.W1, ids.W2, ids.W3] });
    expect(team.status, JSON.stringify(team.body)).toBe(201);
    expect(team.body).toMatchObject({ lineName: "Line 1" });
    expect([...(team.body.workerNames as string[])].sort()).toEqual(["Hany", "Mona", "Sara"]);
    expect((await call("production_operator", "POST", `/v1/manufacturing/jobs/${ids.sew}/runs`, { good: 5, workerIds: [ids.W1] })).status).toBe(201);
    // Inactive workers, strangers and repeats are refused, and nothing is recorded.
    const inactive = await call("production_operator", "POST", `/v1/manufacturing/jobs/${ids.sew}/runs`, { good: 1, workerIds: [ids.W4] });
    expect(inactive.status).toBe(422);
    expect((await call("production_operator", "POST", `/v1/manufacturing/jobs/${ids.sew}/runs`, { good: 1, workerIds: [ids.W1, ids.W1] })).status).toBe(422);
    const order = await call("production_operator", "GET", `/v1/manufacturing/orders/${ids.mo}`);
    expect((order.body.jobs as Json[]).find((j) => j.id === ids.sew)).toMatchObject({ goodQty: 15, reworkQty: 1, lineId: ids.line });

    const board = await call("production_operator", "GET", "/v1/manufacturing/line-board");
    ids.today = board.body.day as string;
    const out = await call("production_operator", "GET", `/v1/manufacturing/workers/output?from=${ids.today}&to=${ids.today}`);
    const byCode = Object.fromEntries((out.body.items as Json[]).map((w) => [w.code, w]));
    expect(byCode.W1).toMatchObject({ runs: 2, good: 9, alone: 5 });
    expect(byCode.W2).toMatchObject({ runs: 1, good: 3, alone: 0 });
    expect(byCode.W3).toMatchObject({ runs: 1, good: 3, alone: 0 });
    expect(byCode.W4).toBeUndefined();
    expect((await call("production_operator", "GET", "/v1/manufacturing/workers/output?from=2026-01-01&to=2026-12-31")).status).toBe(422);
  });

  it("counts downtime, targets and handovers on the line board", async () => {
    const target = await call("production_manager", "PUT", `/v1/manufacturing/lines/${ids.line}/target`, { day: ids.today, targetPieces: 100 });
    expect(target.status, JSON.stringify(target.body)).toBe(200);
    expect((await call("production_operator", "PUT", `/v1/manufacturing/lines/${ids.line}/target`, { day: ids.today, targetPieces: 1 })).status).toBe(403);

    const startedAt = new Date(Date.now() - 30 * 60_000).toISOString();
    const stop = await call("production_operator", "POST", "/v1/manufacturing/downtime", { lineId: ids.line, reason: "machine", notes: "Needle broke", startedAt });
    expect(stop.status, JSON.stringify(stop.body)).toBe(201);
    expect(stop.body).toMatchObject({ reason: "machine", endedAt: null, lineName: "Line 1" });
    const again = await call("production_operator", "POST", "/v1/manufacturing/downtime", { lineId: ids.line, reason: "power" });
    expect(again.status).toBe(409);
    expect(String(again.body.type)).toContain("mfg-downtime-open");
    expect((await call("production_operator", "POST", "/v1/manufacturing/downtime", { reason: "power" })).status).toBe(422);

    const open = await call("production_operator", "GET", `/v1/manufacturing/line-board?day=${ids.today}`);
    const lineDay = (open.body.lines as Json[]).find((l) => (l.line as Json).id === ids.line)!;
    expect(lineDay).toMatchObject({ target: 100, good: 15, rework: 1, runs: 2, activeWorkers: 3 });
    expect((lineDay.openDowntime as Json).id).toBe(stop.body.id);

    const ended = await call("production_operator", "POST", `/v1/manufacturing/downtime/${stop.body.id as string}/end`, {});
    expect(ended.status).toBe(200);
    expect(ended.body.minutes as number).toBeGreaterThanOrEqual(30);
    expect(String((await call("production_operator", "POST", `/v1/manufacturing/downtime/${stop.body.id as string}/end`, {})).body.type)).toContain("mfg-downtime-ended");

    const note = await call("production_supervisor", "POST", "/v1/manufacturing/handovers", {
      day: ids.today, shiftId: ids.shift, lineId: ids.line, notes: "Machine 4 fixed", openIssues: "Thread low" });
    expect(note.status, JSON.stringify(note.body)).toBe(201);
    expect(note.body).toMatchObject({ shiftName: "Night", lineName: "Line 1", createdByName: "production_supervisor" });

    const board = await call("production_operator", "GET", `/v1/manufacturing/line-board?day=${ids.today}`);
    const after = (board.body.lines as Json[]).find((l) => (l.line as Json).id === ids.line)!;
    expect(after.openDowntime).toBeNull();
    // At least 30 minutes, unless the stoppage started before today's midnight in Cairo.
    expect(after.downtimeMinutes as number).toBeGreaterThan(0);
    expect((board.body.handovers as Json[]).map((h) => h.notes)).toEqual(["Machine 4 fixed"]);
  });
});
