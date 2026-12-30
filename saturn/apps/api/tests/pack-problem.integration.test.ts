import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { leftOutNote } from "../src/contexts/integration/integrations/shopify/product-sync";
import { WarehouseService } from "../src/contexts/inventory/warehouse/service";
import { OperixPool } from "../src/infrastructure/supabase/pool";

const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";

describe("What a product sync left out", () => {
  const p = (code: string) => ({ code });
  it("counts variants without a usable SKU, each once", () => {
    expect(leftOutNote([])).toBe("");
    expect(leftOutNote([p("missing-sku"), p("no-valid-variants"), p("invalid-sku"), p("product-failed")])).toContain(" 2 variants left out");
    expect(leftOutNote(Array.from({ length: 200 }, () => p("missing-sku")))).toContain("at least 200");
  });
});

describe.skipIf(process.env.RUN_DB_TESTS !== "1")("An order that can't be packed (DB)", () => {
  const client = new Client({ connectionString: databaseUrl });
  const pool = new OperixPool({ connectionString: databaseUrl });
  const warehouse = new WarehouseService(pool as never);
  const org = randomUUID();
  let customer = "";
  const order = async (status: string) => {
    const id = randomUUID();
    await client.query("insert into orders (id, organization_id, order_number, customer_id, status, currency) values ($1, $2, $3, $4, $5, 'EGP')",
      [id, org, `PP-${id.slice(0, 6)}`, customer, status]);
    return id;
  };
  const report = (id: string, reason = "item_missing", note = "") => warehouse.packProblem(org, id, { reason, note, workerId: randomUUID() });
  const open = async (id: string) =>
    (await client.query("select metadata from exceptions where order_id = $1 and reason_code = 'PACKING_PROBLEM' and status = 'open'", [id])).rows;

  beforeAll(async () => {
    await client.connect();
    await client.query("insert into organizations (id, slug, name) values ($1, $2, 'Pack')", [org, `pack-${org}`]);
    customer = (await client.query("insert into customers (organization_id, phone) values ($1, '+201000000411') returning id", [org])).rows[0].id;
  });
  afterAll(async () => {
    await client.query("delete from organizations where id = $1", [org]);
    await client.end();
    await pool.end();
  });

  it("opens one problem, also when two packers report at once, and leaves the order alone", async () => {
    const id = await order("confirmed");
    const both = await Promise.allSettled([report(id), report(id, "item_damaged")]);
    expect(both.map((b) => b.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(await open(id)).toHaveLength(1);
    expect((await client.query("select status from orders where id = $1", [id])).rows[0].status).toBe("confirmed");
    await expect(report(id)).rejects.toMatchObject({ code: "pack-problem-exists" });
  });

  it("wants a known reason, a note for \"other\", and an order that still waits", async () => {
    const id = await order("confirmed");
    await expect(report(id, "tired")).rejects.toThrow("reason must be");
    await expect(report(id, "other", " ")).rejects.toMatchObject({ code: "pack-problem-note" });
    await expect(report(await order("shipped"))).rejects.toMatchObject({ code: "pack-problem-state" });
    await expect(report(randomUUID())).rejects.toThrow("not found");
    expect(await open(id)).toEqual([]);
  });
});
