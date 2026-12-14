import type { PoolClient } from "pg";

import type { MfgUnit } from "@saturn/domain";

import type { FabricRoll, MaterialIssue, MaterialLocation, MaterialStockAt } from "./types";

type Row = Record<string, unknown>;

const iso = (v: unknown): string => new Date(v as string).toISOString();
const num = (v: unknown): number => Number(v ?? 0);
const text = (v: unknown): string | null => (v == null ? null : String(v));

/** The material's row, with what the stock movements need (not locked: store keepers can't edit materials). */
export interface MaterialForStock {
  id: string;
  code: string;
  name: string;
  unit: MfgUnit;
  variantId: string | null;
  stockFactor: number;
  tracksRolls: boolean;
  active: boolean;
}

export async function readMaterial(c: PoolClient, org: string, id: string): Promise<MaterialForStock | null> {
  const r = await c.query(
    `select id, code, name, unit, variant_id, stock_factor, tracks_rolls, active
       from mfg_materials where organization_id = $1 and id = $2`,
    [org, id],
  );
  const row = r.rows[0] as Row | undefined;
  if (!row) return null;
  return {
    id: row.id as string,
    code: row.code as string,
    name: row.name as string,
    unit: row.unit as MfgUnit,
    variantId: text(row.variant_id),
    stockFactor: num(row.stock_factor) || 1,
    tracksRolls: row.tracks_rolls === true,
    active: row.active === true,
  };
}

// ---- Locations -----------------------------------------------------------------

/** Store locations: everything except the Shopify locations (materials never go there). */
export async function listLocations(c: PoolClient, org: string): Promise<MaterialLocation[]> {
  const r = await c.query(
    `select id, name, code, type from locations
      where organization_id = $1 and (code is null or code not like 'SHOPIFY-%')
      order by name limit 500`,
    [org],
  );
  return r.rows.map((x: Row) => ({ id: x.id as string, name: x.name as string, code: text(x.code), type: x.type as string }));
}

/** 'ok', 'missing', or 'shopify' (a Shopify location: never for materials). */
export async function locationKind(c: PoolClient, org: string, id: string): Promise<"ok" | "missing" | "shopify"> {
  const r = await c.query<{ code: string | null }>(`select code from locations where organization_id = $1 and id = $2`, [org, id]);
  const row = r.rows[0];
  if (!row) return "missing";
  return row.code?.startsWith("SHOPIFY-") ? "shopify" : "ok";
}

export async function stockByLocation(c: PoolClient, org: string, variantId: string, factor: number): Promise<MaterialStockAt[]> {
  const r = await c.query(
    `select b.location_id, l.name,
            sum(b.quantity) filter (where b.bucket = 'on_hand') as on_hand,
            sum(b.quantity) filter (where b.bucket in ('reserved','quarantined','damaged')) as held
       from stock_balances b join locations l on l.id = b.location_id
      where b.organization_id = $1 and b.variant_id = $2
      group by b.location_id, l.name
      order by l.name`,
    [org, variantId],
  );
  return r.rows.map((x: Row) => ({
    locationId: x.location_id as string,
    locationName: x.name as string,
    onHand: num(x.on_hand) / factor,
    available: (num(x.on_hand) - num(x.held)) / factor,
  }));
}

/**
 * A receipt already recorded with this request key (stock reference
 * `mfg-receipt:<key>`). Takes a transaction lock on the key first, so two
 * copies of the same request sent at once record one receipt.
 */
export async function receiptExists(c: PoolClient, org: string, key: string): Promise<boolean> {
  await c.query(`select pg_advisory_xact_lock(hashtextextended($1, 0))`, [`mfg-receipt:${org}:${key}`]);
  const r = await c.query(
    `select 1 from stock_movements where organization_id = $1 and reference = $2 limit 1`,
    [org, `mfg-receipt:${key}`],
  );
  return r.rows.length > 0;
}

// ---- Rolls ---------------------------------------------------------------------

const ROLL_SELECT = `
  select f.*, m.code as material_code, m.name as material_name, m.unit, m.stock_factor, l.name as location_name
    from mfg_fabric_rolls f
    join mfg_materials m on m.id = f.material_id and m.organization_id = f.organization_id
    left join locations l on l.id = f.location_id`;

