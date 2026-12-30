import type { FastifyInstance } from "fastify";

import { recordAudit } from "../../platform/audit/record";
import type { AuditWriter } from "../../platform/audit/types";
import { requirePermission, type RequestAuthenticator } from "../../platform/auth/context";
import { requestKeyOf, routeActor } from "../../platform/auth/route-helpers";
import type { PayoutService } from "./payout-service";

/**
 * Money received from couriers: enter, link to statements, explain, take back.
 * Entering takes an Idempotency-Key; the other steps refuse or ignore a repeat.
 */
export function registerPayoutRoutes(
  app: FastifyInstance,
  options: { payouts: PayoutService; requestAuth: RequestAuthenticator; audit: AuditWriter },
): void {
  const { payouts, requestAuth, audit } = options;
  const read = { preHandler: requirePermission(requestAuth, "finance:read") };
  const write = { preHandler: requirePermission(requestAuth, "finance:write") };
  const who = (request: Parameters<typeof routeActor>[0]) => {
    const { tenantId, actor } = routeActor(request);
    return { tenantId, userId: actor.type === "user" ? actor.id : null };
  };
  const bodyOf = (request: { body: unknown }) => (request.body ?? {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" ? v : "");

  app.get("/v1/finance/payouts", read, async (request) => payouts.overview(who(request).tenantId));

  app.post("/v1/finance/payouts", write, async (request, reply) => {
    const { tenantId, userId } = who(request);
    const body = bodyOf(request);
    const { payout, replayed } = await payouts.create(tenantId, {
      carrier: str(body.carrier),
      receivedOn: str(body.receivedOn),
      amountMinor: typeof body.amountMinor === "number" ? body.amountMinor : Number.NaN,
      currency: str(body.currency) || undefined,
      reference: str(body.reference),
      note: str(body.note),
      confirmSame: body.confirmSame === true,
    }, userId, requestKeyOf(request));
    if (!replayed) {
      await recordAudit(request, audit, { action: "courier_payout.recorded", objectType: "courier_payout", objectId: payout.id, after: payout });
    }
    reply.status(replayed ? 200 : 201);
    return payout;
  });

  app.post("/v1/finance/payouts/:id/reverse", write, async (request) => {
    const { tenantId, userId } = who(request);
    const { id } = request.params as { id: string };
    const { before, payout, replayed } = await payouts.reverse(tenantId, id, str(bodyOf(request).reason), userId);
    if (!replayed) {
      await recordAudit(request, audit, {
        action: "courier_payout.reversed", objectType: "courier_payout", objectId: id,
        before: { statements: before.statements, explanation: before.explanation },
        after: { amountMinor: payout.amountMinor, currency: payout.currency, reason: str(bodyOf(request).reason) },
      });
    }
    return payout;
  });

  app.post("/v1/finance/payouts/:id/explain", write, async (request) => {
    const { tenantId, userId } = who(request);
    const { id } = request.params as { id: string };
    const { before, payout } = await payouts.explain(tenantId, id, str(bodyOf(request).reason), userId);
    await recordAudit(request, audit, {
      action: "courier_payout.explained", objectType: "courier_payout", objectId: id,
      before: { explanation: before }, after: { explanation: payout.explanation },
    });
    return payout;
  });

  app.post("/v1/finance/payouts/:id/statements", write, async (request) => {
    const { tenantId, userId } = who(request);
    const { id } = request.params as { id: string };
    const body = bodyOf(request);
    const amountMinor = typeof body.amountMinor === "number" ? body.amountMinor : Number.NaN;
    const payout = await payouts.link(tenantId, id, str(body.fileId), amountMinor, userId);
    await recordAudit(request, audit, {
      action: "courier_payout.linked", objectType: "courier_payout", objectId: id, after: { fileId: str(body.fileId), amountMinor },
    });
    return payout;
  });

  app.post("/v1/finance/payouts/:id/statements/:fileId/remove", write, async (request) => {
    const { tenantId } = who(request);
    const { id, fileId } = request.params as { id: string; fileId: string };
    const { payout, removedMinor } = await payouts.unlink(tenantId, id, fileId);
    await recordAudit(request, audit, {
      action: "courier_payout.unlinked", objectType: "courier_payout", objectId: id, before: { fileId, amountMinor: removedMinor },
    });
    return payout;
  });
}
