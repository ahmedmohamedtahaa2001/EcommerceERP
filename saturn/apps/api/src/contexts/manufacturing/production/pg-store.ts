import type { PoolClient } from "pg";
import type { JobStatus, MfgDepartment } from "@saturn/domain";

import { PRODUCT_NAME_SQL, VARIANT_TITLE_SQL } from "../engineering/pg-store";
import { toDateText } from "../planning/pg-store";
import type { FactoryOverview, FloorJob, Job, JobRun, MoAllocation, MoLine, MoSummary } from "./types";

type Row = Record<string, unknown>;

const iso = (v: unknown): string => new Date(v as string).toISOString();
const isoOrNull = (v: unknown): string | null => (v == null ? null : iso(v));
const dateOrNull = (v: unknown): string | null => (v == null ? null : toDateText(v));
const num = (v: unknown): number => Number(v ?? 0);

/** Today in Cairo, as YYYY-MM-DD (the factory's day). */
export const CAIRO_TODAY_SQL = `(now() at time zone 'Africa/Cairo')::date`;

const MO_SELECT = `
  select m.*, ${PRODUCT_NAME_SQL} as product_name,
         (select count(*) from mfg_jobs j where j.mo_id = m.id) as jobs_total,
         (select count(*) from mfg_jobs j where j.mo_id = m.id and j.status in ('completed','skipped')) as jobs_done,
         (m.planned_finish is not null and m.planned_finish < ${CAIRO_TODAY_SQL}
            and m.status in ('draft','released','in_progress','on_hold')) as late
    from mfg_orders m
    join products p on p.id = m.product_id and p.organization_id = m.organization_id`;

export const toMoSummary = (r: Row): MoSummary => ({
  id: r.id as string,
  number: r.number as string,
  productId: r.product_id as string,
  productName: r.product_name as string,
  status: r.status as MoSummary["status"],
  priority: r.priority as MoSummary["priority"],
  plannedQty: num(r.planned_qty),
  finishedQty: num(r.finished_qty),
  plannedStart: dateOrNull(r.planned_start),
  plannedFinish: dateOrNull(r.planned_finish),
  jobsTotal: num(r.jobs_total),
  jobsDone: num(r.jobs_done),
  late: r.late === true,
  holdReason: r.status === "on_hold" ? ((r.hold_reason as string | null) ?? null) : null,
  heldAt: r.status === "on_hold" && r.held_at ? iso(r.held_at) : null,
  createdAt: iso(r.created_at),
});

export async function listOrders(
  c: PoolClient,
  org: string,
  filter: { status?: string; productId?: string; limit: number; cursor?: { createdAt: string; id: string } | null },
): Promise<MoSummary[]> {
  const params: unknown[] = [org];
  const where = ["m.organization_id = $1"];
  if (filter.status === "active") {
    where.push(`m.status in ('released','in_progress','on_hold')`);
  } else if (filter.status) {
    params.push(filter.status);
    where.push(`m.status = $${params.length}`);
  }
  if (filter.productId) {
    params.push(filter.productId);
    where.push(`m.product_id = $${params.length}`);
  }
  if (filter.cursor) {
    params.push(filter.cursor.createdAt, filter.cursor.id);
    where.push(`(m.created_at, m.id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`);
  }
  params.push(filter.limit);
  const r = await c.query(
    `${MO_SELECT} where ${where.join(" and ")} order by m.created_at desc, m.id desc limit $${params.length}`,
    params,
  );
  return r.rows.map(toMoSummary);
}

export async function getOrderRow(c: PoolClient, org: string, id: string): Promise<Row | null> {
  const r = await c.query(`${MO_SELECT} where m.organization_id = $1 and m.id = $2`, [org, id]);
  return (r.rows[0] as Row | undefined) ?? null;
}

/** Locks the MO for the rest of the transaction: every change to its jobs goes through here. */
export async function lockOrder(c: PoolClient, org: string, id: string): Promise<Row | null> {
  const r = await c.query(`select * from mfg_orders where organization_id = $1 and id = $2 for update`, [org, id]);
  return (r.rows[0] as Row | undefined) ?? null;
}

