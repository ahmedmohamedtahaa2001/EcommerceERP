import {
  mfgDowntimeEndSchema,
  mfgDowntimeInputSchema,
  mfgHandoverInputSchema,
  mfgJobLineSchema,
  mfgLineInputSchema,
  mfgLineTargetSchema,
  mfgShiftInputSchema,
  mfgWorkerInputSchema,
  mfgWorkerSkillsSchema,
} from "@saturn/contracts";
import type { FastifyInstance, FastifyRequest } from "fastify";

import { recordAudit } from "../../platform/audit/record";
import type { AuditWriter } from "../../platform/audit/types";
import { actorAndTenant, requirePermission, requirePrincipal, type RequestAuthenticator } from "../../platform/auth/context";
import { routeTenantId as tenantOf } from "../../platform/auth/route-helpers";
import { ManufacturingValidationError, parseInput } from "../engineering/errors";
import type { WorkforceService } from "./service";

export interface WorkforceRouteDeps {
  requestAuth: RequestAuthenticator;
  audit: AuditWriter;
  workforce: WorkforceService;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The signed-in person (null for an API key), for "who did it" columns. */
function userOf(request: FastifyRequest): { tenantId: string; by: string | null } {
  const { actor, tenantId } = actorAndTenant(requirePrincipal(request));
  return { tenantId, by: actor.kind === "user" ? actor.id : null };
}

function dayParam(value: string | undefined, field: string): string | null {
  if (value === undefined || value === "") return null;
  if (!DAY.test(value)) throw new ManufacturingValidationError(`${field}: use YYYY-MM-DD.`, { field });
  return value;
}

/** Lines, workers and skills, shifts, line targets, downtime and handover notes; the line board. */
export function registerWorkforceRoutes(app: FastifyInstance, deps: WorkforceRouteDeps): void {
  const { requestAuth, audit, workforce } = deps;
  const read = { preHandler: requirePermission(requestAuth, "manufacturing:read") };
  const plan = { preHandler: requirePermission(requestAuth, "manufacturing:write") };
  const execute = { preHandler: requirePermission(requestAuth, "manufacturing:execute") };

  // ---- Lines
  app.get("/v1/manufacturing/lines", read, async (request) => ({ items: await workforce.listLines(tenantOf(request)) }));

  app.post("/v1/manufacturing/lines", plan, async (request, reply) => {
    const input = parseInput(mfgLineInputSchema, request.body);
    const line = await workforce.saveLine(tenantOf(request), input);
    await recordAudit(request, audit, { action: "mfg_line.created", objectType: "mfg_line", objectId: line.id, after: line });
    reply.status(201);
    return line;
  });

  app.put("/v1/manufacturing/lines/:id", plan, async (request) => {
    const { id } = request.params as { id: string };
    const input = parseInput(mfgLineInputSchema, request.body);
    const line = await workforce.saveLine(tenantOf(request), input, id);
    await recordAudit(request, audit, { action: "mfg_line.updated", objectType: "mfg_line", objectId: id, after: line });
    return line;
  });

  app.put("/v1/manufacturing/lines/:id/target", plan, async (request) => {
    const { id } = request.params as { id: string };
    const input = parseInput(mfgLineTargetSchema, request.body);
    const { tenantId, by } = userOf(request);
    const target = await workforce.setTarget(tenantId, id, input.day, input.targetPieces, by);
    await recordAudit(request, audit, { action: "mfg_line.target_set", objectType: "mfg_line", objectId: id, after: target });
    return target;
  });

  app.put("/v1/manufacturing/jobs/:id/line", plan, async (request) => {
    const { id } = request.params as { id: string };
    const input = parseInput(mfgJobLineSchema, request.body);
    const result = await workforce.setJobLine(tenantOf(request), id, input.lineId);
    await recordAudit(request, audit, { action: "mfg_job.line_set", objectType: "mfg_job", objectId: id, after: result });
    return result;
  });

  // ---- Workers
  app.get("/v1/manufacturing/workers", read, async (request) => ({ items: await workforce.listWorkers(tenantOf(request)) }));

  app.post("/v1/manufacturing/workers", plan, async (request, reply) => {
    const input = parseInput(mfgWorkerInputSchema, request.body);
    const worker = await workforce.saveWorker(tenantOf(request), input);
    await recordAudit(request, audit, { action: "mfg_worker.created", objectType: "mfg_worker", objectId: worker.id, after: worker });
    reply.status(201);
    return worker;
  });

  app.put("/v1/manufacturing/workers/:id", plan, async (request) => {
    const { id } = request.params as { id: string };
    const input = parseInput(mfgWorkerInputSchema, request.body);
    const worker = await workforce.saveWorker(tenantOf(request), input, id);
    await recordAudit(request, audit, { action: "mfg_worker.updated", objectType: "mfg_worker", objectId: id, after: worker });
    return worker;
  });

  app.put("/v1/manufacturing/workers/:id/skills", plan, async (request) => {
    const { id } = request.params as { id: string };
    const input = parseInput(mfgWorkerSkillsSchema, request.body);
    const worker = await workforce.setSkills(tenantOf(request), id, input.skills);
    await recordAudit(request, audit, { action: "mfg_worker.skills_set", objectType: "mfg_worker", objectId: id, after: worker.skills });
    return worker;
  });

  app.get("/v1/manufacturing/workers/output", read, async (request) => {
    const q = request.query as { from?: string; to?: string };
    const from = dayParam(q.from, "from");
    const to = dayParam(q.to, "to");
    if (!from || !to) throw new ManufacturingValidationError("Give from and to days.", { field: "from" });
    return { items: await workforce.output(tenantOf(request), from, to) };
  });

  // ---- Shifts
  app.get("/v1/manufacturing/shifts", read, async (request) => ({ items: await workforce.listShifts(tenantOf(request)) }));

  app.post("/v1/manufacturing/shifts", plan, async (request, reply) => {
    const input = parseInput(mfgShiftInputSchema, request.body);
    const shift = await workforce.saveShift(tenantOf(request), input);
    await recordAudit(request, audit, { action: "mfg_shift.created", objectType: "mfg_shift", objectId: shift.id, after: shift });
    reply.status(201);
    return shift;
  });

  app.put("/v1/manufacturing/shifts/:id", plan, async (request) => {
    const { id } = request.params as { id: string };
    const input = parseInput(mfgShiftInputSchema, request.body);
    const shift = await workforce.saveShift(tenantOf(request), input, id);
    await recordAudit(request, audit, { action: "mfg_shift.updated", objectType: "mfg_shift", objectId: id, after: shift });
    return shift;
  });

  // ---- The line board, downtime and handovers
  app.get("/v1/manufacturing/line-board", read, async (request) => {
    const q = request.query as { day?: string };
    return workforce.board(tenantOf(request), dayParam(q.day, "day"));
  });

  app.post("/v1/manufacturing/downtime", execute, async (request, reply) => {
    const input = parseInput(mfgDowntimeInputSchema, request.body);
    const { tenantId, by } = userOf(request);
    const stop = await workforce.startDowntime(tenantId, input, by);
    await recordAudit(request, audit, { action: "mfg_downtime.started", objectType: "mfg_downtime", objectId: stop.id, after: stop });
    reply.status(201);
    return stop;
  });

  app.post("/v1/manufacturing/downtime/:id/end", execute, async (request) => {
    const { id } = request.params as { id: string };
    const input = parseInput(mfgDowntimeEndSchema, request.body);
    const { tenantId, by } = userOf(request);
    const stop = await workforce.endDowntime(tenantId, id, input.endedAt ?? null, by);
    await recordAudit(request, audit, { action: "mfg_downtime.ended", objectType: "mfg_downtime", objectId: id, after: stop });
    return stop;
  });

  app.post("/v1/manufacturing/handovers", execute, async (request, reply) => {
    const input = parseInput(mfgHandoverInputSchema, request.body);
    const { tenantId, by } = userOf(request);
    const handover = await workforce.addHandover(tenantId, input, by);
    await recordAudit(request, audit, { action: "mfg_handover.created", objectType: "mfg_handover", objectId: handover.id, after: handover });
    reply.status(201);
    return handover;
  });
}
