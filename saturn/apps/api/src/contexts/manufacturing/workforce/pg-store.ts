import type { PoolClient } from "pg";

import type { MfgDepartment, MfgDowntimeReason, MfgSkillLevel } from "@saturn/domain";

import type { Downtime, Handover, Line, Shift, Worker, WorkerOutput } from "./types";

type Row = Record<string, unknown>;

const num = (v: unknown): number => Number(v ?? 0);
const text = (v: unknown): string | null => (v == null ? null : String(v));
const iso = (v: unknown): string => new Date(v as string).toISOString();
const hhmm = (v: unknown): string => String(v).slice(0, 5);
const day = (v: unknown): string => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));

/** A Cairo calendar day as [from, to) instants, and today in Cairo. */
export async function dayWindow(c: PoolClient, d: string | null): Promise<{ day: string; from: Date; to: Date; now: Date; time: string }> {
  const r = await c.query<{ day: string; from: Date; to: Date; now: Date; time: string }>(
    `select x.d::text as day,
            (x.d::timestamp at time zone 'Africa/Cairo') as from,
            ((x.d + 1)::timestamp at time zone 'Africa/Cairo') as to,
            now() as now,
            to_char(now() at time zone 'Africa/Cairo', 'HH24:MI') as time
       from (select coalesce($1::date, (now() at time zone 'Africa/Cairo')::date) as d) x`,
    [d],
  );
  return r.rows[0]!;
}

// ---- Lines -------------------------------------------------------------------

const toLine = (r: Row): Line => ({
  id: r.id as string,
  code: r.code as string,
  name: r.name as string,
  department: r.department as MfgDepartment,
  workCenterId: text(r.work_center_id),
  active: r.active === true,
  workerCount: num(r.worker_count),
});

export async function listLines(c: PoolClient, org: string): Promise<Line[]> {
  const r = await c.query(
    `select l.*, (select count(*) from mfg_workers w where w.line_id = l.id and w.active) as worker_count
       from mfg_lines l where l.organization_id = $1 order by l.active desc, l.code`,
    [org],
  );
  return r.rows.map(toLine);
}

export async function saveLine(
  c: PoolClient,
  org: string,
  v: { code: string; name: string; department: string; workCenterId: string | null; active: boolean },
  id?: string,
): Promise<string | null> {
  if (id) {
    const r = await c.query(
      `update mfg_lines set code = $3, name = $4, department = $5, work_center_id = $6, active = $7, updated_at = now()
        where organization_id = $1 and id = $2`,
      [org, id, v.code, v.name, v.department, v.workCenterId, v.active],
    );
    return (r.rowCount ?? 0) > 0 ? id : null;
  }
  const r = await c.query<{ id: string }>(
    `insert into mfg_lines (organization_id, code, name, department, work_center_id, active) values ($1,$2,$3,$4,$5,$6) returning id`,
    [org, v.code, v.name, v.department, v.workCenterId, v.active],
  );
  return r.rows[0]!.id;
}

export async function setJobLine(c: PoolClient, org: string, jobId: string, lineId: string | null): Promise<boolean> {
  const r = await c.query(`update mfg_jobs set line_id = $3, updated_at = now() where organization_id = $1 and id = $2`, [org, jobId, lineId]);
  return (r.rowCount ?? 0) > 0;
}

// ---- Workers and skills ------------------------------------------------------

export async function listWorkers(c: PoolClient, org: string): Promise<Worker[]> {
  const r = await c.query(
    `select w.*, l.name as line_name,
            coalesce((select json_agg(json_build_object('operationId', s.operation_id, 'level', s.level) order by s.operation_id)
                        from mfg_worker_skills s where s.worker_id = w.id), '[]'::json) as skills
       from mfg_workers w left join mfg_lines l on l.id = w.line_id
      where w.organization_id = $1 order by w.active desc, w.code limit 5000`,
    [org],
  );
  return r.rows.map((w: Row) => ({
    id: w.id as string,
    code: w.code as string,
    name: w.name as string,
    department: (w.department as MfgDepartment | null) ?? null,
    lineId: text(w.line_id),
    lineName: text(w.line_name),
    userId: text(w.user_id),
    active: w.active === true,
    skills: w.skills as { operationId: string; level: MfgSkillLevel }[],
  }));
}

export async function saveWorker(
  c: PoolClient,
  org: string,
  v: { code: string; name: string; department: string | null; lineId: string | null; userId: string | null; active: boolean },
  id?: string,
): Promise<string | null> {
  if (id) {
    const r = await c.query(
      `update mfg_workers set code = $3, name = $4, department = $5, line_id = $6, user_id = $7, active = $8, updated_at = now()
        where organization_id = $1 and id = $2`,
      [org, id, v.code, v.name, v.department, v.lineId, v.userId, v.active],
    );
    return (r.rowCount ?? 0) > 0 ? id : null;
  }
  const r = await c.query<{ id: string }>(
    `insert into mfg_workers (organization_id, code, name, department, line_id, user_id, active) values ($1,$2,$3,$4,$5,$6,$7) returning id`,
    [org, v.code, v.name, v.department, v.lineId, v.userId, v.active],
  );
  return r.rows[0]!.id;
}

