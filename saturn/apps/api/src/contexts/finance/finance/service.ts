import type { Pool, PoolClient } from "pg";

import { businessCurrencyOf, NotBusinessCurrencyError } from "../../platform/company/business-currency";
import { withOrg } from "../../../infrastructure/supabase/with-org";
import { deliveredMoney } from "./money-sql";
import { loadOrderProfits, type FeeEstimates, type OrderProfit } from "./order-profit";
import { codOpen, codOutstanding, courierOwes, deliveredUnconfirmed, orderHandedOver } from "../payments/collection-sql";
import { sentNotConfirmed, withCourier } from "../../sales/orders/custody-sql";

/**
 * Money views: the orders-to-cash chain, cash still with the courier, real
 * profit by product and governorate, and the costs that feed them.
 *
 * Every figure is integer minor units (piastres). Orders are grouped by the
 * day they were placed. "Delivered" means the order reached delivered/closed.
 * Each money-chain line says where its number comes from, so a gap between
 * this and the courier's or the store's numbers can be explained.
 */

export type MoneySource = "orders" | "courier" | "your_costs" | "calculated";

export interface MoneyChainLine {
  key:
    | "placed"
    | "delivered"
    | "collected"
    | "courier_fees"
    | "due_to_you"
    | "refunds"
    | "product_cost"
    | "business_costs"
    | "real_profit";
  /** Null when it can't be known: a product cost is missing. */
  amountMinor: number | null;
  count: number | null;
  source: MoneySource;
}

export interface MoneyChain {
  from: string;
  to: string;
  currency: string;
  /** Every currency the business sells in; the page offers a switch when there's more than one. */
  currencies: string[];
  lines: MoneyChainLine[];
  /** Delivered order lines with no unit cost recorded: the profit is unknown until they have one. */
  linesMissingCost: number;
  deliveredLines: number;
  /** The profit without the costs that are missing; null when none is. The real profit is lower. */
  profitBeforeMissingCostsMinor: number | null;
  /** Delivered COD orders whose cash is not reported collected in full yet. */
  deliveredNotSettled: number;
}

export interface CashPosition {
  asOf: string;
  currency: string;
  /** COD the courier confirms delivering, with no statement reporting it collected in full yet. */
  courierOwesMinor: number;
  courierOwesOrders: number;
  /** COD orders out for delivery right now. */
  outForDeliveryMinor: number;
  outForDeliveryOrders: number;
  /** COD orders with a linked shipment the courier has, not yet out for delivery. */
  withCourierMinor: number;
  withCourierOrders: number;
  /** Marked as sent, but no courier confirms having the parcel. */
  unconfirmedMinor: number;
  unconfirmedOrders: number;
  /** Marked delivered (by Shopify or a person), not confirmed by the courier. */
  deliveredUnconfirmedMinor: number;
  deliveredUnconfirmedOrders: number;
}

export interface ProductProfitRow {
  productId: string;
  nameAr: string;
  nameEn: string;
  unitsDelivered: number;
  /** The product's share of what customers kept paying for goods, after discounts and refunds. */
  revenueMinor: number;
  /** Null when a sold unit's cost is not known; the profit is then unknown too. */
  productCostMinor: number | null;
  grossProfitMinor: number | null;
  unitsReturned: number;
  missingCostUnits: number;
}

export interface GovernorateRow {
  governorateCode: string | null;
  orders: number;
  delivered: number;
  returnedToSender: number;
  cancelled: number;
  /** Returned to sender / (delivered + returned to sender): refusals at the door. */
  rtoRate: number | null;
  /** What delivered orders brought, shipping included, after discounts and refunds. */
  revenueMinor: number;
  productCostMinor: number | null;
  courierFeesMinor: number;
  grossProfitMinor: number | null;
  /** Units on delivered orders with no cost recorded. */
  missingCostUnits: number;
}

export const BUSINESS_COST_CATEGORIES = [
  "salaries",
  "rent",
  "ads",
  "packaging",
  "return_shipping",
  "courier_fee",
  "cod_fee",
  "software",
  "other",
] as const;
export type BusinessCostCategory = (typeof BUSINESS_COST_CATEGORIES)[number];

