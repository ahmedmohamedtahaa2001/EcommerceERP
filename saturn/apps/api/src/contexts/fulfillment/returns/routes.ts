import { paginationOf, toPage } from "../../platform/platform/list-contract";
import { principalCan, requirePermission, requirePrincipal } from "../../platform/auth/context";
import { ForbiddenError } from "../../platform/auth/errors";
import { recordAudit } from "../../platform/audit/record";
import { routeActor as actor, routeTenantId as tenantOf } from "../../platform/auth/route-helpers";
import type { AuditWriter } from "../../platform/audit/types";
import { ExchangeService } from "./exchange-service";
import type { FastifyInstance } from "fastify";
import type { RequestAuthenticator } from "../../platform/auth/context";
import { ReturnsError, ReturnsService, type InspectionResult } from "./service";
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
    { preHandler: requirePermission(requestAuth, "orders:read") },
    async (request) => {
      const { id } = request.params as { id: string };
      const { tenantId, actor: who } = actor(request);
      const body = (request.body ?? {}) as Record<string, unknown>;
      // Receiving the parcel is warehouse work; every other step is the office's.
      const principal = requirePrincipal(request);
      if (!principalCan(principal, "orders:write") && !(body.status === "received" && principalCan(principal, "inventory:write"))) {
        throw new ForbiddenError("orders:write");
      }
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

  /** What was found in the parcel, per line and quantity; sellable units go back to stock. */
  app.post(
    "/v1/returns/:id/inspection",
    { preHandler: requirePermission(requestAuth, "inventory:write") },
    async (request) => {
      const { id } = request.params as { id: string };
      const { tenantId, actor: who } = actor(request);
      const body = (request.body ?? {}) as { results?: unknown };
      const results = (Array.isArray(body.results) ? body.results : []).map((r: Record<string, unknown>) => ({
        orderLineId: String(r?.orderLineId ?? ""),
        outcome: String(r?.outcome ?? "") as InspectionResult["outcome"],
        quantity: Number(r?.quantity),
        locationId: typeof r?.locationId === "string" && r.locationId !== "" ? r.locationId : null,
        note: typeof r?.note === "string" ? r.note : null,
      }));
      const result = await returns.inspect(tenantId, id, results, who);
      await recordAudit(request, audit, {
        action: "return.inspected",
        objectType: "return",
        objectId: id,
        after: { ...result, results },
      });
      return result;
    },
  );

  /** A refused parcel arrived back: opens its return, ready to inspect. */
  app.post(
    "/v1/returns/refused",
    { preHandler: requirePermission(requestAuth, "inventory:write") },
    async (request, reply) => {
      const { tenantId } = actor(request);
      const body = (request.body ?? {}) as { orderId?: unknown };
      const result = await returns.receiveRefused(tenantId, String(body.orderId ?? ""));
      await recordAudit(request, audit, {
        action: "return.refused_received",
        objectType: "return",
        objectId: result.id,
        after: { ...result, orderId: body.orderId },
      });
      reply.status(201);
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
        who.type === "user" ? who.id : null,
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
      if (who.type !== "user") throw new ReturnsError("Only a signed-in person can approve a refund.", 403);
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
