import type { FastifyInstance, FastifyRequest } from "fastify";

import { recordAudit } from "../../platform/audit/record";
import type { AuditWriter } from "../../platform/audit/types";
import { principalCan, requirePermission, requirePrincipal, type Principal, type RequestAuthenticator } from "../../platform/auth/context";
import { routeActor } from "../../platform/auth/route-helpers";
import type { Asker, CancellationService } from "./cancellation-service";

export function askerOf(principal: Principal): Asker {
  return {
    actor: principal.kind === "user" ? { type: "user", id: principal.user.id } : { type: "api_key", id: principal.apiKey.id },
    can: (permission) => principalCan(principal, permission),
  };
}

/** Cancellations that wait, and what is in their way. New ones come from the order, the call and the message. */
export function registerCancellationRoutes(
  app: FastifyInstance,
  options: { cancellations: CancellationService; requestAuth: RequestAuthenticator; audit: AuditWriter },
): void {
  const { cancellations, requestAuth, audit } = options;
  const read = { preHandler: requirePermission(requestAuth, "orders:read") };

  app.get("/v1/cancellations", read, async (request) => {
    const q = (request.query ?? {}) as { orderId?: string; open?: string };
    return { cancellations: await cancellations.list(routeActor(request).tenantId, { orderId: q.orderId, open: q.open === "true" }) };
  });

  const asked = (request: FastifyRequest) => ({
    tenantId: routeActor(request).tenantId, id: (request.params as { id: string }).id,
    by: askerOf(requirePrincipal(request)), body: (request.body ?? {}) as Record<string, unknown>,
  });

  app.post("/v1/cancellations/:id/retry", read, async (request) => {
    const { tenantId, id, by } = asked(request);
    cancellations.mayAct(by);
    const before = await cancellations.get(tenantId, id);
    const after = await cancellations.carryOut(tenantId, id, by.actor);
    await recordAudit(request, audit, { action: "order.cancellation_retried", objectType: "order", objectId: after.orderId, before, after });
    return after;
  });

  app.post("/v1/cancellations/:id/payment", read, async (request) => {
    const { tenantId, id, by, body } = asked(request);
    const before = await cancellations.get(tenantId, id);
    const after = await cancellations.settlePayment(tenantId, id, by, { disposition: body.disposition, reference: body.reference });
    await recordAudit(request, audit, { action: "order.cancellation_payment_settled", objectType: "order", objectId: after.orderId, before, after });
    return after;
  });

  app.post("/v1/cancellations/:id/withdraw", read, async (request) => {
    const { tenantId, id, by, body } = asked(request);
    const before = await cancellations.get(tenantId, id);
    const after = await cancellations.withdraw(tenantId, id, by, body.reason);
    await recordAudit(request, audit, { action: "order.cancellation_withdrawn", objectType: "order", objectId: after.orderId, before, after });
    return after;
  });
}
