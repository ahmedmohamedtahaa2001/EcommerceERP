import { overlapMinutes, shiftAt } from "@saturn/domain";
import type { Pool, PoolClient } from "pg";

import { withOrg } from "../../../infrastructure/supabase/with-org";
import {
  ManufacturingConflictError,
  ManufacturingNotFoundError,
  ManufacturingValidationError,
  isForeignKeyViolation,
  isUniqueViolation,
} from "../engineering/errors";
import * as store from "./pg-store";
import type { Downtime, Handover, Line, LineBoard, Shift, Worker, WorkerOutput } from "./types";

type LineInput = { code: string; name: string; department: string; workCenterId: string | null; active: boolean };
type WorkerInput = { code: string; name: string; department: string | null; lineId: string | null; userId: string | null; active: boolean };
type ShiftInput = { code: string; name: string; startsAt: string; endsAt: string; active: boolean };
type DowntimeInput = {
  lineId: string | null;
  workCenterId: string | null;
  jobId: string | null;
  reason: string;
  notes: string | null;
  startedAt?: string | undefined;
};

const MAX_OUTPUT_DAYS = 92;

/**
 * Lines, workers and their skills, shifts, daily line targets, downtime and
 * shift handover notes: the people side of the floor. Who did a run is
 * recorded by production (`mfg_run_workers`); this reads it back as output.
 */
export class WorkforceService {
  constructor(private readonly deps: { pool: Pool }) {}

  private run<T>(org: string, work: (c: PoolClient) => Promise<T>): Promise<T> {
    return withOrg(this.deps.pool, org, work);
  }

