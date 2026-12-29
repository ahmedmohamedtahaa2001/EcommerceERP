import { requirePermission } from "../../platform/auth/context";
import { recordAudit } from "../../platform/audit/record";
import { routeActor as actor } from "../../platform/auth/route-helpers";
import type { AuditWriter } from "../../platform/audit/types";
import type { FastifyInstance } from "fastify";
import type { RequestAuthenticator } from "../../platform/auth/context";
import { SettlementError, SettlementService, type RepeatChoice } from "./service";

function repeatChoice(value: unknown): RepeatChoice | undefined {
  if (value === undefined || value === null) return undefined;
  if (value === "skip" || value === "count") return value;
  throw new SettlementError('repeats must be "skip" or "count".', 400, "invalid-request");
}

export interface SettlementsRouteDeps {
  requestAuth: RequestAuthenticator;
  audit: AuditWriter;
  settlements: SettlementService;
}

export function registerSettlementRoutes(
  app: FastifyInstance,
  deps: SettlementsRouteDeps,
): void {
  const { requestAuth, audit, settlements } = deps;

  // ---- Settlement ----------------------------------------------------------
  app.get(
    "/v1/settlements/report",
    { preHandler: requirePermission(requestAuth, "finance:read") },
    async (request) => {
      const { tenantId } = actor(request);
      const q = (request.query ?? {}) as { from?: string; to?: string };
      const today = new Date().toISOString().slice(0, 10);
      const monthAgo = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);
      const valid = (d: string | undefined) => (d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : undefined);
      return settlements.report(tenantId, { from: valid(q.from) ?? monthAgo, to: valid(q.to) ?? today });
    },
  );

  app.post(
    "/v1/settlements/import",
    { preHandler: requirePermission(requestAuth, "finance:write") },
    async (request, reply) => {
      const { tenantId } = actor(request);
      const body = (request.body ?? {}) as Record<string, unknown>;
      const repeats = repeatChoice(body.repeats);
      const { result, changes, skipped } = await settlements.importWithDetails(tenantId, {
        content: String(body.content ?? ""),
        carrier: String(body.carrier ?? ""),
        ...(repeats ? { repeats } : {}),
      });
      await recordAudit(request, audit, {
        action: "settlement.imported",
        objectType: "settlement_file",
        objectId: result.fileId,
        ...(changes.length > 0
          ? {
              before: {
                payments: changes.map((p) => ({ paymentId: p.paymentId, orderId: p.orderId, ...p.before })),
              },
            }
          : {}),
        after: {
          ...result,
          ...(repeats ? { repeats } : {}),
          ...(changes.length > 0
            ? {
                payments: changes.map((p) => ({
                  paymentId: p.paymentId, orderId: p.orderId, amountMinor: p.amountMinor, currency: p.currency, ...p.after,
                })),
                paymentsChanged: changes.length,
              }
            : {}),
          ...(skipped.length > 0 ? { skipped } : {}),
        },
      });
      reply.status(201);
      return result;
    },
  );
}
