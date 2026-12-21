import type { PoolClient } from "pg";
import type {
  MfgBomDraft,
  MfgMaterialInput,
  MfgOperationInput,
  MfgWorkCenterInput,
} from "@saturn/contracts";
import { materialSku, stockFactor, type MfgDepartment, type MfgExecutionType } from "@saturn/domain";

import type {
  Bom,
  BomLine,
  EngineeringProduct,
  Material,
  OperationTemplate,
  ProductVariant,
  Routing,
  RoutingStep,
  WorkCenter,
} from "./types";

/**
 * SQL for the engineering module. Every function runs inside the caller's
 * `withOrg` transaction, so row-level security applies.
 */

type Row = Record<string, unknown>;

const iso = (v: unknown): string => new Date(v as string).toISOString();
const isoOrNull = (v: unknown): string | null => (v == null ? null : iso(v));
const num = (v: unknown): number => Number(v ?? 0);

/** Product display name (English, else Arabic). */
export const PRODUCT_NAME_SQL = `coalesce(nullif(p.name_en, ''), p.name_ar)`;
/** Variant display title from its attributes (e.g. "Black / M"), else its SKU. */
export const VARIANT_TITLE_SQL = `coalesce((select string_agg(a.value, ' / ' order by a.key) from jsonb_each_text(v.attributes) a), v.sku)`;

// ---- Work centers ----------------------------------------------------------

const toWorkCenter = (r: Row): WorkCenter => ({
  id: r.id as string,
  code: r.code as string,
  name: r.name as string,
  department: r.department as MfgDepartment,
  capacityMinutesPerDay: num(r.capacity_minutes_per_day),
  hourlyRateMinor: num(r.hourly_rate_minor),
  active: r.active as boolean,
  createdAt: iso(r.created_at),
});

export async function listWorkCenters(c: PoolClient, org: string): Promise<WorkCenter[]> {
  const r = await c.query(`select * from mfg_work_centers where organization_id = $1 order by department, code limit 1000`, [org]);
  return r.rows.map(toWorkCenter);
}

export async function insertWorkCenter(c: PoolClient, org: string, i: MfgWorkCenterInput): Promise<WorkCenter> {
  const r = await c.query(
    `insert into mfg_work_centers (organization_id, code, name, department, capacity_minutes_per_day, hourly_rate_minor, active)
     values ($1,$2,$3,$4,$5,$6,$7) returning *`,
    [org, i.code, i.name, i.department, i.capacityMinutesPerDay, i.hourlyRateMinor, i.active],
  );
  return toWorkCenter(r.rows[0]);
}

export async function updateWorkCenter(c: PoolClient, org: string, id: string, i: MfgWorkCenterInput): Promise<WorkCenter | null> {
  const r = await c.query(
    `update mfg_work_centers set code = $3, name = $4, department = $5, capacity_minutes_per_day = $6,
            hourly_rate_minor = $7, active = $8, updated_at = now()
      where organization_id = $1 and id = $2 returning *`,
    [org, id, i.code, i.name, i.department, i.capacityMinutesPerDay, i.hourlyRateMinor, i.active],
  );
  return r.rows[0] ? toWorkCenter(r.rows[0]) : null;
}

// ---- Operation templates ---------------------------------------------------

const toOperation = (r: Row): OperationTemplate => ({
  id: r.id as string,
  code: r.code as string,
  name: r.name as string,
  department: r.department as MfgDepartment,
  defaultWorkCenterId: (r.default_work_center_id as string | null) ?? null,
  standardMinutes: num(r.standard_minutes),
  executionType: r.execution_type as MfgExecutionType,
  qcRequired: r.qc_required as boolean,
  instructions: (r.instructions as string | null) ?? null,
  active: r.active as boolean,
  createdAt: iso(r.created_at),
});

export async function listOperations(c: PoolClient, org: string): Promise<OperationTemplate[]> {
  const r = await c.query(`select * from mfg_operations where organization_id = $1 order by department, code limit 2000`, [org]);
  return r.rows.map(toOperation);
}

