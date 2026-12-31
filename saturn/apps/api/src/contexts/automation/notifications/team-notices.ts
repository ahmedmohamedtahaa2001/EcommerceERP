import type { Pool, PoolClient } from "pg";

import { failureOf, MAX_TRIES, MessagingError, retryAfterMinutes, type OrgMessenger } from "../../integration/connections/messaging";
import { runAsServer } from "../../../infrastructure/supabase/request-context";
import { withOrg } from "../../../infrastructure/supabase/with-org";

/**
 * SATURN's own warnings and requests for approval, to the team's Telegram.
 * Off until the owner switches it on, and then only for what comes after
 * that moment. Each is written down before it is sent, so it goes out once
 * however many servers there are; one without a clear answer is not repeated.
 * Alerts posted by other programs (n8n among them) are left out: whoever
 * posts them may be telling Telegram already.
 */
export const TEAM_NOTICES_KEY = "team.telegram";
export interface TeamNoticeSettings {
  enabled: boolean;
  alerts: boolean;
  approvals: boolean;
  lang: "ar" | "en";
  since: string | null;
}
export function resolveTeamNotices(stored: unknown): TeamNoticeSettings {
  const s = (stored ?? {}) as Partial<TeamNoticeSettings>;
  return {
    enabled: s.enabled === true && typeof s.since === "string", alerts: s.alerts !== false, approvals: s.approvals !== false,
    lang: s.lang === "en" ? "en" : "ar", since: typeof s.since === "string" ? s.since : null,
  };
}

const ALERT_WORDS: Record<string, { ar: string; en: string }> = {
  STORE_NOT_SYNCED: { ar: "{n} ربط (شوبيفاي أو بوسطة) ما جابش جديد من ساعات.", en: "{n} connections (Shopify or Bosta) brought no news for hours." },
  EDITS_NOT_SENT: { ar: "{n} تعديل اتعمل في ساتورن وما وصلش شوبيفاي.", en: "{n} changes made in SATURN could not be sent to Shopify." },
  OVERSOLD: { ar: "{n} صنف رصيده أقل من صفر.", en: "{n} items have less than zero in stock." },
  LOW_STOCK: { ar: "{n} صنف بيتباع وقرب يخلص.", en: "{n} selling items are about to run out." },
  ORDERS_HELD: { ar: "{n} طلب من المتجر ما دخلش ساتورن.", en: "{n} store orders did not enter SATURN." },
  PROBLEMS_LATE: { ar: "{n} مشكلة في الطلبات عدّى ميعادها.", en: "{n} order problems are past their due time." },
  TICKETS_LATE: { ar: "{n} تذكرة دعم عدّى ميعادها.", en: "{n} support tickets are past their due time." },
  MESSAGES_FAILED: { ar: "{n} رسالة تلقائية فشلت أو مش أكيد وصلت آخر ٢٤ ساعة.", en: "{n} automatic messages failed or may not have arrived in the last 24 hours." },
  FLOWS_FAILING: { ar: "{n} أتمتة فشلت ٣ مرات ورا بعض.", en: "{n} automations failed three times in a row." },
  PARCELS_UNSCANNED: { ar: "{n} شحنة اتسلمت للمندوب من أكتر من {hours} ساعة ولسه ما اتعملهاش مسح.", en: "{n} parcels were handed over more than {hours} hours ago and are not scanned yet." },
};
/** What the team reads. Pure. */
export function noticeText(n: { kind: "alert" | "approval"; alertKind?: string | null; severity?: string | null; message?: string | null; params?: Record<string, unknown> | null; summary?: string | null }, lang: "ar" | "en"): string {
  if (n.kind === "approval") return lang === "ar" ? `🟡 مطلوب موافقة: ${n.summary ?? ""}\nافتح ساتورن ← الموافقات.` : `🟡 Approval needed: ${n.summary ?? ""}\nOpen SATURN → Approvals.`;
  const words = ALERT_WORDS[n.alertKind ?? ""];
  const text = words && n.params ? words[lang].replace(/\{(\w+)\}/g, (_, k: string) => String(n.params![k] ?? "")) : (n.message ?? "");
  return `${n.severity === "critical" ? "🔴" : "🟠"} ${text}`;
}

const NEWS_HOURS = 24;
/** Telegram takes about 20 messages a minute for one group. */
const PER_PASS = 15;

export class TeamNoticeError extends Error {
  constructor(message: string, readonly statusCode: number, readonly code: string) { super(message); this.name = "TeamNoticeError"; }
}

export class TeamNoticeService {
  constructor(
    private readonly deps: {
      pool: Pool;
      messenger: Pick<OrgMessenger, "sendTelegram" | "canAlertTeam">;
      settings: { get<T>(tenantId: string, key: string, fallback: T): Promise<T>; set<T>(tenantId: string, key: string, value: T): Promise<T> };
    },
  ) {}

  private db = <T>(tenantId: string, work: (c: PoolClient) => Promise<T>): Promise<T> => runAsServer(() => withOrg(this.deps.pool, tenantId, work));

  async getSettings(tenantId: string): Promise<TeamNoticeSettings> {
    return resolveTeamNotices(await this.deps.settings.get<unknown>(tenantId, TEAM_NOTICES_KEY, {}));
  }

