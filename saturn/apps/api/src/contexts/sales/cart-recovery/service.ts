import { normalizePhone } from "@saturn/shared";
import type { Pool } from "pg";

import { MessagingError, type OutboundMessage, type SendResult } from "../../integration/connections/messaging";
import { withOrg } from "../../../infrastructure/supabase/with-org";

/**
 * Abandoned-cart recovery: pulls Shopify abandoned checkouts, sends up to
 * `maxSends` WhatsApp reminders (first after `firstDelayMinutes`, the next
 * `followUpHours` later), and marks a cart recovered once the checkout is
 * completed or the same phone places an order. Customers who opted out of
 * marketing (in Shopify or in the SATURN consent ledger) are never messaged.
 *
 * `run` is meant to be called on a schedule (n8n, every ~15 minutes); every
 * step is idempotent, so overlapping or repeated runs don't double-send.
 */

export class CartRecoveryError extends Error {
  readonly statusCode: number;
  constructor(message: string, statusCode = 422) {
    super(message);
    this.name = "CartRecoveryError";
    this.statusCode = statusCode;
  }
}

export interface AbandonedCheckout {
  id: string;
  createdAt: string;
  completedAt: string | null;
  recoveryUrl: string | null;
  customerName: string | null;
  phone: string | null;
  /** True when the customer unsubscribed from marketing in Shopify. */
  optedOut: boolean;
  total: number;
  /** The checkout's currency (the shop's); null when Shopify gave none: the business currency is stored. */
  currency: string | null;
  items: { title: string; quantity: number; sku: string | null }[];
}

export interface CheckoutSource {
  fetchAbandoned(tenantId: string, since: Date): Promise<AbandonedCheckout[]>;
}

export interface Messenger {
  send(tenantId: string, message: OutboundMessage): Promise<SendResult>;
}

export interface RunOptions {
  firstDelayMinutes?: number;
  followUpHours?: number;
  maxSends?: number;
  /** Carts older than this are never messaged for the first time (no backlog blasts). */
  maxAgeHours?: number;
  /** How far back to pull checkouts from Shopify. */
  lookbackHours?: number;
  /** Fetch and update only; send nothing. */
  dryRun?: boolean;
}

export interface RunReport {
  fetched: number;
  recovered: number;
  sent: number;
  skipped: number;
  expired: number;
  failed: number;
  dryRun: boolean;
  errors: string[];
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
  skipReason: string | null;
  lastError: string | null;
  recoveredAt: string | null;
  recoveredOrderId: string | null;
}

const DEFAULTS = {
  firstDelayMinutes: 60,
  followUpHours: 24,
  maxSends: 2,
  maxAgeHours: 72,
  lookbackHours: 7 * 24,
};

const running = new Set<string>();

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

/** WhatsApp takes nothing from this account now; the reminder was given back its turn. */
class AccountProblem extends Error {}

export class CartRecoveryService {
  constructor(
    private readonly deps: {
      pool: Pool;
      source: CheckoutSource;
      messenger: Messenger;
      clock?: { now(): Date };
    },
  ) {}

  private now(): Date {
    return this.deps.clock?.now() ?? new Date();
  }

