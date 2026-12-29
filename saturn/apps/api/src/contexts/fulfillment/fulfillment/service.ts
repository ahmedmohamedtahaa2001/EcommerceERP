import type { Pool, PoolClient } from "pg";

import { withOrg } from "../../../infrastructure/supabase/with-org";

/**
 * Fulfillment analytics (Nexus comparison, built to beat theirs):
 *  - stage timings from real events (confirm, pick start/end from pick
 *    events, label, pack from scan-validated pack records, ship, deliver),
 *    with P50/P90 and reopened orders;
 *  - a configurable SLA per stage (and per sales channel), with every
 *    breached order and the reason, exportable as CSV;
 *  - the bottlenecks board: stuck work by stage, oldest, average delay and
 *    the next action;
 *  - the live operations table (step age, total age, items, risk);
 *  - the order transitions audit with dwell time;
 *  - picker / packer productivity with a published formula.
 */

export const SLA_STAGES = [
  "confirm",
  "start_pick",
  "picking",
  "label",
  "pack",
  "handover",
  "deliver",
] as const;
export type SlaStage = (typeof SLA_STAGES)[number];

export interface SlaConfig {
  /** Hours allowed in each stage before an order is "breached". */
  hours: Record<SlaStage, number>;
  /** Per-channel overrides, e.g. { shopify: { confirm: 2 } }. */
  channels: Record<string, Partial<Record<SlaStage, number>>>;
}

export const DEFAULT_SLA: SlaConfig = {
  hours: { confirm: 4, start_pick: 6, picking: 2, label: 2, pack: 4, handover: 12, deliver: 96 },
  channels: {},
};
export const SLA_KEY = "fulfillment.sla";

/** What each stage means: the status it waits in and the next action. */
export const STAGE_INFO: Record<SlaStage, { waitingFor: { ar: string; en: string }; action: { ar: string; en: string } }> = {
  confirm: {
    waitingFor: { en: "Waiting for the customer's confirmation", ar: "مستني تأكيد العميل" },
    action: { en: "Send or resend the confirmation, or call", ar: "ابعت التأكيد تاني أو كلم العميل" },
  },
  start_pick: {
    waitingFor: { en: "Confirmed, picking not started", ar: "اتأكد ولسه ما بدأش التجميع" },
    action: { en: "Put the oldest orders in a pick batch", ar: "حط الأقدم في دفعة تجميع" },
  },
  picking: {
    waitingFor: { en: "Picking started but not finished", ar: "التجميع بدأ ولسه ما خلصش" },
    action: { en: "Help or reassign the stuck pick", ar: "ساعد أو غيّر اللي بيجمّع" },
  },
  label: {
    waitingFor: { en: "Picked, no shipping label", ar: "اتجمّع ومفيش بوليصة" },
    action: { en: "Create the courier delivery and print labels", ar: "اعمل الشحنة واطبع البوالص" },
  },
  pack: {
    waitingFor: { en: "Label printed, not packed", ar: "البوليصة اتطبعت ولسه ما اتغلّفش" },
    action: { en: "Move into packing to cut dock dwell time", ar: "دخّله التغليف" },
  },
  handover: {
    waitingFor: { en: "Packed, not handed to the courier", ar: "اتغلّف ولسه ما اتسلمش للمندوب" },
    action: { en: "Hand off to the courier or book a pickup", ar: "سلّمه للمندوب أو اطلب بيك أب" },
  },
  deliver: {
    waitingFor: { en: "Shipped, not delivered", ar: "اتشحن ولسه ما وصلش" },
    action: { en: "Follow up with the courier", ar: "تابع مع شركة الشحن" },
  },
};

export interface OrderClock {
  orderId: string;
  orderNumber: string;
  status: string;
  channel: string;
  stage: SlaStage | null;
  /** When the order entered its current stage. */
  stageSince: Date;
  stepAgeHours: number;
  totalAgeHours: number;
  items: number;
  risk: string | null;
  limitHours: number | null;
  breached: boolean;
}

/**
 * Per-order timestamps for every stage, computed once and reused. Pick start
 * and end come from pick events / lines; packing from pack records.
 */
