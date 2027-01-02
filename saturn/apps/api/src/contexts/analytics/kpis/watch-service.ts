import type { Pool, PoolClient } from "pg";

import { withOrg } from "../../../infrastructure/supabase/with-org";
import { runAsServer } from "../../../infrastructure/supabase/request-context";
import type { TenantSettingsService } from "../../platform/settings/service";
import { IS_LOW, RUNNING_OUT } from "../dashboard/service";

/**
 * Limits checked on a timer (G07). A broken limit raises one alert; the alert
 * is not repeated while the problem lasts, and closes by itself when it is
 * gone. A new problem later raises a new one. Checks only count: they change
 * no order, ticket or stock.
 *
 * There is no check on cash still with the courier: until a courier statement
 * can be imported, nothing says what was collected, so every business would
 * look late.
 */
export const ALERT_CHECKS = ["store_not_synced", "edits_not_sent", "oversold", "orders_held", "problems_late", "tickets_late", "messages_failed", "whatsapp_down", "flows_failing", "parcels_unscanned", "low_stock"] as const;
export type AlertCheckKey = (typeof ALERT_CHECKS)[number];
export const ALERT_CHECKS_SETTING = "alert_checks";

export interface CheckLimit {
  on: boolean;
  /** An alert is raised above this number. */
  limit: number;
  /** Only for parcels: how long after the handover the courier may take to scan. */
  hours?: number;
}
export type CheckLimits = Record<AlertCheckKey, CheckLimit>;

/** Parcels start switched off: the owner chooses after how many hours it is late. */
export const DEFAULT_LIMITS: CheckLimits = {
  store_not_synced: { on: true, limit: 0 },
  edits_not_sent: { on: true, limit: 0 },
  oversold: { on: true, limit: 0 },
  orders_held: { on: true, limit: 0 },
  problems_late: { on: true, limit: 0 },
  tickets_late: { on: true, limit: 0 },
  messages_failed: { on: true, limit: 0 },
  whatsapp_down: { on: true, limit: 0 },
  flows_failing: { on: true, limit: 0 },
  parcels_unscanned: { on: false, limit: 0, hours: 24 },
  // A choice, not a fault: many shops sell out on purpose.
  low_stock: { on: false, limit: 0 },
};

/** Minutes between scheduled syncs, as the scheduler reads it (0: switched off, so silence is no fault). */
const minutes = Number(process.env.SYNC_INTERVAL_MINUTES ?? 60);
const SYNC_EVERY = Number.isFinite(minutes) && minutes >= 0 ? minutes : 60;
const SILENT_HOURS = Math.max(3, Math.ceil((2 * SYNC_EVERY) / 60));

