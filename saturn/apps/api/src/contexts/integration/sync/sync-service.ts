import { leftOutNote } from "../integrations/shopify/product-sync";
import type { ShopifyPendingWrites } from "../integrations/shopify/pending-writes";
import { randomUUID } from "node:crypto";
import type { Pool } from "pg";

import type { AuditWriter } from "../../platform/audit/types";
import type { LockGuard } from "../../../infrastructure/jobs/exclusive";
import { isSyncLockHeld, lockHeldSql, syncLockKey, tenantSyncLock } from "./tenant-lock";

/** Why a run was closed as interrupted (shown with the run). */
export const INTERRUPTED_REASON = "Interrupted: the server stopped during this sync (no server holds its lock any more).";
import type { BostaService } from "../integrations/bosta/service";
import type { ShopifyOrderBackfill } from "../integrations/shopify/order-backfill";
import type { ShopifyProductSync } from "../integrations/shopify/product-sync";
import type { ShopifyStockSync } from "../integrations/shopify/stock-sync";
import type { ShopifyOrderSync } from "../integrations/shopify/order-sync";
import type { ShopifyCostSync } from "../integrations/shopify/cost-sync";
import type { ShopifyCustomerSync } from "../integrations/shopify/customer-sync";
import type { EventBus } from "../../../infrastructure/realtime/event-bus";
import { runAsServer } from "../../../infrastructure/supabase/request-context";
import { countCalls } from "../../../infrastructure/net/call-counter";
import { coverageNote } from "../integrations/shopify/history-coverage";
import { writableShops } from "../integrations/shopify/write-guard";

export type SyncTrigger = "manual" | "scheduled" | "change" | "startup";
export type SyncStatus = "running" | "success" | "partial" | "failed" | "interrupted";

export interface SyncStep {
  name: "edits" | "products" | "costs" | "customers" | "stock" | "orders" | "order-status" | "deliveries" | "order-history";
  status: "success" | "failed" | "skipped";
  durationMs: number;
  /** Short human summary, e.g. "51 read · 0 created · 2 updated". */
  summary: string;
  error: string | null;
  /** What it did went well, but it stopped at a limit: more is waiting, read next. */
  partial?: boolean;
}

/** Said in a step that stopped at the limit of one run. */
const MORE_WAITING = " · partial: more waiting in Shopify, read next";

/**
 * The parts of a sync a store-change webhook can ask for. A run limited to
 * some areas (a "targeted" run) does only those steps, after people's
 * edits; everything else waits for the next full run.
 */
export type SyncArea = "products" | "costs" | "orders" | "customers" | "stock" | "history";

/**
 * The area each step belongs to: a step's own name, except the two that read
 * older history (Bosta deliveries, Shopify order history), which together
 * are "history". While history is still being read, the scheduler continues
 * with only those two steps, never a full Shopify sync. Pure, for tests.
 */
export function stepArea(step: string): SyncArea | "edits" | "order-status" {
  if (step === "deliveries" || step === "order-history") return "history";
  return step as SyncArea | "edits" | "order-status";
}

/** The areas of a run that only continues unread history. */
export const HISTORY_ONLY: ReadonlySet<SyncArea> = new Set<SyncArea>(["history"]);

/**
 * Which areas a Shopify webhook topic needs, or null for a full sync (an
 * unknown topic). Pure, for tests.
 * - a new product may bring new variants: their cost and stock too;
 * - an inventory item carries the unit cost;
 * - refunds, fulfilments and transactions change an order.
 */
export function syncAreasForTopic(topic: string): SyncArea[] | null {
  const [resource, action] = topic.split("/");
  switch (resource) {
    case "products":
      return action === "create" ? ["products", "costs", "stock"] : ["products"];
    case "inventory_levels":
      return ["stock"];
    case "inventory_items":
      return ["costs", "stock"];
    case "orders":
    case "refunds":
    case "fulfillments":
    case "fulfillment_events":
    case "order_transactions":
      return ["orders"];
    case "customers":
      return ["customers"];
    default:
      return null;
  }
}

