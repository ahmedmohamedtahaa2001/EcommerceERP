import { withinCallingHours } from "@saturn/domain";
import { normalizePhone } from "@saturn/shared";
import type { Pool, PoolClient } from "pg";

import { MessagingError, retryAfterMinutes, type OutboundMessage, type SendResult } from "../../integration/connections/messaging";
import { runAsServer } from "../../../infrastructure/supabase/request-context";
import { withOrg } from "../../../infrastructure/supabase/with-org";

/**
 * Abandoned carts: Shopify's open checkouts are read, and a customer who left
 * one may be reminded by WhatsApp, once or a few times.
 *
 * Off until the owner switches it on, and it can only be switched on after
 * the owner said who may be written to. A cart by itself is no permission.
 *
 * Before every reminder, also the second and third, everything is looked at
 * again: Shopify still has the checkout open, no order came from this number,
 * no refusal of offers, not too many offers lately, and it is not night.
 * A reminder with no clear answer from the provider stops the cart until a
 * person says whether it arrived. It is never repeated by itself.
 */

export class CartRecoveryError extends Error {
  constructor(message: string, readonly statusCode = 422, readonly code: string = "cart-recovery") {
    super(message);
    this.name = "CartRecoveryError";
  }
}

export interface AbandonedCheckout {
  id: string;
  createdAt: string;
  completedAt: string | null;
  recoveryUrl: string | null;
  customerName: string | null;
  phone: string | null;
  /** The customer agreed to marketing in Shopify. */
  optedIn?: boolean;
  /** True when the customer unsubscribed from marketing in Shopify. */
  optedOut: boolean;
  total: number;
  /** The checkout's currency (the shop's); null when Shopify gave none: the business currency is stored. */
  currency: string | null;
  items: { title: string; quantity: number; sku: string | null }[];
}

export interface CheckoutSource {
  /** Newest first. */
  fetchAbandoned(tenantId: string, since: Date): Promise<AbandonedCheckout[]>;
}

export interface Messenger {
  send(tenantId: string, message: OutboundMessage): Promise<SendResult>;
}

/** Who may be reminded. There is no default: it is the owner's decision. */
export type CartAudience = "opted_in" | "not_opted_out";
export interface CartSettings {
  enabled: boolean;
  audience: CartAudience | null;
  firstDelayMinutes: number;
  followUpHours: number;
  maxSends: number;
  /** Carts older than this are not reminded for the first time. */
  maxAgeHours: number;
  /** Set when it is switched on: carts left before are not touched. */
  since: string | null;
}
export const CARTS_KEY = "carts.recovery";
const DEFAULTS: CartSettings = { enabled: false, audience: null, firstDelayMinutes: 60, followUpHours: 24, maxSends: 2, maxAgeHours: 72, since: null };
const RANGES = { firstDelayMinutes: [15, 7 * 24 * 60], followUpHours: [4, 7 * 24], maxSends: [1, 3], maxAgeHours: [1, 14 * 24] } as const;

export function resolveCartSettings(stored: unknown): CartSettings {
  const s = (stored ?? {}) as Partial<CartSettings>;
  const whole = (k: keyof typeof RANGES) => (Number.isInteger(s[k]) && s[k]! >= RANGES[k][0] && s[k]! <= RANGES[k][1] ? s[k]! : DEFAULTS[k]);
  const audience = s.audience === "opted_in" || s.audience === "not_opted_out" ? s.audience : null;
  return {
    enabled: s.enabled === true && audience !== null && typeof s.since === "string", audience,
    firstDelayMinutes: whole("firstDelayMinutes"), followUpHours: whole("followUpHours"), maxSends: whole("maxSends"), maxAgeHours: whole("maxAgeHours"),
    since: typeof s.since === "string" ? s.since : null,
  };
}

export interface CartFacts {
  status: string;
  sends: number;
  tries: number;
  abandonedAt: Date;
  lastSentAt: Date | null;
  nextTryAt: Date | null;
  phone: string | null;
  link: string | null;
  /** The latest word, wherever it was given: true yes, false no, null nothing. */
  consent: boolean | null;
  ordered: boolean;
  /** An order of theirs waits in the store and could not enter SATURN yet. */
  held?: boolean;
  /** The same number left a later cart. */
  newer: boolean;
  /** Meta reported that the last reminder never arrived. */
  undelivered: boolean;
}
export type CartVerdict = "send" | "wait" | "opted_out" | "no_consent" | "no_phone" | "no_link" | "too_old" | "before_start" | "newer_cart" | "undelivered" | "finished";

