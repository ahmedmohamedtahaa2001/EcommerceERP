import { bundleFinished, bundleNextSteps, checkBundleRecord, childBundleCode, type MoStatus } from "@saturn/domain";
import type { MfgBundleRecordInput, MfgBundleSettleInput } from "@saturn/contracts";
import type { Pool, PoolClient } from "pg";

import { withOrg } from "../../../infrastructure/supabase/with-org";
import {
  ManufacturingConflictError,
  ManufacturingNotFoundError,
  ManufacturingValidationError,
} from "../engineering/errors";
import type { ProductionActor, ProductionService } from "../production/service";
import * as store from "./pg-store";
import type { BoardStep, BundleView, FloorBundle } from "./types";

type Row = Record<string, unknown>;

/** Bundles that can still move: cut, or on their way. */
const MOVING = new Set(["cut", "in_progress"]);

/**
 * Bundles on the floor. A bundle is received at a step (who holds it) and
 * recorded there: the record is one run on that step's job, so the order's
 * step counts stay the single truth. Good pieces go on with the bundle,
 * rework and held pieces split into child bundles that wait at that step
 * until they are decided, and scrap leaves.
 *
 * Every change locks the order first, then the bundle: the same order as
 * production, so the two never wait on each other.
 */
export class FloorService {
  constructor(private readonly deps: { pool: Pool; production: ProductionService }) {}

  private run<T>(org: string, work: (c: PoolClient) => Promise<T>): Promise<T> {
    return withOrg(this.deps.pool, org, work);
  }

  // ---- Reading -------------------------------------------------------------------

  async lookup(org: string, code: string): Promise<BundleView> {
    return this.run(org, async (c) => {
      const bundle = await store.bundleByCode(c, org, code);
      if (!bundle) throw new ManufacturingNotFoundError("Bundle");
      return this.view(c, org, bundle);
    });
  }

  async board(org: string, moId: string): Promise<BoardStep[]> {
    return this.run(org, async (c) => {
      const { steps, links } = await store.stepsOf(c, org, moId);
      const bundles = await store.bundlesOfOrder(c, org, moId);
      const passed = await store.passedSteps(c, org, bundles.map((b) => b.id));
      const recorded = await store.recordedByJob(c, org, moId);
      const keys = steps.map((s) => s.stepKey);
      const skipped = new Set(steps.filter((s) => s.skipped).map((s) => s.stepKey));
      const next = new Map(
        bundles
          .filter((b) => MOVING.has(b.status))
          .map((b) => [b.id, new Set(bundleNextSteps(keys, links, passed.get(b.id)!, skipped))]),
      );
      return steps.map((s) => {
        const canCome = bundles.filter((b) => next.get(b.id)?.has(s.stepKey));
        return {
          jobId: s.jobId,
          stepKey: s.stepKey,
          name: s.name,
          department: s.department,
          jobStatus: s.status,
          waiting: canCome.filter((b) => b.holderJobId !== s.jobId),
          here: canCome.filter((b) => b.holderJobId === s.jobId),
          parked: bundles.filter((b) => (b.status === "rework" || b.status === "hold") && b.originJobId === s.jobId),
          doneBundles: recorded.get(s.jobId)?.bundles ?? 0,
          donePieces: recorded.get(s.jobId)?.pieces ?? 0,
        };
      });
    });
  }

  // ---- Moving bundles ------------------------------------------------------------

  /** A department takes the bundle in at a step it can go to next. */
  async receive(org: string, bundleId: string, input: { jobId: string; idempotencyKey: string }, actor: ProductionActor): Promise<BundleView> {
    return this.run(org, async (c) => {
      const earlier = await store.eventByKey(c, org, input.idempotencyKey);
      if (earlier) return this.replay(c, org, earlier, bundleId, input.jobId);
      const { bundle } = await this.lockForStep(c, org, bundleId, input.jobId);
      const by = actor.isUser ? actor.id : null;
      await store.setHolder(c, org, bundleId, input.jobId, by);
      await store.insertEvent(c, org, {
        bundleId,
        moId: bundle.mo_id as string,
        jobId: input.jobId,
        kind: "received",
        idempotencyKey: input.idempotencyKey,
        notes: null,
        by,
      });
      return this.view(c, org, (await store.getBundle(c, org, bundleId))!);
    });
  }

