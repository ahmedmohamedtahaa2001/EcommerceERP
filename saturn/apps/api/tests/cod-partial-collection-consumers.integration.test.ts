import { randomUUID } from "node:crypto";

import type { FastifyInstance } from "fastify";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { DashboardService } from "../src/contexts/analytics/dashboard/service";
import { DigestService } from "../src/contexts/analytics/digest/service";
import { KpiService } from "../src/contexts/analytics/kpis/service";
import { ReportLibraryService } from "../src/contexts/analytics/report-library/service";
import { ReportsService } from "../src/contexts/analytics/reports/service";
import { ScorecardService } from "../src/contexts/analytics/scorecards/service";
import { PlaybookService } from "../src/contexts/automation/playbooks/service";
import { CrmService } from "../src/contexts/customers/crm/service";
import { FinanceService } from "../src/contexts/finance/finance/service";
import { registerSettlementRoutes } from "../src/contexts/finance/settlements/routes";
import { csvSettlementParser, SettlementService } from "../src/contexts/finance/settlements/service";
import { DeliveryAnalyticsService } from "../src/contexts/fulfillment/delivery-analytics/service";
import { BostaService } from "../src/contexts/integration/integrations/bosta/service";
import { PgAuditWriter } from "../src/contexts/platform/audit/pg";
import type { AuditEntryInput } from "../src/contexts/platform/audit/types";
import type { Principal } from "../src/contexts/platform/auth/context";
import { ModuleAnalyticsService } from "../src/contexts/platform/observability/module-analytics";
import { PgOrderStore } from "../src/contexts/sales/orders/pg-store";
import { OperixPool } from "../src/infrastructure/supabase/pool";
import { approveStatements } from "./helpers/statements";

/**
 * What every screen and number shows once a courier has collected only part
 * of an order, and who may import a statement. Real services, real Postgres.
 * Design: docs/engineering/p0-cod-partial-collection/DOMAIN_DESIGN.md §10–11.
 */
const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const DAY = 86_400_000;