export async function lockOrderOfJob(c: PoolClient, org: string, jobId: string): Promise<Row | null> {
  const r = await c.query(
    `select m.* from mfg_orders m
      where m.organization_id = $1 and m.id = (select j.mo_id from mfg_jobs j where j.organization_id = $1 and j.id = $2)
      for update`,
    [org, jobId],
  );
  return (r.rows[0] as Row | undefined) ?? null;
}

export async function lockOrderOfRun(c: PoolClient, org: string, runId: string): Promise<Row | null> {
  const r = await c.query(
    `select m.* from mfg_orders m
      where m.organization_id = $1 and m.id = (select x.mo_id from mfg_job_runs x where x.organization_id = $1 and x.id = $2)
      for update`,
    [org, runId],
  );
  return (r.rows[0] as Row | undefined) ?? null;
}

export async function insertOrder(
  c: PoolClient,
  org: string,
  o: {
    number: string;
    productId: string;
    priority: string;
    plannedStart: string | null;
    plannedFinish: string | null;
    notes: string | null;
    createdBy: string;
  },
): Promise<string> {
  const r = await c.query(
    `insert into mfg_orders (organization_id, number, product_id, priority, planned_start, planned_finish, notes, created_by)
     values ($1,$2,$3,$4,$5::date,$6::date,$7,$8) returning id`,
    [org, o.number, o.productId, o.priority, o.plannedStart, o.plannedFinish, o.notes, o.createdBy],
  );
  return r.rows[0].id as string;
}

export async function updateOrderHeader(
  c: PoolClient,
  org: string,
  id: string,
  o: { priority: string; plannedStart: string | null; plannedFinish: string | null; notes: string | null },
): Promise<void> {
  await c.query(
    `update mfg_orders set priority = $3, planned_start = $4::date, planned_finish = $5::date, notes = $6, updated_at = now()
      where organization_id = $1 and id = $2`,
    [org, id, o.priority, o.plannedStart, o.plannedFinish, o.notes],
  );
}

export async function replaceLines(
  c: PoolClient,
  org: string,
  moId: string,
  lines: { variantId: string; plannedQty: number }[],
): Promise<Map<string, string>> {
  // Allocations go with their lines (on delete cascade).
  await c.query(`delete from mfg_order_lines where organization_id = $1 and mo_id = $2`, [org, moId]);
  const ids = new Map<string, string>();
  for (const l of lines) {
    const r = await c.query(
      `insert into mfg_order_lines (organization_id, mo_id, variant_id, planned_qty) values ($1,$2,$3,$4) returning id`,
      [org, moId, l.variantId, l.plannedQty],
    );
    ids.set(l.variantId, r.rows[0].id as string);
  }
  await c.query(
    `update mfg_orders set planned_qty = $3, updated_at = now() where organization_id = $1 and id = $2`,
    [org, moId, lines.reduce((s, l) => s + l.plannedQty, 0)],
  );
  return ids;
}

export async function productVariantIds(c: PoolClient, org: string, productId: string): Promise<Set<string>> {
  const r = await c.query(`select id from variants where organization_id = $1 and product_id = $2`, [org, productId]);
  return new Set(r.rows.map((row: Row) => row.id as string));
}

export async function productExists(c: PoolClient, org: string, productId: string): Promise<boolean> {
  const r = await c.query(`select 1 from products where organization_id = $1 and id = $2`, [org, productId]);
  return r.rows.length > 0;
}

/** Open demand for a variant with what is still free to plan, oldest due date first (locked). */
export async function openDemandsForVariant(
  c: PoolClient,
  org: string,
  variantId: string,
): Promise<{ id: string; free: number }[]> {
  const r = await c.query(
    // A completed order covers only the pieces it delivered; the rest of the
    // demand is free again for a new order.
    `select d.id, d.quantity - coalesce((select sum(case when m.status = 'completed' then a.fulfilled_qty else a.quantity end)
                                          from mfg_allocations a
                                          join mfg_order_lines l on l.id = a.mo_line_id
                                          join mfg_orders m on m.id = l.mo_id
                                         where a.demand_id = d.id and m.status <> 'cancelled'), 0) as free
       from mfg_demands d
      where d.organization_id = $1 and d.variant_id = $2 and d.status = 'open'
      order by d.due_date asc nulls last, d.created_at asc
      for update of d`,
    [org, variantId],
  );
  return r.rows.map((row: Row) => ({ id: row.id as string, free: num(row.free) })).filter((d) => d.free > 0);
}

