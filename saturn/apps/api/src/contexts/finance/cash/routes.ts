import type { FastifyInstance } from "fastify";

import { recordAudit } from "../../platform/audit/record";
import type { AuditWriter } from "../../platform/audit/types";
import { requirePermission, type RequestAuthenticator } from "../../platform/auth/context";
import { requestKeyOf, routeActor } from "../../platform/auth/route-helpers";
import type { CashService } from "./service";

/** Cash accounts. Movements and transfers take an Idempotency-Key; the other steps refuse a repeat. */
export function registerCashRoutes(
  app: FastifyInstance,
  options: { cash: CashService; requestAuth: RequestAuthenticator; audit: AuditWriter },
): void {
  const { cash, requestAuth, audit } = options;
  const read = { preHandler: requirePermission(requestAuth, "finance:read") };
  const write = { preHandler: requirePermission(requestAuth, "finance:write") };
  const who = (request: Parameters<typeof routeActor>[0]) => {
    const { tenantId, actor } = routeActor(request);
    return { tenantId, userId: actor.type === "user" ? actor.id : null };
  };
  const bodyOf = (request: { body: unknown }) => (request.body ?? {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const num = (v: unknown) => (typeof v === "number" ? v : Number.NaN);
  const idOf = (request: { params: unknown }) => (request.params as { id: string }).id;

  app.get("/v1/finance/cash", read, async (request) => cash.overview(who(request).tenantId));
  app.get("/v1/finance/cash/accounts/:id/movements", read, async (request) => cash.movements(who(request).tenantId, idOf(request)));

  app.post("/v1/finance/cash/accounts", write, async (request, reply) => {
    const { tenantId, userId } = who(request);
    const b = bodyOf(request);
    const account = await cash.createAccount(tenantId, { name: str(b.name), kind: str(b.kind), holder: str(b.holder) }, userId);
    await recordAudit(request, audit, { action: "cash_account.created", objectType: "cash_account", objectId: account.id, after: account });
    reply.status(201);
    return account;
  });

  app.put("/v1/finance/cash/accounts/:id", write, async (request) => {
    const { tenantId } = who(request);
    const b = bodyOf(request);
    const { before, account } = await cash.updateAccount(tenantId, idOf(request), { name: str(b.name), holder: str(b.holder), active: b.active !== false });
    await recordAudit(request, audit, { action: "cash_account.updated", objectType: "cash_account", objectId: account.id, before, after: account });
    return account;
  });

  app.post("/v1/finance/cash/movements", write, async (request, reply) => {
    const { tenantId, userId } = who(request);
    const b = bodyOf(request);
    const { movement, replayed } = await cash.record(tenantId, {
      accountId: str(b.accountId), kind: str(b.kind), amountMinor: num(b.amountMinor), occurredOn: str(b.occurredOn), note: str(b.note),
    }, userId, requestKeyOf(request));
    if (!replayed) await recordAudit(request, audit, { action: "cash_movement.recorded", objectType: "cash_movement", objectId: movement.id, after: movement });
    reply.status(replayed ? 200 : 201);
    return movement;
  });

  app.post("/v1/finance/cash/counts", write, async (request, reply) => {
    const { tenantId, userId } = who(request);
    const b = bodyOf(request);
    const { before, movement } = await cash.count(tenantId, { accountId: str(b.accountId), countedMinor: num(b.countedMinor), note: str(b.note) }, userId);
    await recordAudit(request, audit, { action: "cash_account.counted", objectType: "cash_movement", objectId: movement.id, before: { balanceMinor: before }, after: movement });
    reply.status(201);
    return movement;
  });

  app.post("/v1/finance/cash/transfers", write, async (request, reply) => {
    const { tenantId, userId } = who(request);
    const b = bodyOf(request);
    const { movement, replayed } = await cash.transfer(tenantId, {
      fromId: str(b.fromId), toId: str(b.toId), amountMinor: num(b.amountMinor), occurredOn: str(b.occurredOn), note: str(b.note),
    }, userId, requestKeyOf(request));
    if (!replayed) await recordAudit(request, audit, { action: "cash_transfer.recorded", objectType: "cash_movement", objectId: movement.id, after: { ...movement, toId: str(b.toId) } });
    reply.status(replayed ? 200 : 201);
    return movement;
  });

  app.post("/v1/finance/cash/payouts", write, async (request, reply) => {
    const { tenantId, userId } = who(request);
    const b = bodyOf(request);
    const movement = await cash.placePayout(tenantId, { payoutId: str(b.payoutId), accountId: str(b.accountId) }, userId);
    await recordAudit(request, audit, { action: "courier_payout.placed", objectType: "cash_movement", objectId: movement.id, after: movement });
    reply.status(201);
    return movement;
  });

  app.post("/v1/finance/cash/movements/:id/reverse", write, async (request) => {
    const { tenantId, userId } = who(request);
    const reason = str(bodyOf(request).reason);
    const movement = await cash.reverse(tenantId, idOf(request), reason, userId);
    await recordAudit(request, audit, { action: "cash_movement.reversed", objectType: "cash_movement", objectId: movement.id, before: { amountMinor: movement.amountMinor, kind: movement.kind }, after: { reason } });
    return movement;
  });
}
