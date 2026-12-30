import type { Pool, PoolClient } from "pg";

import { withOrg } from "../../../infrastructure/supabase/with-org";
import { businessCurrencyOf } from "../../platform/company/business-currency";
import { takeBackSupplierCash, type CashService } from "../cash/service";

/**
 * Supplier accounts (G20): what the business owes each supplier, and why.
 * Rows are only added; every balance here is a sum of them. This is debt, not
 * cost: nothing in this file changes stock, a product's cost, a business cost
 * or a profit figure. Design: madar-rea/modules/purchases-suppliers/saturn-design.md
 */
export const EXTRA_KINDS = ["freight", "customs", "tax", "other", "discount"] as const;
export type ExtraKind = (typeof EXTRA_KINDS)[number];
type EntryKind = "opening" | "bill" | "payment" | "return" | "credit_note" | "refund" | "adjustment";

const MAX_MINOR = 1_000_000_000_00;
const MAX_LINES = 200;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export class SupplierAccountError extends Error {
  constructor(
    message: string,
    readonly statusCode: 404 | 409 | 422 | 403,
    readonly code: string,
    readonly problemParams?: Record<string, string>,
  ) {
    super(message);
    this.name = "SupplierAccountError";
  }
}

export interface SupplierEntry {
  id: string;
  supplierId: string;
  kind: EntryKind;
  /** Above 0: the business owes more. Below 0: it owes less. */
  amountMinor: number;
  /** What is still open: unpaid on a bill, unused on a payment or credit. Never below 0. */
  openMinor: number;
  currency: string;
  occurredOn: string;
  dueOn: string | null;
  documentNumber: string | null;
  billId: string | null;
  note: string | null;
  /** The cash account the money came from or went to. */
  cashAccount: string | null;
  reversesId: string | null;
  reverseReason: string | null;
  reversed: boolean;
  createdBy: string | null;
  createdAt: Date;
}

export interface SupplierLine {
  id: string;
  entryId: string;
  kind: string;
  poLineId: string | null;
  poNumber: string | null;
  sku: string | null;
  billLineId: string | null;
  description: string | null;
  quantity: number | null;
  unitCostMinor: number | null;
  amountMinor: number;
  /** Units of this bill line given back already. */
  returnedQty: number;
}

/** One line of a purchase order next to what the supplier billed for it. */
export interface OrderLineToBill {
  poLineId: string;
  poId: string;
  poNumber: string;
  sku: string;
  currency: string;
  orderedQty: number;
  receivedQty: number;
  billedQty: number;
  orderCostMinor: number;
  /** Highest and lowest price on its bills; null when nothing is billed. */
  billedCostMinor: { min: number; max: number } | null;
  /** Ordered before the opening balance started, so the opening may cover it. */
  beforeOpening: boolean;
}

export interface SupplierSummary {
  supplierId: string;
  name: string;
  paymentTermsDays: number;
  currency: string;
  balanceMinor: number;
  unpaidMinor: number;
  overdueMinor: number;
  creditMinor: number;
  /** Goods received that no bill covers yet, at the order's price. Not part of the balance. */
  receivedNotBilledMinor: number;
  lastOn: string | null;
}

export interface BillInput {
  documentNumber: string;
  occurredOn: string;
  dueOn?: string | null;
  note?: string;
  goods: { poLineId?: string | null; description?: string; quantity: number; unitCostMinor: number }[];
  extras: { kind: string; amountMinor: number; poId?: string | null; description?: string }[];
}
interface Written {
  entry: SupplierEntry;
  replayed: boolean;
}

/** Rows that still count: not a reversal, and not taken back. */
/** Asked before a payment covers a bill, and with no bill for money that names none. */
export type MayPay = (c: PoolClient, supplierId: string | null, billId: string | null, creditId?: string) => Promise<void>;
const STANDING = (e: string) => `${e}.reverses_id is null and not exists (select 1 from supplier_entries r where r.reverses_id = ${e}.id)`;
const LEFT = (e: string) => `abs(${e}.amount_minor) - coalesce((select sum(a.amount_minor) from supplier_allocations a where a.debit_id = ${e}.id or a.credit_id = ${e}.id), 0)`;
const ENTRIES = `
  select e.*, to_char(e.occurred_on, 'YYYY-MM-DD') as day, to_char(e.due_on, 'YYYY-MM-DD') as due, app_member_name(e.organization_id, e.created_by) as created_name,
         (${STANDING("e")}) as standing, exists (select 1 from supplier_entries r where r.reverses_id = e.id) as reversed,
         (${LEFT("e")})::text as left_minor,
         (select a.name from cash_movements m join cash_accounts a on a.id = m.account_id
           where m.supplier_entry_id = e.id and m.reverses_id is null limit 1) as cash_account
    from supplier_entries e`;
/** Units billed on a purchase order line `pl`, without bills that were taken back. */
const BILLED = `
  left join lateral (
    select coalesce(sum(l.quantity), 0)::int as qty, min(l.unit_cost_minor)::text as low, max(l.unit_cost_minor)::text as high
      from supplier_entry_lines l join supplier_entries e on e.id = l.entry_id
     where l.po_line_id = pl.id and ${STANDING("e")}) b on true`;
/** The start of a supplier's opening balance: what happened before it is inside it. */
const OPENING_DAY = `(select min(o.occurred_on) from supplier_entries o
  where o.organization_id = po.organization_id and o.supplier_id = po.supplier_id and o.kind = 'opening' and ${STANDING("o")})`;
const BEFORE_OPENING = `coalesce((po.created_at at time zone 'Africa/Cairo')::date < ${OPENING_DAY}, false)`;

