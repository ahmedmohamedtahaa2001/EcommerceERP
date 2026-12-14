import {
  canMoTransition,
  checkCompletion,
  checkRunQuantities,
  checkSettlement,
  jobStatuses,
  materialProgress,
  materialRequirements,
  moOutput,
  processedQty,
  receivedByJob,
  splitOutput,
  toStockUnits,
  type JobState,
  type MoStatus,
} from "@saturn/domain";
import type { MfgOrderInput } from "@saturn/contracts";
import type { Pool, PoolClient } from "pg";

import { withOrg } from "../../../infrastructure/supabase/with-org";
import {
  ManufacturingConflictError,
  ManufacturingNotFoundError,
  ManufacturingValidationError,
} from "../engineering/errors";
import type { EngineeringService } from "../engineering/service";
import type { Actor } from "../engineering/types";
import { nextDocumentNumber } from "../planning/numbers";
import * as store from "./pg-store";
import type { FactoryOverview, FloorJob, Job, JobRun, MaterialRequirement, MoDetail, MoSnapshot, MoSummary } from "./types";

/** Who is acting, and whether it is a person (runs record the operator). */
export interface ProductionActor extends Actor {
  isUser: boolean;
}

type Row = Record<string, unknown>;

const RUN_COUNTS = (r: { good: number; rework: number; scrap: number; hold: number }) => ({
  good: r.good,
  rework: r.rework,
  scrap: r.scrap,
  hold: r.hold,
});

/**
 * Production: manufacturing orders (MO), their operation jobs and the runs
 * that record real work.
 *
 * Every change to an MO's jobs first locks the MO row, then recomputes the
 * whole job graph with the pure rules in `@saturn/domain` (quantity law,
 * merge gates, statuses). Two people recording on the same job at the same
 * moment are therefore served one after the other, and the second sees the
 * first's pieces.
 */
export class ProductionService {
  constructor(
    private readonly deps: { pool: Pool; clock: { now(): Date }; engineering: EngineeringService },
  ) {}

  private run<T>(org: string, work: (c: PoolClient) => Promise<T>): Promise<T> {
    return withOrg(this.deps.pool, org, work);
  }

  // ---- Reading ---------------------------------------------------------------

  listOrders(
    org: string,
    filter: { status?: string; productId?: string; limit: number; cursor?: { createdAt: string; id: string } | null },
  ): Promise<MoSummary[]> {
    return this.run(org, (c) => store.listOrders(c, org, filter));
  }

  getOrder(org: string, id: string): Promise<MoDetail> {
    return this.run(org, (c) => this.detail(c, org, id));
  }

  private async detail(c: PoolClient, org: string, id: string): Promise<MoDetail> {
    const row = await store.getOrderRow(c, org, id);
    if (!row) throw new ManufacturingNotFoundError("Manufacturing order");
    const summary = store.toMoSummary(row);
    const lines = await store.listLines(c, org, id);
    const jobs = await store.listJobs(c, org, id);
    const bom = (row.bom_snapshot as MoSnapshot["bom"] | null) ?? null;
    const routing = (row.routing_snapshot as MoSnapshot["routing"] | null) ?? null;
    let materials: MaterialRequirement[] = [];
    if (bom) {
      const totals = materialRequirements(
        bom.lines.map((l) => ({
          materialId: l.materialId,
          quantityPerPiece: l.quantityPerPiece,
          wastePercent: l.wastePercent,
          variantId: l.variantId,
        })),
        lines.map((l) => ({ variantId: l.variantId, quantity: l.plannedQty })),
      );
      const seen = new Set<string>();
      const unique = bom.lines.filter((l) => !seen.has(l.materialId) && seen.add(l.materialId));
      const status = await store.materialStatus(c, org, id, unique.map((l) => l.materialId));
      materials = unique.map((l) => {
        const st = status.get(l.materialId);
        const factor = st?.factor ?? 1;
        const quantity = totals.get(l.materialId) ?? 0;
        const issued = (st?.issued ?? 0) / factor;
        const returned = (st?.returned ?? 0) / factor;
        const required = toStockUnits(String(quantity), l.unit) ?? 0;
        const { outstanding } = materialProgress(required, { issued: st?.issued ?? 0, returned: st?.returned ?? 0 });
        return {
          materialId: l.materialId,
          code: l.materialCode,
          name: l.materialName,
          unit: l.unit,
          quantity,
          standardCostMinor: l.standardCostMinor,
          issued,
          returned,
          outstanding: outstanding / factor,
          available: Math.max(0, (st?.available ?? 0) / factor),
          tracksRolls: st?.tracksRolls ?? false,
        };
      });
    }
    const links = jobs.flatMap((j) => j.predecessors.map((p) => ({ from: p, to: j.stepKey })));
    return {
      ...summary,
      notes: (row.notes as string | null) ?? null,
      bomVersion: bom?.version ?? null,
      routingVersion: routing?.version ?? null,
      releasedAt: row.released_at == null ? null : new Date(row.released_at as string).toISOString(),
      startedAt: row.started_at == null ? null : new Date(row.started_at as string).toISOString(),
      completedAt: row.completed_at == null ? null : new Date(row.completed_at as string).toISOString(),
      cancelledAt: row.cancelled_at == null ? null : new Date(row.cancelled_at as string).toISOString(),
      lines,
      jobs,
      runs: await store.listRuns(c, org, id),
      materials,
      output: jobs.length === 0 ? 0 : moOutput(jobs.map(toJobState), links, summary.plannedQty),
    };
  }