  async run(tenantId: string, options: RunOptions = {}): Promise<RunReport> {
    const opts = {
      firstDelayMinutes: bounded(options.firstDelayMinutes, DEFAULTS.firstDelayMinutes, 5, 7 * 24 * 60),
      followUpHours: bounded(options.followUpHours, DEFAULTS.followUpHours, 1, 7 * 24),
      maxSends: bounded(options.maxSends, DEFAULTS.maxSends, 1, 3),
      maxAgeHours: bounded(options.maxAgeHours, DEFAULTS.maxAgeHours, 1, 30 * 24),
      lookbackHours: bounded(options.lookbackHours, DEFAULTS.lookbackHours, 1, 30 * 24),
      dryRun: options.dryRun === true,
    };
    if (running.has(tenantId)) {
      throw new CartRecoveryError("A cart recovery run is already in progress.", 409);
    }
    running.add(tenantId);
    const report: RunReport = {
      fetched: 0,
      recovered: 0,
      sent: 0,
      skipped: 0,
      expired: 0,
      failed: 0,
      dryRun: opts.dryRun,
      errors: [],
    };
    try {
      const now = this.now();
      const checkouts = await this.deps.source.fetchAbandoned(
        tenantId,
        new Date(now.getTime() - opts.lookbackHours * 3_600_000),
      );
      report.fetched = checkouts.length;
      for (const checkout of checkouts) {
        if (await this.upsert(tenantId, checkout)) report.recovered += 1;
      }
      report.recovered += await this.matchOrders(tenantId);
      report.skipped += await this.skipIneligible(tenantId, now, opts.maxAgeHours);
      report.expired += await this.expire(tenantId, now, opts);

      const due = await this.due(tenantId, now, opts);
      for (const cart of due) {
        if (opts.dryRun) continue;
        let outcome: Awaited<ReturnType<typeof this.sendOne>>;
        try {
          outcome = await this.sendOne(tenantId, cart);
        } catch (error) {
          if (!(error instanceof AccountProblem)) throw error;
          // The same answer waits for every other cart: they keep their turn for when it is fixed.
          report.failed += 1;
          report.errors.push(error.message);
          break;
        }
        if (outcome === "sent") report.sent += 1;
        else if (outcome !== "raced") {
          report.failed += 1;
          if (report.errors.length < 10) report.errors.push(outcome);
        }
      }
    } finally {
      running.delete(tenantId);
    }
    return report;
  }

  /** Inserts or refreshes one checkout; true when it just became recovered. */
  private async upsert(tenantId: string, c: AbandonedCheckout): Promise<boolean> {
    return withOrg(this.deps.pool, tenantId, async (client) => {
      const before = await client.query<{ status: string }>(
        `select status from cart_recoveries where organization_id = $1 and shopify_checkout_id = $2`,
        [tenantId, c.id],
      );
      const previous = before.rows[0]?.status ?? null;
      const active = previous === null || previous === "pending" || previous === "sent";
      let status = previous ?? "pending";
      let skipReason: string | null = null;
      if (c.completedAt) status = "recovered";
      else if (c.optedOut && active) {
        status = "skipped";
        skipReason = "opted_out";
      }
      await client.query(
        `insert into cart_recoveries
           (organization_id, shopify_checkout_id, customer_name, phone, items,
            total_amount, currency, recovery_url, abandoned_at, status, skip_reason, recovered_at)
         values ($1,$2,$3,$4,$5,$6,
                 coalesce($7, (select default_currency from organizations where id = $1)),
                 $8,$9,$10,$11,$12)
         on conflict (organization_id, shopify_checkout_id) do update set
           customer_name = excluded.customer_name,
           phone         = excluded.phone,
           items         = excluded.items,
           total_amount  = excluded.total_amount,
           currency      = excluded.currency,
           recovery_url  = excluded.recovery_url,
           status        = excluded.status,
           skip_reason   = coalesce(excluded.skip_reason, cart_recoveries.skip_reason),
           recovered_at  = coalesce(cart_recoveries.recovered_at, excluded.recovered_at),
           updated_at    = now()`,
        [
          tenantId,
          c.id,
          c.customerName,
          phoneOrNull(c.phone),
          JSON.stringify(c.items),
          c.total,
          // Shopify's checkout total is in the shop's currency; when it says none, the business's.
          c.currency || null,
          c.recoveryUrl,
          c.createdAt,
          status,
          skipReason,
          c.completedAt,
        ],
      );
      return status === "recovered" && previous !== "recovered";
    });
  }

