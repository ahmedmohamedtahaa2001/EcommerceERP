import type { Pool, PoolClient } from "pg";

import type {
  ConnectionState,
  HealthMetricsResponse,
  HealthOverviewResponse,
  HealthProvider,
  HealthRun,
  HealthRunsResponse,
  ProviderOverview,
} from "@saturn/contracts";

import { withOrg } from "../../../infrastructure/supabase/with-org";
import { coverageVerdict, type OrderAccess } from "../integrations/shopify/history-coverage";
import { listHealthItems } from "./items";
import type { SyncObservation } from "../sync/sync-service";
import { lockHeldSql, syncLockKey } from "../sync/tenant-lock";
import {
  decodeRunCursor,
  domainFreshness,
  encodeRunCursor,
  failedStepsOf,
  FRESHNESS_AREAS,
  issuesOf,
  PROVIDER_STEPS,
  providerOfStep,
  providerRunResult,
  providerSyncState,
  sortIssues,
  stateOf,
  successRate,
  type ProviderFacts,
  type WebhookWatchFacts,
  type RunView,
  type StepRecord,
} from "./center-rules";

/** Freshness and step records look back this far in `sync_runs`. */
export const WINDOW_DAYS = 30;
const HISTORY_STATUS = { complete: "complete", limited_60_days: "limited", in_progress: "running", unknown: "unknown" } as const;
type BostaHistoryStatus = "not_started" | "running" | "partial" | "complete" | "failed";

/** Longest range the metrics and history filters accept. */
export const MAX_RANGE_DAYS = 92;
/** How a pre-2026-12-22 interrupted run was stored. */
const LEGACY_INTERRUPTED = "Interrupted (the server restarted).";
const FULL_STEPS = ["products", "costs", "orders", "customers", "stock", "order-history"];
const FULL_RUN_SQL = `steps @> '${JSON.stringify(FULL_STEPS.map((name) => ({ name })))}'::jsonb`;
const RUN_COLS = "id, trigger, status, requested_by, started_at, finished_at, duration_ms, steps, error";

export class HealthInputError extends Error {}

interface RunRow {
  id: string;
  trigger: HealthRun["trigger"];
  status: HealthRun["status"];
  requested_by: string | null;
  started_at: Date;
  finished_at: Date | null;
  duration_ms: number | null;
  steps: HealthRun["steps"];
  error: string | null;
  lock_held?: boolean | null;
}

const iso = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);

function statusOf(r: Pick<RunRow, "status" | "error">): HealthRun["status"] {
  return r.status === "failed" && r.error === LEGACY_INTERRUPTED ? "interrupted" : r.status;
}