const toEntry = (r: Record<string, unknown>): SupplierEntry => ({
  id: String(r.id), supplierId: String(r.supplier_id), kind: r.kind as EntryKind, amountMinor: Number(r.amount_minor),
  openMinor: r.standing ? Number(r.left_minor) : 0, currency: String(r.currency), occurredOn: String(r.day), dueOn: (r.due as string | null) ?? null,
  documentNumber: (r.document_number as string | null) ?? null, billId: (r.bill_id as string | null) ?? null, note: (r.note as string | null) ?? null,
  cashAccount: (r.cash_account as string | null) ?? null, reversesId: (r.reverses_id as string | null) ?? null,
  reverseReason: (r.reverse_reason as string | null) ?? null, reversed: r.reversed as boolean,
  createdBy: (r.created_name as string | null) ?? null, createdAt: r.created_at as Date,
});
const text = (value: unknown, max: number): string | null => (typeof value === "string" ? value.trim().slice(0, max) : "") || null;
const money = (minor: number) => (minor / 100).toFixed(2);

export class SupplierAccountService {
  constructor(
    private readonly pool: Pool,
    private readonly cash: CashService,
    private readonly clock: { now(): Date } = { now: () => new Date() },
  ) {}

  // ---- Reading -------------------------------------------------------------

  async overview(tenantId: string): Promise<{ suppliers: SupplierSummary[] }> {
    return withOrg(this.pool, tenantId, async (c) => {
      const currency = await businessCurrencyOf(c, tenantId);
      const suppliers = await c.query<{ id: string; name: string; payment_terms_days: number }>(
        "select id, name, payment_terms_days from suppliers where organization_id = $1 order by lower(name), id", [tenantId]);
      const sums = await c.query<Record<string, string | null> & { supplier_id: string; currency: string }>(
        `select x.supplier_id, x.currency, sum(x.amount_minor)::text as balance, to_char(max(x.occurred_on), 'YYYY-MM-DD') as last_on,
                coalesce(sum(x.left_minor) filter (where x.amount_minor > 0), 0)::text as unpaid,
                coalesce(sum(x.left_minor) filter (where x.amount_minor > 0 and x.due_on < $2::date), 0)::text as overdue,
                coalesce(sum(x.left_minor) filter (where x.amount_minor < 0), 0)::text as credit
           from (select e.*, ${LEFT("e")} as left_minor from supplier_entries e where e.organization_id = $1 and ${STANDING("e")}) x
          group by x.supplier_id, x.currency`, [tenantId, this.today()]);
      const waiting = await c.query<{ supplier_id: string; currency: string; amount: string }>(
        `select po.supplier_id, po.currency, sum((pl.received_qty - b.qty)::bigint * pl.unit_cost_minor)::text as amount
           from po_lines pl join purchase_orders po on po.id = pl.po_id ${BILLED}
          where pl.organization_id = $1 and pl.received_qty > b.qty and not ${BEFORE_OPENING}
          group by po.supplier_id, po.currency`, [tenantId]);
      return {
        suppliers: suppliers.rows.flatMap((s) => {
          const mine = new Set([
            ...sums.rows.filter((r) => r.supplier_id === s.id).map((r) => r.currency),
            ...waiting.rows.filter((r) => r.supplier_id === s.id).map((r) => r.currency),
          ]);
          if (mine.size === 0) mine.add(currency);
          return [...mine].sort().map((cur) => {
            const sum = sums.rows.find((r) => r.supplier_id === s.id && r.currency === cur);
            return {
              supplierId: s.id, name: s.name, paymentTermsDays: s.payment_terms_days, currency: cur,
              balanceMinor: Number(sum?.balance ?? 0), unpaidMinor: Number(sum?.unpaid ?? 0), overdueMinor: Number(sum?.overdue ?? 0),
              creditMinor: Number(sum?.credit ?? 0), lastOn: sum?.last_on ?? null,
              receivedNotBilledMinor: Number(waiting.rows.find((r) => r.supplier_id === s.id && r.currency === cur)?.amount ?? 0),
            };
          });
        }),
      };
    });
  }

  /** Everything behind one supplier's balance. */
  async account(tenantId: string, supplierId: string) {
    return withOrg(this.pool, tenantId, async (c) => {
      const supplier = await this.supplier(c, tenantId, supplierId);
      const args = [tenantId, supplier.id];
      const totals = await c.query<{ currency: string; balance: string; n: number }>(
        "select currency, sum(amount_minor)::text as balance, count(*)::int as n from supplier_entries where organization_id = $1 and supplier_id = $2 group by currency order by currency", args);
      const entries = await c.query(`${ENTRIES} where e.organization_id = $1 and e.supplier_id = $2 order by e.occurred_on desc, e.created_at desc, e.id limit 500`, args);
      // Open rows are always all here, however old: they are what can be paid or used.
      const open = await c.query(
        `select * from (${ENTRIES} where e.organization_id = $1 and e.supplier_id = $2) x
          where x.standing and x.left_minor::bigint > 0 order by coalesce(x.due_on, x.occurred_on), x.created_at, x.id`, args);
      const allocations = await c.query<{ credit_id: string; debit_id: string; amount: string }>(
        `select a.credit_id, a.debit_id, sum(a.amount_minor)::text as amount
           from supplier_allocations a join supplier_entries e on e.id = a.credit_id
          where a.organization_id = $1 and e.supplier_id = $2 group by a.credit_id, a.debit_id having sum(a.amount_minor) <> 0`, args);
      const checks = await c.query(
        `select k.*, to_char(k.as_of, 'YYYY-MM-DD') as day, app_member_name(k.organization_id, k.created_by) as created_name
           from supplier_statement_checks k where k.organization_id = $1 and k.supplier_id = $2 order by k.created_at desc limit 20`, args);
      return {
        supplier: { id: supplier.id, name: supplier.name, paymentTermsDays: supplier.payment_terms_days },
        currency: await businessCurrencyOf(c, tenantId),
        balances: totals.rows.map((r) => ({ currency: r.currency, balanceMinor: Number(r.balance) })),
        entryCount: totals.rows.reduce((n, r) => n + r.n, 0),
        entries: entries.rows.map(toEntry),
        open: open.rows.map(toEntry),
        allocations: allocations.rows.map((a) => ({ creditId: a.credit_id, debitId: a.debit_id, amountMinor: Number(a.amount) })),
        orderLines: await this.orderLines(c, tenantId, supplier.id),
        orderCosts: await this.orderCosts(c, tenantId, supplier.id),
        checks: checks.rows.map((k) => ({
          id: String(k.id), asOf: String(k.day), currency: String(k.currency), theirMinor: Number(k.their_minor), ourMinor: Number(k.our_minor),
          note: (k.note as string | null) ?? null, createdBy: (k.created_name as string | null) ?? null, createdAt: k.created_at as Date,
        })),
      };
    });
  }

