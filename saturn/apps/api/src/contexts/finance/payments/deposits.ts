import type { PoolClient } from "pg";

import { defaultDueAt } from "../../sales/orders/exception-sla";
import { courierDelivered, parcelMayExist } from "../../sales/orders/custody-sql";
import { codOutstanding } from "./collection-sql";
import { splitDue, type AskPerson, type ShopifyMoney, type SplitDue } from "./split-due";

/**
 * Deposits: what the customer paid in the shop comes off what the courier
 * collects. Every function works in the caller's transaction, with the order's
 * row locked first, as `BostaService.claimCreate` does: a deposit and a parcel
 * can't pass each other. Run them in the service context.
 */

/** `tenant_settings` key; value `{ enabled: boolean }`. Off unless switched on. */
export const DEPOSITS_KEY = "payments.shopify_deposits";

/** Questions about money for a person, on the order. SATURN changes nothing for them. */
export type MoneyQuestion = "PAID_AFTER_PARCEL" | "PAID_MORE_THAN_TOTAL" | "PARCEL_CASH_DIFFERS";

export interface AppliedMoney {
  /** The payment row changed. */
  changed: boolean;
  opened: MoneyQuestion | null;
}

interface OrderMoneyRow {
  status: string;
  currency: string;
  total: number;
  /** Older orders are history: no new questions about them. */
  recent: boolean;
}

interface ImportRow extends ShopifyMoney {
  /** What had been received at the last good reading, even when newer figures could not be saved since. */
  lastReceivedMinor: number | null;
}

interface PaymentRow {
  id: string;
  method: string;
  status: string;
  currency: string;
  amount: number;
  prepaid: number;
  collected: number;
}

const FINISHED = ["delivered", "closed", "returned_to_sender", "cancelled"];
/** Marked as sent, whether or not SATURN knows the parcel. A label alone is not: its parcel may have been cancelled. */
const SENT = ["shipped", "out_for_delivery"];
/** Shopify's words for "nothing paid". */
const NOTHING_PAID = ["pending", "expired"];

const n = (v: string | number | null): number | null => (v === null ? null : Number(v));

export async function depositsOn(client: PoolClient, tenantId: string): Promise<boolean> {
  const { rows } = await client.query<{ on: boolean }>(
    "select value ->> 'enabled' = 'true' as on from tenant_settings where organization_id = $1 and key = $2", [tenantId, DEPOSITS_KEY]);
  return rows[0]?.on === true;
}

async function lockOrder(client: PoolClient, tenantId: string, orderId: string): Promise<OrderMoneyRow | null> {
  const { rows } = await client.query<Omit<OrderMoneyRow, "total"> & { total: string | number }>(
    `select status, currency, total_minor as total, created_at > now() - interval '60 days' as recent
       from orders where organization_id = $1 and id = $2 for update`, [tenantId, orderId]);
  return rows[0] ? { ...rows[0], total: Number(rows[0].total) } : null;
}

async function importOf(client: PoolClient, tenantId: string, orderId: string): Promise<ImportRow | null> {
  const r = (await client.query<{
    received: string | null; refunded: string | null; capturable: string | null; outstanding: string | null;
    currency: string | null; financial: string | null; read: boolean;
  }>(
    `select received_minor as received, money_refunded_minor as refunded, capturable_minor as capturable, outstanding_minor as outstanding,
            money_currency as currency, financial_status as financial, money_read_at is not null as read
       from shopify_order_imports where organization_id = $1 and order_id = $2
      order by received_at desc limit 1`, [tenantId, orderId])).rows[0];
  if (!r) return null;
  // Figures from before the last reading are not known figures: only the word is current.
  const now = <T>(v: T): T | null => (r.read ? v : null);
  return {
    receivedMinor: now(n(r.received)), refundedMinor: now(n(r.refunded)), capturableMinor: now(n(r.capturable)), outstandingMinor: now(n(r.outstanding)),
    moneyCurrency: now(r.currency), financialStatus: r.financial, lastReceivedMinor: n(r.received),
  };
}

async function paymentsOf(client: PoolClient, tenantId: string, orderId: string): Promise<PaymentRow[]> {
  return (await client.query<PaymentRow>(
    `select id, method, status, currency, amount_minor as amount, prepaid_minor as prepaid, collected_minor as collected
       from payments where organization_id = $1 and order_id = $2 order by id`, [tenantId, orderId])).rows;
}

/**
 * Takes Shopify's money figures of one order: always saved, and used for the
 * amount to collect when deposits are on and no parcel may exist. Everything
 * is worked out again from the figures, never added up, so a repeat changes
 * nothing. `payments.collected_minor` is the courier's word and never touched.
 *
 * Money that arrives once a parcel may exist changes no amount, because the
 * courier was already told one: a person is asked. That also happens with
 * deposits off, and only when the paid amount rose since the last reading.
 *
 * Call it after the order's total was refreshed and before anything else
 * writes `financial_status`: the old status says that nothing was paid before.
 */
