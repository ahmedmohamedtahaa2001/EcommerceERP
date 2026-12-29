export const PRODUCT_KINDS = ["simple", "bundle"] as const;
export type ProductKind = (typeof PRODUCT_KINDS)[number];

export const PRODUCT_STATUSES = ["draft", "active", "archived"] as const;
export type ProductStatus = (typeof PRODUCT_STATUSES)[number];

export interface VariantDimensions {
  lengthCm?: number;
  widthCm?: number;
  heightCm?: number;
}

export interface ProductRecord {
  id: string;
  tenantId: string;
  kind: ProductKind;
  nameAr: string;
  nameEn: string;
  descriptionAr: string | null;
  descriptionEn: string | null;
  category: string | null;
  brand: string | null;
  tags: readonly string[];
  isHazardous: boolean;
  images: readonly string[];
  status: ProductStatus;
  createdAt: Date;
  updatedAt: Date;
  /** List rows only: prices and stock over the product's variants. */
  summary?: ProductListSummary;
}

/**
 * What the catalog list shows per product, computed from its variants:
 * the same `price_minor` / `compare_at_price_minor` the product page shows
 * (Shopify's variant prices for linked products).
 */
export interface ProductListSummary {
  variantCount: number;
  /** Lowest and highest variant price; null when no variant has a price. */
  minPriceMinor: number | null;
  maxPriceMinor: number | null;
  /** Highest compare-at price above its variant's price (the product is on sale), else null. */
  compareAtMinor: number | null;
  /** The variants' currency (Shopify's store currency); null with no variant. */
  currency: string | null;
  /** Units on hand over every variant and every location the person can see. */
  onHandUnits: number;
}

export interface VariantRecord {
  id: string;
  tenantId: string;
  productId: string;
  sku: string;
  barcode: string | null;
  weightGrams: number | null;
  dimensions: VariantDimensions;
  priceMinor: number | null;
  /** The "was" price Shopify shows struck through; null when there is none. */
  compareAtPriceMinor: number | null;
  currency: string;
  attributes: Record<string, string>;
  images: readonly string[];
  createdAt: Date;
  updatedAt: Date;
}

/** A deleted variant, with the Shopify variant it was linked to (its link goes with it). */
export type DeletedVariant = VariantRecord & { shopifyVariantId?: string | null };

export interface CreateProductRequest {
  kind?: ProductKind;
  nameAr: string;
  nameEn: string;
  descriptionAr?: string | null;
  descriptionEn?: string | null;
  category?: string | null;
  brand?: string | null;
  tags?: readonly string[];
  isHazardous?: boolean;
  images?: readonly string[];
  status?: ProductStatus;
}

export interface UpdateProductRequest {
  nameAr?: string;
  nameEn?: string;
  descriptionAr?: string | null;
  descriptionEn?: string | null;
  category?: string | null;
  brand?: string | null;
  tags?: readonly string[];
  isHazardous?: boolean;
  images?: readonly string[];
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
  images?: readonly string[];
}

/** A SKU may be renamed; it stays unique in the business. */
export interface UpdateVariantRequest {
  sku?: string;
  compareAtPriceMinor?: number | null;
  barcode?: string | null;
  weightGrams?: number | null;
  dimensions?: VariantDimensions;
  priceMinor?: number | null;
  currency?: string;
  attributes?: Record<string, string>;
  images?: readonly string[];
}

export interface ProductStore {
  /** Optional so in-memory fakes need not implement it. */
  summary?(tenantId: string): Promise<CatalogSummary>;
  create(record: ProductRecord): Promise<void>;
  getById(tenantId: string, id: string): Promise<ProductRecord | null>;
  list(
    tenantId: string,
    filter?: ProductListFilter,
  ): Promise<ProductRecord[]>;
  /**
   * Deletes a product with its variants. `beforeCommit` runs inside the
   * transaction with the Shopify product it was linked to, so a failure
   * there (Shopify refusing the deletion) keeps the product.
   */
  delete(
    tenantId: string,
    id: string,
    beforeCommit?: (shopifyProductId: string | null) => Promise<void>,
  ): Promise<ProductRecord | null>;
  update(
    tenantId: string,
    id: string,
    fields: Partial<
      Pick<
        ProductRecord,
        | "nameAr"
        | "nameEn"
        | "descriptionAr"
        | "descriptionEn"
        | "category"
        | "brand"
        | "tags"
        | "isHazardous"
        | "images"
        | "status"
      >
    >,
    updatedAt: Date,
  ): Promise<ProductRecord | null>;
}

export interface VariantStore {
  create(record: VariantRecord): Promise<void>;
  getById(tenantId: string, id: string): Promise<VariantRecord | null>;
  getBySku(tenantId: string, sku: string): Promise<VariantRecord | null>;
  listByProduct(tenantId: string, productId: string): Promise<VariantRecord[]>;
  update(
    tenantId: string,
    id: string,
    fields: Partial<
      Pick<
        VariantRecord,
        | "barcode"
        | "weightGrams"
        | "dimensions"
        | "priceMinor"
        | "currency"
        | "attributes"
        | "images"
        | "sku"
        | "compareAtPriceMinor"
      >
    >,
    updatedAt: Date,
  ): Promise<VariantRecord | null>;
  /** Deletes a variant that has no orders or stock history; marks its product changed. */
  delete(tenantId: string, id: string): Promise<DeletedVariant | null>;
}

/** Server-side orders for the catalog (the sales ones need order data). */
export type ProductSortKey = "newest" | "name" | "units" | "orders" | "revenue";
export const PRODUCT_SORT_KEYS: readonly ProductSortKey[] = ["newest", "name", "units", "orders", "revenue"];

/** Status counts and the brand/category/tag choices of the whole catalog. */
export interface CatalogSummary {
  counts: { total: number; active: number; draft: number; archived: number };
  brands: string[];
  categories: string[];
  tags: string[];
}

export interface ProductListFilter {
  limit?: number;
  cursor?: { createdAt: string; id: string } | null;
  /**
   * With `sort`, the list is ordered on the server and paged by `offset`
   * (the cursor is ignored); without it, newest first with the cursor.
   */
  sort?: ProductSortKey;
  offset?: number;
  /** Matches either name, a SKU or a barcode. */
  search?: string;
  status?: ProductStatus;
  /** Units on hand over all variants and locations: out ≤ 0, low 1–LOW_STOCK_UNITS, in more. */
  stock?: "in" | "low" | "out";
  /** A variant priced within this range, inclusive, minor units. */
  minPriceMinor?: number;
  maxPriceMinor?: number;
  brand?: string;
  category?: string;
  tag?: string;
  /** "on": a variant has a compare-at price above its price; "none": no variant has a compare-at price. */
  sale?: "on" | "none";
  /** "single": one variant; "multiple": more than one. */
  variants?: "single" | "multiple";
  /** Units on hand over all variants and locations, inclusive. */
  minUnits?: number;
  maxUnits?: number;
}

export const PRODUCT_SALE_FILTERS = ["on", "none"] as const;
export const PRODUCT_VARIANT_FILTERS = ["single", "multiple"] as const;

/** At or under this many units on hand, a product counts as low on stock. */
export const LOW_STOCK_UNITS = 5;

export interface CatalogServiceDeps {
  products: ProductStore;
  variants: VariantStore;
  clock: { now(): Date };
  /** The business currency: every new price is in it (see platform/company/business-currency). */
  businessCurrency: (tenantId: string) => Promise<string>;
}
