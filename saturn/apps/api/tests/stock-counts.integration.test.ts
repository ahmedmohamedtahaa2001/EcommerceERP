import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { classify, StockCountService } from "../src/contexts/inventory/inventory/count-service";
import { PgStockStore } from "../src/contexts/inventory/stock/pg-store";
import { StockService } from "../src/contexts/inventory/stock/service";
import { OperixPool } from "../src/infrastructure/supabase/pool";
import { runWithUser } from "../src/infrastructure/supabase/request-context";
import { addTestMember, removeTestMembers } from "./helpers/act-as";

/** G14: blind count, somebody else approves, the stock is corrected once. */
const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";
const ORG = "00000000-0000-4000-8000-0000000a1401";

describe("count classes", () => {
  it("the items holding most of the purchase value are counted more often", () => {
    const classes = classify([
      { variantId: "small", valueMinor: 40 }, { variantId: "big", valueMinor: 850 },
      { variantId: "mid", valueMinor: 110 }, { variantId: "none", valueMinor: 0 },
    ]);
    expect(Object.fromEntries(classes)).toEqual({ big: "A", mid: "B", small: "C", none: "C" });
  });
  it("one item with value is A, and with no purchases all are C", () => {
    expect(classify([{ variantId: "only", valueMinor: 5 }]).get("only")).toBe("A");
    expect(classify([{ variantId: "x", valueMinor: 0 }]).get("x")).toBe("C");
  });
});