const CHECKS: Record<AlertCheckKey, { kind: string; severity: "warning" | "critical"; sql: string; message: (n: number, hours: number) => string }> = {
  store_not_synced: {
    kind: "STORE_NOT_SYNCED",
    severity: "critical",
    // Orders (Shopify) and parcels (Bosta) are read every hour or oftener. A
    // link a person removed on purpose is not a fault; an app removed in
    // Shopify is, until the link is saved again.
    sql: `with fresh as (
            select s ->> 'name' as step from sync_runs r cross join lateral jsonb_array_elements(r.steps) s
             where r.organization_id = $1 and r.finished_at > now() - interval '${SILENT_HOURS} hours' and s ->> 'status' = 'success')
          select ((select count(*) from shopify_connections c
                    where c.organization_id = $1
                      and ((${SYNC_EVERY > 0} and c.active and c.auth_type is not null and coalesce(c.linked_at, c.created_at) < now() - interval '${SILENT_HOURS} hours'
                            and not exists (select 1 from fresh where step = 'orders'))
                        or (not c.active and c.uninstalled_at is not null)))
                + (select count(*) from bosta_connections b
                    where b.organization_id = $1 and b.active and b.created_at < now() - interval '${SILENT_HOURS} hours'
                      and not exists (select 1 from fresh where step = 'deliveries')
                      -- A few parcels that cannot be saved are no silence: the others came in.
                      and not ((b.last_sync_error is null or case when b.last_sync_error ~ '^[0-9]{1,8} of [0-9]{1,8} deliveries could not be saved'
                                then split_part(b.last_sync_error, ' ', 1)::int * 2 < split_part(b.last_sync_error, ' ', 3)::int else false end) and b.last_synced_at > now() - interval '${SILENT_HOURS} hours')))::int as n where $2::int is not null`,
    message: (n) => `${n} connection(s) (Shopify or Bosta) brought no news for over ${SILENT_HOURS} hours.`,
  },
  edits_not_sent: {
    kind: "EDITS_NOT_SENT",
    severity: "critical",
    sql: `select count(*)::int as n from shopify_pending_writes where organization_id = $1 and status = 'failed' and done_at is null and $2::int is not null
             -- Without a link nothing can be sent, and the check above says so.
             and exists (select 1 from shopify_connections c where c.organization_id = $1 and c.active)`,
    message: (n) => `${n} change(s) made in SATURN could not be sent to Shopify.`,
  },
  oversold: {
    kind: "OVERSOLD",
    severity: "critical",
    sql: `select count(*)::int as n from stock_balances where organization_id = $1 and bucket = 'on_hand' and quantity < 0 and $2::int is not null`,
    message: (n) => `${n} item(s) have less than zero in stock.`,
  },
  orders_held: {
    kind: "ORDERS_HELD",
    severity: "critical",
    // The same rule as ShopifyService.listHeld.
    sql: `select count(*)::int as n from shopify_order_imports where organization_id = $1 and status = 'failed'
             and (error_code is not null or updated_at < now() - interval '5 minutes') and $2::int is not null`,
    message: (n) => `${n} store order(s) did not enter SATURN.`,
  },
  problems_late: {
    kind: "PROBLEMS_LATE",
    severity: "warning",
    sql: `select count(*)::int as n from exceptions where organization_id = $1 and status = 'open' and due_at < now() and $2::int is not null
             -- Old ones found by a check are listed for review, without an alarm.
             and not coalesce((metadata ->> 'historical')::boolean, false)`,
    message: (n) => `${n} order problem(s) are past their due time.`,
  },
  tickets_late: {
    kind: "TICKETS_LATE",
    severity: "warning",
    sql: `select count(*)::int as n from tickets where organization_id = $1 and status not in ('resolved', 'closed') and sla_due_at < now() and $2::int is not null`,
    message: (n) => `${n} support ticket(s) are past their due time.`,
  },
  messages_failed: {
    kind: "MESSAGES_FAILED",
    severity: "warning",
    // One alert for all of them, which closes a day after the last one.
    // Automatic messages, flows and cart reminders alike.
    sql: `select ((select count(*) from recipe_runs r
            left join message_deliveries d on d.organization_id = r.organization_id and d.channel = r.channel and d.provider_message_id = r.provider_message_id
           where r.organization_id = $1 and (r.status in ('failed', 'uncertain') or d.status = 'failed')
             and greatest(r.updated_at, d.updated_at) > now() - interval '24 hours')
         + (select count(*) from flow_run_steps s left join message_deliveries d on d.organization_id = s.organization_id and d.channel = s.channel and d.provider_message_id = s.provider_message_id
             where s.organization_id = $1 and s.kind in ('message', 'ask', 'upsell', 'notify_team') and s.started_at > now() - interval '3 days'
               and (s.status = 'failed' or d.status = 'failed') and coalesce(s.error_code, '') not in ('order_moved', 'stopped', 'opted_out', 'marketing_limit')
               and greatest(s.finished_at, d.updated_at) > now() - interval '24 hours')
         + (select count(*) from cart_recovery_sends s left join message_deliveries d on d.organization_id = s.organization_id and d.channel = s.channel and d.provider_message_id = s.provider_message_id
             where s.organization_id = $1 and (s.status = 'uncertain' or (s.status = 'failed' and s.error_code is distinct from 'marketing_limit' and s.error_code is distinct from 'opted_out') or d.status = 'failed')
               and greatest(s.created_at, d.updated_at) > now() - interval '24 hours')
         + (select count(*) from message_outbox m left join message_deliveries d on d.organization_id = m.organization_id and d.channel = m.channel and d.provider_message_id = m.provider_message_id
             where m.organization_id = $1 and (m.status in ('failed', 'uncertain', 'expired') or d.status = 'failed') and coalesce(m.error_code, '') not in ('opted_out', 'marketing_limit')
               and greatest(m.updated_at, d.updated_at) > now() - interval '24 hours'))::int as n where $2::int is not null`,
    message: (n) => `${n} automatic message(s) failed or may not have arrived in the last 24 hours.`,
  },
  whatsapp_down: {
    kind: "WHATSAPP_DOWN",
    severity: "critical",
    // Also when the chosen one was taken away while another is connected: nothing goes out then.
    // Only the one that carries the messages: another that is connected beside it disturbs nobody.
    sql: `select (count(*) + (select count(*) from tenant_settings s
             where s.organization_id = $1 and s.key = 'messages.whatsapp_provider' and s.updated_at < now() - interval '15 minutes'
               and exists (select 1 from provider_connections x where x.organization_id = $1 and x.active and x.provider in ('whatsapp_cloud', 'whatsapp_openwa'))
               and not exists (select 1 from provider_connections x where x.organization_id = $1 and x.active and x.provider = s.value ->> 'provider')
               and s.value ->> 'provider' is not null))::int as n from provider_connections c
           where c.organization_id = $1 and c.active and $2::int is not null and c.provider in ('whatsapp_cloud', 'whatsapp_openwa')
             -- The newest of a provider is the one in use; an older one beside it is not looked at any more.
             and not exists (select 1 from provider_connections x where x.organization_id = $1 and x.active and x.provider = c.provider and x.updated_at > c.updated_at)
             and c.live_state not in ('ready', 'limited') and c.live_since < now() - interval '15 minutes'
             and c.provider = coalesce((select value ->> 'provider' from tenant_settings where organization_id = $1 and key = 'messages.whatsapp_provider'),
                                       (select min(x.provider) from provider_connections x where x.organization_id = $1 and x.active and x.provider in ('whatsapp_cloud', 'whatsapp_openwa')))`,
    message: () => "WhatsApp has not been able to send messages for over 15 minutes. Look at the Connections page.",
  },
  flows_failing: {
    kind: "FLOWS_FAILING",
    severity: "warning",
    // The last three runs that ended all failed and nobody has dealt with them: the flow is broken, not one order.
    // The same rule as IS_FAILING in the flow service, which shows it on the list.
    sql: `select count(*)::int as n from flows f where f.organization_id = $1 and f.status = 'published' and $2::int is not null
             and (select count(*) = 3 and bool_and(r.status = 'failed' and r.handled_at is null and r.error_code is distinct from 'settled') from
                   (select * from flow_runs where flow_id = f.id and status in ('completed', 'failed') order by finished_at desc limit 3) r)`,
    message: (n) => `${n} automation(s) failed three times in a row.`,
  },
  low_stock: {
    kind: "LOW_STOCK",
    severity: "warning",
    sql: `${RUNNING_OUT} select count(*)::int as n from stock s join sold d on d.variant_id = s.id where ${IS_LOW} and $2::int is not null`,
    message: (n) => `${n} selling item(s) are about to run out.`,
  },
  parcels_unscanned: {
    kind: "PARCELS_UNSCANNED",
    severity: "warning",
    sql: `select count(*)::int as n
            from warehouse_handovers h
            join warehouse_handover_parcels hp on hp.handover_id = h.id and hp.removed_at is null
            join shipments s on s.id = hp.shipment_id
           where h.organization_id = $1 and h.status = 'closed' and s.status = 'label_created'
             and h.closed_at < now() - make_interval(hours => $2::int)`,
    message: (n, hours) => `${n} parcel(s) were handed over more than ${hours} hours ago and the courier has not scanned them.`,
  },
};