export async function applyShopifyMoney(client: PoolClient, tenantId: string, orderId: string, figures: ShopifyMoney): Promise<AppliedMoney> {
  const order = await lockOrder(client, tenantId, orderId);
  const before = order && (await importOf(client, tenantId, orderId));
  if (!order || !before) return { changed: false, opened: null };
  await client.query(
    `update shopify_order_imports
        set received_minor = $3, money_refunded_minor = $4, capturable_minor = $5, outstanding_minor = $6, money_currency = $7,
            financial_status = coalesce($8, financial_status), money_read_at = now()
      where organization_id = $1 and order_id = $2`,
    [tenantId, orderId, figures.receivedMinor, figures.refundedMinor, figures.capturableMinor, figures.outstandingMinor,
      figures.moneyCurrency, figures.financialStatus]);
  if (FINISHED.includes(order.status)) return { changed: false, opened: null };
  const paidBefore = before.lastReceivedMinor ?? (NOTHING_PAID.includes(before.financialStatus ?? "") ? 0 : null);
  const rose = paidBefore !== null && figures.receivedMinor !== null && figures.receivedMinor > paidBefore;
  return settle(client, tenantId, orderId, order, rose);
}

/** The same from the figures already saved: for orders that were waiting when deposits were switched on. */
export async function applySavedMoney(client: PoolClient, tenantId: string, orderId: string): Promise<AppliedMoney> {
  const order = await lockOrder(client, tenantId, orderId);
  return order ? settle(client, tenantId, orderId, order, false) : { changed: false, opened: null };
}

async function settle(client: PoolClient, tenantId: string, orderId: string, order: OrderMoneyRow, rose: boolean): Promise<AppliedMoney> {
  const nothing: AppliedMoney = { changed: false, opened: null };
  const saved = await importOf(client, tenantId, orderId);
  const payments = await paymentsOf(client, tenantId, orderId);
  // Several payments: which one the money belongs to is not known.
  const payment = payments.length === 1 ? payments[0]! : null;
  if (!saved || !payment || FINISHED.includes(order.status)) return nothing;
  const split = splitDue({ totalMinor: order.total, currency: order.currency, ...saved });

  const facts = (await client.query<{ parcel: boolean; delivered: boolean }>(
    `select ${parcelMayExist("o")} as parcel, ${courierDelivered("o")} as delivered from orders o where o.organization_id = $1 and o.id = $2`,
    [tenantId, orderId])).rows[0]!;
  if (facts.parcel || SENT.includes(order.status)) {
    const asked = payment.method === "cod" ? Math.max(payment.amount - Math.max(payment.collected, 0), 0) : 0;
    // After delivery, "paid" is staff noting the courier's cash in Shopify.
    if (!rose || facts.delivered || !order.recent || asked === 0 || saved.receivedMinor === null) return nothing;
    const opened = await ask(client, tenantId, orderId, "PAID_AFTER_PARCEL", String(saved.receivedMinor), {
      totalMinor: order.total, receivedMinor: saved.receivedMinor, askedMinor: asked, currency: order.currency,
    });
    return { changed: false, opened: opened ? "PAID_AFTER_PARCEL" : null };
  }

  if (!(await depositsOn(client, tenantId))) return nothing;
  const changed = await write(client, tenantId, orderId, order, payment, split);
  if (split.kind !== "person") await withdraw(client, tenantId, orderId, "PAID_AFTER_PARCEL");
  if (split.kind === "prepaid" && split.surplusMinor > 0) {
    const opened = order.recent && (await ask(client, tenantId, orderId, "PAID_MORE_THAN_TOTAL", `${saved.receivedMinor}:${order.total}`, {
      totalMinor: order.total, receivedMinor: saved.receivedMinor, surplusMinor: split.surplusMinor, currency: order.currency,
    }));
    return { changed, opened: opened ? "PAID_MORE_THAN_TOTAL" : null };
  }
  const givenBack = saved.receivedMinor !== null && saved.refundedMinor !== null && saved.receivedMinor - saved.refundedMinor <= order.total;
  if (split.kind !== "person" || givenBack) await withdraw(client, tenantId, orderId, "PAID_MORE_THAN_TOTAL");
  return { changed, opened: null };
}

