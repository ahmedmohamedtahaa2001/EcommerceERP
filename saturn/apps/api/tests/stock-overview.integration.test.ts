import { randomUUID } from "node:crypto";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PgStockStore } from "../src/contexts/inventory/stock/pg-store";
import { runAsServer } from "../src/infrastructure/supabase/request-context";

const databaseUrl = process.env.DATABASE_URL;
const runDbTests = process.env.RUN_DB_TESTS === "1" && databaseUrl !== undefined;
const tenantId = "00000000-0000-4000-8000-00000000a0e2";

describe.skipIf(!runDbTests)("Stock overview summed on the server (DB)", () => {
  const pool = new Pool({ connectionString: databaseUrl });
  const client = new Client({ connectionString: databaseUrl });
  const wh1 = randomUUID();
  const wh2 = randomUUID();

  beforeAll(async () => {
    await client.connect();
    await client.query("delete from organizations where id = $1", [tenantId]);
    await client.query("insert into organizations (id, slug, name) values ($1, 'stock-ov', 'stock-ov')", [tenantId]);
    for (const [id, name] of [[wh1, "WH1"], [wh2, "WH2"]] as const) {
      await client.query(`insert into locations (id, organization_id, type, name) values ($1, $2, 'warehouse', $3)`, [id, tenantId, name]);
    }
    // SKU → [location, bucket, qty][]
    const stock: Record<string, Array<[string, string, number]>> = {
      "OV-RED": [[wh1, "on_hand", 10], [wh2, "on_hand", 5], [wh1, "reserved", 3]], // available 12
      "OV-BLUE": [[wh1, "on_hand", 2]], // available 2
      "OV-GREEN": [[wh2, "on_hand", 7], [wh2, "reserved", 7]], // available 0
    };
    for (const [sku, rows] of Object.entries(stock)) {
      const productId = randomUUID();
      const variantId = randomUUID();
      await client.query(
        `insert into products (id, organization_id, kind, name_ar, name_en) values ($1, $2, 'simple', 'قميص', $3)`,
        [productId, tenantId, `Shirt ${sku}`],
      );
      await client.query(`insert into variants (id, organization_id, product_id, sku) values ($1, $2, $3, $4)`, [variantId, tenantId, productId, sku]);
      for (const [loc, bucket, qty] of rows) {
        await client.query(
          `insert into stock_balances (organization_id, variant_id, location_id, bucket, quantity) values ($1, $2, $3, $4, $5)`,
          [tenantId, variantId, loc, bucket, qty],
        );
      }
    }
  });
  afterAll(async () => {
    await client.query("delete from organizations where id = $1", [tenantId]);
    await client.end();
    await pool.end();
  });

  const overview = (q: { locationId?: string; search?: string; limit?: number; offset?: number }) =>
    runAsServer(() => new PgStockStore(pool).stockOverview(tenantId, { limit: q.limit ?? 50, offset: q.offset ?? 0, ...q }));

  it("sums every place and lists lowest available first", async () => {
    const rows = await overview({});
    expect(rows.map((r) => [r.sku, r.onHand, r.reserved, r.available])).toEqual([
      ["OV-GREEN", 7, 7, 0],
      ["OV-BLUE", 2, 0, 2],
      ["OV-RED", 15, 3, 12],
    ]);
  });

  it("filters by place, searches SKU or name, and pages", async () => {
    expect((await overview({ locationId: wh2 })).map((r) => [r.sku, r.available])).toEqual([["OV-GREEN", 0], ["OV-RED", 5]]);
    expect((await overview({ search: "blue" })).map((r) => r.sku)).toEqual(["OV-BLUE"]);
    expect((await overview({ search: "50%" })).map((r) => r.sku)).toEqual([]);
    expect((await overview({ limit: 2, offset: 2 })).map((r) => r.sku)).toEqual(["OV-RED"]);
  });
});
