import type { PoolClient } from "pg";

import type { MarkerRatio, MfgUnit } from "@saturn/domain";

import { PRODUCT_NAME_SQL, VARIANT_TITLE_SQL } from "../engineering/pg-store";
import type { Bundle, HeldRoll, Lay, LayRoll, Marker } from "./types";

type Row = Record<string, unknown>;

const iso = (v: unknown): string => new Date(v as string).toISOString();
const num = (v: unknown): number => Number(v ?? 0);
const text = (v: unknown): string | null => (v == null ? null : String(v));

/** Variant titles for ratio lists. */
async function titles(c: PoolClient, org: string, ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const r = await c.query<{ id: string; title: string }>(
    `select v.id, ${VARIANT_TITLE_SQL} as title from variants v where v.organization_id = $1 and v.id = any($2::uuid[])`,
    [org, ids],
  );
  return new Map(r.rows.map((x) => [x.id, x.title]));
}

const withTitles = (ratios: MarkerRatio[], names: Map<string, string>) =>
  ratios.map((r) => ({ ...r, title: names.get(r.variantId) ?? "—" }));

// ---- Markers -------------------------------------------------------------------

const MARKER_SELECT = `
  select k.*, ${PRODUCT_NAME_SQL} as product_name, m.code as material_code, m.name as material_name, m.unit, m.stock_factor
    from mfg_markers k
    join products p on p.id = k.product_id
    join mfg_materials m on m.id = k.material_id and m.organization_id = k.organization_id`;

async function toMarkers(c: PoolClient, org: string, rows: Row[]): Promise<Marker[]> {
  const names = await titles(c, org, [...new Set(rows.flatMap((r) => (r.ratios as MarkerRatio[]).map((x) => x.variantId)))]);
  return rows.map((r) => {
    const ratios = r.ratios as MarkerRatio[];
    return {
      id: r.id as string,
      code: r.code as string,
      name: r.name as string,
      productId: r.product_id as string,
      productName: r.product_name as string,
      materialId: r.material_id as string,
      materialCode: r.material_code as string,
      materialName: r.material_name as string,
      unit: r.unit as MfgUnit,
      plyLength: num(r.ply_length) / (num(r.stock_factor) || 1),
      widthCm: r.width_cm == null ? null : Number(r.width_cm),
      efficiencyPct: r.efficiency_pct == null ? null : Number(r.efficiency_pct),
      ratios: withTitles(ratios, names),
      piecesPerPly: ratios.reduce((s, x) => s + x.pieces, 0),
      notes: text(r.notes),
      active: r.active === true,
    };
  });
}

export async function listMarkers(c: PoolClient, org: string, productId?: string): Promise<Marker[]> {
  const params: unknown[] = [org];
  let where = "k.organization_id = $1";
  if (productId) {
    params.push(productId);
    where += " and k.product_id = $2";
  }
  const r = await c.query(`${MARKER_SELECT} where ${where} order by k.code limit 2000`, params);
  return toMarkers(c, org, r.rows);
}

export async function getMarker(c: PoolClient, org: string, id: string): Promise<Marker | null> {
  const r = await c.query(`${MARKER_SELECT} where k.organization_id = $1 and k.id = $2`, [org, id]);
  return r.rows[0] ? (await toMarkers(c, org, r.rows))[0]! : null;
}

/** The raw marker row (ply length in stock units). */
export async function markerRow(
  c: PoolClient,
  org: string,
  id: string,
): Promise<{ productId: string; materialId: string; plyLength: number; ratios: MarkerRatio[]; active: boolean } | null> {
  const r = await c.query(`select product_id, material_id, ply_length, ratios, active from mfg_markers where organization_id = $1 and id = $2`, [org, id]);
  const row = r.rows[0] as Row | undefined;
  if (!row) return null;
  return {
    productId: row.product_id as string,
    materialId: row.material_id as string,
    plyLength: num(row.ply_length),
    ratios: row.ratios as MarkerRatio[],
    active: row.active === true,
  };
}

export interface MarkerValues {
  code: string;
  name: string;
  productId: string;
  materialId: string;
  plyLength: number;
  widthCm: number | null;
  efficiencyPct: number | null;
  ratios: MarkerRatio[];
  notes: string | null;
  active: boolean;
}