export interface BusinessCost {
  id: string;
  periodMonth: string;
  category: BusinessCostCategory;
  amountMinor: number;
  currency: string;
  note: string | null;
  createdAt: Date;
}

export interface VariantCost {
  id: string;
  variantId: string;
  unitCostMinor: number;
  currency: string;
  effectiveFrom: Date;
  createdAt: Date;
}

export class FinanceValidationError extends Error {
  readonly statusCode = 422;
  readonly code = "finance-invalid";
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MONTH = /^\d{4}-\d{2}$/;

/** Inclusive day range; `to` defaults to today and `from` to 30 days before it. */
export function resolveRange(
  from: unknown,
  to: unknown,
  now: Date = new Date(),
): { from: string; to: string } {
  const toDay = typeof to === "string" && DATE.test(to) ? to : now.toISOString().slice(0, 10);
  const fromDay =
    typeof from === "string" && DATE.test(from)
      ? from
      : new Date(Date.parse(`${toDay}T00:00:00Z`) - 29 * 86_400_000).toISOString().slice(0, 10);
  if (fromDay > toDay) {
    throw new FinanceValidationError("from must be on or before to.");
  }
  return { from: fromDay, to: toDay };
}

const num = (v: unknown): number => Number(v ?? 0);

export class FinanceService {
  constructor(private readonly pool: Pool) {}

  private run<T>(tenantId: string, work: (c: PoolClient) => Promise<T>): Promise<T> {
    return withOrg(this.pool, tenantId, work);
  }

  /**
   * The business currency first, then any other currency the business has
   * orders in (most used first). Money is never added across currencies:
   * each figure is for one of them.
   */
  async currencies(tenantId: string): Promise<string[]> {
    return this.run(tenantId, async (c) => {
      const business = await businessCurrencyOf(c, tenantId);
      const others = (
        await c.query<{ currency: string }>(
          `select currency from orders where organization_id = $1 group by currency order by count(*) desc`,
          [tenantId],
        )
      ).rows.map((r) => r.currency);
      return [business, ...others.filter((x) => x !== business)];
    });
  }

  /** The currency asked for when the business has money in it, else the business currency. */
  private async pickCurrency(tenantId: string, wanted: unknown): Promise<{ currency: string; currencies: string[] }> {
    const currencies = await this.currencies(tenantId);
    const asked = typeof wanted === "string" ? wanted.toUpperCase() : null;
    const currency = asked !== null && currencies.includes(asked) ? asked : currencies[0]!;
    return { currency, currencies };
  }

