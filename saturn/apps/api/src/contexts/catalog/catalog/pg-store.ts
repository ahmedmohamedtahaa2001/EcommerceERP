import { withOrg } from "../../../infrastructure/supabase/with-org";
import { appendOutboxEvent } from "@saturn/events";
import type { Pool } from "pg";

import { CatalogHasHistoryError, LastVariantError } from "./errors";
import { NOT_SOLD } from "./sales";
import type {
  CatalogSummary,
  ProductKind,
  ProductListFilter,
  ProductSortKey,
  ProductListSummary,
  ProductRecord,
  ProductStatus,
  ProductStore,
  VariantDimensions,
  DeletedVariant,
  VariantRecord,
  VariantStore,
} from "./types";
import { LOW_STOCK_UNITS } from "./types";

interface ProductRow {
  id: string;
  organization_id: string;
  kind: string;
  name_ar: string;
  name_en: string;
  description_ar: string | null;
  description_en: string | null;
  category: string | null;
  brand: string | null;
  tags: string[];
  is_hazardous: boolean;
  images: string[];
  status: string;
  created_at: Date;
  updated_at: Date;
}

interface VariantRow {
  id: string;
  organization_id: string;
  product_id: string;
  sku: string;
  barcode: string | null;
  weight_grams: number | null;
  dimensions: VariantDimensions;
  price_minor: number | null;
  compare_at_price_minor: number | null;
  currency: string;
  attributes: Record<string, string>;
  images: string[];
  created_at: Date;
  updated_at: Date;
}

interface SummaryColumns {
  variant_count: number;
  min_price_minor: number | null;
  max_price_minor: number | null;
  compare_at_minor: number | null;
  currency: string | null;
  on_hand_units: string | number;
}

function toSummary(row: SummaryColumns): ProductListSummary {
  return {
    variantCount: Number(row.variant_count),
    minPriceMinor: row.min_price_minor === null ? null : Number(row.min_price_minor),
    maxPriceMinor: row.max_price_minor === null ? null : Number(row.max_price_minor),
    compareAtMinor: row.compare_at_minor === null ? null : Number(row.compare_at_minor),
    currency: row.currency,
    onHandUnits: Number(row.on_hand_units),
  };
}