  floorJobs(org: string, filter: { department?: string; statuses?: string[] }, actor: ProductionActor): Promise<FloorJob[]> {
    const statuses = filter.statuses?.length ? filter.statuses : ["ready", "in_progress", "paused"];
    return this.run(org, (c) =>
      store.floorJobs(c, org, {
        ...(filter.department ? { department: filter.department } : {}),
        statuses,
        userId: actor.isUser ? actor.id : null,
      }),
    );
  }

  async getJob(org: string, jobId: string): Promise<Job> {
    const job = await this.run(org, (c) => store.getJob(c, org, jobId));
    if (!job) throw new ManufacturingNotFoundError("Job");
    return job;
  }

  overview(org: string): Promise<FactoryOverview> {
    return this.run(org, (c) => store.overview(c, org));
  }

  // ---- Draft orders ----------------------------------------------------------

  async createOrder(org: string, input: MfgOrderInput, actor: Actor): Promise<MoDetail> {
    return this.run(org, async (c) => {
      if (!(await store.productExists(c, org, input.productId))) throw new ManufacturingNotFoundError("Product");
      const id = await store.insertOrder(c, org, {
        number: await nextDocumentNumber(c, org, "MO", this.deps.clock.now()),
        productId: input.productId,
        priority: input.priority,
        plannedStart: input.plannedStart,
        plannedFinish: input.plannedFinish,
        notes: input.notes,
        createdBy: actor.id,
      });
      await this.writeLines(c, org, id, input.productId, input.lines, input.autoAllocate);
      return this.detail(c, org, id);
    });
  }

  async updateDraft(org: string, id: string, input: Omit<MfgOrderInput, "productId" | "autoAllocate">): Promise<MoDetail> {
    return this.run(org, async (c) => {
      const mo = await store.lockOrder(c, org, id);
      if (!mo) throw new ManufacturingNotFoundError("Manufacturing order");
      if (mo.status !== "draft") {
        throw new ManufacturingConflictError("mfg-order-not-draft", "Only a draft manufacturing order can be changed.");
      }
      await store.updateOrderHeader(c, org, id, input);
      await this.writeLines(c, org, id, mo.product_id as string, input.lines, true);
      return this.detail(c, org, id);
    });
  }