export async function getOperations(c: PoolClient, org: string, ids: string[]): Promise<OperationTemplate[]> {
  if (ids.length === 0) return [];
  const r = await c.query(`select * from mfg_operations where organization_id = $1 and id = any($2::uuid[])`, [org, ids]);
  return r.rows.map(toOperation);
}

export async function insertOperation(c: PoolClient, org: string, i: MfgOperationInput): Promise<OperationTemplate> {
  const r = await c.query(
    `insert into mfg_operations (organization_id, code, name, department, default_work_center_id, standard_minutes,
                                 execution_type, qc_required, instructions, active)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning *`,
    [org, i.code, i.name, i.department, i.defaultWorkCenterId, i.standardMinutes, i.executionType, i.qcRequired, i.instructions, i.active],
  );
  return toOperation(r.rows[0]);
}

export async function updateOperation(c: PoolClient, org: string, id: string, i: MfgOperationInput): Promise<OperationTemplate | null> {
  const r = await c.query(
    `update mfg_operations set code = $3, name = $4, department = $5, default_work_center_id = $6, standard_minutes = $7,
            execution_type = $8, qc_required = $9, instructions = $10, active = $11, updated_at = now()
      where organization_id = $1 and id = $2 returning *`,
    [org, id, i.code, i.name, i.department, i.defaultWorkCenterId, i.standardMinutes, i.executionType, i.qcRequired, i.instructions, i.active],
  );
  return r.rows[0] ? toOperation(r.rows[0]) : null;
}

// ---- Materials -------------------------------------------------------------

const toMaterial = (r: Row): Material => ({
  id: r.id as string,
  code: r.code as string,
  name: r.name as string,
  category: r.category as Material["category"],
  unit: r.unit as Material["unit"],
  standardCostMinor: num(r.standard_cost_minor),
  notes: (r.notes as string | null) ?? null,
  active: r.active as boolean,
  createdAt: iso(r.created_at),
  sku: (r.sku as string | null) ?? null,
  variantId: (r.variant_id as string | null) ?? null,
  tracksRolls: r.tracks_rolls === true,
  stockFactor: num(r.stock_factor) || 1,
  // Stock units in the material's unit; 0 when the reader can't see stock.
  onHand: (num(r.on_hand_units) || 0) / (num(r.stock_factor) || 1),
  available: (num(r.available_units) || 0) / (num(r.stock_factor) || 1),
});

const MATERIAL_SELECT = `
  select m.*, v.sku,
         coalesce(st.on_hand, 0) as on_hand_units,
         coalesce(st.on_hand, 0) - coalesce(st.held, 0) as available_units
    from mfg_materials m
    left join variants v on v.id = m.variant_id and v.organization_id = m.organization_id
    left join lateral (
      select sum(b.quantity) filter (where b.bucket = 'on_hand') as on_hand,
             sum(b.quantity) filter (where b.bucket in ('reserved','quarantined','damaged')) as held
        from stock_balances b
       where b.organization_id = m.organization_id and b.variant_id = m.variant_id
    ) st on true`;

export async function listMaterials(c: PoolClient, org: string): Promise<Material[]> {
  const r = await c.query(`${MATERIAL_SELECT} where m.organization_id = $1 order by m.category, m.code limit 5000`, [org]);
  return r.rows.map(toMaterial);
}

export async function getMaterial(c: PoolClient, org: string, id: string): Promise<Material | null> {
  const r = await c.query(`${MATERIAL_SELECT} where m.organization_id = $1 and m.id = $2`, [org, id]);
  return r.rows[0] ? toMaterial(r.rows[0]) : null;
}

/**
 * A material is also an inventory item: a product of kind 'material' with
 * one variant, SKU MAT-<CODE>. The database keeps such items away from
 * Shopify (migration 20261215000100). Written here, in the material's own
 * transaction, so a material never exists without its item.
 */