const CLOCKS_SQL = `
  with base as (
    select o.id, o.order_number, o.status, coalesce(o.channel, 'manual') as channel, o.created_at,
           (select max(e.created_at) from order_events e where e.order_id = o.id and e.to_status = o.status) as status_at,
           (select min(e.created_at) from order_events e where e.order_id = o.id and e.to_status = 'confirmed') as confirmed_at,
           (select min(pe.picked_at) from pick_events pe join pick_lines pl on pl.id = pe.line_id where pl.order_id = o.id) as pick_start_at,
           (select case when bool_and(pl.picked_quantity >= pl.quantity) then max(pl.picked_at) end
              from pick_lines pl where pl.order_id = o.id) as picked_at,
           (select min(e.created_at) from order_events e where e.order_id = o.id and e.to_status = 'label_created') as label_at,
           (select max(pr.packed_at) from pack_records pr where pr.order_id = o.id) as packed_at,
           (select min(e.created_at) from order_events e where e.order_id = o.id and e.to_status = 'shipped') as shipped_at,
           (select min(e.created_at) from order_events e where e.order_id = o.id and e.to_status = 'delivered') as delivered_at,
           coalesce((select sum(ol.quantity) from order_lines ol where ol.order_id = o.id), 0) as items,
           (select rs.tier from risk_scores rs where rs.order_id = o.id order by rs.created_at desc limit 1) as risk
      from orders o
     where o.organization_id = $1
  )
  select *,
    case
      when status in ('pending','validated') then 'confirm'
      when status in ('confirmed','allocated') and pick_start_at is null then 'start_pick'
      when status in ('confirmed','allocated') and picked_at is null then 'picking'
      when status in ('confirmed','allocated') then 'label'
      when status = 'label_created' and packed_at is null then 'pack'
      when status = 'label_created' then 'handover'
      when status in ('shipped','out_for_delivery') then 'deliver'
    end as stage,
    case
      when status in ('pending','validated') then coalesce(status_at, created_at)
      when status in ('confirmed','allocated') and pick_start_at is null then coalesce(confirmed_at, status_at, created_at)
      when status in ('confirmed','allocated') and picked_at is null then pick_start_at
      when status in ('confirmed','allocated') then picked_at
      when status = 'label_created' and packed_at is null then coalesce(label_at, status_at)
      when status = 'label_created' then packed_at
      when status in ('shipped','out_for_delivery') then coalesce(shipped_at, status_at)
    end as stage_since
  from base`;

const num = (v: unknown) => Number(v ?? 0);
const hoursBetween = (a: Date, b: Date) => Math.max(0, Math.round(((b.getTime() - a.getTime()) / 3_600_000) * 10) / 10);

export function resolveSla(stored: Partial<SlaConfig> | null | undefined): SlaConfig {
  const hours = { ...DEFAULT_SLA.hours };
  for (const s of SLA_STAGES) {
    const v = stored?.hours?.[s];
    if (typeof v === "number" && v > 0 && v <= 24 * 60) hours[s] = v;
  }
  const channels: SlaConfig["channels"] = {};
  for (const [ch, o] of Object.entries(stored?.channels ?? {})) {
    if (!/^[a-z0-9_]{1,40}$/.test(ch) || !o || typeof o !== "object") continue;
    const clean: Partial<Record<SlaStage, number>> = {};
    for (const s of SLA_STAGES) {
      const v = (o as Record<string, unknown>)[s];
      if (typeof v === "number" && v > 0 && v <= 24 * 60) clean[s] = v;
    }
    channels[ch] = clean;
  }
  return { hours, channels };
}

export class FulfillmentService {
  constructor(
    private readonly pool: Pool,
    private readonly settings: {
      get<T>(tenantId: string, key: string, fallback: T): Promise<T>;
      set<T>(tenantId: string, key: string, value: T): Promise<T>;
    },
  ) {}

  async getSla(tenantId: string): Promise<SlaConfig> {
    return resolveSla(await this.settings.get<Partial<SlaConfig>>(tenantId, SLA_KEY, {}));
  }

  async saveSla(tenantId: string, input: unknown): Promise<SlaConfig> {
    const sla = resolveSla(input as Partial<SlaConfig>);
    await this.settings.set(tenantId, SLA_KEY, sla);
    return sla;
  }

