import { withOrg } from "../../../infrastructure/supabase/with-org";
import { keysetClause } from "../../platform/platform/service";
import { randomUUID } from "node:crypto";

import type { Pool, PoolClient } from "pg";

import { InsufficientStockError } from "./errors";
import { NegativeBalance } from "./types";
import type {
  MovementWithBalance,
  StockBalanceRecord,
  StockBucket,
  StockMovementRecord,
  StockOverviewQuery,
  StockOverviewRow,
  StockStore,
  StockTransactionStore,
  StockTransferInput,
  StockTransferResult,
} from "./types";

interface MovementRow {
  id: string;
  organization_id: string;
  variant_id: string;
  location_id: string | null;
  bucket: string;
  delta: number;
  reason: string;
  reference: string | null;
  actor_type: string | null;
  actor_id: string | null;
  created_at: Date;
}

interface BalanceRow {
  id: string;
  organization_id: string;
  variant_id: string;
  location_id: string;
  bucket: string;
  quantity: number;
  updated_at: Date;
}

function toMovement(row: MovementRow): StockMovementRecord {
  return {
    id: row.id,
    tenantId: row.organization_id,
    variantId: row.variant_id,
    locationId: row.location_id,
    bucket: row.bucket as StockBucket,
    delta: row.delta,
    reason: row.reason,
    reference: row.reference,
    actorType: row.actor_type,
    actorId: row.actor_id,
    createdAt: row.created_at,
  };
}

function toBalance(row: BalanceRow): StockBalanceRecord {
  return {
    id: row.id,
    tenantId: row.organization_id,
    variantId: row.variant_id,
    locationId: row.location_id,
    bucket: row.bucket as StockBucket,
    quantity: row.quantity,
    updatedAt: row.updated_at,
  };
}

async function writeMovement(
  client: PoolClient,
  record: StockMovementRecord,
): Promise<MovementWithBalance> {
  const movementResult = await client.query<MovementRow>(
    `insert into stock_movements
       (id, organization_id, variant_id, location_id, bucket, delta, reason,
        reference, actor_type, actor_id, created_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     returning *`,
    [
      record.id,
      record.tenantId,
      record.variantId,
      record.locationId,
      record.bucket,
      record.delta,
      record.reason,
      record.reference,
      record.actorType,
      record.actorId,
      record.createdAt,
    ],
  );

  if (record.locationId) {
    // The foreign key accepts any business's location, so check whose it is
    // (after the insert: row security has then refused who may not write there).
    const own = await client.query("select 1 from locations where id = $1 and organization_id = $2", [record.locationId, record.tenantId]);
    if (!own.rowCount) throw Object.assign(new Error("location belongs to no such business"), { code: "23503" });
  }

  // `stock_balances` is purely derived: this upsert is the only place
  // any code writes to it, and it always happens in the same
  // transaction as the movement that caused it.
  const balanceResult = await client.query<BalanceRow>(
    `insert into stock_balances
       (id, organization_id, variant_id, location_id, bucket, quantity, updated_at)
     values ($1, $2, $3, $4, $5, $6, $7)
     on conflict (variant_id, location_id, bucket)
     do update set
       quantity = stock_balances.quantity + excluded.quantity,
       updated_at = excluded.updated_at
     returning *`,
    [
      randomUUID(),
      record.tenantId,
      record.variantId,
      record.locationId,
      record.bucket,
      record.delta,
      record.createdAt,
    ],
  );

  const movementRow = movementResult.rows[0];
  const balanceRow = balanceResult.rows[0];
  if (!movementRow || !balanceRow) {
    throw new Error("stock movement insert returned no row");
  }
  return {
    movement: toMovement(movementRow),
    balance: toBalance(balanceRow),
  };
}

export class PgStockStore implements StockStore, StockTransactionStore {
  recordMovementWith(client: PoolClient, record: StockMovementRecord): Promise<MovementWithBalance> {
    return writeMovement(client, record);
  }

