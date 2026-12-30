import type { FastifyInstance } from "fastify";

import {
  actorAndTenant,
  requirePermission,
  requirePrincipal,
  type RequestAuthenticator,
  userCan,
} from "../../platform/auth/context";
import { recordAudit } from "../../platform/audit/record";
import { paginationOf, toPage } from "../../platform/platform/list-contract";
import type { AuditWriter } from "../../platform/audit/types";
import { CatalogValidationError } from "./errors";
import type { CatalogImportService } from "./import-service";
import { parseCsv, parseXlsx } from "./import-parse";
import type { CatalogChangeService } from "./changes";
import type { ProductSalesService } from "./sales";
import type { CatalogService } from "./service";
import type {
  CreateProductRequest,
  CreateVariantRequest,
  ProductStatus,
  ProductSortKey,
  UpdateProductRequest,
  UpdateVariantRequest,
} from "./types";

function asObject(body: unknown): Record<string, unknown> {
  if (typeof body !== "object" || body === null) {
    throw new CatalogValidationError("A JSON body is required.");
  }
  return body as Record<string, unknown>;
}

/** Copies only the keys that are present, so optional fields are omitted
 * rather than set to `undefined` (required under exactOptionalPropertyTypes). */
function pick<T extends object>(
  source: Record<string, unknown>,
  keys: readonly (keyof T)[],
): T {
  const result = {} as T;
  for (const key of keys) {
    if (source[key as string] !== undefined) {
      result[key] = source[key as string] as T[keyof T];
    }
  }
  return result;
}