async function insertMaterialItem(c: PoolClient, org: string, i: MfgMaterialInput): Promise<{ productId: string; variantId: string }> {
  const product = await c.query<{ id: string }>(
    `insert into products (organization_id, kind, name_ar, name_en, status, category, tags)
     values ($1, 'material', $2, $2, 'active', 'Factory materials', '["factory-material"]'::jsonb) returning id`,
    [org, i.name],
  );
  const productId = product.rows[0]!.id;
  const variant = await c.query<{ id: string }>(
    // No price; a cost or price set later is in the business currency.
    `insert into variants (organization_id, product_id, sku, attributes, currency)
     values ($1, $2, $3, '{}'::jsonb, (select default_currency from organizations where id = $1)) returning id`,
    [org, productId, materialSku(i.code)],
  );
  return { productId, variantId: variant.rows[0]!.id };
}

export async function insertMaterial(c: PoolClient, org: string, i: MfgMaterialInput): Promise<Material> {
  const item = await insertMaterialItem(c, org, i);
  const r = await c.query<{ id: string }>(
    `insert into mfg_materials (organization_id, code, name, category, unit, standard_cost_minor, notes, active,
                                product_id, variant_id, stock_factor, tracks_rolls)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) returning id`,
    [org, i.code, i.name, i.category, i.unit, i.standardCostMinor, i.notes, i.active,
     item.productId, item.variantId, stockFactor(i.unit), i.tracksRolls ?? i.category === "fabric"],
  );
  return (await getMaterial(c, org, r.rows[0]!.id))!;
}

/** Whether any stock was ever recorded for the material (its unit is then fixed). */
async function hasStockHistory(c: PoolClient, org: string, variantId: string | null): Promise<boolean> {
  if (!variantId) return false;
  const r = await c.query(`select 1 from stock_movements where organization_id = $1 and variant_id = $2 limit 1`, [org, variantId]);
  if (r.rows.length > 0) return true;
  const rolls = await c.query(
    `select 1 from mfg_fabric_rolls f join mfg_materials m on m.id = f.material_id
      where f.organization_id = $1 and m.variant_id = $2 limit 1`,
    [org, variantId],
  );
  return rolls.rows.length > 0;
}

export async function updateMaterial(
  c: PoolClient,
  org: string,
  id: string,
  i: MfgMaterialInput,
): Promise<Material | null | "unit-locked"> {
  const current = await c.query<{ unit: string; variant_id: string | null; product_id: string | null; tracks_rolls: boolean }>(
    `select unit, variant_id, product_id, tracks_rolls from mfg_materials where organization_id = $1 and id = $2 for update`,
    [org, id],
  );
  const row = current.rows[0];
  if (!row) return null;
  if (row.unit !== i.unit && (await hasStockHistory(c, org, row.variant_id))) return "unit-locked";
  let { variant_id: variantId, product_id: productId } = row;
  if (!variantId || !productId) {
    const item = await insertMaterialItem(c, org, i);
    variantId = item.variantId;
    productId = item.productId;
  } else {
    await c.query(`update products set name_ar = $3, name_en = $3, updated_at = now() where organization_id = $1 and id = $2`, [org, productId, i.name]);
    await c.query(`update variants set sku = $3, updated_at = now() where organization_id = $1 and id = $2`, [org, variantId, materialSku(i.code)]);
  }
  await c.query(
    `update mfg_materials set code = $3, name = $4, category = $5, unit = $6, standard_cost_minor = $7, notes = $8,
            active = $9, product_id = $10, variant_id = $11, stock_factor = $12, tracks_rolls = $13, updated_at = now()
      where organization_id = $1 and id = $2`,
    [org, id, i.code, i.name, i.category, i.unit, i.standardCostMinor, i.notes, i.active, productId, variantId,
     stockFactor(i.unit), i.tracksRolls ?? row.tracks_rolls],
  );
  return getMaterial(c, org, id);
}

// ---- Products (read from the catalog) -------------------------------------

