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
  delete(tenantId: string, id: string): Promise<VariantRecord | null>;
}

export interface ProductListFilter {
  limit?: number;
  cursor?: { createdAt: string; id: string } | null;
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
}

/** At or under this many units on hand, a product counts as low on stock. */
export const LOW_STOCK_UNITS = 5;

export interface CatalogServiceDeps {
  products: ProductStore;
  variants: VariantStore;
  clock: { now(): Date };
}
