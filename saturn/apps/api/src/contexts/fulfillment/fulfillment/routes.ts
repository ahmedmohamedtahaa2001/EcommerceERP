import type { FastifyInstance, FastifyRequest } from "fastify";

import { recordAudit } from "../../platform/audit/record";
import type { AuditWriter } from "../../platform/audit/types";
import { actorAndTenant, requirePermission, requirePrincipal, type RequestAuthenticator } from "../../platform/auth/context";
import { allowed, phoneAccess } from "../../platform/auth/access";
import { ForbiddenError } from "../../platform/auth/errors";
import { resolveRange } from "../../finance/finance/service";
import { toCsv, type FulfillmentService } from "./service";

/** Fulfillment analytics and SLA (Nexus comparison). */
export function registerFulfillmentRoutes(
  app: FastifyInstance,
  options: { fulfillment: FulfillmentService; requestAuth: RequestAuthenticator; audit: AuditWriter },
): void {
  const { fulfillment, requestAuth, audit } = options;
  const read = { preHandler: requirePermission(requestAuth, "orders:read") };
  const tenant = (r: Parameters<typeof requirePrincipal>[0]) => actorAndTenant(requirePrincipal(r)).tenantId;
  const range = (q: unknown) => {
    const { from, to } = (q ?? {}) as { from?: unknown; to?: unknown };
    return resolveRange(from, to);
  };
  const wantsCsv = (q: unknown) => (q as { format?: string } | undefined)?.format === "csv";

  /** Rows of single orders in a file are an order download. */
  const file = async (request: FastifyRequest, resource: string, rowCount: number) => {
    if (!allowed(requirePrincipal(request), "orders:export", "orders:read")) throw new ForbiddenError("orders:export");
    await recordAudit(request, audit, { action: "export.created", objectType: "export", objectId: null, after: { resource, rowCount } });
  };

  app.get("/v1/orders/board", read, async (request) => {
    const { channel } = (request.query ?? {}) as { channel?: string };
    return fulfillment.board(tenant(request), { channel });
  });

  app.get("/v1/fulfillment/live", read, async (request) => ({ orders: await fulfillment.live(tenant(request)) }));

  app.get("/v1/fulfillment/bottlenecks", read, async (request) => fulfillment.bottlenecks(tenant(request)));

  app.get("/v1/fulfillment/breaches", read, async (request, reply) => {
    const rows = await fulfillment.breaches(tenant(request));
    if (!wantsCsv(request.query)) return { orders: rows };
    await file(request, "sla-breaches", rows.length);
    const lang = (request.query as { lang?: string }).lang === "en" ? "en" : "ar";
    reply.header("content-type", "text/csv; charset=utf-8");
    reply.header("content-disposition", 'attachment; filename="sla-breaches.csv"');
    return toCsv(
      ["order", "status", "channel", "stage", "reason", "in_stage_hours", "limit_hours", "over_by_hours", "total_age_hours", "risk"],
      rows.map((o) => [o.orderNumber, o.status, o.channel, o.stage, o.reason[lang], o.stepAgeHours, o.limitHours, o.overByHours, o.totalAgeHours, o.risk]),
    );
  });

  app.get("/v1/fulfillment/timings", read, async (request) => fulfillment.stageTimings(tenant(request), range(request.query)));

  app.get("/v1/fulfillment/transitions", read, async (request, reply) => {
    const rows = await fulfillment.transitions(tenant(request), range(request.query));
    if (!wantsCsv(request.query)) return { transitions: rows };
    await file(request, "order-transitions", rows.length);
    // Notes are free text about customers.
    const notes = phoneAccess(requirePrincipal(request)) === "full";
    reply.header("content-type", "text/csv; charset=utf-8");
    reply.header("content-disposition", 'attachment; filename="order-transitions.csv"');
    return toCsv(
      ["order", "from", "to", "by", "role", "source", "at", "dwell_seconds", ...(notes ? ["note"] : [])],
      rows.map((t) => [t.orderNumber, t.from, t.to, t.by, t.role, t.source, new Date(t.at).toISOString(), t.dwellSeconds, ...(notes ? [t.note] : [])]),
    );
  });

  app.get("/v1/fulfillment/team", read, async (request) => fulfillment.team(tenant(request), range(request.query)));

  app.get("/v1/fulfillment/sla", read, async (request) => fulfillment.getSla(tenant(request)));

  app.put("/v1/fulfillment/sla", { preHandler: requirePermission(requestAuth, "settings:write") }, async (request) => {
    const saved = await fulfillment.saveSla(tenant(request), request.body);
    await recordAudit(request, audit, { action: "fulfillment.sla_changed", objectType: "settings", objectId: null, after: saved });
    return saved;
  });
}
