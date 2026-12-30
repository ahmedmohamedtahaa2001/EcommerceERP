import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { KpiService } from "../src/contexts/analytics/kpis/service";
import { ReportLibraryService } from "../src/contexts/analytics/report-library/service";
import { FinanceService } from "../src/contexts/finance/finance/service";
import { OperixPool } from "../src/infrastructure/supabase/pool";
import { approveStatements } from "./helpers/statements";

/**
 * G35, one set of money rules on every profit figure:
 *   A  2 lines (300 + 100) with a 40 discount, shipping 50: total 410, COD, collected, fee 30;
 *      refunded 60 after collection
 *   B  refused at the door: the courier still charged 25
 *   C  1000 USD, delivered
 *   D  added by the missing-cost test: one unit with no cost
 */
const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";
const ORG = "00000000-0000-4000-8000-0000000a3501";

describe.skipIf(!runDbTests)("honest money figures", () => {
  const client = new Client({ connectionString: databaseUrl });
  const pool = new OperixPool({ connectionString: databaseUrl });
  const finance = new FinanceService(pool);
  const reports = new ReportLibraryService(pool);
  const today = new Date().toISOString().slice(0, 10);
  const range = { from: today, to: today };
  const products: Record<string, { product: string; variant: string }> = {};
  let customer: string, address: string;

  async function order(
    status: string, currency: string, lines: Array<[string, number, number | null]>,
    amounts: { discount?: number; shipping?: number } = {}, method = "cod",
  ) {
    const id = randomUUID();
    const goods = lines.reduce((s, l) => s + l[1], 0) - (amounts.discount ?? 0);
    const total = goods + (amounts.shipping ?? 0);
    await client.query(
      `insert into orders (id, organization_id, order_number, customer_id, address_id, status, currency,
                           subtotal_minor, discount_minor, shipping_fee_minor, total_minor)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [id, ORG, `HM-${id.slice(0, 6)}`, customer, address, status, currency, goods, amounts.discount ?? 0, amounts.shipping ?? 0, total]);
    for (const [name, price, cost] of lines) {
      await client.query(
        `insert into order_lines (organization_id, order_id, variant_id, sku, quantity, unit_price_minor, currency, unit_cost_minor)
         values ($1, $2, $3, $4, 1, $5, $6, $7)`, [ORG, id, products[name]!.variant, name, price, currency, cost]);
    }
    await client.query(
      "insert into payments (organization_id, order_id, method, amount_minor, currency, status) values ($1, $2, $3, $4, $5, 'pending')",
      [ORG, id, method, total, currency]);
    return id;
  }
  const settle = async (orderId: string, cash: number, fee: number) => {
    const file = randomUUID();
    await client.query(
      "insert into settlement_files (id, organization_id, file_hash, carrier, line_count) values ($1, $2, $3, 'bosta', 1)", [file, ORG, randomUUID()]);
    await client.query(
      `insert into settlement_lines (organization_id, file_id, tracking_number, order_id, amount_minor, currency, deduction_type, deduction_minor)
       values ($1, $2, $3, $4, $5, 'EGP', 'delivery_fee', $6)`, [ORG, file, randomUUID(), orderId, cash, fee]);
  };
  const chainOf = async (currency?: string) => {
    const chain = await finance.moneyChain(ORG, range, currency);
    return { chain, line: (k: string) => chain.lines.find((l) => l.key === k)!.amountMinor };
  };

  beforeAll(async () => {
    await client.connect();
    await client.query("delete from organizations where id = $1", [ORG]);
    await client.query("insert into organizations (id, slug, name) values ($1, 'honest-money', 'HM')", [ORG]);
    await approveStatements(client, ORG);
    customer = (await client.query("insert into customers (organization_id, phone) values ($1, '+201000003501') returning id", [ORG])).rows[0].id;
    address = (await client.query(
      "insert into addresses (organization_id, customer_id, line1, governorate_code) values ($1, $2, 'st', 'CAI') returning id", [ORG, customer])).rows[0].id;
    for (const name of ["SHIRT", "SOCKS", "CAP"]) {
      const product = randomUUID(), variant = randomUUID();
      await client.query("insert into products (id, organization_id, name_ar, name_en, status) values ($1, $2, $3, $3, 'active')", [product, ORG, name]);
      await client.query("insert into variants (id, organization_id, product_id, sku) values ($1, $2, $3, $4)", [variant, ORG, product, name]);
      products[name] = { product, variant };
    }
    const a = await order("delivered", "EGP", [["SHIRT", 30_000, 10_000], ["SOCKS", 10_000, 4_000]], { discount: 4_000, shipping: 5_000 });
    await settle(a, 41_000, 3_000);
    await client.query("insert into refunds (organization_id, order_id, amount_minor, status) values ($1, $2, 6000, 'approved')", [ORG, a]);
    await client.query("insert into refunds (organization_id, order_id, amount_minor, status) values ($1, $2, 9000, 'rejected')", [ORG, a]);
    const b = await order("returned_to_sender", "EGP", [["SHIRT", 30_000, 10_000]]);
    await settle(b, 0, 2_500);
    await order("delivered", "USD", [["SHIRT", 100_000, 50_000]]);
  });
  afterAll(async () => {
    await client.query("delete from organizations where id = $1", [ORG]);
    await client.end();
    await pool.end();
  });

  it("takes off a late refund and a refused order's courier fee", async () => {
    const { chain, line } = await chainOf();
    expect(line("collected")).toBe(41_000);
    expect(line("courier_fees")).toBe(5_500);
    expect(line("refunds")).toBe(6_000);
    expect(line("product_cost")).toBe(14_000);
    expect(line("real_profit")).toBe(41_000 - 5_500 - 6_000 - 14_000);
    expect(chain).toMatchObject({ linesMissingCost: 0, deliveredLines: 2, profitBeforeMissingCostsMinor: null });
  });

  it("spreads the discount and the refund over the lines, to the piastre", async () => {
    const rows = await finance.profitByProduct(ORG, range);
    const of = (name: string) => rows.find((r) => r.nameEn === name)!;
    // 400 listed − 40 discount − 60 refund = 300 for goods, shared 3 : 1.
    expect(of("SHIRT")).toMatchObject({ revenueMinor: 22_500, productCostMinor: 10_000, grossProfitMinor: 12_500 });
    expect(of("SOCKS")).toMatchObject({ revenueMinor: 7_500, productCostMinor: 4_000, grossProfitMinor: 3_500 });
    const report = await reports.run(ORG, "profit-by-product", today, today);
    expect(report.rows).toHaveLength(2);
    expect(report.rows[0]).toMatchObject({ product: "SHIRT", sales: 22_500, profit: 12_500, currency: "EGP" });
  });

  it("the governorate, the orders and the money chain tell the same profit", async () => {
    const [cairo] = await finance.byGovernorate(ORG, range);
    const { orders } = await finance.orderProfits(ORG, range);
    const total = orders.reduce((s, o) => s + o.profitMinor!, 0);
    expect(cairo).toMatchObject({ governorateCode: "CAI", revenueMinor: 35_000, courierFeesMinor: 5_500, grossProfitMinor: 15_500 });
    expect(total).toBe(15_500);
    expect((await chainOf()).line("real_profit")).toBe(15_500);
  });

  it("keeps each currency on its own", async () => {
    const { orders } = await finance.orderProfits(ORG, range, 200, "USD");
    expect(orders.map((o) => [o.currency, o.revenueMinor])).toEqual([["USD", 100_000]]);
    expect((await finance.orderProfits(ORG, range)).orders.every((o) => o.currency === "EGP")).toBe(true);
    const daily = await reports.run(ORG, "daily-orders", today, today);
    expect(daily.rows[0]).toMatchObject({ orders: 3, value: 71_000, currency: "EGP" });
    const kpis = await new KpiService({ pool, clock: { now: () => new Date() } }).compute(ORG, new Date());
    expect(kpis.find((k) => k.metric === "cod_expected_minor")!.value).toBe(71_000);
  });

  it("a missing cost makes the profit unknown, not higher, until it is entered", async () => {
    const d = await order("delivered", "EGP", [["CAP", 20_000, null]], {}, "prepaid");
    const { chain, line } = await chainOf();
    expect(line("product_cost")).toBeNull();
    expect(line("real_profit")).toBeNull();
    expect(chain).toMatchObject({ linesMissingCost: 1, deliveredLines: 3, profitBeforeMissingCostsMinor: 35_500 });
    const cap = (await finance.profitByProduct(ORG, range)).at(-1)!;
    expect(cap).toMatchObject({ nameEn: "CAP", revenueMinor: 20_000, productCostMinor: null, grossProfitMinor: null, missingCostUnits: 1 });
    expect((await finance.byGovernorate(ORG, range))[0]!.grossProfitMinor).toBeNull();
    expect(await finance.orderProfit(ORG, d)).toMatchObject({ profitMinor: null, productCostMinor: null, marginPercent: null, linesMissingCost: 1 });
    expect((await reports.run(ORG, "profit-by-product", today, today)).rows.at(-1)).toMatchObject({ product: "CAP", cost: null, profit: null, margin: null, missing_cost_units: 1 });
    expect((await reports.run(ORG, "true-roas", today, today)).rows[0]).toMatchObject({ gross_profit_after_ads: null, missing_cost_units: 1 });

    // A cost in another currency is not used; one in the order's currency is, everywhere at once.
    await client.query("insert into variant_costs (organization_id, variant_id, unit_cost_minor, currency) values ($1, $2, 100, 'USD')", [ORG, products.CAP!.variant]);
    expect((await chainOf()).line("real_profit")).toBeNull();
    await client.query("insert into variant_costs (organization_id, variant_id, unit_cost_minor, currency) values ($1, $2, 8000, 'EGP')", [ORG, products.CAP!.variant]);
    expect((await chainOf()).line("real_profit")).toBe(35_500 - 8_000);
    expect((await finance.orderProfit(ORG, d))!.profitMinor).toBe(12_000);
  });
});
