import { randomUUID } from "node:crypto";

import Redis from "ioredis";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { argon2Hasher } from "../src/contexts/platform/auth/passwords";
import { OperixPool } from "../src/infrastructure/supabase/pool";
import { buildFullApp } from "../src/wiring";

/**
 * Production audit 2026-12-28: an order for a 1,600.00 item was accepted at
 * 0.01. A client that tampers with any money field must be refused, and
 * nothing may be saved.
 */
const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const PASSWORD = "correct-horse-battery";

describe.skipIf(process.env.RUN_DB_TESTS !== "1")("tampering with an order's money over HTTP", () => {
  const org = randomUUID();
  const other = randomUUID();
  const tag = randomUUID().slice(0, 6);
  const sku = `TEE-${tag}`;
  const foreign = `THEIRS-${tag}`;
  const pool = new OperixPool({ connectionString: databaseUrl });
  const client = new Client({ connectionString: databaseUrl });
  let app: ReturnType<typeof buildFullApp>;
  let redis: Redis;
  let token = "";

  const order = (lines: unknown[], extra: Record<string, unknown> = {}, key: string = randomUUID()) =>
    app.inject({
      method: "POST", url: "/v1/orders",
      headers: { authorization: `Bearer ${token}`, "idempotency-key": key },
      payload: {
        customer: { phone: "01012345678", fullName: "T" },
        address: { line1: "1 St", governorate: "Cairo" },
        payment: { method: "cod" }, lines, ...extra,
      },
    });
  const saved = async () =>
    (await client.query<{ n: number }>("select count(*)::int as n from orders where organization_id = $1", [org])).rows[0]!.n;

  beforeAll(async () => {
    await client.connect();
    for (const o of [org, other]) {
      await client.query("insert into organizations (id, slug, name, default_currency) values ($1, $2, 'T', 'EGP')", [o, `tamper-${o}`]);
      const p = (await client.query("insert into products (organization_id, kind, name_ar, name_en, status) values ($1, 'simple', 'ق', 'P', 'active') returning id", [o])).rows[0].id;
      await client.query("insert into variants (organization_id, product_id, sku, price_minor, currency) values ($1, $2, $3, 160000, 'EGP')", [o, p, o === org ? sku : foreign]);
    }
    redis = new Redis(process.env.REDIS_URL ?? "redis://localhost:6379", { maxRetriesPerRequest: 1 });
    app = buildFullApp(pool, redis, { logger: false });
    await app.ready();
    const uid = randomUUID();
    const email = `${uid}@tamper.test`;
    await client.query("insert into users (id, email, password_hash) values ($1, $2, $3)", [uid, email, await argon2Hasher.hash(PASSWORD)]);
    await client.query("insert into memberships (organization_id, user_id, role) values ($1, $2, 'sales_agent')", [org, uid]);
    token = (await app.inject({ method: "POST", url: "/v1/auth/login", payload: { email, password: PASSWORD } })).json<{ token: string }>().token;
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await client.query("delete from organizations where id = any($1)", [[org, other]]);
    await client.query("delete from users where email like '%@tamper.test'");
    await client.end();
    await pool.end();
    redis?.disconnect();
  });

  const line = (extra: object = {}) => ({ sku, quantity: 1, ...extra });
  it.each<[string, unknown[], Record<string, unknown>]>([
    ["unit price of 0.01", [line({ unitPriceMinor: 1 })], {}],
    ["unit price of 0", [line({ unitPriceMinor: 0 })], {}],
    ["negative unit price", [line({ unitPriceMinor: -160000 })], {}],
    ["fractional unit price", [line({ unitPriceMinor: 159999.5 })], {}],
    ["price as text", [line({ unitPriceMinor: "160000" })], {}],
    ["one honest line and one tampered", [line(), line({ unitPriceMinor: 1 })], {}],
    ["another currency", [line({ currency: "USD" })], {}],
    ["same number in another currency", [line({ unitPriceMinor: 160000, currency: "USD" })], {}],
    ["quantity 0", [line({ quantity: 0 })], {}],
    ["negative quantity", [line({ quantity: -1 })], {}],
    ["fractional quantity", [line({ quantity: 0.5 })], {}],
    ["quantity too large to store", [line({ quantity: 3_000_000_000 })], {}],
    ["quantity that overflows the total", [line({ quantity: 1_000_000 })], {}],
    ["subtotal", [line()], { amounts: { subtotalMinor: 1 } }],
    ["total", [line()], { amounts: { totalMinor: 1 } }],
    ["total with an honest subtotal", [line()], { amounts: { subtotalMinor: 160000, totalMinor: 1 } }],
    ["tax", [line()], { amounts: { taxMinor: 5 } }],
    ["discount above the subtotal", [line()], { amounts: { discountMinor: 160001 } }],
    ["negative discount", [line()], { amounts: { discountMinor: -1 } }],
    ["negative shipping", [line()], { amounts: { shippingMinor: -160000 } }],
    ["another business's product", [{ sku: foreign, quantity: 1 }], {}],
  ])("refuses: %s", async (_name, lines, extra) => {
    const before = await saved();
    const r = await order(lines, extra);
    expect(r.statusCode, r.body).toBeGreaterThanOrEqual(400);
    expect(r.statusCode, r.body).toBeLessThan(500);
    expect(await saved()).toBe(before);
  });

  it("ignores a request to use source pricing, even claiming to come from a channel", async () => {
    const r = await order([line({ unitPriceMinor: 1, currency: "EGP" })], { pricing: "source", channel: "shopify", externalOrderId: "1" });
    expect(r.statusCode).toBe(422);
  });

  it("what is answered, saved and collected is one and the same amount", async () => {
    const r = await order([line({ quantity: 3 })], { amounts: { discountMinor: 33_333, shippingMinor: 5_001 } });
    expect(r.statusCode, r.body).toBe(201);
    const id = r.json<{ order: { id: string } }>().order.id;
    const row = (await client.query(
      `select o.currency, o.subtotal_minor, o.discount_minor, o.shipping_fee_minor, o.tax_minor, o.total_minor,
              (select sum(l.unit_price_minor * l.quantity)::int from order_lines l where l.order_id = o.id) as lines_minor,
              (select p.amount_minor from payments p where p.order_id = o.id) as payment_minor
         from orders o where o.id = $1`, [id])).rows[0];
    expect(row).toMatchObject({ currency: "EGP", subtotal_minor: 480_000, discount_minor: 33_333, shipping_fee_minor: 5_001, tax_minor: 0, total_minor: 451_668, lines_minor: 480_000, payment_minor: 451_668 });
  });

  it("the same Idempotency-Key with a changed price is a conflict, not a second order", async () => {
    const key = randomUUID();
    expect((await order([line()], {}, key)).statusCode).toBe(201);
    const before = await saved();
    expect((await order([line({ unitPriceMinor: 1 })], {}, key)).statusCode).toBeGreaterThanOrEqual(400);
    expect(await saved()).toBe(before);
  });
});
