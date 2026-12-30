import type { Pool } from "pg";

import { withOrg } from "../../../infrastructure/supabase/with-org";
import { CatalogValidationError, ProductNotFoundError } from "./errors";

/**
 * Sales of the catalog, read from order lines: how many orders each product
 * is in, units, revenue, and the best and slowest sellers over a period.
 *
 * A sale is a line of an order that was not cancelled and did not come back
 * to the sender; those returned orders are counted on their own. Revenue is
 * the line value (unit price × quantity) before order-level discounts and
 * shipping. Units count every order; revenue counts the business currency only,
 * because money is never added across currencies.
 */

/** Orders that never became a sale. */
/** Order statuses that do not count as sold. */
export const NOT_SOLD = `('cancelled', 'returned_to_sender')`;
const BUSINESS_CURRENCY = `(select default_currency from organizations where id = $1)`;
const MAX_RANGE_DAYS = 366 * 2;
const DAY_MS = 86_400_000;

export interface ProductSalesSummary {
  productId: string;
  orders: number;
  units: number;
  revenueMinor: number;
  lastOrderedAt: string | null;
}

export interface ProductSalesDetail extends Omit<ProductSalesSummary, "productId"> {
  productId: string;
  currency: string | null;
  returnedOrders: number;
  cancelledOrders: number;
  /** Per variant, best seller first. */
  variants: Array<{
    variantId: string;
    sku: string;
    orders: number;
    units: number;
    revenueMinor: number;
  }>;
  /** Units and revenue per day over the last `days` days (oldest first, gaps filled). */
  daily: Array<{ date: string; units: number; revenueMinor: number }>;
  /** Latest orders containing the product, of any status. */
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

export interface ProductRanking {
  productId: string;
  nameEn: string;
  nameAr: string;
  image: string | null;
  category: string | null;
  orders: number;
  units: number;
  revenueMinor: number;
  /** Share of the period's units, 0..1. */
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
  /** Active products that sold nothing in the period (oldest first). */
  notSelling: Array<{ productId: string; nameEn: string; nameAr: string; image: string | null; createdAt: string }>;
  byCategory: Array<{ category: string | null; units: number; revenueMinor: number }>;
  /** Units per day across the catalog. */
  daily: Array<{ date: string; units: number; revenueMinor: number }>;
}

/** Fills the days the query returned nothing for. Pure, for tests. */
export function fillDays(
  rows: ReadonlyArray<{ date: string; units: number; revenueMinor: number }>,
  from: Date,
  to: Date,
): Array<{ date: string; units: number; revenueMinor: number }> {
  const byDate = new Map(rows.map((r) => [r.date, r]));
  const out: Array<{ date: string; units: number; revenueMinor: number }> = [];
  const start = Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate());
  for (let t = start; t <= to.getTime(); t += DAY_MS) {
    const date = new Date(t).toISOString().slice(0, 10);
    out.push(byDate.get(date) ?? { date, units: 0, revenueMinor: 0 });
  }
  return out;
}

/** The period a report covers: `from`/`to` ISO dates, or the last `days` days (default 30). */
export function resolveRange(
  input: { from?: unknown; to?: unknown; days?: unknown },
  now: Date,
): { from: Date; to: Date } {
  const parse = (value: unknown, field: string): Date | null => {
    if (value === undefined || value === null || value === "") return null;
    const date = new Date(String(value));
    if (Number.isNaN(date.getTime())) {
      throw new CatalogValidationError(`${field} must be an ISO date.`);
    }
    return date;
  };
  const to = parse(input.to, "to") ?? now;
  let from = parse(input.from, "from");
  if (!from) {
    const days = input.days === undefined || input.days === "" ? 30 : Number(input.days);
    if (!Number.isInteger(days) || days < 1 || days > MAX_RANGE_DAYS) {
      throw new CatalogValidationError(`days must be a whole number from 1 to ${MAX_RANGE_DAYS}.`);
    }
    from = new Date(to.getTime() - days * DAY_MS);
  }
  if (from > to) throw new CatalogValidationError("from must be before to.");
  if (to.getTime() - from.getTime() > MAX_RANGE_DAYS * DAY_MS) {
    throw new CatalogValidationError(`The period can be at most ${MAX_RANGE_DAYS} days.`);
  }
  return { from, to };
}

