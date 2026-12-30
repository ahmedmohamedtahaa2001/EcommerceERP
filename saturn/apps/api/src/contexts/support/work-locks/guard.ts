import type { FastifyInstance, FastifyRequest, preHandlerHookHandler } from "fastify";

import type { WorkLockService, WorkLockType } from "./service";

/**
 * Every route that changes a lockable item, and where its id is. A person
 * calling one of these on an item someone else is working on gets 409
 * ("Sara is working on this"). API keys (automations, customer replies
 * coming in from a channel) are not blocked: they aren't a second person.
 */
export const GUARDED_ROUTES: Record<string, { type: WorkLockType; param: string }> = {
  "POST /v1/support/tickets/:id/status": { type: "ticket", param: "id" },
  "POST /v1/support/tickets/:id/priority": { type: "ticket", param: "id" },
  "POST /v1/tickets/:id/assign": { type: "ticket", param: "id" },
  "POST /v1/tickets/:id/reply": { type: "ticket", param: "id" },
  "POST /v1/exceptions/:id/assign": { type: "exception", param: "id" },
  "POST /v1/exceptions/:id/waiting": { type: "exception", param: "id" },
  "POST /v1/exceptions/:id/resolve": { type: "exception", param: "id" },
  "POST /v1/cod-tasks/:id/attempt": { type: "cod_task", param: "id" },
  "POST /v1/confirmations/:taskId/send": { type: "cod_task", param: "taskId" },
  "POST /v1/confirmations/:taskId/resolve": { type: "cod_task", param: "taskId" },
  "POST /v1/confirmations/:taskId/assign": { type: "cod_task", param: "taskId" },
  "POST /v1/confirmations/:taskId/calls": { type: "cod_task", param: "taskId" },
  "POST /v1/confirmations/:taskId/reply": { type: "cod_task", param: "taskId" },
};

/**
 * Adds the lock check to every guarded route as it is registered. It runs
 * after the route's own `requirePermission`, so the caller is known. Must be
 * installed before the routes are registered.
 */
export function installWorkLockGuard(app: FastifyInstance, workLocks: WorkLockService): void {
  app.addHook("onRoute", (route) => {
    const methods = Array.isArray(route.method) ? route.method : [route.method];
    const target = methods.map((m) => GUARDED_ROUTES[`${m} ${route.url}`]).find(Boolean);
    if (!target) return;
    const guard: preHandlerHookHandler = async function (request: FastifyRequest) {
      const principal = request.principal;
      if (principal?.kind !== "user" || !principal.user.tenantId) return;
      const id = (request.params as Record<string, unknown> | undefined)?.[target.param];
      if (typeof id !== "string") return;
      await workLocks.assertFree(principal.user.tenantId, principal.user.id, target.type, id);
    };
    const existing = route.preHandler;
    route.preHandler = existing === undefined ? [guard] : [...(Array.isArray(existing) ? existing : [existing]), guard];
  });
}
