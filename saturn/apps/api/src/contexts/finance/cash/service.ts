import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";

import { withOrg } from "../../../infrastructure/supabase/with-org";
import { businessCurrencyOf } from "../../platform/company/business-currency";

/**
 * Cash accounts (G19): where the business's money is. Movements are only
 * added; a balance is their sum. Not enough money is refused with the figure,
 * never "corrected". Nothing here changes an order, a business cost or a
 * profit figure. Design: madar-rea/modules/accounts/saturn-design.md
 */
export const CASH_ACCOUNT_KINDS = ["cash", "bank", "wallet", "staff"] as const;
/** What a person writes by hand, and which way the money goes. */
const BY_HAND = { opening: 1, owner_in: 1, owner_out: -1, expense: -1, bank_fee: -1 } as const;
export type HandKind = keyof typeof BY_HAND;
const NEEDS_NOTE: readonly string[] = ["expense", "count_difference"];
const MAX_MINOR = 1_000_000_000_00;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export class CashError extends Error {
  constructor(
    message: string,
    readonly statusCode: 404 | 409 | 422,
    readonly code: string,
    readonly problemParams?: Record<string, string>,
  ) {
    super(message);
    this.name = "CashError";
  }
}

export interface CashAccount {
  id: string;
  name: string;
  kind: (typeof CASH_ACCOUNT_KINDS)[number];
  currency: string;
  holder: string | null;
  active: boolean;
  balanceMinor: number;
  lastOn: string | null;
}

export interface CashMovement {
  id: string;
  accountId: string;
  amountMinor: number;
  kind: string;
  occurredOn: string;
  note: string | null;
  /** The other account of a transfer. */
  otherAccount: string | null;
  payoutId: string | null;
  /** Set for money paid to, or given back by, a supplier: taken back there, not here. */
  supplierEntryId: string | null;
  reversesId: string | null;
  reverseReason: string | null;
  reversed: boolean;
  createdBy: string | null;
  createdAt: Date;
}

export interface WaitingPayout {
  id: string;
  carrier: string;
  receivedOn: string;
  amountMinor: number;
  currency: string;
}

const ACCOUNTS = `
  select a.id, a.name, a.kind, a.currency, a.holder, a.active,
         coalesce(sum(m.amount_minor), 0)::text as balance, to_char(max(m.occurred_on), 'YYYY-MM-DD') as last_on
    from cash_accounts a left join cash_movements m on m.account_id = a.id`;
const MOVEMENTS = `
  select m.*, to_char(m.occurred_on, 'YYYY-MM-DD') as day, app_member_name(m.organization_id, m.created_by) as created_name,
         exists (select 1 from cash_movements r where r.reverses_id = m.id) as reversed,
         (select a.name from cash_movements o join cash_accounts a on a.id = o.account_id
           where o.group_id = m.group_id and o.account_id <> m.account_id limit 1) as other_account
    from cash_movements m`;

const toAccount = (r: Record<string, unknown>): CashAccount => ({
  id: String(r.id), name: String(r.name), kind: r.kind as CashAccount["kind"], currency: String(r.currency),
  holder: (r.holder as string | null) ?? null, active: r.active as boolean, balanceMinor: Number(r.balance), lastOn: (r.last_on as string | null) ?? null,
});
const toMovement = (r: Record<string, unknown>): CashMovement => ({
  id: String(r.id), accountId: String(r.account_id), amountMinor: Number(r.amount_minor), kind: String(r.kind), occurredOn: String(r.day),
  note: (r.note as string | null) ?? null, otherAccount: (r.other_account as string | null) ?? null, payoutId: (r.payout_id as string | null) ?? null,
  supplierEntryId: (r.supplier_entry_id as string | null) ?? null,
  reversesId: (r.reverses_id as string | null) ?? null, reverseReason: (r.reverse_reason as string | null) ?? null, reversed: r.reversed as boolean,
  createdBy: (r.created_name as string | null) ?? null, createdAt: r.created_at as Date,
});
const text = (value: string, max: number): string | null => value.trim().slice(0, max) || null;

export class CashService {
  constructor(private readonly pool: Pool, private readonly clock: { now(): Date } = { now: () => new Date() }) {}

