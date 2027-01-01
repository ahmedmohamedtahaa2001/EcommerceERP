import { randomUUID } from "node:crypto";

import { runAsServer } from "../../../infrastructure/supabase/request-context";
import { withOrg } from "../../../infrastructure/supabase/with-org";
import type { Pool, PoolClient } from "pg";

import { PgStockStore } from "./pg-store";
import { InsufficientStockError } from "./reservation-errors";
import type {
  ReservationActor,
  ReservationStatus,
  ReservationStore,
  StockReservationRecord,
} from "./reservation-types";

interface ReservationRow {
  id: string;
  organization_id: string;
  variant_id: string;
  location_id: string;
  quantity: number;
  status: string;
  order_id: string | null;
  expires_at: Date;
  created_at: Date;
  released_at: Date | null;
}

function toRecord(row: ReservationRow): StockReservationRecord {
  return {
    id: row.id,
    tenantId: row.organization_id,
    variantId: row.variant_id,
    locationId: row.location_id,
    quantity: row.quantity,
    status: row.status as ReservationStatus,
    orderId: row.order_id,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
    releasedAt: row.released_at,
  };
}

export class PgReservationStore implements ReservationStore {
  private readonly ledger: PgStockStore;
  constructor(private readonly pool: Pool) {
    this.ledger = new PgStockStore(pool);
  }

  private move(client: PoolClient, r: StockReservationRecord, delta: number, reason: string, at: Date, actor: ReservationActor) {
    return this.ledger.recordMovementWith(client, {
      id: randomUUID(), tenantId: r.tenantId, variantId: r.variantId, locationId: r.locationId, bucket: "reserved", delta, reason,
      reference: r.id, actorType: actor?.type ?? null, actorId: actor?.id ?? null, createdAt: at,
    });
  }