export async function insertAllocation(c: PoolClient, org: string, demandId: string, lineId: string, quantity: number): Promise<void> {
  await c.query(
    `insert into mfg_allocations (organization_id, demand_id, mo_line_id, quantity) values ($1,$2,$3,$4)`,
    [org, demandId, lineId, quantity],
  );
}

export async function listLines(c: PoolClient, org: string, moId: string): Promise<MoLine[]> {
  const lines = await c.query(
    `select l.*, v.sku, ${VARIANT_TITLE_SQL} as variant_title
       from mfg_order_lines l join variants v on v.id = l.variant_id and v.organization_id = l.organization_id
      where l.organization_id = $1 and l.mo_id = $2 order by v.sku`,
    [org, moId],
  );
  const allocations = await c.query(
    `select a.*, d.number as demand_number, o.order_number, d.due_date, d.created_at as demand_created_at
       from mfg_allocations a
       join mfg_order_lines l on l.id = a.mo_line_id
       join mfg_demands d on d.id = a.demand_id
       left join orders o on o.id = d.order_id and o.organization_id = d.organization_id
      where a.organization_id = $1 and l.mo_id = $2
      order by d.due_date asc nulls last, d.created_at asc`,
    [org, moId],
  );
  return lines.rows.map((l: Row) => ({
    id: l.id as string,
    variantId: l.variant_id as string,
    sku: l.sku as string,
    variantTitle: l.variant_title as string,
    plannedQty: num(l.planned_qty),
    finishedQty: num(l.finished_qty),
    allocations: allocations.rows
      .filter((a: Row) => a.mo_line_id === l.id)
      .map(
        (a: Row): MoAllocation => ({
          id: a.id as string,
          demandId: a.demand_id as string,
          demandNumber: a.demand_number as string,
          orderNumber: (a.order_number as string | null) ?? null,
          quantity: num(a.quantity),
          fulfilledQty: num(a.fulfilled_qty),
        }),
      ),
  }));
}

// ---- Jobs --------------------------------------------------------------------

export interface JobRow {
  id: string;
  stepKey: string;
  status: JobStatus;
  receivedQty: number;
  good: number;
  rework: number;
  scrap: number;
  hold: number;
  skipped: boolean;
  optional: boolean;
  startedAt: string | null;
  completedAt: string | null;
}

/** The MO's jobs and links, for recomputing quantities and statuses (call with the MO locked). */
export async function jobGraph(
  c: PoolClient,
  org: string,
  moId: string,
): Promise<{ jobs: JobRow[]; links: { from: string; to: string }[]; openRunJobIds: Set<string> }> {
  const jobs = await c.query(
    `select * from mfg_jobs where organization_id = $1 and mo_id = $2 order by position, step_key`,
    [org, moId],
  );
  const links = await c.query(
    `select f.step_key as from_key, t.step_key as to_key
       from mfg_job_links l
       join mfg_jobs f on f.id = l.from_job_id
       join mfg_jobs t on t.id = l.to_job_id
      where l.organization_id = $1 and l.mo_id = $2`,
    [org, moId],
  );
  const open = await c.query(
    `select distinct job_id from mfg_job_runs where organization_id = $1 and mo_id = $2 and status = 'open'`,
    [org, moId],
  );
  return {
    jobs: jobs.rows.map((j: Row) => ({
      id: j.id as string,
      stepKey: j.step_key as string,
      status: j.status as JobStatus,
      receivedQty: num(j.received_qty),
      good: num(j.good_qty),
      rework: num(j.rework_qty),
      scrap: num(j.scrap_qty),
      hold: num(j.hold_qty),
      skipped: j.skipped as boolean,
      optional: j.optional as boolean,
      startedAt: isoOrNull(j.started_at),
      completedAt: isoOrNull(j.completed_at),
    })),
    links: links.rows.map((l: Row) => ({ from: l.from_key as string, to: l.to_key as string })),
    openRunJobIds: new Set(open.rows.map((r: Row) => r.job_id as string)),
  };
}

