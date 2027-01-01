import { adminGraphqlUrl } from "./admin-api";
import type { Pool } from "pg";

import { GOVERNORATES, resolveGovernorate } from "@saturn/domain";

import { withOrg } from "../../../../infrastructure/supabase/with-org";
import { ShopifyAdminAuthError } from "./admin-auth";
import type { AdminTokenManager } from "./admin-token";
import { addressText } from "./inbound";
import { addressHash, ChangedInShopifyError, productMatcher } from "./order-link";
import { FULL_PAGE, readAllPages, type Connection } from "./read-all";


const ORDER_SHIPPING = `
  query saturnOrderShipping($id: ID!) {
    order(id: $id) {
      shippingAddress { firstName lastName phone company address1 address2 city province zip countryCodeV2 }
    }
  }
`;

const ORDER_ADDRESS = `
  mutation saturnOrderAddress($input: OrderInput!) {
    orderUpdate(input: $input) { order { id } userErrors { field message } }
  }
`;

const EDIT_LINE_FIELDS = `pageInfo { hasNextPage endCursor } nodes { id quantity editableQuantity sku title variantTitle variant { id } }`;

const EDIT_BEGIN = `
  mutation saturnOrderEditBegin($id: ID!) {
    orderEditBegin(id: $id) {
      calculatedOrder { id lineItems(first: 100) { ${EDIT_LINE_FIELDS} } }
      userErrors { field message }
    }
  }
`;

/** The rest of a long order's items, in the edit just opened. */
const EDIT_LINES = `
  query saturnOrderEditLines($id: ID!, $cursor: String!) {
    node(id: $id) {
      ... on CalculatedOrder { lineItems(first: ${FULL_PAGE}, after: $cursor) { ${EDIT_LINE_FIELDS} } }
    }
  }
`;

const EDIT_SET_QUANTITY = `
  mutation saturnOrderEditSetQuantity($id: ID!, $lineItemId: ID!, $quantity: Int!) {
    orderEditSetQuantity(id: $id, lineItemId: $lineItemId, quantity: $quantity, restock: true) {
      calculatedOrder { id }
      userErrors { field message }
    }
  }
`;

const EDIT_ADD_VARIANT = `
  mutation saturnOrderEditAddVariant($id: ID!, $variantId: ID!, $quantity: Int!) {
    orderEditAddVariant(id: $id, variantId: $variantId, quantity: $quantity, allowDuplicates: false) {
      calculatedOrder { id }
      userErrors { field message }
    }
  }
`;

const EDIT_COMMIT = `
  mutation saturnOrderEditCommit($id: ID!) {
    orderEditCommit(id: $id, notifyCustomer: false, staffNote: "Edited in SATURN") {
      order { id }
      userErrors { field message }
    }
  }
`;

type UserErrors = Array<{ field?: string[] | null; message: string }>;

/** One line of Shopify's order as an order edit sees it. */
export interface CalculatedLine {
  id: string;
  sku: string | null;
  quantity: number;
  /** What an edit can still change: without units already refunded or sent. */
  editableQuantity?: number;
  title?: string | null;
  variantTitle?: string | null;
  variant?: { id: string } | null;
}

/**
 * The versions of the store that an edit may replace, kept with it: what the
 * person replaced (`before`), the last few SATURN sent itself since
 * (`sent`; an answer may have been lost, or a newer save followed), and the one a person saw and
 * chose to replace (`mine`). Anything else there is somebody else's change.
 */
export interface EditFacts {
  before?: unknown;
  sent?: unknown;
  mine?: unknown;
}

/** Writes down what goes out now, before it does. Throws when a newer save is there: that one goes instead. */
export type RememberSent = (sent: string) => Promise<void>;
const forget: RememberSent = async () => undefined;

const known = (facts: EditFacts, before: string | null) => [before, ...(Array.isArray(facts.sent) ? (facts.sent as unknown[]) : []), facts.mine].filter((v): v is string => typeof v === "string");

/** SKUs that stand for several products of the store in this order, and whose number should change, but not to none. Pure, for tests. */
export function unclearSizes(shopify: readonly CalculatedLine[], wanted: ReadonlyMap<string, number>): string[] {
  const kinds = new Map<string, { total: number; products: Set<string> }>();
  for (const l of shopify) {
    if (!l.sku || l.quantity <= 0) continue;
    const k = kinds.get(l.sku) ?? { total: 0, products: new Set<string>() };
    k.total += l.quantity;
    k.products.add(l.variant?.id ?? `title:${(l.variantTitle ?? "").trim().toLowerCase()}`);
    kinds.set(l.sku, k);
  }
  return [...kinds].filter(([sku, k]) => k.products.size > 1 && (wanted.get(sku) ?? 0) > 0 && wanted.get(sku) !== k.total).map(([sku]) => sku);
}

