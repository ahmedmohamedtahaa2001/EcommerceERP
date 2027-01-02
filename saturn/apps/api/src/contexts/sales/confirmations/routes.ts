import type { FastifyInstance } from "fastify";

import { writeAudit } from "../../platform/audit/pg";
import { recordAudit } from "../../platform/audit/record";
import type { AuditWriter } from "../../platform/audit/types";
import {
  actorAndTenant,
  principalCan, requirePermission,
  requirePrincipal,
  userCan,
  type Principal,
  type RequestAuthenticator,
} from "../../platform/auth/context";
import { CALL_RESULTS, callbackProblem, CANCEL_REASONS, isCancelReason, queueRulesProblem, type CallResult, type MoveHow, type QueueRules } from "@saturn/domain";
import { resolveRange } from "../../finance/finance/service";
import { askerOf } from "../orders/cancellation-routes";
import { CodError } from "../risk/service";
import { QUEUE_FILTERS, QUEUE_RULES, type CallQueueService, type QueueFilter } from "./queue-service";
import type { ConfirmationService } from "./service";
import type { WorkLockService } from "../../support/work-locks/service";

const MAX_BULK = 200;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const uuid = (value: unknown, name: string): string => {
  if (typeof value !== "string" || !UUID.test(value)) throw new CodError(`${name} must be an id.`);
  return value.toLowerCase();
};

