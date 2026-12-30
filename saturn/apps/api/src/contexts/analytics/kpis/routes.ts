import { requirePermission } from "../../platform/auth/context";
import { recordAudit } from "../../platform/audit/record";
import { routeTenantId as tenantOf } from "../../platform/auth/route-helpers";
import type { AuditWriter } from "../../platform/audit/types";
import { CrmService } from "../../customers/crm/service";
import type { AlertWatchService } from "./watch-service";
import type { FastifyInstance } from "fastify";
import type { RequestAuthenticator } from "../../platform/auth/context";

export interface KpiRouteDeps {
  requestAuth: RequestAuthenticator;
  audit: AuditWriter;
  crm: CrmService;
  alertWatch: AlertWatchService;
}

export function registerKpiRoutes(
  app: FastifyInstance,
  deps: KpiRouteDeps,
): void {
  const { requestAuth, audit, crm, alertWatch } = deps;

  app.get(
    "/v1/kpis",
    { preHandler: requirePermission(requestAuth, "reports:read") },
    async (request) => {
      const tenantId = tenantOf(request);
      const query = request.query as { date?: string; metric?: string };
      const date = query.date ? new Date(query.date) : new Date();
      const kpis = await crm.kpis(
        tenantId,
        Number.isNaN(date.getTime()) ? new Date() : date,
      );
      return {
        kpis: query.metric
          ? kpis.filter((k) => k.metric === query.metric)
          : kpis,
      };
    },
  );

  /** Team alerts: raised by the timed checks below or by automations (n8n). */
  app.get(
    "/v1/alerts",
    { preHandler: requirePermission(requestAuth, "orders:read") },
    async (request) => {
      const tenantId = tenantOf(request);
      const query = (request.query ?? {}) as { view?: string; limit?: string };
      return {
        alerts: await crm.listAlerts(tenantId, {
          open: query.view !== "all",
          ...(query.limit ? { limit: Number(query.limit) || 50 } : {}),
        }),
      };
    },
  );

  app.post(
    "/v1/alerts",
    { preHandler: requirePermission(requestAuth, "orders:write") },
    async (request, reply) => {
      const tenantId = tenantOf(request);
      const body = (request.body ?? {}) as Record<string, unknown>;
      const result = await crm.createAlert(tenantId, {
        kind: body.kind,
        severity: body.severity,
        message: body.message,
        dedupeKey: body.dedupeKey,
        source: body.source,
      });
      if (result.created) {
        await recordAudit(request, audit, {
          action: "alert.raised",
          objectType: "alert",
          objectId: result.alert!.id,
          after: result.alert,
        });
      }
      reply.status(result.created ? 201 : 200);
      return result;
    },
  );

  app.post(
    "/v1/alerts/:id/acknowledge",
    { preHandler: requirePermission(requestAuth, "orders:write") },
    async (request) => {
      const tenantId = tenantOf(request);
      const { id } = request.params as { id: string };
      const alert = await crm.acknowledgeAlert(tenantId, id);
      await recordAudit(request, audit, {
        action: "alert.acknowledged",
        objectType: "alert",
        objectId: id,
        after: alert,
      });
      return { alert };
    },
  );

  /** The limits SATURN checks by itself every few minutes, and what it counted last. */
  app.get(
    "/v1/alerts/checks",
    { preHandler: requirePermission(requestAuth, "orders:read") },
    async (request) => ({ checks: await alertWatch.state(tenantOf(request)) }),
  );

  app.put(
    "/v1/alerts/checks",
    { preHandler: requirePermission(requestAuth, "settings:write") },
    async (request) => {
      const tenantId = tenantOf(request);
      const { before, after } = await alertWatch.saveLimits(tenantId, request.body);
      await recordAudit(request, audit, { action: "alerts.limits_changed", objectType: "settings", objectId: "alert_checks", before, after });
      await alertWatch.check(tenantId);
      return { checks: await alertWatch.state(tenantId) };
    },
  );

  /** Runs the same checks now instead of waiting for the timer. */
  app.post(
    "/v1/alerts/evaluate",
    { preHandler: requirePermission(requestAuth, "settings:write") },
    async (request) => {
      const tenantId = tenantOf(request);
      const result = await alertWatch.check(tenantId);
      await recordAudit(request, audit, { action: "alerts.evaluated", objectType: "alert", objectId: "evaluate", after: result });
      return result;
    },
  );
}
