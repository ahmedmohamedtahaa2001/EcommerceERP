import { requirePermission } from "../../platform/auth/context";
import { recordAudit } from "../../platform/audit/record";
import { routeActor as actor } from "../../platform/auth/route-helpers";
import type { AuditWriter } from "../../platform/audit/types";
import { OrderValidationError } from "../../sales/orders/errors";
import type { FastifyInstance } from "fastify";
import { ReconcilerService } from "./reconciler-service";
import type { RequestAuthenticator } from "../../platform/auth/context";
import { SettlementService } from "../settlements/service";

export interface ReconciliationRouteDeps {
  requestAuth: RequestAuthenticator;
  audit: AuditWriter;
  settlements: SettlementService;
  reconciler: ReconcilerService;
}

export function registerReconciliationRoutes(
  app: FastifyInstance,
  deps: ReconciliationRouteDeps,
): void {
  const { requestAuth, audit, settlements, reconciler } = deps;

  app.get(
    "/v1/reconciliation/daily",
    { preHandler: requirePermission(requestAuth, "reports:read") },
    async (request) => {
      const { tenantId } = actor(request);
      const query = request.query as { date?: string };
      const date = query.date ? new Date(query.date) : new Date();
      return settlements.reconcile(
        tenantId,
        Number.isNaN(date.getTime()) ? new Date() : date,
      );
    },
  );

  app.post(
    "/v1/reconciliation/orders",
    { preHandler: requirePermission(requestAuth, "orders:write") },
    async (request) => {
      const { tenantId } = actor(request);
      const body = (request.body ?? {}) as Record<string, unknown>;
      const source = Array.isArray(body.source) ? (body.source as { externalOrderId: string; orderNumber?: string; status: string }[]) : [];
      if (source.length > 1000 || source.some((s) => typeof s?.externalOrderId !== "string" || typeof s.status !== "string")) {
        throw new OrderValidationError("source must list at most 1000 orders with externalOrderId and status.");
      }
      const result = await reconciler.reconcileOrders(tenantId, source);
      await recordAudit(request, audit, {
        action: "reconciliation.ran",
        objectType: "tenant",
        objectId: tenantId,
        after: result,
      });
      return result;
    },
  );
}