/** What is to be done with an open cart now. Pure. */
export function cartVerdict(f: CartFacts, s: CartSettings, now: Date): CartVerdict {
  if (f.status !== "pending" && f.status !== "sent") return "finished";
  if (f.ordered) return "finished";
  // Counted as won back once the order enters; never reminded before that.
  if (f.held) return "wait";
  if (!f.phone) return "no_phone";
  if (!f.link) return "no_link";
  if (f.consent === false) return "opted_out";
  if (s.audience === "opted_in" && f.consent !== true) return "no_consent";
  if (f.newer) return "newer_cart";
  const age = now.getTime() - f.abandonedAt.getTime();
  if (f.sends === 0) {
    if (s.since && f.abandonedAt < new Date(s.since)) return "before_start";
    if (age > s.maxAgeHours * HOUR) return "too_old";
    if (age < s.firstDelayMinutes * 60_000) return "wait";
  } else {
    if (f.undelivered) return "undelivered";
    const quiet = now.getTime() - (f.lastSentAt?.getTime() ?? 0);
    if (quiet < s.followUpHours * HOUR) return "wait";
    if (f.sends >= s.maxSends) return "finished";
    // It stood still for days: nobody wants to hear of the cart now.
    if (quiet > (s.followUpHours + STANDSTILL_HOURS) * HOUR) return "too_old";
  }
  return f.nextTryAt && f.nextTryAt > now ? "wait" : "send";
}

export interface RunReport {
  fetched: number;
  recovered: number;
  sent: number;
  skipped: number;
  expired: number;
  failed: number;
  /** Not sent for now: it is night, or this customer had enough offers lately. */
  held: number;
  dryRun: boolean;
  /** Shopify had more open checkouts than are read at once: only the newest were looked at. */
  truncated: boolean;
  errors: string[];
  /** For a dry run: what would be sent now, as it would be written. */
  would: { id: string; name: string | null; phone: string; nth: number; text: string }[];
}

export interface CartRecoveryRow {
  id: string;
  shopifyCheckoutId: string;
  customerName: string | null;
  phone: string | null;
  items: { title: string; quantity: number; sku: string | null }[];
  total: number;
  currency: string;
  recoveryUrl: string | null;
  abandonedAt: string;
  status: string;
  sends: number;
  lastSentAt: string | null;
  nextTryAt: string | null;
  skipReason: string | null;
  lastError: string | null;
  recoveredAt: string | null;
  recoveredOrderId: string | null;
  /** Every reminder, and what the provider reported about it. */
  reminders: { nth: number; status: string; at: string; delivery: string | null; error: string | null }[];
}

const HOUR = 3_600_000;
const STANDSTILL_HOURS = 48;
const MOST = 2000;
/** A reminder that was being sent for so long belongs to a server that is gone. */
const CUT_OFF = "10 minutes";
const TEMPLATE = "cart_recovery_template";

function bounded(value: unknown, fallback: number, min: number, max: number): number {
  const n = Number(value);
  if (value === undefined || value === null || !Number.isFinite(n)) return fallback;
  if (n < min || n > max) throw new CartRecoveryError(`Value ${n} must be between ${min} and ${max}.`);
  return n;
}

function phoneOrNull(raw: string | null): string | null {
  if (!raw) return null;
  try {
    return normalizePhone(raw);
  } catch {
    return null;
  }
}

export function itemsText(items: AbandonedCheckout["items"]): string {
  const text = items.map((i) => (i.quantity > 1 ? `${i.quantity} × ${i.title}` : i.title)).join("، ");
  return text.length > 200 ? `${text.slice(0, 197)}...` : text;
}

