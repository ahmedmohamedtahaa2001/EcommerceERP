import { currentPhoneAccess } from "../../../infrastructure/supabase/request-context";
import { OrderValidationError } from "./errors";
import { ORDER_COURIER_FILTERS, ORDER_FINANCIAL_STATUSES, type OrderWindowFilter } from "./types";

/** The filters of the orders list, in one place: the list, its totals and the download all use them. */

/** Arabic and Persian digits as 0 to 9: a phone or number typed on an Arabic keyboard finds the same orders. */
export const latinDigits = (text: string): string => text.replace(/[\u0660-\u0669\u06f0-\u06f9]/g, (d) => String(d.charCodeAt(0) & 0xf));

/** Query-string form of the orders window filter. */
export interface WindowQuery {
  since?: string;
  /** Comma-separated statuses. */
  statuses?: string;
  channel?: string;
  q?: string;
  until?: string;
  governorate?: string;
  payment?: string;
  /** Order total range in minor units. */
  minTotal?: string;
  maxTotal?: string;
  /** SKU or product name. */
  product?: string;
  /** Comma-separated Shopify payment statuses. */
  financial?: string;
  courier?: string;
  /** "yes" | "no" */
  notes?: string;
  tag?: string;
}

function minorFromQuery(value: string | undefined, name: string): number | undefined {
  if (value === undefined || value === "") return undefined;
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 0) {
    throw new OrderValidationError(`${name} must be a whole number of minor units, 0 or more.`);
  }
  return n;
}

function financialFromQuery(value: string | undefined): { financialStatuses?: string[] } {
  const list = value?.split(",").map((s) => s.trim()).filter(Boolean) ?? [];
  if (list.length === 0) return {};
  const bad = list.filter((s) => !(ORDER_FINANCIAL_STATUSES as readonly string[]).includes(s));
  if (bad.length > 0) {
    throw new OrderValidationError(`financial must be among: ${ORDER_FINANCIAL_STATUSES.join(", ")}.`);
  }
  return { financialStatuses: list };
}

function paymentFromQuery(value: string): "cod" | "prepaid" {
  if (value !== "cod" && value !== "prepaid") {
    throw new OrderValidationError("payment must be one of: cod, prepaid.");
  }
  return value;
}

function courierFromQuery(value: string): "bosta" | "other" | "none" {
  if (!(ORDER_COURIER_FILTERS as readonly string[]).includes(value)) {
    throw new OrderValidationError(`courier must be one of: ${ORDER_COURIER_FILTERS.join(", ")}.`);
  }
  return value as "bosta" | "other" | "none";
}

function tagsFromQuery(value: string | undefined): { tagIds?: string[] } {
  const list = value?.split(",").map((s) => s.trim()).filter(Boolean) ?? [];
  if (list.length === 0) return {};
  if (list.length > 20 || !list.every((id) => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id))) {
    throw new OrderValidationError("tag must be a tag id, or up to 20 separated by commas.");
  }
  return { tagIds: list };
}

export function windowFromQuery(query: WindowQuery): OrderWindowFilter {
  const statuses = query.statuses?.split(",").map((s) => s.trim()).filter(Boolean);
  const minTotalMinor = minorFromQuery(query.minTotal, "minTotal");
  const maxTotalMinor = minorFromQuery(query.maxTotal, "maxTotal");
  return {
    ...(query.since ? { since: query.since } : {}),
    ...(statuses && statuses.length > 0 ? { statuses } : {}),
    ...(query.channel ? { channel: query.channel } : {}),
    ...(query.q ? { search: latinDigits(query.q) } : {}),
    ...(query.until ? { until: query.until } : {}),
    ...(query.governorate ? { governorate: query.governorate } : {}),
    ...(query.payment ? { paymentMethod: paymentFromQuery(query.payment) } : {}),
    ...(minTotalMinor !== undefined ? { minTotalMinor } : {}),
    ...(maxTotalMinor !== undefined ? { maxTotalMinor } : {}),
    ...(query.product ? { product: query.product } : {}),
    ...financialFromQuery(query.financial),
    ...(query.courier ? { courier: courierFromQuery(query.courier) } : {}),
    ...tagsFromQuery(query.tag),
    ...(query.notes === "yes" ? { hasNote: true } : query.notes === "no" ? { hasNote: false } : {}),
  };
}

