import { createHash } from "node:crypto";

import type { Pool, PoolClient } from "pg";

import { resolveGovernorate } from "@saturn/domain";
import { DomainError } from "@saturn/shared";

import { runAsServer } from "../../../../infrastructure/supabase/request-context";
import { withOrg } from "../../../../infrastructure/supabase/with-org";
import { decimalToMinor, itemSize, lineSku, sizeKnown, storeItemKey, type ShopifyOrderPayload } from "./inbound";

type ShopifyItem = NonNullable<ShopifyOrderPayload["line_items"]>[number];

/** Problems that say an order and its store no longer agree. */
export type ShopifyDifference = "SHOPIFY_ITEMS_DIFFER" | "SHOPIFY_ADDRESS_CHANGED" | "SHOPIFY_PHONE_CHANGED";

/** `123` or `gid://shopify/ProductVariant/123` → `123`. */
const bareId = (id: string | number): string => String(id).slice(String(id).lastIndexOf("/") + 1);

const matchKey = (sku: string, storeItem: string) => `${sku}\u0000${storeItem}`;

/**
 * Finds the product behind each item of a store order, as the SKU SATURN has
 * for it now: by the store's own product id, then by what a person matched,
 * then by the SKU as written. Names alone are never compared: items without a
 * SKU share their title over all sizes, so a match counts for one size only.
 * Give every list that will be compared, so that they all come out in the same
 * words.
 */
export async function productMatcher(client: Pick<PoolClient, "query">, tenantId: string, items: readonly ShopifyItem[]): Promise<(item: ShopifyItem) => string> {
  const ids = [...new Set(items.flatMap((i) => (i.variant_id ? [`gid://shopify/ProductVariant/${bareId(i.variant_id)}`] : [])))];
  const names = [...new Set(items.map(lineSku))];
  const { rows } = await client.query<{ id: string | null; name: string | null; item: string | null; sku: string }>(
    `select l.shopify_variant_id as id, null as name, null as item, v.sku from shopify_variant_links l join variants v on v.id = l.variant_id
      where l.organization_id = $1 and l.shopify_variant_id = any($2::text[])
     union all
     select null, m.shopify_sku, m.store_item, v.sku
       from shopify_product_matches m join variants v on v.id = m.variant_id join products p on p.id = v.product_id
      where m.organization_id = $1 and m.shopify_sku = any($3::text[]) and p.status = 'active'
        -- A real product has that SKU by now: then the SKU says it.
        and not exists (select 1 from variants r join products rp on rp.id = r.product_id
                         where r.organization_id = $1 and r.sku = m.shopify_sku and not rp.tags ? 'shopify-order-only')`, [tenantId, ids, names]);
  const byId = new Map(rows.flatMap((r) => (r.id ? [[bareId(r.id), r.sku] as const] : [])));
  const matched = new Map(rows.flatMap((r) => (r.name !== null ? [[matchKey(r.name, r.item ?? ""), r.sku] as const] : [])));
  const complete = withProductIds(items);
  const said = (i: ShopifyItem): string | undefined => {
    const name = lineSku(i);
    const exact = matched.get(matchKey(name, storeItemKey(i)));
    if (exact !== undefined || !i.variant_id || !itemSize(i)) return exact;
    // Matched while the store gave no product id: then the person meant the name of the size.
    return matched.get(matchKey(name, `title:${itemSize(i)}`));
  };
  return (item) => {
    const i = complete(item);
    return (i.variant_id ? byId.get(bareId(i.variant_id)) : undefined) ?? said(i) ?? lineSku(i);
  };
}

/**
 * Gives items without the store's product id the one another copy of the same
 * list has: older copies and cut-down answers lack it. Only when it can be one
 * product: the same SKU or title, and the same size if the item names one.
 */