/** A SATURN user linked to a worker must be a member of this business. */
export async function isMember(c: PoolClient, org: string, userId: string): Promise<boolean> {
  const r = await c.query(`select app_mfg_member_name($1, $2) as name`, [org, userId]);
  return r.rows[0]?.name != null;
}

export async function replaceSkills(c: PoolClient, org: string, workerId: string, skills: { operationId: string; level: string }[]): Promise<void> {
  await c.query(`delete from mfg_worker_skills where organization_id = $1 and worker_id = $2`, [org, workerId]);
  for (const s of skills) {
    await c.query(
      `insert into mfg_worker_skills (organization_id, worker_id, operation_id, level) values ($1,$2,$3,$4)`,
      [org, workerId, s.operationId, s.level],
    );
  }
}

export async function workerExists(c: PoolClient, org: string, id: string): Promise<boolean> {
  const r = await c.query(`select 1 from mfg_workers where organization_id = $1 and id = $2`, [org, id]);
  return (r.rowCount ?? 0) > 0;
}

/** Good pieces per worker between two Cairo days (inclusive), by run end time. */
export async function workerOutput(c: PoolClient, org: string, from: string, to: string): Promise<WorkerOutput[]> {
  const r = await c.query(
    `select w.id, w.code, w.name, l.name as line_name,
            count(rw.run_id) as runs, coalesce(sum(rw.good_share), 0) as good,
            coalesce(sum(case when rw.team_size = 1 then rw.good_share else 0 end), 0) as alone
       from mfg_workers w
       left join mfg_lines l on l.id = w.line_id
       join mfg_run_workers rw on rw.worker_id = w.id
       join mfg_job_runs x on x.id = rw.run_id and x.status = 'closed'
      where w.organization_id = $1
        and x.ended_at >= ($2::date::timestamp at time zone 'Africa/Cairo')
        and x.ended_at < (($3::date + 1)::timestamp at time zone 'Africa/Cairo')
      group by w.id, w.code, w.name, l.name
      order by good desc, w.code
      limit 2000`,
    [org, from, to],
  );
  return r.rows.map((x: Row) => ({
    workerId: x.id as string,
    code: x.code as string,
    name: x.name as string,
    lineName: text(x.line_name),
    runs: num(x.runs),
    good: num(x.good),
    alone: num(x.alone),
  }));
}

// ---- Shifts ------------------------------------------------------------------

const toShift = (r: Row): Shift => ({
  id: r.id as string,
  code: r.code as string,
  name: r.name as string,
  startsAt: hhmm(r.starts_at),
  endsAt: hhmm(r.ends_at),
  active: r.active === true,
});

export async function listShifts(c: PoolClient, org: string): Promise<Shift[]> {
  const r = await c.query(`select * from mfg_shifts where organization_id = $1 order by starts_at`, [org]);
  return r.rows.map(toShift);
}

export async function saveShift(
  c: PoolClient,
  org: string,
  v: { code: string; name: string; startsAt: string; endsAt: string; active: boolean },
  id?: string,
): Promise<string | null> {
  if (id) {
    const r = await c.query(
      `update mfg_shifts set code = $3, name = $4, starts_at = $5, ends_at = $6, active = $7, updated_at = now()
        where organization_id = $1 and id = $2`,
      [org, id, v.code, v.name, v.startsAt, v.endsAt, v.active],
    );
    return (r.rowCount ?? 0) > 0 ? id : null;
  }
  const r = await c.query<{ id: string }>(
    `insert into mfg_shifts (organization_id, code, name, starts_at, ends_at, active) values ($1,$2,$3,$4,$5,$6) returning id`,
    [org, v.code, v.name, v.startsAt, v.endsAt, v.active],
  );
  return r.rows[0]!.id;
}

// ---- Targets and the line's day ------------------------------------------------

export async function setTarget(c: PoolClient, org: string, lineId: string, d: string, pieces: number, by: string | null): Promise<void> {
  await c.query(
    `insert into mfg_line_targets (organization_id, line_id, day, target_pieces, set_by) values ($1,$2,$3,$4,$5)
     on conflict (line_id, day) do update set target_pieces = excluded.target_pieces, set_by = excluded.set_by, updated_at = now()`,
    [org, lineId, d, pieces, by],
  );
}

/** Per line, on [from, to): targets, runs (good/rework/scrap), workers who recorded. */
export async function lineTotals(
  c: PoolClient,
  org: string,
  d: string,
  from: Date,
  to: Date,
): Promise<Map<string, { target: number | null; good: number; rework: number; scrap: number; runs: number; workers: number }>> {
  const r = await c.query(
    `select l.id,
            (select t.target_pieces from mfg_line_targets t where t.line_id = l.id and t.day = $2::date) as target,
            coalesce(sum(x.good_qty), 0) as good, coalesce(sum(x.rework_qty), 0) as rework, coalesce(sum(x.scrap_qty), 0) as scrap,
            count(x.id) as runs,
            (select count(distinct rw.worker_id) from mfg_run_workers rw join mfg_job_runs y on y.id = rw.run_id
              where y.line_id = l.id and y.status = 'closed' and y.ended_at >= $3 and y.ended_at < $4) as workers
       from mfg_lines l
       left join mfg_job_runs x on x.line_id = l.id and x.status = 'closed' and x.ended_at >= $3 and x.ended_at < $4
      where l.organization_id = $1
      group by l.id`,
    [org, d, from, to],
  );
  return new Map(
    r.rows.map((x: Row) => [
      x.id as string,
      {
        target: x.target == null ? null : num(x.target),
        good: num(x.good),
        rework: num(x.rework),
        scrap: num(x.scrap),
        runs: num(x.runs),
        workers: num(x.workers),
      },
    ]),
  );
}