/** Keeps only the window filter's set fields, validated. */
export function windowOf(filter: OrderWindowFilter): OrderWindowFilter {
  const out: OrderWindowFilter = {};
  if (filter.since !== undefined) {
    if (Number.isNaN(Date.parse(filter.since))) {
      throw new OrderValidationError("since must be an ISO 8601 date-time.");
    }
    out.since = new Date(filter.since).toISOString();
  }
  if (filter.statuses && filter.statuses.length > 0) out.statuses = filter.statuses.slice(0, 20);
  if (filter.channel) out.channel = filter.channel;
  if (filter.search && filter.search.trim()) out.search = filter.search.trim().slice(0, 100);
  if (filter.until !== undefined) {
    if (Number.isNaN(Date.parse(filter.until))) {
      throw new OrderValidationError("until must be an ISO 8601 date-time.");
    }
    out.until = new Date(filter.until).toISOString();
  }
  if (filter.governorate) out.governorate = filter.governorate.slice(0, 20);
  if (filter.paymentMethod) out.paymentMethod = filter.paymentMethod.slice(0, 30);
  for (const key of ["minTotalMinor", "maxTotalMinor"] as const) {
    const value = filter[key];
    if (value === undefined) continue;
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new OrderValidationError(`${key} must be a whole number of minor units, 0 or more.`);
    }
    out[key] = value;
  }
  if (filter.product && filter.product.trim()) out.product = filter.product.trim().slice(0, 100);
  if (filter.financialStatuses && filter.financialStatuses.length > 0) {
    const known = new Set<string>(ORDER_FINANCIAL_STATUSES);
    for (const status of filter.financialStatuses) {
      if (!known.has(status)) {
        throw new OrderValidationError(`financial must be one of: ${ORDER_FINANCIAL_STATUSES.join(", ")}.`);
      }
    }
    out.financialStatuses = [...new Set(filter.financialStatuses)];
  }
  if (filter.courier !== undefined) {
    if (!(ORDER_COURIER_FILTERS as readonly string[]).includes(filter.courier)) {
      throw new OrderValidationError(`courier must be one of: ${ORDER_COURIER_FILTERS.join(", ")}.`);
    }
    out.courier = filter.courier;
  }
  if (filter.hasNote !== undefined) out.hasNote = filter.hasNote;
  if (filter.tagIds && filter.tagIds.length > 0) out.tagIds = filter.tagIds;
  return out;
}

