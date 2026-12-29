import { randomUUID } from "node:crypto";

import { NotBusinessCurrencyError } from "../../platform/company/business-currency";
import { isMaterialSku, MATERIAL_SKU_PREFIX } from "@saturn/domain";

import {
  CatalogValidationError,
  DuplicateBarcodeError,
  DuplicateSkuError,
  ProductNotFoundError,
  VariantNotFoundError,
} from "./errors";
import {
  PRODUCT_KINDS,
  PRODUCT_SALE_FILTERS,
  PRODUCT_SORT_KEYS,
  PRODUCT_STATUSES,
  type CatalogSummary,
  PRODUCT_VARIANT_FILTERS,
  type CatalogServiceDeps,
  type CreateProductRequest,
  type CreateVariantRequest,
  type ProductListFilter,
  type ProductRecord,
  type UpdateProductRequest,
  type UpdateVariantRequest,
  type VariantDimensions,
  type DeletedVariant,
  type VariantRecord,
} from "./types";

const MAX_NAME_LENGTH = 300;
const MAX_SKU_LENGTH = 100;
const SKU_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const MAX_CATEGORY_LENGTH = 100;
const MAX_BRAND_LENGTH = 100;
const MAX_TAGS = 30;
const MAX_TAG_LENGTH = 50;
const BARCODE_PATTERN = /^[A-Za-z0-9-]{1,64}$/;
const CURRENCY_PATTERN = /^[A-Z]{3}$/;
const BARCODE_CONSTRAINT = "variants_tenant_barcode_key";

function optionalText(
  value: unknown,
  field: string,
  maxLength: number,
): string | null {
  if (value === null) return null;
  if (typeof value !== "string") {
    throw new CatalogValidationError(`${field} must be a string or null.`);
  }
  const trimmed = value.trim();
  if (trimmed === "") return null;
  if (trimmed.length > maxLength) {
    throw new CatalogValidationError(
      `${field} must be at most ${maxLength} characters.`,
    );
  }
  return trimmed;
}

function requireTags(value: unknown): string[] {
  if (!Array.isArray(value) || value.some((t) => typeof t !== "string")) {
    throw new CatalogValidationError("tags must be an array of strings.");
  }
  const trimmed = value.map((t) => t.trim());
  if (trimmed.some((t) => t === "")) {
    throw new CatalogValidationError("tags cannot be empty.");
  }
  const tags = [...new Set(trimmed)];
  if (tags.length > MAX_TAGS) {
    throw new CatalogValidationError(
      `tags supports at most ${MAX_TAGS} entries.`,
    );
  }
  if (tags.some((t) => t.length > MAX_TAG_LENGTH)) {
    throw new CatalogValidationError(
      `each tag must be at most ${MAX_TAG_LENGTH} characters.`,
    );
  }
  return tags;
}

function requireBoolean(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") {
    throw new CatalogValidationError(`${field} must be true or false.`);
  }
  return value;
}

function optionalBarcode(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== "string") {
    throw new CatalogValidationError("barcode must be a string or null.");
  }
  const trimmed = value.trim();
  if (trimmed === "") return null;
  if (!BARCODE_PATTERN.test(trimmed)) {
    throw new CatalogValidationError(
      "barcode must be 1-64 letters, digits or hyphens.",
    );
  }
  return trimmed;
}

function optionalNonNegativeInt(value: unknown, field: string): number | null {
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new CatalogValidationError(
      `${field} must be a non-negative integer or null.`,
    );
  }
  return value;
}

/**
 * A price is always in the business currency. A currency may be sent (older
 * clients do), but only that one: an amount is never relabelled or converted.
 */
function requireBusinessCurrency(value: unknown, business: string): string {
  if (value === undefined) return business;
  const given = typeof value === "string" ? value.trim().toUpperCase() : "";
  if (!CURRENCY_PATTERN.test(given)) {
    throw new CatalogValidationError("currency must be a three-letter code, such as USD.");
  }
  if (given !== business) throw new NotBusinessCurrencyError(given, business, "Prices");
  return business;
}