export class AlertCheckError extends Error {
  readonly statusCode = 422;
  readonly code = "alert-limit";
  constructor(message: string) {
    super(message);
    this.name = "AlertCheckError";
  }
}

export interface CheckState extends CheckLimit {
  key: AlertCheckKey;
  /** Null: not counted yet. */
  value: number | null;
  breached: boolean;
  checkedAt: Date | null;
}

/** Fills what is missing with the defaults and refuses what makes no sense. Pure. */
export function parseLimits(input: unknown, base: CheckLimits = DEFAULT_LIMITS): CheckLimits {
  const given = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
  const whole = (v: unknown, min: number, max: number) => typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
  return Object.fromEntries(
    ALERT_CHECKS.map((key) => {
      const own = { ...base[key], ...(typeof given[key] === "object" ? (given[key] as object) : {}) } as CheckLimit;
      if (typeof own.on !== "boolean" || !whole(own.limit, 0, 100_000) || (base[key].hours !== undefined && !whole(own.hours, 1, 720))) {
        throw new AlertCheckError("A limit is a whole number from 0, and hours are 1 to 720.");
      }
      return [key, { on: own.on, limit: own.limit, ...(base[key].hours !== undefined ? { hours: own.hours! } : {}) }];
    }),
  ) as CheckLimits;
}