  /** Lines per variant, and which demand each serves (given, or oldest due first). */
  private async writeLines(
    c: PoolClient,
    org: string,
    moId: string,
    productId: string,
    lines: MfgOrderInput["lines"],
    autoAllocate: boolean,
  ): Promise<void> {
    const variants = await store.productVariantIds(c, org, productId);
    const seen = new Set<string>();
    for (const line of lines) {
      if (!variants.has(line.variantId)) {
        throw new ManufacturingValidationError("Every line must be a variant of the order's product.");
      }
      if (seen.has(line.variantId)) throw new ManufacturingValidationError("Each variant can appear once.");
      seen.add(line.variantId);
    }
    const lineIds = await store.replaceLines(c, org, moId, lines);
    for (const line of lines) {
      const lineId = lineIds.get(line.variantId)!;
      const open = await store.openDemandsForVariant(c, org, line.variantId);
      if (line.allocations) {
        const free = new Map(open.map((d) => [d.id, d.free]));
        let total = 0;
        for (const a of line.allocations) {
          const available = free.get(a.demandId) ?? 0;
          if (a.quantity > available) {
            throw new ManufacturingConflictError(
              "mfg-allocation-exceeds-demand",
              `That demand has only ${available} piece(s) left to plan for this variant.`,
              { available: String(available) },
            );
          }
          total += a.quantity;
          free.set(a.demandId, available - a.quantity);
          await store.insertAllocation(c, org, a.demandId, lineId, a.quantity);
        }
        if (total > line.plannedQty) {
          throw new ManufacturingValidationError("A line can't serve more demand than it makes.");
        }
      } else if (autoAllocate) {
        let left = line.plannedQty;
        for (const d of open) {
          if (left === 0) break;
          const take = Math.min(left, d.free);
          await store.insertAllocation(c, org, d.id, lineId, take);
          left -= take;
        }
      }
    }
  }

  // ---- Lifecycle ---------------------------------------------------------------

  /**
   * Release: freeze the product's active BOM and routing into the MO and
   * generate one job per routing step, linked as the routing says.
   */
  async release(org: string, id: string, actor: Actor): Promise<MoDetail> {
    return this.run(org, async (c) => {
      const mo = await store.lockOrder(c, org, id);
      if (!mo) throw new ManufacturingNotFoundError("Manufacturing order");
      this.assertTransition(mo.status as MoStatus, "released");
      if (Number(mo.planned_qty) <= 0) throw new ManufacturingValidationError("Add at least one line before releasing.");
      const { bom, routing } = await this.deps.engineering.activeSnapshot(c, org, mo.product_id as string);
      await store.saveSnapshot(c, org, id, { bomId: bom.id, routingId: routing.id, bom, routing });
      const jobIds = new Map<string, string>();
      for (const [position, step] of routing.steps.entries()) {
        jobIds.set(
          step.key,
          await store.insertJob(c, org, id, {
            stepKey: step.key,
            name: step.name,
            operationId: step.operationId,
            workCenterId: step.workCenterId,
            department: step.department,
            executionType: step.executionType,
            standardMinutes: step.standardMinutes,
            qcGate: step.qcGate,
            optional: step.optional,
            position,
          }),
        );
      }
      for (const link of routing.links) {
        await store.insertJobLink(c, org, id, jobIds.get(link.from)!, jobIds.get(link.to)!);
      }
      await store.setOrderStatus(c, org, id, "released", { releasedBy: actor.id });
      await this.refresh(c, org, id);
      return this.detail(c, org, id);
    });
  }

  /** A draft, or a released MO nobody has worked on yet, can be cancelled. */
  async cancel(org: string, id: string): Promise<MoDetail> {
    return this.run(org, async (c) => {
      const mo = await store.lockOrder(c, org, id);
      if (!mo) throw new ManufacturingNotFoundError("Manufacturing order");
      this.assertTransition(mo.status as MoStatus, "cancelled");
      if ((await store.countRuns(c, org, id)) > 0) {
        throw new ManufacturingConflictError("mfg-order-has-work", "Work is already recorded on this order; it can't be cancelled.");
      }
      await store.cancelJobs(c, org, id);
      await store.setOrderStatus(c, org, id, "cancelled");
      return this.detail(c, org, id);
    });
  }

