import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PayoutService, type PayoutInput } from "../src/contexts/finance/settlements/payout-service";
import { OperixPool } from "../src/infrastructure/supabase/pool";
import { runWithUser } from "../src/infrastructure/supabase/request-context";
import { addTestMember, asUser, removeTestMembers } from "./helpers/act-as";
import { approveStatements } from "./helpers/statements";

/** G03: money received from a courier, entered by hand, beside its statements. */
const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";
const ORG = "00000000-0000-4000-8000-0000000a0301";

describe.skipIf(!runDbTests)("courier payouts", () => {
  const client = new Client({ connectionString: databaseUrl });
  const pool = new OperixPool({ connectionString: databaseUrl });
  const service = new PayoutService(pool, { now: () => new Date("2026-12-30T10:00:00Z") });
  let owner: string, sales: string, warehouse: string;

  const base: PayoutInput = { carrier: "bosta", receivedOn: "2026-12-28", amountMinor: 100_000 };
  const add = (input: Partial<PayoutInput> = {}, key: string | null = null) =>
    runWithUser(owner, () => service.create(ORG, { ...base, reference: randomUUID(), ...input }, owner, key));
  const statement = async (lines: Array<[cash: number, fee: number]>, carrier = "bosta", currency = "EGP") => {
    const file = randomUUID();
    await client.query("insert into settlement_files (id, organization_id, file_hash, carrier, line_count) values ($1, $2, $3, $4, $5)", [file, ORG, randomUUID(), carrier, lines.length]);
    for (const [cash, fee] of lines) {
      await client.query(
        `insert into settlement_lines (organization_id, file_id, tracking_number, amount_minor, currency, deduction_type, deduction_minor)
         values ($1, $2, $3, $4, $5, 'delivery_fee', $6)`, [ORG, file, randomUUID(), cash, currency, fee]);
    }
    return file;
  };
  const link = (id: string, file: string, amount: number) => runWithUser(owner, () => service.link(ORG, id, file, amount, owner));
  const overview = () => runWithUser(owner, () => service.overview(ORG));

  beforeAll(async () => {
    await client.connect();
    await client.query("delete from organizations where id = $1", [ORG]);
    await client.query("insert into organizations (id, slug, name) values ($1, 'payout-test', 'P')", [ORG]);
    await approveStatements(client, ORG);
    owner = await addTestMember(client, ORG, "owner");
    sales = await addTestMember(client, ORG, "sales_agent");
    warehouse = await addTestMember(client, ORG, "warehouse");
  });
  afterAll(async () => {
    await client.query("delete from organizations where id = $1", [ORG]);
    await removeTestMembers(client);
    await client.end();
    await pool.end();
  });

  it("with no statement the expected amount is unknown, not 0", async () => {
    const { payout } = await add();
    expect(payout).toMatchObject({ state: "open", receivedOn: "2026-12-28", amountMinor: 100_000, currency: "EGP", linkedMinor: 0 });
    expect((await overview()).totals).toEqual([
      { carrier: "bosta", currency: "EGP", receivedMinor: 100_000, payouts: 1, expectedMinor: null, differenceMinor: null },
    ]);
    await runWithUser(owner, () => service.reverse(ORG, payout.id, "test entry", owner));
    expect((await overview()).totals[0]).toMatchObject({ receivedMinor: 0, payouts: 0 });
  });

  it("the same request saves once, two at the same moment too; other content is refused", async () => {
    const input = { reference: "KEY-1" };
    const both = await Promise.all([add(input, "k1"), add(input, "k1")]);
    expect(both.map((b) => b.replayed).sort()).toEqual([false, true]);
    expect(both[0]!.payout.id).toBe(both[1]!.payout.id);
    await expect(add({ ...input, amountMinor: 5 }, "k1")).rejects.toMatchObject({ statusCode: 409, code: "request-key-reused" });
  });

  it("asks before saving a payout that looks the same", async () => {
    await add({ reference: "TWICE" });
    await expect(add({ reference: "TWICE" })).rejects.toMatchObject({ code: "payout-looks-same" });
    expect((await add({ reference: "TWICE", confirmSame: true })).replayed).toBe(false);
  });

  it("refuses a bad amount, a future or unreal day, an unknown courier and another currency", async () => {
    await expect(add({ amountMinor: 0 })).rejects.toMatchObject({ code: "payout-amount" });
    await expect(add({ amountMinor: 1.5 })).rejects.toMatchObject({ code: "payout-amount" });
    await expect(add({ receivedOn: "2026-12-31" })).rejects.toMatchObject({ code: "payout-date" });
    await expect(add({ receivedOn: "2026-02-30" })).rejects.toMatchObject({ code: "payout-date" });
    await expect(add({ carrier: "nobody" })).rejects.toMatchObject({ code: "payout-carrier" });
    await expect(add({ currency: "USD" })).rejects.toMatchObject({ code: "currency-not-business" });
  });

  it("one statement in two payouts, one payout over two statements, never past either total", async () => {
    const first = await statement([[90_000, 10_000], [30_000, 10_000]]); // 100,000 to receive
    const second = await statement([[50_000, 0]]);
    const a = (await add({ amountMinor: 60_000 })).payout.id;
    const b = (await add({ amountMinor: 90_000 })).payout.id;
    expect(await link(a, first, 60_000)).toMatchObject({ state: "matched", linkedMinor: 60_000 });
    await expect(link(b, first, 40_001)).rejects.toMatchObject({ code: "payout-link-too-much", problemParams: { left: "400.00", currency: "EGP" } });
    expect(await link(b, first, 40_000)).toMatchObject({ state: "open" });
    expect(await link(b, second, 50_000)).toMatchObject({ state: "matched", linkedMinor: 90_000 });
    const all = (await overview()).statements;
    expect(all.find((s) => s.fileId === first)).toMatchObject({ expectedMinor: 100_000, receivedMinor: 100_000, differenceMinor: 0 });
    // Taking a payout back frees its part of the statement.
    await runWithUser(owner, () => service.reverse(ORG, a, "entered twice", owner));
    expect((await overview()).statements.find((s) => s.fileId === first)).toMatchObject({ receivedMinor: 40_000, differenceMinor: -60_000 });
  });

  it("two links at the same moment can't both take the last of a statement", async () => {
    const file = await statement([[10_000, 0]]);
    const [a, b] = [(await add({ amountMinor: 10_000 })).payout.id, (await add({ amountMinor: 10_000 })).payout.id];
    const done = await Promise.allSettled([link(a, file, 10_000), link(b, file, 10_000)]);
    expect(done.map((d) => d.status).sort()).toEqual(["fulfilled", "rejected"]);
  });

  it("refuses another courier's or another currency's statement", async () => {
    const { payout } = await add();
    const dollars = await statement([[5_000, 0]], "bosta", "USD");
    await expect(link(payout.id, dollars, 1_000)).rejects.toMatchObject({ code: "payout-statement-missing" });
    const other = await statement([[5_000, 0]], "jt");
    await expect(link(payout.id, other, 1_000)).rejects.toMatchObject({ code: "payout-other-courier" });
  });

  it("a reversal is one opposite row; a second one adds nothing", async () => {
    const { payout } = await add({ amountMinor: 7_000 });
    await expect(runWithUser(owner, () => service.reverse(ORG, payout.id, " x ", owner))).rejects.toMatchObject({ code: "payout-reason" });
    const once = await runWithUser(owner, () => service.reverse(ORG, payout.id, "wrong amount", owner));
    const twice = await runWithUser(owner, () => service.reverse(ORG, payout.id, "wrong amount", owner));
    expect([once.replayed, twice.replayed]).toEqual([false, true]);
    const rows = (await overview()).payouts.filter((p) => p.id === payout.id || p.reversesId === payout.id);
    expect(rows.map((p) => [p.state, p.amountMinor]).sort()).toEqual([["reversal", -7_000], ["reversed", 7_000]]);
    await expect(runWithUser(owner, () => service.explain(ORG, payout.id, "later", owner))).rejects.toMatchObject({ code: "payout-reversed" });
  });

  it("an accepted difference keeps its reason, and the money can't be rewritten in the database", async () => {
    const { payout } = await add({ amountMinor: 8_000 });
    const { payout: after } = await runWithUser(owner, () => service.explain(ORG, payout.id, "Bosta rounded it", owner));
    expect(after).toMatchObject({ state: "explained", explanation: "Bosta rounded it", amountMinor: 8_000 });
    await expect(asUser(client, owner, () => client.query("update courier_payouts set amount_minor = 1 where id = $1", [payout.id]))).rejects.toThrow(/permission denied/);
  });

  it("only people who record payments can write; people without money rights see nothing", async () => {
    await expect(runWithUser(sales, () => service.create(ORG, { ...base, reference: "S" }, sales, null))).rejects.toThrow(/row-level security/);
    expect((await runWithUser(warehouse, () => service.overview(ORG))).payouts).toEqual([]);
  });
});
