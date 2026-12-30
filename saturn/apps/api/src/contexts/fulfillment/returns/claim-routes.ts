import type { FastifyInstance } from "fastify";

import { recordAudit } from "../../platform/audit/record";
import type { AuditWriter } from "../../platform/audit/types";
import { requirePermission, type RequestAuthenticator } from "../../platform/auth/context";
import { routeActor } from "../../platform/auth/route-helpers";
import type { ClaimService } from "./claim-service";

/** Claims against couriers. Idempotency: a second running claim of the same kind, or a repeated step, is a 409. */
export function registerClaimRoutes(
  app: FastifyInstance,
  options: { claims: ClaimService; requestAuth: RequestAuthenticator; audit: AuditWriter },
): void {
  const { claims, requestAuth, audit } = options;
  const bodyOf = (request: { body: unknown }) => (request.body ?? {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const amount = (v: unknown) => (v === undefined || v === null ? null : typeof v === "number" ? v : Number.NaN);

  app.get("/v1/claims", { preHandler: requirePermission(requestAuth, "orders:read") }, async (request) =>
    claims.overview(routeActor(request).tenantId));

  app.post("/v1/claims", { preHandler: requirePermission(requestAuth, "orders:write") }, async (request, reply) => {
    const { tenantId, actor } = routeActor(request);
    const body = bodyOf(request);
    const claim = await claims.create(tenantId, {
      orderId: str(body.orderId), type: str(body.type), description: str(body.description),
      amountMinor: amount(body.amountMinor), returnId: str(body.returnId) || null,
    }, actor.type === "user" ? actor.id : null);
    await recordAudit(request, audit, { action: "claim.created", objectType: "claim", objectId: claim.id, after: claim });
    reply.status(201);
    return claim;
  });

  app.post("/v1/claims/:id/step", { preHandler: requirePermission(requestAuth, "orders:write") }, async (request) => {
    const { tenantId } = routeActor(request);
    const { id } = request.params as { id: string };
    const body = bodyOf(request);
    const { before, claim } = await claims.step(tenantId, id, { to: str(body.to), amountMinor: amount(body.amountMinor), answer: str(body.answer) });
    await recordAudit(request, audit, {
      action: `claim.${claim.status}`, objectType: "claim", objectId: claim.id,
      before: { status: before.status, claimedMinor: before.claimedMinor },
      after: { status: claim.status, claimedMinor: claim.claimedMinor, agreedMinor: claim.agreedMinor, currency: claim.currency, answer: claim.answer },
    });
    return claim;
  });
}