interface Cart {
  id: string;
  sends: number;
  tries: number;
  customer_name: string | null;
  phone: string;
  items: AbandonedCheckout["items"];
  recovery_url: string;
}
const reminder = (cart: Pick<Cart, "customer_name" | "items" | "recovery_url" | "sends">): string => {
  const name = cart.customer_name?.trim() ?? "";
  return `أهلاً${name ? ` ${name}` : ""}، ${cart.sends > 0 ? "لسه " : ""}سلتك مستنياك: ${itemsText(cart.items)}.\nكمّل طلبك من هنا: ${cart.recovery_url}`;
};

/** So many reminders in a row without a clear answer end this pass. */
const UNCLEAR_IN_A_ROW = 3;
/** The provider takes nothing from this account now; every cart keeps its turn. */
class AccountProblem extends Error {}

/** Everything `cartVerdict` asks for, read in one go. */
const FACTS = `
  select cr.id, cr.status, cr.sends, cr.tries, cr.abandoned_at, cr.last_sent_at, cr.next_try_at, cr.phone, cr.recovery_url, cr.customer_name, cr.items, cr.shopify_checkout_id,
         -- Their own latest word to us, then what Shopify says.
         case when marketing_refused(cr.organization_id, cr.phone) or cr.shopify_consent = false then false
              when cr.shopify_consent or exists (
                select 1 from consents k where k.organization_id = cr.organization_id and k.channel = 'whatsapp' and k.purpose = 'marketing' and k.granted
                   and k.customer_id in (select c.id from customers c where c.organization_id = cr.organization_id and c.phone = cr.phone
                                         union select cp.customer_id from customer_phones cp where cp.organization_id = cr.organization_id and cp.phone = cr.phone)) then true end as consent,
         exists (select 1 from orders o where o.organization_id = cr.organization_id and o.created_at >= cr.abandoned_at
                    and o.customer_id in (select c.id from customers c where c.organization_id = cr.organization_id and c.phone = cr.phone
                                          union select cp.customer_id from customer_phones cp where cp.organization_id = cr.organization_id and cp.phone = cr.phone)) as ordered,
         exists (select 1 from cart_recoveries n where n.organization_id = cr.organization_id and n.phone = cr.phone and n.id <> cr.id
                    and (n.abandoned_at, n.id) > (cr.abandoned_at, cr.id) and n.recovery_url is not null) as newer,
         exists (select 1 from (select s.organization_id, s.provider_message_id from cart_recovery_sends s where s.cart_id = cr.id order by s.created_at desc limit 1) l
                   join message_deliveries d on d.organization_id = l.organization_id and d.provider_message_id = l.provider_message_id and d.status = 'failed') as undelivered
    from cart_recoveries cr`;
/** The end of a number, the same however it was typed. */
const numberEnd = (phone: string) => phone.replace(/[^0-9]/g, "").slice(-10);
/** Numbers on store orders that are held outside SATURN, and when the latest came. */
async function heldNumbers(c: PoolClient, tenantId: string, since: Date): Promise<Map<string, number>> {
  const { rows } = await c.query<{ at: Date; phones: (string | null)[] }>(
    `select received_at as at, array[payload ->> 'phone', payload #>> '{customer,phone}', payload #>> '{customer,default_address,phone}', payload #>> '{shipping_address,phone}', payload #>> '{billing_address,phone}'] as phones
       from shopify_order_imports where organization_id = $1 and order_id is null and received_at >= $2 order by received_at`, [tenantId, since]);
  return new Map(rows.flatMap((r) => r.phones.flatMap((p) => (p && numberEnd(p).length === 10 ? [[numberEnd(p), r.at.getTime()] as const] : []))));
}
const facts = (r: Record<string, unknown>, held: Map<string, number>): CartFacts => ({
  held: r.phone !== null && (held.get(numberEnd(r.phone as string)) ?? 0) >= (r.abandoned_at as Date).getTime(),
  status: r.status as string, sends: r.sends as number, tries: r.tries as number, abandonedAt: r.abandoned_at as Date, lastSentAt: r.last_sent_at as Date | null,
  nextTryAt: r.next_try_at as Date | null, phone: r.phone as string | null, link: r.recovery_url as string | null, consent: r.consent as boolean | null,
  ordered: r.ordered as boolean, newer: r.newer as boolean, undelivered: r.undelivered as boolean,
});