  async overview(tenantId: string): Promise<{ accounts: CashAccount[]; waitingPayouts: WaitingPayout[] }> {
    return withOrg(this.pool, tenantId, async (c) => {
      const accounts = await c.query(`${ACCOUNTS} where a.organization_id = $1 group by a.id order by a.active desc, a.created_at`, [tenantId]);
      const waiting = await c.query<{ id: string; carrier: string; day: string; amount: string; currency: string }>(
        `select p.id, p.carrier, to_char(p.received_on, 'YYYY-MM-DD') as day, p.amount_minor::text as amount, p.currency
           from courier_payouts p
          where p.organization_id = $1 and p.reverses_id is null
            and not exists (select 1 from courier_payouts r where r.reverses_id = p.id) and ${NOT_IN_ACCOUNT}
          order by p.received_on, p.created_at limit 200`, [tenantId]);
      return {
        accounts: accounts.rows.map(toAccount),
        waitingPayouts: waiting.rows.map((p) => ({ id: p.id, carrier: p.carrier, receivedOn: p.day, amountMinor: Number(p.amount), currency: p.currency })),
      };
    });
  }

  async movements(tenantId: string, accountId: string): Promise<{ movements: CashMovement[] }> {
    return withOrg(this.pool, tenantId, async (c) => {
      await this.account(c, tenantId, accountId);
      const r = await c.query(`${MOVEMENTS} where m.organization_id = $1 and m.account_id = $2 order by m.occurred_on desc, m.created_at desc, m.id limit 300`, [tenantId, accountId]);
      return { movements: r.rows.map(toMovement) };
    });
  }

  async createAccount(tenantId: string, input: { name: string; kind: string; holder: string }, userId: string | null): Promise<CashAccount> {
    const name = text(input.name, 80);
    if (!name) throw new CashError("Write a name.", 422, "cash-name");
    if (!(CASH_ACCOUNT_KINDS as readonly string[]).includes(input.kind)) throw new CashError("Choose what kind of account it is.", 422, "cash-kind");
    return this.write(tenantId, async (c) => {
      await this.freeName(c, tenantId, name, null);
      const r = await c.query<{ id: string }>(
        "insert into cash_accounts (organization_id, name, kind, currency, holder, created_by) values ($1, $2, $3, $4, $5, $6) returning id",
        [tenantId, name, input.kind, await businessCurrencyOf(c, tenantId), text(input.holder, 80), userId]);
      return this.account(c, tenantId, r.rows[0]!.id);
    });
  }

  /** Only an empty account can be closed, so no money disappears from the total. */
  async updateAccount(tenantId: string, id: string, input: { name: string; holder: string; active: boolean }): Promise<{ before: CashAccount; account: CashAccount }> {
    const name = text(input.name, 80);
    if (!name) throw new CashError("Write a name.", 422, "cash-name");
    return this.write(tenantId, async (c) => {
      const before = await this.account(c, tenantId, id);
      if (input.active) await this.freeName(c, tenantId, name, id);
      else if (before.balanceMinor !== 0) throw new CashError("Empty the account first.", 409, "cash-not-empty");
      await c.query("update cash_accounts set name = $3, holder = $4, active = $5 where organization_id = $1 and id = $2",
        [tenantId, id, name, text(input.holder, 80), input.active]);
      return { before, account: await this.account(c, tenantId, id) };
    });
  }

  /** Money in or out by hand; `amountMinor` is always above 0, the kind gives the direction. */
  async record(
    tenantId: string,
    input: { accountId: string; kind: string; amountMinor: number; occurredOn: string; note: string },
    userId: string | null,
    requestKey: string | null,
  ): Promise<{ movement: CashMovement; replayed: boolean }> {
    if (!Object.hasOwn(BY_HAND, input.kind)) throw new CashError("Choose what this movement is.", 422, "cash-movement-kind");
    const kind = input.kind as HandKind;
    const note = this.note(kind, input.note);
    this.amount(input.amountMinor);
    const day = this.day(input.occurredOn);
    return this.write(tenantId, async (c) => {
      const body = { accountId: input.accountId, kind, amountMinor: input.amountMinor, day, note };
      const earlier = await this.byKey(c, tenantId, requestKey, body);
      if (earlier) return { movement: earlier, replayed: true };
      const account = await this.open(c, tenantId, input.accountId);
      if (kind === "opening") {
        const had = await c.query(
          `select 1 from cash_movements m where m.account_id = $1 and m.kind = 'opening' and m.reverses_id is null
              and not exists (select 1 from cash_movements r where r.reverses_id = m.id)`, [account.id]);
        if (had.rows.length > 0) throw new CashError("This account already has an opening balance.", 409, "cash-opening-exists");
      }
      const amount = BY_HAND[kind] * input.amountMinor;
      this.enough(account, amount);
      const id = await this.add(c, tenantId, { accountId: account.id, amount, kind, day, note, userId, requestKey, body });
      return { movement: await this.movement(c, tenantId, id), replayed: false };
    });
  }