  async lockAvailable(client: PoolClient, tenantId: string, variantId: string, locationId: string): Promise<number> {
    const locked = await client.query<{ bucket: string; quantity: number }>(
      `select bucket, quantity from stock_balances
        where organization_id = $1 and variant_id = $2 and location_id = $3
          and bucket in ('on_hand', 'reserved', 'quarantined', 'damaged')
        -- "reserved" before "on_hand", like shipping does: two at once never wait for each other.
        order by bucket::text desc
        for update`,
      [tenantId, variantId, locationId],
    );
    const by = new Map(locked.rows.map((r) => [r.bucket, r.quantity]));
    return (by.get("on_hand") ?? 0) - (by.get("reserved") ?? 0) - (by.get("quarantined") ?? 0) - (by.get("damaged") ?? 0);
  }

  constructor(private readonly pool: Pool) {}

  async recordMovement(
    record: StockMovementRecord,
    options: { refuseNegative?: boolean } = {},
  ): Promise<MovementWithBalance> {
    return withOrg(this.pool, record.tenantId, async (client) => {
      const written = await writeMovement(client, record);
      // The upsert holds the balance row's lock until commit, so this is the
      // real result even when several removals arrive together.
      if (options.refuseNegative && record.delta < 0 && written.balance.quantity < 0) {
        throw new NegativeBalance(written.balance.quantity - record.delta);
      }
      return written;
    });
  }

  async transfer(input: StockTransferInput): Promise<StockTransferResult> {
    return withOrg(this.pool, input.tenantId, async (client) => {
      // Both places at once, in the one order everybody locks balances in
      // (place, then "reserved" before "on_hand"): checks of orders and a
      // transfer the other way would otherwise wait for each other.
      const locked = await client.query<{ location_id: string; bucket: string; quantity: number }>(
        `select location_id, bucket, quantity from stock_balances
          where organization_id = $1 and variant_id = $2 and location_id in ($3, $4)
            and bucket in ('on_hand', 'reserved', 'quarantined', 'damaged')
          order by location_id, bucket::text desc
          for update`,
        [input.tenantId, input.variantId, input.fromLocationId, input.toLocationId],
      );
      const byBucket = new Map(locked.rows.filter((r) => r.location_id === input.fromLocationId).map((r) => [r.bucket, r.quantity]));
      const available =
        (byBucket.get("on_hand") ?? 0) -
        (byBucket.get("reserved") ?? 0) -
        (byBucket.get("quarantined") ?? 0) -
        (byBucket.get("damaged") ?? 0);
      if (!input.allowNegative && available < input.quantity) {
        throw new InsufficientStockError(available, input.quantity);
      }

      const outbound = await writeMovement(client, {
        id: randomUUID(),
        tenantId: input.tenantId,
        variantId: input.variantId,
        locationId: input.fromLocationId,
        bucket: "on_hand",
        delta: -input.quantity,
        reason: `Transfer out: ${input.reason}`,
        reference: input.transferId,
        actorType: input.actor?.type ?? null,
        actorId: input.actor?.id ?? null,
        createdAt: input.createdAt,
      });
      const inbound = await writeMovement(client, {
        id: randomUUID(),
        tenantId: input.tenantId,
        variantId: input.variantId,
        locationId: input.toLocationId,
        bucket: "on_hand",
        delta: input.quantity,
        reason: `Transfer in: ${input.reason}`,
        reference: input.transferId,
        actorType: input.actor?.type ?? null,
        actorId: input.actor?.id ?? null,
        createdAt: input.createdAt,
      });
      return { transferId: input.transferId, outbound, inbound };
    });
  }