export class CartRecoveryService {
  constructor(
    private readonly deps: {
      pool: Pool;
      source: CheckoutSource;
      messenger: Messenger;
      settings: {
        get<T>(tenantId: string, key: string, fallback: T): Promise<T>;
        set<T>(tenantId: string, key: string, value: T): Promise<T>;
      };
      /** What is still missing before a reminder could reach anybody. */
      missing?: (tenantId: string) => Promise<("whatsapp" | "template")[]>;
      clock?: { now(): Date };
    },
  ) {}

  private now(): Date {
    return this.deps.clock?.now() ?? new Date();
  }

  /** Several of these tables are written by the server only; the routes check the right. */
  private db = <T>(tenantId: string, work: (c: PoolClient) => Promise<T>): Promise<T> => runAsServer(() => withOrg(this.deps.pool, tenantId, work));

  async getSettings(tenantId: string): Promise<CartSettings> {
    return resolveCartSettings(await this.deps.settings.get<unknown>(tenantId, CARTS_KEY, {}));
  }

  missing = (tenantId: string): Promise<("whatsapp" | "template")[]> => this.deps.missing?.(tenantId) ?? Promise.resolve([]);

  /** Switching on needs a decision about who may be written to, and a way to reach them. */
  async saveSettings(tenantId: string, input: unknown): Promise<{ before: CartSettings; settings: CartSettings }> {
    const raw = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
    const before = await this.getSettings(tenantId);
    for (const k of Object.keys(RANGES) as (keyof typeof RANGES)[]) {
      const v = raw[k];
      if (v !== undefined && !(Number.isInteger(v) && (v as number) >= RANGES[k][0] && (v as number) <= RANGES[k][1])) {
        throw new CartRecoveryError(`${k} must be a whole number from ${RANGES[k][0]} to ${RANGES[k][1]}.`, 422, "cart-settings");
      }
    }
    if (raw.audience !== undefined && raw.audience !== null && raw.audience !== "opted_in" && raw.audience !== "not_opted_out") {
      throw new CartRecoveryError("Choose who may be reminded.", 422, "cart-audience");
    }
    const enabled = raw.enabled === undefined ? before.enabled : raw.enabled === true;
    const next = resolveCartSettings({ ...before, ...raw, enabled: false, since: before.since });
    if (enabled) {
      if (next.audience === null) throw new CartRecoveryError("Choose who may be reminded before switching this on.", 422, "cart-audience");
      if (!before.enabled) {
        const missing = await this.missing(tenantId);
        if (missing.includes("whatsapp")) throw new CartRecoveryError("Connect WhatsApp first.", 409, "cart-no-whatsapp");
        if (missing.includes("template")) throw new CartRecoveryError("Enter the name of the approved WhatsApp template first.", 409, "cart-no-template");
      }
    }
    const settings = { ...next, enabled, since: enabled ? (before.enabled ? before.since : this.now().toISOString()) : next.since };
    await this.deps.settings.set(tenantId, CARTS_KEY, settings);
    return { before, settings };
  }

  /** Every business that switched it on. */
  async runAll(onError: (tenantId: string, error: unknown) => void, stopping: () => boolean = () => false): Promise<{ businesses: number; sent: number; recovered: number }> {
    const orgs = await runAsServer(async () => (await this.deps.pool.query<{ id: string }>(
      "select organization_id as id from tenant_settings where key = $1 and value ->> 'enabled' = 'true' order by updated_at", [CARTS_KEY])).rows);
    const total = { businesses: 0, sent: 0, recovered: 0 };
    for (const { id } of orgs) {
      try {
        if (stopping()) break;
        if (!(await this.getSettings(id)).enabled) continue;
        const r = await this.run(id, { stopping });
        total.businesses++;
        total.sent += r.sent;
        total.recovered += r.recovered;
        if (r.errors.length > 0) onError(id, new Error(r.errors[0]));
      } catch (error) {
        onError(id, error);
      }
    }
    return total;
  }