function requireDimensions(value: unknown): VariantDimensions {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new CatalogValidationError("dimensions must be an object.");
  }
  const dims: VariantDimensions = {};
  for (const key of ["lengthCm", "widthCm", "heightCm"] as const) {
    const entry = (value as Record<string, unknown>)[key];
    if (entry === undefined) continue;
    if (typeof entry !== "number" || !Number.isFinite(entry) || entry < 0) {
      throw new CatalogValidationError(`${key} must be a non-negative number.`);
    }
    dims[key] = entry;
  }
  return dims;
}

function requireName(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new CatalogValidationError(`${field} is required.`);
  }
  if (value.length > MAX_NAME_LENGTH) {
    throw new CatalogValidationError(
      `${field} must be at most ${MAX_NAME_LENGTH} characters.`,
    );
  }
  return value;
}

function requireSku(value: unknown): string {
  const sku = typeof value === "string" ? value.trim() : "";
  if (sku === "" || sku.length > MAX_SKU_LENGTH || !SKU_PATTERN.test(sku)) {
    throw new CatalogValidationError(
      "sku must be 1-100 characters, starting alphanumeric, using only letters, digits, '.', '_' and '-'.",
    );
  }
  if (isMaterialSku(sku)) {
    throw new CatalogValidationError(
      `SKUs starting with ${MATERIAL_SKU_PREFIX} are kept for factory materials; choose another SKU.`,
    );
  }
  return sku;
}

function requireStringRecord(
  value: unknown,
  field: string,
): Record<string, string> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new CatalogValidationError(`${field} must be an object of strings.`);
  }
  for (const entry of Object.values(value as Record<string, unknown>)) {
    if (typeof entry !== "string") {
      throw new CatalogValidationError(
        `${field} must be an object of strings.`,
      );
    }
  }
  return value as Record<string, string>;
}

function requireStringArray(value: unknown, field: string): string[] {
  if (
    !Array.isArray(value) ||
    value.some((entry) => typeof entry !== "string")
  ) {
    throw new CatalogValidationError(`${field} must be an array of strings.`);
  }
  return value as string[];
}

export class CatalogService {
  constructor(private readonly deps: CatalogServiceDeps) {}

  async createProduct(
    request: CreateProductRequest,
    tenantId: string,
  ): Promise<ProductRecord> {
    const nameEn = requireName(request.nameEn, "nameEn");
    const nameAr = requireName(request.nameAr, "nameAr");

    if (
      request.kind !== undefined &&
      !(PRODUCT_KINDS as readonly string[]).includes(request.kind)
    ) {
      throw new CatalogValidationError(
        `kind must be one of: ${PRODUCT_KINDS.join(", ")}.`,
      );
    }
    if (
      request.status !== undefined &&
      !(PRODUCT_STATUSES as readonly string[]).includes(request.status)
    ) {
      throw new CatalogValidationError(
        `status must be one of: ${PRODUCT_STATUSES.join(", ")}.`,
      );
    }
    const images =
      request.images !== undefined
        ? requireStringArray(request.images, "images")
        : [];

    const now = this.deps.clock.now();
    const record: ProductRecord = {
      id: randomUUID(),
      tenantId,
      kind: request.kind ?? "simple",
      nameAr,
      nameEn,
      descriptionAr: request.descriptionAr ?? null,
      descriptionEn: request.descriptionEn ?? null,
      category:
        request.category !== undefined
          ? optionalText(request.category, "category", MAX_CATEGORY_LENGTH)
          : null,
      brand:
        request.brand !== undefined
          ? optionalText(request.brand, "brand", MAX_BRAND_LENGTH)
          : null,
      tags: request.tags !== undefined ? requireTags(request.tags) : [],
      isHazardous:
        request.isHazardous !== undefined
          ? requireBoolean(request.isHazardous, "isHazardous")
          : false,
      images,
      status: request.status ?? "draft",
      createdAt: now,
      updatedAt: now,
    };

    await this.deps.products.create(record);
    return record;
  }