export class AlertWatchService {
  constructor(private readonly deps: { pool: Pool; settings: TenantSettingsService }) {}

  async limits(tenantId: string): Promise<CheckLimits> {
    return parseLimits(await this.deps.settings.get<unknown>(tenantId, ALERT_CHECKS_SETTING, {}));
  }

  async saveLimits(tenantId: string, input: unknown): Promise<{ before: CheckLimits; after: CheckLimits }> {
    const before = await this.limits(tenantId);
    const after = parseLimits(input, before);
    await this.deps.settings.set(tenantId, ALERT_CHECKS_SETTING, after);
    return { before, after };
  }

  async state(tenantId: string): Promise<CheckState[]> {
    const limits = await this.limits(tenantId);
    return withOrg(this.deps.pool, tenantId, async (c) => {
      const r = await c.query<{ check_key: string; value: string; breached_since: Date | null; checked_at: Date }>(
        "select check_key, value, breached_since, checked_at from alert_checks where organization_id = $1", [tenantId]);
      const rows = new Map(r.rows.map((x) => [x.check_key, x]));
      return ALERT_CHECKS.map((key) => {
        const row = limits[key].on ? rows.get(key) : undefined;
        return { key, ...limits[key], value: row ? Number(row.value) : null, breached: row?.breached_since != null, checkedAt: row?.checked_at ?? null };
      });
    });
  }

  /** Counts every check once. Safe to run twice at the same moment: each check's row is locked. */
  async check(tenantId: string): Promise<{ raised: string[]; closed: string[] }> {
    const limits = await this.limits(tenantId);
    const raised: string[] = [];
    const closed: string[] = [];
    for (const key of ALERT_CHECKS) {
      const done = await withOrg(this.deps.pool, tenantId, (c) => this.one(c, tenantId, key, limits[key]));
      if (done === "raised") raised.push(CHECKS[key].kind);
      if (done === "closed") closed.push(CHECKS[key].kind);
    }
    return { raised, closed };
  }

  /** Every business; one that fails doesn't stop the others. */
  async checkAll(onError: (tenantId: string, error: unknown) => void): Promise<{ raised: number; closed: number }> {
    const orgs = await runAsServer(async () => (await this.deps.pool.query<{ id: string }>("select id from organizations order by id")).rows);
    const total = { raised: 0, closed: 0 };
    for (const { id } of orgs) {
      try {
        const r = await this.check(id);
        total.raised += r.raised.length;
        total.closed += r.closed.length;
      } catch (error) {
        onError(id, error);
      }
    }
    return total;
  }

  private async one(c: PoolClient, tenantId: string, key: AlertCheckKey, limit: CheckLimit): Promise<"raised" | "closed" | null> {
    const check = CHECKS[key];
    await c.query("insert into alert_checks (organization_id, check_key) values ($1, $2) on conflict do nothing", [tenantId, key]);
    const state = (await c.query<{ breached_since: Date | null; alert_id: string | null }>(
      "select breached_since, alert_id from alert_checks where organization_id = $1 and check_key = $2 for update", [tenantId, key])).rows[0]!;
    const hours = limit.hours ?? 0;
    const value = limit.on ? (await c.query<{ n: number }>(check.sql, [tenantId, hours])).rows[0]!.n : 0;
    const broken = limit.on && value > limit.limit;
    let alertId = state.alert_id;
    if (broken && state.breached_since === null) {
      alertId = (await c.query<{ id: string }>(
        `insert into alerts (organization_id, kind, severity, message, source, params) values ($1, $2, $3, $4, 'saturn', $5) returning id`,
        [tenantId, check.kind, check.severity, check.message(value, hours), JSON.stringify({ n: value, hours })])).rows[0]!.id;
    } else if (!broken && state.breached_since !== null && alertId) {
      await c.query("update alerts set resolved_at = now() where organization_id = $1 and id = $2 and resolved_at is null", [tenantId, alertId]);
      alertId = null;
    }
    await c.query(
      `update alert_checks set value = $3, checked_at = now(), alert_id = $4,
              breached_since = case when $5 then coalesce(breached_since, now()) end
        where organization_id = $1 and check_key = $2`,
      [tenantId, key, value, alertId, broken]);
    if (broken) return state.breached_since === null ? "raised" : null;
    return state.breached_since === null ? null : "closed";
  }
}