/**
 * Two pending requests folded into one: null (a full sync) wins, otherwise
 * the union of areas. Pure, for tests.
 */
export function mergeSyncAreas(
  a: ReadonlySet<SyncArea> | null,
  b: ReadonlySet<SyncArea> | null,
): ReadonlySet<SyncArea> | null {
  if (a === null || b === null) return null;
  return new Set([...a, ...b]);
}

/**
 * A full run records every step (run or skipped); a targeted run, history
 * continuations included, leaves out the steps it did not do. The schedule
 * counts only full runs. SQL, kept beside the rule it encodes.
 */
const FULL_RUN_SQL = `steps @> '[{"name":"products"},{"name":"costs"},{"name":"orders"},{"name":"customers"},{"name":"stock"},{"name":"order-history"}]'::jsonb`;

export interface SyncRun {
  id: string;
  trigger: SyncTrigger;
  status: SyncStatus;
  requestedBy: string | null;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  steps: SyncStep[];
  error: string | null;
  /** More order history is waiting in Shopify: run again soon (not stored). */
  continues?: boolean;
  /** More orders changed in Shopify than one run reads: the rest is read next. */
  moreOrders?: boolean;
  /** Shopify Admin API calls this run made (not stored; in the audit entry and server log). */
  shopifyCalls?: number;
}

export interface SyncDeps {
  pool: Pool;
  /**
   * Holds the per-business advisory lock for the whole run. A separate small
   * pool, so long syncs never take connections from user requests.
   */
  lockPool?: Pool | undefined;
  events: EventBus;
  audit: AuditWriter;
  productSync?: ShopifyProductSync | undefined;
  stockSync?: ShopifyStockSync | undefined;
  orderBackfill?: ShopifyOrderBackfill | undefined;
  shopifyOrderSync?: ShopifyOrderSync | undefined;
  costSync?: ShopifyCostSync | undefined;
  customerSync?: ShopifyCustomerSync | undefined;
  bosta?: BostaService | undefined;
  /** Sends what people changed in SATURN to Shopify (first, before reading). */
  pendingWrites?: Pick<ShopifyPendingWrites, "run"> | undefined;
}

interface RunRow {
  id: string;
  trigger: SyncTrigger;
  status: SyncStatus;
  requested_by: string | null;
  started_at: Date;
  finished_at: Date | null;
  duration_ms: number | null;
  steps: SyncStep[];
  error: string | null;
}

/** A run going on right now, with how long it has run (by the database clock). */
export interface ActiveSyncRun extends SyncRun {
  status: "running";
  elapsedMs: number;
}

/** A finished result: what the last completed sync did. */
export interface CompletedSyncRun extends SyncRun {
  status: "success" | "partial" | "failed";
}

/** A run a stopped server cut off. */
export interface InterruptedSyncRun extends SyncRun {
  status: "interrupted";
}

/**
 * What the sync is doing, as three separate facts:
 * - `activeRun`: a run going on now (its row says running AND its business's
 *   sync lock is held, on any server; no time limit);
 * - `lastCompletedRun`: the newest finished result (success, partial, failed);
 * - `lastInterruption`: the newest run a stopped server cut off, only when it
 *   started after `lastCompletedRun` (runs of one business never overlap, so
 *   start order is the true order: it never hides a newer success).
 * `lockHeld` is true while any server holds the lock, even in the moment
 * before the new run has written its row.
 */
export interface SyncObservation {
  activeRun: ActiveSyncRun | null;
  lastCompletedRun: CompletedSyncRun | null;
  lastInterruption: InterruptedSyncRun | null;
  lockHeld: boolean;
}

/** Rows that mean "interrupted": the status, or its pre-2026-12-22 form. */
const INTERRUPTED_SQL = `(status = 'interrupted' or (status = 'failed' and error = 'Interrupted (the server restarted).'))`;

/**
 * Builds the observation from one snapshot (pure, for tests): the lock state
 * and the newest row of each kind.
 */