const toRoll = (r: Row): FabricRoll => {
  const factor = num(r.stock_factor) || 1;
  return {
    id: r.id as string,
    materialId: r.material_id as string,
    materialCode: r.material_code as string,
    materialName: r.material_name as string,
    unit: r.unit as MfgUnit,
    rollCode: r.roll_code as string,
    supplierRef: text(r.supplier_ref),
    lot: text(r.lot),
    dyeLot: text(r.dye_lot),
    shade: text(r.shade),
    widthCm: r.width_cm == null ? null : Number(r.width_cm),
    gsm: r.gsm == null ? null : num(r.gsm),
    grade: text(r.grade),
    locationId: r.location_id as string,
    locationName: text(r.location_name),
    receivedQty: num(r.received_qty) / factor,
    balance: num(r.balance) / factor,
    status: r.status as FabricRoll["status"],
    notes: text(r.notes),
    createdAt: iso(r.created_at),
  };
};

export async function listRolls(
  c: PoolClient,
  org: string,
  filter: { materialId?: string; status?: string; search?: string },
): Promise<FabricRoll[]> {
  const params: unknown[] = [org];
  const where = ["f.organization_id = $1"];
  if (filter.materialId) {
    params.push(filter.materialId);
    where.push(`f.material_id = $${params.length}`);
  }
  if (filter.status === "open") {
    where.push(`f.status <> 'finished'`);
  } else if (filter.status) {
    params.push(filter.status);
    where.push(`f.status = $${params.length}`);
  }
  if (filter.search) {
    params.push(`%${filter.search.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`);
    const n = params.length;
    where.push(`(f.roll_code ilike $${n} or f.dye_lot ilike $${n} or f.lot ilike $${n} or m.code ilike $${n} or m.name ilike $${n})`);
  }
  const r = await c.query(`${ROLL_SELECT} where ${where.join(" and ")} order by f.created_at desc limit 1000`, params);
  return r.rows.map(toRoll);
}

export async function getRoll(c: PoolClient, org: string, id: string): Promise<FabricRoll | null> {
  const r = await c.query(`${ROLL_SELECT} where f.organization_id = $1 and f.id = $2`, [org, id]);
  return r.rows[0] ? toRoll(r.rows[0]) : null;
}

/** The roll row, locked; quantities in stock units. */
export async function lockRoll(
  c: PoolClient,
  org: string,
  id: string,
): Promise<{ id: string; materialId: string; locationId: string; balance: number; status: string } | null> {
  const r = await c.query(
    `select id, material_id, location_id, balance, status from mfg_fabric_rolls
      where organization_id = $1 and id = $2 for update`,
    [org, id],
  );
  const row = r.rows[0] as Row | undefined;
  if (!row) return null;
  return {
    id: row.id as string,
    materialId: row.material_id as string,
    locationId: row.location_id as string,
    balance: num(row.balance),
    status: row.status as string,
  };
}

export async function insertRoll(
  c: PoolClient,
  org: string,
  r: {
    materialId: string;
    rollCode: string;
    supplierRef: string | null;
    lot: string | null;
    dyeLot: string | null;
    shade: string | null;
    widthCm: number | null;
    gsm: number | null;
    grade: string | null;
    locationId: string;
    units: number;
    notes: string | null;
    by: string | null;
  },
): Promise<string> {
  const res = await c.query<{ id: string }>(
    `insert into mfg_fabric_rolls (organization_id, material_id, roll_code, supplier_ref, lot, dye_lot, shade, width_cm,
                                   gsm, grade, location_id, received_qty, balance, notes, received_by)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$12,$13,$14) returning id`,
    [org, r.materialId, r.rollCode, r.supplierRef, r.lot, r.dyeLot, r.shade, r.widthCm, r.gsm, r.grade, r.locationId,
     r.units, r.notes, r.by],
  );
  return res.rows[0]!.id;
}

/** Changes a roll's balance (stock units) and keeps its status in step: empty rolls are finished. */
export async function setRollBalance(c: PoolClient, org: string, id: string, balance: number, status: string): Promise<void> {
  await c.query(
    `update mfg_fabric_rolls set balance = $3, status = $4, updated_at = now() where organization_id = $1 and id = $2`,
    [org, id, balance, status],
  );
}

