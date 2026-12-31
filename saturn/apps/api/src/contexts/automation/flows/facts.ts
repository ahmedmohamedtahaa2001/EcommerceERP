import type { FlowFacts, MessageWord } from "@saturn/contracts";
import { addressProblems, GOVERNORATES } from "@saturn/domain";
import { messageAmount } from "@saturn/shared";
import type { PoolClient } from "pg";

/** The order as it is now: what checks look at, and the words a message can use. */
export interface OrderNow {
  orderId: string;
  orderNumber: string;
  status: string;
  phone: string;
  customerId: string;
  facts: FlowFacts;
  words(lang: "ar" | "en", now: Date): Partial<Record<MessageWord, string>>;
}

const percent = (part: number, of: number) => (of > 0 ? Math.round((part / of) * 1000) / 10 : null);
const STATUS_WORDS: Record<string, [ar: string, en: string]> = {
  pending: ["قيد المراجعة", "being checked"], validated: ["قيد المراجعة", "being checked"], on_hold: ["متوقف", "on hold"],
  confirmed: ["متأكد", "confirmed"], allocated: ["بيتجهز", "being prepared"], label_created: ["جاهز للشحن", "ready to ship"],
  shipped: ["اتشحن", "shipped"], out_for_delivery: ["مع المندوب", "out for delivery"], delivered: ["اتسلم", "delivered"],
  returned_to_sender: ["راجع", "coming back"], cancelled: ["ملغي", "cancelled"], closed: ["مقفول", "closed"],
};

const cairoParts = new Intl.DateTimeFormat("en-US", { timeZone: "Africa/Cairo", weekday: "long", hour: "2-digit", hourCycle: "h23" });
/** The hour (0 to 23) and the day in Egypt, summer time included. */
export function cairoNow(at: Date): { hour: number; weekday: string } {
  const part = (type: string) => cairoParts.formatToParts(at).find((p) => p.type === type)!.value;
  return { hour: Number(part("hour")), weekday: part("weekday").toLowerCase() };
}
const hoursSince = (from: Date | null, to: Date) => (from ? Math.max(0, Math.round((to.getTime() - from.getTime()) / 360_000) / 10) : null);