export function observationFrom(
  lockHeld: boolean,
  rows: { running: (SyncRun & { elapsedMs: number }) | null; completed: SyncRun | null; interrupted: SyncRun | null },
): SyncObservation {
  const activeRun: ActiveSyncRun | null = lockHeld && rows.running ? { ...rows.running, status: "running" } : null;
  const done = rows.completed;
  const lastCompletedRun: CompletedSyncRun | null =
    done && (done.status === "success" || done.status === "partial" || done.status === "failed") ? { ...done, status: done.status } : null;
  const newer = (a: SyncRun, b: SyncRun | null) => b === null || Date.parse(a.startedAt) > Date.parse(b.startedAt);
  const lastInterruption: InterruptedSyncRun | null =
    rows.interrupted && newer(rows.interrupted, lastCompletedRun) ? { ...rows.interrupted, status: "interrupted" } : null;
  return { activeRun, lastCompletedRun, lastInterruption, lockHeld };
}

function toRun(r: RunRow): SyncRun {
  return {
    id: r.id,
    trigger: r.trigger,
    status: r.status,
    requestedBy: r.requested_by,
    startedAt: r.started_at.toISOString(),
    finishedAt: r.finished_at?.toISOString() ?? null,
    durationMs: r.duration_ms,
    steps: r.steps,
    error: r.error,
  };
}

/** Overall status from the steps that actually ran. */
export function overallStatus(steps: SyncStep[]): Exclude<SyncStatus, "running" | "interrupted"> {
  const ran = steps.filter((s) => s.status !== "skipped");
  if (ran.length === 0) return "success";
  const failed = ran.filter((s) => s.status === "failed").length;
  if (failed === 0) return "success";
  return failed === ran.length ? "failed" : "partial";
}

/**
 * Runs the whole-system sync for one business, always in the same order so
 * each step can rely on the one before it:
 *
 *   products     – two-way catalog sync with Shopify (creates SKU links)
 *   orders       – Shopify orders, customers and their status/history (needs SKUs)
 *   order-status – SATURN cancellations/shipments/deliveries sent to Shopify
 *   stock        – two-way stock merge (after fulfilments moved Shopify's stock)
 *   deliveries   – Bosta delivery statuses (needs orders)
 *
 * Exactly one run per business at a time, across every API process: the run
 * holds a Postgres advisory lock keyed on the business. A step that fails
 * doesn't stop the next one; the run is then "partial". Every run is stored
 * in `sync_runs`, written to the audit log with who/what started it, and
 * announced to every connected console.
 */
export class SyncService {
  constructor(private readonly deps: SyncDeps) {}

  /**
   * Runs a sync now, or returns null when one is already running for this
   * business (the caller can show the running one instead).
   */
  async run(
    tenantId: string,
    trigger: SyncTrigger,
    requestedBy: string | null,
    /** Only these areas (a store-change webhook); null or omitted: everything. */
    areas: ReadonlySet<SyncArea> | null = null,
  ): Promise<SyncRun | null> {
    const lock = tenantSyncLock(this.deps.lockPool ?? this.deps.pool);
    return runAsServer(() => lock(tenantId, (guard) => this.execute(tenantId, trigger, requestedBy, areas, guard)));
  }

