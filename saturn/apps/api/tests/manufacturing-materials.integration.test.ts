import { randomUUID } from "node:crypto";

import Redis from "ioredis";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { argon2Hasher } from "../src/contexts/platform/auth/passwords";
import { OperixPool } from "../src/infrastructure/supabase/pool";
import { buildFullApp } from "../src/wiring";

/**
 * Manufacturing Phase 2 end to end, through the HTTP API and row-level
 * security: materials are inventory items that never reach Shopify; fabric
 * arrives as rolls; a store keeper issues fabric and labels to a released
 * order and takes back what is left; every change is in the stock ledger.
 */
const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";
const ORG = "00000000-0000-4000-8000-00000000f002";
const PASSWORD = "correct-horse-battery";

type Json = Record<string, unknown>;

describe.skipIf(!runDbTests)("manufacturing: materials, rolls and issues", () => {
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
    const email = `${role}-${uid}@mfgmat.test`;
    await client.query("insert into users (id, email, full_name, password_hash) values ($1, $2, $3, $4)", [
      uid, email, role, await argon2Hasher.hash(PASSWORD),
    ]);
    await client.query("insert into memberships (organization_id, user_id, role) values ($1, $2, $3)", [ORG, uid, role]);
    const login = await app.inject({ method: "POST", url: "/v1/auth/login", payload: { email, password: PASSWORD } });
    tokens[role] = login.json<{ token: string }>().token;
    ids[role] = uid;
  };
  const balance = async (variantId: string | undefined, locationId: string | undefined, bucket = "on_hand") => {
    const r = await client.query<{ quantity: number }>(
      "select quantity from stock_balances where variant_id = $1 and location_id = $2 and bucket = $3",
      [variantId, locationId, bucket],
    );
    return r.rows[0]?.quantity ?? 0;
  };
  const key = () => `req-${randomUUID()}`;
  const material = async (code: string) =>
    ((await call("production_manager", "GET", `/v1/manufacturing/orders/${ids.mo}`)).body.materials as Json[]).find((m) => m.code === code)!;

  beforeAll(async () => {
    await client.connect();
    await client.query("delete from organizations where id = $1", [ORG]);
    await client.query("insert into organizations (id, slug, name) values ($1, $2, 'Fabric Store Test')", [ORG, `mfgmat-${tag}`]);
    redis = new Redis(process.env.REDIS_URL ?? "redis://localhost:6379", { maxRetriesPerRequest: 1 });
    app = buildFullApp(pool, redis, { logger: false });
    await app.ready();
    for (const role of ["owner", "production_manager", "warehouse", "production_operator"]) await person(role);

    const store = await client.query<{ id: string }>(
      "insert into locations (organization_id, type, name, code) values ($1, 'warehouse', 'Fabric store', 'FAB-STORE') returning id", [ORG]);
    ids.store = store.rows[0]!.id;
    const shopify = await client.query<{ id: string }>(
      "insert into locations (organization_id, type, name, code) values ($1, 'warehouse', 'Shop', 'SHOPIFY-1') returning id", [ORG]);
    ids.shopify = shopify.rows[0]!.id;
    // Both people who move stock work at the fabric store (location scope).
    for (const role of ["production_manager", "warehouse"]) {
      await client.query("insert into user_locations (organization_id, user_id, location_id) values ($1, $2, $3)", [ORG, ids[role], ids.store]);
      await client.query("insert into user_locations (organization_id, user_id, location_id) values ($1, $2, $3)", [ORG, ids[role], ids.shopify]);
    }

    const product = await call("owner", "POST", "/v1/products", { nameAr: "هودي", nameEn: "Hoodie" });
    ids.product = product.body.id as string;
    const v = await call("owner", "POST", "/v1/variants", { productId: ids.product, sku: `HD-${tag}`, attributes: {} });
    ids.variant = v.body.id as string;
  }, 90_000);

  afterAll(async () => {
    await app?.close();
    await client.query("delete from organizations where id = $1", [ORG]);
    await client.query("delete from users where email like '%@mfgmat.test'");
    await client.end();
    await pool.end();
    redis?.disconnect();
  });

  it("makes each material an inventory item the store never sees", async () => {
    const fabric = await call("production_manager", "POST", "/v1/manufacturing/materials", {
      code: "fleece-blk", name: "Black fleece", category: "fabric", unit: "m", standardCostMinor: 9000 });
    expect(fabric.status, JSON.stringify(fabric.body)).toBe(201);
    expect(fabric.body).toMatchObject({ sku: "MAT-FLEECE-BLK", tracksRolls: true, stockFactor: 100, onHand: 0 });
    ids.fabric = fabric.body.id as string;
    ids.fabricVariant = fabric.body.variantId as string;
    const label = await call("production_manager", "POST", "/v1/manufacturing/materials", {
      code: "LBL", name: "Neck label", category: "label", unit: "piece", standardCostMinor: 150 });
    expect(label.body).toMatchObject({ sku: "MAT-LBL", tracksRolls: false });
    ids.label = label.body.id as string;
    ids.labelVariant = label.body.variantId as string;

    // The catalog (store products) doesn't list materials.
    const catalog = await call("owner", "GET", "/v1/products?limit=100");
    const listed = JSON.stringify(catalog.body);
    expect(listed).toContain("Hoodie");
    expect(listed).not.toContain("Black fleece");

    // People can't give a store product a MAT- SKU.
    const taken = await call("owner", "POST", "/v1/variants", { productId: ids.product, sku: "MAT-SOMETHING", attributes: {} });
    expect(taken.status).toBe(422);

    // The database refuses linking a material to Shopify, and its stock at a Shopify location.
    const productId = (await client.query<{ product_id: string }>("select product_id from variants where id = $1", [ids.fabricVariant])).rows[0]!.product_id;
    await expect(client.query(
      "insert into shopify_product_links (organization_id, product_id, shopify_product_id) values ($1, $2, 'gid://shopify/Product/1')",
      [ORG, productId],
    )).rejects.toThrow(/never linked to Shopify/);
    await expect(client.query(
      "insert into stock_movements (organization_id, variant_id, location_id, bucket, delta, reason) values ($1, $2, $3, 'on_hand', 5, 'x')",
      [ORG, ids.fabricVariant, ids.shopify],
    )).rejects.toThrow(/Shopify location/);
    // ...and changing its kind.
    await expect(client.query("update products set kind = 'simple' where id = $1", [productId])).rejects.toThrow(/stays a material/);
  });

  it("receives fabric as rolls, once per request", async () => {
    const roll = { rollCode: `R-${tag}-1`, dyeLot: "DL-7", shade: "A", widthCm: 180, gsm: 320 };
    const noRoll = await call("warehouse", "POST", `/v1/manufacturing/materials/${ids.fabric}/receipts`, {
      locationId: ids.store, quantity: "50", idempotencyKey: key() });
    expect(noRoll.status).toBe(422);
    const toShop = await call("warehouse", "POST", `/v1/manufacturing/materials/${ids.fabric}/receipts`, {
      locationId: ids.shopify, quantity: "50", roll, idempotencyKey: key() });
    expect(toShop.status).toBe(422);
    expect((toShop.body.params as Json).field).toBe("locationId");

    const k = key();
    const first = await call("warehouse", "POST", `/v1/manufacturing/materials/${ids.fabric}/receipts`, {
      locationId: ids.store, quantity: "55.5", roll, idempotencyKey: k });
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    ids.roll1 = ((first.body.roll as Json).id as string);
    expect(first.body.roll).toMatchObject({ balance: 55.5, receivedQty: 55.5, dyeLot: "DL-7", status: "available" });
    const again = await call("warehouse", "POST", `/v1/manufacturing/materials/${ids.fabric}/receipts`, {
      locationId: ids.store, quantity: "55.5", roll, idempotencyKey: k });
    expect(again.status).toBe(200);
    expect(again.body.replayed).toBe(true);
    expect(await balance(ids.fabricVariant, ids.store)).toBe(5550); // centimetres, once

    const second = await call("warehouse", "POST", `/v1/manufacturing/materials/${ids.fabric}/receipts`, {
      locationId: ids.store, quantity: "40", roll: { ...roll, rollCode: `R-${tag}-2` }, idempotencyKey: key() });
    ids.roll2 = ((second.body.roll as Json).id as string);
    const dupCode = await call("warehouse", "POST", `/v1/manufacturing/materials/${ids.fabric}/receipts`, {
      locationId: ids.store, quantity: "1", roll, idempotencyKey: key() });
    expect(dupCode.status).toBe(409);

    const labels = await call("warehouse", "POST", `/v1/manufacturing/materials/${ids.label}/receipts`, {
      locationId: ids.store, quantity: 500, idempotencyKey: key() });
    expect(labels.status).toBe(201);

    const list = await call("production_manager", "GET", "/v1/manufacturing/materials");
    const fabric = (list.body.materials as Json[]).find((m) => m.id === ids.fabric)!;
    expect(fabric).toMatchObject({ onHand: 95.5, available: 95.5 });
    // The operator can't receive.
    expect((await call("production_operator", "POST", `/v1/manufacturing/materials/${ids.label}/receipts`, {
      locationId: ids.store, quantity: 1, idempotencyKey: key() })).status).toBe(403);
  });

  it("issues to a released order and takes back what is left", async () => {
    const bom = await call("production_manager", "POST", "/v1/manufacturing/boms", { productId: ids.product });
    await call("production_manager", "PUT", `/v1/manufacturing/boms/${bom.body.id as string}`, {
      lines: [{ materialId: ids.fabric, quantityPerPiece: "1.2" }, { materialId: ids.label, quantityPerPiece: 1 }] });
    await call("production_manager", "POST", `/v1/manufacturing/boms/${bom.body.id as string}/activate`);
    const op = await call("production_manager", "POST", "/v1/manufacturing/operations", { code: "OP-CUT", name: "Cut", department: "cutting" });
    const routing = await call("production_manager", "POST", "/v1/manufacturing/routings", { productId: ids.product });
    await call("production_manager", "PUT", `/v1/manufacturing/routings/${routing.body.id as string}`, {
      steps: [{ key: "cut", name: "Cut", operationId: op.body.id }], links: [] });
    await call("production_manager", "POST", `/v1/manufacturing/routings/${routing.body.id as string}/activate`);
    const mo = await call("production_manager", "POST", "/v1/manufacturing/orders", {
      productId: ids.product, lines: [{ variantId: ids.variant, plannedQty: 50 }] });
    ids.mo = mo.body.id as string;

    const body = (over: Json) => ({ materialId: ids.fabric, locationId: ids.store, kind: "issue", quantity: "30", rollId: ids.roll1, idempotencyKey: key(), ...over });
    // Not before release.
    expect((await call("warehouse", "POST", `/v1/manufacturing/orders/${ids.mo}/material-issues`, body({}))).status).toBe(409);
    await call("production_manager", "POST", `/v1/manufacturing/orders/${ids.mo}/release`);

    expect(await material("fleece-blk")).toMatchObject({ quantity: 60, issued: 0, outstanding: 60, available: 95.5, tracksRolls: true });
    // A roll is needed for fabric; the roll must be at that location and have enough.
    expect((await call("warehouse", "POST", `/v1/manufacturing/orders/${ids.mo}/material-issues`, body({ rollId: undefined }))).status).toBe(422);
    const tooMuch = await call("warehouse", "POST", `/v1/manufacturing/orders/${ids.mo}/material-issues`, body({ quantity: "60" }));
    expect(tooMuch.status).toBe(409);
    expect(String(tooMuch.body.type)).toContain("mfg-roll-short");
    // Not a material of this order.
    const other = await call("production_manager", "POST", "/v1/manufacturing/materials", { code: "ZIP", name: "Zip", category: "trim", unit: "piece" });
    expect((await call("warehouse", "POST", `/v1/manufacturing/orders/${ids.mo}/material-issues`, body({ materialId: other.body.id, rollId: undefined }))).status).toBe(422);

    const k = key();
    const issued = await call("warehouse", "POST", `/v1/manufacturing/orders/${ids.mo}/material-issues`, body({ idempotencyKey: k }));
    expect(issued.status, JSON.stringify(issued.body)).toBe(201);
    expect(issued.body).toMatchObject({ kind: "issue", quantity: 30, rollCode: `R-${tag}-1`, createdByName: "warehouse" });
    const replay = await call("warehouse", "POST", `/v1/manufacturing/orders/${ids.mo}/material-issues`, body({ idempotencyKey: k }));
    expect(replay.body.id).toBe(issued.body.id);
    await call("warehouse", "POST", `/v1/manufacturing/orders/${ids.mo}/material-issues`, body({ quantity: "25.5" })); // the rest of roll 1
    await call("warehouse", "POST", `/v1/manufacturing/orders/${ids.mo}/material-issues`, body({ quantity: "10", rollId: ids.roll2 }));
    const roll1 = (await call("warehouse", "GET", `/v1/manufacturing/rolls?materialId=${ids.fabric}`)).body.rolls as Json[];
    expect(roll1.find((r) => r.id === ids.roll1)).toMatchObject({ balance: 0, status: "finished" });
    expect(await balance(ids.fabricVariant, ids.store)).toBe(9550 - 6550);

    // Labels: no rolls; stock decides.
    const labels = await call("warehouse", "POST", `/v1/manufacturing/orders/${ids.mo}/material-issues`, {
      materialId: ids.label, locationId: ids.store, kind: "issue", quantity: 600, idempotencyKey: key() });
    expect(labels.status).toBe(409);
    expect(String(labels.body.type)).toContain("insufficient-stock");
    await call("warehouse", "POST", `/v1/manufacturing/orders/${ids.mo}/material-issues`, {
      materialId: ids.label, locationId: ids.store, kind: "issue", quantity: 50, idempotencyKey: key() });

    // Returns: no more than is out on the order, nor than came from that roll.
    const overReturn = await call("warehouse", "POST", `/v1/manufacturing/orders/${ids.mo}/material-issues`, body({ kind: "return", quantity: "11", rollId: ids.roll2 }));
    expect(overReturn.status).toBe(409);
    expect(String(overReturn.body.type)).toContain("mfg-return-exceeds-issued");
    const back = await call("warehouse", "POST", `/v1/manufacturing/orders/${ids.mo}/material-issues`, body({ kind: "return", quantity: "5.5", rollId: ids.roll1 }));
    expect(back.status).toBe(201);
    const rolls = (await call("warehouse", "GET", `/v1/manufacturing/rolls?materialId=${ids.fabric}`)).body.rolls as Json[];
    expect(rolls.find((r) => r.id === ids.roll1)).toMatchObject({ balance: 5.5, status: "available" });

    expect(await material("fleece-blk")).toMatchObject({ issued: 65.5, returned: 5.5, outstanding: 0 });
    expect(await material("LBL")).toMatchObject({ issued: 50, outstanding: 0 });
    const history = await call("production_operator", "GET", `/v1/manufacturing/orders/${ids.mo}/material-issues`);
    // 30 + 25.5 + 10 of fabric, 50 labels, 5.5 back (the replay and the refused 600 add nothing).
    expect((history.body.issues as Json[]).length).toBe(5);
    // Operators see but don't move material.
    expect((await call("production_operator", "POST", `/v1/manufacturing/orders/${ids.mo}/material-issues`, body({}))).status).toBe(403);

    // Every quantity is in the stock ledger, none of it at a Shopify location, none queued for Shopify.
    const ledger = await client.query<{ n: string; sum: string }>(
      "select count(*) as n, coalesce(sum(delta), 0) as sum from stock_movements where variant_id = $1 and bucket = 'on_hand'", [ids.fabricVariant]);
    expect(Number(ledger.rows[0]!.sum)).toBe(await balance(ids.fabricVariant, ids.store));
    const queued = await client.query("select 1 from shopify_pending_writes where organization_id = $1", [ORG]);
    expect(queued.rows.length).toBe(0);
  });

  it("holds a roll out of stock and corrects its length", async () => {
    const held = await call("warehouse", "PATCH", `/v1/manufacturing/rolls/${ids.roll2}`, { status: "quarantined", reason: "shade off" });
    expect(held.status, JSON.stringify(held.body)).toBe(200);
    expect(held.body).toMatchObject({ status: "quarantined", balance: 30 });
    expect(await balance(ids.fabricVariant, ids.store, "quarantined")).toBe(3000);
    const blocked = await call("warehouse", "POST", `/v1/manufacturing/orders/${ids.mo}/material-issues`, {
      materialId: ids.fabric, locationId: ids.store, kind: "issue", quantity: "1", rollId: ids.roll2, idempotencyKey: key() });
    expect(blocked.status).toBe(409);
    const remeasured = await call("warehouse", "PATCH", `/v1/manufacturing/rolls/${ids.roll2}`, { measuredQuantity: "28.25", reason: "re-measured" });
    expect(remeasured.body).toMatchObject({ balance: 28.25, status: "quarantined" });
    expect(await balance(ids.fabricVariant, ids.store, "quarantined")).toBe(2825);
    const released = await call("warehouse", "PATCH", `/v1/manufacturing/rolls/${ids.roll2}`, { status: "available" });
    expect(released.body).toMatchObject({ status: "available", balance: 28.25 });
    expect(await balance(ids.fabricVariant, ids.store, "quarantined")).toBe(0);
    expect(await balance(ids.fabricVariant, ids.store)).toBe(550 + 2825);
  });

  it("keeps a material's unit once it has stock", async () => {
    const changed = await call("production_manager", "PUT", `/v1/manufacturing/materials/${ids.fabric}`, {
      code: "fleece-blk", name: "Black fleece", category: "fabric", unit: "kg" });
    expect(changed.status).toBe(409);
    expect(String(changed.body.type)).toContain("mfg-unit-locked");
    const renamed = await call("production_manager", "PUT", `/v1/manufacturing/materials/${ids.fabric}`, {
      code: "FLEECE-BLACK", name: "Black fleece 320", category: "fabric", unit: "m" });
    expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);
    expect(renamed.body).toMatchObject({ sku: "MAT-FLEECE-BLACK", onHand: 33.75 });
  });
});