  /** Orders placed → delivered → collected → fees → due → refunds → costs → real profit. */
  async moneyChain(tenantId: string, range: { from: string; to: string }, wantedCurrency?: unknown): Promise<MoneyChain> {
    const { currency, currencies } = await this.pickCurrency(tenantId, wantedCurrency);
    return this.run(tenantId, async (c) => {
      const params = [tenantId, range.from, range.to, currency];
      const window = `o.organization_id = $1 and o.currency = $4
        and o.created_at >= $2::date and o.created_at < ($3::date + 1)`;

      const { rows: [orders] } = await c.query(
        `select count(*) filter (where o.status <> 'cancelled') as placed_n,
                coalesce(sum(o.total_minor) filter (where o.status <> 'cancelled'), 0) as placed,
                count(*) filter (where ${orderHandedOver("o")}) as delivered_n,
                coalesce(sum(o.total_minor) filter (where ${orderHandedOver("o")}), 0) as delivered,
                -- Paid before delivery: the whole of a prepaid order, the deposit of a COD one.
                coalesce(sum(case when p.method = 'prepaid' then o.total_minor else least(coalesce(p.prepaid_minor, 0), o.total_minor) end)
                  filter (where ${orderHandedOver("o")}), 0) as prepaid_delivered,
                count(*) filter (where ${orderHandedOver("o")} and p.method = 'cod'
                  and ${codOpen("p")}) as delivered_not_settled,
                max(o.currency) as currency
           from orders o
           left join payments p on p.organization_id = o.organization_id and p.order_id = o.id
          where ${window}`,
        params,
      );

      // A refused order brings no cash, but the courier still charges for the trip.
      const { rows: [settled] } = await c.query(
        `select coalesce(sum(s.cash), 0) as collected,
                coalesce(sum(s.fees), 0) as fees,
                count(*) filter (where s.cash > 0) as settled_n
           from (select sl.order_id, coalesce(sum(sl.amount_minor) filter (where ${orderHandedOver("o")}), 0) as cash,
                        sum(sl.deduction_minor) as fees
                   from settlement_lines sl
                   join orders o on o.organization_id = sl.organization_id and o.id = sl.order_id
                  where ${window} and sl.currency = o.currency
                  group by sl.order_id) s`,
        params,
      );

      const { rows: [cost] } = await c.query(
        `with ${deliveredMoney("$4")}
         select coalesce(sum(l.quantity * l.unit_cost), 0) as product_cost,
                count(*) as lines, count(*) filter (where l.unit_cost is null) as missing
           from money_lines l`,
        params,
      );

      // Money given back after it came in. A prepaid total already leaves out
      // some refunds; on COD the whole refund came out of the collected cash
      // and the deposit.
      // Never more than the order brought: with nothing collected yet, there
      // is nothing to take it from.
      const { rows: [refunded] } = await c.query(
        `with ${deliveredMoney("$4")}
         select coalesce(sum(x.amount), 0) as amount, count(*) filter (where x.amount > 0) as orders
           from (select case when p.method = 'prepaid' then least(m.extra_refunds, m.total_minor)
                             else least(m.refunds, greatest(coalesce((
                                    select sum(sl.amount_minor) from settlement_lines sl
                                     where sl.organization_id = m.organization_id and sl.order_id = m.id
                                       and sl.currency = m.currency), 0), 0) + p.prepaid_minor) end as amount
                   from money_orders m
                   join payments p on p.organization_id = m.organization_id and p.order_id = m.id) x`,
        params,
      );

      // Business costs: every month the range touches, counted in full.
      const { rows: [business] } = await c.query(
        `select coalesce(sum(amount_minor), 0) as total
           from business_costs
          where organization_id = $1 and currency = $4
            and period_month >= date_trunc('month', $2::date)
            and period_month <= date_trunc('month', $3::date)`,
        params,
      );

      const collected = num(settled.collected) + num(orders.prepaid_delivered);
      const fees = num(settled.fees);
      const due = collected - fees;
      const productCost = num(cost.product_cost);
      const businessCosts = num(business.total);
      const refunds = num(refunded.amount);
      const missing = num(cost.missing);
      const known = due - refunds - productCost - businessCosts;

      return {
        from: range.from,
        to: range.to,
        currency,
        currencies,
        lines: [
          { key: "placed", amountMinor: num(orders.placed), count: num(orders.placed_n), source: "orders" },
          { key: "delivered", amountMinor: num(orders.delivered), count: num(orders.delivered_n), source: "orders" },
          { key: "collected", amountMinor: collected, count: num(settled.settled_n), source: "courier" },
          { key: "courier_fees", amountMinor: fees, count: null, source: "courier" },
          { key: "due_to_you", amountMinor: due, count: null, source: "calculated" },
          { key: "refunds", amountMinor: refunds, count: num(refunded.orders), source: "orders" },
          { key: "product_cost", amountMinor: missing > 0 ? null : productCost, count: null, source: "your_costs" },
          { key: "business_costs", amountMinor: businessCosts, count: null, source: "your_costs" },
          { key: "real_profit", amountMinor: missing > 0 ? null : known, count: null, source: "calculated" },
        ],
        linesMissingCost: missing,
        deliveredLines: num(cost.lines),
        profitBeforeMissingCostsMinor: missing > 0 ? known : null,
        deliveredNotSettled: num(orders.delivered_not_settled),
      };
    });
  }

