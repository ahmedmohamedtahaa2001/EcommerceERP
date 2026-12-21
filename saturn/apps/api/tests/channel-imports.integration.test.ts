import { createHmac, randomBytes, randomUUID } from "node:crypto";

import Redis from "ioredis";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { argon2Hasher } from "../src/contexts/platform/auth/passwords";
import { mapSallaOrder } from "../src/contexts/sales/channels/mappers";
import { OperixPool } from "../src/infrastructure/supabase/pool";
import { buildFullApp } from "../src/wiring";

/** Store channels push orders to the connection's webhook; each becomes one ERP order. */
const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";
const ORG = "00000000-0000-4000-8000-0000000c1a01";

describe("Salla payload mapping", () => {
  it("labels amounts with the business currency when the payload names none", () => {
    const mapped = mapSallaOrder({
      event: "order.created",
      data: {
        id: 9912, payment_method: "cod",
        customer: { first_name: "Mona", mobile: "1012345678", mobile_code: "+20" },
        shipping: { address: { shipping_address: "12 Tahrir Street", city: "Cairo" } },
        items: [{ name: "Tee", sku: "TEE-1", quantity: 1, amounts: { price_without_tax: { amount: 125 } } }],
      },
    }, "USD")!;
    expect(mapped.request.lines[0]!.currency).toBe("USD");
  });

  it("maps a documented order.created payload (its own currency wins)", () => {
    const mapped = mapSallaOrder({
      event: "order.created",
      data: {
        id: 9911, reference_id: 1001, payment_method: "cod",
        customer: { first_name: "Mona", last_name: "Adel", mobile: "1012345678", mobile_code: "+20" },
        shipping: { address: { shipping_address: "12 Tahrir Street", city: "Cairo" } },
        amounts: { total: { amount: 250, currency: "EGP" } },
        items: [{ name: "Tee", sku: "TEE-1", quantity: 2, amounts: { price_without_tax: { amount: 125 } } }],
      },
    }, "USD")!;
    expect(mapped.externalId).toBe("9911");
    expect(mapped.request).toMatchObject({
      customer: { phone: "+201012345678", fullName: "Mona Adel" },
      address: { line1: "12 Tahrir Street", governorate: "Cairo" },
      lines: [{ sku: "TEE-1", quantity: 2, unitPriceMinor: 12500, currency: "EGP" }],
      payment: { method: "cod" },
      channel: "salla",
    });
    expect(mapSallaOrder({ event: "order.updated", data: { id: 1 } }, "EGP")).toBeNull();
  });
});

