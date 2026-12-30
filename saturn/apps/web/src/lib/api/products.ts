import { apiFetch } from "./client";
import { fetchAllPages } from "./pages";

/**
 * Wire shapes for `/v1/products*` and `/v1/variants*`, matching
 * `apps/api/src/catalog/{types,routes}.ts`. Dates arrive as ISO strings.
 */

export type ProductKind = "simple" | "bundle";
export type ProductStatus = "draft" | "active" | "archived";

/** Matches `ProductRecord` in apps/api/src/catalog/types.ts. */
export interface Product {
  id: string;
  tenantId: string;
  kind: ProductKind;
  nameAr: string;
  nameEn: string;
  descriptionAr: string | null;
  descriptionEn: string | null;
  category: string | null;
  brand: string | null;
  tags: string[];
  isHazardous: boolean;
  images: string[];
  status: ProductStatus;
  createdAt: string;
  updatedAt: string;
  /** List rows only (`GET /v1/products`): prices and stock over its variants. */
  summary?: ProductListSummary;
}

/** Matches `ProductListSummary` in apps/api/src/contexts/catalog/catalog/types.ts. */
export interface ProductListSummary {
  variantCount: number;
  /** Variant prices (Shopify's, for linked products), minor units; null when none is priced. */
  minPriceMinor: number | null;
  maxPriceMinor: number | null;
  /** Highest compare-at price above its variant's price: the product is on sale. */
  compareAtMinor: number | null;
  currency: string | null;
  onHandUnits: number;
}

export interface VariantDimensions {
  lengthCm?: number;
  widthCm?: number;
  heightCm?: number;
}

/** Matches `VariantRecord` in apps/api/src/catalog/types.ts. */
export interface Variant {
  id: string;
  tenantId: string;
  productId: string;
  sku: string;
  barcode: string | null;
  weightGrams: number | null;
  dimensions: VariantDimensions;
  /** Integer minor units (piasters for EGP). Null means not priced yet. */
  priceMinor: number | null;
  /** The struck-through "was" price in Shopify; null when there is none. */
  compareAtPriceMinor: number | null;
  currency: string;
  attributes: Record<string, string>;
  images: string[];
  createdAt: string;
  updatedAt: string;
}

export interface CreateProductRequest {
  kind?: ProductKind;
  nameAr: string;
  nameEn: string;
  descriptionAr?: string | null;
  descriptionEn?: string | null;
  category?: string | null;
  brand?: string | null;
  tags?: string[];
  isHazardous?: boolean;
  images?: string[];
  status?: ProductStatus;
}

export interface UpdateProductRequest {
  nameAr?: string;
  nameEn?: string;
  descriptionAr?: string | null;
  descriptionEn?: string | null;
  category?: string | null;
  brand?: string | null;
  tags?: string[];
  isHazardous?: boolean;
  images?: string[];
  status?: ProductStatus;
}

export interface CreateVariantRequest {
  productId: string;
  sku: string;
  barcode?: string | null;
  weightGrams?: number | null;
  dimensions?: VariantDimensions;
  priceMinor?: number | null;
  compareAtPriceMinor?: number | null;
  currency?: string;
  attributes?: Record<string, string>;
  images?: string[];
}

/** Every change is pushed to the linked Shopify product. */
export interface UpdateVariantRequest {
  sku?: string;
  compareAtPriceMinor?: number | null;
  barcode?: string | null;
  weightGrams?: number | null;
  dimensions?: VariantDimensions;
  priceMinor?: number | null;
  currency?: string;
  attributes?: Record<string, string>;
  images?: string[];
}

export interface ImportRowError {
  row: number;
  reason: string;
}

/** Matches `ImportResult` in apps/api/src/catalog/import-service.ts. */
export interface ImportResult {
  totalRows: number;
  createdCount: number;
  dryRun: boolean;
  errors: ImportRowError[];
}

export interface ImportProductsRequest {
  format: "csv" | "xlsx";
  /** Raw CSV text, or base64 for xlsx. */
  content: string;
  dryRun: boolean;
}

export interface CatalogSummary {
  counts: { total: number; active: number; draft: number; archived: number };
  brands: string[];
  categories: string[];
  tags: string[];
}

/** Status counts and filter choices for the whole catalog (no product rows). */
export function getCatalogSummary(signal?: AbortSignal): Promise<CatalogSummary> {
  return apiFetch("/v1/products/summary", signal ? { signal } : {});
}

/**
 * One page of the catalog, sorted and filtered on the server
 * (`sort` + `offset` paging). Pass `nextOffset` back for the next page.
 */