  /** What a person counted; the difference to the balance is written with a reason. */
  async count(
    tenantId: string,
    input: { accountId: string; countedMinor: number; note: string },
    userId: string | null,
  ): Promise<{ before: number; movement: CashMovement }> {
    if (!Number.isSafeInteger(input.countedMinor) || input.countedMinor < 0 || input.countedMinor > MAX_MINOR) {
      throw new CashError("Write the amount you counted.", 422, "cash-amount");
    }
    const note = this.note("count_difference", input.note);
    return this.write(tenantId, async (c) => {
      const account = await this.open(c, tenantId, input.accountId);
      const amount = input.countedMinor - account.balanceMinor;
      if (amount === 0) throw new CashError("The count matches the balance; there is nothing to write.", 409, "cash-count-matches");
      const id = await this.add(c, tenantId, { accountId: account.id, amount, kind: "count_difference", day: this.today(), note, userId });
      return { before: account.balanceMinor, movement: await this.movement(c, tenantId, id) };
    });
  }

  async transfer(
    tenantId: string,
    input: { fromId: string; toId: string; amountMinor: number; occurredOn: string; note: string },
    userId: string | null,
    requestKey: string | null,
  ): Promise<{ movement: CashMovement; replayed: boolean }> {
    this.amount(input.amountMinor);
    const day = this.day(input.occurredOn);
    const note = text(input.note, 500);
    return this.write(tenantId, async (c) => {
      const body = { fromId: input.fromId, toId: input.toId, amountMinor: input.amountMinor, day, note };
      const earlier = await this.byKey(c, tenantId, requestKey, body);
      if (earlier) return { movement: earlier, replayed: true };
      const from = await this.open(c, tenantId, input.fromId);
      const to = await this.open(c, tenantId, input.toId);
      if (from.id === to.id) throw new CashError("Choose two different accounts.", 422, "cash-same-account");
      if (from.currency !== to.currency) throw new CashError("The two accounts are in different currencies.", 409, "cash-currency");
      this.enough(from, -input.amountMinor);
      const groupId = randomUUID();
      const side = { kind: "transfer", day, note, userId, groupId };
      const id = await this.add(c, tenantId, { ...side, accountId: from.id, amount: -input.amountMinor, requestKey, body });
      await this.add(c, tenantId, { ...side, accountId: to.id, amount: input.amountMinor });
      return { movement: await this.movement(c, tenantId, id), replayed: false };
    });
  }

  /** Puts a courier payout, in full, into the account it arrived in. */
  async placePayout(tenantId: string, input: { payoutId: string; accountId: string }, userId: string | null): Promise<CashMovement> {
    return withOrg(this.pool, tenantId, async (c) => {
      // Same order of locks as taking a payout back, so the two can't cross.
      await c.query("select pg_advisory_xact_lock(hashtextextended('courier-payouts:' || $1, 0))", [tenantId]);
      await lockCash(c, tenantId);
      const account = await this.open(c, tenantId, input.accountId);
      const p = UUID.test(input.payoutId)
        ? (await c.query<{ amount: string; currency: string; day: string; reversed: boolean; free: boolean }>(
            `select p.amount_minor::text as amount, p.currency, to_char(p.received_on, 'YYYY-MM-DD') as day,
                    p.reverses_id is not null or exists (select 1 from courier_payouts r where r.reverses_id = p.id) as reversed,
                    ${NOT_IN_ACCOUNT} as free
               from courier_payouts p where p.organization_id = $1 and p.id = $2`, [tenantId, input.payoutId])).rows[0]
        : undefined;
      if (!p) throw new CashError("Payout not found.", 404, "payout-not-found");
      if (p.reversed) throw new CashError("This payout was taken back.", 409, "payout-reversed");
      if (!p.free) throw new CashError("This payout is already in an account.", 409, "cash-payout-placed");
      if (p.currency !== account.currency) throw new CashError("The payout is in another currency.", 409, "cash-currency");
      const id = await this.add(c, tenantId, { accountId: account.id, amount: Number(p.amount), kind: "payout", day: p.day, note: null, userId, payoutId: input.payoutId });
      return this.movement(c, tenantId, id);
    });
  }