export class ProductSalesService {
  constructor(
    private readonly pool: Pool,
    private readonly clock: { now(): Date } = { now: () => new Date() },
  ) {}

  /** All-time order counts, units and revenue for every product that has sold. */
  async summaries(tenantId: string): Promise<ProductSalesSummary[]> {
    return withOrg(this.pool, tenantId, async (client) => {
      const r = await client.query<{
        product_id: string;
        orders: number;
        units: number;
        revenue_minor: string;
        last_ordered_at: Date | null;
      }>(
        `select v.product_id,
                count(distinct o.id)::int as orders,
                coalesce(sum(l.quantity), 0)::int as units,
                coalesce(sum(l.quantity::bigint * l.unit_price_minor) filter (where o.currency = ${BUSINESS_CURRENCY}), 0)::text as revenue_minor,
                max(o.created_at) as last_ordered_at
           from order_lines l
           join orders o on o.id = l.order_id and o.organization_id = l.organization_id
           join variants v on v.id = l.variant_id and v.organization_id = l.organization_id
          where l.organization_id = $1 and o.status not in ${NOT_SOLD}
          group by v.product_id`,
        [tenantId],
      );
      return r.rows.map((row) => ({
        productId: row.product_id,
        orders: row.orders,
        units: row.units,
        revenueMinor: Number(row.revenue_minor),
        lastOrderedAt: row.last_ordered_at?.toISOString() ?? null,
      }));
    });
  }

  /** One product's sales: totals, per variant, per day and its latest orders. */
  async productSales(
    tenantId: string,
    productId: string,
    options: { days?: unknown } = {},
  ): Promise<ProductSalesDetail> {
    const { from, to } = resolveRange({ days: options.days ?? 30 }, this.clock.now());
    return withOrg(this.pool, tenantId, async (client) => {
      const exists = await client.query(
        `select 1 from products where organization_id = $1 and id = $2`,
        [tenantId, productId],
      );
      if ((exists.rowCount ?? 0) === 0) throw new ProductNotFoundError();

      const totals = await client.query<{
        orders: number;
        units: number;
        revenue_minor: string;
        last_ordered_at: Date | null;
        currency: string | null;
        returned_orders: number;
        cancelled_orders: number;
      }>(
        `select count(distinct o.id) filter (where o.status not in ${NOT_SOLD})::int as orders,
                coalesce(sum(l.quantity) filter (where o.status not in ${NOT_SOLD}), 0)::int as units,
                coalesce(sum(l.quantity::bigint * l.unit_price_minor)
                           filter (where o.status not in ${NOT_SOLD} and o.currency = ${BUSINESS_CURRENCY}), 0)::text as revenue_minor,
                max(o.created_at) filter (where o.status not in ${NOT_SOLD}) as last_ordered_at,
                ${BUSINESS_CURRENCY} as currency,
                count(distinct o.id) filter (where o.status = 'returned_to_sender')::int as returned_orders,
                count(distinct o.id) filter (where o.status = 'cancelled')::int as cancelled_orders
           from order_lines l
           join orders o on o.id = l.order_id and o.organization_id = l.organization_id
           join variants v on v.id = l.variant_id and v.organization_id = l.organization_id
          where l.organization_id = $1 and v.product_id = $2`,
        [tenantId, productId],
      );
      const variants = await client.query<{
        variant_id: string;
        sku: string;
        orders: number;
        units: number;
        revenue_minor: string;
      }>(
        `select v.id as variant_id, v.sku, s.orders, s.units, s.revenue_minor
           from variants v
           cross join lateral (
             select count(distinct o.id)::int as orders,
                    coalesce(sum(l.quantity), 0)::int as units,
                    coalesce(sum(l.quantity::bigint * l.unit_price_minor) filter (where o.currency = ${BUSINESS_CURRENCY}), 0)::text as revenue_minor
               from order_lines l
               join orders o on o.id = l.order_id and o.organization_id = l.organization_id
              where l.organization_id = v.organization_id and l.variant_id = v.id
                and o.status not in ${NOT_SOLD}) s
          where v.organization_id = $1 and v.product_id = $2
          order by s.units desc, v.sku`,
        [tenantId, productId],
      );
      const daily = await client.query<{ date: string; units: number; revenue_minor: string }>(
        `select to_char(o.created_at at time zone 'UTC', 'YYYY-MM-DD') as date,
                sum(l.quantity)::int as units,
                coalesce(sum(l.quantity::bigint * l.unit_price_minor) filter (where o.currency = ${BUSINESS_CURRENCY}), 0)::text as revenue_minor
           from order_lines l
           join orders o on o.id = l.order_id and o.organization_id = l.organization_id
           join variants v on v.id = l.variant_id and v.organization_id = l.organization_id
          where l.organization_id = $1 and v.product_id = $2
            and o.status not in ${NOT_SOLD}
            and o.created_at >= $3 and o.created_at <= $4
          group by 1 order by 1`,
        [tenantId, productId, from, to],
      );
      const recent = await client.query<{
        order_id: string;
        order_number: string;
        status: string;
        created_at: Date;
        customer_name: string | null;
        units: number;
        line_total_minor: string;
        currency: string;
      }>(
        `select o.id as order_id, o.order_number, o.status, o.created_at,
                c.full_name as customer_name,
                sum(l.quantity)::int as units,
                sum(l.quantity::bigint * l.unit_price_minor)::text as line_total_minor,
                o.currency
           from order_lines l
           join orders o on o.id = l.order_id and o.organization_id = l.organization_id
           join variants v on v.id = l.variant_id and v.organization_id = l.organization_id
           left join customers c on c.id = o.customer_id and c.organization_id = o.organization_id
          where l.organization_id = $1 and v.product_id = $2
          group by o.id, c.full_name
          order by o.created_at desc
          limit 20`,
        [tenantId, productId],
      );
      const t = totals.rows[0]!;
      return {
        productId,
        orders: t.orders,
        units: t.units,
        revenueMinor: Number(t.revenue_minor),
        lastOrderedAt: t.last_ordered_at?.toISOString() ?? null,
        currency: t.currency,
        returnedOrders: t.returned_orders,
        cancelledOrders: t.cancelled_orders,
        variants: variants.rows.map((row) => ({
          variantId: row.variant_id,
          sku: row.sku,
          orders: row.orders,
          units: row.units,
          revenueMinor: Number(row.revenue_minor),
        })),
        daily: fillDays(
          daily.rows.map((row) => ({
            date: row.date,
            units: row.units,
            revenueMinor: Number(row.revenue_minor),
          })),
          from,
          to,
        ),
        recentOrders: recent.rows.map((row) => ({
          orderId: row.order_id,
          orderNumber: row.order_number,
          status: row.status,
          createdAt: row.created_at.toISOString(),
          customerName: row.customer_name,
          units: row.units,
          lineTotalMinor: Number(row.line_total_minor),
          currency: row.currency,
        })),
      };
    });
  }

