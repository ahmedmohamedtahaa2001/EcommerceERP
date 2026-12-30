/**
 * The report library (Bosla comparison): reports named by the question they
 * answer, not by the table they read. Each one is a single parameterized
 * query over $1 = organization, $2 = from (date), $3 = to (date, inclusive).
 * Money columns are minor units; the exporter converts them to pounds.
 */

import { codOutstanding, courierOwes, orderHandedOver } from "../../finance/payments/collection-sql";
import { deliveredMoney } from "../../finance/finance/money-sql";

export type ColumnType = "text" | "number" | "money" | "percent" | "date";

export interface ReportColumn {
  key: string;
  label: { ar: string; en: string };
  type: ColumnType;
}

export interface ReportDefinition {
  id: string;
  category: "sales" | "delivery" | "customers" | "stock" | "team" | "money";
  /** Rows about single orders or customers: a file of them needs this right too. */
  exportRight?: "orders:export" | "customers:export";
  question: { ar: string; en: string };
  /** Route-guard permission (legacy names, mapped to DB keys). */
  permission: "reports:read" | "finance:read";
  columns: readonly ReportColumn[];
  sql: string;
}

const c = (key: string, en: string, ar: string, type: ColumnType = "text"): ReportColumn => ({
  key,
  label: { en, ar },
  type,
});

const IN_RANGE = (alias: string) =>
  `${alias}.organization_id = $1 and ${alias}.created_at >= $2::date and ${alias}.created_at < ($3::date + 1)`;

/**
 * Money is never added across currencies: a report with money covers the
 * business currency, and says which one in its last column.
 */
const BUSINESS_CURRENCY = "(select default_currency from organizations where id = $1)";
const CURRENCY = c("currency", "Currency", "العملة");