/** Adds the window filter's conditions (orders `o`, customers `c`). */
export function windowConditions(filter: OrderWindowFilter, conditions: string[], params: unknown[]): void {
  if (filter.since) {
    params.push(filter.since);
    conditions.push(`o.created_at >= $${params.length}::timestamptz`);
  }
  if (filter.statuses && filter.statuses.length > 0) {
    params.push(filter.statuses);
    conditions.push(`o.status = any($${params.length}::text[])`);
  }
  if (filter.channel) {
    params.push(filter.channel);
    conditions.push(`o.channel = $${params.length}`);
  }
  if (filter.until) {
    params.push(filter.until);
    conditions.push(`o.created_at < $${params.length}::timestamptz`);
  }
  if (filter.governorate) {
    params.push(filter.governorate);
    conditions.push(
      `exists (select 1 from addresses ga where ga.id = o.address_id and ga.governorate_code = $${params.length})`,
    );
  }
  if (filter.paymentMethod) {
    params.push(filter.paymentMethod);
    conditions.push(
      `exists (select 1 from payments pm where pm.order_id = o.id and pm.method = $${params.length})`,
    );
  }
  if (filter.minTotalMinor !== undefined) {
    params.push(filter.minTotalMinor);
    conditions.push(`o.total_minor >= $${params.length}`);
  }
  if (filter.maxTotalMinor !== undefined) {
    params.push(filter.maxTotalMinor);
    conditions.push(`o.total_minor <= $${params.length}`);
  }
  const product = filter.product?.trim();
  if (product) {
    params.push(`%${product.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    const like = `$${params.length}`;
    conditions.push(
      `exists (select 1 from order_lines ol
                left join variants pv on pv.id = ol.variant_id
                left join products pp on pp.id = pv.product_id
               where ol.organization_id = o.organization_id and ol.order_id = o.id
                 and (ol.sku ilike ${like} or pp.name_en ilike ${like} or pp.name_ar ilike ${like}))`,
    );
  }
  if (filter.financialStatuses && filter.financialStatuses.length > 0) {
    params.push(filter.financialStatuses);
    conditions.push(
      `exists (select 1 from shopify_order_imports fi
                where fi.organization_id = o.organization_id and fi.order_id = o.id
                  and fi.financial_status = any($${params.length}::text[]))`,
    );
  }
  if (filter.courier) {
    const bosta = `(exists (select 1 from shipments cs where cs.organization_id = o.organization_id
                               and cs.order_id = o.id and cs.carrier = 'bosta')
                    or exists (select 1 from shopify_order_imports ci where ci.organization_id = o.organization_id
                                 and ci.order_id = o.id and ci.tracking_company ilike 'bosta%'))`;
    const other = `(exists (select 1 from shipments cs where cs.organization_id = o.organization_id
                               and cs.order_id = o.id and cs.carrier <> 'bosta')
                    or exists (select 1 from shopify_order_imports ci where ci.organization_id = o.organization_id
                                 and ci.order_id = o.id and ci.tracking_company is not null
                                 and ci.tracking_company not ilike 'bosta%'))`;
    conditions.push(
      filter.courier === "bosta" ? bosta : filter.courier === "other" ? other : `not ${bosta} and not ${other}`,
    );
  }
  if (filter.hasNote !== undefined) {
    conditions.push(
      `${filter.hasNote ? "" : "not "}exists (select 1 from order_events ne
                where ne.organization_id = o.organization_id and ne.order_id = o.id
                  and ne.event_type = 'note' and ne.actor_type = 'user')`,
    );
  }
  if (filter.tagIds) {
    params.push(filter.tagIds);
    conditions.push(
      `exists (select 1 from order_tags ot where ot.order_id = o.id and ot.tag_id = any($${params.length}::uuid[]))`,
    );
  }
  const search = filter.search?.trim();
  if (search) {
    params.push(`%${search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    const like = `$${params.length}`;
    const digits = search.replace(/\D/g, "");
    let phone = "false";
    // Whoever may not read a phone may not find it out by searching either.
    if (digits.length >= 3 && currentPhoneAccess() === "full") {
      // Phones are stored as +20…; "0101…" and "101…" both find them.
      params.push(`%${digits.replace(/^0+/, "")}%`);
      phone = `(c.phone like $${params.length} or c.id in (select cp.customer_id from customer_phones cp where cp.organization_id = o.organization_id and cp.phone like $${params.length}))`;
    }
    conditions.push(
      `(o.order_number ilike ${like} or o.previous_order_number ilike ${like} or c.full_name ilike ${like} or ${phone}
        or c.email ilike ${like}
        or exists (select 1 from shopify_order_imports i
                    where i.organization_id = o.organization_id and i.order_id = o.id
                      and (i.shopify_order_name ilike ${like} or i.tracking_number ilike ${like}))
        or exists (select 1 from shipments sh where sh.organization_id = o.organization_id and sh.order_id = o.id and sh.tracking_number ilike ${like}))`,
    );
  }
}

const WINDOW_KEYS: ReadonlySet<string> = new Set([
  "since", "statuses", "channel", "q", "until", "governorate", "payment", "minTotal", "maxTotal",
  "product", "financial", "courier", "notes", "tag",
]);

/**
 * The download's filter as SQL (orders `o`, customers `c`). An unknown filter
 * is refused: ignoring it would put more customers in the file than asked for.
 */
export function orderWindowSql(query: Record<string, unknown>, params: unknown[]): string[] {
  for (const [key, value] of Object.entries(query)) {
    if (!WINDOW_KEYS.has(key) || typeof value !== "string") throw new OrderValidationError(`Unknown filter: ${key}.`);
  }
  const conditions: string[] = [];
  windowConditions(windowOf(windowFromQuery(query as WindowQuery)), conditions, params);
  return conditions;
}