export async function insertJob(
  c: PoolClient,
  org: string,
  moId: string,
  j: {
    stepKey: string;
    name: string;
    operationId: string | null;
    workCenterId: string | null;
    department: string;
    executionType: string;
    standardMinutes: number;
    qcGate: boolean;
    optional: boolean;
    position: number;
  },
): Promise<string> {
  const r = await c.query(
    `insert into mfg_jobs (organization_id, mo_id, step_key, name, operation_id, work_center_id, department, execution_type,
                           standard_minutes, qc_gate, optional, position)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) returning id`,
    [org, moId, j.stepKey, j.name, j.operationId, j.workCenterId, j.department, j.executionType, j.standardMinutes, j.qcGate, j.optional, j.position],
  );
  return r.rows[0].id as string;
}

export async function insertJobLink(c: PoolClient, org: string, moId: string, fromJobId: string, toJobId: string): Promise<void> {
  await c.query(
    `insert into mfg_job_links (organization_id, mo_id, from_job_id, to_job_id) values ($1,$2,$3,$4)`,
    [org, moId, fromJobId, toJobId],
  );
}

export async function updateJobState(
  c: PoolClient,
  org: string,
  jobId: string,
  s: { status: JobStatus; receivedQty: number; startedAt: string | null; completedAt: string | null },
): Promise<void> {
  await c.query(
    `update mfg_jobs set status = $3, received_qty = $4, started_at = $5::timestamptz, completed_at = $6::timestamptz,
            updated_at = now()
      where organization_id = $1 and id = $2`,
    [org, jobId, s.status, s.receivedQty, s.startedAt, s.completedAt],
  );
}

export async function addJobCounts(
  c: PoolClient,
  org: string,
  jobId: string,
  d: { good: number; rework: number; scrap: number; hold: number },
): Promise<void> {
  await c.query(
    `update mfg_jobs set good_qty = good_qty + $3, rework_qty = rework_qty + $4, scrap_qty = scrap_qty + $5,
            hold_qty = hold_qty + $6, updated_at = now()
      where organization_id = $1 and id = $2`,
    [org, jobId, d.good, d.rework, d.scrap, d.hold],
  );
}

export async function setJobSkipped(c: PoolClient, org: string, jobId: string): Promise<void> {
  await c.query(`update mfg_jobs set skipped = true, updated_at = now() where organization_id = $1 and id = $2`, [org, jobId]);
}

export async function cancelJobs(c: PoolClient, org: string, moId: string): Promise<void> {
  await c.query(
    `update mfg_jobs set status = 'cancelled', updated_at = now() where organization_id = $1 and mo_id = $2`,
    [org, moId],
  );
}

const JOB_SELECT = `
  select j.*,
         (select array_agg(f.step_key order by f.step_key) from mfg_job_links l join mfg_jobs f on f.id = l.from_job_id
           where l.to_job_id = j.id) as predecessors,
         (select count(*) from mfg_job_runs x where x.job_id = j.id and x.status = 'open') as open_runs
    from mfg_jobs j`;

const toJob = (j: Row): Job => {
  const good = num(j.good_qty);
  const rework = num(j.rework_qty);
  const scrap = num(j.scrap_qty);
  const hold = num(j.hold_qty);
  return {
    id: j.id as string,
    moId: j.mo_id as string,
    stepKey: j.step_key as string,
    name: j.name as string,
    operationId: (j.operation_id as string | null) ?? null,
    workCenterId: (j.work_center_id as string | null) ?? null,
    lineId: (j.line_id as string | null) ?? null,
    department: j.department as MfgDepartment,
    executionType: j.execution_type as Job["executionType"],
    standardMinutes: num(j.standard_minutes),
    qcGate: j.qc_gate as boolean,
    optional: j.optional as boolean,
    status: j.status as JobStatus,
    receivedQty: num(j.received_qty),
    goodQty: good,
    reworkQty: rework,
    scrapQty: scrap,
    holdQty: hold,
    availableQty: Math.max(0, num(j.received_qty) - good - rework - scrap - hold),
    openRuns: num(j.open_runs),
    predecessors: (j.predecessors as string[] | null) ?? [],
    startedAt: isoOrNull(j.started_at),
    completedAt: isoOrNull(j.completed_at),
  };
};