export function registerCatalogRoutes(
  app: FastifyInstance,
  options: {
    service: CatalogService;
    requestAuth: RequestAuthenticator;
    audit: AuditWriter;
    importService?: CatalogImportService;
    changes?: CatalogChangeService;
    /**
     * Called before a product or its variants are written, so the edit is on
     * record even if the server stops right after. Returns how to take that
     * back when the write is refused.
     */
    beforeCatalogChange?: (tenantId: string, productId: string) => Promise<() => Promise<void>>;
    /** Called after each product or variant write; used to push changes to Shopify. */
    onCatalogChange?: (
      tenantId: string,
      productId: string,
      /** Shopify variants and images the person deleted: the only ones the store may lose. */
      removed?: { variantIds?: readonly string[]; imageUrls?: readonly string[] },
    ) => Promise<unknown>;
    /**
     * Deletes the linked Shopify product while the SATURN deletion is still
     * open; throwing keeps the product on both sides.
     */
    onProductDelete?: (tenantId: string, shopifyProductId: string) => Promise<void>;
    /** Order counts, units and best sellers per product. */
    sales?: ProductSalesService;
  },
): void {
  const { service, requestAuth, audit, importService, beforeCatalogChange, onCatalogChange, onProductDelete, sales } =
    options;

  /** Mirrors a catalog write to Shopify. A failed push never fails the ERP save; it is logged. */
  const notifyCatalogChange = async (tenantId: string, productId: string, removed: { variantIds?: readonly string[]; imageUrls?: readonly string[] } = {}) => {
    if (!onCatalogChange) return;
    try {
      await onCatalogChange(tenantId, productId, removed);
    } catch (error) {
      console.warn("catalog change could not be pushed to Shopify", productId, error);
    }
  };

  /** Runs a catalog write with its edit already on record for Shopify. */
  const recorded = async <T>(tenantId: string, productId: unknown, write: () => Promise<T>): Promise<T> => {
    const takeBack = beforeCatalogChange && typeof productId === "string" ? await beforeCatalogChange(tenantId, productId) : null;
    try {
      return await write();
    } catch (error) {
      await takeBack?.().catch((e: unknown) => console.warn("an unused Shopify edit could not be removed", productId, e));
      throw error;
    }
  };

  app.post(
    "/v1/products",
    { preHandler: requirePermission(requestAuth, "products:write") },
    async (request, reply) => {
      const body = asObject(request.body);
      const { tenantId } = actorAndTenant(requirePrincipal(request));

      const product = await service.createProduct(
        pick<CreateProductRequest>(body, [
          "kind",
          "nameEn",
          "nameAr",
          "descriptionEn",
          "descriptionAr",
          "category",
          "brand",
          "tags",
          "isHazardous",
          "images",
          "status",
        ]),
        tenantId,
      );

      await recordAudit(request, audit, {
        action: "product.created",
        objectType: "product",
        objectId: product.id,
        after: product,
      });

      await notifyCatalogChange(tenantId, product.id);
      reply.status(201);
      return product;
    },
  );

  app.get(
    "/v1/products",
    { preHandler: requirePermission(requestAuth, "products:read") },
    async (request) => {
      const principal = requirePrincipal(request);
      const { tenantId } = actorAndTenant(principal);
      const { limit, cursor } = paginationOf(request);
      const query = (request.query ?? {}) as Record<string, string | undefined>;
      // Sorting by sales shows how products sell: only for people who may read orders.
      if (query.sort === "units" || query.sort === "orders" || query.sort === "revenue") {
        const canReadOrders =
          principal.kind === "user"
            ? userCan(principal.user, "orders:read")
            : principal.apiKey.scopes.includes("orders:read");
        if (!canReadOrders) throw new CatalogValidationError("Sorting by sales needs permission to read orders.");
      }
      // `sort` (newest, name, units, orders, revenue) orders on the server and
      // pages by `offset`; without it, newest first with the cursor as before.
      const sort = query.sort as ProductSortKey | undefined;
      const offset = Math.max(Number(query.offset) || 0, 0);
      const rows = await service.listProducts(tenantId, {
        limit: limit + 1,
        cursor,
        ...(sort ? { sort, offset } : {}),
        ...(query.search ? { search: query.search } : {}),
        ...(query.status ? { status: query.status as ProductStatus } : {}),
        ...(query.stock ? { stock: query.stock as "in" | "low" | "out" } : {}),
        ...minorParam(query.minPrice, "minPriceMinor"),
        ...minorParam(query.maxPrice, "maxPriceMinor"),
        ...(query.brand ? { brand: query.brand } : {}),
        ...(query.category ? { category: query.category } : {}),
        ...(query.tag ? { tag: query.tag } : {}),
        ...(query.sale ? { sale: query.sale as "on" | "none" } : {}),
        ...(query.variants ? { variants: query.variants as "single" | "multiple" } : {}),
        ...minorParam(query.minUnits, "minUnits"),
        ...minorParam(query.maxUnits, "maxUnits"),
      });
      const page = toPage(rows, limit);
      if (sort) {
        return {
          products: page.items,
          nextCursor: null,
          nextOffset: rows.length > limit ? offset + limit : null,
        };
      }
      return { products: page.items, nextCursor: page.nextCursor };
    },
  );

  app.get(
    "/v1/products/summary",
    { preHandler: requirePermission(requestAuth, "products:read") },
    async (request) => {
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      return service.catalogSummary(tenantId);
    },
  );

  app.get(
    "/v1/products/:id",
    { preHandler: requirePermission(requestAuth, "products:read") },
    async (request) => {
      const { id } = request.params as { id: string };
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      return service.getProduct(tenantId, id);
    },
  );

  app.patch(
    "/v1/products/:id",
    { preHandler: requirePermission(requestAuth, "products:write") },
    async (request) => {
      const { id } = request.params as { id: string };
      const body = asObject(request.body);
      const { tenantId } = actorAndTenant(requirePrincipal(request));

      const before = await service.getProduct(tenantId, id);
      const updated = await recorded(tenantId, id, () => service.updateProduct(
        tenantId,
        id,
        pick<UpdateProductRequest>(body, [
          "nameEn",
          "nameAr",
          "descriptionEn",
          "descriptionAr",
          "category",
          "brand",
          "tags",
          "isHazardous",
          "images",
          "status",
        ]),
      ));

      await recordAudit(request, audit, {
        action: "product.updated",
        objectType: "product",
        objectId: id,
        before,
        after: updated,
      });

      // Named on purpose: an image missing for any other reason stays in the store.
      const imageUrls = before.images.filter((url) => !updated.images.includes(url));
      await notifyCatalogChange(tenantId, id, { imageUrls });
      return updated;
    },
  );

  app.delete(
    "/v1/products/:id",
    { preHandler: requirePermission(requestAuth, "products:write") },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      const variants = await service.listVariants(tenantId, id);
      const deleted = await service.deleteProduct(
        tenantId,
        id,
        onProductDelete
          ? (shopifyProductId) => onProductDelete(tenantId, shopifyProductId)
          : undefined,
      );
      await recordAudit(request, audit, {
        action: "product.deleted",
        objectType: "product",
        objectId: id,
        before: { ...deleted, variants: variants.map((v) => v.sku) },
        after: null,
      });
      reply.status(204);
      return null;
    },
  );

  const { changes } = options;
  if (changes) {
    app.get("/v1/products/:id/changes", { preHandler: requirePermission(requestAuth, "products:read") }, async (request) => {
      const { id } = request.params as { id: string };
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      return changes.list(tenantId, id, (request.query as { before?: string }).before);
    });
  }

  if (sales) {
    app.get(
      "/v1/products/sales-summary",
      { preHandler: requirePermission(requestAuth, "orders:read") },
      async (request) => {
        const { tenantId } = actorAndTenant(requirePrincipal(request));
        return { products: await sales.summaries(tenantId) };
      },
    );

    app.get(
      "/v1/products/:id/sales",
      { preHandler: requirePermission(requestAuth, "orders:read") },
      async (request) => {
        const { id } = request.params as { id: string };
        const query = (request.query ?? {}) as Record<string, string | undefined>;
        const { tenantId } = actorAndTenant(requirePrincipal(request));
        return sales.productSales(tenantId, id, { days: query.days });
      },
    );

    app.get(
      "/v1/analytics/products",
      { preHandler: requirePermission(requestAuth, "reports:read") },
      async (request) => {
        const query = (request.query ?? {}) as Record<string, string | undefined>;
        const { tenantId } = actorAndTenant(requirePrincipal(request));
        return sales.performance(tenantId, {
          from: query.from,
          to: query.to,
          days: query.days,
          limit: query.limit,
        });
      },
    );
  }

  app.post(
    "/v1/variants",
    { preHandler: requirePermission(requestAuth, "products:write") },
    async (request, reply) => {
      const body = asObject(request.body);
      const { tenantId } = actorAndTenant(requirePrincipal(request));

      if (typeof body.sku !== "string") {
        throw new CatalogValidationError("sku is required.");
      }

      const variant = await recorded(tenantId, body.productId, () => service.createVariant(
        pick<CreateVariantRequest>(body, [
          "productId",
          "sku",
          "barcode",
          "weightGrams",
          "dimensions",
          "priceMinor",
          "compareAtPriceMinor",
          "currency",
          "attributes",
          "images",
        ]),
        tenantId,
      ));

      await recordAudit(request, audit, {
        action: "variant.created",
        objectType: "variant",
        objectId: variant.id,
        after: variant,
      });

      await notifyCatalogChange(tenantId, variant.productId);
      reply.status(201);
      return variant;
    },
  );

  app.get(
    "/v1/products/:productId/variants",
    { preHandler: requirePermission(requestAuth, "products:read") },
    async (request) => {
      const { productId } = request.params as { productId: string };
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      return { variants: await service.listVariants(tenantId, productId) };
    },
  );

  app.get(
    "/v1/variants/:id",
    { preHandler: requirePermission(requestAuth, "products:read") },
    async (request) => {
      const { id } = request.params as { id: string };
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      return service.getVariant(tenantId, id);
    },
  );

  app.patch(
    "/v1/variants/:id",
    { preHandler: requirePermission(requestAuth, "products:write") },
    async (request) => {
      const { id } = request.params as { id: string };
      const body = asObject(request.body);
      const { tenantId } = actorAndTenant(requirePrincipal(request));

      const before = await service.getVariant(tenantId, id);
      const updated = await recorded(tenantId, before.productId, () => service.updateVariant(
        tenantId,
        id,
        pick<UpdateVariantRequest>(body, [
          "sku",
          "compareAtPriceMinor",
          "barcode",
          "weightGrams",
          "dimensions",
          "priceMinor",
          "currency",
          "attributes",
          "images",
        ]),
      ));

      await recordAudit(request, audit, {
        action: "variant.updated",
        objectType: "variant",
        objectId: id,
        before,
        after: updated,
      });

      await notifyCatalogChange(tenantId, updated.productId);
      return updated;
    },
  );

  app.delete(
    "/v1/variants/:id",
    { preHandler: requirePermission(requestAuth, "products:write") },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      const before = await service.getVariant(tenantId, id);
      const deleted = await recorded(tenantId, before.productId, () => service.deleteVariant(tenantId, id));
      await recordAudit(request, audit, {
        action: "variant.deleted",
        objectType: "variant",
        objectId: id,
        before: deleted,
        after: null,
      });
      // Named on purpose: the push refuses to leave out any other variant.
      await notifyCatalogChange(tenantId, deleted.productId, { variantIds: deleted.shopifyVariantId ? [deleted.shopifyVariantId] : [] });
      reply.status(204);
      return null;
    },
  );

  if (importService) {
    app.post(
      "/v1/products/import",
      { preHandler: requirePermission(requestAuth, "products:write") },
      async (request) => {
        const body = asObject(request.body);
        const { tenantId } = actorAndTenant(requirePrincipal(request));

        const format = body.format;
        if (format !== "csv" && format !== "xlsx") {
          throw new CatalogValidationError('format must be "csv" or "xlsx".');
        }
        if (typeof body.content !== "string" || body.content === "") {
          throw new CatalogValidationError("content is required.");
        }
        const dryRun = body.dryRun !== false;

        const rows =
          format === "csv"
            ? parseCsv(body.content)
            : parseXlsx(Buffer.from(body.content, "base64"));

        const result = await importService.import(rows, tenantId, {
          dryRun,
          now: new Date(),
        });

        if (!dryRun && result.createdCount > 0) {
          await recordAudit(request, audit, {
            action: "product.imported",
            objectType: "product",
            objectId: null,
            after: {
              totalRows: result.totalRows,
              createdCount: result.createdCount,
              errorCount: result.errors.length,
            },
          });
        }

        return result;
      },
    );
  }
}

/** A minor-units query value (`?minPrice=`), checked by the service. */
function minorParam<K extends string>(value: string | undefined, key: K): Partial<Record<K, number>> {
  if (value === undefined || value === "") return {};
  return { [key]: Number(value) } as Partial<Record<K, number>>;
}