  async lines(tenantId: string, entryId: string): Promise<{ lines: SupplierLine[] }> {
    return withOrg(this.pool, tenantId, async (c) => {
      const entry = await this.entry(c, tenantId, entryId);
      const r = await c.query(
        `select l.*, coalesce(po.number, pd.number) as po_number, coalesce(l.po_line_id, bl.po_line_id) as order_line, app_purchased_sku(l.organization_id, pl.variant_id) as sku, coalesce(l.description, bl.description) as what,
                coalesce((select sum(x.quantity) from supplier_entry_lines x join supplier_entries e on e.id = x.entry_id
                           where x.bill_line_id = l.id and ${STANDING("e")}), 0)::int as returned
           from supplier_entry_lines l
           left join supplier_entry_lines bl on bl.id = l.bill_line_id
           left join po_lines pl on pl.id = coalesce(l.po_line_id, bl.po_line_id)
           left join purchase_orders po on po.id = pl.po_id
           left join purchase_orders pd on pd.id = l.po_id
          where l.organization_id = $1 and l.entry_id = $2 order by l.kind = 'goods' desc, l.created_at, l.id`, [tenantId, entry.id]);
      return {
        lines: r.rows.map((l) => ({
          id: l.id, entryId: l.entry_id, kind: l.kind, poLineId: l.order_line, poNumber: l.po_number, sku: l.sku, billLineId: l.bill_line_id,
          description: l.what, quantity: l.quantity, unitCostMinor: l.unit_cost_minor === null ? null : Number(l.unit_cost_minor),
          amountMinor: Number(l.amount_minor), returnedQty: l.returned,
        })),
      };
    });
  }

  // ---- Writing -------------------------------------------------------------

  /** Reads a bill as typed: its lines, its total. Nothing is written. */
  readBill(input: BillInput) {
    const number = this.documentNumber(input.documentNumber);
    const day = this.day(input.occurredOn);
    if (input.goods.length + input.extras.length === 0) throw new SupplierAccountError("Add at least one line to the bill.", 422, "supplier-bill-empty");
    if (input.goods.length + input.extras.length > MAX_LINES) throw new SupplierAccountError(`A bill can have up to ${MAX_LINES} lines.`, 422, "supplier-bill-lines");
    const goods = input.goods.map((g) => {
      if (!Number.isSafeInteger(g.quantity) || g.quantity < 1 || g.quantity > 10_000_000) throw new SupplierAccountError("Each line needs a quantity of at least 1.", 422, "supplier-quantity");
      if (!Number.isSafeInteger(g.unitCostMinor) || g.unitCostMinor < 0 || g.unitCostMinor > MAX_MINOR) throw new SupplierAccountError("A price can't be below 0.", 422, "supplier-price");
      const description = text(g.description, 200);
      if (!g.poLineId && !description) throw new SupplierAccountError("Write what each line is.", 422, "supplier-line-text");
      return { poLineId: g.poLineId || null, description, quantity: g.quantity, unitCostMinor: g.unitCostMinor };
    });
    const extras = input.extras.map((x) => {
      if (!(EXTRA_KINDS as readonly string[]).includes(x.kind)) throw new SupplierAccountError("Choose what the extra amount is.", 422, "supplier-extra-kind");
      this.amount(x.amountMinor);
      return { kind: x.kind as ExtraKind, amountMinor: x.kind === "discount" ? -x.amountMinor : x.amountMinor, poId: x.poId || null, description: text(x.description, 200) };
    });
    const total = goods.reduce((s, g) => s + g.quantity * g.unitCostMinor, 0) + extras.reduce((s, x) => s + x.amountMinor, 0);
    if (!Number.isSafeInteger(total) || total <= 0 || total > MAX_MINOR) throw new SupplierAccountError("The bill's total must be above 0.", 422, "supplier-bill-total");
    const note = text(input.note, 500);
    return { number, day, goods, extras, total, note };
  }

