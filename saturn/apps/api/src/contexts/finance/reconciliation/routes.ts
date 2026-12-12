import { requirePermission } from "../../platform/auth/context";
import { recordAudit } from "../../platform/audit/record";
import { routeActor as actor } from "../../platform/auth/route-helpers";
import type { AuditWriter } from "../../platform/audit/types";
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
      const source = (body.source ?? []) as {
        externalOrderId: string;
        orderNumber: string;
        status: string;
      }[];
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

  app.post(
    "/v1/reconciliation/orders/restore",
    { preHandler: requirePermission(requestAuth, "orders:write") },
    async (request) => {
      const { tenantId } = actor(request);
      const body = (request.body ?? {}) as Record<string, unknown>;
      const result = await reconciler.restoreDeletedOrder(tenantId, {
        externalOrderId: String(body.externalOrderId ?? ""),
        orderNumber: String(body.orderNumber ?? ""),
        status: String(body.status ?? "pending"),
      });
      await recordAudit(request, audit, {
        action: "reconciliation.restored",
        objectType: "order",
        objectId: result.orderId ?? String(body.externalOrderId ?? ""),
        after: result,
      });
      return result;
    },
  );
}