export const REPORTS: readonly ReportDefinition[] = [
  {
    id: "daily-orders",
    category: "sales",
    question: { en: "How many orders did I get each day, and how many reached the customer?", ar: "كام طلب جالي كل يوم، وكام وصل للعميل؟" },
    permission: "reports:read",
    columns: [
      c("day", "Day", "اليوم", "date"),
      c("orders", "Orders", "الطلبات", "number"),
      c("value", "Order value", "قيمة الطلبات", "money"),
      c("cancelled", "Cancelled", "اتلغت", "number"),
      c("delivered", "Delivered", "اتسلمت", "number"),
      c("refused", "Refused at door", "اترفضت", "number"),
      CURRENCY,
    ],
    sql: `select o.created_at::date as day, count(*) as orders,
                 coalesce(sum(o.total_minor) filter (where o.currency = ${BUSINESS_CURRENCY}), 0) as value, ${BUSINESS_CURRENCY} as currency,
                 count(*) filter (where o.status = 'cancelled') as cancelled,
                 count(*) filter (where ${orderHandedOver("o")}) as delivered,
                 count(*) filter (where o.status = 'returned_to_sender') as refused
            from orders o where ${IN_RANGE("o")}
           group by 1 order by 1`,
  },
  {
    id: "top-products",
    category: "sales",
    question: { en: "Which products sell the most?", ar: "إيه أكتر المنتجات مبيعًا؟" },
    permission: "reports:read",
    columns: [
      c("product", "Product", "المنتج"),
      c("sku", "SKU", "SKU"),
      c("orders", "Orders", "الطلبات", "number"),
      c("units", "Units", "القطع", "number"),
      c("sales", "Sales before discounts", "المبيعات قبل الخصم", "money"),
      c("delivered_units", "Units delivered", "قطع اتسلمت", "number"),
      CURRENCY,
    ],
    sql: `select coalesce(nullif(p.name_ar, ''), p.name_en) as product, ol.sku,
                 count(distinct o.id) as orders, sum(ol.quantity) as units,
                 coalesce(sum(ol.quantity * ol.unit_price_minor) filter (where o.currency = ${BUSINESS_CURRENCY}), 0) as sales, ${BUSINESS_CURRENCY} as currency,
                 coalesce(sum(ol.quantity) filter (where ${orderHandedOver("o")}), 0) as delivered_units
            from order_lines ol
            join orders o on o.id = ol.order_id
            left join variants v on v.id = ol.variant_id
            left join products p on p.id = v.product_id
           where ${IN_RANGE("o")} and o.status <> 'cancelled'
           group by 1, 2 order by units desc limit 500`,
  },
  {
    id: "refusals-by-governorate",
    category: "delivery",
    question: { en: "Where do customers refuse orders at the door?", ar: "فين العملاء بيرفضوا الطلبات عند الباب؟" },
    permission: "reports:read",
    columns: [
      c("governorate", "Governorate", "المحافظة"),
      c("orders", "Orders", "الطلبات", "number"),
      c("delivered", "Delivered", "اتسلمت", "number"),
      c("refused", "Refused", "اترفضت", "number"),
      c("refusal_rate", "Refusal rate", "نسبة الرفض", "percent"),
    ],
    sql: `select coalesce(a.governorate_code, '—') as governorate, count(*) as orders,
                 count(*) filter (where ${orderHandedOver("o")}) as delivered,
                 count(*) filter (where o.status in ('closed','returned_to_sender') and not ${orderHandedOver("o")}) as refused,
                 round(100.0 * count(*) filter (where o.status in ('closed','returned_to_sender') and not ${orderHandedOver("o")})
                   / nullif(count(*) filter (where o.status in ('delivered','closed','returned_to_sender')), 0), 1) as refusal_rate
            from orders o left join addresses a on a.id = o.address_id
           where ${IN_RANGE("o")}
           group by 1 order by refused desc, orders desc`,
  },
  {
    id: "repeat-refusers",
    exportRight: "customers:export",
    category: "customers",
    question: { en: "Which customers keep refusing or cancelling?", ar: "مين العملاء اللي بيرفضوا أو بيلغوا كتير؟" },
    permission: "reports:read",
    columns: [
      c("customer", "Customer", "العميل"),
      c("phone", "Phone", "الموبايل"),
      c("orders", "Orders", "الطلبات", "number"),
      c("refused", "Refused", "رفض", "number"),
      c("cancelled", "Cancelled", "إلغاء", "number"),
      c("delivered", "Delivered", "اتسلم", "number"),
    ],
    sql: `select coalesce(cu.full_name, '—') as customer, cu.phone, count(*) as orders,
                 count(*) filter (where o.status = 'returned_to_sender') as refused,
                 count(*) filter (where o.status = 'cancelled') as cancelled,
                 count(*) filter (where ${orderHandedOver("o")}) as delivered
            from orders o left join customers cu on cu.id = o.customer_id
           where ${IN_RANGE("o")}
           group by cu.id, cu.full_name, cu.phone
          having count(*) filter (where o.status in ('returned_to_sender','cancelled')) >= 2
           order by refused desc, cancelled desc limit 500`,
  },
  {
    id: "best-customers",
    exportRight: "customers:export",
    category: "customers",
    question: { en: "Who are my best customers?", ar: "مين أحسن عملائي؟" },
    permission: "reports:read",
    columns: [
      c("customer", "Customer", "العميل"),
      c("phone", "Phone", "الموبايل"),
      c("delivered", "Delivered orders", "طلبات اتسلمت", "number"),
      c("spent", "Spent", "إجمالي الشراء", "money"),
      c("last_order", "Last order", "آخر طلب", "date"),
      CURRENCY,
    ],
    sql: `select coalesce(cu.full_name, '—') as customer, cu.phone,
                 count(*) as delivered,
                 coalesce(sum(o.total_minor) filter (where o.currency = ${BUSINESS_CURRENCY}), 0) as spent, ${BUSINESS_CURRENCY} as currency, max(o.created_at)::date as last_order
            from orders o left join customers cu on cu.id = o.customer_id
           where ${IN_RANGE("o")} and ${orderHandedOver("o")}
           group by cu.id, cu.full_name, cu.phone
           order by spent desc limit 500`,
  },
  {
    id: "stuck-orders",
    exportRight: "orders:export",
    category: "delivery",
    question: { en: "Which orders are stuck (no change in 2+ days)?", ar: "إيه الطلبات الواقفة (من غير تغيير يومين أو أكتر)؟" },
    permission: "reports:read",
    columns: [
      c("order_number", "Order", "الطلب"),
      c("status", "Status", "الحالة"),
      c("since", "In this status since", "في الحالة دي من", "date"),
      c("days", "Days", "أيام", "number"),
      c("customer", "Customer", "العميل"),
      c("total", "Total", "الإجمالي", "money"),
      CURRENCY,
    ],
    sql: `select o.order_number, o.status, x.since::date as since,
                 floor(extract(epoch from (now() - x.since)) / 86400) as days,
                 coalesce(cu.full_name, cu.phone) as customer, o.total_minor as total, o.currency
            from orders o
            left join customers cu on cu.id = o.customer_id
            cross join lateral (
              select coalesce(max(e.created_at), o.created_at) as since
                from order_events e where e.order_id = o.id and e.to_status = o.status
            ) x
           where o.organization_id = $1 and $2::date is not null and $3::date is not null
             and o.status not in ('delivered','closed','cancelled','returned_to_sender')
             and x.since < now() - interval '2 days'
           order by x.since asc limit 1000`,
  },
  {
    id: "delivery-speed",
    category: "delivery",
    question: { en: "How long does each step take, from order to delivery?", ar: "كل خطوة بتاخد قد إيه، من الطلب لحد التسليم؟" },
    permission: "reports:read",
    columns: [
      c("step", "Step", "الخطوة"),
      c("orders", "Orders", "الطلبات", "number"),
      c("median_hours", "Median hours", "الوسيط (ساعات)", "number"),
      c("p90_hours", "Slowest 10% (hours)", "أبطأ ١٠٪ (ساعات)", "number"),
    ],
    sql: `with t as (
            select o.id, o.created_at as placed,
                   min(e.created_at) filter (where e.to_status = 'confirmed') as confirmed,
                   min(e.created_at) filter (where e.to_status = 'shipped') as shipped,
                   min(e.created_at) filter (where e.to_status = 'delivered') as delivered
              from orders o left join order_events e on e.order_id = o.id
             where ${IN_RANGE("o")}
             group by o.id, o.created_at
          ), steps as (
            select 'placed → confirmed' as step, 1 as n, extract(epoch from confirmed - placed) / 3600 as h from t where confirmed is not null
            union all select 'confirmed → shipped', 2, extract(epoch from shipped - confirmed) / 3600 from t where shipped is not null and confirmed is not null
            union all select 'shipped → delivered', 3, extract(epoch from delivered - shipped) / 3600 from t where delivered is not null and shipped is not null
            union all select 'placed → delivered', 4, extract(epoch from delivered - placed) / 3600 from t where delivered is not null
          )
          select step, count(*) as orders,
                 round(percentile_cont(0.5) within group (order by h)::numeric, 1) as median_hours,
                 round(percentile_cont(0.9) within group (order by h)::numeric, 1) as p90_hours
            from steps group by step, n order by n`,
  },
  {
    id: "return-reasons",
    category: "delivery",
    question: { en: "Why do customers return orders?", ar: "العملاء بيرجّعوا الطلبات ليه؟" },
    permission: "reports:read",
    columns: [
      c("reason", "Reason", "السبب"),
      c("returns", "Returns", "المرتجعات", "number"),
      c("share", "Share", "النسبة", "percent"),
    ],
    sql: `select coalesce(r.reason_code, '—') as reason, count(*) as returns,
                 round(100.0 * count(*) / sum(count(*)) over (), 1) as share
            from returns r where ${IN_RANGE("r")}
           group by 1 order by returns desc`,
  },
  {
    id: "running-out",
    category: "stock",
    question: { en: "Which products will run out soon?", ar: "إيه المنتجات اللي هتخلص قريب؟" },
    permission: "reports:read",
    columns: [
      c("product", "Product", "المنتج"),
      c("sku", "SKU", "SKU"),
      c("available", "Available now", "المتاح", "number"),
      c("sold_per_day", "Sold per day", "بيع يومي", "number"),
      c("days_left", "Days left", "يكفي (أيام)", "number"),
    ],
    sql: `with stock as (
            select variant_id,
                   sum(quantity) filter (where bucket = 'on_hand') - coalesce(sum(quantity) filter (where bucket = 'reserved'), 0) as available
              from stock_balances where organization_id = $1 group by variant_id
          ), sales as (
            select ol.variant_id, sum(ol.quantity)::numeric / greatest(($3::date - $2::date) + 1, 1) as per_day
              from order_lines ol join orders o on o.id = ol.order_id
             where ${IN_RANGE("o")} and o.status <> 'cancelled'
             group by ol.variant_id
          )
          select coalesce(nullif(p.name_ar, ''), p.name_en) as product, v.sku,
                 coalesce(s.available, 0) as available, round(coalesce(sa.per_day, 0), 2) as sold_per_day,
                 case when coalesce(sa.per_day, 0) > 0 then floor(coalesce(s.available, 0) / sa.per_day) end as days_left
            from variants v join products p on p.id = v.product_id
            left join stock s on s.variant_id = v.id
            left join sales sa on sa.variant_id = v.id
           where v.organization_id = $1 and p.status = 'active'
           order by days_left asc nulls last, sold_per_day desc limit 500`,
  },
  {
    id: "confirmation-agents",
    category: "team",
    question: { en: "Who on my team confirms the most orders?", ar: "مين في فريقي بيأكد طلبات أكتر؟" },
    permission: "reports:read",
    columns: [
      c("agent", "Team member", "عضو الفريق"),
      c("confirmed", "Confirmed", "أكّد", "number"),
      c("cancelled", "Cancelled", "لغى", "number"),
      c("delivered", "Of those, delivered", "منهم اتسلم", "number"),
    ],
    sql: `select coalesce(u.full_name, u.email, 'Customer reply') as agent,
                 count(*) filter (where t.outcome = 'confirmed') as confirmed,
                 count(*) filter (where t.outcome = 'cancelled') as cancelled,
                 count(*) filter (where t.outcome = 'confirmed' and ${orderHandedOver("o")}) as delivered
            from cod_tasks t join orders o on o.id = t.order_id
            left join users u on u.id = t.confirmed_by
           where ${IN_RANGE("t")} and t.status = 'resolved' and t.outcome <> 'closed_elsewhere'
           group by 1 order by confirmed desc`,
  },
  {
    id: "lead-sources",
    category: "sales",
    question: { en: "Which sources bring buyers, not just people asking?", ar: "إيه المصادر اللي بتجيب مشترين، مش بس ناس بتسأل؟" },
    permission: "reports:read",
    columns: [
      c("source", "Source", "المصدر"),
      c("leads", "Inquiries", "الاستفسارات", "number"),
      c("quoted", "Got a quote", "اتعملهم عرض سعر", "number"),
      c("won", "Bought", "اشتروا", "number"),
      c("conversion", "Conversion", "نسبة التحويل", "percent"),
      c("median_hours_to_win", "Median hours to sale", "الوقت للبيع (ساعات، الوسيط)", "number"),
    ],
    sql: `select coalesce(nullif(l.source, ''), l.channel) as source, count(*) as leads,
                 count(*) filter (where l.stage in ('quote','order_created','payment_pending','won')
                                     or exists (select 1 from quotes q where q.lead_id = l.id)) as quoted,
                 count(*) filter (where l.stage = 'won') as won,
                 round(100.0 * count(*) filter (where l.stage = 'won') / nullif(count(*), 0), 1) as conversion,
                 round((percentile_cont(0.5) within group (order by extract(epoch from l.updated_at - l.created_at) / 3600)
                        filter (where l.stage = 'won'))::numeric, 1) as median_hours_to_win
            from leads l where ${IN_RANGE("l")}
           group by 1 order by won desc, leads desc`,
  },
  {
    id: "rep-response",
    category: "team",
    question: { en: "How fast does each rep reply, and how many do they close?", ar: "كل مندوب بيرد بسرعة قد إيه، وبيقفل كام؟" },
    permission: "reports:read",
    columns: [
      c("rep", "Rep", "المندوب"),
      c("leads", "Leads", "الاستفسارات", "number"),
      c("median_reply_minutes", "Median first reply (min)", "أول رد (دقائق، الوسيط)", "number"),
      c("unanswered", "Not answered yet", "لسه ما اتردش عليهم", "number"),
      c("reassigned", "Taken away for no reply", "اتسحبت لعدم الرد", "number"),
      c("won", "Won", "اتقفلت بيع", "number"),
      c("close_rate", "Close rate", "نسبة القفل", "percent"),
    ],
    sql: `select coalesce(u.full_name, u.email, '—') as rep, count(*) as leads,
                 round((percentile_cont(0.5) within group (order by extract(epoch from l.first_response_at - l.assigned_at) / 60)
                        filter (where l.first_response_at is not null and l.assigned_at is not null))::numeric, 0) as median_reply_minutes,
                 count(*) filter (where l.first_response_at is null and l.stage = 'assigned') as unanswered,
                 coalesce(sum(l.reassign_count), 0) as reassigned,
                 count(*) filter (where l.stage = 'won') as won,
                 round(100.0 * count(*) filter (where l.stage = 'won')
                   / nullif(count(*) filter (where l.stage in ('won','lost')), 0), 1) as close_rate
            from leads l left join users u on u.id = l.assignee_id
           where ${IN_RANGE("l")}
           group by 1 order by won desc, leads desc`,
  },
  {
    id: "stalled-leads",
    exportRight: "customers:export",
    category: "team",
    question: { en: "Which inquiries are stalled, and who holds them?", ar: "إيه الاستفسارات الواقفة، ومع مين؟" },
    permission: "reports:read",
    columns: [
      c("rep", "Holder", "مع مين"),
      c("customer", "Customer", "العميل"),
      c("stage", "Stage", "المرحلة"),
      c("next_step", "Next step", "الخطوة الجاية"),
      c("due", "Was due", "كان المفروض", "date"),
      c("idle_days", "Days without change", "أيام من غير تغيير", "number"),
    ],
    sql: `select coalesce(u.full_name, u.email, 'Unassigned') as rep, coalesce(cu.full_name, cu.phone, '—') as customer,
                 l.stage, l.next_step, l.next_step_at::date as due,
                 floor(extract(epoch from now() - l.updated_at) / 86400) as idle_days
            from leads l
            left join users u on u.id = l.assignee_id
            left join customers cu on cu.id = l.customer_id
           where l.organization_id = $1 and $2::date is not null and $3::date is not null
             and l.stage not in ('won','lost')
             and (l.next_step_at < now() or l.updated_at < now() - interval '3 days')
           order by l.next_step_at asc nulls last, l.updated_at asc limit 1000`,
  },
  {
    id: "quotes-pipeline",
    category: "sales",
    question: { en: "How are my quotations doing?", ar: "عروض الأسعار ماشية إزاي؟" },
    permission: "reports:read",
    columns: [
      c("status", "Status", "الحالة"),
      c("quotes", "Quotes", "العروض", "number"),
      c("value", "Value", "القيمة", "money"),
      c("discount", "Discounts given", "الخصومات", "money"),
      CURRENCY,
    ],
    sql: `select q.status, count(*) as quotes,
                 coalesce(sum(q.total_minor) filter (where q.currency = ${BUSINESS_CURRENCY}), 0) as value,
                 coalesce(sum(q.discount_minor) filter (where q.currency = ${BUSINESS_CURRENCY}), 0) as discount, ${BUSINESS_CURRENCY} as currency
            from quotes q where ${IN_RANGE("q")}
           group by 1 order by quotes desc`,
  },
  {
    id: "slow-movers",
    category: "stock",
    question: { en: "Which products are sitting on the shelf, and how much money is stuck in them?", ar: "إيه المنتجات اللي قاعدة على الرف، وفيها فلوس قد إيه؟" },
    permission: "reports:read",
    columns: [
      c("product", "Product", "المنتج"),
      c("sku", "SKU", "SKU"),
      c("on_hand", "On hand", "في المخزن", "number"),
      c("sold", "Sold in period", "اتباع في الفترة", "number"),
      c("days_since_sale", "Days since last sale", "أيام من آخر بيع", "number"),
      c("stock_value", "Stock value at cost", "قيمة المخزون بالتكلفة", "money"),
      CURRENCY,
    ],
    sql: `with stock as (
            select variant_id, sum(quantity) as on_hand from stock_balances
             where organization_id = $1 and bucket = 'on_hand' group by variant_id having sum(quantity) > 0
          ), sales as (
            select ol.variant_id,
                   coalesce(sum(ol.quantity) filter (where ${IN_RANGE("o")} and o.status <> 'cancelled'), 0) as sold,
                   max(o.created_at) filter (where o.status <> 'cancelled') as last_sale
              from order_lines ol join orders o on o.id = ol.order_id
             where o.organization_id = $1 group by ol.variant_id
          )
          select coalesce(nullif(p.name_ar, ''), p.name_en) as product, v.sku, s.on_hand,
                 coalesce(sa.sold, 0) as sold,
                 case when sa.last_sale is null then null else floor(extract(epoch from now() - sa.last_sale) / 86400) end as days_since_sale,
                 s.on_hand * (select vc.unit_cost_minor from variant_costs vc
                               where vc.variant_id = v.id and vc.currency = ${BUSINESS_CURRENCY}
                               order by vc.effective_from desc limit 1) as stock_value, ${BUSINESS_CURRENCY} as currency
            from stock s join variants v on v.id = s.variant_id join products p on p.id = v.product_id
            left join sales sa on sa.variant_id = v.id
           where coalesce(sa.sold, 0) <= greatest(s.on_hand / 10, 1)
           order by stock_value desc nulls last, s.on_hand desc limit 500`,
  },
  {
    id: "sales-forecast",
    category: "stock",
    question: { en: "How much will each product sell in the next 30 days, and is there enough stock?", ar: "كل منتج هيتباع منه قد إيه الـ ٣٠ يوم الجايين، والمخزون يكفي؟" },
    permission: "reports:read",
    columns: [
      c("product", "Product", "المنتج"),
      c("sku", "SKU", "SKU"),
      c("last_7", "Sold last 7 days", "اتباع آخر ٧ أيام", "number"),
      c("last_28", "Sold last 28 days", "اتباع آخر ٢٨ يوم", "number"),
      c("forecast_30", "Forecast next 30 days", "المتوقع الـ ٣٠ يوم الجايين", "number"),
      c("available", "Available now", "المتاح", "number"),
      c("gap", "Short by", "ناقص", "number"),
    ],
    // Recency-weighted: half the weight on the last 7 days' pace, half on the last 28.
    sql: `with sales as (
            select ol.variant_id,
                   coalesce(sum(ol.quantity) filter (where o.created_at >= now() - interval '7 days'), 0) as s7,
                   coalesce(sum(ol.quantity), 0) as s28
              from order_lines ol join orders o on o.id = ol.order_id
             where o.organization_id = $1 and o.status <> 'cancelled' and o.created_at >= now() - interval '28 days'
               and $2::date is not null and $3::date is not null
             group by ol.variant_id
          ), stock as (
            select variant_id,
                   coalesce(sum(quantity) filter (where bucket = 'on_hand'), 0) - coalesce(sum(quantity) filter (where bucket = 'reserved'), 0) as available
              from stock_balances where organization_id = $1 group by variant_id
          )
          select coalesce(nullif(p.name_ar, ''), p.name_en) as product, v.sku, s.s7 as last_7, s.s28 as last_28,
                 round((s.s7 / 7.0 * 0.5 + s.s28 / 28.0 * 0.5) * 30) as forecast_30,
                 coalesce(st.available, 0) as available,
                 greatest(round((s.s7 / 7.0 * 0.5 + s.s28 / 28.0 * 0.5) * 30) - coalesce(st.available, 0), 0) as gap
            from sales s join variants v on v.id = s.variant_id join products p on p.id = v.product_id
            left join stock st on st.variant_id = v.id
           order by gap desc, forecast_30 desc limit 500`,
  },
  {
    id: "true-roas",
    category: "money",
    question: { en: "What do my ads really return, counting only delivered orders?", ar: "الإعلانات بترجّع قد إيه فعلاً، لو حسبنا الطلبات اللي اتسلمت بس؟" },
    permission: "finance:read",
    columns: [
      c("month", "Month", "الشهر"),
      c("ad_spend", "Ad spend", "مصاريف الإعلانات", "money"),
      c("placed_value", "Orders placed", "قيمة الطلبات", "money"),
      c("delivered_value", "Delivered", "اللي اتسلم", "money"),
      c("roas_placed", "ROAS on placed", "العائد على الطلبات", "number"),
      c("roas_delivered", "True ROAS (delivered)", "العائد الحقيقي (المُسلّم)", "number"),
      c("gross_profit_after_ads", "Gross profit after ads", "الربح بعد الإعلانات", "money"),
      c("missing_cost_units", "Units without a cost", "قطع من غير تكلفة", "number"),
      CURRENCY,
    ],
    sql: `with ${deliveredMoney(BUSINESS_CURRENCY)}, months as (
            select generate_series(date_trunc('month', $2::date), date_trunc('month', $3::date), interval '1 month')::date as m
          ), ads as (
            select period_month as m, sum(amount_minor) as spend from business_costs
             where organization_id = $1 and category = 'ads' and currency = ${BUSINESS_CURRENCY} group by 1
          ), ord as (
            select date_trunc('month', o.created_at)::date as m,
                   sum(o.total_minor) filter (where o.status <> 'cancelled') as placed,
                   sum(m.kept) as delivered,
                   sum(m.kept - coalesce(lc.cost, 0)) as gross, coalesce(sum(lc.missing), 0) as missing
              from orders o
              left join money_orders m on m.id = o.id
              left join (select l.order_id, sum(l.quantity * l.unit_cost) as cost,
                                sum(l.quantity) filter (where l.unit_cost is null) as missing
                           from money_lines l group by l.order_id) lc on lc.order_id = m.id
             where ${IN_RANGE("o")} and o.currency = ${BUSINESS_CURRENCY} group by 1
          )
          select to_char(mo.m, 'YYYY-MM') as month, coalesce(a.spend, 0) as ad_spend,
                 coalesce(o.placed, 0) as placed_value, coalesce(o.delivered, 0) as delivered_value,
                 round(coalesce(o.placed, 0)::numeric / nullif(a.spend, 0), 2) as roas_placed,
                 round(coalesce(o.delivered, 0)::numeric / nullif(a.spend, 0), 2) as roas_delivered,
                 case when coalesce(o.missing, 0) = 0 then coalesce(o.gross, 0) - coalesce(a.spend, 0) end as gross_profit_after_ads,
                 coalesce(o.missing, 0) as missing_cost_units, ${BUSINESS_CURRENCY} as currency
            from months mo left join ads a on a.m = mo.m left join ord o on o.m = mo.m
           order by mo.m`,
  },
  {
    id: "courier-owes",
    category: "money",
    question: { en: "Which delivered orders haven't been reported collected in full by the courier?", ar: "إيه الطلبات اللي اتسلمت وتحصيلها لسه ما ظهرش كامل في كشف شركة الشحن؟" },
    permission: "finance:read",
    exportRight: "orders:export",
    columns: [
      c("order_number", "Order", "الطلب"),
      c("tracking", "Tracking", "رقم الشحنة"),
      c("delivered_on", "Delivered on", "اتسلم يوم", "date"),
      c("days_waiting", "Days waiting", "أيام الانتظار", "number"),
      c("collected", "Collected so far", "اتحصّل لحد دلوقتي", "money"),
      c("amount", "Still to collect", "المتبقي", "money"),
      CURRENCY,
    ],
    sql: `select o.order_number,
                 (select s.tracking_number from shipments s where s.order_id = o.id order by s.created_at desc limit 1) as tracking,
                 d.at::date as delivered_on, floor(extract(epoch from (now() - d.at)) / 86400) as days_waiting,
                 greatest(p.collected_minor, 0) as collected, ${codOutstanding("p")} as amount, o.currency
            from orders o
            join payments p on p.organization_id = o.organization_id and p.order_id = o.id and p.method = 'cod'
            cross join lateral (select coalesce(max(e.created_at), o.updated_at) as at
                                  from order_events e where e.order_id = o.id and e.to_status = 'delivered') d
           where o.organization_id = $1 and $2::date is not null and $3::date is not null
             and ${courierOwes("o", "p")}
           order by d.at asc limit 2000`,
  },
  {
    id: "profit-by-product",
    category: "money",
    question: { en: "How much profit does each product really make?", ar: "كل منتج بيكسبني قد إيه فعلاً؟" },
    permission: "finance:read",
    columns: [
      c("product", "Product", "المنتج"),
      c("units", "Units delivered", "قطع اتسلمت", "number"),
      c("sales", "Sales after discounts and refunds", "المبيعات بعد الخصم والمرتجع", "money"),
      c("cost", "Product cost", "التكلفة", "money"),
      c("profit", "Gross profit", "الربح", "money"),
      c("margin", "Margin", "هامش الربح", "percent"),
      c("missing_cost_units", "Units without a cost", "قطع من غير تكلفة", "number"),
      CURRENCY,
    ],
    // A product with a unit of unknown cost has an unknown profit, listed last.
    sql: `with ${deliveredMoney(BUSINESS_CURRENCY)}, products_sold as (
            select p.id, coalesce(nullif(p.name_ar, ''), p.name_en) as product,
                   sum(l.quantity) as units, sum(l.net) as sales, sum(l.quantity * l.unit_cost) as cost,
                   coalesce(sum(l.quantity) filter (where l.unit_cost is null), 0) as missing_cost_units
              from money_lines l
              join variants v on v.id = l.variant_id join products p on p.id = v.product_id
             group by p.id
          )
          select product, units, sales, missing_cost_units, ${BUSINESS_CURRENCY} as currency,
                 case when missing_cost_units = 0 then cost end as cost,
                 case when missing_cost_units = 0 then sales - cost end as profit,
                 case when missing_cost_units = 0 then round(100.0 * (sales - cost) / nullif(sales, 0), 1) end as margin
            from products_sold order by profit desc nulls last, sales desc limit 500`,
  },
];

export const reportById = (id: string) => REPORTS.find((r) => r.id === id);
