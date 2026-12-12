import { requirePermission } from "../../platform/auth/context";
import { recordAudit } from "../../platform/audit/record";
import { routeTenantId as tenantOf } from "../../platform/auth/route-helpers";
import type { AuditWriter } from "../../platform/audit/types";
import { CrmService } from "./service";
import type { FastifyInstance } from "fastify";
import type { RequestAuthenticator } from "../../platform/auth/context";

export interface CrmRouteDeps {
  requestAuth: RequestAuthenticator;
  audit: AuditWriter;
  crm: CrmService;
}

export function registerCrmRoutes(
  app: FastifyInstance,
  deps: CrmRouteDeps,
): void {
  const { requestAuth, audit, crm } = deps;

  app.get(
    "/v1/customers/:id/profile",
    { preHandler: requirePermission(requestAuth, "customers:read") },
    async (request) => {
      const { id } = request.params as { id: string };
      const tenantId = tenantOf(request);
      return crm.profile(tenantId, id);
    },
  );

  app.post(
    "/v1/consents",
    { preHandler: requirePermission(requestAuth, "customers:write") },
    async (request, reply) => {
      const tenantId = tenantOf(request);
      const body = (request.body ?? {}) as Record<string, unknown>;
      const consent = await crm.recordConsent(tenantId, {
        customerId: String(body.customerId ?? ""),
        channel: String(body.channel ?? "email"),
        purpose: (body.purpose as "marketing") ?? "marketing",
        granted: body.granted !== false,
        source: String(body.source ?? "api"),
      });
      await recordAudit(request, audit, {
        action: "consent.recorded",
        objectType: "consent",
        objectId: consent.id,
        after: consent,
      });
      reply.status(201);
      return consent;
    },
  );

  app.post(
    "/v1/segments",
    { preHandler: requirePermission(requestAuth, "customers:write") },
    async (request, reply) => {
      const tenantId = tenantOf(request);
      const body = (request.body ?? {}) as Record<string, unknown>;
      const segment = await crm.createSegment(tenantId, {
        key: String(body.key ?? ""),
        name: String(body.name ?? ""),
        definition: (body.definition as Record<string, unknown>) ?? {},
      });
      await recordAudit(request, audit, {
        action: "segment.created",
        objectType: "segment",
        objectId: segment.id,
        after: segment,
      });
      reply.status(201);
      return segment;
    },
  );

  app.post(
    "/v1/segments/:key/refresh",
    { preHandler: requirePermission(requestAuth, "customers:write") },
    async (request) => {
      const { key } = request.params as { key: string };
      const tenantId = tenantOf(request);
      const result = await crm.refreshSegment(tenantId, key);
      await recordAudit(request, audit, {
        action: "segment.refreshed",
        objectType: "segment",
        objectId: key,
        after: result,
      });
      return result;
    },
  );

  app.get(
    "/v1/segments/:key/members",
    { preHandler: requirePermission(requestAuth, "customers:read") },
    async (request) => {
      const { key } = request.params as { key: string };
      const tenantId = tenantOf(request);
      return { members: await crm.listSegmentMembers(tenantId, key) };
    },
  );
}