export async function insertMarker(c: PoolClient, org: string, m: MarkerValues): Promise<string> {
  const r = await c.query<{ id: string }>(
    `insert into mfg_markers (organization_id, code, name, product_id, material_id, ply_length, width_cm, efficiency_pct, ratios, notes, active)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11) returning id`,
    [org, m.code, m.name, m.productId, m.materialId, m.plyLength, m.widthCm, m.efficiencyPct, JSON.stringify(m.ratios), m.notes, m.active],
  );
  return r.rows[0]!.id;
}

export async function updateMarker(c: PoolClient, org: string, id: string, m: MarkerValues): Promise<boolean> {
  const r = await c.query(
    `update mfg_markers set code = $3, name = $4, product_id = $5, material_id = $6, ply_length = $7, width_cm = $8,
            efficiency_pct = $9, ratios = $10::jsonb, notes = $11, active = $12, updated_at = now()
      where organization_id = $1 and id = $2`,
    [org, id, m.code, m.name, m.productId, m.materialId, m.plyLength, m.widthCm, m.efficiencyPct, JSON.stringify(m.ratios), m.notes, m.active],
  );
  return (r.rowCount ?? 0) > 0;
}

/** True when the product exists and is something the factory makes (not a material). */
export async function isMakeableProduct(c: PoolClient, org: string, productId: string): Promise<boolean> {
  const r = await c.query(`select 1 from products where organization_id = $1 and id = $2 and kind <> 'material'`, [org, productId]);
  return (r.rowCount ?? 0) > 0;
}

/** Which of these variants belong to the product. */
export async function variantsOfProduct(c: PoolClient, org: string, productId: string, ids: string[]): Promise<Set<string>> {
  const r = await c.query<{ id: string }>(
    `select id from variants where organization_id = $1 and product_id = $2 and id = any($3::uuid[])`,
    [org, productId, ids],
  );
  return new Set(r.rows.map((x) => x.id));
}

export async function materialUnit(c: PoolClient, org: string, materialId: string): Promise<{ unit: MfgUnit; factor: number; tracksRolls: boolean } | null> {
  const r = await c.query(`select unit, stock_factor, tracks_rolls from mfg_materials where organization_id = $1 and id = $2`, [org, materialId]);
  const row = r.rows[0] as Row | undefined;
  return row ? { unit: row.unit as MfgUnit, factor: num(row.stock_factor) || 1, tracksRolls: row.tracks_rolls === true } : null;
}

// ---- Lays ----------------------------------------------------------------------

const LAY_SELECT = `
  select y.*, o.number as mo_number, k.code as marker_code, m.name as material_name, m.unit, m.stock_factor,
         (select count(*) from mfg_bundles b where b.lay_id = y.id) as bundle_count
    from mfg_cutting_lays y
    join mfg_orders o on o.id = y.mo_id and o.organization_id = y.organization_id
    join mfg_materials m on m.id = y.material_id and m.organization_id = y.organization_id
    left join mfg_markers k on k.id = y.marker_id and k.organization_id = y.organization_id`;

