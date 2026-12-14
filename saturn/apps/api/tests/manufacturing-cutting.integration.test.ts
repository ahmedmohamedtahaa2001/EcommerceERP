import { randomUUID } from "node:crypto";

import Redis from "ioredis";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { argon2Hasher } from "../src/contexts/platform/auth/passwords";
import { OperixPool } from "../src/infrastructure/supabase/pool";
import { buildFullApp } from "../src/wiring";

/**
 * Manufacturing Phase 2b end to end: a marker (2 M + 1 L per ply, 3.2 m),
 * a lay of 20 plies spread over two rolls issued to the order, end bits and
 * remnants (back to the store as child rolls), and bundles of one shade.
 */
const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";
const ORG = "00000000-0000-4000-8000-00000000f003";
const PASSWORD = "correct-horse-battery";

type Json = Record<string, unknown>;

describe.skipIf(!runDbTests)("manufacturing: markers, lays, remnants and bundles", () => {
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
    const email = `${role}-${uid}@mfgcut.test`;
    await client.query("insert into users (id, email, full_name, password_hash) values ($1, $2, $3, $4)", [
      uid, email, role, await argon2Hasher.hash(PASSWORD),
    ]);
    await client.query("insert into memberships (organization_id, user_id, role) values ($1, $2, $3)", [ORG, uid, role]);
    const login = await app.inject({ method: "POST", url: "/v1/auth/login", payload: { email, password: PASSWORD } });
    tokens[role] = login.json<{ token: string }>().token;
    ids[role] = uid;
  };
  const materialProduct = async (variantId: string | undefined) =>
    (await client.query<{ product_id: string }>("select product_id from variants where id = $1", [variantId])).rows[0]!.product_id;
  const balance = async (variantId: string | undefined, locationId: string | undefined, bucket = "on_hand") => {
    const r = await client.query<{ quantity: number }>(
      "select quantity from stock_balances where variant_id = $1 and location_id = $2 and bucket = $3",
      [variantId, locationId, bucket],
    );
    return r.rows[0]?.quantity ?? 0;
  };
  const key = () => `req-${randomUUID()}`;
  beforeAll(async () => {
    await client.connect();
    await client.query("delete from organizations where id = $1", [ORG]);
    await client.query("insert into organizations (id, slug, name) values ($1, $2, 'Cutting Room Test')", [ORG, `mfgcut-${tag}`]);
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
    const other = await call("owner", "POST", "/v1/products", { nameAr: "تيشيرت", nameEn: "Tee" });
    const ov = await call("owner", "POST", "/v1/variants", { productId: other.body.id, sku: `TE-${tag}`, attributes: {} });
    ids.otherVariant = ov.body.id as string;
  }, 90_000);

  afterAll(async () => {
    await app?.close();
    await client.query("delete from organizations where id = $1", [ORG]);
    await client.query("delete from users where email like '%@mfgcut.test'");
    await client.end();
    await pool.end();
    redis?.disconnect();
  });

  it("sets up fabric, an order and its fabric on two rolls", async () => {
    const fabric = await call("production_manager", "POST", "/v1/manufacturing/materials", {
      code: "FLEECE", name: "Fleece", category: "fabric", unit: "m" });
    ids.fabric = fabric.body.id as string;
    ids.fabricVariant = fabric.body.variantId as string;
    for (const [code, qty, lot] of [["A", "40", "DL-1"], ["B", "30", "DL-2"]] as const) {
      const r = await call("warehouse", "POST", `/v1/manufacturing/materials/${ids.fabric}/receipts`, {
        locationId: ids.store, quantity: qty, roll: { rollCode: `R-${tag}-${code}`, dyeLot: lot, shade: code }, idempotencyKey: key() });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      ids[`roll${code}`] = (r.body.roll as Json).id as string;
    }
    const bom = await call("production_manager", "POST", "/v1/manufacturing/boms", { productId: ids.product });
    await call("production_manager", "PUT", `/v1/manufacturing/boms/${bom.body.id as string}`, { lines: [{ materialId: ids.fabric, quantityPerPiece: "1.1" }] });
    await call("production_manager", "POST", `/v1/manufacturing/boms/${bom.body.id as string}/activate`);
    const op = await call("production_manager", "POST", "/v1/manufacturing/operations", { code: "CUT", name: "Cut", department: "cutting" });
    const routing = await call("production_manager", "POST", "/v1/manufacturing/routings", { productId: ids.product });
    await call("production_manager", "PUT", `/v1/manufacturing/routings/${routing.body.id as string}`, {
      steps: [{ key: "cut", name: "Cut", operationId: op.body.id }], links: [] });
    await call("production_manager", "POST", `/v1/manufacturing/routings/${routing.body.id as string}/activate`);
    const mo = await call("production_manager", "POST", "/v1/manufacturing/orders", {
      productId: ids.product, lines: [{ variantId: ids.M, plannedQty: 40 }, { variantId: ids.L, plannedQty: 20 }] });
    ids.mo = mo.body.id as string;
    ids.moNumber = mo.body.number as string;
    await call("production_manager", "POST", `/v1/manufacturing/orders/${ids.mo}/release`);
    for (const [roll, qty] of [[ids.rollA, "40"], [ids.rollB, "30"]] as const) {
      const issued = await call("warehouse", "POST", `/v1/manufacturing/orders/${ids.mo}/material-issues`, {
        materialId: ids.fabric, locationId: ids.store, kind: "issue", quantity: qty, rollId: roll, idempotencyKey: key() });
      expect(issued.status, JSON.stringify(issued.body)).toBe(201);
    }
    const held = await call("production_operator", "GET", `/v1/manufacturing/orders/${ids.mo}/held-rolls`);
    expect((held.body.rolls as Json[]).map((r) => r.held).sort()).toEqual([30, 40]);
  });

  it("keeps markers to one product's variants", async () => {
    const wrong = await call("production_manager", "POST", "/v1/manufacturing/markers", {
      code: "MK-X", name: "Wrong", productId: ids.product, materialId: ids.fabric, plyLength: "3.2",
      ratios: [{ variantId: ids.otherVariant, pieces: 1 }] });
    expect(wrong.status).toBe(422);
    // A material is never a product to cut, and isn't offered in the product search.
    const onMaterial = await call("production_manager", "POST", "/v1/manufacturing/markers", {
      code: "MK-M", name: "Material", productId: await materialProduct(ids.fabricVariant), materialId: ids.fabric, plyLength: "1", ratios: [{ variantId: ids.fabricVariant, pieces: 1 }] });
    expect(onMaterial.status).toBe(422);
    const search = await call("production_manager", "GET", "/v1/manufacturing/products?search=Fleece");
    expect(search.body.products).toEqual([]);
    const marker = await call("production_manager", "POST", "/v1/manufacturing/markers", {
      code: "MK-1", name: "Hoodie M×2 L×1", productId: ids.product, materialId: ids.fabric, plyLength: "3.2", widthCm: 180,
      ratios: [{ variantId: ids.M, pieces: 2 }, { variantId: ids.L, pieces: 1 }] });
    expect(marker.status, JSON.stringify(marker.body)).toBe(201);
    expect(marker.body).toMatchObject({ plyLength: 3.2, piecesPerPly: 3 });
    ids.marker = marker.body.id as string;
    expect((await call("production_operator", "POST", "/v1/manufacturing/markers", {
      code: "MK-2", name: "x", productId: ids.product, materialId: ids.fabric, plyLength: "1", ratios: [{ variantId: ids.M, pieces: 1 }] })).status).toBe(403);
  });

  it("plans a lay and cuts it over two rolls, with remnants and bundles", async () => {
    const lay = await call("production_manager", "POST", `/v1/manufacturing/orders/${ids.mo}/lays`, { markerId: ids.marker, plannedPlies: 20 });
    expect(lay.status, JSON.stringify(lay.body)).toBe(201);
    expect(lay.body).toMatchObject({ number: `${ids.moNumber}-L1`, status: "planned", plannedFabric: 64 });
    ids.lay = lay.body.id as string;

    const cut = (who: string, rolls: Json[]) => call(who, "POST", `/v1/manufacturing/lays/${ids.lay}/cut`, { rolls });
    // More than the order holds of roll A (15 × 3.2 = 48 m > 40 m).
    const over = await cut("production_supervisor", [{ rollId: ids.rollA, plies: 15 }]);
    expect(over.status).toBe(409);
    expect(String(over.body.type)).toContain("mfg-roll-overused");
    // An operator can cut, but can't send a remnant back to the store.
    const operator = await cut("production_operator", [{ rollId: ids.rollA, plies: 12, endBit: "0.6", remnant: "1" }]);
    expect(operator.status).toBe(403);
    expect(String(operator.body.type)).toContain("mfg-remnant-needs-store");

    const ok = await cut("production_supervisor", [
      { rollId: ids.rollA, plies: 12, endBit: "0.6", remnant: "1" },   // 38.4 + 0.6 + 1 = 40
      { rollId: ids.rollB, plies: 8, endBit: "0.4", remnant: "4" },    // 25.6 + 0.4 + 4 = 30
    ]);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.lay).toMatchObject({ status: "cut", cutPlies: 20, pieces: 60, usedFabric: 65, endBits: 1 });
    const bundles = ok.body.bundles as Json[];
    // Roll A: M 24 → 20 + 4, L 12; roll B: M 16, L 8. One shade per bundle.
    expect(bundles.map((b) => [b.code, b.quantity, b.shade])).toEqual([
      [`${ids.moNumber}-L1-001`, 20, "A"],
      [`${ids.moNumber}-L1-002`, 4, "A"],
      [`${ids.moNumber}-L1-003`, 12, "A"],
      [`${ids.moNumber}-L1-004`, 16, "B"],
      [`${ids.moNumber}-L1-005`, 8, "B"],
    ]);
    const rolls = (ok.body.lay as Json).rolls as Json[];
    expect(rolls.map((r) => r.remnantRollCode)).toEqual([`R-${tag}-A-R1`, `R-${tag}-B-R1`]);

    // The remnants are back in the store: 70 m received, 70 issued, 5 back.
    expect(await balance(ids.fabricVariant, ids.store)).toBe(500);
    const open = await call("warehouse", "GET", `/v1/manufacturing/rolls?materialId=${ids.fabric}&status=open`);
    expect((open.body.rolls as Json[]).map((r) => [r.rollCode, r.balance, r.dyeLot]).sort()).toEqual([
      [`R-${tag}-A-R1`, 1, "DL-1"],
      [`R-${tag}-B-R1`, 4, "DL-2"],
    ]);
    // Nothing of those rolls is left with the order.
    expect((await call("production_operator", "GET", `/v1/manufacturing/orders/${ids.mo}/held-rolls`)).body.rolls).toEqual([]);
    const mo = await call("production_manager", "GET", `/v1/manufacturing/orders/${ids.mo}`);
    expect((mo.body.materials as Json[])[0]).toMatchObject({ issued: 70, returned: 5 });

    // A lay is cut once.
    expect((await cut("production_supervisor", [{ rollId: ids.rollA, plies: 1 }])).status).toBe(409);
  });

  it("numbers further lays and cancels a planned one", async () => {
    const second = await call("production_manager", "POST", `/v1/manufacturing/orders/${ids.mo}/lays`, { markerId: ids.marker, plannedPlies: 5 });
    expect(second.body.number).toBe(`${ids.moNumber}-L2`);
    const cancelled = await call("production_manager", "POST", `/v1/manufacturing/lays/${second.body.id as string}/cancel`);
    expect(cancelled.body.status).toBe("cancelled");
    expect((await call("production_manager", "POST", `/v1/manufacturing/lays/${second.body.id as string}/cancel`)).status).toBe(409);
    const list = await call("production_operator", "GET", `/v1/manufacturing/lays?moId=${ids.mo}`);
    expect((list.body.lays as Json[]).map((l) => l.status).sort()).toEqual(["cancelled", "cut"]);
    const all = await call("production_operator", "GET", `/v1/manufacturing/orders/${ids.mo}/bundles`);
    expect((all.body.bundles as Json[]).reduce((s, b) => s + (b.quantity as number), 0)).toBe(60);
  });
});
