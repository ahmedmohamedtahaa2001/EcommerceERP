import type { Pool, PoolClient } from "pg";

import { withOrg } from "../../../infrastructure/supabase/with-org";
import type { MovementActor } from "../stock/types";
import type { StockService } from "../stock/service";

/**
 * Stock counts: choose items, count them without seeing the system's number,
 * and let another person approve the difference.
 *
 * The difference is counted − on hand at the moment of counting, and approval
 * adds that difference to the stock of now. So a sale between the two is not
 * undone. Approval is one locked step: two people can't adjust twice.
 */
export type CountClass = "A" | "B" | "C";
export type CountStatus = "open" | "counted" | "approved" | "adjusted" | "rejected";
/** Days between counts: the items that hold most of the purchase value come round sooner. */
export const COUNT_INTERVAL_DAYS: Record<CountClass, number> = { A: 7, B: 30, C: 90 };
const MAX_COUNT = 1_000_000;

export class CountError extends Error {
  constructor(message: string, readonly statusCode: 403 | 404 | 409 | 422, readonly code: string) {
    super(message);
    this.name = "CountError";
  }
}

export interface StockCount {
  id: string;
  locationId: string;
  locationName: string;
  variantId: string;
  sku: string;
  nameAr: string;
  nameEn: string;
  classification: CountClass;
  status: CountStatus;
  countedQty: number | null;
  /** What the system held when it was counted; null while open, so the count is blind. */
  stockQty: number | null;
  variance: number | null;
  /** How the stock moved between the count and now; null unless waiting for approval. */
  movedSince: number | null;
  countedBy: string | null;
  countedById: string | null;
  countedAt: Date | null;
  approvedBy: string | null;
  approvedAt: Date | null;
  rejectReason: string | null;
  createdAt: Date;
}

/** Classes by purchase value: the items making up the first 80% are A, up to 95% B, the rest C. */
export function classify(items: ReadonlyArray<{ variantId: string; valueMinor: number }>): Map<string, CountClass> {
  const total = items.reduce((s, i) => s + i.valueMinor, 0);
  let before = 0;
  const out = new Map<string, CountClass>();
  for (const item of [...items].sort((a, b) => b.valueMinor - a.valueMinor)) {
    // By the share reached before the item, so the single most valuable one is always A.
    const share = total === 0 ? 1 : before / total;
    out.set(item.variantId, item.valueMinor <= 0 ? "C" : share < 0.8 ? "A" : share < 0.95 ? "B" : "C");
    before += item.valueMinor;
  }
  return out;
}

const ON_HAND = `coalesce((select b.quantity from stock_balances b
  where b.organization_id = c.organization_id and b.variant_id = c.variant_id
    and b.location_id = c.location_id and b.bucket = 'on_hand'), 0)`;

const SELECT = `
  select c.*, l.name as location_name, v.sku, p.name_ar, p.name_en, ${ON_HAND} as now_qty,
         app_member_name(c.organization_id, c.counted_by) as counted_name,
         app_member_name(c.organization_id, c.approved_by) as approved_name
    from cycle_counts c
    join locations l on l.id = c.location_id
    join variants v on v.id = c.variant_id
    join products p on p.id = v.product_id`;