  /**
   * Complete: every job done, and the finished pieces per line add up to the
   * last step's good output. Demand served by the MO is fulfilled in order of
   * due date.
   */
  async complete(org: string, id: string, finished: Record<string, number>, actor: Actor): Promise<MoDetail> {
    return this.run(org, async (c) => {
      const mo = await store.lockOrder(c, org, id);
      if (!mo) throw new ManufacturingNotFoundError("Manufacturing order");
      this.assertTransition(mo.status as MoStatus, "completed");
      const graph = await this.refresh(c, org, id);
      const lines = await store.listLines(c, org, id);
      const unknown = Object.keys(finished).filter((k) => !lines.some((l) => l.id === k));
      if (unknown.length > 0) throw new ManufacturingValidationError("Finished quantities name a line that isn't on this order.");
      const output = moOutput(graph.states, graph.links, Number(mo.planned_qty));
      const problem = checkCompletion(graph.statuses, output, finished, lines.map((l) => l.id));
      if (problem?.code === "jobs_open") {
        throw new ManufacturingConflictError("mfg-jobs-open", `These steps aren't finished yet: ${problem.steps.join(", ")}.`, {
          steps: problem.steps.join(", "),
        });
      }
      if (problem?.code === "total_mismatch") {
        throw new ManufacturingConflictError(
          "mfg-finished-mismatch",
          `The last step produced ${problem.output} good piece(s); the lines add up to ${problem.entered}.`,
          { output: String(problem.output), entered: String(problem.entered) },
        );
      }
      if (problem) throw new ManufacturingValidationError("Finished quantities must be whole numbers, 0 or more.");
      const demandIds: string[] = [];
      for (const line of lines) {
        let left = finished[line.id] ?? 0;
        await store.setLineFinished(c, org, line.id, left);
        for (const a of line.allocations) {
          const give = Math.min(left, a.quantity);
          await store.setAllocationFulfilled(c, org, a.id, give);
          left -= give;
          demandIds.push(a.demandId);
        }
      }
      await store.closeFulfilledDemands(c, org, demandIds);
      await store.setOrderStatus(c, org, id, "completed", { completedBy: actor.id, finishedQty: output });
      return this.detail(c, org, id);
    });
  }

  // ---- Shop floor ----------------------------------------------------------------

  async startRun(
    org: string,
    jobId: string,
    input: { workstation: string | null; idempotencyKey?: string | undefined },
    actor: ProductionActor,
  ): Promise<JobRun> {
    return this.run(org, async (c) => {
      const mo = await this.lockWorkable(c, org, { jobId });
      if (input.idempotencyKey) {
        const earlier = await store.runByIdempotencyKey(c, org, input.idempotencyKey);
        if (earlier) return this.sameJob(earlier, jobId);
      }
      const graph = await this.refresh(c, org, mo.id as string);
      const job = graph.byId.get(jobId)!;
      this.assertWorkable(job.status);
      if (graph.available.get(job.stepKey)! <= 0) {
        throw new ManufacturingConflictError("mfg-nothing-to-work", "No pieces have reached this step yet.");
      }
      const runId = await store.insertRun(c, org, {
        jobId,
        moId: mo.id as string,
        status: "open",
        startedAt: null,
        endedAt: null,
        operatorId: actor.isUser ? actor.id : null,
        workstation: input.workstation,
        good: 0,
        rework: 0,
        scrap: 0,
        hold: 0,
        notes: null,
        idempotencyKey: input.idempotencyKey ?? null,
        createdBy: actor.id,
      });
      await this.markStarted(c, org, mo);
      await this.refresh(c, org, mo.id as string);
      return (await store.getRun(c, org, runId))!;
    });
  }

  async finishRun(
    org: string,
    runId: string,
    counts: { good: number; rework: number; scrap: number; hold: number; notes: string | null; workerIds?: string[] | undefined },
  ): Promise<JobRun> {
    return this.run(org, async (c) => {
      const mo = await store.lockOrderOfRun(c, org, runId);
      if (!mo) throw new ManufacturingNotFoundError("Run");
      const run = (await store.getRun(c, org, runId))!;
      if (run.status !== "open") throw new ManufacturingConflictError("mfg-run-closed", "This run is already finished.");
      if (mo.status !== "released" && mo.status !== "in_progress") {
        throw new ManufacturingConflictError("mfg-order-not-running", "This manufacturing order isn't running.");
      }
      const graph = await this.refresh(c, org, mo.id as string);
      const job = graph.byId.get(run.jobId)!;
      this.assertQuantities(counts, graph.received.get(job.stepKey)!, processedQty(job));
      await this.assertWorkers(c, org, counts.workerIds ?? []);
      await store.closeRun(c, org, runId, counts);
      await store.addJobCounts(c, org, run.jobId, RUN_COUNTS(counts));
      await this.creditWorkers(c, org, runId, counts.workerIds ?? [], counts.good);
      await this.refresh(c, org, mo.id as string);
      return (await store.getRun(c, org, runId))!;
    });
  }