  /** Carts whose phone placed an SATURN order after abandoning count as recovered. */
  private async matchOrders(tenantId: string): Promise<number> {
    return withOrg(this.deps.pool, tenantId, async (client) => {
      const r = await client.query(
        `update cart_recoveries cr
            set status = 'recovered', recovered_at = now(), updated_at = now(),
                recovered_order_id = m.order_id
           from (
             select distinct on (cr2.id) cr2.id, o.id as order_id
               from cart_recoveries cr2
               join customers c on c.organization_id = cr2.organization_id and c.phone = cr2.phone
               join orders o on o.organization_id = cr2.organization_id and o.customer_id = c.id
                            and o.created_at >= cr2.abandoned_at
              where cr2.organization_id = $1 and cr2.status in ('pending','sent','expired')
                and cr2.phone is not null
              order by cr2.id, o.created_at
           ) m
          where cr.organization_id = $1 and cr.id = m.id`,
        [tenantId],
      );
      return r.rowCount ?? 0;
    });
  }

  /** No phone, an opt-out in the consent ledger, or too old for a first message. */
  private async skipIneligible(tenantId: string, now: Date, maxAgeHours: number): Promise<number> {
    return withOrg(this.deps.pool, tenantId, async (client) => {
      const r = await client.query(
        `update cart_recoveries cr
            set status = 'skipped', updated_at = now(),
                skip_reason = case
                  when cr.phone is null then 'no_phone'
                  when cr.recovery_url is null then 'no_link'
                  when cr.abandoned_at < $2::timestamptz - make_interval(hours => $3) then 'too_old'
                  else 'opted_out' end
          where cr.organization_id = $1 and cr.status = 'pending' and cr.sends = 0
            and (cr.phone is null
                 or cr.recovery_url is null
                 or cr.abandoned_at < $2::timestamptz - make_interval(hours => $3)
                 or exists (
                   select 1 from customers c
                     join lateral (
                       select k.granted from consents k
                        where k.organization_id = c.organization_id and k.customer_id = c.id
                          and k.channel = 'whatsapp' and k.purpose = 'marketing'
                        order by k.granted_at desc limit 1
                     ) last on true
                    where c.organization_id = cr.organization_id
                      -- Also a number that is no longer the main one.
                      and (c.phone = cr.phone or exists (select 1 from customer_phones cp
                            where cp.organization_id = c.organization_id and cp.customer_id = c.id and cp.phone = cr.phone))
                      and last.granted = false))`,
        [tenantId, now.toISOString(), maxAgeHours],
      );
      return r.rowCount ?? 0;
    });
  }

  private async expire(
    tenantId: string,
    now: Date,
    opts: { followUpHours: number; maxSends: number },
  ): Promise<number> {
    return withOrg(this.deps.pool, tenantId, async (client) => {
      const r = await client.query(
        `update cart_recoveries set status = 'expired', updated_at = now()
          where organization_id = $1 and status = 'sent' and sends >= $2
            and last_sent_at <= $3::timestamptz - make_interval(hours => $4)`,
        [tenantId, opts.maxSends, now.toISOString(), opts.followUpHours],
      );
      return r.rowCount ?? 0;
    });
  }

  private async due(
    tenantId: string,
    now: Date,
    opts: { firstDelayMinutes: number; followUpHours: number; maxSends: number },
  ): Promise<{ id: string; sends: number; customer_name: string | null; phone: string; items: AbandonedCheckout["items"]; recovery_url: string }[]> {
    return withOrg(this.deps.pool, tenantId, async (client) => {
      const r = await client.query(
        `select id, sends, customer_name, phone, items, recovery_url
           from cart_recoveries
          where organization_id = $1 and phone is not null and recovery_url is not null
            and ((status = 'pending' and sends = 0
                  and abandoned_at <= $2::timestamptz - make_interval(mins => $3))
              or (status = 'sent' and sends < $5
                  and last_sent_at <= $2::timestamptz - make_interval(hours => $4)))
          order by abandoned_at
          limit 200`,
        [tenantId, now.toISOString(), opts.firstDelayMinutes, opts.followUpHours, opts.maxSends],
      );
      return r.rows;
    });
  }

