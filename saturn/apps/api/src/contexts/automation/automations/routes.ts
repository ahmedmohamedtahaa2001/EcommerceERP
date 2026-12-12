import { requirePermission } from "../../platform/auth/context";
import { recordAudit } from "../../platform/audit/record";
import { routeTenantId as tenantOf } from "../../platform/auth/route-helpers";
import type { AuditWriter } from "../../platform/audit/types";
import { CrmService } from "../../customers/crm/service";
import type { FastifyInstance } from "fastify";
import type { RequestAuthenticator } from "../../platform/auth/context";
import { StarterAutomationService } from "./starter";

export interface AutomationRouteDeps {
  requestAuth: RequestAuthenticator;
  audit: AuditWriter;
  crm: CrmService;
  starterAutomations: StarterAutomationService;
}

export function registerAutomationRoutes(
  app: FastifyInstance,
  deps: AutomationRouteDeps,
): void {
  const { requestAuth, audit, crm, starterAutomations } = deps;

  app.post(
    "/v1/automations",
    { preHandler: requirePermission(requestAuth, "settings:write") },
    async (request, reply) => {
      const tenantId = tenantOf(request);
      const body = (request.body ?? {}) as Record<string, unknown>;
      const automation = await crm.createAutomation(tenantId, {
        key: String(body.key ?? ""),
        name: String(body.name ?? ""),
        triggerEvent: String(body.triggerEvent ?? ""),
        conditions: (body.conditions as Record<string, unknown>) ?? {},
        actions: (body.actions as Record<string, unknown>[]) ?? [],
      });
      await recordAudit(request, audit, {
        action: "automation.created",
        objectType: "automation",
        objectId: automation.id,
        after: automation,
      });
      reply.status(201);
      return automation;
    },
  );

  app.post(
    "/v1/automations/run",
    { preHandler: requirePermission(requestAuth, "settings:write") },
    async (request) => {
      const tenantId = tenantOf(request);
      const body = (request.body ?? {}) as Record<string, unknown>;
      const result = await crm.runAutomations(tenantId, {
        type: String(body.type ?? ""),
        payload: (body.payload as Record<string, unknown>) ?? {},
      });
      await recordAudit(request, audit, {
        action: "automation.ran",
        objectType: "automation",
        objectId: "run",
        after: result,
      });
      return result;
    },
  );

  app.post(
    "/v1/starter-automations/install",
    { preHandler: requirePermission(requestAuth, "settings:write") },
    async (request) => {
      const tenantId = tenantOf(request);
      const result = await starterAutomations.install(tenantId);
      await recordAudit(request, audit, {
        action: "starter_automations.installed",
        objectType: "automation",
        objectId: "starter",
        after: result,
      });
      return result;
    },
  );

  app.get(
    "/v1/starter-automations",
    { preHandler: requirePermission(requestAuth, "settings:write") },
    async (request) => {
      const tenantId = tenantOf(request);
      return { automations: await starterAutomations.list(tenantId) };
    },
  );

  app.post(
    "/v1/starter-automations/:key/enabled",
    { preHandler: requirePermission(requestAuth, "settings:write") },
    async (request) => {
      const { key } = request.params as { key: string };
      const tenantId = tenantOf(request);
      const body = (request.body ?? {}) as Record<string, unknown>;
      const result = await starterAutomations.setEnabled(
        tenantId,
        key,
        body.enabled !== false,
      );
      await recordAudit(request, audit, {
        action: "starter_automation.toggled",
        objectType: "automation",
        objectId: key,
        after: result,
      });
      return result;
    },
  );

  app.post(
    "/v1/starter-automations/:key/run",
    { preHandler: requirePermission(requestAuth, "settings:write") },
    async (request) => {
      const { key } = request.params as { key: string };
      const tenantId = tenantOf(request);
      const body = (request.body ?? {}) as Record<string, unknown>;
      const result = await starterAutomations.runFixture(
        tenantId,
        key,
        (body.payload as Record<string, unknown>) ?? {},
      );
      await recordAudit(request, audit, {
        action: "starter_automation.ran",
        objectType: "automation",
        objectId: key,
        after: result,
      });
      return result;
    },
  );
}