export async function listEngineeringProducts(
  c: PoolClient,
  org: string,
  search: string | null,
  onlyConfigured: boolean,
): Promise<EngineeringProduct[]> {
  const params: unknown[] = [org];
  // Factory materials are inventory items, not products the factory makes.
  const where = [`p.organization_id = $1`, `p.kind <> 'material'`];
  if (search) {
    params.push(`%${search}%`);
    where.push(`(p.name_en ilike $2 or p.name_ar ilike $2 or exists (select 1 from variants v2
                  where v2.organization_id = p.organization_id and v2.product_id = p.id and v2.sku ilike $2))`);
  }
  if (onlyConfigured) {
    where.push(`(exists (select 1 from mfg_boms b where b.organization_id = p.organization_id and b.product_id = p.id)
                 or exists (select 1 from mfg_routings r where r.organization_id = p.organization_id and r.product_id = p.id))`);
  }
  const r = await c.query(
    `select p.id, ${PRODUCT_NAME_SQL} as name, p.status,
            (select count(*) from variants v where v.organization_id = p.organization_id and v.product_id = p.id) as variant_count,
            (select b.version from mfg_boms b where b.organization_id = p.organization_id and b.product_id = p.id and b.status = 'active') as bom_version,
            (select r.version from mfg_routings r where r.organization_id = p.organization_id and r.product_id = p.id and r.status = 'active') as routing_version
       from products p
      where ${where.join(" and ")}
      order by (p.status = 'active') desc, name
      limit 200`,
    params,
  );
  return r.rows.map((row: Row) => ({
    id: row.id as string,
    name: row.name as string,
    status: row.status as string,
    variantCount: num(row.variant_count),
    activeBomVersion: row.bom_version == null ? null : num(row.bom_version),
    activeRoutingVersion: row.routing_version == null ? null : num(row.routing_version),
  }));
}

export async function getProduct(c: PoolClient, org: string, id: string): Promise<{ id: string; name: string; status: string } | null> {
  const r = await c.query(`select p.id, ${PRODUCT_NAME_SQL} as name, p.status from products p where p.organization_id = $1 and p.id = $2`, [org, id]);
  return (r.rows[0] as { id: string; name: string; status: string } | undefined) ?? null;
}

export async function listProductVariants(c: PoolClient, org: string, productId: string): Promise<ProductVariant[]> {
  const r = await c.query(
    `select v.id, v.sku, ${VARIANT_TITLE_SQL} as title from variants v
      where v.organization_id = $1 and v.product_id = $2 order by v.sku`,
    [org, productId],
  );
  return r.rows as ProductVariant[];
}

// ---- BOM versions ----------------------------------------------------------

const toBomLine = (r: Row): BomLine => ({
  id: r.id as string,
  materialId: r.material_id as string,
  materialCode: r.material_code as string,
  materialName: r.material_name as string,
  unit: r.unit as BomLine["unit"],
  standardCostMinor: num(r.standard_cost_minor),
  quantityPerPiece: String(r.quantity_per_piece),
  wastePercent: String(r.waste_percent),
  variantId: (r.variant_id as string | null) ?? null,
  notes: (r.notes as string | null) ?? null,
});

export async function listBoms(c: PoolClient, org: string, productId: string, bomId?: string): Promise<Bom[]> {
  const params: unknown[] = [org, productId];
  let filter = "";
  if (bomId) {
    params.push(bomId);
    filter = ` and b.id = $3`;
  }
  const heads = await c.query(
    `select b.* from mfg_boms b where b.organization_id = $1 and b.product_id = $2${filter} order by b.version desc`,
    params,
  );
  if (heads.rows.length === 0) return [];
  const lines = await c.query(
    `select l.*, m.code as material_code, m.name as material_name, m.unit, m.standard_cost_minor
       from mfg_bom_lines l join mfg_materials m on m.id = l.material_id and m.organization_id = l.organization_id
      where l.organization_id = $1 and l.bom_id = any($2::uuid[])
      order by l.position, l.id`,
    [org, heads.rows.map((h: Row) => h.id)],
  );
  return heads.rows.map((h: Row) => ({
    id: h.id as string,
    productId: h.product_id as string,
    version: num(h.version),
    status: h.status as Bom["status"],
    notes: (h.notes as string | null) ?? null,
    approvedBy: (h.approved_by as string | null) ?? null,
    approvedAt: isoOrNull(h.approved_at),
    createdAt: iso(h.created_at),
    lines: lines.rows.filter((l: Row) => l.bom_id === h.id).map(toBomLine),
  }));
}

