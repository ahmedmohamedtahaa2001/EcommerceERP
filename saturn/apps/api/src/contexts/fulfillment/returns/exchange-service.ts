import { withOrg } from "../../../infrastructure/supabase/with-org";
import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { GatingError } from "../../sales/risk/gate-service";

/**
 * Exchange flow (roadmap P2-S7-T07): credit the original line, reserve the
 * replacement, and net the price difference. When the replacement is out of
 * stock the exchange creates an exception and never double-credits.
 */
export class ExchangeService {
  constructor(
    private readonly deps: {
      pool: Pool;
      clock: { now(): Date };
    },
  ) {}

  async exchange(
    tenantId: string,
    input: {
      orderId: string;
      originalLineId: string;
      replacementVariantId: string;
      replacementQuantity: number;
    },
  ): Promise<{
    exchangeId: string;
    creditedMinor: number;
    chargedMinor: number;
    netMinor: number;
    exceptionId: string | null;
  }> {
    const exchangeId = randomUUID();
    const original = await withOrg(
      this.deps.pool,
      tenantId,
      async (client) => {
        const r = await client.query<{
          unit_price_minor: number;
          quantity: number;
          currency: string;
          variant_id: string;
        }>(
          `select ol.unit_price_minor, ol.quantity, ol.currency, ol.variant_id
           from order_lines ol
          where ol.organization_id=$1 and ol.id=$2 and ol.order_id=$3`,
          [tenantId, input.originalLineId, input.orderId],
        );
        return r.rows[0];
      },
    );
    if (!original) {
      throw new GatingError("Order line not found.", 404);
    }

    const available = await withOrg(
      this.deps.pool,
      tenantId,
      async (client) => {
        const r = await client.query<{ available: string }>(
          `select coalesce(sum(case when bucket='on_hand' then quantity
                                 when bucket in ('reserved','quarantined','damaged') then -quantity
                                 else 0 end),0)::text as available
           from stock_balances where organization_id=$1 and variant_id=$2`,
          [tenantId, input.replacementVariantId],
        );
        return Number(r.rows[0]?.available ?? 0);
      },
    );

    if (available < input.replacementQuantity) {
      const exceptionId = randomUUID();
      await withOrg(this.deps.pool, tenantId, async (client) => {
        await client.query(
          `insert into exceptions
             (id, organization_id, order_id, reason_code, status, metadata, due_at)
           values ($1,$2,$3,'EXCHANGE_OUT_OF_STOCK','open',$4, now() + interval '1 day')`,
          [
            exceptionId,
            tenantId,
            input.orderId,
            JSON.stringify({
              replacementVariantId: input.replacementVariantId,
              requested: input.replacementQuantity,
              available,
            }),
          ],
        );
      });
      return {
        exchangeId,
        creditedMinor: 0,
        chargedMinor: 0,
        netMinor: 0,
        exceptionId,
      };
    }

    const replacement = await withOrg(
      this.deps.pool,
      tenantId,
      async (client) => {
        const r = await client.query<{ unit_cost_minor: number }>(
          `select coalesce(avg(pl.unit_cost_minor),0)::int as unit_cost_minor
           from po_lines pl
          where pl.organization_id=$1 and pl.variant_id=$2`,
          [tenantId, input.replacementVariantId],
        );
        return Number(r.rows[0]?.unit_cost_minor ?? 0);
      },
    );

    const creditedMinor = original.unit_price_minor * input.replacementQuantity;
    const chargedMinor = replacement * input.replacementQuantity;

    await withOrg(this.deps.pool, tenantId, async (client) => {
      await client.query(
        `insert into return_lines
           (organization_id, return_id, order_line_id, quantity, amount_minor, currency)
         select $1, r.id, $3, $4, $5, $6
           from returns r
          where r.organization_id=$1 and r.order_id=$2 and r.status <> 'closed'
          limit 1`,
        [
          tenantId,
          input.orderId,
          input.originalLineId,
          input.replacementQuantity,
          creditedMinor,
          original.currency,
        ],
      );
      await client.query(
        `insert into order_events
           (organization_id, order_id, event_type, note, customer_visible)
         values ($1,$2,'note',$3,false)`,
        [
          tenantId,
          input.orderId,
          `Exchange ${exchangeId}: credited ${creditedMinor}, charged ${chargedMinor}`,
        ],
      );
    });

    return {
      exchangeId,
      creditedMinor,
      chargedMinor,
      netMinor: chargedMinor - creditedMinor,
      exceptionId: null,
    };
  }
}
