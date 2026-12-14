import type { PoolClient } from "pg";

import type { JobStatus, MfgDepartment } from "@saturn/domain";

import { PRODUCT_NAME_SQL, VARIANT_TITLE_SQL } from "../engineering/pg-store";
import type { BundleEvent, BundleStatus, FloorBundle } from "./types";

type Row = Record<string, unknown>;

const num = (v: unknown): number => Number(v ?? 0);
const text = (v: unknown): string | null => (v == null ? null : String(v));
const iso = (v: unknown): string => new Date(v as string).toISOString();

const BUNDLE_SELECT = `
  select b.*, o.number as mo_number, ${PRODUCT_NAME_SQL} as product_name, v.sku, ${VARIANT_TITLE_SQL} as variant_title,
         f.roll_code, pb.code as parent_code, app_mfg_member_name(b.organization_id, b.received_by) as received_by_name
    from mfg_bundles b
    join mfg_orders o on o.id = b.mo_id and o.organization_id = b.organization_id
    join variants v on v.id = b.variant_id
    join products p on p.id = v.product_id
    left join mfg_fabric_rolls f on f.id = b.roll_id
    left join mfg_bundles pb on pb.id = b.parent_bundle_id`;

const toBundle = (r: Row): FloorBundle => ({
  id: r.id as string,
  code: r.code as string,
  moId: r.mo_id as string,
  moNumber: r.mo_number as string,
  productName: r.product_name as string,
  variantId: r.variant_id as string,
  sku: r.sku as string,
  variantTitle: r.variant_title as string,
  pieces: num(r.pieces),
  quantity: num(r.quantity),
  status: r.status as BundleStatus,
  origin: r.origin as FloorBundle["origin"],
  parentCode: text(r.parent_code),
  originJobId: text(r.origin_job_id),
  rollCode: text(r.roll_code),
  dyeLot: text(r.dye_lot),
  shade: text(r.shade),
  holderJobId: text(r.holder_job_id),
  receivedAt: r.received_at == null ? null : iso(r.received_at),
  receivedByName: text(r.received_by_name),
});

export async function bundleByCode(c: PoolClient, org: string, code: string): Promise<FloorBundle | null> {
  const r = await c.query(`${BUNDLE_SELECT} where b.organization_id = $1 and upper(b.code) = upper($2)`, [org, code.trim()]);
  return r.rows[0] ? toBundle(r.rows[0]) : null;
}

export async function getBundle(c: PoolClient, org: string, id: string): Promise<FloorBundle | null> {
  const r = await c.query(`${BUNDLE_SELECT} where b.organization_id = $1 and b.id = $2`, [org, id]);
  return r.rows[0] ? toBundle(r.rows[0]) : null;
}

export async function bundlesOfOrder(c: PoolClient, org: string, moId: string): Promise<FloorBundle[]> {
  const r = await c.query(
    `${BUNDLE_SELECT} where b.organization_id = $1 and b.mo_id = $2 and b.status <> 'cancelled' order by b.code limit 5000`,
    [org, moId],
  );
  return r.rows.map(toBundle);
}

export async function childrenOf(c: PoolClient, org: string, bundleId: string): Promise<{ code: string; pieces: number; status: BundleStatus }[]> {
  const r = await c.query(
    `select code, pieces, status from mfg_bundles where organization_id = $1 and parent_bundle_id = $2 order by created_at, code`,
    [org, bundleId],
  );
  return r.rows.map((x: Row) => ({ code: x.code as string, pieces: num(x.pieces), status: x.status as BundleStatus }));
}

/** The bundle's MO id, without locking (to lock the MO first). */
export async function moOfBundle(c: PoolClient, org: string, bundleId: string): Promise<string | null> {
  const r = await c.query<{ mo_id: string }>(`select mo_id from mfg_bundles where organization_id = $1 and id = $2`, [org, bundleId]);
  return r.rows[0]?.mo_id ?? null;
}

export async function lockOrder(c: PoolClient, org: string, moId: string): Promise<Row | null> {
  const r = await c.query(`select * from mfg_orders where organization_id = $1 and id = $2 for update`, [org, moId]);
  return (r.rows[0] as Row | undefined) ?? null;
}