  /** `dryRun` reads and shows what would be sent; it works while this is switched off, and ends no cart. */
  async run(tenantId: string, options: { dryRun?: boolean; stopping?: () => boolean } = {}): Promise<RunReport> {
    const settings = await this.getSettings(tenantId);
    const dryRun = options.dryRun === true;
    if (!dryRun && !settings.enabled) throw new CartRecoveryError("Reminders for abandoned carts are switched off.", 409, "cart-recovery-off");
    const report: RunReport = { fetched: 0, recovered: 0, sent: 0, skipped: 0, expired: 0, failed: 0, held: 0, dryRun, truncated: false, errors: [], would: [] };
    const now = this.now();
    const hours = settings.maxAgeHours + (settings.followUpHours + STANDSTILL_HOURS) * settings.maxSends;
    const checkouts = await this.deps.source.fetchAbandoned(tenantId, new Date(now.getTime() - hours * HOUR));
    report.fetched = checkouts.length;
    report.truncated = checkouts.length >= MOST;
    for (const checkout of checkouts) if (await this.upsert(tenantId, checkout)) report.recovered += 1;
    report.recovered += await this.matchOrders(tenantId);
    await this.db(tenantId, (c) => this.closeCutOff(c, tenantId));

    // Only what Shopify has just shown as still open: of any other cart nobody knows whether it was paid.
    const open = checkouts.filter((c) => !c.completedAt).map((c) => c.id);
    const rows = await this.db(tenantId, async (c) => (await c.query(
      `${FACTS} where cr.organization_id = $1 and cr.status in ('pending', 'sent') and cr.shopify_checkout_id = any($2) order by cr.abandoned_at desc limit ${MOST}`, [tenantId, open])).rows);
    const held = await this.db(tenantId, (c) => heldNumbers(c, tenantId, new Date(now.getTime() - hours * HOUR)));
    let unclear = 0;
    for (const row of rows) {
      const verdict = cartVerdict(facts(row, held), settings, now);
      if (verdict === "wait") continue;
      if (verdict !== "send") {
        if (!dryRun) report[await this.end(tenantId, row.id, row.sends, verdict)] += 1;
        continue;
      }
      if (dryRun) { if (report.would.length < 50) report.would.push({ id: row.id, name: row.customer_name, phone: row.phone, nth: row.sends + 1, text: reminder(row as Cart) }); continue; }
      // A long pass can run into the evening, and the owner can switch this off while it runs.
      if (!withinCallingHours(this.now())) { report.held += 1; continue; }
      if (options.stopping?.() || !(await this.getSettings(tenantId)).enabled) break;
      let outcome: "sent" | "raced" | "held" | { error: string; unclear: boolean };
      try {
        outcome = await this.sendOne(tenantId, row.id, settings);
      } catch (error) {
        if (!(error instanceof AccountProblem)) throw error;
        // The same answer waits for every other cart: they keep their turn for when it is fixed.
        report.failed += 1;
        report.errors.push(error.message);
        break;
      }
      if (outcome === "sent") unclear = 0;
      if (outcome === "sent" || outcome === "held") report[outcome] += 1;
      else if (outcome !== "raced") {
        report.failed += 1;
        if (report.errors.length < 10) report.errors.push(outcome.error);
        // The provider is not answering: each one more would be one more for a person to settle.
        unclear = outcome.unclear ? unclear + 1 : 0;
        if (unclear >= UNCLEAR_IN_A_ROW) break;
      }
    }
    // Carts Shopify no longer shows are over: too old to say anything about.
    if (!dryRun && !report.truncated) {
      report.expired += await this.db(tenantId, async (c) => (await c.query(
        `update cart_recoveries set status = 'expired', updated_at = now()
          where organization_id = $1 and status in ('pending', 'sent') and abandoned_at < $2::timestamptz - make_interval(hours => $3)`, [tenantId, now.toISOString(), hours])).rowCount ?? 0);
    }
    return report;
  }

  /** Ends a cart that gets no (further) reminder. One that was never reminded is "skipped"; the other can still count as won back. */
  private async end(tenantId: string, id: string, sends: number, reason: string): Promise<"skipped" | "expired"> {
    const status = sends === 0 ? "skipped" : "expired";
    await this.db(tenantId, (c) => c.query(
      "update cart_recoveries set status = $3, skip_reason = $4, updated_at = now() where organization_id = $1 and id = $2 and status in ('pending', 'sent')",
      [tenantId, id, status, reason === "finished" ? null : reason]));
    return status;
  }

