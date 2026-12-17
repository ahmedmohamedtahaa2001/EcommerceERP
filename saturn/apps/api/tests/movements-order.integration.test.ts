import { randomUUID } from "node:crypto";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PgStockStore } from "../src/contexts/inventory/stock/pg-store";
import { runAsServer } from "../src/infrastructure/supabase/request-context";

const databaseUrl = process.env.DATABASE_URL;
const runDbTests = process.env.RUN_DB_TESTS === "1" && databaseUrl !== undefined;
const tenantId = "00000000-0000-4000-8000-00000000a0e1";

describe.skipIf(!runDbTests)("Stock movements newest first (DB)", () => {
  const pool = new Pool({ connectionString: databaseUrl });
  const client = new Client({ connectionString: databaseUrl });
  const variantId = randomUUID();

  beforeAll(async () => {
    await client.connect();
    await client.query("delete from organizations where id = $1", [tenantId]);
    await client.query("insert into organizations (id, slug, name) values ($1, 'mov-order', 'mov-order')", [tenantId]);
    const productId = randomUUID();
    await client.query(
      `insert into products (id, organization_id, kind, name_ar, name_en) values ($1, $2, 'simple', 'منتج', 'Product')`,
      [productId, tenantId],
    );
    await client.query(`insert into variants (id, organization_id, product_id, sku) values ($1, $2, $3, 'MOV-ORDER-1')`, [
      variantId,
      tenantId,
      productId,
    ]);
    // 7 movements, one minute apart; delta = position (1 oldest … 7 newest).
    for (let i = 1; i <= 7; i += 1) {
      await client.query(
        `insert into stock_movements (organization_id, variant_id, bucket, delta, reason, created_at)
         values ($1, $2, 'on_hand', $3, 'CORRECTION', now() - ($4 || ' minutes')::interval)`,
        [tenantId, variantId, i, String(10 - i)],
      );
    }
  });
  afterAll(async () => {
    await client.query("delete from organizations where id = $1", [tenantId]);
    await client.end();
    await pool.end();
  });

  const page = (order: "asc" | "desc", cursor: { createdAt: string; id: string } | null) =>
    runAsServer(() => new PgStockStore(pool).listMovements(tenantId, { variantId, limit: 3, cursor, order }));

  it("pages newest first without gaps or repeats", async () => {
    const seen: number[] = [];
    let cursor: { createdAt: string; id: string } | null = null;
    for (;;) {
      const rows = await page("desc", cursor);
      seen.push(...rows.map((r) => r.delta));
      if (rows.length < 3) break;
      const last = rows[rows.length - 1]!;
      cursor = { createdAt: new Date(last.createdAt).toISOString(), id: last.id };
    }
    expect(seen).toEqual([7, 6, 5, 4, 3, 2, 1]);
  });

  it("keeps the oldest-first default for other callers", async () => {
    expect((await page("asc", null)).map((r) => r.delta)).toEqual([1, 2, 3]);
  });
});
