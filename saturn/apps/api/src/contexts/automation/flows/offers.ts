import type { Pool, PoolClient, QueryResultRow } from "pg";

import { withOrg } from "../../../infrastructure/supabase/with-org";
import { FlowError, UUID, uuidOr404 } from "./errors";

/** Offers of a second product. They are sent only by the "offer" step of a flow. */
export interface Offer {
  id: string;
  name: string;
  triggerProductId: string | null;
  triggerProduct: string | null;
  /** Null, as the product and its SKU: it was deleted. The offer is not sent any more. */
  variantId: string | null;
  product: string | null;
  sku: string | null;
  /** It was for orders with a product that was deleted, so no order fits. */
  triggerGone: boolean;
  /** The product's own price now, to compare. */
  listPriceMinor: number | null;
  priceMinor: number;
  currency: string | null;
  message: string;
  active: boolean;
  answers: { sent: number; accepted: number; rejected: number; noResponse: number; tooLate: number; notEligible: number };
}
export interface OfferAnswer {
  id: string;
  orderId: string;
  orderNumber: string;
  runId: string;
  priceMinor: number;
  currency: string;
  result: string;
  sentAt: Date;
  answeredAt: Date | null;
}

const SQL = `
  select u.*, coalesce(nullif(p.name_ar, ''), p.name_en) as product, v.sku, v.price_minor as list_price, v.currency,
         coalesce(nullif(tp.name_ar, ''), tp.name_en) as trigger_product, a.*
    from upsell_offers u left join variants v on v.id = u.variant_id left join products p on p.id = v.product_id
    left join products tp on tp.id = u.trigger_product_id
    left join lateral (select count(*)::int as sent, count(*) filter (where result = 'accepted')::int as accepted, count(*) filter (where result = 'rejected')::int as rejected,
                              count(*) filter (where result = 'no_response')::int as no_response, count(*) filter (where result = 'too_late')::int as too_late,
                              count(*) filter (where result = 'not_eligible')::int as not_eligible from upsell_answers where offer_id = u.id) a on true`;
const toOffer = (r: QueryResultRow): Offer => ({
  id: r.id, name: r.name, triggerProductId: r.trigger_product_id, triggerProduct: r.trigger_product, variantId: r.variant_id, product: r.product, sku: r.sku, triggerGone: r.needs_product && r.trigger_product_id === null,
  listPriceMinor: r.list_price, priceMinor: r.price_minor, currency: r.currency, message: r.message, active: r.active,
  answers: { sent: r.sent, accepted: r.accepted, rejected: r.rejected, noResponse: r.no_response, tooLate: r.too_late, notEligible: r.not_eligible },
});

export class OfferService {
  constructor(private readonly pool: Pool) {}

  async list(tenantId: string): Promise<Offer[]> {
    return withOrg(this.pool, tenantId, async (c) => (await c.query(`${SQL} where u.organization_id = $1 order by u.active desc, u.created_at desc`, [tenantId])).rows.map(toOffer));
  }

  async save(tenantId: string, userId: string | null, id: string | null, body: unknown): Promise<{ before: Offer | null; offer: Offer }> {
    const b = (body ?? {}) as Record<string, unknown>;
    const name = typeof b.name === "string" ? b.name.trim().slice(0, 80) : "";
    const message = typeof b.message === "string" ? b.message.trim() : "";
    if (!name) throw new FlowError("Give the offer a name.", 422, "offer-name");
    if (!message || message.length > 1000) throw new FlowError("Write the message, up to 1000 characters.", 422, "offer-message");
    if (typeof b.priceMinor !== "number" || !Number.isInteger(b.priceMinor) || b.priceMinor < 1 || b.priceMinor > 100_000_000) throw new FlowError("Give a price.", 422, "offer-price");
    const price = b.priceMinor;
    const variantId = typeof b.variantId === "string" && UUID.test(b.variantId) ? b.variantId : null;
    const trigger = b.triggerProductId === null || b.triggerProductId === undefined || b.triggerProductId === "" ? null : b.triggerProductId;
    if (!variantId || (trigger !== null && (typeof trigger !== "string" || !UUID.test(trigger)))) throw new FlowError("Choose the product to offer.", 422, "offer-product");
    return withOrg(this.pool, tenantId, async (c) => {
      const before = id ? await this.one(c, tenantId, id) : null;
      const known = await c.query<{ price_minor: number | null }>(
        `select v.price_minor from variants v join products p on p.id = v.product_id where v.organization_id = $1 and v.id = $2 and p.kind <> 'material'
            and ($3::uuid is null or exists (select 1 from products t where t.organization_id = $1 and t.id = $3))`, [tenantId, variantId, trigger]);
      if (!known.rowCount) throw new FlowError("Choose the product to offer.", 422, "offer-product");
      // A slip of the keyboard must not reach a customer as a dearer "offer".
      const usual = known.rows[0]!.price_minor;
      if (b.active !== false && usual !== null && usual > 0 && price > usual) throw new FlowError("Not above the product's own price.", 422, "offer-price");
      const values = [tenantId, name, trigger, variantId, b.priceMinor, message, b.active !== false];
      const saved = id
        ? await c.query<{ id: string }>("update upsell_offers set name = $2, trigger_product_id = $3, needs_product = $3::uuid is not null, variant_id = $4, price_minor = $5, message = $6, active = $7, updated_at = now() where organization_id = $1 and id = $8 returning id", [...values, id])
        : await c.query<{ id: string }>("insert into upsell_offers (organization_id, name, trigger_product_id, needs_product, variant_id, price_minor, message, active, created_by) values ($1, $2, $3, $3::uuid is not null, $4, $5, $6, $7, $8) returning id", [...values, userId]);
      return { before, offer: await this.one(c, tenantId, saved.rows[0]!.id) };
    });
  }

  async answers(tenantId: string, id: string): Promise<OfferAnswer[]> {
    return withOrg(this.pool, tenantId, async (c) =>
      (await c.query(
        `select a.*, o.order_number, o.currency from upsell_answers a join orders o on o.id = a.order_id
          where a.organization_id = $1 and a.offer_id = $2 order by a.sent_at desc limit 200`, [tenantId, uuidOr404(id, "Offer")])).rows.map((r) => ({
        id: r.id, orderId: r.order_id, orderNumber: r.order_number, runId: r.run_id, priceMinor: r.price_minor, currency: r.currency, result: r.result, sentAt: r.sent_at, answeredAt: r.answered_at,
      })));
  }

  private async one(c: PoolClient, tenantId: string, id: string): Promise<Offer> {
    const row = (await c.query(`${SQL} where u.organization_id = $1 and u.id = $2`, [tenantId, uuidOr404(id, "Offer")])).rows[0];
    if (!row) throw new FlowError("Offer not found.", 404, "flow-missing");
    return toOffer(row);
  }
}