  private async execute(
    tenantId: string,
    trigger: SyncTrigger,
    requestedBy: string | null,
    areas: ReadonlySet<SyncArea> | null,
    guard: LockGuard,
  ): Promise<SyncRun> {
    const { pool, events } = this.deps;
    const id = randomUUID();
    const started = Date.now();
    // This run holds the business's sync lock, so any run still marked
    // "running" died with its server (a deploy or restart): close it.
    await pool.query(
      `update sync_runs
          set status = 'interrupted', finished_at = now(), error = $2,
              duration_ms = (extract(epoch from now() - started_at) * 1000)::int
        where organization_id = $1 and status = 'running'`,
      [tenantId, INTERRUPTED_REASON],
    );
    await pool.query(
      `insert into sync_runs (id, organization_id, trigger, status, requested_by)
       values ($1, $2, $3, 'running', $4)`,
      [id, tenantId, trigger, requestedBy],
    );
    await events.publish({
      type: "sync",
      tenantId,
      runId: id,
      status: "running",
      trigger,
      at: new Date().toISOString(),
    });

    const connections = await this.connections(tenantId);
    const steps: SyncStep[] = [];
    let continues = false;
    let moreOrders = false;
    const step = async (
      name: SyncStep["name"],
      enabled: boolean,
      work: () => Promise<{ ok: boolean; summary: string; error: string | null; partial?: boolean }>,
    ) => {
      // A targeted run does only its areas (and people's edits, always first).
      const area = stepArea(name);
      if (areas !== null && area !== "edits" && !areas.has(area as SyncArea)) return;
      if (!enabled) {
        steps.push({ name, status: "skipped", durationMs: 0, summary: "", error: null });
        return;
      }
      const t0 = Date.now();
      try {
        // Without its lock, another run may be working on this business.
        if (guard.lost()) throw new Error("The database connection broke during this sync; the rest runs with the next one.");
        const r = await work();
        steps.push({
          name,
          status: r.ok ? "success" : "failed",
          durationMs: Date.now() - t0,
          summary: r.summary,
          error: r.error,
          ...(r.partial ? { partial: true } : {}),
        });
      } catch (error) {
        steps.push({
          name,
          status: "failed",
          durationMs: Date.now() - t0,
          summary: "",
          error: error instanceof Error ? error.message : "Unexpected error.",
        });
      }
    };

    const { productSync, stockSync, orderBackfill, shopifyOrderSync, costSync, customerSync, bosta, pendingWrites } = this.deps;
    const { calls: shopifyCalls } = await countCalls(async () => {
    // People's edits made in SATURN go to Shopify first, so the reads that
    // follow bring back the store with those edits in it.
    await step("edits", connections.shopify && !!pendingWrites, async () => {
      const r = await pendingWrites!.run(tenantId, connections.shopDomain!);
      return {
        ok: r.failed === 0,
        summary: `${r.sent} sent to Shopify · ${r.skipped} nothing to send · ${r.failed} failed`,
        error: r.errors[0] ?? null,
      };
    });
    await step("products", connections.shopify && !!productSync, async () => {
      const r = await productSync!.runFullSync(tenantId);
      return {
        ok: r.status === "success",
        summary: `${r.fetched} read · ${r.createdProducts} created · ${r.updatedProducts} updated · ${r.pushed} pushed${leftOutNote(r.problems ?? [])}`,
        error: r.error,
      };
    });
    await step("costs", connections.shopify && !!costSync, async () => {
      const r = await costSync!.run(tenantId, connections.shopDomain!, requestedBy);
      return {
        ok: r.failed === 0,
        summary: `${r.fromShopify} from Shopify · ${r.toShopify} sent to Shopify · ${r.inStep} in step${r.blockedByCurrency ? ` · ${r.blockedByCurrency} held: not in the store's currency` : ""}`,
        error: r.failed ? `${r.failed} costs could not be synced` : null,
      };
    });
    await step("orders", connections.shopify && !!orderBackfill, async () => {
      // Each page of orders refreshes every console, so recent orders show
      // while older history is still coming in.
      // New and changed orders only; history waits for the last step.
      const r = await orderBackfill!.run(tenantId, {
        phase: "changes",
        onProgress: () => events.changed(tenantId, "orders", null),
      });
      // Only after Shopify's side was read just now.
      let presence = "";
      if (r.status === "success") {
        await shopifyOrderSync?.checkCancelled(tenantId);
        // Also for a store that takes only people's edits: a lost answer is looked up here, before the stock is read.
        await shopifyOrderSync?.settleAttempts(tenantId, connections.shopDomain!).catch((error: unknown) =>
          console.warn("[shopify] shipments without an answer could not be looked up", tenantId, error instanceof Error ? error.message : String(error)));
        // An extra look; when Shopify doesn't answer it, the next sync asks again.
        await shopifyOrderSync?.checkPresence(tenantId).catch((error: unknown) => {
          const why = error instanceof Error ? error.message : String(error);
          console.warn("[shopify] open orders could not be looked up", tenantId, why);
          presence = ` · open orders not checked: ${why}`;
        });
      }
      moreOrders = r.moreChanges;
      return {
        ok: r.status === "success",
        summary: `${r.fetched} read · ${r.imported} imported · ${r.statusUpdates} updated from Shopify · ${r.refreshed} items or address updated${r.retried ? ` · ${r.retried} earlier failures retried` : ""} · ${r.failed} failed${r.moreChanges ? MORE_WAITING : ""}${presence}`,
        error: r.error,
        partial: r.moreChanges,
      };
    });
    await step("customers", connections.shopify && !!customerSync, async () => {
      const r = await customerSync!.run(tenantId, connections.shopDomain!);
      return {
        ok: r.failed === 0,
        summary: `${r.created} new from Shopify · ${r.updatedFromShopify} updated from Shopify · ${r.sentToShopify + r.createdInShopify} sent to Shopify · ${r.inStep} in step${r.shared ? ` · ${r.shared} share a phone or email with another Shopify customer` : ""}`,
        error: r.failed ? `${r.failed} customers could not be synced` : null,
      };
    });
    // Cancellations and shipments go to Shopify only for a store that accepts changes.
    const shopifyWritable = connections.shopDomain !== null && writableShops()(connections.shopDomain);
    await step("order-status", connections.shopify && shopifyWritable && !!shopifyOrderSync, async () => {
      const r = await shopifyOrderSync!.push(tenantId, connections.shopDomain!);
      return {
        ok: r.failed === 0,
        summary: `${r.pushed} sent to Shopify · ${r.failed} failed`,
        error: r.errors[0] ?? null,
      };
    });
    await step("stock", connections.shopify && !!stockSync, async () => {
      const r = await stockSync!.run(tenantId, requestedBy);
      return {
        ok: r.status === "success" && r.failed === 0,
        summary: `${r.locations} locations · ${r.adjusted} updated from Shopify · ${r.pushed} sent to Shopify · ${r.unchanged} in step${r.conflicts ? ` · ${r.conflicts} to merge next sync` : ""}${r.failed ? ` · ${r.failed} could not be saved` : ""}`,
        error: r.error ?? (r.failed ? `${r.failed} stock quantities could not be saved` : null),
      };
    });
    await step("deliveries", connections.bosta && !!bosta, async () => {
      const r = await bosta!.sync(tenantId);
      if (r.busy) {
        // The Bosta timer is already bringing deliveries up to date.
        return { ok: true, summary: "already being updated by the Bosta schedule", error: null };
      }
      // Only a list that is still moving is worth reading again at once.
      if (r.historyStatus === "running") continues = true;
      const history = {
        complete: "",
        running: " · older deliveries next sync",
        not_started: " · older deliveries next sync",
        partial: " · older deliveries can't be read: Bosta repeats the same page",
        failed: " · older deliveries: Bosta did not answer, tried again next sync",
      }[r.historyStatus];
      return {
        ok: r.failed === 0,
        summary: `${r.checked} checked · ${r.updated} updated · ${r.linked} linked · ${r.unmatched} not matched${r.conflicts + r.toReview > 0 ? ` · ${r.conflicts + r.toReview} need a person` : ""}${history}`,
        error: r.failed > 0 ? `${r.failed} deliveries could not be saved; they are tried again next sync.` : null,
      };
    });

    // Older orders last: the time-sensitive steps above never wait for them.
    await step("order-history", connections.shopify && !!orderBackfill, async () => {
      const r = await orderBackfill!.run(tenantId, {
        phase: "history",
        onProgress: () => events.changed(tenantId, "orders", null),
      });
      const more = r.status === "success" && (!r.historyComplete || r.moreToRecheck);
      continues = continues || more;
      return {
        ok: r.status === "success",
        summary: `${r.fetched} read · ${r.imported} imported · ${r.rechecked} dates checked · ${r.failed} failed · ${coverageNote(r.coverage, r.historyFrom)}${more ? MORE_WAITING : ""}`,
        error: r.error,
        partial: more,
      };
    });
    });

    const status = overallStatus(steps);
    const durationMs = Date.now() - started;
    const error = steps.find((s) => s.error)?.error ?? null;
    const updated = await pool.query<RunRow>(
      `update sync_runs
          set status = $2, finished_at = now(), duration_ms = $3, steps = $4::jsonb, error = $5
        where id = $1
        returning id, trigger, status, requested_by, started_at, finished_at, duration_ms, steps, error`,
      [id, status, durationMs, JSON.stringify(steps), error],
    );
    const run: SyncRun = { ...toRun(updated.rows[0]!), ...(continues ? { continues } : {}), ...(moreOrders ? { moreOrders } : {}), shopifyCalls };

    await this.deps.audit
      .record({
        tenantId,
        actorType: requestedBy ? "user" : "system",
        actorId: requestedBy,
        action: `sync.${trigger}`,
        objectType: "sync_run",
        objectId: id,
        after: { status, durationMs, steps, shopifyCalls, areas: areas === null ? "all" : [...areas] },
      })
      .catch(() => undefined);
    await events.publish({
      type: "sync",
      tenantId,
      runId: id,
      status,
      trigger,
      at: new Date().toISOString(),
    });
    // Everything may have changed: tell every console to refresh.
    events.changed(tenantId, "*", requestedBy);
    return run;
  }