export async function listJobs(c: PoolClient, org: string, moId: string): Promise<Job[]> {
  const r = await c.query(`${JOB_SELECT} where j.organization_id = $1 and j.mo_id = $2 order by j.position, j.step_key`, [org, moId]);
  return r.rows.map(toJob);
}

export async function getJob(c: PoolClient, org: string, jobId: string): Promise<Job | null> {
  const r = await c.query(`${JOB_SELECT} where j.organization_id = $1 and j.id = $2`, [org, jobId]);
  return r.rows[0] ? toJob(r.rows[0]) : null;
}

/** The shop floor queue: jobs of released/in-progress MOs, most urgent first. */
export async function floorJobs(
  c: PoolClient,
  org: string,
  filter: { department?: string; statuses: string[]; userId: string | null },
): Promise<FloorJob[]> {
  const params: unknown[] = [org, filter.statuses, filter.userId];
  const where = [`q.organization_id = $1`, `q.status = any($2::text[])`, `m.status in ('released','in_progress')`];
  if (filter.department) {
    params.push(filter.department);
    where.push(`q.department = $${params.length}`);
  }
  const r = await c.query(
    `select q.*, m.number as mo_number, ${PRODUCT_NAME_SQL} as product_name, m.priority, m.planned_finish,
            (select x.id from mfg_job_runs x where x.job_id = q.id and x.status = 'open' and x.operator_id = $3::uuid
              order by x.started_at desc limit 1) as my_open_run_id
       from (${JOB_SELECT}) q
       join mfg_orders m on m.id = q.mo_id and m.organization_id = q.organization_id
       join products p on p.id = m.product_id and p.organization_id = m.organization_id
      where ${where.join(" and ")}
      order by case m.priority when 'urgent' then 0 when 'high' then 1 when 'normal' then 2 else 3 end,
               m.planned_finish asc nulls last, m.created_at, q.position
      limit 300`,
    params,
  );
  return r.rows.map((row: Row) => ({
    ...toJob(row),
    moNumber: row.mo_number as string,
    productName: row.product_name as string,
    priority: row.priority as FloorJob["priority"],
    plannedFinish: dateOrNull(row.planned_finish),
    myOpenRunId: (row.my_open_run_id as string | null) ?? null,
  }));
}

// ---- Runs --------------------------------------------------------------------

const RUN_SELECT = `
  select x.*, j.step_key, app_mfg_member_name(x.organization_id, x.operator_id) as operator_name,
         (select ln.name from mfg_lines ln where ln.id = x.line_id) as line_name,
         (select array_agg(w.name order by w.name) from mfg_run_workers rw join mfg_workers w on w.id = rw.worker_id
           where rw.run_id = x.id) as worker_names
    from mfg_job_runs x join mfg_jobs j on j.id = x.job_id`;

const toRun = (r: Row): JobRun => ({
  id: r.id as string,
  jobId: r.job_id as string,
  stepKey: r.step_key as string,
  status: r.status as JobRun["status"],
  startedAt: iso(r.started_at),
  endedAt: isoOrNull(r.ended_at),
  operatorId: (r.operator_id as string | null) ?? null,
  operatorName: (r.operator_name as string | null) ?? null,
  workstation: (r.workstation as string | null) ?? null,
  goodQty: num(r.good_qty),
  reworkQty: num(r.rework_qty),
  scrapQty: num(r.scrap_qty),
  holdQty: num(r.hold_qty),
  notes: (r.notes as string | null) ?? null,
  lineName: (r.line_name as string | null) ?? null,
  workerNames: (r.worker_names as string[] | null) ?? [],
});

export async function listRuns(c: PoolClient, org: string, moId: string): Promise<JobRun[]> {
  const r = await c.query(`${RUN_SELECT} where x.organization_id = $1 and x.mo_id = $2 order by x.started_at desc limit 200`, [org, moId]);
  return r.rows.map(toRun);
}

export async function getRun(c: PoolClient, org: string, runId: string): Promise<JobRun | null> {
  const r = await c.query(`${RUN_SELECT} where x.organization_id = $1 and x.id = $2`, [org, runId]);
  return r.rows[0] ? toRun(r.rows[0]) : null;
}