/** A stored run as the health center shows it. Pure. */
export function toHealthRun(r: RunRow): HealthRun {
  const status = statusOf(r);
  const steps = Array.isArray(r.steps) ? r.steps : [];
  const names = new Set(steps.map((s) => s.name));
  const kind: HealthRun["kind"] = steps.length === 0 ? "unknown" : FULL_STEPS.every((n) => names.has(n as never)) ? "full" : "targeted";
  const providers = (["shopify", "bosta"] as const).filter((p) =>
    steps.some((s) => s.status !== "skipped" && PROVIDER_STEPS[p].includes(s.name)),
  );
  const view: RunView = { id: r.id, status, startedAt: r.started_at.toISOString(), finishedAt: iso(r.finished_at), steps };
  return {
    id: r.id,
    trigger: r.trigger,
    status,
    requestedBy: r.requested_by,
    startedAt: view.startedAt,
    finishedAt: view.finishedAt,
    durationMs: r.duration_ms,
    steps,
    error: r.error,
    kind,
    providers,
    failedSteps: failedStepsOf(null, view),
    ...(status === "running" ? { lockHeld: r.lock_held === true } : {}),
  };
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Checks a day range and time zone; throws HealthInputError. Pure. */
export function parseRange(input: { from?: string; to?: string; tz?: string }, today: Date, defaultDays: number): { from: string; to: string; tz: string } {
  const tz = input.tz ?? "Africa/Cairo";
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
  } catch {
    throw new HealthInputError("Unknown time zone.");
  }
  const todayInTz = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(today);
  const to = input.to ?? todayInTz;
  const from = input.from ?? new Date(Date.parse(`${to}T00:00:00Z`) - (defaultDays - 1) * 86_400_000).toISOString().slice(0, 10);
  if (!DAY_RE.test(from) || !DAY_RE.test(to) || Number.isNaN(Date.parse(from)) || Number.isNaN(Date.parse(to))) {
    throw new HealthInputError("Dates must be YYYY-MM-DD.");
  }
  const days = (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1;
  if (days < 1) throw new HealthInputError("The start date is after the end date.");
  if (days > MAX_RANGE_DAYS) throw new HealthInputError(`At most ${MAX_RANGE_DAYS} days at a time.`);
  return { from, to, tz };
}

export interface RunFilter {
  from?: string;
  to?: string;
  tz?: string;
  status?: HealthRun["status"][];
  trigger?: HealthRun["trigger"][];
  provider?: HealthProvider;
  cursor?: string;
  limit?: number;
}

/**
 * The Integration Health Center's reads: one overview (connections, the
 * sync's state by its lock, each area's freshness, open issues), the run
 * history (keyset paged), one run, and metrics over a date range.
 *
 * Read-only and composed from what the sync already stores; it never runs
 * or schedules a sync. Every query filters by the business and runs through
 * `withOrg`, so row security applies on top. Counts the caller's role may
 * not read (webhooks, dead letters: settings:manage) are null, not 0.
 */
export class IntegrationHealthCenterService {
  constructor(
    private readonly deps: {
      pool: Pool;
      /** The sync's own observation (lock + newest rows), so "running" means the same everywhere. */
      observe: (tenantId: string) => Promise<SyncObservation>;
      nextScheduledAt: (tenantId: string) => Promise<string | null>;
      now?: () => Date;
    },
  ) {}

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  /**
   * `callerMaySeeWebhooks`: whether the caller itself holds settings:write
   * (checked by the route from the session or the API key's scopes). An
   * API key runs without a user, so row security alone would show it every
   * row of its business; both must agree.
   */
  async overview(tenantId: string, callerMaySeeWebhooks: boolean): Promise<HealthOverviewResponse> {
    const [observation, nextScheduledAt] = await Promise.all([
      this.deps.observe(tenantId),
      this.deps.nextScheduledAt(tenantId),
    ]);
    const now = this.now();
    return withOrg(this.deps.pool, tenantId, async (client) => {
      const canManage = callerMaySeeWebhooks && (await this.canManage(client, tenantId));
      const links = await this.links(client, tenantId);
      const records = await this.stepRecords(client, tenantId);
      const results = await this.lastResults(client, tenantId);
      const queue = await this.queues(client, tenantId, canManage);
      const watch = canManage ? await this.webhookWatch(client, tenantId) : null;
      const running = observation.activeRun !== null || observation.lockHeld;

      const providers: ProviderOverview[] = [];
      const allIssues = [];
      for (const provider of ["shopify", "bosta"] as const) {
        const link = links[provider];
        const freshness =
          link.state === "not-set-up"
            ? []
            : FRESHNESS_AREAS.filter((a) => a.provider === provider).map((area) =>
                domainFreshness(
                  area,
                  records.get(area.step) ?? null,
                  {
                    sourceReadUpTo: area.domain === "orders" ? link.ordersReadUpTo : area.domain === "products" ? link.productsReadUpTo : null,
                    ownPass: provider === "bosta" && link.passAt ? { at: link.passAt, error: link.passError } : null,
                  },
                  now,
                ),
              );
        const last = results[provider];
        const takesPart = link.state === "connected" || link.state === "error";
        const facts: ProviderFacts = {
          provider,
          connection: { state: link.state, lastError: link.lastError, uninstalledAt: link.uninstalledAt },
          running: running && takesPart,
          lastResult: last.result,
          freshness,
          otherSteps:
            link.state === "not-set-up"
              ? []
              : PROVIDER_STEPS[provider]
                  .filter((step) => !FRESHNESS_AREAS.some((a) => a.step === step))
                  .map((step) => {
                    const rec = records.get(step);
                    return {
                      step,
                      failureStreak: rec?.failureStreak ?? 0,
                      lastAttemptAt: rec?.lastAttempt?.finishedAt ?? null,
                      lastAttemptError: rec?.lastAttempt?.status === "failed" ? rec.lastAttempt.error : null,
                    };
                  }),
          ...(provider === "shopify"
            ? queue.shopify
            : {
                // Not applicable to Bosta (null, not zero).
                editsFailed: null,
                editsWaiting: null,
                oldestWaitingEditAt: null,
                newestFailedEditAt: null,
                oldestFailedEditAt: null,
                failedImports: null,
                oldestFailedImportAt: null,
                newestFailedImportAt: null,
              }),
          ...queue.webhooks[provider],
          currency: link.currency,
          webhookWatch: provider === "shopify" ? watch : null,
        };
        const issues = issuesOf(facts, now);
        const hidden = takesPart && !canManage;
        const { state, reasons } = stateOf(facts, issues, hidden);
        allIssues.push(...issues);
        const syncState = providerSyncState(facts);
        providers.push({
          provider,
          state,
          reasons,
          connection: {
            state: link.state,
            identity: link.identity,
            connectedSince: link.connectedSince,
            lastCheckedAt: link.lastCheckedAt,
            lastError: link.lastError,
          },
          sync: {
            state: syncState,
            runId: syncState === "running" ? (observation.activeRun?.id ?? null) : (last.result?.run.id ?? null),
            lastResultAt: last.result ? (last.result.run.finishedAt ?? last.result.run.startedAt) : null,
            lastSuccessAt: maxIso(last.successAt, provider === "bosta" && link.passError === null ? link.passAt : null),
            failedSteps: last.result ? failedStepsOf(provider, last.result.run) : [],
            skippedSteps: last.fullSteps
              .filter((st) => st.status === "skipped" && PROVIDER_STEPS[provider].includes(st.name))
              .map((st) => st.name),
            activeElapsedMs: syncState === "running" ? (observation.activeRun?.elapsedMs ?? null) : null,
          },
          history: { complete: link.historyComplete, readBackTo: link.historyReadBackTo, status: link.historyStatus, oldestReadAt: link.historyOldestAt },
          pending: {
            editsWaiting: facts.editsWaiting,
            editsFailed: facts.editsFailed,
            oldestWaitingEditAt: facts.oldestWaitingEditAt,
            webhooksWaiting: facts.webhooksWaiting,
            webhooksDead: facts.webhooksDead,
            oldestWaitingWebhookAt: facts.oldestWaitingWebhookAt,
            lastWebhookAt: queue.lastWebhookAt[provider],
            failedImports: provider === "shopify" ? facts.failedImports : null,
          },
          webhookWatch: provider === "shopify" && watch ? { checkedAt: watch.checkedAt, missing: watch.missing, restoredAt: watch.restoredAt, missedOrders: watch.missedOrders, error: watch.error } : null,
          freshness,
        });
      }

      const connected = providers.filter((p) => p.connection.state === "connected" || p.connection.state === "error");
      const measured = connected.flatMap((p) => p.freshness);
      const worst = [...measured].sort((a, b) => (b.ageMs ?? Infinity) - (a.ageMs ?? Infinity))[0] ?? null;
      const shop = providers.find((p) => p.provider === "shopify")!;
      const counts = [shop.pending.editsFailed, shop.pending.failedImports, ...providers.map((p) => p.pending.webhooksDead)];
      return {
        checkedAt: now.toISOString(),
        summary: {
          integrations: providers.length,
          connected: providers.filter((p) => p.connection.state === "connected").length,
          needingAttention: providers.filter((p) => p.state === "attention" || p.state === "degraded").length,
          activeRuns: running ? 1 : 0,
          failedItems: counts.some((c) => c === null) ? null : counts.reduce<number>((s, c) => s + (c ?? 0), 0),
          oldestData: worst ? { provider: worst.provider, domain: worst.domain, ageMs: worst.ageMs, level: worst.level } : null,
        },
        sync: {
          activeRun: observation.activeRun,
          lastCompletedRun: observation.lastCompletedRun,
          lastInterruption: observation.lastInterruption,
          inProgress: running,
          nextScheduledAt,
        },
        providers,
        issues: sortIssues(allIssues),
        visibility: { webhooks: canManage },
        windowDays: WINDOW_DAYS,
      };
    });
  }

  /** Runs newest first, filtered on the server, keyset paged (never the whole history). */
  async runs(tenantId: string, filter: RunFilter): Promise<HealthRunsResponse> {
    const where: string[] = ["organization_id = $1"];
    const params: unknown[] = [tenantId, syncLockKey(tenantId)];
    const add = (sql: (n: string) => string, value: unknown) => {
      params.push(value);
      where.push(sql(`$${params.length}`));
    };
    if (filter.from || filter.to) {
      const range = parseRange(filter, this.now(), MAX_RANGE_DAYS);
      params.push(range.tz);
      const tz = `$${params.length}`;
      add((n) => `started_at >= (${n}::date)::timestamp at time zone ${tz}`, range.from);
      add((n) => `started_at < ((${n}::date + 1)::timestamp at time zone ${tz})`, range.to);
    }
    if (filter.status?.length) {
      // "interrupted" also finds runs stored the older way.
      const wanted = filter.status;
      params.push(wanted);
      const n = `$${params.length}`;
      params.push(LEGACY_INTERRUPTED);
      const legacy = `$${params.length}`;
      where.push(
        `((status = any(${n}::text[]) and not (status = 'failed' and error is not distinct from ${legacy}))` +
          (wanted.includes("interrupted") ? ` or (status = 'failed' and error = ${legacy})` : "") +
          `)`,
      );
    }
    if (filter.trigger?.length) add((n) => `trigger = any(${n}::text[])`, filter.trigger);
    if (filter.provider) {
      add(
        (n) =>
          `(status in ('running', 'interrupted') or error = '${LEGACY_INTERRUPTED}' or exists (
             select 1 from jsonb_array_elements(steps) e where e->>'name' = any(${n}::text[]) and e->>'status' <> 'skipped'))`,
        PROVIDER_STEPS[filter.provider],
      );
    }
    if (filter.cursor) {
      const c = decodeRunCursor(filter.cursor);
      if (!c) throw new HealthInputError("Invalid cursor.");
      params.push(c.startedAt, c.id);
      where.push(`(started_at, id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`);
    }
    const limit = Math.min(Math.max(Math.floor(filter.limit ?? 25), 1), 100);
    params.push(limit + 1);
    return withOrg(this.deps.pool, tenantId, async (client) => {
      const r = await client.query<RunRow>(
        `select ${RUN_COLS}, case when status = 'running' then ${lockHeldSql("$2")} end as lock_held
           from sync_runs where ${where.join(" and ")}
          order by started_at desc, id desc limit $${params.length}`,
        params,
      );
      const rows = r.rows.slice(0, limit);
      const last = rows.at(-1);
      return {
        items: rows.map(toHealthRun),
        nextCursor: r.rows.length > limit && last ? encodeRunCursor(last.started_at.toISOString(), last.id) : null,
      };
    });
  }

  items(tenantId: string, filter: Parameters<typeof listHealthItems>[2], callerMaySeeWebhooks: boolean) {
    return listHealthItems(this.deps.pool, tenantId, filter, callerMaySeeWebhooks);
  }

  /** What Shopify sends us, as last looked at, and orders whose webhook never came. */
  private async webhookWatch(client: PoolClient, tenantId: string): Promise<WebhookWatchFacts | null> {
    const row = (await client.query<{ checked_at: Date | null; missing: string[] | null; restored_at: Date | null; failures: number; last_error: string | null; missed: number }>(
      `select w.checked_at, w.missing, w.restored_at, w.failures, w.last_error,
              -- An hour of patience: Shopify repeats a delivery that failed.
              (select count(*)::int from orders o join shopify_order_imports i on i.organization_id = $1 and i.order_id = o.id
                where o.organization_id = $1 and o.created_at > greatest(w.whole_since, now() - interval '24 hours') and o.created_at < now() - interval '1 hour'
                  and not exists (select 1 from integration_inbox b where b.organization_id = $1 and b.provider = 'shopify'
                                     and b.topic = 'orders/create' and b.external_resource_id = i.shopify_order_id)) as missed
         from shopify_webhook_watch w
         join shopify_connections c on c.organization_id = w.organization_id and c.shop_domain = w.shop_domain
        where w.organization_id = $1`, [tenantId])).rows[0];
    return row ? {
      checkedAt: iso(row.checked_at), missing: row.missing ?? [], restoredAt: iso(row.restored_at),
      // Not whole at the last look: the reason is known, so nothing is counted.
      missedOrders: row.missing?.length === 0 ? row.missed : 0, failures: row.failures, error: row.last_error,
    } : null;
  }

  async run(tenantId: string, id: string): Promise<HealthRun | null> {
    return withOrg(this.deps.pool, tenantId, async (client) => {
      const r = await client.query<RunRow>(
        `select ${RUN_COLS}, case when status = 'running' then ${lockHeldSql("$3")} end as lock_held
           from sync_runs where organization_id = $1 and id = $2`,
        [tenantId, id, syncLockKey(tenantId)],
      );
      return r.rows[0] ? toHealthRun(r.rows[0]) : null;
    });
  }

  /**
   * Runs per day by result, durations of completed FULL runs (targeted runs
   * are short and would hide slow full syncs), and per-step attempts and
   * failures. Days in the caller's time zone; every day of the range is
   * listed, empty ones included.
   */
  async metrics(tenantId: string, input: { from?: string; to?: string; tz?: string }): Promise<HealthMetricsResponse> {
    const range = parseRange(input, this.now(), 14);
    const base = [tenantId, range.from, range.to, range.tz, LEGACY_INTERRUPTED];
    const runsCte = `with r as (
        select (started_at at time zone $4)::date as day,
               case when status = 'failed' and error = $5 then 'interrupted' else status end as status,
               duration_ms, ${FULL_RUN_SQL} as full, steps
          from sync_runs
         where organization_id = $1
           and started_at >= ($2::date)::timestamp at time zone $4
           and started_at < ($3::date + 1)::timestamp at time zone $4)`;
    const agg = `
        count(r.status) filter (where r.status = 'success')::int as success,
        count(r.status) filter (where r.status = 'partial')::int as partial,
        count(r.status) filter (where r.status = 'failed')::int as failed,
        count(r.status) filter (where r.status = 'interrupted')::int as interrupted,
        count(r.status) filter (where r.status = 'running')::int as running,
        count(r.status) filter (where r.full and r.status in ('success', 'partial', 'failed'))::int as full_runs,
        percentile_disc(0.5) within group (order by r.duration_ms) filter (where r.full and r.status in ('success', 'partial', 'failed')) as p50,
        percentile_disc(0.95) within group (order by r.duration_ms) filter (where r.full and r.status in ('success', 'partial', 'failed')) as p95,
        max(r.duration_ms) filter (where r.full and r.status in ('success', 'partial', 'failed')) as max_ms`;
    interface AggRow {
      success: number;
      partial: number;
      failed: number;
      interrupted: number;
      running: number;
      full_runs: number;
      p50: number | null;
      p95: number | null;
      max_ms: number | null;
    }
    return withOrg(this.deps.pool, tenantId, async (client) => {
      const days = await client.query<AggRow & { day: string }>(
        `${runsCte}
         select to_char(d, 'YYYY-MM-DD') as day, ${agg}
           from generate_series($2::date, $3::date, interval '1 day') d
           left join r on r.day = d::date
          group by d order by d`,
        base,
      );
      const totals = await client.query<AggRow>(`${runsCte} select ${agg} from r`, base);
      const steps = await client.query<{ step: string; attempts: number; failed: number }>(
        `${runsCte}
         select e->>'name' as step,
                count(*) filter (where e->>'status' <> 'skipped')::int as attempts,
                count(*) filter (where e->>'status' = 'failed')::int as failed
           from r cross join lateral jsonb_array_elements(r.steps) e
          group by 1 order by 1`,
        base,
      );
      const stats = (a: AggRow) => ({
        runs: a.full_runs,
        p50Ms: a.p50 === null ? null : Number(a.p50),
        p95Ms: a.p95 === null ? null : Number(a.p95),
        maxMs: a.max_ms === null ? null : Number(a.max_ms),
      });
      const t = totals.rows[0]!;
      return {
        from: range.from,
        to: range.to,
        timeZone: range.tz,
        days: days.rows.map((d) => ({
          day: d.day,
          success: d.success,
          partial: d.partial,
          failed: d.failed,
          interrupted: d.interrupted,
          running: d.running,
          full: stats(d),
        })),
        totals: {
          runs: t.success + t.partial + t.failed + t.interrupted + t.running,
          success: t.success,
          partial: t.partial,
          failed: t.failed,
          interrupted: t.interrupted,
          running: t.running,
          successRate: successRate(t),
          full: stats(t),
        },
        steps: steps.rows.map((s) => ({ step: s.step, provider: providerOfStep(s.step), attempts: s.attempts, failed: s.failed })),
      };
    });
  }

  /** Webhooks are readable with settings:manage only; background work sees all. */
  private async canManage(client: PoolClient, tenantId: string): Promise<boolean> {
    const r = await client.query<{ ok: boolean }>(`select (app_session_user() is null or app_has_perm($1, 'settings:manage')) as ok`, [tenantId]);
    return r.rows[0]?.ok === true;
  }

  /** Both links, without secrets (named columns only). */
  private async links(client: PoolClient, tenantId: string) {
    const r = await client.query<{
      s_found: boolean | null;
      s_domain: string | null;
      s_active: boolean | null;
      s_ready: boolean | null;
      s_since: Date | null;
      s_tested: Date | null;
      s_error: string | null;
      s_uninstalled: Date | null;
      s_orders_mark: Date | null;
      s_products_mark: Date | null;
      s_history_done: boolean | null;
      s_history_before: Date | null;
      s_history_access: OrderAccess | null;
      s_history_oldest: Date | null;
      s_currency: string | null;
      s_currency_seen: Date | null;
      business_currency: string | null;
      b_found: boolean | null;
      b_active: boolean | null;
      b_since: Date | null;
      b_pass: Date | null;
      b_error: string | null;
      b_history_done: boolean | null;
      b_history_status: BostaHistoryStatus | null;
    }>(
      `select s.found as s_found, s.shop_domain as s_domain, s.active as s_active, s.ready as s_ready,
              s.since as s_since, s.last_test_at as s_tested, s.last_test_error as s_error,
              s.uninstalled_at as s_uninstalled, s.orders_pulled_at as s_orders_mark,
              s.products_pulled_at as s_products_mark, s.orders_history_done as s_history_done,
              s.orders_history_before as s_history_before,
              s.orders_history_access as s_history_access, s.orders_history_oldest_at as s_history_oldest,
              s.shop_currency as s_currency, s.shop_currency_seen_at as s_currency_seen,
              (select o.default_currency from organizations o where o.id = $1) as business_currency,
              b.found as b_found, b.active as b_active, b.created_at as b_since, b.last_synced_at as b_pass,
              b.last_sync_error as b_error, b.history_done as b_history_done, b.history_status as b_history_status
         from (select 1) one
         left join lateral (
           select true as found, shop_domain, active, auth_type is not null as ready,
                  coalesce(linked_at, created_at) as since, last_test_at, last_test_error, uninstalled_at,
                  orders_pulled_at, products_pulled_at, orders_history_done, orders_history_before,
                  orders_history_access, orders_history_oldest_at,
                  shop_currency, shop_currency_seen_at
             from shopify_connections where organization_id = $1
            order by active desc, updated_at desc limit 1) s on true
         left join lateral (
           select true as found, active, created_at, last_synced_at, last_sync_error, history_done, history_status
             from bosta_connections where organization_id = $1 limit 1) b on true`,
      [tenantId],
    );
    const row = r.rows[0]!;
    const shopState: ConnectionState = !row.s_found
      ? "not-set-up"
      : !row.s_active || row.s_uninstalled
        ? "disconnected"
        : !row.s_ready
          ? "not-set-up"
          : row.s_error
            ? "error"
            : "connected";
    // "Read to the end" is not "all": without the right, Shopify gives 60 days.
    const verdict = row.s_found ? coverageVerdict({ done: row.s_history_done ?? false, access: row.s_history_access }) : null;
    const bostaState: ConnectionState = !row.b_found ? "not-set-up" : !row.b_active ? "disconnected" : "connected";
    return {
      shopify: {
        state: shopState,
        identity: row.s_domain,
        connectedSince: iso(row.s_since),
        lastCheckedAt: iso(row.s_tested),
        lastError: row.s_error,
        uninstalledAt: iso(row.s_uninstalled),
        ordersReadUpTo: iso(row.s_orders_mark),
        productsReadUpTo: iso(row.s_products_mark),
        historyComplete: verdict === null ? null : verdict === "complete",
        historyReadBackTo: iso(row.s_history_before),
        historyStatus: verdict && HISTORY_STATUS[verdict],
        historyOldestAt: iso(row.s_history_oldest),
        currency: row.business_currency
          ? { business: row.business_currency, shop: row.s_currency, seenAt: iso(row.s_currency_seen) }
          : null,
        passAt: null as string | null,
        passError: null as string | null,
      },
      bosta: {
        state: bostaState,
        identity: null,
        connectedSince: iso(row.b_since),
        lastCheckedAt: iso(row.b_pass),
        // A Bosta pass error is a sync failure, shown with deliveries' freshness.
        lastError: null,
        uninstalledAt: null,
        ordersReadUpTo: null,
        productsReadUpTo: null,
        historyComplete: row.b_found ? row.b_history_done : null,
        historyStatus: row.b_history_status,
        historyOldestAt: null,
        historyReadBackTo: null,
        currency: null,
        passAt: iso(row.b_pass),
        passError: row.b_error,
      },
    };
  }

  /**
   * Each step's record over the window: newest success, newest attempt, and
   * how many attempts in a row failed since the newest success.
   */
  private async stepRecords(client: PoolClient, tenantId: string): Promise<Map<string, StepRecord>> {
    const r = await client.query<{
      step: string;
      ok_id: string | null;
      ok_started: Date | null;
      ok_finished: Date | null;
      last_finished: Date;
      last_status: "success" | "failed";
      last_error: string | null;
      streak: number;
      streak_since: Date | null;
    }>(
      `with s as (
         select r.id, r.started_at, r.finished_at, e->>'name' as step, e->>'status' as st, e->>'error' as err,
                row_number() over (partition by e->>'name' order by r.started_at desc, r.id desc) as rn
           from sync_runs r cross join lateral jsonb_array_elements(r.steps) e
          where r.organization_id = $1 and r.finished_at is not null
            and r.started_at >= now() - make_interval(days => $2)
            and e->>'status' in ('success', 'failed')),
       g as (
         select step,
                (array_agg(id order by rn) filter (where st = 'success'))[1] as ok_id,
                (array_agg(started_at order by rn) filter (where st = 'success'))[1] as ok_started,
                (array_agg(finished_at order by rn) filter (where st = 'success'))[1] as ok_finished,
                (array_agg(finished_at order by rn))[1] as last_finished,
                (array_agg(st order by rn))[1] as last_status,
                (array_agg(err order by rn))[1] as last_error,
                (coalesce(min(rn) filter (where st = 'success'), count(*) + 1) - 1)::int as streak,
                array_agg(started_at order by rn) as starts
           from s group by step)
       select step, ok_id, ok_started, ok_finished, last_finished, last_status, last_error, streak,
              case when streak > 0 then starts[streak] end as streak_since
         from g`,
      [tenantId, WINDOW_DAYS],
    );
    return new Map(
      r.rows.map((row) => [
        row.step,
        {
          step: row.step,
          lastSuccess:
            row.ok_started && row.ok_finished
              ? { runId: row.ok_id, startedAt: row.ok_started.toISOString(), finishedAt: row.ok_finished.toISOString() }
              : null,
          lastAttempt: { finishedAt: row.last_finished.toISOString(), status: row.last_status, error: row.last_error },
          failureStreak: row.streak,
          streakSince: iso(row.streak_since),
        },
      ]),
    );
  }

  /**
   * Per provider: the newest finished run that concerns it, and the newest
   * in which all its steps succeeded. For Shopify only FULL runs count: a
   * store-change run that refreshed orders alone says nothing about the
   * other areas (it still counts in each area's freshness). For Bosta, a
   * run where deliveries ran. An interrupted run concerns both. Index scans
   * from the newest run.
   */
  private async lastResults(client: PoolClient, tenantId: string) {
    const concerns = (n: string) =>
      `exists (select 1 from jsonb_array_elements(steps) e where e->>'name' = any(${n}::text[]) and e->>'status' <> 'skipped')`;
    const allOk = (n: string) =>
      `not exists (select 1 from jsonb_array_elements(steps) e where e->>'name' = any(${n}::text[]) and e->>'status' = 'failed')`;
    const r = await client.query<RunRow & { provider: HealthProvider; kind: "last" | "ok" | "full" }>(
      `(select 'shopify' as provider, 'last' as kind, ${RUN_COLS} from sync_runs
         where organization_id = $1 and finished_at is not null
           and (status = 'interrupted' or error = $4 or (${FULL_RUN_SQL} and ${concerns("$2")}))
         order by started_at desc limit 1)
       union all
       (select 'bosta', 'last', ${RUN_COLS} from sync_runs
         where organization_id = $1 and finished_at is not null
           and (status = 'interrupted' or error = $4 or ${concerns("$3")})
         order by started_at desc limit 1)
       union all
       (select 'shopify', 'ok', ${RUN_COLS} from sync_runs
         where organization_id = $1 and finished_at is not null and ${FULL_RUN_SQL} and ${concerns("$2")} and ${allOk("$2")}
         order by started_at desc limit 1)
       union all
       (select 'bosta', 'ok', ${RUN_COLS} from sync_runs
         where organization_id = $1 and finished_at is not null and ${concerns("$3")} and ${allOk("$3")}
         order by started_at desc limit 1)
       union all
       (select 'shopify', 'full', ${RUN_COLS} from sync_runs
         where organization_id = $1 and finished_at is not null and ${FULL_RUN_SQL}
         order by started_at desc limit 1)`,
      [tenantId, PROVIDER_STEPS.shopify, PROVIDER_STEPS.bosta, LEGACY_INTERRUPTED],
    );
    const out = {} as Record<
      HealthProvider,
      { result: ProviderFacts["lastResult"]; successAt: string | null; fullSteps: RunView["steps"] }
    >;
    // Steps the newest finished full run recorded (skipped ones included); every step is in a full run.
    const full = r.rows.find((x) => x.kind === "full");
    const fullSteps = full ? toHealthRun(full).steps : [];
    for (const provider of ["shopify", "bosta"] as const) {
      const last = r.rows.find((x) => x.provider === provider && x.kind === "last");
      const ok = r.rows.find((x) => x.provider === provider && x.kind === "ok");
      let result: ProviderFacts["lastResult"] = null;
      if (last) {
        const run = toHealthRun(last);
        const view: RunView = { id: run.id, status: run.status, startedAt: run.startedAt, finishedAt: run.finishedAt, steps: run.steps };
        const res = providerRunResult(provider, view);
        if (res) result = { run: view, result: res };
      }
      out[provider] = { result, successAt: iso(ok?.finished_at), fullSteps };
    }
    return out;
  }

  private async queues(client: PoolClient, tenantId: string, canManage: boolean) {
    const edits = await client.query<{
      waiting: number;
      oldest_waiting: Date | null;
      failed: number;
      oldest_failed: Date | null;
      newest_failed: Date | null;
      imports_failed: number;
      imports_oldest: Date | null;
      imports_newest: Date | null;
    }>(
      `select
         (select count(*)::int from shopify_pending_writes where organization_id = $1 and status = 'pending') as waiting,
         (select min(created_at) from shopify_pending_writes where organization_id = $1 and status = 'pending') as oldest_waiting,
         (select count(*)::int from shopify_pending_writes where organization_id = $1 and status = 'failed') as failed,
         (select min(created_at) from shopify_pending_writes where organization_id = $1 and status = 'failed') as oldest_failed,
         (select max(coalesce(last_attempt_at, created_at)) from shopify_pending_writes where organization_id = $1 and status = 'failed') as newest_failed,
         (select count(*)::int from shopify_order_imports where organization_id = $1 and status = 'failed') as imports_failed,
         (select min(received_at) from shopify_order_imports where organization_id = $1 and status = 'failed') as imports_oldest,
         (select max(updated_at) from shopify_order_imports where organization_id = $1 and status = 'failed') as imports_newest`,
      [tenantId],
    );
    const e = edits.rows[0]!;
    type Hooks = Pick<
      ProviderFacts,
      "webhooksDead" | "webhooksWaiting" | "oldestWaitingWebhookAt" | "newestDeadWebhookAt" | "oldestDeadWebhookAt"
    >;
    const hidden: Hooks = {
      webhooksDead: null,
      webhooksWaiting: null,
      oldestWaitingWebhookAt: null,
      newestDeadWebhookAt: null,
      oldestDeadWebhookAt: null,
    };
    const webhooks: Record<HealthProvider, Hooks> = { shopify: { ...hidden }, bosta: { ...hidden } };
    const lastWebhookAt: Record<HealthProvider, string | null> = { shopify: null, bosta: null };
    if (canManage) {
      const inbox = await client.query<{
        provider: HealthProvider;
        waiting: number;
        dead: number;
        oldest_waiting: Date | null;
        oldest_dead: Date | null;
        newest_dead: Date | null;
        last: Date | null;
      }>(
        `select p.provider,
                (select count(*)::int from integration_inbox where organization_id = $1 and provider = p.provider and status in ('received', 'processing', 'failed')) as waiting,
                (select count(*)::int from integration_inbox where organization_id = $1 and provider = p.provider and status = 'dead') as dead,
                (select min(received_at) from integration_inbox where organization_id = $1 and provider = p.provider and status in ('received', 'processing', 'failed')) as oldest_waiting,
                (select min(received_at) from integration_inbox where organization_id = $1 and provider = p.provider and status = 'dead') as oldest_dead,
                (select max(received_at) from integration_inbox where organization_id = $1 and provider = p.provider and status = 'dead') as newest_dead,
                (select max(received_at) from integration_inbox where organization_id = $1 and provider = p.provider) as last
           from (values ('shopify'), ('bosta')) p(provider)`,
        [tenantId],
      );
      for (const row of inbox.rows) {
        webhooks[row.provider] = {
          webhooksDead: row.dead,
          webhooksWaiting: row.waiting,
          oldestWaitingWebhookAt: iso(row.oldest_waiting),
          newestDeadWebhookAt: iso(row.newest_dead),
          oldestDeadWebhookAt: iso(row.oldest_dead),
        };
        lastWebhookAt[row.provider] = iso(row.last);
      }
    }
    return {
      shopify: {
        editsWaiting: e.waiting,
        editsFailed: e.failed,
        oldestWaitingEditAt: iso(e.oldest_waiting),
        oldestFailedEditAt: iso(e.oldest_failed),
        newestFailedEditAt: iso(e.newest_failed),
        failedImports: e.imports_failed,
        oldestFailedImportAt: iso(e.imports_oldest),
        newestFailedImportAt: iso(e.imports_newest),
      },
      webhooks,
      lastWebhookAt,
    };
  }
}

function maxIso(a: string | null, b: string | null): string | null {
  if (a === null) return b;
  if (b === null) return a;
  return Date.parse(a) >= Date.parse(b) ? a : b;
}