export async function ordersNow(c: PoolClient, tenantId: string, orderIds: readonly string[], at = new Date()): Promise<Map<string, OrderNow>> {
  const clock = cairoNow(at);
  const { rows } = await c.query(
    `select o.id, o.order_number, o.status, o.created_at, coalesce(h.since, o.created_at) as state_since, lc.outcome as last_call, coalesce(p.due_minor, 0) as due_minor, p.collected,
            (select count(*)::int from exceptions e where e.organization_id = o.organization_id and e.order_id = o.id and e.status = 'open') as open_problems, o.channel, o.currency, o.customer_id, o.subtotal_minor, o.discount_minor, o.shipping_fee_minor, o.total_minor,
            cu.full_name, cu.phone, a.line1, a.line2, a.city, a.governorate_code, a.raw_governorate, org.name as store,
            l.pieces, l.products, l.skus, l.items, p.cod, p.any_payment, p.cod_minor, t.tags, s.status as shipment_status, s.carrier, s.tracking_number, s.found as has_parcel,
            exists (select 1 from exceptions e where e.organization_id = o.organization_id and e.order_id = o.id and e.status = 'open' and e.reason_code = 'DUPLICATE_SUSPECTED') as duplicate,
            q.assigned, q.attempts, k.orders, k.delivered, k.refused, k.cancelled, k.spent,
            exists (select 1 from upsell_answers ua where ua.order_id = o.id and ua.result = 'accepted') as offer_accepted
       from orders o
       join customers cu on cu.id = o.customer_id
       join organizations org on org.id = o.organization_id
       left join addresses a on a.id = o.address_id
       left join lateral (select coalesce(sum(ol.quantity), 0)::int as pieces, count(distinct v.product_id)::int as products, coalesce(array_agg(distinct ol.sku), '{}') as skus,
                                 string_agg(distinct ol.quantity || ' × ' || coalesce(nullif(pr.name_ar, ''), pr.name_en), '، ') as items
                            from order_lines ol left join variants v on v.id = ol.variant_id left join products pr on pr.id = v.product_id where ol.order_id = o.id) l on true
       left join lateral (select bool_or(method = 'cod') as cod, count(*) > 0 as any_payment, max(amount_minor) filter (where method = 'cod') as cod_minor,
                                 sum(greatest(amount_minor - collected_minor, 0)) filter (where method = 'cod' and status in ('pending', 'pending_collection', 'partially_collected')) as due_minor,
                                 bool_or(method = 'cod' and status = 'collected') as collected from payments where order_id = o.id) p on true
       left join lateral (select coalesce(array_agg(tg.name), '{}') as tags from order_tags ot join tags tg on tg.id = ot.tag_id where ot.order_id = o.id) t on true
       left join lateral (select status, carrier, tracking_number, true as found from shipments where order_id = o.id and status <> 'cancelled' order by created_at desc, id desc limit 1) s on true
       left join lateral (select assigned_to is not null as assigned, attempts from cod_tasks where order_id = o.id order by created_at desc limit 1) q on true
       left join lateral (select created_at as since from order_events where order_id = o.id and to_status = o.status order by created_at desc limit 1) h on true
       left join lateral (select x.outcome from cod_attempts x join cod_tasks ct on ct.id = x.task_id where ct.order_id = o.id and x.channel = 'call' order by x.created_at desc limit 1) lc on true
       left join lateral (
         select count(*)::int as orders, count(*) filter (where done = 'delivered')::int as delivered, count(*) filter (where done = 'refused')::int as refused,
                count(*) filter (where x.status = 'cancelled')::int as cancelled, coalesce(sum(x.total_minor) filter (where done = 'delivered'), 0)::bigint as spent
           from (select z.status, z.total_minor,
                        case when z.status = 'delivered' then 'delivered' when z.status = 'returned_to_sender' then 'refused'
                             when z.status = 'closed' then (select case e.to_status when 'delivered' then 'delivered' else 'refused' end from order_events e
                                    where e.order_id = z.id and e.to_status in ('delivered', 'returned_to_sender') order by e.created_at desc limit 1) end as done
                   from orders z where z.organization_id = o.organization_id and z.customer_id = o.customer_id) x) k on true
      where o.organization_id = $1 and o.id = any($2::uuid[])`, [tenantId, orderIds]);
  return new Map(rows.map((r) => {
    const finished = r.delivered + r.refused;
    const governorate = GOVERNORATES.find((g) => g.code === r.governorate_code);
    const money = (minor: number) => Number(minor) / 100;
    const facts: FlowFacts = {
      status: r.status, order_number: r.order_number, channel: r.channel,
      // Either name, or the code: whichever the owner writes.
      governorate: governorate ? [governorate.nameAr, governorate.nameEn, governorate.code] : r.raw_governorate ? [r.raw_governorate] : [],
      city: r.city ?? "", payment: r.any_payment ? (r.cod ? "cod" : "prepaid") : null,
      total: money(r.total_minor), subtotal: money(r.subtotal_minor), discount: money(r.discount_minor), shipping_fee: money(r.shipping_fee_minor),
      pieces: r.pieces, products: r.products, skus: r.skus, tags: r.tags,
      address_complete: r.line1 !== null && addressProblems({ governorateCode: r.governorate_code, city: r.city, line1: r.line1, line2: r.line2 }).length === 0,
      possible_duplicate: r.duplicate, assigned: r.assigned ?? false, call_attempts: r.attempts ?? 0,
      has_parcel: r.has_parcel === true, courier: r.carrier ?? "", shipment_status: r.shipment_status, offer_accepted: r.offer_accepted,
      order_age_hours: hoursSince(r.created_at, at), state_age_hours: hoursSince(r.state_since, at), hour: clock.hour, weekday: clock.weekday,
      last_call: r.last_call, amount_due: money(r.due_minor), collected: r.any_payment ? r.collected === true : null, open_problems: r.open_problems,
      customer_orders: r.orders, customer_delivered: r.delivered, customer_refused: r.refused, customer_cancelled: r.cancelled,
      customer_delivered_percent: percent(r.delivered, finished), customer_refused_percent: percent(r.refused, finished),
      customer_cancelled_percent: percent(r.cancelled, r.orders), customer_spent: money(r.spent),
    };
    const now: OrderNow = {
      orderId: r.id, orderNumber: r.order_number, status: r.status, phone: r.phone ?? "", customerId: r.customer_id, facts,
      words: (lang, when) => {
        const day = (n: number) => new Intl.DateTimeFormat(lang === "ar" ? "ar-EG" : "en-GB", { timeZone: "Africa/Cairo", weekday: "long", day: "numeric", month: "long" })
          .format(new Date(when.getTime() + n * 86_400_000));
        const name = (r.full_name ?? "").trim();
        return {
          name, first_name: name.split(/\s+/)[0] ?? "", order: r.order_number,
          // What is left to pay: nothing on a paid order, the rest after a deposit.
          amount: messageAmount(Number(r.cod_minor ?? (r.any_payment ? 0 : r.total_minor)), r.currency, lang),
          tracking: r.tracking_number ?? "", courier: r.carrier ?? "", status: STATUS_WORDS[r.status]?.[lang === "ar" ? 0 : 1] ?? r.status,
          city: r.city ?? "", address: [r.line1, r.line2, r.city].filter(Boolean).join("، "), items: r.items ?? "", store: r.store, today: day(0), tomorrow: day(1),
        };
      },
    };
    return [r.id as string, now];
  }));
}