  /** Which integrations this business has connected. */
  async connections(tenantId: string): Promise<{ shopify: boolean; bosta: boolean; shopDomain: string | null }> {
    const r = await this.deps.pool.query<{ shopify: boolean; bosta: boolean; shop_domain: string | null }>(
      `select
         exists(select 1 from shopify_connections
                 where organization_id = $1 and active and auth_type is not null) as shopify,
         (select shop_domain from shopify_connections
           where organization_id = $1 and active and auth_type is not null limit 1) as shop_domain,
         exists(select 1 from bosta_connections
                 where organization_id = $1 and active) as bosta`,
      [tenantId],
    );
    const row = r.rows[0];
    return { shopify: row?.shopify ?? false, bosta: row?.bosta ?? false, shopDomain: row?.shop_domain ?? null };
  }

  /** Businesses that have something to sync (used by the schedule). */
  async syncableTenants(): Promise<string[]> {
    const r = await this.deps.pool.query<{ id: string }>(
      `select organization_id as id from shopify_connections where active and auth_type is not null
       union
       select organization_id from bosta_connections where active`,
    );
    return r.rows.map((row) => row.id);
  }

  /**
   * Businesses whose Shopify order history or Bosta delivery history is not
   * fully read yet. Their next chunk should not wait for the hourly sync
   * (a restart loses the in-memory "continue soon" timer).
   */
  async historyPendingTenants(): Promise<string[]> {
    const r = await this.deps.pool.query<{ id: string }>(
      `select organization_id as id from shopify_connections
        where active and auth_type is not null and not orders_history_done
       union
       select organization_id from bosta_connections where active and history_status in ('not_started', 'running')`,
    );
    return r.rows.map((row) => row.id);
  }

