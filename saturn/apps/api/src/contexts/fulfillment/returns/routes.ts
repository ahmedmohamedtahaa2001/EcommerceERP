import { paginationOf, toPage } from "../../platform/platform/list-contract";
import { requirePermission } from "../../platform/auth/context";
import { recordAudit } from "../../platform/audit/record";
import { routeActor as actor, routeTenantId as tenantOf } from "../../platform/auth/route-helpers";
import type { AuditWriter } from "../../platform/audit/types";
import { ExchangeService } from "./exchange-service";
import type { FastifyInstance } from "fastify";
import type { RequestAuthenticator } from "../../platform/auth/context";
import { ReturnsService } from "./service";
import { ScorecardService } from "../../analytics/scorecards/service";

export interface ReturnsRouteDeps {
  requestAuth: RequestAuthenticator;
  audit: AuditWriter;
  returns: ReturnsService;
  exchanges: ExchangeService;
  scorecards: ScorecardService;
}

export function registerReturnsRoutes(
  app: FastifyInstance,
  deps: ReturnsRouteDeps,
): void {
  const { requestAuth, audit, returns, exchanges, scorecards } = deps;

  // ---- Returns & refunds ---------------------------------------------------
  app.post(
    "/v1/returns",
    { preHandler: requirePermission(requestAuth, "orders:write") },
    async (request, reply) => {
      const { tenantId, actor: who } = actor(request);
      const body = (request.body ?? {}) as Record<string, unknown>;
      const result = await returns.createReturn(tenantId, {
        orderId: String(body.orderId ?? ""),
        reasonCode: String(body.reasonCode ?? ""),
        lines: (body.lines ?? []) as {
          orderLineId: string;
          quantity: number;
        }[],
        exchange:
          body.exchange && typeof body.exchange === "object"
            ? (body.exchange as { variantId: string; quantity: number })
            : null,
      });
      await recordAudit(request, audit, {
        action: "return.created",
        objectType: "return",
        objectId: result.id,
        after: result,
      });
      void who;
      reply.status(201);
      return result;
    },
  );

  app.get(
    "/v1/returns",
    { preHandler: requirePermission(requestAuth, "orders:read") },
    async (request) => {
      const { tenantId } = actor(request);
      const query = request.query as { status?: string };
      const { limit, cursor } = paginationOf(request);
      const rows = await returns.listReturns(tenantId, {
        ...(query.status !== undefined ? { status: query.status } : {}),
        limit: limit + 1,
        cursor,
      });
      const page = toPage(rows, limit);
      return { returns: page.items, nextCursor: page.nextCursor };
    },
  );

  app.get(
    "/v1/refunds",
    { preHandler: requirePermission(requestAuth, "refunds:approve") },
    async (request) => {
      const { tenantId } = actor(request);
      const query = request.query as { status?: string };
      const { limit, cursor } = paginationOf(request);
      const rows = await returns.listRefunds(tenantId, {
        ...(query.status !== undefined ? { status: query.status } : {}),
        limit: limit + 1,
        cursor,
      });
      const page = toPage(rows, limit);
      return { refunds: page.items, nextCursor: page.nextCursor };
    },
  );

  app.get(
    "/v1/returns/summary",
    { preHandler: requirePermission(requestAuth, "orders:read") },
    async (request) => {
      const { tenantId } = actor(request);
      return returns.returnSummary(tenantId);
    },
  );

  app.get(
    "/v1/returns/:id",
    { preHandler: requirePermission(requestAuth, "orders:read") },
    async (request) => {
      const { id } = request.params as { id: string };
      const { tenantId } = actor(request);
      return returns.getReturn(tenantId, id);
    },
  );

  app.post(
    "/v1/returns/:id/transition",
    { preHandler: requirePermission(requestAuth, "orders:write") },
    async (request) => {
      const { id } = request.params as { id: string };
      const { tenantId, actor: who } = actor(request);
      const body = (request.body ?? {}) as Record<string, unknown>;
      const result = await returns.transition(
        tenantId,
        id,
        String(body.status ?? "") as Parameters<typeof returns.transition>[2],
        {
          locationId: typeof body.locationId === "string" ? body.locationId : null,
          actor: { type: "user", id: who.id },
        },
      );
      await recordAudit(request, audit, {
        action: "return.transitioned",
        objectType: "return",
        objectId: id,
        after: result,
      });
      return result;
    },
  );

  app.post(
    "/v1/returns/:id/disposition",
    { preHandler: requirePermission(requestAuth, "inventory:write") },
    async (request) => {
      const { id } = request.params as { id: string };
      const { tenantId, actor: who } = actor(request);
      const body = (request.body ?? {}) as Record<string, unknown>;
      const result = await returns.applyDisposition(
        tenantId,
        id,
        {
          disposition: String(body.disposition ?? "") as "restock",
          locationId: String(body.locationId ?? ""),
          variantIdByLine: (body.variantIdByLine ?? {}) as Record<
            string,
            string
          >,
        },
        who,
      );
      await recordAudit(request, audit, {
        action: "return.dispositioned",
        objectType: "return",
        objectId: id,
        after: result,
      });
      return result;
    },
  );

  app.post(
    "/v1/refunds",
    { preHandler: requirePermission(requestAuth, "refunds:approve") },
    async (request, reply) => {
      const { tenantId, actor: who } = actor(request);
      const body = (request.body ?? {}) as Record<string, unknown>;
      const refund = await returns.requestRefund(
        tenantId,
        {
          orderId: String(body.orderId ?? ""),
          returnId: typeof body.returnId === "string" ? body.returnId : null,
          amountMinor: Number(body.amountMinor ?? 0),
        },
        who.id,
      );
      await recordAudit(request, audit, {
        action: "refund.requested",
        objectType: "refund",
        objectId: refund.id,
        after: refund,
      });
      reply.status(201);
      return refund;
    },
  );

  app.post(
    "/v1/refunds/:id/approve",
    { preHandler: requirePermission(requestAuth, "refunds:approve") },
    async (request) => {
      const { id } = request.params as { id: string };
      const { tenantId, actor: who } = actor(request);
      const result = await returns.approveRefund(tenantId, id, who.id);
      await recordAudit(request, audit, {
        action: "refund.approved",
        objectType: "refund",
        objectId: id,
        after: result,
      });
      return result;
    },
  );

  app.post(
    "/v1/exchanges",
    { preHandler: requirePermission(requestAuth, "orders:write") },
    async (request, reply) => {
      const { tenantId } = actor(request);
      const body = (request.body ?? {}) as Record<string, unknown>;
      const result = await exchanges.exchange(tenantId, {
        orderId: String(body.orderId ?? ""),
        originalLineId: String(body.originalLineId ?? ""),
        replacementVariantId: String(body.replacementVariantId ?? ""),
        replacementQuantity: Number(body.replacementQuantity ?? 0),
      });
      await recordAudit(request, audit, {
        action: "exchange.created",
        objectType: "order",
        objectId: String(body.orderId ?? ""),
        after: result,
      });
      reply.status(201);
      return result;
    },
  );

  app.post(
    "/v1/claims",
    { preHandler: requirePermission(requestAuth, "orders:write") },
    async (request, reply) => {
      const tenantId = tenantOf(request);
      const body = (request.body ?? {}) as Record<string, unknown>;
      const claim = await scorecards.createClaim(tenantId, {
        carrier: String(body.carrier ?? ""),
        shipmentId: (body.shipmentId as string) ?? null,
        type: (body.type as "lost") ?? "lost",
        description: String(body.description ?? ""),
        evidence: (body.evidence as string[]) ?? [],
      });
      await recordAudit(request, audit, {
        action: "claim.created",
        objectType: "claim",
        objectId: claim.id,
        after: claim,
      });
      reply.status(201);
      return claim;
    },
  );

  app.post(
    "/v1/claims/:id/close",
    { preHandler: requirePermission(requestAuth, "orders:write") },
    async (request) => {
      const { id } = request.params as { id: string };
      const tenantId = tenantOf(request);
      const body = (request.body ?? {}) as Record<string, unknown>;
      const result = await scorecards.closeClaim(tenantId, id, {
        waived: body.waived === true,
        evidence: (body.evidence as string[]) ?? [],
      });
      await recordAudit(request, audit, {
        action: "claim.closed",
        objectType: "claim",
        objectId: id,
        after: result,
      });
      return result;
    },
  );

  // ---- Tickets and inbox ---------------------------------------------------
}
