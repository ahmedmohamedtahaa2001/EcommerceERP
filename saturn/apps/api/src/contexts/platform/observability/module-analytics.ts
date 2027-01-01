import { withOrg } from "../../../infrastructure/supabase/with-org";
import type { Pool } from "pg";

/**
 * One analysis block per module, read from the database. Every figure is a
 * count or a sum over stored rows; nothing is estimated. A module with no
 * rows reports zeros, not invented values.
 */
export interface ModuleAnalytics {
  generatedAt: string;
  orders: { total: number; last24h: number; byStatus: Record<string, number> };
  inventory: { onHandUnits: number; reservedUnits: number; locations: number };
  returns: { open: number; refundsPendingApproval: number; closedLast30d: number };
  leads: { open: number; won: number; lost: number; winRate: number | null };
  tickets: { open: number; overdue: number };
  shipments: { total: number; inTransit: number; delivered: number; exceptions: number };
  exceptions: { open: number; overdue: number };
  cod: { pendingCollectionMinor: number; collectedLast30dMinor: number };
  warehouse: { openPickBatches: number; packedLast24h: number; handedOverLast24h: number };
  backlog: { outboxUnpublished: number; oldestUnpublishedSeconds: number | null; dlqOpen: number };
  customers: {
    total: number;
    newLast30d: number;
    withOrders: number;
    repeatCustomers: number;
    repeatRate: number | null;
  };
  products: {
    total: number;
    byStatus: Record<string, number>;
    variants: number;
    variantsWithoutBarcode: number;
    variantsWithZeroPrice: number;
  };
  suppliers: {
    total: number;
    backup: number;
    purchaseOrdersOpen: number;
    purchaseOrdersOverdue: number;
    openValueMinor: number;
    byPurchaseOrderStatus: Record<string, number>;
  };
  settings: {
    operationsSettingsConfigured: number;
    activeMembers: number;
    inactiveMembers: number;
    membersByRole: Record<string, number>;
  };
  audit: {
    last24h: number;
    last7d: number;
    distinctActors7d: number;
    topActions7d: { action: string; count: number }[];
  };
  health: SystemHealth;
  integrations: {
    shopifyConnectionsActive: number;
    shopifyImportsByStatus: Record<string, number>;
    bostaConnectionsActive: number;
    bostaConnectionsWithError: number;
    webhookSubscriptions: number;
    webhookDeliveriesByStatus: Record<string, number>;
  };
}

const num = (v: unknown) => Number(v ?? 0);

/**
 * Lag and connector health (roadmap X-06): how long events wait before they
 * leave the system, and whether each connector is working.
 */
export interface SystemHealth {
  outboxLagSeconds: { avg: number | null; p95: number | null; sampleSize: number };
  webhookLagSeconds: { avg: number | null; p95: number | null; sampleSize: number };
  pendingWebhooks: number;
  oldestPendingWebhookSeconds: number | null;
  connectors: {
    shopify: { connections: number; active: number; withTestError: number };
    bosta: { connections: number; active: number; lastSyncedAt: string | null; withSyncError: number };
  };
}

export class ModuleAnalyticsService {
  constructor(private readonly pool: Pool) {}

