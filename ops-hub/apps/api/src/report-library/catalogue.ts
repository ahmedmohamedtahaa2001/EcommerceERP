/**
 * The report library (Bosla comparison): reports named by the question they
 * answer, not by the table they read. Each one is a single parameterized
 * query over $1 = organization, $2 = from (date), $3 = to (date, inclusive).
 * Money columns are minor units; the exporter converts them to pounds.
 */

export type ColumnType = "text" | "number" | "money" | "percent" | "date";

export interface ReportColumn {
  key: string;
  label: { ar: string; en: string };
  type: ColumnType;
}

export interface ReportDefinition {
  id: string;
  category: "sales" | "delivery" | "customers" | "stock" | "team" | "money";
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
const DELIVERED = "('delivered','closed')";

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
    ],
    sql: `select o.created_at::date as day, count(*) as orders, sum(o.total_minor) as value,
                 count(*) filter (where o.status = 'cancelled') as cancelled,
                 count(*) filter (where o.status in ${DELIVERED}) as delivered,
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
      c("sales", "Sales", "المبيعات", "money"),
      c("delivered_units", "Units delivered", "قطع اتسلمت", "number"),
    ],
    sql: `select coalesce(nullif(p.name_ar, ''), p.name_en) as product, ol.sku,
                 count(distinct o.id) as orders, sum(ol.quantity) as units,
                 sum(ol.quantity * ol.unit_price_minor) as sales,
                 coalesce(sum(ol.quantity) filter (where o.status in ${DELIVERED}), 0) as delivered_units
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
                 count(*) filter (where o.status in ${DELIVERED}) as delivered,
                 count(*) filter (where o.status = 'returned_to_sender') as refused,
                 round(100.0 * count(*) filter (where o.status = 'returned_to_sender')
                   / nullif(count(*) filter (where o.status in ('delivered','closed','returned_to_sender')), 0), 1) as refusal_rate
            from orders o left join addresses a on a.id = o.address_id
           where ${IN_RANGE("o")}
           group by 1 order by refused desc, orders desc`,
  },
  {
    id: "repeat-refusers",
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
                 count(*) filter (where o.status in ${DELIVERED}) as delivered
            from orders o join customers cu on cu.id = o.customer_id
           where ${IN_RANGE("o")}
           group by cu.id, cu.full_name, cu.phone
          having count(*) filter (where o.status in ('returned_to_sender','cancelled')) >= 2
           order by refused desc, cancelled desc limit 500`,
  },
  {
    id: "best-customers",
    category: "customers",
    question: { en: "Who are my best customers?", ar: "مين أحسن عملائي؟" },
    permission: "reports:read",
    columns: [
      c("customer", "Customer", "العميل"),
      c("phone", "Phone", "الموبايل"),
      c("delivered", "Delivered orders", "طلبات اتسلمت", "number"),
      c("spent", "Spent", "إجمالي الشراء", "money"),
      c("last_order", "Last order", "آخر طلب", "date"),
    ],
    sql: `select coalesce(cu.full_name, '—') as customer, cu.phone,
                 count(*) as delivered, sum(o.total_minor) as spent, max(o.created_at)::date as last_order
            from orders o join customers cu on cu.id = o.customer_id
           where ${IN_RANGE("o")} and o.status in ${DELIVERED}
           group by cu.id, cu.full_name, cu.phone
           order by spent desc limit 500`,
  },
  {
    id: "stuck-orders",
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
    ],
    sql: `select o.order_number, o.status, x.since::date as since,
                 floor(extract(epoch from (now() - x.since)) / 86400) as days,
                 coalesce(cu.full_name, cu.phone) as customer, o.total_minor as total
            from orders o
            join customers cu on cu.id = o.customer_id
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
                 count(*) filter (where t.outcome = 'confirmed' and o.status in ${DELIVERED}) as delivered
            from cod_tasks t join orders o on o.id = t.order_id
            left join users u on u.id = t.confirmed_by
           where ${IN_RANGE("t")} and t.status = 'resolved'
           group by 1 order by confirmed desc`,
  },
  {
    id: "courier-owes",
    category: "money",
    question: { en: "Which delivered orders hasn't the courier paid me for yet?", ar: "إيه الطلبات اللي اتسلمت وشركة الشحن لسه ما دفعتش تمنها؟" },
    permission: "finance:read",
    columns: [
      c("order_number", "Order", "الطلب"),
      c("tracking", "Tracking", "رقم الشحنة"),
      c("delivered_on", "Delivered on", "اتسلم يوم", "date"),
      c("days_waiting", "Days waiting", "أيام الانتظار", "number"),
      c("amount", "Amount", "المبلغ", "money"),
    ],
    sql: `select o.order_number,
                 (select s.tracking_number from shipments s where s.order_id = o.id order by s.created_at desc limit 1) as tracking,
                 d.at::date as delivered_on, floor(extract(epoch from (now() - d.at)) / 86400) as days_waiting,
                 p.amount_minor as amount
            from orders o
            join payments p on p.order_id = o.id and p.method = 'cod'
            cross join lateral (select coalesce(max(e.created_at), o.updated_at) as at
                                  from order_events e where e.order_id = o.id and e.to_status = 'delivered') d
           where o.organization_id = $1 and $2::date is not null and $3::date is not null
             and o.status in ${DELIVERED}
             and not exists (select 1 from settlement_lines sl where sl.organization_id = o.organization_id and sl.order_id = o.id)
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
      c("sales", "Sales", "المبيعات", "money"),
      c("cost", "Product cost", "التكلفة", "money"),
      c("profit", "Gross profit", "الربح", "money"),
      c("margin", "Margin", "هامش الربح", "percent"),
    ],
    sql: `select coalesce(nullif(p.name_ar, ''), p.name_en) as product, sum(ol.quantity) as units,
                 sum(ol.quantity * ol.unit_price_minor) as sales,
                 sum(ol.quantity * coalesce(ol.unit_cost_minor, 0)) as cost,
                 sum(ol.quantity * (ol.unit_price_minor - coalesce(ol.unit_cost_minor, 0))) as profit,
                 round(100.0 * sum(ol.quantity * (ol.unit_price_minor - coalesce(ol.unit_cost_minor, 0)))
                   / nullif(sum(ol.quantity * ol.unit_price_minor), 0), 1) as margin
            from order_lines ol join orders o on o.id = ol.order_id
            join variants v on v.id = ol.variant_id join products p on p.id = v.product_id
           where ${IN_RANGE("o")} and o.status in ${DELIVERED}
           group by p.id, 1 order by profit desc limit 500`,
  },
];

export const reportById = (id: string) => REPORTS.find((r) => r.id === id);
