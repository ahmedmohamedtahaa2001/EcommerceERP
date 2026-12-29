import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { csvSettlementParser, SettlementService } from "../src/contexts/finance/settlements/service";
import { OperixPool } from "../src/infrastructure/supabase/pool";
import { approveStatements } from "./helpers/statements";

const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";

describe.skipIf(process.env.RUN_DB_TESTS !== "1")("settlements: one currency a day, repeats and added cash (DB)", () => {
  const client = new Client({ connectionString: databaseUrl });
  const pool = new OperixPool({ connectionString: databaseUrl });
  const service = new SettlementService({ pool, clock: { now: () => new Date() }, parsers: [csvSettlementParser("bosta")] });
  const orgs: string[] = [];

  /** A business selling in EGP with one COD order of 500, numbered N-1. */
  async function business(): Promise<{ org: string; order: string }> {
    const [org, customer, order] = [randomUUID(), randomUUID(), randomUUID()];
    orgs.push(org);
    await client.query("insert into organizations (id, slug, name, default_currency) values ($1, $2, 'S', 'EGP')", [org, `st-${org}`]);
    await approveStatements(client, org);
    await client.query("insert into customers (id, organization_id, phone) values ($1, $2, '+201012345678')", [customer, org]);
    await client.query(
      `insert into orders (id, organization_id, order_number, customer_id, status, total_minor, currency)
       values ($1, $2, 'N-1', $3, 'delivered', 50000, 'EGP')`, [order, org, customer]);
    await client.query(
      "insert into payments (organization_id, order_id, method, amount_minor, currency) values ($1, $2, 'cod', 50000, 'EGP')", [org, order]);
    await client.query(
      "insert into shipments (organization_id, order_id, sequence, carrier, tracking_number, status) values ($1, $2, 1, 'bosta', 'T-1', 'delivered')",
      [org, order]);
    return { org, order };
  }
  const files = async (org: string) =>
    (await client.query("select 1 from settlement_files where organization_id = $1", [org])).rowCount;
  const collected = async (order: string) =>
    (await client.query<{ collected_minor: number }>("select collected_minor from payments where order_id = $1", [order])).rows[0]!.collected_minor;
  const send = (org: string, rows: string, repeats?: "skip" | "count") =>
    service.importFile(org, { carrier: "bosta", content: `tracking,amount,currency\n${rows}`, ...(repeats ? { repeats } : {}) });

  beforeAll(() => client.connect());
  afterAll(async () => {
    await client.query("delete from organizations where id = any($1::uuid[])", [orgs]);
    await client.end();
    await pool.end();
  });

  it("dollars reported on a pound order are no pounds collected", async () => {
    const { org } = await business();
    await send(org, "T-1,50000,USD");
    expect(await service.reconcile(org, new Date())).toMatchObject({
      currency: "EGP", expectedMinor: 50_000, collectedMinor: 0, varianceMinor: -50_000, remittedMinor: null,
    });
    await send(org, "T-1,30000,EGP"); // other cash was in dollars: no question
    expect(await service.reconcile(org, new Date())).toMatchObject({ collectedMinor: 30_000, varianceMinor: -20_000 });
  });

  it("skipping a file with nothing new saves nothing, so it can still be counted", async () => {
    const { org, order } = await business();
    await send(org, "T-1,20000,EGP");
    const again = "T-1,20000,EGP\nT-1,0,EGP"; // the second line carries no money
    expect(await send(org, again, "skip")).toMatchObject({ fileId: null, imported: 0, skippedRepeats: 1, duplicate: false });
    expect([await files(org), await collected(order)]).toEqual([1, 20_000]);
    expect(await send(org, again, "count")).toMatchObject({ imported: 2, partial: 1, duplicate: false });
    expect([await files(org), await collected(order)]).toEqual([2, 40_000]);
  });

  it("skipping only some lines is final for that file", async () => {
    const { org, order } = await business();
    await send(org, "T-1,20000,EGP");
    const mixed = "T-1,20000,EGP\nT-1,-5000,EGP"; // new negative cash is no question
    expect(await send(org, mixed, "skip")).toMatchObject({ imported: 1, skippedRepeats: 1 });
    expect(await send(org, mixed, "count")).toMatchObject({ duplicate: true, imported: 0 });
    expect(await collected(order)).toBe(15_000);
  });

  it("asks before adding cash from another file, whatever the amount or the tracking's spelling", async () => {
    const { org, order } = await business();
    const bosta = (rows: string, repeats?: "skip" | "count") =>
      service.importFile(org, { carrier: "bosta", content: `Tracking,COD,Shipping Fees,Order\n${rows}`, ...(repeats ? { repeats } : {}) });
    await bosta("T-1,300,50,N-1");
    // The same row with another spelling: cash and fee are identical.
    await expect(bosta("0T-1,300,50,N-1")).rejects.toMatchObject({
      statusCode: 409, code: "settlement-repeats", problemParams: { count: "2", identical: "2", added: "0" },
    });
    // A corrected total: another amount, the same fee.
    await expect(bosta("T-1,500,50,N-1")).rejects.toMatchObject({ problemParams: { count: "2", identical: "1", added: "1" } });
    expect([await files(org), await collected(order)]).toEqual([1, 30_000]);
    expect(await bosta("T-1,500,50,N-1", "count")).toMatchObject({ addedToEarlier: 1, overCollected: 1 });
    expect(await collected(order)).toBe(80_000);
  });

  it("asks about two amounts for one order in one file: the first is kept", async () => {
    const { org, order } = await business();
    const rows = "T-1,30000,EGP\nT-1,50000,EGP";
    await expect(send(org, rows)).rejects.toMatchObject({ statusCode: 409, problemParams: { count: "1", identical: "0", added: "1", fees: "0" } });
    expect(await send(org, rows, "skip")).toMatchObject({ imported: 1, skippedRepeats: 1, partial: 1, collected: 0 });
    expect(await collected(order)).toBe(30_000);
  });

  it("asks before adding a fee an earlier file already has, and keeps what was skipped", async () => {
    const { org, order } = await business();
    const fee = (rows: string, repeats?: "skip" | "count") => service.importWithDetails(org, {
      carrier: "bosta", content: `tracking,amount,currency,deduction_type,deduction_amount\n${rows}`, ...(repeats ? { repeats } : {}),
    });
    await fee("T-1,0,EGP,delivery_fee,5000\nT-1,0,EGP,delivery_fee,4000"); // two parcels in one file: no question
    await expect(fee("T-1,0,EGP,delivery_fee,6000")).rejects.toMatchObject({ problemParams: { count: "1", identical: "0", added: "0", fees: "1" } });
    const { result, skipped } = await fee("T-1,0,EGP,delivery_fee,6000\nT-1,0,EGP,return_fee,700", "skip");
    expect(result).toMatchObject({ imported: 1, totalDeductionMinor: 700, skippedRepeats: 1 });
    expect(skipped).toEqual([
      { trackingNumber: "T-1", orderId: order, currency: "EGP", amountMinor: 0, feeType: "delivery_fee", feeMinor: 6_000 },
    ]);
    expect(await collected(order)).toBe(0);
  });

  it("refuses, by row, cash that adds up to more than can be saved", async () => {
    const { org, order } = await business();
    await send(org, "T-1,2147483647,EGP");
    await expect(send(org, "T-9,1,EGP\nT-1,5,EGP", "count")).rejects.toMatchObject({
      statusCode: 400, code: "settlement-unreadable", problemParams: { rows: "3", count: "1" },
    });
    expect([await files(org), await collected(order)]).toEqual([1, 2_147_483_647]);
  });

  it("keeps a fee of an unknown type, and counts money without a tracking number", async () => {
    const { org } = await business();
    const content = "tracking,amount,currency,deduction_type,deduction_amount\nT-1,0,EGP,vat,500\n,500,EGP,,";
    expect(await service.importFile(org, { carrier: "bosta", content })).toMatchObject({
      imported: 1, totalDeductionMinor: 500, rowsWithoutTracking: 1,
    });
    const { rows } = await client.query("select deduction_type from settlement_lines where organization_id = $1", [org]);
    expect(rows).toEqual([{ deduction_type: "other" }]);
  });

  it("a refused order that was closed is not listed as waiting for its cash", async () => {
    const { org, order } = await business();
    const range = { from: "2020-01-01", to: "2099-01-01" };
    await client.query("update orders set status = 'closed' where id = $1", [order]);
    expect((await service.report(org, range)).orders).toHaveLength(1);
    await client.query(
      `insert into order_events (organization_id, order_id, event_type, from_status, to_status, actor_type)
       values ($1, $2, 'status_changed', 'shipped', 'returned_to_sender', 'system')`, [org, order]);
    expect((await service.report(org, range)).orders).toHaveLength(0);
  });
});
