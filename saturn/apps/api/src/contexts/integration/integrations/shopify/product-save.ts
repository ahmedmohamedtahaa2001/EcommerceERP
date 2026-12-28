import { IncompleteVariantsError, ProductNotSentError, type ShopifyVariantNode } from "./product-variants";

/**
 * How an edited product reaches a product Shopify already has.
 *
 * `productSet` deletes every variant it isn't given and takes at most 250, so
 * it is not used for variants here. Each call below names what it changes:
 * a variant added in Shopify a moment ago can't be deleted by being left out,
 * and any number of variants goes in groups of 250.
 *
 * The calls are not one transaction. Every one is safe to repeat (what is
 * already right is not sent again), and the edit is closed only after the
 * last one is confirmed.
 */

/** Shopify's largest input list (https://shopify.dev/docs/api/usage/limits). */
export const MAX_INPUT_ITEMS = 250;

const CONFIRMED = `product { id updatedAt } userErrors { field message }`;

export const PRODUCT_FIELDS_MUTATION = `
  mutation syncProductFields($product: ProductUpdateInput!) {
    productUpdate(product: $product) { ${CONFIRMED} }
  }
`;
export const VARIANTS_CREATE_MUTATION = `
  mutation syncVariantsCreate($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
    productVariantsBulkCreate(productId: $productId, variants: $variants, strategy: PRESERVE_STANDALONE_VARIANT) { ${CONFIRMED} }
  }
`;
export const VARIANTS_UPDATE_MUTATION = `
  mutation syncVariantsUpdate($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
    productVariantsBulkUpdate(productId: $productId, variants: $variants, allowPartialUpdates: false) { ${CONFIRMED} }
  }
`;
export const VARIANTS_DELETE_MUTATION = `
  mutation syncVariantsDelete($productId: ID!, $variantsIds: [ID!]!) {
    productVariantsBulkDelete(productId: $productId, variantsIds: $variantsIds) { ${CONFIRMED} }
  }
`;
export const OPTION_VALUES_MUTATION = `
  mutation syncOptionValues($productId: ID!, $option: OptionUpdateInput!, $values: [OptionValueCreateInput!]!) {
    productOptionUpdate(productId: $productId, option: $option, optionValuesToAdd: $values, variantStrategy: LEAVE_AS_IS) { ${CONFIRMED} }
  }
`;
export const PRODUCT_OPTIONS_QUERY = `
  query syncProductOptions($id: ID!) {
    product(id: $id) { options { id name optionValues { name } } }
  }
`;

export interface WantedVariant {
  id?: string;
  sku: string;
  barcode: string | null;
  price: string;
  compareAtPrice: string | null;
  optionValues: Array<{ optionName: string; name: string }>;
}

interface BulkVariant {
  id?: string;
  barcode?: string | null;
  price?: string;
  compareAtPrice?: string | null;
  inventoryItem?: { sku: string };
  optionValues?: Array<{ optionName: string; name: string }>;
}

export interface VariantPlan {
  create: BulkVariant[];
  /** Only variants that differ, and of each only what differs. */
  update: BulkVariant[];
  remove: string[];
  /** The options themselves (Size, Color…) differ, not just their values. */
  optionsDiffer: boolean;
}

const text = (value: string | null | undefined) => (value ?? "").trim();
const amount = (value: string | null | undefined) => (value === null || value === undefined ? null : Number(value));

/** What has to change so Shopify's variants match SATURN's. Pure. */
export function planVariants(
  remote: readonly ShopifyVariantNode[],
  wanted: readonly WantedVariant[],
  removedIds: ReadonlySet<string>,
): VariantPlan {
  const byId = new Map(remote.map((v) => [v.id, v]));
  const claimed = new Set(wanted.flatMap((v) => (v.id ? [v.id] : [])));
  // Created by an earlier try whose answer was lost: SATURN has no id for it yet.
  const bySku = new Map(remote.filter((v) => !claimed.has(v.id) && !removedIds.has(v.id)).map((v) => [text(v.sku), v]));
  const optionNames = (list: ReadonlyArray<{ names: string[] }>) => [...new Set(list.flatMap((v) => v.names))].sort().join("\n");
  const plan: VariantPlan = {
    create: [],
    update: [],
    remove: remote.filter((v) => removedIds.has(v.id) && !claimed.has(v.id)).map((v) => v.id),
    optionsDiffer:
      optionNames(remote.map((v) => ({ names: v.selectedOptions.map((o) => o.name) }))) !==
      optionNames(wanted.map((v) => ({ names: v.optionValues.map((o) => o.optionName) }))),
  };
  for (const v of wanted) {
    const now = v.id ? byId.get(v.id) : bySku.get(text(v.sku));
    if (!now) {
      // Had an id, but Shopify no longer has it: deleted there. The next pull drops it here too.
      if (v.id) continue;
      plan.create.push({
        barcode: v.barcode,
        price: v.price,
        compareAtPrice: v.compareAtPrice,
        inventoryItem: { sku: v.sku },
        optionValues: v.optionValues,
      });
      continue;
    }
    const change: BulkVariant = {};
    if (text(now.sku) !== text(v.sku)) change.inventoryItem = { sku: v.sku };
    if (text(now.barcode) !== text(v.barcode)) change.barcode = v.barcode;
    if (amount(now.price) !== amount(v.price)) change.price = v.price;
    if (amount(now.compareAtPrice) !== amount(v.compareAtPrice)) change.compareAtPrice = v.compareAtPrice;
    const values = v.optionValues.filter((o) => o.name !== "");
    if (values.some((o) => now.selectedOptions.find((x) => x.name === o.optionName)?.value !== o.name)) change.optionValues = values;
    if (Object.keys(change).length > 0) plan.update.push({ id: now.id, ...change });
  }
  return plan;
}