/** The order edit that turns Shopify's items into SATURN's. */
export interface LineEditPlan {
  setQuantity: Array<{ lineItemId: string; quantity: number }>;
  add: Array<{ variantId: string; quantity: number }>;
  /** SKUs SATURN wants that are not linked to a Shopify variant. */
  missing: string[];
}

/**
 * Compares Shopify's current lines with the quantities SATURN wants per SKU
 * and lists the changes. A line whose SKU SATURN no longer has goes to 0;
 * a SKU Shopify does not have yet is added by its linked variant. Pure, for
 * tests.
 */
export function planLineEdit(
  shopify: readonly CalculatedLine[],
  wanted: ReadonlyMap<string, number>,
  variantBySku: ReadonlyMap<string, string>,
): LineEditPlan {
  const plan: LineEditPlan = { setQuantity: [], add: [], missing: [] };
  const left = new Map(wanted);
  const bySku = new Map<string, CalculatedLine[]>();
  for (const line of shopify) {
    if (line.quantity <= 0) continue; // already removed in an earlier edit
    const sku = line.sku?.trim() ?? "";
    bySku.set(sku, [...(bySku.get(sku) ?? []), line]);
  }
  // The same item can be on several lines (bought twice, at two prices): only
  // the difference moves, the lines themselves stay as the customer bought them.
  for (const [sku, lines] of bySku) {
    let more = (left.get(sku) ?? 0) - lines.reduce((n, l) => n + l.quantity, 0);
    left.delete(sku);
    if (more > 0) plan.setQuantity.push({ lineItemId: lines[0]!.id, quantity: lines[0]!.quantity + more });
    for (const line of [...lines].reverse()) {
      if (more >= 0) break;
      const less = Math.min(line.quantity, -more);
      more += less;
      plan.setQuantity.push({ lineItemId: line.id, quantity: line.quantity - less });
    }
  }
  for (const [sku, quantity] of left) {
    if (quantity <= 0) continue;
    const variantId = variantBySku.get(sku);
    if (variantId) plan.add.push({ variantId, quantity });
    else plan.missing.push(sku);
  }
  return plan;
}

/** Shopify's province name for a SATURN governorate (its English name when SATURN knows it). */
export function shopifyProvince(code: string | null, raw: string | null): string | null {
  const known = code ? GOVERNORATES.find((g) => g.code === code) : undefined;
  return known?.nameEn ?? raw ?? null;
}

/**
 * Sends a person's edits of an imported order (delivery address, items) to
 * Shopify. Called only from the pending-writes queue, inside `asPersonEdit`.
 */
