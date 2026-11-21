import type { FastifyInstance } from "fastify";

import {
  actorAndTenant,
  requirePermission,
  requirePrincipal,
  type RequestAuthenticator,
} from "../auth/context";
import { recordAudit } from "../audit/record";
import type { AuditWriter } from "../audit/types";
import { paginationOf, toPage } from "../platform/list-contract";
import type { LeadService, LeadStage } from "./service";
import { LeadError } from "./service";

/** Lead routes (MR-05): create, list, read, and move through the stages. */
export function registerLeadRoutes(
  app: FastifyInstance,
  options: {
    leads: LeadService;
    requestAuth: RequestAuthenticator;
    audit: AuditWriter;
  },
): void {
  const { leads, requestAuth, audit } = options;
  const tenantOf = (request: Parameters<typeof requirePrincipal>[0]) =>
    actorAndTenant(requirePrincipal(request)).tenantId;

  app.post(
    "/v1/leads",
    { preHandler: requirePermission(requestAuth, "orders:write") },
    async (request, reply) => {
      const tenantId = tenantOf(request);
      const body = (request.body ?? {}) as Record<string, unknown>;
      const lead = await leads.create(tenantId, {
        channel: String(body.channel ?? ""),
        customerId: typeof body.customerId === "string" ? body.customerId : null,
        productInterest:
          typeof body.productInterest === "string" ? body.productInterest : null,
        assigneeId: typeof body.assigneeId === "string" ? body.assigneeId : null,
      });
      await recordAudit(request, audit, {
        action: "lead.created",
        objectType: "lead",
        objectId: lead.id,
        after: lead,
      });
      reply.status(201);
      return lead;
    },
  );

  app.get(
    "/v1/leads",
    { preHandler: requirePermission(requestAuth, "orders:read") },
    async (request) => {
      const tenantId = tenantOf(request);
      const query = request.query as { stage?: string; assigneeId?: string };
      const { limit, cursor } = paginationOf(request);
      const rows = await leads.list(tenantId, {
        ...(query.stage !== undefined ? { stage: query.stage } : {}),
        ...(query.assigneeId !== undefined ? { assigneeId: query.assigneeId } : {}),
        limit: limit + 1,
        cursor,
      });
      const page = toPage(rows, limit);
      return { leads: page.items, nextCursor: page.nextCursor };
    },
  );

  app.get(
    "/v1/leads/:id",
    { preHandler: requirePermission(requestAuth, "orders:read") },
    async (request) => {
      const { id } = request.params as { id: string };
      return leads.get(tenantOf(request), id);
    },
  );

  app.get(
    "/v1/leads/scorecards",
    { preHandler: requirePermission(requestAuth, "orders:read") },
    async (request) => {
      return { scorecards: await leads.agentScorecard(tenantOf(request)) };
    },
  );

  app.get(
    "/v1/leads/workload",
    { preHandler: requirePermission(requestAuth, "orders:read") },
    async (request) => {
      return { workload: await leads.workload(tenantOf(request)) };
    },
  );

  app.post(
    "/v1/leads/:id/assign",
    { preHandler: requirePermission(requestAuth, "orders:write") },
    async (request) => {
      const { id } = request.params as { id: string };
      const tenantId = tenantOf(request);
      const body = (request.body ?? {}) as Record<string, unknown>;
      const before = await leads.get(tenantId, id);
      const after = await leads.reassign(tenantId, id, String(body.assigneeId ?? ""));
      await recordAudit(request, audit, {
        action: "lead.reassigned",
        objectType: "lead",
        objectId: id,
        before: { assigneeId: before.assigneeId },
        after: { assigneeId: after.assigneeId },
      });
      return after;
    },
  );

  app.post(
    "/v1/leads/:id/stage",
    { preHandler: requirePermission(requestAuth, "orders:write") },
    async (request) => {
      const { id } = request.params as { id: string };
      const tenantId = tenantOf(request);
      const body = (request.body ?? {}) as Record<string, unknown>;
      const before = await leads.get(tenantId, id);
      const after = await leads.moveStage(tenantId, id, String(body.to ?? "") as LeadStage, {
        assigneeId: typeof body.assigneeId === "string" ? body.assigneeId : null,
        orderId: typeof body.orderId === "string" ? body.orderId : null,
        lostReason: typeof body.lostReason === "string" ? body.lostReason : null,
      });
      await recordAudit(request, audit, {
        action: "lead.stage_changed",
        objectType: "lead",
        objectId: id,
        before: { stage: before.stage },
        after: { stage: after.stage, orderId: after.orderId, assigneeId: after.assigneeId },
      });
      return after;
    },
  );
}

export { LeadError };
