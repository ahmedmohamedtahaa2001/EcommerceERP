import { systemClock } from "@saturn/shared";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { CatalogChangeService } from "../src/contexts/catalog/catalog/changes";
import { PgProductStore, PgVariantStore } from "../src/contexts/catalog/catalog/pg-store";
import { CatalogService } from "../src/contexts/catalog/catalog/service";
import { businessCurrencyReader } from "../src/contexts/platform/company/business-currency";
import { OperixPool } from "../src/infrastructure/supabase/pool";
import { runWithUser } from "../src/infrastructure/supabase/request-context";
import { addTestMember, removeTestMembers } from "./helpers/act-as";

const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const ORG = "00000000-0000-4000-8000-00000000cf34";

describe.skipIf(process.env.RUN_DB_TESTS !== "1")("what changed on a product", () => {
  const client = new Client({ connectionString: databaseUrl });
  const pool = new OperixPool({ connectionString: databaseUrl });
  const catalog = new CatalogService({ businessCurrency: businessCurrencyReader(pool), products: new PgProductStore(pool), variants: new PgVariantStore(pool), clock: systemClock });
  const changes = new CatalogChangeService(pool);
  let manager = "";
  let warehouse = "";

  beforeAll(async () => {
    await client.connect();
    await client.query("delete from organizations where id = $1", [ORG]);
    await client.query("insert into organizations (id, slug, name) values ($1, 'changes-test', 'Changes Test')", [ORG]);
    manager = await addTestMember(client, ORG, "manager");
    warehouse = await addTestMember(client, ORG, "warehouse");
  });
  afterAll(async () => {
    await client.query("delete from organizations where id = $1", [ORG]);
    await removeTestMembers(client);
    await client.end();
    await pool.end();
  });

  async function product(sku: string) {
    const p = await catalog.createProduct({ nameAr: "قميص", nameEn: "Shirt" }, ORG);
    const v = await catalog.createVariant({ productId: p.id, sku, priceMinor: 10_000 }, ORG);
    return { id: p.id, variantId: v.id };
  }

  it("a new product and an edit that changes nothing write nothing", async () => {
    const p = await product("CH-1");
    await client.query("update variants set price_minor = price_minor, updated_at = now() where id = $1", [p.variantId]);
    expect((await changes.list(ORG, p.id)).changes).toEqual([]);
  });

  it("says from what, to what, and by whom", async () => {
    const p = await product("CH-2");
    await runWithUser(manager, () => catalog.updateVariant(ORG, p.variantId, { priceMinor: 12_500 }));
    await runWithUser(manager, () => catalog.updateProduct(ORG, p.id, { status: "archived" }));
    await client.query("update variants set price_minor = 9000 where id = $1", [p.variantId]);
    await client.query("begin");
    await client.query("select set_config('app.change_source', 'shopify', true)");
    await client.query("update variants set price_minor = null, barcode = '123' where id = $1", [p.variantId]);
    await client.query("commit");
    await client.query("update products set brand = 'X' where id = $1", [p.id]); // the sync's mark ended with its transaction

    const { changes: list } = await runWithUser(warehouse, () => changes.list(ORG, p.id));
    expect(list.map((c) => [c.field, c.before, c.after, c.source])).toEqual([
      ["brand", null, "X", "program"],
      ["barcode", null, "123", "shopify"],
      ["price_minor", "9000", null, "shopify"],
      ["price_minor", "12500", "9000", "program"],
      ["status", expect.any(String), "archived", "person"],
      ["price_minor", "10000", "12500", "person"],
    ]);
    expect(list.at(-1)).toMatchObject({ sku: "CH-2", currency: "EGP", by: expect.any(String) });
  });

  it("pages, forgets after 90 days, and can't be written or read by others", async () => {
    const p = await product("CH-3");
    for (let i = 1; i <= 55; i++) await client.query("update variants set price_minor = $2 where id = $1", [p.variantId, i]);
    const first = await changes.list(ORG, p.id);
    expect(first.changes).toHaveLength(50);
    const second = await changes.list(ORG, p.id, first.next!);
    expect([second.changes.length, second.next]).toEqual([5, null]);
    expect(second.changes[0]!.after).toBe("5");

    await client.query("update catalog_changes set created_at = now() - interval '91 days' where product_id = $1 and id <= $2", [p.id, second.changes[0]!.id]);
    expect(await changes.prune()).toBeGreaterThanOrEqual(5);
    expect((await changes.list(ORG, p.id, first.next!)).changes).toEqual([]);

    await expect(changes.list("00000000-0000-4000-8000-00000000cf35", p.id)).rejects.toMatchObject({ statusCode: 404 });
    await expect(runWithUser(manager, () => pool.query("delete from catalog_changes where product_id = $1", [p.id]))).rejects.toThrow(/permission denied/);
  });
});
