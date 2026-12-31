import type { Pool } from "pg";

import type { OrderStockReleaser } from "../../../sales/orders/lifecycle-service";
import type { OrderStore } from "../../../sales/orders/types";
import { withCourier } from "../../../sales/orders/custody-sql";
import { orderHandedOver } from "../../../finance/payments/collection-sql";
import { defaultDueAt } from "../../../sales/orders/exception-sla";
import { runAsServer } from "../../../../infrastructure/supabase/request-context";
import { withOrg } from "../../../../infrastructure/supabase/with-org";
import { ShopifyAdminAuthError } from "./admin-auth";
import type { AdminTokenManager } from "./admin-token";

const API_VERSION = "2026-01";

/** Where an order stands on Shopify's side. */
export type ShopifySideStatus = "open" | "fulfilled" | "delivered" | "returned" | "cancelled";

/**
 * Fulfillment states a carrier app (Bosta's) sets when the parcel did not
 * reach the customer: shown in the Shopify admin as "Failed delivery".
 */
const FAILED_DELIVERY = ["FAILURE", "NOT_DELIVERED"];

/** SATURN states before the parcel leaves (Shopify may still cancel them). */
const CANCELLABLE = ["pending", "validated", "on_hold", "confirmed", "allocated"];
/** SATURN states before shipping (a Shopify fulfillment moves them to shipped). */
const PRE_SHIP = [...CANCELLABLE, "label_created"];
const DONE = ["delivered", "closed", "returned_to_sender", "cancelled"];

/** Shopify order fields the sync reads. */
export interface ShopifyOrderState {
  cancelledAt: string | null;
  displayFulfillmentStatus: string | null;
  fulfillments: Array<{
    displayStatus: string | null;
    trackingInfo: Array<{ number: string | null; company: string | null }>;
    /** When the parcel was fulfilled in Shopify (ISO 8601). */
    createdAt?: string | null;
    /** When Shopify (or the carrier app) marked it delivered. */
    deliveredAt?: string | null;
    /** Last change, e.g. a failed delivery reported by the carrier app. */
    updatedAt?: string | null;
  }>;
  totalRefundedSet?: { shopMoney: { amount: string } } | null;
  /** Total before returns and refunds, after order edits. */
  totalPriceSet?: { shopMoney: { amount: string } } | null;
}

function earliest(values: Array<string | null | undefined>): string | null {
  const times = values.filter((v): v is string => Boolean(v) && !Number.isNaN(Date.parse(v!)));
  if (times.length === 0) return null;
  return times.reduce((a, b) => (Date.parse(a) <= Date.parse(b) ? a : b));
}

/**
 * When the state SATURN takes from Shopify actually happened there, so the
 * order timeline shows the real day (cancelled, fulfilled, delivered,
 * failed), not the moment the sync noticed it. Null when Shopify gave no time.
 */
export function shopifyStatusTime(o: ShopifyOrderState, side: ShopifySideStatus): Date | null {
  let at: string | null = null;
  if (side === "cancelled") at = o.cancelledAt;
  else if (side === "delivered") {
    const done = o.fulfillments.filter((f) => f.displayStatus === "DELIVERED");
    at = earliest(done.map((f) => f.deliveredAt ?? f.updatedAt ?? f.createdAt));
  } else if (side === "returned") {
    const failed = o.fulfillments.filter((f) => f.displayStatus !== null && FAILED_DELIVERY.includes(f.displayStatus));
    at = earliest(failed.map((f) => f.updatedAt ?? f.createdAt));
  } else if (side === "fulfilled") {
    at = earliest(o.fulfillments.map((f) => f.createdAt));
  }
  return at && !Number.isNaN(Date.parse(at)) ? new Date(at) : null;
}

/** Shopify's order state, reduced to the four states SATURN tracks. */
export function shopifySideStatus(o: ShopifyOrderState): ShopifySideStatus {
  if (o.cancelledAt) return "cancelled";
  if (o.fulfillments.some((f) => f.displayStatus === "DELIVERED")) return "delivered";
  if (o.fulfillments.some((f) => f.displayStatus !== null && FAILED_DELIVERY.includes(f.displayStatus))) {
    return "returned";
  }
  if (o.displayFulfillmentStatus === "FULFILLED") return "fulfilled";
  return "open";
}

/**
 * What a change seen in Shopify does to the SATURN order. Orders only move
 * forward; a Shopify cancellation after the parcel left SATURN can't be
 * applied automatically and is flagged for a person instead.
 */
