import { randomUUID } from "node:crypto";

import Redis from "ioredis";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { argon2Hasher } from "../src/contexts/platform/auth/passwords";
import { OperixPool } from "../src/infrastructure/supabase/pool";
import { buildFullApp } from "../src/wiring";

/**
 * New prices, costs, purchase orders and quotes are created in the business
 * currency (here USD, the store's), never an assumed EGP; another currency is
 * refused (422), never converted. A refund follows its order's currency.
 */
const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";
const ORG = "00000000-0000-4000-8000-0000000c0e03";
const PASSWORD = "correct-horse-battery";

describe.skipIf(!runDbTests)("new records use the business currency", () => {
  const pool = new OperixPool({ connectionString: databaseUrl });
  const client = new Client({ connectionString: databaseUrl });
  let app: ReturnType<typeof buildFullApp>;
  let redis: Redis;
  let token = "";
  const ids: Record<string, string> = {};
  const sku = `CUR-${randomUUID().slice(0, 6)}`;
  const as = () => ({ authorization: `Bearer ${token}` });

  beforeAll(async () => {
    await client.connect();
    await client.query("delete from organizations where id = $1", [ORG]);
    await client.query("insert into organizations (id, slug, name, default_currency) values ($1, 'cur-test', 'Currency', 'USD')", [ORG]);
    redis = new Redis(process.env.REDIS_URL ?? "redis://localhost:6379", { maxRetriesPerRequest: 1 });
    app = buildFullApp(pool, redis, { logger: false });
    await app.ready();
    const uid = randomUUID();
    const email = `owner-${uid}@cur.test`;
    await client.query("insert into users (id, email, password_hash) values ($1, $2, $3)", [uid, email, await argon2Hasher.hash(PASSWORD)]);
    await client.query("insert into memberships (organization_id, user_id, role) values ($1, $2, 'owner')", [ORG, uid]);
    token = (await app.inject({ method: "POST", url: "/v1/auth/login", payload: { email, password: PASSWORD } })).json<{ token: string }>().token;
    const product = await app.inject({ method: "POST", url: "/v1/products", headers: as(), payload: { nameAr: "قميص", nameEn: "Shirt" } });
    ids.product = product.json<{ id: string }>().id;
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await client.query("delete from organizations where id = $1", [ORG]);
    await client.query("delete from users where email like '%@cur.test'");
    await client.end();
    await pool.end();
    redis?.disconnect();
  });

  it("a variant's price is in the business currency; another currency is refused", async () => {
    const refused = await app.inject({ method: "POST", url: "/v1/variants", headers: as(),
      payload: { productId: ids.product, sku: `${sku}-X`, priceMinor: 27500, currency: "EGP" } });
    expect(refused.statusCode, refused.body).toBe(422);
    expect(refused.json<{ type: string }>().type).toMatch(/currency-not-business$/);

    const variant = await app.inject({ method: "POST", url: "/v1/variants", headers: as(),
      payload: { productId: ids.product, sku, priceMinor: 2500 } });
    expect(variant.statusCode, variant.body).toBe(201);
    expect(variant.json<{ currency: string }>().currency).toBe("USD");
    ids.variant = variant.json<{ id: string }>().id;
  });

  it("a product cost follows its variant's currency", async () => {
    const r = await app.inject({ method: "PUT", url: `/v1/variants/${ids.variant}/cost`, headers: as(), payload: { unitCostMinor: 900 } });
    expect(r.statusCode, r.body).toBe(200);
    const cost = await client.query("select currency from variant_costs where organization_id = $1 and variant_id = $2", [ORG, ids.variant]);
    expect(cost.rows.map((row) => row.currency)).toEqual(["USD"]);
  });

  it("a purchase order is in the business currency; another currency is refused", async () => {
    const supplier = await app.inject({ method: "POST", url: "/v1/suppliers", headers: as(),
      payload: { name: "Cotton Co", leadTimeDays: 7, moq: 1, paymentTermsDays: 0 } });
    const supplierId = supplier.json<{ id: string }>().id;
    const lines = [{ variantId: ids.variant, quantity: 3, unitCostMinor: 900 }];
    const refused = await app.inject({ method: "POST", url: "/v1/purchase-orders", headers: as(),
      payload: { supplierId, lines, currency: "EGP" } });
    expect(refused.statusCode, refused.body).toBe(422);
    const po = await app.inject({ method: "POST", url: "/v1/purchase-orders", headers: as(), payload: { supplierId, lines } });
    expect(po.statusCode, po.body).toBe(201);
    expect(po.json<{ currency: string }>().currency).toBe("USD");
  });

  it("a business cost is in the business currency; another currency is refused", async () => {
    const month = new Date().toISOString().slice(0, 7);
    const refused = await app.inject({ method: "PUT", url: "/v1/finance/business-costs", headers: as(),
      payload: { month, category: "rent", amountMinor: 50_000, currency: "EGP" } });
    expect(refused.statusCode, refused.body).toBe(422);
    const cost = await app.inject({ method: "PUT", url: "/v1/finance/business-costs", headers: as(),
      payload: { month, category: "rent", amountMinor: 50_000 } });
    expect(cost.statusCode, cost.body).toBe(200);
    expect(cost.json<{ currency: string }>().currency).toBe("USD");
  });

  it("a quote is in the business currency, and refuses a product priced in another one", async () => {
    const quote = await app.inject({ method: "POST", url: "/v1/quotes", headers: as(), payload: { lines: [{ sku, quantity: 2 }] } });
    expect(quote.statusCode, quote.body).toBe(201);
    expect(quote.json<{ currency: string; totalMinor: number }>()).toMatchObject({ currency: "USD", totalMinor: 5000 });

    // An old product still priced in EGP (from before the store link): not mixed in.
    await client.query(
      "insert into variants (organization_id, product_id, sku, price_minor, currency) values ($1, $2, $3, 27500, 'EGP')",
      [ORG, ids.product, `${sku}-OLD`],
    );
    const mixed = await app.inject({ method: "POST", url: "/v1/quotes", headers: as(),
      payload: { lines: [{ sku: `${sku}-OLD`, quantity: 1 }] } });
    expect(mixed.statusCode, mixed.body).toBe(422);
    expect(mixed.body).toContain("EGP");
  });

  it("a refund is in its order's currency, not an assumed one", async () => {
    const customer = (await client.query("insert into customers (organization_id, phone, full_name) values ($1, '+201000000123', 'C') returning id", [ORG])).rows[0].id;
    const orderId = randomUUID();
    // An order from before the switch, still in EGP: its refund stays EGP.
    await client.query(
      `insert into orders (id, organization_id, order_number, customer_id, status, subtotal_minor, total_minor, currency)
       values ($1, $2, 'CUR-1', $3, 'delivered', 27500, 27500, 'EGP')`,
      [orderId, ORG, customer],
    );
    const refund = await app.inject({ method: "POST", url: "/v1/refunds", headers: as(), payload: { orderId, amountMinor: 1000 } });
    expect(refund.statusCode, refund.body).toBeLessThan(300);
    const row = await client.query("select currency from refunds where organization_id = $1 and order_id = $2", [ORG, orderId]);
    expect(row.rows[0].currency).toBe("EGP");
  });
});