  /** Cash the courier holds for you right now (COD only). */
  async cashPosition(tenantId: string, now: Date = new Date(), wantedCurrency?: unknown): Promise<CashPosition> {
    const { currency } = await this.pickCurrency(tenantId, wantedCurrency);
    return this.run(tenantId, async (c) => {
      const { rows: [r] } = await c.query(
        `select
            coalesce(sum(${codOutstanding("p")}) filter (where ${courierOwes("o", "p")}), 0) as owes,
            count(*) filter (where ${courierOwes("o", "p")}) as owes_n,
            coalesce(sum(${codOutstanding("p")}) filter (where ${withCourier("o")} and ${codOpen("p")} and o.status = 'out_for_delivery'), 0) as ofd,
            count(*) filter (where ${withCourier("o")} and ${codOpen("p")} and o.status = 'out_for_delivery') as ofd_n,
            coalesce(sum(${codOutstanding("p")}) filter (where ${withCourier("o")} and ${codOpen("p")} and o.status <> 'out_for_delivery'), 0) as courier,
            count(*) filter (where ${withCourier("o")} and ${codOpen("p")} and o.status <> 'out_for_delivery') as courier_n,
            coalesce(sum(${codOutstanding("p")}) filter (where ${sentNotConfirmed("o")} and ${codOpen("p")}), 0) as unconfirmed,
            count(*) filter (where ${sentNotConfirmed("o")} and ${codOpen("p")}) as unconfirmed_n,
            coalesce(sum(${codOutstanding("p")}) filter (where ${deliveredUnconfirmed("o", "p")}), 0) as delivered_unconfirmed,
            count(*) filter (where ${deliveredUnconfirmed("o", "p")}) as delivered_unconfirmed_n,
            max(o.currency) as currency
           from orders o
           join payments p on p.organization_id = o.organization_id and p.order_id = o.id and p.method = 'cod'
          where o.organization_id = $1 and o.currency = $2`,
        [tenantId, currency],
      );
      return {
        asOf: now.toISOString(),
        currency,
        courierOwesMinor: num(r.owes),
        courierOwesOrders: num(r.owes_n),
        outForDeliveryMinor: num(r.ofd),
        outForDeliveryOrders: num(r.ofd_n),
        withCourierMinor: num(r.courier),
        withCourierOrders: num(r.courier_n),
        unconfirmedMinor: num(r.unconfirmed),
        unconfirmedOrders: num(r.unconfirmed_n),
        deliveredUnconfirmedMinor: num(r.delivered_unconfirmed),
        deliveredUnconfirmedOrders: num(r.delivered_unconfirmed_n),
      };
    });
  }

  /** Gross profit per product on delivered orders (before courier and business costs). */
  async profitByProduct(tenantId: string, range: { from: string; to: string }, wantedCurrency?: unknown): Promise<ProductProfitRow[]> {
    const { currency } = await this.pickCurrency(tenantId, wantedCurrency);
    return this.run(tenantId, async (c) => {
      const { rows } = await c.query(
        `with ${deliveredMoney("$4")}
         select pr.id, pr.name_ar, pr.name_en,
                sum(l.quantity) as units,
                sum(l.net) as revenue,
                sum(l.quantity * l.unit_cost) as cost,
                coalesce(sum(l.quantity) filter (where l.unit_cost is null), 0) as missing,
                coalesce((select sum(rl.quantity) from return_lines rl
                           join order_lines ol2 on ol2.id = rl.order_line_id
                           join money_orders mo on mo.id = ol2.order_id
                           join variants v2 on v2.id = ol2.variant_id
                          where rl.organization_id = $1 and v2.product_id = pr.id), 0) as returned
           from money_lines l
           join variants v on v.id = l.variant_id
           join products pr on pr.id = v.product_id
          group by pr.id, pr.name_ar, pr.name_en
          order by (count(*) filter (where l.unit_cost is null) > 0),
                   sum(l.net) - coalesce(sum(l.quantity * l.unit_cost), 0) desc`,
        [tenantId, range.from, range.to, currency],
      );
      return rows.map((r) => ({
        productId: r.id,
        nameAr: r.name_ar,
        nameEn: r.name_en,
        unitsDelivered: num(r.units),
        revenueMinor: num(r.revenue),
        productCostMinor: num(r.missing) > 0 ? null : num(r.cost),
        grossProfitMinor: num(r.missing) > 0 ? null : num(r.revenue) - num(r.cost),
        unitsReturned: num(r.returned),
        missingCostUnits: num(r.missing),
      }));
    });
  }

