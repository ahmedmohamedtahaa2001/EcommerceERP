import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ShopifyOrderSync } from "../src/contexts/integration/integrations/shopify/order-sync";
import { OperixPool } from "../src/infrastructure/supabase/pool";

/**
 * A Shopify cancel of an order SATURN already dispatched cannot be applied:
 * it opens an exception for a person. That insert must satisfy the table
 * (`due_at` is required). When it did not, the error failed the whole orders
 * step on every sync (live, 2026-12-19).
 */
const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";
const tenantId = "00000000-0000-4000-8000-00000000d701";

describe.skipIf(!runDbTests)("Shopify order status pull: cancelled after dispatch (DB)", () => {
  const pool = new OperixPool({ connectionString: databaseUrl });
  const client = new Client({ connectionString: databaseUrl });
  const orderId = randomUUID();
  const sync = new ShopifyOrderSync(
    pool,
    {} as never,
    { updateStatus: async () => undefined } as never,
    { releaseForOrder: async () => undefined } as never,
  );

  async function cleanup() {
    for (const table of ["exceptions", "shopify_order_imports", "orders", "addresses", "customers"]) {
      await client.query(`delete from ${table} where organization_id = $1`, [tenantId]);
    }
  }

  beforeAll(async () => {
    await client.connect();
    await cleanup();
    await client.query("delete from organizations where id = $1", [tenantId]);
    await client.query("insert into organizations (id, slug, name) values ($1, 'flag-test', 'flag-test')", [tenantId]);
    const customer = randomUUID();
    const address = randomUUID();
    await client.query(`insert into customers (id, organization_id, phone, full_name) values ($1, $2, '+201012345679', 'C')`, [customer, tenantId]);
    await client.query(`insert into addresses (id, organization_id, customer_id, line1) values ($1, $2, $3, 'x')`, [address, tenantId, customer]);
    await client.query(
      `insert into orders (id, organization_id, order_number, customer_id, address_id, status) values ($1, $2, 'FL-1', $3, $4, 'shipped')`,
      [orderId, tenantId, customer, address],
    );
    await client.query(
      `insert into shopify_order_imports (organization_id, shopify_order_id, status, payload, order_id) values ($1, '888', 'imported', '{}', $2)`,
      [tenantId, orderId],
    );
  });

  afterAll(async () => {
    await cleanup();
    await client.query("delete from organizations where id = $1", [tenantId]);
    await client.end();
    await pool.end();
  });

  const cancelled = { cancelledAt: "2026-12-19T15:00:00Z", displayFulfillmentStatus: "FULFILLED", fulfillments: [] };

  it("opens one exception with a due time instead of failing, and keeps the order as it is", async () => {
    await expect(sync.applyPull(tenantId, "888", cancelled as never)).resolves.toBeNull();
    // A second pull of the same state adds nothing.
    await sync.applyPull(tenantId, "888", cancelled as never);
    const rows = await client.query<{ reason_code: string; due_at: Date; status: string }>(
      `select reason_code, due_at, status from exceptions where organization_id = $1 and order_id = $2`,
      [tenantId, orderId],
    );
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0]).toMatchObject({ reason_code: "SHOPIFY_CANCELLED_AFTER_DISPATCH", status: "open" });
    expect(rows.rows[0]!.due_at.getTime()).toBeGreaterThan(Date.now());
    const order = await client.query<{ status: string }>(`select status from orders where id = $1`, [orderId]);
    expect(order.rows[0]!.status).toBe("shipped");
  });
});