export async function insertRollMovement(
  c: PoolClient,
  org: string,
  m: { rollId: string; kind: "receipt" | "issue" | "return" | "adjust"; delta: number; issueId: string | null; stockMovementId: string; reason: string | null; by: string | null },
): Promise<void> {
  await c.query(
    `insert into mfg_roll_movements (organization_id, roll_id, kind, delta, issue_id, stock_movement_id, reason, created_by)
     values ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [org, m.rollId, m.kind, m.delta, m.issueId, m.stockMovementId, m.reason, m.by],
  );
}

// ---- Issues to manufacturing orders --------------------------------------------

const ISSUE_SELECT = `
  select i.*, m.code as material_code, m.name as material_name, m.unit, m.stock_factor,
         f.roll_code, l.name as location_name, app_mfg_member_name(i.organization_id, i.created_by) as created_by_name
    from mfg_material_issues i
    join mfg_materials m on m.id = i.material_id and m.organization_id = i.organization_id
    left join locations l on l.id = i.location_id
    left join mfg_fabric_rolls f on f.id = i.roll_id and f.organization_id = i.organization_id`;

const toIssue = (r: Row): MaterialIssue => ({
  id: r.id as string,
  moId: r.mo_id as string,
  materialId: r.material_id as string,
  materialCode: r.material_code as string,
  materialName: r.material_name as string,
  unit: r.unit as MfgUnit,
  rollId: text(r.roll_id),
  rollCode: text(r.roll_code),
  locationId: r.location_id as string,
  locationName: text(r.location_name),
  kind: r.kind as MaterialIssue["kind"],
  quantity: num(r.quantity) / (num(r.stock_factor) || 1),
  notes: text(r.notes),
  createdBy: text(r.created_by),
  createdByName: text(r.created_by_name),
  createdAt: iso(r.created_at),
});

export async function listIssues(c: PoolClient, org: string, moId: string): Promise<MaterialIssue[]> {
  const r = await c.query(`${ISSUE_SELECT} where i.organization_id = $1 and i.mo_id = $2 order by i.created_at desc limit 2000`, [org, moId]);
  return r.rows.map(toIssue);
}

export async function getIssue(c: PoolClient, org: string, id: string): Promise<MaterialIssue | null> {
  const r = await c.query(`${ISSUE_SELECT} where i.organization_id = $1 and i.id = $2`, [org, id]);
  return r.rows[0] ? toIssue(r.rows[0]) : null;
}

export async function issueByKey(c: PoolClient, org: string, key: string): Promise<MaterialIssue | null> {
  const r = await c.query(`${ISSUE_SELECT} where i.organization_id = $1 and i.idempotency_key = $2`, [org, key]);
  return r.rows[0] ? toIssue(r.rows[0]) : null;
}

/** Issued and returned so far, in stock units, for one material on an MO (optionally one roll). */
export async function issueTotals(
  c: PoolClient,
  org: string,
  moId: string,
  materialId: string,
  rollId?: string,
): Promise<{ issued: number; returned: number }> {
  const params: unknown[] = [org, moId, materialId];
  let rollClause = "";
  if (rollId) {
    params.push(rollId);
    rollClause = ` and roll_id = $4`;
  }
  const r = await c.query(
    `select coalesce(sum(quantity) filter (where kind = 'issue'), 0) as issued,
            coalesce(sum(quantity) filter (where kind = 'return'), 0) as returned
       from mfg_material_issues where organization_id = $1 and mo_id = $2 and material_id = $3${rollClause}`,
    params,
  );
  return { issued: num(r.rows[0]?.issued), returned: num(r.rows[0]?.returned) };
}

export async function insertIssue(
  c: PoolClient,
  org: string,
  i: {
    moId: string;
    materialId: string;
    rollId: string | null;
    locationId: string;
    kind: "issue" | "return";
    units: number;
    stockMovementId: string;
    idempotencyKey: string;
    notes: string | null;
    by: string | null;
  },
): Promise<string> {
  const r = await c.query<{ id: string }>(
    `insert into mfg_material_issues (organization_id, mo_id, material_id, roll_id, location_id, kind, quantity,
                                      stock_movement_id, idempotency_key, notes, created_by)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning id`,
    [org, i.moId, i.materialId, i.rollId, i.locationId, i.kind, i.units, i.stockMovementId, i.idempotencyKey, i.notes, i.by],
  );
  return r.rows[0]!.id;
}

/** Locks the MO and returns what an issue needs: status, number, and the materials in its BOM snapshot. */
export async function lockOrderForMaterials(
  c: PoolClient,
  org: string,
  moId: string,
): Promise<{ status: string; number: string; bomMaterialIds: Set<string> } | null> {
  const r = await c.query(
    `select status, number, bom_snapshot from mfg_orders where organization_id = $1 and id = $2 for update`,
    [org, moId],
  );
  const row = r.rows[0] as Row | undefined;
  if (!row) return null;
  const bom = row.bom_snapshot as { lines?: { materialId: string }[] } | null;
  return {
    status: row.status as string,
    number: row.number as string,
    bomMaterialIds: new Set((bom?.lines ?? []).map((l) => l.materialId)),
  };
}

export async function touchOrder(c: PoolClient, org: string, moId: string): Promise<void> {
  await c.query(`update mfg_orders set updated_at = now() where organization_id = $1 and id = $2`, [org, moId]);
}
