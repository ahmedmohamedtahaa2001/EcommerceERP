import type { FastifyInstance, FastifyReply } from "fastify";

import {
  actorAndTenant,
  principalCan,
  requirePermission,
  requirePrincipal,
  type RequestAuthenticator,
} from "../../platform/auth/context";
import { HealthInputError, type IntegrationHealthCenterService, type RunFilter } from "./center-service";
import type { IntegrationHealthService } from "./service";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STATUSES = ["running", "success", "partial", "failed", "interrupted"] as const;
const TRIGGERS = ["manual", "scheduled", "change", "startup"] as const;

/** A comma-separated list keeping only allowed values; undefined when empty. */
function listOf<T extends string>(raw: unknown, allowed: readonly T[]): T[] | undefined {
  if (typeof raw !== "string" || raw === "") return undefined;
  const values = raw.split(",").filter((v): v is T => (allowed as readonly string[]).includes(v));
  return values.length > 0 ? values : undefined;
}

async function answer<T>(reply: FastifyReply, work: () => Promise<T>): Promise<T | { error: string }> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof HealthInputError) {
      reply.status(400);
      return { error: error.message };
    }
    throw error;
  }
}

/**
 * Read-only: whether the Shopify and Bosta links are working, and what is stuck.
 *
 * - `GET /v1/integrations/health`            the first, compact health read (kept for older consoles)
 * - `GET /v1/integrations/health/overview`   Health Center: connections, sync, freshness, issues
 * - `GET /v1/integrations/health/items`      every record that is not in step
 * - `GET /v1/integrations/health/runs`       sync history, filtered and keyset paged on the server
 * - `GET /v1/integrations/health/runs/:id`   one run with every step
 * - `GET /v1/integrations/health/metrics`    runs per day, durations, step failures over a range
 *
 * The Health Center routes need `orders:read`, the same as sync runs (their
 * row security); webhook counts need `settings:write` (`settings:manage`)
 * and come back null without it. The dead-letter queue is not reported
 * (nothing writes to it, so an empty count would prove nothing).
 */
export function registerIntegrationHealthRoutes(
  app: FastifyInstance,
  options: { health: IntegrationHealthService; center?: IntegrationHealthCenterService | undefined; requestAuth: RequestAuthenticator },
): void {
  const { requestAuth } = options;
  app.get(
    "/v1/integrations/health",
    { preHandler: requirePermission(requestAuth, "settings:read") },
    async (request) => {
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      return options.health.read(tenantId);
    },
  );

  const center = options.center;
  if (!center) return;

  app.get(
    "/v1/integrations/health/overview",
    { preHandler: requirePermission(requestAuth, "orders:read") },
    async (request) => {
      const principal = requirePrincipal(request);
      const { tenantId } = actorAndTenant(principal);
      // Webhook counts need settings:write from the caller itself (API keys have no user for row security).
      return center.overview(tenantId, principalCan(principal, "settings:write"));
    },
  );

  app.get("/v1/integrations/health/items", { preHandler: requirePermission(requestAuth, "orders:read") }, async (request, reply) => {
    const principal = requirePrincipal(request);
    const { provider, limit, view } = request.query as { provider?: string; limit?: string; view?: string };
    if (provider !== undefined && provider !== "shopify" && provider !== "bosta") {
      reply.status(400);
      return { error: "Unknown provider." };
    }
    return center.items(actorAndTenant(principal).tenantId, { provider, limit: Number(limit) || undefined, withoutOwnLists: view === "records" }, principalCan(principal, "settings:write"));
  });

  app.get(
    "/v1/integrations/health/runs",
    { preHandler: requirePermission(requestAuth, "orders:read") },
    async (request, reply) => {
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      const q = request.query as Record<string, string | undefined>;
      const status = listOf(q.status, STATUSES);
      const trigger = listOf(q.trigger, TRIGGERS);
      const filter: RunFilter = {
        ...(q.from ? { from: q.from } : {}),
        ...(q.to ? { to: q.to } : {}),
        ...(q.tz ? { tz: q.tz } : {}),
        ...(status ? { status } : {}),
        ...(trigger ? { trigger } : {}),
        ...(q.provider === "shopify" || q.provider === "bosta" ? { provider: q.provider } : {}),
        ...(q.cursor ? { cursor: q.cursor } : {}),
        ...(q.limit && Number.isFinite(Number(q.limit)) ? { limit: Number(q.limit) } : {}),
      };
      return answer(reply, () => center.runs(tenantId, filter));
    },
  );

  app.get(
    "/v1/integrations/health/runs/:id",
    { preHandler: requirePermission(requestAuth, "orders:read") },
    async (request, reply) => {
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      const { id } = request.params as { id: string };
      const run = UUID_PATTERN.test(id) ? await center.run(tenantId, id) : null;
      if (!run) {
        reply.status(404);
        return { error: "no sync run with that id" };
      }
      return { run };
    },
  );

  app.get(
    "/v1/integrations/health/metrics",
    { preHandler: requirePermission(requestAuth, "orders:read") },
    async (request, reply) => {
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      const q = request.query as Record<string, string | undefined>;
      return answer(reply, () =>
        center.metrics(tenantId, {
          ...(q.from ? { from: q.from } : {}),
          ...(q.to ? { to: q.to } : {}),
          ...(q.tz ? { tz: q.tz } : {}),
        }),
      );
    },
  );
}