  async getProduct(tenantId: string, id: string): Promise<ProductRecord> {
    const product = await this.deps.products.getById(tenantId, id);
    if (!product) {
      throw new ProductNotFoundError();
    }
    return product;
  }

  /** Status counts and filter choices for the whole catalog (no product rows). */
  async catalogSummary(tenantId: string): Promise<CatalogSummary> {
    if (!this.deps.products.summary) throw new Error("catalog summary is not available");
    return this.deps.products.summary(tenantId);
  }

  async listProducts(
    tenantId: string,
    filter: ProductListFilter = {},
  ): Promise<ProductRecord[]> {
    if (
      filter.status !== undefined &&
      !(PRODUCT_STATUSES as readonly string[]).includes(filter.status)
    ) {
      throw new CatalogValidationError(
        `status must be one of: ${PRODUCT_STATUSES.join(", ")}.`,
      );
    }
    if (filter.search !== undefined && filter.search.length > 200) {
      throw new CatalogValidationError("search must be at most 200 characters.");
    }
    if (filter.stock !== undefined && !["in", "low", "out"].includes(filter.stock)) {
      throw new CatalogValidationError("stock must be one of: in, low, out.");
    }
    for (const key of ["minPriceMinor", "maxPriceMinor"] as const) {
      const value = filter[key];
      if (value !== undefined && (!Number.isSafeInteger(value) || value < 0)) {
        throw new CatalogValidationError(`${key} must be a whole number of minor units, 0 or more.`);
      }
    }
    for (const key of ["brand", "category", "tag"] as const) {
      const value = filter[key];
      if (value !== undefined && value.length > 200) {
        throw new CatalogValidationError(`${key} must be at most 200 characters.`);
      }
    }
    if (filter.sale !== undefined && !(PRODUCT_SALE_FILTERS as readonly string[]).includes(filter.sale)) {
      throw new CatalogValidationError(`sale must be one of: ${PRODUCT_SALE_FILTERS.join(", ")}.`);
    }
    if (filter.variants !== undefined && !(PRODUCT_VARIANT_FILTERS as readonly string[]).includes(filter.variants)) {
      throw new CatalogValidationError(`variants must be one of: ${PRODUCT_VARIANT_FILTERS.join(", ")}.`);
    }
    for (const key of ["minUnits", "maxUnits"] as const) {
      const value = filter[key];
      if (value !== undefined && !Number.isSafeInteger(value)) {
        throw new CatalogValidationError(`${key} must be a whole number.`);
      }
    }
    if (filter.sort !== undefined && !PRODUCT_SORT_KEYS.includes(filter.sort)) {
      throw new CatalogValidationError(`sort must be one of: ${PRODUCT_SORT_KEYS.join(", ")}.`);
    }
    return this.deps.products.list(tenantId, filter);
  }

  /**
   * Deletes a product and its variants, and the Shopify product it is
   * linked to (`deleteRemote`, inside the same transaction: if Shopify
   * refuses, nothing is deleted). Refused when orders, stock or purchase
   * records point at it; archive it then.
   */
  async deleteProduct(
    tenantId: string,
    id: string,
    deleteRemote?: (shopifyProductId: string) => Promise<void>,
  ): Promise<ProductRecord> {
    const deleted = await this.deps.products.delete(tenantId, id, async (shopifyProductId) => {
      if (shopifyProductId && deleteRemote) await deleteRemote(shopifyProductId);
    });
    if (!deleted) throw new ProductNotFoundError();
    return deleted;
  }

  /** Deletes a variant without history; a product keeps at least one. */
  async deleteVariant(tenantId: string, id: string): Promise<DeletedVariant> {
    const deleted = await this.deps.variants.delete(tenantId, id);
    if (!deleted) throw new VariantNotFoundError();
    return deleted;
  }

