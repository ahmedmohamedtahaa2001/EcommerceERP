import { adminGraphqlUrl } from "./admin-api";
import type { Pool } from "pg";

import { GOVERNORATES } from "@saturn/domain";

import { withOrg } from "../../../../infrastructure/supabase/with-org";
import { ShopifyAdminAuthError } from "./admin-auth";
import type { AdminTokenManager } from "./admin-token";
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

const EDIT_LINE_FIELDS = `pageInfo { hasNextPage endCursor } nodes { id quantity sku variant { id } }`;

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
  for (const line of shopify) {
    if (line.quantity <= 0) continue; // already removed in an earlier edit
    const sku = line.sku?.trim() ?? "";
    const target = left.get(sku) ?? 0;
    left.delete(sku);
    if (target !== line.quantity) plan.setQuantity.push({ lineItemId: line.id, quantity: target });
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
  async sendAddress(tenantId: string, shop: string, orderId: string): Promise<boolean> {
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
    if (
      was.address1 === shippingAddress.address1 &&
      (was.address2 ?? null) === shippingAddress.address2 &&
      (was.city ?? null) === shippingAddress.city &&
      (was.province ?? null) === province
    ) {
      return false; // Shopify already has it
    }
    const data = await this.graphql<{ orderUpdate: { userErrors: UserErrors } }>(shop, token, ORDER_ADDRESS, {
      input: { id, shippingAddress },
    });
    failOn(data.orderUpdate.userErrors);
    return true;
  }

  /** The order's items go to Shopify as one order edit (customer not notified). */
  async sendLines(tenantId: string, shop: string, orderId: string): Promise<boolean> {
    const facts = await withOrg(this.pool, tenantId, async (client) => {
      const order = await client.query<{ shopify_order_id: string; lines_partial: boolean }>(
        `select shopify_order_id, lines_partial from shopify_order_imports
          where organization_id = $1 and order_id = $2 and status = 'imported' limit 1`,
        [tenantId, orderId],
      );
      const lines = await client.query<{ sku: string; quantity: number; shopify_variant_id: string | null }>(
        `select ol.sku, sum(ol.quantity)::int as quantity,
                (select l.shopify_variant_id from shopify_variant_links l
                  where l.organization_id = ol.organization_id and l.variant_id = ol.variant_id) as shopify_variant_id
           from order_lines ol
          where ol.organization_id = $1 and ol.order_id = $2
          group by ol.organization_id, ol.sku, ol.variant_id`,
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

    const plan = planLineEdit(now, wanted, variants);
    if (plan.missing.length > 0) {
      throw new Error(`Not in the Shopify catalog, so it can't be added there: ${plan.missing.join(", ")}.`);
    }
    if (plan.setQuantity.length === 0 && plan.add.length === 0) return false; // nothing to commit; the edit lapses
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