  /** Takes a movement back with an equal, opposite one; a transfer goes back on both sides. */
  async reverse(tenantId: string, id: string, reason: string, userId: string | null): Promise<CashMovement> {
    const why = text(reason, 500);
    if (!why || why.length < 3) throw new CashError("Write the reason (at least 3 characters).", 422, "cash-reason");
    return this.write(tenantId, async (c) => {
      const m = await this.movement(c, tenantId, id);
      if (m.reversesId !== null) throw new CashError("This row already takes a movement back.", 409, "cash-is-reversal");
      if (m.reversed) throw new CashError("This movement was already taken back.", 409, "cash-reversed");
      if (m.supplierEntryId !== null) throw new CashError("Take this back on the supplier's page, so both change together.", 409, "cash-supplier-movement");
      await takeBack(c, tenantId, "m.id = $2 or m.group_id = (select group_id from cash_movements where id = $2)", id, why, userId);
      return this.movement(c, tenantId, id);
    });
  }

  /**
   * Money to or from a supplier, inside the transaction that writes the
   * supplier's own row: both are saved, or neither.
   */
  async moveForSupplier(
    c: PoolClient,
    tenantId: string,
    m: { accountId: string; amountMinor: number; currency: string; day: string; note: string | null; supplierEntryId: string },
    userId: string | null,
  ): Promise<void> {
    await lockCash(c, tenantId);
    const account = await this.open(c, tenantId, m.accountId);
    if (account.currency !== m.currency) throw new CashError("The account is in another currency.", 409, "cash-currency");
    this.enough(account, m.amountMinor);
    await this.add(c, tenantId, {
      accountId: account.id, amount: m.amountMinor, kind: m.amountMinor < 0 ? "supplier_payment" : "supplier_refund",
      day: m.day, note: m.note, userId, supplierEntryId: m.supplierEntryId,
    });
  }

  private write<T>(tenantId: string, work: (c: PoolClient) => Promise<T>): Promise<T> {
    return withOrg(this.pool, tenantId, async (c) => {
      await lockCash(c, tenantId);
      return work(c);
    });
  }

  private async add(c: PoolClient, tenantId: string, m: {
    accountId: string; amount: number; kind: string; day: string; note: string | null; userId: string | null;
    groupId?: string; payoutId?: string; supplierEntryId?: string; requestKey?: string | null; body?: unknown;
  }): Promise<string> {
    const r = await c.query<{ id: string }>(
      `insert into cash_movements (organization_id, account_id, amount_minor, kind, occurred_on, note, created_by, group_id, payout_id, request_key, request_body, supplier_entry_id)
       values ($1, $2, $3, $4, $5::date, $6, $7, $8, $9, $10, $11, $12) returning id`,
      [tenantId, m.accountId, m.amount, m.kind, m.day, m.note, m.userId, m.groupId ?? null, m.payoutId ?? null, m.requestKey ?? null, m.requestKey ? JSON.stringify(m.body) : null, m.supplierEntryId ?? null]);
    return r.rows[0]!.id;
  }

  private async account(c: PoolClient, tenantId: string, id: string): Promise<CashAccount> {
    const r = UUID.test(id) ? await c.query(`${ACCOUNTS} where a.organization_id = $1 and a.id = $2 group by a.id`, [tenantId, id]) : { rows: [] };
    if (!r.rows[0]) throw new CashError("Account not found.", 404, "cash-account-missing");
    return toAccount(r.rows[0]);
  }

  private async open(c: PoolClient, tenantId: string, id: string): Promise<CashAccount> {
    const account = await this.account(c, tenantId, id);
    if (!account.active) throw new CashError("This account is closed.", 409, "cash-account-closed");
    return account;
  }

  private async movement(c: PoolClient, tenantId: string, id: string): Promise<CashMovement> {
    const r = UUID.test(id) ? await c.query(`${MOVEMENTS} where m.organization_id = $1 and m.id = $2`, [tenantId, id]) : { rows: [] };
    if (!r.rows[0]) throw new CashError("Movement not found.", 404, "cash-movement-missing");
    return toMovement(r.rows[0]);
  }

  private async byKey(c: PoolClient, tenantId: string, key: string | null, body: unknown): Promise<CashMovement | null> {
    if (key === null) return null;
    const r = await c.query<{ id: string; same: boolean }>(
      "select id, request_body = $3::jsonb as same from cash_movements where organization_id = $1 and request_key = $2", [tenantId, key, JSON.stringify(body)]);
    if (!r.rows[0]) return null;
    if (!r.rows[0].same) throw new CashError("This request key was used for another movement.", 409, "request-key-reused");
    return this.movement(c, tenantId, r.rows[0].id);
  }

  private async freeName(c: PoolClient, tenantId: string, name: string, except: string | null): Promise<void> {
    const r = await c.query("select 1 from cash_accounts where organization_id = $1 and active and lower(btrim(name)) = lower($2) and id is distinct from $3::uuid", [tenantId, name, except]);
    if (r.rows.length > 0) throw new CashError("Another account has this name.", 409, "cash-name-taken");
  }