  /**
   * A bill from the supplier. Goods of an order can't be billed beyond what
   * arrived. `alsoWrite` runs in the same transaction: all of it is saved, or nothing.
   */
  async bill(
    tenantId: string, supplierId: string, input: BillInput, userId: string | null, requestKey: string | null,
    alsoWrite?: (c: PoolClient, entryId: string) => Promise<void>,
  ): Promise<Written> {
    const { number, day, goods, extras, total, note } = this.readBill(input);

    return this.write(tenantId, supplierId, requestKey, { what: "bill", number, day, dueOn: input.dueOn ?? null, goods, extras, note }, async (c, supplier, currency, body) => {
      await this.freeNumber(c, tenantId, supplier.id, number, ["bill"]);
      const dueOn = input.dueOn ? this.dueDay(input.dueOn, day) : addDays(day, supplier.payment_terms_days);
      await this.afterOpening(c, supplier.id, day);

      const asked = new Map<string, number>();
      for (const g of goods) if (g.poLineId) asked.set(g.poLineId, (asked.get(g.poLineId) ?? 0) + g.quantity);
      const orderLines = await this.orderLines(c, tenantId, supplier.id, [...asked.keys()]);
      for (const [poLineId, quantity] of asked) {
        const line = orderLines.find((l) => l.poLineId === poLineId);
        if (!line) throw new SupplierAccountError("This line is not on a purchase order of this supplier.", 404, "supplier-order-line");
        if (line.currency !== currency) throw new SupplierAccountError("The purchase order is in another currency.", 409, "supplier-currency");
        const left = Math.max(0, line.receivedQty - line.billedQty);
        if (quantity > left) {
          throw new SupplierAccountError(`Only ${left} received units of ${line.sku} have no bill yet.`, 409, "supplier-over-billed", { sku: line.sku, left: String(left) });
        }
      }
      for (const poId of new Set(extras.map((x) => x.poId))) if (poId) await this.order(c, tenantId, poId);

      const id = await this.add(c, tenantId, supplier.id, { kind: "bill", amount: total, currency, day, dueOn, documentNumber: number, note, userId, requestKey, body });
      for (const g of goods) {
        await this.addLine(c, tenantId, id, { kind: "goods", poLineId: g.poLineId, description: g.description, quantity: g.quantity, unitCost: g.unitCostMinor, amount: g.quantity * g.unitCostMinor });
      }
      for (const x of extras) await this.addLine(c, tenantId, id, { kind: x.kind, poId: x.poId, description: x.description, amount: x.amountMinor });
      await alsoWrite?.(c, id);
      return id;
    });
  }

  /** Money paid. It covers the bills named; the rest waits as credit with the supplier. */
  async pay(
    tenantId: string, supplierId: string,
    input: { amountMinor: number; occurredOn: string; cashAccountId?: string | null; reference?: string; note?: string; allocations?: { debitId: string; amountMinor: number }[]; confirmSame?: boolean },
    userId: string | null, requestKey: string | null, mayPay?: MayPay,
  ): Promise<Written> {
    this.amount(input.amountMinor);
    const day = this.day(input.occurredOn);
    const allocations = (input.allocations ?? []).slice(0, MAX_LINES + 1);
    if (allocations.length > MAX_LINES) throw new SupplierAccountError(`Up to ${MAX_LINES} bills in one payment.`, 422, "supplier-bill-lines");
    for (const a of allocations) this.amount(a.amountMinor);
    if (allocations.reduce((s, a) => s + a.amountMinor, 0) > input.amountMinor) {
      throw new SupplierAccountError("The bills add up to more than the payment.", 422, "supplier-allocated-too-much");
    }
    const fields = { amountMinor: input.amountMinor, day, cashAccountId: input.cashAccountId || null, reference: text(input.reference, 80), note: text(input.note, 500), allocations };
    return this.write(tenantId, supplierId, requestKey, { what: "payment", ...fields }, async (c, supplier, currency, body) => {
      await this.afterOpening(c, supplier.id, day);
      if (!input.confirmSame) await this.looksSame(c, supplier.id, "payment", -input.amountMinor, day);
      const id = await this.add(c, tenantId, supplier.id, { kind: "payment", amount: -input.amountMinor, currency, day, documentNumber: fields.reference, note: fields.note, userId, requestKey, body });
      if (fields.cashAccountId) {
        await this.cash.moveForSupplier(c, tenantId, { accountId: fields.cashAccountId, amountMinor: -input.amountMinor, currency, day, note: supplier.name, supplierEntryId: id }, userId);
      }
      if (allocations.reduce((sum, a) => sum + a.amountMinor, 0) < input.amountMinor) await mayPay?.(c, supplier.id, null);
      for (const a of allocations) {
        await mayPay?.(c, supplier.id, a.debitId);
        await this.cover(c, tenantId, id, a.debitId, a.amountMinor, userId);
      }
      return id;
    });
  }