/** An image URL without its query string (Shopify adds ?v=<version>). */
export function imageKey(url: string): string {
  return url.split("?")[0] ?? url;
}

export type PlannedFile = { id: string } | { originalSource: string; contentType: "IMAGE" };

/**
 * The complete media list to give Shopify, or null when nothing changes.
 * Shopify removes whatever the list leaves out, so everything it has stays
 * in, in its place (videos, images SATURN never read), except the images a
 * person removed in SATURN. `url: null` is not an image. Pure.
 */
export function planMedia(
  images: readonly string[],
  existing: ReadonlyArray<{ id: string; url: string | null }>,
  removedUrls: readonly string[],
): PlannedFile[] | null {
  const wanted = [...new Map(images.map((url) => [imageKey(url), url])).entries()];
  const wantedKeys = new Set(wanted.map(([key]) => key));
  const removed = new Set(removedUrls.map(imageKey).filter((key) => !wantedKeys.has(key)));
  const key = (m: { url: string | null }) => (m.url === null ? null : imageKey(m.url));
  const byKey = new Map(existing.flatMap((m) => (m.url === null ? [] : [[imageKey(m.url), m.id] as const])));
  const list: PlannedFile[] = wanted.map(([k, url]) => {
    const id = byKey.get(k);
    return id ? { id } : { originalSource: url, contentType: "IMAGE" };
  });
  const placed = new Set(list.flatMap((f) => ("id" in f ? [f.id] : [])));
  let previous: string | null = null;
  for (const m of existing) {
    const k = key(m);
    if (k !== null && removed.has(k)) continue;
    if (!placed.has(m.id)) {
      const after = previous;
      const at = after === null ? 0 : list.findIndex((f) => "id" in f && f.id === after) + 1;
      list.splice(at, 0, { id: m.id });
      placed.add(m.id);
    }
    previous = m.id;
  }
  const same = list.length === existing.length && list.every((f, i) => "id" in f && f.id === existing[i]!.id);
  return same ? null : list;
}

/**
 * The address of a product SATURN creates. Always the same for one product,
 * so a repeated create finds the first one instead of adding a second.
 */
export function newProductHandle(title: string, productId: string): string {
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80);
  return `${slug || "product"}-${productId.slice(0, 8)}`;
}

export function chunks<T>(list: readonly T[], size = MAX_INPUT_ITEMS): T[][] {
  return Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));
}

export interface ConfirmedProduct {
  id: string;
  updatedAt: string;
}
export type Send = <T>(query: string, variables: Record<string, unknown>) => Promise<T>;

/** One change, done only if Shopify returns the product without errors. */
export async function sendChange(send: Send, query: string, variables: Record<string, unknown>): Promise<ConfirmedProduct> {
  const data = await send<Record<string, { product?: ConfirmedProduct | null; userErrors?: Array<{ message: string }> } | null>>(query, variables);
  const answer = Object.values(data)[0];
  const refused = answer?.userErrors ?? [];
  if (refused.length > 0) {
    throw new ProductNotSentError("push-rejected", `Shopify refused the product: ${refused.map((e) => e.message).join("; ")}`);
  }
  if (!answer?.product?.id) throw new ProductNotSentError("push-rejected", "Shopify did not confirm the product.");
  return answer.product;
}

/** Sends a variant plan. Returns Shopify's last confirmation, or null when nothing had to change. */
export async function sendVariants(send: Send, productId: string, remote: readonly ShopifyVariantNode[], plan: VariantPlan): Promise<ConfirmedProduct | null> {
  let last: ConfirmedProduct | null = null;
  await addOptionValues(send, productId, remote, [...plan.update, ...plan.create]);
  const remove = async () => {
    for (const variantsIds of chunks(plan.remove)) last = await sendChange(send, VARIANTS_DELETE_MUTATION, { productId, variantsIds });
  };
  // Deleted first, so a new variant may take its options; unless that would leave the product empty.
  const emptiesProduct = plan.remove.length === remote.length;
  if (!emptiesProduct) await remove();
  for (const variants of chunks(plan.update)) last = await sendChange(send, VARIANTS_UPDATE_MUTATION, { productId, variants });
  for (const variants of chunks(plan.create)) last = await sendChange(send, VARIANTS_CREATE_MUTATION, { productId, variants });
  if (emptiesProduct) await remove();
  return last;
}

/** Option values (a new size…) must exist before a variant can use them. */
async function addOptionValues(send: Send, productId: string, remote: readonly ShopifyVariantNode[], variants: readonly BulkVariant[]): Promise<void> {
  const used = new Set(remote.flatMap((v) => v.selectedOptions.map((o) => `${o.name}\n${o.value}`)));
  const missing = variants.flatMap((v) => v.optionValues ?? []).filter((o) => o.name !== "" && !used.has(`${o.optionName}\n${o.name}`));
  if (missing.length === 0) return;
  const data = await send<{ product?: { options?: Array<{ id: string; name: string; optionValues: Array<{ name: string }> }> } | null }>(
    PRODUCT_OPTIONS_QUERY,
    { id: productId },
  );
  const options = data.product?.options;
  if (!options) throw new IncompleteVariantsError("the product's options were missing from the answer");
  for (const option of options) {
    const known = new Set(option.optionValues.map((v) => v.name));
    const names = [...new Set(missing.filter((o) => o.optionName === option.name && !known.has(o.name)).map((o) => o.name))];
    for (const values of chunks(names)) {
      await sendChange(send, OPTION_VALUES_MUTATION, { productId, option: { id: option.id }, values: values.map((name) => ({ name })) });
    }
  }
}
