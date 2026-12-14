import { randomUUID } from "node:crypto";

import Redis from "ioredis";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { argon2Hasher } from "../src/contexts/platform/auth/passwords";
import { OperixPool } from "../src/infrastructure/supabase/pool";
import { buildFullApp } from "../src/wiring";

/**
 * Manufacturing Phase 1 end to end, through the HTTP API and row-level
 * security, as three people: a production manager plans and releases, an
 * operator records work on the floor, the owner sets up the products.
 *
 * The blueprint's scenario: 1,000 oversized hoodies (500 black M, 300 black L,
 * 200 grey M), cut, then printed and embroidered in parallel, then sewn
 * (only what both finished), finished and packed.
 */
const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";
const ORG = "00000000-0000-4000-8000-00000000f001";
const PASSWORD = "correct-horse-battery";

type Json = Record<string, unknown>;

describe.skipIf(!runDbTests)("manufacturing: plan, release, run and complete", () => {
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
    const email = `${role}-${uid}@mfg.test`;
    await client.query("insert into users (id, email, full_name, password_hash) values ($1, $2, $3, $4)", [
      uid, email, role, await argon2Hasher.hash(PASSWORD),
    ]);
    await client.query("insert into memberships (organization_id, user_id, role) values ($1, $2, $3)", [ORG, uid, role]);
    const login = await app.inject({ method: "POST", url: "/v1/auth/login", payload: { email, password: PASSWORD } });
    tokens[role] = login.json<{ token: string }>().token;
    ids[role] = uid;
  };
  const job = (mo: Json, key: string) => (mo.jobs as Json[]).find((j) => j.stepKey === key)!;

  beforeAll(async () => {
    await client.connect();
    await client.query("delete from organizations where id = $1", [ORG]);
    await client.query("insert into organizations (id, slug, name) values ($1, $2, 'Hoodie Factory')", [ORG, `mfg-${tag}`]);
    redis = new Redis(process.env.REDIS_URL ?? "redis://localhost:6379", { maxRetriesPerRequest: 1 });
    app = buildFullApp(pool, redis, { logger: false });
    await app.ready();
    await person("owner");
    await person("production_manager");
    await person("production_operator");
    await person("sales_agent");

    const product = await call("owner", "POST", "/v1/products", { nameAr: "هودي", nameEn: "Oversized Hoodie" });
    ids.product = (product.body.id as string) ?? "";
    for (const [key, color, size] of [["bm", "Black", "M"], ["bl", "Black", "L"], ["gm", "Grey", "M"]] as const) {
      const v = await call("owner", "POST", "/v1/variants", {
        productId: ids.product, sku: `HD-${tag}-${key}`, attributes: { Color: color, Size: size },
      });
      ids[key] = v.body.id as string;
    }
    // A sales order for 120 black M (make to order).
    const customer = await client.query<{ id: string }>(
      "insert into customers (organization_id, phone) values ($1, '+201000000001') returning id", [ORG]);
    const order = await client.query<{ id: string }>(
      "insert into orders (organization_id, order_number, customer_id) values ($1, $2, $3) returning id",
      [ORG, `OP-${tag}`, customer.rows[0]!.id]);
    ids.order = order.rows[0]!.id;
    await client.query(
      `insert into order_lines (organization_id, order_id, variant_id, sku, quantity, unit_price_minor, currency)
       values ($1, $2, $3, $4, 120, 90000, 'EGP')`, [ORG, ids.order, ids.bm, `HD-${tag}-bm`]);
  }, 90_000);

  afterAll(async () => {
    await app?.close();
    await client.query("delete from organizations where id = $1", [ORG]);
    await client.query("delete from users where email like '%@mfg.test'");
    await client.end();
    await pool.end();
    redis?.disconnect();
  });

  it("keeps people without manufacturing permissions out", async () => {
    expect((await call("sales_agent", "GET", "/v1/manufacturing/orders")).status).toBe(403);
    expect((await call("production_operator", "POST", "/v1/manufacturing/work-centers", {
      code: "X", name: "X", department: "cutting" })).status).toBe(403);
  });

  it("sets up work centers, operations and materials", async () => {
    for (const [code, department] of [["WC-CUT", "cutting"], ["WC-SEW", "sewing"]] as const) {
      const wc = await call("production_manager", "POST", "/v1/manufacturing/work-centers", { code, name: code, department, capacityMinutesPerDay: 480 });
      expect(wc.status, JSON.stringify(wc.body)).toBe(201);
      ids[code] = wc.body.id as string;
    }
    const dup = await call("production_manager", "POST", "/v1/manufacturing/work-centers", { code: "WC-CUT", name: "again", department: "cutting" });
    expect(dup.status).toBe(409);
    for (const [code, department, wc] of [
      ["OP-CUT", "cutting", ids["WC-CUT"]], ["OP-PRINT", "printing", null], ["OP-EMB", "embroidery", null],
      ["OP-SEW", "sewing", ids["WC-SEW"]], ["OP-FIN", "finishing", null], ["OP-PACK", "packing", null],
    ] as const) {
      const op = await call("production_manager", "POST", "/v1/manufacturing/operations", {
        code, name: code, department, defaultWorkCenterId: wc, standardMinutes: 2.5,
        executionType: department === "embroidery" ? "outsourced" : "in_house",
      });
      expect(op.status, JSON.stringify(op.body)).toBe(201);
      ids[code] = op.body.id as string;
    }
    for (const [code, category, unit, cost] of [["FAB-BLK", "fabric", "m", 9000], ["FAB-GRY", "fabric", "m", 8500], ["LBL", "label", "piece", 150]] as const) {
      const m = await call("production_manager", "POST", "/v1/manufacturing/materials", { code, name: code, category, unit, standardCostMinor: cost });
      expect(m.status).toBe(201);
      ids[code] = m.body.id as string;
    }
  });

  it("versions the BOM: only drafts change, activation archives the old one", async () => {
    const v1 = await call("production_manager", "POST", "/v1/manufacturing/boms", { productId: ids.product });
    expect(v1.status).toBe(201);
    ids.bom1 = v1.body.id as string;
    const saved = await call("production_manager", "PUT", `/v1/manufacturing/boms/${ids.bom1}`, {
      lines: [
        { materialId: ids["FAB-BLK"], quantityPerPiece: "1.2", wastePercent: "5", variantId: ids.bm },
        { materialId: ids["FAB-BLK"], quantityPerPiece: "1.3", wastePercent: "5", variantId: ids.bl },
        { materialId: ids["FAB-GRY"], quantityPerPiece: "1.2", wastePercent: "5", variantId: ids.gm },
        { materialId: ids.LBL, quantityPerPiece: 1 },
      ],
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    // The operator can't approve; the production manager can.
    expect((await call("production_operator", "POST", `/v1/manufacturing/boms/${ids.bom1}/activate`)).status).toBe(403);
    expect((await call("production_manager", "POST", `/v1/manufacturing/boms/${ids.bom1}/activate`)).body.status).toBe("active");
    const locked = await call("production_manager", "PUT", `/v1/manufacturing/boms/${ids.bom1}`, { lines: [] });
    expect(locked.status).toBe(409);
  });

  it("refuses a routing with a cycle and activates a parallel one", async () => {
    const r = await call("production_manager", "POST", "/v1/manufacturing/routings", { productId: ids.product });
    ids.routing = r.body.id as string;
    const steps = [
      { key: "cut", name: "Cut", operationId: ids["OP-CUT"] },
      { key: "print", name: "Print", operationId: ids["OP-PRINT"] },
      { key: "embroider", name: "Embroider", operationId: ids["OP-EMB"] },
      { key: "sew", name: "Sew", operationId: ids["OP-SEW"] },
      { key: "finish", name: "Finish", operationId: ids["OP-FIN"], optional: false },
      { key: "pack", name: "Pack", operationId: ids["OP-PACK"] },
    ];
    const cyclic = await call("production_manager", "PUT", `/v1/manufacturing/routings/${ids.routing}`, {
      steps, links: [{ from: "cut", to: "sew" }, { from: "sew", to: "cut" }],
    });
    expect(cyclic.status).toBe(422);
    expect((cyclic.body.params as Json).problem).toBe("cycle");
    const ok = await call("production_manager", "PUT", `/v1/manufacturing/routings/${ids.routing}`, {
      steps,
      links: [
        { from: "cut", to: "print" }, { from: "cut", to: "embroider" },
        { from: "print", to: "sew" }, { from: "embroider", to: "sew" },
        { from: "sew", to: "finish" }, { from: "finish", to: "pack" },
      ],
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const embroider = (ok.body.steps as Json[]).find((s) => s.key === "embroider")!;
    expect(embroider.executionType).toBe("outsourced"); // from the operation template
    expect((await call("production_manager", "POST", `/v1/manufacturing/routings/${ids.routing}/activate`)).body.status).toBe("active");
  });

  it("creates make-to-order and make-to-stock demand", async () => {
    const missing = await call("production_manager", "POST", "/v1/manufacturing/demands/from-order", { orderNumber: "#no-such-order" });
    expect(missing.status).toBe(404);
    // The order number as people type it, here with a "#" the stored number doesn't have.
    const mto = await call("production_manager", "POST", "/v1/manufacturing/demands/from-order", { orderNumber: `#OP-${tag}` });
    expect(mto.status, JSON.stringify(mto.body)).toBe(201);
    expect((mto.body.demands as Json[])[0]).toMatchObject({ source: "sales_order", quantity: 120, orderId: ids.order });
    const again = await call("production_manager", "POST", "/v1/manufacturing/demands/from-order", { orderId: ids.order });
    expect(again.status).toBe(409);
    const mts = await call("production_manager", "POST", "/v1/manufacturing/demands", {
      variantId: ids.bm, quantity: 380, dueDate: "2027-01-31" });
    expect(mts.status).toBe(201);
    const board = await call("production_manager", "GET", "/v1/manufacturing/planning");
    const bm = (board.body.rows as Json[]).find((r) => r.variantId === ids.bm)!;
    expect(bm).toMatchObject({ openDemand: 500, allocated: 0, toMake: 500, ready: true });
  });

  it("creates an MO, allocates demand and releases it with frozen copies", async () => {
    const mo = await call("production_manager", "POST", "/v1/manufacturing/orders", {
      productId: ids.product, priority: "high",
      lines: [
        { variantId: ids.bm, plannedQty: 500 },
        { variantId: ids.bl, plannedQty: 300 },
        { variantId: ids.gm, plannedQty: 200 },
      ],
    });
    expect(mo.status, JSON.stringify(mo.body)).toBe(201);
    ids.mo = mo.body.id as string;
    expect(mo.body.number).toMatch(/^MO-\d{4}-0001$/);
    const bmLine = (mo.body.lines as Json[]).find((l) => l.variantId === ids.bm)!;
    expect((bmLine.allocations as Json[]).reduce((s, a) => s + (a.quantity as number), 0)).toBe(500);

    const released = await call("production_manager", "POST", `/v1/manufacturing/orders/${ids.mo}/release`);
    expect(released.status, JSON.stringify(released.body)).toBe(200);
    expect(released.body).toMatchObject({ status: "released", bomVersion: 1, routingVersion: 1 });
    expect(job(released.body, "cut")).toMatchObject({ status: "ready", receivedQty: 1000 });
    expect(job(released.body, "sew")).toMatchObject({ status: "waiting", receivedQty: 0 });
    const fabric = (released.body.materials as Json[]).find((m) => m.code === "FAB-BLK")!;
    expect(fabric.quantity).toBe(1039.5); // 500 × 1.2 × 1.05 + 300 × 1.3 × 1.05

    // A new BOM version doesn't touch the released MO.
    const v2 = await call("production_manager", "POST", "/v1/manufacturing/boms", { productId: ids.product, copyFromId: ids.bom1 });
    // One open draft per product: a double click doesn't make a second one.
    const again = await call("production_manager", "POST", "/v1/manufacturing/boms", { productId: ids.product, copyFromId: ids.bom1 });
    expect(again.status).toBe(409);
    expect(String(again.body.type)).toContain("mfg-draft-exists");
    await call("production_manager", "PUT", `/v1/manufacturing/boms/${v2.body.id as string}`, {
      lines: [{ materialId: ids.LBL, quantityPerPiece: 2 }] });
    await call("production_manager", "POST", `/v1/manufacturing/boms/${v2.body.id as string}/activate`);
    const after = await call("production_manager", "GET", `/v1/manufacturing/orders/${ids.mo}`);
    expect(after.body.bomVersion).toBe(1);
    expect((after.body.materials as Json[]).find((m) => m.code === "FAB-BLK")!.quantity).toBe(1039.5);
  });

  it("runs the floor: merge gate, quantity law, idempotency and concurrency", async () => {
    let mo = (await call("production_operator", "GET", `/v1/manufacturing/orders/${ids.mo}`)).body;
    // Operators record work but can't release or complete.
    expect((await call("production_operator", "POST", `/v1/manufacturing/orders/${ids.mo}/cancel`)).status).toBe(403);

    const cut = job(mo, "cut").id as string;
    const started = await call("production_operator", "POST", `/v1/manufacturing/jobs/${cut}/runs/start`, { workstation: "Table 1" });
    expect(started.status, JSON.stringify(started.body)).toBe(201);
    expect(started.body.operatorName).toBe("production_operator");
    const finished = await call("production_operator", "POST", `/v1/manufacturing/runs/${started.body.id as string}/finish`, { good: 1000 });
    expect(finished.body.status).toBe("closed");

    mo = (await call("production_operator", "GET", `/v1/manufacturing/orders/${ids.mo}`)).body;
    expect(mo.status).toBe("in_progress");
    expect(job(mo, "cut").status).toBe("completed");
    expect(job(mo, "print").status).toBe("ready");

    const print = job(mo, "print").id as string;
    const emb = job(mo, "embroider").id as string;
    expect((await call("production_operator", "POST", `/v1/manufacturing/jobs/${print}/runs`, { good: 950, scrap: 50 })).status).toBe(201);
    const key = `emb-${tag}-0001`;
    const first = await call("production_operator", "POST", `/v1/manufacturing/jobs/${emb}/runs`, { good: 1000, idempotencyKey: key });
    const repeat = await call("production_operator", "POST", `/v1/manufacturing/jobs/${emb}/runs`, { good: 1000, idempotencyKey: key });
    expect(repeat.body.id).toBe(first.body.id);

    mo = (await call("production_operator", "GET", `/v1/manufacturing/orders/${ids.mo}`)).body;
    // Sewing receives only what both printing and embroidery finished.
    expect(job(mo, "sew")).toMatchObject({ receivedQty: 950, status: "ready" });

    const sew = job(mo, "sew").id as string;
    const over = await call("production_operator", "POST", `/v1/manufacturing/jobs/${sew}/runs`, { good: 951 });
    expect(over.status).toBe(409);
    expect((over.body.params as Json).available).toBe("950");

    // Two people book 600 each at the same moment: only one fits.
    const both = await Promise.all([
      call("production_operator", "POST", `/v1/manufacturing/jobs/${sew}/runs`, { good: 600 }),
      call("production_manager", "POST", `/v1/manufacturing/jobs/${sew}/runs`, { good: 600 }),
    ]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);

    expect((await call("production_operator", "POST", `/v1/manufacturing/jobs/${sew}/runs`, { good: 340, rework: 10 })).status).toBe(201);
    mo = (await call("production_operator", "GET", `/v1/manufacturing/orders/${ids.mo}`)).body;
    expect(job(mo, "sew")).toMatchObject({ status: "paused", reworkQty: 10, availableQty: 0 });

    const early = await call("production_manager", "POST", `/v1/manufacturing/orders/${ids.mo}/complete`, { finished: {} });
    expect(early.status).toBe(409);
    expect(early.body.type).toContain("mfg-jobs-open");

    const settle = await call("production_operator", "POST", `/v1/manufacturing/jobs/${sew}/settle`, { from: "rework", toGood: 8, toScrap: 3 });
    expect(settle.status).toBe(409);
    expect((await call("production_operator", "POST", `/v1/manufacturing/jobs/${sew}/settle`, { from: "rework", toGood: 8, toScrap: 2 })).body)
      .toMatchObject({ status: "completed", goodQty: 948, reworkQty: 0 });

    mo = (await call("production_operator", "GET", `/v1/manufacturing/orders/${ids.mo}`)).body;
    for (const step of ["finish", "pack"]) {
      const r = await call("production_operator", "POST", `/v1/manufacturing/jobs/${job(mo, step).id as string}/runs`, { good: 948 });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
    }
    const floor = await call("production_operator", "GET", "/v1/manufacturing/jobs?department=packing");
    expect((floor.body.jobs as Json[]).some((j) => j.moId === ids.mo)).toBe(false);
  });

  it("completes the MO only when the lines add up, and fulfils demand", async () => {
    const mo = (await call("production_manager", "GET", `/v1/manufacturing/orders/${ids.mo}`)).body;
    expect(mo.output).toBe(948);
    const line = (v: string | undefined) => (mo.lines as Json[]).find((l) => l.variantId === v)!.id as string;
    const wrong = await call("production_manager", "POST", `/v1/manufacturing/orders/${ids.mo}/complete`, {
      finished: { [line(ids.bm)]: 500, [line(ids.bl)]: 300, [line(ids.gm)]: 200 } });
    expect(wrong.status).toBe(409);
    expect((wrong.body.params as Json).output).toBe("948");
    const done = await call("production_manager", "POST", `/v1/manufacturing/orders/${ids.mo}/complete`, {
      finished: { [line(ids.bm)]: 500, [line(ids.bl)]: 270, [line(ids.gm)]: 178 } });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body).toMatchObject({ status: "completed", finishedQty: 948 });

    const demands = await call("production_manager", "GET", `/v1/manufacturing/demands?variantId=${ids.bm}`);
    expect((demands.body.demands as Json[]).every((d) => d.status === "fulfilled")).toBe(true);
    expect((await call("production_manager", "POST", `/v1/manufacturing/orders/${ids.mo}/cancel`)).status).toBe(409);

    const overview = await call("production_manager", "GET", "/v1/manufacturing/overview");
    expect(overview.body).toMatchObject({ activeOrders: 0, finishedToday: 948 });
  });

  it("frees the missing pieces when an order finishes short", async () => {
    const pm = "production_manager";
    const demand = await call(pm, "POST", "/v1/manufacturing/demands", { variantId: ids.gm, quantity: 10 });
    expect(demand.status).toBe(201);
    const created = await call(pm, "POST", "/v1/manufacturing/orders", {
      productId: ids.product, lines: [{ variantId: ids.gm, plannedQty: 10 }] });
    const moId = created.body.id as string;
    expect((await call(pm, "POST", `/v1/manufacturing/orders/${moId}/release`)).status).toBe(200);
    // Work every step with what reached it; cutting loses 2 pieces.
    for (let round = 0; round < 10; round++) {
      const open = ((await call(pm, "GET", `/v1/manufacturing/orders/${moId}`)).body.jobs as Json[])
        .filter((j) => (j.availableQty as number) > 0);
      if (open.length === 0) break;
      for (const j of open) {
        const scrap = j.stepKey === "cut" ? 2 : 0;
        const r = await call("production_operator", "POST", `/v1/manufacturing/jobs/${j.id as string}/runs`, {
          good: (j.availableQty as number) - scrap, scrap });
        expect(r.status, JSON.stringify(r.body)).toBe(201);
      }
    }
    const mo = (await call(pm, "GET", `/v1/manufacturing/orders/${moId}`)).body;
    expect(mo.output).toBe(8);
    const lineId = (mo.lines as Json[])[0]!.id as string;
    expect((await call(pm, "POST", `/v1/manufacturing/orders/${moId}/complete`, { finished: { [lineId]: 8 } })).status).toBe(200);

    // 8 delivered, 2 still needed: open, not "in production", and on the board.
    const after = (await call(pm, "GET", `/v1/manufacturing/demands?variantId=${ids.gm}`)).body.demands as Json[];
    expect(after.find((d) => d.id === demand.body.id)).toMatchObject({ status: "open", fulfilledQty: 8, allocatedQty: 0 });
    const row = ((await call(pm, "GET", "/v1/manufacturing/planning")).body.rows as Json[]).find((r) => r.variantId === ids.gm);
    expect(row).toMatchObject({ openDemand: 2, allocated: 0, toMake: 2 });
    expect((await call(pm, "GET", "/v1/manufacturing/overview")).body.openDemand).toBe(2);
    // A new order picks up the 2 missing pieces.
    const next = await call(pm, "POST", "/v1/manufacturing/orders", {
      productId: ids.product, lines: [{ variantId: ids.gm, plannedQty: 2 }] });
    expect((next.body.lines as Json[])[0]!.allocations).toEqual([expect.objectContaining({ quantity: 2 })]);
  });
});