  async saveSettings(tenantId: string, input: unknown, now = new Date()): Promise<{ before: TeamNoticeSettings; settings: TeamNoticeSettings }> {
    const before = await this.getSettings(tenantId);
    const raw = (typeof input === "object" && input !== null ? input : {}) as Partial<TeamNoticeSettings>;
    const enabled = raw.enabled === undefined ? before.enabled : raw.enabled === true;
    if (enabled && !before.enabled && !(await this.deps.messenger.canAlertTeam(tenantId))) throw new TeamNoticeError("Connect Telegram first.", 409, "telegram-missing");
    const settings = { ...resolveTeamNotices({ ...before, ...raw }), enabled, since: enabled ? (before.enabled ? before.since : now.toISOString()) : before.since };
    await this.deps.settings.set(tenantId, TEAM_NOTICES_KEY, settings);
    return { before, settings };
  }

  async recent(tenantId: string): Promise<{ id: string; kind: string; status: string; error: string | null; at: Date }[]> {
    return this.db(tenantId, async (c) => (await c.query(
      `select id, kind, status, error_code as error, created_at as at from team_outbox where organization_id = $1 order by created_at desc limit 20`, [tenantId])).rows);
  }

  async runAll(onError: (tenantId: string, error: unknown) => void): Promise<{ sent: number }> {
    const orgs = await runAsServer(async () => (await this.deps.pool.query<{ id: string }>(
      "select organization_id as id from tenant_settings where key = $1 and value ->> 'enabled' = 'true'", [TEAM_NOTICES_KEY])).rows);
    let sent = 0;
    for (const { id } of orgs) {
      try { sent += await this.runFor(id); } catch (error) { onError(id, error); }
    }
    return { sent };
  }

  async runFor(tenantId: string): Promise<number> {
    const s = await this.getSettings(tenantId);
    if (!s.enabled) return 0;
    await this.db(tenantId, async (c) => {
      await c.query(
        `insert into team_outbox (organization_id, kind, source_id)
         select $1, 'alert', id from alerts where $3 and organization_id = $1 and source = 'saturn' and severity in ('warning', 'critical')
            and triggered_at >= $2 and triggered_at > now() - interval '${NEWS_HOURS} hours'
         union all
         select $1, 'approval', id from approval_requests where $4 and organization_id = $1 and status = 'pending' and created_at >= $2 and created_at > now() - interval '${NEWS_HOURS} hours'
         on conflict do nothing`, [tenantId, s.since, s.alerts, s.approvals]);
      // Whoever was sending it is gone: perhaps it went out.
      await c.query("update team_outbox set status = 'uncertain', error_code = 'cut_off', updated_at = now() where organization_id = $1 and status = 'sending' and claimed_at < now() - interval '10 minutes'", [tenantId]);
    });
    let sent = 0;
    for (let i = 0; i < PER_PASS; i++) {
      const n = await this.claim(tenantId);
      if (!n) break;
      const end = (status: string, code: string | null = null, detail: string | null = null, wait: number | null = null) => this.db(tenantId, (c) => c.query(
        `update team_outbox set status = $2, error_code = $3, detail = $4, body = $6, updated_at = now(),
                next_attempt_at = case when $5::int is null then next_attempt_at else now() + make_interval(mins => $5::int) end where id = $1 and status = 'sending'`,
        [n.id, status, code, detail, wait, status === "accepted" || status === "uncertain" ? text : null]));
      const text = noticeText(n, s.lang);
      if (n.over) { await end("skipped", "no_longer_open"); continue; }
      if (n.old) { await end("failed", "too_late"); continue; }
      try {
        if (!(await this.deps.messenger.sendTelegram(tenantId, text))) { await end("queued", "not_connected", null, 60); break; }
      } catch (error) {
        const failure = failureOf(error);
        const detail = (error as Error).message.slice(0, 300);
        const code = error instanceof MessagingError ? error.providerCode : null;
        const wait = failure === "account" ? 60 : failure === "temporary" && n.attempts < MAX_TRIES ? retryAfterMinutes(n.attempts) : null;
        if (failure === "uncertain") await end("uncertain", code ?? "no_answer", detail);
        else if (wait === null) await end("failed", code, detail);
        else await end("queued", code, detail, wait);
        // The others would hear the same.
        if (failure !== "refused") break;
        continue;
      }
      await end("accepted");
      sent++;
    }
    return sent;
  }

  private claim(tenantId: string) {
    return this.db(tenantId, async (c) => (await c.query<{
      id: string; kind: "alert" | "approval"; attempts: number; old: boolean; over: boolean; alertKind: string | null; severity: string | null; message: string | null; params: Record<string, unknown> | null; summary: string | null;
    }>(
      `with mine as (
         update team_outbox set status = 'sending', attempts = attempts + 1, claimed_at = now(), updated_at = now()
          where id = (select id from team_outbox where organization_id = $1 and status = 'queued' and next_attempt_at <= now() order by created_at, id limit 1 for update skip locked)
         returning *)
       select m.id, m.kind, m.attempts, m.created_at < now() - interval '${NEWS_HOURS} hours' as old, a.kind as "alertKind", a.severity, a.message, a.params, r.summary,
              case m.kind when 'alert' then a.id is null or a.resolved_at is not null or a.acknowledged_at is not null else r.id is null or r.status <> 'pending' end as over
         from mine m left join alerts a on m.kind = 'alert' and a.id = m.source_id and a.organization_id = m.organization_id
         left join approval_requests r on m.kind = 'approval' and r.id = m.source_id and r.organization_id = m.organization_id`, [tenantId])).rows[0]);
  }
}
