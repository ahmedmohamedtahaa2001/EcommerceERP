import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { CashService } from "../src/contexts/finance/cash/service";
import { PayoutService } from "../src/contexts/finance/settlements/payout-service";
import { OperixPool } from "../src/infrastructure/supabase/pool";
import { runWithUser } from "../src/infrastructure/supabase/request-context";
import { addTestMember, asUser, removeTestMembers } from "./helpers/act-as";

/** G19: where the business's cash is. */
const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const ORG = "00000000-0000-4000-8000-0000000a1901";

describe.skipIf(process.env.RUN_DB_TESTS !== "1")("cash accounts", () => {
  const client = new Client({ connectionString: databaseUrl });
  const pool = new OperixPool({ connectionString: databaseUrl });
  const clock = { now: () => new Date("2026-12-30T10:00:00Z") };
  const cash = new CashService(pool, clock);
  const payouts = new PayoutService(pool, clock);
  let owner: string, sales: string;
  const as = <T>(work: () => Promise<T>) => runWithUser(owner, work);
  const day = "2026-12-29";
  const account = async (openingMinor = 0) => {
    const a = await as(() => cash.createAccount(ORG, { name: `Box ${randomUUID()}`, kind: "cash", holder: "" }, owner));
    if (openingMinor) await move(a.id, "opening", openingMinor);
    return a.id;
  };
  const move = (accountId: string, kind: string, amountMinor: number, note = "a note", key: string | null = null) =>
    as(() => cash.record(ORG, { accountId, kind, amountMinor, occurredOn: day, note }, owner, key));
  const transfer = (fromId: string, toId: string, amountMinor: number, key: string | null = null) =>
    as(() => cash.transfer(ORG, { fromId, toId, amountMinor, occurredOn: day, note: "" }, owner, key));
  const balance = async (id: string) => (await as(() => cash.overview(ORG))).accounts.find((a) => a.id === id)!.balanceMinor;

  beforeAll(async () => {
    await client.connect();
    await client.query("delete from organizations where id = $1", [ORG]);
    await client.query("insert into organizations (id, slug, name) values ($1, 'cash-test', 'C')", [ORG]);
    owner = await addTestMember(client, ORG, "owner");
    sales = await addTestMember(client, ORG, "sales_agent");
  });
  afterAll(async () => {
    await client.query("delete from organizations where id = $1", [ORG]);
    await removeTestMembers(client);
    await client.end();
    await pool.end();
  });

  it("the kind gives the direction, and the balance is the sum", async () => {
    const a = await account(10_000);
    await move(a, "owner_in", 5_000);
    await move(a, "expense", 2_000);
    await move(a, "bank_fee", 100);
    await move(a, "owner_out", 900);
    expect(await balance(a)).toBe(12_000);
    await expect(move(a, "opening", 1)).rejects.toMatchObject({ code: "cash-opening-exists" });
    await expect(move(a, "transfer", 1)).rejects.toMatchObject({ code: "cash-movement-kind" });
    await expect(move(a, "constructor", 1)).rejects.toMatchObject({ code: "cash-movement-kind" });
    await expect(move(a, "expense", 1, " ")).rejects.toMatchObject({ code: "cash-note" });
    await expect(move(a, "owner_in", 1.5)).rejects.toMatchObject({ code: "cash-amount" });
  });

  it("two people can't both take the last money", async () => {
    const a = await account(1_000);
    const both = await Promise.allSettled([move(a, "owner_out", 700), move(a, "expense", 700)]);
    expect(both.map((b) => b.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(await balance(a)).toBe(300);
    await expect(move(a, "owner_out", 301)).rejects.toMatchObject({ code: "cash-not-enough", problemParams: { balance: "3.00", currency: "EGP" } });
  });

  it("the same request saves once", async () => {
    const a = await account();
    const key = randomUUID();
    const both = await Promise.all([move(a, "owner_in", 50, "x", key), move(a, "owner_in", 50, "x", key)]);
    expect(both.map((b) => b.replayed).sort()).toEqual([false, true]);
    expect(await balance(a)).toBe(50);
    await expect(move(a, "owner_in", 51, "x", key)).rejects.toMatchObject({ code: "request-key-reused" });
  });

  it("a transfer moves both sides, and goes back on both sides", async () => {
    const [a, b] = [await account(1_000), await account()];
    await expect(transfer(a, a, 10)).rejects.toMatchObject({ code: "cash-same-account" });
    await expect(transfer(a, b, 1_001)).rejects.toMatchObject({ code: "cash-not-enough" });
    const { movement } = await transfer(a, b, 400);
    expect([await balance(a), await balance(b)]).toEqual([600, 400]);
    // Money already spent can't be taken back.
    const spent = (await move(b, "expense", 100)).movement.id;
    const back = () => as(() => cash.reverse(ORG, movement.id, "wrong box", owner));
    await expect(back()).rejects.toMatchObject({ code: "cash-not-enough", problemParams: { balance: "3.00" } });
    expect([await balance(a), await balance(b)]).toEqual([600, 300]);
    await as(() => cash.reverse(ORG, spent, "not spent", owner));
    await back();
    expect([await balance(a), await balance(b)]).toEqual([1_000, 0]);
    await expect(back()).rejects.toMatchObject({ code: "cash-reversed" });
    const rows = (await as(() => cash.movements(ORG, b))).movements;
    await expect(as(() => cash.reverse(ORG, rows.find((m) => m.reversesId)!.id, "again", owner))).rejects.toMatchObject({ code: "cash-is-reversal" });
  });

  it("a count writes only the difference, with a reason", async () => {
    const a = await account(1_000);
    const count = (countedMinor: number, note = "missing change") => as(() => cash.count(ORG, { accountId: a, countedMinor, note }, owner));
    await expect(count(1_000)).rejects.toMatchObject({ code: "cash-count-matches" });
    await expect(count(900, "")).rejects.toMatchObject({ code: "cash-note" });
    expect(await count(900)).toMatchObject({ before: 1_000, movement: { amountMinor: -100 } });
    expect(await balance(a)).toBe(900);
  });

  it("a payout goes into one account, and leaves it when it is taken back", async () => {
    const a = await account();
    const { payout } = await as(() => payouts.create(ORG, { carrier: "bosta", receivedOn: day, amountMinor: 7_000, reference: randomUUID() }, owner, null));
    const place = () => as(() => cash.placePayout(ORG, { payoutId: payout.id, accountId: a }, owner));
    const waiting = async () => (await as(() => cash.overview(ORG))).waitingPayouts.some((p) => p.id === payout.id);
    expect(await waiting()).toBe(true);
    const both = await Promise.allSettled([place(), place()]);
    expect(both.map((b) => b.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect([await balance(a), await waiting()]).toEqual([7_000, false]);
    const back = () => as(() => payouts.reverse(ORG, payout.id, "entered twice", owner));
    // Already spent: neither the payout nor the account changes.
    const spent = (await move(a, "owner_out", 1_000)).movement.id;
    await expect(back()).rejects.toMatchObject({ code: "cash-not-enough" });
    expect((await as(() => payouts.overview(ORG))).payouts.find((p) => p.id === payout.id)!.state).toBe("open");
    await as(() => cash.reverse(ORG, spent, "not taken", owner));
    await back();
    expect([await balance(a), await waiting()]).toEqual([0, false]);
    await expect(place()).rejects.toMatchObject({ code: "payout-reversed" });
  });

  it("only an empty account closes, and a closed one takes nothing", async () => {
    const a = await account(100);
    const close = () => as(() => cash.updateAccount(ORG, a, { name: "Old box", holder: "", active: false }));
    await expect(close()).rejects.toMatchObject({ code: "cash-not-empty" });
    await move(a, "owner_out", 100);
    expect((await close()).account.active).toBe(false);
    await expect(move(a, "owner_in", 5)).rejects.toMatchObject({ code: "cash-account-closed" });
    // Money that comes back opens it, so it is not stuck there.
    const b = await account(100);
    const spent = (await move(b, "owner_out", 100)).movement.id;
    await as(() => cash.updateAccount(ORG, b, { name: "Box B", holder: "", active: false }));
    await as(() => cash.reverse(ORG, spent, "not taken", owner));
    expect((await as(() => cash.overview(ORG))).accounts.find((x) => x.id === b)).toMatchObject({ active: true, balanceMinor: 100 });
  });

  it("the database refuses changes to a movement, and people without money rights", async () => {
    const a = await account(100);
    await expect(asUser(client, owner, () => client.query("update cash_movements set amount_minor = 1 where account_id = $1", [a]))).rejects.toThrow(/permission denied/);
    await expect(asUser(client, owner, () => client.query("delete from cash_movements where account_id = $1", [a]))).rejects.toThrow(/permission denied/);
    expect((await runWithUser(sales, () => cash.overview(ORG))).accounts).toEqual([]);
    await expect(runWithUser(sales, () => cash.createAccount(ORG, { name: "S", kind: "cash", holder: "" }, sales))).rejects.toThrow(/row-level security/);
  });
});