  /**
   * The orders board (Nexus comparison): lanes by where the order is, with
   * problems pulled out into their own lanes so they're never hidden in
   * "New". Each lane has its total and the oldest 50 cards.
   */
  async board(tenantId: string, filter: { channel?: string | undefined } = {}) {
    return withOrg(this.pool, tenantId, async (c) => {
      const { rows } = await c.query(
        `with o as (
           select o.id, o.order_number, o.status, coalesce(o.channel, 'manual') as channel, o.total_minor, o.created_at,
                  cu.full_name, cu.phone,
                  (select x.reason_code from exceptions x where x.order_id = o.id and x.status = 'open'
                    order by x.created_at limit 1) as problem
             from orders o left join customers cu on cu.id = o.customer_id
            where o.organization_id = $1 and ($2::text is null or o.channel = $2)
              and (o.status not in ('delivered','closed','cancelled','returned_to_sender')
                   or o.updated_at > now() - interval '3 days')
         ), laned as (
           select *, case
             -- A problem only holds an order back before it leaves the warehouse;
             -- a stale one on a shipped order mustn't hide where the parcel is.
             when status in ('pending','validated','on_hold','confirmed','allocated')
                  and problem in ('PRODUCT_NOT_FOUND','PRODUCT_NOT_ACTIVE','INSUFFICIENT_STOCK') then 'item_problem'
             when status in ('pending','validated','on_hold','confirmed','allocated')
                  and problem in ('ADDRESS_INCOMPLETE','INVALID_PHONE') then 'address_problem'
             when status = 'on_hold'
                  or (problem is not null and status in ('pending','validated','confirmed','allocated')) then 'other_problem'
             when status in ('pending','validated') then 'new'
             when status in ('confirmed','allocated','label_created') then 'preparing'
             when status in ('shipped','out_for_delivery') then 'shipping'
             when status in ('delivered','closed') then 'completed'
             else 'closed_other' end as lane,
             row_number() over (partition by 1 order by created_at) as rn
           from o
         )
         select lane, count(*) over (partition by lane) as lane_count, id, order_number, status, channel,
                total_minor, created_at, full_name, phone, problem
           from (select *, row_number() over (partition by lane order by created_at) as lrn from laned) z
          where lrn <= 50
          order by lane, created_at`,
        [tenantId, filter.channel || null],
      );
      const lanes = ["new", "item_problem", "address_problem", "other_problem", "preparing", "shipping", "completed", "closed_other"];
      return {
        lanes: lanes.map((lane) => {
          const cards = rows.filter((r) => r.lane === lane);
          return {
            lane,
            total: cards[0] ? num(cards[0].lane_count) : 0,
            cards: cards.map((r) => ({
              orderId: r.id,
              orderNumber: r.order_number,
              status: r.status,
              channel: r.channel,
              totalMinor: num(r.total_minor),
              createdAt: r.created_at,
              customerName: r.full_name,
              phone: r.phone,
              problem: r.problem,
            })),
          };
        }),
      };
    });
  }

  /** Every open order with its current stage, ages, risk and SLA verdict. */
  async live(tenantId: string, now: Date = new Date()): Promise<OrderClock[]> {
    const sla = await this.getSla(tenantId);
    return withOrg(this.pool, tenantId, async (c) => {
      const { rows } = await c.query(
        `select * from (${CLOCKS_SQL}) x where stage is not null order by stage_since asc limit 2000`,
        [tenantId],
      );
      return rows.map((r) => {
        const stage = r.stage as SlaStage;
        const since = new Date(r.stage_since ?? r.created_at);
        const limit = sla.channels[r.channel]?.[stage] ?? sla.hours[stage];
        const step = hoursBetween(since, now);
        return {
          orderId: r.id,
          orderNumber: r.order_number,
          status: r.status,
          channel: r.channel,
          stage,
          stageSince: since,
          stepAgeHours: step,
          totalAgeHours: hoursBetween(new Date(r.created_at), now),
          items: num(r.items),
          risk: r.risk ?? null,
          limitHours: limit,
          breached: step > limit,
        };
      });
    });
  }

  /** The bottlenecks board: one card per stage with count, oldest, average delay and next action. */
  async bottlenecks(tenantId: string, now: Date = new Date()) {
    const orders = await this.live(tenantId, now);
    const issues = await withOrg(this.pool, tenantId, async (c) =>
      (
        await c.query<{ n: string; oldest: Date | null; avg_h: string | null }>(
          `select count(*) as n, min(created_at) as oldest,
                  avg(extract(epoch from now() - created_at) / 3600) as avg_h
             from exceptions where organization_id = $1 and status = 'open'`,
          [tenantId],
        )
      ).rows[0]!,
    );
    const cards = SLA_STAGES.map((stage) => {
      const inStage = orders.filter((o) => o.stage === stage);
      const breached = inStage.filter((o) => o.breached);
      const oldest = inStage[0] ?? null;
      return {
        stage,
        count: inStage.length,
        breached: breached.length,
        oldestOrderNumber: oldest?.orderNumber ?? null,
        oldestHours: oldest?.stepAgeHours ?? null,
        avgHours: inStage.length
          ? Math.round((inStage.reduce((s, o) => s + o.stepAgeHours, 0) / inStage.length) * 10) / 10
          : null,
        waitingFor: STAGE_INFO[stage].waitingFor,
        action: STAGE_INFO[stage].action,
      };
    });
    return {
      cards,
      issues: {
        count: num(issues.n),
        oldestHours: issues.oldest ? hoursBetween(new Date(issues.oldest), now) : null,
        avgHours: issues.avg_h === null ? null : Math.round(Number(issues.avg_h) * 10) / 10,
      },
    };
  }