export function withProductIds(items: readonly ShopifyItem[]): (item: ShopifyItem) => ShopifyItem {
  const seen = new Map<string, Map<string, ShopifyItem>>();
  const add = (key: string, i: ShopifyItem) => seen.set(key, (seen.get(key) ?? new Map<string, ShopifyItem>()).set(bareId(i.variant_id!), i));
  for (const i of items) if (i.variant_id) { add(lineSku(i), i); add(matchKey(lineSku(i), itemSize(i)), i); }
  return (item) => {
    if (item.variant_id) return item;
    const same = seen.get(item.variant_title === undefined ? lineSku(item) : matchKey(lineSku(item), itemSize(item)));
    if (same?.size !== 1) return item;
    const [other] = [...same.values()];
    return { ...item, variant_id: other!.variant_id ?? null, variant_title: item.variant_title ?? other!.variant_title ?? null };
  };
}

/** The same order with its items under SATURN's SKUs. The copy kept of the order stays as the store sent it. */
export const withSaturnSkus = <T extends ShopifyOrderPayload>(payload: T, match: (item: ShopifyItem) => string): T =>
  ({ ...payload, ...(payload.line_items ? { line_items: payload.line_items.map((i) => ({ ...i, sku: match(i) })) } : {}) });

const plainText = (v: string | null | undefined) => (v ?? "").replace(/[ \t\n\r\f\v\u00A0]+/g, " ").replace(/^ | $/g, "").toLowerCase();

/** As `app_address_hash` in the database: how a governorate is written doesn't matter when it is a known one. */
export const addressHash = (a: { line1?: string | null | undefined; line2?: string | null | undefined; city?: string | null | undefined; governorate?: string | null | undefined }, asWritten = false): string =>
  createHash("md5").update([a.line1, a.line2, a.city, (a.governorate && !asWritten ? resolveGovernorate(a.governorate) : null) ?? a.governorate].map(plainText).join("|")).digest("hex");

/** Somebody changed the same thing in the store: only a person can say which one is right. */
export class ChangedInShopifyError extends Error {
  /** `theirs`: the store's version, as the edit's facts are written. What the person decides about is this one only. */
  constructor(what: "address" | "items", readonly theirs: string) {
    super(`Not sent: the ${what} of this order ${what === "address" ? "was" : "were"} also changed in Shopify. Compare both, then send SATURN's or keep Shopify's.`);
  }
}

export interface OrderSyncView {
  shop: string | null;
  storeOrderName: string | null;
  storeOrderId: string;
  storeStatus: string | null;
  storePayment: string | null;
  /** When SATURN last read the order's status from the store. */
  readAt: string | null;
  /** The store refused a status SATURN sent. */
  statusError: string | null;
  /** Items of the order that are not in the catalog, and what a person said they are. */
  items: Array<{ sku: string; item: string; title: string; size: string | null; matchedTo: string | null }>;
  edits: Array<{ id: string; what: "order" | "order_address" | "order_lines"; status: "pending" | "failed"; attempts: number; error: string | null; changedInStore: boolean; since: string; nextAt: string | null }>;
}

export class ProductMatchError extends DomainError {
  constructor(code: string, message: string, readonly statusCode: number) {
    super(code, message);
  }
}

/** What a person sees and decides about one order and its store. */
export class ShopifyOrderLink {
  constructor(private readonly pool: Pool) {}

