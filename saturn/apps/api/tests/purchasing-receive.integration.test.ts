import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import Redis from "ioredis";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { argon2Hasher } from "../src/contexts/platform/auth/passwords";
import { OperixPool } from "../src/infrastructure/supabase/pool";
import { buildFullApp } from "../src/wiring";

/**
 * Purchasing end to end, as found in the wide test: link products to a
 * supplier, get a suggestion priced at the recorded cost, order, receive —
 * and the goods must actually reach stock (incoming, then released to a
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

  it("receiving a PO line makes the goods incoming, and a scan releases them to sellable stock", async () => {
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
    expect(await balance("incoming")).toBe(20);
    expect(await balance("on_hand")).toBe(0);

    const pending = await app.inject({ method: "GET", url: "/v1/receipts/pending-lines", headers: as() });
    const line = pending.json<{ lines: { receiptId: string; lineId: string; sku: string; waiting: number }[] }>()
      .lines.find((l) => l.sku === sku)!;
    expect(line.waiting).toBe(20);
    const release = await app.inject({ method: "POST", url: `/v1/receipts/${line.receiptId}/lines/${line.lineId}/release`,
      headers: as(), payload: { scannedSku: sku, binCode: ids.bin, quantity: 20 } });
    expect(release.statusCode, release.body).toBe(200);
    expect(await balance("incoming")).toBe(0);
    expect(await balance("on_hand")).toBe(20);

    const over = await app.inject({ method: "POST", url: `/v1/purchase-orders/${poId}/lines/${lineId}/receive`,
      headers: as(), payload: { quantity: 1, locationId: ids.location } });
    // Everything ordered has arrived: the PO is received and takes no more.
    expect(over.statusCode, over.body).toBe(409);
  });

  const newPo = async (quantity: number) => {
    const po = await app.inject({ method: "POST", url: "/v1/purchase-orders", headers: as(),
      payload: { supplierId: ids.supplier, lines: [{ variantId: ids.variant, quantity, unitCostMinor: 100 }] } });
    const poId = po.json<{ id: string }>().id;
    await client.query("update purchase_orders set status = 'sent' where id = $1", [poId]);
    const lineId = (await client.query<{ id: string }>("select id from po_lines where po_id = $1", [poId])).rows[0]!.id;
    const receive = (payload: object, key?: string) => app.inject({ method: "POST", url: `/v1/purchase-orders/${poId}/lines/${lineId}/receive`,
      headers: { ...as(), ...(key ? { "idempotency-key": key } : {}) }, payload: { locationId: ids.location, ...payload } });
    const state = async () => (await client.query<{ status: string; received: number; receipts: number }>(
      `select p.status, l.received_qty as received, (select count(*)::int from receipts r where r.po_id = p.id and r.status <> 'voided') as receipts
         from purchase_orders p join po_lines l on l.po_id = p.id where p.id = $1`, [poId])).rows[0]!;
    return { poId, lineId, receive, state };
  };
  const available = async () => (await app.inject({ method: "GET", url: `/v1/inventory/availability?sku=${sku}`, headers: as() }))
    .json<{ total: { onHand: number; incoming: number; availableToPromise: number } }>().total;

  it("goods waiting for a shelf never lower what can be sold", async () => {
    const before = await available();
    expect(before.availableToPromise).toBe(20);
    const po = await newPo(10);
    const { receiptId } = (await po.receive({ quantity: 10 })).json<{ receiptId: string }>();
    expect(await available()).toMatchObject({ onHand: 20, incoming: 10, availableToPromise: 20 });
    const undone = await app.inject({ method: "POST", url: `/v1/receipts/${receiptId}/void`, headers: as(), payload: { reason: "Wrong order" } });
    expect(undone.statusCode, undone.body).toBe(200);
  });

  it("the same request twice, even at once, counts the goods once", async () => {
    const po = await newPo(10);
    const both = await Promise.all([1, 2, 3].map(() => po.receive({ quantity: 4 }, `k-${po.poId}`)));
    expect(both.map((r) => r.statusCode)).toEqual([200, 200, 200]);
    expect(new Set(both.map((r) => r.json<{ receiptId: string }>().receiptId)).size).toBe(1);
    expect(await po.state()).toEqual({ status: "partially_received", received: 4, receipts: 1 });
    expect((await po.receive({ quantity: 5 }, `k-${po.poId}`)).statusCode, "same key, other quantity").toBe(409);

    const receiptId = both[0]!.json<{ receiptId: string }>().receiptId;
    const lineId = (await client.query<{ id: string }>("select id from receipt_lines where receipt_id = $1", [receiptId])).rows[0]!.id;
    const onHand = await balance("on_hand");
    const shelve = (quantity: number, key?: string) => app.inject({ method: "POST", url: `/v1/receipts/${receiptId}/lines/${lineId}/release`,
      headers: { ...as(), ...(key ? { "idempotency-key": key } : {}) }, payload: { scannedSku: sku, binCode: ids.bin, quantity } });
    expect((await Promise.all([1, 2].map(() => shelve(1, `r-${receiptId}`)))).map((r) => r.statusCode)).toEqual([200, 200]);
    expect(await balance("on_hand")).toBe(onHand + 1);
    // Two people shelving the last 3 at once: one of them is refused.
    expect((await Promise.all([shelve(3), shelve(3)])).map((r) => r.statusCode).sort()).toEqual([200, 422]);
    expect(await balance("on_hand")).toBe(onHand + 4);
    expect(await balance("incoming")).toBe(0);
    // Something is on a shelf: the receipt can't be undone any more.
    const undo = await app.inject({ method: "POST", url: `/v1/receipts/${receiptId}/void`, headers: as(), payload: { reason: "too late" } });
    expect(undo.statusCode).toBe(409);
  });

  it("a failure leaves nothing half saved", async () => {
    const po = await newPo(5);
    // The location does not exist: the last write of the step fails.
    expect((await po.receive({ quantity: 5, locationId: randomUUID() })).statusCode).toBeGreaterThanOrEqual(400);
    expect(await po.state()).toEqual({ status: "sent", received: 0, receipts: 0 });
    // The ledger refuses: the shelf, the line and the release go back too.
    const { receiptId } = (await po.receive({ quantity: 5 })).json<{ receiptId: string }>();
    const lineId = (await client.query<{ id: string }>("select id from receipt_lines where receipt_id = $1", [receiptId])).rows[0]!.id;
    await client.query("update stock_movements set reference = 'lost' where reference = $1", [receiptId]);
    const onHand = await balance("on_hand");
    const release = await app.inject({ method: "POST", url: `/v1/receipts/${receiptId}/lines/${lineId}/release`, headers: as(),
      payload: { scannedSku: sku, binCode: ids.bin, quantity: 5 } });
    expect(release.statusCode, release.body).toBe(409);
    expect(await balance("on_hand")).toBe(onHand);
    expect((await client.query("select 1 from receipt_releases where receipt_id = $1", [receiptId])).rowCount).toBe(0);
    await client.query("update stock_movements set reference = $1 where reference = 'lost'", [receiptId]);
    await app.inject({ method: "POST", url: `/v1/receipts/${receiptId}/void`, headers: as(), payload: { reason: "end of test" } });
  });

  it("undoes a receipt once and puts the order back as it was", async () => {
    const po = await newPo(6);
    const { receiptId } = (await po.receive({ quantity: 6 })).json<{ receiptId: string }>();
    expect(await po.state()).toMatchObject({ status: "received", received: 6 });
    const undo = (reason: string) => app.inject({ method: "POST", url: `/v1/receipts/${receiptId}/void`, headers: as(), payload: { reason } });
    expect((await undo(" ")).statusCode).toBe(422);
    expect((await Promise.all([undo("Counted wrong"), undo("Counted wrong")])).map((r) => r.statusCode)).toEqual([200, 200]);
    expect(await po.state()).toEqual({ status: "sent", received: 0, receipts: 0 });
    expect(await balance("incoming")).toBe(0);
    const pending = await app.inject({ method: "GET", url: "/v1/receipts/pending-lines", headers: as() });
    expect(pending.body).not.toContain(receiptId);
    expect((await client.query("select 1 from audit_log where object_id = $1 and action = 'receipt.voided'", [receiptId])).rowCount).toBe(1);
  });

  it("undoing an old receipt the order never counted leaves the order alone", async () => {
    const po = await newPo(5);
    const counted = (await po.receive({ quantity: 5 })).json<{ receiptId: string }>().receiptId;
    const post = (payload: object) => app.inject({ method: "POST", url: "/v1/receipts", headers: as(), payload });
    const line = { variantId: ids.variant, sku, receivedQty: 2 };
    expect((await post({ locationId: ids.location, poId: po.poId, lines: [line] })).statusCode).toBe(422);
    expect((await post({ locationId: ids.location, lines: "x" })).statusCode).toBe(422);
    expect((await post({ locationId: randomUUID(), lines: [line] })).statusCode).toBe(400);
    const made = await post({ locationId: ids.location, lines: [line] });
    expect(made.statusCode, made.body).toBe(201);
    const direct = made.json<{ receipt: { id: string } }>().receipt.id;
    // As an older version saved it: named the order, counted nothing.
    await client.query("update receipts set po_id = $2 where id = $1", [direct, po.poId]);
    const undo = (id: string) => app.inject({ method: "POST", url: `/v1/receipts/${id}/void`, headers: as(), payload: { reason: "Entered twice" } });
    expect((await undo(direct)).statusCode).toBe(200);
    expect(await po.state()).toMatchObject({ received: 5 });
    // An older receipt without the line's link that the order did count is taken off it.
    await client.query("update receipt_lines set po_line_id = null where receipt_id = $1", [counted]);
    expect((await undo(counted)).statusCode).toBe(200);
    expect(await po.state()).toMatchObject({ received: 0 });
  });

  it("shelves goods received before the change, which wait in the old bucket", async () => {
    const po = await newPo(3);
    const { receiptId } = (await po.receive({ quantity: 3 })).json<{ receiptId: string }>();
    await client.query("update stock_movements set bucket = 'quarantined' where reference = $1", [receiptId]);
    await client.query("update stock_balances set quantity = quantity - 3 where variant_id = $1 and bucket = 'incoming'", [ids.variant]);
    await client.query(`insert into stock_balances (organization_id, variant_id, location_id, bucket, quantity) values ($1, $2, $3, 'quarantined', 3)`,
      [ORG, ids.variant, ids.location]);
    const lineId = (await client.query<{ id: string }>("select id from receipt_lines where receipt_id = $1", [receiptId])).rows[0]!.id;
    const release = await app.inject({ method: "POST", url: `/v1/receipts/${receiptId}/lines/${lineId}/release`, headers: as(),
      payload: { scannedSku: sku, binCode: ids.bin, quantity: 3 } });
    expect(release.statusCode, release.body).toBe(200);
    expect(await balance("quarantined")).toBe(0);
  });

  it("the migration moves what waits today, once, and never more than the bucket holds", async () => {
    const po = await newPo(9);
    const one = (await po.receive({ quantity: 4 })).json<{ receiptId: string }>().receiptId;
    const two = (await po.receive({ quantity: 5 })).json<{ receiptId: string }>().receiptId;
    // As the old version saved them; 2 units were taken out of the bucket by hand since.
    await client.query("update stock_movements set bucket = 'quarantined' where reference = any($1)", [[one, two]]);
    await client.query("update stock_balances set quantity = case bucket when 'incoming' then 0 else 7 end where variant_id = $1 and bucket in ('incoming', 'quarantined')", [ids.variant]);
    const file = new URL("../../../supabase/migrations/20270103000100_incoming_goods.sql", import.meta.url);
    const sql = readFileSync(file, "utf8");
    const move = sql.slice(sql.indexOf("with waiting as"));
    await client.query(move);
    expect([await balance("incoming"), await balance("quarantined")]).toEqual([4, 3]);
    await client.query(move);
    expect([await balance("incoming"), await balance("quarantined")]).toEqual([4, 3]);
    await client.query("update stock_balances set quantity = 0 where variant_id = $1 and bucket in ('incoming', 'quarantined')", [ids.variant]);
  });

  it("nobody adjusts incoming goods by hand", async () => {
    const res = await app.inject({ method: "POST", url: "/v1/inventory/movements", headers: as(),
      payload: { variantId: ids.variant, locationId: ids.location, bucket: "incoming", delta: 1, reason: "test" } });
    expect(res.statusCode, res.body).toBeGreaterThanOrEqual(400);
    expect(await balance("incoming")).toBe(0);
  });

  it("spreads the landed cost once, gives the first line its share, and a manager may do it and see suppliers", async () => {
    const po = await app.inject({ method: "POST", url: "/v1/purchase-orders", headers: as(),
      payload: { supplierId: ids.supplier, lines: [1, 3, 6].map((quantity) => ({ variantId: ids.variant, quantity, unitCostMinor: 100 })) } });
    const poId = po.json<{ id: string }>().id;
    const url = `/v1/purchase-orders/${poId}/landed-cost`;
    const login = async (role: string) => {
      const uid = randomUUID();
      const email = `${role}-${uid}@pr.test`;
      await client.query("insert into users (id, email, password_hash) values ($1, $2, $3)", [uid, email, await argon2Hasher.hash(PASSWORD)]);
      await client.query("insert into memberships (organization_id, user_id, role) values ($1, $2, $3)", [ORG, uid, role]);
      const res = await app.inject({ method: "POST", url: "/v1/auth/login", payload: { email, password: PASSWORD } });
      return { authorization: `Bearer ${res.json<{ token: string }>().token}` };
    };
    const manager = await login("manager");
    const viewer = await login("viewer");
    const payload = { freightMinor: 700, dutiesMinor: 300 };

    expect((await app.inject({ method: "POST", url, headers: manager, payload })).statusCode, "nothing received yet").toBe(409);
    await client.query("update po_lines set received_qty = quantity where organization_id = $1 and po_id = $2", [ORG, poId]);
    expect((await app.inject({ method: "POST", url, headers: viewer, payload })).statusCode).toBe(403);
    expect((await app.inject({ method: "POST", url, headers: manager, payload: { freightMinor: -5 } })).statusCode).toBe(400);

    const saves = await Promise.all([1, 2, 3].map(() => app.inject({ method: "POST", url, headers: manager, payload })));
    expect(saves.map((r) => r.statusCode)).toEqual([200, 200, 200]);
    const saved = await client.query<{ quantity: number; cost: number }>(
      `select l.quantity, c.allocated_cost_minor as cost from landed_costs c join po_lines l on l.id = c.po_line_id
        where c.organization_id = $1 and c.po_id = $2 order by l.quantity`, [ORG, poId]);
    expect(saved.rows).toEqual([{ quantity: 1, cost: 100 }, { quantity: 3, cost: 300 }, { quantity: 6, cost: 600 }]);

    const list = await app.inject({ method: "GET", url: "/v1/suppliers", headers: manager });
    expect(list.json<{ suppliers: { name: string }[] }>().suppliers.map((s) => s.name)).toContain("Denim Co");
    await client.query("update suppliers set contact_phone = '+201000000077' where organization_id = $1", [ORG]);
    expect((await app.inject({ method: "GET", url: "/v1/suppliers", headers: as() })).body).toContain("+201000000077");
    expect((await app.inject({ method: "GET", url: "/v1/suppliers", headers: manager })).body).not.toContain("+201000000077");

    // Goods bought for nothing: shared by quantity, not refused as "not received".
    await client.query("update po_lines set unit_cost_minor = 0 where organization_id = $1 and po_id = $2", [ORG, poId]);
    const free = await app.inject({ method: "POST", url, headers: manager, payload });
    expect(free.json<{ allocations: { allocatedCostMinor: number }[] }>().allocations.map((a) => a.allocatedCostMinor).sort((a, b) => a - b)).toEqual([100, 300, 600]);
    expect((await app.inject({ method: "GET", url: "/v1/suppliers", headers: viewer })).statusCode).toBe(403);
  });

  it("refuses the one-step exchange, which used to answer done without holding stock", async () => {
    const res = await app.inject({ method: "POST", url: "/v1/exchanges", headers: as(), payload: { orderId: randomUUID() } });
    expect(res.statusCode).toBe(409);
    expect(res.json<{ type: string }>().type).toContain("exchanges-not-available");
  });
});
