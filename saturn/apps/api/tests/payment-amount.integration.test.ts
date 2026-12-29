import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { createOrderRequestSchema } from "@saturn/contracts";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { OrderEditService } from "../src/contexts/sales/orders/edit-service";
import { PgOrderStore } from "../src/contexts/sales/orders/pg-store";
import { OperixPool } from "../src/infrastructure/supabase/pool";
import { runWithUser } from "../src/infrastructure/supabase/request-context";

const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";

/**
 * Production audit 2026-12-28: 97% of the store's payments were the sum of
 * the items, not what the customer owes. The amount to collect is the
 * order's total, when it is placed and whenever the total changes.
 */
describe.skipIf(process.env.RUN_DB_TESTS !== "1")("the amount to collect is the order's total (DB)", () => {
  const org = randomUUID();
  const agent = randomUUID();
  const variant = randomUUID();
  const client = new Client({ connectionString: databaseUrl });
  const pool = new OperixPool({ connectionString: databaseUrl });
  const store = new PgOrderStore(pool);
  const edits = new OrderEditService(pool);

  // 1,650 of items, 330 off, 75 shipping: the customer pays 1,395.
  const amounts = { subtotalMinor: 132_000, discountMinor: 33_000, shippingMinor: 7_500, taxMinor: 0, totalMinor: 139_500 };
  const place = async (money: typeof amounts | null = amounts) => {
    const request = createOrderRequestSchema.parse({
      customer: { phone: "+201012345678" }, address: { line1: "1 St", governorate: "Cairo" }, payment: { method: "cod" },
      lines: [{ sku: "PAY-1", quantity: 1, unitPriceMinor: 165_000, currency: "EGP" }],
      ...(money ? { amounts: money } : {}),
    });
    return (await store.createOrder(org, request as never, randomUUID(), "h", new Map([["PAY-1", { variantId: variant }]]), "CAI")).order.id;
  };
  const money = async (id: string) =>
    (await client.query(
      `select o.subtotal_minor, o.discount_minor, o.total_minor, p.amount_minor
         from orders o join payments p on p.order_id = o.id where o.id = $1`, [id])).rows[0];

  beforeAll(async () => {
    await client.connect();
    await client.query("insert into organizations (id, slug, name) values ($1, $2, 'Pay')", [org, `pay-${org}`]);
    await client.query("insert into users (id, email) values ($1, $2)", [agent, `${agent}@pay.test`]);
    await client.query("insert into memberships (organization_id, user_id, role) values ($1, $2, 'sales_agent')", [org, agent]);
    const product = randomUUID();
    await client.query("insert into products (id, organization_id, kind, name_ar, name_en) values ($1, $2, 'simple', 'م', 'P')", [product, org]);
    await client.query("insert into variants (id, organization_id, product_id, sku, price_minor) values ($1, $2, $3, 'PAY-1', 165000)", [variant, org, product]);
  });
  beforeEach(() => client.query("delete from orders where organization_id = $1", [org]));
  afterAll(async () => {
    await client.query("delete from organizations where id = $1", [org]);
    await client.query("delete from users where id = $1", [agent]);
    await client.end();
    await pool.end();
  });

  it("is the total with discount and shipping, or the items when no amounts are given", async () => {
    expect(await money(await place())).toMatchObject({ total_minor: 139_500, amount_minor: 139_500 });
    expect(await money(await place(null))).toMatchObject({ total_minor: 165_000, amount_minor: 165_000 });
  });

  it("follows a sales agent's item edit, though they may not write payments", async () => {
    const id = await place();
    await runWithUser(agent, () => edits.editLines(org, id, { lines: [{ sku: "PAY-1", quantity: 2 }] }));
    // 3,300 of items, 330 off, 75 shipping. The subtotal stays after the discount.
    expect(await money(id)).toEqual({ subtotal_minor: 297_000, discount_minor: 33_000, total_minor: 304_500, amount_minor: 304_500 });
  });

  it("follows Shopify's refreshed total, but never rewrites a collected payment", async () => {
    const id = await place();
    await client.query("update orders set total_minor = 100000 where id = $1", [id]);
    expect((await money(id)).amount_minor).toBe(100_000);
    await client.query("update payments set collected_minor = amount_minor where order_id = $1", [id]);
    await client.query("update orders set total_minor = 90000 where id = $1", [id]);
    expect((await money(id)).amount_minor).toBe(100_000);
  });

  it("a refund in Shopify never lowers what the courier must hand over; an item removed before shipping does", async () => {
    const id = await place();
    await client.query("insert into shopify_order_imports (organization_id, order_id, shopify_order_id, status, payload, refunded_minor) values ($1, $2::uuid, $2::uuid::text, 'imported', '{}', 0)", [org, id]);
    await client.query("update orders set total_minor = 100000 where id = $1", [id]);
    expect((await money(id)).amount_minor).toBe(100_000);
    await client.query("update payments set collected_minor = 60000 where order_id = $1", [id]);
    await client.query("update shopify_order_imports set refunded_minor = 50000 where order_id = $1", [id]);
    await client.query("update orders set status = 'shipped', total_minor = 50000 where id = $1", [id]);
    const p = (await client.query("select amount_minor, collected_minor, status from payments where order_id = $1", [id])).rows[0];
    expect(p).toEqual({ amount_minor: 100_000, collected_minor: 60_000, status: "partially_collected" });
  });

  it("before the parcel is made, a lower total lowers the due even after a refund", async () => {
    const id = await place();
    await client.query("insert into shopify_order_imports (organization_id, order_id, shopify_order_id, status, payload, refunded_minor) values ($1, $2::uuid, $2::uuid::text, 'imported', '{}', 1000)", [org, id]);
    await client.query("update orders set total_minor = 20000 where id = $1", [id]);
    expect((await money(id)).amount_minor).toBe(20_000);
    // A parcel that travels already asks for the old amount, whatever the order's status says.
    await client.query("insert into shipments (organization_id, order_id, carrier, tracking_number, status) values ($1, $2, 'bosta', $3, 'in_transit')", [org, id, `R${Date.now()}`]);
    await client.query("update orders set total_minor = 15000 where id = $1", [id]);
    expect((await money(id)).amount_minor).toBe(20_000);
  });

  it("the repair corrects uncollected amounts only, and running it again changes nothing", async () => {
    const sql = readFileSync(fileURLToPath(new URL("../../../supabase/migrations/20261228000300_repair_payment_amounts.sql", import.meta.url)), "utf8");
    const [wrong, collected, refunded, unproven] = [await place(), await place(), await place(), await place()];
    await client.query("update payments set amount_minor = 165000 where organization_id = $1", [org]);
    await client.query("update payments set collected_minor = amount_minor where order_id = $1", [collected]);
    await client.query("insert into shopify_order_imports (organization_id, order_id, shopify_order_id, status, payload, refunded_minor) values ($1, $2::uuid, $2::uuid::text, 'imported', '{}', 500)", [org, refunded]);
    await client.query("update orders set status = 'shipped' where id = $1", [unproven]);
    await client.query("begin");
    try {
      await client.query(sql);
      expect((await money(wrong)).amount_minor).toBe(139_500);
      expect((await money(collected)).amount_minor).toBe(165_000);
      expect((await money(refunded)).amount_minor).toBe(165_000);
      // Shipped, with no shipment to prove it: left for a person.
      expect((await money(unproven)).amount_minor).toBe(165_000);
      // The old amount is kept, so the repair can be undone from the record alone.
      const kept = await client.query("select before, after from audit_log where organization_id = $1 and action = 'payment.amount_repaired'", [org]);
      expect(kept.rows).toMatchObject([{ before: { amountMinor: 165_000 }, after: { amountMinor: 139_500 } }]);
      expect((await client.query(sql)).rowCount).toBe(0);
    } finally {
      await client.query("rollback"); // other tests' rows share this database
    }
  });
});