  /**
   * Records the bundle at a step: every piece is good, rework, scrap or held.
   * Good pieces go on; rework and held pieces become child bundles waiting at
   * this step.
   */
  async record(org: string, bundleId: string, input: MfgBundleRecordInput, actor: ProductionActor): Promise<BundleView> {
    return this.run(org, async (c) => {
      const earlier = await store.eventByKey(c, org, input.idempotencyKey);
      if (earlier) return this.replay(c, org, earlier, bundleId, input.jobId);
      const { bundle, step, passed, keys, skipped } = await this.lockForStep(c, org, bundleId, input.jobId);
      const pieces = Number(bundle.pieces);
      const counts = { good: input.good, rework: input.rework, scrap: input.scrap, hold: input.hold };
      const problem = checkBundleRecord(pieces, counts);
      if (problem === "must-account-for-bundle") {
        throw new ManufacturingValidationError(`This bundle has ${pieces} piece(s); good, rework, scrap and held must add up to that.`, {
          field: "good",
          pieces: String(pieces),
        });
      }
      if (problem) throw new ManufacturingValidationError("Pieces must be whole numbers, 0 or more.");

      const by = actor.isUser ? actor.id : null;
      const run = await this.deps.production.recordRunWith(
        c,
        org,
        input.jobId,
        { ...counts, notes: input.notes, workstation: input.workstation, bundleId, workerIds: input.workerIds },
        actor,
      );
      const moId = bundle.mo_id as string;
      await store.insertEvent(c, org, {
        bundleId,
        moId,
        jobId: input.jobId,
        kind: "recorded",
        ...counts,
        runId: run.id,
        notes: input.notes,
        idempotencyKey: input.idempotencyKey,
        by,
      });

      // Rework and held pieces wait at this step as their own bundles. They
      // inherit what the parent passed before this step.
      const before = [...passed];
      for (const origin of ["rework", "hold"] as const) {
        const qty = counts[origin];
        if (qty === 0) continue;
        const sequence = (await store.countChildren(c, org, bundleId, origin)) + 1;
        const childId = await store.insertChild(c, org, {
          parentId: bundleId,
          code: childBundleCode(bundle.code as string, origin, sequence),
          origin,
          pieces: qty,
          originJobId: input.jobId,
          inherited: before,
        });
        await store.insertEvent(c, org, { bundleId, moId, jobId: input.jobId, kind: "split", [origin]: qty, childBundleId: childId, by });
      }

      const after = new Set([...passed, step.stepKey]);
      const status =
        counts.good > 0
          ? bundleFinished(keys, after, skipped)
            ? "done"
            : "in_progress"
          : counts.rework + counts.hold > 0
            ? "split"
            : "scrapped";
      await store.setBundleState(c, org, bundleId, { pieces: counts.good, status, holderJobId: input.jobId });
      return this.view(c, org, (await store.getBundle(c, org, bundleId))!);
    });
  }

  /**
   * A rework or held bundle decided at the step where it waits: its pieces
   * go to good (the bundle carries on from there) or to scrap. The whole
   * bundle is decided at once.
   */
  async settle(org: string, bundleId: string, input: MfgBundleSettleInput, actor: ProductionActor): Promise<BundleView> {
    return this.run(org, async (c) => {
      const moId = await store.moOfBundle(c, org, bundleId);
      if (!moId) throw new ManufacturingNotFoundError("Bundle");
      const mo = await store.lockOrder(c, org, moId);
      this.assertRunning(mo!);
      const bundle = (await store.lockBundle(c, org, bundleId))!;
      const from = bundle.status as string;
      if (from !== "rework" && from !== "hold") {
        throw new ManufacturingConflictError("mfg-bundle-not-waiting", "Only a rework or held bundle waits for a decision.", { status: from });
      }
      const pieces = Number(bundle.pieces);
      if (input.toGood + input.toScrap !== pieces) {
        throw new ManufacturingValidationError(`Decide all ${pieces} piece(s) of the bundle: good plus scrap must add up to that.`, {
          field: "toGood",
          pieces: String(pieces),
        });
      }
      const jobId = bundle.origin_job_id as string;
      const { settlementId } = await this.deps.production.settleWith(
        c,
        org,
        jobId,
        { from, toGood: input.toGood, toScrap: input.toScrap, reason: input.reason, bundleId },
        actor,
      );
      const by = actor.isUser ? actor.id : null;
      await store.insertEvent(c, org, {
        bundleId,
        moId,
        jobId,
        kind: "settled",
        good: input.toGood,
        scrap: input.toScrap,
        settlementId,
        notes: input.reason,
        by,
      });
      let status: "scrapped" | "done" | "in_progress" = "scrapped";
      if (input.toGood > 0) {
        const { steps } = await store.stepsOf(c, org, moId);
        const passed = (await store.passedSteps(c, org, [bundleId])).get(bundleId)!;
        const skipped = new Set(steps.filter((s) => s.skipped).map((s) => s.stepKey));
        status = bundleFinished(steps.map((s) => s.stepKey), passed, skipped) ? "done" : "in_progress";
      }
      await store.setBundleState(c, org, bundleId, { pieces: input.toGood, status });
      return this.view(c, org, (await store.getBundle(c, org, bundleId))!);
    });
  }

