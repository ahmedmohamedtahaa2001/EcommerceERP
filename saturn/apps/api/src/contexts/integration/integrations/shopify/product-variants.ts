/**
 * A product's variants, read completely or not at all, and the check made
 * before a product is sent.
 *
 * Why both matter: Shopify's `productSet` replaces the variant list. A
 * variant that isn't in what SATURN sends is DELETED in the store, and a
 * variant missing from what SATURN read looks deleted when it isn't. So a
 * list that may be incomplete is an error here, never an answer.
 * https://shopify.dev/docs/api/admin-graphql/2026-01/mutations/productSet
 */

/** Shopify's largest page. */
export const VARIANT_PAGE_SIZE = 250;

export interface ShopifyVariantNode {
  id: string;
  sku: string | null;
  barcode: string | null;
  price: string | null;
  compareAtPrice?: string | null;
  inventoryItem: { id: string } | null;
  selectedOptions: Array<{ name: string; value: string }>;
}

export interface VariantConnection {
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
  nodes: ShopifyVariantNode[];
}

export interface ProductWithVariants {
  id: string;
  updatedAt: string;
  /** How many variants Shopify says the product has. */
  variantsCount?: { count: number; precision: string } | null;
  variants: VariantConnection;
}

/** One further page: null when Shopify no longer returns the product. */
export type VariantPage = { updatedAt: string; variants: VariantConnection } | null;

/** Shopify's variant list could not be read to its end; nothing may be decided from it. */
export class IncompleteVariantsError extends Error {
  readonly code = "variants-incomplete";
  constructor(why: string) {
    super(`Shopify's variant list for this product could not be read completely (${why}). Nothing was changed; it is tried again.`);
  }
}

function checkConnection(value: unknown): VariantConnection {
  const c = value as Partial<VariantConnection> | null | undefined;
  if (!c || !Array.isArray(c.nodes) || typeof c.pageInfo?.hasNextPage !== "boolean") {
    throw new IncompleteVariantsError("part of the answer was missing");
  }
  if (c.nodes.some((n) => !n?.id)) throw new IncompleteVariantsError("a variant was missing from the answer");
  return c as VariantConnection;
}

/**
 * Follows `hasNextPage` from the product's first page of variants to the
 * last. Returns every variant, or throws: on a missing page, a cursor that
 * doesn't move, a variant listed twice, a product edited while it was read,
 * or a total different from Shopify's own count. Errors of `fetchPage`
 * (network, HTTP, GraphQL) pass through.
 */
export async function readAllVariants(
  product: ProductWithVariants,
  fetchPage: (productId: string, cursor: string) => Promise<VariantPage>,
): Promise<ShopifyVariantNode[]> {
  const all: ShopifyVariantNode[] = [];
  const cursors = new Set<string>();
  let page = checkConnection(product.variants);
  for (;;) {
    all.push(...page.nodes);
    if (!page.pageInfo.hasNextPage) break;
    const cursor = page.pageInfo.endCursor;
    if (!cursor || cursors.has(cursor)) throw new IncompleteVariantsError("Shopify gave no way to read the next page");
    cursors.add(cursor);
    const next = await fetchPage(product.id, cursor);
    if (!next) throw new IncompleteVariantsError("the next page was missing");
    if (next.updatedAt !== product.updatedAt) {
      throw new IncompleteVariantsError("the product was changed in Shopify while it was being read");
    }
    page = checkConnection(next.variants);
  }
  if (new Set(all.map((v) => v.id)).size !== all.length) {
    throw new IncompleteVariantsError("Shopify listed a variant twice");
  }
  const total = product.variantsCount;
  if (total && total.precision === "EXACT" && total.count !== all.length) {
    throw new IncompleteVariantsError(`Shopify counts ${total.count} variants but listed ${all.length}`);
  }
  return all;
}

/** Why a product was not sent. The console explains each code in the user's language. */
export type NotSentCode =
  | "variants-incomplete"
  | "variants-missing-in-saturn"
  | "variant-without-sku"
  | "not-in-shopify"
  | "push-no-variants"
  | "push-no-price"
  | "push-needs-options"
  | "push-rejected";

/** The product was not sent, or Shopify refused it: the edit must stay waiting, never "succeeded". */
export class ProductNotSentError extends Error {
  constructor(
    readonly code: NotSentCode,
    message: string,
  ) {
    super(message);
  }
}

function names(values: readonly string[]): string {
  const more = values.length - 5;
  return values.slice(0, 5).join(", ") + (more > 0 ? ` (+${more})` : "");
}

function variantName(v: ShopifyVariantNode): string {
  return v.sku?.trim() || v.selectedOptions.map((o) => o.value).join(" / ") || v.id;
}

/**
 * Whether sending SATURN's variants would lose one in Shopify. `remote` is
 * the complete list from `readAllVariants`. Only variants a person deleted in
 * SATURN (`removedIds`) may be left out. Returns null when it is safe. Pure.
 */
export function unsafeToSend(
  remote: readonly ShopifyVariantNode[],
  saturn: ReadonlyArray<{ sku: string; shopify_variant_id: string | null }>,
  removedIds: ReadonlySet<string>,
): ProductNotSentError | null {
  const kept = remote.filter((v) => !removedIds.has(v.id));
  const noSku = kept.filter((v) => (v.sku ?? "").trim() === "");
  const blankHere = saturn.filter((v) => v.sku.trim() === "").length;
  if (noSku.length > 0 || blankHere > 0) {
    return new ProductNotSentError(
      "variant-without-sku",
      `Not sent: ${noSku.length || blankHere} variant(s) have no SKU${noSku.length > 0 ? ` in Shopify: ${names(noSku.map(variantName))}` : ""}. Sending now could delete them from the store. Give every variant a SKU in Shopify, then try again.`,
    );
  }
  const linked = new Set(saturn.map((v) => v.shopify_variant_id));
  const missing = kept.filter((v) => !linked.has(v.id));
  if (missing.length > 0) {
    return new ProductNotSentError(
      "variants-missing-in-saturn",
      `Not sent: Shopify has ${missing.length} variant(s) that SATURN does not: ${names(missing.map(variantName))}. Sending now would delete them from the store.`,
    );
  }
  return null;
}