  /** The business's fee estimates for orders no courier statement covers yet. */
  private async estimates(c: PoolClient, tenantId: string): Promise<FeeEstimates> {
    const r = await c.query<{ value: { shippingMinor?: number; codFeePercent?: number } }>(
      `select value from tenant_settings where organization_id = $1 and key = 'finance.estimates'`,
      [tenantId],
    );
    const v = r.rows[0]?.value ?? {};
    return { shippingMinor: v.shippingMinor ?? 0, codFeePercent: v.codFeePercent ?? 0 };
  }

  /** Real profit per order (newest first), for a date range, in one currency. */
  async orderProfits(tenantId: string, range: { from: string; to: string }, limit = 200, wantedCurrency?: unknown): Promise<{ orders: OrderProfit[]; estimates: FeeEstimates; hasMore: boolean }> {
    const { currency } = await this.pickCurrency(tenantId, wantedCurrency);
    const most = Math.min(Math.max(Math.trunc(limit), 1), 1000);
    return this.run(tenantId, async (c) => {
      const estimates = await this.estimates(c, tenantId);
      const orders = await loadOrderProfits(c, tenantId, { from: range.from, to: range.to, currency, limit: most + 1 }, estimates);
      return { orders: orders.slice(0, most), estimates, hasMore: orders.length > most };
    });
  }

  /**
   * Product costs from CSV text: a header row naming the SKU and cost columns
   * (sku / الكود and cost / unit_cost / التكلفة), costs in pounds. Each known
   * SKU gets its cost through setVariantCost (unchanged costs add no history).
   */
  async importCosts(
    tenantId: string,
    actorId: string | null,
    csv: unknown,
  ): Promise<{ updated: number; unchanged: number; unknownSkus: string[]; invalidRows: number[] }> {
    if (typeof csv !== "string" || csv.trim() === "") throw new FinanceValidationError("csv is required.");
    const lines = csv.replace(/^\uFEFF/, "").trim().split(/\r?\n/);
    if (lines.length > 20_001) throw new FinanceValidationError("At most 20,000 rows per import.");
    // Splits on , ; or tab, keeping quoted cells ("1,250.50") whole.
    const split = (line: string) => {
      const cells: string[] = [];
      let cell = "";
      let quoted = false;
      for (const ch of line) {
        if (ch === '"') quoted = !quoted;
        else if (!quoted && (ch === "," || ch === ";" || ch === "\t")) {
          cells.push(cell.trim());
          cell = "";
        } else cell += ch;
      }
      cells.push(cell.trim());
      return cells;
    };
    const header = split(lines[0] ?? "").map((h) => h.toLowerCase());
    const skuCol = header.findIndex((h) => ["sku", "الكود", "كود", "variant sku"].includes(h));
    const costCol = header.findIndex((h) => ["cost", "unit_cost", "unit cost", "cost per item", "التكلفة", "تكلفة"].includes(h));
    if (skuCol < 0 || costCol < 0) {
      throw new FinanceValidationError("The first row must name the SKU column (sku) and the cost column (cost).");
    }
    const bySku = await this.run(tenantId, async (c) => {
      const r = await c.query<{ id: string; sku: string }>(
        `select id, sku from variants where organization_id = $1 and sku is not null`,
        [tenantId],
      );
      return new Map(r.rows.map((row) => [row.sku.toLowerCase(), row.id]));
    });
    const result = { updated: 0, unchanged: 0, unknownSkus: [] as string[], invalidRows: [] as number[] };
    for (let i = 1; i < lines.length; i += 1) {
      const cells = split(lines[i] ?? "");
      const sku = cells[skuCol] ?? "";
      if (!sku && !(cells[costCol] ?? "")) continue;
      // Accepts "450", "450.50", "1,250.00" or "EGP 450"; anything else is invalid.
      const rawCost = (cells[costCol] ?? "").replace(/(EGP|LE|ج\.?م|جنيه|\s)/gi, "").replace(/,(?=\d{3}\b)/g, "");
      const cost = /^\d+(\.\d{1,2})?$/.test(rawCost) ? Number(rawCost) : NaN;
      if (!sku || !Number.isFinite(cost)) {
        result.invalidRows.push(i + 1);
        continue;
      }
      const variantId = bySku.get(sku.toLowerCase());
      if (!variantId) {
        if (result.unknownSkus.length < 200) result.unknownSkus.push(sku);
        continue;
      }
      const before = await this.currentCostOf(tenantId, variantId);
      const minor = Math.round(cost * 100);
      if (before === minor) {
        result.unchanged += 1;
        continue;
      }
      await this.setVariantCost(tenantId, actorId, variantId, minor);
      result.updated += 1;
    }
    return result;
  }