  /** Best and slowest sellers over a period. */
  async performance(
    tenantId: string,
    input: { from?: unknown; to?: unknown; days?: unknown; limit?: unknown },
  ): Promise<ProductPerformance> {
    const { from, to } = resolveRange(input, this.clock.now());
    const limit = input.limit === undefined || input.limit === "" ? 10 : Number(input.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
      throw new CatalogValidationError("limit must be a whole number from 1 to 50.");
    }
    return withOrg(this.pool, tenantId, async (client) => {
      const sold = await client.query<{
        product_id: string;
        name_en: string;
        name_ar: string;
        image: string | null;
        category: string | null;
        orders: number;
        units: number;
        revenue_minor: string;
      }>(
        `select p.id as product_id, p.name_en, p.name_ar, p.images->>0 as image, p.category,
                count(distinct o.id)::int as orders,
                sum(l.quantity)::int as units,
                coalesce(sum(l.quantity::bigint * l.unit_price_minor) filter (where o.currency = ${BUSINESS_CURRENCY}), 0)::text as revenue_minor
           from order_lines l
           join orders o on o.id = l.order_id and o.organization_id = l.organization_id
           join variants v on v.id = l.variant_id and v.organization_id = l.organization_id
           join products p on p.id = v.product_id and p.organization_id = v.organization_id
          where l.organization_id = $1 and o.status not in ${NOT_SOLD}
            and o.created_at >= $2 and o.created_at <= $3
          group by p.id`,
        [tenantId, from, to],
      );
      const totals = await client.query<{ orders: number; currency: string | null }>(
        `select count(distinct o.id)::int as orders, ${BUSINESS_CURRENCY} as currency
           from orders o
          where o.organization_id = $1 and o.status not in ${NOT_SOLD}
            and o.created_at >= $2 and o.created_at <= $3
            and exists (select 1 from order_lines l where l.order_id = o.id)`,
        [tenantId, from, to],
      );
      const notSelling = await client.query<{
        product_id: string;
        name_en: string;
        name_ar: string;
        image: string | null;
        created_at: Date;
      }>(
        `select p.id as product_id, p.name_en, p.name_ar, p.images->>0 as image, p.created_at
           from products p
          where p.organization_id = $1 and p.status = 'active'
            and not exists (
              select 1 from order_lines l
                join orders o on o.id = l.order_id and o.organization_id = l.organization_id
                join variants v on v.id = l.variant_id and v.organization_id = l.organization_id
               where l.organization_id = p.organization_id and v.product_id = p.id
                 and o.status not in ${NOT_SOLD}
                 and o.created_at >= $2 and o.created_at <= $3)
          order by p.created_at asc
          limit $4`,
        [tenantId, from, to, limit],
      );
      const daily = await client.query<{ date: string; units: number; revenue_minor: string }>(
        `select to_char(o.created_at at time zone 'UTC', 'YYYY-MM-DD') as date,
                sum(l.quantity)::int as units,
                coalesce(sum(l.quantity::bigint * l.unit_price_minor) filter (where o.currency = ${BUSINESS_CURRENCY}), 0)::text as revenue_minor
           from order_lines l
           join orders o on o.id = l.order_id and o.organization_id = l.organization_id
          where l.organization_id = $1 and o.status not in ${NOT_SOLD}
            and o.created_at >= $2 and o.created_at <= $3
          group by 1 order by 1`,
        [tenantId, from, to],
      );

      const rows = sold.rows.map((row) => ({
        productId: row.product_id,
        nameEn: row.name_en,
        nameAr: row.name_ar,
        image: row.image,
        category: row.category,
        orders: row.orders,
        units: row.units,
        revenueMinor: Number(row.revenue_minor),
      }));
      return rankProducts(rows, {
        from,
        to,
        limit,
        orders: totals.rows[0]?.orders ?? 0,
        currency: totals.rows[0]?.currency ?? null,
        notSelling: notSelling.rows.map((row) => ({
          productId: row.product_id,
          nameEn: row.name_en,
          nameAr: row.name_ar,
          image: row.image,
          createdAt: row.created_at.toISOString(),
        })),
        daily: fillDays(
          daily.rows.map((row) => ({
            date: row.date,
            units: row.units,
            revenueMinor: Number(row.revenue_minor),
          })),
          from,
          to,
        ),
      });
    });
  }
}