  /**
   * Goods given back (by bill line) or a credit note for an amount. It lowers
   * its bill first; what is left waits as credit. Stock is not touched.
   */
  async credit(
    tenantId: string, supplierId: string,
    input: { billId: string; occurredOn: string; documentNumber?: string; note?: string; amountMinor?: number | null; lines?: { billLineId: string; quantity: number }[] },
    userId: string | null, requestKey: string | null,
  ): Promise<Written> {
    const day = this.day(input.occurredOn);
    const lines = input.lines ?? [];
    const kind: EntryKind = lines.length > 0 ? "return" : "credit_note";
    const note = text(input.note, 500);
    const number = text(input.documentNumber, 80);
    if (kind === "credit_note") {
      this.amount(input.amountMinor ?? Number.NaN);
      if (!note || note.length < 3) throw new SupplierAccountError("Write what the credit is for.", 422, "supplier-note");
    }
    if (lines.length > MAX_LINES || new Set(lines.map((l) => l.billLineId)).size !== lines.length || lines.some((l) => !Number.isSafeInteger(l.quantity) || l.quantity < 1)) {
      throw new SupplierAccountError("Each returned line needs a quantity of at least 1, once per line.", 422, "supplier-quantity");
    }
    return this.write(tenantId, supplierId, requestKey, { what: kind, billId: input.billId, day, number, note, amountMinor: kind === "return" ? null : input.amountMinor, lines }, async (c, supplier, currency, body) => {
      const bill = await this.entry(c, tenantId, input.billId);
      if (bill.kind !== "bill" || bill.supplierId !== supplier.id) throw new SupplierAccountError("Bill not found.", 404, "supplier-bill-missing");
      if (bill.reversed || bill.reversesId) throw new SupplierAccountError("This bill was taken back.", 409, "supplier-entry-reversed");
      if (bill.currency !== currency) throw new SupplierAccountError("The bill is in another currency.", 409, "supplier-currency");
      if (day < bill.occurredOn) throw new SupplierAccountError("This day is before the bill.", 422, "supplier-date-before-bill");
      if (number) await this.freeNumber(c, tenantId, supplier.id, number, ["return", "credit_note"]);

      const given: { id: string; quantity: number; unitCost: number }[] = [];
      if (kind === "return") {
        const billed = await c.query<{ id: string; quantity: number; unit_cost_minor: string; returned: number }>(
          `select l.id, l.quantity, l.unit_cost_minor::text,
                  coalesce((select sum(x.quantity) from supplier_entry_lines x join supplier_entries e on e.id = x.entry_id
                             where x.bill_line_id = l.id and ${STANDING("e")}), 0)::int as returned
             from supplier_entry_lines l where l.organization_id = $1 and l.entry_id = $2 and l.kind = 'goods'`, [tenantId, bill.id]);
        for (const l of lines) {
          const line = billed.rows.find((b) => b.id === l.billLineId);
          if (!line) throw new SupplierAccountError("This line is not on the bill.", 404, "supplier-bill-line");
          const left = line.quantity - line.returned;
          if (l.quantity > left) throw new SupplierAccountError(`Only ${left} units of this line can still be given back.`, 409, "supplier-over-returned", { left: String(left) });
          given.push({ id: line.id, quantity: l.quantity, unitCost: Number(line.unit_cost_minor) });
        }
      }
      const amount = kind === "return" ? given.reduce((s, g) => s + g.quantity * g.unitCost, 0) : input.amountMinor!;
      if (amount <= 0) throw new SupplierAccountError("These goods have no price on the bill, so there is nothing to credit.", 409, "supplier-nothing-to-credit");
      const earlier = await c.query<{ amount: string }>(
        `select coalesce(sum(-e.amount_minor), 0)::text as amount from supplier_entries e
          where e.organization_id = $1 and e.bill_id = $2 and ${STANDING("e")}`, [tenantId, bill.id]);
      const left = bill.amountMinor - Number(earlier.rows[0]!.amount);
      if (amount > left) throw new SupplierAccountError("The credits of a bill can't be more than the bill.", 409, "supplier-credit-over-bill", { left: money(left), currency });

      const id = await this.add(c, tenantId, supplier.id, { kind, amount: -amount, currency, day, documentNumber: number, billId: bill.id, note, userId, requestKey, body });
      for (const g of given) await this.addLine(c, tenantId, id, { kind: "returned", billLineId: g.id, quantity: g.quantity, unitCost: g.unitCost, amount: g.quantity * g.unitCost });
      if (bill.openMinor > 0) await this.cover(c, tenantId, id, bill.id, Math.min(amount, bill.openMinor), userId);
      return id;
    });
  }

  /** The supplier gives money back. Only money they hold for the business can come back. */
  async refund(
    tenantId: string, supplierId: string,
    input: { amountMinor: number; occurredOn: string; cashAccountId?: string | null; note?: string; confirmSame?: boolean },
    userId: string | null, requestKey: string | null,
  ): Promise<Written> {
    this.amount(input.amountMinor);
    const day = this.day(input.occurredOn);
    const fields = { amountMinor: input.amountMinor, day, cashAccountId: input.cashAccountId || null, note: text(input.note, 500) };
    return this.write(tenantId, supplierId, requestKey, { what: "refund", ...fields }, async (c, supplier, currency, body) => {
      await this.afterOpening(c, supplier.id, day);
      if (!input.confirmSame) await this.looksSame(c, supplier.id, "refund", input.amountMinor, day);
      const credits = (await c.query(
        `select * from (${ENTRIES} where e.organization_id = $1 and e.supplier_id = $2 and e.currency = $3 and e.amount_minor < 0) x
          where x.standing and x.left_minor::bigint > 0 order by x.occurred_on, x.created_at, x.id`, [tenantId, supplier.id, currency])).rows.map(toEntry);
      const free = credits.reduce((s, e) => s + e.openMinor, 0);
      if (input.amountMinor > free) {
        throw new SupplierAccountError("This is more than the supplier holds for you.", 409, "supplier-refund-too-much", { left: money(free), currency });
      }
      const id = await this.add(c, tenantId, supplier.id, { kind: "refund", amount: input.amountMinor, currency, day, note: fields.note, userId, requestKey, body });
      if (fields.cashAccountId) {
        await this.cash.moveForSupplier(c, tenantId, { accountId: fields.cashAccountId, amountMinor: input.amountMinor, currency, day, note: supplier.name, supplierEntryId: id }, userId);
      }
      let left = input.amountMinor;
      for (const e of credits) {
        const use = Math.min(left, e.openMinor);
        if (use > 0) await this.cover(c, tenantId, e.id, id, use, userId);
        left -= use;
      }
      return id;
    });
  }

  /**
   * An opening balance, or a correction. Both need words: where the figure
   * comes from. `amountMinor` above 0 means the business owes it.
   */
  async correct(
    tenantId: string, supplierId: string,
    input: { kind: string; amountMinor: number; occurredOn: string; note: string },
    userId: string | null, requestKey: string | null,
  ): Promise<Written> {
    if (input.kind !== "opening" && input.kind !== "adjustment") throw new SupplierAccountError("Choose an opening balance or a correction.", 422, "supplier-entry-kind");
    const kind = input.kind;
    this.amount(Math.abs(input.amountMinor));
    const day = this.day(input.occurredOn);
    const note = text(input.note, 500);
    if (!note || note.length < 3) throw new SupplierAccountError("Write where this figure comes from.", 422, "supplier-note");
    return this.write(tenantId, supplierId, requestKey, { what: kind, amountMinor: input.amountMinor, day, note }, async (c, supplier, currency, body) => {
      if (kind === "opening") {
        const had = await c.query<{ opening: boolean; first: string | null }>(
          `select coalesce(bool_or(e.kind = 'opening'), false) as opening, to_char(min(e.occurred_on), 'YYYY-MM-DD') as first
             from supplier_entries e where e.supplier_id = $1 and ${STANDING("e")}`, [supplier.id]);
        if (had.rows[0]!.opening) throw new SupplierAccountError("This supplier already has an opening balance.", 409, "supplier-opening-exists");
        const first = had.rows[0]!.first;
        // An opening after a bill would hold that bill twice.
        if (first !== null && day > first) throw new SupplierAccountError(`There are rows from ${first}. The opening balance has to start on or before that day.`, 409, "supplier-opening-late", { day: first });
      } else {
        await this.afterOpening(c, supplier.id, day);
      }
      return this.add(c, tenantId, supplier.id, { kind, amount: input.amountMinor, currency, day, note, userId, requestKey, body });
    });
  }