  /** Whoever was sending it is gone. Nobody knows whether it went out. */
  private async closeCutOff(c: PoolClient, tenantId: string): Promise<void> {
    await c.query(
      `with cut as (update cart_recovery_sends set status = 'uncertain', error_code = 'cut_off' where organization_id = $1 and status = 'sending' and created_at < now() - interval '${CUT_OFF}' returning cart_id)
       update cart_recoveries set status = 'uncertain', last_error = 'cut_off', updated_at = now() where id in (select cart_id from cut) and status = 'sent'`, [tenantId]);
  }

  /** Inserts or refreshes one checkout; true when it just became recovered. */
  private async upsert(tenantId: string, c: AbandonedCheckout): Promise<boolean> {
    return this.db(tenantId, async (client) => {
      const before = (await client.query<{ status: string }>(
        "select status from cart_recoveries where organization_id = $1 and shopify_checkout_id = $2 for update", [tenantId, c.id])).rows[0]?.status ?? null;
      await client.query(
        `insert into cart_recoveries
           (organization_id, shopify_checkout_id, customer_name, phone, items, total_amount, currency, recovery_url, abandoned_at, status, recovered_at, shopify_consent)
         -- Shopify's checkout total is in the shop's currency; when it says none, the business's.
         values ($1, $2, $3, $4, $5, $6, coalesce($7, (select default_currency from organizations where id = $1)), $8, $9,
                 case when $10::timestamptz is null then 'pending' else 'recovered' end, $10, $11)
         on conflict (organization_id, shopify_checkout_id) do update set
           customer_name = excluded.customer_name, phone = excluded.phone, items = excluded.items, total_amount = excluded.total_amount,
           currency = excluded.currency, recovery_url = excluded.recovery_url, shopify_consent = excluded.shopify_consent,
           -- Only Shopify's word that it was paid changes a status here, never what another server just did.
           status = case when excluded.status = 'recovered' then 'recovered' else cart_recoveries.status end,
           recovered_at = coalesce(cart_recoveries.recovered_at, excluded.recovered_at), updated_at = now()`,
        [tenantId, c.id, c.customerName, phoneOrNull(c.phone), JSON.stringify(c.items), c.total, c.currency || null, c.recoveryUrl, c.createdAt, c.completedAt,
          c.optedOut ? false : c.optedIn ? true : null]);
      return c.completedAt !== null && before !== "recovered";
    });
  }

  /** Carts whose number placed an order after leaving count as recovered. Any of the customer's numbers. */
  private async matchOrders(tenantId: string): Promise<number> {
    return this.db(tenantId, async (client) => (await client.query(
      `update cart_recoveries cr
          set status = 'recovered', recovered_at = now(), updated_at = now(), recovered_order_id = m.order_id
         from (
           select distinct on (cr2.id) cr2.id, o.id as order_id
             from cart_recoveries cr2
             join lateral (select c.id from customers c where c.organization_id = cr2.organization_id and c.phone = cr2.phone
                           union select cp.customer_id from customer_phones cp where cp.organization_id = cr2.organization_id and cp.phone = cr2.phone) who on true
             join orders o on o.organization_id = cr2.organization_id and o.customer_id = who.id and o.created_at >= cr2.abandoned_at
                          -- An order weeks later is not this cart won back.
                          and o.created_at < cr2.abandoned_at + interval '14 days'
            where cr2.organization_id = $1 and cr2.status in ('pending', 'sent', 'expired', 'uncertain') and cr2.phone is not null
            order by cr2.id, o.created_at
         ) m
        where cr.organization_id = $1 and cr.id = m.id`, [tenantId])).rowCount ?? 0);
  }

