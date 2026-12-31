import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { ExportService } from "../src/contexts/analytics/exports/service";
import { ordersNow } from "../src/contexts/automation/flows/facts";
import { CrmService } from "../src/contexts/customers/crm/service";
import { FinanceService } from "../src/contexts/finance/finance/service";
import { DepositService } from "../src/contexts/finance/payments/deposit-service";
import { applySavedMoney, applyShopifyMoney, cashToAsk, checkParcelCash, DEPOSITS_KEY } from "../src/contexts/finance/payments/deposits";
import type { ShopifyMoney } from "../src/contexts/finance/payments/split-due";
import { csvSettlementParser, SettlementService } from "../src/contexts/finance/settlements/service";
import { PgShipmentStore } from "../src/contexts/fulfillment/shipments/pg-store";
import type { BostaCreateDelivery, BostaDelivery } from "../src/contexts/integration/integrations/bosta/client";
import { BostaService } from "../src/contexts/integration/integrations/bosta/service";
import { takeOrderMoney } from "../src/contexts/integration/integrations/shopify/order-money";
import { ConfirmationService } from "../src/contexts/sales/confirmations/service";
import { CallQueueService } from "../src/contexts/sales/confirmations/queue-service";
import { PgOrderStore } from "../src/contexts/sales/orders/pg-store";
import { OperixPool } from "../src/infrastructure/supabase/pool";
import { runWithUser } from "../src/infrastructure/supabase/request-context";
import { withOrg } from "../src/infrastructure/supabase/with-org";
import { addTestMember, removeTestMembers } from "./helpers/act-as";
import { approveStatements } from "./helpers/statements";

/**
 * An order of 1,000 with a deposit of 200: the courier collects 800, whatever
 * order things happen in. Real services and Postgres; Bosta is played here.
 */
const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";