  /** Uses a waiting payment or credit for a bill, or (with a reason) takes that back. */
  async allocate(tenantId: string, input: { creditId: string; debitId: string; amountMinor: number }, userId: string | null, mayPay?: MayPay): Promise<{ credit: SupplierEntry; debit: SupplierEntry }> {
    this.amount(input.amountMinor);
    return this.locked(tenantId, async (c) => {
      await mayPay?.(c, null, input.debitId, input.creditId);
      await this.cover(c, tenantId, input.creditId, input.debitId, input.amountMinor, userId);
      return { credit: await this.entry(c, tenantId, input.creditId), debit: await this.entry(c, tenantId, input.debitId) };
    });
  }

  async unallocate(tenantId: string, input: { creditId: string; debitId: string; reason: string }, userId: string | null): Promise<{ amountMinor: number }> {
    const reason = this.reason(input.reason);
    return this.locked(tenantId, async (c) => {
      const credit = await this.entry(c, tenantId, input.creditId);
      const debit = await this.entry(c, tenantId, input.debitId);
      const undone = await this.uncover(c, tenantId, "a.credit_id = $2 and a.debit_id = $3", [credit.id, debit.id], reason, userId);
      if (undone === 0) throw new SupplierAccountError("This payment does not cover this bill.", 409, "supplier-not-allocated");
      return { amountMinor: undone };
    });
  }

  /** Takes a row back with an equal, opposite one. What it covered becomes open again, and its cash goes back. */
  async reverse(tenantId: string, entryId: string, reason: string, userId: string | null): Promise<{ before: SupplierEntry; entry: SupplierEntry }> {
    const why = this.reason(reason);
    return this.locked(tenantId, async (c) => {
      const before = await this.entry(c, tenantId, entryId);
      if (before.reversesId !== null) throw new SupplierAccountError("This row already takes another one back.", 409, "supplier-is-reversal");
      if (before.reversed) throw new SupplierAccountError("This row was already taken back.", 409, "supplier-entry-reversed");
      if (before.kind === "bill") {
        const credits = await c.query(`select 1 from supplier_entries e where e.bill_id = $1 and ${STANDING("e")} limit 1`, [before.id]);
        if (credits.rows.length > 0) throw new SupplierAccountError("Take back this bill's returns and credits first.", 409, "supplier-bill-has-credits");
      }
      await this.uncover(c, tenantId, "a.credit_id = $2 or a.debit_id = $2", [before.id], why, userId);
      await c.query(
        `insert into supplier_entries (organization_id, supplier_id, kind, amount_minor, currency, occurred_on, due_on, document_number, bill_id, note, reverses_id, reverse_reason, created_by)
         select organization_id, supplier_id, kind, -amount_minor, currency, occurred_on, due_on, document_number, bill_id, note, id, $3, $4
           from supplier_entries where organization_id = $1 and id = $2`, [tenantId, before.id, why, userId]);
      if (before.kind === "payment" || before.kind === "refund") await takeBackSupplierCash(c, tenantId, before.id, why, userId);
      return { before, entry: await this.entry(c, tenantId, before.id) };
    });
  }

  /** Keeps the supplier's own figure next to SATURN's for that day. It corrects nothing. */
  async check(tenantId: string, supplierId: string, input: { asOf: string; theirMinor: number; note?: string }, userId: string | null) {
    const day = this.day(input.asOf);
    if (!Number.isSafeInteger(input.theirMinor) || Math.abs(input.theirMinor) > MAX_MINOR) throw new SupplierAccountError("Write the supplier's figure.", 422, "supplier-amount");
    return this.locked(tenantId, async (c) => {
      const supplier = await this.supplier(c, tenantId, supplierId);
      const currency = await businessCurrencyOf(c, tenantId);
      const ours = await c.query<{ n: string }>(
        "select coalesce(sum(amount_minor), 0)::text as n from supplier_entries where organization_id = $1 and supplier_id = $2 and currency = $3 and occurred_on <= $4::date",
        [tenantId, supplier.id, currency, day]);
      const ourMinor = Number(ours.rows[0]!.n);
      const r = await c.query<{ id: string }>(
        `insert into supplier_statement_checks (organization_id, supplier_id, as_of, currency, their_minor, our_minor, note, created_by)
         values ($1, $2, $3::date, $4, $5, $6, $7, $8) returning id`,
        [tenantId, supplier.id, day, currency, input.theirMinor, ourMinor, text(input.note, 500), userId]);
      return { id: r.rows[0]!.id, asOf: day, currency, theirMinor: input.theirMinor, ourMinor, differenceMinor: input.theirMinor - ourMinor };
    });
  }

  // ---- Inside a transaction ------------------------------------------------

  /** One change at a time per business: what was checked is what is written on. */
  private locked<T>(tenantId: string, work: (c: PoolClient) => Promise<T>): Promise<T> {
    return withOrg(this.pool, tenantId, async (c) => {
      await c.query("select pg_advisory_xact_lock(hashtextextended('supplier-accounts:' || $1, 0))", [tenantId]);
      return work(c);
    });
  }