  /** Looks once more, takes the turn, sends, and writes down what became of it. */
  private async sendOne(tenantId: string, id: string, settings: CartSettings): Promise<"sent" | "raced" | "held" | { error: string; unclear: boolean }> {
    const taken = await this.db(tenantId, async (c) => {
      await c.query("select 1 from cart_recoveries where organization_id = $1 and id = $2 for update", [tenantId, id]);
      const row = (await c.query(`${FACTS} where cr.organization_id = $1 and cr.id = $2`, [tenantId, id])).rows[0];
      if (!row || cartVerdict(facts(row, await heldNumbers(c, tenantId, row.abandoned_at)), settings, this.now()) !== "send") return null;
      await c.query("update cart_recoveries set sends = sends + 1, last_sent_at = $3, status = 'sent', next_try_at = null, updated_at = now() where organization_id = $1 and id = $2", [tenantId, id, this.now()]);
      const send = (await c.query<{ id: string }>("insert into cart_recovery_sends (organization_id, cart_id, nth) values ($1, $2, $3) returning id", [tenantId, id, row.sends + 1])).rows[0]!.id;
      return { cart: row as Cart, send, before: row.last_sent_at as Date | null };
    });
    if (!taken) return "raced";
    const { cart, send, before } = taken;

    /** It clearly did not go out: the turn goes back, as if nothing was tried. */
    const giveBack = (message: string, code: string | null, wait: number | null, counts: boolean) => this.db(tenantId, async (c) => {
      await c.query("update cart_recovery_sends set status = 'failed', error_code = $2, detail = $3 where id = $1", [send, code, message]);
      await c.query(
        `update cart_recoveries set sends = $3, status = case when $3 = 0 then 'pending' else 'sent' end, last_sent_at = $4, last_error = $5,
                tries = tries + $6::int, next_try_at = case when $7::int is null then null else $8::timestamptz + make_interval(mins => $7::int) end, updated_at = now()
          where organization_id = $1 and id = $2 and status = 'sent'`, [tenantId, id, cart.sends, before, message, counts ? 1 : 0, wait, this.now()]);
    });

    let result: SendResult;
    try {
      result = await this.deps.messenger.send(tenantId, {
        to: cart.phone, body: reminder(cart), purpose: "marketing", only: "whatsapp",
        templateParams: [cart.customer_name?.trim() || "عميلنا", itemsText(cart.items), cart.recovery_url], templateConfigKey: TEMPLATE,
      });
    } catch (error) {
      const message = (error as Error).message.slice(0, 500);
      // Not a word from the provider's side of it: a fault of ours, and nobody knows how far it came.
      const failure = error instanceof MessagingError ? error.failure : "uncertain";
      const code = error instanceof MessagingError ? error.providerCode : null;
      if (failure === "uncertain") {
        await this.db(tenantId, async (c) => {
          await c.query("update cart_recovery_sends set status = 'uncertain', error_code = $2, detail = $3 where id = $1", [send, code ?? "no_answer", message]);
          await c.query("update cart_recoveries set status = 'uncertain', last_error = $3, updated_at = now() where organization_id = $1 and id = $2 and status = 'sent'", [tenantId, id, message]);
        });
        return { error: message, unclear: true };
      }
      if (code === "marketing_limit") { await giveBack(message, code, 6 * 60, false); return "held"; }
      if (failure === "account") { await giveBack(message, code, null, false); throw new AccountProblem(message); }
      const wait = failure === "temporary" ? retryAfterMinutes(cart.tries + 1) : null;
      await giveBack(message, code, wait, true);
      // Refused, or tried often enough: asking again gets the same no.
      if (wait === null) await this.end(tenantId, id, cart.sends, code === "opted_out" ? "opted_out" : failure === "refused" ? "message_refused" : "gave_up");
      return { error: message, unclear: false };
    }
    if (result.channel === "simulated") {
      await giveBack("WhatsApp is not connected.", "not_connected", null, false);
      throw new AccountProblem("WhatsApp is not connected.");
    }
    await this.db(tenantId, async (c) => {
      await c.query("update cart_recovery_sends set status = 'accepted', channel = $2, provider_message_id = $3 where id = $1", [send, result.channel, result.providerMessageId]);
      await c.query("update cart_recoveries set last_channel = $3, last_error = null, tries = 0, updated_at = now() where organization_id = $1 and id = $2", [tenantId, id, result.channel]);
    });
    return "sent";
  }