async function toLays(c: PoolClient, org: string, rows: Row[]): Promise<Lay[]> {
  if (rows.length === 0) return [];
  const names = await titles(c, org, [...new Set(rows.flatMap((r) => (r.ratios as MarkerRatio[]).map((x) => x.variantId)))]);
  const allocs = await c.query(
    `select a.*, f.roll_code, f.dye_lot, f.shade, rr.roll_code as remnant_roll_code
       from mfg_cutting_roll_allocations a
       join mfg_fabric_rolls f on f.id = a.roll_id
       left join mfg_fabric_rolls rr on rr.id = a.remnant_roll_id
      where a.organization_id = $1 and a.lay_id = any($2::uuid[])
      order by f.roll_code`,
    [org, rows.map((r) => r.id)],
  );
  return rows.map((r) => {
    const factor = num(r.stock_factor) || 1;
    const rolls: LayRoll[] = allocs.rows
      .filter((a: Row) => a.lay_id === r.id)
      .map((a: Row) => ({
        rollId: a.roll_id as string,
        rollCode: a.roll_code as string,
        dyeLot: text(a.dye_lot),
        shade: text(a.shade),
        plies: num(a.plies),
        used: num(a.used) / factor,
        endBit: num(a.end_bit) / factor,
        remnant: num(a.remnant) / factor,
        remnantRollCode: text(a.remnant_roll_code),
      }));
    const cut = r.status === "cut";
    const usedUnits = allocs.rows.filter((a: Row) => a.lay_id === r.id).reduce((s: number, a: Row) => s + num(a.used), 0);
    const endUnits = allocs.rows.filter((a: Row) => a.lay_id === r.id).reduce((s: number, a: Row) => s + num(a.end_bit), 0);
    return {
      id: r.id as string,
      moId: r.mo_id as string,
      moNumber: r.mo_number as string,
      number: r.number as string,
      markerId: text(r.marker_id),
      markerCode: text(r.marker_code),
      materialId: r.material_id as string,
      materialName: r.material_name as string,
      unit: r.unit as MfgUnit,
      plyLength: num(r.ply_length) / factor,
      ratios: withTitles(r.ratios as MarkerRatio[], names),
      plannedPlies: num(r.planned_plies),
      bundleSize: num(r.bundle_size),
      status: r.status as Lay["status"],
      cutPlies: r.cut_plies == null ? null : num(r.cut_plies),
      pieces: r.pieces == null ? null : num(r.pieces),
      plannedFabric: (num(r.ply_length) * num(r.planned_plies)) / factor,
      usedFabric: cut ? (usedUnits + endUnits) / factor : null,
      endBits: cut ? endUnits / factor : null,
      rolls,
      bundleCount: num(r.bundle_count),
      notes: text(r.notes),
      cutAt: r.cut_at == null ? null : iso(r.cut_at),
      createdAt: iso(r.created_at),
    };
  });
}

export async function listLays(c: PoolClient, org: string, filter: { moId?: string; status?: string }): Promise<Lay[]> {
  const params: unknown[] = [org];
  const where = ["y.organization_id = $1"];
  if (filter.moId) {
    params.push(filter.moId);
    where.push(`y.mo_id = $${params.length}`);
  }
  if (filter.status) {
    params.push(filter.status);
    where.push(`y.status = $${params.length}`);
  }
  const r = await c.query(`${LAY_SELECT} where ${where.join(" and ")} order by y.created_at desc limit 500`, params);
  return toLays(c, org, r.rows);
}

export async function getLay(c: PoolClient, org: string, id: string): Promise<Lay | null> {
  const r = await c.query(`${LAY_SELECT} where y.organization_id = $1 and y.id = $2`, [org, id]);
  return r.rows[0] ? (await toLays(c, org, r.rows))[0]! : null;
}

/** Locks the MO the lay belongs to, then the lay. Every cut on an order is serialised by the MO lock. */
export async function lockLay(
  c: PoolClient,
  org: string,
  id: string,
): Promise<{ moId: string; moStatus: string; number: string; status: string; materialId: string; plyLength: number; ratios: MarkerRatio[]; bundleSize: number } | null> {
  const mo = await c.query<{ mo_id: string }>(`select mo_id from mfg_cutting_lays where organization_id = $1 and id = $2`, [org, id]);
  const moId = mo.rows[0]?.mo_id;
  if (!moId) return null;
  const o = await c.query<{ status: string }>(`select status from mfg_orders where organization_id = $1 and id = $2 for update`, [org, moId]);
  const r = await c.query(`select * from mfg_cutting_lays where organization_id = $1 and id = $2 for update`, [org, id]);
  const row = r.rows[0] as Row | undefined;
  if (!row || !o.rows[0]) return null;
  return {
    moId,
    moStatus: o.rows[0].status,
    number: row.number as string,
    status: row.status as string,
    materialId: row.material_id as string,
    plyLength: num(row.ply_length),
    ratios: row.ratios as MarkerRatio[],
    bundleSize: num(row.bundle_size),
  };
}

export async function nextLayNumberSequence(c: PoolClient, org: string, moId: string): Promise<number> {
  const r = await c.query<{ n: string }>(`select count(*) as n from mfg_cutting_lays where organization_id = $1 and mo_id = $2`, [org, moId]);
  return Number(r.rows[0]?.n ?? 0) + 1;
}

