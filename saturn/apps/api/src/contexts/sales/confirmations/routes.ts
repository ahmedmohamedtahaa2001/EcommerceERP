import type { FastifyInstance } from "fastify";

import { recordAudit } from "../../platform/audit/record";
import type { AuditWriter } from "../../platform/audit/types";
import {
  actorAndTenant,
  requirePermission,
  requirePrincipal,
  type RequestAuthenticator,
} from "../../platform/auth/context";
import { resolveRange } from "../../finance/finance/service";
import type { ConfirmationService } from "./service";
import type { WorkLockService } from "../../support/work-locks/service";

const MAX_BULK = 200;

export function registerConfirmationRoutes(
  app: FastifyInstance,
  options: {
    confirmations: ConfirmationService;
    requestAuth: RequestAuthenticator;
    audit: AuditWriter;
    /** Skips, in bulk sends, tasks someone else is working on. */
    workLocks?: WorkLockService;
  },
): void {
  const { confirmations, requestAuth, audit, workLocks } = options;
  const read = { preHandler: requirePermission(requestAuth, "orders:read") };
  const write = { preHandler: requirePermission(requestAuth, "orders:write") };

  /** Orders waiting for the customer's confirmation (oldest first), or answered ones. */
  app.get("/v1/confirmations", read, async (request) => {
    const { tenantId } = actorAndTenant(requirePrincipal(request));
    const { view } = (request.query ?? {}) as { view?: string };
    return { confirmations: await confirmations.list(tenantId, view === "resolved" ? "resolved" : "open") };
  });

  app.post("/v1/confirmations/:taskId/send", write, async (request) => {
    const { tenantId } = actorAndTenant(requirePrincipal(request));
    const { taskId } = request.params as { taskId: string };
    const sent = await confirmations.send(tenantId, taskId);
    await recordAudit(request, audit, {
      action: "confirmation.sent",
      objectType: "cod_task",
      objectId: taskId,
      after: sent,
    });
    return sent;
  });

  /** Sends the request to many customers at once; one failure doesn't stop the rest. */
  app.post("/v1/confirmations/bulk-send", write, async (request, reply) => {
    const principal = requirePrincipal(request);
    const { actor, tenantId } = actorAndTenant(principal);
    const { taskIds } = (request.body ?? {}) as { taskIds?: unknown };
    if (!Array.isArray(taskIds) || taskIds.length === 0 || taskIds.length > MAX_BULK
        || !taskIds.every((id) => typeof id === "string")) {
      reply.status(422);
      return { error: `taskIds must be a list of 1 to ${MAX_BULK} task ids.` };
    }
    const results: { taskId: string; sent: boolean; error?: string }[] = [];
    for (const taskId of taskIds as string[]) {
      try {
        const holder = workLocks && actor.kind === "user"
          ? await workLocks.heldByOther(tenantId, actor.id, "cod_task", taskId)
          : null;
        if (holder) {
          results.push({ taskId, sent: false, error: `${holder.userName} is working on this right now.` });
          continue;
        }
        await confirmations.send(tenantId, taskId);
        results.push({ taskId, sent: true });
      } catch (error) {
        results.push({ taskId, sent: false, error: (error as Error).message });
      }
    }
    await recordAudit(request, audit, {
      action: "confirmation.bulk_sent",
      objectType: "cod_task",
      objectId: null,
      after: { sent: results.filter((r) => r.sent).length, failed: results.filter((r) => !r.sent).length },
    });
    return { results };
  });

  /** A person records the answer (e.g. after a call); moves the order. */
  app.post("/v1/confirmations/:taskId/resolve", write, async (request) => {
    const { actor, tenantId } = actorAndTenant(requirePrincipal(request));
    const { taskId } = request.params as { taskId: string };
    const { outcome, note } = (request.body ?? {}) as { outcome?: unknown; note?: unknown };
    const result = await confirmations.resolve(tenantId, taskId, outcome, {
      source: "agent",
      actor: { type: actor.kind === "user" ? "user" : "api_key", id: actor.id },
      ...(typeof note === "string" && note.trim() ? { response: note.trim().slice(0, 500) } : {}),
    });
    await recordAudit(request, audit, {
      action: "confirmation.resolved",
      objectType: "cod_task",
      objectId: taskId,
      after: result,
    });
    return result;
  });

  /** The customer's reply text (from the messaging channel, or entered for them). */
  app.post("/v1/confirmations/:taskId/reply", write, async (request) => {
    const { tenantId } = actorAndTenant(requirePrincipal(request));
    const { taskId } = request.params as { taskId: string };
    const { text } = (request.body ?? {}) as { text?: unknown };
    const result = await confirmations.reply(tenantId, taskId, text);
    await recordAudit(request, audit, {
      action: "confirmation.customer_replied",
      objectType: "cod_task",
      objectId: taskId,
      after: result,
    });
    return result;
  });

  app.get(
    "/v1/reports/confirmations",
    { preHandler: requirePermission(requestAuth, "reports:read") },
    async (request) => {
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      const { from, to } = (request.query ?? {}) as { from?: unknown; to?: unknown };
      return confirmations.report(tenantId, resolveRange(from, to));
    },
  );
}
