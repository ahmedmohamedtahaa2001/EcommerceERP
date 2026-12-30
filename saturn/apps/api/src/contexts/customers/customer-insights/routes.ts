import type { FastifyInstance } from "fastify";

import { recordAudit } from "../../platform/audit/record";
import type { AuditWriter } from "../../platform/audit/types";
import { actorAndTenant, requirePermission, requirePrincipal, type RequestAuthenticator } from "../../platform/auth/context";
import { allowed, phoneAccess } from "../../platform/auth/access";
import { ForbiddenError } from "../../platform/auth/errors";
import { toCsv } from "../../fulfillment/fulfillment/service";
import type { CustomerInsightsService } from "./service";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Customer lifecycle, ready-made lists and duplicate merging (Nexus comparison). */
export function registerCustomerInsightRoutes(
  app: FastifyInstance,
  options: { insights: CustomerInsightsService; requestAuth: RequestAuthenticator; audit: AuditWriter },
): void {
  const { insights, requestAuth, audit } = options;
  const read = { preHandler: requirePermission(requestAuth, "customers:read") };
  const tenant = (r: Parameters<typeof requirePrincipal>[0]) => actorAndTenant(requirePrincipal(r)).tenantId;

  app.get("/v1/customer-lifecycle", read, async (request) => insights.overview(tenant(request)));

  app.put("/v1/customer-lifecycle/rules", { preHandler: requirePermission(requestAuth, "settings:write") }, async (request) => {
    const rules = await insights.saveRules(tenant(request), request.body);
    await recordAudit(request, audit, { action: "customers.lifecycle_rules_changed", objectType: "settings", objectId: null, after: rules });
    return rules;
  });

  app.get("/v1/customer-lists/:key", read, async (request, reply) => {
    const { key } = request.params as { key: string };
    const rows = await insights.list(tenant(request), key);
    if ((request.query as { format?: string } | undefined)?.format !== "csv") return { customers: rows };
    if (!allowed(requirePrincipal(request), "customers:export", "customers:read")) throw new ForbiddenError("customers:export");
    const phones = phoneAccess(requirePrincipal(request)) === "full";
    await recordAudit(request, audit, { action: "export.created", objectType: "export", objectId: null, after: { resource: `customers-${key}`, rowCount: rows.length, phones } });
    reply.header("content-type", "text/csv; charset=utf-8");
    reply.header("content-disposition", `attachment; filename="customers-${key}.csv"`);
    return toCsv(
      ["name", ...(phones ? ["phone", "email"] : []), "stage", "delivered_orders", "spent_egp", "days_since_last_order"],
      rows.map((r) => [r.name, ...(phones ? [r.phone, r.email] : []), r.stage, r.deliveredOrders, r.spentMinor / 100, r.daysSinceLastOrder]),
    );
  });

  app.get("/v1/customers-duplicates", read, async (request) => ({ pairs: await insights.duplicates(tenant(request)) }));

  app.post("/v1/customers-merge", { preHandler: requirePermission(requestAuth, "customers:merge") }, async (request, reply) => {
    const { sourceId, targetId } = (request.body ?? {}) as { sourceId?: unknown; targetId?: unknown };
    if (typeof sourceId !== "string" || typeof targetId !== "string" || !UUID.test(sourceId) || !UUID.test(targetId)) {
      reply.status(422);
      return { error: "sourceId and targetId must be customer ids." };
    }
    const result = await insights.merge(tenant(request), sourceId, targetId);
    await recordAudit(request, audit, {
      action: "customer.merged",
      objectType: "customer",
      objectId: targetId,
      before: { duplicateId: sourceId },
      after: result,
    });
    return result;
  });
}