  async updateProduct(
    tenantId: string,
    id: string,
    request: UpdateProductRequest,
  ): Promise<ProductRecord> {
    const existing = await this.deps.products.getById(tenantId, id);
    if (!existing) {
      throw new ProductNotFoundError();
    }

    const fields: Parameters<typeof this.deps.products.update>[2] = {};
    if (request.nameEn !== undefined) {
      fields.nameEn = requireName(request.nameEn, "nameEn");
    }
    if (request.nameAr !== undefined) {
      fields.nameAr = requireName(request.nameAr, "nameAr");
    }
    if (request.descriptionEn !== undefined) {
      fields.descriptionEn = request.descriptionEn;
    }
    if (request.descriptionAr !== undefined) {
      fields.descriptionAr = request.descriptionAr;
    }
    if (request.category !== undefined) {
      fields.category = optionalText(
        request.category,
        "category",
        MAX_CATEGORY_LENGTH,
      );
    }
    if (request.brand !== undefined) {
      fields.brand = optionalText(request.brand, "brand", MAX_BRAND_LENGTH);
    }
    if (request.tags !== undefined) {
      fields.tags = requireTags(request.tags);
    }
    if (request.isHazardous !== undefined) {
      fields.isHazardous = requireBoolean(request.isHazardous, "isHazardous");
    }
    if (request.images !== undefined) {
      fields.images = requireStringArray(request.images, "images");
    }
    if (request.status !== undefined) {
      if (!(PRODUCT_STATUSES as readonly string[]).includes(request.status)) {
        throw new CatalogValidationError(
          `status must be one of: ${PRODUCT_STATUSES.join(", ")}.`,
        );
      }
      fields.status = request.status;
    }

    const updated = await this.deps.products.update(
      tenantId,
      id,
      fields,
      this.deps.clock.now(),
    );
    if (!updated) {
      throw new ProductNotFoundError();
    }
    return updated;
  }

  async createVariant(
    request: CreateVariantRequest,
    tenantId: string,
  ): Promise<VariantRecord> {
    const product = await this.deps.products.getById(
      tenantId,
      request.productId,
    );
    if (!product) {
      throw new ProductNotFoundError();
    }

    const sku = requireSku(request.sku);
    const attributes =
      request.attributes !== undefined
        ? requireStringRecord(request.attributes, "attributes")
        : {};
    const images =
      request.images !== undefined
        ? requireStringArray(request.images, "images")
        : [];

    const existing = await this.deps.variants.getBySku(tenantId, sku);
    if (existing) {
      throw new DuplicateSkuError(sku);
    }

    const now = this.deps.clock.now();
    const record: VariantRecord = {
      id: randomUUID(),
      tenantId,
      productId: request.productId,
      sku,
      barcode:
        request.barcode !== undefined ? optionalBarcode(request.barcode) : null,
      weightGrams:
        request.weightGrams !== undefined
          ? optionalNonNegativeInt(request.weightGrams, "weightGrams")
          : null,
      dimensions:
        request.dimensions !== undefined
          ? requireDimensions(request.dimensions)
          : {},
      priceMinor:
        request.priceMinor !== undefined
          ? optionalNonNegativeInt(request.priceMinor, "priceMinor")
          : null,
      compareAtPriceMinor:
        request.compareAtPriceMinor !== undefined
          ? optionalNonNegativeInt(request.compareAtPriceMinor, "compareAtPriceMinor")
          : null,
      currency: requireBusinessCurrency(request.currency, await this.deps.businessCurrency(tenantId)),
      attributes,
      images,
      createdAt: now,
      updatedAt: now,
    };

    try {
      await this.deps.variants.create(record);
    } catch (error) {
      // Guards the race between the pre-check above and the unique index.
      if (isUniqueViolation(error)) {
        if (uniqueConstraint(error) === BARCODE_CONSTRAINT && record.barcode) {
          throw new DuplicateBarcodeError(record.barcode);
        }
        throw new DuplicateSkuError(sku);
      }
      throw error;
    }
    return record;
  }

  async getVariant(tenantId: string, id: string): Promise<VariantRecord> {
    const variant = await this.deps.variants.getById(tenantId, id);
    if (!variant) {
      throw new VariantNotFoundError();
    }
    return variant;
  }

  async listVariants(
    tenantId: string,
    productId: string,
  ): Promise<VariantRecord[]> {
    return this.deps.variants.listByProduct(tenantId, productId);
  }