  private write(
    tenantId: string, supplierId: string, requestKey: string | null, fields: Record<string, unknown>,
    work: (c: PoolClient, supplier: SupplierRow, currency: string, body: string) => Promise<string>,
  ): Promise<Written> {
    return this.locked(tenantId, async (c) => {
      const supplier = await this.supplier(c, tenantId, supplierId);
      const body = JSON.stringify({ supplierId: supplier.id, ...fields });
      if (requestKey !== null) {
        const r = await c.query<{ id: string; same: boolean }>(
          "select id, request_body = $3::jsonb as same from supplier_entries where organization_id = $1 and request_key = $2", [tenantId, requestKey, body]);
        if (r.rows[0] && !r.rows[0].same) throw new SupplierAccountError("This request key was used for something else.", 409, "request-key-reused");
        if (r.rows[0]) return { entry: await this.entry(c, tenantId, r.rows[0].id), replayed: true };
      }
      const id = await work(c, supplier, await businessCurrencyOf(c, tenantId), body);
      return { entry: await this.entry(c, tenantId, id), replayed: false };
    });
  }

  private async cover(c: PoolClient, tenantId: string, creditId: string, debitId: string, amount: number, userId: string | null): Promise<void> {
    const credit = await this.entry(c, tenantId, creditId);
    const debit = await this.entry(c, tenantId, debitId);
    if (credit.amountMinor >= 0 || debit.amountMinor <= 0 || credit.supplierId !== debit.supplierId) {
      throw new SupplierAccountError("Choose a payment or credit, and a bill of the same supplier.", 422, "supplier-allocation-pair");
    }
    if (credit.currency !== debit.currency) throw new SupplierAccountError("The two are in different currencies.", 409, "supplier-currency");
    if (credit.reversed || debit.reversed || credit.reversesId || debit.reversesId) throw new SupplierAccountError("One of the two was taken back.", 409, "supplier-entry-reversed");
    if (amount > credit.openMinor) throw new SupplierAccountError("The payment or credit has less left.", 409, "supplier-credit-used", { left: money(credit.openMinor), currency: credit.currency });
    if (amount > debit.openMinor) throw new SupplierAccountError("The bill has less left to pay.", 409, "supplier-bill-covered", { left: money(debit.openMinor), currency: debit.currency });
    await c.query("insert into supplier_allocations (organization_id, credit_id, debit_id, amount_minor, created_by) values ($1, $2, $3, $4, $5)", [tenantId, credit.id, debit.id, amount, userId]);
  }

  private async uncover(c: PoolClient, tenantId: string, where: string, args: string[], reason: string, userId: string | null): Promise<number> {
    const r = await c.query<{ amount_minor: string }>(
      `insert into supplier_allocations (organization_id, credit_id, debit_id, amount_minor, reason, created_by)
       select a.organization_id, a.credit_id, a.debit_id, -sum(a.amount_minor), $${args.length + 2}, $${args.length + 3}::uuid
         from supplier_allocations a where a.organization_id = $1 and (${where})
        group by a.organization_id, a.credit_id, a.debit_id having sum(a.amount_minor) <> 0
       returning amount_minor`, [tenantId, ...args, reason, userId]);
    return r.rows.reduce((s, x) => s - Number(x.amount_minor), 0);
  }

  private async add(c: PoolClient, tenantId: string, supplierId: string, e: {
    kind: EntryKind; amount: number; currency: string; day: string; dueOn?: string; documentNumber?: string | null; billId?: string;
    note: string | null; userId: string | null; requestKey: string | null; body: string;
  }): Promise<string> {
    const r = await c.query<{ id: string }>(
      `insert into supplier_entries (organization_id, supplier_id, kind, amount_minor, currency, occurred_on, due_on, document_number, bill_id, note, request_key, request_body, created_by)
       values ($1, $2, $3, $4, $5, $6::date, $7::date, $8, $9, $10, $11, $12, $13) returning id`,
      [tenantId, supplierId, e.kind, e.amount, e.currency, e.day, e.dueOn ?? null, e.documentNumber ?? null, e.billId ?? null, e.note, e.requestKey, e.requestKey ? e.body : null, e.userId]);
    return r.rows[0]!.id;
  }

