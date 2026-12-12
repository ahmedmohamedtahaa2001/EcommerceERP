import type { FastifyInstance } from "fastify";

import { recordAudit } from "../../platform/audit/record";
import type { AuditWriter } from "../../platform/audit/types";
import { actorAndTenant, requirePermission, requirePrincipal, userCan, type RequestAuthenticator } from "../../platform/auth/context";
import { isWorkLockType, WorkLockError, type WorkLockService } from "./service";

/**
 * "I'm working on this": start / keep alive (heartbeat) / stop work on a
 * ticket, problem or COD task, and the list of who is on what right now.
 * Only people hold locks; a manager (users:write) may take an item over.
 */
export function registerWorkLockRoutes(
  app: FastifyInstance,
  options: { workLocks: WorkLockService; requestAuth: RequestAuthenticator; audit: AuditWriter },
): void {
  const { workLocks, requestAuth, audit } = options;
  const read = { preHandler: requirePermission(requestAuth, "orders:read") };
  const write = { preHandler: requirePermission(requestAuth, "orders:write") };

  const person = (request: Parameters<typeof requirePrincipal>[0]) => {
    const principal = requirePrincipal(request);
    if (principal.kind !== "user") {
      throw new WorkLockError("Only people can work on an item; API keys can't hold it.", 403);
    }
    return { user: principal.user, tenantId: actorAndTenant(principal).tenantId };
  };

  app.get("/v1/work-locks", read, async (request) => {
    const { tenantId } = actorAndTenant(requirePrincipal(request));
    const { type } = (request.query ?? {}) as { type?: string };
    return { locks: await workLocks.list(tenantId, type) };
  });

  /**
   * Keeps the caller's locks alive (the screen calls it every ~40s). Not a
   * change: other consoles aren't told about it. Answers the items still held.
   */
  app.post("/v1/work-locks/heartbeat", write, async (request) => {
    const { user, tenantId } = person(request);
    const { items } = (request.body ?? {}) as { items?: unknown };
    if (!Array.isArray(items) || items.length > 200) {
      throw new WorkLockError("items must be a list of up to 200 { type, id }.");
    }
    return { held: await workLocks.heartbeat(tenantId, user.id, items as { type: unknown; id: unknown }[]) };
  });

  /** Start working (or re-confirm). `force` takes it over (managers). */
  app.post("/v1/work-locks/:type/:id", write, async (request) => {
    const { user, tenantId } = person(request);
    const { type, id } = request.params as { type: string; id: string };
    const force = (request.body as { force?: unknown } | undefined)?.force === true;
    if (force && !userCan(user, "users:write")) {
      throw new WorkLockError("Only a manager can take over someone else's item.", 403);
    }
    const before = force && isWorkLockType(type) ? await workLocks.heldByOther(tenantId, user.id, type, id) : null;
    const lock = await workLocks.claim(tenantId, user.id, type, id, { force });
    await recordAudit(request, audit, {
      action: before ? "work_lock.taken_over" : "work_lock.started",
      objectType: type,
      objectId: id,
      ...(before ? { before } : {}),
      after: lock,
    });
    return lock;
  });

  /** Stop working on it. */
  app.delete("/v1/work-locks/:type/:id", write, async (request) => {
    const { user, tenantId } = person(request);
    const { type, id } = request.params as { type: string; id: string };
    const result = await workLocks.release(tenantId, user.id, type, id);
    if (result.released) {
      await recordAudit(request, audit, { action: "work_lock.stopped", objectType: type, objectId: id });
    }
    return result;
  });
}