  async listRuns(tenantId: string, limit = 20): Promise<SyncRun[]> {
    const r = await this.deps.pool.query<RunRow>(
      `select id, trigger, status, requested_by, started_at, finished_at, duration_ms, steps, error
         from sync_runs where organization_id = $1
        order by started_at desc limit $2`,
      [tenantId, Math.min(Math.max(limit, 1), 100)],
    );
    return r.rows.map(toRun);
  }

  /**
   * Closes runs left "running" by a server that stopped mid-sync. The sync
   * lock is the truth: a run's row says "running" only while that run holds
   * its business's lock, so a running row whose lock nobody holds is
   * abandoned. Safe with several servers, overlapping ticks and deploys:
   *
   * 1. read the running rows first;
   * 2. then check the lock in `pg_locks`, without taking it (a sync starting
   *    now is never made to wait or skip);
   * 3. close only the rows read in 1, and only if still "running".
   *
   * A run that starts after step 1 has a row not in the list; one that ends
   * in between is no longer "running". So a live run is never closed, and a
   * repeat (or another server doing the same) changes nothing. Touches only
   * `sync_runs`. Returns the ids it closed. `afterRead` is for tests.
   */
  async recoverAbandonedRuns(afterRead?: () => Promise<void>): Promise<string[]> {
    const { pool } = this.deps;
    const lockPool = this.deps.lockPool ?? pool;
    const r = await pool.query<{ id: string; organization_id: string }>(
      `select id, organization_id from sync_runs where status = 'running'`,
    );
    if (r.rows.length === 0) return [];
    await afterRead?.();
    const byTenant = new Map<string, string[]>();
    for (const row of r.rows) byTenant.set(row.organization_id, [...(byTenant.get(row.organization_id) ?? []), row.id]);
    const closed: string[] = [];
    for (const [tenantId, ids] of byTenant) {
      if (await isSyncLockHeld(lockPool, tenantId)) continue; // a live run
      const u = await pool.query<{ id: string }>(
        `update sync_runs
            set status = 'interrupted', finished_at = now(), error = $3,
                duration_ms = (extract(epoch from now() - started_at) * 1000)::int
          where organization_id = $1 and id = any($2::uuid[]) and status = 'running'
          returning id`,
        [tenantId, ids, INTERRUPTED_REASON],
      );
      closed.push(...u.rows.map((row) => row.id));
    }
    return closed;
  }