  async summary(tenantId: string, now: Date = new Date()): Promise<ModuleAnalytics> {
    return withOrg(this.pool, tenantId, async (client) => {
      const q = async <T extends Record<string, unknown> = Record<string, unknown>>(
        sql: string,
        params: unknown[] = [tenantId],
      ): Promise<T[]> => (await client.query<T>(sql, params)).rows;

      const orderRows = await q<{ status: string; n: string }>(
        `select status, count(*)::text as n from orders where organization_id=$1 group by status`,
      );
      const byStatus: Record<string, number> = {};
      let ordersTotal = 0;
      for (const r of orderRows) {
        byStatus[r.status] = num(r.n);
        ordersTotal += num(r.n);
      }
      const [o24] = await q<{ n: string }>(
        `select count(*)::text as n from orders where organization_id=$1 and created_at >= now() - interval '24 hours'`,
      );

      const [inv] = await q<{ on_hand: string; reserved: string; locations: string }>(
        `select coalesce(sum(quantity) filter (where bucket='on_hand'),0)::text as on_hand,
                coalesce(sum(quantity) filter (where bucket='reserved'),0)::text as reserved,
                (select count(*) from locations where organization_id=$1)::text as locations
           from stock_balances where organization_id=$1`,
      );

      const [ret] = await q<{ open: string; closed30: string }>(
        `select count(*) filter (where status <> 'closed')::text as open,
                count(*) filter (where status='closed' and updated_at >= now() - interval '30 days')::text as closed30
           from returns where organization_id=$1`,
      );
      const [ref] = await q<{ n: string }>(
        `select count(*)::text as n from refunds where organization_id=$1 and status='pending_approval'`,
      );

      const [lead] = await q<{ open: string; won: string; lost: string }>(
        `select count(*) filter (where stage not in ('won','lost'))::text as open,
                count(*) filter (where stage='won')::text as won,
                count(*) filter (where stage='lost')::text as lost
           from leads where organization_id=$1`,
      );

      const [tk] = await q<{ open: string; overdue: string }>(
        `select count(*) filter (where status not in ('resolved','closed'))::text as open,
                count(*) filter (where status not in ('resolved','closed') and sla_due_at < now())::text as overdue
           from tickets where organization_id=$1`,
      );

      const shipRows = await q<{ status: string; n: string }>(
        `select status, count(*)::text as n from shipments where organization_id=$1 group by status`,
      );
      const shipCount = (statuses: string[]) =>
        shipRows.filter((r) => statuses.includes(r.status)).reduce((s, r) => s + num(r.n), 0);
      const shipTotal = shipRows.reduce((s, r) => s + num(r.n), 0);

      const [exc] = await q<{ open: string; overdue: string }>(
        `select count(*) filter (where status='open')::text as open,
                count(*) filter (where status='open' and due_at < now())::text as overdue
           from exceptions where organization_id=$1`,
      );

      // Pending = still to collect, on orders that can still bring cash (not
      // cancelled or refused); collected = at most the amount due.
      // Same rules as finance/payments/collection-sql.ts (this context may not import finance).
      const [cod] = await q<{ pending: string; collected: string }>(
        `select coalesce(sum(greatest(p.amount_minor - greatest(p.collected_minor,0),0))
                  filter (where p.status in ('pending','pending_collection','partially_collected') and p.amount_minor > 0
                            and o.status not in ('cancelled','returned_to_sender')
                            and not (o.status='closed' and exists (
                              select 1 from order_events re where re.organization_id=o.organization_id
                                 and re.order_id=o.id and re.to_status='returned_to_sender'))),0)::text as pending,
                coalesce(sum(least(greatest(p.collected_minor,0),greatest(p.amount_minor,0)))
                  filter (where p.created_at >= now() - interval '30 days'),0)::text as collected
           from payments p join orders o on o.organization_id=p.organization_id and o.id=p.order_id
          where p.organization_id=$1 and p.method='cod'`,
      );

      const [wh] = await q<{ open: string; packed: string; handed: string }>(
        `select (select count(*) from pick_batches where organization_id=$1 and status='open')::text as open,
                (select count(*) from pack_records where organization_id=$1 and packed_at >= now() - interval '24 hours')::text as packed,
                (select count(*) from pack_records where organization_id=$1 and handed_over_at >= now() - interval '24 hours')::text as handed`,
      );

      const [ob] = await q<{ n: string; oldest: Date | null }>(
        `select count(*)::text as n, min(created_at) as oldest
           from outbox_events where organization_id=$1 and published_at is null and refused is null`,
      );
      const [dlq] = await q<{ n: string }>(
        `select count(*)::text as n from dlq_entries where organization_id=$1 and status='dead'`,
      );

      const [cu] = await q<{ total: string; new30: string; with_orders: string; repeat: string }>(
        `select count(*)::text as total,
                count(*) filter (where created_at >= now() - interval '30 days')::text as new30,
                (select count(distinct customer_id) from orders where organization_id=$1)::text as with_orders,
                (select count(*) from (select customer_id from orders where organization_id=$1
                    group by customer_id having count(*) >= 2) r)::text as repeat
           from customers where organization_id=$1`,
      );
      const customersTotal = num(cu?.total);
      const repeatCustomers = num(cu?.repeat);

      const prodRows = await q<{ status: string; n: string }>(
        `select status, count(*)::text as n from products where organization_id=$1 group by status`,
      );
      const prodByStatus: Record<string, number> = {};
      for (const r of prodRows) prodByStatus[r.status] = num(r.n);
      const [va] = await q<{ total: string; no_barcode: string; zero_price: string }>(
        `select count(*)::text as total,
                count(*) filter (where barcode is null or barcode = '')::text as no_barcode,
                count(*) filter (where price_minor = 0)::text as zero_price
           from variants where organization_id=$1`,
      );

      const [su] = await q<{ total: string; backup: string }>(
        `select count(*)::text as total, count(*) filter (where is_backup)::text as backup
           from suppliers where organization_id=$1`,
      );
      const poRows = await q<{ status: string; n: string; value: string }>(
        `select status, count(*)::text as n, coalesce(sum(total_minor),0)::text as value
           from purchase_orders where organization_id=$1 group by status`,
      );
      const poByStatus: Record<string, number> = {};
      let poOpen = 0;
      let openValue = 0;
      for (const r of poRows) {
        poByStatus[r.status] = num(r.n);
        if (!["received", "closed", "cancelled"].includes(r.status)) {
          poOpen += num(r.n);
          openValue += num(r.value);
        }
      }
      const [poOver] = await q<{ n: string }>(
        `select count(*)::text as n from purchase_orders
          where organization_id=$1 and expected_at < now()
            and status not in ('received','closed','cancelled')`,
      );

      const [settingsCount] = await q<{ n: string }>(
        `select count(*)::text as n from tenant_settings
          where organization_id=$1
            and (key like 'returns.%' or key like 'leads.%' or key like 'warehouse.%' or key like 'delivery.%')`,
      );
      const memberRows = await q<{ role: string; active: boolean; n: string }>(
        `select role, active, count(*)::text as n from memberships where organization_id=$1 group by role, active`,
      );
      const membersByRole: Record<string, number> = {};
      let activeMembers = 0;
      let inactiveMembers = 0;
      for (const r of memberRows) {
        membersByRole[r.role] = (membersByRole[r.role] ?? 0) + num(r.n);
        if (r.active) activeMembers += num(r.n);
        else inactiveMembers += num(r.n);
      }

      const [au] = await q<{ d1: string; d7: string; actors: string }>(
        `select count(*) filter (where created_at >= now() - interval '24 hours')::text as d1,
                count(*) filter (where created_at >= now() - interval '7 days')::text as d7,
                count(distinct actor_id) filter (where created_at >= now() - interval '7 days')::text as actors
           from audit_log where organization_id=$1`,
      );
      const topActions = await q<{ action: string; n: string }>(
        `select action, count(*)::text as n from audit_log
          where organization_id=$1 and created_at >= now() - interval '7 days'
          group by action order by count(*) desc, action limit 5`,
      );

      const [sh] = await q<{ n: string }>(
        `select count(*) filter (where active)::text as n from shopify_connections where organization_id=$1`,
      );
      const shImports = await q<{ status: string; n: string }>(
        `select status, count(*)::text as n from shopify_order_imports where organization_id=$1 group by status`,
      );
      const [bo] = await q<{ active: string; err: string }>(
        `select count(*) filter (where active)::text as active,
                count(*) filter (where last_sync_error is not null)::text as err
           from bosta_connections where organization_id=$1`,
      );
      const [wsub] = await q<{ n: string }>(
        `select count(*)::text as n from webhook_subscriptions where organization_id=$1`,
      );
      const whDel = await q<{ status: string; n: string }>(
        `select status, count(*)::text as n from webhook_deliveries where organization_id=$1 group by status`,
      );

      const [outLag] = await q<{ avg: string | null; p95: string | null; n: string }>(
        `select avg(extract(epoch from (published_at - created_at)))::text as avg,
                percentile_cont(0.95) within group (order by extract(epoch from (published_at - created_at)))::text as p95,
                count(*)::text as n
           from outbox_events
          where organization_id=$1 and published_at is not null and published_at >= now() - interval '24 hours'`,
      );
      const [whLag] = await q<{ avg: string | null; p95: string | null; n: string }>(
        `select avg(extract(epoch from (delivered_at - created_at)))::text as avg,
                percentile_cont(0.95) within group (order by extract(epoch from (delivered_at - created_at)))::text as p95,
                count(*)::text as n
           from webhook_deliveries
          where organization_id=$1 and delivered_at is not null and delivered_at >= now() - interval '24 hours'`,
      );
      const [whPend] = await q<{ n: string; oldest: Date | null }>(
        `select count(*)::text as n, min(created_at) as oldest
           from webhook_deliveries where organization_id=$1 and status='pending'`,
      );
      const [shConn] = await q<{ n: string; active: string; err: string }>(
        `select count(*)::text as n, count(*) filter (where active)::text as active,
                count(*) filter (where last_test_error is not null)::text as err
           from shopify_connections where organization_id=$1`,
      );
      const [boConn] = await q<{ n: string; active: string; last: Date | null; err: string }>(
        `select count(*)::text as n, count(*) filter (where active)::text as active,
                max(last_synced_at) as last,
                count(*) filter (where last_sync_error is not null)::text as err
           from bosta_connections where organization_id=$1`,
      );
      const roundOrNull = (v: string | null | undefined) =>
        v === null || v === undefined ? null : Math.round(Number(v) * 10) / 10;

      const health: SystemHealth = {
        outboxLagSeconds: { avg: roundOrNull(outLag?.avg), p95: roundOrNull(outLag?.p95), sampleSize: num(outLag?.n) },
        webhookLagSeconds: { avg: roundOrNull(whLag?.avg), p95: roundOrNull(whLag?.p95), sampleSize: num(whLag?.n) },
        pendingWebhooks: num(whPend?.n),
        oldestPendingWebhookSeconds: whPend?.oldest
          ? Math.round((now.getTime() - new Date(whPend.oldest).getTime()) / 1000)
          : null,
        connectors: {
          shopify: {
            connections: num(shConn?.n),
            active: num(shConn?.active),
            withTestError: num(shConn?.err),
          },
          bosta: {
            connections: num(boConn?.n),
            active: num(boConn?.active),
            lastSyncedAt: boConn?.last ? new Date(boConn.last).toISOString() : null,
            withSyncError: num(boConn?.err),
          },
        },
      };

      return {
        generatedAt: now.toISOString(),
        health,
        customers: {
          total: customersTotal,
          newLast30d: num(cu?.new30),
          withOrders: num(cu?.with_orders),
          repeatCustomers,
          repeatRate:
            num(cu?.with_orders) === 0 ? null : Math.round((repeatCustomers / num(cu?.with_orders)) * 1000) / 1000,
        },
        products: {
          total: Object.values(prodByStatus).reduce((a, b) => a + b, 0),
          byStatus: prodByStatus,
          variants: num(va?.total),
          variantsWithoutBarcode: num(va?.no_barcode),
          variantsWithZeroPrice: num(va?.zero_price),
        },
        suppliers: {
          total: num(su?.total),
          backup: num(su?.backup),
          purchaseOrdersOpen: poOpen,
          purchaseOrdersOverdue: num(poOver?.n),
          openValueMinor: openValue,
          byPurchaseOrderStatus: poByStatus,
        },
        settings: {
          operationsSettingsConfigured: num(settingsCount?.n),
          activeMembers,
          inactiveMembers,
          membersByRole,
        },
        audit: {
          last24h: num(au?.d1),
          last7d: num(au?.d7),
          distinctActors7d: num(au?.actors),
          topActions7d: topActions.map((r) => ({ action: r.action, count: num(r.n) })),
        },
        integrations: {
          shopifyConnectionsActive: num(sh?.n),
          shopifyImportsByStatus: Object.fromEntries(shImports.map((r) => [r.status, num(r.n)])),
          bostaConnectionsActive: num(bo?.active),
          bostaConnectionsWithError: num(bo?.err),
          webhookSubscriptions: num(wsub?.n),
          webhookDeliveriesByStatus: Object.fromEntries(whDel.map((r) => [r.status, num(r.n)])),
        },
        orders: { total: ordersTotal, last24h: num(o24?.n), byStatus },
        inventory: {
          onHandUnits: num(inv?.on_hand),
          reservedUnits: num(inv?.reserved),
          locations: num(inv?.locations),
        },
        returns: {
          open: num(ret?.open),
          refundsPendingApproval: num(ref?.n),
          closedLast30d: num(ret?.closed30),
        },
        leads: {
          open: num(lead?.open),
          won: num(lead?.won),
          lost: num(lead?.lost),
          winRate:
            num(lead?.won) + num(lead?.lost) === 0
              ? null
              : Math.round((num(lead?.won) / (num(lead?.won) + num(lead?.lost))) * 1000) / 1000,
        },
        tickets: { open: num(tk?.open), overdue: num(tk?.overdue) },
        shipments: {
          total: shipTotal,
          inTransit: shipCount(["carrier_accepted", "in_transit", "arrived_hub", "out_for_delivery"]),
          delivered: shipCount(["delivered"]),
          exceptions: shipCount(["delivery_exception"]),
        },
        exceptions: { open: num(exc?.open), overdue: num(exc?.overdue) },
        cod: { pendingCollectionMinor: num(cod?.pending), collectedLast30dMinor: num(cod?.collected) },
        warehouse: {
          openPickBatches: num(wh?.open),
          packedLast24h: num(wh?.packed),
          handedOverLast24h: num(wh?.handed),
        },
        backlog: {
          outboxUnpublished: num(ob?.n),
          oldestUnpublishedSeconds: ob?.oldest
            ? Math.round((now.getTime() - new Date(ob.oldest).getTime()) / 1000)
            : null,
          dlqOpen: num(dlq?.n),
        },
      };
    });
  }
}
