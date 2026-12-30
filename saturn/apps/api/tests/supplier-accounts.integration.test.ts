import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { CashService } from "../src/contexts/finance/cash/service";
import { SupplierAccountService, type BillInput } from "../src/contexts/finance/supplier-accounts/service";
import { OperixPool } from "../src/infrastructure/supabase/pool";
import { runWithUser } from "../src/infrastructure/supabase/request-context";
import { addTestMember, asUser, removeTestMembers } from "./helpers/act-as";

/** G20: what is owed to suppliers, as a sum of rows that are only added. */
const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const ORG = "00000000-0000-4000-8000-0000000a2001";
const DAY = "2026-12-20";

describe.skipIf(process.env.RUN_DB_TESTS !== "1")("supplier accounts", () => {
  const client = new Client({ connectionString: databaseUrl });
  const pool = new OperixPool({ connectionString: databaseUrl });
  const clock = { now: () => new Date("2026-12-30T10:00:00Z") };
  const cash = new CashService(pool, clock);
  const ledger = new SupplierAccountService(pool, cash, clock);
  let owner: string, finance: string, sales: string, warehouse: string, variant: string;
  const as = <T>(work: () => Promise<T>) => runWithUser(finance, work);

  const supplier = async (terms = 30) =>
    (await client.query("insert into suppliers (organization_id, name, payment_terms_days) values ($1, $2, $3) returning id", [ORG, `S ${randomUUID()}`, terms])).rows[0].id as string;
  /** An order of one line, partly received. */
  const order = async (supplierId: string, quantity: number, received: number, unitCost: number) => {
    const po = (await client.query("insert into purchase_orders (organization_id, supplier_id, number, status, currency, total_minor) values ($1, $2, $3, 'partially_received', 'EGP', $4) returning id",
      [ORG, supplierId, `PO-${randomUUID().slice(0, 8)}`, quantity * unitCost])).rows[0].id as string;
    const line = (await client.query("insert into po_lines (organization_id, po_id, variant_id, quantity, unit_cost_minor, received_qty) values ($1, $2, $3, $4, $5, $6) returning id",
      [ORG, po, variant, quantity, unitCost, received])).rows[0].id as string;
    return { po, line };
  };
  const bill = async (s: string, amountMinor: number, more: Partial<BillInput> = {}, key: string | null = null) =>
    (await as(() => ledger.bill(ORG, s, { documentNumber: randomUUID(), occurredOn: DAY, goods: [{ description: "Boxes", quantity: 1, unitCostMinor: amountMinor }], extras: [], ...more }, finance, key))).entry;
  const pay = async (s: string, amountMinor: number, more: Partial<Parameters<SupplierAccountService["pay"]>[2]> = {}, key: string | null = null) =>
    (await as(() => ledger.pay(ORG, s, { amountMinor, occurredOn: DAY, confirmSame: true, ...more }, finance, key))).entry;
  const reverse = (id: string) => as(() => ledger.reverse(ORG, id, "entered by mistake", finance));
  const account = (s: string) => as(() => ledger.account(ORG, s));
  const balance = async (s: string) => (await account(s)).balances[0]?.balanceMinor ?? 0;
  const open = async (id: string, s: string) => (await account(s)).entries.find((e) => e.id === id)!.openMinor;
  /** The balance always equals what is open: unpaid less unused. */
  const adds = async (s: string) => {
    const rows = (await account(s)).open;
    expect(rows.reduce((n, e) => n + Math.sign(e.amountMinor) * e.openMinor, 0)).toBe(await balance(s));
  };
  const box = async (amountMinor: number) => {
    const a = await as(() => cash.createAccount(ORG, { name: `Box ${randomUUID()}`, kind: "cash", holder: "" }, finance));
    if (amountMinor) await as(() => cash.record(ORG, { accountId: a.id, kind: "opening", amountMinor, occurredOn: DAY, note: "" }, finance, null));
    return a.id;
  };
  const inBox = async (id: string) => (await as(() => cash.overview(ORG))).accounts.find((a) => a.id === id)!.balanceMinor;

  beforeAll(async () => {
    await client.connect();
    await client.query("delete from organizations where id = $1", [ORG]);
    await client.query("insert into organizations (id, slug, name) values ($1, 'supplier-accounts-test', 'S')", [ORG]);
    owner = await addTestMember(client, ORG, "owner");
    finance = await addTestMember(client, ORG, "finance");
    sales = await addTestMember(client, ORG, "sales_agent");
    warehouse = await addTestMember(client, ORG, "warehouse");
    const product = (await client.query("insert into products (organization_id, name_ar, name_en) values ($1, 'ق', 'P') returning id", [ORG])).rows[0].id;
    variant = (await client.query("insert into variants (organization_id, product_id, sku) values ($1, $2, $3) returning id", [ORG, product, `SA-${randomUUID().slice(0, 8)}`])).rows[0].id;
  });
  afterAll(async () => {
    // A business with a full ledger can still be removed as a whole.
    await client.query("delete from organizations where id = $1", [ORG]);
    await removeTestMembers(client);
    await client.end();
    await pool.end();
  });

  it("one payment over two bills; the rest waits as credit", async () => {
    const s = await supplier(10);
    const [a, b] = [await bill(s, 10_000), await bill(s, 5_000)];
    expect(a).toMatchObject({ dueOn: "2026-12-30", openMinor: 10_000 });
    const p = await pay(s, 17_000, { allocations: [{ debitId: a.id, amountMinor: 10_000 }, { debitId: b.id, amountMinor: 2_000 }] });
    expect([await open(a.id, s), await open(b.id, s), p.openMinor, await balance(s)]).toEqual([0, 3_000, 5_000, -2_000]);
    await adds(s);
    const use = (amountMinor: number) => as(() => ledger.allocate(ORG, { creditId: p.id, debitId: b.id, amountMinor }, finance));
    await expect(use(3_001)).rejects.toMatchObject({ code: "supplier-bill-covered", problemParams: { left: "30.00" } });
    await use(3_000);
    expect(await balance(s)).toBe(-2_000);
    expect(await as(() => ledger.unallocate(ORG, { creditId: p.id, debitId: b.id, reason: "wrong bill" }, finance))).toEqual({ amountMinor: 5_000 });
    expect([await open(b.id, s), await open(p.id, s)]).toEqual([5_000, 7_000]);
    await expect(as(() => ledger.unallocate(ORG, { creditId: p.id, debitId: b.id, reason: "again" }, finance))).rejects.toMatchObject({ code: "supplier-not-allocated" });
    await adds(s);
    await expect(pay(s, 100, { allocations: [{ debitId: b.id, amountMinor: 101 }] })).rejects.toMatchObject({ code: "supplier-allocated-too-much" });
  });

  it("two people can't both pay the last of a bill, and one request saves once", async () => {
    const s = await supplier();
    const a = await bill(s, 1_000);
    const both = await Promise.allSettled([1, 2].map(() => pay(s, 1_000, { allocations: [{ debitId: a.id, amountMinor: 1_000 }] })));
    expect(both.map((x) => x.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(await balance(s)).toBe(0);
    const key = randomUUID();
    const same = await Promise.all([pay(s, 50, {}, key), pay(s, 50, {}, key)]);
    expect(same[0].id).toBe(same[1].id);
    expect(await balance(s)).toBe(-50);
    await expect(pay(s, 51, {}, key)).rejects.toMatchObject({ code: "request-key-reused" });
    await expect(pay(s, 50, { confirmSame: false })).rejects.toMatchObject({ code: "supplier-looks-same" });
  });

  it("goods are billed once, and never beyond what arrived", async () => {
    const s = await supplier();
    const { po, line } = await order(s, 10, 6, 500);
    const goods = (quantity: number, unitCostMinor = 500) => [{ poLineId: line, quantity, unitCostMinor }];
    await expect(bill(s, 0, { goods: goods(7) })).rejects.toMatchObject({ code: "supplier-over-billed", problemParams: { left: "6" } });
    await expect(bill(s, 0, { goods: [...goods(4), ...goods(3)] })).rejects.toMatchObject({ code: "supplier-over-billed" });
    await expect(bill(await supplier(), 0, { goods: goods(1) })).rejects.toMatchObject({ code: "supplier-order-line" });
    const waiting = async () => (await as(() => ledger.overview(ORG))).suppliers.find((x) => x.supplierId === s)!.receivedNotBilledMinor;
    expect(await waiting()).toBe(3_000);
    const costs = async () => JSON.stringify([
      (await client.query("select * from variant_costs where organization_id = $1", [ORG])).rows, (await client.query("select * from stock_balances where organization_id = $1", [ORG])).rows,
      (await client.query("select * from business_costs where organization_id = $1", [ORG])).rows, (await client.query("select unit_cost_minor, received_qty from po_lines where id = $1", [line])).rows]);
    const before = await costs();
    const b = await bill(s, 0, { documentNumber: "INV-7", goods: goods(4, 550), extras: [{ kind: "freight", amountMinor: 300, poId: po }, { kind: "discount", amountMinor: 100 }] });
    expect(b.amountMinor).toBe(4 * 550 + 300 - 100);
    // A bill is a debt: no cost, stock or order figure moves.
    expect(await costs()).toBe(before);
    expect(await waiting()).toBe(1_000);
    expect((await account(s)).orderLines[0]).toMatchObject({ sku: expect.stringMatching(/^SA-/), receivedQty: 6, billedQty: 4, orderCostMinor: 500, billedCostMinor: { min: 550, max: 550 } });
    expect((await account(s)).orderCosts).toEqual([expect.objectContaining({ poId: po, writtenMinor: 0, billedMinor: 300 })]);
    await expect(bill(s, 10, { documentNumber: "inv-7" })).rejects.toMatchObject({ code: "supplier-number-taken" });
    await reverse(b.id);
    expect([await waiting(), await balance(s)]).toEqual([3_000, 0]);
    // After it is taken back, the right version can carry the same number.
    await bill(s, 0, { documentNumber: "INV-7", goods: goods(6) });
    expect(await balance(s)).toBe(3_000);
  });

  it("a return lowers its bill first; only money the supplier holds can come back", async () => {
    const s = await supplier();
    const b = await bill(s, 0, { goods: [{ description: "Bags", quantity: 10, unitCostMinor: 100 }] });
    const bags = (await as(() => ledger.lines(ORG, b.id))).lines[0]!;
    await pay(s, 800, { allocations: [{ debitId: b.id, amountMinor: 800 }] });
    const giveBack = (quantity: number) => as(() => ledger.credit(ORG, s, { billId: b.id, occurredOn: DAY, lines: [{ billLineId: bags.id, quantity }] }, finance, null));
    await expect(giveBack(11)).rejects.toMatchObject({ code: "supplier-over-returned", problemParams: { left: "10" } });
    const r = (await giveBack(5)).entry;
    expect([await open(b.id, s), r.openMinor, await balance(s)]).toEqual([0, 300, -300]);
    await expect(giveBack(6)).rejects.toMatchObject({ code: "supplier-over-returned" });
    await expect(as(() => ledger.credit(ORG, s, { billId: b.id, occurredOn: DAY, amountMinor: 501, note: "price" }, finance, null))).rejects.toMatchObject({ code: "supplier-credit-over-bill" });
    const till = await box(0);
    const refund = (amountMinor: number) => as(() => ledger.refund(ORG, s, { amountMinor, occurredOn: DAY, cashAccountId: till }, finance, null));
    await expect(refund(301)).rejects.toMatchObject({ code: "supplier-refund-too-much", problemParams: { left: "3.00" } });
    const back = (await refund(300)).entry;
    expect([await balance(s), await inBox(till), await open(r.id, s)]).toEqual([0, 300, 0]);
    await adds(s);
    await expect(reverse(b.id)).rejects.toMatchObject({ code: "supplier-bill-has-credits" });
    await reverse(back.id);
    expect([await balance(s), await inBox(till), await open(r.id, s)]).toEqual([-300, 0, 300]);
  });

  it("a payment and its cash account change together, both ways", async () => {
    const s = await supplier();
    const b = await bill(s, 5_000);
    const till = await box(3_000);
    await expect(pay(s, 5_000, { cashAccountId: till })).rejects.toMatchObject({ code: "cash-not-enough" });
    expect([await balance(s), await inBox(till)]).toEqual([5_000, 3_000]);
    const p = await pay(s, 2_000, { cashAccountId: till, allocations: [{ debitId: b.id, amountMinor: 2_000 }] });
    expect([await balance(s), await inBox(till)]).toEqual([3_000, 1_000]);
    const moved = (await as(() => cash.movements(ORG, till))).movements.find((m) => m.supplierEntryId === p.id)!;
    expect(moved.kind).toBe("supplier_payment");
    await expect(as(() => cash.reverse(ORG, moved.id, "wrong way", finance))).rejects.toMatchObject({ code: "cash-supplier-movement" });
    await reverse(p.id);
    expect([await balance(s), await inBox(till), await open(b.id, s)]).toEqual([5_000, 3_000, 5_000]);
    await expect(reverse(p.id)).rejects.toMatchObject({ code: "supplier-entry-reversed" });
    // Taking a paid bill back leaves the payment as credit; nothing disappears.
    const p2 = await pay(s, 1_000, { allocations: [{ debitId: b.id, amountMinor: 1_000 }] });
    await reverse(b.id);
    expect([await balance(s), await open(p2.id, s)]).toEqual([-1_000, 1_000]);
    await adds(s);
  });

  it("an opening balance says where it comes from and holds everything before it", async () => {
    const s = await supplier();
    const correct = (kind: string, amountMinor: number, occurredOn: string, note = "supplier's paper statement") =>
      as(() => ledger.correct(ORG, s, { kind, amountMinor, occurredOn, note }, finance, null));
    await expect(correct("opening", 900, DAY, " ")).rejects.toMatchObject({ code: "supplier-note" });
    await bill(s, 100, { occurredOn: "2026-12-10" });
    await expect(correct("opening", 900, "2026-12-11")).rejects.toMatchObject({ code: "supplier-opening-late", problemParams: { day: "2026-12-10" } });
    await correct("opening", 900, "2026-12-05");
    await expect(correct("opening", 900, "2026-12-05")).rejects.toMatchObject({ code: "supplier-opening-exists" });
    await expect(bill(s, 100, { occurredOn: "2026-12-04" })).rejects.toMatchObject({ code: "supplier-before-opening" });
    await correct("adjustment", -50, DAY);
    expect(await balance(s)).toBe(950);
    // The supplier's figure is kept next to ours, for that day, and corrects nothing.
    const check = await as(() => ledger.check(ORG, s, { asOf: "2026-12-10", theirMinor: 1_100 }, finance));
    expect(check).toMatchObject({ ourMinor: 1_000, differenceMinor: 100 });
    expect(await balance(s)).toBe(950);
  });

  it("only owner and finance see it, and nobody can change or delete a row", async () => {
    const s = await supplier();
    const b = await bill(s, 100);
    for (const t of ["supplier_entries", "supplier_entry_lines", "supplier_allocations", "supplier_statement_checks"]) {
      await expect(asUser(client, owner, () => client.query(`update ${t} set created_at = now()`))).rejects.toThrow(/permission denied/);
      await expect(asUser(client, owner, () => client.query(`delete from ${t}`))).rejects.toThrow(/permission denied/);
    }
    for (const person of [sales, warehouse]) {
      expect(await asUser(client, person, async () => (await client.query("select 1 from supplier_entries where id = $1", [b.id])).rowCount)).toBe(0);
      await expect(runWithUser(person, () => ledger.pay(ORG, s, { amountMinor: 1, occurredOn: DAY }, person, null))).rejects.toThrow();
    }
  });
});