export async function lockBundle(c: PoolClient, org: string, id: string): Promise<Row | null> {
  const r = await c.query(`select * from mfg_bundles where organization_id = $1 and id = $2 for update`, [org, id]);
  return (r.rows[0] as Row | undefined) ?? null;
}

export interface StepRow {
  jobId: string;
  stepKey: string;
  name: string;
  department: MfgDepartment;
  status: JobStatus;
  skipped: boolean;
  operationId: string | null;
  lineId: string | null;
}

/** The order's steps in position order, and its links by step key. */
export async function stepsOf(c: PoolClient, org: string, moId: string): Promise<{ steps: StepRow[]; links: { from: string; to: string }[] }> {
  const jobs = await c.query(
    `select id, step_key, name, department, status, skipped, operation_id, line_id from mfg_jobs where organization_id = $1 and mo_id = $2 order by position, step_key`,
    [org, moId],
  );
  const links = await c.query(
    `select f.step_key as from_key, t.step_key as to_key
       from mfg_job_links l join mfg_jobs f on f.id = l.from_job_id join mfg_jobs t on t.id = l.to_job_id
      where l.organization_id = $1 and l.mo_id = $2`,
    [org, moId],
  );
  return {
    steps: jobs.rows.map((j: Row) => ({
      jobId: j.id as string,
      stepKey: j.step_key as string,
      name: j.name as string,
      department: j.department as MfgDepartment,
      status: j.status as JobStatus,
      skipped: j.skipped === true,
      operationId: (j.operation_id as string | null) ?? null,
      lineId: (j.line_id as string | null) ?? null,
    })),
    links: links.rows.map((l: Row) => ({ from: l.from_key as string, to: l.to_key as string })),
  };
}

/**
 * Step keys each bundle has been through: those it inherited from its
 * parent, steps it was recorded at, and (for a rework/hold bundle) the step
 * where it was settled to good.
 */
export async function passedSteps(c: PoolClient, org: string, bundleIds: string[]): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>(bundleIds.map((id) => [id, new Set<string>()]));
  if (bundleIds.length === 0) return out;
  const inherited = await c.query<{ id: string; inherited_steps: string[] }>(
    `select id, inherited_steps from mfg_bundles where organization_id = $1 and id = any($2::uuid[])`,
    [org, bundleIds],
  );
  for (const r of inherited.rows) for (const k of r.inherited_steps) out.get(r.id)!.add(k);
  const events = await c.query<{ bundle_id: string; step_key: string }>(
    `select e.bundle_id, j.step_key from mfg_bundle_events e join mfg_jobs j on j.id = e.job_id
      where e.organization_id = $1 and e.bundle_id = any($2::uuid[])
        and (e.kind = 'recorded' or (e.kind = 'settled' and e.good > 0))`,
    [org, bundleIds],
  );
  for (const r of events.rows) out.get(r.bundle_id)!.add(r.step_key);
  return out;
}

/** Bundles and pieces recorded at each job of the order. */
export async function recordedByJob(c: PoolClient, org: string, moId: string): Promise<Map<string, { bundles: number; pieces: number }>> {
  const r = await c.query<{ job_id: string; bundles: string; pieces: string }>(
    `select job_id, count(*) as bundles, sum(good + rework + scrap + hold) as pieces
       from mfg_bundle_events where organization_id = $1 and mo_id = $2 and kind = 'recorded' group by job_id`,
    [org, moId],
  );
  return new Map(r.rows.map((x) => [x.job_id, { bundles: Number(x.bundles), pieces: Number(x.pieces) }]));
}

export async function history(c: PoolClient, org: string, bundleId: string): Promise<BundleEvent[]> {
  const r = await c.query(
    `select e.*, j.name as step_name, cb.code as child_code, app_mfg_member_name(e.organization_id, e.created_by) as by_name
       from mfg_bundle_events e
       join mfg_jobs j on j.id = e.job_id
       left join mfg_bundles cb on cb.id = e.child_bundle_id
      where e.organization_id = $1 and e.bundle_id = $2
      order by e.created_at, e.id`,
    [org, bundleId],
  );
  return r.rows.map((e: Row) => ({
    id: e.id as string,
    kind: e.kind as BundleEvent["kind"],
    jobId: e.job_id as string,
    stepName: e.step_name as string,
    good: num(e.good),
    rework: num(e.rework),
    scrap: num(e.scrap),
    hold: num(e.hold),
    childCode: text(e.child_code),
    notes: text(e.notes),
    byName: text(e.by_name),
    createdAt: iso(e.created_at),
  }));
}