export function pullDecision(
  saturnStatus: string,
  shopify: ShopifySideStatus,
  /** A linked shipment says the courier has the parcel now. */
  courierHasIt = false,
): { to: string | null; flag: string | null } {
  if (shopify === "cancelled") {
    if (saturnStatus === "cancelled") return { to: null, flag: null };
    if (CANCELLABLE.includes(saturnStatus)) return { to: "cancelled", flag: null };
    return { to: null, flag: "SHOPIFY_CANCELLED_AFTER_DISPATCH" };
  }
  if (shopify === "delivered") {
    if (DONE.includes(saturnStatus)) return { to: null, flag: null };
    return { to: "delivered", flag: null };
  }
  if (shopify === "returned") {
    // "Failed delivery" is one failed attempt: while the courier still has the
    // parcel it may try again, and its own update decides the result.
    if (DONE.includes(saturnStatus) || courierHasIt) return { to: null, flag: null };
    return { to: "returned_to_sender", flag: null };
  }
  if (shopify === "fulfilled" && PRE_SHIP.includes(saturnStatus)) {
    return { to: "shipped", flag: null };
  }
  return { to: null, flag: null };
}

/**
 * What Shopify should show for a SATURN order status (null: nothing to send).
 * A closed order was either delivered or refused; a refused one must never be
 * marked delivered in the store.
 */
export function pushTarget(saturnStatus: string, handedOver = true): Exclude<ShopifySideStatus, "open"> | null {
  if (saturnStatus === "cancelled") return "cancelled";
  if (saturnStatus === "closed" && !handedOver) return "fulfilled";
  if (saturnStatus === "delivered" || saturnStatus === "closed") return "delivered";
  if (["shipped", "out_for_delivery", "returned_to_sender"].includes(saturnStatus)) return "fulfilled";
  return null;
}

/** Note on timeline events SATURN took from Shopify. */
const SYNC_NOTE = "Synced from Shopify";
/** The SATURN status each Shopify state is taken as. */
const TAKEN_AS: Record<ShopifySideStatus, string | null> = {
  open: null,
  fulfilled: "shipped",
  delivered: "delivered",
  returned: "returned_to_sender",
  cancelled: "cancelled",
};

const RANK: Record<ShopifySideStatus, number> = { open: 0, fulfilled: 1, delivered: 2, returned: 2, cancelled: 3 };

interface PushRow {
  id: string;
  order_id: string;
  shopify_order_id: string;
  shopify_status: ShopifySideStatus | null;
  pushed_status: string | null;
  saturn_status: string;
  handed_over: boolean;
  tracking_number: string | null;
  carrier: string | null;
}

export interface OrderPushReport {
  pushed: number;
  failed: number;
  errors: string[];
}

export interface ShopifyOrderFacts {
  cancelled: boolean;
  fulfilled: boolean;
  /** Money the customer paid, or promised with a card, and did not get back. */
  paid: boolean;
  /** Shopify says there is no money of the customer's any more. */
  settled: boolean;
}

/** What Shopify's words mean for a cancellation. A word it does not know is no answer: it throws, and nothing is cancelled. */
export function orderFacts(order: { cancelledAt: string | null; displayFulfillmentStatus: string; displayFinancialStatus: string | null; fulfillments: { status: string }[] }): ShopifyOrderFacts {
  const money = order.displayFinancialStatus ?? "";
  const paid = ["PAID", "PARTIALLY_PAID", "PARTIALLY_REFUNDED", "AUTHORIZED"].includes(money);
  const settled = ["REFUNDED", "VOIDED", "EXPIRED"].includes(money);
  if (!paid && !settled && money !== "PENDING") throw new Error(`Shopify's payment status "${money}" is not known.`);
  return {
    cancelled: order.cancelledAt !== null,
    // Started, partly or fully sent: anything but untouched, waiting or planned.
    fulfilled: !["UNFULFILLED", "ON_HOLD", "SCHEDULED"].includes(order.displayFulfillmentStatus) || order.fulfillments.some((f) => f.status !== "CANCELLED"),
    paid, settled,
  };
}

/**
 * Keeps order status in step with Shopify in both directions:
 *
 * - pull: a Shopify order that was cancelled, fulfilled or delivered moves
 *   its SATURN order forward (reserved stock is released — the stock itself
 *   is reconciled by the stock sync), or raises an exception when it can't;
 * - push: a SATURN order that was cancelled, shipped or delivered is
 *   cancelled / fulfilled (with tracking) / marked delivered in Shopify.
 *
 * Each import row remembers what Shopify last said and what SATURN last sent,
 * so nothing is sent back to where it came from.
 */
