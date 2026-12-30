import type { FastifyInstance } from "fastify";

import { recordAudit } from "../../platform/audit/record";
import type { AuditWriter } from "../../platform/audit/types";
import {
  actorAndTenant,
  requirePermission,
  requirePrincipal,
  type RequestAuthenticator,
} from "../../platform/auth/context";
import { resolveRange, type FinanceService } from "./service";

/**
 * Money views and costs (Bosla comparison, batch 1). Costs and profit are
 * sensitive: every route needs finance:read / finance:write, which only the
 * owner and finance roles hold; RLS enforces the same in the database.
 */
export function registerFinanceRoutes(
  app: FastifyInstance,
  options: { finance: FinanceService; requestAuth: RequestAuthenticator; audit: AuditWriter },
): void {
  const { finance, requestAuth, audit } = options;
  const read = { preHandler: requirePermission(requestAuth, "finance:read") };
  const write = { preHandler: requirePermission(requestAuth, "finance:write") };
  const cur = (q: unknown) => (q as { currency?: unknown } | undefined)?.currency;
  const range = (q: unknown) => {
    const { from, to } = (q ?? {}) as { from?: unknown; to?: unknown };
    return resolveRange(from, to);
  };

  app.get("/v1/finance/money-chain", read, async (request) => {
    const { tenantId } = actorAndTenant(requirePrincipal(request));
    return finance.moneyChain(tenantId, range(request.query), cur(request.query));
  });

  app.get("/v1/finance/cash-position", read, async (request) => {
    const { tenantId } = actorAndTenant(requirePrincipal(request));
    return finance.cashPosition(tenantId, new Date(), cur(request.query));
  });

  app.get("/v1/finance/profit/by-product", read, async (request) => {
    const { tenantId } = actorAndTenant(requirePrincipal(request));
    return { rows: await finance.profitByProduct(tenantId, range(request.query), cur(request.query)) };
  });

  app.get("/v1/finance/profit/by-order", read, async (request) => {
    const { tenantId } = actorAndTenant(requirePrincipal(request));
    const limit = Number((request.query as { limit?: string }).limit ?? 200);
    return finance.orderProfits(tenantId, range(request.query), Number.isFinite(limit) ? limit : 200, cur(request.query));
  });

  app.get("/v1/orders/:id/profit", read, async (request, reply) => {
    const { tenantId } = actorAndTenant(requirePrincipal(request));
    const { id } = request.params as { id: string };
    const profit = /^[0-9a-f-]{36}$/i.test(id) ? await finance.orderProfit(tenantId, id) : null;
    if (!profit) {
      reply.status(404);
      return { error: "No profit for this order (cancelled or not found)." };
    }
    return profit;
  });

  /**
   * Product costs from a CSV (sku,cost[,currency]); costs in pounds, e.g. 450.50.
   * Idempotency: re-importing the same file changes nothing (an unchanged cost
   * adds no history row).
   */
  app.post("/v1/finance/unit-costs/import", write, async (request) => {
    const { actor, tenantId } = actorAndTenant(requirePrincipal(request));
    const body = (request.body ?? {}) as { csv?: unknown };
    const result = await finance.importCosts(tenantId, actor.kind === "user" ? actor.id : null, body.csv);
    await recordAudit(request, audit, {
      action: "finance.unit_costs_imported",
      objectType: "variant_costs",
      objectId: null,
      after: { updated: result.updated, unchanged: result.unchanged, unknownSkus: result.unknownSkus.length, invalidRows: result.invalidRows.length },
    });
    return result;
  });

  app.get("/v1/finance/by-governorate", read, async (request) => {
    const { tenantId } = actorAndTenant(requirePrincipal(request));
    return { rows: await finance.byGovernorate(tenantId, range(request.query), cur(request.query)) };
  });

  app.get("/v1/finance/business-costs", read, async (request) => {
    const { tenantId } = actorAndTenant(requirePrincipal(request));
    const { month } = (request.query ?? {}) as { month?: unknown };
    return { costs: await finance.listBusinessCosts(tenantId, month) };
  });

  app.put("/v1/finance/business-costs", write, async (request) => {
    const { actor, tenantId } = actorAndTenant(requirePrincipal(request));
    const body = (request.body ?? {}) as Record<string, unknown>;
    const cost = await finance.setBusinessCost(
      tenantId,
      actor.kind === "user" ? actor.id : null,
      body,
    );
    await recordAudit(request, audit, {
      action: "finance.business_cost_set",
      objectType: "business_cost",
      objectId: cost.id,
      after: cost,
    });
    return cost;
  });

  app.delete("/v1/finance/business-costs/:id", write, async (request, reply) => {
    const { tenantId } = actorAndTenant(requirePrincipal(request));
    const { id } = request.params as { id: string };
    const deleted = await finance.deleteBusinessCost(tenantId, id);
    if (!deleted) {
      reply.status(404);
      return { error: "Cost not found." };
    }
    await recordAudit(request, audit, {
      action: "finance.business_cost_deleted",
      objectType: "business_cost",
      objectId: id,
    });
    reply.status(204);
    return null;
  });

  app.get("/v1/finance/unit-costs", read, async (request) => {
    const { tenantId } = actorAndTenant(requirePrincipal(request));
    return { variants: await finance.currentCosts(tenantId) };
  });

  app.get("/v1/variants/:id/costs", read, async (request) => {
    const { tenantId } = actorAndTenant(requirePrincipal(request));
    const { id } = request.params as { id: string };
    return { costs: await finance.variantCosts(tenantId, id) };
  });

  app.put("/v1/variants/:id/cost", write, async (request) => {
    const { actor, tenantId } = actorAndTenant(requirePrincipal(request));
    const { id } = request.params as { id: string };
    const body = (request.body ?? {}) as { unitCostMinor?: unknown };
    const cost = await finance.setVariantCost(
      tenantId,
      actor.kind === "user" ? actor.id : null,
      id,
      body.unitCostMinor,
    );
    await recordAudit(request, audit, {
      action: "finance.unit_cost_set",
      objectType: "variant",
      objectId: id,
      after: cost,
    });
    return cost;
  });
}