  /**
   * The sync's state for one business, read in ONE statement: the lock (any
   * server's, from `pg_locks`) and the newest running, completed and
   * interrupted rows. Read-only.
   */
  async observe(tenantId: string): Promise<SyncObservation> {
    const cols = "id, trigger, status, requested_by, started_at, finished_at, duration_ms, steps, error";
    const r = await this.deps.pool.query<RunRow & { kind: "running" | "completed" | "interrupted" | null; held: boolean; elapsed_ms: number | null }>(
      `select h.held, x.*
         from (select ${lockHeldSql("$2")} as held) h
         left join (
           (select 'running' as kind, ${cols}, (extract(epoch from now() - started_at) * 1000)::bigint as elapsed_ms
              from sync_runs where organization_id = $1 and status = 'running'
             order by started_at desc limit 1)
           union all
           (select 'completed', ${cols}, null
              from sync_runs where organization_id = $1 and status in ('success', 'partial', 'failed') and not ${INTERRUPTED_SQL}
             order by started_at desc limit 1)
           union all
           (select 'interrupted', ${cols}, null
              from sync_runs where organization_id = $1 and ${INTERRUPTED_SQL}
             order by started_at desc limit 1)
         ) x on true`,
      [tenantId, syncLockKey(tenantId)],
    );
    const held = r.rows[0]?.held === true;
    const of = (kind: string) => r.rows.find((row) => row.kind === kind);
    const running = of("running");
    const completed = of("completed");
    const interrupted = of("interrupted");
    return observationFrom(held, {
      running: running ? { ...toRun(running), elapsedMs: Number(running.elapsed_ms ?? 0) } : null,
      completed: completed ? toRun(completed) : null,
      interrupted: interrupted ? toRun(interrupted) : null,
    });
  }

  /**
   * The active run and the last completed one, in the older shape (`running`,
   * `last`) that consoles opened before this release still read.
   */
  async status(tenantId: string): Promise<{ running: SyncRun | null; last: SyncRun | null }> {
    const o = await this.observe(tenantId);
    return { running: o.activeRun, last: o.lastCompletedRun };
  }

  /** When this business last finished a full sync, or null (targeted runs do not count). */
  async lastFinishedAt(tenantId: string): Promise<Date | null> {
    const r = await this.deps.pool.query<{ at: Date | null }>(
      `select max(finished_at) as at from sync_runs where organization_id = $1 and ${FULL_RUN_SQL}`,
      [tenantId],
    );
    return r.rows[0]?.at ?? null;
  }
}