  // ---- Helpers ---------------------------------------------------------------------

  /** Locks the order (running) and the bundle (moving), and checks the step is one it can go to now. */
  private async lockForStep(c: PoolClient, org: string, bundleId: string, jobId: string) {
    const moId = await store.moOfBundle(c, org, bundleId);
    if (!moId) throw new ManufacturingNotFoundError("Bundle");
    const mo = await store.lockOrder(c, org, moId);
    this.assertRunning(mo!);
    const bundle = (await store.lockBundle(c, org, bundleId))!;
    if (!MOVING.has(bundle.status as string)) {
      throw new ManufacturingConflictError("mfg-bundle-not-moving", "This bundle isn't moving through the steps.", {
        status: String(bundle.status),
      });
    }
    const { steps, links } = await store.stepsOf(c, org, moId);
    const step = steps.find((s) => s.jobId === jobId);
    if (!step) throw new ManufacturingValidationError("That step isn't on this bundle's order.", { field: "jobId" });
    const keys = steps.map((s) => s.stepKey);
    const skipped = new Set(steps.filter((s) => s.skipped).map((s) => s.stepKey));
    const passed = (await store.passedSteps(c, org, [bundleId])).get(bundleId)!;
    if (passed.has(step.stepKey)) {
      throw new ManufacturingConflictError("mfg-bundle-already-recorded", "This bundle was already recorded at this step.", { step: step.name });
    }
    const next = bundleNextSteps(keys, links, passed, skipped);
    if (!next.includes(step.stepKey)) {
      const names = steps.filter((s) => next.includes(s.stepKey)).map((s) => s.name);
      throw new ManufacturingConflictError("mfg-bundle-not-there-yet", `This bundle goes to ${names.join(" or ") || "no step"} next.`, {
        next: names.join(", "),
      });
    }
    return { bundle, step, passed, keys, skipped };
  }

  private assertRunning(mo: Row): void {
    if (mo.status === "on_hold") {
      throw new ManufacturingConflictError("mfg-order-on-hold", "This order is on hold; resume it first.", {
        reason: String(mo.hold_reason ?? ""),
      });
    }
    if (mo.status !== "released" && mo.status !== "in_progress") {
      throw new ManufacturingConflictError("mfg-order-not-running", "This manufacturing order isn't running.");
    }
  }

  /** A repeated request (same key) returns the bundle as it is now; a key reused for something else is refused. */
  private async replay(c: PoolClient, org: string, earlier: { bundleId: string; jobId: string }, bundleId: string, jobId: string): Promise<BundleView> {
    if (earlier.bundleId !== bundleId || earlier.jobId !== jobId) {
      throw new ManufacturingConflictError("mfg-idempotency-conflict", "This request key was already used for another bundle or step.");
    }
    return this.view(c, org, (await store.getBundle(c, org, bundleId))!);
  }

  private async view(c: PoolClient, org: string, bundle: FloorBundle): Promise<BundleView> {
    const mo = await c.query(`select id, number, status, hold_reason from mfg_orders where organization_id = $1 and id = $2`, [org, bundle.moId]);
    const order = mo.rows[0] as Row;
    const { steps, links } = await store.stepsOf(c, org, bundle.moId);
    const passed = (await store.passedSteps(c, org, [bundle.id])).get(bundle.id)!;
    const skipped = new Set(steps.filter((s) => s.skipped).map((s) => s.stepKey));
    const next = MOVING.has(bundle.status) ? new Set(bundleNextSteps(steps.map((s) => s.stepKey), links, passed, skipped)) : new Set<string>();
    return {
      bundle,
      order: {
        id: order.id as string,
        number: order.number as string,
        status: order.status as MoStatus,
        holdReason: order.status === "on_hold" ? ((order.hold_reason as string | null) ?? null) : null,
      },
      steps: steps.map((s) => ({
        jobId: s.jobId,
        stepKey: s.stepKey,
        name: s.name,
        department: s.department,
        jobStatus: s.status,
        operationId: s.operationId,
        lineId: s.lineId,
        passed: passed.has(s.stepKey),
        next: next.has(s.stepKey),
      })),
      children: await store.childrenOf(c, org, bundle.id),
      history: await store.history(c, org, bundle.id),
    };
  }
}
