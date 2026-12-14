import { randomUUID } from "node:crypto";

import Redis from "ioredis";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { argon2Hasher } from "../src/contexts/platform/auth/passwords";
import { OperixPool } from "../src/infrastructure/supabase/pool";
import { buildFullApp } from "../src/wiring";

/**
 * Manufacturing Phase 3 end to end: bundles cut from a lay move through
 * cut → (print ∥ embroider, optional) → sew. Rework splits off a child bundle
 * that is decided later; the order can be held; the job counts stay right.
 */
const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";
const ORG = "00000000-0000-4000-8000-00000000f004";
const PASSWORD = "correct-horse-battery";

type Json = Record<string, unknown>;

describe.skipIf(!runDbTests)("manufacturing: bundles through the steps, and holding an order", () => {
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
    const email = `${role}-${uid}@mfgfloor.test`;
    await client.query("insert into users (id, email, full_name, password_hash) values ($1, $2, $3, $4)", [
      uid, email, role, await argon2Hasher.hash(PASSWORD),
    ]);
    await client.query("insert into memberships (organization_id, user_id, role) values ($1, $2, $3)", [ORG, uid, role]);
    const login = await app.inject({ method: "POST", url: "/v1/auth/login", payload: { email, password: PASSWORD } });
    tokens[role] = login.json<{ token: string }>().token;
    ids[role] = uid;
  };
  const key = () => `req-${randomUUID()}`;
  beforeAll(async () => {
    await client.connect();
    await client.query("delete from organizations where id = $1", [ORG]);
    await client.query("insert into organizations (id, slug, name) values ($1, $2, 'Floor Test')", [ORG, `mfgfloor-${tag}`]);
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
    await client.query("delete from users where email like '%@mfgfloor.test'");
    await client.end();
    await pool.end();
    redis?.disconnect();
  });

  const bundle = async (code: string) => (await call("production_operator", "GET", `/v1/manufacturing/bundles/by-code/${encodeURIComponent(code)}`)).body;
  const record = (who: string, id: string, jobId: string, counts: Json, k = key()) =>
    call(who, "POST", `/v1/manufacturing/bundles/${id}/record`, { jobId, ...counts, idempotencyKey: k });
  const stepId = (view: Json, k: string) => (view.steps as Json[]).find((s) => s.stepKey === k)!.jobId as string;

  it("cuts two bundles for an order with parallel and optional steps", async () => {
    const fabric = await call("production_manager", "POST", "/v1/manufacturing/materials", { code: "TWILL", name: "Twill", category: "fabric", unit: "m" });
    ids.fabric = fabric.body.id as string;
    const roll = await call("warehouse", "POST", `/v1/manufacturing/materials/${ids.fabric}/receipts`, {
      locationId: ids.store, quantity: "12", roll: { rollCode: `R-${tag}`, dyeLot: "DL-1", shade: "A" }, idempotencyKey: key() });
    ids.roll = (roll.body.roll as Json).id as string;
    const bom = await call("production_manager", "POST", "/v1/manufacturing/boms", { productId: ids.product });
    await call("production_manager", "PUT", `/v1/manufacturing/boms/${bom.body.id as string}`, { lines: [{ materialId: ids.fabric, quantityPerPiece: "0.35" }] });
    await call("production_manager", "POST", `/v1/manufacturing/boms/${bom.body.id as string}/activate`);
    const op = async (code: string, department: string) =>
      (await call("production_manager", "POST", "/v1/manufacturing/operations", { code, name: code, department })).body.id as string;
    const routing = await call("production_manager", "POST", "/v1/manufacturing/routings", { productId: ids.product });
    const saved = await call("production_manager", "PUT", `/v1/manufacturing/routings/${routing.body.id as string}`, {
      steps: [
        { key: "cut", name: "Cut", operationId: await op("CUT", "cutting") },
        { key: "print", name: "Print", operationId: await op("PRINT", "printing") },
        { key: "embroider", name: "Embroider", operationId: await op("EMB", "embroidery"), optional: true },
        { key: "sew", name: "Sew", operationId: await op("SEW", "sewing") },
      ],
      links: [{ from: "cut", to: "print" }, { from: "cut", to: "embroider" }, { from: "print", to: "sew" }, { from: "embroider", to: "sew" }],
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    await call("production_manager", "POST", `/v1/manufacturing/routings/${routing.body.id as string}/activate`);
    const mo = await call("production_manager", "POST", "/v1/manufacturing/orders", {
      productId: ids.product, lines: [{ variantId: ids.M, plannedQty: 20 }, { variantId: ids.L, plannedQty: 10 }] });
    ids.mo = mo.body.id as string;
    ids.moNumber = mo.body.number as string;
    expect((await call("production_manager", "POST", `/v1/manufacturing/orders/${ids.mo}/release`)).status).toBe(200);
    await call("warehouse", "POST", `/v1/manufacturing/orders/${ids.mo}/material-issues`, {
      materialId: ids.fabric, locationId: ids.store, kind: "issue", quantity: "12", rollId: ids.roll, idempotencyKey: key() });
    const marker = await call("production_manager", "POST", "/v1/manufacturing/markers", {
      code: "MK", name: "M2 L1", productId: ids.product, materialId: ids.fabric, plyLength: "1",
      ratios: [{ variantId: ids.M, pieces: 2 }, { variantId: ids.L, pieces: 1 }] });
    const lay = await call("production_manager", "POST", `/v1/manufacturing/orders/${ids.mo}/lays`, { markerId: marker.body.id, plannedPlies: 10 });
    const cut = await call("production_supervisor", "POST", `/v1/manufacturing/lays/${lay.body.id as string}/cut`, {
      rolls: [{ rollId: ids.roll, plies: 10, endBit: "0", remnant: "2" }] });
    expect(cut.status, JSON.stringify(cut.body)).toBe(200);
    expect((cut.body.bundles as Json[]).map((b) => [b.code, b.quantity])).toEqual([
      [`${ids.moNumber}-L1-001`, 20],
      [`${ids.moNumber}-L1-002`, 10],
    ]);
    ids.b1 = `${ids.moNumber}-L1-001`;
    ids.b2 = `${ids.moNumber}-L1-002`;
  });

  it("sends a bundle only where it can go next", async () => {
    const view = await bundle(ids.b1!);
    expect(view.bundle).toMatchObject({ pieces: 20, status: "cut" });
    expect((view.steps as Json[]).filter((s) => s.next).map((s) => s.stepKey)).toEqual(["cut"]);
    ids.cut = stepId(view, "cut");
    ids.print = stepId(view, "print");
    ids.embroider = stepId(view, "embroider");
    ids.sew = stepId(view, "sew");
    ids.b1Id = (view.bundle as Json).id as string;
    const early = await record("production_operator", ids.b1Id, ids.sew, { good: 20 });
    expect(early.status).toBe(409);
    expect(String(early.body.type)).toContain("mfg-bundle-not-there-yet");
    const taken = await call("production_operator", "POST", `/v1/manufacturing/bundles/${ids.b1Id}/receive`, { jobId: ids.cut, idempotencyKey: key() });
    expect(taken.status, JSON.stringify(taken.body)).toBe(200);
    expect((taken.body.bundle as Json).holderJobId).toBe(ids.cut);
  });

  it("splits rework off into a child bundle that waits for a decision", async () => {
    const short = await record("production_operator", ids.b1Id!, ids.cut!, { good: 18, rework: 1 });
    expect(short.status).toBe(422);
    const k = key();
    const done = await record("production_operator", ids.b1Id!, ids.cut!, { good: 18, rework: 2 }, k);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.bundle).toMatchObject({ pieces: 18, status: "in_progress" });
    expect((done.body.steps as Json[]).filter((s) => s.next).map((s) => s.stepKey).sort()).toEqual(["embroider", "print"]);
    expect(done.body.children).toEqual([{ code: `${ids.b1}-R1`, pieces: 2, status: "rework" }]);
    // The same request again changes nothing; a second record at the step is refused.
    expect((await record("production_operator", ids.b1Id!, ids.cut!, { good: 18, rework: 2 }, k)).status).toBe(200);
    const again = await record("production_operator", ids.b1Id!, ids.cut!, { good: 18, rework: 2 });
    expect(String(again.body.type)).toContain("mfg-bundle-already-recorded");

    // The job as a whole can't settle pieces that belong to the child bundle.
    const whole = await call("production_supervisor", "POST", `/v1/manufacturing/jobs/${ids.cut}/settle`, { from: "rework", toGood: 2, toScrap: 0 });
    expect(whole.status).toBe(409);
    expect(String(whole.body.type)).toContain("mfg-settlement-bundled");

    const child = await bundle(`${ids.b1}-R1`);
    expect(child.bundle).toMatchObject({ status: "rework", parentCode: ids.b1, originJobId: ids.cut });
    const settled = await call("production_supervisor", "POST", `/v1/manufacturing/bundles/${(child.bundle as Json).id as string}/settle`, { toGood: 2, toScrap: 0, reason: "re-cut" });
    expect(settled.status, JSON.stringify(settled.body)).toBe(200);
    expect(settled.body.bundle).toMatchObject({ pieces: 2, status: "in_progress" });
    expect((settled.body.steps as Json[]).filter((s) => s.next).map((s) => s.stepKey).sort()).toEqual(["embroider", "print"]);
    ids.r1Id = (child.bundle as Json).id as string;
  });

  it("stops all work while the order is on hold", async () => {
    const view2 = await bundle(ids.b2!);
    ids.b2Id = (view2.bundle as Json).id as string;
    expect((await call("production_operator", "POST", `/v1/manufacturing/orders/${ids.mo}/hold`, { reason: "x" })).status).toBe(403);
    const held = await call("production_manager", "POST", `/v1/manufacturing/orders/${ids.mo}/hold`, { reason: "Buyer changed the print" });
    expect(held.body).toMatchObject({ status: "on_hold", holdReason: "Buyer changed the print" });
    const refused = await record("production_operator", ids.b2Id, ids.cut!, { good: 10 });
    expect(String(refused.body.type)).toContain("mfg-order-on-hold");
    const resumed = await call("production_manager", "POST", `/v1/manufacturing/orders/${ids.mo}/resume`);
    expect(resumed.body).toMatchObject({ status: "in_progress", holdReason: null });
    expect((await record("production_operator", ids.b2Id, ids.cut!, { good: 10 })).status).toBe(200);
  });

  it("takes every bundle through the steps and completes the order", async () => {
    expect((await call("production_manager", "POST", `/v1/manufacturing/jobs/${ids.embroider}/skip`)).status).toBe(200);
    for (const [id, n] of [[ids.b1Id, 18], [ids.r1Id, 2], [ids.b2Id, 10]] as const) {
      for (const step of [ids.print, ids.sew]) {
        const r = await record("production_operator", id!, step!, { good: n });
        expect(r.status, JSON.stringify(r.body)).toBe(200);
      }
    }
    expect((await bundle(ids.b1!)).bundle).toMatchObject({ status: "done", pieces: 18 });
    expect((await bundle(`${ids.b1}-R1`)).bundle).toMatchObject({ status: "done", pieces: 2 });

    const board = await call("production_operator", "GET", `/v1/manufacturing/orders/${ids.mo}/wip`);
    const sew = (board.body.steps as Json[]).find((s) => s.stepKey === "sew")!;
    expect(sew).toMatchObject({ doneBundles: 3, donePieces: 30, waiting: [], here: [], parked: [] });

    const mo = (await call("production_manager", "GET", `/v1/manufacturing/orders/${ids.mo}`)).body;
    const job = (k: string) => (mo.jobs as Json[]).find((j) => j.stepKey === k)!;
    expect(job("cut")).toMatchObject({ goodQty: 30, reworkQty: 0, status: "completed" });
    expect(job("sew")).toMatchObject({ goodQty: 30, status: "completed" });
    const line = (v: string | undefined) => (mo.lines as Json[]).find((l) => l.variantId === v)!.id as string;
    const done = await call("production_manager", "POST", `/v1/manufacturing/orders/${ids.mo}/complete`, {
      finished: { [line(ids.M)]: 20, [line(ids.L)]: 10 } });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
  });
});
