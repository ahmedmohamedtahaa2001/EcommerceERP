import type { Pool } from "pg";

import type { OrgMessenger } from "../../integration/connections/messaging";
import { withOrg } from "../../../infrastructure/supabase/with-org";
import { codOpen, codOutstanding, orderHandedOver } from "../../finance/payments/collection-sql";

/**
 * The morning report (Botopia comparison: "reports delivered where managers
 * are"): yesterday's orders and money, what's stuck right now, and the
 * stalled work with who holds it — sent to Telegram, WhatsApp and/or email
 * at a set hour, in Arabic or English.
 */

export interface DigestSettings {
  enabled: boolean;
  /** Local hour (Africa/Cairo) to send at, 0–23. */
  hour: number;
  lang: "ar" | "en";
  telegram: boolean;
  emails: string[];
  whatsappPhones: string[];
}

export const DEFAULT_DIGEST: DigestSettings = {
  enabled: false,
  hour: 8,
  lang: "ar",
  telegram: true,
  emails: [],
  whatsappPhones: [],
};
export const DIGEST_KEY = "digest.settings";
const LAST_SENT_KEY = "digest.last_sent";
const TZ = "Africa/Cairo";

export interface Digest {
  day: string;
  yesterday: {
    orders: number;
    valueMinor: number;
    confirmed: number;
    shipped: number;
    delivered: number;
    refused: number;
    cancelled: number;
    collectedMinor: number;
  };
  now: {
    toConfirm: number;
    toShip: number;
    onHold: number;
    overdueProblems: number;
    courierOwesMinor: number;
    pendingApprovals: number;
  };
  /** The money lines per currency, main currency first; never added across currencies. */
  money: { currency: string; valueMinor: number; collectedMinor: number; courierOwesMinor: number }[];
  stalled: {
    leads: { holder: string; count: number }[];
    quotesNoReply: number;
    returnsOpen: number;
    unansweredLeads: number;
  };
}

export class DigestError extends Error {
  readonly statusCode = 422;
}