  /** Null: the order is not from a store. */
  async view(tenantId: string, orderId: string): Promise<OrderSyncView | null> {
    return withOrg(this.pool, tenantId, async (c) => {
      const i = (await c.query<{ shop: string | null; name: string | null; store_id: string; shopify_status: string | null; financial_status: string | null; read_at: Date | null; push_error: string | null; items: unknown }>(
        `select seen_in_shop as shop, shopify_order_name as name, shopify_order_id as store_id, shopify_status, financial_status,
                greatest(pulled_at, money_read_at, facts_checked_at) as read_at, push_error, coalesce(payload -> 'line_items_noted', payload -> 'line_items') as items
           from shopify_order_imports where organization_id = $1 and order_id = $2 and status = 'imported' limit 1`, [tenantId, orderId])).rows[0];
      if (!i) return null;
      const edits = await c.query<{ id: string; kind: OrderSyncView["edits"][number]["what"]; status: "pending" | "failed"; attempts: number; last_error: string | null; changed: boolean; created_at: Date; next_attempt_at: Date | null }>(
        `select id, kind, status, attempts, last_error, coalesce(detail ->> 'code', '') = 'changed-in-shopify' as changed, created_at, next_attempt_at
           from shopify_pending_writes where organization_id = $1 and entity_id = $2 and done_at is null and kind in ('order', 'order_address', 'order_lines')
          order by created_at`, [tenantId, orderId]);
      const unlisted = await unlistedItems(c, tenantId, Array.isArray(i.items) ? (i.items as ShopifyItem[]) : []);
      return {
        items: unlisted,
        shop: i.shop, storeOrderName: i.name, storeOrderId: i.store_id, storeStatus: i.shopify_status, storePayment: i.financial_status,
        readAt: i.read_at?.toISOString() ?? null, statusError: i.push_error,
        edits: edits.rows.map((e) => ({
          id: e.id, what: e.kind, status: e.status, attempts: e.attempts, error: e.last_error,
          changedInStore: e.changed, since: e.created_at.toISOString(), nextAt: e.next_attempt_at?.toISOString() ?? null,
        })),
      };
    });
  }

  /**
   * A person decides about an edit of this order that has not reached the
   * store: `send` it (again), or `drop` it and keep the store's version, which
   * the next sync reads. A status change can't be dropped: it happened here.
   */
  async decide(tenantId: string, orderId: string, editId: string, decision: "send" | "drop"): Promise<boolean> {
    return runAsServer(() => withOrg(this.pool, tenantId, async (c) => {
      const done = await c.query(
        decision === "send"
          ? `update shopify_pending_writes set status = 'pending', attempts = 0, next_attempt_at = null,
                    detail = case when detail ->> 'code' = 'changed-in-shopify' then (detail - 'code' - 'theirs') || jsonb_build_object('mine', detail -> 'theirs') else detail end
              where organization_id = $1 and entity_id = $2 and id = $3 and done_at is null and kind in ('order', 'order_address', 'order_lines')`
          : `update shopify_pending_writes set status = 'skipped', done_at = now(), last_error = 'A person kept Shopify''s version.'
              where organization_id = $1 and entity_id = $2 and id = $3 and done_at is null and kind in ('order_address', 'order_lines')`,
        [tenantId, orderId, editId]);
      if (!done.rowCount) return false;
      // Read again soon. What the store said while the edit waited was not taken and nobody was told: say it then.
      if (decision === "drop") {
        await c.query(
          `update shopify_order_imports set facts_checked_at = null,
                  payload = case when (select kind from shopify_pending_writes where id = $3) = 'order_lines' then payload || '{"line_items_noted": []}' else payload end
            where organization_id = $1 and order_id = $2`, [tenantId, orderId, editId]);
      }
      return true;
    }));
  }

