import type { Permission } from "@saturn/domain";
import type { FastifyInstance, FastifyRequest } from "fastify";

import { recordAudit } from "../../platform/audit/record";
import type { AuditWriter } from "../../platform/audit/types";
import { principalCan, requireMember, requirePermission, requirePrincipal, type RequestAuthenticator } from "../../platform/auth/context";
import { requestKeyOf, routeActor } from "../../platform/auth/route-helpers";
import { policyOf } from "../../platform/auth/access";
import { ForbiddenError } from "../../platform/auth/errors";
import type { BillActor, SupplierBillSteps } from "./bill-steps-service";
import { SupplierAccountError, type BillInput, type SupplierAccountService } from "./service";

/** What is owed to suppliers. New rows take an Idempotency-Key; taking a row back refuses a repeat. */
export function registerSupplierAccountRoutes(
  app: FastifyInstance,
  options: { supplierAccounts: SupplierAccountService; billSteps?: SupplierBillSteps; requestAuth: RequestAuthenticator; audit: AuditWriter },
): void {
  const { supplierAccounts: ledger, billSteps: steps, requestAuth, audit } = options;
  const read = { preHandler: requirePermission(requestAuth, "finance:read") };
  const write = { preHandler: requirePermission(requestAuth, "finance:write") };
  type Req = Parameters<typeof routeActor>[0] & { params: unknown; body: unknown };
  const who = (request: Req) => {
    const { tenantId, actor } = routeActor(request);
    return { tenantId, userId: actor.type === "user" ? actor.id : null, id: (request.params as { id?: string }).id ?? "", b: (request.body ?? {}) as Record<string, unknown> };
  };
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const num = (v: unknown) => (typeof v === "number" ? v : Number.NaN);
  const list = (v: unknown) => (Array.isArray(v) ? v : []).map((x) => (typeof x === "object" && x !== null ? x : {}) as Record<string, unknown>);

  const billOf = (b: Record<string, unknown>): BillInput => ({
    documentNumber: str(b.documentNumber), occurredOn: str(b.occurredOn), dueOn: str(b.dueOn) || null, note: str(b.note),
    goods: list(b.goods).map((g) => ({ poLineId: str(g.poLineId) || null, description: str(g.description), quantity: num(g.quantity), unitCostMinor: num(g.unitCostMinor) })),
    extras: list(b.extras).map((x) => ({ kind: str(x.kind), amountMinor: num(x.amountMinor), poId: str(x.poId) || null, description: str(x.description) })),
  });
  /** Under the approved policy, the signed-in person with exactly this right. Programs take no such step. */
  const person = (request: FastifyRequest, right: Permission): BillActor => {
    const principal = requirePrincipal(request);
    if (principal.kind !== "user" || !principalCan(principal, right)) throw new ForbiddenError(right);
    return { userId: principal.user.id, override: principalCan(principal, "supplier_bills:override") };
  };
  const inSteps = (request: FastifyRequest) => steps !== undefined && policyOf(requirePrincipal(request)) === "approved";

  /** Other rows that change what is owed or paid: the person who may record payments, never a program. */
  const recorder = (request: FastifyRequest) => { if (inSteps(request)) person(request, "supplier_payments:record"); };

  app.get("/v1/finance/suppliers", read, async (request) => ledger.overview(who(request).tenantId));
  app.get("/v1/finance/suppliers/:id", read, async (request) => ledger.account(who(request).tenantId, who(request).id));
  app.get("/v1/finance/supplier-entries/:id/lines", read, async (request) => ledger.lines(who(request).tenantId, who(request).id));

  app.post("/v1/finance/suppliers/:id/bills", write, async (request, reply) => {
    if (inSteps(request)) throw new SupplierAccountError("Enter the bill for approval; it counts once it is approved.", 409, "supplier-bill-steps");
    const { tenantId, userId, id, b } = who(request);
    const { entry, replayed } = await ledger.bill(tenantId, id, billOf(b), userId, requestKeyOf(request));
    if (!replayed) await recordAudit(request, audit, { action: "supplier_bill.recorded", objectType: "supplier_entry", objectId: entry.id, after: { ...entry, goods: b.goods, extras: b.extras } });
    reply.status(replayed ? 200 : 201);
    return entry;
  });

  app.post("/v1/finance/suppliers/:id/payments", write, async (request, reply) => {
    const { tenantId, userId, id, b } = who(request);
    const mayPay = inSteps(request) ? steps!.payer(tenantId, person(request, "supplier_payments:record"), b.overrideReason) : undefined;
    const { entry, replayed } = await ledger.pay(tenantId, id, {
      amountMinor: num(b.amountMinor), occurredOn: str(b.occurredOn), cashAccountId: str(b.cashAccountId) || null, reference: str(b.reference), note: str(b.note),
      allocations: list(b.allocations).map((a) => ({ debitId: str(a.debitId), amountMinor: num(a.amountMinor) })), confirmSame: b.confirmSame === true,
    }, userId, requestKeyOf(request), mayPay);
    if (!replayed) await recordAudit(request, audit, { action: "supplier_payment.recorded", objectType: "supplier_entry", objectId: entry.id, after: { ...entry, allocations: b.allocations ?? [], ...(str(b.overrideReason) ? { overrideReason: str(b.overrideReason) } : {}) } });
    reply.status(replayed ? 200 : 201);
    return entry;
  });

  app.post("/v1/finance/suppliers/:id/credits", write, async (request, reply) => {
    const { tenantId, userId, id, b } = who(request);
    recorder(request);
    const { entry, replayed } = await ledger.credit(tenantId, id, {
      billId: str(b.billId), occurredOn: str(b.occurredOn), documentNumber: str(b.documentNumber), note: str(b.note),
      amountMinor: typeof b.amountMinor === "number" ? b.amountMinor : null,
      lines: list(b.lines).map((l) => ({ billLineId: str(l.billLineId), quantity: num(l.quantity) })),
    }, userId, requestKeyOf(request));
    if (!replayed) await recordAudit(request, audit, { action: "supplier_credit.recorded", objectType: "supplier_entry", objectId: entry.id, after: { ...entry, lines: b.lines ?? [] } });
    reply.status(replayed ? 200 : 201);
    return entry;
  });

  app.post("/v1/finance/suppliers/:id/refunds", write, async (request, reply) => {
    const { tenantId, userId, id, b } = who(request);
    recorder(request);
    const { entry, replayed } = await ledger.refund(tenantId, id, {
      amountMinor: num(b.amountMinor), occurredOn: str(b.occurredOn), cashAccountId: str(b.cashAccountId) || null, note: str(b.note), confirmSame: b.confirmSame === true,
    }, userId, requestKeyOf(request));
    if (!replayed) await recordAudit(request, audit, { action: "supplier_refund.recorded", objectType: "supplier_entry", objectId: entry.id, after: entry });
    reply.status(replayed ? 200 : 201);
    return entry;
  });

  app.post("/v1/finance/suppliers/:id/corrections", write, async (request, reply) => {
    const { tenantId, userId, id, b } = who(request);
    recorder(request);
    // A debt written by hand would be a bill nobody approved.
    if (inSteps(request) && num(b.amountMinor) > 0 && !person(request, "supplier_payments:record").override) {
      throw new SupplierAccountError("Only the owner may add to what is owed without a bill.", 403, "supplier-owner-adds");
    }
    const { entry, replayed } = await ledger.correct(tenantId, id, { kind: str(b.kind), amountMinor: num(b.amountMinor), occurredOn: str(b.occurredOn), note: str(b.note) }, userId, requestKeyOf(request));
    if (!replayed) await recordAudit(request, audit, { action: "supplier_balance.corrected", objectType: "supplier_entry", objectId: entry.id, after: entry });
    reply.status(replayed ? 200 : 201);
    return entry;
  });

  app.post("/v1/finance/suppliers/:id/checks", write, async (request, reply) => {
    const { tenantId, userId, id, b } = who(request);
    const check = await ledger.check(tenantId, id, { asOf: str(b.asOf), theirMinor: num(b.theirMinor), note: str(b.note) }, userId);
    await recordAudit(request, audit, { action: "supplier_balance.checked", objectType: "supplier", objectId: id, after: check });
    reply.status(201);
    return check;
  });

  app.post("/v1/finance/supplier-allocations", write, async (request, reply) => {
    const { tenantId, userId, b } = who(request);
    const mayPay = inSteps(request) ? steps!.payer(tenantId, person(request, "supplier_payments:record"), b.overrideReason) : undefined;
    const result = await ledger.allocate(tenantId, { creditId: str(b.creditId), debitId: str(b.debitId), amountMinor: num(b.amountMinor) }, userId, mayPay);
    await recordAudit(request, audit, { action: "supplier_credit.used", objectType: "supplier_entry", objectId: result.credit.id, after: { debitId: result.debit.id, amountMinor: num(b.amountMinor), ...(str(b.overrideReason) ? { overrideReason: str(b.overrideReason) } : {}) } });
    reply.status(201);
    return result;
  });

  app.post("/v1/finance/supplier-allocations/undo", write, async (request) => {
    const { tenantId, userId, b } = who(request);
    recorder(request);
    const result = await ledger.unallocate(tenantId, { creditId: str(b.creditId), debitId: str(b.debitId), reason: str(b.reason) }, userId);
    await recordAudit(request, audit, { action: "supplier_credit.freed", objectType: "supplier_entry", objectId: str(b.creditId), after: { debitId: str(b.debitId), ...result, reason: str(b.reason) } });
    return result;
  });

  app.post("/v1/finance/supplier-entries/:id/reverse", write, async (request) => {
    const { tenantId, userId, id, b } = who(request);
    recorder(request);
    const { before, entry } = await ledger.reverse(tenantId, id, str(b.reason), userId);
    await recordAudit(request, audit, { action: "supplier_entry.reversed", objectType: "supplier_entry", objectId: entry.id, before, after: { reason: str(b.reason) } });
    return entry;
  });

  if (!steps) return;
  // ---- Bills in steps (approved policy) --------------------------------------
  const signedIn = { preHandler: requireMember(requestAuth) };
  const only = (request: FastifyRequest, ...rights: Permission[]) => {
    if (!inSteps(request)) throw new SupplierAccountError("This business records supplier bills in one step.", 409, "supplier-bill-one-step");
    if (!rights.some((r) => principalCan(requirePrincipal(request), r))) throw new ForbiddenError(rights[0]!);
  };
  const idOf = (request: FastifyRequest) => ({ tenantId: routeActor(request).tenantId, id: (request.params as { id: string }).id, b: (request.body ?? {}) as Record<string, unknown> });

  app.get("/v1/supplier-bills", signedIn, async (request) => {
    only(request, "supplier_bills:read");
    return steps.list(idOf(request).tenantId);
  });
  app.post("/v1/supplier-bills", signedIn, async (request, reply) => {
    only(request, "supplier_bills:submit");
    const { tenantId, userId, b } = who(request);
    const { draft, replayed } = await steps.submit(tenantId, str(b.supplierId), billOf(b), userId, requestKeyOf(request));
    if (!replayed) await recordAudit(request, audit, { action: "supplier_bill.submitted", objectType: "supplier_bill", objectId: draft.id, after: draft });
    reply.status(replayed ? 200 : 201);
    return draft;
  });
  app.post("/v1/supplier-bills/:id/review", signedIn, async (request) => {
    only(request, "supplier_bills:review");
    const { tenantId, id, b } = idOf(request);
    const draft = await steps.review(tenantId, id, person(request, "supplier_bills:review"), b.overrideReason);
    await recordAudit(request, audit, { action: "supplier_bill.reviewed", objectType: "supplier_bill", objectId: id, after: draft });
    return draft;
  });
  app.post("/v1/supplier-bills/:id/approve", signedIn, async (request) => {
    only(request, "supplier_bills:approve");
    const { tenantId, id, b } = idOf(request);
    const { draft, replayed } = await steps.approve(tenantId, id, person(request, "supplier_bills:approve"), b.overrideReason);
    if (!replayed) await recordAudit(request, audit, { action: "supplier_bill.approved", objectType: "supplier_bill", objectId: id, after: draft });
    return draft;
  });
  app.post("/v1/supplier-bills/:id/return", signedIn, async (request) => {
    only(request, "supplier_bills:review", "supplier_bills:approve");
    const { tenantId, id, b } = idOf(request);
    const right = principalCan(requirePrincipal(request), "supplier_bills:review") ? "supplier_bills:review" : "supplier_bills:approve";
    const draft = await steps.giveBack(tenantId, id, person(request, right), b.reason);
    await recordAudit(request, audit, { action: "supplier_bill.returned", objectType: "supplier_bill", objectId: id, after: draft });
    return draft;
  });
  app.put("/v1/supplier-bills/limit", signedIn, async (request) => {
    only(request, "supplier_bills:override");
    person(request, "supplier_bills:override");
    const { tenantId, b } = idOf(request);
    const before = await steps.limit(tenantId);
    const limitMinor = await steps.setLimit(tenantId, b.limitMinor ?? null);
    await recordAudit(request, audit, { action: "supplier_bill.limit_changed", objectType: "setting", objectId: null, before: { limitMinor: before }, after: { limitMinor } });
    return { limitMinor };
  });
}
