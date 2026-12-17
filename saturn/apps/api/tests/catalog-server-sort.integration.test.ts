import { randomUUID } from "node:crypto";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PgProductStore } from "../src/contexts/catalog/catalog/pg-store";
import { runAsServer } from "../src/infrastructure/supabase/request-context";

const databaseUrl = process.env.DATABASE_URL;
const runDbTests = process.env.RUN_DB_TESTS === "1" && databaseUrl !== undefined;
const tenantId = "00000000-0000-4000-8000-00000000a0e3";

describe.skipIf(!runDbTests)("Catalog sorted and summarised on the server (DB)", () => {
  const pool = new Pool({ connectionString: databaseUrl });
  const client = new Client({ connectionString: databaseUrl });
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    await client.connect();
    await client.query("delete from organizations where id = $1", [tenantId]);
    await client.query("insert into organizations (id, slug, name) values ($1, 'cat-sort', 'cat-sort')", [tenantId]);
    const customerId = randomUUID();
    await client.query(`insert into customers (id, organization_id, phone) values ($1, $2, '+201000000777')`, [customerId, tenantId]);
    // name, status, brand, tags, minutes ago created, [units sold, unit price, order status]
    const seed: Array<[string, string, string | null, string[], number, Array<[number, number, string]>]> = [
      ["Bravo", "active", "Je-X", ["summer"], 30, [[5, 100, "delivered"]]],
      ["alpha", "active", "Je-X", ["summer", "linen"], 20, [[1, 1000, "delivered"], [9, 100, "cancelled"]]],
      ["Charlie", "draft", "Other", [], 10, []],
      ["Delta", "archived", null, ["old"], 5, [[2, 100, "delivered"], [2, 100, "pending"]]],
    ];
    let n = 0;
    for (const [name, status, brand, tags, ago, sales] of seed) {
      const productId = randomUUID();
      const variantId = randomUUID();
      ids[name] = productId;
      await client.query(
        `insert into products (id, organization_id, kind, name_ar, name_en, status, brand, tags, created_at)
         values ($1, $2, 'simple', 'منتج', $3, $4, $5, $6::jsonb, now() - ($7 || ' minutes')::interval)`,
        [productId, tenantId, name, status, brand, JSON.stringify(tags), String(ago)],
      );
      await client.query(`insert into variants (id, organization_id, product_id, sku) values ($1, $2, $3, $4)`, [variantId, tenantId, productId, `CS-${name}`]);
      for (const [qty, price, orderStatus] of sales) {
        n += 1;
        const orderId = randomUUID();
        await client.query(
          `insert into orders (id, organization_id, order_number, customer_id, status, currency, subtotal_minor, discount_minor, shipping_fee_minor, tax_minor, total_minor)
           values ($1, $2, $3, $4, $5, 'EGP', 0, 0, 0, 0, 0)`,
          [orderId, tenantId, `CS-${n}`, customerId, orderStatus],
        );
        await client.query(
          `insert into order_lines (organization_id, order_id, variant_id, sku, quantity, unit_price_minor, currency)
           values ($1, $2, $3, $4, $5, $6, 'EGP')`,
          [tenantId, orderId, variantId, `CS-${name}`, qty, price],
        );
      }
    }
  });
  afterAll(async () => {
    await client.query("delete from organizations where id = $1", [tenantId]);
    await client.end();
    await pool.end();
  });

  const names = async (filter: Parameters<PgProductStore["list"]>[1]) =>
    (await runAsServer(() => new PgProductStore(pool).list(tenantId, filter))).map((p) => p.nameEn);

  it("orders by newest, name (case-insensitive) and sold totals, cancelled orders excluded", async () => {
    expect(await names({ sort: "newest" })).toEqual(["Delta", "Charlie", "alpha", "Bravo"]);
    expect(await names({ sort: "name" })).toEqual(["alpha", "Bravo", "Charlie", "Delta"]);
    expect(await names({ sort: "units" })).toEqual(["Bravo", "Delta", "alpha", "Charlie"]);
    expect(await names({ sort: "revenue" })).toEqual(["alpha", "Bravo", "Delta", "Charlie"]);
    expect(await names({ sort: "orders" })).toEqual(["Delta", "alpha", "Bravo", "Charlie"]);
  });

  it("pages a sorted list by offset and keeps filters", async () => {
    expect(await names({ sort: "name", limit: 2, offset: 2 })).toEqual(["Charlie", "Delta"]);
    expect(await names({ sort: "units", status: "active" })).toEqual(["Bravo", "alpha"]);
  });

  it("counts statuses and lists filter choices without returning products", async () => {
    const summary = await runAsServer(() => new PgProductStore(pool).summary(tenantId));
    expect(summary).toEqual({
      counts: { total: 4, active: 2, draft: 1, archived: 1 },
      brands: ["Je-X", "Other"],
      categories: [],
      tags: ["linen", "old", "summer"],
    });
  });
});