/** Builds the rankings and totals from per-product sales. Pure, for tests. */
export function rankProducts(
  rows: ReadonlyArray<Omit<ProductRanking, "unitShare">>,
  context: {
    from: Date;
    to: Date;
    limit: number;
    orders: number;
    currency: string | null;
    notSelling: ProductPerformance["notSelling"];
    daily: ProductPerformance["daily"];
  },
): ProductPerformance {
  const units = rows.reduce((sum, r) => sum + r.units, 0);
  const revenueMinor = rows.reduce((sum, r) => sum + r.revenueMinor, 0);
  const ranked = rows.map((r) => ({ ...r, unitShare: units === 0 ? 0 : r.units / units }));
  const top = (key: "units" | "revenueMinor" | "orders") =>
    [...ranked]
      .sort((a, b) => b[key] - a[key] || b.units - a.units || a.nameEn.localeCompare(b.nameEn))
      .slice(0, context.limit);
  const categories = new Map<string | null, { units: number; revenueMinor: number }>();
  for (const r of rows) {
    const entry = categories.get(r.category) ?? { units: 0, revenueMinor: 0 };
    entry.units += r.units;
    entry.revenueMinor += r.revenueMinor;
    categories.set(r.category, entry);
  }
  return {
    from: context.from.toISOString(),
    to: context.to.toISOString(),
    currency: context.currency,
    totals: { orders: context.orders, units, revenueMinor, productsSold: rows.length },
    topByUnits: top("units"),
    topByRevenue: top("revenueMinor"),
    topByOrders: top("orders"),
    notSelling: context.notSelling,
    byCategory: [...categories.entries()]
      .map(([category, v]) => ({ category, ...v }))
      .sort((a, b) => b.revenueMinor - a.revenueMinor),
    daily: context.daily,
  };
}
