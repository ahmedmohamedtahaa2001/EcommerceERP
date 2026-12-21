import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import {
  actorAndTenant,
  requireMember,
  requirePermission,
  requirePrincipal,
  type RequestAuthenticator,
} from "../../platform/auth/context";
import { activityIdOf, resourceOf, type ActivityRecorder } from "../../platform/audit/activity";
import { recordAudit } from "../../platform/audit/record";
import type { AuditWriter } from "../../platform/audit/types";
import type { EventBus, SystemEvent } from "../../../infrastructure/realtime/event-bus";
import type { SyncScheduler } from "./scheduler";
import type { SyncStatusResponse } from "@saturn/contracts";

import type { SyncObservation, SyncService } from "./sync-service";

export interface SyncWiring {
  service: SyncService;
  scheduler: SyncScheduler;
  events: EventBus;
  activity: ActivityRecorder;
}

const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Routes whose writes are not business changes (or are the sync itself), so
 * they neither trigger a sync nor need a request-level activity row.
 */
const NOT_A_CHANGE = [
  /^\/v1\/auth\//,
  /^\/v1\/sync\//,
  /^\/v1\/events\//,
  /^\/v1\/webhooks\//,
  // Keeping a work lock alive changes nothing anyone else needs to refetch.
  /^\/v1\/work-locks\/heartbeat$/,
  /^\/v1\/integrations\/shopify\/(product-sync|stock\/sync|orders\/backfill)$/,
];

/** API areas whose changes must reach Shopify/Bosta, so they trigger a sync. */
const SYNCED_AREAS = new Set([
  "products",
  "catalog",
  "variants",
  "bundles",
  "inventory",
  "stock",
  "locations",
  "orders",
  "bulk",
  "returns",
  "purchase-orders",
  "receiving",
  "customers",
]);

/**
 * Registers the whole-system sync API and the change pipeline:
 *
 * - `POST /v1/sync/run`     run everything now (products, stock, orders, deliveries)
 * - `GET  /v1/sync/status`  running run, last run, next scheduled run
 * - `GET  /v1/sync/runs`    recent runs with per-step results
 * - `GET  /v1/events/stream` live events for the console (server-sent events)
 *
 * The change pipeline itself is `changeTracker`, registered by `buildApp`.
 */
/**
 * The change pipeline, run after every response: for each successful change
 * it records who did what (activity trail), tells every connected console
 * what changed, and — for areas that also live in Shopify/Bosta — asks for a
 * sync soon. Registered at the top of the app so it covers every route.
 */
export function changeTracker(sync: SyncWiring) {
  const { scheduler, events, activity } = sync;
  return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    if (!MUTATING.has(request.method) || reply.statusCode >= 400) return;
    const route = (request.routeOptions?.url as string | undefined) ?? null;
    if (!route) return;
    // A verified webhook (new Shopify order, Bosta status…) changed data:
    // refresh every console of that business. No user, so no activity row
    // here — the webhook handlers audit what they did themselves.
    const webhookTenant = (request.params as { tenantId?: unknown } | undefined)?.tenantId;
    if (route.startsWith("/v1/webhooks/") && typeof webhookTenant === "string" && UUID.test(webhookTenant)) {
      events.changed(webhookTenant, route.includes("/shopify/") ? "orders" : "shipments", null);
      return;
    }
    if (NOT_A_CHANGE.some((re) => re.test(route))) return;
    const principal = request.principal;
    if (!principal) return;
    let tenantId: string;
    let actorId: string;
    try {
      const who = actorAndTenant(principal);
      tenantId = who.tenantId;
      actorId = who.actor.id;
    } catch {
      return;
    }
    const resource = resourceOf(route);
    activity.record({
      tenantId,
      actorType: principal.kind === "user" ? "user" : "api_key",
      actorId,
      method: request.method,
      route,
      objectId: activityIdOf(request.params),
      statusCode: reply.statusCode,
      durationMs: Math.round(reply.elapsedTime),
      ip: request.ip ?? null,
    });
    events.changed(tenantId, resource, principal.kind === "user" ? actorId : null);
    if (SYNCED_AREAS.has(resource)) {
      scheduler.requestSoon(tenantId, principal.kind === "user" ? actorId : null);
    }
  };
}

