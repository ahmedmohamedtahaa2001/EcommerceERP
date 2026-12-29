import type { PoolClient } from "pg";

import { orderHandedOver } from "../payments/collection-sql";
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
  /** Product cost of the units sold. */
  productCostMinor: number;
  /** Courier delivery/return fees. */
  shippingMinor: number;
  /** Cash-on-delivery commission. */
  codFeeMinor: number;
  profitMinor: number;
  /** Profit as a share of what was kept (revenue − refunds), in percent. */
  marginPercent: number | null;
  /** True when shipping and COD fees are estimates (no courier statement yet). */
  feesEstimated: boolean;
  /** Order lines with no product cost recorded: profit is overstated. */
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
    productCostMinor: number;
    status: string;
    paymentMethod: string | null;
    settled: { shippingMinor: number; codFeeMinor: number } | null;
  },
  estimates: FeeEstimates,
): { shippingMinor: number; codFeeMinor: number; profitMinor: number; marginPercent: number | null; feesEstimated: boolean } {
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
      codFeeMinor = Math.round((parts.revenueMinor * estimates.codFeePercent) / 100);
    }
  }
  // A parcel refused at the door earns nothing but still costs the trip.
  const returned = parts.status === "returned_to_sender";
  const kept = returned ? 0 : parts.revenueMinor - parts.refundsMinor;
  const productCost = returned ? 0 : parts.productCostMinor;
  const profitMinor = kept - productCost - shippingMinor - codFeeMinor;
  const marginPercent = kept > 0 ? Math.round((profitMinor / kept) * 1000) / 10 : null;
  return { shippingMinor, codFeeMinor, profitMinor, marginPercent, feesEstimated };
}

/**
 * Real profit per order: revenue − refunds − product cost − courier fees −
 * COD commission. Product cost is the cost recorded on the order line, else
 * the cost in force on the order date, else the latest one. Fees come from
 * the courier's settlement statement when imported, else from the business's
 * estimates (flagged). Cancelled orders are left out.
 */
export async function loadOrderProfits(
  c: PoolClient,
  tenantId: string,
  filter: { from?: string; to?: string; orderId?: string; limit: number },
  estimates: FeeEstimates,
): Promise<OrderProfit[]> {
  const params: unknown[] = [tenantId];
  const where = ["o.organization_id = $1", "o.status <> 'cancelled'"];
  if (filter.orderId) {
    params.push(filter.orderId);
    where.push(`o.id = $${params.length}`);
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
            cu.full_name, p.method,
            coalesce((select sum(r.amount_minor) from refunds r
                       where r.organization_id = o.organization_id and r.order_id = o.id
                         and r.status not in ('rejected', 'cancelled')), 0) as saturn_refunds,
            coalesce((select i.refunded_minor from shopify_order_imports i
                       where i.organization_id = o.organization_id and i.order_id = o.id), 0) as shopify_refunds,
            (select case when i.payload ->> 'total_price' ~ '^[0-9]+(\\.[0-9]+)?$'
                         then round((i.payload ->> 'total_price')::numeric * 100) end
               from shopify_order_imports i
              where i.organization_id = o.organization_id and i.order_id = o.id) as shopify_original,
            coalesce((select sum(ol.quantity * coalesce(
                        ol.unit_cost_minor,
                        (select vc.unit_cost_minor from variant_costs vc
                          where vc.organization_id = o.organization_id and vc.variant_id = ol.variant_id
                            and vc.effective_from <= o.created_at
                          order by vc.effective_from desc limit 1),
                        (select vc.unit_cost_minor from variant_costs vc
                          where vc.organization_id = o.organization_id and vc.variant_id = ol.variant_id
                          order by vc.effective_from desc limit 1),
                        0))
                       from order_lines ol where ol.organization_id = o.organization_id and ol.order_id = o.id), 0) as cogs,
            (select count(*) from order_lines ol
              where ol.organization_id = o.organization_id and ol.order_id = o.id and ol.unit_cost_minor is null
                and not exists (select 1 from variant_costs vc
                                 where vc.organization_id = o.organization_id and vc.variant_id = ol.variant_id)) as missing,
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
       left join lateral (select method from payments pa
                           where pa.organization_id = o.organization_id and pa.order_id = o.id
                           order by pa.created_at limit 1) p on true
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
    const productCostMinor = Number(r.cogs);
    const parts = computeProfit(
      {
        revenueMinor,
        refundsMinor,
        productCostMinor,
        // Closed after a refusal: the customer never took it.
        status: r.status === "closed" && !r.handed_over ? "returned_to_sender" : r.status,
        paymentMethod: r.method,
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
      productCostMinor: r.status === "returned_to_sender" ? 0 : productCostMinor,
      ...parts,
      linesMissingCost: Number(r.missing),
    };
  });
}