  private enough(account: CashAccount, amount: number): void {
    if (account.balanceMinor + amount < 0) throw notEnough(account);
  }

  private amount(value: number): void {
    if (!Number.isSafeInteger(value) || value <= 0 || value > MAX_MINOR) throw new CashError("Write an amount above 0.", 422, "cash-amount");
  }

  private note(kind: string, value: string): string | null {
    const note = text(value, 500);
    if (NEEDS_NOTE.includes(kind) && (note === null || note.length < 3)) throw new CashError("Write what it was for.", 422, "cash-note");
    return note;
  }

  private today(): string {
    return new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo" }).format(this.clock.now());
  }

  private day(day: string): string {
    const real = /^\d{4}-\d{2}-\d{2}$/.test(day) && !Number.isNaN(Date.parse(day)) && new Date(`${day}T00:00:00Z`).toISOString().startsWith(day);
    if (!real || day > this.today() || day < "2015-01-01") throw new CashError("Choose the day it happened; it can't be in the future.", 422, "cash-date");
    return day;
  }
}

/** A payout `p` with no standing movement: never placed, or taken out again. */
const NOT_IN_ACCOUNT = `not exists (select 1 from cash_movements m where m.payout_id = p.id and m.reverses_id is null
  and not exists (select 1 from cash_movements r where r.reverses_id = m.id))`;

const notEnough = (a: { name: string; balanceMinor: number; currency: string }) =>
  new CashError(`Not enough money in ${a.name}.`, 409, "cash-not-enough", { account: a.name, balance: (a.balanceMinor / 100).toFixed(2), currency: a.currency });

/** One change at a time per business: the balance checked is the balance written on. */
const lockCash = (c: PoolClient, tenantId: string) => c.query("select pg_advisory_xact_lock(hashtextextended('cash:' || $1, 0))", [tenantId]);

/** Writes the opposite of each standing movement `where` finds, then refuses if an account went below 0. */
async function takeBack(c: PoolClient, tenantId: string, where: string, id: string, reason: string, userId: string | null): Promise<void> {
  const r = await c.query<{ account_id: string }>(
    `insert into cash_movements (organization_id, account_id, amount_minor, kind, occurred_on, group_id, payout_id, supplier_entry_id, reverses_id, reverse_reason, created_by)
     select m.organization_id, m.account_id, -m.amount_minor, m.kind, m.occurred_on, m.group_id, m.payout_id, m.supplier_entry_id, m.id, $3, $4
       from cash_movements m
      where m.organization_id = $1 and (${where}) and m.reverses_id is null
        and not exists (select 1 from cash_movements x where x.reverses_id = m.id)
     returning account_id`, [tenantId, id, reason, userId]);
  // An account is closed at zero; money coming back opens it again, so it can be moved.
  await c.query(
    `update cash_accounts a set active = true where a.organization_id = $1 and a.id = any($2::uuid[]) and not a.active
        and (select coalesce(sum(m.amount_minor), 0) from cash_movements m where m.account_id = a.id) <> 0`, [tenantId, r.rows.map((x) => x.account_id)]);
  const short = await c.query(`${ACCOUNTS} where a.organization_id = $1 and a.id = any($2::uuid[]) group by a.id having coalesce(sum(m.amount_minor), 0) < 0`,
    [tenantId, r.rows.map((x) => x.account_id)]);
  if (short.rows[0]) {
    const a = toAccount(short.rows[0]);
    const taken = await c.query<{ n: string }>("select coalesce(sum(amount_minor), 0)::text as n from cash_movements where account_id = $1 and reverses_id is distinct from null and created_at = now()", [a.id]);
    throw notEnough({ ...a, balanceMinor: a.balanceMinor - Number(taken.rows[0]!.n) });
  }
}

/** A payout taken back leaves its account in the same step, or neither happens. */
export async function takeBackPayoutCash(c: PoolClient, tenantId: string, payoutId: string, reason: string, userId: string | null): Promise<void> {
  await lockCash(c, tenantId);
  await takeBack(c, tenantId, "m.payout_id = $2", payoutId, reason, userId);
}

/** A supplier payment or refund taken back changes its cash account in the same step. */
export async function takeBackSupplierCash(c: PoolClient, tenantId: string, supplierEntryId: string, reason: string, userId: string | null): Promise<void> {
  await lockCash(c, tenantId);
  await takeBack(c, tenantId, "m.supplier_entry_id = $2", supplierEntryId, reason, userId);
}