/** The BOM's product and status, locked for the rest of the transaction. */
export async function lockBom(c: PoolClient, org: string, id: string): Promise<{ productId: string; status: string } | null> {
  const r = await c.query(`select product_id, status from mfg_boms where organization_id = $1 and id = $2 for update`, [org, id]);
  return r.rows[0] ? { productId: r.rows[0].product_id as string, status: r.rows[0].status as string } : null;
}

/**
 * Serializes version changes of one product's BOMs or routings (numbering,
 * activation) until the transaction ends. An advisory lock, because locking
 * the product row would need the catalog's update permission.
 */
export async function lockProductVersions(c: PoolClient, table: "mfg_boms" | "mfg_routings", productId: string): Promise<void> {
  await c.query(`select pg_advisory_xact_lock(hashtext($1 || ':' || $2))`, [table, productId]);
}

/** Next version number for a product's BOMs or routings. */
/**
 * The next version number, under the product's lock, and whether a draft is
 * already open (a product keeps at most one draft BOM and one draft routing).
 */
export async function nextVersion(
  c: PoolClient,
  table: "mfg_boms" | "mfg_routings",
  org: string,
  productId: string,
): Promise<{ version: number; draftExists: boolean }> {
  await lockProductVersions(c, table, productId);
  const r = await c.query(
    `select coalesce(max(version), 0) + 1 as v, bool_or(status = 'draft') as draft
       from ${table} where organization_id = $1 and product_id = $2`,
    [org, productId],
  );
  return { version: num(r.rows[0].v), draftExists: r.rows[0].draft === true };
}

export async function insertBom(c: PoolClient, org: string, productId: string, version: number, notes: string | null, by: string): Promise<string> {
  const r = await c.query(
    `insert into mfg_boms (organization_id, product_id, version, notes, created_by) values ($1,$2,$3,$4,$5) returning id`,
    [org, productId, version, notes, by],
  );
  return r.rows[0].id as string;
}

export async function replaceBomLines(c: PoolClient, org: string, bomId: string, draft: MfgBomDraft): Promise<void> {
  await c.query(`update mfg_boms set notes = $3, updated_at = now() where organization_id = $1 and id = $2`, [org, bomId, draft.notes]);
  await c.query(`delete from mfg_bom_lines where organization_id = $1 and bom_id = $2`, [org, bomId]);
  for (const [position, l] of draft.lines.entries()) {
    await c.query(
      `insert into mfg_bom_lines (organization_id, bom_id, material_id, quantity_per_piece, waste_percent, variant_id, notes, position)
       values ($1,$2,$3,$4::numeric,$5::numeric,$6,$7,$8)`,
      [org, bomId, l.materialId, l.quantityPerPiece, l.wastePercent, l.variantId, l.notes, position],
    );
  }
}

export async function setVersionStatus(
  c: PoolClient,
  table: "mfg_boms" | "mfg_routings",
  org: string,
  id: string,
  status: "active" | "archived",
  by: string | null,
): Promise<void> {
  await c.query(
    `update ${table} set status = $3,
            approved_by = case when $3 = 'active' then $4::uuid else approved_by end,
            approved_at = case when $3 = 'active' then now() else approved_at end,
            updated_at = now()
      where organization_id = $1 and id = $2`,
    [org, id, status, by],
  );
}

/** Archives the product's active version (before another one is activated). */
export async function archiveActive(c: PoolClient, table: "mfg_boms" | "mfg_routings", org: string, productId: string): Promise<void> {
  await c.query(
    `update ${table} set status = 'archived', updated_at = now()
      where organization_id = $1 and product_id = $2 and status = 'active'`,
    [org, productId],
  );
}

// ---- Routing versions ------------------------------------------------------

