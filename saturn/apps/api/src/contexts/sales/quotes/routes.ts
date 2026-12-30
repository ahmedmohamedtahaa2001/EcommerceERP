import type { FastifyInstance } from "fastify";

import type { ApprovalService } from "../../automation/approvals/service";
import { recordAudit } from "../../platform/audit/record";
import type { AuditWriter } from "../../platform/audit/types";
import {
  actorAndTenant,
  requirePermission,
  requirePrincipal,
  userCan,
  type RequestAuthenticator,
} from "../../platform/auth/context";
import { ForbiddenError } from "../../platform/auth/errors";
import type { CancellationService } from "../orders/cancellation-service";
import type { QuoteService } from "./service";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Quotations and approvals (Botopia comparison). */
export function registerQuoteAndApprovalRoutes(
  app: FastifyInstance,
  options: {
    quotes: QuoteService;
    approvals: ApprovalService;
    cancellations?: CancellationService;
    requestAuth: RequestAuthenticator;
    audit: AuditWriter;
  },
): void {
  const { quotes, approvals, cancellations, requestAuth, audit } = options;
  const read = { preHandler: requirePermission(requestAuth, "orders:read") };
  const write = { preHandler: requirePermission(requestAuth, "orders:write") };
  const id = (request: { params: unknown }) => {
    const value = (request.params as { id: string }).id;
    if (!UUID.test(value)) throw Object.assign(new Error("Not found."), { statusCode: 404 });
    return value;
  };
  const userId = (actor: { kind: string; id: string }) => (actor.kind === "user" ? actor.id : null);

  // --- Quotes ----------------------------------------------------------------
  app.get("/v1/quotes", read, async (request) => {
    const { tenantId } = actorAndTenant(requirePrincipal(request));
    return { quotes: await quotes.list(tenantId, (request.query as { status?: string } | undefined)?.status) };
  });

  app.get("/v1/quotes/:id", read, async (request) => {
    const { tenantId } = actorAndTenant(requirePrincipal(request));
    return quotes.get(tenantId, id(request));
  });

  app.post("/v1/quotes", write, async (request, reply) => {
    const { actor, tenantId } = actorAndTenant(requirePrincipal(request));
    const quote = await quotes.create(tenantId, userId(actor), (request.body ?? {}) as Record<string, unknown>);
    await recordAudit(request, audit, { action: "quote.created", objectType: "quote", objectId: quote.id, after: quote });
    reply.status(201);
    return quote;
  });

  app.patch("/v1/quotes/:id", write, async (request) => {
    const { tenantId } = actorAndTenant(requirePrincipal(request));
    const quote = await quotes.update(tenantId, id(request), (request.body ?? {}) as Record<string, unknown>);
    await recordAudit(request, audit, { action: "quote.updated", objectType: "quote", objectId: quote.id, after: quote });
    return quote;
  });

  app.post("/v1/quotes/:id/send", write, async (request) => {
    const { actor, tenantId } = actorAndTenant(requirePrincipal(request));
    const quote = await quotes.send(tenantId, id(request), userId(actor));
    await recordAudit(request, audit, {
      action: quote.status === "pending_approval" ? "quote.approval_requested" : "quote.sent",
      objectType: "quote",
      objectId: quote.id,
      after: { status: quote.status, approvalId: quote.approvalId },
    });
    return quote;
  });

  app.post("/v1/quotes/:id/accept", write, async (request) => {
    const { tenantId } = actorAndTenant(requirePrincipal(request));
    const body = (request.body ?? {}) as { address?: unknown; payment?: unknown };
    const quote = await quotes.accept(tenantId, id(request), body);
    await recordAudit(request, audit, {
      action: "quote.accepted",
      objectType: "quote",
      objectId: quote.id,
      after: { orderId: quote.orderId },
    });
    return quote;
  });

  app.post("/v1/quotes/:id/lost", write, async (request) => {
    const { tenantId } = actorAndTenant(requirePrincipal(request));
    const quote = await quotes.markLost(tenantId, id(request), (request.body as { reason?: unknown } | undefined)?.reason);
    await recordAudit(request, audit, { action: "quote.lost", objectType: "quote", objectId: quote.id, after: { reason: quote.lostReason } });
    return quote;
  });

  app.get("/v1/quotes/:id/export", read, async (request, reply) => {
    const { tenantId } = actorAndTenant(requirePrincipal(request));
    const lang = (request.query as { lang?: string } | undefined)?.lang === "en" ? "en" : "ar";
    const { quote, file } = await quotes.toExcel(tenantId, id(request), lang);
    await recordAudit(request, audit, { action: "export.created", objectType: "quote", objectId: quote.id, after: { resource: "quote", quoteNumber: quote.quoteNumber } });
    reply.header("content-type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    reply.header("content-disposition", `attachment; filename="${quote.quoteNumber}.xlsx"`);
    return reply.send(file);
  });

  // --- Approvals -------------------------------------------------------------
  app.get("/v1/approvals", read, async (request) => {
    const { tenantId } = actorAndTenant(requirePrincipal(request));
    return { approvals: await approvals.list(tenantId, (request.query as { status?: string } | undefined)?.status) };
  });

  app.post(
    "/v1/approvals/:id/decide",
    { preHandler: requirePermission(requestAuth, "orders:read") },
    async (request, reply) => {
      const { actor, tenantId } = actorAndTenant(requirePrincipal(request));
      if (actor.kind !== "user" || !request.currentUser) {
        reply.status(403);
        return { error: "Only a person can decide an approval." };
      }
      const needs = approvals.rightFor[(await approvals.get(tenantId, id(request))).kind] ?? "approvals:decide";
      if (!userCan(request.currentUser, needs)) throw new ForbiddenError(needs);
      const isOwner = request.currentUser.role === "owner" || userCan(request.currentUser, "settings:write");
      const decided = await approvals.decide(
        tenantId,
        id(request),
        { userId: actor.id, isOwner },
        (request.body ?? {}) as { decision?: unknown; reason?: unknown },
      );
      await recordAudit(request, audit, {
        action: `approval.${decided.status}`,
        objectType: "approval_request",
        objectId: decided.id,
        after: { kind: decided.kind, subjectId: decided.subjectId, reason: decided.decisionReason },
      });
      // Approved and saved first; then looked at again and carried out, or shown as blocked.
      if (cancellations && decided.kind === "order.cancel" && decided.status === "approved") {
        const row = await cancellations.byApproval(tenantId, decided.id);
        const done = row && (await cancellations.carryOut(tenantId, row.id, { type: "user", id: actor.id }));
        if (done) await recordAudit(request, audit, { action: "order.cancellation_carried_out", objectType: "order", objectId: done.orderId, after: done });
        return { ...decided, cancellation: done };
      }
      return decided;
    },
  );
}