  private async currentCostOf(tenantId: string, variantId: string): Promise<number | null> {
    return this.run(tenantId, async (c) => {
      const r = await c.query<{ unit_cost_minor: string }>(
        `select unit_cost_minor from variant_costs where organization_id = $1 and variant_id = $2
          order by effective_from desc limit 1`,
        [tenantId, variantId],
      );
      return r.rows[0] ? Number(r.rows[0].unit_cost_minor) : null;
    });
  }

  /** Real profit of one order, or null (cancelled or unknown). */
  async orderProfit(tenantId: string, orderId: string): Promise<OrderProfit | null> {
    return this.run(tenantId, async (c) => {
      const estimates = await this.estimates(c, tenantId);
      const rows = await loadOrderProfits(c, tenantId, { orderId, limit: 1 }, estimates);
      return rows[0] ?? null;
    });
  }

  /** Orders, refusals at the door (RTO), and gross profit per governorate. */
  async byGovernorate(tenantId: string, range: { from: string; to: string }, wantedCurrency?: unknown): Promise<GovernorateRow[]> {
    const { currency } = await this.pickCurrency(tenantId, wantedCurrency);
    return this.run(tenantId, async (c) => {
      const { rows } = await c.query(
        `with ${deliveredMoney("$4")},
         o as (
           select o.id, o.organization_id, o.status, a.governorate_code
             from orders o
             left join addresses a on a.id = o.address_id
            where o.organization_id = $1 and o.currency = $4
              and o.created_at >= $2::date and o.created_at < ($3::date + 1)
         ),
         lines as (
           select l.order_id, sum(l.quantity * l.unit_cost) as cost,
                  coalesce(sum(l.quantity) filter (where l.unit_cost is null), 0) as missing
             from money_lines l group by l.order_id
         ),
         fees as (
           select sl.order_id, sum(sl.deduction_minor) as fees
             from settlement_lines sl
            where sl.organization_id = $1 and sl.order_id is not null and sl.currency = $4
            group by sl.order_id
         )
         select o.governorate_code,
                count(*) as orders,
                count(*) filter (where ${orderHandedOver("o")}) as delivered,
                count(*) filter (where o.status in ('returned_to_sender', 'closed') and not ${orderHandedOver("o")}) as rto,
                count(*) filter (where o.status = 'cancelled') as cancelled,
                coalesce(sum(m.kept), 0) as revenue,
                coalesce(sum(l.cost), 0) as cost,
                coalesce(sum(l.missing), 0) as missing,
                coalesce(sum(f.fees), 0) as fees
           from o
           left join money_orders m on m.id = o.id
           left join lines l on l.order_id = o.id
           left join fees f on f.order_id = o.id
          group by o.governorate_code
          order by count(*) desc`,
        [tenantId, range.from, range.to, currency],
      );
      return rows.map((r) => {
        const delivered = num(r.delivered);
        const rto = num(r.rto);
        return {
          governorateCode: r.governorate_code,
          orders: num(r.orders),
          delivered,
          returnedToSender: rto,
          cancelled: num(r.cancelled),
          rtoRate: delivered + rto > 0 ? Math.round((rto / (delivered + rto)) * 1000) / 10 : null,
          revenueMinor: num(r.revenue),
          productCostMinor: num(r.missing) > 0 ? null : num(r.cost),
          courierFeesMinor: num(r.fees),
          grossProfitMinor: num(r.missing) > 0 ? null : num(r.revenue) - num(r.cost) - num(r.fees),
          missingCostUnits: num(r.missing),
        };
      });
    });
  }

