import {
  mfgCompleteOrderSchema,
  mfgHoldOrderSchema,
  mfgOrderInputSchema,
  mfgOrderUpdateSchema,
  mfgRecordRunSchema,
  mfgRunCountsSchema,
  mfgSettlementSchema,
  mfgSkipJobSchema,
  mfgStartRunSchema,
} from "@saturn/contracts";
import type { FastifyInstance, FastifyRequest } from "fastify";

import { recordAudit } from "../../platform/audit/record";
import type { AuditWriter } from "../../platform/audit/types";
import { actorAndTenant, requirePermission, requirePrincipal, type RequestAuthenticator } from "../../platform/auth/context";
import { routeTenantId as tenantOf } from "../../platform/auth/route-helpers";
import { paginationOf, toPage } from "../../platform/platform/list-contract";
import { parseInput } from "../engineering/errors";
import type { ProductionActor, ProductionService } from "./service";

export interface ProductionRouteDeps {
  requestAuth: RequestAuthenticator;
  audit: AuditWriter;
  production: ProductionService;
}

function actorOf(request: FastifyRequest): { tenantId: string; actor: ProductionActor } {
  const { actor, tenantId } = actorAndTenant(requirePrincipal(request));
  return { tenantId, actor: { id: actor.id, isUser: actor.kind === "user" } };
}