export function listProductsPage(
  filter: {
    search?: string | undefined;
    status?: ProductStatus | undefined;
    sort: "newest" | "name" | "units" | "orders" | "revenue";
    offset?: number;
    limit?: number;
  } & ProductFilters,
  signal?: AbortSignal,
): Promise<{ products: Product[]; nextOffset: number | null }> {
  return apiFetch("/v1/products", {
    ...(signal ? { signal } : {}),
    searchParams: {
      sort: filter.sort,
      offset: String(filter.offset ?? 0),
      limit: String(filter.limit ?? 100),
      search: filter.search,
      status: filter.status,
      stock: filter.stock,
      minPrice: filter.minPriceMinor !== undefined ? String(filter.minPriceMinor) : undefined,
      maxPrice: filter.maxPriceMinor !== undefined ? String(filter.maxPriceMinor) : undefined,
      brand: filter.brand,
      category: filter.category,
      tag: filter.tag,
      sale: filter.sale,
      variants: filter.variants,
      minUnits: filter.minUnits !== undefined ? String(filter.minUnits) : undefined,
      maxUnits: filter.maxUnits !== undefined ? String(filter.maxUnits) : undefined,
    },
  });
}

/** One page of products matching `search` (name, SKU, barcode) — for pickers. */
export function searchProductsPage(params: {
  search?: string;
  status?: ProductStatus;
  limit?: number;
  signal?: AbortSignal;
}): Promise<{ products: Product[]; nextCursor: string | null }> {
  return apiFetch("/v1/products", {
    ...(params.signal ? { signal: params.signal } : {}),
    searchParams: {
      search: params.search || undefined,
      status: params.status,
      limit: String(params.limit ?? 8),
    },
  });
}

/** `GET /v1/products` → 200: every page. */
export function listProducts(): Promise<{ products: Product[] }> {
  return searchProducts({});
}

/** Optional filters of `GET /v1/products`. */
export interface ProductFilters {
  /** Units on hand: out (0), low (1–5), in (more). */
  stock?: "in" | "low" | "out" | undefined;
  /** A variant priced in this range, minor units. */
  minPriceMinor?: number | undefined;
  maxPriceMinor?: number | undefined;
  brand?: string | undefined;
  category?: string | undefined;
  tag?: string | undefined;
  /** "on": has a compare-at price above its price; "none": no compare-at price at all. */
  sale?: "on" | "none" | undefined;
  variants?: "single" | "multiple" | undefined;
  /** Units on hand range, inclusive. */
  minUnits?: number | undefined;
  maxUnits?: number | undefined;
}

/** `GET /v1/products?search=&status=` → 200: every page. `search` matches names, SKUs and barcodes. */
export async function searchProducts(filter: {
  search?: string | undefined;
  status?: ProductStatus | undefined;
} & ProductFilters): Promise<{ products: Product[] }> {
  const products = await fetchAllPages("products", (page) =>
    apiFetch<{ products: Product[]; nextCursor: string | null }>(
      "/v1/products",
      {
        searchParams: {
          ...page,
          search: filter.search,
          status: filter.status,
          stock: filter.stock,
          minPrice: filter.minPriceMinor !== undefined ? String(filter.minPriceMinor) : undefined,
          maxPrice: filter.maxPriceMinor !== undefined ? String(filter.maxPriceMinor) : undefined,
          brand: filter.brand,
          category: filter.category,
          tag: filter.tag,
          sale: filter.sale,
          variants: filter.variants,
          minUnits: filter.minUnits !== undefined ? String(filter.minUnits) : undefined,
          maxUnits: filter.maxUnits !== undefined ? String(filter.maxUnits) : undefined,
        },
      },
    ),
  );
  return { products };
}

/** `DELETE /v1/products/:id` → 204; also deleted in Shopify. 409 when orders or stock point at it. */
export function deleteProduct(id: string): Promise<void> {
  return apiFetch<void>(`/v1/products/${encodeURIComponent(id)}`, { method: "DELETE" });
}

/** `DELETE /v1/variants/:id` → 204; also removed in Shopify. */
export function deleteVariant(id: string): Promise<void> {
  return apiFetch<void>(`/v1/variants/${encodeURIComponent(id)}`, { method: "DELETE" });
}

/** A product change that hasn't reached Shopify yet; `code` says why when known. */
export interface ProductShopifyEdit {
  status: "pending" | "failed";
  code: string | null;
  reason: string | null;
  since: string;
}

export function getProductShopifyEdit(id: string): Promise<{ edit: ProductShopifyEdit | null }> {
  return apiFetch(`/v1/integrations/shopify/products/${encodeURIComponent(id)}/pending-edit`);
}

/** Sends the product to Shopify now. `status` is "failed" when Shopify didn't confirm it. */
export function sendProductToShopify(id: string): Promise<{ status: "success" | "failed"; error: string | null }> {
  return apiFetch(`/v1/integrations/shopify/products/${encodeURIComponent(id)}/push`, { method: "POST" });
}