function toCount(r: Record<string, unknown>): StockCount {
  const status = r.status as CountStatus;
  const open = status === "open";
  const countedQty = r.counted_qty === null ? null : Number(r.counted_qty);
  // Counts saved before stock_qty existed were compared with the stock when the task was made.
  const stockQty = open || countedQty === null ? null : Number(r.stock_qty ?? r.expected_qty);
  return {
    id: String(r.id),
    locationId: String(r.location_id),
    locationName: String(r.location_name),
    variantId: String(r.variant_id),
    sku: String(r.sku),
    nameAr: String(r.name_ar ?? ""),
    nameEn: String(r.name_en ?? ""),
    classification: r.classification as CountClass,
    status,
    countedQty,
    stockQty,
    variance: countedQty === null || stockQty === null ? null : countedQty - stockQty,
    movedSince: status === "counted" && stockQty !== null ? Number(r.now_qty) - stockQty : null,
    countedBy: (r.counted_name as string | null) ?? null,
    countedById: (r.counted_by as string | null) ?? null,
    countedAt: (r.counted_at as Date | null) ?? null,
    approvedBy: (r.approved_name as string | null) ?? null,
    approvedAt: (r.approved_at as Date | null) ?? null,
    rejectReason: (r.reject_reason as string | null) ?? null,
    createdAt: r.created_at as Date,
  };
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const userOf = (actor: MovementActor | null) => (actor?.type === "user" ? actor.id : null);

export class StockCountService {
  constructor(private readonly deps: { pool: Pool; stock: StockService }) {}

  async list(tenantId: string, filter: { status?: string; locationId?: string } = {}): Promise<{ counts: StockCount[]; canApprove: boolean }> {
    if (filter.locationId && !UUID.test(filter.locationId)) throw noLocation();
    return withOrg(this.deps.pool, tenantId, async (c) => {
      const { rows } = await c.query(
        `${SELECT} where c.organization_id = $1 and ($2::text is null or c.status = $2) and ($3::uuid is null or c.location_id = $3)
          order by case c.status when 'counted' then 0 when 'open' then 1 else 2 end, c.classification, coalesce(c.approved_at, c.rejected_at) desc nulls last, v.sku
          limit 500`, [tenantId, filter.status ?? null, filter.locationId ?? null]);
      return { counts: rows.map(toCount), canApprove: await mayApprove(c, tenantId) };
    });
  }

  /**
   * Opens the counts that are due at a location: items it holds, never counted
   * there or counted longer ago than their class allows. The most valuable
   * first, a limited number at a time.
   */
  async generate(tenantId: string, locationId: string, limit = 50): Promise<{ created: number; stillDue: number }> {
    const most = Math.min(Math.max(Math.trunc(limit) || 50, 1), 500);
    return withOrg(this.deps.pool, tenantId, async (c) => {
      await this.location(c, tenantId, locationId);
      const { rows } = await c.query<{ variant_id: string; value: string; last: Date | null; busy: boolean }>(
        `select v.id as variant_id,
                coalesce((select sum(pl.quantity::bigint * pl.unit_cost_minor) from po_lines pl
                           where pl.organization_id = v.organization_id and pl.variant_id = v.id), 0)::text as value,
                (select max(k.counted_at) from cycle_counts k
                  where k.organization_id = v.organization_id and k.variant_id = v.id and k.location_id = $2
                    and k.status in ('approved', 'adjusted')) as last,
                exists (select 1 from cycle_counts k
                         where k.organization_id = v.organization_id and k.variant_id = v.id and k.location_id = $2
                           and k.status in ('open', 'counted')) as busy
           from variants v join products p on p.id = v.product_id
          where v.organization_id = $1 and p.kind <> 'material'
            and exists (select 1 from stock_balances b where b.organization_id = v.organization_id and b.variant_id = v.id
                           and b.location_id = $2 and b.bucket = 'on_hand' and b.quantity <> 0)
          order by v.sku`, [tenantId, locationId]);
      const classes = classify(rows.map((r) => ({ variantId: r.variant_id, valueMinor: Number(r.value) })));
      const now = Date.now();
      const due = rows
        .filter((r) => !r.busy && (r.last === null || now - r.last.getTime() >= COUNT_INTERVAL_DAYS[classes.get(r.variant_id)!] * 86_400_000))
        .sort((a, b) => classes.get(a.variant_id)!.localeCompare(classes.get(b.variant_id)!));
      const chosen = due.slice(0, most);
      const made = await c.query(
        `insert into cycle_counts (organization_id, location_id, variant_id, classification, status)
         select $1, $2, x.id, x.class, 'open' from unnest($3::uuid[], $4::text[]) as x(id, class)
         on conflict do nothing`,
        [tenantId, locationId, chosen.map((r) => r.variant_id), chosen.map((r) => classes.get(r.variant_id)!)]);
      return { created: made.rowCount ?? 0, stillDue: due.length - chosen.length };
    });
  }

  /** Opens a count for one item somebody has a reason to check. */
  async add(tenantId: string, locationId: string, sku: string): Promise<StockCount> {
    return withOrg(this.deps.pool, tenantId, async (c) => {
      await this.location(c, tenantId, locationId);
      const variant = await c.query<{ id: string }>(
        `select v.id from variants v join products p on p.id = v.product_id
          where v.organization_id = $1 and lower(v.sku) = lower($2) and p.kind <> 'material'`, [tenantId, sku.trim()]);
      if (!variant.rows[0]) throw new CountError("No item with this SKU.", 404, "count-sku-unknown");
      const made = await c.query<{ id: string }>(
        `insert into cycle_counts (organization_id, location_id, variant_id, classification, status)
         select $1, $2, $3, 'C', 'open'
          where not exists (select 1 from cycle_counts k where k.organization_id = $1 and k.location_id = $2
                               and k.variant_id = $3 and k.status = 'counted')
         on conflict do nothing returning id`, [tenantId, locationId, variant.rows[0].id]);
      if (!made.rows[0]) throw new CountError("This item is already being counted here.", 409, "count-already-open");
      return this.one(c, tenantId, made.rows[0].id);
    });
  }

  async submit(tenantId: string, id: string, countedQty: number, actor: MovementActor | null): Promise<StockCount> {
    if (!Number.isInteger(countedQty) || countedQty < 0 || countedQty > MAX_COUNT) {
      throw new CountError("Enter the number of pieces, 0 or more.", 422, "count-quantity");
    }
    return withOrg(this.deps.pool, tenantId, async (c) => {
      const row = await this.lock(c, tenantId, id);
      if (row.status !== "open") throw new CountError("This item is already counted.", 409, "count-not-open");
      const stock = await this.onHand(c, tenantId, row);
      await c.query(
        `update cycle_counts set counted_qty = $3, counted_at = now(), counted_by = $4, stock_qty = $5, expected_qty = $5, status = 'counted'
          where organization_id = $1 and id = $2`, [tenantId, id, countedQty, userOf(actor), stock]);
      return this.one(c, tenantId, id);
    });
  }

  /** Another person accepts the count; the difference goes to the stock ledger once. */
  async approve(tenantId: string, id: string, actor: MovementActor | null): Promise<{ count: StockCount; variance: number; replayed: boolean }> {
    return withOrg(this.deps.pool, tenantId, async (c) => {
      const user = await this.approver(c, tenantId, actor);
      const row = await this.lock(c, tenantId, id);
      if (row.status === "approved" || row.status === "adjusted") {
        const count = await this.one(c, tenantId, id);
        return { count, variance: count.variance ?? 0, replayed: true };
      }
      if (row.status !== "counted") throw new CountError("Only a counted item can be approved.", 409, "count-not-counted");
      if (row.counted_by === user) throw new CountError("Somebody else must approve what you counted.", 403, "count-own");
      const variance = Number(row.counted_qty) - Number(row.stock_qty ?? row.expected_qty);
      let movementId: string | null = null;
      if (variance !== 0) {
        if ((await this.onHand(c, tenantId, row)) + variance < 0) {
          throw new CountError("Too much left since the count. Count it again.", 409, "count-outdated");
        }
        const { movement } = await this.deps.stock.recordInTransaction(c, {
          variantId: String(row.variant_id), locationId: String(row.location_id), bucket: "on_hand",
          delta: variance, reason: "COUNT_VARIANCE", reference: id,
        }, tenantId, actor);
        movementId = movement.id;
      }
      await c.query(
        `update cycle_counts set status = $3, approved_by = $4, approved_at = now(), adjustment_id = $5 where organization_id = $1 and id = $2`,
        [tenantId, id, variance === 0 ? "approved" : "adjusted", user, movementId]);
      return { count: await this.one(c, tenantId, id), variance, replayed: false };
    });
  }

  /** The count looks wrong: it is kept with the reason, and the item is opened again. */
  async recount(tenantId: string, id: string, reason: string, actor: MovementActor | null): Promise<{ rejected: StockCount; again: StockCount }> {
    const why = reason.trim();
    if (why.length < 3 || why.length > 500) throw new CountError("Write the reason (at least 3 characters).", 422, "count-reason");
    return withOrg(this.deps.pool, tenantId, async (c) => {
      const user = await this.approver(c, tenantId, actor);
      const row = await this.lock(c, tenantId, id);
      if (row.status !== "counted") throw new CountError("Only a counted item can be counted again.", 409, "count-not-counted");
      await c.query(
        "update cycle_counts set status = 'rejected', rejected_by = $3, rejected_at = now(), reject_reason = $4 where organization_id = $1 and id = $2",
        [tenantId, id, user, why]);
      const again = await c.query<{ id: string }>(
        `insert into cycle_counts (organization_id, location_id, variant_id, classification, status)
         values ($1, $2, $3, $4, 'open') on conflict (organization_id, location_id, variant_id) where status = 'open'
         do update set classification = excluded.classification returning id`,
        [tenantId, row.location_id, row.variant_id, row.classification]);
      return { rejected: await this.one(c, tenantId, id), again: await this.one(c, tenantId, again.rows[0]!.id) };
    });
  }

  private async approver(c: PoolClient, tenantId: string, actor: MovementActor | null): Promise<string> {
    const user = userOf(actor);
    if (user === null || !(await mayApprove(c, tenantId))) {
      throw new CountError("You may not approve counts.", 403, "count-approve-right");
    }
    return user;
  }

  private async lock(c: PoolClient, tenantId: string, id: string): Promise<Record<string, unknown>> {
    const row = UUID.test(id)
      ? (await c.query<Record<string, unknown>>("select * from cycle_counts where organization_id = $1 and id = $2 for update", [tenantId, id])).rows[0]
      : undefined;
    if (!row) throw new CountError("Count not found.", 404, "count-not-found");
    return row;
  }

  /** On hand now, locked so no movement slips in before this step is saved. */
  private async onHand(c: PoolClient, tenantId: string, row: Record<string, unknown>): Promise<number> {
    const r = await c.query<{ quantity: number }>(
      `select quantity from stock_balances where organization_id = $1 and variant_id = $2 and location_id = $3 and bucket = 'on_hand' for update`,
      [tenantId, row.variant_id, row.location_id]);
    return r.rows[0]?.quantity ?? 0;
  }

  private async one(c: PoolClient, tenantId: string, id: string): Promise<StockCount> {
    return toCount((await c.query(`${SELECT} where c.organization_id = $1 and c.id = $2`, [tenantId, id])).rows[0] as Record<string, unknown>);
  }

  private async location(c: PoolClient, tenantId: string, id: string): Promise<void> {
    const found = UUID.test(id) && (await c.query("select 1 from locations where organization_id = $1 and id = $2", [tenantId, id])).rows.length > 0;
    if (!found) throw noLocation();
  }
}

const noLocation = () => new CountError("Location not found.", 404, "count-location");

const mayApprove = async (c: PoolClient, tenantId: string): Promise<boolean> =>
  (await c.query<{ ok: boolean }>("select app_has_perm($1, 'inventory:approve') as ok", [tenantId])).rows[0]?.ok ?? false;
