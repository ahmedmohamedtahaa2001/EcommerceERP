import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { FinanceService } from "../src/contexts/finance/finance/service";
import { OperixPool } from "../src/infrastructure/supabase/pool";
import { runWithUser } from "../src/infrastructure/supabase/request-context";
import { addTestMember, asUser, removeTestMembers } from "./helpers/act-as";
import { approveStatements } from "./helpers/statements";

/**
 * Money views on a known fixture:
 *   A  Cairo, COD 1000 EGP, delivered, settled: collected 1000, courier fee 50
 *   B  Cairo, COD  500 EGP, delivered, NOT settled yet
 *   C  Assiut, COD 800 EGP, refused at the door (returned_to_sender)
 *   D  Cairo, COD  300 EGP, out for delivery
 * Unit cost 400/unit on A (1 unit) and B (1 unit). Business costs: ads 200.
 */
const databaseUrl =
  process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";
const ORG = "00000000-0000-4000-8000-0000000f1a01";

describe.skipIf(!runDbTests)("finance views", () => {
  const client = new Client({ connectionString: databaseUrl });
  const pool = new OperixPool({ connectionString: databaseUrl });
  const finance = new FinanceService(pool);
  const today = new Date().toISOString().slice(0, 10);
  const range = { from: today, to: today };
  let owner: string, sales: string, variantId: string;

  async function order(gov: string, status: string, totalMinor: number, unitCost: number | null) {
    const customer = randomUUID();
    await client.query(
      "insert into customers (id, organization_id, phone) values ($1, $2, $3)",
      [customer, ORG, `+2010${Math.floor(Math.random() * 1e8).toString().padStart(8, "0")}`],
    );
    const address = randomUUID();
    await client.query(
      `insert into addresses (id, organization_id, customer_id, line1, governorate_code)
       values ($1, $2, $3, 'st', $4)`,
      [address, ORG, customer, gov],
    );
    const id = randomUUID();
    await client.query(
      `insert into orders (id, organization_id, order_number, customer_id, address_id, status,
                           subtotal_minor, total_minor)
       values ($1, $2, $3, $4, $5, $6, $7, $7)`,
      [id, ORG, `F-${id.slice(0, 6)}`, customer, address, status, totalMinor],
    );
    await client.query(
      `insert into order_lines (organization_id, order_id, variant_id, sku, quantity,
                                unit_price_minor, currency, unit_cost_minor)
       values ($1, $2, $3, 'FIN-SKU', 1, $4, 'EGP', $5)`,
      [ORG, id, variantId, totalMinor, unitCost],
    );
    await client.query(
      `insert into payments (organization_id, order_id, method, amount_minor, currency, status)
       values ($1, $2, 'cod', $3, 'EGP', 'pending')`,
      [ORG, id, totalMinor],
    );
    // The courier's own record of the parcel: without it no cash is with a courier.
    if (status === "delivered" || status === "out_for_delivery") {
      await client.query(
        "insert into shipments (organization_id, order_id, carrier, tracking_number, status) values ($1, $2, 'bosta', $3, $4)",
        [ORG, id, `FT-${id}`, status],
      );
    }
    return id;
  }

  beforeAll(async () => {
    await client.connect();
    await client.query("delete from organizations where id = $1", [ORG]);
    await client.query("insert into organizations (id, slug, name) values ($1, 'fin-test', 'Fin')", [ORG]);
    await approveStatements(client, ORG);
    owner = await addTestMember(client, ORG, "owner");
    sales = await addTestMember(client, ORG, "sales_agent");
    const product = randomUUID();
    await client.query(
      "insert into products (id, organization_id, name_ar, name_en, status) values ($1, $2, 'منتج', 'Fin product', 'active')",
      [product, ORG],
    );
    variantId = randomUUID();
    await client.query(
      "insert into variants (id, organization_id, product_id, sku) values ($1, $2, $3, 'FIN-SKU')",
      [variantId, ORG, product],
    );
    const a = await order("CAI", "delivered", 100_000, 40_000);
    await order("CAI", "delivered", 50_000, 40_000);
    await order("AST", "returned_to_sender", 80_000, 40_000);
    await order("CAI", "out_for_delivery", 30_000, 40_000);
    const file = randomUUID();
    await client.query(
      `insert into settlement_files (id, organization_id, file_hash, carrier, line_count)
       values ($1, $2, $3, 'bosta', 1)`,
      [file, ORG, randomUUID()],
    );
    await client.query(
      `insert into settlement_lines (organization_id, file_id, tracking_number, order_id, amount_minor,
                                     currency, deduction_type, deduction_minor)
       values ($1, $2, 'T1', $3, 100000, 'EGP', 'delivery_fee', 5000)`,
      [ORG, file, a],
    );
    // The import service does this; the line above is inserted without it.
    await client.query("update payments set collected_minor = 100000 where organization_id = $1 and order_id = $2", [ORG, a]);
    await runWithUser(owner, () =>
      finance.setBusinessCost(ORG, owner, { month: today.slice(0, 7), category: "ads", amountMinor: 20_000 }),
    );
  });

  afterAll(async () => {
    await client.query("delete from organizations where id = $1", [ORG]);
    await removeTestMembers(client);
    await client.end();
    await pool.end();
  });

  it("the money chain adds up, each line with its source", async () => {
    const chain = await runWithUser(owner, () => finance.moneyChain(ORG, range));
    const line = (k: string) => chain.lines.find((l) => l.key === k)!;
    expect(line("placed")).toMatchObject({ amountMinor: 260_000, count: 4, source: "orders" });
    expect(line("delivered")).toMatchObject({ amountMinor: 150_000, count: 2, source: "orders" });
    expect(line("collected")).toMatchObject({ amountMinor: 100_000, source: "courier" });
    expect(line("courier_fees")).toMatchObject({ amountMinor: 5_000, source: "courier" });
    expect(line("due_to_you").amountMinor).toBe(95_000);
    expect(line("product_cost")).toMatchObject({ amountMinor: 80_000, source: "your_costs" });
    expect(line("business_costs").amountMinor).toBe(20_000);
    expect(line("real_profit").amountMinor).toBe(95_000 - 80_000 - 20_000);
    expect(chain.deliveredNotSettled).toBe(1);
    expect(chain.linesMissingCost).toBe(0);
  });

  it("knows what the courier still owes you", async () => {
    const cash = await runWithUser(owner, () => finance.cashPosition(ORG));
    expect(cash).toMatchObject({
      courierOwesMinor: 50_000,
      courierOwesOrders: 1,
      outForDeliveryMinor: 30_000,
      outForDeliveryOrders: 1,
    });
  });

  it("profit by product and refusals by governorate", async () => {
    const products = await runWithUser(owner, () => finance.profitByProduct(ORG, range));
    expect(products[0]).toMatchObject({ unitsDelivered: 2, revenueMinor: 150_000, productCostMinor: 80_000, grossProfitMinor: 70_000 });
    const govs = await runWithUser(owner, () => finance.byGovernorate(ORG, range));
    const cai = govs.find((g) => g.governorateCode === "CAI")!;
    const ast = govs.find((g) => g.governorateCode === "AST")!;
    expect(cai).toMatchObject({ orders: 3, delivered: 2, returnedToSender: 0, rtoRate: 0, courierFeesMinor: 5_000 });
    expect(ast).toMatchObject({ orders: 1, delivered: 0, returnedToSender: 1, rtoRate: 100 });
  });

  it("a new unit cost counts from now on; existing order lines keep theirs", async () => {
    await runWithUser(owner, () => finance.setVariantCost(ORG, owner, variantId, 45_000));
    const again = await runWithUser(owner, () => finance.setVariantCost(ORG, owner, variantId, 45_000));
    const history = await runWithUser(owner, () => finance.variantCosts(ORG, variantId));
    expect(history).toHaveLength(1); // setting the same cost twice is not a new row
    expect(again.unitCostMinor).toBe(45_000);
    const { rows } = await client.query<{ n: number }>(
      "select count(*)::int as n from order_lines where organization_id = $1 and unit_cost_minor = 40000",
      [ORG],
    );
    expect(rows[0]!.n).toBe(4);
  });

  it("a sales agent can't read costs, but new orders still snapshot the cost", async () => {
    const seen = await asUser(client, sales, () =>
      client.query<{ n: number }>("select count(*)::int as n from variant_costs"),
    );
    expect(seen.rows[0]!.n).toBe(0);
    const snapshot = await asUser(client, sales, () =>
      client.query<{ c: number | null }>("select current_unit_cost($1, $2) as c", [ORG, variantId]),
    );
    expect(snapshot.rows[0]!.c).toBe(45_000);
    await expect(
      runWithUser(sales, () => finance.moneyChain(ORG, range)),
    ).resolves.toMatchObject({ lines: expect.any(Array) }); // the service runs, RLS hides costs:
    const chain = await runWithUser(sales, () => finance.moneyChain(ORG, range));
    expect(chain.lines.find((l) => l.key === "business_costs")!.amountMinor).toBe(0);
  });

  it("never adds different currencies together", async () => {
    const before = await runWithUser(owner, () => finance.moneyChain(ORG, range, "EGP"));
    const usd = randomUUID();
    const cu = (await client.query<{ id: string }>(
      "insert into customers (organization_id, phone) values ($1, '+201099990000') returning id", [ORG])).rows[0]!.id;
    await client.query(
      `insert into orders (id, organization_id, order_number, customer_id, status, subtotal_minor, total_minor, currency)
       values ($1, $2, 'F-USD-1', $3, 'pending', 500000, 500000, 'USD')`, [usd, ORG, cu]);
    const egp = await runWithUser(owner, () => finance.moneyChain(ORG, range, "EGP"));
    expect(egp.lines.find((l) => l.key === "placed")!.amountMinor).toBe(before.lines.find((l) => l.key === "placed")!.amountMinor);
    expect(egp.currencies).toEqual(expect.arrayContaining(["EGP", "USD"]));
    const dollars = await runWithUser(owner, () => finance.moneyChain(ORG, range, "USD"));
    expect(dollars).toMatchObject({ currency: "USD" });
    expect(dollars.lines.find((l) => l.key === "placed")).toMatchObject({ amountMinor: 500000, count: 1 });
    expect(dollars.lines.find((l) => l.key === "business_costs")!.amountMinor).toBe(0); // costs were recorded in EGP
  });
});