  /** Orders over their SLA right now, with the reason (the stage and by how much). */
  async breaches(tenantId: string, now: Date = new Date()) {
    return (await this.live(tenantId, now))
      .filter((o) => o.breached)
      .map((o) => ({
        ...o,
        overByHours: Math.round((o.stepAgeHours - (o.limitHours ?? 0)) * 10) / 10,
        reason: STAGE_INFO[o.stage!].waitingFor,
      }))
      .sort((a, b) => b.overByHours - a.overByHours);
  }

  /** Stage timings (hours) for orders created in the range: avg, P50, P90; plus reopened orders. */
  async stageTimings(tenantId: string, range: { from: string; to: string }) {
    return withOrg(this.pool, tenantId, async (c) => {
      const pairs: [string, string, string][] = [
        ["placed_to_confirmed", "created_at", "confirmed_at"],
        ["confirmed_to_pick_start", "confirmed_at", "pick_start_at"],
        ["picking", "pick_start_at", "picked_at"],
        ["picked_to_label", "picked_at", "label_at"],
        ["label_to_packed", "label_at", "packed_at"],
        ["packed_to_shipped", "packed_at", "shipped_at"],
        ["shipped_to_delivered", "shipped_at", "delivered_at"],
        ["placed_to_delivered", "created_at", "delivered_at"],
      ];
      const select = pairs
        .map(
          ([key, a, b]) => `
          count(*) filter (where ${b} >= ${a}) as ${key}_n,
          avg(extract(epoch from ${b} - ${a}) / 3600) filter (where ${b} >= ${a}) as ${key}_avg,
          percentile_cont(0.5) within group (order by extract(epoch from ${b} - ${a}) / 3600) filter (where ${b} >= ${a}) as ${key}_p50,
          percentile_cont(0.9) within group (order by extract(epoch from ${b} - ${a}) / 3600) filter (where ${b} >= ${a}) as ${key}_p90`,
        )
        .join(",");
      const { rows: [r] } = await c.query(
        `select ${select} from (${CLOCKS_SQL}) x
          where created_at >= $2::date and created_at < ($3::date + 1)`,
        [tenantId, range.from, range.to],
      );
      const round = (v: unknown) => (v === null || v === undefined ? null : Math.round(Number(v) * 10) / 10);
      const stages = pairs.map(([key]) => ({
        key,
        orders: num(r[`${key}_n`]),
        avgHours: round(r[`${key}_avg`]),
        p50Hours: round(r[`${key}_p50`]),
        p90Hours: round(r[`${key}_p90`]),
      }));
      const { rows: [reopened] } = await c.query<{ n: string }>(
        `select count(*) as n from (
           select e.order_id from order_events e join orders o on o.id = e.order_id
            where o.organization_id = $1 and o.created_at >= $2::date and o.created_at < ($3::date + 1)
              and e.to_status is not null
            group by e.order_id, e.to_status having count(*) > 1
         ) t`,
        [tenantId, range.from, range.to],
      );
      return { from: range.from, to: range.to, stages, reopenedOrders: num(reopened!.n) };
    });
  }

  /** Every status change with who, their role, and how long the order sat in the previous status. */
  async transitions(tenantId: string, range: { from: string; to: string }, limit = 2000) {
    return withOrg(this.pool, tenantId, async (c) => {
      const { rows } = await c.query(
        `select e.id, o.order_number, e.from_status, e.to_status, e.actor_type, e.created_at, e.note,
                coalesce(u.full_name, u.email) as actor_name, m.role as actor_role,
                extract(epoch from e.created_at - lag(e.created_at) over (partition by e.order_id order by e.created_at, e.id)) as dwell_seconds
           from order_events e
           join orders o on o.id = e.order_id
           left join users u on u.id = e.actor_id
           left join memberships m on m.user_id = e.actor_id and m.organization_id = e.organization_id
          where e.organization_id = $1 and e.to_status is not null
            and e.created_at >= $2::date and e.created_at < ($3::date + 1)
          order by e.created_at desc limit $4`,
        [tenantId, range.from, range.to, limit],
      );
      return rows.map((r) => ({
        id: r.id,
        orderNumber: r.order_number,
        from: r.from_status,
        to: r.to_status,
        by: r.actor_name ?? (r.actor_type === "system" ? "system" : r.actor_type),
        role: r.actor_role,
        source: r.actor_type,
        at: r.created_at,
        dwellSeconds: r.dwell_seconds === null ? null : Math.round(Number(r.dwell_seconds)),
        note: r.note,
      }));
    });
  }