describe.skipIf(process.env.RUN_DB_TESTS !== "1")("COD partial collection: consumers and route (DB)", () => {
  const client = new Client({ connectionString: databaseUrl });
  const pool = new OperixPool({ connectionString: databaseUrl });
  const clock = { now: () => new Date() };
  const settlements = new SettlementService({ pool, clock, parsers: [csvSettlementParser("bosta")] });
  const finance = new FinanceService(pool);
  const kpis = new KpiService({ pool, clock });
  const digest = new DigestService({ pool, messenger: {} as never, settings: {} as never });
  const orgs: string[] = [];
  const isoDay = (offset = 0) => new Date(Date.now() + offset * DAY).toISOString().slice(0, 10);
  const range = { from: isoDay(-30), to: isoDay() };

  /** A business of its own, so its totals are only this test's orders. */
  async function business() {
    const org = randomUUID();
    orgs.push(org);
    await client.query("insert into organizations (id, slug, name) values ($1, $2, 'COD')", [org, `codc-${org}`]);
    await approveStatements(client, org);
    const customer = (await client.query<{ id: string }>(
      "insert into customers (organization_id, phone, full_name) values ($1, '+201000000200', 'Mona') returning id", [org])).rows[0]!.id;
    const address = (await client.query<{ id: string }>(
      "insert into addresses (organization_id, customer_id, line1, governorate_code) values ($1, $2, 'st', 'CAI') returning id", [org, customer])).rows[0]!.id;
    /** Placed today; last touched ten days ago, so it counts as waiting. */
    const order = async (due: number, status = "delivered", currency = "EGP") => {
      const [id, tracking] = [randomUUID(), `T-${randomUUID()}`];
      const number = `CC-${id.slice(0, 8)}`;
      await client.query(
        `insert into orders (id, organization_id, order_number, customer_id, address_id, status, currency, subtotal_minor, total_minor, updated_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $8, now() - interval '10 days')`, [id, org, number, customer, address, status, currency, due]);
      await client.query(
        "insert into payments (organization_id, order_id, method, amount_minor, currency, status) values ($1, $2, 'cod', $3, $4, 'pending')", [org, id, due, currency]);
      await client.query(
        "insert into shipments (organization_id, order_id, carrier, tracking_number, status) values ($1, $2, 'bosta', $3, $4)",
        [org, id, tracking, status === "delivered" ? "delivered" : "label_created"]);
      return { id, number, tracking };
    };
    const collect = (o: { tracking: string }, amount: number, { fee = 0, currency = "EGP" } = {}) =>
      settlements.importFile(org, {
        carrier: "bosta",
        content: `tracking,amount,currency,deduction_type,deduction_amount\n${o.tracking},${amount},${currency},${fee ? "delivery_fee" : ""},${fee || ""}`,
      });
    return { org, customer, order, collect };
  }

  beforeAll(() => client.connect());
  afterAll(async () => {
    await client.query("delete from audit_log where organization_id = any($1)", [orgs]);
    await client.query("delete from settlement_lines where organization_id = any($1)", [orgs]);
    await client.query("delete from settlement_files where organization_id = any($1)", [orgs]);
    await client.query("delete from organizations where id = any($1)", [orgs]);
    await client.end();
    await pool.end();
  });

  describe("300 of 500 collected, with a 50 fee", () => {
    let b: Awaited<ReturnType<typeof business>>;
    let o: { id: string; number: string; tracking: string };
    beforeAll(async () => {
      b = await business();
      o = await b.order(50_000);
      await b.collect(o, 30_000, { fee: 5_000 });
    });

    it("COD page: short, with what is still outstanding", async () => {
      const report = await settlements.report(b.org, range);
      expect(report.orders).toEqual([expect.objectContaining({
        orderId: o.id, status: "short", expectedMinor: 50_000, paidMinor: 30_000, outstandingMinor: 20_000, overMinor: 0,
        otherCurrencyLines: 0, feesMinor: 5_000, differenceMinor: -20_000,
      })]);
      expect(report.summary).toMatchObject({ orders: 1, shortOrders: 1, shortMinor: 20_000, unpaidOrders: 0, unpaidMinor: 0, overOrders: 0, overMinor: 0 });
    });

    it("daily reconciliation: 300 collected, and remittance is not claimed", async () => {
      expect(await settlements.reconcile(b.org, new Date())).toMatchObject({
        expectedMinor: 50_000, collectedMinor: 30_000, remittedMinor: null, varianceMinor: -20_000 });
    });

    it("KPIs, daily report and morning playbook: 300 of 500, 60%", async () => {
      const value = new Map((await kpis.compute(b.org, new Date())).map((k) => [k.metric, k.value]));
      expect([value.get("cod_expected_minor"), value.get("cod_collected_minor"), value.get("cod_collection_rate_percent")]).toEqual([50_000, 30_000, 60]);
      expect(await new ReportsService(pool).daily(b.org, new Date())).toMatchObject({ codExpectedMinor: 50_000, codCollectedMinor: 30_000 });
      const morning = await new PlaybookService({ pool, clock }).morningReport(b.org, new Date(Date.now() + DAY));
      expect(morning.output).toMatchObject({ codExpectedMinor: 50_000, codCollectedMinor: 30_000, codCollectionRate: 60 });
    });

    it("delivery page: a gap of 200", async () => {
      const { cod } = await new DeliveryAnalyticsService(pool).kpis(b.org, { from: new Date(Date.now() - DAY), to: new Date(Date.now() + DAY) });
      expect(cod).toMatchObject({ expectedMinor: 50_000, collectedMinor: 30_000, gapMinor: 20_000, collectionRate: 0.6 });
    });

    it("Money page: the courier still owes 200, and the order is not settled", async () => {
      expect(await finance.cashPosition(b.org)).toMatchObject({ courierOwesMinor: 20_000, courierOwesOrders: 1 });
      const chain = await finance.moneyChain(b.org, range);
      expect(chain.deliveredNotSettled).toBe(1);
      expect(chain.lines).toEqual(expect.arrayContaining([
        expect.objectContaining({ key: "collected", amountMinor: 30_000, count: 1 }),
        expect.objectContaining({ key: "courier_fees", amountMinor: 5_000 })]));
    });

    it("dashboard and the 'courier owes' report: 200 waiting", async () => {
      expect((await new DashboardService(pool).today(b.org)).codUnpaid).toEqual({ count: 1, valueMinor: 20_000 });
      const { rows } = await new ReportLibraryService(pool).run(b.org, "courier-owes", undefined, undefined);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ order_number: o.number });
      expect(Number(rows[0]!.amount)).toBe(20_000);
    });

    it("morning digest: 300 came in that day, 200 is owed", async () => {
      const d = await digest.build(b.org, new Date(Date.now() + DAY));
      expect(d.yesterday.collectedMinor).toBe(30_000);
      expect(d.now.courierOwesMinor).toBe(20_000);
      expect(d.money).toEqual([expect.objectContaining({ currency: "EGP", collectedMinor: 30_000, courierOwesMinor: 20_000 })]);
      expect((await digest.build(b.org, new Date())).yesterday.collectedMinor).toBe(0);
    });

    it("module analytics: 300 collected, 200 pending", async () => {
      expect((await new ModuleAnalyticsService(pool).summary(b.org)).cod).toEqual({ pendingCollectionMinor: 20_000, collectedLast30dMinor: 30_000 });
    });

    it("customer profile: partial is neither collected nor refused", async () => {
      expect((await new CrmService({ pool, clock, kpis }).profile(b.org, b.customer)).codOutcomes).toEqual({ collected: 0, partial: 1, failed: 0 });
    });

    it("order page: the collected amount is there, with no collected time", async () => {
      expect((await new PgOrderStore(pool).getById(b.org, o.id))!.payment).toMatchObject({
        status: "partially_collected", amountMinor: 50_000, collectedMinor: 30_000, collectedAt: null });
    });

    it("carrier scorecard: a parcel costs its fees, not the customer's cash", async () => {
      const card = await new ScorecardService({ pool, clock }).carrierScorecard(b.org, {
        carrier: "bosta", governorateCode: "CAI", period: { start: new Date(Date.now() - DAY), end: new Date(Date.now() + DAY) } });
      expect(card.costPerShipmentMinor).toBe(5_000);
    });
  });

  it("a fee alone settles nothing: the whole amount is still owed everywhere", async () => {
    const b = await business();
    await b.collect(await b.order(50_000), 0, { fee: 5_000 });
    const report = await settlements.report(b.org, range);
    expect(report.orders[0]).toMatchObject({ status: "unpaid", paidMinor: 0, outstandingMinor: 50_000, feesMinor: 5_000 });
    expect(report.summary).toMatchObject({ unpaidOrders: 1, unpaidMinor: 50_000, shortOrders: 0 });
    expect(await finance.cashPosition(b.org)).toMatchObject({ courierOwesMinor: 50_000, courierOwesOrders: 1 });
    const chain = await finance.moneyChain(b.org, range);
    expect(chain.deliveredNotSettled).toBe(1);
    expect(chain.lines.find((l) => l.key === "collected")).toMatchObject({ amountMinor: 0, count: 0 });
    expect((await new DashboardService(pool).today(b.org)).codUnpaid).toEqual({ count: 1, valueMinor: 50_000 });
    expect((await new ReportLibraryService(pool).run(b.org, "courier-owes", undefined, undefined)).rows).toHaveLength(1);
    expect((await digest.build(b.org)).now.courierOwesMinor).toBe(50_000);
  });

  it("paid in full: nothing is owed anywhere", async () => {
    const b = await business();
    await b.collect(await b.order(50_000), 50_000, { fee: 5_000 });
    expect((await settlements.report(b.org, range)).orders[0]).toMatchObject({ status: "paid", outstandingMinor: 0, overMinor: 0 });
    expect(await finance.cashPosition(b.org)).toMatchObject({ courierOwesMinor: 0, courierOwesOrders: 0 });
    expect((await finance.moneyChain(b.org, range)).deliveredNotSettled).toBe(0);
    expect((await new DashboardService(pool).today(b.org)).codUnpaid).toEqual({ count: 0, valueMinor: 0 });
    expect((await new ReportLibraryService(pool).run(b.org, "courier-owes", undefined, undefined)).rows).toEqual([]);
    expect(await kpis.one(b.org, "cod_collection_rate_percent", new Date())).toMatchObject({ value: 100 });
  });

  it("extra cash on one order does not hide a shortage on another", async () => {
    const b = await business();
    const [over, short] = [await b.order(50_000), await b.order(50_000)];
    await b.collect(over, 70_000);
    await b.collect(short, 30_000);
    const report = await settlements.report(b.org, range);
    expect(report.orders.find((r) => r.orderId === over.id)).toMatchObject({ status: "over", overMinor: 20_000, outstandingMinor: 0 });
    expect(report.summary).toMatchObject({ overOrders: 1, overMinor: 20_000, shortOrders: 1, shortMinor: 20_000 });
    expect(await kpis.one(b.org, "cod_collected_minor", new Date())).toMatchObject({ value: 80_000 });
    expect((await new ReportsService(pool).daily(b.org, new Date())).codCollectedMinor).toBe(80_000);
    expect(await finance.cashPosition(b.org)).toMatchObject({ courierOwesMinor: 20_000, courierOwesOrders: 1 });
    expect((await digest.build(b.org)).now.courierOwesMinor).toBe(20_000);
  });

  it("dollars on a pound order are shown apart, never added to pounds", async () => {
    const b = await business();
    await b.collect(await b.order(50_000), 50_000, { currency: "USD" });
    expect((await settlements.report(b.org, range)).orders[0]).toMatchObject({ status: "unpaid", paidMinor: 0, outstandingMinor: 50_000, otherCurrencyLines: 1 });
    expect((await finance.moneyChain(b.org, range)).lines.find((l) => l.key === "collected")).toMatchObject({ amountMinor: 0 });
    expect(await finance.cashPosition(b.org)).toMatchObject({ courierOwesMinor: 50_000 });
    expect((await digest.build(b.org, new Date(Date.now() + DAY))).money.find((m) => m.currency === "EGP")).toMatchObject({ collectedMinor: 0 });
  });

  it("a line that matches no order is saved as it was, changes no payment, and is listed", async () => {
    const b = await business();
    const o = await b.order(50_000);
    const payments = async () => (await client.query("select * from payments where organization_id = $1", [b.org])).rows;
    const before = await payments();
    const tracking = `NOBODY-${randomUUID()}`;
    expect(await b.collect({ tracking }, 12_345, { currency: "USD", fee: 700 })).toMatchObject({ imported: 1, matched: 0, unmatched: 1, collected: 0, partial: 0 });
    const { rows } = await client.query(
      "select tracking_number, order_id, amount_minor, currency, deduction_type, deduction_minor from settlement_lines where organization_id = $1", [b.org]);
    expect(rows).toEqual([{ tracking_number: tracking, order_id: null, amount_minor: 12_345, currency: "USD", deduction_type: "delivery_fee", deduction_minor: 700 }]);
    expect(await payments()).toEqual(before);
    const report = await settlements.report(b.org, range);
    expect(report.unmatched).toEqual([{ trackingNumber: tracking, currency: "USD", amountMinor: 12_345, feeMinor: 700, importedAt: expect.any(String) }]);
    expect(report.orders).toEqual([expect.objectContaining({ orderId: o.id, status: "unpaid", paidMinor: 0 })]);
  });

  it("a reversal lowers the day's cash in the digest", async () => {
    const b = await business();
    const o = await b.order(50_000);
    await b.collect(o, 50_000);
    await b.collect(o, -10_000);
    const d = await digest.build(b.org, new Date(Date.now() + DAY));
    expect([d.yesterday.collectedMinor, d.now.courierOwesMinor]).toEqual([40_000, 10_000]);
  });

  it("the COD sent to Bosta is what is still outstanding", async () => {
    const b = await business();
    const cases = [
      { cash: null, cod: 50_000 }, { cash: 0, cod: 50_000 }, { cash: 30_000, cod: 20_000 },
      { cash: 50_000, cod: 0 }, { cash: 60_000, cod: 0 }, { cash: -5_000, cod: 50_000 },
    ];
    const expected = new Map<string, number>();
    for (const { cash, cod } of cases) {
      const o = await b.order(50_000, "confirmed");
      if (cash !== null) await b.collect(o, cash, { fee: 1_000 });
      expected.set(o.id, cod);
    }
    const rows = await new BostaService(pool, {} as never, {} as never).toShip(b.org);
    expect(new Map(rows.map((r) => [r.orderId, r.codMinor]))).toEqual(expected);
  });

  it("cash collected before the total rose: Bosta is asked for the difference", async () => {
    const b = await business();
    const o = await b.order(50_000, "confirmed");
    await b.collect(o, 50_000);
    await client.query("update orders set total_minor = 90000 where id = $1", [o.id]);
    const [row] = await new BostaService(pool, {} as never, {} as never).toShip(b.org);
    expect(row).toMatchObject({ orderId: o.id, codMinor: 40_000 });
  });

  /** An order that ended closed, by way of these statuses. */
  async function closedAfter(b: Awaited<ReturnType<typeof business>>, ...statuses: string[]) {
    const o = await b.order(50_000, "closed");
    if (statuses.at(-1) === "delivered") await client.query("update shipments set status = 'delivered' where order_id = $1", [o.id]);
    for (const [i, status] of [...statuses, "closed"].entries()) {
      await client.query(
        `insert into order_events (organization_id, order_id, event_type, to_status, created_at)
         values ($1, $2, 'status_changed', $3, now() - interval '10 days' + $4 * interval '1 minute')`, [b.org, o.id, status, i]);
    }
    return o;
  }

  it("a refused order that was closed is owed nowhere; a delivered one that was closed is", async () => {
    const b = await business();
    const delivered = await closedAfter(b, "delivered");
    await closedAfter(b, "returned_to_sender"); // on no statement
    await b.collect(await closedAfter(b, "out_for_delivery", "returned_to_sender"), 0, { fee: 4_500 }); // its return fee only
    expect(await finance.cashPosition(b.org)).toMatchObject({ courierOwesMinor: 50_000, courierOwesOrders: 1 });
    expect((await finance.moneyChain(b.org, range)).deliveredNotSettled).toBe(1);
    expect((await new DashboardService(pool).today(b.org)).codUnpaid).toEqual({ count: 1, valueMinor: 50_000 });
    const d = await digest.build(b.org);
    expect([d.now.courierOwesMinor, d.money[0]!.courierOwesMinor]).toEqual([50_000, 50_000]);
    const { rows } = await new ReportLibraryService(pool).run(b.org, "courier-owes", undefined, undefined);
    expect(rows.map((r) => r.order_number)).toEqual([delivered.number]);
    const report = await settlements.report(b.org, range);
    expect(report.orders.map((r) => r.orderId)).toEqual([delivered.id]);
    expect(report.summary).toMatchObject({ orders: 1, unpaidOrders: 1, unpaidMinor: 50_000 });
  });

  it("no money disappears between the lines: every sent or delivered COD order is on exactly one", async () => {
    const b = await business();
    const parcel = (id: string, status: string | null) => status === null
      ? client.query("delete from shipments where order_id = $1", [id])
      : client.query("update shipments set status = $2 where order_id = $1", [id, status]);
    let total = 0;
    const cases: Array<[string, string | null, string]> = [
      ["shipped", "in_transit", "withCourier"], ["shipped", "label_created", "unconfirmed"], ["shipped", null, "unconfirmed"],
      ["shipped", "lost_claim_required", "unconfirmed"], ["shipped", "returned_to_sender", "unconfirmed"], ["shipped", "cancelled", "unconfirmed"],
      ["out_for_delivery", "out_for_delivery", "outForDelivery"], ["out_for_delivery", null, "unconfirmed"],
      ["delivered", "delivered", "courierOwes"], ["delivered", null, "deliveredUnconfirmed"], ["delivered", "returned_to_sender", "deliveredUnconfirmed"],
    ];
    const want: Record<string, number> = {};
    for (const [i, [status, shipment, line]] of cases.entries()) {
      const amount = 1_000 * 2 ** i;
      const o = await b.order(amount, status);
      await parcel(o.id, shipment);
      total += amount;
      want[`${line}Minor`] = (want[`${line}Minor`] ?? 0) + amount;
    }
    // Paid in full: on no line at all.
    const paid = await b.order(70_000, "shipped");
    await b.collect(paid, 70_000);
    const cash = await finance.cashPosition(b.org);
    expect(cash).toMatchObject(want);
    expect(cash.withCourierMinor + cash.outForDeliveryMinor + cash.unconfirmedMinor + cash.courierOwesMinor + cash.deliveredUnconfirmedMinor).toBe(total);
  });

  it("module analytics: cash no longer expected is not pending", async () => {
    const b = await business();
    await b.order(30_000, "pending");
    await b.order(20_000, "delivered");
    await b.order(70_000, "cancelled");
    await b.order(80_000, "returned_to_sender");
    await closedAfter(b, "returned_to_sender");
    expect((await new ModuleAnalyticsService(pool).summary(b.org)).cod).toMatchObject({ pendingCollectionMinor: 50_000 });
  });

  it("COD page: a delivered order with nothing due and no cash is left out; with cash it is shown", async () => {
    const b = await business();
    await b.order(0);
    const paid = await b.order(0);
    await b.collect(paid, 10_000);
    expect((await settlements.report(b.org, range)).orders.map((r) => [r.orderId, r.status, r.overMinor])).toEqual([[paid.id, "over", 10_000]]);
  });

  it("carrier scorecard: an order sent with two carriers charges each only its own fees", async () => {
    const b = await business();
    const o = await b.order(50_000);
    await client.query(
      "insert into shipments (organization_id, order_id, sequence, carrier, tracking_number, status) values ($1, $2, 2, 'posta', $3, 'delivered')", [b.org, o.id, randomUUID()]);
    await b.collect(o, 50_000, { fee: 5_000 });
    const cost = async (carrier: string) => (await new ScorecardService({ pool, clock }).carrierScorecard(b.org, {
      carrier, governorateCode: "CAI", period: { start: new Date(Date.now() - DAY), end: new Date(Date.now() + DAY) } })).costPerShipmentMinor;
    expect([await cost("bosta"), await cost("posta")]).toEqual([5_000, 0]);
  });

  describe("POST /v1/settlements/import", () => {
    let app: FastifyInstance;
    let b: Awaited<ReturnType<typeof business>>;
    const audited: AuditEntryInput[] = [];

    beforeAll(async () => {
      b = await business();
      app = buildApp({ logger: false });
      registerSettlementRoutes(app, {
        settlements,
        audit: { record: async (entry) => { audited.push(entry); await new PgAuditWriter(pool).record(entry); } },
        // The caller is named in a header: "user:finance" or "key:finance:write".
        requestAuth: {
          authenticate: async (request): Promise<Principal> => {
            const [, kind, value] = /^(\w+):(.+)$/.exec(String(request.headers["x-caller"]))!;
            return kind === "user"
              ? { kind: "user", user: { id: randomUUID(), email: "u@test.invalid", fullName: null, tenantId: b.org, role: value as never } }
              : { kind: "apiKey", apiKey: { id: randomUUID(), tenantId: b.org, name: "k", scopes: value!.split(",") as never } };
          },
        },
      });
      await app.ready();
    });
    afterAll(() => app.close());

    const send = (caller: string, payload: Record<string, unknown>) =>
      app.inject({ method: "POST", url: "/v1/settlements/import", headers: { "x-caller": caller }, payload: { carrier: "bosta", ...payload } });
    const row = (o: { tracking: string }, amount: number | string) => `tracking,amount,currency\n${o.tracking},${amount},EGP`;
    const paid = async (id: string) =>
      (await client.query("select status, collected_minor from payments where order_id = $1", [id])).rows[0];

    it.each(["user:manager", "user:viewer", "user:sales_agent", "user:warehouse_supervisor", "key:reports:read", "key:finance:read,reports:read"])(
      "%s is refused, and nothing is recorded", async (caller) => {
        const o = await b.order(50_000);
        const before = audited.length;
        const response = await send(caller, { content: row(o, 50_000) });
        expect(response.statusCode, response.body).toBe(403);
        expect(await paid(o.id)).toEqual({ status: "pending", collected_minor: 0 });
        expect(audited).toHaveLength(before);
      });

    it.each(["user:finance", "user:owner", "key:finance:write"])("%s may import, and the audit entry has the outcome", async (caller) => {
      const o = await b.order(50_000);
      const response = await send(caller, { content: row(o, 30_000) });
      expect(response.statusCode, response.body).toBe(201);
      expect(response.json()).toMatchObject({ imported: 1, matched: 1, partial: 1, collected: 0, reopened: 0, skippedRepeats: 0 });
      expect(audited.at(-1)).toMatchObject({
        tenantId: b.org, action: "settlement.imported", objectType: "settlement_file", objectId: response.json<{ fileId: string }>().fileId,
        after: { partial: 1, collected: 0 },
      });
      // Which payment changed, and to what.
      const entry = JSON.stringify(audited.at(-1));
      expect(entry).toContain(o.id);
      expect(entry).toContain("partially_collected");
    });

    it("a repeated statement is a 409 until a person chooses; the choice and the skipped lines are audited", async () => {
      const [o, fresh] = [await b.order(50_000), await b.order(50_000)];
      await send("user:finance", { content: row(o, 25_000) });
      const content = `${row(o, 25_000)}\n${fresh.tracking},50000,EGP`;
      const before = audited.length;
      const refused = await send("user:finance", { content });
      expect(refused.statusCode, refused.body).toBe(409);
      expect(refused.json<{ type: string }>().type).toContain("settlement-repeats");
      expect(refused.body).toContain(o.tracking);
      // Anything but the two choices must not import either.
      const odd = await send("user:finance", { content, repeats: "yes" });
      expect(odd.statusCode).toBeGreaterThanOrEqual(400);
      expect(odd.statusCode).toBeLessThan(500);
      expect(audited).toHaveLength(before);
      expect(await paid(fresh.id)).toEqual({ status: "pending", collected_minor: 0 });

      const skipped = await send("user:finance", { content, repeats: "skip" });
      expect(skipped.statusCode, skipped.body).toBe(201);
      expect(skipped.json()).toMatchObject({ skippedRepeats: 1, collected: 1 });
      expect(await paid(o.id)).toEqual({ status: "partially_collected", collected_minor: 25_000 });
      const entry = JSON.stringify(audited.at(-1));
      expect(entry).toMatch(/"repeats":"skip"/);
      expect(entry).toContain(o.tracking);
    });

    it("the audit entry lists every payment a large statement changed", async () => {
      const orders = [];
      for (let i = 0; i < 205; i++) orders.push(await b.order(50_000));
      const response = await send("user:finance", { content: ["tracking,amount,currency", ...orders.map((o) => `${o.tracking},30000,EGP`)].join("\n") });
      expect(response.statusCode, response.body).toBe(201);
      const after = JSON.stringify(audited.at(-1)!.after);
      expect(orders.filter((o) => !after.includes(o.id))).toEqual([]);
    }, 30_000);

    it("the saved audit row has each payment before and after, and every line left out", async () => {
      const [known, fresh] = [await b.order(50_000), await b.order(50_000)];
      const statement = (o: { tracking: string }, fee: number) => `${o.tracking},300,${fee}`;
      const header = "Tracking Number,COD,Shipping Fees";
      await send("user:finance", { content: `${header}\n${statement(known, 50)}` });
      const response = await send("user:finance", { content: `${header}\n${statement(known, 55)}\n${statement(fresh, 60)}`, repeats: "skip" });
      expect(response.statusCode, response.body).toBe(201);
      const { rows } = await client.query(
        "select action, object_type, actor_type, before, after from audit_log where organization_id = $1 and object_id = $2", [b.org, response.json<{ fileId: string }>().fileId]);
      const paymentId = (await client.query<{ id: string }>("select id from payments where order_id = $1", [fresh.id])).rows[0]!.id;
      const left = { trackingNumber: known.tracking, orderId: known.id, currency: "EGP" };
      expect(rows).toEqual([{
        action: "settlement.imported", object_type: "settlement_file", actor_type: "user",
        before: { payments: [{ paymentId, orderId: fresh.id, status: "pending", collectedMinor: 0 }] },
        after: expect.objectContaining({
          repeats: "skip", skippedRepeats: 2, imported: 2, partial: 1, paymentsChanged: 1,
          payments: [{ paymentId, orderId: fresh.id, amountMinor: 50_000, currency: "EGP", status: "partially_collected", collectedMinor: 30_000 }],
          skipped: [
            { ...left, amountMinor: 30_000, feeType: null, feeMinor: 0 },
            { ...left, amountMinor: 0, feeType: "delivery_fee", feeMinor: 5_500 },
          ],
        }),
      }]);
    });

    it("a corrected amount is a 409 that says it would be added", async () => {
      const o = await b.order(70_000);
      await send("user:finance", { content: row(o, 30_000) });
      const refused = await send("user:finance", { content: row(o, 50_000) });
      expect(refused.statusCode, refused.body).toBe(409);
      expect(refused.json()).toMatchObject({ params: { count: "1", identical: "0", added: "1" } });
      expect(await paid(o.id)).toEqual({ status: "partially_collected", collected_minor: 30_000 });
    });

    it("an unreadable amount is a 400 that saves nothing", async () => {
      const o = await b.order(50_000);
      const before = audited.length;
      const response = await send("user:finance", { content: row(o, "N/A") });
      expect(response.statusCode, response.body).toBe(400);
      expect(response.json<{ type: string }>().type).toContain("settlement-unreadable");
      expect(await paid(o.id)).toEqual({ status: "pending", collected_minor: 0 });
      expect(audited).toHaveLength(before);
    });
  });
});