describe.skipIf(!runDbTests)("stock counts", () => {
  const client = new Client({ connectionString: databaseUrl });
  const pool = new OperixPool({ connectionString: databaseUrl });
  const store = new PgStockStore(pool);
  const stock = new StockService({ store, transactions: store, clock: { now: () => new Date() } });
  const counts = new StockCountService({ pool, stock });
  let place: string, shopPlace: string, product: string;
  const people = {} as Record<"owner" | "supervisor" | "picker", string>;
  const as = <T>(who: keyof typeof people, work: (actor: { type: "user"; id: string }) => Promise<T>) =>
    runWithUser(people[who], () => work({ type: "user", id: people[who] }));

  /** Warehouse people see only the locations they are assigned to. */
  const assign = async (at: string) => {
    for (const user of [people.supervisor, people.picker]) {
      await client.query("insert into user_locations (organization_id, user_id, location_id) values ($1, $2, $3)", [ORG, user, at]);
    }
  };
  const item = async (onHand: number, at = place) => {
    const id = randomUUID();
    const sku = `CNT-${id.slice(0, 8)}`;
    await client.query("insert into variants (id, organization_id, product_id, sku) values ($1, $2, $3, $4)", [id, ORG, product, sku]);
    if (onHand > 0) await move(id, onHand, "FOUND", at);
    return { id, sku };
  };
  const move = (variantId: string, delta: number, reason: string, at = place) =>
    as("owner", (actor) => stock.recordMovement({ variantId, locationId: at, bucket: "on_hand", delta, reason }, ORG, actor));
  const onHand = async (variantId: string) =>
    (await client.query("select quantity from stock_balances where variant_id = $1 and bucket = 'on_hand'", [variantId])).rows[0]?.quantity ?? 0;
  const counted = async (sku: string, qty: number, at = place) => {
    const open = await as("picker", () => counts.add(ORG, at, sku));
    return as("picker", (actor) => counts.submit(ORG, open.id, qty, actor));
  };

  beforeAll(async () => {
    await client.connect();
    await client.query("delete from organizations where id = $1", [ORG]);
    await client.query("insert into organizations (id, slug, name) values ($1, 'count-test', 'C')", [ORG]);
    people.owner = await addTestMember(client, ORG, "owner");
    people.supervisor = await addTestMember(client, ORG, "warehouse_supervisor");
    people.picker = await addTestMember(client, ORG, "warehouse");
    place = (await client.query("insert into locations (organization_id, code, name, type) values ($1, 'MAIN', 'Main', 'warehouse') returning id", [ORG])).rows[0].id;
    shopPlace = (await client.query("insert into locations (organization_id, code, name, type) values ($1, 'SHOPIFY-9', 'Shop', 'warehouse') returning id", [ORG])).rows[0].id;
    await assign(place);
    await assign(shopPlace);
    product = (await client.query("insert into products (organization_id, name_ar, name_en, status) values ($1, 'منتج', 'Item', 'active') returning id", [ORG])).rows[0].id;
  });
  afterAll(async () => {
    await client.query("delete from organizations where id = $1", [ORG]);
    await removeTestMembers(client);
    await client.end();
    await pool.end();
  });

  it("hides the system's number until the count is saved, then says who counted", async () => {
    const { sku } = await item(10);
    const open = await as("picker", () => counts.add(ORG, place, sku));
    expect(open).toMatchObject({ status: "open", stockQty: null, variance: null, countedQty: null });
    await expect(as("picker", () => counts.add(ORG, place, sku))).rejects.toMatchObject({ code: "count-already-open" });
    const saved = await as("picker", (actor) => counts.submit(ORG, open.id, 8, actor));
    expect(saved).toMatchObject({ status: "counted", stockQty: 10, variance: -2, countedById: people.picker });
    await expect(as("picker", (actor) => counts.submit(ORG, open.id, 9, actor))).rejects.toMatchObject({ code: "count-not-open" });
  });

  it("a sale between the count and the approval is not undone", async () => {
    const { id, sku } = await item(10);
    const count = await counted(sku, 9);
    await move(id, -3, "ORDER_SHIPPED");
    const list = await as("supervisor", () => counts.list(ORG, { status: "counted" }));
    expect(list.canApprove).toBe(true);
    expect(list.counts.find((c) => c.id === count.id)).toMatchObject({ variance: -1, movedSince: -3 });
    const done = await as("supervisor", (actor) => counts.approve(ORG, count.id, actor));
    expect(done).toMatchObject({ variance: -1, replayed: false, count: { status: "adjusted" } });
    expect(await onHand(id)).toBe(6);
  });

  it("two approvals at the same moment correct the stock once", async () => {
    const { id, sku } = await item(5);
    const count = await counted(sku, 7);
    const both = await Promise.all([
      as("owner", (actor) => counts.approve(ORG, count.id, actor)),
      as("supervisor", (actor) => counts.approve(ORG, count.id, actor)),
    ]);
    expect(both.map((b) => b.replayed).sort()).toEqual([false, true]);
    expect(await onHand(id)).toBe(7);
    const moves = await client.query("select delta from stock_movements where variant_id = $1 and reason = 'COUNT_VARIANCE'", [id]);
    expect(moves.rows).toEqual([{ delta: 2 }]);
  });

  it("nobody approves their own count, and a picker approves none", async () => {
    const { id, sku } = await item(5);
    const open = await as("owner", () => counts.add(ORG, place, sku));
    await as("owner", (actor) => counts.submit(ORG, open.id, 1, actor));
    await expect(as("owner", (actor) => counts.approve(ORG, open.id, actor))).rejects.toMatchObject({ code: "count-own" });
    await expect(as("picker", (actor) => counts.approve(ORG, open.id, actor))).rejects.toMatchObject({ code: "count-approve-right" });
    await expect(counts.approve(ORG, open.id, null)).rejects.toMatchObject({ code: "count-approve-right" });
    expect((await as("picker", () => counts.list(ORG))).canApprove).toBe(false);
    expect(await onHand(id)).toBe(5);
  });

  it("never pushes stock below zero, and a recount keeps the first one", async () => {
    const { id, sku } = await item(10);
    const count = await counted(sku, 4);
    await move(id, -8, "ORDER_SHIPPED");
    await expect(as("supervisor", (actor) => counts.approve(ORG, count.id, actor))).rejects.toMatchObject({ code: "count-outdated" });
    const { rejected, again } = await as("supervisor", (actor) => counts.recount(ORG, count.id, "stock moved a lot", actor));
    expect(rejected).toMatchObject({ status: "rejected", countedQty: 4, rejectReason: "stock moved a lot" });
    expect(again).toMatchObject({ status: "open", countedQty: null });
    expect(await onHand(id)).toBe(2);
  });

  it("a matching count moves nothing", async () => {
    const { id, sku } = await item(3);
    const count = await counted(sku, 3);
    expect(await as("supervisor", (actor) => counts.approve(ORG, count.id, actor))).toMatchObject({ variance: 0, count: { status: "approved" } });
    expect((await client.query("select 1 from stock_movements where variant_id = $1 and reason = 'COUNT_VARIANCE'", [id])).rows).toEqual([]);
  });

  it("at a Shopify location the correction waits in the queue for Shopify", async () => {
    const { id, sku } = await item(6, shopPlace);
    const count = await counted(sku, 5, shopPlace);
    await client.query(
      `insert into shopify_connections (organization_id, shop_domain, webhook_secret, active, auth_type, client_id, client_secret)
       values ($1, 'count-test.myshopify.com', '', true, 'dev_dashboard', 'client-id', 'secret')`, [ORG]);
    await client.query("delete from shopify_pending_writes where organization_id = $1", [ORG]);
    await as("supervisor", (actor) => counts.approve(ORG, count.id, actor));
    const queued = await client.query("select kind, entity_id, detail ->> 'delta' as delta from shopify_pending_writes where organization_id = $1", [ORG]);
    expect(queued.rows).toEqual([{ kind: "stock", entity_id: id, delta: "-1" }]);
  });

  it("opens only what is due, a limited number, and not twice", async () => {
    const spot = (await client.query("insert into locations (organization_id, code, name, type) values ($1, 'DUE', 'Due', 'warehouse') returning id", [ORG])).rows[0].id as string;
    await expect(as("picker", () => counts.generate(ORG, spot))).rejects.toMatchObject({ code: "count-location" });
    await assign(spot);
    const items = [await item(1, spot), await item(1, spot), await item(1, spot)];
    await item(0, spot);
    expect(await as("picker", () => counts.generate(ORG, spot, 2))).toEqual({ created: 2, stillDue: 1 });
    expect(await as("picker", () => counts.generate(ORG, spot, 50))).toEqual({ created: 1, stillDue: 0 });
    expect(await as("picker", () => counts.generate(ORG, spot, 50))).toEqual({ created: 0, stillDue: 0 });
    // Counted and approved today: not due. Counted 91 days ago: due again.
    const { counts: list } = await as("picker", () => counts.list(ORG, { locationId: spot }));
    for (const c of list) {
      await as("picker", (actor) => counts.submit(ORG, c.id, 1, actor));
      await as("owner", (actor) => counts.approve(ORG, c.id, actor));
    }
    expect((await as("picker", () => counts.generate(ORG, spot))).created).toBe(0);
    await client.query("update cycle_counts set counted_at = now() - interval '91 days' where variant_id = $1", [items[0]!.id]);
    expect((await as("picker", () => counts.generate(ORG, spot))).created).toBe(1);
  });
});