  /** A finished run in one step (entered after the work, or from a paper sheet). */
  async recordRun(
    org: string,
    jobId: string,
    input: {
      good: number;
      rework: number;
      scrap: number;
      hold: number;
      notes: string | null;
      workstation: string | null;
      startedAt?: string | undefined;
      endedAt?: string | undefined;
      idempotencyKey?: string | undefined;
    },
    actor: ProductionActor,
  ): Promise<JobRun> {
    return this.run(org, (c) => this.recordRunWith(c, org, jobId, input, actor));
  }

  /**
   * `recordRun` inside the caller's transaction: the bundle module records a
   * bundle at a step as one run, together with its own rows.
   */
  async recordRunWith(
    c: PoolClient,
    org: string,
    jobId: string,
    input: {
      good: number;
      rework: number;
      scrap: number;
      hold: number;
      notes: string | null;
      workstation: string | null;
      startedAt?: string | undefined;
      endedAt?: string | undefined;
      idempotencyKey?: string | undefined;
      bundleId?: string | undefined;
      workerIds?: string[] | undefined;
    },
    actor: ProductionActor,
  ): Promise<JobRun> {
    {
      const mo = await this.lockWorkable(c, org, { jobId });
      if (input.idempotencyKey) {
        const earlier = await store.runByIdempotencyKey(c, org, input.idempotencyKey);
        if (earlier) return this.sameJob(earlier, jobId);
      }
      const graph = await this.refresh(c, org, mo.id as string);
      const job = graph.byId.get(jobId)!;
      this.assertWorkable(job.status);
      this.assertQuantities(input, graph.received.get(job.stepKey)!, processedQty(job));
      await this.assertWorkers(c, org, input.workerIds ?? []);
      const now = this.deps.clock.now().toISOString();
      const endedAt = input.endedAt ?? now;
      const startedAt = input.startedAt ?? endedAt;
      if (new Date(endedAt) < new Date(startedAt)) throw new ManufacturingValidationError("The run can't end before it starts.");
      const runId = await store.insertRun(c, org, {
        jobId,
        moId: mo.id as string,
        status: "closed",
        startedAt,
        endedAt,
        operatorId: actor.isUser ? actor.id : null,
        workstation: input.workstation,
        ...RUN_COUNTS(input),
        notes: input.notes,
        idempotencyKey: input.idempotencyKey ?? null,
        createdBy: actor.id,
        bundleId: input.bundleId ?? null,
      });
      await store.addJobCounts(c, org, jobId, RUN_COUNTS(input));
      await this.creditWorkers(c, org, runId, input.workerIds ?? [], input.good);
      await this.markStarted(c, org, mo);
      await this.refresh(c, org, mo.id as string);
      return (await store.getRun(c, org, runId))!;
    }
  }

  /** Rework or held pieces decided later: to good or to scrap. */
  async settle(
    org: string,
    jobId: string,
    input: { from: "rework" | "hold"; toGood: number; toScrap: number; reason: string | null },
    actor: Actor,
  ): Promise<Job> {
    return this.run(org, async (c) => (await this.settleWith(c, org, jobId, input, actor)).job);
  }

  /**
   * `settle` inside the caller's transaction. Without `bundleId` it settles
   * the job as a whole and can't take pieces that belong to child bundles
   * still waiting there; with it, the bundle module settles that bundle's own
   * pieces.
   */
  async settleWith(
    c: PoolClient,
    org: string,
    jobId: string,
    input: { from: "rework" | "hold"; toGood: number; toScrap: number; reason: string | null; bundleId?: string | undefined },
    actor: Actor,
  ): Promise<{ job: Job; settlementId: string }> {
    {
      const mo = await this.lockWorkable(c, org, { jobId });
      const graph = await this.refresh(c, org, mo.id as string);
      const found = graph.byId.get(jobId)!;
      const bundled = input.bundleId ? 0 : await store.bundledWaiting(c, org, jobId, input.from);
      const job = { ...found, [input.from]: found[input.from] - bundled };
      const problem = checkSettlement(input.from, input.toGood, input.toScrap, job);
      if (problem?.code === "exceeds_bucket" && bundled > 0) {
        throw new ManufacturingConflictError(
          "mfg-settlement-bundled",
          `Only ${problem.available} piece(s) here are outside bundles; settle the bundles one by one from the scan screen.`,
          { available: String(problem.available), bundled: String(bundled) },
        );
      }
      if (problem?.code === "exceeds_bucket") {
        throw new ManufacturingConflictError(
          "mfg-settlement-exceeds",
          `Only ${problem.available} piece(s) are waiting in ${problem.bucket}.`,
          { available: String(problem.available), bucket: problem.bucket },
        );
      }
      if (problem) throw new ManufacturingValidationError("Move at least one piece, in whole numbers.");
      const settlementId = await store.insertSettlement(c, org, {
        jobId,
        from: input.from,
        toGood: input.toGood,
        toScrap: input.toScrap,
        reason: input.reason,
        createdBy: actor.id,
        bundleId: input.bundleId ?? null,
      });
      await store.addJobCounts(c, org, jobId, {
        good: input.toGood,
        scrap: input.toScrap,
        rework: input.from === "rework" ? -(input.toGood + input.toScrap) : 0,
        hold: input.from === "hold" ? -(input.toGood + input.toScrap) : 0,
      });
      await this.refresh(c, org, mo.id as string);
      return { job: (await store.getJob(c, org, jobId))!, settlementId };
    }
  }