export async function insertLay(
  c: PoolClient,
  org: string,
  l: { moId: string; number: string; markerId: string; materialId: string; plyLength: number; ratios: MarkerRatio[]; plannedPlies: number; bundleSize: number; notes: string | null; by: string | null },
): Promise<string> {
  const r = await c.query<{ id: string }>(
    `insert into mfg_cutting_lays (organization_id, mo_id, number, marker_id, material_id, ply_length, ratios, planned_plies, bundle_size, notes, created_by)
     values ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11) returning id`,
    [org, l.moId, l.number, l.markerId, l.materialId, l.plyLength, JSON.stringify(l.ratios), l.plannedPlies, l.bundleSize, l.notes, l.by],
  );
  return r.rows[0]!.id;
}

export async function markLayCut(
  c: PoolClient,
  org: string,
  id: string,
  v: { cutPlies: number; pieces: number; bundleSize: number; by: string | null },
): Promise<void> {
  await c.query(
    `update mfg_cutting_lays set status = 'cut', cut_plies = $3, pieces = $4, bundle_size = $5, cut_by = $6, cut_at = now(), updated_at = now()
      where organization_id = $1 and id = $2`,
    [org, id, v.cutPlies, v.pieces, v.bundleSize, v.by],
  );
}

export async function cancelLay(c: PoolClient, org: string, id: string): Promise<void> {
  await c.query(`update mfg_cutting_lays set status = 'cancelled', updated_at = now() where organization_id = $1 and id = $2`, [org, id]);
}

// ---- Rolls the order holds -------------------------------------------------------

/**
 * Per roll, in stock units: issued to the order, less returned (remnants
 * included), less cut and end bits on lays already cut.
 */
export async function heldRolls(c: PoolClient, org: string, moId: string, materialId?: string): Promise<(HeldRoll & { heldUnits: number; locationId: string })[]> {
  const params: unknown[] = [org, moId];
  let materialClause = "";
  if (materialId) {
    params.push(materialId);
    materialClause = " and f.material_id = $3";
  }
  const r = await c.query(
    `select f.id, f.roll_code, f.material_id, f.dye_lot, f.shade, f.width_cm, f.location_id, m.stock_factor,
            coalesce(x.net, 0) - coalesce(u.consumed, 0) as held
       from mfg_fabric_rolls f
       join mfg_materials m on m.id = f.material_id and m.organization_id = f.organization_id
       join lateral (
         select sum(case when i.kind = 'issue' then i.quantity else -i.quantity end) as net
           from mfg_material_issues i
          where i.organization_id = f.organization_id and i.mo_id = $2 and i.roll_id = f.id
       ) x on true
       left join lateral (
         select sum(a.used + a.end_bit) as consumed
           from mfg_cutting_roll_allocations a
           join mfg_cutting_lays y on y.id = a.lay_id
          where a.organization_id = f.organization_id and a.roll_id = f.id and y.mo_id = $2 and y.status = 'cut'
       ) u on true
      where f.organization_id = $1 and x.net is not null${materialClause}
      order by f.roll_code`,
    params,
  );
  return r.rows
    .map((x: Row) => {
      const factor = num(x.stock_factor) || 1;
      return {
        rollId: x.id as string,
        rollCode: x.roll_code as string,
        materialId: x.material_id as string,
        dyeLot: text(x.dye_lot),
        shade: text(x.shade),
        widthCm: x.width_cm == null ? null : Number(x.width_cm),
        held: num(x.held) / factor,
        heldUnits: num(x.held),
        locationId: x.location_id as string,
      };
    })
    .filter((x) => x.heldUnits > 0);
}

