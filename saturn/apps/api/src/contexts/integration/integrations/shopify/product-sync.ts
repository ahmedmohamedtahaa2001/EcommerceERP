import { adminGraphqlUrl } from "./admin-api";
import { withOrg } from "../../../../infrastructure/supabase/with-org";
import { runAsServer } from "../../../../infrastructure/supabase/request-context";
import { writableShops } from "./write-guard";
import { createHash, randomUUID } from "node:crypto";

import { DomainError, normalizeCurrency } from "@saturn/shared";
import { businessCurrencyOf, storeCurrencyOf } from "../../../platform/company/business-currency";
import { isMoneyPushBlockCode, moneyPushBlock } from "./currency-guard";

import type { Pool, PoolClient } from "pg";

import { ShopifyAdminAuthError } from "./admin-auth";
import { AdminTokenManager } from "./admin-token";
import { MATERIAL_SKU_PREFIX, mayPushProductKind, splitReservedSkus } from "./material-guard";
import { ShopifySettingsError } from "./service";
import { mergeVariantPrices, minorToPriceString, priceStringToMinor } from "./price-merge";
import { isSyncLockHeld, tenantSyncLock } from "../../sync/tenant-lock";
import {
  imageKey,
  MAX_INPUT_ITEMS,
  newProductHandle,
  planMedia,
  planVariants,
  PRODUCT_FIELDS_MUTATION,
  sendChange,
  sendVariants,
  type ConfirmedProduct,
  type Send,
  type WantedVariant,
} from "./product-save";
import {
  IncompleteVariantsError,
  ProductNotSentError,
  readAllVariants,
  unsafeToSend,
  VARIANT_PAGE_SIZE,
  type ProductWithVariants,
  type VariantConnection,
  type VariantPage,
} from "./product-variants";
import { ItemProblems } from "../../sync/item-problems";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/**
 * Shopify is the source of truth, so any SKU it holds is taken as it is
 * (spaces, slashes, Arabic letters…). Only control characters, which no
 * one can type or search for, are refused.
 */
// eslint-disable-next-line no-control-regex -- refusing control characters is the point
const SKU_PATTERN = /^[^\u0000-\u001f\u007f]+$/;
const MAX_SKU_LENGTH = 100;
const MAX_PROBLEMS = 200;
const DEFAULT_OPTION = "Title";
const DEFAULT_OPTION_VALUE = "Default Title";
/** A complete listing (which also archives products deleted in Shopify) at least this often. */
const FULL_RECONCILE_MS = 24 * 60 * 60_000;
/** Incremental pulls look this far behind the last pull, for clock skew between Shopify and us. */
const PULL_OVERLAP_MS = 10 * 60_000;

/**
 * One product pull or send at a time per business, on every API server: two
 * sends at once could finish in the wrong order and leave the older edit.
 */
const PRODUCT_LOCK = "saturn-product-sync";

/** For the change history: what this transaction writes from here on is Shopify's value, not a person's. */
async function markShopifyChange(client: PoolClient): Promise<void> {
  await client.query("select set_config('app.change_source', 'shopify', true)");
}

export class ProductSyncBusyError extends DomainError {
  readonly statusCode = 409;
  constructor(message: string) {
    super("shopify-product-sync-busy", message);
  }
}

/** What a person just deleted in SATURN: the only things a send may take out of the store. */
export interface RemovedByPerson {
  variantIds?: readonly string[];
  imageUrls?: readonly string[];
}

export interface SyncProblem {
  code: string;
  shopifyProductId?: string;
  shopifyVariantId?: string;
  sku?: string;
  detail?: string;
}

export interface ProductSyncReport {
  runId: string;
  kind: "full" | "push";
  status: "success" | "failed";
  fetched: number;
  createdProducts: number;
  updatedProducts: number;
  createdVariants: number;
  updatedVariants: number;
  pushed: number;
  archived: number;
  problems: SyncProblem[];
  error: string | null;
  /** Why the product was not sent (`NotSentCode`), when that is known. */
  errorCode?: string | null;
  startedAt: string;
  finishedAt: string;
}

interface ConnectionRow {
  shop_domain: string;
  products_pulled_at: Date | null;
  products_full_at: Date | null;
  /** Shopify products the latest run could not save: retried on the next run. */
  failed_product_ids: string[] | null;
}

export interface ProductSyncOptions {
  /** Force a complete listing (default: only when the last one is over a day old). */
  full?: boolean;
}

/**
 * Whether a run lists the whole catalog, and the Shopify search filter for an
 * incremental one (products changed since the last pull, with overlap).
 */
export function planProductPull(
  marks: { pulledAt: Date | null; fullAt: Date | null },
  now: Date,
  forceFull = false,
  retryProductIds: readonly string[] = [],
): { full: boolean; query: string | null } {
  const full =
    forceFull ||
    marks.pulledAt === null ||
    marks.fullAt === null ||
    now.getTime() - marks.fullAt.getTime() >= FULL_RECONCILE_MS;
  if (full) return { full: true, query: null };
  const since = new Date(marks.pulledAt!.getTime() - PULL_OVERLAP_MS);
  const changed = `updated_at:>='${since.toISOString()}'`;
  // Products the last run failed to save are listed again even if Shopify
  // didn't change them (a fix in SATURN may now let them through).
  const retry = [...new Set(retryProductIds.map(numericShopifyId).filter((id): id is string => id !== null))].slice(0, 50);
  if (retry.length === 0) return { full: false, query: changed };
  return { full: false, query: `(${changed}) OR ${retry.map((id) => `id:${id}`).join(" OR ")}` };
}

/**
 * The product gid a `products/delete` webhook names: its body's `id` is the
 * numeric id ("123") or, rarely, a gid. Anything else → null. Pure.
 */
export function productGidFromWebhook(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const id = numericShopifyId(String(value));
  return id ? `gid://shopify/Product/${id}` : null;
}

/** What to do with a linked product after Shopify said it was deleted. Pure. */
export type DeletedProductAction = "archive" | "already-archived" | "still-in-shopify" | "not-linked";

/**
 * A delete webhook is only a hint: SATURN archives the product only when
 * Shopify itself no longer returns it, so a late or replayed delivery can
 * never archive a product that exists. Archived products are never brought
 * back by the incremental pull (Shopify does not list them), so no separate
 * tombstone is needed. Pure, for tests.
 */
export function deletedProductAction(stillInShopify: boolean, linkedStatus: string | null): DeletedProductAction {
  if (stillInShopify) return "still-in-shopify";
  if (linkedStatus === null) return "not-linked";
  return linkedStatus === "archived" ? "already-archived" : "archive";
}

/** "gid://shopify/Product/123" or "123" → "123"; anything else → null. */
function numericShopifyId(value: string): string | null {
  const match = /(?:^|\/)(\d+)$/.exec(value.trim());
  return match ? match[1]! : null;
}

interface MappedVariant {
  shopifyVariantId: string;
  inventoryItemId: string | null;
  sku: string;
  barcode: string | null;
  priceMinor: number | null;
  compareAtPriceMinor: number | null;
  attributes: Record<string, string>;
}

interface MappedProduct {
  shopifyProductId: string;
  shopifyUpdatedAt: Date;
  /** Hash of the Shopify-side content; compared with the stored hash to detect edits. */
  hash: string;
  status: "draft" | "active" | "archived";
  title: string;
  descriptionEn: string | null;
  category: string | null;
  brand: string | null;
  tags: string[];
  images: string[];
  /** Variants SATURN can hold (a usable SKU). */
  variants: MappedVariant[];
  /** Every variant Shopify has, usable or not: only one missing here was deleted there. */
  allVariantIds: string[];
}

interface ShopifyProductNode extends ProductWithVariants {
  title: string;
  descriptionHtml: string | null;
  vendor: string | null;
  productType: string | null;
  tags: string[];
  status: string;
  media: { nodes: Array<{ id: string; image?: { url: string } | null }> };
}

const PRODUCTS_QUERY = `
  query syncProducts($cursor: String, $q: String) {
    shop { currencyCode }
    products(first: 50, after: $cursor, query: $q) {
      pageInfo { hasNextPage endCursor }
      nodes {
        id title descriptionHtml vendor productType tags status updatedAt
        media(first: 50) { nodes { id ... on MediaImage { image { url } } } }
        variantsCount { count precision }
        variants(first: 100) {
          pageInfo { hasNextPage endCursor }
          nodes {
            id sku barcode price compareAtPrice
            inventoryItem { id }
            selectedOptions { name value }
          }
        }
      }
    }
  }
`;

const PRODUCT_SET_MUTATION = `
  mutation syncProductSet($identifier: ProductSetIdentifiers, $input: ProductSetInput!, $synchronous: Boolean!) {
    productSet(identifier: $identifier, input: $input, synchronous: $synchronous) {
      product {
        id
        updatedAt
      }
      userErrors { field message code }
    }
  }
`;

/** Thin GraphQL call with the same timeout and error mapping as the rest of the module. */
async function graphql<T>(
  shop: string,
  accessToken: string,
  query: string,
  variables: Record<string, unknown>,
  fetchImpl: typeof fetch,
): Promise<T> {
  const response = await fetchImpl(
    adminGraphqlUrl(shop),
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "X-Shopify-Access-Token": accessToken,
      },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(20_000),
    },
  );
  if (response.status === 401 || response.status === 403) {
    throw new ShopifyAdminAuthError(
      `Shopify refused the access token (${response.status}); check its scopes.`,
    );
  }
  if (!response.ok) {
    throw new Error(`Shopify answered HTTP ${response.status}.`);
  }
  const body = (await response.json()) as {
    data?: T;
    errors?: Array<{ message: string }>;
  };
  if (body.errors && body.errors.length > 0) {
    throw new Error(`Shopify: ${body.errors[0]?.message ?? "unknown error"}`);
  }
  if (!body.data) {
    throw new Error("Shopify returned no data.");
  }
  return body.data;
}