export class ShopifyOrderSync {
  constructor(
    private readonly pool: Pool,
    private readonly tokens: AdminTokenManager,
    private readonly orders: Pick<OrderStore, "updateStatus">,
    private readonly stock: OrderStockReleaser,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  /** Records Shopify's side of one imported order and applies it to SATURN. */
  async applyPull(tenantId: string, shopifyOrderId: string, state: ShopifyOrderState): Promise<string | null> {
    const shopify = shopifySideStatus(state);
    const tracking = state.fulfillments.flatMap((f) => f.trackingInfo).find((t) => t.number) ?? null;
    // The full amount refunded so far: set, never added, so a repeat changes
    // nothing. Null (Shopify did not say) keeps the amount already known.
    const refunded = state.totalRefundedSet ? Math.round(Number(state.totalRefundedSet.shopMoney.amount) * 100) : null;
    const row = await withOrg(this.pool, tenantId, async (client) => {
      const r = await client.query<{ order_id: string | null; status: string | null; courier_has_it: boolean | null }>(
        `update shopify_order_imports i
            set shopify_status = $3, refunded_minor = coalesce($4::bigint, i.refunded_minor), pulled_at = now(),
                -- Profit compares it with the current total to see which refunds that total already lost.
                payload = case when $7::text is null then i.payload
                               else i.payload || jsonb_build_object('total_price', $7::text) end,
                tracking_number = coalesce($5, i.tracking_number),
                tracking_company = coalesce($6, i.tracking_company)
          where i.organization_id = $1 and i.shopify_order_id = $2
          returning i.order_id,
                    (select o.status from orders o where o.organization_id = $1 and o.id = i.order_id) as status,
                    (select ${withCourier("o")} from orders o
                      where o.organization_id = $1 and o.id = i.order_id) as courier_has_it`,
        [
          tenantId, shopifyOrderId, shopify, Number.isFinite(refunded) ? refunded : null,
          tracking?.number ?? null, tracking?.company ?? null, state.totalPriceSet?.shopMoney.amount ?? null,
        ],
      );
      return r.rows[0] ?? null;
    });
    if (!row?.order_id || !row.status) return null;

    const decision = pullDecision(row.status, shopify, row.courier_has_it ?? false);
    const at = shopifyStatusTime(state, shopify);
    if (decision.to) {
      const moved = await this.orders.updateStatus(tenantId, row.order_id, decision.to, null, `${SYNC_NOTE} (${shopify})`, {
        source: "shopify",
        at,
        expectedFrom: row.status,
      });
      // The order moved since it was read (the courier or a person was
      // faster): that newer state stays; the next pull looks again.
      if (!moved) return null;
      // Shopify cancelled or shipped it: any stock SATURN held for it is free
      // again (Shopify's own stock change arrives with the stock sync).
      if (["cancelled", "shipped", "delivered", "returned_to_sender"].includes(decision.to)) {
        await this.stock.releaseForOrder(tenantId, row.order_id, null);
      }
      return decision.to;
    }
    if (at && row.status === TAKEN_AS[shopify]) {
      // Taken from Shopify earlier, stamped with the sync time: put the real one.
      await withOrg(this.pool, tenantId, (client) =>
        client.query(
          `update order_events e
              set created_at = least(now(), greatest($4::timestamptz, o.created_at))
             from orders o
            where e.organization_id = $1 and e.order_id = $2 and o.organization_id = $1 and o.id = $2
              and e.to_status = $3 and e.note like $5
              and e.created_at is distinct from least(now(), greatest($4::timestamptz, o.created_at))`,
          [tenantId, row.order_id, row.status, at.toISOString(), `${SYNC_NOTE}%`],
        ),
      );
    }
    if (decision.flag) {
      await withOrg(this.pool, tenantId, (client) =>
        client.query(
          // `due_at` is required: without it the insert failed and took the
          // whole orders step down on every run.
          `insert into exceptions (organization_id, order_id, reason_code, status, metadata, due_at)
           select $1, $2, $3, 'open', $4::jsonb, $5
            where not exists (select 1 from exceptions
                               where organization_id = $1 and order_id = $2 and reason_code = $3 and status = 'open')`,
          [tenantId, row.order_id, decision.flag, JSON.stringify({ shopifyStatus: shopify, saturnStatus: row.status }), defaultDueAt(new Date())],
        ),
      );
    }
    return null;
  }

  /** Sends SATURN's cancellations, shipments and deliveries to Shopify. */
  async push(tenantId: string, shop: string, onlyOrderIds?: string[]): Promise<OrderPushReport> {
    const report: OrderPushReport = { pushed: 0, failed: 0, errors: [] };
    const rows = await withOrg(this.pool, tenantId, async (client) => {
      const r = await client.query<PushRow>(
        `select i.id, i.order_id, i.shopify_order_id, i.shopify_status, i.pushed_status,
                o.status as saturn_status, ${orderHandedOver("o")} as handed_over,
                coalesce(s.tracking_number, i.tracking_number) as tracking_number,
                s.carrier
           from shopify_order_imports i
           join orders o on o.organization_id = i.organization_id and o.id = i.order_id
           left join lateral (
             select tracking_number, carrier from shipments
              where organization_id = i.organization_id and order_id = i.order_id
              order by status = 'cancelled', created_at desc limit 1
           ) s on true
          where i.organization_id = $1 and i.status = 'imported'
            and o.status in ('cancelled', 'shipped', 'out_for_delivery', 'returned_to_sender', 'delivered', 'closed')
            and ($2::uuid[] is null or i.order_id = any($2::uuid[]))`,
        [tenantId, onlyOrderIds ?? null],
      );
      return r.rows;
    });

    const token = rows.length > 0 ? await this.tokens.getAccessToken(tenantId) : "";
    for (const row of rows) {
      const target = pushTarget(row.saturn_status, row.handed_over);
      if (!target) continue;
      const shopifyNow = row.shopify_status ?? "open";
      if (shopifyNow === target || row.pushed_status === target) continue;
      if (RANK[shopifyNow] > RANK[target] || shopifyNow === "cancelled") continue;
      const gid = `gid://shopify/Order/${row.shopify_order_id}`;
      try {
        if (target === "cancelled") {
          if (shopifyNow !== "open") throw new Error("Shopify has already fulfilled this order; cancel it there by hand.");
          // What was read last may be hours old: it may have been shipped or paid there since.
          const really = await this.now(tenantId, row.order_id);
          if (!really) throw new Error("The order can't be read in Shopify, so it was not cancelled there.");
          if (really.cancelled) continue;
          if (really.fulfilled) throw new Error("Shopify has already fulfilled this order; cancel it there by hand.");
          if (really.paid) throw new Error("This order is paid in Shopify; cancel it there by hand, with the refund.");
          await this.cancel(shop, token, gid);
        } else {
          let fulfillmentId: string | null = null;
          if (shopifyNow === "open") {
            fulfillmentId = await this.fulfill(tenantId, shop, token, gid, row.tracking_number, row.carrier);
          }
          if (target === "delivered") {
            fulfillmentId ??= await this.latestFulfillmentId(shop, token, gid);
            if (fulfillmentId) await this.markDelivered(shop, token, fulfillmentId);
          }
        }
        await withOrg(this.pool, tenantId, (client) =>
          client.query(
            `update shopify_order_imports
                set pushed_status = $3, pushed_at = now(), push_error = null,
                    -- Shopify cancels in its own time: only its own word, at the next read, makes it cancelled.
                    shopify_status = case when $3 = 'cancelled' then shopify_status else $3 end
              where organization_id = $1 and id = $2`,
            [tenantId, row.id, target],
          ),
        );
        report.pushed += 1;
      } catch (error) {
        const message = error instanceof Error ? error.message : "Unexpected error.";
        report.failed += 1;
        if (report.errors.length < 5) report.errors.push(message);
        await withOrg(this.pool, tenantId, (client) =>
          client.query(`update shopify_order_imports set push_error = $3 where organization_id = $1 and id = $2`, [
            tenantId,
            row.id,
            message.slice(0, 500),
          ]),
        );
      }
    }
    return report;
  }

  /**
   * Recent orders cancelled here that Shopify still has open: a customer's or
   * a rule's cancellation is not a person's edit, so it is never sent by
   * itself. One problem per order; it closes when Shopify says cancelled too.
   */
  async checkCancelled(tenantId: string): Promise<{ opened: number; closed: number }> {
    return runAsServer(() => withOrg(this.pool, tenantId, async (c) => {
      const closed = await c.query(
        `update exceptions x set status = 'resolved', resolved_at = now(), resolution = 'auto: cancelled in Shopify too'
          where x.organization_id = $1 and x.status = 'open' and x.reason_code = 'SHOPIFY_STILL_OPEN'
            and (exists (select 1 from shopify_order_imports i where i.organization_id = $1 and i.order_id = x.order_id and i.shopify_status = 'cancelled')
              or exists (select 1 from orders o where o.organization_id = $1 and o.id = x.order_id and o.status <> 'cancelled'))`, [tenantId]);
      const opened = await c.query(
        `insert into exceptions (organization_id, order_id, reason_code, status, metadata, due_at)
         select $1, o.id, 'SHOPIFY_STILL_OPEN', 'open', jsonb_build_object('shopifyStatus', coalesce(i.shopify_status, 'open'), 'error', i.push_error), $2
           from orders o join shopify_order_imports i on i.organization_id = o.organization_id and i.order_id = o.id and i.status = 'imported'
           cross join lateral (select max(e.created_at) as at from order_events e where e.order_id = o.id and e.to_status = 'cancelled') e
          where o.organization_id = $1 and o.status = 'cancelled' and coalesce(i.shopify_status, 'open') <> 'cancelled'
            and e.at > now() - interval '7 days' and e.at < now() - interval '15 minutes'
            -- On its way there: sent, or waiting to be.
            and not (i.pushed_status is not distinct from 'cancelled' and i.pushed_at > now() - interval '2 hours')
            and not exists (select 1 from shopify_pending_writes w where w.organization_id = $1 and w.kind = 'order' and w.entity_id = o.id and w.done_at is null and w.status = 'pending')
            -- A person who closed it has decided.
            and not exists (select 1 from exceptions x where x.organization_id = $1 and x.order_id = o.id and x.reason_code = 'SHOPIFY_STILL_OPEN' and x.created_at > e.at)
         on conflict do nothing`, [tenantId, defaultDueAt(new Date())]);
      return { opened: opened.rowCount ?? 0, closed: closed.rowCount ?? 0 };
    }));
  }

  /** The order in Shopify right now, before a cancellation. Null when it isn't from the linked store. Throws when Shopify doesn't answer. */
  async now(tenantId: string, orderId: string): Promise<ShopifyOrderFacts | null> {
    const row = await withOrg(this.pool, tenantId, async (c) => (await c.query<{ shop: string | null; id: string }>(
      `select s.shop_domain as shop, i.shopify_order_id as id from shopify_order_imports i
         left join shopify_connections s on s.organization_id = i.organization_id and s.active
        where i.organization_id = $1 and i.order_id = $2 limit 1`, [tenantId, orderId])).rows[0]);
    if (!row) return null;
    if (!row.shop) throw new Error("The store is not connected, so its order can't be checked.");
    const { order } = await this.graphql<{ order: { cancelledAt: string | null; displayFulfillmentStatus: string; displayFinancialStatus: string | null; fulfillments: { status: string }[] } | null }>(
      row.shop, await this.tokens.getAccessToken(tenantId),
      `query orderNow($id: ID!) { order(id: $id) { cancelledAt displayFulfillmentStatus displayFinancialStatus fulfillments(first: 10) { status } } }`,
      { id: `gid://shopify/Order/${row.id}` });
    if (!order) throw new Error("Shopify does not find this order.");
    return orderFacts(order);
  }

  private async cancel(shop: string, token: string, orderGid: string): Promise<void> {
    const data = await this.graphql<{ orderCancel: { orderCancelUserErrors: Array<{ message: string }> } }>(
      shop,
      token,
      `mutation cancel($id: ID!) {
         orderCancel(orderId: $id, reason: OTHER, refund: false, restock: true, notifyCustomer: false) {
           orderCancelUserErrors { message }
         }
       }`,
      { id: orderGid },
    );
    const err = data.orderCancel.orderCancelUserErrors[0];
    if (err) throw new Error(`Shopify: ${err.message}`);
  }

  /**
   * Fulfils every open fulfillment order of the order, with tracking. Shopify
   * then lowers its on-hand stock; the agreed stock baseline is lowered by the
   * same amount so the stock sync doesn't count that parcel twice.
   */
  private async fulfill(
    tenantId: string,
    shop: string,
    token: string,
    orderGid: string,
    trackingNumber: string | null,
    carrier: string | null,
  ): Promise<string | null> {
    const data = await this.graphql<{
      order: {
        fulfillmentOrders: {
          nodes: Array<{
            id: string;
            status: string;
            assignedLocation: { location: { id: string } | null } | null;
            lineItems: { nodes: Array<{ remainingQuantity: number; variant: { id: string } | null }> };
          }>;
        };
      } | null;
    }>(
      shop,
      token,
      `query fos($id: ID!) {
         order(id: $id) {
           fulfillmentOrders(first: 10) {
             nodes {
               id status
               assignedLocation { location { id } }
               lineItems(first: 100) { nodes { remainingQuantity variant { id } } }
             }
           }
         }
       }`,
      { id: orderGid },
    );
    const open = (data.order?.fulfillmentOrders.nodes ?? []).filter((fo) => ["OPEN", "IN_PROGRESS"].includes(fo.status));
    if (open.length === 0) return null;
    const result = await this.graphql<{
      fulfillmentCreate: { fulfillment: { id: string } | null; userErrors: Array<{ message: string }> };
    }>(
      shop,
      token,
      `mutation fulfil($f: FulfillmentInput!) {
         fulfillmentCreate(fulfillment: $f) { fulfillment { id } userErrors { message } }
       }`,
      {
        f: {
          lineItemsByFulfillmentOrder: open.map((fo) => ({ fulfillmentOrderId: fo.id })),
          notifyCustomer: false,
          ...(trackingNumber
            ? { trackingInfo: { number: trackingNumber, company: carrier ? carrier[0]!.toUpperCase() + carrier.slice(1) : "Bosta" } }
            : {}),
        },
      },
    );
    const err = result.fulfillmentCreate.userErrors[0];
    if (err) throw new Error(`Shopify: ${err.message}`);

    // Lower the agreed stock baseline by what Shopify just took out of stock.
    for (const fo of open) {
      const locationGid = fo.assignedLocation?.location?.id;
      if (!locationGid) continue;
      const code = `SHOPIFY-${locationGid.slice(locationGid.lastIndexOf("/") + 1)}`;
      for (const line of fo.lineItems.nodes) {
        const variantGid = line.variant?.id;
        if (!variantGid || line.remainingQuantity <= 0) continue;
        await withOrg(this.pool, tenantId, (client) =>
          client.query(
            `update shopify_stock_state s set last_quantity = s.last_quantity - $4
               from shopify_variant_links v, locations l
              where s.organization_id = $1 and v.organization_id = $1 and l.organization_id = $1
                and v.shopify_variant_id = $2 and l.code = $3
                and s.variant_id = v.variant_id and s.location_id = l.id`,
            [tenantId, variantGid, code, line.remainingQuantity],
          ),
        );
      }
    }
    return result.fulfillmentCreate.fulfillment?.id ?? null;
  }

  private async latestFulfillmentId(shop: string, token: string, orderGid: string): Promise<string | null> {
    const data = await this.graphql<{ order: { fulfillments: Array<{ id: string }> } | null }>(
      shop,
      token,
      `query f($id: ID!) { order(id: $id) { fulfillments(first: 5) { id } } }`,
      { id: orderGid },
    );
    const list = data.order?.fulfillments ?? [];
    return list[list.length - 1]?.id ?? null;
  }

  private async markDelivered(shop: string, token: string, fulfillmentId: string): Promise<void> {
    const data = await this.graphql<{ fulfillmentEventCreate: { userErrors: Array<{ message: string }> } }>(
      shop,
      token,
      `mutation delivered($e: FulfillmentEventInput!) {
         fulfillmentEventCreate(fulfillmentEvent: $e) { userErrors { message } }
       }`,
      { e: { fulfillmentId, status: "DELIVERED" } },
    );
    const err = data.fulfillmentEventCreate.userErrors[0];
    if (err) throw new Error(`Shopify: ${err.message}`);
  }

  private async graphql<T>(shop: string, token: string, query: string, variables: Record<string, unknown>): Promise<T> {
    const response = await this.fetchImpl(`https://${shop}/admin/api/${API_VERSION}/graphql.json`, {
      method: "POST",
      headers: { "content-type": "application/json", "X-Shopify-Access-Token": token },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(20_000),
    });
    if (response.status === 401 || response.status === 403) {
      throw new ShopifyAdminAuthError(`Shopify refused the access token (${response.status}); check its scopes.`);
    }
    if (!response.ok) throw new Error(`Shopify answered HTTP ${response.status}.`);
    const body = (await response.json()) as { data?: unknown; errors?: Array<{ message: string }> };
    if (body.errors && body.errors.length > 0) throw new Error(`Shopify: ${body.errors[0]?.message ?? "unknown error"}`);
    return body.data as T;
  }
}