const cairoDay = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(d);
const cairoHour = (d: Date) => Number(new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", hourCycle: "h23" }).format(d));

export function resolveDigestSettings(stored: Partial<DigestSettings>): DigestSettings {
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  return {
    enabled: stored.enabled === true,
    hour: Number.isInteger(stored.hour) && stored.hour! >= 0 && stored.hour! <= 23 ? stored.hour! : DEFAULT_DIGEST.hour,
    lang: stored.lang === "en" ? "en" : "ar",
    telegram: stored.telegram !== false,
    emails: list(stored.emails),
    whatsappPhones: list(stored.whatsappPhones),
  };
}

export class DigestService {
  constructor(
    private readonly deps: {
      pool: Pool;
      messenger: OrgMessenger;
      settings: {
        get<T>(tenantId: string, key: string, fallback: T): Promise<T>;
        set<T>(tenantId: string, key: string, value: T): Promise<T>;
      };
    },
  ) {}

  async getSettings(tenantId: string): Promise<DigestSettings> {
    return resolveDigestSettings(await this.deps.settings.get<Partial<DigestSettings>>(tenantId, DIGEST_KEY, {}));
  }

  async saveSettings(tenantId: string, input: unknown): Promise<DigestSettings> {
    const raw = (input ?? {}) as Partial<DigestSettings>;
    const emails = Array.isArray(raw.emails) ? raw.emails.map(String).map((e) => e.trim()).filter(Boolean) : [];
    const phones = Array.isArray(raw.whatsappPhones) ? raw.whatsappPhones.map(String).map((p) => p.trim()).filter(Boolean) : [];
    if (emails.length > 10 || phones.length > 10) throw new DigestError("At most 10 emails and 10 WhatsApp numbers.");
    for (const e of emails) if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) throw new DigestError(`"${e}" isn't an email address.`);
    for (const p of phones) if (!/^\+?[0-9 ]{8,16}$/.test(p)) throw new DigestError(`"${p}" isn't a phone number.`);
    if (raw.hour !== undefined && !(Number.isInteger(raw.hour) && raw.hour >= 0 && raw.hour <= 23)) {
      throw new DigestError("hour must be 0 to 23.");
    }
    const settings = resolveDigestSettings({ ...raw, emails, whatsappPhones: phones });
    await this.deps.settings.set(tenantId, DIGEST_KEY, settings);
    return settings;
  }

  /** The numbers for the report covering `day` (YYYY-MM-DD, Cairo) and the state right now. */
  async build(tenantId: string, now: Date = new Date()): Promise<Digest> {
    const day = cairoDay(new Date(now.getTime() - 86_400_000));
    return withOrg(this.deps.pool, tenantId, async (c) => {
      // Yesterday in Cairo time, as a UTC range: [$2 00:00, $2+1 00:00) Africa/Cairo.
      const from = `($2::date::timestamp at time zone '${TZ}')`;
      const to = `(($2::date + 1)::timestamp at time zone '${TZ}')`;
      const inDay = (col: string) => `${col} >= ${from} and ${col} < ${to}`;
      const moved = (status: string) =>
        `(select count(*) from order_events where organization_id = $1 and to_status = '${status}' and ${inDay("created_at")})`;
      // Cash is counted on the day its statement was imported, so a part
      // payment and a reversal each land on their own day.
      const { rows: [y] } = await c.query(
        `select
           (select count(*) from orders where organization_id = $1 and ${inDay("created_at")}) as orders,
           (select coalesce(sum(total_minor), 0) from orders where organization_id = $1 and ${inDay("created_at")}) as value,
           ${moved("confirmed")} as confirmed,
           ${moved("shipped")} as shipped,
           ${moved("delivered")} as delivered,
           ${moved("returned_to_sender")} as refused,
           ${moved("cancelled")} as cancelled,
           (select coalesce(sum(amount_minor), 0) from settlement_lines where organization_id = $1 and order_id is not null and ${inDay("created_at")}) as collected`,
        [tenantId, day],
      );
      const { rows: [n] } = await c.query(
        `select
           (select count(*) from orders where organization_id = $1 and status in ('pending','validated')) as to_confirm,
           (select count(*) from orders where organization_id = $1 and status in ('confirmed','allocated')) as to_ship,
           (select count(*) from orders where organization_id = $1 and status = 'on_hold') as on_hold,
           (select count(*) from exceptions where organization_id = $1 and status = 'open' and due_at < now()) as overdue,
           (select coalesce(sum(${codOutstanding("p")}), 0) from orders o join payments p on p.organization_id = o.organization_id and p.order_id = o.id and p.method = 'cod'
             where o.organization_id = $1 and ${orderHandedOver("o")}
               and ${codOpen("p")}) as owes,
           (select count(*) from approval_requests where organization_id = $1 and status = 'pending') as approvals,
           (select count(*) from quotes where organization_id = $1 and status = 'sent' and sent_at < now() - interval '3 days') as quotes,
           (select count(*) from returns where organization_id = $1 and status not in ('closed','dispositioned') and created_at < now() - interval '7 days') as returns,
           (select count(*) from leads where organization_id = $1 and stage = 'assigned' and first_response_at is null) as unanswered`,
        [tenantId],
      );
      const { rows: holders } = await c.query<{ holder: string; count: string }>(
        `select coalesce(u.full_name, u.email, '—') as holder, count(*) as count
           from leads l left join users u on u.id = l.assignee_id
          where l.organization_id = $1 and l.stage not in ('won','lost')
            and (l.next_step_at < now() or l.updated_at < now() - interval '3 days')
          group by 1 order by count(*) desc limit 5`,
        [tenantId],
      );
      const num = (v: unknown) => Number(v ?? 0);
      const { rows: perCurrency } = await c.query<{ currency: string; value: string; collected: string; owes: string }>(
        `with cur as (
           select currency, count(*) as n from orders where organization_id = $1 group by currency
         )
         select cur.currency,
           (select coalesce(sum(total_minor), 0) from orders where organization_id = $1 and currency = cur.currency and ${inDay("created_at")}) as value,
           (select coalesce(sum(amount_minor), 0) from settlement_lines where organization_id = $1 and order_id is not null and currency = cur.currency and ${inDay("created_at")}) as collected,
           (select coalesce(sum(${codOutstanding("p")}), 0) from orders o join payments p on p.organization_id = o.organization_id and p.order_id = o.id and p.method = 'cod'
             where o.organization_id = $1 and o.currency = cur.currency and ${orderHandedOver("o")}
               and ${codOpen("p")}) as owes
         from cur order by cur.n desc`,
        [tenantId, day],
      );
      const money = perCurrency.map((r) => ({
        currency: r.currency, valueMinor: num(r.value), collectedMinor: num(r.collected), courierOwesMinor: num(r.owes),
      }));
      const main = money[0];
      return {
        money,
        day,
        yesterday: {
          orders: num(y.orders), valueMinor: main ? main.valueMinor : num(y.value), confirmed: num(y.confirmed), shipped: num(y.shipped),
          delivered: num(y.delivered), refused: num(y.refused), cancelled: num(y.cancelled), collectedMinor: main ? main.collectedMinor : num(y.collected),
        },
        now: {
          toConfirm: num(n.to_confirm), toShip: num(n.to_ship), onHold: num(n.on_hold), overdueProblems: num(n.overdue),
          courierOwesMinor: main ? main.courierOwesMinor : num(n.owes), pendingApprovals: num(n.approvals),
        },
        stalled: {
          leads: holders.map((h) => ({ holder: h.holder, count: num(h.count) })),
          quotesNoReply: num(n.quotes),
          returnsOpen: num(n.returns),
          unansweredLeads: num(n.unanswered),
        },
      };
    });
  }

  /** Sends now to every configured channel. Returns where it went. */
  async send(tenantId: string, orgName: string, now: Date = new Date()): Promise<{ sent: string[]; skipped: string[] }> {
    const settings = await this.getSettings(tenantId);
    const text = renderDigest(await this.build(tenantId, now), orgName, settings.lang);
    const sent: string[] = [];
    const skipped: string[] = [];
    if (settings.telegram) {
      if (await this.deps.messenger.sendTelegram(tenantId, text)) sent.push("telegram");
      else skipped.push("telegram (not connected)");
    }
    for (const email of settings.emails) {
      const ok = await this.deps.messenger.sendEmail(tenantId, {
        to: email,
        subject: settings.lang === "ar" ? `تقرير الصبح — ${orgName}` : `Morning report — ${orgName}`,
        body: text,
      });
      (ok ? sent : skipped).push(ok ? `email:${email}` : `email:${email} (SMTP not connected)`);
    }
    for (const phone of settings.whatsappPhones) {
      const r = await this.deps.messenger.send(tenantId, { to: phone, body: text, templateConfigKey: "report_template" });
      (r.channel === "simulated" ? skipped : sent).push(
        r.channel === "simulated" ? `whatsapp:${phone} (not connected)` : `${r.channel}:${phone}`,
      );
    }
    return { sent, skipped };
  }

  /**
   * Timer tick: sends today's report to every business whose hour has come
   * and that hasn't had it yet today. Runs as the server.
   */
  async runDue(now: Date = new Date()): Promise<number> {
    const client = await this.deps.pool.connect();
    let orgs: { id: string; name: string }[];
    try {
      orgs = (
        await client.query<{ id: string; name: string }>(
          `select o.id, o.name from organizations o
             join tenant_settings s on s.organization_id = o.id and s.key = $1
            where (s.value ->> 'enabled')::boolean is true`,
          [DIGEST_KEY],
        )
      ).rows;
    } finally {
      client.release();
    }
    let count = 0;
    const today = cairoDay(now);
    for (const org of orgs) {
      const settings = await this.getSettings(org.id);
      if (!settings.enabled || cairoHour(now) < settings.hour) continue;
      const last = await this.deps.settings.get<string | null>(org.id, LAST_SENT_KEY, null);
      if (last === today) continue;
      await this.deps.settings.set(org.id, LAST_SENT_KEY, today);
      await this.send(org.id, org.name, now);
      count++;
    }
    return count;
  }
}