/** Manufacturing orders, the shop floor and the factory overview. */
export function registerProductionRoutes(app: FastifyInstance, deps: ProductionRouteDeps): void {
  const { requestAuth, audit, production } = deps;
  const read = { preHandler: requirePermission(requestAuth, "manufacturing:read") };
  const write = { preHandler: requirePermission(requestAuth, "manufacturing:write") };
  const approve = { preHandler: requirePermission(requestAuth, "manufacturing:approve") };
  const execute = { preHandler: requirePermission(requestAuth, "manufacturing:execute") };

  app.get("/v1/manufacturing/overview", read, async (request) => production.overview(tenantOf(request)));

  // ---- Manufacturing orders ----------------------------------------------------
  app.get("/v1/manufacturing/orders", read, async (request) => {
    const q = request.query as { status?: string; productId?: string };
    const { limit, cursor } = paginationOf(request);
    const rows = await production.listOrders(tenantOf(request), {
      ...(q.status ? { status: q.status } : {}),
      ...(q.productId ? { productId: q.productId } : {}),
      limit: limit + 1,
      cursor: cursor ?? null,
    });
    const page = toPage(rows, limit);
    return { orders: page.items, nextCursor: page.nextCursor };
  });

  app.get("/v1/manufacturing/orders/:id", read, async (request) => {
    const { id } = request.params as { id: string };
    return production.getOrder(tenantOf(request), id);
  });

  app.post("/v1/manufacturing/orders", write, async (request, reply) => {
    const input = parseInput(mfgOrderInputSchema, request.body);
    const { tenantId, actor } = actorOf(request);
    const mo = await production.createOrder(tenantId, input, actor);
    await recordAudit(request, audit, { action: "mfg_order.created", objectType: "mfg_order", objectId: mo.id, after: summary(mo) });
    reply.status(201);
    return mo;
  });

  app.put("/v1/manufacturing/orders/:id", write, async (request) => {
    const { id } = request.params as { id: string };
    const input = parseInput(mfgOrderUpdateSchema, request.body);
    const mo = await production.updateDraft(tenantOf(request), id, input);
    await recordAudit(request, audit, { action: "mfg_order.updated", objectType: "mfg_order", objectId: id, after: summary(mo) });
    return mo;
  });

  app.post("/v1/manufacturing/orders/:id/release", approve, async (request) => {
    const { id } = request.params as { id: string };
    const { tenantId, actor } = actorOf(request);
    const mo = await production.release(tenantId, id, actor);
    await recordAudit(request, audit, {
      action: "mfg_order.released",
      objectType: "mfg_order",
      objectId: id,
      after: { ...summary(mo), bomVersion: mo.bomVersion, routingVersion: mo.routingVersion },
    });
    return mo;
  });

  app.post("/v1/manufacturing/orders/:id/cancel", approve, async (request) => {
    const { id } = request.params as { id: string };
    const mo = await production.cancel(tenantOf(request), id);
    await recordAudit(request, audit, { action: "mfg_order.cancelled", objectType: "mfg_order", objectId: id, after: summary(mo) });
    return mo;
  });

  app.post("/v1/manufacturing/orders/:id/hold", approve, async (request) => {
    const { id } = request.params as { id: string };
    const input = parseInput(mfgHoldOrderSchema, request.body);
    const { tenantId, actor } = actorOf(request);
    const mo = await production.hold(tenantId, id, input.reason, actor);
    await recordAudit(request, audit, { action: "mfg_order.held", objectType: "mfg_order", objectId: id, after: { ...summary(mo), reason: input.reason } });
    return mo;
  });

  app.post("/v1/manufacturing/orders/:id/resume", approve, async (request) => {
    const { id } = request.params as { id: string };
    const mo = await production.resume(tenantOf(request), id);
    await recordAudit(request, audit, { action: "mfg_order.resumed", objectType: "mfg_order", objectId: id, after: summary(mo) });
    return mo;
  });

  app.post("/v1/manufacturing/orders/:id/complete", approve, async (request) => {
    const { id } = request.params as { id: string };
    const input = parseInput(mfgCompleteOrderSchema, request.body);
    const { tenantId, actor } = actorOf(request);
    const mo = await production.complete(tenantId, id, input.finished, actor);
    await recordAudit(request, audit, {
      action: "mfg_order.completed",
      objectType: "mfg_order",
      objectId: id,
      after: { ...summary(mo), finished: input.finished },
    });
    return mo;
  });

  // ---- Shop floor ------------------------------------------------------------------
  app.get("/v1/manufacturing/jobs", read, async (request) => {
    const q = request.query as { department?: string; status?: string };
    const { tenantId, actor } = actorOf(request);
    return {
      jobs: await production.floorJobs(
        tenantId,
        {
          ...(q.department ? { department: q.department } : {}),
          ...(q.status ? { statuses: q.status.split(",").filter(Boolean) } : {}),
        },
        actor,
      ),
    };
  });

  app.get("/v1/manufacturing/jobs/:id", read, async (request) => {
    const { id } = request.params as { id: string };
    return production.getJob(tenantOf(request), id);
  });

  // Recording work is safe to repeat: the body's idempotencyKey (one per form
  // on the shop floor) returns the run already made for it, so a double tap or
  // a retry on a weak connection never counts pieces twice. Finishing a run
  // refuses a second finish (mfg-run-closed); release, cancel, complete and
  // skip refuse a repeat because the order or step has already moved on.
  app.post("/v1/manufacturing/jobs/:id/runs/start", execute, async (request, reply) => {
    const { id } = request.params as { id: string };
    const input = parseInput(mfgStartRunSchema, request.body);
    const { tenantId, actor } = actorOf(request);
    const run = await production.startRun(tenantId, id, input, actor);
    await recordAudit(request, audit, { action: "mfg_run.started", objectType: "mfg_job", objectId: id, after: run });
    reply.status(201);
    return run;
  });

  app.post("/v1/manufacturing/runs/:id/finish", execute, async (request) => {
    const { id } = request.params as { id: string };
    const input = parseInput(mfgRunCountsSchema, request.body);
    const run = await production.finishRun(tenantOf(request), id, input);
    await recordAudit(request, audit, { action: "mfg_run.finished", objectType: "mfg_job", objectId: run.jobId, after: run });
    return run;
  });

  app.post("/v1/manufacturing/jobs/:id/runs", execute, async (request, reply) => {
    const { id } = request.params as { id: string };
    const input = parseInput(mfgRecordRunSchema, request.body);
    const { tenantId, actor } = actorOf(request);
    const run = await production.recordRun(tenantId, id, input, actor);
    await recordAudit(request, audit, { action: "mfg_run.recorded", objectType: "mfg_job", objectId: id, after: run });
    reply.status(201);
    return run;
  });

  app.post("/v1/manufacturing/jobs/:id/settle", execute, async (request) => {
    const { id } = request.params as { id: string };
    const input = parseInput(mfgSettlementSchema, request.body);
    const { tenantId, actor } = actorOf(request);
    const job = await production.settle(tenantId, id, input, actor);
    await recordAudit(request, audit, { action: "mfg_job.settled", objectType: "mfg_job", objectId: id, after: { ...input, job } });
    return job;
  });

  app.post("/v1/manufacturing/jobs/:id/skip", approve, async (request) => {
    const { id } = request.params as { id: string };
    const input = parseInput(mfgSkipJobSchema, request.body);
    const job = await production.skip(tenantOf(request), id);
    await recordAudit(request, audit, { action: "mfg_job.skipped", objectType: "mfg_job", objectId: id, after: { reason: input.reason, job } });
    return job;
  });
}

/** What the audit log keeps of an MO (not its whole snapshot). */
function summary(mo: { id: string; number: string; status: string; productId: string; plannedQty: number; finishedQty: number; lines: { variantId: string; plannedQty: number; finishedQty: number }[] }) {
  return {
    number: mo.number,
    status: mo.status,
    productId: mo.productId,
    plannedQty: mo.plannedQty,
    finishedQty: mo.finishedQty,
    lines: mo.lines.map((l) => ({ variantId: l.variantId, plannedQty: l.plannedQty, finishedQty: l.finishedQty })),
  };
}