  /** Stops all work on a running order (runs, bundles, issues), with a reason. */
  async hold(org: string, id: string, reason: string, actor: ProductionActor): Promise<MoDetail> {
    return this.run(org, async (c) => {
      const mo = await store.lockOrder(c, org, id);
      if (!mo) throw new ManufacturingNotFoundError("Manufacturing order");
      this.assertTransition(mo.status as MoStatus, "on_hold");
      if (await store.hasOpenRuns(c, org, id)) {
        throw new ManufacturingConflictError("mfg-order-open-runs", "Someone is still working on this order; finish the open runs first.");
      }
      await store.holdOrder(c, org, id, {
        from: mo.status as "released" | "in_progress",
        reason,
        by: actor.isUser ? actor.id : null,
      });
      return this.detail(c, org, id);
    });
  }

  /** Back to work: the order returns to the status it was held from. */
  async resume(org: string, id: string): Promise<MoDetail> {
    return this.run(org, async (c) => {
      const mo = await store.lockOrder(c, org, id);
      if (!mo) throw new ManufacturingNotFoundError("Manufacturing order");
      if (mo.status !== "on_hold") {
        throw new ManufacturingConflictError("mfg-order-wrong-status", "This order isn't on hold.", { from: String(mo.status), to: "in_progress" });
      }
      await store.resumeOrder(c, org, id, mo.held_from === "in_progress" ? "in_progress" : "released");
      return this.detail(c, org, id);
    });
  }

  /** An optional step nobody has worked on can be skipped; its input passes straight on. */
  async skip(org: string, jobId: string): Promise<Job> {
    return this.run(org, async (c) => {
      const mo = await this.lockWorkable(c, org, { jobId });
      const graph = await this.refresh(c, org, mo.id as string);
      const job = graph.byId.get(jobId)!;
      if (!job.optional) throw new ManufacturingConflictError("mfg-step-required", "Only an optional step can be skipped.");
      if (processedQty(job) > 0 || graph.openRunJobIds.has(jobId)) {
        throw new ManufacturingConflictError("mfg-step-has-work", "Work is already recorded on this step; it can't be skipped.");
      }
      await store.setJobSkipped(c, org, jobId);
      await this.refresh(c, org, mo.id as string);
      return (await store.getJob(c, org, jobId))!;
    });
  }

  // ---- Helpers ---------------------------------------------------------------------

  private assertTransition(from: MoStatus, to: MoStatus): void {
    if (!canMoTransition(from, to)) {
      throw new ManufacturingConflictError("mfg-order-wrong-status", `A ${from.replace("_", " ")} order can't become ${to.replace("_", " ")}.`, {
        from,
        to,
      });
    }
  }

  private assertWorkable(status: string): void {
    if (status === "completed" || status === "skipped" || status === "cancelled") {
      throw new ManufacturingConflictError("mfg-job-closed", "This step is already finished.", { status });
    }
  }

  private assertQuantities(
    counts: { good: number; rework: number; scrap: number; hold: number },
    received: number,
    processed: number,
  ): void {
    const problem = checkRunQuantities(RUN_COUNTS(counts), received, processed);
    if (problem?.code === "exceeds_input") {
      throw new ManufacturingConflictError(
        "mfg-quantity-exceeds-input",
        `Only ${problem.available} piece(s) are left at this step; ${problem.requested} entered.`,
        { available: String(problem.available), requested: String(problem.requested) },
      );
    }
    if (problem) throw new ManufacturingValidationError("Pieces must be whole numbers, 0 or more.");
  }