/** Puts the split on the order's payment. Returns whether anything changed. */
async function write(client: PoolClient, tenantId: string, orderId: string, order: OrderMoneyRow, payment: PaymentRow, split: SplitDue): Promise<boolean> {
  // A result (collected, failed, returned) or money the courier reported is a fact.
  if (split.kind === "person" || !["pending", "pending_collection"].includes(payment.status)
      || payment.collected !== 0 || payment.currency !== order.currency) return false;
  const next = split.kind === "cod"
    ? { method: "cod", amount: split.dueMinor, prepaid: split.prepaidMinor }
    : { method: "prepaid", amount: order.total, prepaid: 0 };
  // A free order has nothing to pay either way: its method stays.
  if (split.kind === "prepaid" && order.total === 0) return false;
  if (next.method === payment.method && next.amount === payment.amount && next.prepaid === payment.prepaid) return false;
  await client.query(
    "update payments set method = $3, amount_minor = $4, prepaid_minor = $5, updated_at = now() where organization_id = $1 and id = $2",
    [tenantId, payment.id, next.method, next.amount, next.prepaid]);
  const view = (p: { method: string; amount: number; prepaid: number }) => ({ method: p.method, amountMinor: p.amount, prepaidMinor: p.prepaid });
  await client.query(
    `insert into audit_log (organization_id, actor_type, actor_id, action, object_type, object_id, before, after)
     values ($1, 'system', null, 'payment.deposit_applied', 'order', $2, $3::jsonb, $4::jsonb)`,
    [tenantId, orderId, JSON.stringify(view(payment)), JSON.stringify({ ...view(next), source: "shopify" })]);
  return true;
}

/** Asks a person once: an open question is brought up to date, one they answered comes back only when the figures changed. */
async function ask(client: PoolClient, tenantId: string, orderId: string, code: MoneyQuestion, evidence: string, facts: Record<string, unknown>): Promise<boolean> {
  const metadata = JSON.stringify({ ...facts, evidence });
  const open = await client.query(
    "update exceptions set metadata = $4::jsonb where organization_id = $1 and order_id = $2 and reason_code = $3 and status = 'open'",
    [tenantId, orderId, code, metadata]);
  if (open.rowCount) return false;
  const made = await client.query(
    `insert into exceptions (organization_id, order_id, reason_code, status, metadata, due_at)
     select $1, $2, $3, 'open', $4::jsonb, $5
      where not exists (select 1 from exceptions x where x.organization_id = $1 and x.order_id = $2 and x.reason_code = $3
                           and x.metadata ->> 'evidence' = $6 and coalesce(x.resolution, '') not like 'auto:%')
     on conflict do nothing`,
    [tenantId, orderId, code, metadata, defaultDueAt(new Date()), evidence]);
  return (made.rowCount ?? 0) > 0;
}

async function withdraw(client: PoolClient, tenantId: string, orderId: string, code: MoneyQuestion): Promise<void> {
  await client.query(
    `update exceptions set status = 'resolved', resolution = 'auto: the amount to collect is right now', resolved_at = now()
      where organization_id = $1 and order_id = $2 and reason_code = $3 and status = 'open'`, [tenantId, orderId, code]);
}

const WHY: Record<AskPerson, string> = {
  unknown: "SATURN doesn't know how much was paid",
  currency: "the payment is in another currency",
  authorized: "money is reserved on a card and not taken yet",
  refunded: "money was given back",
  voided: "the payment was cancelled",
  disagree: "Shopify's rest and this order's total don't match yet",
};
const BY_HAND = "Make this parcel in Bosta with the right amount, then link its number.";
const READ_AGAIN = "Sync the orders and try again, or make this parcel in Bosta with the right amount and link its number.";

export type CashToAsk = { kind: "ask"; codMinor: number } | { kind: "refused"; why: string };

/**
 * The cash a new parcel must collect, read under the caller's lock on the
 * order, or why no parcel may be sent. With deposits off, an order Shopify
 * shows as (part) paid is refused while cash is open, as before deposits existed.
 */
