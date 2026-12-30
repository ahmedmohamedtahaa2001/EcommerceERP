import { orderHandedOver } from "../payments/collection-sql";

/**
 * The money rules every profit figure shares, as SQL (G35). A cost nobody
 * entered is null, never 0; an order's discount is spread over its lines; a
 * refund is taken off once; and a figure is in one currency.
 */

/**
 * What one unit of an order line cost: the cost kept on the line, else the
 * cost in force on the order date, else the latest one. Null = not known.
 * A cost kept in another currency than the order's is not used.
 */
export const lineUnitCost = (ol = "ol", o = "o") => `coalesce(
  ${ol}.unit_cost_minor,
  (select vc.unit_cost_minor from variant_costs vc
    where vc.organization_id = ${o}.organization_id and vc.variant_id = ${ol}.variant_id
      and vc.currency = ${o}.currency and vc.effective_from <= ${o}.created_at
    order by vc.effective_from desc limit 1),
  (select vc.unit_cost_minor from variant_costs vc
    where vc.organization_id = ${o}.organization_id and vc.variant_id = ${ol}.variant_id
      and vc.currency = ${o}.currency
    order by vc.effective_from desc limit 1))`;

/** Refunds recorded in SATURN for an order. */
export const saturnRefunds = (o = "o") => `coalesce((select sum(r.amount_minor) from refunds r
  where r.organization_id = ${o}.organization_id and r.order_id = ${o}.id
    and r.status not in ('rejected', 'cancelled')), 0)`;

/** Refunds Shopify reports for an order. */
export const shopifyRefunds = (o = "o") => `coalesce((select i.refunded_minor from shopify_order_imports i
  where i.organization_id = ${o}.organization_id and i.order_id = ${o}.id), 0)`;

/** Shopify's total before returns and refunds; null when not known. */
export const shopifyOriginalTotal = (o = "o") => `(select case when i.payload ->> 'total_price' ~ '^[0-9]+(\\.[0-9]+)?$'
         then round((i.payload ->> 'total_price')::numeric * 100) end
    from shopify_order_imports i
   where i.organization_id = ${o}.organization_id and i.order_id = ${o}.id)`;

/**
 * Two tables for a `with`, over the delivered orders placed in a range
 * ($1 organization, $2 from, $3 to, inclusive) in one currency:
 *
 * - `money_orders`: `refunds` (all money given back), `extra_refunds` (the
 *   part the order's total does not already leave out; the SQL twin of
 *   `splitRefunds`) and `kept` (total − extra refunds).
 * - `money_lines`: `net`, the line's share of what was kept for the goods,
 *   after discounts and refunds and without shipping and tax, and `unit_cost`.
 *   Shares add up to the order exactly. A line is never worth more than its
 *   price × quantity.
 */
export const deliveredMoney = (currency: string) => `
  money_refunds as (
    select o.id, o.organization_id, o.currency, o.created_at, o.address_id, o.total_minor,
           greatest(o.total_minor - o.shipping_fee_minor - o.tax_minor, 0) as goods,
           ${shopifyRefunds("o")} as shopify_refunds,
           greatest(${saturnRefunds("o")}, ${shopifyRefunds("o")}) as refunds,
           ${shopifyOriginalTotal("o")} as original_total
      from orders o
     where o.organization_id = $1 and o.currency = ${currency}
       and o.created_at >= $2::date and o.created_at < ($3::date + 1)
       and ${orderHandedOver("o")}
  ),
  money_orders as (
    select m.*, m.total_minor - m.extra_refunds as kept
      from (select r.*, greatest(r.refunds - case when r.original_total is null then r.shopify_refunds
                                                  else greatest(r.original_total - r.total_minor, 0) end, 0) as extra_refunds
              from money_refunds r) m
  ),
  money_lines as (
    select s.order_id, s.variant_id, s.quantity, s.unit_cost,
           case when s.listed = 0 then 0
                else round(s.goods * s.running / s.listed) - round(s.goods * (s.running - s.value) / s.listed) end as net
      from (select ol.order_id, ol.variant_id, ol.quantity, ${lineUnitCost("ol", "m")} as unit_cost,
                   ol.quantity::numeric * ol.unit_price_minor as value,
                   sum(ol.quantity::numeric * ol.unit_price_minor) over (partition by ol.order_id order by ol.id) as running,
                   sum(ol.quantity::numeric * ol.unit_price_minor) over (partition by ol.order_id) as listed,
                   least(greatest(m.goods - m.extra_refunds, 0),
                         sum(ol.quantity::numeric * ol.unit_price_minor) over (partition by ol.order_id)) as goods
              from order_lines ol
              join money_orders m on m.id = ol.order_id
             where ol.organization_id = $1) s
  )`;
