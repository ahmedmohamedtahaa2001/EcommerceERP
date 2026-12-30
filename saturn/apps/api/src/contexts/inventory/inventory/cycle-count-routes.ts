import type { FastifyInstance } from "fastify";

import { recordAudit } from "../../platform/audit/record";
import type { AuditWriter } from "../../platform/audit/types";
import { requirePermission, type RequestAuthenticator } from "../../platform/auth/context";
import { routeActor as actor } from "../../platform/auth/route-helpers";
import type { StockCountService } from "./count-service";

export interface CycleCountRouteDeps {
  requestAuth: RequestAuthenticator;
  audit: AuditWriter;
  cycleCounts: StockCountService;
}

/** Stock counts: open, count blind, then approved or sent back by another person. */
export function registerCycleCountRoutes(app: FastifyInstance, deps: CycleCountRouteDeps): void {
  const { requestAuth, audit, cycleCounts } = deps;
  const read = { preHandler: requirePermission(requestAuth, "inventory:read") };
  const write = { preHandler: requirePermission(requestAuth, "inventory:write") };
  const bodyOf = (request: { body: unknown }) => (request.body ?? {}) as Record<string, unknown>;
  const idOf = (request: { params: unknown }) => (request.params as { id: string }).id;

  app.get("/v1/cycle-counts", read, async (request) => {
    const { tenantId } = actor(request);
    const query = request.query as { status?: string; locationId?: string };
    const { counts, canApprove } = await cycleCounts.list(tenantId, {
      ...(query.status ? { status: query.status } : {}),
      ...(query.locationId ? { locationId: query.locationId } : {}),
    });
    return { cycleCounts: counts, canApprove };
  });

  app.post("/v1/cycle-counts", write, async (request, reply) => {
    const { tenantId } = actor(request);
    const body = bodyOf(request);
    const count = await cycleCounts.add(tenantId, String(body.locationId ?? ""), String(body.sku ?? ""));
    await recordAudit(request, audit, { action: "cycle_count.opened", objectType: "cycle_count", objectId: count.id, after: { sku: count.sku, locationId: count.locationId } });
    reply.status(201);
    return count;
  });

  app.post("/v1/cycle-counts/generate", write, async (request) => {
    const { tenantId } = actor(request);
    const body = bodyOf(request);
    const locationId = String(body.locationId ?? "");
    const result = await cycleCounts.generate(tenantId, locationId, Number(body.limit ?? 50));
    await recordAudit(request, audit, { action: "cycle_count.generated", objectType: "location", objectId: locationId, after: result });
    return result;
  });

  app.post("/v1/cycle-counts/:id/count", write, async (request) => {
    const { tenantId, actor: who } = actor(request);
    const counted = bodyOf(request).countedQty;
    const count = await cycleCounts.submit(tenantId, idOf(request), typeof counted === "number" ? counted : Number.NaN, who);
    await recordAudit(request, audit, {
      action: "cycle_count.submitted", objectType: "cycle_count", objectId: count.id,
      after: { sku: count.sku, countedQty: count.countedQty, stockQty: count.stockQty },
    });
    return count;
  });

  app.post("/v1/cycle-counts/:id/approve", write, async (request) => {
    const { tenantId, actor: who } = actor(request);
    const { count, variance, replayed } = await cycleCounts.approve(tenantId, idOf(request), who);
    if (!replayed) {
      await recordAudit(request, audit, {
        action: "cycle_count.approved", objectType: "cycle_count", objectId: count.id,
        before: { stockQty: count.stockQty }, after: { sku: count.sku, countedQty: count.countedQty, variance },
      });
    }
    return { cycleCount: count, variance };
  });

  app.post("/v1/cycle-counts/:id/recount", write, async (request) => {
    const { tenantId, actor: who } = actor(request);
    const { rejected, again } = await cycleCounts.recount(tenantId, idOf(request), String(bodyOf(request).reason ?? ""), who);
    await recordAudit(request, audit, {
      action: "cycle_count.recount", objectType: "cycle_count", objectId: rejected.id,
      before: { countedQty: rejected.countedQty }, after: { reason: rejected.rejectReason, newCountId: again.id },
    });
    return again;
  });
}