/** Who leads the callers: runs the team, or decides on cancellations. */
const leadsCallers = (p: Principal) => p.kind === "user" && (userCan(p.user, "users:write") || userCan(p.user, "orders:approve_cancel"));
const ids = (value: unknown, name: string, max: number): string[] => {
  if (!Array.isArray(value) || value.length === 0 || value.length > max) throw new CodError(`${name} must be a list of 1 to ${max} ids.`);
  return value.map((v) => uuid(v, name));
};
/** The record is saved with the change or not at all. */
const inside = (c: Parameters<typeof writeAudit>[0]) => ({ record: (entry: Parameters<typeof writeAudit>[1]) => writeAudit(c, entry) });
const pageOf = (query: Record<string, unknown>, size: number) => ({
  page: Math.min(1000, Math.max(1, Math.trunc(Number(query.page)) || 1)),
  pageSize: Math.min(100, Math.max(1, Math.trunc(Number(query.pageSize)) || size)),
});
const words = (value: unknown) => (typeof value === "string" ? value.replaceAll("\0", "").slice(0, 100) : "");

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

    /** How often to try, and when untouched customers go back to everyone. */
    app.get("/v1/confirmations/rules", read, async (request) => queue.rules(actorAndTenant(requirePrincipal(request)).tenantId));
    app.put("/v1/confirmations/rules", manage, async (request) => {
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      const body = (request.body ?? {}) as Partial<QueueRules>;
      const after = { maxTries: body.maxTries, giveBackAfterHours: body.giveBackAfterHours ?? null };
      const problem = queueRulesProblem(after);
      if (problem) throw new CodError(problem);
      const before = await queue.rules(tenantId);
      await settings.set(tenantId, QUEUE_RULES, after);
      await recordAudit(request, audit, { action: "confirmations.rules_changed", objectType: "setting", objectId: QUEUE_RULES, before, after });
      return after;
    });
  }

  /** Who has what and who is behind. Who doesn't lead the callers sees only their own line. */
  app.get("/v1/confirmations/team", read, async (request) => {
    const principal = requirePrincipal(request);
    const { actor, tenantId } = actorAndTenant(principal);
    const all = actor.kind === "user" ? leadsCallers(principal) : principalCan(principal, "reports:read");
    if (!all && actor.kind !== "user") throw new CodError("This key may not read reports.", 403);
    return queue.team(tenantId, all ? null : actor.id);
  });

  /** Moves many customers at once; `preview` only says what would happen. */
  app.post("/v1/confirmations/move", write, async (request) => {
    const principal = requirePrincipal(request);
    const { tenantId } = actorAndTenant(principal);
    if (!leadsCallers(principal)) throw new CodError("Only a manager can move customers.", 403);
    const body = (request.body ?? {}) as Record<string, unknown>;
    const kind = body.how;
    if (kind !== "all" && kind !== "count" && kind !== "balance") throw new CodError("how must be all, count or balance.");
    const { count } = body;
    if (kind === "count" && !(typeof count === "number" && Number.isInteger(count) && count >= 1 && count <= 10_000)) throw new CodError("count must be a whole number, 1 or more.");
    const preview = body.preview === true;
    if (!preview && (typeof body.seen !== "string" || body.seen === "")) throw new CodError("Look at the result first, and send its seen back.");
    const { moved: _orders, ...result } = await queue.move(tenantId, {
      from: body.from === null || body.from === undefined ? null : uuid(body.from, "from"),
      to: ids(body.to, "to", 50),
      ...(body.taskIds === undefined ? {} : { taskIds: ids(body.taskIds, "taskIds", MAX_BULK) }),
      how: (kind === "count" ? { kind, count } : { kind }) as MoveHow,
      started: body.started !== false, preview,
      ...(preview ? {} : { seen: body.seen as string }),
    }, (c, done) => recordAudit(request, inside(c), {
      action: "confirmation.moved_many", objectType: "cod_task", objectId: null,
      before: { from: body.taskIds ? "chosen" : (body.from ?? null), customers: done.total }, after: { to: body.to, how: kind, customers: done.customers, moved: done.moved },
    }));
    return result;
  });

  /** Orders waiting for the customer's confirmation (oldest first), or answered ones. */
  app.get("/v1/confirmations", read, async (request) => {
    const { tenantId } = actorAndTenant(requirePrincipal(request));
    const query = (request.query ?? {}) as Record<string, unknown>;
    const page = pageOf(query, 100);
    const { rows, total } = await confirmations.list(tenantId, query.view === "resolved" ? "resolved" : "open", {
      ...page, q: words(query.q),
      ...(typeof query.outcome === "string" && query.outcome ? { outcome: words(query.outcome) } : {}),
      ...(query.by ? { by: uuid(query.by, "by") } : {}),
    });
    return { confirmations: rows, total, ...page };
  });

  /** The call queue: open confirmations by filter, with a count for each. */
  app.get("/v1/confirmations/queue", read, async (request) => {
    const principal = requirePrincipal(request);
    const { actor, tenantId } = actorAndTenant(principal);
    const query = (request.query ?? {}) as Record<string, string | undefined>;
    const filter = query.filter ?? "all";
    if (!(QUEUE_FILTERS as readonly string[]).includes(filter)) throw new CodError(`filter must be one of: ${QUEUE_FILTERS.join(", ")}.`);
    const { page, pageSize } = pageOf(query, 25);
    const one = (name: "result" | "governorate") => (typeof query[name] === "string" && query[name] ? { [name]: words(query[name]) } : {});
    const result = await queue.list(tenantId, actor.kind === "user" ? actor.id : null,
      { filter: filter as QueueFilter, page, pageSize, q: words(query.q), people: principalCan(principal, "customers:read"), ...(query.taskId ? { taskId: uuid(query.taskId, "taskId") } : {}), ...one("result"), ...one("governorate"),
        ...(query.owner ? { owner: query.owner === "none" ? "none" : uuid(query.owner, "owner") } : {}) });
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
      queue.calls(tenantId, taskId, principalCan(principal, "customers:read")),
      principalCan(principal, "customers:read") ? queue.buyer(tenantId, taskId) : null,
    ]);
    return { calls, buyer };
  });

  /** "Give me the next customer to call." Null when nobody is left. */
  app.post("/v1/confirmations/next", write, async (request) => {
    const principal = requirePrincipal(request);
    const { actor, tenantId } = actorAndTenant(principal);
    if (actor.kind !== "user") throw new CodError("Only a signed-in person can take a customer to call.", 403);
    const taken = await queue.takeNext(tenantId, actor.id, (c, { taskId, from }) => recordAudit(request, inside(c), {
      action: "confirmation.taken", objectType: "cod_task", objectId: taskId, ...(from.length > 0 ? { before: { alsoWith: from } } : {}), after: { assignedTo: actor.id },
    }));
    if (!taken) return { task: null };
    const { taskId } = taken;
    const { rows } = await queue.list(tenantId, actor.id, { filter: "all", page: 1, pageSize: 1, taskId, people: principalCan(principal, "customers:read") });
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
      manager: leadsCallers(principal),
    }, (c, done) => recordAudit(request, inside(c), {
      action: "confirmation.assigned", objectType: "cod_task", objectId: taskId,
      before: { assignedTo: done.from }, after: { assignedTo: done.to, orders: done.orders },
    }));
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
        // A long list can outlive the browser's patience: pressed again, it goes on where it was and asks nobody twice.
        await confirmations.send(tenantId, taskId, 60);
        results.push({ taskId, sent: true });
      } catch (error) {
        if (!(error instanceof CodError)) request.log.warn({ err: error, taskId }, "a confirmation request was not sent");
        results.push({ taskId, sent: false, error: error instanceof CodError ? error.message : "It could not be sent." });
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
      ...(typeof note === "string" && note.trim() ? { response: note.replaceAll("\0", "").trim().slice(0, 500) } : {}),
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