  async create(record: StockReservationRecord, actor: ReservationActor): Promise<void> {
    await withOrg(this.pool, record.tenantId, async (client) => {
      // A product never held before gets its "reserved" row first, so that row is what everybody waits on.
      await client.query(
        `insert into stock_balances (organization_id, variant_id, location_id, bucket, quantity)
         select $1, v.id, l.id, 'reserved', 0 from variants v, locations l
          where v.organization_id = $1 and v.id = $2 and l.organization_id = $1 and l.id = $3
         on conflict (variant_id, location_id, bucket) do nothing`, [record.tenantId, record.variantId, record.locationId]);
      const available = Math.max(0, await this.ledger.lockAvailable(client, record.tenantId, record.variantId, record.locationId));
      if (record.quantity > available) throw new InsufficientStockError(available, record.quantity);
      await client.query(
        `insert into stock_reservations
           (id, organization_id, variant_id, location_id, quantity, status,
            expires_at, created_at, released_at, order_id)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          record.id,
          record.tenantId,
          record.variantId,
          record.locationId,
          record.quantity,
          record.status,
          record.expiresAt,
          record.createdAt,
          record.releasedAt,
          record.orderId,
        ],
      );
      await this.move(client, record, record.quantity, "RESERVATION_CREATED", record.createdAt, actor);
    });
  }

  async releaseByOrder(
    tenantId: string,
    orderId: string,
    actor: { type: "user" | "api_key"; id: string } | null,
  ): Promise<number> {
    return withOrg(this.pool, tenantId, async (client) => {
      const result = await client.query<{ released: number }>(
        `select app_release_order_reservations($1, $2, $3, $4) as released`,
        [tenantId, orderId, actor?.type ?? null, actor?.id ?? null],
      );
      return result.rows[0]!.released;
    });
  }

  async shipByOrder(
    tenantId: string,
    orderId: string,
    actor: { type: "user" | "api_key"; id: string } | null,
  ): Promise<number> {
    return withOrg(this.pool, tenantId, async (client) => {
      const result = await client.query<{ shipped: number }>(
        `select app_ship_order_reservations($1, $2, $3, $4) as shipped`,
        [tenantId, orderId, actor?.type ?? null, actor?.id ?? null],
      );
      return result.rows[0]!.shipped;
    });
  }

  async shippedStillHeld(): Promise<Array<{ tenantId: string; orderId: string; byShopify: boolean; mirrored: boolean; shop: string | null }>> {
    return runAsServer(async () => {
      const result = await this.pool.query<{ organization_id: string; id: string; by_shopify: boolean; mirrored: boolean; shop: string | null }>(
        `select o.organization_id, o.id, coalesce(e.source = 'shopify', false) or o.status = 'cancelled' as by_shopify,
                (select c.shop_domain from shopify_connections c where c.organization_id = o.organization_id limit 1) as shop,
                -- Shopify sent it out in the meantime, and the stock step already took its lower number for every line.
                (exists (select 1 from shopify_order_imports i where i.organization_id = o.organization_id and i.order_id = o.id
                             and i.shopify_status in ('fulfilled', 'delivered'))
                    and not exists (select 1 from stock_reservations r
                     where r.organization_id = o.organization_id and r.order_id = o.id and r.status = 'active'
                       and not exists (select 1 from stock_movements m
                            where m.organization_id = r.organization_id and m.variant_id = r.variant_id and m.location_id = r.location_id
                              and m.bucket = 'on_hand' and m.reference = 'shopify-stock-sync' and m.delta <= -r.quantity
                              and m.created_at > e.recorded_at))) as mirrored
           from orders o
           join lateral (select source, recorded_at from order_events
                          where organization_id = o.organization_id and order_id = o.id
                            and to_status in ('shipped', 'out_for_delivery', 'delivered', 'cancelled')
                            and (to_status = 'cancelled') = (o.status = 'cancelled')
                          order by recorded_at limit 1) e on true
          where o.status in ('shipped', 'out_for_delivery', 'delivered', 'cancelled')
            and e.recorded_at between now() - interval '2 days' and now() - interval '5 minutes'
            and exists (select 1 from stock_reservations r
                         where r.organization_id = o.organization_id and r.order_id = o.id and r.status = 'active')
          limit 200`,
      );
      return result.rows.map((r) => ({ tenantId: r.organization_id, orderId: r.id, byShopify: r.by_shopify, mirrored: r.mirrored, shop: r.shop }));
    });
  }

  async getById(
    tenantId: string,
    id: string,
  ): Promise<StockReservationRecord | null> {
    return withOrg(this.pool, tenantId, async (client) => {
      const result = await client.query<ReservationRow>(
        `select * from stock_reservations where organization_id = $1 and id = $2`,
        [tenantId, id],
      );
      const row = result.rows[0];
      return row ? toRecord(row) : null;
    });
  }

  async closeActive(record: StockReservationRecord, status: "released" | "expired", releasedAt: Date, reason: string, actor: ReservationActor): Promise<boolean> {
    return withOrg(this.pool, record.tenantId, async (client) => {
      const result = await client.query(
        `update stock_reservations
            set status = $3, released_at = $4
          where organization_id = $1 and id = $2 and status = 'active'`,
        [record.tenantId, record.id, status, releasedAt],
      );
      if (result.rowCount !== 1) return false;
      await this.move(client, record, -record.quantity, reason, releasedAt, actor);
      return true;
    });
  }

  /** Businesses that have a hand-made reservation past its time. */
  async businessesWithExpired(asOf: Date): Promise<string[]> {
    return runAsServer(async () => {
      const result = await this.pool.query<{ organization_id: string }>(
        `select distinct organization_id from stock_reservations
          where status = 'active' and order_id is null and expires_at <= $1`,
        [asOf],
      );
      return result.rows.map((row) => row.organization_id);
    });
  }

  async listExpiredActive(
    tenantId: string,
    asOf: Date,
  ): Promise<StockReservationRecord[]> {
    return withOrg(this.pool, tenantId, async (client) => {
      const result = await client.query<ReservationRow>(
        `select * from stock_reservations
          where organization_id = $1 and status = 'active' and order_id is null
            and expires_at <= $2
          order by expires_at asc`,
        [tenantId, asOf],
      );
      return result.rows.map(toRecord);
    });
  }
}
