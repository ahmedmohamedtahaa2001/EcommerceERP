import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ReturnsService } from "../src/contexts/fulfillment/returns/service";
import { SettlementService } from "../src/contexts/finance/settlements/service";
import { PgStockStore } from "../src/contexts/inventory/stock/pg-store";
import { StockService } from "../src/contexts/inventory/stock/service";
import { OperixPool } from "../src/infrastructure/supabase/pool";
import { approveStatements } from "./helpers/statements";

const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";

describe.skipIf(process.env.RUN_DB_TESTS !== "1")("guards added before the release", () => {
  const [org, other, orderId, customer, product, variant, foreign, own] = Array.from({ length: 8 }, () => randomUUID()) as [string, string, string, string, string, string, string, string];
  const pool = new OperixPool({ connectionString: databaseUrl });
  const db = new Client({ connectionString: databaseUrl });
  const files = async () => (await db.query("select count(*)::int n from settlement_files where organization_id = $1", [org])).rows[0].n;

  beforeAll(async () => {
    await db.connect();
    for (const id of [org, other]) await db.query("insert into organizations (id, slug, name) values ($1, $2, 'Guards')", [id, `guard-${id}`]);
    await db.query("insert into customers (id, organization_id, phone) values ($1, $2, '+201000000777')", [customer, org]);
    await db.query(
      `insert into orders (id, organization_id, order_number, customer_id, status, currency, subtotal_minor, total_minor)
       values ($1, $2, 'G-1', $3, 'delivered', 'EGP', 10000, 10000)`, [orderId, org, customer]);
    await db.query("insert into products (id, organization_id, name_ar, name_en) values ($1, $2, 'قميص', 'Shirt')", [product, org]);
    await db.query("insert into variants (id, organization_id, product_id, sku, price_minor) values ($1, $2, $3, 'G-SKU', 100)", [variant, org, product]);
    await db.query("insert into locations (id, organization_id, code, name, type) values ($1, $2, 'G-OTHER', 'Theirs', 'warehouse'), ($3, $4, 'G-OWN', 'Ours', 'warehouse')", [foreign, other, own, org]);
  });
  afterAll(async () => {
    await db.query("delete from stock_movements where organization_id = $1", [org]);
    await db.query("delete from organizations where id = any($1::uuid[])", [[org, other]]);
    await db.end();
    await pool.end();
  });

  describe("courier statements", () => {
    const service = new SettlementService({
      pool,
      clock: { now: () => new Date() },
      parsers: [{ carrier: "bosta", parse: () => null, read: () => ({ lines: [{ trackingNumber: "1", amountMinor: 5, currency: "EGP" }], rows: [2], rowsWithoutTracking: 0 }) }],
    });
    const load = () => service.importFile(org, { carrier: "bosta", content: "tracking,COD\n1,5" });

    it("are refused by default, and nothing is saved", async () => {
      await expect(load()).rejects.toMatchObject({ statusCode: 409, code: "settlement-import-blocked" });
      expect(await files()).toBe(0);
      const today = new Date().toISOString().slice(0, 10);
      expect((await service.report(org, { from: today, to: today })).importsAllowedFor).toEqual([]);
    });

    it("are refused by the database too, also for the app version now live and for the server itself", async () => {
      await expect(db.query("insert into settlement_files (organization_id, file_hash, carrier, line_count) values ($1, 'x', 'bosta', 0)", [org]))
        .rejects.toThrow("settlement-import-blocked");
    });

    it("an approval is for one business and one courier, and can be taken back", async () => {
      await approveStatements(db, other);
      await expect(load()).rejects.toMatchObject({ code: "settlement-import-blocked" });
      await approveStatements(db, org);
      expect((await load()).imported).toBe(1);
      await db.query("update courier_statement_approvals set revoked_at = now() where organization_id = $1", [org]);
      await expect(service.importFile(org, { carrier: "bosta", content: "another" })).rejects.toMatchObject({ code: "settlement-import-blocked" });
    });

    it("no signed-in user or API role can approve one", async () => {
      const { rows } = await db.query(
        `select r, p from unnest(array['anon', 'authenticated', 'ops_app']) r, unnest(array['INSERT', 'UPDATE', 'DELETE']) p
          where has_table_privilege(r, 'courier_statement_approvals', p) or has_table_privilege(r, 'shipment_requests', p)`);
      expect(rows).toEqual([]);
    });
  });

  it.each([0, -500, 1.5, Number.NaN])("refuses a refund of %s", async (amountMinor) => {
    const returns = new ReturnsService({ pool, refundApprovalThresholdMinor: 100_000 } as never);
    await expect(returns.requestRefund(org, { orderId, amountMinor }, null)).rejects.toThrow("more than zero");
  });

  it("a refund asked for by an API key always waits for a person", async () => {
    const returns = new ReturnsService({ pool, refundApprovalThresholdMinor: 100_000 } as never);
    expect(await returns.requestRefund(org, { orderId, amountMinor: 100 }, null)).toMatchObject({ status: "pending_approval", needsApproval: true });
  });

  it("stock can't be written at another business's location", async () => {
    const stock = new StockService({ store: new PgStockStore(pool), clock: { now: () => new Date() } } as never);
    const move = (locationId: string) => stock.recordRequested({ variantId: variant, locationId, bucket: "on_hand", delta: 1, reason: "test" } as never, org, null);
    await expect(move(foreign)).rejects.toMatchObject({ name: "StockReferenceNotFoundError" });
    expect((await move(own)).balance.quantity).toBe(1);
  });
});