  /** Workers named on a run must be active workers of this business, each named once. */
  private async assertWorkers(c: PoolClient, org: string, ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    if (new Set(ids).size !== ids.length) throw new ManufacturingValidationError("Name each worker once.", { field: "workerIds" });
    if ((await store.countActiveWorkers(c, org, ids)) !== ids.length) {
      throw new ManufacturingValidationError("A worker on this run isn't an active worker here.", { field: "workerIds" });
    }
  }

  /** A team shares the run's good pieces in whole pieces (`splitOutput`). */
  private async creditWorkers(c: PoolClient, org: string, runId: string, ids: string[], good: number): Promise<void> {
    if (ids.length === 0) return;
    const shares = splitOutput(good, ids.length);
    await store.insertRunWorkers(c, org, runId, ids.map((workerId, i) => ({ workerId, good: shares[i]! })));
  }

  private sameJob(run: JobRun, jobId: string): JobRun {
    if (run.jobId !== jobId) {
      throw new ManufacturingConflictError("mfg-idempotency-conflict", "This request key was already used for another step.");
    }
    return run;
  }

  /** Locks the job's MO and checks it is running (released or in progress). */
  private async lockWorkable(c: PoolClient, org: string, ref: { jobId: string }): Promise<Row> {
    const mo = await store.lockOrderOfJob(c, org, ref.jobId);
    if (!mo) throw new ManufacturingNotFoundError("Job");
    if (mo.status === "on_hold") {
      throw new ManufacturingConflictError("mfg-order-on-hold", "This order is on hold; resume it first.", {
        reason: String(mo.hold_reason ?? ""),
      });
    }
    if (mo.status !== "released" && mo.status !== "in_progress") {
      throw new ManufacturingConflictError("mfg-order-not-running", "This manufacturing order isn't running.");
    }
    return mo;
  }

  private async markStarted(c: PoolClient, org: string, mo: Row): Promise<void> {
    if (mo.status === "released") await store.setOrderStatus(c, org, mo.id as string, "in_progress");
  }

  /**
   * Recomputes received quantities and statuses of the MO's jobs (the MO
   * must be locked) and saves the ones that changed.
   */
  private async refresh(c: PoolClient, org: string, moId: string) {
    const mo = await store.lockOrder(c, org, moId);
    const planned = Number(mo!.planned_qty);
    const cancelled = mo!.status === "cancelled";
    const graph = await store.jobGraph(c, org, moId);
    const states: JobState[] = graph.jobs.map((j) => ({
      key: j.stepKey,
      good: j.good,
      rework: j.rework,
      scrap: j.scrap,
      hold: j.hold,
      skipped: j.skipped,
      cancelled,
      hasOpenRun: graph.openRunJobIds.has(j.id),
    }));
    const statuses = jobStatuses(states, graph.links, planned);
    const received = receivedByJob(states, graph.links, planned);
    const now = this.deps.clock.now().toISOString();
    for (const j of graph.jobs) {
      const status = statuses.get(j.stepKey)!;
      const rec = received.get(j.stepKey) ?? 0;
      const startedAt = j.startedAt ?? (status === "in_progress" || processedQty(j) > 0 ? now : null);
      const completedAt = status === "completed" ? (j.completedAt ?? now) : null;
      if (status !== j.status || rec !== j.receivedQty || startedAt !== j.startedAt || completedAt !== j.completedAt) {
        await store.updateJobState(c, org, j.id, { status, receivedQty: rec, startedAt, completedAt });
      }
    }
    const byId = new Map(graph.jobs.map((j) => [j.id, { ...j, status: statuses.get(j.stepKey)! }]));
    const available = new Map(graph.jobs.map((j) => [j.stepKey, (received.get(j.stepKey) ?? 0) - processedQty(j)]));
    return { states, links: graph.links, statuses, received, byId, available, openRunJobIds: graph.openRunJobIds };
  }
}

function toJobState(j: Job): JobState {
  return {
    key: j.stepKey,
    good: j.goodQty,
    rework: j.reworkQty,
    scrap: j.scrapQty,
    hold: j.holdQty,
    skipped: j.status === "skipped",
    cancelled: j.status === "cancelled",
    hasOpenRun: j.openRuns > 0,
  };
}
