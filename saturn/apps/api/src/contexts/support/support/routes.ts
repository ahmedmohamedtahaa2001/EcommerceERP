import type { FastifyInstance } from "fastify";

import { recordAudit } from "../../platform/audit/record";
import type { AuditWriter } from "../../platform/audit/types";
import { actorAndTenant, requirePermission, requirePrincipal, type RequestAuthenticator } from "../../platform/auth/context";
import { resolveRange } from "../../finance/finance/service";
import type { SupportService } from "./service";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Customer service desk: ticket detail, status and priority, and CS metrics. */
export function registerSupportRoutes(
  app: FastifyInstance,
  options: { support: SupportService; requestAuth: RequestAuthenticator; audit: AuditWriter },
): void {
  const { support, requestAuth, audit } = options;
  const read = { preHandler: requirePermission(requestAuth, "orders:read") };
  const write = { preHandler: requirePermission(requestAuth, "orders:write") };
  const idOf = (request: { params: unknown }) => {
    const id = (request.params as { id: string }).id;
    if (!UUID.test(id)) throw Object.assign(new Error("Ticket not found."), { statusCode: 404 });
    return id;
  };

  app.get("/v1/support/tickets", read, async (request) => {
    const { actor, tenantId } = actorAndTenant(requirePrincipal(request));
    const q = (request.query ?? {}) as { status?: string; priority?: string; mine?: string };
    return {
      tickets: await support.list(tenantId, {
        status: q.status,
        priority: q.priority,
        mine: q.mine === "1" && actor.kind === "user" ? actor.id : null,
      }),
    };
  });

  app.get("/v1/support/tickets/:id", read, async (request) => {
    const { tenantId } = actorAndTenant(requirePrincipal(request));
    return support.get(tenantId, idOf(request));
  });

  app.post("/v1/support/tickets/:id/status", write, async (request) => {
    const { tenantId } = actorAndTenant(requirePrincipal(request));
    const result = await support.setStatus(tenantId, idOf(request), (request.body as { status?: unknown } | undefined)?.status);
    await recordAudit(request, audit, { action: result.reopened ? "ticket.reopened" : "ticket.status_changed", objectType: "ticket", objectId: result.id, after: result });
    return result;
  });

  app.post("/v1/support/tickets/:id/priority", write, async (request) => {
    const { tenantId } = actorAndTenant(requirePrincipal(request));
    const result = await support.setPriority(tenantId, idOf(request), (request.body as { priority?: unknown } | undefined)?.priority);
    await recordAudit(request, audit, { action: "ticket.priority_changed", objectType: "ticket", objectId: result.id, after: result });
    return result;
  });

  app.get("/v1/support/metrics", read, async (request) => {
    const { tenantId } = actorAndTenant(requirePrincipal(request));
    const { from, to } = (request.query ?? {}) as { from?: unknown; to?: unknown };
    return support.metrics(tenantId, resolveRange(from, to));
  });
}