describe.skipIf(process.env.RUN_DB_TESTS !== "1")("deposits (DB)", () => {
  const db = new Client({ connectionString: databaseUrl });
  const pool = new OperixPool({ connectionString: databaseUrl });
  const store = new PgOrderStore(pool);
  const deposits = new DepositService(pool);
  const settlements = new SettlementService({ pool, clock: { now: () => new Date() }, parsers: [csvSettlementParser("bosta")] });
  const orgs: string[] = [];
  let org = "";
  let id = "";

  /** What Bosta was asked for, and what happens while SATURN looks or sends. */
  let sent: BostaCreateDelivery[] = [];
  let listed: BostaDelivery[] = [];
  let onSearch: () => Promise<void> = async () => {};
  let onCreate: () => Promise<void> = async () => {};
  const delivery = (reference: string, tracking: string, codMinor: number | null): BostaDelivery => ({
    id: tracking, trackingNumber: tracking, stateCode: 10, stateValue: "x", businessReference: reference,
    updatedAt: new Date(), createdAt: new Date(), receiverPhone: null, codMinor, timeline: [],
  });
  const bosta = new BostaService(
    pool, new PgShipmentStore(pool),
    { transition: (t: string, o: string, status: string) => db.query("update orders set status = $3 where organization_id = $1 and id = $2", [t, o, status]) } as never,
    () => ({
      searchDeliveries: async () => listed,
      searchByReference: async () => { await onSearch(); return []; },
      createDelivery: async (input: BostaCreateDelivery) => { sent.push(input); await onCreate(); const t = String(Date.now()).slice(-9) + sent.length; return { id: t, trackingNumber: t }; },
      getDelivery: async (t: string) => { const found = listed.find((d) => d.trackingNumber === t); if (!found) throw new Error("no"); return found; },
    }) as never,
  );
  const send = async (order = id) => (await bosta.createDeliveries(org, [order], null, () => "Cairo"))[0]!;

  const business = async (on: boolean) => {
    const made = randomUUID();
    orgs.push(made);
    await db.query("insert into organizations (id, slug, name) values ($1, $2, 'Deposits')", [made, `dep-${made}`]);
    await db.query("insert into bosta_connections (organization_id, api_key, webhook_secret, active) values ($1, 'k', 's', true)", [made]);
    if (on) await db.query("insert into tenant_settings (organization_id, key, value) values ($1, $2, '{\"enabled\": true}')", [made, DEPOSITS_KEY]);
    return made;
  };
  /** As the importer leaves it: "paid" is prepaid, all else cash on delivery for the total. */
  const place = async ({ status = "confirmed", financial = "pending", total = 100_000, imported = true, to = org } = {}) => {
    const method = financial === "paid" ? "prepaid" : "cod";
    const [order, customer, address] = [randomUUID(), randomUUID(), randomUUID()];
    await db.query("insert into customers (id, organization_id, phone, full_name) values ($1, $2, $3, 'Mona')", [customer, to, `+2010${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`]);
    await db.query("insert into addresses (id, organization_id, customer_id, line1, governorate_code, city) values ($1, $2, $3, '12 Some Street', 'CAI', 'Cairo')", [address, to, customer]);
    await db.query(
      `insert into orders (id, organization_id, order_number, customer_id, address_id, status, currency, subtotal_minor, total_minor)
       values ($1, $2, $3, $4, $5, $6, 'EGP', $7, $7)`, [order, to, `D-${order.slice(0, 8)}`, customer, address, status, total]);
    await db.query("insert into payments (organization_id, order_id, method, amount_minor, currency) values ($1, $2, $3, $4, 'EGP')", [to, order, method, total]);
    if (imported) {
      await db.query("insert into shopify_order_imports (organization_id, order_id, shopify_order_id, status, payload) values ($1, $2::uuid, $2::uuid::text, 'imported', $3)",
        [to, order, JSON.stringify({ financial_status: financial, total_price: "1000.00" })]);
    }
    return order;
  };
  const figures = (received: number, over: Partial<ShopifyMoney> = {}, total = 100_000): ShopifyMoney => ({
    receivedMinor: received, refundedMinor: 0, capturableMinor: 0, outstandingMinor: total - received, moneyCurrency: "EGP",
    financialStatus: received === 0 ? "pending" : received < total ? "partially_paid" : "paid", ...over,
  });
  const read = (received: number, over: Partial<ShopifyMoney> = {}, total = 100_000, order = id) =>
    withOrg(pool, org, (c) => applyShopifyMoney(c, org, order, figures(received, over, total)));
  const total = (minor: number) => db.query("update orders set total_minor = $2, subtotal_minor = $2 where id = $1", [id, minor]);
  const pay = async (order = id) =>
    (await db.query("select method, amount_minor, prepaid_minor, collected_minor, status from payments where order_id = $1", [order])).rows[0] as
      { method: string; amount_minor: number; prepaid_minor: number; collected_minor: number; status: string };
  const questions = async (order = id) =>
    (await db.query("select reason_code, metadata from exceptions where order_id = $1 and status = 'open' and reason_code not like 'SHIPMENT%' order by created_at", [order])).rows as
      { reason_code: string; metadata: Record<string, unknown> }[];
  const cod = (amount: number, prepaid: number) => expect.objectContaining({ method: "cod", amount_minor: amount, prepaid_minor: prepaid, collected_minor: 0, status: "pending" });
  const parcel = async (status = "in_transit", order = id) => {
    const tracking = `T-${randomUUID()}`;
    await db.query("insert into shipments (organization_id, order_id, carrier, tracking_number, status) values ($1, $2, 'bosta', $3, $4)", [org, order, tracking, status]);
    return tracking;
  };

  beforeAll(() => db.connect());
  beforeEach(async () => {
    sent = []; listed = []; onSearch = async () => {}; onCreate = async () => {};
    org = await business(true);
    id = await place();
  });
  afterAll(async () => {
    for (const table of ["audit_log", "settlement_lines", "settlement_files"]) await db.query(`delete from ${table} where organization_id = any($1)`, [orgs]);
    await removeTestMembers(db);
    await db.query("delete from organizations where id = any($1)", [orgs]);
    await db.end();
    await pool.end();
  });

  describe("before a parcel exists", () => {
    it("unpaid: all of it is collected", async () => {
      await read(0);
      expect(await pay()).toEqual(cod(100_000, 0));
      expect(await send()).toMatchObject({ ok: true });
      expect(sent[0]!.codAmount).toBe(1000);
    });

    it("a deposit at import, or later: the rest is collected; reading it again changes nothing", async () => {
      await read(20_000);
      expect(await pay()).toEqual(cod(80_000, 20_000));
      expect(await read(20_000)).toEqual({ changed: false, opened: null });
      await read(35_000); // a second part, by another method
      expect(await pay()).toEqual(cod(65_000, 35_000));
      expect((await db.query("select count(*)::int n from audit_log where object_id = $1 and action = 'payment.deposit_applied'", [id])).rows[0].n).toBe(2);
      expect(await questions()).toEqual([]);
      expect(await send()).toMatchObject({ ok: true });
      expect(sent[0]!.codAmount).toBe(650);
    });

    it("paid in full: nothing is collected; the total raised afterwards: the difference", async () => {
      await read(100_000);
      expect(await pay()).toMatchObject({ method: "prepaid", amount_minor: 100_000, prepaid_minor: 0 });
      await total(110_000);
      // Shopify's figures are older than the new total: not sent with nothing to collect.
      const early = await send();
      expect(early).toMatchObject({ ok: false, error: expect.stringContaining("1000.00 of 1100.00 EGP was paid") as string });
      await read(100_000, {}, 110_000);
      expect(await pay()).toEqual(cod(10_000, 100_000));
      expect(await send()).toMatchObject({ ok: true });
      expect(sent.map((s) => s.codAmount)).toEqual([100]);
    });

    it.each<[string, Partial<ShopifyMoney>]>([
      ["refunded", { financialStatus: "refunded", refundedMinor: 20_000 }],
      ["partially_refunded", { financialStatus: "partially_refunded", refundedMinor: 5_000 }],
      ["authorized", { financialStatus: "authorized", receivedMinor: 0, outstandingMinor: 100_000, capturableMinor: 100_000 }],
      ["voided", { financialStatus: "voided", receivedMinor: 0, outstandingMinor: 100_000 }],
      ["partially_paid", { moneyCurrency: "USD" }],
      ["partially_paid", { receivedMinor: null }],
      ["partially_paid", { outstandingMinor: 70_000 }],
    ])("%s, unclear or in another currency: nothing changes and it isn't sent (%#)", async (word, over) => {
      await read(20_000, over);
      expect(await pay()).toEqual(cod(100_000, 0));
      expect(await send()).toMatchObject({ ok: false, error: expect.stringContaining(word) as string });
      expect(sent).toEqual([]);
    });

    it("the order edited to 1,200 and to 150, before and after Shopify says so", async () => {
      await read(20_000);
      await total(120_000);
      expect(await pay()).toEqual(cod(100_000, 20_000));
      await read(20_000, {}, 120_000);
      expect(await pay()).toEqual(cod(100_000, 20_000));
      await total(15_000);
      expect(await pay()).toEqual(cod(0, 20_000));
      await read(20_000, { financialStatus: "paid" }, 15_000);
      expect(await pay()).toMatchObject({ method: "prepaid", amount_minor: 15_000, prepaid_minor: 0 });
      expect(await questions()).toEqual([{ reason_code: "PAID_MORE_THAN_TOTAL", metadata: expect.objectContaining({ surplusMinor: 5_000, receivedMinor: 20_000, totalMinor: 15_000 }) as object }]);
      await read(20_000, { financialStatus: "paid" }, 15_000);
      expect(await questions()).toHaveLength(1);
      // Given back in Shopify: the question is answered.
      await read(20_000, { financialStatus: "partially_refunded", refundedMinor: 5_000, outstandingMinor: 0 }, 15_000);
      expect(await questions()).toEqual([]);
    });

    it("a cancelled order keeps its amount, and an open one with a deposit counts as paid when it is cancelled", async () => {
      const facts = async () => (await db.query("select prepaid from cancellation_facts($1, $2)", [org, id])).rows[0].prepaid;
      expect(await facts()).toBe(false);
      await read(20_000);
      // Whatever Shopify's saved word is later.
      await db.query("update shopify_order_imports set financial_status = 'pending' where order_id = $1", [id]);
      expect(await facts()).toBe(true);
      const cancelled = await place({ status: "cancelled" });
      await read(20_000, {}, 100_000, cancelled);
      expect(await pay(cancelled)).toEqual(cod(100_000, 0));
      expect(await questions(cancelled)).toEqual([]);
    });

    it("money the courier reported, a failed payment and an order with two payments are left alone", async () => {
      await db.query("update payments set collected_minor = 1000 where order_id = $1", [id]);
      await read(20_000);
      expect(await pay()).toMatchObject({ amount_minor: 100_000, prepaid_minor: 0, collected_minor: 1_000 });
      const failed = await place();
      await db.query("update payments set status = 'failed' where order_id = $1", [failed]);
      await read(20_000, {}, 100_000, failed);
      expect(await pay(failed)).toMatchObject({ amount_minor: 100_000, status: "failed" });
      const two = await place();
      await db.query("insert into payments (organization_id, order_id, method, amount_minor, currency) values ($1, $2, 'prepaid', 1, 'EGP')", [org, two]);
      await read(20_000, {}, 100_000, two);
      expect((await db.query("select sum(prepaid_minor)::int n from payments where order_id = $1", [two])).rows[0].n).toBe(0);
    });
  });

  describe("once a parcel may exist", () => {
    const once = async () => {
      await read(0);
      await read(20_000);
      await read(20_000);
      await read(20_000);
      expect(await pay()).toEqual(cod(100_000, 0));
      expect(await questions()).toEqual([{ reason_code: "PAID_AFTER_PARCEL", metadata: expect.objectContaining({ totalMinor: 100_000, receivedMinor: 20_000, askedMinor: 100_000 }) as object }]);
    };
    it("a deposit changes no amount and asks a person once", async () => {
      await parcel();
      await db.query("update orders set status = 'shipped' where id = $1", [id]);
      await once();
      // Answered: it isn't asked again until more is paid.
      await db.query("update exceptions set status = 'resolved', resolution = 'given back' where order_id = $1", [id]);
      await read(20_000);
      expect(await questions()).toEqual([]);
      await read(50_000);
      expect(await questions()).toHaveLength(1);
    });

    it("the same while Bosta's answer is unclear; when there was no parcel the amount follows after all", async () => {
      await db.query("insert into shipment_requests (organization_id, idempotency_key, order_id, status) values ($1, $2, $3, 'unknown')", [org, `bosta-create:${id}`, id]);
      await once();
      await db.query("update shipment_requests set status = 'released' where order_id = $1", [id]);
      await read(20_000);
      expect(await pay()).toEqual(cod(80_000, 20_000));
      expect(await questions()).toEqual([]);
    });

    it("also with deposits off, and from the first reading when nothing was paid at import", async () => {
      await db.query("delete from tenant_settings where organization_id = $1", [org]);
      await parcel();
      await read(20_000);
      expect((await questions()).map((q) => q.reason_code)).toEqual(["PAID_AFTER_PARCEL"]);
    });

    it("an order that was part-paid before SATURN read figures raises nothing", async () => {
      const old = await place({ financial: "partially_paid" });
      await parcel("in_transit", old);
      await read(20_000, {}, 100_000, old);
      expect(await questions(old)).toEqual([]);
    });

    it("marked paid after delivery: staff note the courier's cash, nothing happens", async () => {
      await parcel("delivered");
      for (const status of ["shipped", "delivered", "closed"]) {
        await db.query("update orders set status = $2 where id = $1", [id, status]);
        await db.query("update shopify_order_imports set received_minor = 0 where order_id = $1", [id]);
        await read(100_000);
        expect(await pay()).toEqual(cod(100_000, 0));
        expect(await questions()).toEqual([]);
      }
    });
  });

  describe("at the moment of sending", () => {
    it("a deposit saved after the order was read and before the request: the new amount is sent", async () => {
      onSearch = async () => { await read(20_000); };
      expect(await send()).toMatchObject({ ok: true });
      expect(sent.map((s) => s.codAmount)).toEqual([800]);
    });

    it("an amount changed in that moment counts with deposits off, too", async () => {
      await db.query("delete from tenant_settings where organization_id = $1", [org]);
      onSearch = async () => { await total(90_000); };
      expect(await send()).toMatchObject({ ok: true });
      expect(sent.map((s) => s.codAmount)).toEqual([900]);
    });

    it("the request waits for a deposit being saved on another connection", async () => {
      const other = new Client({ connectionString: databaseUrl });
      await other.connect();
      try {
        await other.query("begin");
        await applyShopifyMoney(other as never, org, id, figures(20_000));
        const sending = send();
        await new Promise((r) => setTimeout(r, 300));
        expect(sent).toEqual([]);
        await other.query("commit");
        expect(await sending).toMatchObject({ ok: true });
        expect(sent.map((s) => s.codAmount)).toEqual([800]);
      } finally {
        await other.end();
      }
    });

    it("a deposit that comes while Bosta is asked finds the request: a person is told", async () => {
      await read(0);
      onCreate = async () => { await read(20_000); };
      expect(await send()).toMatchObject({ ok: true });
      expect(sent.map((s) => s.codAmount)).toEqual([1000]);
      expect(await pay()).toEqual(cod(100_000, 0));
      expect((await questions()).map((q) => q.reason_code)).toEqual(["PAID_AFTER_PARCEL"]);
    });

    it("many at once, both ways: what Bosta was asked for is what the order says", async () => {
      for (let i = 0; i < 12; i++) {
        const order = await place();
        await read(0, {}, 100_000, order);
        sent = [];
        await Promise.all([read(20_000, {}, 100_000, order), send(order), read(20_000, {}, 100_000, order)]);
        const p = await pay(order);
        expect(sent.map((s) => Math.round(s.codAmount * 100))).toEqual([p.amount_minor]);
        expect(await questions(order)).toHaveLength(p.prepaid_minor > 0 ? 0 : 1);
      }
    });

    it("part-paid with figures nobody read: refused, and says why", async () => {
      const unread = await place({ financial: "partially_paid" });
      expect(await send(unread)).toMatchObject({ ok: false, error: expect.stringContaining("doesn't know how much was paid") as string });
      expect(sent).toEqual([]);
    });

    it("an unpaid order edited here is sent although Shopify's figures are older", async () => {
      await read(0);
      await total(120_000);
      expect(await send()).toMatchObject({ ok: true });
      expect(sent.map((s) => s.codAmount)).toEqual([1200]);
    });
  });

  describe("a parcel made outside SATURN", () => {
    const link = async (codMinor: number, order = id) => {
      const number = (await db.query("select order_number from orders where id = $1", [order])).rows[0].order_number as string;
      const tracking = String(Math.floor(Math.random() * 1e9)).padStart(9, "1");
      listed = [delivery(number, tracking, codMinor)];
      return { result: await send(order), tracking };
    };
    it("asks a person when its cash isn't what is due; links it anyway and changes no money", async () => {
      await read(20_000);
      const { result, tracking } = await link(100_000);
      expect(result).toMatchObject({ ok: true, trackingNumber: tracking });
      expect(sent).toEqual([]);
      expect(await pay()).toEqual(cod(80_000, 20_000));
      expect(await questions()).toEqual([{ reason_code: "PARCEL_CASH_DIFFERS", metadata: expect.objectContaining({ askedMinor: 100_000, dueMinor: 80_000, trackingNumber: tracking }) as object }]);
    });

    it("by hand, too; and the right amount raises nothing, with deposits off as well", async () => {
      const second = await place();
      const number = String(Date.now()).slice(-9);
      listed = [delivery("x", number, 50_000)];
      await bosta.trackOrder(org, second, number, true);
      expect((await questions(second)).map((q) => q.reason_code)).toEqual(["PARCEL_CASH_DIFFERS"]);
      await db.query("delete from tenant_settings where organization_id = $1", [org]);
      await read(20_000);
      expect(await pay()).toEqual(cod(100_000, 0));
      await link(80_000);
      expect(await questions()).toEqual([]);
    });
  });

  describe("switched off", () => {
    beforeEach(() => db.query("delete from tenant_settings where organization_id = $1", [org]));
    it("figures are saved and no amount changes; paid orders with open cash are refused as before", async () => {
      for (const received of [20_000, 100_000]) {
        await read(received);
        expect(await pay()).toEqual(cod(100_000, 0));
        expect((await db.query("select received_minor::int r, outstanding_minor::int o, money_read_at is not null as at from shopify_order_imports where order_id = $1", [id])).rows[0])
          .toEqual({ r: received, o: 100_000 - received, at: true });
        expect((await send()).error).toBe(`Shopify shows this order's payment as "${received < 100_000 ? "partially_paid" : "paid"}", but Bosta would be asked to collect the full amount. Make this parcel in Bosta with the right amount, then link its number.`);
      }
      expect(await questions()).toEqual([]);
      const prepaid = await place({ financial: "paid" });
      expect(await send(prepaid)).toMatchObject({ ok: true });
      expect(await send(await place({ imported: false }))).toMatchObject({ ok: true });
      expect(sent.map((s) => s.codAmount)).toEqual([0, 1000]);
    });

    it("switching on settles the orders that wait, asks Shopify for unread ones, and needs the settings right", async () => {
      await read(20_000);
      const unread = await place({ financial: "partially_paid" });
      await db.query("update shopify_order_imports set facts_checked_at = now() where organization_id = $1", [org]);
      const finance = await addTestMember(db, org, "finance");
      await expect(runWithUser(finance, () => deposits.set(org, true))).rejects.toThrow(/row-level security/);
      const owner = await addTestMember(db, org, "owner");
      expect(await deposits.get(org)).toEqual({ enabled: false });
      expect(await runWithUser(owner, () => deposits.set(org, true))).toEqual({ before: { enabled: false }, after: { enabled: true }, ordersChanged: 1, ordersToRead: 1 });
      expect(await pay()).toEqual(cod(80_000, 20_000));
      expect((await db.query("select facts_checked_at from shopify_order_imports where order_id = $1", [unread])).rows[0].facts_checked_at).toBeNull();
      expect(await runWithUser(owner, () => deposits.set(org, true))).toMatchObject({ ordersChanged: 0 });
      // Off again: the deposit stays off the amount, and the order isn't sent from here.
      await runWithUser(owner, () => deposits.set(org, false));
      expect(await pay()).toEqual(cod(80_000, 20_000));
      expect(await send()).toMatchObject({ ok: false });
    });
  });

  describe("the courier's statements", () => {
    let tracking = "";
    beforeEach(async () => {
      await approveStatements(db, org);
      await read(20_000);
      tracking = await parcel("delivered");
      await db.query("update orders set status = 'delivered' where id = $1", [id]);
    });
    const statement = (amount: number, content = "") =>
      settlements.importFile(org, { carrier: "bosta", content: content || `tracking,amount,currency\n${tracking},${amount},EGP\n` });

    it.each([[80_000, "collected", 0], [50_000, "partially_collected", 30_000], [100_000, "collected", 0]])("%i against 800 due: %s", async (cash, status, short) => {
      await statement(cash);
      expect(await pay()).toEqual({ method: "cod", amount_minor: 80_000, prepaid_minor: 20_000, collected_minor: cash, status });
      const report = await settlements.report(org, { from: new Date(Date.now() - 86_400_000).toISOString().slice(0, 10), to: new Date().toISOString().slice(0, 10) });
      expect(report.orders[0]).toMatchObject({ expectedMinor: 80_000, paidMinor: cash, outstandingMinor: short, overMinor: Math.max(cash - 80_000, 0) });
    });

    it("the same file twice counts once; taken back, 800 is due again, not 1,000", async () => {
      const content = `tracking,amount,currency\n${tracking},80000,EGP\n`;
      await statement(0, content);
      await statement(0, content).catch(() => null);
      expect((await pay()).collected_minor).toBe(80_000);
      await statement(-80_000);
      expect(await pay()).toEqual({ method: "cod", amount_minor: 80_000, prepaid_minor: 20_000, collected_minor: 0, status: "pending" });
    });
  });

  describe("every figure counts the order once and the deposit once", () => {
    const range = { from: new Date(Date.now() - 86_400_000).toISOString().slice(0, 10), to: new Date().toISOString().slice(0, 10) };
    beforeEach(async () => {
      await approveStatements(db, org);
      await read(20_000);
      await parcel("delivered");
      await db.query("update orders set status = 'delivered' where id = $1", [id]);
      await db.query("update payments set collected_minor = 80000 where order_id = $1", [id]);
      const f = (await db.query("insert into settlement_files (organization_id, file_hash, carrier, line_count) values ($1, $2, 'bosta', 1) returning id", [org, randomUUID()])).rows[0].id;
      await db.query("insert into settlement_lines (organization_id, file_id, tracking_number, order_id, amount_minor, currency) values ($1, $2, 'T', $3, 80000, 'EGP')", [org, f, id]);
    });

    it("money chain, profit, list and totals, customer, export", async () => {
      const finance = new FinanceService(pool);
      const line = async (key: string) => (await finance.moneyChain(org, range)).lines.find((l) => l.key === key);
      expect(await line("delivered")).toMatchObject({ amountMinor: 100_000, count: 1 });
      expect(await line("collected")).toMatchObject({ amountMinor: 100_000, count: 1 });
      expect((await finance.orderProfits(org, range)).orders).toEqual([expect.objectContaining({ orderId: id, revenueMinor: 100_000 })]);
      const list = await store.list(org, { limit: 10 } as never);
      expect(list.map((o) => o.id)).toEqual([id]);
      const [sum] = (await store.summary(org, {} as never)).statuses;
      expect(sum).toMatchObject({ count: 1, totalMinor: 100_000, codCount: 1, codMinor: 80_000 });
      expect((await store.getById(org, id))!.payment).toMatchObject({ amountMinor: 80_000, prepaidMinor: 20_000 });
      const customer = (await db.query("select customer_id from orders where id = $1", [id])).rows[0].customer_id as string;
      expect(await new CrmService({ pool } as never).profile(org, customer)).toMatchObject({ orderCount: 1, totalSpentMinor: 100_000 });
      const [head, ...rows] = (await new ExportService(pool).exportOrders(org)).csv.trim().split(/\r?\n/);
      expect(rows).toHaveLength(1);
      expect(head).toMatch(/already_paid_minor,courier_collects_minor$/);
      expect(rows[0]).toMatch(/,20000,80000$/);
    });

    it("a refund comes out of the cash and the deposit together", async () => {
      await db.query("update shopify_order_imports set refunded_minor = 90000 where order_id = $1", [id]);
      const refunds = (await new FinanceService(pool).moneyChain(org, range)).lines.find((l) => l.key === "refunds");
      expect(refunds).toMatchObject({ amountMinor: 90_000 });
    });

    it("refused at the door: a deposit that was kept is not counted as income by itself", async () => {
      const refused = await place();
      await read(20_000, {}, 100_000, refused);
      await db.query("update orders set status = 'returned_to_sender' where id = $1", [refused]);
      const chain = await new FinanceService(pool).moneyChain(org, range);
      expect(chain.lines.find((l) => l.key === "collected")).toMatchObject({ amountMinor: 100_000 });
    });
  });

  describe("what the customer is asked for", () => {
    const messages: { body: string; templateParams?: string[] }[] = [];
    const confirmations = new ConfirmationService({
      pool, messenger: { send: async (_t: string, m: { body: string }) => { messages.push(m); return { channel: "whatsapp", providerMessageId: randomUUID() }; } }, clock: { now: () => new Date() },
    } as never);
    const ask = async (order: string) => {
      await db.query("update orders set status = 'validated' where id = $1", [order]);
      const task = randomUUID();
      await db.query("insert into cod_tasks (id, organization_id, order_id, due_at) values ($1, $2, $3, now() + interval '1 day')", [task, org, order]);
      await confirmations.send(org, task);
      const flow = await withOrg(pool, org, (c) => ordersNow(c, org, [order]));
      const queue = (await new CallQueueService(pool).list(org, null, { filter: "all", page: 1, pageSize: 50, taskId: task })).rows[0]!;
      const row = (await confirmations.list(org, "open")).rows.find((r) => r.taskId === task)!;
      return { message: messages.at(-1)!, word: flow.get(order)!.words("en", new Date()).amount, queue: [queue.amountMinor, queue.paidMinor], row: [row.amountMinor, row.paidMinor] };
    };

    it("nothing when paid, the rest after a deposit, the total otherwise — with deposits off or on", async () => {
      const paid = await ask(await place({ financial: "paid" }));
      expect(paid).toMatchObject({ word: "0.00 EGP", queue: [0, 100_000], row: [0, 100_000] });
      expect(paid.message.body).toContain("fully paid");
      expect(paid.message.body).not.toContain("1000.00");
      expect(paid.message.templateParams![2]).toBe("0.00 EGP");

      await read(20_000);
      const part = await ask(id);
      expect(part).toMatchObject({ word: "800.00 EGP", queue: [80_000, 20_000], row: [80_000, 20_000] });
      expect(part.message.body).toContain("You paid 200.00 EGP; 800.00 EGP is left");

      const open = await ask(await place());
      expect(open).toMatchObject({ word: "1000.00 EGP", queue: [100_000, 0], row: [100_000, 0] });
      expect(open.message.body).toContain("(1000.00 EGP) is ready to ship");
    });
  });

  describe("figures that can't be trusted, and parcels that are gone", () => {
    it("the word and the figures disagree: never sent with the full amount, deposits on or off", async () => {
      await read(0);
      for (const word of ["paid", "partially_paid"]) {
        await db.query("update shopify_order_imports set financial_status = $2 where order_id = $1", [id, word]);
        expect(await send()).toMatchObject({ ok: false });
      }
      await read(20_000, { financialStatus: "pending" });
      expect(await send()).toMatchObject({ ok: false });
      await db.query("delete from tenant_settings where organization_id = $1", [org]);
      expect(await send()).toMatchObject({ ok: false });
      expect(sent).toEqual([]);
    });

    it("a paid order with money given back and something due again isn't sent for nothing; a goodwill refund is", async () => {
      await read(100_000);
      await read(100_000, { financialStatus: "partially_refunded", refundedMinor: 40_000, outstandingMinor: 30_000 });
      await total(90_000);
      expect(await send()).toMatchObject({ ok: false, error: expect.stringContaining("300.00 EGP is due again") as string });
      await db.query("delete from tenant_settings where organization_id = $1", [org]);
      expect(await send()).toMatchObject({ ok: false });
      expect(sent).toEqual([]);
      await read(100_000, { financialStatus: "partially_refunded", refundedMinor: 5_000, outstandingMinor: 0 });
      expect(await send()).toMatchObject({ ok: true });
      expect(sent.map((s) => s.codAmount)).toEqual([0]);
    });

    it("everything given back: not sent; made free or cheaper here before Shopify knows: sent for nothing", async () => {
      await read(100_000);
      await read(100_000, { financialStatus: "refunded", refundedMinor: 100_000, outstandingMinor: 0 });
      expect(await send()).toMatchObject({ ok: false, error: expect.stringContaining("given back") as string });
      id = await place();
      await read(20_000);
      await total(15_000);
      expect(await send()).toMatchObject({ ok: true });
      await db.query("delete from tenant_settings where organization_id = $1", [org]);
      id = await place();
      await read(0);
      await total(0);
      expect(await send()).toMatchObject({ ok: true });
      expect(sent.map((s) => s.codAmount)).toEqual([0, 0]);
    });

    it.each([true, false])("figures known once and not current any more never let a parcel go for nothing (deposits on: %s)", async (on) => {
      if (!on) await db.query("delete from tenant_settings where organization_id = $1", [org]);
      const stale = () => db.query("update shopify_order_imports set money_read_at = null where order_id = $1", [id]);
      id = await place({ financial: "paid" });
      expect((await withOrg(pool, org, (c) => cashToAsk(c, org, id)))).toEqual({ kind: "ask", codMinor: 0 }); // never read: as before
      await read(100_000, { financialStatus: "partially_refunded", refundedMinor: 20_000, outstandingMinor: 20_000 });
      await stale();
      expect(await send()).toMatchObject({ ok: false, error: expect.stringContaining("may be old") as string });
      await read(100_000);
      expect(await send()).toMatchObject({ ok: true });
      expect(sent.map((s) => s.codAmount)).toEqual([0]);
      id = await place();
      await read(20_000, { financialStatus: "pending" });
      await stale();
      expect((await send()).ok).toBe(false);
    });

    it("a parcel made by hand for an order whose word and figures disagree raises no wrong warning", async () => {
      await read(20_000, { financialStatus: "pending" });
      expect(await withOrg(pool, org, (c) => checkParcelCash(c, org, id, { trackingNumber: "H-1", codMinor: 80_000 }))).toBe(false);
      expect(await questions()).toEqual([]);
    });

    it("paid while a parcel was out, and that parcel was cancelled: the new one collects the rest", async () => {
      await read(0);
      await parcel("created");
      await db.query("update orders set status = 'label_created' where id = $1", [id]);
      expect(await read(20_000)).toEqual({ changed: false, opened: "PAID_AFTER_PARCEL" });
      await db.query("update shipments set status = 'cancelled' where order_id = $1", [id]);
      expect(await send()).toMatchObject({ ok: true });
      expect(sent.map((s) => s.codAmount)).toEqual([800]);
      expect(await pay()).toEqual(cod(80_000, 20_000));
      expect(await questions()).toEqual([]);
    });
  });

  it("another business: neither its orders nor its switch are touched", async () => {
    const mine = org;
    const other = await business(false);
    const theirs = await place({ to: other });
    expect(await withOrg(pool, mine, (c) => applyShopifyMoney(c, mine, theirs, figures(20_000)))).toEqual({ changed: false, opened: null });
    expect(await withOrg(pool, mine, (c) => applySavedMoney(c, mine, theirs))).toEqual({ changed: false, opened: null });
    await withOrg(pool, other, (c) => applyShopifyMoney(c, other, theirs, figures(20_000)));
    expect(await pay(theirs)).toEqual(cod(100_000, 0));
    const owner = await addTestMember(db, mine, "owner");
    await expect(runWithUser(owner, () => deposits.set(other, true))).rejects.toThrow(/row-level security/);
    expect(await deposits.get(other)).toEqual({ enabled: false });
  });

  it("Shopify's answer goes in as it comes, for a person's sync as well; without the money fields nothing changes", async () => {
    const set = (amount: string) => ({ shopMoney: { amount } });
    const agent = await addTestMember(db, org, "warehouse");
    const answer = { currencyCode: "EGP", displayFinancialStatus: "PARTIALLY_PAID", totalReceivedSet: set("200.0"), totalOutstandingSet: set("800.0"), totalCapturableSet: set("0.0"), totalRefundedSet: set("0.0") };
    expect(await runWithUser(agent, () => takeOrderMoney(pool, org, id, answer))).toEqual({ changed: true, opened: null });
    expect(await pay()).toEqual(cod(80_000, 20_000));
    expect(await takeOrderMoney(pool, org, id, { currencyCode: "EGP", displayFinancialStatus: "PENDING" })).toEqual({ changed: false, opened: null });
    expect(await pay()).toEqual(cod(80_000, 20_000));
  });

  it("the migration changes no existing payment, run once or again", { timeout: 20_000 }, async () => {
    await db.query("update payments set collected_minor = 40000 where order_id = $1", [id]);
    await place({ financial: "paid" });
    const rows = async () => (await db.query("select id, method, amount_minor, collected_minor, status, updated_at, prepaid_minor from payments where organization_id = $1 order by id", [org])).rows;
    const before = await rows();
    const sql = readFileSync(fileURLToPath(new URL("../../../supabase/migrations/20270107000400_deposits.sql", import.meta.url)), "utf8");
    // Every lock at once and never waiting, or it could deadlock with test files running beside this one.
    for (let tries = 1; ; tries++) {
      await db.query("begin");
      try {
        await db.query("lock table orders, payments, shopify_order_imports, exceptions in access exclusive mode nowait");
        break;
      } catch (error) {
        await db.query("rollback");
        if (tries === 400) throw error;
        await new Promise((r) => setTimeout(r, 20));
      }
    }
    try {
      // The table as it is on live today.
      await db.query("alter table payments drop column prepaid_minor");
      await db.query("alter table shopify_order_imports drop column received_minor, drop column money_read_at");
      await db.query(sql);
      expect(await rows()).toEqual(before);
      expect((await db.query("select received_minor, money_read_at from shopify_order_imports where order_id = $1", [id])).rows[0]).toEqual({ received_minor: null, money_read_at: null });
      await db.query(sql);
      expect(await rows()).toEqual(before);
      await expect(db.query("update payments set prepaid_minor = 1 where organization_id = $1 and method = 'prepaid'", [org])).rejects.toThrow(/payments_prepaid_check/);
    } finally {
      await db.query("rollback");
    }
  });
});