  async stockOverview(tenantId: string, query: StockOverviewQuery): Promise<StockOverviewRow[]> {
    return withOrg(this.pool, tenantId, async (client) => {
      const search = query.search?.trim() ? `%${query.search.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
      const r = await client.query<{
        variant_id: string; sku: string | null; name_ar: string | null; name_en: string | null;
        on_hand: number; reserved: number;
      }>(
        `select b.variant_id, v.sku, p.name_ar, p.name_en,
                coalesce(sum(b.quantity) filter (where b.bucket = 'on_hand'), 0)::int as on_hand,
                coalesce(sum(b.quantity) filter (where b.bucket = 'reserved'), 0)::int as reserved
           from stock_balances b
           join variants v on v.id = b.variant_id
           left join products p on p.id = v.product_id
          where b.organization_id = $1
            and ($2::uuid is null or b.location_id = $2::uuid)
            and ($3::text is null or v.sku ilike $3 or p.name_en ilike $3 or p.name_ar ilike $3)
          group by b.variant_id, v.sku, p.name_ar, p.name_en
          order by (coalesce(sum(b.quantity) filter (where b.bucket = 'on_hand'), 0)
                  - coalesce(sum(b.quantity) filter (where b.bucket = 'reserved'), 0)) asc,
                   v.sku asc, b.variant_id
          limit $4 offset $5`,
        [tenantId, query.locationId ?? null, search, query.limit, query.offset],
      );
      return r.rows.map((row) => ({
        variantId: row.variant_id,
        sku: row.sku ?? row.variant_id,
        nameAr: row.name_ar ?? "",
        nameEn: row.name_en ?? "",
        onHand: row.on_hand,
        reserved: row.reserved,
        available: row.on_hand - row.reserved,
      }));
    });
  }

  async listMovements(
    tenantId: string,
    filter: {
      variantId?: string;
      locationId?: string;
      limit?: number;
      cursor?: { createdAt: string; id: string } | null;
      /** Oldest first (default, the ledger order) or newest first (screens). */
      order?: "asc" | "desc";
    },
  ): Promise<StockMovementRecord[]> {
    const direction = filter.order === "desc" ? "desc" : "asc";
    return withOrg(this.pool, tenantId, async (client) => {
      const conditions = ["organization_id = $1"];
      const params: unknown[] = [tenantId];
      if (filter.variantId !== undefined) {
        params.push(filter.variantId);
        conditions.push(`variant_id = $${params.length}`);
      }
      if (filter.locationId !== undefined) {
        params.push(filter.locationId);
        conditions.push(`location_id = $${params.length}`);
      }
      const limitClause = keysetClause(
        {
          limit: filter.limit,
          cursor: filter.cursor ?? null,
        },
        conditions,
        params,
        "created_at",
        "uuid",
        direction,
      );
      const result = await client.query<
        MovementRow & { sku: string | null; actor_name: string | null }
      >(
        `select m.*,
                (select v.sku from variants v where v.id = m.variant_id) as sku,
                (select coalesce(u.full_name, u.email) from users u
                  where m.actor_type = 'user' and u.id = m.actor_id) as actor_name
           from stock_movements m
          where ${conditions.join(" and ")}
          order by created_at ${direction}, id ${direction}${limitClause}`,
        params,
      );
      return result.rows.map((row) => ({
        ...toMovement(row),
        sku: row.sku,
        actorName: row.actor_name,
      }));
    });
  }

  async listBalances(
    tenantId: string,
    filter: {
      variantId?: string;
      locationId?: string;
      limit?: number;
      cursor?: { createdAt: string; id: string } | null;
    },
  ): Promise<StockBalanceRecord[]> {
    return withOrg(this.pool, tenantId, async (client) => {
      const conditions = ["organization_id = $1"];
      const params: unknown[] = [tenantId];
      if (filter.variantId !== undefined) {
        params.push(filter.variantId);
        conditions.push(`variant_id = $${params.length}`);
      }
      if (filter.locationId !== undefined) {
        params.push(filter.locationId);
        conditions.push(`location_id = $${params.length}`);
      }
      const limitClause = keysetClause(
        { limit: filter.limit, cursor: filter.cursor ?? null },
        conditions,
        params,
        "updated_at",
      );
      const result = await client.query<
        BalanceRow & {
          sku: string | null;
          name_ar: string | null;
          name_en: string | null;
        }
      >(
        `select b.*,
                (select v.sku from variants v where v.id = b.variant_id) as sku,
                (select p.name_ar from variants v join products p on p.id = v.product_id
                  where v.id = b.variant_id) as name_ar,
                (select p.name_en from variants v join products p on p.id = v.product_id
                  where v.id = b.variant_id) as name_en
           from stock_balances b
          where ${conditions.join(" and ")}
          order by updated_at desc, id desc${limitClause}`,
        params,
      );
      return result.rows.map((row) => ({
        ...toBalance(row),
        sku: row.sku,
        productNameAr: row.name_ar,
        productNameEn: row.name_en,
      }));
    });
  }
}