describe.skipIf(!runDbTests)("channel order imports", () => {
  const pool = new OperixPool({ connectionString: databaseUrl });
  const client = new Client({ connectionString: databaseUrl });
  let app: ReturnType<typeof buildFullApp>;
  let redis: Redis;
  let token = "";
  const sku = `CH-${randomUUID().slice(0, 6)}`;
  const ids: Record<string, string> = {};
  let previousKey: string | undefined;
  const as = () => ({ authorization: `Bearer ${token}` });

  beforeAll(async () => {
    previousKey = process.env.OPERIX_SECRETS_KEY;
    process.env.OPERIX_SECRETS_KEY = randomBytes(32).toString("base64");
    await client.connect();
    await client.query("delete from organizations where id = $1", [ORG]);
    await client.query("insert into organizations (id, slug, name) values ($1, 'ch-test', 'CH')", [ORG]);
    redis = new Redis(process.env.REDIS_URL ?? "redis://localhost:6379", { maxRetriesPerRequest: 1 });
    app = buildFullApp(pool, redis, { logger: false });
    await app.ready();
    const uid = randomUUID();
    const email = `owner-${uid}@ch.test`;
    await client.query("insert into users (id, email, password_hash) values ($1, $2, $3)", [uid, email, await argon2Hasher.hash("pw-123456789")]);
    await client.query("insert into memberships (organization_id, user_id, role) values ($1, $2, 'owner')", [ORG, uid]);
    token = (await app.inject({ method: "POST", url: "/v1/auth/login", payload: { email, password: "pw-123456789" } })).json<{ token: string }>().token;
    const product = await app.inject({ method: "POST", url: "/v1/products", headers: as(), payload: { nameAr: "شنطة", nameEn: "Bag" } });
    ids.product = product.json<{ id: string }>().id;
    await app.inject({ method: "PATCH", url: `/v1/products/${ids.product}`, headers: as(), payload: { status: "active" } });
    await app.inject({ method: "POST", url: "/v1/variants", headers: as(), payload: { productId: ids.product, sku } });
    for (const [provider, values] of [
      ["easyorders", { webhook_secret: "eo-secret-123" }],
      ["salla", { access_token: "salla-token", webhook_secret: "salla-secret-123" }],
    ] as const) {
      const res = await app.inject({ method: "POST", url: "/v1/connections", headers: as(), payload: { provider, values } });
      expect(res.statusCode, res.body).toBe(201);
      ids[provider] = res.json<{ id: string }>().id;
    }
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await client.query("delete from organizations where id = $1", [ORG]);
    await client.query("delete from users where email like '%@ch.test'");
    await client.end();
    await pool.end();
    redis?.disconnect();
    if (previousKey === undefined) delete process.env.OPERIX_SECRETS_KEY;
    else process.env.OPERIX_SECRETS_KEY = previousKey;
  });

  const easyOrder = (id: string, itemSku: string) => ({
    id, short_id: `EO-${id}`, full_name: "Karim Said", phone: "01098765432",
    government: "Giza", address: "5 Pyramids Road, Haram", payment_method: "cod",
    cart_items: [{ quantity: 1, price: 450, product: { name: "Bag", sku: itemSku } }],
  });
  const postEasy = (body: unknown, secret = "eo-secret-123") =>
    app.inject({ method: "POST", url: `/v1/webhooks/connections/${ids.easyorders}`,
      headers: { "content-type": "application/json", secret }, payload: JSON.stringify(body) });

  it("an EasyOrders order becomes one ERP order, even if sent twice", async () => {
    expect((await postEasy(easyOrder("A1", sku), "wrong")).statusCode).toBe(401);
    const first = await postEasy(easyOrder("A1", sku));
    expect(first.json(), first.body).toMatchObject({ ok: true, status: "imported" });
    expect((await postEasy(easyOrder("A1", sku))).json()).toMatchObject({ status: "imported" });
    const { rows } = await client.query<{ n: number; channel: string }>(
      "select count(*)::int as n, max(channel) as channel from orders where organization_id = $1 and external_order_id = 'A1'", [ORG]);
    expect(rows[0]).toEqual({ n: 1, channel: "easyorders" });
  });

  it("an unknown SKU is kept as failed with the reason, and imports after the SKU is added", async () => {
    const missing = `NEW-${randomUUID().slice(0, 4)}`;
    expect((await postEasy(easyOrder("B2", missing))).json()).toMatchObject({ status: "failed" });
    const list = await app.inject({ method: "GET", url: "/v1/channel-imports?status=failed", headers: as() });
    const failed = list.json<{ imports: { id: string; externalId: string; errorDetail: string }[] }>().imports.find((i) => i.externalId === "B2")!;
    expect(failed.errorDetail).toBeTruthy();
    await app.inject({ method: "POST", url: "/v1/variants", headers: as(), payload: { productId: ids.product, sku: missing } });
    const retried = await app.inject({ method: "POST", url: `/v1/channel-imports/${failed.id}/retry`, headers: as() });
    expect(retried.json(), retried.body).toMatchObject({ status: "imported", attempts: 2 });
  });

  it("a Salla order needs a valid signature", async () => {
    const payload = JSON.stringify({ event: "order.created", data: {
      id: 7001, payment_method: "cod", customer: { first_name: "Nour", mobile: "1011112222", mobile_code: "+20" },
      shipping: { address: { shipping_address: "10 Nile Corniche", city: "Cairo" } },
      items: [{ sku, quantity: 1, amounts: { price_without_tax: { amount: 300 } } }] } });
    const url = `/v1/webhooks/connections/${ids.salla}`;
    const bad = await app.inject({ method: "POST", url, headers: { "content-type": "application/json", "x-salla-signature": "00" }, payload });
    expect(bad.statusCode).toBe(401);
    const sig = createHmac("sha256", "salla-secret-123").update(payload).digest("hex");
    const ok = await app.inject({ method: "POST", url, headers: { "content-type": "application/json", "x-salla-signature": sig }, payload });
    expect(ok.json(), ok.body).toMatchObject({ status: "imported" });
  });
});
