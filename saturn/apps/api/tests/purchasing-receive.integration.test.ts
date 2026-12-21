import { randomUUID } from "node:crypto";

import Redis from "ioredis";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { argon2Hasher } from "../src/contexts/platform/auth/passwords";
import { OperixPool } from "../src/infrastructure/supabase/pool";
import { buildFullApp } from "../src/wiring";

/**
 * Purchasing end to end, as found in the wide test: link products to a
 * supplier, get a suggestion priced at the recorded cost, order, receive —
 * and the goods must actually reach stock (quarantine, then released to a
 * shelf by scanning).
 */
const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";
const ORG = "00000000-0000-4000-8000-0000000b0e01";
const PASSWORD = "correct-horse-battery";

describe.skipIf(!runDbTests)("purchasing receives into stock", () => {
  const pool = new OperixPool({ connectionString: databaseUrl });
  const client = new Client({ connectionString: databaseUrl });
  let app: ReturnType<typeof buildFullApp>;
  let redis: Redis;
  let token = "";
  const ids: Record<string, string> = {};
  const sku = `PR-${randomUUID().slice(0, 6)}`;
  const as = () => ({ authorization: `Bearer ${token}` });
  const balance = async (bucket: string) =>
    (await client.query<{ n: number }>(
      "select coalesce(sum(quantity),0)::int as n from stock_balances where organization_id=$1 and variant_id=$2 and bucket=$3",
      [ORG, ids.variant, bucket])).rows[0]!.n;

  beforeAll(async () => {
    await client.connect();
    await client.query("delete from organizations where id = $1", [ORG]);
    await client.query("insert into organizations (id, slug, name) values ($1, 'pr-test', 'PR')", [ORG]);
    redis = new Redis(process.env.REDIS_URL ?? "redis://localhost:6379", { maxRetriesPerRequest: 1 });
    app = buildFullApp(pool, redis, { logger: false });
    await app.ready();
    const uid = randomUUID();
    const email = `owner-${uid}@pr.test`;
    await client.query("insert into users (id, email, password_hash) values ($1, $2, $3)", [uid, email, await argon2Hasher.hash(PASSWORD)]);
    await client.query("insert into memberships (organization_id, user_id, role) values ($1, $2, 'owner')", [ORG, uid]);
    token = (await app.inject({ method: "POST", url: "/v1/auth/login", payload: { email, password: PASSWORD } })).json<{ token: string }>().token;
    const loc = await app.inject({ method: "POST", url: "/v1/locations", headers: as(),
      payload: { type: "warehouse", name: "WH", code: `PR-${randomUUID().slice(0, 4)}` } });
    ids.location = loc.json<{ id: string }>().id;
    ids.bin = `B-${randomUUID().slice(0, 4)}`;
    await client.query("insert into bins (organization_id, location_id, code) values ($1, $2, $3)", [ORG, ids.location, ids.bin]);
    const product = await app.inject({ method: "POST", url: "/v1/products", headers: as(), payload: { nameAr: "جينز", nameEn: "Jeans" } });
    ids.product = product.json<{ id: string }>().id;
    const variant = await app.inject({ method: "POST", url: "/v1/variants", headers: as(), payload: { productId: ids.product, sku } });
    ids.variant = variant.json<{ id: string }>().id;
    await app.inject({ method: "PUT", url: `/v1/variants/${ids.variant}/cost`, headers: as(), payload: { unitCostMinor: 65_000 } });
    const supplier = await app.inject({ method: "POST", url: "/v1/suppliers", headers: as(),
      payload: { name: "Denim Co", leadTimeDays: 10, moq: 1, paymentTermsDays: 0 } });
    ids.supplier = supplier.json<{ id: string }>().id;
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await client.query("delete from organizations where id = $1", [ORG]);
    await client.query("delete from users where email like '%@pr.test'");
    await client.end();
    await pool.end();
    redis?.disconnect();
  });

  it("links products by SKU and reports unknown SKUs", async () => {
    const res = await app.inject({ method: "POST", url: `/v1/suppliers/${ids.supplier}/products`, headers: as(),
      payload: { skus: [sku, "NOPE-1"] } });
    expect(res.json(), res.body).toEqual({ linked: 1, alreadyLinked: 0, notFound: ["NOPE-1"] });
    const again = await app.inject({ method: "POST", url: `/v1/suppliers/${ids.supplier}/products`, headers: as(), payload: { skus: [sku] } });
    expect(again.json()).toMatchObject({ linked: 0, alreadyLinked: 1 });
  });

  it("receiving a PO line puts the goods in quarantine, and a scan releases them to sellable stock", async () => {
    const po = await app.inject({ method: "POST", url: "/v1/purchase-orders", headers: as(),
      payload: { supplierId: ids.supplier, lines: [{ variantId: ids.variant, quantity: 20, unitCostMinor: 65_000 }] } });
    expect(po.statusCode, po.body).toBe(201);
    const poId = po.json<{ id: string }>().id;
    const detail = await app.inject({ method: "GET", url: `/v1/purchase-orders/${poId}`, headers: as() });
    const lineId = detail.json<{ lines: { id: string; sku: string }[] }>().lines[0]!.id;
    expect(detail.json<{ lines: { sku: string }[] }>().lines[0]!.sku).toBe(sku);

    // Awaiting approval: nothing can arrive yet.
    const early = await app.inject({ method: "POST", url: `/v1/purchase-orders/${poId}/lines/${lineId}/receive`,
      headers: as(), payload: { quantity: 20, locationId: ids.location } });
    expect(early.statusCode, early.body).toBe(409);
    const sent = await app.inject({ method: "POST", url: `/v1/purchase-orders/${poId}/transition`, headers: as(),
      payload: { status: "sent" } });
    expect(sent.statusCode, sent.body).toBe(200);

    const noLocation = await app.inject({ method: "POST", url: `/v1/purchase-orders/${poId}/lines/${lineId}/receive`,
      headers: as(), payload: { quantity: 20 } });
    expect(noLocation.statusCode).toBe(422);

    const received = await app.inject({ method: "POST", url: `/v1/purchase-orders/${poId}/lines/${lineId}/receive`,
      headers: as(), payload: { quantity: 20, locationId: ids.location } });
    expect(received.json(), received.body).toMatchObject({ status: "received" });
    expect(await balance("quarantined")).toBe(20);
    expect(await balance("on_hand")).toBe(0);

    const pending = await app.inject({ method: "GET", url: "/v1/receipts/pending-lines", headers: as() });
    const line = pending.json<{ lines: { receiptId: string; lineId: string; sku: string; waiting: number }[] }>()
      .lines.find((l) => l.sku === sku)!;
    expect(line.waiting).toBe(20);
    const release = await app.inject({ method: "POST", url: `/v1/receipts/${line.receiptId}/lines/${line.lineId}/release`,
      headers: as(), payload: { scannedSku: sku, binCode: ids.bin, quantity: 20 } });
    expect(release.statusCode, release.body).toBe(200);
    expect(await balance("quarantined")).toBe(0);
    expect(await balance("on_hand")).toBe(20);

    const over = await app.inject({ method: "POST", url: `/v1/purchase-orders/${poId}/lines/${lineId}/receive`,
      headers: as(), payload: { quantity: 1, locationId: ids.location } });
    // Everything ordered has arrived: the PO is received and takes no more.
    expect(over.statusCode, over.body).toBe(409);
  });
});
