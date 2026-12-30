import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { ClaimService } from "../src/contexts/fulfillment/returns/claim-service";
import { ReturnsService, type InspectionResult } from "../src/contexts/fulfillment/returns/service";
import { PgStockStore } from "../src/contexts/inventory/stock/pg-store";
import { StockService } from "../src/contexts/inventory/stock/service";
import { OperixPool } from "../src/infrastructure/supabase/pool";

/**
 * A returned parcel is inspected unit by unit, and only sellable units go
 * back on the shelf. Design: docs/architecture/ORDER_FULFILLMENT_LIFECYCLE.md §8.
 */
const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";

describe.skipIf(process.env.RUN_DB_TESTS !== "1")("Return inspection (DB)", () => {
  const client = new Client({ connectionString: databaseUrl });
  const pool = new OperixPool({ connectionString: databaseUrl });
  const clock = { now: () => new Date() };
  const store = new PgStockStore(pool);
  const stock = new StockService({ store, transactions: store, clock } as never);
  const returns = new ReturnsService({ pool, stock, clock });
  const org = randomUUID();
  const [product, variant, location] = [randomUUID(), randomUUID(), randomUUID()];
  let customer = "";
  let orderId = "";
  let line = "";

  const onHand = async (bucket = "on_hand") =>
    Number((await client.query(
      "select coalesce(sum(quantity), 0) as n from stock_balances where organization_id = $1 and variant_id = $2 and bucket = $3",
      [org, variant, bucket])).rows[0].n);
  const movements = async (id: string) =>
    (await client.query("select delta, reason, bucket from stock_movements where organization_id = $1 and reference = $2", [org, id])).rows;
  const setStatus = (id: string, status: string) => client.query("update returns set status = $2 where id = $1", [id, status]);
  const found = (outcome: InspectionResult["outcome"], quantity: number): InspectionResult => ({
    orderLineId: line, outcome, quantity, locationId: outcome === "sellable" ? location : null,
    cause: outcome === "damaged" || outcome === "rejected" ? "courier" : null,
  });
  /** A customer return of `quantity` units, already received. */
  const received = async (quantity: number) => {
    const r = await returns.createReturn(org, { orderId, reasonCode: "too_small", lines: [{ orderLineId: line, quantity }] });
    await setStatus(r.id, "received");
    return r.id;
  };

  beforeAll(async () => {
    await client.connect();
    await client.query("insert into organizations (id, slug, name) values ($1, $2, 'Returns')", [org, `ret-${org}`]);
    customer = (await client.query("insert into customers (organization_id, phone, full_name) values ($1, '+201000000300', 'Mona') returning id", [org])).rows[0].id;
    await client.query("insert into products (id, organization_id, name_ar, name_en, status) values ($1, $2, 'قميص', 'Shirt', 'active')", [product, org]);
    await client.query("insert into variants (id, organization_id, product_id, sku, price_minor, currency) values ($1, $2, $3, 'RET-1', 10000, 'EGP')", [variant, org, product]);
    await client.query("insert into locations (id, organization_id, type, code, name) values ($1, $2, 'warehouse', 'MAIN', 'Main')", [location, org]);
  });
  beforeEach(async () => {
    orderId = randomUUID();
    await client.query(
      `insert into orders (id, organization_id, order_number, customer_id, status, currency, subtotal_minor, total_minor)
       values ($1, $2, $3, $4, 'delivered', 'EGP', 30000, 30000)`, [orderId, org, `R-${orderId.slice(0, 8)}`, customer]);
    line = (await client.query(
      "insert into order_lines (organization_id, order_id, variant_id, sku, quantity, unit_price_minor, currency) values ($1, $2, $3, 'RET-1', 3, 10000, 'EGP') returning id",
      [org, orderId, variant])).rows[0].id;
  });
  afterAll(async () => {
    await client.query("delete from stock_movements where organization_id = $1", [org]);
    await client.query("delete from organizations where id = $1", [org]);
    await client.end();
    await pool.end();
  });

  it("puts back only the sellable units of a split parcel", async () => {
    const id = await received(3);
    const [before, damagedBefore] = [await onHand(), await onHand("damaged")];
    const result = await returns.inspect(org, id, [found("sellable", 1), found("damaged", 1), found("rejected", 1)], null);
    expect(result).toMatchObject({ status: "dispositioned", restocked: 1, awaitingRepair: 0 });
    expect(await onHand()).toBe(before + 1);
    // "damaged" is subtracted from what can be sold, so it must stay untouched.
    expect(await onHand("damaged")).toBe(damagedBefore);
    expect(await movements(id)).toEqual([{ delta: 1, reason: "RETURN_RESTOCK", bucket: "on_hand" }]);
  });

  it("changes nothing when the same inspection is sent twice, even at once", async () => {
    const id = await received(2);
    const before = await onHand();
    const send = () => returns.inspect(org, id, [found("sellable", 2)], null);
    const results = await Promise.allSettled([send(), send()]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    await expect(send()).rejects.toThrow("already inspected");
    expect(await onHand()).toBe(before + 2);
  });

  it("keeps the return open for units that need repair, then decides them", async () => {
    const id = await received(3);
    const before = await onHand();
    expect(await returns.inspect(org, id, [found("sellable", 1), found("needs_repair", 2)], null))
      .toMatchObject({ status: "inspected", restocked: 1, awaitingRepair: 2 });
    await expect(returns.inspect(org, id, [found("needs_repair", 2)], null)).rejects.toThrow("already went for repair");
    await expect(returns.inspect(org, id, [found("sellable", 3)], null)).rejects.toThrow("2 unit(s) to decide, 3 given");
    expect(await returns.inspect(org, id, [found("sellable", 1), found("damaged", 1)], null)).toMatchObject({ status: "dispositioned" });
    expect(await onHand()).toBe(before + 2);
  });

  it("refuses quantities that don't add up, unknown outcomes and other lines, and saves nothing", async () => {
    const id = await received(3);
    const before = await onHand();
    await expect(returns.inspect(org, id, [found("sellable", 2)], null)).rejects.toThrow("3 unit(s) to decide, 2 given");
    await expect(returns.inspect(org, id, [found("restock" as never, 3)], null)).rejects.toThrow("outcome must be");
    await expect(returns.inspect(org, id, [{ ...found("sellable", 3), locationId: null }], null)).rejects.toThrow("Choose a location");
    await expect(returns.inspect(org, id, [found("sellable", 3), { ...found("damaged", 1), orderLineId: randomUUID() }], null)).rejects.toThrow("not part of this return");
    // A location that doesn't exist fails after the first row is written: all of it is undone.
    await expect(returns.inspect(org, id, [found("damaged", 1), { ...found("sellable", 2), locationId: randomUUID() }], null)).rejects.toThrow();
    expect((await returns.getReturn(org, id)).inspections).toEqual([]);
    expect(await onHand()).toBe(before);
  });

  it("can't be finished without an inspection, or inspected before it arrives", async () => {
    const r = await returns.createReturn(org, { orderId, reasonCode: "quality", lines: [{ orderLineId: line, quantity: 1 }] });
    await expect(returns.inspect(org, r.id, [found("sellable", 1)], null)).rejects.toThrow("Receive the parcel");
    await setStatus(r.id, "inspected");
    await expect(returns.transition(org, r.id, "dispositioned")).rejects.toThrow("Cannot move");
  });

  it("receives a refused parcel once, with every unit and no refund amount", async () => {
    await expect(returns.receiveRefused(org, orderId)).rejects.toThrow("refused");
    await client.query("update orders set status = 'returned_to_sender' where id = $1", [orderId]);
    const settled = await Promise.allSettled([returns.receiveRefused(org, orderId), returns.receiveRefused(org, orderId)]);
    const ok = settled.filter((s) => s.status === "fulfilled");
    expect(ok).toHaveLength(1);
    const id = (ok[0] as PromiseFulfilledResult<{ id: string }>).value.id;
    expect(await returns.getReturn(org, id)).toMatchObject({ status: "received", amountMinor: 0, lines: [{ quantity: 3, sku: "RET-1" }] });
    const before = await onHand();
    await returns.inspect(org, id, [found("sellable", 3)], null);
    expect(await onHand()).toBe(before + 3);
  });

  it("receives what isn't on another return, also after the order was closed", async () => {
    await returns.createReturn(org, { orderId, reasonCode: "quality", lines: [{ orderLineId: line, quantity: 1 }] });
    await client.query("update orders set status = 'closed' where id = $1", [orderId]);
    await expect(returns.receiveRefused(org, orderId)).rejects.toThrow("refused");
    await client.query("insert into order_events (organization_id, order_id, event_type, from_status, to_status) values ($1, $2, 'status_changed', 'shipped', 'returned_to_sender')", [org, orderId]);
    const { id } = await returns.receiveRefused(org, orderId);
    expect(await returns.getReturn(org, id)).toMatchObject({ refundedInShopify: false, lines: [{ quantity: 2 }] });
    await expect(returns.receiveRefused(org, orderId)).rejects.toThrow("already received");
    await client.query("insert into shopify_order_imports (organization_id, shopify_order_id, status, payload, order_id, refunded_minor) values ($1, $2, 'imported', '{}', $3, 500)", [org, `R-${orderId}`, orderId]);
    expect((await returns.getReturn(org, id)).refundedInShopify).toBe(true);
  });

  describe("who caused it, and the claim (G17)", () => {
    const claims = new ClaimService(pool);
    const shipped = () =>
      client.query("insert into shipments (organization_id, order_id, carrier, tracking_number, status) values ($1, $2, 'bosta', $3, 'delivered')", [org, orderId, `T-${orderId.slice(0, 8)}`]);
    const open = (extra = {}) => claims.create(org, { orderId, type: "damaged", description: "Box crushed", amountMinor: null, returnId: null, ...extra }, null);

    it("asks for the cause of every damaged or rejected unit, and saves nothing without it", async () => {
      const id = await received(2);
      for (const cause of [null, "nobody" as never]) {
        await expect(returns.inspect(org, id, [found("sellable", 1), { ...found("damaged", 1), cause }], null)).rejects.toMatchObject({ code: "inspect-cause" });
      }
      expect((await returns.getReturn(org, id)).inspections).toEqual([]);
      await returns.inspect(org, id, [{ ...found("sellable", 1), cause: "courier" }, { ...found("rejected", 1), cause: "customer" }], null);
      expect((await returns.getReturn(org, id)).inspections.map((i) => [i.outcome, i.cause]).sort()).toEqual([["rejected", "customer"], ["sellable", null]]);
      expect((await claims.overview(org)).toOpen.some((t) => t.orderId === orderId)).toBe(false);
    });

    it("courier damage waits for a claim until one is made, once", async () => {
      await shipped();
      const id = await received(2);
      await returns.inspect(org, id, [found("damaged", 2)], null);
      expect((await claims.overview(org)).toOpen.find((t) => t.returnId === id)).toMatchObject({ units: 2, carrier: "bosta" });
      const both = await Promise.allSettled([open({ returnId: id }), open({ returnId: id })]);
      expect(both.map((b) => b.status).sort()).toEqual(["fulfilled", "rejected"]);
      await expect(open()).rejects.toMatchObject({ code: "claim-exists" });
      expect((await claims.overview(org)).toOpen.some((t) => t.returnId === id)).toBe(false);
      expect((await open({ type: "lost" })).status).toBe("open");
    });

    it("goes one step at a time, each with what makes it true, and books no money", async () => {
      await shipped();
      const claim = await open();
      const go = (to: string, amountMinor: number | null = null, answer = "") => claims.step(org, claim.id, { to, amountMinor, answer });
      await expect(go("accepted", 5000)).rejects.toMatchObject({ code: "claim-moved" });
      await expect(go("sent")).rejects.toMatchObject({ code: "claim-amount" });
      await expect(go("sent", 0)).rejects.toMatchObject({ code: "claim-amount" });
      expect((await go("sent", 9000)).claim).toMatchObject({ status: "sent", claimedMinor: 9000, currency: "EGP" });
      await expect(go("refused")).rejects.toMatchObject({ code: "claim-reason" });
      const both = await Promise.allSettled([go("accepted", 5000), go("refused", null, "too late")]);
      expect(both.filter((b) => b.status === "fulfilled")).toHaveLength(1);
      await expect(go("dropped", null, "changed my mind")).rejects.toMatchObject({ code: "claim-moved" });
      expect((await client.query("select 1 from payments where order_id = $1", [orderId])).rows).toEqual([]);
      expect((await client.query("select 1 from courier_payouts where organization_id = $1", [org])).rows).toEqual([]);
    });

    it("needs a parcel that was with a courier, and finds the order by number", async () => {
      await expect(open()).rejects.toMatchObject({ code: "claim-no-parcel" });
      await shipped();
      const number = (await client.query("select order_number from orders where id = $1", [orderId])).rows[0].order_number as string;
      expect(await open({ orderId: number, type: "lost" })).toMatchObject({ orderId, carrier: "bosta" });
      await expect(open({ orderId: "nope" })).rejects.toMatchObject({ code: "claim-order" });
    });
  });
});
