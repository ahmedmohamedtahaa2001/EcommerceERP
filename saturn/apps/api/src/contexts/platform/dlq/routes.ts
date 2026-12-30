import { paginationOf, toPage } from "../platform/list-contract";
import { requirePermission } from "../auth/context";
import { recordAudit } from "../audit/record";
import { routeActor as actor } from "../auth/route-helpers";
import type { AuditWriter } from "../audit/types";
import { DlqService } from "./service";
import type { FastifyInstance } from "fastify";
import type { RequestAuthenticator } from "../auth/context";

export interface DlqRouteDeps {
  requestAuth: RequestAuthenticator;
  audit: AuditWriter;
  dlq: DlqService;
}

export function registerDlqRoutes(
  app: FastifyInstance,
  deps: DlqRouteDeps,
): void {
  const { requestAuth, audit, dlq } = deps;

  // ---- DLQ -----------------------------------------------------------------
  app.get(
    "/v1/dlq",
    { preHandler: requirePermission(requestAuth, "settings:write") },
    async (request) => {
      const { tenantId } = actor(request);
      const query = request.query as { status?: string };
      const { limit, cursor } = paginationOf(request);
      const rows = await dlq.list(tenantId, {
        ...(query.status !== undefined
          ? { status: query.status as "dead" }
          : {}),
        limit: limit + 1,
        cursor,
      });
      const page = toPage(rows, limit);
      return { entries: page.items, nextCursor: page.nextCursor };
    },
  );

  app.post(
    "/v1/dlq/:id/replay",
    { preHandler: requirePermission(requestAuth, "settings:write") },
    async (request) => {
      const { id } = request.params as { id: string };
      const { tenantId } = actor(request);
      const result = await dlq.replay(tenantId, id);
      await recordAudit(request, audit, {
        action: result.ok ? "dlq.replayed" : "dlq.replay_refused",
        objectType: "dlq_entry",
        objectId: id,
        after: result,
      });
      return result;
    },
  );

  app.post(
    "/v1/dlq/replay-batch",
    { preHandler: requirePermission(requestAuth, "settings:write") },
    async (request) => {
      const { tenantId } = actor(request);
      const body = (request.body ?? {}) as Record<string, unknown>;
      const ids = Array.isArray(body.ids) ? (body.ids as string[]) : [];
      const result = await dlq.replayBatch(tenantId, ids);
      await recordAudit(request, audit, {
        action: "dlq.replayed_batch",
        objectType: "dlq_entry",
        objectId: ids.join(","),
        after: result,
      });
      return result;
    },
  );

  // ---- Risk gating, exchanges, reconciliation, cycle counts ---------------
}