function stripHtml(html: string | null): string | null {
  if (!html) return null;
  const text = html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
  return text === "" ? null : text;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function descriptionHtml(product: Pick<ErpProductRow, "description_en">): string {
  return product.description_en ? `<p>${escapeHtml(product.description_en)}</p>` : "";
}

function shopifyStatus(status: string): string {
  return status === "archived" ? "ARCHIVED" : status === "active" ? "ACTIVE" : "DRAFT";
}

/** The options a set of variants uses, with their values, as productSet takes them. */
function productOptions(variants: readonly WantedVariant[]): Array<{ name: string; values: Array<{ name: string }> }> {
  const options = new Map<string, Set<string>>();
  for (const o of variants.flatMap((v) => v.optionValues)) {
    if (!options.has(o.optionName)) options.set(o.optionName, new Set());
    if (o.name !== "") options.get(o.optionName)!.add(o.name);
  }
  return [...options].map(([name, values]) => ({ name, values: [...values].map((value) => ({ name: value })) }));
}

function mapStatus(status: string): MappedProduct["status"] {
  if (status === "ACTIVE") return "active";
  if (status === "ARCHIVED") return "archived";
  return "draft";
}

/** Shopify's price string → minor units, from the digits (no float rounding); blank → null. */
function priceToMinor(price: string | null): number | null {
  return priceStringToMinor(price);
}

/** The product's image URLs, in media order (videos and 3D models are skipped). */
function productImageUrls(node: Pick<ShopifyProductNode, "media">): string[] {
  return node.media.nodes
    .map((m) => m.image?.url ?? null)
    .filter((url): url is string => url !== null);
}

/** For the sync's own summary: variants left out because Shopify has no usable SKU for them. */
export function leftOutNote(problems: readonly SyncProblem[]): string {
  const n = problems.filter((p) => p.code === "missing-sku" || p.code === "invalid-sku").length;
  if (n === 0) return "";
  // The list of problems is capped, so a full one can only give a lower bound.
  return ` · ${problems.length >= MAX_PROBLEMS ? "at least " : ""}${n} variants left out: no usable SKU in Shopify`;
}

/** Shopify product → ERP shape. Variants without a usable SKU are reported, not imported. */
export function mapShopifyProduct(
  node: Omit<ShopifyProductNode, "variants"> & { variants: Pick<VariantConnection, "nodes"> },
  problems: SyncProblem[],
): MappedProduct | null {
  const variants: MappedVariant[] = [];
  for (const variant of node.variants.nodes) {
    const sku = (variant.sku ?? "").trim();
    if (sku === "") {
      problems.push({
        code: "missing-sku",
        shopifyProductId: node.id,
        shopifyVariantId: variant.id,
        detail: `"${node.title}" has a variant without a SKU; it was skipped.`,
      });
      continue;
    }
    if (sku.length > MAX_SKU_LENGTH || !SKU_PATTERN.test(sku)) {
      problems.push({
        code: "invalid-sku",
        shopifyProductId: node.id,
        shopifyVariantId: variant.id,
        sku,
        detail: `"${node.title}" has a SKU longer than ${MAX_SKU_LENGTH} characters or with hidden control characters; it was skipped.`,
      });
      continue;
    }
    const attributes: Record<string, string> = {};
    for (const option of variant.selectedOptions) {
      if (option.value !== DEFAULT_OPTION_VALUE) {
        attributes[option.name] = option.value;
      }
    }
    variants.push({
      shopifyVariantId: variant.id,
      inventoryItemId: variant.inventoryItem?.id ?? null,
      sku,
      barcode: variant.barcode?.trim() || null,
      priceMinor: priceToMinor(variant.price),
      compareAtPriceMinor: priceToMinor(variant.compareAtPrice ?? null),
      attributes,
    });
  }
  if (variants.length === 0) {
    problems.push({
      code: "no-valid-variants",
      shopifyProductId: node.id,
      detail: `"${node.title}" has no variant with a usable SKU; the product was skipped.`,
    });
    return null;
  }
  const content = {
    title: node.title.trim(),
    description: stripHtml(node.descriptionHtml),
    category: node.productType?.trim() || null,
    brand: node.vendor?.trim() || null,
    tags: node.tags ?? [],
    images: productImageUrls(node),
    status: mapStatus(node.status),
    variants: variants.map((v) => ({
      id: v.shopifyVariantId,
      sku: v.sku,
      barcode: v.barcode,
      priceMinor: v.priceMinor,
      attributes: Object.keys(v.attributes).sort().map((k) => [k, v.attributes[k]]),
      // Only when set, so products without one keep the hash they had
      // before compare-at prices were synced.
      ...(v.compareAtPriceMinor !== null ? { compareAtPriceMinor: v.compareAtPriceMinor } : {}),
    })),
  };
  return {
    shopifyProductId: node.id,
    shopifyUpdatedAt: new Date(node.updatedAt),
    hash: createHash("sha256").update(JSON.stringify(content)).digest("hex"),
    status: content.status,
    title: content.title,
    descriptionEn: content.description,
    category: content.category,
    brand: content.brand,
    tags: content.tags,
    images: content.images,
    variants,
    allVariantIds: node.variants.nodes.map((v) => v.id),
  };
}

const PRODUCT_NODE_QUERY = `
  query syncProductNode($id: ID!) {
    shop { currencyCode }
    product(id: $id) {
      id title descriptionHtml vendor productType tags status updatedAt
      media(first: 50) { nodes { id ... on MediaImage { image { url } } } }
      variantsCount { count precision }
      variants(first: ${VARIANT_PAGE_SIZE}) {
        pageInfo { hasNextPage endCursor }
        nodes {
          id sku barcode price compareAtPrice
          inventoryItem { id }
          selectedOptions { name value }
        }
      }
    }
  }
`;

const PRODUCT_VARIANTS_QUERY = `
  query syncProductVariants($id: ID!, $cursor: String!) {
    product(id: $id) {
      updatedAt
      variants(first: ${VARIANT_PAGE_SIZE}, after: $cursor) {
        pageInfo { hasNextPage endCursor }
        nodes {
          id sku barcode price compareAtPrice
          inventoryItem { id }
          selectedOptions { name value }
        }
      }
    }
  }
`;

const PRODUCT_EXISTS_QUERY = `
  query syncProductExists($id: ID!) {
    product(id: $id) { id }
  }
`;

const PRODUCT_MEDIA_QUERY = `
  query syncProductMedia($id: ID!, $cursor: String) {
    product(id: $id) {
      media(first: 250, after: $cursor) {
        pageInfo { hasNextPage endCursor }
        nodes { id ... on MediaImage { image { url } } }
      }
    }
  }
`;

const PRODUCT_DELETE_MUTATION = `
  mutation syncProductDelete($input: ProductDeleteInput!) {
    productDelete(input: $input) {
      deletedProductId
      userErrors { field message }
    }
  }
`;

interface ErpProductRow {
  id: string;
  name_en: string;
  name_ar: string;
  description_en: string | null;
  category: string | null;
  brand: string | null;
  tags: string[];
  images: string[];
  status: string;
  /** simple, bundle, or material (a factory material: never pushed). */
  kind?: string;
}

interface ErpVariantRow {
  id: string;
  product_id: string;
  sku: string;
  barcode: string | null;
  price_minor: number | null;
  compare_at_price_minor: number | null;
  currency: string;
  attributes: Record<string, string>;
}

/**
 * Two-way product sync between the ERP catalog and the connected Shopify
 * store. Links keep both sides keyed by Shopify IDs, so reruns update rather
 * than duplicate. Conflicts resolve by the newer change, and every conflict is
 * reported. Products Shopify no longer lists are archived, never deleted.
 */
/** How far back a failed product keeps being re-read by incremental pulls. */
export const FAILED_PRODUCT_RETRY_WINDOW_MS = 6 * 60 * 60_000;

/**
 * The next "changed since" mark for the product pull. Pure.
 * - all applied: the time this pull started;
 * - some failed: stay where we were (so they are listed again), but never
 *   further back than the retry window, so the re-read stays bounded.
 */
export function nextPullMark(previous: Date | null, startedAt: Date, failed: number): Date {
  if (failed === 0) return startedAt;
  const floor = new Date(startedAt.getTime() - FAILED_PRODUCT_RETRY_WINDOW_MS);
  if (previous === null) return floor;
  return previous.getTime() > floor.getTime() ? previous : floor;
}

export class ShopifyProductSync {
  constructor(
    private readonly pool: Pool,
    private readonly tokens: AdminTokenManager,
    private readonly fetchImpl: typeof fetch = fetch,
    /** Holds one connection for as long as a pull or send runs. */
    private readonly lockPool: Pool = pool,
  ) {}

  /**
   * Records the shop's currency as Shopify reports it, and when. It is never
   * copied to the business currency here: a change made in Shopify shows in
   * the Health Center and stops price pushes until the link is saved again.
   */
  private async recordShopCurrency(tenantId: string, reported: string): Promise<void> {
    const currency = normalizeCurrency(reported);
    if (currency === null) return;
    await withOrg(this.pool, tenantId, async (client) => {
      await client.query(
        `update shopify_connections set shop_currency = $2, shop_currency_seen_at = now()
          where organization_id = $1`,
        [tenantId, currency],
      );
    });
  }

  /**
   * Reconcile with Shopify, then push pending ERP changes.
   *
   * Pulls only products Shopify changed since the last pull, plus a complete
   * listing (which archives products deleted in Shopify) when forced or once
   * a day. Pages are applied as they arrive, so memory stays flat for large
   * catalogs. ERP-side edits are pushed as they happen (`pushProduct`); this
   * run also pushes any linked product edited since its last sync, as a
   * backstop.
   */
  async runFullSync(tenantId: string, options: ProductSyncOptions = {}): Promise<ProductSyncReport> {
    return this.execute(tenantId, "full", async (ctx) => {
      const { shop, token } = ctx;
      const pullStartedAt = new Date();
      const plan = planProductPull(
        { pulledAt: ctx.marks.products_pulled_at, fullAt: ctx.marks.products_full_at },
        pullStartedAt,
        options.full === true,
        ctx.marks.failed_product_ids ?? [],
      );
      let cursor: string | null = null;
      let failed = 0;
      const seen = new Set<string>();
      const items = await new ItemProblems(this.pool, tenantId, { provider: "shopify", entity: "product", operation: "pull" }).begin();
      const pendingPush = new Set<string>();
      for (;;) {
        const data: {
          shop: { currencyCode: string };
          products: {
            pageInfo: { hasNextPage: boolean; endCursor: string | null };
            nodes: ShopifyProductNode[];
          };
        } = await graphql(shop, token, PRODUCTS_QUERY, { cursor, q: plan.query }, this.fetchImpl);
        // Shopify prices are in the shop's own currency; pulled prices keep it.
        const currency = data.shop.currencyCode;
        if (cursor === null) await this.recordShopCurrency(tenantId, currency);
        ctx.report.fetched += data.products.nodes.length;
        for (const node of data.products.nodes) {
          seen.add(node.id);
          try {
            // Every variant first: a list cut short would delete the rest here.
            const mapped = mapShopifyProduct(await this.withAllVariants(shop, token, node), ctx.report.problems);
            if (!mapped) continue;
            const outcome = await this.pullOne(tenantId, mapped, currency, ctx.report.problems, !writableShops()(shop));
            if (outcome.pushProductId) pendingPush.add(outcome.pushProductId);
            ctx.report.createdProducts += outcome.createdProduct ? 1 : 0;
            ctx.report.updatedProducts += outcome.updatedProduct ? 1 : 0;
            ctx.report.createdVariants += outcome.createdVariants;
            ctx.report.updatedVariants += outcome.updatedVariants;
            items.ok(node.id);
          } catch (error) {
            failed += 1;
            items.failed(node.id, error);
            this.addProblem(ctx.report.problems, {
              code: "product-failed",
              shopifyProductId: node.id,
              detail: errorMessage(error),
            });
          }
        }
        if (!data.products.pageInfo.hasNextPage) break;
        const next: string | null = data.products.pageInfo.endCursor;
        // Without this the run would list the first page again, or archive the unread ones.
        if (!next || next === cursor) throw new Error("Shopify's product list could not be read to its end.");
        cursor = next;
      }

      await items.save({ whole: plan.full, seen });
      if (plan.full) {
        ctx.report.archived = await this.archiveUnlisted(tenantId, seen, ctx.report.problems);
      }

      const toPush = await withOrg(this.pool, tenantId, async (client) => {
        const unlinked = await client.query<{ id: string }>(
          `select p.id from products p
            left join shopify_product_links l on l.product_id = p.id
            where l.id is null and p.status <> 'archived' and p.kind <> 'material'`,
        );
        if (plan.full) return unlinked.rows.map((row) => row.id);
        // Not listed in an incremental pull, so pullOne did not compare them:
        // linked products edited in the ERP since their last sync.
        const edited = await client.query<{ product_id: string; shopify_product_id: string }>(
          `select l.product_id, l.shopify_product_id
             from shopify_product_links l
             join products p on p.id = l.product_id and p.organization_id = l.organization_id
            where l.organization_id = $1
              and (p.updated_at > l.synced_at
                   or exists (select 1 from variants v
                               where v.organization_id = l.organization_id
                                 and v.product_id = l.product_id
                                 and v.updated_at > l.synced_at))`,
          [tenantId],
        );
        return [
          ...unlinked.rows.map((row) => row.id),
          ...edited.rows.filter((row) => !seen.has(row.shopify_product_id)).map((row) => row.product_id),
        ];
      });
      // A read-only store is never sent products (new or edited in SATURN).
      if (writableShops()(ctx.shop)) {
        for (const id of new Set([...pendingPush, ...toPush])) {
          try {
            await this.pushOne(ctx, id);
          } catch (error) {
            // This product stays as it is on both sides; the others still go.
            if (!(error instanceof ProductNotSentError || error instanceof IncompleteVariantsError)) throw error;
            this.addProblem(ctx.report.problems, { code: error.code, detail: error.message });
          }
        }
      }

      // Advance the pull mark. A product that failed is listed again by the
      // next runs, but only for a bounded window: one product that always
      // fails must not make every run re-read more and more of the catalog.
      // After that it is retried by the daily full pass.
      const mark = nextPullMark(ctx.marks.products_pulled_at, pullStartedAt, failed);
      await withOrg(this.pool, tenantId, async (client) => {
        await client.query(
          `update shopify_connections
              set products_pulled_at = $2,
                  products_full_at = case when $3 then $4 else products_full_at end
            where organization_id = $1`,
          [tenantId, mark, plan.full, pullStartedAt],
        );
      });
      return ctx;
    });
  }

  /**
   * Queues products a person changed in bulk; the sync's "edits" step sends
   * each one (and the pull meanwhile keeps SATURN's copy). Only linked or
   * pushable products matter; the sender skips the rest.
   */
  async queueEdits(tenantId: string, productIds: readonly string[], by: string | null): Promise<void> {
    if (productIds.length === 0 || !(await this.isConnected(tenantId))) return;
    // The queue is written by the server: members have no insert right on it.
    await runAsServer(() =>
      withOrg(this.pool, tenantId, (client) =>
        client.query(
          `insert into shopify_pending_writes (organization_id, kind, entity_id, requested_by)
           select $1, 'product', p.id, $3
             from products p
            where p.organization_id = $1 and p.id = any($2::uuid[]) and p.kind <> 'material'
           on conflict (organization_id, kind, entity_id) where done_at is null and kind <> 'stock'
           do update set status = 'pending', attempts = 0, next_attempt_at = null, requested_by = excluded.requested_by`,
          [tenantId, productIds, by],
        ),
      ),
    );
  }

  /**
   * Notes that a product is about to be saved, before it is: if the server
   * stops at any moment after that, the edit is still sent, and until then no
   * pull overwrites it. `pushOrQueue` closes the note. The returned function
   * takes it back when the save itself was refused.
   */
  async noteEdit(tenantId: string, productId: string, by: string | null, removed: RemovedByPerson = {}): Promise<() => Promise<void>> {
    const nothing = async () => undefined;
    if (!UUID.test(productId) || !(await this.isConnected(tenantId))) return nothing;
    return runAsServer(() =>
      withOrg(this.pool, tenantId, async (client) => {
        const product = await client.query<{ name_en: string }>(
          `select name_en from products where organization_id = $1 and id = $2 and kind <> 'material'`,
          [tenantId, productId],
        );
        if (!product.rows[0]) return nothing;
        const detail = {
          handle: newProductHandle(product.rows[0].name_en, productId),
          removed_variant_ids: removed.variantIds ?? [],
          removed_image_urls: removed.imageUrls ?? [],
        };
        // One open row per product. A newer save revives a failed one and keeps
        // the deletions the earlier saves asked for. The queue leaves it alone
        // for a moment, because the save sends it itself.
        const note = await client.query<{ id: string; version: string; created: boolean }>(
          `insert into shopify_pending_writes as w (organization_id, kind, entity_id, requested_by, detail, next_attempt_at)
           values ($1, 'product', $2, $3, $4::jsonb, now() + interval '2 minutes')
           on conflict (organization_id, kind, entity_id) where done_at is null and kind <> 'stock'
           do update set requested_by = excluded.requested_by, status = 'pending', attempts = 0,
                         next_attempt_at = excluded.next_attempt_at,
                         detail = excluded.detail || w.detail || jsonb_build_object(
                           'removed_variant_ids', coalesce(w.detail -> 'removed_variant_ids', '[]'::jsonb) || (excluded.detail -> 'removed_variant_ids'),
                           'removed_image_urls', coalesce(w.detail -> 'removed_image_urls', '[]'::jsonb) || (excluded.detail -> 'removed_image_urls'))
           returning id, xmin::text as version, xmax = 0 as created`,
          [tenantId, productId, by, JSON.stringify(detail)],
        );
        const { id, version, created } = note.rows[0]!;
        if (!created) return nothing;
        return async () => {
          await runAsServer(() =>
            withOrg(this.pool, tenantId, (c) =>
              c.query(`delete from shopify_pending_writes where organization_id = $1 and id = $2 and xmin::text = $3`, [tenantId, id, version]),
            ),
          );
        };
      }),
    );
  }

  /**
   * Sends a product a person just saved. The edit is written to the queue
   * first; if it can't go (a sync is running, Shopify is down, the variant
   * list isn't complete, Shopify refuses it…) it stays there with the reason
   * and the sync's "edits" step sends it, so it is never lost and never
   * overwritten by the pull.
   *
   * `removed`: the Shopify variants and images this person just deleted in
   * SATURN, the only ones that may disappear from the store. Kept with the edit.
   */
  async pushOrQueue(
    tenantId: string,
    productId: string,
    by: string | null,
    removed: RemovedByPerson = {},
  ): Promise<ProductSyncReport | null> {
    if (!(await this.isConnected(tenantId))) return null;
    await this.noteEdit(tenantId, productId, by, removed);
    const noted = await this.openEdit(tenantId, productId);
    let report: ProductSyncReport | null = null;
    let failure: { code: string | null; message: string } | null = null;
    try {
      report = await this.pushProduct(tenantId, productId, removed);
      if (report?.status === "failed") {
        failure = { code: report.errorCode ?? null, message: report.error ?? "Shopify refused the product." };
      }
      // Refused for its currency: not sent, so it is never closed as if there was nothing to send.
      const blocked = report?.problems.find((p) => isMoneyPushBlockCode(p.code));
      if (blocked) failure = { code: blocked.code, message: blocked.detail ?? "Not sent: currency." };
    } catch (error) {
      failure = { code: error instanceof ProductSyncBusyError ? error.code : null, message: errorMessage(error) };
    }
    if (failure !== null) {
      const { code, message } = failure;
      await runAsServer(() =>
        withOrg(this.pool, tenantId, (client) =>
          client.query(
            `update shopify_pending_writes
                set last_error = $3, last_attempt_at = now(), status = 'pending', attempts = 0, next_attempt_at = null,
                    detail = detail || jsonb_build_object('code', $4::text)
              where organization_id = $1 and kind = 'product' and entity_id = $2 and done_at is null`,
            [tenantId, productId, message.slice(0, 500), code],
          ),
        ),
      );
    } else if (noted && !report?.pushed) {
      // Nothing to send (a factory material, a new product without a variant yet…).
      await this.closeEdit(tenantId, noted, "skipped");
    }
    return report;
  }

  /** Push one ERP product (create, update or archive) to Shopify. */
  async pushProduct(
    tenantId: string,
    productId: string,
    removed: RemovedByPerson = {},
  ): Promise<ProductSyncReport | null> {
    if (!(await this.isConnected(tenantId))) return null;
    return this.execute(tenantId, "push", async (ctx) => {
      await this.pushOne(ctx, productId, removed);
      return ctx;
    });
  }

  /** The product's edit still waiting for Shopify, with its row version (`xmin`). */
  private openEdit(tenantId: string, productId: string): Promise<OpenEdit | null> {
    return runAsServer(() =>
      withOrg(this.pool, tenantId, async (client) => {
        const r = await client.query<OpenEdit>(
          `select id, xmin::text as version, detail from shopify_pending_writes
            where organization_id = $1 and kind = 'product' and entity_id = $2 and done_at is null`,
          [tenantId, productId],
        );
        return r.rows[0] ?? null;
      }),
    );
  }

  /**
   * Shopify confirmed the product: its waiting edit is done. Only if nobody
   * saved the product again meanwhile (the row's version moved): that newer
   * save may not be in what was sent, so it stays waiting.
   */
  private closeEdit(tenantId: string, edit: OpenEdit, status: "succeeded" | "skipped" = "succeeded"): Promise<unknown> {
    return runAsServer(() =>
      withOrg(this.pool, tenantId, (client) =>
        client.query(
          `update shopify_pending_writes
              set done_at = now(), status = $4, last_error = null, last_attempt_at = now()
            where organization_id = $1 and id = $2 and done_at is null and xmin::text = $3`,
          [tenantId, edit.id, edit.version, status],
        ),
      ),
    );
  }

  /** The product with its complete variant list; throws when it can't be read to the end. */
  private async withAllVariants(shop: string, token: string, node: ShopifyProductNode): Promise<ShopifyProductNode> {
    const nodes = await readAllVariants(node, async (id, cursor) => {
      const page = await graphql<{ product: VariantPage }>(shop, token, PRODUCT_VARIANTS_QUERY, { id, cursor }, this.fetchImpl);
      return page.product;
    });
    return { ...node, variants: { ...node.variants, nodes } };
  }

  /** One product as Shopify has it now, all variants included; null when it isn't there. */
  private async readProduct(
    ctx: RunContext,
    shopifyProductId: string,
  ): Promise<{ node: ShopifyProductNode; currency: string | null } | null> {
    const data = await graphql<{ shop?: { currencyCode: string }; product?: ShopifyProductNode | null }>(
      ctx.shop,
      ctx.token,
      PRODUCT_NODE_QUERY,
      { id: shopifyProductId },
      this.fetchImpl,
    );
    if (data.product === undefined) throw new IncompleteVariantsError("the product was missing from the answer");
    if (data.product === null) return null;
    return { node: await this.withAllVariants(ctx.shop, ctx.token, data.product), currency: data.shop?.currencyCode ?? null };
  }

  async listRuns(tenantId: string, limit = 20): Promise<ProductSyncReport[]> {
    return withOrg(this.pool, tenantId, async (client) => {
      const r = await client.query(
        `select id, status, fetched, created_products, updated_products,
                created_variants, updated_variants, problems, error,
                started_at, finished_at
           from shopify_product_syncs
          where organization_id = $1
          order by started_at desc
          limit $2`,
        [tenantId, limit],
      );
      return r.rows.map((row) => ({
        runId: row.id,
        kind: "full" as const,
        status: row.status,
        fetched: row.fetched,
        createdProducts: row.created_products,
        updatedProducts: row.updated_products,
        createdVariants: row.created_variants,
        updatedVariants: row.updated_variants,
        pushed: 0,
        archived: 0,
        problems: row.problems,
        error: row.error,
        startedAt: new Date(row.started_at).toISOString(),
        finishedAt: new Date(row.finished_at).toISOString(),
      }));
    });
  }

  private async isConnected(tenantId: string): Promise<boolean> {
    return withOrg(this.pool, tenantId, async (client) => {
      const r = await client.query(
        `select 1 from shopify_connections
          where organization_id = $1 and active and auth_type is not null`,
        [tenantId],
      );
      return (r.rowCount ?? 0) > 0;
    });
  }

  private addProblem(problems: SyncProblem[], problem: SyncProblem): void {
    if (problems.length < MAX_PROBLEMS) problems.push(problem);
  }

  private async execute(
    tenantId: string,
    kind: "full" | "push",
    work: (ctx: RunContext) => Promise<RunContext>,
  ): Promise<ProductSyncReport> {
    const report = await tenantSyncLock(this.lockPool, PRODUCT_LOCK)(tenantId, () => this.executeLocked(tenantId, kind, work));
    if (report === null) throw new ProductSyncBusyError("A Shopify product sync is already running.");
    return report;
  }

  private async executeLocked(
    tenantId: string,
    kind: "full" | "push",
    work: (ctx: RunContext) => Promise<RunContext>,
  ): Promise<ProductSyncReport> {
    const runId = randomUUID();
    const startedAt = new Date();
    const report = emptyReport(runId, kind, startedAt);
    try {
      await withOrg(this.pool, tenantId, async (client) => {
        await client.query(
          `insert into shopify_product_syncs (id, organization_id, status, started_at, finished_at)
           values ($1, $2, 'running', $3, $3)`,
          [runId, tenantId, startedAt],
        );
      });
      const connection = await this.loadConnection(tenantId);
      const token = await this.tokens.getAccessToken(tenantId);
      const ctx: RunContext = { tenantId, shop: connection.shop_domain, token, report, marks: connection };
      await work(ctx);
      report.status = "success";
    } catch (error) {
      report.status = "failed";
      report.error = errorMessage(error);
      if (error instanceof ProductNotSentError || error instanceof IncompleteVariantsError) {
        report.errorCode = error.code;
        this.addProblem(report.problems, { code: error.code, detail: error.message });
      }
    } finally {
      report.finishedAt = new Date().toISOString();
      await withOrg(this.pool, tenantId, async (client) => {
        await client.query(
          `update shopify_product_syncs
              set status = $2, fetched = $3, created_products = $4, updated_products = $5,
                  created_variants = $6, updated_variants = $7, problems = $8::jsonb,
                  error = $9, finished_at = now()
            where id = $1`,
          [
            runId,
            report.status,
            report.fetched,
            report.createdProducts,
            report.updatedProducts,
            report.createdVariants,
            report.updatedVariants,
            JSON.stringify(report.problems),
            report.error,
          ],
        );
      });
    }
    return report;
  }

  private async loadConnection(tenantId: string): Promise<ConnectionRow> {
    const row = await withOrg(this.pool, tenantId, async (client) => {
      const r = await client.query<ConnectionRow>(
        `select c.shop_domain, c.products_pulled_at, c.products_full_at,
                (select array_agg(distinct p ->> 'shopifyProductId')
                   from (select s.problems from shopify_product_syncs s
                          -- The last complete run that read products (not a single product being sent), and what broke off after it.
                          where s.organization_id = c.organization_id and s.status <> 'running' and s.fetched > 0
                            and s.started_at >= coalesce((select max(g.started_at) from shopify_product_syncs g
                              where g.organization_id = c.organization_id and g.status = 'success' and g.fetched > 0), '-infinity')) last,
                        jsonb_array_elements(last.problems) p
                  where p ->> 'code' = 'product-failed' and p ? 'shopifyProductId') as failed_product_ids
           from shopify_connections c
          where c.organization_id = $1 and c.active and c.auth_type is not null`,
        [tenantId],
      );
      return r.rows[0] ?? null;
    });
    if (!row) {
      throw new ShopifySettingsError("The Shopify store is not connected.");
    }
    return row;
  }

  /** Brings one Shopify product into the ERP. Returns the ERP product id if an ERP-side change must be pushed. */
  private async pullOne(
    tenantId: string,
    mapped: MappedProduct,
    currency: string,
    problems: SyncProblem[],
    /**
     * A read-only store is never sent products, and people's edits reached it
     * in the "edits" step before this pull: Shopify's copy is the truth.
     */
    shopifyWins = false,
  ): Promise<{
    pushProductId: string | null;
    createdProduct: boolean;
    updatedProduct: boolean;
    createdVariants: number;
    updatedVariants: number;
  }> {
    const { usable, reserved } = splitReservedSkus(mapped.variants);
    for (const v of reserved) {
      this.addProblem(problems, {
        code: "sku-reserved-for-materials",
        shopifyProductId: mapped.shopifyProductId,
        sku: v.sku,
        detail: `SKUs starting with ${MATERIAL_SKU_PREFIX} are kept for factory materials, so this Shopify variant was not brought in.`,
      });
    }
    if (reserved.length > 0) mapped = { ...mapped, variants: usable };
    return withOrg(this.pool, tenantId, async (client) => {
      const result = {
        pushProductId: null as string | null,
        createdProduct: false,
        updatedProduct: false,
        createdVariants: 0,
        updatedVariants: 0,
      };
      const now = new Date();
      const link = await client.query<{
        id: string;
        product_id: string;
        synced_at: Date;
        shopify_hash: string | null;
      }>(
        `select id, product_id, synced_at, shopify_hash from shopify_product_links
          where organization_id = $1 and shopify_product_id = $2`,
        [tenantId, mapped.shopifyProductId],
      );

      if (link.rows.length === 0) {
        // Not linked yet: adopt an ERP product (not linked to another Shopify
        // product) that already uses one of these SKUs, otherwise create one.
        // A SKU another linked product holds skips only that variant, never
        // the whole product.
        const skus = mapped.variants.map((variant) => variant.sku);
        const existing = await client.query<{ product_id: string }>(
          `select v.product_id
             from variants v
            where v.organization_id = $1 and v.sku = any($2::text[])
              and not exists (select 1 from shopify_product_links l
                               where l.organization_id = v.organization_id and l.product_id = v.product_id)
            order by v.created_at
            limit 1`,
          [tenantId, skus],
        );
        const hit = existing.rows[0];
        let productId: string;
        if (hit) {
          productId = hit.product_id;
          await this.applyFromShopify(client, tenantId, productId, mapped, currency, now, problems, result);
          result.updatedProduct = true;
        } else {
          productId = await this.insertProduct(client, tenantId, mapped, now);
          await this.applyVariants(client, tenantId, productId, mapped, currency, now, problems, result);
          if (result.createdVariants + result.updatedVariants === 0) {
            // Every SKU belongs to other linked products: nothing to keep.
            await client.query(`delete from products where organization_id = $1 and id = $2`, [tenantId, productId]);
            this.addProblem(problems, {
              code: "sku-linked-elsewhere",
              shopifyProductId: mapped.shopifyProductId,
              detail: `Every SKU of "${mapped.title}" already belongs to another linked product.`,
            });
            return result;
          }
          result.createdProduct = true;
        }
        await client.query(
          `insert into shopify_product_links (id, organization_id, product_id, shopify_product_id, shopify_updated_at, shopify_hash, synced_at)
           values ($1, $2, $3, $4, $5, $6, $7)`,
          [randomUUID(), tenantId, productId, mapped.shopifyProductId, mapped.shopifyUpdatedAt, mapped.hash, now],
        );
        return result;
      }

      const productId = link.rows[0]!.product_id;
      const syncedAt = link.rows[0]!.synced_at;
      const waiting = await client.query<Pick<OpenEdit, "detail">>(
        `select detail from shopify_pending_writes
          where organization_id = $1 and kind = 'product' and entity_id = $2 and done_at is null`,
        [tenantId, productId],
      );
      if (waiting.rows[0]) {
        // A person's edit is still on its way to Shopify: keep it, but take
        // the prices Shopify changed that the person did not, so sending the
        // edit never undoes a newer price set in Shopify.
        await this.takeShopifyPrices(client, tenantId, productId, mapped);
        // The same variants as Shopify, or the edit could never be sent.
        await this.matchVariantList(client, tenantId, productId, mapped, removedVariants(waiting.rows[0]), currency, problems, result);
        this.addProblem(problems, {
          code: "edit-waiting",
          shopifyProductId: mapped.shopifyProductId,
          detail: `"${mapped.title}" was edited in SATURN and is waiting to be sent to Shopify; Shopify's copy was not applied.`,
        });
        return result;
      }
      const changes = await client.query<{ erp_changed_at: Date | null }>(
        `select greatest(
                  (select updated_at from products where id = $1 and organization_id = $2),
                  (select max(updated_at) from variants where product_id = $1 and organization_id = $2)
                ) as erp_changed_at`,
        [productId, tenantId],
      );
      const erpChangedAt = changes.rows[0]?.erp_changed_at ?? null;
      const erpChanged = erpChangedAt !== null && erpChangedAt > syncedAt;
      const shopifyChanged = link.rows[0]!.shopify_hash !== mapped.hash;

      if (shopifyChanged && erpChanged) {
        if (shopifyWins || mapped.shopifyUpdatedAt >= erpChangedAt!) {
          this.addProblem(problems, {
            code: "conflict",
            shopifyProductId: mapped.shopifyProductId,
            detail: shopifyWins
              ? "Both sides changed; Shopify's copy was applied to SATURN (the store is read-only)."
              : "Both sides changed; the Shopify edit is newer and was applied to the ERP.",
          });
          await this.applyFromShopify(client, tenantId, productId, mapped, currency, now, problems, result);
          result.updatedProduct = true;
        } else {
          // Prices merge field by field: Shopify's new price survives a
          // newer SATURN edit to something else (a tag, the title).
          await this.takeShopifyPrices(client, tenantId, productId, mapped);
          this.addProblem(problems, {
            code: "conflict",
            shopifyProductId: mapped.shopifyProductId,
            detail: "Both sides changed; the ERP edit is newer and will be pushed to Shopify.",
          });
          result.pushProductId = productId;
        }
      } else if (shopifyChanged) {
        await this.applyFromShopify(client, tenantId, productId, mapped, currency, now, problems, result);
        result.updatedProduct = true;
      } else if (erpChanged) {
        result.pushProductId = productId;
      }
      return result;
    });
  }

  private async insertProduct(
    client: PoolClient,
    tenantId: string,
    mapped: MappedProduct,
    now: Date,
  ): Promise<string> {
    const r = await client.query<{ id: string }>(
      `insert into products (id, organization_id, kind, name_ar, name_en, description_en, category, brand,
                             tags, images, status, created_at, updated_at, is_hazardous)
       values ($1, $2, 'simple', $3, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9, $10, $10, false)
       returning id`,
      [
        randomUUID(),
        tenantId,
        mapped.title,
        mapped.descriptionEn,
        mapped.category,
        mapped.brand,
        JSON.stringify(mapped.tags),
        JSON.stringify(mapped.images),
        mapped.status,
        now,
      ],
    );
    return r.rows[0]!.id;
  }

  private async applyFromShopify(
    client: PoolClient,
    tenantId: string,
    productId: string,
    mapped: MappedProduct,
    currency: string,
    now: Date,
    problems: SyncProblem[],
    result: { createdVariants: number; updatedVariants: number },
  ): Promise<void> {
    await markShopifyChange(client);
    await client.query(
      `update products
          set name_en = $3, name_ar = $3, description_en = $4, category = $5, brand = $6,
              tags = $7::jsonb, images = $8::jsonb, status = $9, updated_at = $10
        where id = $2 and organization_id = $1`,
      [
        tenantId,
        productId,
        mapped.title,
        mapped.descriptionEn,
        mapped.category,
        mapped.brand,
        JSON.stringify(mapped.tags),
        JSON.stringify(mapped.images),
        mapped.status,
        now,
      ],
    );
    await client.query(
      `update shopify_product_links
          set shopify_updated_at = $3, shopify_hash = $4, synced_at = $5
        where organization_id = $1 and product_id = $2`,
      [tenantId, productId, mapped.shopifyUpdatedAt, mapped.hash, now],
    );
    await this.applyVariants(client, tenantId, productId, mapped, currency, now, problems, result);
  }

  private async applyVariants(
    client: PoolClient,
    tenantId: string,
    productId: string,
    mapped: MappedProduct,
    currency: string,
    now: Date,
    problems: SyncProblem[],
    result: { createdVariants: number; updatedVariants: number },
  ): Promise<void> {
    await markShopifyChange(client);
    for (const variant of mapped.variants) {
      // One variant that can't be saved must not drop the whole product (and
      // with it every other SKU's update): it is reported and skipped.
      await client.query("savepoint shopify_variant");
      try {
        await this.applyVariant(client, tenantId, productId, mapped, variant, currency, now, problems, result);
        await client.query("release savepoint shopify_variant");
      } catch (error) {
        await client.query("rollback to savepoint shopify_variant");
        this.addProblem(problems, {
          code: "variant-failed",
          shopifyVariantId: variant.shopifyVariantId,
          sku: variant.sku,
          detail: error instanceof Error ? error.message : String(error),
        });
      }
    }
    await this.removeVariantsGoneFromShopify(client, tenantId, productId, mapped, problems);
    // SATURN now holds Shopify's prices: that is the agreed price baseline.
    await client.query(
      `update shopify_variant_links l
          set synced_price_minor = v.price_minor,
              synced_compare_at_minor = v.compare_at_price_minor,
              prices_synced_at = $4
         from variants v
        where l.organization_id = $1 and v.organization_id = $1 and v.id = l.variant_id
          and v.product_id = $2 and l.shopify_variant_id = any($3::text[])`,
      [tenantId, productId, mapped.variants.map((v) => v.shopifyVariantId), now],
    );
  }

  /**
   * Takes into SATURN each price (and compare-at price) Shopify changed that
   * nobody changed in SATURN since the last agreement (`mergeVariantPrices`).
   * A price a person changed in SATURN is left alone, to be sent.
   */
  private async takeShopifyPrices(
    client: PoolClient,
    tenantId: string,
    productId: string,
    mapped: MappedProduct,
  ): Promise<void> {
    await markShopifyChange(client);
    const rows = await client.query<{
      variant_id: string;
      shopify_variant_id: string;
      price_minor: number | null;
      compare_at_price_minor: number | null;
      synced_price_minor: number | null;
      synced_compare_at_minor: number | null;
      prices_synced_at: Date | null;
    }>(
      `select v.id as variant_id, l.shopify_variant_id, v.price_minor, v.compare_at_price_minor,
              l.synced_price_minor, l.synced_compare_at_minor, l.prices_synced_at
         from shopify_variant_links l
         join variants v on v.id = l.variant_id and v.organization_id = l.organization_id
        where l.organization_id = $1 and v.product_id = $2`,
      [tenantId, productId],
    );
    for (const row of rows.rows) {
      const remote = mapped.variants.find((v) => v.shopifyVariantId === row.shopify_variant_id);
      if (!remote) continue;
      const shopify = { priceMinor: remote.priceMinor, compareAtPriceMinor: remote.compareAtPriceMinor };
      const merged = mergeVariantPrices(
        { priceMinor: row.price_minor, compareAtPriceMinor: row.compare_at_price_minor },
        row.prices_synced_at === null
          ? undefined
          : { priceMinor: row.synced_price_minor, compareAtPriceMinor: row.synced_compare_at_minor },
        shopify,
      );
      if (merged === null) continue;
      // updated_at is left alone: this is Shopify's value, not a SATURN edit.
      await client.query(
        `update variants set price_minor = $3, compare_at_price_minor = $4
          where organization_id = $1 and id = $2`,
        [tenantId, row.variant_id, merged.priceMinor, merged.compareAtPriceMinor],
      );
      // Where SATURN now equals Shopify, both sides agree again.
      await client.query(
        `update shopify_variant_links
            set synced_price_minor = case when $3::int is not distinct from $5::int then $5 else synced_price_minor end,
                synced_compare_at_minor = case when $4::int is not distinct from $6::int then $6 else synced_compare_at_minor end
          where organization_id = $1 and variant_id = $2`,
        [tenantId, row.variant_id, merged.priceMinor, merged.compareAtPriceMinor, shopify.priceMinor, shopify.compareAtPriceMinor],
      );
    }
  }

  private async applyVariant(
    client: PoolClient,
    tenantId: string,
    productId: string,
    mapped: MappedProduct,
    variant: MappedProduct["variants"][number],
    currency: string,
    now: Date,
    problems: SyncProblem[],
    result: { createdVariants: number; updatedVariants: number },
  ): Promise<void> {
    {
      const byShopify = await client.query<{ id: string; product_id: string }>(
        `select v.id, v.product_id from shopify_variant_links l
           join variants v on v.id = l.variant_id
          where l.organization_id = $1 and l.shopify_variant_id = $2`,
        [tenantId, variant.shopifyVariantId],
      );
      if (byShopify.rows.length > 0) {
        const row = byShopify.rows[0]!;
        // Shopify renamed this SKU to one another SATURN variant still holds.
        const holder = await client.query<{ id: string }>(
          `select id, product_id from variants where organization_id = $1 and sku = $2 and id <> $3`,
          [tenantId, variant.sku, row.id],
        );
        if (holder.rows[0]) {
          this.addProblem(problems, {
            code: "sku-taken",
            shopifyVariantId: variant.shopifyVariantId,
            sku: variant.sku,
            detail: "Shopify renamed this variant's SKU to one another SATURN variant still uses.",
          });
          return;
        }
        await client.query(
          `update variants
              set sku = $3, barcode = $4, price_minor = $5, currency = $6,
                  attributes = $7::jsonb, updated_at = $8, compare_at_price_minor = $9
            where id = $2 and organization_id = $1`,
          [tenantId, row.id, variant.sku, variant.barcode, variant.priceMinor, currency, JSON.stringify(variant.attributes), now, variant.compareAtPriceMinor],
        );
        await client.query(
          `update shopify_variant_links set inventory_item_id = $3, synced_at = $4
            where organization_id = $1 and variant_id = $2`,
          [tenantId, row.id, variant.inventoryItemId, now],
        );
        result.updatedVariants += 1;
        return;
      }

      const bySku = await client.query<ErpVariantRow>(
        `select id, product_id, sku, barcode, price_minor, compare_at_price_minor, currency, attributes
           from variants where organization_id = $1 and sku = $2`,
        [tenantId, variant.sku],
      );
      const sameSku = bySku.rows[0];
      if (sameSku && sameSku.product_id !== productId && (await this.isOrderPlaceholder(client, tenantId, sameSku.product_id))) {
        // An order named this SKU before its product reached SATURN, so it was
        // filed under a placeholder. Move it (with its orders and stock) into
        // the real product, and drop the placeholder once it is empty.
        await client.query(
          `update variants
              set product_id = $3, barcode = $4, price_minor = $5, currency = $6, attributes = $7::jsonb,
                  updated_at = $8, compare_at_price_minor = $9
            where id = $2 and organization_id = $1`,
          [tenantId, sameSku.id, productId, variant.barcode, variant.priceMinor, currency, JSON.stringify(variant.attributes), now, variant.compareAtPriceMinor],
        );
        await client.query(
          `insert into shopify_variant_links (id, organization_id, variant_id, shopify_variant_id, inventory_item_id, synced_at)
           values ($1, $2, $3, $4, $5, $6)`,
          [randomUUID(), tenantId, sameSku.id, variant.shopifyVariantId, variant.inventoryItemId, now],
        );
        await client.query("savepoint placeholder_gone");
        try {
          await client.query(
            `delete from products p
              where p.organization_id = $1 and p.id = $2
                and not exists (select 1 from variants v where v.organization_id = $1 and v.product_id = p.id)`,
            [tenantId, sameSku.product_id],
          );
          await client.query("release savepoint placeholder_gone");
        } catch (error) {
          // Something else still points at the empty placeholder: keep it.
          await client.query("rollback to savepoint placeholder_gone");
          if ((error as { code?: string }).code !== "23503") throw error;
        }
        result.updatedVariants += 1;
        return;
      }
      if (sameSku && sameSku.product_id !== productId) {
        this.addProblem(problems, {
          code: "sku-taken",
          shopifyVariantId: variant.shopifyVariantId,
          sku: variant.sku,
          detail: "This SKU already belongs to a different ERP product.",
        });
        return;
      }
      if (sameSku) {
        const linked = await client.query<{ shopify_variant_id: string }>(
          `select shopify_variant_id from shopify_variant_links where organization_id = $1 and variant_id = $2`,
          [tenantId, sameSku.id],
        );
        const linkedTo = linked.rows[0]?.shopify_variant_id;
        const linkState = linkedTo && linkedTo !== variant.shopifyVariantId ? otherLinkState(mapped, linkedTo, variant.sku) : "none";
        if (linkState === "duplicate") {
          // Two Shopify variants share one SKU: SATURN keeps the first link.
          this.addProblem(problems, {
            code: "duplicate-sku-in-shopify",
            shopifyVariantId: variant.shopifyVariantId,
            sku: variant.sku,
            detail: "Another Shopify variant already uses this SKU; give each variant its own SKU in Shopify.",
          });
          return;
        }
        if (linkState === "renamed") {
          // SKUs moved between variants in Shopify: the linked variant takes
          // its new SKU in this run, and this one is added on the next sync.
          this.addProblem(problems, {
            code: "sku-moving",
            shopifyVariantId: variant.shopifyVariantId,
            sku: variant.sku,
            detail: "This SKU moved between variants in Shopify; it is finished on the next sync.",
          });
          return;
        }
        // Otherwise the SATURN variant was linked to a Shopify variant that
        // was deleted and re-created with the same SKU: move the link over.
        await client.query(
          `update variants
              set barcode = $3, price_minor = $4, currency = $5, attributes = $6::jsonb, updated_at = $7,
                  compare_at_price_minor = $8
            where id = $2 and organization_id = $1`,
          [tenantId, sameSku.id, variant.barcode, variant.priceMinor, currency, JSON.stringify(variant.attributes), now, variant.compareAtPriceMinor],
        );
        await client.query(
          `insert into shopify_variant_links (id, organization_id, variant_id, shopify_variant_id, inventory_item_id, synced_at)
           values ($1, $2, $3, $4, $5, $6)
           on conflict (organization_id, variant_id)
           do update set shopify_variant_id = excluded.shopify_variant_id,
                         inventory_item_id = excluded.inventory_item_id,
                         synced_at = excluded.synced_at`,
          [randomUUID(), tenantId, sameSku.id, variant.shopifyVariantId, variant.inventoryItemId, now],
        );
        result.updatedVariants += 1;
        return;
      }

      const inserted = await client.query<{ id: string }>(
        `insert into variants (id, organization_id, product_id, sku, barcode, dimensions, price_minor, currency,
                               attributes, images, created_at, updated_at, compare_at_price_minor)
         values ($1, $2, $3, $4, $5, '{}'::jsonb, $6, $7, $8::jsonb, '[]'::jsonb, $9, $9, $10)
         returning id`,
        [randomUUID(), tenantId, productId, variant.sku, variant.barcode, variant.priceMinor, currency, JSON.stringify(variant.attributes), now, variant.compareAtPriceMinor],
      );
      await client.query(
        `insert into shopify_variant_links (id, organization_id, variant_id, shopify_variant_id, inventory_item_id, synced_at)
         values ($1, $2, $3, $4, $5, $6)`,
        [randomUUID(), tenantId, inserted.rows[0]!.id, variant.shopifyVariantId, variant.inventoryItemId, now],
      );
      result.createdVariants += 1;
    }
  }

  /**
   * While a person's edit waits: brings in the variants Shopify has and
   * SATURN doesn't, and drops the ones deleted in Shopify, without touching
   * the values the person edited. Variants they deleted stay deleted.
   */
  private async matchVariantList(
    client: PoolClient,
    tenantId: string,
    productId: string,
    mapped: MappedProduct,
    removed: ReadonlySet<string>,
    currency: string,
    problems: SyncProblem[],
    result: { createdVariants: number; updatedVariants: number },
  ): Promise<void> {
    const now = new Date();
    const known = await client.query<{ sku: string; shopify_variant_id: string | null }>(
      `select v.sku, l.shopify_variant_id from variants v
         left join shopify_variant_links l on l.organization_id = v.organization_id and l.variant_id = v.id
        where v.organization_id = $1 and v.product_id = $2`,
      [tenantId, productId],
    );
    const linked = new Set(known.rows.map((row) => row.shopify_variant_id));
    const missing = mapped.variants.filter((v) => !linked.has(v.shopifyVariantId) && !removed.has(v.shopifyVariantId));
    const added: MappedVariant[] = [];
    for (const variant of missing) {
      const same = known.rows.find((row) => row.sku === variant.sku);
      if (!same) {
        added.push(variant);
      } else if (same.shopify_variant_id === null || !mapped.allVariantIds.includes(same.shopify_variant_id)) {
        // The same variant on both sides, not linked yet (or re-created in
        // Shopify): link it and keep SATURN's values.
        await client.query(
          `insert into shopify_variant_links (id, organization_id, variant_id, shopify_variant_id, inventory_item_id, synced_at)
           select $1, $2, v.id, $4, $5, $6 from variants v
            where v.organization_id = $2 and v.product_id = $3 and v.sku = $7
           on conflict (organization_id, variant_id)
           do update set shopify_variant_id = excluded.shopify_variant_id, inventory_item_id = excluded.inventory_item_id`,
          [randomUUID(), tenantId, productId, variant.shopifyVariantId, variant.inventoryItemId, now, variant.sku],
        );
      }
    }
    // Also removes the variants deleted in Shopify.
    await this.applyVariants(client, tenantId, productId, { ...mapped, variants: added }, currency, now, problems, result);
  }

  /** True for an archived stand-in an order created for an unknown SKU (never linked to Shopify). */
  private async isOrderPlaceholder(client: PoolClient, tenantId: string, productId: string): Promise<boolean> {
    const r = await client.query(
      `select 1 from products p
        where p.organization_id = $1 and p.id = $2 and p.tags ? 'shopify-order-only'
          and not exists (select 1 from shopify_product_links l
                           where l.organization_id = p.organization_id and l.product_id = p.id)`,
      [tenantId, productId],
    );
    return (r.rowCount ?? 0) > 0;
  }

  /**
   * Variants of this product that were linked to Shopify but are no longer in
   * it were deleted there: they are deleted here too. One with orders or
   * stock history cannot be, so it is unlinked and reported (it returns to
   * Shopify the next time the product is saved in SATURN).
   */
  private async removeVariantsGoneFromShopify(
    client: PoolClient,
    tenantId: string,
    productId: string,
    mapped: MappedProduct,
    problems: SyncProblem[],
  ): Promise<void> {
    // Every id Shopify has, also those without a usable SKU: they weren't deleted.
    const listed = mapped.allVariantIds;
    const gone = await client.query<{ variant_id: string; sku: string; shopify_variant_id: string }>(
      `select l.variant_id, v.sku, l.shopify_variant_id
         from shopify_variant_links l
         join variants v on v.id = l.variant_id
        where l.organization_id = $1 and v.product_id = $2
          and l.shopify_variant_id <> all($3::text[])`,
      [tenantId, productId, listed],
    );
    for (const row of gone.rows) {
      await client.query("savepoint variant_gone");
      try {
        await client.query(
          `delete from stock_balances where organization_id = $1 and variant_id = $2 and quantity = 0`,
          [tenantId, row.variant_id],
        );
        await client.query(`delete from variants where organization_id = $1 and id = $2`, [tenantId, row.variant_id]);
        await client.query("release savepoint variant_gone");
      } catch (error) {
        await client.query("rollback to savepoint variant_gone");
        if ((error as { code?: string }).code !== "23503") throw error;
        await client.query(
          `delete from shopify_variant_links where organization_id = $1 and variant_id = $2`,
          [tenantId, row.variant_id],
        );
        this.addProblem(problems, {
          code: "variant-removed-in-shopify",
          shopifyVariantId: row.shopify_variant_id,
          sku: row.sku,
          detail:
            "This variant was deleted in Shopify but has orders or stock in SATURN, so it was kept and unlinked.",
        });
      }
    }
  }

  /**
   * `products/delete` webhook: archives that one product within seconds
   * instead of waiting for the daily full listing. Reads Shopify first and
   * acts only when the product is really gone. Never deletes: orders and
   * stock keep pointing at it. Throws `ProductSyncBusyError` while a product
   * sync runs (the inbox retries it soon).
   */
  async archiveDeletedInShopify(tenantId: string, shopifyProductGid: string): Promise<DeletedProductAction | "not-connected"> {
    if (await runAsServer(() => isSyncLockHeld(this.lockPool, tenantId, PRODUCT_LOCK))) {
      throw new ProductSyncBusyError("A Shopify product sync is already running.");
    }
    if (!(await this.isConnected(tenantId))) return "not-connected";
    const connection = await this.loadConnection(tenantId);
    const token = await this.tokens.getAccessToken(tenantId);
    const data = await graphql<{ product: { id: string } | null }>(
      connection.shop_domain,
      token,
      PRODUCT_EXISTS_QUERY,
      { id: shopifyProductGid },
      this.fetchImpl,
    );
    return withOrg(this.pool, tenantId, async (client) => {
      const linked = await client.query<{ product_id: string; status: string }>(
        `select l.product_id, p.status
           from shopify_product_links l join products p on p.id = l.product_id
          where l.organization_id = $1 and l.shopify_product_id = $2`,
        [tenantId, shopifyProductGid],
      );
      const row = linked.rows[0] ?? null;
      const action = deletedProductAction(data.product !== null, row?.status ?? null);
      if (action === "archive" && row) await this.archiveLinked(client, tenantId, row.product_id);
      return action;
    });
  }

  /** Archives one linked product (Shopify no longer has it) and marks its link as checked. */
  private async archiveLinked(client: PoolClient, tenantId: string, productId: string): Promise<void> {
    await markShopifyChange(client);
    await client.query(
      `update products set status = 'archived', updated_at = now() where id = $2 and organization_id = $1`,
      [tenantId, productId],
    );
    await client.query(
      `update shopify_product_links set synced_at = now() where organization_id = $1 and product_id = $2`,
      [tenantId, productId],
    );
  }

  /** Shopify products that vanished from a complete listing are archived in the ERP. */
  private async archiveUnlisted(
    tenantId: string,
    seen: Set<string>,
    problems: SyncProblem[],
  ): Promise<number> {
    return withOrg(this.pool, tenantId, async (client) => {
      const linked = await client.query<{ product_id: string; shopify_product_id: string; status: string }>(
        `select l.product_id, l.shopify_product_id, p.status
           from shopify_product_links l join products p on p.id = l.product_id
          where l.organization_id = $1`,
        [tenantId],
      );
      let archived = 0;
      for (const row of linked.rows) {
        if (seen.has(row.shopify_product_id)) continue;
        if (row.status !== "archived") {
          await this.archiveLinked(client, tenantId, row.product_id);
          archived += 1;
        }
        this.addProblem(problems, {
          code: "removed-in-shopify",
          shopifyProductId: row.shopify_product_id,
          detail: "The product is no longer in Shopify; it was archived in the ERP.",
        });
      }
      return archived;
    });
  }

  /** Everything in the product's media list (`url` null: a video, a 3D model, an image not ready yet), or an error. */
  private async productMedia(send: Send, shopifyProductId: string): Promise<Array<{ id: string; url: string | null }>> {
    const all: Array<{ id: string; url: string | null }> = [];
    let cursor: string | null = null;
    for (;;) {
      const data: MediaPage = await send<MediaPage>(PRODUCT_MEDIA_QUERY, { id: shopifyProductId, cursor });
      const media = data.product?.media;
      if (!media || !Array.isArray(media.nodes) || typeof media.pageInfo?.hasNextPage !== "boolean") {
        throw new IncompleteVariantsError("the product's images were missing from the answer");
      }
      all.push(...media.nodes.map((m) => ({ id: m.id, url: m.image?.url ?? null })));
      if (!media.pageInfo.hasNextPage) return all;
      if (!media.pageInfo.endCursor || media.pageInfo.endCursor === cursor) {
        throw new IncompleteVariantsError("Shopify gave no way to read the next images");
      }
      cursor = media.pageInfo.endCursor;
    }
  }

  /** The Shopify product an ERP product is linked to, if any. */
  async linkedShopifyProduct(tenantId: string, productId: string): Promise<string | null> {
    return withOrg(this.pool, tenantId, async (client) => {
      const r = await client.query<{ shopify_product_id: string }>(
        `select shopify_product_id from shopify_product_links where organization_id = $1 and product_id = $2`,
        [tenantId, productId],
      );
      return r.rows[0]?.shopify_product_id ?? null;
    });
  }

  /**
   * Deletes a product in Shopify (it is being deleted in SATURN). A product
   * Shopify no longer has counts as deleted. Throws when Shopify refuses, so
   * the SATURN deletion is rolled back and both sides stay the same.
   */
  async deleteRemoteProduct(tenantId: string, shopifyProductId: string): Promise<void> {
    if (!(await this.isConnected(tenantId))) return;
    const connection = await this.loadConnection(tenantId);
    const token = await this.tokens.getAccessToken(tenantId);
    const data = await graphql<{
      productDelete: { deletedProductId: string | null; userErrors: Array<{ message: string }> };
    }>(connection.shop_domain, token, PRODUCT_DELETE_MUTATION, { input: { id: shopifyProductId } }, this.fetchImpl);
    const errors = data.productDelete.userErrors;
    if (errors.length > 0 && !errors.some((e) => /does not exist/i.test(e.message))) {
      throw new Error(`Shopify refused to delete the product: ${errors.map((e) => e.message).join("; ")}`);
    }
  }

  /** Creates a product. Its handle is fixed, so a repeated create finds the first one. */
  private sendNew(send: Send, product: ErpProductRow, wanted: readonly WantedVariant[], handle?: string): Promise<ConfirmedProduct> {
    const variants = wanted.slice(0, MAX_INPUT_ITEMS);
    const fixed = handle ?? newProductHandle(product.name_en, product.id);
    const files = planMedia(product.images ?? [], [], []);
    const input = {
      handle: fixed,
      title: product.name_en,
      descriptionHtml: descriptionHtml(product),
      vendor: product.brand ?? "",
      productType: product.category ?? "",
      tags: product.tags ?? [],
      status: shopifyStatus(product.status),
      productOptions: productOptions(variants),
      variants,
      ...(files ? { files } : {}),
    };
    return sendChange(send, PRODUCT_SET_MUTATION, { identifier: { handle: fixed }, input, synchronous: true });
  }

  /**
   * Whether a product's prices may not go to Shopify because of currency
   * (see `moneyPushBlock`). A refusal is listed with how to fix it; nothing
   * is sent, so Shopify never sells at a price read in the wrong currency.
   */
  private async blockedByCurrency(ctx: RunContext, productId: string): Promise<boolean> {
    const facts = await withOrg(this.pool, ctx.tenantId, async (client) => {
      const r = await client.query<{ name_en: string; kind: string; currencies: string[] | null; shopify_product_id: string | null }>(
        `select p.name_en, p.kind,
                (select array_agg(distinct v.currency) from variants v
                  where v.product_id = p.id and v.organization_id = p.organization_id
                    and v.price_minor is not null) as currencies,
                (select l.shopify_product_id from shopify_product_links l
                  where l.product_id = p.id and l.organization_id = p.organization_id) as shopify_product_id
           from products p where p.id = $1 and p.organization_id = $2`,
        [productId, ctx.tenantId],
      );
      const row = r.rows[0];
      if (!row) return null;
      return {
        ...row,
        shopCurrency: await storeCurrencyOf(client, ctx.tenantId),
        businessCurrency: await businessCurrencyOf(client, ctx.tenantId),
      };
    });
    // Missing products and factory materials are handled (skipped) by the push itself.
    if (!facts || !mayPushProductKind(facts.kind)) return false;
    const block = moneyPushBlock({
      itemCurrencies: facts.currencies ?? [],
      shopCurrency: facts.shopCurrency,
      businessCurrency: facts.businessCurrency,
      subject: `"${facts.name_en}"`,
    });
    if (!block) return false;
    this.addProblem(ctx.report.problems, {
      code: block.code,
      ...(facts.shopify_product_id ? { shopifyProductId: facts.shopify_product_id } : {}),
      detail: block.detail,
    });
    return true;
  }

  /** Changes a product Shopify has: only what differs from the copy just read, and nothing by omission. */
  private async sendLinked(
    send: Send,
    node: ShopifyProductNode,
    product: ErpProductRow,
    wanted: WantedVariant[],
    removed: ReadonlySet<string>,
    removedImages: readonly string[],
  ): Promise<ConfirmedProduct> {
    let last: ConfirmedProduct = { id: node.id, updatedAt: node.updatedAt };
    const identifier = { id: node.id };
    const remote = node.variants.nodes;
    const plan = planVariants(remote, wanted, removed);
    if (plan.optionsDiffer) {
      // Adding or renaming an option (not a value) rebuilds the variants, which only productSet does in one step.
      if (wanted.length > MAX_INPUT_ITEMS) {
        throw new ProductNotSentError(
          "push-rejected",
          `Not sent: the options of "${product.name_en}" (such as Size or Color) differ from Shopify's, and Shopify can't change them here on a product with more than ${MAX_INPUT_ITEMS} variants. Change the options in Shopify.`,
        );
      }
      last = await sendChange(send, PRODUCT_SET_MUTATION, {
        identifier,
        input: { productOptions: productOptions(wanted), variants: wanted },
        synchronous: true,
      });
    } else {
      last = (await sendVariants(send, node.id, remote, plan)) ?? last;
    }

    const images = product.images ?? [];
    const keys = (list: readonly string[]) => [...new Set(list.map(imageKey))].join("\n");
    if (removedImages.length > 0 || keys(images) !== keys(productImageUrls(node))) {
      const files = planMedia(images, await this.productMedia(send, node.id), removedImages);
      if (files) last = await sendChange(send, PRODUCT_SET_MUTATION, { identifier, input: { files }, synchronous: true });
    }

    const fields: Record<string, unknown> = {};
    const tags = (list: readonly string[] | null) => [...(list ?? [])].sort().join("\n");
    if (product.name_en !== node.title.trim()) fields.title = product.name_en;
    // Compared as text, so formatting made in Shopify stays unless the words changed.
    if ((product.description_en?.trim() || null) !== stripHtml(node.descriptionHtml)) fields.descriptionHtml = descriptionHtml(product);
    if ((product.brand ?? "") !== (node.vendor?.trim() ?? "")) fields.vendor = product.brand ?? "";
    if ((product.category ?? "") !== (node.productType?.trim() ?? "")) fields.productType = product.category ?? "";
    if (tags(product.tags) !== tags(node.tags)) fields.tags = product.tags ?? [];
    // Shopify's "unlisted" shows as a draft here; it changes only if SATURN's status does.
    if (product.status !== mapStatus(node.status)) fields.status = shopifyStatus(product.status);
    if (Object.keys(fields).length > 0) last = await sendChange(send, PRODUCT_FIELDS_MUTATION, { product: { id: node.id, ...fields } });
    return last;
  }

  /**
   * ERP → Shopify: create or update one product (productSet), then store the
   * returned IDs. Returns only when Shopify confirmed it or there is nothing
   * to send; anything else throws, so no caller can take it for a success.
   *
   * A product Shopify already has is first read completely: its current prices
   * are merged in (`takeShopifyPrices`), then only what differs is sent, by id
   * (`product-save.ts`). `productSet` creates new products.
   */
  private async pushOne(ctx: RunContext, productId: string, removedNow: RemovedByPerson = {}): Promise<void> {
    // Currency first: the price merge below writes Shopify's amounts (in the
    // shop's currency) into the variants, which is only right when they are
    // in that currency already.
    if (await this.blockedByCurrency(ctx, productId)) return;
    // Read before the product itself, so a save made after this keeps its place in the queue.
    const edit = await this.openEdit(ctx.tenantId, productId);
    const removed = new Set([...removedVariants(edit), ...(removedNow.variantIds ?? [])]);
    const removedImages = [...(edit?.detail.removed_image_urls ?? []), ...(removedNow.imageUrls ?? [])];
    const shopifyProductId = await this.linkedShopifyProduct(ctx.tenantId, productId);
    const remote = shopifyProductId ? await this.readProduct(ctx, shopifyProductId) : null;
    const remoteMapped = remote ? mapShopifyProduct(remote.node, []) : null;
    if (remoteMapped) {
      await withOrg(this.pool, ctx.tenantId, (client) =>
        this.takeShopifyPrices(client, ctx.tenantId, productId, remoteMapped),
      );
    }
    const snapshot = await withOrg(this.pool, ctx.tenantId, async (client) => {
      const product = await client.query<ErpProductRow>(
        `select id, name_en, name_ar, description_en, category, brand, tags, images, status, kind
           from products where id = $1 and organization_id = $2`,
        [productId, ctx.tenantId],
      );
      if (product.rows.length === 0) return null;
      const variants = await client.query<ErpVariantRow & { shopify_variant_id: string | null }>(
        `select v.id, v.product_id, v.sku, v.barcode, v.price_minor, v.compare_at_price_minor,
                v.currency, v.attributes, l.shopify_variant_id
           from variants v
           left join shopify_variant_links l on l.variant_id = v.id
          where v.product_id = $1 and v.organization_id = $2
          order by v.sku`,
        [productId, ctx.tenantId],
      );
      return { product: product.rows[0]!, variants: variants.rows, shopifyProductId };
    });
    if (!snapshot) return;
    if (!mayPushProductKind(snapshot.product.kind)) {
      // A factory material: never part of the store.
      return;
    }
    if (!snapshot.shopifyProductId && snapshot.product.status === "archived") {
      // Archived ERP products are never created in Shopify.
      return;
    }
    if (snapshot.shopifyProductId && !remote) {
      if (snapshot.product.status === "archived") return;
      throw new ProductNotSentError(
        "not-in-shopify",
        `Not sent: Shopify no longer has "${snapshot.product.name_en}". Archive it in SATURN, or restore it in Shopify.`,
      );
    }
    if (snapshot.variants.length === 0) {
      const detail = `"${snapshot.product.name_en}" has no variant with a SKU, so it was not pushed.`;
      if (snapshot.shopifyProductId) throw new ProductNotSentError("push-no-variants", detail);
      // A new product: it goes when its first variant is added.
      this.addProblem(ctx.report.problems, { code: "push-no-variants", detail });
      return;
    }
    const unsafe = unsafeToSend(remote?.node.variants.nodes ?? [], snapshot.variants, removed);
    if (unsafe) {
      if (unsafe.code === "variants-missing-in-saturn" && remoteMapped && remote?.currency) {
        // Bring them into SATURN now, so the next try can include them.
        const { currency } = remote;
        const { usable } = splitReservedSkus(remoteMapped.variants);
        await withOrg(this.pool, ctx.tenantId, (client) =>
          this.matchVariantList(client, ctx.tenantId, productId, { ...remoteMapped, variants: usable }, removed, currency, ctx.report.problems, ctx.report),
        );
      }
      throw unsafe;
    }

    const unpriced = snapshot.variants.filter((v) => v.price_minor === null);
    if (unpriced.length > 0) {
      // Never invent a price: Shopify would sell it at 0.00.
      throw new ProductNotSentError(
        "push-no-price",
        `"${snapshot.product.name_en}" has variants without a price (${unpriced
          .map((v) => v.sku)
          .slice(0, 5)
          .join(", ")}); set a price in SATURN and it will be sent.`,
      );
    }

    const optionNames = [...new Set(snapshot.variants.flatMap((v) => Object.keys(v.attributes)))];
    if (optionNames.length === 0 && snapshot.variants.length > 1) {
      throw new ProductNotSentError(
        "push-needs-options",
        `"${snapshot.product.name_en}" has several variants without attributes; it was not pushed.`,
      );
    }
    const useDefault = optionNames.length === 0;
    const optionName = useDefault ? DEFAULT_OPTION : null;
    const wanted: WantedVariant[] = snapshot.variants.map((variant) => ({
      ...(variant.shopify_variant_id ? { id: variant.shopify_variant_id } : {}),
      sku: variant.sku,
      barcode: variant.barcode ?? null,
      price: minorToPriceString(variant.price_minor!),
      compareAtPrice: variant.compare_at_price_minor === null ? null : minorToPriceString(variant.compare_at_price_minor),
      optionValues: useDefault
        ? [{ optionName: optionName!, name: DEFAULT_OPTION_VALUE }]
        : optionNames.map((name) => ({ optionName: name, name: variant.attributes[name] ?? "" })),
    }));
    const send: Send = (query, variables) => graphql(ctx.shop, ctx.token, query, variables, this.fetchImpl);
    const confirmed = remote
      ? await this.sendLinked(send, remote.node, snapshot.product, wanted, removed, removedImages)
      : await this.sendNew(send, snapshot.product, wanted, edit?.detail.handle);

    // Confirmed. The link is stored before anything else can fail, so a
    // retry never creates the product a second time.
    const now = new Date();
    await withOrg(this.pool, ctx.tenantId, async (client) => {
      await client.query(
        `insert into shopify_product_links (id, organization_id, product_id, shopify_product_id, shopify_updated_at, shopify_hash, synced_at)
         values ($1, $2, $3, $4, $5, null, $6)
         on conflict (organization_id, product_id)
         do update set shopify_product_id = excluded.shopify_product_id,
                       shopify_updated_at = excluded.shopify_updated_at,
                       shopify_hash = null,
                       synced_at = excluded.synced_at`,
        [randomUUID(), ctx.tenantId, productId, confirmed.id, new Date(confirmed.updatedAt), now],
      );
      // Shopify accepted the prices sent: they are the new agreed baseline.
      await client.query(
        `update shopify_variant_links l
            set synced_at = $3, synced_price_minor = s.price, synced_compare_at_minor = s.compare_at, prices_synced_at = $3
           from unnest($2::uuid[], $4::int[], $5::int[]) as s(variant_id, price, compare_at)
          where l.organization_id = $1 and l.variant_id = s.variant_id`,
        [ctx.tenantId, snapshot.variants.map((v) => v.id), now,
         snapshot.variants.map((v) => v.price_minor), snapshot.variants.map((v) => v.compare_at_price_minor)],
      );
    });
    if (!remote && wanted.length > MAX_INPUT_ITEMS) {
      // Created with its first 250 variants; the rest are added to it as to any linked product.
      const created = await this.readProduct(ctx, confirmed.id);
      if (!created) throw new ProductNotSentError("push-rejected", "Shopify did not return the new product.");
      await sendVariants(send, confirmed.id, created.node.variants.nodes, planVariants(created.node.variants.nodes, wanted, new Set()));
    }
    if (edit) await this.closeEdit(ctx.tenantId, edit);

    // Shopify's ids of new variants, and the hash the next pull compares
    // with. If this read fails the edit is still confirmed: the hash stays
    // empty, so the next pull reads the product again and links the rest.
    let readBack: Awaited<ReturnType<typeof this.readProduct>> = null;
    try {
      readBack = await this.readProduct(ctx, confirmed.id);
    } catch (error) {
      this.addProblem(ctx.report.problems, { code: "read-back-failed", shopifyProductId: confirmed.id, detail: errorMessage(error) });
    }
    const stored = readBack ? mapShopifyProduct(readBack.node, []) : null;
    if (stored) {
      await withOrg(this.pool, ctx.tenantId, async (client) => {
        // Only when both sides hold the same variants and images: something
        // added in Shopify meanwhile must still look new to the next pull.
        const images = (list: readonly string[]) => [...new Set(list.map(imageKey))].join("\n");
        const inStep =
          stored.allVariantIds.length === snapshot.variants.length &&
          stored.variants.every((v) => snapshot.variants.some((mine) => mine.sku === v.sku)) &&
          images(stored.images) === images(snapshot.product.images ?? []);
        if (inStep) {
          await client.query(
            `update shopify_product_links set shopify_hash = $3 where organization_id = $1 and product_id = $2`,
            [ctx.tenantId, productId, stored.hash],
          );
        }
        for (const node of stored.variants) {
          const erpVariant = snapshot.variants.find((v) => v.sku === node.sku);
          if (!erpVariant) continue;
          await client.query(
            `insert into shopify_variant_links (id, organization_id, variant_id, shopify_variant_id, inventory_item_id, synced_at,
                                                synced_price_minor, synced_compare_at_minor, prices_synced_at)
             values ($1, $2, $3, $4, $5, $6, $7, $8, $6)
             on conflict (organization_id, variant_id)
             do update set shopify_variant_id = excluded.shopify_variant_id,
                           inventory_item_id = excluded.inventory_item_id`,
            [randomUUID(), ctx.tenantId, erpVariant.id, node.shopifyVariantId, node.inventoryItemId, now,
             erpVariant.price_minor, erpVariant.compare_at_price_minor],
          );
        }
      });
    }
    ctx.report.pushed += 1;
  }
}

interface MediaPage {
  product?: {
    media?: {
      pageInfo: { hasNextPage: boolean; endCursor: string | null };
      nodes: Array<{ id: string; image?: { url: string } | null }>;
    };
  } | null;
}

interface OpenEdit {
  id: string;
  version: string;
  detail: { code?: string | null; removed_variant_ids?: string[]; removed_image_urls?: string[]; handle?: string };
}

/** The Shopify variants a waiting edit says a person deleted. */
function removedVariants(edit: Pick<OpenEdit, "detail"> | null): Set<string> {
  return new Set(edit?.detail.removed_variant_ids ?? []);
}

interface RunContext {
  tenantId: string;
  shop: string;
  token: string;
  report: ProductSyncReport;
  /** When products were last pulled (incrementally / completely). */
  marks: ConnectionRow;
}

function emptyReport(runId: string, kind: "full" | "push", startedAt: Date): ProductSyncReport {
  return {
    runId,
    kind,
    status: "failed",
    fetched: 0,
    createdProducts: 0,
    updatedProducts: 0,
    createdVariants: 0,
    updatedVariants: 0,
    pushed: 0,
    archived: 0,
    problems: [],
    error: null,
    startedAt: startedAt.toISOString(),
    finishedAt: startedAt.toISOString(),
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Unexpected error.";
}

/**
 * The Shopify variant a SATURN variant is linked to, seen from another
 * Shopify variant that has the same SKU: "duplicate" when the linked one is
 * still in the product with that SKU, "renamed" when it is still there with
 * another SKU, "gone" when it was deleted (the link may move). Pure, for tests.
 */
export function otherLinkState(
  mapped: Pick<MappedProduct, "variants">,
  linkedShopifyVariantId: string,
  sku: string,
): "duplicate" | "renamed" | "gone" {
  const linked = mapped.variants.find((v) => v.shopifyVariantId === linkedShopifyVariantId);
  if (!linked) return "gone";
  return linked.sku === sku ? "duplicate" : "renamed";
}
