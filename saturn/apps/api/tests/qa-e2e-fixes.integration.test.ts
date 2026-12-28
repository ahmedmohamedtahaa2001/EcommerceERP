import { randomUUID } from "node:crypto";

import Redis from "ioredis";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { argon2Hasher } from "../src/contexts/platform/auth/passwords";
import { OperixPool } from "../src/infrastructure/supabase/pool";
import { buildFullApp } from "../src/wiring";

/** Bugs found by operating the whole system in the browser (2026-12-28). */
const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";
const ORG = "00000000-0000-4000-8000-0000000e2e01";
const PASSWORD = "correct-horse-battery";
type Role = "owner" | "manager" | "warehouse" | "sales_agent";

describe.skipIf(!runDbTests)("full-system QA fixes", () => {
  const pool = new OperixPool({ connectionString: databaseUrl });
  const client = new Client({ connectionString: databaseUrl });
  let app: ReturnType<typeof buildFullApp>;
  let redis: Redis;
  const tokens = {} as Record<Role, string>;
  const ids: Record<string, string> = {};
  const sku = `QF-${randomUUID().slice(0, 6)}`;

  const call = (role: Role, method: "GET" | "POST", url: string, payload?: object) =>
    app.inject({ method, url, headers: { authorization: `Bearer ${tokens[role]}`, "idempotency-key": randomUUID() }, ...(payload ? { payload } : {}) });
  const balance = async (location: string, bucket: string) =>
    (await client.query<{ n: number }>(
      "select coalesce(sum(quantity),0)::int as n from stock_balances where organization_id=$1 and location_id=$2 and bucket=$3",
      [ORG, location, bucket])).rows[0]!.n;
  const newOrder = async (quantity: number) => {
    const res = await call("owner", "POST", "/v1/orders", {
      customer: { phone: "01012345678", fullName: "Mona" },
      address: { line1: "1 Street", city: "Cairo", governorate: "Cairo" },
      lines: [{ sku, quantity, unitPriceMinor: 10_000 }],
      payment: { method: "cod" },
      channel: "manual",
    });
    expect(res.statusCode, res.body).toBeLessThan(300);
    const body = res.json<{ id?: string; order?: { id: string } }>();
    return (body.order?.id ?? body.id)!;
  };

  beforeAll(async () => {
    await client.connect();
    await client.query("delete from organizations where id = $1", [ORG]);
    await client.query("insert into organizations (id, slug, name) values ($1, 'qf-test', 'QF')", [ORG]);
    redis = new Redis(process.env.REDIS_URL ?? "redis://localhost:6379", { maxRetriesPerRequest: 1 });
    app = buildFullApp(pool, redis, { logger: false });
    await app.ready();
    const hash = await argon2Hasher.hash(PASSWORD);
    for (const role of ["owner", "manager", "warehouse", "sales_agent"] as const) {
      const uid = randomUUID();
      const email = `${role}-${uid}@qf.test`;
      await client.query("insert into users (id, email, password_hash) values ($1, $2, $3)", [uid, email, hash]);
      await client.query("insert into memberships (organization_id, user_id, role) values ($1, $2, $3)", [ORG, uid, role]);
      tokens[role] = (await app.inject({ method: "POST", url: "/v1/auth/login", payload: { email, password: PASSWORD } })).json<{ token: string }>().token;
    }
    for (const key of ["main", "other"]) {
      const loc = await call("owner", "POST", "/v1/locations", { type: "warehouse", name: key, code: `QF-${key}` });
      ids[key] = loc.json<{ id: string }>().id;
      await client.query("insert into bins (organization_id, location_id, code) values ($1, $2, $3)", [ORG, ids[key], `SHELF-${key}`]);
    }
    ids.product = (await call("owner", "POST", "/v1/products", { nameAr: "تيشيرت", nameEn: "Tee", status: "active" })).json<{ id: string }>().id;
    ids.variant = (await call("owner", "POST", "/v1/variants", { productId: ids.product, sku, priceMinor: 10_000 })).json<{ id: string }>().id;
    await client.query("update products set status = 'active' where id = $1", [ids.product]);
    const adjusted = await call("owner", "POST", "/v1/inventory/adjustments", {
      variantId: ids.variant, locationId: ids.main, bucket: "on_hand", delta: 10, reason: "FOUND" });
    expect(adjusted.statusCode, adjusted.body).toBe(201);
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await client.query("delete from organizations where id = $1", [ORG]);
    await client.query("delete from users where email like '%@qf.test'");
    await client.end();
    await pool.end();
    redis?.disconnect();
  });

  it("a manager with no location cancels an order and its stock comes back", async () => {
    const id = await newOrder(3);
    const validated = await call("owner", "POST", `/v1/orders/${id}/validate`, { locationId: ids.main });
    expect(validated.statusCode, validated.body).toBe(200);
    expect(await balance(ids.main!, "reserved")).toBe(3);
    const cancelled = await call("manager", "POST", `/v1/orders/${id}/transition`, { to: "cancelled" });
    expect(cancelled.statusCode, cancelled.body).toBe(200);
    expect(await balance(ids.main!, "reserved")).toBe(0);
    // Every movement is in the ledger, with who did it.
    const ledger = await client.query("select actor_id from stock_movements where organization_id=$1 and reason='RESERVATION_RELEASED'", [ORG]);
    expect(ledger.rows).toHaveLength(1);
    expect(ledger.rows[0].actor_id).not.toBeNull();
  });

  it("someone who may not touch orders cannot release an order's stock", async () => {
    const id = await newOrder(1);
    expect((await call("owner", "POST", `/v1/orders/${id}/validate`, { locationId: ids.main })).statusCode).toBe(200);
    const refused = await call("warehouse", "POST", `/v1/orders/${id}/transition`, { to: "cancelled" });
    expect(refused.statusCode).toBe(403);
    expect(await balance(ids.main!, "reserved")).toBe(1);
    await call("owner", "POST", `/v1/orders/${id}/transition`, { to: "cancelled" });
    expect(await balance(ids.main!, "reserved")).toBe(0);
  });

  it("warehouse staff open orders without seeing the customer", async () => {
    const id = await newOrder(1);
    const list = await call("warehouse", "GET", "/v1/orders");
    expect(list.statusCode, list.body).toBe(200);
    const row = list.json<{ orders: { id: string; customerName: string | null; customerPhone: string }[] }>().orders.find((o) => o.id === id);
    expect(row).toMatchObject({ customerName: null, customerPhone: "" });
    const detail = await call("warehouse", "GET", `/v1/orders/${id}`);
    expect(detail.statusCode, detail.body).toBe(200);
    expect(detail.body).not.toContain("Mona");
    expect(detail.body).not.toContain("1012345678");
    expect((await call("owner", "GET", `/v1/orders/${id}`)).body).toContain("Mona");
    await client.query("update orders set status = 'confirmed' where id = $1", [id]);
    const toShip = await call("warehouse", "GET", "/v1/shipping/to-ship");
    expect(toShip.statusCode, toShip.body).toBe(200);
    expect(toShip.body).toContain(id);
    expect(toShip.body).not.toContain("Mona");
  });

  it("goods can only be shelved where they arrived", async () => {
    const receipt = await call("owner", "POST", "/v1/receipts", {
      locationId: ids.other, lines: [{ variantId: ids.variant, sku, receivedQty: 5 }] });
    expect(receipt.statusCode, receipt.body).toBe(201);
    const r = receipt.json<{ receipt: { id: string }; lines: { id: string }[] }>();
    const url = `/v1/receipts/${r.receipt.id}/lines/${r.lines[0]!.id}/release`;
    const before = await balance(ids.main!, "on_hand");
    const wrong = await call("owner", "POST", url, { scannedSku: sku, binCode: "SHELF-main", quantity: 5 });
    expect(wrong.statusCode, wrong.body).toBe(404);
    expect(await balance(ids.main!, "on_hand")).toBe(before);
    expect(await balance(ids.main!, "quarantined")).toBe(0);
    expect(await balance(ids.other!, "quarantined")).toBe(5);
    const right = await call("owner", "POST", url, { scannedSku: sku, binCode: "SHELF-other", quantity: 5 });
    expect(right.statusCode, right.body).toBe(200);
    expect(await balance(ids.other!, "on_hand")).toBe(5);
    expect(await balance(ids.other!, "quarantined")).toBe(0);
  });

  it("an order can't be returned twice, even by two people at once", async () => {
    const id = await newOrder(2);
    await client.query("update orders set status = 'delivered' where id = $1", [id]);
    const line = (await client.query<{ id: string }>("select id from order_lines where order_id = $1", [id])).rows[0]!.id;
    const start = (quantity: number) =>
      call("owner", "POST", "/v1/returns", { orderId: id, reasonCode: "too_small", lines: [{ orderLineId: line, quantity }] });
    const both = await Promise.all([start(2), start(2)]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([201, 422]);
    expect((await start(1)).statusCode).toBe(422);
    const listed = await call("owner", "GET", "/v1/returns");
    expect(listed.json<{ returns: { orderNumber: string }[] }>().returns[0]!.orderNumber).toMatch(/^OP-/);
  });

  it("a line of another order is refused in a return", async () => {
    const [mine, other] = [await newOrder(1), await newOrder(1)];
    await client.query("update orders set status = 'delivered' where id = $1", [mine]);
    const foreign = (await client.query<{ id: string }>("select id from order_lines where order_id = $1", [other])).rows[0]!.id;
    const res = await call("owner", "POST", "/v1/returns", { orderId: mine, reasonCode: "too_small", lines: [{ orderLineId: foreign, quantity: 1 }] });
    expect(res.statusCode).toBe(422);
  });
});