// ---- Downtime ----------------------------------------------------------------

export interface DowntimeRow extends Omit<Downtime, "minutes" | "startedAt" | "endedAt"> {
  startedAt: Date;
  endedAt: Date | null;
}

const DOWNTIME_SELECT = `
  select d.*, l.name as line_name, app_mfg_member_name(d.organization_id, d.created_by) as created_by_name
    from mfg_downtime d left join mfg_lines l on l.id = d.line_id`;

const toDowntimeRow = (r: Row): DowntimeRow => ({
  id: r.id as string,
  lineId: text(r.line_id),
  lineName: text(r.line_name),
  workCenterId: text(r.work_center_id),
  jobId: text(r.job_id),
  reason: r.reason as MfgDowntimeReason,
  notes: text(r.notes),
  startedAt: new Date(r.started_at as string),
  endedAt: r.ended_at == null ? null : new Date(r.ended_at as string),
  createdByName: text(r.created_by_name),
});

/** Stoppages that overlap [from, to), or are still open. */
export async function downtimeBetween(c: PoolClient, org: string, from: Date, to: Date): Promise<DowntimeRow[]> {
  const r = await c.query(
    `${DOWNTIME_SELECT}
      where d.organization_id = $1 and d.started_at < $3 and (d.ended_at is null or d.ended_at > $2)
      order by d.started_at desc limit 1000`,
    [org, from, to],
  );
  return r.rows.map(toDowntimeRow);
}

export async function getDowntime(c: PoolClient, org: string, id: string): Promise<DowntimeRow | null> {
  const r = await c.query(`${DOWNTIME_SELECT} where d.organization_id = $1 and d.id = $2`, [org, id]);
  return r.rows[0] ? toDowntimeRow(r.rows[0]) : null;
}

export async function insertDowntime(
  c: PoolClient,
  org: string,
  v: { lineId: string | null; workCenterId: string | null; jobId: string | null; reason: string; notes: string | null; startedAt: string | null; by: string | null },
): Promise<string> {
  const r = await c.query<{ id: string }>(
    `insert into mfg_downtime (organization_id, line_id, work_center_id, job_id, reason, notes, started_at, created_by)
     values ($1,$2,$3,$4,$5,$6,coalesce($7::timestamptz, now()),$8) returning id`,
    [org, v.lineId, v.workCenterId, v.jobId, v.reason, v.notes, v.startedAt, v.by],
  );
  return r.rows[0]!.id;
}

/** Ends an open stoppage; false when it was already ended. */
export async function endDowntime(c: PoolClient, org: string, id: string, endedAt: string | null, by: string | null): Promise<boolean> {
  const r = await c.query(
    `update mfg_downtime set ended_at = greatest(coalesce($3::timestamptz, now()), started_at), ended_by = $4
      where organization_id = $1 and id = $2 and ended_at is null`,
    [org, id, endedAt, by],
  );
  return (r.rowCount ?? 0) > 0;
}

// ---- Handovers -----------------------------------------------------------------

export async function listHandovers(c: PoolClient, org: string, d: string): Promise<Handover[]> {
  const r = await c.query(
    `select h.*, s.name as shift_name, l.name as line_name, app_mfg_member_name(h.organization_id, h.created_by) as created_by_name
       from mfg_handovers h left join mfg_shifts s on s.id = h.shift_id left join mfg_lines l on l.id = h.line_id
      where h.organization_id = $1 and h.day = $2::date
      order by h.created_at desc limit 200`,
    [org, d],
  );
  return r.rows.map((h: Row) => ({
    id: h.id as string,
    day: day(h.day),
    shiftId: text(h.shift_id),
    shiftName: text(h.shift_name),
    lineId: text(h.line_id),
    lineName: text(h.line_name),
    notes: h.notes as string,
    openIssues: text(h.open_issues),
    createdByName: text(h.created_by_name),
    createdAt: iso(h.created_at),
  }));
}

export async function insertHandover(
  c: PoolClient,
  org: string,
  v: { day: string; shiftId: string | null; lineId: string | null; notes: string; openIssues: string | null; by: string | null },
): Promise<string> {
  const r = await c.query<{ id: string }>(
    `insert into mfg_handovers (organization_id, day, shift_id, line_id, notes, open_issues, created_by)
     values ($1,$2,$3,$4,$5,$6,$7) returning id`,
    [org, v.day, v.shiftId, v.lineId, v.notes, v.openIssues, v.by],
  );
  return r.rows[0]!.id;
}