export async function listRoutings(c: PoolClient, org: string, productId: string, routingId?: string): Promise<Routing[]> {
  const params: unknown[] = [org, productId];
  let filter = "";
  if (routingId) {
    params.push(routingId);
    filter = ` and r.id = $3`;
  }
  const heads = await c.query(
    `select r.* from mfg_routings r where r.organization_id = $1 and r.product_id = $2${filter} order by r.version desc`,
    params,
  );
  if (heads.rows.length === 0) return [];
  const ids = heads.rows.map((h: Row) => h.id);
  const steps = await c.query(
    `select s.*, o.code as operation_code, w.code as work_center_code
       from mfg_routing_steps s
       join mfg_operations o on o.id = s.operation_id and o.organization_id = s.organization_id
       left join mfg_work_centers w on w.id = s.work_center_id and w.organization_id = s.organization_id
      where s.organization_id = $1 and s.routing_id = any($2::uuid[])
      order by s.position, s.step_key`,
    [org, ids],
  );
  const links = await c.query(
    `select routing_id, from_key, to_key from mfg_routing_links
      where organization_id = $1 and routing_id = any($2::uuid[]) order by from_key, to_key`,
    [org, ids],
  );
  return heads.rows.map((h: Row) => ({
    id: h.id as string,
    productId: h.product_id as string,
    version: num(h.version),
    status: h.status as Routing["status"],
    notes: (h.notes as string | null) ?? null,
    approvedBy: (h.approved_by as string | null) ?? null,
    approvedAt: isoOrNull(h.approved_at),
    createdAt: iso(h.created_at),
    steps: steps.rows
      .filter((s: Row) => s.routing_id === h.id)
      .map(
        (s: Row): RoutingStep => ({
          key: s.step_key as string,
          name: s.name as string,
          operationId: s.operation_id as string,
          operationCode: s.operation_code as string,
          workCenterId: (s.work_center_id as string | null) ?? null,
          workCenterCode: (s.work_center_code as string | null) ?? null,
          department: s.department as MfgDepartment,
          executionType: s.execution_type as MfgExecutionType,
          standardMinutes: num(s.standard_minutes),
          qcGate: s.qc_gate as boolean,
          optional: s.optional as boolean,
        }),
      ),
    links: links.rows
      .filter((l: Row) => l.routing_id === h.id)
      .map((l: Row) => ({ from: l.from_key as string, to: l.to_key as string })),
  }));
}

export async function lockRouting(c: PoolClient, org: string, id: string): Promise<{ productId: string; status: string } | null> {
  const r = await c.query(`select product_id, status from mfg_routings where organization_id = $1 and id = $2 for update`, [org, id]);
  return r.rows[0] ? { productId: r.rows[0].product_id as string, status: r.rows[0].status as string } : null;
}

export async function insertRouting(c: PoolClient, org: string, productId: string, version: number, notes: string | null, by: string): Promise<string> {
  const r = await c.query(
    `insert into mfg_routings (organization_id, product_id, version, notes, created_by) values ($1,$2,$3,$4,$5) returning id`,
    [org, productId, version, notes, by],
  );
  return r.rows[0].id as string;
}

export interface StepRow {
  key: string;
  name: string;
  operationId: string;
  workCenterId: string | null;
  department: MfgDepartment;
  executionType: MfgExecutionType;
  standardMinutes: number;
  qcGate: boolean;
  optional: boolean;
}

export async function replaceRoutingContent(
  c: PoolClient,
  org: string,
  routingId: string,
  notes: string | null,
  steps: StepRow[],
  links: { from: string; to: string }[],
): Promise<void> {
  await c.query(`update mfg_routings set notes = $3, updated_at = now() where organization_id = $1 and id = $2`, [org, routingId, notes]);
  // Links go with their steps (on delete cascade).
  await c.query(`delete from mfg_routing_steps where organization_id = $1 and routing_id = $2`, [org, routingId]);
  for (const [position, s] of steps.entries()) {
    await c.query(
      `insert into mfg_routing_steps (organization_id, routing_id, step_key, name, operation_id, work_center_id, department,
                                      execution_type, standard_minutes, qc_gate, optional, position)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [org, routingId, s.key, s.name, s.operationId, s.workCenterId, s.department, s.executionType, s.standardMinutes, s.qcGate, s.optional, position],
    );
  }
  for (const l of links) {
    await c.query(
      `insert into mfg_routing_links (organization_id, routing_id, from_key, to_key) values ($1,$2,$3,$4)`,
      [org, routingId, l.from, l.to],
    );
  }
}
