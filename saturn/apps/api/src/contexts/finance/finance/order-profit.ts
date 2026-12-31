import type { PoolClient } from "pg";

import { orderHandedOver } from "../payments/collection-sql";
import { lineUnitCost, saturnRefunds, shopifyOriginalTotal, shopifyRefunds } from "./money-sql";

/** One order's real profit, with how each part was obtained. */
export interface OrderProfit {
  orderId: string;
  orderNumber: string;
  status: string;
  createdAt: string;
  customerName: string | null;
  currency: string;
  paymentMethod: string | null;
  /** What the customer was charged, before refunds. */
  revenueMinor: number;
  /** Money given back (SATURN refunds and Shopify refunds, whichever is larger). */
  refundsMinor: number;
  /** Product cost of the units sold; null when a line's cost was never entered. */
  productCostMinor: number | null;
  /** Courier delivery/return fees. */
  shippingMinor: number;
  /** Cash-on-delivery commission. */
  codFeeMinor: number;
  /** Null when a product cost is missing: unknown, never too high. */
  profitMinor: number | null;
  /** Profit as a share of what was kept (revenue − refunds), in percent. */
  marginPercent: number | null;
  /** True when shipping and COD fees are estimates (no courier statement yet). */
  feesEstimated: boolean;
  /** Order lines with no product cost recorded: the profit is unknown until they have one. */
  linesMissingCost: number;
}

export interface FeeEstimates {
  shippingMinor: number;
  codFeePercent: number;
}

interface Row {
  id: string;
  order_number: string;
  status: string;
  created_at: Date;
  full_name: string | null;
  currency: string;
  method: string | null;
  prepaid_minor: number | null;
  total_minor: string;
  handed_over: boolean;
  saturn_refunds: string;
  shopify_refunds: string;
  shopify_original: string | null;
  cogs: string;
  missing: string;
  shipping_actual: string;
  cod_actual: string;
  has_settlement: boolean;
}

/**
 * The one place a refund is taken off an order. Shopify's current total, kept
 * as the order's total, already leaves out refunded items and shipping, but
 * not an amount refunded with no item. So the part of the refunds the total
 * already lost is added back to what was charged, and
 * `revenue − refunds` takes every refund off once.
 *
 * A refund approved in SATURN and the same one made in Shopify can't be told
 * apart, so the larger of the two sums counts. With no original total known,
 * Shopify's refunds are taken as already in the total: never subtracted twice.
 * Evidence: docs/architecture/SHOPIFY_REFUND_ACCOUNTING.md.
 */
export function splitRefunds(o: {
  /** The order's total now (Shopify's current total). */
  totalMinor: number;
  /** Shopify's total before returns and refunds; null when not known. */
  originalTotalMinor: number | null;
  shopifyRefundedMinor: number;
  saturnRefundsMinor: number;
}): { revenueMinor: number; refundsMinor: number } {
  const refundsMinor = Math.max(o.saturnRefundsMinor, o.shopifyRefundedMinor);
  const lostFromTotal =
    o.originalTotalMinor === null ? o.shopifyRefundedMinor : Math.max(o.originalTotalMinor - o.totalMinor, 0);
  return { revenueMinor: o.totalMinor + Math.min(refundsMinor, lostFromTotal), refundsMinor };
}

/** Profit from the parts (pure, so it can be tested on its own). */
export function computeProfit(
  parts: {
    revenueMinor: number;
    refundsMinor: number;
    /** Null when a line's cost is not known. */
    productCostMinor: number | null;
    status: string;
    paymentMethod: string | null;
    /** Paid before delivery (a deposit): the courier takes no commission on it. */
    prepaidMinor?: number;
    settled: { shippingMinor: number; codFeeMinor: number } | null;
  },
  estimates: FeeEstimates,
): { shippingMinor: number; codFeeMinor: number; profitMinor: number | null; marginPercent: number | null; feesEstimated: boolean } {
  const shipped = !["pending", "validated", "on_hold", "confirmed", "allocated", "cancelled"].includes(parts.status);
  let shippingMinor = 0;
  let codFeeMinor = 0;
  let feesEstimated = false;
  if (parts.settled) {
    shippingMinor = parts.settled.shippingMinor;
    codFeeMinor = parts.settled.codFeeMinor;
  } else if (shipped) {
    feesEstimated = true;
    shippingMinor = estimates.shippingMinor;
    if (parts.paymentMethod === "cod" && parts.status !== "returned_to_sender") {
      codFeeMinor = Math.round((Math.max(parts.revenueMinor - (parts.prepaidMinor ?? 0), 0) * estimates.codFeePercent) / 100);
    }
  }
  // A parcel refused at the door earns nothing but still costs the trip.
  const returned = parts.status === "returned_to_sender";
  const kept = returned ? 0 : parts.revenueMinor - parts.refundsMinor;
  const productCost = returned ? 0 : parts.productCostMinor;
  const profitMinor = productCost === null ? null : kept - productCost - shippingMinor - codFeeMinor;
  const marginPercent = profitMinor !== null && kept > 0 ? Math.round((profitMinor / kept) * 1000) / 10 : null;
  return { shippingMinor, codFeeMinor, profitMinor, marginPercent, feesEstimated };
}