  // ---------------------------------------------------------------------------
  // Costs
  // ---------------------------------------------------------------------------

  async listBusinessCosts(tenantId: string, month: unknown): Promise<BusinessCost[]> {
    const period = this.month(month);
    return this.run(tenantId, async (c) => {
      const { rows } = await c.query(
        `select id, to_char(period_month, 'YYYY-MM') as period_month, category, amount_minor,
                currency, note, created_at
           from business_costs
          where organization_id = $1 and period_month = $2::date
          order by created_at`,
        [tenantId, `${period}-01`],
      );
      return rows.map(toBusinessCost);
    });
  }

  /** Sets this month's amount for one category (replaces it if already set). */
  async setBusinessCost(
    tenantId: string,
    actorId: string | null,
    input: { month?: unknown; category?: unknown; amountMinor?: unknown; note?: unknown },
  ): Promise<BusinessCost> {
    const period = this.month(input.month);
    if (!BUSINESS_COST_CATEGORIES.includes(input.category as BusinessCostCategory)) {
      throw new FinanceValidationError(`category must be one of: ${BUSINESS_COST_CATEGORIES.join(", ")}.`);
    }
    const amount = input.amountMinor;
    if (typeof amount !== "number" || !Number.isInteger(amount) || amount < 0) {
      throw new FinanceValidationError("amountMinor must be a whole number of piastres, 0 or more.");
    }
    const note = typeof input.note === "string" && input.note.trim() ? input.note.trim().slice(0, 500) : null;
    // A business cost is in the business currency; another one is refused, never converted.
    const [currency] = await this.currencies(tenantId);
    const asked = (input as { currency?: unknown }).currency;
    if (asked !== undefined && (typeof asked !== "string" || asked.trim().toUpperCase() !== currency)) {
      throw new NotBusinessCurrencyError(typeof asked === "string" ? asked.trim().toUpperCase() : String(asked), currency!, "Business costs");
    }
    return this.run(tenantId, async (c) => {
      const { rows } = await c.query(
        `insert into business_costs (organization_id, period_month, category, amount_minor, note, created_by, currency)
         values ($1, $2::date, $3, $4, $5, $6, $7)
         on conflict (organization_id, period_month, category)
         do update set amount_minor = excluded.amount_minor, note = excluded.note,
                       created_by = excluded.created_by, currency = excluded.currency
         returning id, to_char(period_month, 'YYYY-MM') as period_month, category, amount_minor,
                   currency, note, created_at`,
        [tenantId, `${period}-01`, input.category, amount, note, actorId, currency],
      );
      return toBusinessCost(rows[0]);
    });
  }

  async deleteBusinessCost(tenantId: string, id: string): Promise<boolean> {
    return this.run(tenantId, async (c) => {
      const r = await c.query("delete from business_costs where organization_id = $1 and id = $2", [tenantId, id]);
      return r.rowCount === 1;
    });
  }

  /** Cost history for a variant, newest first; the first row is the current cost. */
  async variantCosts(tenantId: string, variantId: string): Promise<VariantCost[]> {
    return this.run(tenantId, async (c) => {
      const { rows } = await c.query(
        `select id, variant_id, unit_cost_minor, currency, effective_from, created_at
           from variant_costs where organization_id = $1 and variant_id = $2
          order by effective_from desc, created_at desc`,
        [tenantId, variantId],
      );
      return rows.map(toVariantCost);
    });
  }

