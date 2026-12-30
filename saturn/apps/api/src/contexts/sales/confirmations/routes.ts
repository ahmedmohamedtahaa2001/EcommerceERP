import type { FastifyInstance } from "fastify";

import { recordAudit } from "../../platform/audit/record";
import type { AuditWriter } from "../../platform/audit/types";
import {
  actorAndTenant,
  principalCan, requirePermission,
  requirePrincipal,
  userCan,
  type RequestAuthenticator,
} from "../../platform/auth/context";
import { CALL_RESULTS, callbackProblem, CANCEL_REASONS, isCancelReason, type CallResult } from "@saturn/domain";
import { resolveRange } from "../../finance/finance/service";
import { askerOf } from "../orders/cancellation-routes";
import { CodError } from "../risk/service";
import { QUEUE_FILTERS, type CallQueueService, type QueueFilter } from "./queue-service";
import type { ConfirmationService } from "./service";
import type { WorkLockService } from "../../support/work-locks/service";

const MAX_BULK = 200;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const uuid = (value: unknown, name: string): string => {
  if (typeof value !== "string" || !UUID.test(value)) throw new CodError(`${name} must be an id.`);
  return value;
};

export const ASK_BY_MESSAGE = "confirmations.ask_by_message";

export function registerConfirmationRoutes(
  app: FastifyInstance,
  options: {
    confirmations: ConfirmationService;
    queue: CallQueueService;
    requestAuth: RequestAuthenticator;
    audit: AuditWriter;
    /** Skips, in bulk sends, tasks someone else is working on. */
    workLocks?: WorkLockService;
    settings?: {
      get<T>(tenantId: string, key: string, fallback: T): Promise<T>;
      set<T>(tenantId: string, key: string, value: T): Promise<T>;
    };
  },
): void {
  const { confirmations, queue, requestAuth, audit, workLocks, settings } = options;
  const read = { preHandler: requirePermission(requestAuth, "orders:read") };
  const write = { preHandler: requirePermission(requestAuth, "orders:write") };

  if (settings) {
    const manage = { preHandler: requirePermission(requestAuth, "settings:write") };
    /** Whether the customer is also offered another day, and asked why they cancel. */
    app.get("/v1/confirmations/message-options", manage, async (request) =>
      settings.get(actorAndTenant(requirePrincipal(request)).tenantId, ASK_BY_MESSAGE, { enabled: false }));
    app.put("/v1/confirmations/message-options", manage, async (request) => {
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      const after = { enabled: ((request.body ?? {}) as { enabled?: unknown }).enabled === true };
      const before = await settings.get(tenantId, ASK_BY_MESSAGE, { enabled: false });
      await settings.set(tenantId, ASK_BY_MESSAGE, after);
      await recordAudit(request, audit, { action: "confirmations.message_options_changed", objectType: "setting", objectId: ASK_BY_MESSAGE, before, after });
      return after;
    });
  }

  /** Orders waiting for the customer's confirmation (oldest first), or answered ones. */
  app.get("/v1/confirmations", read, async (request) => {
    const { tenantId } = actorAndTenant(requirePrincipal(request));
    const { view } = (request.query ?? {}) as { view?: string };
    return { confirmations: await confirmations.list(tenantId, view === "resolved" ? "resolved" : "open") };
  });

  /** The call queue: open confirmations by filter, with a count for each. */
  app.get("/v1/confirmations/queue", read, async (request) => {
    const { actor, tenantId } = actorAndTenant(requirePrincipal(request));
    const query = (request.query ?? {}) as Record<string, string | undefined>;
    const filter = query.filter ?? "all";
    if (!(QUEUE_FILTERS as readonly string[]).includes(filter)) throw new CodError(`filter must be one of: ${QUEUE_FILTERS.join(", ")}.`);
    const page = Math.min(1000, Math.max(1, Math.trunc(Number(query.page)) || 1));
    const pageSize = Math.min(100, Math.max(1, Math.trunc(Number(query.pageSize)) || 25));
    const result = await queue.list(tenantId, actor.kind === "user" ? actor.id : null,
      { filter: filter as QueueFilter, page, pageSize, ...(typeof query.q === "string" ? { q: query.q.replaceAll("\0", "").slice(0, 100) } : {}) });
    return { ...result, page, pageSize };
  });

  /** People who may be given customers to call. */
  app.get("/v1/confirmations/callers", read, async (request) => {
    const { tenantId } = actorAndTenant(requirePrincipal(request));
    return { callers: await queue.callers(tenantId) };
  });

  app.get("/v1/confirmations/:taskId/calls", read, async (request) => {
    const principal = requirePrincipal(request);
    const { tenantId } = actorAndTenant(principal);
    const taskId = uuid((request.params as { taskId: string }).taskId, "taskId");
    const [calls, buyer] = await Promise.all([
      queue.calls(tenantId, taskId),
      principalCan(principal, "customers:read") ? queue.buyer(tenantId, taskId) : null,
    ]);
    return { calls, buyer };
  });

  /** "Give me the next customer to call." Null when nobody is left. */
  app.post("/v1/confirmations/next", write, async (request) => {
    const { actor, tenantId } = actorAndTenant(requirePrincipal(request));
    if (actor.kind !== "user") throw new CodError("Only a signed-in person can take a customer to call.", 403);
    const taskId = await queue.takeNext(tenantId, actor.id);
    if (!taskId) return { task: null };
    const { rows } = await queue.list(tenantId, actor.id, { filter: "all", page: 1, pageSize: 1, taskId });
    await recordAudit(request, audit, { action: "confirmation.taken", objectType: "cod_task", objectId: taskId, after: { assignedTo: actor.id } });
    return { task: rows[0] ?? null };
  });

  /** Take, give back, or (managers) move a customer to someone else. */
  app.post("/v1/confirmations/:taskId/assign", write, async (request) => {
    const principal = requirePrincipal(request);
    const { actor, tenantId } = actorAndTenant(principal);
    const taskId = uuid((request.params as { taskId: string }).taskId, "taskId");
    const body = (request.body ?? {}) as { to?: unknown; from?: unknown };
    const person = (value: unknown, name: string) => (value === null || value === undefined ? null : uuid(value, name));
    const result = await queue.assign(tenantId, taskId, {
      to: person(body.to, "to"),
      from: person(body.from, "from"),
      by: actor.kind === "user" ? actor.id : null,
      manager: principal.kind === "user" && userCan(principal.user, "users:write"),
    });
    await recordAudit(request, audit, {
      action: "confirmation.assigned", objectType: "cod_task", objectId: taskId,
      before: { assignedTo: result.from }, after: { assignedTo: result.to },
    });
    return result;
  });

  /** Records how a call ended; plans the next one, or moves the order. */
  app.post("/v1/confirmations/:taskId/calls", write, async (request) => {
    const { actor, tenantId } = actorAndTenant(requirePrincipal(request));
    const taskId = uuid((request.params as { taskId: string }).taskId, "taskId");
    const body = (request.body ?? {}) as Record<string, unknown>;
    if (!(CALL_RESULTS as readonly unknown[]).includes(body.result)) throw new CodError(`result must be one of: ${CALL_RESULTS.join(", ")}.`);
    const result = body.result as CallResult;
    const note = typeof body.note === "string" ? body.note.replaceAll("\0", "").trim().slice(0, 500) : "";
    if (result === "cancelled") {
      if (!isCancelReason(body.cancelReason)) throw new CodError(`cancelReason must be one of: ${CANCEL_REASONS.join(", ")}.`);
      if (body.cancelReason === "other" && !note) throw new CodError("Write the reason in the note.");
    }
    if (result === "changed" && !note) throw new CodError("Write what the customer wants to change.");
    let callbackAt: Date | null = null;
    if (result === "call_back") {
      callbackAt = typeof body.callbackAt === "string" ? new Date(body.callbackAt) : null;
      const problem = callbackProblem(callbackAt, new Date());
      if (problem) throw new CodError(problem);
    }
    const saved = await confirmations.answer(tenantId, taskId, {
      result, callbackAt, source: "agent",
      actor: { type: actor.kind === "user" ? "user" : "api_key", id: actor.id }, asker: askerOf(requirePrincipal(request)),
      ...(note ? { response: note } : {}),
      ...(result === "cancelled" ? { cancelReason: body.cancelReason as (typeof CANCEL_REASONS)[number] } : {}),
      ...(body.requestId !== undefined ? { requestId: uuid(body.requestId, "requestId") } : {}),
    });
    await recordAudit(request, audit, {
      action: "confirmation.call_recorded", objectType: "cod_task", objectId: taskId,
      after: { ...saved, ...(result === "cancelled" ? { cancelReason: body.cancelReason } : {}) },
    });
    return saved;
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
      asker: askerOf(requirePrincipal(request)),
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
    const result = await confirmations.reply(tenantId, taskId, text, askerOf(requirePrincipal(request)));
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