/**
 * Real profit per order: revenue − refunds − product cost − courier fees −
 * COD commission. Product cost is the cost recorded on the order line, else
 * the cost in force on the order date, else the latest one; with none of them
 * the profit is unknown (null), not higher. Fees come from
 * the courier's settlement statement when imported, else from the business's
 * estimates (flagged). Cancelled orders are left out.
 */
export async function loadOrderProfits(
  c: PoolClient,
  tenantId: string,
  filter: { from?: string; to?: string; orderId?: string; currency?: string; limit: number },
  estimates: FeeEstimates,
): Promise<OrderProfit[]> {
  const params: unknown[] = [tenantId];
  const where = ["o.organization_id = $1", "o.status <> 'cancelled'"];
  if (filter.orderId) {
    params.push(filter.orderId);
    where.push(`o.id = $${params.length}`);
  }
  if (filter.currency) {
    params.push(filter.currency);
    where.push(`o.currency = $${params.length}`);
  }
  if (filter.from) {
    params.push(filter.from);
    where.push(`o.created_at >= $${params.length}::date`);
  }
  if (filter.to) {
    params.push(filter.to);
    where.push(`o.created_at < ($${params.length}::date + 1)`);
  }
  params.push(filter.limit);
  const { rows } = await c.query<Row>(
    `select o.id, o.order_number, o.status, ${orderHandedOver("o")} as handed_over, o.created_at, o.currency, o.total_minor,
            cu.full_name, p.method, p.prepaid_minor,
            ${saturnRefunds("o")} as saturn_refunds,
            ${shopifyRefunds("o")} as shopify_refunds,
            ${shopifyOriginalTotal("o")} as shopify_original,
            coalesce(costs.cogs, 0) as cogs, coalesce(costs.missing, 0) as missing,
            coalesce((select sum(sl.deduction_minor) from settlement_lines sl
                       where sl.organization_id = o.organization_id and sl.order_id = o.id
                         and coalesce(sl.deduction_type, 'delivery_fee') <> 'cod_commission'), 0) as shipping_actual,
            coalesce((select sum(sl.deduction_minor) from settlement_lines sl
                       where sl.organization_id = o.organization_id and sl.order_id = o.id
                         and sl.deduction_type = 'cod_commission'), 0) as cod_actual,
            exists(select 1 from settlement_lines sl
                    where sl.organization_id = o.organization_id and sl.order_id = o.id) as has_settlement
       from orders o
       left join customers cu on cu.id = o.customer_id
       left join lateral (select method, prepaid_minor from payments pa
                           where pa.organization_id = o.organization_id and pa.order_id = o.id
                           order by pa.created_at limit 1) p on true
       left join lateral (select sum(x.quantity * x.unit_cost) as cogs, count(*) filter (where x.unit_cost is null) as missing
                            from (select ol.quantity, ${lineUnitCost("ol", "o")} as unit_cost from order_lines ol
                                   where ol.organization_id = o.organization_id and ol.order_id = o.id) x) costs on true
      where ${where.join(" and ")}
      order by o.created_at desc
      limit $${params.length}`,
    params,
  );
  return rows.map((r) => {
    const { revenueMinor, refundsMinor } = splitRefunds({
      totalMinor: Number(r.total_minor),
      originalTotalMinor: r.shopify_original === null ? null : Number(r.shopify_original),
      shopifyRefundedMinor: Number(r.shopify_refunds),
      saturnRefundsMinor: Number(r.saturn_refunds),
    });
    const linesMissingCost = Number(r.missing);
    const productCostMinor = linesMissingCost > 0 ? null : Number(r.cogs);
    // Closed after a refusal counts as refused: the customer never took it.
    const refused = r.status === "returned_to_sender" || (r.status === "closed" && !r.handed_over);
    const parts = computeProfit(
      {
        revenueMinor,
        refundsMinor,
        productCostMinor,
        status: refused ? "returned_to_sender" : r.status,
        paymentMethod: r.method,
        prepaidMinor: r.prepaid_minor ?? 0,
        settled: r.has_settlement ? { shippingMinor: Number(r.shipping_actual), codFeeMinor: Number(r.cod_actual) } : null,
      },
      estimates,
    );
    return {
      orderId: r.id,
      orderNumber: r.order_number,
      status: r.status,
      createdAt: r.created_at.toISOString(),
      customerName: r.full_name,
      currency: r.currency,
      paymentMethod: r.method,
      revenueMinor,
      refundsMinor,
      productCostMinor: refused ? 0 : productCostMinor,
      ...parts,
      linesMissingCost,
    };
  });
}
