import { paginationOf, toPage } from "../../platform/platform/list-contract";
import { requirePermission, requirePrincipal } from "../../platform/auth/context";
import { recordAudit } from "../../platform/audit/record";
import { routeActor as actor } from "../../platform/auth/route-helpers";
import type { AuditWriter } from "../../platform/audit/types";
import { askerOf } from "../../sales/orders/cancellation-routes";
import type { ConfirmationService } from "../../sales/confirmations/service";
import { CodService } from "../../sales/risk/service";
import type { FastifyInstance } from "fastify";
import type { RequestAuthenticator } from "../../platform/auth/context";

export interface CodRouteDeps {
  requestAuth: RequestAuthenticator;
  audit: AuditWriter;
  cod: CodService;
  confirmations: ConfirmationService;
}

export function registerCodRoutes(
  app: FastifyInstance,
  deps: CodRouteDeps,
): void {
  const { requestAuth, audit, cod } = deps;

  // ---- COD confirmation ----------------------------------------------------
  app.post(
    "/v1/cod-tasks",
    { preHandler: requirePermission(requestAuth, "orders:write") },
    async (request, reply) => {
      const { tenantId } = actor(request);
      const body = (request.body ?? {}) as Record<string, unknown>;
      const task = await cod.createTask(tenantId, {
        orderId: String(body.orderId ?? ""),
        ...(body.channel ? { channel: body.channel as "whatsapp" } : {}),
      });
      await recordAudit(request, audit, {
        action: "cod_task.created",
        objectType: "cod_task",
        objectId: task.id,
        after: task,
      });
      reply.status(201);
      return task;
    },
  );

  app.get(
    "/v1/cod-tasks",
    { preHandler: requirePermission(requestAuth, "orders:read") },
    async (request) => {
      const { tenantId } = actor(request);
      const query = request.query as { status?: string; orderId?: string };
      const { limit, cursor } = paginationOf(request);
      const rows = await cod.listTasks(tenantId, {
        ...(query.status !== undefined ? { status: query.status } : {}),
        ...(query.orderId !== undefined ? { orderId: query.orderId } : {}),
        limit: limit + 1,
        cursor,
      });
      const page = toPage(rows, limit);
      return { tasks: page.items, nextCursor: page.nextCursor };
    },
  );

  app.post(
    "/v1/cod-tasks/:id/attempt",
    { preHandler: requirePermission(requestAuth, "orders:write") },
    async (request) => {
      const { id } = request.params as { id: string };
      const { tenantId, actor: who } = actor(request);
      const body = (request.body ?? {}) as Record<string, unknown>;
      // An answer also moves the order, so it goes the one way answers go.
      // Only an unanswered try is counted here.
      const response = typeof body.response === "string" ? body.response.replaceAll("\0", "").trim().slice(0, 500) : "";
      const result = body.outcome === "no_answer"
        ? await cod.recordNoAnswer(tenantId, id, {
            channel: ["whatsapp", "sms", "call"].includes(body.channel as string) ? (body.channel as "whatsapp") : "whatsapp",
            ...(response ? { response } : {}),
          })
        : await deps.confirmations.resolve(tenantId, id, body.outcome, {
            source: "agent", actor: who, asker: askerOf(requirePrincipal(request)), ...(response ? { response } : {}),
          });
      await recordAudit(request, audit, {
        action: "cod_task.attempted",
        objectType: "cod_task",
        objectId: id,
        after: result,
      });
      return result;
    },
  );
}