  private async addLine(c: PoolClient, tenantId: string, entryId: string, l: {
    kind: string; amount: number; poLineId?: string | null; poId?: string | null; billLineId?: string; description?: string | null; quantity?: number; unitCost?: number;
  }): Promise<void> {
    await c.query(
      `insert into supplier_entry_lines (organization_id, entry_id, kind, po_line_id, po_id, bill_line_id, description, quantity, unit_cost_minor, amount_minor)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [tenantId, entryId, l.kind, l.poLineId ?? null, l.poId ?? null, l.billLineId ?? null, l.description ?? null, l.quantity ?? null, l.unitCost ?? null, l.amount]);
  }

  private async supplier(c: PoolClient, tenantId: string, id: string): Promise<SupplierRow> {
    const r = UUID.test(id) ? await c.query<SupplierRow>("select id, name, payment_terms_days from suppliers where organization_id = $1 and id = $2", [tenantId, id]) : { rows: [] };
    if (!r.rows[0]) throw new SupplierAccountError("Supplier not found.", 404, "supplier-missing");
    return r.rows[0];
  }

  private async entry(c: PoolClient, tenantId: string, id: string): Promise<SupplierEntry> {
    const r = UUID.test(id) ? await c.query(`${ENTRIES} where e.organization_id = $1 and e.id = $2`, [tenantId, id]) : { rows: [] };
    if (!r.rows[0]) throw new SupplierAccountError("Row not found.", 404, "supplier-entry-missing");
    return toEntry(r.rows[0]);
  }

  private async order(c: PoolClient, tenantId: string, poId: string): Promise<void> {
    // Freight can be billed by someone other than the seller, so any order of the business is fine.
    const r = UUID.test(poId) ? await c.query("select 1 from purchase_orders where organization_id = $1 and id = $2", [tenantId, poId]) : { rows: [] };
    if (!r.rows[0]) throw new SupplierAccountError("Purchase order not found.", 404, "supplier-order-missing");
  }

  private async orderLines(c: PoolClient, tenantId: string, supplierId: string, only?: string[]): Promise<OrderLineToBill[]> {
    if (only && (only.length === 0 || only.some((id) => !UUID.test(id)))) return [];
    const r = await c.query(
      `select pl.id, pl.po_id, po.number, coalesce(app_purchased_sku(pl.organization_id, pl.variant_id), '') as sku, po.currency, pl.quantity, pl.received_qty, pl.unit_cost_minor, b.qty, b.low, b.high, ${BEFORE_OPENING} as before_opening
         from po_lines pl join purchase_orders po on po.id = pl.po_id ${BILLED}
        where pl.organization_id = $1 and po.supplier_id = $2 and ($3::uuid[] is null or pl.id = any($3)) and (pl.received_qty > 0 or b.qty > 0)
        order by po.created_at desc, pl.created_at, pl.id limit 500`, [tenantId, supplierId, only ?? null]);
    return r.rows.map((l) => ({
      poLineId: l.id, poId: l.po_id, poNumber: l.number, sku: l.sku, currency: l.currency, orderedQty: l.quantity, receivedQty: l.received_qty,
      billedQty: l.qty, orderCostMinor: Number(l.unit_cost_minor), billedCostMinor: l.low === null ? null : { min: Number(l.low), max: Number(l.high) }, beforeOpening: l.before_opening,
    }));
  }

  /** Extra costs written on an order (landed cost) next to the extra costs billed for it. */
  private async orderCosts(c: PoolClient, tenantId: string, supplierId: string) {
    const r = await c.query<{ id: string; number: string; currency: string; written: string; billed: string }>(
      `select * from (
         select po.id, po.number, po.currency,
                coalesce((select sum(x.allocated_cost_minor) from landed_costs x where x.organization_id = $1 and x.po_id = po.id), 0)::text as written,
                coalesce((select sum(l.amount_minor) from supplier_entry_lines l join supplier_entries e on e.id = l.entry_id
                           where l.po_id = po.id and ${STANDING("e")}), 0)::text as billed
           from purchase_orders po where po.organization_id = $1 and po.supplier_id = $2) x
        where x.written <> '0' or x.billed <> '0' order by x.number desc limit 200`, [tenantId, supplierId]);
    return r.rows.map((o) => ({ poId: o.id, poNumber: o.number, currency: o.currency, writtenMinor: Number(o.written), billedMinor: Number(o.billed) }));
  }

  private async freeNumber(c: PoolClient, tenantId: string, supplierId: string, number: string, kinds: EntryKind[]): Promise<void> {
    const r = await c.query(
      `select 1 from supplier_entries e where e.organization_id = $1 and e.supplier_id = $2 and e.kind = any($4) and lower(e.document_number) = lower($3) and ${STANDING("e")}`,
      [tenantId, supplierId, number, kinds]);
    if (r.rows.length > 0) throw new SupplierAccountError("This number is already entered for this supplier.", 409, "supplier-number-taken", { number });
  }

  private async afterOpening(c: PoolClient, supplierId: string, day: string): Promise<void> {
    const r = await c.query<{ day: string }>(
      `select to_char(e.occurred_on, 'YYYY-MM-DD') as day from supplier_entries e where e.supplier_id = $1 and e.kind = 'opening' and e.occurred_on > $2::date and ${STANDING("e")}`, [supplierId, day]);
    if (r.rows[0]) {
      throw new SupplierAccountError(`The opening balance starts on ${r.rows[0].day} and already holds what happened before.`, 409, "supplier-before-opening", { day: r.rows[0].day });
    }
  }

  private async looksSame(c: PoolClient, supplierId: string, kind: EntryKind, amount: number, day: string): Promise<void> {
    const r = await c.query(
      `select 1 from supplier_entries e where e.supplier_id = $1 and e.kind = $2 and e.amount_minor = $3 and e.occurred_on = $4::date and ${STANDING("e")}`, [supplierId, kind, amount, day]);
    if (r.rows.length > 0) throw new SupplierAccountError("The same amount is already entered for this supplier on this day.", 409, "supplier-looks-same");
  }

  // ---- Plain checks --------------------------------------------------------

  private amount(value: number): void {
    if (!Number.isSafeInteger(value) || value <= 0 || value > MAX_MINOR) throw new SupplierAccountError("Write an amount above 0.", 422, "supplier-amount");
  }

  private documentNumber(value: string): string {
    const number = text(value, 80);
    if (!number) throw new SupplierAccountError("Write the number on the supplier's bill.", 422, "supplier-number");
    return number;
  }

  private reason(value: string): string {
    const reason = text(value, 500);
    if (!reason || reason.length < 3) throw new SupplierAccountError("Write the reason (at least 3 characters).", 422, "supplier-reason");
    return reason;
  }

  private today(): string {
    return new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo" }).format(this.clock.now());
  }

  private day(day: string): string {
    if (!isDay(day) || day > this.today() || day < "2015-01-01") throw new SupplierAccountError("Choose the day it happened; it can't be in the future.", 422, "supplier-date");
    return day;
  }

  private dueDay(due: string, day: string): string {
    if (!isDay(due) || due < day || due > "2100-01-01") throw new SupplierAccountError("The due day can't be before the bill's day.", 422, "supplier-due-date");
    return due;
  }
}

interface SupplierRow {
  id: string;
  name: string;
  payment_terms_days: number;
}

const isDay = (day: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(day) && !Number.isNaN(Date.parse(day)) && new Date(`${day}T00:00:00Z`).toISOString().startsWith(day);

const addDays = (day: string, days: number): string => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};
