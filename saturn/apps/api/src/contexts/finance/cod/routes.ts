import { paginationOf, toPage } from "../../platform/platform/list-contract";
import { requirePermission } from "../../platform/auth/context";
import { recordAudit } from "../../platform/audit/record";
import { routeActor as actor } from "../../platform/auth/route-helpers";
import type { AuditWriter } from "../../platform/audit/types";
import { CodService } from "../../sales/risk/service";
import type { FastifyInstance } from "fastify";
import type { RequestAuthenticator } from "../../platform/auth/context";

export interface CodRouteDeps {
  requestAuth: RequestAuthenticator;
  audit: AuditWriter;
  cod: CodService;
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
      const { tenantId } = actor(request);
      const body = (request.body ?? {}) as Record<string, unknown>;
      const result = await cod.recordAttempt(tenantId, id, {
        channel: (body.channel as "whatsapp") ?? "whatsapp",
        outcome: body.outcome as "confirmed",
        ...(typeof body.response === "string"
          ? { response: body.response }
          : {}),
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