/** All-time sales of one product (cancelled and returned orders excluded). */
export interface ProductSalesSummary {
  productId: string;
  orders: number;
  units: number;
  revenueMinor: number;
  lastOrderedAt: string | null;
}

export interface SalesDay {
  date: string;
  units: number;
  revenueMinor: number;
}

export interface ProductSales extends ProductSalesSummary {
  currency: string | null;
  returnedOrders: number;
  cancelledOrders: number;
  variants: Array<{ variantId: string; sku: string; orders: number; units: number; revenueMinor: number }>;
  daily: SalesDay[];
  recentOrders: Array<{
    orderId: string;
    orderNumber: string;
    status: string;
    createdAt: string;
    customerName: string | null;
    units: number;
    lineTotalMinor: number;
    currency: string;
  }>;
}

/** `GET /v1/products/sales-summary` → 200. */
export function getSalesSummary(): Promise<{ products: ProductSalesSummary[] }> {
  return apiFetch<{ products: ProductSalesSummary[] }>("/v1/products/sales-summary");
}

/** `GET /v1/products/:id/changes` → 200. */
export interface CatalogChange {
  id: string;
  sku: string | null;
  field: string;
  before: string | null;
  after: string | null;
  currency: string | null;
  source: "person" | "shopify" | "program";
  by: string | null;
  createdAt: string;
}
export const getProductChanges = (id: string, before?: string) =>
  apiFetch<{ changes: CatalogChange[]; next: string | null }>(`/v1/products/${encodeURIComponent(id)}/changes${before ? `?before=${before}` : ""}`);

/** `GET /v1/products/:id/sales` → 200. */
export function getProductSales(id: string, days = 30): Promise<ProductSales> {
  return apiFetch<ProductSales>(`/v1/products/${encodeURIComponent(id)}/sales`, {
    searchParams: { days },
  });
}

export interface ProductRanking {
  productId: string;
  nameEn: string;
  nameAr: string;
  image: string | null;
  category: string | null;
  orders: number;
  units: number;
  revenueMinor: number;
  unitShare: number;
}

export interface ProductPerformance {
  from: string;
  to: string;
  currency: string | null;
  totals: { orders: number; units: number; revenueMinor: number; productsSold: number };
  topByUnits: ProductRanking[];
  topByRevenue: ProductRanking[];
  topByOrders: ProductRanking[];
  notSelling: Array<{ productId: string; nameEn: string; nameAr: string; image: string | null; createdAt: string }>;
  byCategory: Array<{ category: string | null; units: number; revenueMinor: number }>;
  daily: SalesDay[];
}

/** `GET /v1/analytics/products` → 200: best and slowest sellers over the last `days`. */
export function getProductPerformance(days: number, limit = 10): Promise<ProductPerformance> {
  return apiFetch<ProductPerformance>("/v1/analytics/products", { searchParams: { days, limit } });
}

/** `GET /v1/products/:id` → 200. */
export function getProduct(id: string): Promise<Product> {
  return apiFetch<Product>(`/v1/products/${encodeURIComponent(id)}`);
}

/** `POST /v1/products` → 201. */
export function createProduct(body: CreateProductRequest): Promise<Product> {
  return apiFetch<Product>("/v1/products", { method: "POST", body });
}

/** `PATCH /v1/products/:id` → 200. */
export function updateProduct(
  id: string,
  body: UpdateProductRequest,
): Promise<Product> {
  return apiFetch<Product>(`/v1/products/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body,
  });
}

/** `GET /v1/products/:productId/variants` → 200. */
export function listVariants(
  productId: string,
): Promise<{ variants: Variant[] }> {
  return apiFetch<{ variants: Variant[] }>(
    `/v1/products/${encodeURIComponent(productId)}/variants`,
  );
}

/** `GET /v1/variants/:id` → 200. */
export function getVariant(id: string): Promise<Variant> {
  return apiFetch<Variant>(`/v1/variants/${encodeURIComponent(id)}`);
}

/** `POST /v1/variants` → 201. */
export function createVariant(body: CreateVariantRequest): Promise<Variant> {
  return apiFetch<Variant>("/v1/variants", { method: "POST", body });
}

/** `PATCH /v1/variants/:id` → 200. */
export function updateVariant(
  id: string,
  body: UpdateVariantRequest,
): Promise<Variant> {
  return apiFetch<Variant>(`/v1/variants/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body,
  });
}

/** `POST /v1/products/import` → 200 (dry-run report or import result). */
export function importProducts(
  body: ImportProductsRequest,
): Promise<ImportResult> {
  return apiFetch<ImportResult>("/v1/products/import", {
    method: "POST",
    body,
  });
}