/** Plain text for Telegram, WhatsApp and email. */
export function renderDigest(d: Digest, orgName: string, lang: "ar" | "en"): string {
  const fmt = (m: number, currency: string) =>
    new Intl.NumberFormat(lang === "ar" ? "ar-EG" : "en-EG", { style: "currency", currency, maximumFractionDigits: 0 }).format(m / 100);
  type Line = "valueMinor" | "collectedMinor" | "courierOwesMinor";
  // One amount per currency (joined with " + "), never summed across currencies.
  const lines = d.money?.length ? d.money : [{ currency: "EGP", valueMinor: d.yesterday.valueMinor, collectedMinor: d.yesterday.collectedMinor, courierOwesMinor: d.now.courierOwesMinor }];
  const money = (key: Line) => {
    const shown = lines.filter((l, i) => i === 0 || l[key] !== 0);
    return shown.map((l) => fmt(l[key], l.currency)).join(" + ");
  };
  const n = (v: number) => new Intl.NumberFormat(lang === "ar" ? "ar-EG" : "en-EG").format(v);
  const holders = d.stalled.leads.map((h) => `  • ${h.holder}: ${n(h.count)}`).join("\n");
  if (lang === "ar") {
    return [
      `☀️ تقرير الصبح — ${orgName}`,
      `امبارح (${d.day}):`,
      `• طلبات جديدة: ${n(d.yesterday.orders)} بقيمة ${money("valueMinor")}`,
      `• اتأكد ${n(d.yesterday.confirmed)} · اتشحن ${n(d.yesterday.shipped)} · اتسلم ${n(d.yesterday.delivered)}`,
      `• اترفض عند الباب ${n(d.yesterday.refused)} · اتلغى ${n(d.yesterday.cancelled)}`,
      `• فلوس اتحصّلت: ${money("collectedMinor")}`,
      "",
      "دلوقتي:",
      `• مستني تأكيد العميل: ${n(d.now.toConfirm)} · جاهز للشحن: ${n(d.now.toShip)} · معلّق: ${n(d.now.onHold)}`,
      `• مشكلات متأخرة: ${n(d.now.overdueProblems)} · موافقات مستنية: ${n(d.now.pendingApprovals)}`,
      `• شركة الشحن مديونة لك: ${money("courierOwesMinor")}`,
      "",
      "شغل واقف:",
      `• استفسارات ما اتردش عليها: ${n(d.stalled.unansweredLeads)}`,
      `• عروض أسعار من غير رد +٣ أيام: ${n(d.stalled.quotesNoReply)}`,
      `• مرتجعات مفتوحة +٧ أيام: ${n(d.stalled.returnsOpen)}`,
      ...(holders ? ["• استفسارات واقفة مع:", holders] : []),
    ].join("\n");
  }
  return [
    `☀️ Morning report — ${orgName}`,
    `Yesterday (${d.day}):`,
    `• New orders: ${n(d.yesterday.orders)} worth ${money("valueMinor")}`,
    `• Confirmed ${n(d.yesterday.confirmed)} · shipped ${n(d.yesterday.shipped)} · delivered ${n(d.yesterday.delivered)}`,
    `• Refused at the door ${n(d.yesterday.refused)} · cancelled ${n(d.yesterday.cancelled)}`,
    `• Cash collected: ${money("collectedMinor")}`,
    "",
    "Right now:",
    `• Waiting for the customer: ${n(d.now.toConfirm)} · ready to ship: ${n(d.now.toShip)} · on hold: ${n(d.now.onHold)}`,
    `• Overdue problems: ${n(d.now.overdueProblems)} · approvals waiting: ${n(d.now.pendingApprovals)}`,
    `• The courier owes you: ${money("courierOwesMinor")}`,
    "",
    "Stalled:",
    `• Unanswered inquiries: ${n(d.stalled.unansweredLeads)}`,
    `• Quotes with no reply for 3+ days: ${n(d.stalled.quotesNoReply)}`,
    `• Returns open 7+ days: ${n(d.stalled.returnsOpen)}`,
    ...(holders ? ["• Stalled inquiries held by:", holders] : []),
  ].join("\n");
}