  /**
   * Picker and packer productivity from real scan data. The score formula is
   * returned with the numbers so the screen can show it:
   *   picker score = orders×10 + units×0.5 − pack errors×3 − missing units×2
   * Packing time is real (last pick → scan-validated pack), not a proxy.
   */
  async team(tenantId: string, range: { from: string; to: string }) {
    return withOrg(this.pool, tenantId, (c) => this.teamRows(c, tenantId, range));
  }

  private async teamRows(c: PoolClient, tenantId: string, range: { from: string; to: string }) {
    const { rows: pickers } = await c.query(
      `select pe.worker_id, coalesce(u.full_name, u.email, '—') as name,
              count(distinct pl.order_id) as orders, coalesce(sum(pe.quantity), 0) as units, count(*) as scans,
              coalesce((select count(*) from pack_errors er
                         where er.organization_id = $1 and er.worker_id = pe.worker_id
                           and er.occurred_at >= $2::date and er.occurred_at < ($3::date + 1)), 0) as errors,
              coalesce((select sum(greatest(pl2.quantity - pl2.picked_quantity, 0)) from pick_lines pl2
                         where pl2.organization_id = $1 and pl2.picked_by = pe.worker_id
                           and pl2.picked_at >= $2::date and pl2.picked_at < ($3::date + 1)), 0) as missing
         from pick_events pe
         join pick_lines pl on pl.id = pe.line_id
         left join users u on u.id = pe.worker_id
        where pe.organization_id = $1 and pe.picked_at >= $2::date and pe.picked_at < ($3::date + 1)
        group by pe.worker_id, u.full_name, u.email
        order by orders desc`,
      [tenantId, range.from, range.to],
    );
    const { rows: packers } = await c.query(
      `select pr.packed_by, coalesce(u.full_name, u.email, '—') as name, count(*) as packed,
              percentile_cont(0.5) within group (order by extract(epoch from pr.packed_at - lp.last_pick) / 60)
                filter (where lp.last_pick is not null and pr.packed_at >= lp.last_pick) as median_minutes
         from pack_records pr
         left join users u on u.id = pr.packed_by
         left join lateral (select max(pl.picked_at) as last_pick from pick_lines pl where pl.order_id = pr.order_id) lp on true
        where pr.organization_id = $1 and pr.packed_at >= $2::date and pr.packed_at < ($3::date + 1)
        group by pr.packed_by, u.full_name, u.email
        order by packed desc`,
      [tenantId, range.from, range.to],
    );
    return {
      formula: {
        en: "score = orders × 10 + units × 0.5 − pack errors × 3 − missing units × 2",
        ar: "النقاط = الطلبات × ١٠ + القطع × ٠٫٥ − أخطاء التغليف × ٣ − القطع الناقصة × ٢",
      },
      pickers: pickers.map((p) => {
        const score = num(p.orders) * 10 + num(p.units) * 0.5 - num(p.errors) * 3 - num(p.missing) * 2;
        return {
          workerId: p.worker_id,
          name: p.name,
          orders: num(p.orders),
          units: num(p.units),
          scans: num(p.scans),
          packErrors: num(p.errors),
          missingUnits: num(p.missing),
          score: Math.round(score * 10) / 10,
        };
      }),
      packers: packers.map((p) => ({
        workerId: p.packed_by,
        name: p.name,
        packed: num(p.packed),
        medianPackMinutes: p.median_minutes === null ? null : Math.round(Number(p.median_minutes)),
      })),
    };
  }
}

/** CSV with a BOM (Excel opens Arabic correctly) and formula-safe cells. */
export function toCsv(header: string[], rows: (string | number | null)[][]): string {
  const cell = (v: string | number | null) => {
    if (v === null) return "";
    let s = String(v);
    if (/^[=+\-@]/.test(s) && !/^-?\d/.test(s)) s = `'${s}`;
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return String.fromCharCode(0xfeff) + [header, ...rows].map((r) => r.map(cell).join(",")).join("\n");
}