export function registerSyncRoutes(
  app: FastifyInstance,
  options: { requestAuth: RequestAuthenticator; audit: AuditWriter; sync: SyncWiring },
): void {
  const { requestAuth, audit } = options;
  const { service, scheduler, events } = options.sync;

  /**
   * Idempotency: safe to repeat. While a run is going, further calls join it
   * ("already-running") instead of starting another; one business never has
   * two runs at once (advisory lock in SyncService).
   */
  app.post(
    "/v1/sync/run",
    { preHandler: requirePermission(requestAuth, "orders:write") },
    async (request, reply) => {
      const { actor, tenantId } = actorAndTenant(requirePrincipal(request));
      const requestedBy = actor.kind === "user" ? actor.id : null;
      await recordAudit(request, audit, {
        action: "sync.requested",
        objectType: "sync",
        objectId: tenantId,
      });
      if (scheduler.isRunning(tenantId)) {
        reply.status(202);
        return { started: false, reason: "already-running", ...(await service.status(tenantId)) };
      }
      // Answer right away; the console follows progress through the event stream.
      void scheduler.runNow(tenantId, "manual", requestedBy);
      reply.status(202);
      return { started: true };
    },
  );

  app.get(
    "/v1/sync/status",
    { preHandler: requirePermission(requestAuth, "orders:read") },
    async (request) => {
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      const [o, connections, nextScheduledAt] = await Promise.all([
        service.observe(tenantId),
        service.connections(tenantId),
        scheduler.nextScheduledAt(tenantId),
      ]);
      return syncStatusBody(o, connections, nextScheduledAt, scheduler.isRunning(tenantId));
    },
  );

  app.get(
    "/v1/sync/runs",
    { preHandler: requirePermission(requestAuth, "orders:read") },
    async (request) => {
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      const limit = Number((request.query as { limit?: string }).limit ?? 20);
      return { runs: await service.listRuns(tenantId, Number.isFinite(limit) ? limit : 20) };
    },
  );

  /**
   * Server-sent events for one signed-in console. Uses the normal bearer
   * token (the console reads it with fetch streaming, so the token never
   * goes into a URL). A heartbeat every 25 s keeps proxies from closing it.
   */
  app.get(
    "/v1/events/stream",
    // Only area names ("orders changed"), no records: every member's screens refresh.
    { preHandler: requireMember(requestAuth) },
    async (request: FastifyRequest, reply) => {
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      reply.hijack();
      const res = reply.raw;
      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
        "x-accel-buffering": "no",
      });
      const send = (event: SystemEvent | { type: "hello"; at: string }) => {
        res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      };
      send({ type: "hello", at: new Date().toISOString() });
      const unsubscribe = events.subscribe(tenantId, send);
      const heartbeat = setInterval(() => res.write(`: ping\n\n`), 25_000);
      heartbeat.unref();
      const close = () => {
        clearInterval(heartbeat);
        unsubscribe();
      };
      request.raw.on("close", close);
      res.on("error", close);
    },
  );
}

/**
 * The `GET /v1/sync/status` body (contract: `syncStatusResponseSchema`).
 * The lock (any server) is the truth for "in progress"; this server's own
 * flag only covers the moment before its new run has taken the lock.
 * `running`/`last` repeat the new fields for consoles opened before them.
 */
export function syncStatusBody(
  o: SyncObservation,
  connections: SyncStatusResponse["connections"],
  nextScheduledAt: string | null,
  startingHere: boolean,
): SyncStatusResponse {
  return {
    activeRun: o.activeRun,
    lastCompletedRun: o.lastCompletedRun,
    lastInterruption: o.lastInterruption,
    inProgress: o.lockHeld || o.activeRun !== null || startingHere,
    connections,
    nextScheduledAt,
    running: o.activeRun,
    last: o.lastCompletedRun,
  };
}