export async function runByIdempotencyKey(c: PoolClient, org: string, key: string): Promise<JobRun | null> {
  const r = await c.query(`${RUN_SELECT} where x.organization_id = $1 and x.idempotency_key = $2`, [org, key]);
  return r.rows[0] ? toRun(r.rows[0]) : null;
}

export async function insertRun(
  c: PoolClient,
  org: string,
  r: {
    jobId: string;
    moId: string;
    status: "open" | "closed";
    startedAt: string | null;
    endedAt: string | null;
    operatorId: string | null;
    workstation: string | null;
    good: number;
    rework: number;
    scrap: number;
    hold: number;
    notes: string | null;
    idempotencyKey: string | null;
    createdBy: string;
    bundleId?: string | null;
  },
): Promise<string> {
  const res = await c.query(
    `insert into mfg_job_runs (organization_id, job_id, mo_id, status, started_at, ended_at, operator_id, workstation,
                               good_qty, rework_qty, scrap_qty, hold_qty, notes, idempotency_key, created_by, bundle_id, line_id)
     values ($1,$2,$3,$4,coalesce($5::timestamptz, now()),$6::timestamptz,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,
             (select line_id from mfg_jobs where organization_id = $1 and id = $2)) returning id`,
    [org, r.jobId, r.moId, r.status, r.startedAt, r.endedAt, r.operatorId, r.workstation, r.good, r.rework, r.scrap, r.hold, r.notes, r.idempotencyKey, r.createdBy, r.bundleId ?? null],
  );
  return res.rows[0].id as string;
}

export async function closeRun(
  c: PoolClient,
  org: string,
  runId: string,
  d: { good: number; rework: number; scrap: number; hold: number; notes: string | null },
): Promise<void> {
  await c.query(
    `update mfg_job_runs set status = 'closed', ended_at = greatest(now(), started_at), good_qty = $3, rework_qty = $4,
            scrap_qty = $5, hold_qty = $6, notes = coalesce($7, notes)
      where organization_id = $1 and id = $2`,
    [org, runId, d.good, d.rework, d.scrap, d.hold, d.notes],
  );
}