  /** A person found out whether the reminder with no clear answer arrived. Sends nothing. */
  async settle(tenantId: string, id: string, outcome: unknown, userId: string | null): Promise<{ status: string }> {
    if (outcome !== "arrived" && outcome !== "closed") throw new CartRecoveryError("Say whether it arrived.", 422, "cart-settle");
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new CartRecoveryError("Cart not found.", 404, "cart-missing");
    return this.db(tenantId, async (c) => {
      const cart = (await c.query<{ status: string }>("select status from cart_recoveries where organization_id = $1 and id = $2 for update", [tenantId, id])).rows[0];
      if (!cart) throw new CartRecoveryError("Cart not found.", 404, "cart-missing");
      if (cart.status !== "uncertain") throw new CartRecoveryError("There is nothing open to settle for this cart.", 409, "cart-state");
      await c.query("update cart_recovery_sends set status = $3, settled_by = $4, settled_at = now() where organization_id = $1 and cart_id = $2 and status = 'uncertain'", [tenantId, id, outcome, userId]);
      // It arrived: the next reminder keeps its time. Otherwise the cart is left alone.
      const status = outcome === "arrived" ? "sent" : "expired";
      await c.query("update cart_recoveries set status = $3, last_error = null, skip_reason = case when $3 = 'expired' then 'closed_by_person' end, updated_at = now() where organization_id = $1 and id = $2", [tenantId, id, status]);
      return { status };
    });
  }

  async list(tenantId: string, filter: { status?: string; limit?: number } = {}): Promise<CartRecoveryRow[]> {
    const limit = Math.min(Math.max(filter.limit ?? 50, 1), 200);
    return this.db(tenantId, async (client) => {
      const r = await client.query(
        `select cr.*, (select coalesce(json_agg(json_build_object('nth', s.nth, 'status', s.status, 'at', s.created_at, 'delivery', d.status, 'error', coalesce(s.error_code, d.error_code)) order by s.created_at), '[]')
                         from cart_recovery_sends s left join message_deliveries d on d.organization_id = s.organization_id and d.provider_message_id = s.provider_message_id
                        where s.cart_id = cr.id) as reminders
           from cart_recoveries cr where cr.organization_id = $1 and ($2::text is null or cr.status = $2) order by cr.abandoned_at desc limit ${limit}`,
        [tenantId, filter.status ?? null]);
      const at = (d: Date | null) => (d ? new Date(d).toISOString() : null);
      return r.rows.map((row) => ({
        id: row.id, shopifyCheckoutId: row.shopify_checkout_id, customerName: row.customer_name, phone: row.phone, items: row.items,
        total: Number(row.total_amount), currency: row.currency, recoveryUrl: row.recovery_url, abandonedAt: at(row.abandoned_at)!, status: row.status, sends: row.sends,
        lastSentAt: at(row.last_sent_at), nextTryAt: at(row.next_try_at), skipReason: row.skip_reason, lastError: row.last_error,
        recoveredAt: at(row.recovered_at), recoveredOrderId: row.recovered_order_id, reminders: row.reminders,
      }));
    });
  }

  /** Funnel for the last `days` days: carts, messaged, recovered and recovered value. */
  async stats(
    tenantId: string,
    days = 30,
  ): Promise<{
    days: number;
    carts: number;
    messaged: number;
    recovered: number;
    recoveredAfterMessage: number;
    recoveredValue: number;
    currency: string | null;
  }> {
    const d = bounded(days, 30, 1, 365);
    return withOrg(this.deps.pool, tenantId, async (client) => {
      const r = await client.query(
        `select count(*)::int as carts,
                count(*) filter (where sends > 0)::int as messaged,
                count(*) filter (where status = 'recovered')::int as recovered,
                count(*) filter (where status = 'recovered' and sends > 0)::int as recovered_after_message,
                coalesce(sum(total_amount) filter (where status = 'recovered' and sends > 0), 0)::float8 as recovered_value,
                min(currency) as currency
           from cart_recoveries
          where organization_id = $1 and abandoned_at >= now() - make_interval(days => $2)`,
        [tenantId, d],
      );
      const row = r.rows[0];
      return {
        days: d,
        carts: row.carts,
        messaged: row.messaged,
        recovered: row.recovered,
        recoveredAfterMessage: row.recovered_after_message,
        recoveredValue: Number(row.recovered_value),
        currency: row.currency,
      };
    });
  }
}