function toProduct(row: ProductRow): ProductRecord {
  return {
    id: row.id,
    tenantId: row.organization_id,
    kind: row.kind as ProductKind,
    nameAr: row.name_ar,
    nameEn: row.name_en,
    descriptionAr: row.description_ar,
    descriptionEn: row.description_en,
    category: row.category,
    brand: row.brand,
    tags: row.tags,
    isHazardous: row.is_hazardous,
    images: row.images,
    status: row.status as ProductStatus,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toVariant(row: VariantRow): VariantRecord {
  return {
    id: row.id,
    tenantId: row.organization_id,
    productId: row.product_id,
    sku: row.sku,
    barcode: row.barcode,
    weightGrams: row.weight_grams,
    dimensions: row.dimensions,
    priceMinor: row.price_minor,
    compareAtPriceMinor: row.compare_at_price_minor ?? null,
    currency: row.currency,
    attributes: row.attributes,
    images: row.images,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** Sales sorts → the sold-totals column they order by. */
const SALES_SORT: Record<ProductSortKey, "units" | "orders" | "revenue" | null> = {
  newest: null,
  name: null,
  units: "units",
  orders: "orders",
  revenue: "revenue",
};

export class PgProductStore implements ProductStore {
  constructor(private readonly pool: Pool) {}

  async create(record: ProductRecord): Promise<void> {
    await withOrg(this.pool, record.tenantId, async (client) => {
      await client.query(
        `insert into products
           (id, organization_id, kind, name_ar, name_en, description_ar, description_en,
            category, brand, tags, is_hazardous, images, status, created_at, updated_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11, $12::jsonb, $13, $14, $15)`,
        [
          record.id,
          record.tenantId,
          record.kind,
          record.nameAr,
          record.nameEn,
          record.descriptionAr,
          record.descriptionEn,
          record.category,
          record.brand,
          JSON.stringify(record.tags),
          record.isHazardous,
          JSON.stringify(record.images),
          record.status,
          record.createdAt,
          record.updatedAt,
        ],
      );
      // Same transaction, same client: if either write fails, both roll
      // back together — the outbox can never record an event for a
      // product that doesn't exist, or vice versa.
      await appendOutboxEvent(client, {
        tenantId: record.tenantId,
        eventType: "product.created",
        payload: record,
      });
    });
  }

  async getById(tenantId: string, id: string): Promise<ProductRecord | null> {
    return withOrg(this.pool, tenantId, async (client) => {
      const result = await client.query<ProductRow>(
        `select * from products where organization_id = $1 and id = $2`,
        [tenantId, id],
      );
      const row = result.rows[0];
      return row ? toProduct(row) : null;
    });
  }

  async list(
    tenantId: string,
    filter: ProductListFilter = {},
  ): Promise<ProductRecord[]> {
    return withOrg(this.pool, tenantId, async (client) => {
      // Factory materials are inventory items, not store products: the
      // catalog lists only what the store sells.
      const conditions = ["p.organization_id = $1", "p.kind <> 'material'"];
      const params: unknown[] = [tenantId];
      if (filter.cursor && !filter.sort) {
        params.push(filter.cursor.createdAt, filter.cursor.id);
        conditions.push(
          `(p.created_at, p.id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`,
        );
      }
      if (filter.status) {
        params.push(filter.status);
        conditions.push(`p.status = $${params.length}`);
      }
      const search = filter.search?.trim();
      if (search) {
        params.push(`%${search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
        const n = params.length;
        // Shopify's product ID (the number in its admin URL) and SATURN's own
        // id find a product too, exactly.
        params.push(search);
        const exact = params.length;
        conditions.push(
          `(p.name_en ilike $${n} or p.name_ar ilike $${n} or p.id::text = $${exact}
            or exists (select 1 from variants v
                        where v.organization_id = p.organization_id and v.product_id = p.id
                          and (v.sku ilike $${n} or v.barcode ilike $${n}))
            or exists (select 1 from shopify_product_links sl
                        where sl.organization_id = p.organization_id and sl.product_id = p.id
                          and sl.shopify_product_id = 'gid://shopify/Product/' || $${exact}))`,
        );
      }
      if (filter.stock) {
        params.push(LOW_STOCK_UNITS);
        const units = `(select coalesce(sum(sb.quantity), 0) from stock_balances sb
                          join variants sv on sv.id = sb.variant_id
                         where sb.organization_id = p.organization_id and sv.product_id = p.id
                           and sb.bucket = 'on_hand')`;
        conditions.push(
          filter.stock === "out"
            ? `${units} <= 0`
            : filter.stock === "low"
              ? `${units} between 1 and $${params.length}`
              : `${units} > $${params.length}`,
        );
      }
      if (filter.minPriceMinor !== undefined || filter.maxPriceMinor !== undefined) {
        const range: string[] = [];
        if (filter.minPriceMinor !== undefined) {
          params.push(filter.minPriceMinor);
          range.push(`pv.price_minor >= $${params.length}`);
        }
        if (filter.maxPriceMinor !== undefined) {
          params.push(filter.maxPriceMinor);
          range.push(`pv.price_minor <= $${params.length}`);
        }
        conditions.push(
          `exists (select 1 from variants pv where pv.organization_id = p.organization_id
                     and pv.product_id = p.id and ${range.join(" and ")})`,
        );
      }
      if (filter.brand) {
        params.push(filter.brand);
        conditions.push(`p.brand = $${params.length}`);
      }
      if (filter.category) {
        params.push(filter.category);
        conditions.push(`p.category = $${params.length}`);
      }
      if (filter.tag) {
        params.push(filter.tag);
        conditions.push(`p.tags ? $${params.length}`);
      }
      if (filter.sale === "on") {
        conditions.push(
          `exists (select 1 from variants sv where sv.organization_id = p.organization_id and sv.product_id = p.id
                     and sv.compare_at_price_minor > sv.price_minor)`,
        );
      } else if (filter.sale === "none") {
        conditions.push(
          `not exists (select 1 from variants sv where sv.organization_id = p.organization_id and sv.product_id = p.id
                         and sv.compare_at_price_minor is not null)`,
        );
      }
      if (filter.variants) {
        const count = `(select count(*) from variants cv where cv.organization_id = p.organization_id and cv.product_id = p.id)`;
        conditions.push(filter.variants === "single" ? `${count} = 1` : `${count} > 1`);
      }
      if (filter.minUnits !== undefined || filter.maxUnits !== undefined) {
        const units = `(select coalesce(sum(ub.quantity), 0) from stock_balances ub
                          join variants uv on uv.id = ub.variant_id
                         where ub.organization_id = p.organization_id and uv.product_id = p.id
                           and ub.bucket = 'on_hand')`;
        if (filter.minUnits !== undefined) {
          params.push(filter.minUnits);
          conditions.push(`${units} >= $${params.length}`);
        }
        if (filter.maxUnits !== undefined) {
          params.push(filter.maxUnits);
          conditions.push(`${units} <= $${params.length}`);
        }
      }
      let limit = "";
      if (filter.limit !== undefined) {
        params.push(filter.limit);
        limit = `limit $${params.length}`;
      }
      if (filter.sort && filter.offset) {
        params.push(filter.offset);
        limit += ` offset $${params.length}`;
      }
      const sales = SALES_SORT[filter.sort ?? "newest"];
      // Sales sorts add up every product's sold totals in one pass (same rule
      // as the sales summary). Measured on 100k orders: ~30 ms; a per-product
      // lateral sum took ~400 ms.
      const salesJoin = sales
        ? `left join (
             select sv.product_id,
                    count(distinct o.id)::bigint as orders,
                    sum(l.quantity)::bigint as units,
                    sum(l.quantity::bigint * l.unit_price_minor)::bigint as revenue
               from order_lines l
               join variants sv on sv.id = l.variant_id
               join orders o on o.id = l.order_id and o.organization_id = l.organization_id
              where l.organization_id = $1 and o.status not in ${NOT_SOLD}
              group by sv.product_id
           ) sales on sales.product_id = p.id`
        : "";
      const order =
        filter.sort === "name"
          ? "lower(p.name_en) asc, p.id asc"
          : sales
            ? `coalesce(sales.${sales}, 0) desc, p.created_at desc, p.id desc`
            : "p.created_at desc, p.id desc";
      // One pass over the page's variants and stock (no query per product).
      const result = await client.query<ProductRow & SummaryColumns>(
        `with page as (
           select p.*, row_number() over (order by ${order}) as page_position
             from products p ${salesJoin}
            where ${conditions.join(" and ")}
            order by ${order}
            ${limit}
         )
         select page.*, vs.variant_count, vs.min_price_minor, vs.max_price_minor, vs.compare_at_minor,
                vs.currency, coalesce(st.units, 0) as on_hand_units
           from page
           left join lateral (
             select count(*)::int as variant_count,
                    min(v.price_minor) as min_price_minor,
                    max(v.price_minor) as max_price_minor,
                    max(v.compare_at_price_minor) filter (where v.compare_at_price_minor > v.price_minor) as compare_at_minor,
                    min(v.currency) as currency
               from variants v
              where v.organization_id = page.organization_id and v.product_id = page.id
           ) vs on true
           left join lateral (
             select sum(b.quantity)::bigint as units
               from stock_balances b
               join variants bv on bv.id = b.variant_id
              where b.organization_id = page.organization_id and bv.product_id = page.id
                and b.bucket = 'on_hand'
           ) st on true
          order by page.page_position`,
        params,
      );
      return result.rows.map((row) => ({ ...toProduct(row), summary: toSummary(row) }));
    });
  }

  async summary(tenantId: string): Promise<CatalogSummary> {
    return withOrg(this.pool, tenantId, async (client) => {
      const counts = await client.query<{ total: number; active: number; draft: number; archived: number }>(
        `select count(*)::int as total,
                count(*) filter (where status = 'active')::int as active,
                count(*) filter (where status = 'draft')::int as draft,
                count(*) filter (where status = 'archived')::int as archived
           from products where organization_id = $1 and kind <> 'material'`,
        [tenantId],
      );
      const facets = await client.query<{ brands: string[] | null; categories: string[] | null; tags: string[] | null }>(
        `select
           (select array_agg(distinct brand order by brand) from products
             where organization_id = $1 and kind <> 'material' and brand is not null and brand <> '') as brands,
           (select array_agg(distinct category order by category) from products
             where organization_id = $1 and kind <> 'material' and category is not null and category <> '') as categories,
           (select array_agg(distinct t order by t) from products, jsonb_array_elements_text(tags) t
             where organization_id = $1 and kind <> 'material' and jsonb_typeof(tags) = 'array' and t <> '') as tags`,
        [tenantId],
      );
      const f = facets.rows[0];
      return {
        counts: counts.rows[0] ?? { total: 0, active: 0, draft: 0, archived: 0 },
        brands: f?.brands ?? [],
        categories: f?.categories ?? [],
        tags: f?.tags ?? [],
      };
    });
  }

  async delete(
    tenantId: string,
    id: string,
    beforeCommit?: (shopifyProductId: string | null) => Promise<void>,
  ): Promise<ProductRecord | null> {
    return withOrg(this.pool, tenantId, async (client) => {
      const current = await client.query<ProductRow>(
        `select * from products where organization_id = $1 and id = $2 for update`,
        [tenantId, id],
      );
      const row = current.rows[0];
      if (!row) return null;
      const link = await client.query<{ shopify_product_id: string }>(
        `select shopify_product_id from shopify_product_links where organization_id = $1 and product_id = $2`,
        [tenantId, id],
      );
      try {
        // Empty stock rows are not history; anything else blocks the delete.
        await client.query(
          `delete from stock_balances b using variants v
            where b.organization_id = $1 and v.organization_id = $1 and b.variant_id = v.id
              and v.product_id = $2 and b.quantity = 0`,
          [tenantId, id],
        );
        await client.query(`delete from variants where organization_id = $1 and product_id = $2`, [tenantId, id]);
        await client.query(`delete from products where organization_id = $1 and id = $2`, [tenantId, id]);
      } catch (error) {
        if (isForeignKeyViolation(error)) throw new CatalogHasHistoryError("product");
        throw error;
      }
      await appendOutboxEvent(client, {
        tenantId,
        eventType: "product.deleted",
        payload: { id, nameEn: row.name_en, shopifyProductId: link.rows[0]?.shopify_product_id ?? null },
      });
      await beforeCommit?.(link.rows[0]?.shopify_product_id ?? null);
      return toProduct(row);
    });
  }

  async update(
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
  ): Promise<ProductRecord | null> {
    return withOrg(this.pool, tenantId, async (client) => {
      const result = await client.query<ProductRow>(
        `update products set
           name_ar = coalesce($3, name_ar),
           name_en = coalesce($4, name_en),
           description_ar = case when $5 then $6 else description_ar end,
           description_en = case when $7 then $8 else description_en end,
           category = case when $9 then $10 else category end,
           brand = case when $11 then $12 else brand end,
           tags = coalesce($13::jsonb, tags),
           is_hazardous = coalesce($14, is_hazardous),
           images = coalesce($15::jsonb, images),
           status = coalesce($16, status),
           updated_at = $17
         where organization_id = $1 and id = $2
         returning *`,
        [
          tenantId,
          id,
          fields.nameAr ?? null,
          fields.nameEn ?? null,
          "descriptionAr" in fields,
          fields.descriptionAr ?? null,
          "descriptionEn" in fields,
          fields.descriptionEn ?? null,
          "category" in fields,
          fields.category ?? null,
          "brand" in fields,
          fields.brand ?? null,
          fields.tags !== undefined ? JSON.stringify(fields.tags) : null,
          fields.isHazardous ?? null,
          fields.images !== undefined ? JSON.stringify(fields.images) : null,
          fields.status ?? null,
          updatedAt,
        ],
      );
      const row = result.rows[0];
      return row ? toProduct(row) : null;
    });
  }
}

export class PgVariantStore implements VariantStore {
  constructor(private readonly pool: Pool) {}

  async create(record: VariantRecord): Promise<void> {
    await withOrg(this.pool, record.tenantId, (client) =>
      client.query(
        `insert into variants
           (id, organization_id, product_id, sku, barcode, weight_grams, dimensions,
            price_minor, currency, attributes, images, created_at, updated_at, compare_at_price_minor)
         values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10::jsonb, $11::jsonb, $12, $13, $14)`,
        [
          record.id,
          record.tenantId,
          record.productId,
          record.sku,
          record.barcode,
          record.weightGrams,
          JSON.stringify(record.dimensions),
          record.priceMinor,
          record.currency,
          JSON.stringify(record.attributes),
          JSON.stringify(record.images),
          record.createdAt,
          record.updatedAt,
          record.compareAtPriceMinor,
        ],
      ),
    );
  }

  async getById(tenantId: string, id: string): Promise<VariantRecord | null> {
    return withOrg(this.pool, tenantId, async (client) => {
      const result = await client.query<VariantRow>(
        `select * from variants where organization_id = $1 and id = $2`,
        [tenantId, id],
      );
      const row = result.rows[0];
      return row ? toVariant(row) : null;
    });
  }

  async getBySku(tenantId: string, sku: string): Promise<VariantRecord | null> {
    return withOrg(this.pool, tenantId, async (client) => {
      const result = await client.query<VariantRow>(
        `select * from variants where organization_id = $1 and sku = $2`,
        [tenantId, sku],
      );
      const row = result.rows[0];
      return row ? toVariant(row) : null;
    });
  }

  async listByProduct(
    tenantId: string,
    productId: string,
  ): Promise<VariantRecord[]> {
    return withOrg(this.pool, tenantId, async (client) => {
      const result = await client.query<VariantRow>(
        `select * from variants where organization_id = $1 and product_id = $2
          order by created_at asc, id asc`,
        [tenantId, productId],
      );
      return result.rows.map(toVariant);
    });
  }

  async update(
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
  ): Promise<VariantRecord | null> {
    return withOrg(this.pool, tenantId, async (client) => {
      const result = await client.query<VariantRow>(
        `update variants set
           sku = coalesce($14, sku),
           compare_at_price_minor = case when $15 then $16::integer else compare_at_price_minor end,
           barcode = case when $3 then $4 else barcode end,
           weight_grams = case when $5 then $6::integer else weight_grams end,
           dimensions = coalesce($7::jsonb, dimensions),
           price_minor = case when $8 then $9::integer else price_minor end,
           currency = coalesce($10, currency),
           attributes = coalesce($11::jsonb, attributes),
           images = coalesce($12::jsonb, images),
           updated_at = $13
         where organization_id = $1 and id = $2
         returning *`,
        [
          tenantId,
          id,
          "barcode" in fields,
          fields.barcode ?? null,
          "weightGrams" in fields,
          fields.weightGrams ?? null,
          fields.dimensions !== undefined
            ? JSON.stringify(fields.dimensions)
            : null,
          "priceMinor" in fields,
          fields.priceMinor ?? null,
          fields.currency ?? null,
          fields.attributes !== undefined
            ? JSON.stringify(fields.attributes)
            : null,
          fields.images !== undefined ? JSON.stringify(fields.images) : null,
          updatedAt,
          fields.sku ?? null,
          "compareAtPriceMinor" in fields,
          fields.compareAtPriceMinor ?? null,
        ],
      );
      const row = result.rows[0];
      return row ? toVariant(row) : null;
    });
  }

  async delete(tenantId: string, id: string): Promise<DeletedVariant | null> {
    return withOrg(this.pool, tenantId, async (client) => {
      const current = await client.query<VariantRow>(
        `select * from variants where organization_id = $1 and id = $2 for update`,
        [tenantId, id],
      );
      const row = current.rows[0];
      if (!row) return null;
      const siblings = await client.query<{ count: number }>(
        `select count(*)::int as count from variants
          where organization_id = $1 and product_id = $2 and id <> $3`,
        [tenantId, row.product_id, id],
      );
      if (siblings.rows[0]!.count === 0) throw new LastVariantError();
      const link = await client.query<{ shopify_variant_id: string }>(
        `select shopify_variant_id from shopify_variant_links where organization_id = $1 and variant_id = $2`,
        [tenantId, id],
      );
      try {
        await client.query(
          `delete from stock_balances where organization_id = $1 and variant_id = $2 and quantity = 0`,
          [tenantId, id],
        );
        await client.query(`delete from variants where organization_id = $1 and id = $2`, [tenantId, id]);
      } catch (error) {
        if (isForeignKeyViolation(error)) throw new CatalogHasHistoryError("variant");
        throw error;
      }
      // The product changed: the Shopify push (and its hourly backstop) sees it.
      await client.query(
        `update products set updated_at = now() where organization_id = $1 and id = $2`,
        [tenantId, row.product_id],
      );
      return { ...toVariant(row), shopifyVariantId: link.rows[0]?.shopify_variant_id ?? null };
    });
  }
}

function isForeignKeyViolation(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === "23503";
}