  /** Turns database refusals into answers a screen can show. */
  private async guarded<T>(what: string, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (isUniqueViolation(error)) {
        const constraint = (error as { constraint?: string }).constraint ?? "";
        if (constraint.startsWith("mfg_downtime_one_open_per_")) {
          throw new ManufacturingConflictError("mfg-downtime-open", "This line is already stopped; end that first.");
        }
        throw new ManufacturingConflictError("mfg-duplicate-code", `Another ${what} already uses this code.`, { what });
      }
      if (isForeignKeyViolation(error)) {
        throw new ManufacturingValidationError(`The ${what} names something that doesn't exist in this business.`, { what });
      }
      throw error;
    }
  }

  // ---- Lines ---------------------------------------------------------------------

  listLines(org: string): Promise<Line[]> {
    return this.run(org, (c) => store.listLines(c, org));
  }

  saveLine(org: string, input: LineInput, id?: string): Promise<Line> {
    return this.guarded("line", () =>
      this.run(org, async (c) => {
        const saved = await store.saveLine(c, org, input, id);
        if (!saved) throw new ManufacturingNotFoundError("Line");
        return (await store.listLines(c, org)).find((l) => l.id === saved)!;
      }),
    );
  }

  /** The line a step of an order runs on; its runs are counted on that line. */
  setJobLine(org: string, jobId: string, lineId: string | null): Promise<{ jobId: string; lineId: string | null }> {
    return this.guarded("line", () =>
      this.run(org, async (c) => {
        if (!(await store.setJobLine(c, org, jobId, lineId))) throw new ManufacturingNotFoundError("Job");
        return { jobId, lineId };
      }),
    );
  }

  // ---- Workers -------------------------------------------------------------------

  listWorkers(org: string): Promise<Worker[]> {
    return this.run(org, (c) => store.listWorkers(c, org));
  }

  saveWorker(org: string, input: WorkerInput, id?: string): Promise<Worker> {
    return this.guarded("worker", () =>
      this.run(org, async (c) => {
        if (input.userId && !(await store.isMember(c, org, input.userId))) {
          throw new ManufacturingValidationError("That account isn't a member of this business.", { field: "userId" });
        }
        const saved = await store.saveWorker(c, org, input, id);
        if (!saved) throw new ManufacturingNotFoundError("Worker");
        return (await store.listWorkers(c, org)).find((w) => w.id === saved)!;
      }),
    );
  }

  /** Replaces a worker's skills (one level per operation). */
  setSkills(org: string, workerId: string, skills: { operationId: string; level: string }[]): Promise<Worker> {
    if (new Set(skills.map((s) => s.operationId)).size !== skills.length) {
      return Promise.reject(new ManufacturingValidationError("List each operation once.", { field: "skills" }));
    }
    return this.guarded("skill", () =>
      this.run(org, async (c) => {
        if (!(await store.workerExists(c, org, workerId))) throw new ManufacturingNotFoundError("Worker");
        await store.replaceSkills(c, org, workerId, skills);
        return (await store.listWorkers(c, org)).find((w) => w.id === workerId)!;
      }),
    );
  }

  /** Each worker's share of good pieces between two days (Cairo), at most about three months. */
  output(org: string, from: string, to: string): Promise<WorkerOutput[]> {
    const days = (Date.parse(to) - Date.parse(from)) / 86_400_000;
    if (!(days >= 0)) return Promise.reject(new ManufacturingValidationError("The end day is before the start day.", { field: "to" }));
    if (days > MAX_OUTPUT_DAYS) {
      return Promise.reject(new ManufacturingValidationError("Pick at most three months.", { field: "to" }));
    }
    return this.run(org, (c) => store.workerOutput(c, org, from, to));
  }

  // ---- Shifts --------------------------------------------------------------------

  listShifts(org: string): Promise<Shift[]> {
    return this.run(org, (c) => store.listShifts(c, org));
  }

  saveShift(org: string, input: ShiftInput, id?: string): Promise<Shift> {
    if (input.startsAt === input.endsAt) {
      return Promise.reject(new ManufacturingValidationError("A shift must end at a different time than it starts.", { field: "endsAt" }));
    }
    return this.guarded("shift", () =>
      this.run(org, async (c) => {
        const saved = await store.saveShift(c, org, input, id);
        if (!saved) throw new ManufacturingNotFoundError("Shift");
        return (await store.listShifts(c, org)).find((s) => s.id === saved)!;
      }),
    );
  }

  // ---- Targets and the line board --------------------------------------------------

  setTarget(org: string, lineId: string, day: string, pieces: number, by: string | null): Promise<{ lineId: string; day: string; targetPieces: number }> {
    return this.guarded("line", () =>
      this.run(org, async (c) => {
        await store.setTarget(c, org, lineId, day, pieces, by);
        return { lineId, day, targetPieces: pieces };
      }),
    );
  }

  /** One day (Cairo; today if left out) per line: target, output, downtime, people; plus handovers. */
  board(org: string, day: string | null): Promise<LineBoard> {
    return this.run(org, async (c) => {
      const w = await store.dayWindow(c, day);
      const [lines, totals, stops, handovers, shifts] = await Promise.all([
        store.listLines(c, org),
        store.lineTotals(c, org, w.day, w.from, w.to),
        store.downtimeBetween(c, org, w.from, w.to),
        store.listHandovers(c, org, w.day),
        store.listShifts(c, org),
      ]);
      const downtime = stops.map((d) => this.toDowntime(d, w.from, w.to, w.now));
      const isToday = w.now >= w.from && w.now < w.to;
      return {
        day: w.day,
        currentShift: isToday ? shiftAt(w.time, shifts.filter((s) => s.active)) : null,
        lines: lines
          .filter((l) => l.active)
          .map((line) => {
            const t = totals.get(line.id);
            const mine = downtime.filter((d) => d.lineId === line.id);
            return {
              line,
              target: t?.target ?? null,
              good: t?.good ?? 0,
              rework: t?.rework ?? 0,
              scrap: t?.scrap ?? 0,
              runs: t?.runs ?? 0,
              downtimeMinutes: mine.reduce((a, d) => a + d.minutes, 0),
              openDowntime: mine.find((d) => d.endedAt === null) ?? null,
              activeWorkers: t?.workers ?? 0,
            };
          }),
        downtime,
        handovers,
      };
    });
  }

  // ---- Downtime -------------------------------------------------------------------

  private toDowntime(d: store.DowntimeRow, from: Date, to: Date, now: Date): Downtime {
    return {
      ...d,
      startedAt: d.startedAt.toISOString(),
      endedAt: d.endedAt ? d.endedAt.toISOString() : null,
      minutes: overlapMinutes(d.startedAt, d.endedAt, from, to, now),
    };
  }

  startDowntime(org: string, input: DowntimeInput, by: string | null): Promise<Downtime> {
    if (input.startedAt && Date.parse(input.startedAt) > Date.now() + 60_000) {
      return Promise.reject(new ManufacturingValidationError("A stoppage can't start in the future.", { field: "startedAt" }));
    }
    return this.guarded("stoppage", () =>
      this.run(org, async (c) => {
        const id = await store.insertDowntime(c, org, { ...input, startedAt: input.startedAt ?? null, by });
        return this.whole((await store.getDowntime(c, org, id))!);
      }),
    );
  }

  endDowntime(org: string, id: string, endedAt: string | null, by: string | null): Promise<Downtime> {
    return this.run(org, async (c) => {
      const found = await store.getDowntime(c, org, id);
      if (!found) throw new ManufacturingNotFoundError("Stoppage");
      if (!(await store.endDowntime(c, org, id, endedAt, by))) {
        throw new ManufacturingConflictError("mfg-downtime-ended", "This stoppage has already ended.");
      }
      return this.whole((await store.getDowntime(c, org, id))!);
    });
  }

  /** A stoppage with all its minutes so far. */
  private whole(d: store.DowntimeRow): Downtime {
    const now = new Date();
    return this.toDowntime(d, d.startedAt, d.endedAt ?? now, now);
  }

  // ---- Handovers ------------------------------------------------------------------

  addHandover(
    org: string,
    input: { day: string; shiftId: string | null; lineId: string | null; notes: string; openIssues: string | null },
    by: string | null,
  ): Promise<Handover> {
    return this.guarded("handover", () =>
      this.run(org, async (c) => {
        const id = await store.insertHandover(c, org, { ...input, by });
        return (await store.listHandovers(c, org, input.day)).find((h) => h.id === id)!;
      }),
    );
  }
}