  /**
   * A person says which product an unknown store item is, or corrects what was
   * said before. Orders that still wait for their check get that product now,
   * later orders from the start. Orders already on their way keep what was
   * written down then. No product is made, and nothing is sent to the store.
   */
  async matchProduct(tenantId: string, input: { sku: string; variantId: string; orderId?: string; item?: string }, userId: string | null): Promise<{ sku: string; orders: Array<{ id: string; orderNumber: string }> }> {
    const done = await runAsServer(() => withOrg(this.pool, tenantId, async (c) => {
      const unknown = (await c.query<{ id: string }>(
        `select v.id from variants v join products p on p.id = v.product_id
          where v.organization_id = $1 and v.sku = $2 and p.tags ? 'shopify-order-only'`, [tenantId, input.sku])).rows[0];
      if (!unknown) throw new ProductMatchError("not-unmatched", "This item is not waiting for a product.", 404);
      const target = (await c.query<{ id: string; sku: string; ok: boolean }>(
        `select v.id, v.sku, (p.status = 'active' and p.kind <> 'material' and not p.tags ? 'shopify-order-only') as ok
           from variants v join products p on p.id = v.product_id where v.organization_id = $1 and v.id = $2`, [tenantId, input.variantId])).rows[0];
      if (!target) throw new ProductMatchError("product-not-found", "Product not found.", 404);
      if (!target.ok) throw new ProductMatchError("product-not-for-sale", "Choose a product that is on sale.", 422);

      const named = (payload: unknown) => (Array.isArray(payload) ? (payload as ShopifyItem[]) : []).filter((i) => lineSku(i) === input.sku);
      const bare = input.sku.startsWith("NOSKU-");
      const asked = input.orderId ? named((await c.query<{ items: unknown }>("select coalesce(payload -> 'line_items_noted', payload -> 'line_items') as items from shopify_order_imports where organization_id = $1 and order_id = $2", [tenantId, input.orderId])).rows[0]?.items) : [];
      // A copy from before SATURN read sizes: read the order again first, or the match would cover every size.
      if (asked.some((i) => !sizeKnown(i))) {
        await c.query("update shopify_order_imports set facts_checked_at = null where organization_id = $1 and order_id = $2", [tenantId, input.orderId]);
        return null;
      }
      const kinds = new Set(asked.map(storeItemKey));
      const item = input.item ?? [...kinds][0] ?? "";
      if ((input.item === undefined && (kinds.size > 1 || (bare && kinds.size === 0))) || (bare && input.item !== undefined && !kinds.has(input.item))) {
        throw new ProductMatchError("which-item", "The store gives this item no SKU, and several sizes share its name. Say which one it is, on the order's page.", 422);
      }
      const means = (i: ShopifyItem) => lineSku(i) === input.sku && sizeKnown(i) && storeItemKey(i) === item;
      // The orders first, like every other change of an order's items. Whatever a
      // person said before is corrected with them.
      const was = (await c.query<{ variant_id: string; sku: string }>("select m.variant_id, v.sku from shopify_product_matches m join variants v on v.id = m.variant_id where m.organization_id = $1 and m.shopify_sku = $2 and m.store_item = $3", [tenantId, input.sku, item])).rows[0] ?? null;
      const open = (await c.query<{ id: string; orderNumber: string; items: unknown }>(
        `select o.id, o.order_number as "orderNumber", i.payload -> 'line_items' as items
           from orders o join shopify_order_imports i on i.organization_id = o.organization_id and i.order_id = o.id
          where o.organization_id = $1 and o.status in ('pending', 'on_hold')
            and exists (select 1 from order_lines l where l.order_id = o.id and l.variant_id = any($2::uuid[])) order by o.id for update of o`,
        [tenantId, [unknown.id, ...(was ? [was.variant_id] : [])]])).rows;
      // Where each item is filed until now.
      const before = new Map<string, (i: ShopifyItem) => string>();
      for (const o of open) before.set(o.id, await productMatcher(c, tenantId, Array.isArray(o.items) ? (o.items as ShopifyItem[]) : []));
      await c.query(
        `insert into shopify_product_matches (organization_id, shopify_sku, store_item, variant_id, matched_by) values ($1, $2, $3, $4, $5)
         on conflict (organization_id, shopify_sku, store_item) do update set variant_id = excluded.variant_id, matched_by = excluded.matched_by, matched_at = now()`,
        [tenantId, input.sku, item, target.id, userId]);
      const orders: Array<{ id: string; orderNumber: string }> = [];
      for (const o of open) {
        const every = Array.isArray(o.items) ? (o.items as ShopifyItem[]) : [];
        const meant = every.filter(means);
        const filed = before.get(o.id)!;
        const others = every.filter((i) => !meant.includes(i));
        let changed = 0;
        const take = async (from: string, more: string, values: unknown[]) => {
          const n = (await c.query(
            `update order_lines set variant_id = $3, sku = $4 where organization_id = $1 and order_id = $2 and variant_id = $5 ${more}`,
            [tenantId, o.id, target.id, target.sku, from, ...values])).rowCount ?? 0;
          changed += n;
          return n;
        };
        if (meant.length > 0 && !others.some((i) => lineSku(i) === input.sku)) await take(unknown.id, "", []);
        // Changed here by hand since: then nobody can say which of the store's items a line is.
        const kin = [...new Set(every.filter((x) => lineSku(x) === input.sku).map(filed))];
        const counts = new Map((await c.query<{ sku: string; n: number }>(
          "select v.sku, sum(l.quantity)::int as n from order_lines l join variants v on v.id = l.variant_id where l.organization_id = $1 and l.order_id = $2 and v.sku = any($3::text[]) group by 1", [tenantId, o.id, kin])).rows.map((r) => [r.sku, r.n]));
        const untouched = kin.every((sku) => (counts.get(sku) ?? 0) === every.filter((x) => filed(x) === sku).reduce((n, x) => n + x.quantity, 0));
        for (const i of untouched ? meant : []) {
          // One line for each of the store's. Another size, or the product really ordered
          // beside it, can look the same: a line is taken only when there is one more than those need.
          const facts = [i.quantity, decimalToMinor(i.price)] as const;
          const one = `and id = (select id from order_lines where organization_id = $1 and order_id = $2 and variant_id = $5 and quantity = $6 and unit_price_minor = $7 limit 1)
            and (select count(*) from order_lines where organization_id = $1 and order_id = $2 and variant_id = $5 and quantity = $6 and unit_price_minor = $7) > $8`;
          const needed = (sku: string) => others.filter((x) => filed(x) === sku && x.quantity === facts[0] && decimalToMinor(x.price) === facts[1]).length;
          if (was && was.variant_id !== target.id && (await take(was.variant_id, one, [...facts, needed(was.sku)])) > 0) continue;
          await take(unknown.id, one, [...facts, needed(input.sku)]);
        }
        if (changed === 0) continue;
        await c.query("select app_release_order_reservations($1, $2, null, null)", [tenantId, o.id]);
        orders.push({ id: o.id, orderNumber: o.orderNumber });
      }
      await c.query(
        `insert into order_events (organization_id, order_id, event_type, note, customer_visible, actor_type, actor_id)
         select $1, id, 'note', $3, false, $4, $5 from unnest($2::uuid[]) as id`,
        [tenantId, orders.map((o) => o.id), `"${input.sku}" from the store is ${target.sku}: matched by the team. Check the order again.`, userId ? "user" : null, userId]);
      return { sku: target.sku, orders };
    }));
    if (!done) throw new ProductMatchError("size-not-read", "This order came in before SATURN read sizes. It is read again from the store with the next sync; choose the product after that.", 409);
    return done;
  }
}

/** The items the catalog doesn't have, each once, with what a person said they are. */
async function unlistedItems(c: Pick<PoolClient, "query">, tenantId: string, items: ShopifyItem[]): Promise<OrderSyncView["items"]> {
  const match = await productMatcher(c, tenantId, items);
  const standIns = new Set((await c.query<{ sku: string }>(
    `select v.sku from variants v join products p on p.id = v.product_id
      where v.organization_id = $1 and v.sku = any($2::text[]) and p.tags ? 'shopify-order-only'`, [tenantId, [...new Set(items.map(lineSku))]])).rows.map((r) => r.sku));
  const seen = new Map<string, OrderSyncView["items"][number]>();
  for (const i of items) {
    const [sku, item, now] = [lineSku(i), storeItemKey(i), match(i)];
    if (standIns.has(sku)) seen.set(matchKey(sku, item), { sku, item, title: i.title?.trim() || sku, size: i.variant_title?.trim() || null, matchedTo: now === sku ? null : now });
  }
  return [...seen.values()];
}