export class ShopifyOrderEdits {
  constructor(
    private readonly pool: Pool,
    private readonly tokens: Pick<AdminTokenManager, "getAccessToken">,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  /** The order's delivery address goes to Shopify; name, phone and country stay Shopify's. */
  async sendAddress(tenantId: string, shop: string, orderId: string, facts: EditFacts = {}, remember: RememberSent = forget): Promise<boolean> {
    const row = await withOrg(this.pool, tenantId, async (client) => {
      const r = await client.query<{
        shopify_order_id: string;
        line1: string;
        line2: string | null;
        city: string | null;
        governorate_code: string | null;
        raw_governorate: string | null;
      }>(
        `select i.shopify_order_id, a.line1, a.line2, a.city, a.governorate_code, a.raw_governorate
           from orders o
           join shopify_order_imports i on i.organization_id = o.organization_id and i.order_id = o.id
           join addresses a on a.id = o.address_id
          where o.organization_id = $1 and o.id = $2
          limit 1`,
        [tenantId, orderId],
      );
      return r.rows[0] ?? null;
    });
    if (!row) return false;
    const token = await this.tokens.getAccessToken(tenantId);
    const id = `gid://shopify/Order/${row.shopify_order_id}`;
    const current = await this.graphql<{
      order: { shippingAddress: Record<string, string | null> | null } | null;
    }>(shop, token, ORDER_SHIPPING, { id });
    if (!current.order) return false;
    const was = current.order.shippingAddress ?? {};
    const province = shopifyProvince(row.governorate_code, row.raw_governorate);
    const shippingAddress = {
      firstName: was.firstName ?? null,
      lastName: was.lastName ?? null,
      phone: was.phone ?? null,
      company: was.company ?? null,
      zip: was.zip ?? null,
      countryCode: was.countryCodeV2 ?? "EG",
      address1: row.line1,
      address2: row.line2,
      city: row.city,
      province,
    };
    const same = (a: string | null | undefined, b: string | null | undefined) => (a ?? "").trim() === (b ?? "").trim();
    if (same(was.address1, row.line1) && same(was.address2, row.line2) && same(was.city, row.city) &&
      (same(was.province, province) || (row.governorate_code !== null && was.province != null && resolveGovernorate(was.province) === row.governorate_code))) {
      return false; // Shopify already has it
    }
    // Read as an import reads it, so that the same address always gives the same words.
    const theirs = addressHash(addressText({ address1: was.address1 ?? null, address2: was.address2 ?? null, city: was.city ?? null, province: was.province ?? null }));
    const before = typeof facts.before === "string" ? facts.before : null;
    // A governorate SATURN never recognised was kept, and compared, as it was written.
    const asWritten = addressHash(addressText({ address1: was.address1 ?? null, address2: was.address2 ?? null, city: was.city ?? null, province: was.province ?? null }), true);
    if (before && was.address1 && !known(facts, before).some((v) => v === theirs || v === asWritten)) throw new ChangedInShopifyError("address", theirs);
    await remember(addressHash({ line1: row.line1, line2: row.line2, city: row.city, governorate: row.governorate_code ?? row.raw_governorate }));
    const data = await this.graphql<{ orderUpdate: { userErrors: UserErrors } }>(shop, token, ORDER_ADDRESS, {
      input: { id, shippingAddress },
    });
    failOn(data.orderUpdate.userErrors);
    return true;
  }

  /** The order's items go to Shopify as one order edit (customer not notified). */
  async sendLines(tenantId: string, shop: string, orderId: string, edit: EditFacts = {}, remember: RememberSent = forget): Promise<boolean> {
    const facts = await withOrg(this.pool, tenantId, async (client) => {
      const order = await client.query<{ shopify_order_id: string; lines_partial: boolean }>(
        `select shopify_order_id, lines_partial from shopify_order_imports
          where organization_id = $1 and order_id = $2 and status = 'imported' limit 1`,
        [tenantId, orderId],
      );
      const lines = await client.query<{ sku: string; quantity: number; shopify_variant_id: string | null }>(
        // The SKU the product has now: it may have been renamed since the order.
        `select v.sku, sum(ol.quantity)::int as quantity,
                (select l.shopify_variant_id from shopify_variant_links l
                  where l.organization_id = ol.organization_id and l.variant_id = ol.variant_id) as shopify_variant_id
           from order_lines ol join variants v on v.id = ol.variant_id
          where ol.organization_id = $1 and ol.order_id = $2
          group by ol.organization_id, v.sku, ol.variant_id`,
        [tenantId, orderId],
      );
      return { shopifyOrderId: order.rows[0]?.shopify_order_id ?? null, partial: order.rows[0]?.lines_partial, lines: lines.rows };
    });
    if (!facts.shopifyOrderId) return false;
    // SATURN's list may be cut: sending it would remove the rest in Shopify.
    if (facts.partial) {
      throw new Error("Not sent: SATURN may not have all items of this long order yet. The next sync reads them from Shopify; then change the items again.");
    }
    const wanted = new Map<string, number>();
    const variants = new Map<string, string>();
    for (const l of facts.lines) {
      wanted.set(l.sku, (wanted.get(l.sku) ?? 0) + l.quantity);
      if (l.shopify_variant_id) variants.set(l.sku, l.shopify_variant_id);
    }

    const token = await this.tokens.getAccessToken(tenantId);
    const begun = await this.graphql<{
      orderEditBegin: {
        calculatedOrder: { id: string; lineItems: Connection<CalculatedLine> } | null;
        userErrors: UserErrors;
      };
    }>(shop, token, EDIT_BEGIN, { id: `gid://shopify/Order/${facts.shopifyOrderId}` });
    failOn(begun.orderEditBegin.userErrors);
    const calculated = begun.orderEditBegin.calculatedOrder;
    if (!calculated) throw new Error("Shopify did not open the order for editing.");
    // Every item before the first change: one that is not seen would be added
    // a second time, or stay when it should go. A list that can't be read to
    // its end throws here; the edit was not committed, so nothing changed.
    const now = await readAllPages("this order's items", calculated.lineItems, async (cursor) =>
      (await this.graphql<{ node: { lineItems?: Connection<CalculatedLine> } | null }>(shop, token, EDIT_LINES, { id: calculated.id, cursor })).node?.lineItems);

    const replaced = Array.isArray(edit.before) ? (edit.before as Array<{ variant_id: string; quantity: number }>) : null;
    const { shop: theirs, before } = await withOrg(this.pool, tenantId, async (client) => {
      const asItem = (l: CalculatedLine) => ({ sku: l.sku, title: l.title ?? null, variant_title: l.variantTitle ?? null, variant_id: l.variant?.id ?? null, quantity: l.quantity, price: "0" });
      const replacedItem = (sku: string) => ({ sku, quantity: 1, price: "0" });
      const skus = replaced ? await client.query<{ id: string; sku: string }>("select id, sku from variants where organization_id = $1 and id = any($2::uuid[])", [tenantId, replaced.map((b) => b.variant_id)]) : null;
      const skuOf = new Map(skus?.rows.map((r) => [r.id, r.sku]));
      // What was replaced may have been an unknown item that got its product since.
      const match = await productMatcher(client, tenantId, [...now.map(asItem), ...[...skuOf.values()].map(replacedItem)]);
      return {
        shop: now.map((l) => ({ ...l, sku: match(asItem(l)) })),
        before: replaced?.map((b) => ({ sku: skuOf.has(b.variant_id) ? match(replacedItem(skuOf.get(b.variant_id)!)) : b.variant_id, quantity: b.quantity })) ?? null,
      };
    });
    const count = (lines: ReadonlyArray<{ sku: string; quantity: number }>) => {
      const sum = new Map<string, number>();
      for (const l of lines) if (l.quantity > 0) sum.set(l.sku, (sum.get(l.sku) ?? 0) + l.quantity);
      return JSON.stringify([...sum].sort(([a], [b]) => a.localeCompare(b)));
    };
    const wantedNow = count([...wanted].map(([sku, quantity]) => ({ sku, quantity })));
    if (before) {
      const fine = [...known(edit, count(before)), wantedNow];
      // Units refunded there may or may not be counted in `quantity`; either way of counting will do.
      const editable = count(theirs.map((l) => ({ sku: l.sku, quantity: l.editableQuantity ?? l.quantity })));
      if (!fine.includes(count(theirs)) && !fine.includes(editable)) throw new ChangedInShopifyError("items", count(theirs));
    }

    const mixed = unclearSizes(theirs, wanted);
    if (mixed.length > 0) {
      throw new Error(`Not sent: SATURN has several sizes of this order under one code (${mixed.join(", ")}) and can't say which to change. Choose their products on the order's page, keep the store's items, then change them again; or change them in Shopify.`);
    }
    const plan = planLineEdit(theirs, wanted, variants);
    if (plan.missing.length > 0) {
      throw new Error(`Not in the Shopify catalog, so it can't be added there: ${plan.missing.join(", ")}.`);
    }
    if (plan.setQuantity.length === 0 && plan.add.length === 0) return false; // nothing to commit; the edit lapses
    await remember(wantedNow);
    for (const change of plan.setQuantity) {
      const r = await this.graphql<{ orderEditSetQuantity: { userErrors: UserErrors } }>(shop, token, EDIT_SET_QUANTITY, {
        id: calculated.id,
        ...change,
      });
      failOn(r.orderEditSetQuantity.userErrors);
    }
    for (const add of plan.add) {
      const r = await this.graphql<{ orderEditAddVariant: { userErrors: UserErrors } }>(shop, token, EDIT_ADD_VARIANT, {
        id: calculated.id,
        ...add,
      });
      failOn(r.orderEditAddVariant.userErrors);
    }
    const committed = await this.graphql<{ orderEditCommit: { userErrors: UserErrors } }>(shop, token, EDIT_COMMIT, {
      id: calculated.id,
    });
    failOn(committed.orderEditCommit.userErrors);
    return true;
  }

  private async graphql<T>(shop: string, token: string, query: string, variables: Record<string, unknown>): Promise<T> {
    const response = await this.fetchImpl(adminGraphqlUrl(shop), {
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
    if (!body.data) throw new Error("Shopify returned no data.");
    return body.data as T;
  }
}

function failOn(errors: UserErrors): void {
  const first = errors[0];
  if (first) throw new Error(`Shopify: ${first.message}`);
}