export async function eventByKey(c: PoolClient, org: string, key: string): Promise<{ bundleId: string; jobId: string; kind: string } | null> {
  const r = await c.query<{ bundle_id: string; job_id: string; kind: string }>(
    `select bundle_id, job_id, kind from mfg_bundle_events where organization_id = $1 and idempotency_key = $2`,
    [org, key],
  );
  const row = r.rows[0];
  return row ? { bundleId: row.bundle_id, jobId: row.job_id, kind: row.kind } : null;
}

export async function insertEvent(
  c: PoolClient,
  org: string,
  e: {
    bundleId: string;
    moId: string;
    jobId: string;
    kind: "received" | "recorded" | "split" | "settled";
    good?: number;
    rework?: number;
    scrap?: number;
    hold?: number;
    runId?: string | null;
    settlementId?: string | null;
    childBundleId?: string | null;
    notes?: string | null;
    idempotencyKey?: string | null;
    by: string | null;
  },
): Promise<void> {
  await c.query(
    `insert into mfg_bundle_events (organization_id, bundle_id, mo_id, job_id, kind, good, rework, scrap, hold, run_id,
                                    settlement_id, child_bundle_id, notes, idempotency_key, created_by)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
    [
      org, e.bundleId, e.moId, e.jobId, e.kind, e.good ?? 0, e.rework ?? 0, e.scrap ?? 0, e.hold ?? 0, e.runId ?? null,
      e.settlementId ?? null, e.childBundleId ?? null, e.notes ?? null, e.idempotencyKey ?? null, e.by,
    ],
  );
}

export async function setHolder(c: PoolClient, org: string, bundleId: string, jobId: string, by: string | null): Promise<void> {
  await c.query(
    `update mfg_bundles set holder_job_id = $3, received_by = $4, received_at = now(), updated_at = now()
      where organization_id = $1 and id = $2`,
    [org, bundleId, jobId, by],
  );
}

export async function setBundleState(
  c: PoolClient,
  org: string,
  bundleId: string,
  s: { pieces: number; status: BundleStatus; holderJobId?: string },
): Promise<void> {
  await c.query(
    `update mfg_bundles set pieces = $3, status = $4, holder_job_id = coalesce($5::uuid, holder_job_id), updated_at = now()
      where organization_id = $1 and id = $2`,
    [org, bundleId, s.pieces, s.status, s.holderJobId ?? null],
  );
}

export async function countChildren(c: PoolClient, org: string, parentId: string, origin: "rework" | "hold"): Promise<number> {
  const r = await c.query<{ n: string }>(
    `select count(*) as n from mfg_bundles where organization_id = $1 and parent_bundle_id = $2 and origin = $3`,
    [org, parentId, origin],
  );
  return Number(r.rows[0]?.n ?? 0);
}

/** A rework or hold bundle split off at a step: same order, lay, variant, roll and shade as its parent. */
export async function insertChild(
  c: PoolClient,
  org: string,
  ch: { parentId: string; code: string; origin: "rework" | "hold"; pieces: number; originJobId: string; inherited: string[] },
): Promise<string> {
  const r = await c.query<{ id: string }>(
    `insert into mfg_bundles (organization_id, code, mo_id, lay_id, variant_id, roll_id, dye_lot, shade, quantity, pieces, status,
                              parent_bundle_id, origin, origin_job_id, inherited_steps, holder_job_id)
     select organization_id, $3, mo_id, lay_id, variant_id, roll_id, dye_lot, shade, $5, $5, $4,
            id, $4, $6, $7::text[], $6
       from mfg_bundles where organization_id = $1 and id = $2
     returning id`,
    [org, ch.parentId, ch.code, ch.origin, ch.pieces, ch.originJobId, ch.inherited],
  );
  return r.rows[0]!.id;
}
