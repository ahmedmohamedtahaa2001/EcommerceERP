import { mfgBundleReceiveSchema, mfgBundleRecordSchema, mfgBundleSettleSchema } from "@saturn/contracts";
import type { FastifyInstance, FastifyRequest } from "fastify";

import { recordAudit } from "../../platform/audit/record";
import type { AuditWriter } from "../../platform/audit/types";
import { actorAndTenant, requirePermission, requirePrincipal, type RequestAuthenticator } from "../../platform/auth/context";
import { routeTenantId as tenantOf } from "../../platform/auth/route-helpers";
import { parseInput } from "../engineering/errors";
import type { ProductionActor } from "../production/service";
import type { FloorService } from "./service";

export interface FloorRouteDeps {
  requestAuth: RequestAuthenticator;
  audit: AuditWriter;
  floor: FloorService;
}

function actorOf(request: FastifyRequest): { tenantId: string; actor: ProductionActor } {
  const { actor, tenantId } = actorAndTenant(requirePrincipal(request));
  return { tenantId, actor: { id: actor.id, isUser: actor.kind === "user" } };
}

/** Bundles on the floor: scan, take in, record, decide rework and held pieces; the WIP board. */
export function registerFloorRoutes(app: FastifyInstance, deps: FloorRouteDeps): void {
  const { requestAuth, audit, floor } = deps;
  const read = { preHandler: requirePermission(requestAuth, "manufacturing:read") };
  const execute = { preHandler: requirePermission(requestAuth, "manufacturing:execute") };

  app.get("/v1/manufacturing/bundles/by-code/:code", read, async (request) => {
    const { code } = request.params as { code: string };
    return floor.lookup(tenantOf(request), decodeURIComponent(code));
  });

  app.get("/v1/manufacturing/orders/:id/wip", read, async (request) => {
    const { id } = request.params as { id: string };
    return { steps: await floor.board(tenantOf(request), id) };
  });

  // Safe to repeat: the request key returns the first answer.
  app.post("/v1/manufacturing/bundles/:id/receive", execute, async (request) => {
    const { id } = request.params as { id: string };
    const input = parseInput(mfgBundleReceiveSchema, request.body);
    const { tenantId, actor } = actorOf(request);
    const view = await floor.receive(tenantId, id, input, actor);
    await recordAudit(request, audit, {
      action: "mfg_bundle.received",
      objectType: "mfg_bundle",
      objectId: id,
      after: { code: view.bundle.code, jobId: input.jobId },
    });
    return view;
  });

  // Safe to repeat: the request key returns the first answer; a bundle is recorded once per step.
  app.post("/v1/manufacturing/bundles/:id/record", execute, async (request) => {
    const { id } = request.params as { id: string };
    const input = parseInput(mfgBundleRecordSchema, request.body);
    const { tenantId, actor } = actorOf(request);
    const view = await floor.record(tenantId, id, input, actor);
    await recordAudit(request, audit, {
      action: "mfg_bundle.recorded",
      objectType: "mfg_bundle",
      objectId: id,
      after: { code: view.bundle.code, jobId: input.jobId, good: input.good, rework: input.rework, scrap: input.scrap, hold: input.hold },
    });
    return view;
  });

  // Safe to repeat: a decided bundle is no longer waiting, so a repeat is refused.
  app.post("/v1/manufacturing/bundles/:id/settle", execute, async (request) => {
    const { id } = request.params as { id: string };
    const input = parseInput(mfgBundleSettleSchema, request.body);
    const { tenantId, actor } = actorOf(request);
    const view = await floor.settle(tenantId, id, input, actor);
    await recordAudit(request, audit, {
      action: "mfg_bundle.settled",
      objectType: "mfg_bundle",
      objectId: id,
      after: { code: view.bundle.code, toGood: input.toGood, toScrap: input.toScrap, reason: input.reason },
    });
    return view;
  });
}