  /** Claims the send (so parallel runs can't both send), then sends. */
  private async sendOne(
    tenantId: string,
    cart: { id: string; sends: number; customer_name: string | null; phone: string; items: AbandonedCheckout["items"]; recovery_url: string },
  ): Promise<"sent" | "raced" | string> {
    const claimed = await withOrg(this.deps.pool, tenantId, async (client) => {
      const r = await client.query(
        `update cart_recoveries set sends = sends + 1, last_sent_at = now(), status = 'sent', updated_at = now()
          where organization_id = $1 and id = $2 and sends = $3 and status in ('pending','sent')`,
        [tenantId, cart.id, cart.sends],
      );
      return (r.rowCount ?? 0) > 0;
    });
    if (!claimed) return "raced";

    const name = cart.customer_name?.trim() || "";
    const items = itemsText(cart.items);
    const followUp = cart.sends > 0;
    const body =
      `أهلاً${name ? ` ${name}` : ""}، ${followUp ? "لسه" : ""} سلتك مستنياك: ${items}.\n` +
      `كمّل طلبك من هنا: ${cart.recovery_url}`;
    try {
      const result = await this.deps.messenger.send(tenantId, {
        to: cart.phone,
        body,
        templateParams: [name || "عميلنا", items, cart.recovery_url],
        templateConfigKey: "cart_recovery_template",
      });
      await withOrg(this.deps.pool, tenantId, (client) =>
        client.query(
          `update cart_recoveries set last_channel = $3, last_error = null where organization_id = $1 and id = $2`,
          [tenantId, cart.id, result.channel],
        ),
      );
      return "sent";
    } catch (error) {
      const message = (error as Error).message.slice(0, 500);
      const failure = error instanceof MessagingError ? error.failure : "temporary";
      if (failure === "refused" || failure === "uncertain") {
        // Uncertain: it may have arrived, so it counts as sent. Refused: asking again gets the same no.
        await withOrg(this.deps.pool, tenantId, (client) =>
          client.query(
            `update cart_recoveries set last_error = $3,
                    sends = case when $4 then sends - 1 else sends end,
                    -- After an earlier reminder it only ends: an order can still count as won back.
                    status = case when not $4 then status when sends > 1 then 'expired' else 'skipped' end,
                    skip_reason = case when $4 then 'message_refused' else skip_reason end
              where organization_id = $1 and id = $2`,
            [tenantId, cart.id, message, failure === "refused"],
          ),
        );
        return `${cart.id}: ${message}`;
      }
      // Release the claim so the next run retries this reminder.
      await withOrg(this.deps.pool, tenantId, (client) =>
        client.query(
          `update cart_recoveries
              set sends = sends - 1, last_error = $3,
                  status = case when sends - 1 = 0 then 'pending' else 'sent' end,
                  last_sent_at = case when sends - 1 = 0 then null else last_sent_at end
            where organization_id = $1 and id = $2`,
          [tenantId, cart.id, message],
        ),
      );
      if (failure === "account") throw new AccountProblem(`${cart.id}: ${message}`);
      return `${cart.id}: ${message}`;
    }
  }

  async list(
    tenantId: string,
    filter: { status?: string; limit?: number } = {},
  ): Promise<CartRecoveryRow[]> {
    const limit = Math.min(Math.max(filter.limit ?? 50, 1), 200);
    return withOrg(this.deps.pool, tenantId, async (client) => {
      const params: unknown[] = [tenantId];
      let where = "organization_id = $1";
      if (filter.status) {
        params.push(filter.status);
        where += ` and status = $${params.length}`;
      }
      const r = await client.query(
        `select * from cart_recoveries where ${where} order by abandoned_at desc limit ${limit}`,
        params,
      );
      return r.rows.map((row) => ({
        id: row.id,
        shopifyCheckoutId: row.shopify_checkout_id,
        customerName: row.customer_name,
        phone: row.phone,
        items: row.items,
        total: Number(row.total_amount),
        currency: row.currency,
        recoveryUrl: row.recovery_url,
        abandonedAt: new Date(row.abandoned_at).toISOString(),
        status: row.status,
        sends: row.sends,
        lastSentAt: row.last_sent_at ? new Date(row.last_sent_at).toISOString() : null,
        skipReason: row.skip_reason,
        lastError: row.last_error,
        recoveredAt: row.recovered_at ? new Date(row.recovered_at).toISOString() : null,
        recoveredOrderId: row.recovered_order_id,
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