export async function insertSettlement(
  c: PoolClient,
  org: string,
  s: { jobId: string; from: "rework" | "hold"; toGood: number; toScrap: number; reason: string | null; createdBy: string; bundleId?: string | null },
): Promise<string> {
  const r = await c.query<{ id: string }>(
    `insert into mfg_job_settlements (organization_id, job_id, from_bucket, to_good, to_scrap, reason, created_by, bundle_id)
     values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
    [org, s.jobId, s.from, s.toGood, s.toScrap, s.reason, s.createdBy, s.bundleId ?? null],
  );
  return r.rows[0]!.id;
}

/**
 * Rework or held pieces at a job that belong to child bundles still waiting
 * there. A settlement of the job as a whole can't take those: they are
 * settled bundle by bundle.
 */
export async function bundledWaiting(c: PoolClient, org: string, jobId: string, bucket: "rework" | "hold"): Promise<number> {
  const r = await c.query<{ n: string }>(
    `select coalesce(sum(pieces), 0) as n from mfg_bundles
      where organization_id = $1 and origin_job_id = $2 and status = $3`,
    [org, jobId, bucket],
  );
  return Number(r.rows[0]?.n ?? 0);
}

export async function holdOrder(
  c: PoolClient,
  org: string,
  id: string,
  h: { from: "released" | "in_progress"; reason: string; by: string | null },
): Promise<void> {
  await c.query(
    `update mfg_orders set status = 'on_hold', held_from = $3, hold_reason = $4, held_by = $5, held_at = now(), updated_at = now()
      where organization_id = $1 and id = $2`,
    [org, id, h.from, h.reason, h.by],
  );
}

/** Back to the status it was held from; the hold reason stays for the record. */
export async function resumeOrder(c: PoolClient, org: string, id: string, to: "released" | "in_progress"): Promise<void> {
  await c.query(
    `update mfg_orders set status = $3, held_from = null, updated_at = now() where organization_id = $1 and id = $2`,
    [org, id, to],
  );
}

// ---- MO status ---------------------------------------------------------------

export async function setOrderStatus(
  c: PoolClient,
  org: string,
  id: string,
  status: string,
  extra: { releasedBy?: string; completedBy?: string; finishedQty?: number } = {},
): Promise<void> {
  await c.query(
    `update mfg_orders set status = $3,
            released_by = coalesce($4::uuid, released_by),
            released_at = case when $3 = 'released' then now() else released_at end,
            started_at = case when $3 = 'in_progress' and started_at is null then now() else started_at end,
            completed_by = coalesce($5::uuid, completed_by),
            completed_at = case when $3 = 'completed' then now() else completed_at end,
            cancelled_at = case when $3 = 'cancelled' then now() else cancelled_at end,
            finished_qty = coalesce($6::integer, finished_qty),
            updated_at = now()
      where organization_id = $1 and id = $2`,
    [org, id, status, extra.releasedBy ?? null, extra.completedBy ?? null, extra.finishedQty ?? null],
  );
}

export async function saveSnapshot(
  c: PoolClient,
  org: string,
  id: string,
  s: { bomId: string; routingId: string; bom: unknown; routing: unknown },
): Promise<void> {
  await c.query(
    `update mfg_orders set bom_id = $3, routing_id = $4, bom_snapshot = $5::jsonb, routing_snapshot = $6::jsonb, updated_at = now()
      where organization_id = $1 and id = $2`,
    [org, id, s.bomId, s.routingId, JSON.stringify(s.bom), JSON.stringify(s.routing)],
  );
}

export async function countRuns(c: PoolClient, org: string, moId: string): Promise<number> {
  const r = await c.query(`select count(*) as n from mfg_job_runs where organization_id = $1 and mo_id = $2`, [org, moId]);
  return num(r.rows[0].n);
}

export async function setLineFinished(c: PoolClient, org: string, lineId: string, qty: number): Promise<void> {
  await c.query(`update mfg_order_lines set finished_qty = $3 where organization_id = $1 and id = $2`, [org, lineId, qty]);
}

export async function setAllocationFulfilled(c: PoolClient, org: string, allocationId: string, qty: number): Promise<void> {
  await c.query(`update mfg_allocations set fulfilled_qty = $3 where organization_id = $1 and id = $2`, [org, allocationId, qty]);
}

/** Marks open demand fulfilled once finished pieces cover it. */
export async function closeFulfilledDemands(c: PoolClient, org: string, demandIds: string[]): Promise<void> {
  if (demandIds.length === 0) return;
  await c.query(
    `update mfg_demands d set status = 'fulfilled', updated_at = now()
      where d.organization_id = $1 and d.id = any($2::uuid[]) and d.status = 'open'
        and (select coalesce(sum(a.fulfilled_qty), 0) from mfg_allocations a where a.demand_id = d.id) >= d.quantity`,
    [org, demandIds],
  );
}

// ---- Overview ----------------------------------------------------------------

export async function overview(c: PoolClient, org: string): Promise<FactoryOverview> {
  const totals = await c.query(
    `select
       (select count(*) from mfg_orders where organization_id = $1 and status in ('released','in_progress')) as active,
       (select count(*) from mfg_orders where organization_id = $1 and status = 'draft') as drafts,
       (select count(*) from mfg_orders where organization_id = $1 and status in ('draft','released','in_progress')
           and planned_finish < ${CAIRO_TODAY_SQL}) as late,
       (select coalesce(sum(planned_qty), 0) from mfg_orders where organization_id = $1 and status in ('released','in_progress')) as pieces,
       (select coalesce(sum(good_qty), 0) from mfg_job_runs where organization_id = $1 and status = 'closed'
           and (ended_at at time zone 'Africa/Cairo')::date = ${CAIRO_TODAY_SQL}) as good_today,
       (select coalesce(sum(scrap_qty), 0) from mfg_job_runs where organization_id = $1 and status = 'closed'
           and (ended_at at time zone 'Africa/Cairo')::date = ${CAIRO_TODAY_SQL}) as scrap_today,
       (select coalesce(sum(finished_qty), 0) from mfg_orders where organization_id = $1 and status = 'completed'
           and (completed_at at time zone 'Africa/Cairo')::date = ${CAIRO_TODAY_SQL}) as finished_today,
       (select coalesce(sum(d.quantity), 0)
             - coalesce((select sum(a.fulfilled_qty) from mfg_allocations a join mfg_demands d2 on d2.id = a.demand_id
                          where a.organization_id = $1 and d2.status = 'open'), 0)
          from mfg_demands d where d.organization_id = $1 and d.status = 'open') as open_demand`,
    [org],
  );
  const depts = await c.query(
    `select j.department,
            count(*) filter (where j.status = 'ready') as ready,
            count(*) filter (where j.status in ('in_progress','paused')) as in_progress,
            count(*) filter (where j.status = 'waiting') as waiting
       from mfg_jobs j join mfg_orders m on m.id = j.mo_id
      where j.organization_id = $1 and m.status in ('released','in_progress')
      group by j.department order by j.department`,
    [org],
  );
  const t = totals.rows[0] as Row;
  return {
    activeOrders: num(t.active),
    draftOrders: num(t.drafts),
    lateOrders: num(t.late),
    piecesInProduction: num(t.pieces),
    goodToday: num(t.good_today),
    scrapToday: num(t.scrap_today),
    finishedToday: num(t.finished_today),
    openDemand: num(t.open_demand),
    departments: depts.rows.map((d: Row) => ({
      department: d.department as MfgDepartment,
      ready: num(d.ready),
      inProgress: num(d.in_progress),
      waiting: num(d.waiting),
    })),
  };
}

/** Per material on an MO: stock units issued and returned, available stock and the stock factor. */
export async function materialStatus(
  c: PoolClient,
  org: string,
  moId: string,
  materialIds: string[],
): Promise<Map<string, { issued: number; returned: number; available: number; factor: number; tracksRolls: boolean }>> {
  if (materialIds.length === 0) return new Map();
  const r = await c.query(
    `select m.id, m.stock_factor, m.tracks_rolls,
            coalesce(i.issued, 0) as issued, coalesce(i.returned, 0) as returned,
            coalesce(st.available, 0) as available
       from mfg_materials m
       left join lateral (
         select sum(quantity) filter (where kind = 'issue') as issued,
                sum(quantity) filter (where kind = 'return') as returned
           from mfg_material_issues x
          where x.organization_id = m.organization_id and x.mo_id = $2 and x.material_id = m.id
       ) i on true
       left join lateral (
         select sum(case when b.bucket = 'on_hand' then b.quantity else -b.quantity end) as available
           from stock_balances b join locations l on l.id = b.location_id
          where b.organization_id = m.organization_id and b.variant_id = m.variant_id
            and b.bucket in ('on_hand','reserved','quarantined','damaged')
            and (l.code is null or l.code not like 'SHOPIFY-%')
       ) st on true
      where m.organization_id = $1 and m.id = any($3::uuid[])`,
    [org, moId, materialIds],
  );
  return new Map(
    r.rows.map((x: Row) => [
      x.id as string,
      {
        issued: num(x.issued),
        returned: num(x.returned),
        available: num(x.available),
        factor: num(x.stock_factor) || 1,
        tracksRolls: x.tracks_rolls === true,
      },
    ]),
  );
}

export async function hasOpenRuns(c: PoolClient, org: string, moId: string): Promise<boolean> {
  const r = await c.query(`select 1 from mfg_job_runs where organization_id = $1 and mo_id = $2 and status = 'open' limit 1`, [org, moId]);
  return (r.rowCount ?? 0) > 0;
}

/** How many of these workers exist in the business and are active. */
export async function countActiveWorkers(c: PoolClient, org: string, ids: string[]): Promise<number> {
  if (ids.length === 0) return 0;
  const r = await c.query<{ n: string }>(
    `select count(*) as n from mfg_workers where organization_id = $1 and id = any($2::uuid[]) and active`,
    [org, ids],
  );
  return Number(r.rows[0]?.n ?? 0);
}

export async function insertRunWorkers(c: PoolClient, org: string, runId: string, shares: { workerId: string; good: number }[]): Promise<void> {
  for (const s of shares) {
    await c.query(
      `insert into mfg_run_workers (organization_id, run_id, worker_id, good_share, team_size) values ($1,$2,$3,$4,$5)`,
      [org, runId, s.workerId, s.good, shares.length],
    );
  }
}