export async function cashToAsk(client: PoolClient, tenantId: string, orderId: string): Promise<CashToAsk> {
  const order = (await client.query<{ total: string; currency: string; open: string }>(
    `select o.total_minor as total, o.currency,
            coalesce((select sum(${codOutstanding("p")}) from payments p
                       where p.organization_id = o.organization_id and p.order_id = o.id
                         and p.method = 'cod' and p.status <> 'collected'), 0) as open
       from orders o where o.organization_id = $1 and o.id = $2`, [tenantId, orderId])).rows[0]!;
  const open = Number(order.open);
  const total = Number(order.total);
  const saved = await importOf(client, tenantId, orderId);
  if (!saved) return { kind: "ask", codMinor: open };
  const payments = await paymentsOf(client, tenantId, orderId);
  const status = saved.financialStatus ?? "pending";
  const received = saved.receivedMinor;

  if (open === 0) {
    const nothingAsked = payments.length > 0 && payments.every((p) => p.method !== "cod" || p.amount === 0);
    const sameCurrency = (saved.moneyCurrency ?? order.currency) === order.currency;
    // Free now, also when Shopify has not heard of it yet.
    if (total === 0) return { kind: "ask", codMinor: 0 };
    if (status === "refunded") return { kind: "refused", why: `All the money for this order was given back in Shopify. Cancel it, or make its parcel in Bosta with the right amount and link its number.` };
    // Known once, and newer figures could not be saved: they may say that money is due again.
    if (nothingAsked && received === null && saved.lastReceivedMinor !== null) {
      return { kind: "refused", why: `The courier would collect nothing, but the payment figures of this order may be old. ${READ_AGAIN}` };
    }
    // Money given back counts only when Shopify wants some again: a refund out of goodwill leaves nothing to pay.
    const owed = sameCurrency && saved.refundedMinor !== 0 && saved.outstandingMinor !== null && saved.outstandingMinor > 0;
    const givenBack = sameCurrency && saved.outstandingMinor === null && received !== null && (saved.refundedMinor ?? 0) > 0 && received - saved.refundedMinor! < total;
    const short = owed || givenBack || (received !== null ? received < total && sameCurrency : status === "partially_paid");
    if (!nothingAsked || !short) return { kind: "ask", codMinor: 0 };
    if (received !== null && received >= total) {
      return { kind: "refused", why: `The courier would collect nothing, but money was given back in Shopify and ${owed ? `${(saved.outstandingMinor! / 100).toFixed(2)} ${order.currency} is due again` : "the rest is less than the order costs"}. ${BY_HAND}` };
    }
    const paid = received === null ? "only a part was paid" : `${(received / 100).toFixed(2)} of ${(total / 100).toFixed(2)} ${order.currency} was paid`;
    return { kind: "refused", why: `The courier would collect nothing, but ${paid} in Shopify. ${READ_AGAIN}` };
  }

  const deposit = payments.some((p) => p.prepaid > 0);
  // "Not paid" beside money received can't be right: never the full amount.
  if (NOTHING_PAID.includes(status) && !deposit && (saved.lastReceivedMinor ?? 0) === 0) return { kind: "ask", codMinor: open };
  const on = await depositsOn(client, tenantId);
  if (!on) {
    return { kind: "refused", why: `Shopify shows this order's payment as "${status}", but Bosta would be asked to collect ${deposit ? "an amount that may be old" : "the full amount"}. ${BY_HAND}` };
  }
  const split = splitDue({ totalMinor: total, currency: order.currency, ...saved });
  const row = payments.length === 1 ? payments[0]! : null;
  if (split.kind === "cod" && row?.method === "cod" && row.amount === split.dueMinor && row.prepaid === split.prepaidMinor) {
    return { kind: "ask", codMinor: open };
  }
  const why = split.kind === "person" ? WHY[split.why] : "the amount to collect here was not brought up to date yet";
  return { kind: "refused", why: `Shopify shows this order's payment as "${status}", and ${why}. ${split.kind === "person" && !["unknown", "disagree"].includes(split.why) ? BY_HAND : READ_AGAIN}` };
}

/**
 * A parcel that was made outside SATURN is now this order's: when it asks for
 * other cash than is due, a person is told. Blocks nothing, changes no money.
 */
export async function checkParcelCash(client: PoolClient, tenantId: string, orderId: string, parcel: { trackingNumber: string; codMinor: number }): Promise<boolean> {
  const order = await lockOrder(client, tenantId, orderId);
  if (!order || FINISHED.includes(order.status)) return false;
  const saved = await importOf(client, tenantId, orderId);
  const split = saved ? splitDue({ totalMinor: order.total, currency: order.currency, ...saved }) : null;
  let dueMinor: number;
  if (split?.kind === "cod") dueMinor = split.dueMinor;
  else if (split?.kind === "prepaid") dueMinor = 0;
  // Paid, but how much is not known: nothing to compare with.
  else if (saved && (!NOTHING_PAID.includes(saved.financialStatus ?? "pending") || (saved.receivedMinor ?? 0) > 0)) return false;
  else dueMinor = (await paymentsOf(client, tenantId, orderId)).reduce((sum, p) => sum + (p.method === "cod" ? Math.max(p.amount - Math.max(p.collected, 0), 0) : 0), 0);
  if (dueMinor === parcel.codMinor) return false;
  return ask(client, tenantId, orderId, "PARCEL_CASH_DIFFERS", `${parcel.trackingNumber}:${parcel.codMinor}:${dueMinor}`, {
    trackingNumber: parcel.trackingNumber, askedMinor: parcel.codMinor, dueMinor, totalMinor: order.total, currency: order.currency,
  });
}
