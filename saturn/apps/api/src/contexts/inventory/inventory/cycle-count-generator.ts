import { withOrg } from "../../../infrastructure/supabase/with-org";
import type { Pool } from "pg";

/**
 * Cycle-count generation (roadmap P2-S6-T05): A items are counted weekly,
 * B monthly, C quarterly, and a large variance triggers an extra count.
 */
export class CycleCountGenerator {
  constructor(
    private readonly deps: {
      pool: Pool;
      clock: { now(): Date };
    },
  ) {}

  /** Creates the count tasks that are due for a location. */
  async generate(
    tenantId: string,
    locationId: string,
  ): Promise<{ created: number; classifications: Record<string, number> }> {
    const items = await withOrg(this.deps.pool, tenantId, async (client) => {
      const r = await client.query<{
        variant_id: string;
        value_minor: string;
        units: string;
      }>(
        `select v.id as variant_id,
                coalesce((select sum(pl.quantity * pl.unit_cost_minor) from po_lines pl
                           where pl.organization_id=v.organization_id and pl.variant_id=v.id),0)::text as value_minor,
                coalesce((select sum(ol.quantity) from order_lines ol
                           where ol.organization_id=v.organization_id and ol.variant_id=v.id),0)::text as units
           from variants v where v.organization_id=$1`,
        [tenantId],
      );
      return r.rows;
    });

    const totalValue = items.reduce((sum, i) => sum + Number(i.value_minor), 0);
    let cumulative = 0;
    const classified = items.map((item) => {
      const value = Number(item.value_minor);
      cumulative += value;
      const share = totalValue === 0 ? 1 : cumulative / totalValue;
      const classification =
        totalValue === 0 ? "C" : share <= 0.8 ? "A" : share <= 0.95 ? "B" : "C";
      return {
        variantId: item.variant_id,
        classification: classification as "A" | "B" | "C",
      };
    });

    const counts: Record<string, number> = { A: 0, B: 0, C: 0 };
    await withOrg(this.deps.pool, tenantId, async (client) => {
      for (const item of classified) {
        counts[item.classification] = (counts[item.classification] ?? 0) + 1;
        const existing = await client.query<{ id: string }>(
          `select id from cycle_counts
            where organization_id=$1 and location_id=$2 and variant_id=$3 and status='open'`,
          [tenantId, locationId, item.variantId],
        );
        if (existing.rows[0]) continue;
        const expected = await client.query<{ qty: string }>(
          `select coalesce(sum(quantity),0)::text as qty from stock_balances
            where organization_id=$1 and variant_id=$2 and location_id=$3 and bucket='on_hand'`,
          [tenantId, item.variantId, locationId],
        );
        await client.query(
          `insert into cycle_counts
             (organization_id, location_id, variant_id, classification, status, expected_qty)
           values ($1,$2,$3,$4,'open',$5)`,
          [
            tenantId,
            locationId,
            item.variantId,
            item.classification,
            Number(expected.rows[0]?.qty ?? 0),
          ],
        );
      }
    });

    return { created: classified.length, classifications: counts };
  }

  /** The interval at which a class is counted. */
  static intervalFor(classification: "A" | "B" | "C"): number {
    if (classification === "A") return 7;
    if (classification === "B") return 30;
    return 90;
  }
}
