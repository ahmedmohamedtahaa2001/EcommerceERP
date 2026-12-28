import { randomUUID } from "node:crypto";

import Redis from "ioredis";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { argon2Hasher } from "../src/contexts/platform/auth/passwords";
import { OperixPool } from "../src/infrastructure/supabase/pool";
import { buildFullApp } from "../src/wiring";

/**
 * Orders made in SATURN are priced from the catalog, in the business
 * currency, server-side; an order is never in two currencies. A quote keeps
 * its negotiated price. Editing items never mixes a currency in.
 */
const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";
const ORG = "00000000-0000-4000-8000-0000000c0e02";
const PASSWORD = "correct-horse-battery";

describe.skipIf(!runDbTests)("orders are priced from the catalog, in one currency", () => {
  const pool = new OperixPool({ connectionString: databaseUrl });
  const client = new Client({ connectionString: databaseUrl });
  let app: ReturnType<typeof buildFullApp>;
  let redis: Redis;
  let token = "";
  let productId = "";
  const tag = randomUUID().slice(0, 6);
  const sku = { tee: `TEE-${tag}`, cap: `CAP-${tag}`, old: `OLD-${tag}`, bare: `BARE-${tag}` };
  const as = () => ({ authorization: `Bearer ${token}` });
  const order = (lines: unknown[], extra: Record<string, unknown> = {}) =>
    app.inject({
      method: "POST",
      url: "/v1/orders",
      headers: { ...as(), "idempotency-key": randomUUID() },
      payload: {
        customer: { phone: "01012345678", fullName: "Sara" },
        address: { line1: "1 Tahrir St", governorate: "Cairo" },
        payment: { method: "cod" },
        lines,
        ...extra,
      },
    });
  const problem = (r: { json: <T>() => T }) => r.json<{ type: string }>().type.split("/").pop();

  beforeAll(async () => {
    await client.connect();
    await client.query("delete from organizations where id = $1", [ORG]);
    await client.query("insert into organizations (id, slug, name, default_currency) values ($1, 'cur-orders', 'Currency', 'USD')", [ORG]);
    redis = new Redis(process.env.REDIS_URL ?? "redis://localhost:6379", { maxRetriesPerRequest: 1 });
    app = buildFullApp(pool, redis, { logger: false });
    await app.ready();
    const uid = randomUUID();
    const email = `owner-${uid}@cur-orders.test`;
    await client.query("insert into users (id, email, password_hash) values ($1, $2, $3)", [uid, email, await argon2Hasher.hash(PASSWORD)]);
    await client.query("insert into memberships (organization_id, user_id, role) values ($1, $2, 'owner')", [ORG, uid]);
    token = (await app.inject({ method: "POST", url: "/v1/auth/login", payload: { email, password: PASSWORD } })).json<{ token: string }>().token;
    productId = (
      await client.query(
        "insert into products (organization_id, kind, name_ar, name_en, status) values ($1, 'simple', 'قميص', 'Shirt', 'active') returning id",
        [ORG],
      )
    ).rows[0].id;
    // USD catalog, one variant still in EGP from before the store link, one unpriced.
    for (const [s, price, currency] of [
      [sku.tee, 2500, "USD"],
      [sku.cap, 1000, "USD"],
      [sku.old, 27500, "EGP"],
      [sku.bare, null, "USD"],
    ] as const) {
      await client.query(
        "insert into variants (organization_id, product_id, sku, price_minor, currency) values ($1, $2, $3, $4, $5)",
        [ORG, productId, s, price, currency],
      );
    }
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await client.query("delete from organizations where id = $1", [ORG]);
    await client.query("delete from users where email like '%@cur-orders.test'");
    await client.end();
    await pool.end();
    redis?.disconnect();
  });

  it("prices each line from the catalog and computes the totals on the server", async () => {
    const r = await order([{ sku: sku.tee, quantity: 2 }, { sku: sku.cap, quantity: 1 }], {
      amounts: { discountMinor: 500, shippingMinor: 300 },
    });
    expect(r.statusCode, r.body).toBe(201);
    const body = r.json<{ order: { id: string; currency: string }; lines: { unitPriceMinor: number; currency: string }[] }>();
    expect(body.order.currency).toBe("USD");
    // Lines come back in id order, which is random.
    expect(body.lines.map((l) => `${l.unitPriceMinor} ${l.currency}`).sort()).toEqual(["1000 USD", "2500 USD"]);
    const saved = await client.query(
      `select o.subtotal_minor, o.discount_minor, o.shipping_fee_minor, o.total_minor, p.currency as payment_currency
         from orders o join payments p on p.organization_id = o.organization_id and p.order_id = o.id
        where o.organization_id = $1 and o.id = $2`,
      [ORG, body.order.id],
    );
    expect(saved.rows[0]).toEqual({ subtotal_minor: 5500, discount_minor: 500, shipping_fee_minor: 300, total_minor: 5800, payment_currency: "USD" });
  });

  it("refuses a price or currency the catalog doesn't have, and totals from the client", async () => {
    expect(problem(await order([{ sku: sku.tee, quantity: 1, unitPriceMinor: 1 }]))).toBe("price-mismatch");
    // The old default: a client still sending EGP is refused, never relabelled.
    expect(problem(await order([{ sku: sku.tee, quantity: 1, unitPriceMinor: 2500, currency: "EGP" }]))).toBe("price-mismatch");
    expect(problem(await order([{ sku: sku.tee, quantity: 1 }], { amounts: { totalMinor: 1 } }))).toBe("amounts-not-allowed");
    // Sending exactly the catalog values still works (callers that already did).
    const same = await order([{ sku: sku.tee, quantity: 1, unitPriceMinor: 2500, currency: "USD" }]);
    expect(same.statusCode, same.body).toBe(201);
  });

  it("refuses an unpriced product, and one priced in another currency (never mixed into a total)", async () => {
    expect(problem(await order([{ sku: sku.bare, quantity: 1 }]))).toBe("variant-unpriced");
    expect(problem(await order([{ sku: sku.old, quantity: 1 }]))).toBe("currency-not-business");
    const mixed = await order([{ sku: sku.tee, quantity: 1 }, { sku: sku.old, quantity: 1 }]);
    expect(mixed.statusCode).toBe(422);
    const count = await client.query("select count(*)::int as n from order_lines where organization_id = $1 and sku = $2", [ORG, sku.old]);
    expect(count.rows[0].n).toBe(0);
  });

  it("an accepted quote keeps its negotiated price", async () => {
    const customer = (await client.query("insert into customers (organization_id, phone, full_name) values ($1, '+201012345679', 'Q') returning id", [ORG])).rows[0].id;
    const quote = await app.inject({ method: "POST", url: "/v1/quotes", headers: as(),
      payload: { customerId: customer, lines: [{ sku: sku.tee, quantity: 2 }], discountMinor: 500 } });
    expect(quote.statusCode, quote.body).toBe(201);
    const id = quote.json<{ id: string }>().id;
    const sent = await app.inject({ method: "POST", url: `/v1/quotes/${id}/send`, headers: as() });
    expect(sent.statusCode, sent.body).toBe(200);
    const accepted = await app.inject({ method: "POST", url: `/v1/quotes/${id}/accept`, headers: as(),
      payload: { address: { line1: "2 St", governorate: "Giza" } } });
    expect(accepted.statusCode, accepted.body).toBe(200);
    const orderId = accepted.json<{ orderId: string }>().orderId;
    const lines = await client.query("select unit_price_minor, currency from order_lines where organization_id = $1 and order_id = $2", [ORG, orderId]);
    // 2500 less the quote's 10% discount, in USD: the quote's price, not the catalog's.
    expect(lines.rows).toEqual([{ unit_price_minor: 2250, currency: "USD" }]);
  });

  it("editing items refuses a product in another currency or without a price", async () => {
    const created = await order([{ sku: sku.tee, quantity: 1 }]);
    const id = created.json<{ order: { id: string } }>().order.id;
    const edit = (lines: unknown[]) => app.inject({ method: "PUT", url: `/v1/orders/${id}/lines`, headers: as(), payload: { lines } });
    expect(problem(await edit([{ sku: sku.tee, quantity: 1 }, { sku: sku.old, quantity: 1 }]))).toBe("mixed-currency");
    expect(problem(await edit([{ sku: sku.tee, quantity: 1 }, { sku: sku.bare, quantity: 1 }]))).toBe("variant-unpriced");
    const ok = await edit([{ sku: sku.tee, quantity: 2 }, { sku: sku.cap, quantity: 1 }]);
    expect(ok.statusCode, ok.body).toBe(200);
    const saved = await client.query("select subtotal_minor, currency from orders where organization_id = $1 and id = $2", [ORG, id]);
    expect(saved.rows[0]).toEqual({ subtotal_minor: 6000, currency: "USD" });
  });
});
