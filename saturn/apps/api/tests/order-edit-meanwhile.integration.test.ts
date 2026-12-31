import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { OrderEditService, parseAddressEdit, parseLinesEdit, sameLines } from "../src/contexts/sales/orders/edit-service";
import { OperixPool } from "../src/infrastructure/supabase/pool";
import { runAsServer } from "../src/infrastructure/supabase/request-context";

const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const T = "00000000-0000-4000-8000-00000000ae01";

it("compares items by SKU and number, not by row", () => {
  expect(sameLines([{ sku: "A", quantity: 1 }, { sku: "A ", quantity: 2 }, { sku: "B", quantity: 1 }], [{ sku: "B", quantity: 1 }, { sku: "A", quantity: 3 }])).toBe(true);
  expect(sameLines([{ sku: "A", quantity: 1 }], [{ sku: "A", quantity: 2 }])).toBe(false);
  expect(sameLines([{ sku: "A", quantity: 1 }], [{ sku: "A", quantity: 1 }, { sku: "B", quantity: 1 }])).toBe(false);
  expect(() => parseLinesEdit({ lines: [{ sku: "A", quantity: 1 }], seen: "x" })).toThrow("seen");
  expect(() => parseAddressEdit({ line1: "a", governorate: "Cairo", seen: 1 })).toThrow("seen");
});

/** Two people have the same order open: the second save must not undo the first unseen. */
describe.skipIf(process.env.RUN_DB_TESTS !== "1")("two people editing one order (DB)", () => {
  const pool = new OperixPool({ connectionString: databaseUrl });
  const client = new Client({ connectionString: databaseUrl });
  const edits = new OrderEditService(pool);
  let order = "";
  const clean = async () => { for (const t of ["orders", "addresses", "customers", "products"]) await client.query(`delete from ${t} where organization_id = $1`, [T]); };
  beforeAll(async () => {
    await client.connect();
    await client.query("insert into organizations (id, slug, name) values ($1, 'edit-race', 'E') on conflict do nothing", [T]);
  });
  beforeEach(async () => {
    await clean();
    const product = randomUUID(), customer = randomUUID(), address = randomUUID();
    order = randomUUID();
    await client.query("insert into products (id, organization_id, name_ar, name_en) values ($1, $2, 'p', 'p')", [product, T]);
    for (const sku of ["ER-A", "ER-B"]) await client.query("insert into variants (organization_id, product_id, sku, price_minor, currency) values ($1, $2, $3, 100, 'EGP')", [T, product, sku]);
    await client.query("insert into customers (id, organization_id, phone, full_name) values ($1, $2, '+201000000955', 'T')", [customer, T]);
    await client.query("insert into addresses (id, organization_id, customer_id, line1, raw_governorate) values ($1, $2, $3, 'Old street ', 'Cairo')", [address, T, customer]);
    await client.query("insert into orders (id, organization_id, order_number, customer_id, address_id, status, currency, channel, idempotency_key) values ($1, $2, 'ER-1', $3, $4, 'pending', 'EGP', 'manual', $5)", [order, T, customer, address, randomUUID()]);
    await client.query("insert into order_lines (organization_id, order_id, variant_id, sku, quantity, unit_price_minor, currency) select $1, $2, id, sku, 1, 100, 'EGP' from variants where organization_id = $1 and sku = 'ER-A'", [T, order]);
  });
  afterAll(async () => { await clean(); await client.query("delete from organizations where id = $1", [T]); await client.end(); await pool.end(); });
  const outcome = (r: PromiseSettledResult<unknown>[]) => r.map((x) => x.status).sort();

  it("items: one of two saves at once is refused", async () => {
    const seen = [{ sku: "ER-A", quantity: 1 }];
    const r = await runAsServer(() => Promise.allSettled([2, 3].map((quantity) => edits.editLines(T, order, { lines: [{ sku: "ER-A", quantity }, { sku: "ER-B", quantity: 1 }], seen }))));
    expect(outcome(r)).toEqual(["fulfilled", "rejected"]);
    expect((r.find((x) => x.status === "rejected") as PromiseRejectedResult).reason).toMatchObject({ statusCode: 409 });
    // Having looked again, or an API client that compares nothing: taken.
    const now = (await client.query("select sku, quantity from order_lines where order_id = $1", [order])).rows;
    await runAsServer(() => edits.editLines(T, order, { lines: [{ sku: "ER-B", quantity: 5 }], seen: now }));
    await runAsServer(() => edits.editLines(T, order, { lines: [{ sku: "ER-B", quantity: 6 }] }));
  });

  it("address: one of two saves at once is refused; spaces are no change", async () => {
    const seen = { line1: "Old street", line2: null, city: null, governorate: "Cairo" };
    const r = await runAsServer(() => Promise.allSettled(["One", "Two"].map((line1) => edits.editAddress(T, order, { line1, governorate: "Cairo", seen }))));
    expect(outcome(r)).toEqual(["fulfilled", "rejected"]);
    const done = r.find((x) => x.status === "fulfilled") as PromiseFulfilledResult<{ after: object }>;
    expect(done.value.after).not.toHaveProperty("seen");
    await runAsServer(() => edits.editAddress(T, order, { line1: "Three", governorate: "Cairo" }));
  });
});
