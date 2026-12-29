import { randomUUID } from "node:crypto";

import { Client, type ClientBase } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { csvSettlementParser, SettlementService } from "../src/contexts/finance/settlements/service";
import { PgOrderStore } from "../src/contexts/sales/orders/pg-store";
import { OperixPool } from "../src/infrastructure/supabase/pool";
import { runWithUser } from "../src/infrastructure/supabase/request-context";
import { addTestMember, removeTestMembers } from "./helpers/act-as";
import { approveStatements } from "./helpers/statements";

/**
 * A COD payment is 'collected' only when courier statements report at least
 * the amount due, in its own currency. Less is 'partially_collected'; a fee
 * is never cash. Design: docs/engineering/p0-cod-partial-collection/.
 */
const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";

interface PaymentState {
  id: string;
  status: string;
  amount_minor: number;
  collected_minor: number;
  collected_at: string | null;
}
interface Row {
  tracking: string;
  amount?: number;
  currency?: string;
  fee?: number;
}

describe.skipIf(process.env.RUN_DB_TESTS !== "1")("COD partial collection (DB)", () => {
  const org = randomUUID();
  const other = randomUUID();
  const client = new Client({ connectionString: databaseUrl });
  const pool = new OperixPool({ connectionString: databaseUrl });
  const settlements = new SettlementService({
    pool, clock: { now: () => new Date() }, parsers: [csvSettlementParser("bosta")],
  });
  const customers = new Map<string, string>();

  async function order(
    due: number,
    { tenant = org, status = "delivered", method = "cod", currency = "EGP", tracking = `T-${randomUUID()}` as string | null,
      number = `CP-${randomUUID()}`, paymentStatus = "pending" } = {},
  ) {
    const id = randomUUID();
    await client.query(
      `insert into orders (id, organization_id, order_number, customer_id, status, currency, subtotal_minor, total_minor)
       values ($1, $2, $3, $4, $5, $6, $7, $7)`,
      [id, tenant, number, customers.get(tenant), status, currency, due]);
    await client.query(
      `insert into payments (organization_id, order_id, method, amount_minor, currency, status) values ($1, $2, $3, $4, $5, $6)`,
      [tenant, id, method, due, currency, paymentStatus]);
    if (tracking) {
      await client.query(
        "insert into shipments (organization_id, order_id, carrier, tracking_number, status) values ($1, $2, 'bosta', $3, 'delivered')",
        [tenant, id, tracking]);
    }
    return { id, tracking: tracking ?? "", number };
  }

  // Read as JSON so that a missing column reads as undefined.
  const payment = async (orderId: string) =>
    (await client.query<{ p: PaymentState }>("select to_jsonb(p) as p from payments p where order_id = $1", [orderId])).rows[0]!.p;
  const saved = async (tenant = org) =>
    (await client.query<{ files: number; lines: number }>(
      `select (select count(*)::int from settlement_files where organization_id = $1) as files,
              (select count(*)::int from settlement_lines where organization_id = $1) as lines`, [tenant])).rows[0]!;

  /** A statement in the simple format. The note makes each export's bytes different. */
  const file = (rows: Row[], note: string = randomUUID()) =>
    ["tracking,amount,currency,deduction_type,deduction_amount,note",
      ...rows.map((r) => [r.tracking, r.amount ?? 0, r.currency ?? "EGP", r.fee ? "delivery_fee" : "", r.fee ?? "", note].join(","))].join("\n");
  const importRows = (rows: Row[], repeats?: "skip" | "count", tenant = org) =>
    settlements.importFile(tenant, { content: file(rows), carrier: "bosta", ...(repeats ? { repeats } : {}) });
  const collect = (o: { tracking: string }, amount: number, extra: Partial<Row> = {}, repeats?: "skip" | "count") =>
    importRows([{ tracking: o.tracking, amount, ...extra }], repeats);
  const REPEATS = { name: "SettlementError", statusCode: 409, code: "settlement-repeats" };

  beforeAll(async () => {
    await client.connect();
    for (const tenant of [org, other]) {
      await client.query("insert into organizations (id, slug, name) values ($1, $2, 'COD')", [tenant, `cod-${tenant}`]);
      await approveStatements(client, tenant);
      customers.set(tenant, (await client.query<{ id: string }>(
        "insert into customers (organization_id, phone) values ($1, '+201000000100') returning id", [tenant])).rows[0]!.id);
    }
  });
  afterAll(async () => {
    await client.query("delete from settlement_lines where organization_id = any($1)", [[org, other]]);
    await client.query("delete from settlement_files where organization_id = any($1)", [[org, other]]);
    await client.query("delete from organizations where id = any($1)", [[org, other]]);
    await removeTestMembers(client);
    await client.end();
    await pool.end();
  });

  describe("what a statement does to the payment", () => {
    it("all of it: collected, with the time", async () => {
      const o = await order(50_000);
      expect(await collect(o, 50_000)).toMatchObject({ imported: 1, matched: 1, unmatched: 0, duplicate: false, collected: 1, partial: 0 });
      expect(await payment(o.id)).toMatchObject({ status: "collected", collected_minor: 50_000, amount_minor: 50_000, collected_at: expect.any(String) });
    });

    it("300 of 500: partially collected, never collected", async () => {
      const o = await order(50_000);
      expect(await collect(o, 30_000)).toMatchObject({ collected: 0, partial: 1, overCollected: 0 });
      expect(await payment(o.id)).toMatchObject({ status: "partially_collected", collected_minor: 30_000, amount_minor: 50_000, collected_at: null });
    });

    it("one piastre short is still partial", async () => {
      const o = await order(50_000);
      await collect(o, 49_999);
      expect((await payment(o.id)).status).toBe("partially_collected");
    });

    it("the rest arriving in a later file completes it once a person says to count it", async () => {
      const o = await order(50_000);
      expect(await collect(o, 30_000)).toMatchObject({ addedToEarlier: 0 });
      await expect(collect(o, 20_000)).rejects.toMatchObject(REPEATS);
      expect(await payment(o.id)).toMatchObject({ status: "partially_collected", collected_minor: 30_000 });
      expect(await collect(o, 20_000, {}, "count")).toMatchObject({ collected: 1, partial: 0, addedToEarlier: 1 });
      expect(await payment(o.id)).toMatchObject({ status: "collected", collected_minor: 50_000 });
    });

    it("zero: still pending", async () => {
      const o = await order(50_000);
      expect(await collect(o, 0)).toMatchObject({ matched: 1, collected: 0, partial: 0 });
      expect(await payment(o.id)).toMatchObject({ status: "pending", collected_minor: 0, collected_at: null });
    });

    it("an order on no statement is untouched", async () => {
      const [o, listed] = [await order(50_000), await order(50_000)];
      const before = await payment(o.id);
      await collect(listed, 50_000);
      expect(await payment(o.id)).toEqual(before);
      expect(before).toMatchObject({ status: "pending", collected_minor: 0, collected_at: null });
    });

    it("more than due: collected, with the surplus counted", async () => {
      const o = await order(50_000);
      expect(await collect(o, 70_000)).toMatchObject({ collected: 1, overCollected: 1 });
      expect(await payment(o.id)).toMatchObject({ status: "collected", collected_minor: 70_000, amount_minor: 50_000 });
    });

    it("only a courier fee, even one as big as the amount due: not a collection", async () => {
      const o = await order(50_000);
      expect(await collect(o, 0, { fee: 50_000 })).toMatchObject({ collected: 0, partial: 0, totalDeductionMinor: 50_000 });
      expect(await payment(o.id)).toMatchObject({ status: "pending", collected_minor: 0, collected_at: null });
    });

    it("cash with a fee: the fee is neither taken from the cash nor added to it", async () => {
      const [full, short] = [await order(50_000), await order(50_000)];
      await importRows([{ tracking: full.tracking, amount: 50_000, fee: 5_000 }, { tracking: short.tracking, amount: 45_000, fee: 5_000 }]);
      expect(await payment(full.id)).toMatchObject({ status: "collected", collected_minor: 50_000 });
      expect(await payment(short.id)).toMatchObject({ status: "partially_collected", collected_minor: 45_000 });
    });

    it("the courier's own export (pounds, one line per fee) follows the same rules", async () => {
      const [full, short, feeOnly] = [await order(50_000), await order(50_000), await order(50_000)];
      await settlements.importFile(org, {
        carrier: "bosta",
        content: ["Tracking Number,COD,Shipping Fees,Return Fees", `${full.tracking},500,65,0`, `${short.tracking},300,65,0`, `${feeOnly.tracking},0,65,20`].join("\n"),
      });
      expect(await payment(full.id)).toMatchObject({ status: "collected", collected_minor: 50_000 });
      expect(await payment(short.id)).toMatchObject({ status: "partially_collected", collected_minor: 30_000 });
      expect(await payment(feeOnly.id)).toMatchObject({ status: "pending", collected_minor: 0 });
    });

    it("another currency is kept as a line but never counted", async () => {
      const o = await order(50_000);
      expect(await collect(o, 50_000, { currency: "USD" })).toMatchObject({ matched: 1, otherCurrency: 1, collected: 0, partial: 0 });
      expect(await payment(o.id)).toMatchObject({ status: "pending", collected_minor: 0 });
      await importRows([{ tracking: o.tracking, amount: 20_000 }, { tracking: o.tracking, amount: 30_000, currency: "USD" }], "count");
      expect(await payment(o.id)).toMatchObject({ status: "partially_collected", collected_minor: 20_000 });
      const lines = await client.query("select currency, amount_minor from settlement_lines where order_id = $1 order by amount_minor", [o.id]);
      expect(lines.rows).toEqual([
        { currency: "EGP", amount_minor: 20_000 }, { currency: "USD", amount_minor: 30_000 }, { currency: "USD", amount_minor: 50_000 }]);
    });

    it("a dollar order is covered by dollars, not by pounds", async () => {
      const o = await order(5_000, { currency: "USD" });
      await collect(o, 5_000, { currency: "EGP" });
      expect((await payment(o.id)).status).toBe("pending");
      await collect(o, 5_000, { currency: "USD" });
      expect(await payment(o.id)).toMatchObject({ status: "collected", collected_minor: 5_000 });
    });

    it("a negative line alone: pending, and the negative cash stays visible", async () => {
      const o = await order(50_000);
      expect(await collect(o, -10_000)).toMatchObject({ collected: 0, partial: 0 });
      expect(await payment(o.id)).toMatchObject({ status: "pending", collected_minor: -10_000, collected_at: null });
    });

    it("a reversal reopens a collected payment, partly or completely", async () => {
      const o = await order(50_000);
      await collect(o, 50_000);
      expect(await collect(o, -20_000)).toMatchObject({ reopened: 1, partial: 1, collected: 0 });
      expect(await payment(o.id)).toMatchObject({ status: "partially_collected", collected_minor: 30_000, collected_at: null });
      await collect(o, -30_000);
      expect(await payment(o.id)).toMatchObject({ status: "pending", collected_minor: 0, collected_at: null });
    });

    it.each([0, -5_000])("nothing (or less) due, %i: cash never makes it collected", async (due) => {
      const o = await order(due);
      await collect(o, 10_000);
      expect(await payment(o.id)).toMatchObject({ status: "pending", collected_minor: 10_000, collected_at: null });
      // Once the due is corrected, the cash already reported counts.
      await client.query("update payments set amount_minor = 10000 where order_id = $1", [o.id]);
      expect((await payment(o.id)).status).toBe("collected");
    });

    it("a prepaid order's payment is not touched", async () => {
      const o = await order(50_000, { method: "prepaid" });
      const before = await payment(o.id);
      expect(await collect(o, 50_000)).toMatchObject({ matched: 1, noCodPayment: 1, collected: 0, partial: 0 });
      expect(await payment(o.id)).toEqual(before);
    });

    it.each(["failed", "returned"])("a %s payment keeps its status; the cash is recorded", async (status) => {
      const o = await order(50_000, { paymentStatus: status });
      await collect(o, 50_000);
      expect(await payment(o.id)).toMatchObject({ status, collected_minor: 50_000 });
    });

    it("'pending_collection' stays so without cash, and follows the cash after", async () => {
      const o = await order(50_000, { paymentStatus: "pending_collection" });
      await collect(o, 0, { fee: 500 });
      expect((await payment(o.id)).status).toBe("pending_collection");
      await collect(o, 10_000);
      expect((await payment(o.id)).status).toBe("partially_collected");
    });
  });

  describe("the status can't be claimed", () => {
    it("setting 'collected' by hand does not stick without the cash", async () => {
      const [none, some] = [await order(50_000), await order(50_000)];
      await collect(some, 30_000);
      // As the code before this fix did.
      await client.query("update payments set status = 'collected', collected_at = now() where order_id = any($1)", [[none.id, some.id]]);
      expect(await payment(none.id)).toMatchObject({ status: "pending", collected_at: null });
      expect(await payment(some.id)).toMatchObject({ status: "partially_collected", collected_at: null });
    });

    it("inserting a 'collected' payment without cash saves a pending one", async () => {
      const o = await order(50_000, { paymentStatus: "collected" });
      expect(await payment(o.id)).toMatchObject({ status: "pending", collected_at: null });
    });

    it("setting a covered payment back to pending does not stick either", async () => {
      const o = await order(50_000);
      await collect(o, 50_000);
      await client.query("update payments set status = 'pending' where order_id = $1", [o.id]);
      expect((await payment(o.id)).status).toBe("collected");
    });

    it("fulfilment is not collection: no order status changes the payment", async () => {
      const store = new PgOrderStore(pool);
      const [none, some] = [await order(50_000, { status: "pending" }), await order(50_000, { status: "pending" })];
      await collect(some, 30_000);
      const before = [await payment(none.id), await payment(some.id)];
      expect(before.map((p) => p.status)).toEqual(["pending", "partially_collected"]);
      for (const status of ["confirmed", "out_for_delivery", "delivered", "returned_to_sender", "cancelled", "closed", "pending"]) {
        for (const o of [none, some]) await store.updateStatus(org, o.id, status);
        expect([await payment(none.id), await payment(some.id)], status).toEqual(before);
      }
    });
  });

  describe("when the amount due changes", () => {
    const total = (id: string, minor: number) => client.query("update orders set total_minor = $2 where id = $1", [id, minor]);
    const due = (id: string, minor: number) => client.query("update payments set amount_minor = $2 where order_id = $1", [id, minor]);

    it("a partial keeps following the order's total: lowered to the cash it is collected, raised it owes more", async () => {
      const [lowered, raised] = [await order(50_000), await order(50_000)];
      await importRows([{ tracking: lowered.tracking, amount: 30_000 }, { tracking: raised.tracking, amount: 30_000 }]);
      await total(lowered.id, 30_000);
      expect(await payment(lowered.id)).toMatchObject({ amount_minor: 30_000, status: "collected", collected_at: expect.any(String) });
      await total(raised.id, 60_000);
      expect(await payment(raised.id)).toMatchObject({ amount_minor: 60_000, status: "partially_collected", collected_minor: 30_000 });
    });

    it("a pending one still follows", async () => {
      const o = await order(50_000);
      await total(o.id, 40_000);
      expect(await payment(o.id)).toMatchObject({ amount_minor: 40_000, status: "pending" });
    });

    it("a refund that lowers the total changes nothing on a collected payment", async () => {
      const o = await order(50_000);
      await collect(o, 50_000);
      const before = await payment(o.id);
      for (const minor of [40_000, 0, 45_000, 50_000]) {
        await total(o.id, minor);
        expect(await payment(o.id), String(minor)).toEqual(before);
      }
    });

    it("a total that dips to the cash and comes back does not leave a false 'collected'", async () => {
      const o = await order(50_000);
      await collect(o, 30_000);
      await total(o.id, 30_000);
      expect((await payment(o.id)).status).toBe("collected");
      await total(o.id, 50_000);
      expect(await payment(o.id)).toMatchObject({ status: "partially_collected", amount_minor: 50_000, collected_minor: 30_000, collected_at: null });
    });

    it("a collected payment whose total rises owes the difference, also after a reversal", async () => {
      const o = await order(50_000);
      await collect(o, 50_000);
      await total(o.id, 90_000);
      expect(await payment(o.id)).toMatchObject({ status: "partially_collected", amount_minor: 90_000, collected_minor: 50_000, collected_at: null });
      await collect(o, -10_000);
      expect(await payment(o.id)).toMatchObject({ status: "partially_collected", amount_minor: 90_000, collected_minor: 40_000 });
    });

    it("a refund, then a reversal: the reopened payment owes against the order's total, not the old due", async () => {
      const o = await order(50_000);
      await collect(o, 50_000);
      await total(o.id, 40_000);
      await collect(o, -20_000);
      expect(await payment(o.id)).toMatchObject({ status: "partially_collected", amount_minor: 40_000, collected_minor: 30_000 });
    });

    it("over-collected cash covers a raised total up to its amount", async () => {
      const o = await order(50_000);
      await collect(o, 60_000);
      const { collected_at } = await payment(o.id);
      await total(o.id, 60_000);
      expect(await payment(o.id)).toMatchObject({ status: "collected", amount_minor: 60_000, collected_at });
    });

    it("changed on the payment itself, the status follows at once and collected_at is set, kept, cleared", async () => {
      const o = await order(50_000);
      await collect(o, 50_000);
      const first = await payment(o.id);
      await due(o.id, 45_000); // still covered
      expect(await payment(o.id)).toMatchObject({ status: "collected", collected_at: first.collected_at });
      await collect(o, 1_000, {}, "count"); // more cash on a covered payment
      expect((await payment(o.id)).collected_at).toBe(first.collected_at);
      await due(o.id, 60_000);
      expect(await payment(o.id)).toMatchObject({ status: "partially_collected", collected_at: null });
      await collect(o, 9_000, {}, "count");
      const again = await payment(o.id);
      expect(again.status).toBe("collected");
      expect(new Date(again.collected_at!).getTime()).toBeGreaterThan(new Date(first.collected_at!).getTime());
    });
  });

  describe("the same statement again", () => {
    it("the same bytes change nothing", async () => {
      const o = await order(50_000);
      const input = { content: file([{ tracking: o.tracking, amount: 25_000 }]), carrier: "bosta" };
      const first = await settlements.importFile(org, input);
      const [state, count] = [await payment(o.id), await saved()];
      for (let i = 0; i < 2; i++) {
        expect(await settlements.importFile(org, input)).toMatchObject({ duplicate: true, imported: 0, fileId: first.fileId });
      }
      expect(await payment(o.id)).toEqual(state);
      expect(await saved()).toEqual(count);
    });

    it("exported again: refused with 409 and nothing saved, so half can't become whole", async () => {
      const [o, fresh] = [await order(50_000), await order(50_000)];
      await collect(o, 25_000);
      const count = await saved();
      await expect(importRows([{ tracking: fresh.tracking, amount: 50_000 }, { tracking: o.tracking, amount: 25_000 }]))
        .rejects.toMatchObject({ name: "SettlementError", statusCode: 409, code: "settlement-repeats" });
      expect(await saved()).toEqual(count);
      expect(await payment(o.id)).toMatchObject({ status: "partially_collected", collected_minor: 25_000 });
      expect((await payment(fresh.id)).status).toBe("pending");
    });

    it("'skip' imports only the other lines", async () => {
      const [o, fresh] = [await order(50_000), await order(50_000)];
      await collect(o, 25_000);
      const result = await importRows([{ tracking: o.tracking, amount: 25_000 }, { tracking: fresh.tracking, amount: 50_000 }], "skip");
      expect(result).toMatchObject({ skippedRepeats: 1, imported: 1, matched: 1, duplicate: false });
      expect(await payment(o.id)).toMatchObject({ status: "partially_collected", collected_minor: 25_000 });
      expect((await payment(fresh.id)).status).toBe("collected");
    });

    it("'count' takes them as separate collections", async () => {
      const o = await order(50_000);
      await collect(o, 25_000);
      expect(await importRows([{ tracking: o.tracking, amount: 25_000 }], "count")).toMatchObject({ skippedRepeats: 0, imported: 1, collected: 1 });
      expect(await payment(o.id)).toMatchObject({ status: "collected", collected_minor: 50_000 });
    });

    it.each([["one tracking number", false], ["two tracking numbers", true]])(
      "two amounts for one order in one file, on %s: asked about; the first line is the one kept", async (_name, secondParcel) => {
        const file2 = async () => {
          const o = await order(70_000);
          const second = secondParcel ? `T-${randomUUID()}` : o.tracking;
          if (secondParcel) {
            await client.query(
              "insert into shipments (organization_id, order_id, sequence, carrier, tracking_number, status) values ($1, $2, 2, 'bosta', $3, 'delivered')", [org, o.id, second]);
          }
          return { o, rows: [{ tracking: o.tracking, amount: 30_000 }, { tracking: second, amount: 50_000 }] };
        };
        const [skip, add] = [await file2(), await file2()];
        const count = await saved();
        await expect(importRows(skip.rows)).rejects.toMatchObject({ ...REPEATS, problemParams: { count: "1", identical: "0", added: "1", fees: "0" } });
        expect(await saved()).toEqual(count);
        expect(await payment(skip.o.id)).toMatchObject({ status: "pending", collected_minor: 0 });
        expect(await importRows(skip.rows, "skip")).toMatchObject({ skippedRepeats: 1, imported: 1, partial: 1, collected: 0 });
        expect(await payment(skip.o.id)).toMatchObject({ status: "partially_collected", collected_minor: 30_000 });
        expect(await importRows(add.rows, "count")).toMatchObject({ skippedRepeats: 0, imported: 2, collected: 1, overCollected: 1 });
        expect(await payment(add.o.id)).toMatchObject({ status: "collected", collected_minor: 80_000 });
      });

    it("two currencies for one order in one file need no choice", async () => {
      const o = await order(70_000);
      expect(await importRows([{ tracking: o.tracking, amount: 30_000 }, { tracking: o.tracking, amount: 50_000, currency: "USD" }]))
        .toMatchObject({ imported: 2, otherCurrency: 1, partial: 1 });
      expect((await payment(o.id)).collected_minor).toBe(30_000);
    });

    describe("fees", () => {
      const fees = async (id: string) =>
        (await client.query<{ n: number }>("select coalesce(sum(deduction_minor), 0)::int as n from settlement_lines where order_id = $1", [id])).rows[0]!.n;
      const FEE = { ...REPEATS, problemParams: { count: "1", identical: "0", added: "0", fees: "1" } };

      it("a corrected fee in a later file is asked about; whichever is chosen, the payment stays as it was", async () => {
        const [skip, add] = [await order(50_000), await order(50_000)];
        for (const [o, choice, total] of [[skip, "skip", 5_000], [add, "count", 10_500]] as const) {
          await collect(o, 30_000, { fee: 5_000 });
          const before = await payment(o.id);
          await expect(collect(o, 0, { fee: 5_500 })).rejects.toMatchObject(FEE);
          expect(await fees(o.id)).toBe(5_000);
          expect(await collect(o, 0, { fee: 5_500 }, choice)).toMatchObject({ skippedRepeats: choice === "skip" ? 1 : 0 });
          expect(await fees(o.id)).toBe(total);
          expect(await payment(o.id)).toMatchObject({
            status: "partially_collected", collected_minor: before.collected_minor, amount_minor: before.amount_minor, collected_at: null });
        }
      });

      it("so is a second file with only fees", async () => {
        const o = await order(50_000);
        await collect(o, 0, { fee: 5_000 });
        await expect(collect(o, 0, { fee: 5_500 })).rejects.toMatchObject(FEE);
        await collect(o, 0, { fee: 5_500 }, "skip");
        expect(await fees(o.id)).toBe(5_000);
        expect(await payment(o.id)).toMatchObject({ status: "pending", collected_minor: 0 });
      });

      it("the courier's corrected export: same cash, other fee", async () => {
        const o = await order(50_000);
        const send = (fee: number, repeats?: "skip") => settlements.importFile(org, {
          carrier: "bosta", content: `Tracking Number,COD,Shipping Fees\n${o.tracking},300,${fee}`, ...(repeats ? { repeats } : {}) });
        await send(50);
        await expect(send(55)).rejects.toMatchObject({ ...REPEATS, problemParams: { count: "2", identical: "1", added: "0", fees: "1" } });
        await send(55, "skip");
        expect([await fees(o.id), (await payment(o.id)).collected_minor]).toEqual([5_000, 30_000]);
      });

      it("two parcels' fees in one file, a first fee after the cash, and a fee of another type need no choice", async () => {
        const [parcels, later] = [await order(50_000), await order(50_000)];
        await importRows([{ tracking: parcels.tracking, fee: 5_000 }, { tracking: parcels.tracking, fee: 6_000 }]);
        expect(await fees(parcels.id)).toBe(11_000);
        await collect(later, 30_000);
        await collect(later, 0, { fee: 5_000 });
        await settlements.importFile(org, { carrier: "bosta", content: `tracking,amount,deduction_type,deduction_amount\n${later.tracking},0,return_fee,2000` });
        expect(await fees(later.id)).toBe(7_000);
        expect(await payment(later.id)).toMatchObject({ status: "partially_collected", collected_minor: 30_000 });
      });
    });

    it("a file skipped whole can still be counted later", async () => {
      const o = await order(50_000);
      await collect(o, 25_000);
      const input = { content: file([{ tracking: o.tracking, amount: 25_000 }]), carrier: "bosta" };
      const count = await saved();
      expect(await settlements.importFile(org, { ...input, repeats: "skip" })).toMatchObject({ imported: 0, skippedRepeats: 1, duplicate: false });
      expect(await saved()).toEqual(count);
      expect(await settlements.importFile(org, { ...input, repeats: "count" })).toMatchObject({ duplicate: false, collected: 1 });
    });

    it("a repeat inside one file is asked about too", async () => {
      const twice = (o: { tracking: string }) => [{ tracking: o.tracking, amount: 25_000 }, { tracking: o.tracking, amount: 25_000 }];
      const [skip, both] = [await order(50_000), await order(50_000)];
      await expect(importRows(twice(skip))).rejects.toMatchObject({ statusCode: 409, code: "settlement-repeats" });
      expect(await payment(skip.id)).toMatchObject({ status: "pending", collected_minor: 0 });
      expect(await importRows(twice(skip), "skip")).toMatchObject({ skippedRepeats: 1, imported: 1 });
      expect(await payment(skip.id)).toMatchObject({ status: "partially_collected", collected_minor: 25_000 });
      await importRows(twice(both), "count");
      expect(await payment(both.id)).toMatchObject({ status: "collected", collected_minor: 50_000 });
    });

    it("a repeated fee is a repeat; a line with no money is not", async () => {
      const o = await order(50_000);
      await collect(o, 0, { fee: 5_000 });
      await expect(collect(o, 0, { fee: 5_000 })).rejects.toMatchObject({ code: "settlement-repeats" });
      await collect(o, 0);
      await expect(collect(o, 0)).resolves.toMatchObject({ imported: 1 });
    });

    it("another currency, a new fee or a reversal needs no choice", async () => {
      const o = await order(50_000);
      await collect(o, 25_000);
      await expect(collect(o, 25_000, { currency: "USD" })).resolves.toMatchObject({ otherCurrency: 1 });
      await expect(collect(o, 0, { fee: 700 })).resolves.toMatchObject({ imported: 1 });
      await expect(collect(o, -5_000)).resolves.toMatchObject({ partial: 1 });
      expect((await payment(o.id)).collected_minor).toBe(20_000);
    });

    it("a corrected amount (300, then 500 of 700) is not added to the first without a choice", async () => {
      const [skip, add] = [await order(70_000), await order(70_000)];
      for (const o of [skip, add]) {
        await collect(o, 30_000);
        const count = await saved();
        await expect(collect(o, 50_000)).rejects.toMatchObject({
          ...REPEATS, problemParams: { count: "1", identical: "0", added: "1", tracking: expect.stringContaining(o.tracking.slice(0, 20)) } });
        expect(await saved()).toEqual(count);
        expect(await payment(o.id)).toMatchObject({ status: "partially_collected", collected_minor: 30_000 });
      }
      expect(await collect(skip, 50_000, {}, "skip")).toMatchObject({ skippedRepeats: 1, imported: 0, collected: 0 });
      expect(await payment(skip.id)).toMatchObject({ status: "partially_collected", collected_minor: 30_000 });
      expect(await collect(add, 50_000, {}, "count")).toMatchObject({ skippedRepeats: 0, addedToEarlier: 1, collected: 1, overCollected: 1 });
      expect(await payment(add.id)).toMatchObject({ status: "collected", collected_minor: 80_000 });
    });

    it("'skip' leaves out both kinds and imports the rest; the question counts each kind", async () => {
      const [same, revised, fresh] = [await order(50_000), await order(50_000), await order(50_000)];
      await importRows([{ tracking: same.tracking, amount: 20_000 }, { tracking: revised.tracking, amount: 20_000 }]);
      const rows = [{ tracking: same.tracking, amount: 20_000 }, { tracking: revised.tracking, amount: 30_000 }, { tracking: fresh.tracking, amount: 50_000 }];
      await expect(importRows(rows)).rejects.toMatchObject({ ...REPEATS, problemParams: { count: "2", identical: "1", added: "1" } });
      expect(await importRows(rows, "skip")).toMatchObject({ skippedRepeats: 2, imported: 1, collected: 1 });
      for (const o of [same, revised]) expect((await payment(o.id)).collected_minor).toBe(20_000);
    });

    it.each([["the same amount", 30_000], ["another amount", 25_000]])(
      "%s for one order under another spelling of its tracking is asked about", async (_name, again) => {
        const o = await order(60_000, { tracking: null });
        const digits = String(Math.floor(Math.random() * 1e12)).padStart(12, "5");
        const send = (tracking: string, amount: number, repeats?: "count") =>
          settlements.importFile(org, { carrier: "bosta", content: `Tracking Number,Business Reference,COD\n${tracking},${o.number},${amount / 100}`, ...(repeats ? { repeats } : {}) });
        await send(digits, 30_000);
        for (const spelling of [`0${digits}`, `${digits[0]}.${digits.slice(1, 3)}E+11`]) {
          await expect(send(spelling, again)).rejects.toMatchObject(REPEATS);
        }
        expect(await payment(o.id)).toMatchObject({ status: "partially_collected", collected_minor: 30_000 });
        expect(await send(`0${digits}`, again, "count")).toMatchObject({ addedToEarlier: 1 });
        expect((await payment(o.id)).collected_minor).toBe(30_000 + again);
      });
  });

  describe("which order a line belongs to", () => {
    const exported = (tracking: string, ref: string, pounds: number) =>
      settlements.importFile(org, { carrier: "bosta", content: `Tracking Number,Business Reference,COD\n${tracking},${ref},${pounds}` });

    it("the order number finds it when the tracking doesn't", async () => {
      const o = await order(50_000, { tracking: null });
      expect(await exported(randomUUID(), o.number, 300)).toMatchObject({ matched: 1, partial: 1 });
      expect((await payment(o.id)).status).toBe("partially_collected");
    });

    it("a reference naming two orders matches neither", async () => {
      const [current, renamed] = [await order(50_000, { tracking: null }), await order(50_000, { tracking: null })];
      await client.query("update orders set previous_order_number = $2 where id = $1", [renamed.id, current.number]);
      expect(await exported(randomUUID(), current.number, 500)).toMatchObject({ matched: 0, unmatched: 1, collected: 0 });
      for (const o of [current, renamed]) expect(await payment(o.id)).toMatchObject({ status: "pending", collected_minor: 0 });
    });

    it("the parcel's own tracking wins over a reference to another order", async () => {
      const [parcel, named] = [await order(50_000), await order(50_000)];
      await exported(parcel.tracking, named.number, 500);
      expect([(await payment(parcel.id)).status, (await payment(named.id)).status]).toEqual(["collected", "pending"]);
    });
  });

  describe("two businesses", () => {
    it("the same file, tracking and order number: each business only its own", async () => {
      const shared = { tracking: `SHARED-${randomUUID()}`, number: `SAME-${randomUUID()}` };
      const mine = await order(50_000, shared);
      const theirs = await order(50_000, { ...shared, tenant: other });
      const content = file([{ tracking: shared.tracking, amount: 30_000 }]);
      const before = [await payment(theirs.id), await saved(other)];
      expect(await settlements.importFile(org, { content, carrier: "bosta" })).toMatchObject({ duplicate: false, partial: 1 });
      expect(await payment(mine.id)).toMatchObject({ status: "partially_collected", collected_minor: 30_000 });
      expect([await payment(theirs.id), await saved(other)]).toEqual(before);
      expect(await settlements.importFile(other, { content, carrier: "bosta" })).toMatchObject({ duplicate: false, partial: 1 });
      for (const o of [mine, theirs]) expect((await payment(o.id)).collected_minor).toBe(30_000);
    });

    it("a tracking number of the other business is unmatched here", async () => {
      const theirs = await order(50_000, { tenant: other });
      expect(await collect(theirs, 50_000)).toMatchObject({ matched: 0, unmatched: 1 });
      expect((await payment(theirs.id)).status).toBe("pending");
    });

    it("works as a signed-in finance member under row security, but not for the other business or a sales agent", async () => {
      const [finance, sales] = [await addTestMember(client, org, "finance"), await addTestMember(client, org, "sales_agent")];
      const [o, theirs] = [await order(50_000), await order(50_000, { tenant: other })];
      const input = { content: file([{ tracking: o.tracking, amount: 30_000 }]), carrier: "bosta" };
      await runWithUser(finance, () => settlements.importFile(org, input));
      expect(await runWithUser(finance, () => settlements.importFile(org, input))).toMatchObject({ duplicate: true });
      expect(await payment(o.id)).toMatchObject({ status: "partially_collected", collected_minor: 30_000 });
      const count = await saved(other);
      await expect(runWithUser(finance, () => importRows([{ tracking: theirs.tracking, amount: 50_000 }], undefined, other))).rejects.toThrow();
      await expect(runWithUser(sales, () => collect(o, 20_000, {}, "count"))).rejects.toMatchObject({ code: "42501" });
      expect(await saved(other)).toEqual(count);
      expect((await payment(o.id)).collected_minor).toBe(30_000);
    });
  });

  it("a semicolon file with commas inside its cells is read by its own columns", async () => {
    const [fee, address] = [await order(50_000), await order(50_000)];
    await settlements.importFile(org, { carrier: "bosta", content: `Tracking;Shipping Fees;COD;Notes\n${fee.tracking};1,900;300;` });
    await settlements.importFile(org, { carrier: "bosta", content: `Tracking;Address;COD;Shipping Fees;Notes\n${address.tracking};Nasr St, 1200;300;50;` });
    for (const o of [fee, address]) expect(await payment(o.id)).toMatchObject({ status: "partially_collected", collected_minor: 30_000 });
  });

  it("money on a row with no tracking number is counted, not imported", async () => {
    const o = await order(50_000);
    const result = await settlements.importFile(org, {
      carrier: "bosta", content: `Tracking Number,COD,Shipping Fees\n${o.tracking},300,50\n,300,50\n,0,20\n,,\n` });
    expect(result).toMatchObject({ rowsWithoutTracking: 2, matched: 2, unmatched: 0, totalDeductionMinor: 5_000 });
    expect((await payment(o.id)).collected_minor).toBe(30_000);
    expect(await collect(await order(50_000), 50_000)).toMatchObject({ rowsWithoutTracking: 0 });
  });

  it("a file that fails part-way leaves nothing, and can be sent again", async () => {
    const [good, tooMuch] = [await order(50_000), await order(50_000)];
    const count = await saved();
    // Each line fits; their sum does not fit the column.
    const input = {
      carrier: "bosta", repeats: "count" as const,
      content: file([{ tracking: good.tracking, amount: 50_000 }, { tracking: tooMuch.tracking, amount: 2_000_000_000 }, { tracking: tooMuch.tracking, amount: 2_000_000_001 }]),
    };
    for (let i = 0; i < 2; i++) await expect(settlements.importFile(org, input)).rejects.toMatchObject({ name: "SettlementError", statusCode: 400 });
    expect(await saved()).toEqual(count);
    for (const o of [good, tooMuch]) expect(await payment(o.id)).toMatchObject({ status: "pending", collected_minor: 0 });
  });

  describe("at the same time", () => {
    it("one file uploaded five times is saved once", async () => {
      const o = await order(50_000);
      const input = { content: file([{ tracking: o.tracking, amount: 10_000 }]), carrier: "bosta" };
      const results = await Promise.all(Array.from({ length: 5 }, () => settlements.importFile(org, input)));
      expect(results.filter((r) => !r.duplicate)).toHaveLength(1);
      expect(new Set(results.map((r) => r.fileId)).size).toBe(1);
      expect((await payment(o.id)).collected_minor).toBe(10_000);
    });

    it("part-payments of one order: one is saved and the others asked about; sent with 'count', all are", async () => {
      for (let round = 0; round < 4; round++) {
        const asked = await order(60_000);
        const results = await Promise.allSettled([10_000, 20_000, 30_000].map((amount) => collect(asked, amount)));
        const refused = results.filter((r) => r.status === "rejected");
        expect(refused).toHaveLength(2);
        for (const r of refused) expect(r.reason).toMatchObject(REPEATS);
        expect((await payment(asked.id)).status).toBe("partially_collected");

        const o = await order(60_000);
        await Promise.all([10_000, 20_000, 30_000].map((amount) => collect(o, amount, {}, "count")));
        expect(await payment(o.id)).toMatchObject({ status: "collected", collected_minor: 60_000 });
      }
    }, 20_000);

    it("overlapping re-exports: one is saved, the other is asked about", async () => {
      for (let round = 0; round < 3; round++) {
        const [a, b, c] = [await order(50_000), await order(50_000), await order(50_000)];
        const rows = [a, b].map((o) => ({ tracking: o.tracking, amount: 25_000 }));
        const results = await Promise.allSettled([importRows(rows), importRows([...rows, { tracking: c.tracking, amount: 25_000 }])]);
        const refused = results.filter((r) => r.status === "rejected");
        expect(refused).toHaveLength(1);
        expect(refused[0]!.reason).toMatchObject({ statusCode: 409, code: "settlement-repeats" });
        for (const o of [a, b]) expect(await payment(o.id)).toMatchObject({ status: "partially_collected", collected_minor: 25_000 });
      }
    }, 20_000);

    it("two files listing 30 orders in opposite order both finish", async () => {
      const orders = await Promise.all(Array.from({ length: 30 }, () => order(30_000)));
      const rows = (amount: number) => orders.map((o) => ({ tracking: o.tracking, amount }));
      await Promise.all([importRows(rows(10_000), "count"), importRows(rows(20_000).reverse(), "count")]);
      for (const o of orders) expect(await payment(o.id)).toMatchObject({ status: "collected", collected_minor: 30_000 });
    }, 20_000);

    /** Lines written straight into the table, for writers other than the import. */
    async function addLine(db: ClientBase, orderId: string, amount: number) {
      const id = randomUUID();
      await db.query("insert into settlement_files (id, organization_id, file_hash, carrier, line_count) values ($1, $2, $3, 'bosta', 1)", [id, org, id]);
      await db.query(
        "insert into settlement_lines (organization_id, file_id, tracking_number, order_id, amount_minor, currency) values ($1, $2, 'T', $3, $4, 'EGP')",
        [org, id, orderId, amount]);
    }
    const waitUntilBlockedBy = async (pid: number) => {
      for (let i = 0; i < 200; i++) {
        const { rows } = await client.query("select 1 from pg_stat_activity where $1 = any(pg_blocking_pids(pid))", [pid]);
        if (rows.length) return;
        await new Promise((r) => setTimeout(r, 20));
      }
      throw new Error("nothing waited for the lock");
    };
    const pidOf = async (db: Client) => (await db.query<{ pid: number }>("select pg_backend_pid() as pid")).rows[0]!.pid;

    it("recomputing waits for another writer and then sees its cash; repeating it changes nothing", async () => {
      const { recomputeCollections } = await import("../src/contexts/finance/settlements/collections");
      const o = await order(50_000);
      const [one, two] = [new Client({ connectionString: databaseUrl }), new Client({ connectionString: databaseUrl })];
      await Promise.all([one.connect(), two.connect()]);
      try {
        for (const db of [one, two]) {
          await db.query("begin");
          await addLine(db, o.id, 25_000);
        }
        await recomputeCollections(one as never, org, [o.id]);
        const waiting = recomputeCollections(two as never, org, [o.id]);
        await waitUntilBlockedBy(await pidOf(one));
        await one.query("commit");
        await waiting;
        await two.query("commit");
        const done = await payment(o.id);
        expect(done).toMatchObject({ status: "collected", collected_minor: 50_000 });
        for (let i = 0; i < 3; i++) await recomputeCollections(one as never, org, [o.id, o.id]);
        expect(await payment(o.id)).toMatchObject({ status: "collected", collected_minor: 50_000, collected_at: done.collected_at });
      } finally {
        await Promise.all([one.end(), two.end()]);
      }
    }, 20_000);

    it("a deadlock with an order refresh is retried, not shown, and counts once", async () => {
      const pair = [await order(50_000), await order(50_000)];
      const byPayment = (await Promise.all(pair.map(async (o) => ({ ...o, payment: (await payment(o.id)).id }))))
        .sort((x, y) => (x.payment < y.payment ? -1 : 1));
      const refresh = new Client({ connectionString: databaseUrl });
      await refresh.connect();
      try {
        const pid = await pidOf(refresh);
        const total = (o: { id: string }) => refresh.query("update orders set total_minor = 60000 where id = $1", [o.id]);
        const count = await saved();
        await refresh.query("begin");
        await total(byPayment[1]!); // holds the payment the import locks last
        const importing = importRows(pair.map((o) => ({ tracking: o.tracking, amount: 30_000 })));
        importing.catch(() => undefined); // awaited below
        await waitUntilBlockedBy(pid);
        await total(byPayment[0]!); // now each waits for the other; Postgres stops the import
        await refresh.query("commit");
        await expect(importing).resolves.toMatchObject({ partial: 2, duplicate: false });
        expect(await saved()).toEqual({ files: count.files + 1, lines: count.lines + 2 });
        for (const o of pair) expect(await payment(o.id)).toMatchObject({ amount_minor: 60_000, collected_minor: 30_000, status: "partially_collected" });
      } finally {
        await refresh.end();
      }
    }, 20_000);
  });

  it("whatever happens, 'collected' means same-currency cash >= due > 0, and due >= the order's total", async () => {
    // Small seeded generator, so a failure repeats (seed and step are in the message).
    const random = (seed: number) => () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    await Promise.all(Array.from({ length: 40 }, async (_, seed) => {
      const next = random(seed + 1);
      const pick = <T,>(values: readonly T[]): T => values[Math.floor(next() * values.length)]!;
      let [total, cash] = [30_000, 0];
      const o = await order(total);
      const steps: string[] = [];
      for (let step = 0; step < 20; step++) {
        const action = pick(["cash", "cash", "pair", "fee", "total", "total"] as const);
        if (action === "total") {
          total = pick([-1_000, 0, 1, 10_000, 20_000, 30_000, 45_000]);
          await client.query("update orders set total_minor = $2 where id = $1", [o.id, total]);
          steps.push(`total ${total}`);
        } else if (action === "pair") {
          // Two amounts in one file: refused without a choice, both counted with it.
          const rows = pick([[10_000, 5_000], [1, 9_999], [15_000, 30_000]]).map((amount) => ({ tracking: o.tracking, amount }));
          const before = await payment(o.id);
          await expect(importRows(rows)).rejects.toMatchObject(REPEATS);
          expect(await payment(o.id)).toEqual(before);
          await importRows(rows, "count");
          cash += rows[0]!.amount + rows[1]!.amount;
          steps.push(`pair ${rows.map((r) => r.amount).join("+")}`);
        } else {
          const amount = action === "fee" ? 0 : pick([-20_000, -10_000, -1, 1, 9_999, 10_000, 15_000, 30_000]);
          const currency = pick(["EGP", "EGP", "EGP", "USD"]);
          await importRows([{ tracking: o.tracking, amount, currency, fee: pick([0, 500, 30_000]) }], "count");
          if (currency === "EGP") cash += amount;
          steps.push(`${currency} ${amount}`);
        }
        const p = await payment(o.id);
        const where = `seed ${seed}: ${steps.join(", ")} -> ${p.status}, due ${p.amount_minor}, total ${total}, cash ${cash}`;
        expect(p.collected_minor, where).toBe(cash);
        expect(p.collected_at !== null, where).toBe(p.status === "collected");
        if (p.status === "collected") {
          expect(p.amount_minor, where).toBeGreaterThan(0);
          expect(cash, where).toBeGreaterThanOrEqual(p.amount_minor);
          // A refund may leave the total lower, never higher.
          expect(p.amount_minor, where).toBeGreaterThanOrEqual(total);
        } else {
          expect(p.amount_minor, where).toBe(total);
          expect(p.status, where).toBe(total > 0 && cash > 0 ? "partially_collected" : "pending");
          if (total > 0) expect(cash, where).toBeLessThan(total);
        }
      }
    }));
  }, 60_000);
});