export async function insertAllocation(
  c: PoolClient,
  org: string,
  a: { layId: string; rollId: string; plies: number; used: number; endBit: number; remnant: number; remnantRollId: string | null },
): Promise<void> {
  await c.query(
    `insert into mfg_cutting_roll_allocations (organization_id, lay_id, roll_id, plies, used, end_bit, remnant, remnant_roll_id)
     values ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [org, a.layId, a.rollId, a.plies, a.used, a.endBit, a.remnant, a.remnantRollId],
  );
}

/** A remnant: a child roll at the parent's location, with the parent's lot and shade. */
export async function insertRemnantRoll(
  c: PoolClient,
  org: string,
  parentId: string,
  units: number,
  by: string | null,
): Promise<{ id: string; code: string }> {
  const count = await c.query<{ n: string }>(
    `select count(*) as n from mfg_fabric_rolls where organization_id = $1 and parent_roll_id = $2`,
    [org, parentId],
  );
  const r = await c.query<{ id: string; roll_code: string }>(
    `insert into mfg_fabric_rolls (organization_id, material_id, roll_code, supplier_ref, lot, dye_lot, shade, width_cm, gsm, grade,
                                   location_id, received_qty, balance, notes, received_by, parent_roll_id)
     select organization_id, material_id, roll_code || '-R' || ($3::int + 1), supplier_ref, lot, dye_lot, shade, width_cm, gsm, grade,
            location_id, $4, $4, 'Remnant from cutting', $5, id
       from mfg_fabric_rolls where organization_id = $1 and id = $2
     returning id, roll_code`,
    [org, parentId, Number(count.rows[0]?.n ?? 0), units, by],
  );
  return { id: r.rows[0]!.id, code: r.rows[0]!.roll_code };
}

// ---- Bundles -------------------------------------------------------------------

const BUNDLE_SELECT = `
  select b.*, o.number as mo_number, y.number as lay_number, v.sku, ${VARIANT_TITLE_SQL} as variant_title,
         ${PRODUCT_NAME_SQL} as product_name, f.roll_code
    from mfg_bundles b
    join mfg_orders o on o.id = b.mo_id and o.organization_id = b.organization_id
    join mfg_cutting_lays y on y.id = b.lay_id
    join variants v on v.id = b.variant_id
    join products p on p.id = v.product_id
    left join mfg_fabric_rolls f on f.id = b.roll_id`;

const toBundle = (r: Row): Bundle => ({
  id: r.id as string,
  code: r.code as string,
  moId: r.mo_id as string,
  moNumber: r.mo_number as string,
  layId: r.lay_id as string,
  layNumber: r.lay_number as string,
  variantId: r.variant_id as string,
  sku: r.sku as string,
  variantTitle: r.variant_title as string,
  productName: r.product_name as string,
  rollCode: text(r.roll_code),
  dyeLot: text(r.dye_lot),
  shade: text(r.shade),
  quantity: num(r.quantity),
  status: r.status as Bundle["status"],
  createdAt: iso(r.created_at),
});

export async function listBundles(c: PoolClient, org: string, filter: { layId?: string; moId?: string }): Promise<Bundle[]> {
  const params: unknown[] = [org];
  const where = ["b.organization_id = $1"];
  if (filter.layId) {
    params.push(filter.layId);
    where.push(`b.lay_id = $${params.length}`);
  }
  if (filter.moId) {
    params.push(filter.moId);
    where.push(`b.mo_id = $${params.length}`);
  }
  const r = await c.query(`${BUNDLE_SELECT} where ${where.join(" and ")} order by b.code limit 5000`, params);
  return r.rows.map(toBundle);
}

export async function insertBundle(
  c: PoolClient,
  org: string,
  b: { code: string; moId: string; layId: string; variantId: string; rollId: string; dyeLot: string | null; shade: string | null; quantity: number },
): Promise<void> {
  await c.query(
    `insert into mfg_bundles (organization_id, code, mo_id, lay_id, variant_id, roll_id, dye_lot, shade, quantity, pieces)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9)`,
    [org, b.code, b.moId, b.layId, b.variantId, b.rollId, b.dyeLot, b.shade, b.quantity],
  );
}

/** Pieces already cut per variant on this order (cut lays). */
export async function cutPiecesByVariant(c: PoolClient, org: string, moId: string): Promise<Map<string, number>> {
  const r = await c.query<{ variant_id: string; pieces: string }>(
    `select variant_id, sum(quantity) as pieces from mfg_bundles where organization_id = $1 and mo_id = $2 and status <> 'cancelled' group by variant_id`,
    [org, moId],
  );
  return new Map(r.rows.map((x) => [x.variant_id, Number(x.pieces)]));
}