  /** A renamed SKU must stay unique; order lines keep the SKU they were sold under. */
  async updateVariant(
    tenantId: string,
    id: string,
    request: UpdateVariantRequest,
  ): Promise<VariantRecord> {
    const existing = await this.deps.variants.getById(tenantId, id);
    if (!existing) {
      throw new VariantNotFoundError();
    }

    const fields: Parameters<typeof this.deps.variants.update>[2] = {};
    if (request.sku !== undefined) {
      const sku = requireSku(request.sku);
      if (sku !== existing.sku) {
        const taken = await this.deps.variants.getBySku(tenantId, sku);
        if (taken && taken.id !== id) throw new DuplicateSkuError(sku);
        fields.sku = sku;
      }
    }
    if (request.compareAtPriceMinor !== undefined) {
      fields.compareAtPriceMinor = optionalNonNegativeInt(
        request.compareAtPriceMinor,
        "compareAtPriceMinor",
      );
    }
    if (request.barcode !== undefined) {
      fields.barcode = optionalBarcode(request.barcode);
    }
    if (request.weightGrams !== undefined) {
      fields.weightGrams = optionalNonNegativeInt(
        request.weightGrams,
        "weightGrams",
      );
    }
    if (request.dimensions !== undefined) {
      fields.dimensions = requireDimensions(request.dimensions);
    }
    if (request.priceMinor !== undefined) {
      fields.priceMinor = optionalNonNegativeInt(
        request.priceMinor,
        "priceMinor",
      );
    }
    // A variant whose prices are in another currency than the business's
    // (kept from before, never converted) moves to the business currency only
    // when its prices are entered again WITH that currency named: an amount
    // is never relabelled by accident (E£275 must not become $275).
    const business = await this.deps.businessCurrency(tenantId);
    if (request.currency !== undefined) requireBusinessCurrency(request.currency, business);
    if (existing.currency !== business) {
      const sameAsBefore =
        (fields.priceMinor === undefined || fields.priceMinor === existing.priceMinor) &&
        (fields.compareAtPriceMinor === undefined ||
          fields.compareAtPriceMinor === existing.compareAtPriceMinor);
      const touchesPrices = fields.priceMinor !== undefined || fields.compareAtPriceMinor !== undefined;
      if (request.currency === undefined) {
        if (touchesPrices && !sameAsBefore) {
          throw new CatalogValidationError(
            `This variant's prices are in ${existing.currency}, but the business sells in ${business}. Enter its prices again in ${business} (with currency ${business}).`,
          );
        }
        // Unchanged prices sent back by a form: nothing to change.
        delete fields.priceMinor;
        delete fields.compareAtPriceMinor;
      } else {
        if (
          fields.priceMinor === undefined ||
          (existing.compareAtPriceMinor !== null && fields.compareAtPriceMinor === undefined)
        ) {
          throw new CatalogValidationError(
            `To move this variant from ${existing.currency} to ${business}, enter its price${existing.compareAtPriceMinor !== null ? " and compare-at price" : ""} in ${business}.`,
          );
        }
        fields.currency = business;
      }
    }
    if (request.attributes !== undefined) {
      fields.attributes = requireStringRecord(request.attributes, "attributes");
    }
    if (request.images !== undefined) {
      fields.images = requireStringArray(request.images, "images");
    }

    let updated: VariantRecord | null;
    try {
      updated = await this.deps.variants.update(
        tenantId,
        id,
        fields,
        this.deps.clock.now(),
      );
    } catch (error) {
      if (isUniqueViolation(error)) {
        if (uniqueConstraint(error) === BARCODE_CONSTRAINT) {
          throw new DuplicateBarcodeError(fields.barcode ?? "");
        }
        if (fields.sku) throw new DuplicateSkuError(fields.sku);
      }
      throw error;
    }
    if (!updated) {
      throw new VariantNotFoundError();
    }
    return updated;
  }
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "23505"
  );
}

function uniqueConstraint(error: unknown): string | undefined {
  return (error as { constraint?: string }).constraint;
}