  /** A new cost that counts from now on; orders already placed keep theirs. */
  async setVariantCost(
    tenantId: string,
    actorId: string | null,
    variantId: string,
    unitCostMinor: unknown,
  ): Promise<VariantCost> {
    if (typeof unitCostMinor !== "number" || !Number.isInteger(unitCostMinor) || unitCostMinor < 0) {
      throw new FinanceValidationError("unitCostMinor must be a whole number of piastres, 0 or more.");
    }
    return this.run(tenantId, async (c) => {
      // Setting the cost it already has is a no-op, not a new history row.
      const current = await c.query(
        `select id, variant_id, unit_cost_minor, currency, effective_from, created_at
           from variant_costs where organization_id = $1 and variant_id = $2 and effective_from <= now()
          order by effective_from desc limit 1`,
        [tenantId, variantId],
      );
      if (current.rows[0] && num(current.rows[0].unit_cost_minor) === unitCostMinor) {
        return toVariantCost(current.rows[0]);
      }
      const variant = await c.query(
        "select currency from variants where organization_id = $1 and id = $2",
        [tenantId, variantId],
      );
      if (!variant.rows[0]) {
        throw Object.assign(new FinanceValidationError("Variant not found."), { statusCode: 404 });
      }
      const { rows } = await c.query(
        `insert into variant_costs (organization_id, variant_id, unit_cost_minor, currency, created_by)
         values ($1, $2, $3, $4, $5)
         returning id, variant_id, unit_cost_minor, currency, effective_from, created_at`,
        [tenantId, variantId, unitCostMinor, variant.rows[0].currency, actorId],
      );
      return toVariantCost(rows[0]);
    });
  }

  /** Current unit cost of every variant (null when none recorded), for the costs screen. */
  async currentCosts(tenantId: string): Promise<
    { variantId: string; sku: string; productName: string; priceMinor: number | null; unitCostMinor: number | null; currency: string }[]
  > {
    return this.run(tenantId, async (c) => {
      const { rows } = await c.query(
        `select v.id, v.sku, p.name_ar, p.name_en, v.price_minor, v.currency,
                (select vc.unit_cost_minor from variant_costs vc
                  where vc.organization_id = v.organization_id and vc.variant_id = v.id
                    and vc.effective_from <= now()
                  order by vc.effective_from desc limit 1) as unit_cost
           from variants v join products p on p.id = v.product_id
          where v.organization_id = $1
          order by p.name_en, v.sku`,
        [tenantId],
      );
      return rows.map((r) => ({
        variantId: r.id,
        sku: r.sku,
        productName: r.name_ar || r.name_en,
        priceMinor: r.price_minor,
        unitCostMinor: r.unit_cost === null ? null : num(r.unit_cost),
        currency: r.currency as string,
      }));
    });
  }

  private month(value: unknown): string {
    if (value === undefined || value === null || value === "") {
      return new Date().toISOString().slice(0, 7);
    }
    if (typeof value !== "string" || !MONTH.test(value)) {
      throw new FinanceValidationError("month must look like 2026-11.");
    }
    return value;
  }
}

function toBusinessCost(r: Record<string, unknown>): BusinessCost {
  return {
    id: r.id as string,
    periodMonth: r.period_month as string,
    category: r.category as BusinessCostCategory,
    amountMinor: num(r.amount_minor),
    currency: r.currency as string,
    note: (r.note as string | null) ?? null,
    createdAt: r.created_at as Date,
  };
}

function toVariantCost(r: Record<string, unknown>): VariantCost {
  return {
    id: r.id as string,
    variantId: r.variant_id as string,
    unitCostMinor: num(r.unit_cost_minor),
    currency: r.currency as string,
    effectiveFrom: r.effective_from as Date,
    createdAt: r.created_at as Date,
  };
}
