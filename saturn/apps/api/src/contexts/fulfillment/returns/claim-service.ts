import type { Pool, PoolClient } from "pg";

import { withOrg } from "../../../infrastructure/supabase/with-org";

/**
 * Claims against a courier (G17): what we ask for, what they answered. A
 * claim is a record a person follows; SATURN sends nothing to the courier and
 * books no money. Paid claims arrive as part of a courier payout.
 *
 *   open → sent → accepted | refused        open or sent → dropped
 */
export const CLAIM_TYPES = ["damaged", "lost", "false_delivered"] as const;
export type ClaimType = (typeof CLAIM_TYPES)[number];
/** "closed" is only on claims made before 2027-01-03. */
export type ClaimStatus = "open" | "sent" | "accepted" | "refused" | "dropped" | "closed";
export const CLAIM_STEPS = ["sent", "accepted", "refused", "dropped"] as const;
export type ClaimStep = (typeof CLAIM_STEPS)[number];
const FROM: Record<ClaimStep, readonly ClaimStatus[]> = {
  sent: ["open"],
  accepted: ["sent"],
  refused: ["sent"],
  dropped: ["open", "sent"],
};
const MAX_MINOR = 1_000_000_000_00;

export class ClaimError extends Error {
  constructor(
    message: string,
    readonly statusCode: 404 | 409 | 422,
    readonly code: string,
  ) {
    super(message);
    this.name = "ClaimError";
  }
}

export interface Claim {
  id: string;
  carrier: string;
  type: string;
  status: ClaimStatus;
  description: string;
  orderId: string | null;
  orderNumber: string | null;
  trackingNumber: string | null;
  returnId: string | null;
  claimedMinor: number | null;
  agreedMinor: number | null;
  currency: string | null;
  /** The courier's answer, or why the claim was dropped. */
  answer: string | null;
  createdBy: string | null;
  createdAt: Date;
  sentAt: Date | null;
  closedAt: Date | null;
}

/** A return with units the courier damaged, and no claim for it yet. */
export interface ClaimToOpen {
  returnId: string;
  orderId: string;
  orderNumber: string;
  carrier: string | null;
  units: number;
  inspectedAt: Date;
}

const SELECT = `
  select c.*, o.order_number, s.tracking_number, app_member_name(c.organization_id, c.created_by) as created_name
    from claims c
    left join orders o on o.id = c.order_id
    left join shipments s on s.id = c.shipment_id`;

const money = (v: unknown) => (v === null || v === undefined ? null : Number(v));

function toClaim(r: Record<string, unknown>): Claim {
  return {
    id: String(r.id),
    carrier: String(r.carrier),
    type: String(r.type),
    status: r.status as ClaimStatus,
    description: String(r.description),
    orderId: (r.order_id as string | null) ?? null,
    orderNumber: (r.order_number as string | null) ?? null,
    trackingNumber: (r.tracking_number as string | null) ?? null,
    returnId: (r.return_id as string | null) ?? null,
    claimedMinor: money(r.claimed_minor),
    agreedMinor: money(r.agreed_minor),
    currency: (r.currency as string | null) ?? null,
    answer: (r.answer as string | null) ?? null,
    createdBy: (r.created_name as string | null) ?? null,
    createdAt: r.created_at as Date,
    sentAt: (r.sent_at as Date | null) ?? null,
    closedAt: (r.closed_at as Date | null) ?? null,
  };
}

export class ClaimService {
  constructor(private readonly pool: Pool) {}

  async overview(tenantId: string): Promise<{ claims: Claim[]; toOpen: ClaimToOpen[] }> {
    return withOrg(this.pool, tenantId, async (c) => {
      const claims = await c.query(
        `${SELECT} where c.organization_id = $1
          order by case c.status when 'open' then 0 when 'sent' then 1 else 2 end, c.created_at desc, c.id limit 200`, [tenantId]);
      const toOpen = await c.query<{ return_id: string; order_id: string; order_number: string; carrier: string | null; units: number; at: Date }>(
        `select r.id as return_id, r.order_id, o.order_number, sum(i.quantity)::int as units, max(i.created_at) as at,
                (select s.carrier from shipments s where s.organization_id = r.organization_id and s.order_id = r.order_id
                  order by s.created_at desc limit 1) as carrier
           from return_inspections i
           join returns r on r.id = i.return_id
           join orders o on o.id = r.order_id
          where i.organization_id = $1 and i.cause = 'courier'
            and not exists (select 1 from claims c where c.organization_id = $1 and c.order_id = r.order_id and c.type = 'damaged'
                               and (c.return_id = r.id or c.status in ('open', 'sent') or (c.return_id is null and c.created_at > i.created_at)))
          group by r.id, r.organization_id, r.order_id, o.order_number
          order by at limit 100`, [tenantId]);
      return {
        claims: claims.rows.map(toClaim),
        toOpen: toOpen.rows.map((t) => ({
          returnId: t.return_id, orderId: t.order_id, orderNumber: t.order_number, carrier: t.carrier, units: t.units, inspectedAt: t.at,
        })),
      };
    });
  }

  /** The courier and the parcel come from the order; a claim can't name another one. */
  async create(
    tenantId: string,
    /** `orderId`: the order's id or its number. */
    input: { orderId: string; type: string; description: string; amountMinor: number | null; returnId: string | null },
    userId: string | null,
  ): Promise<Claim> {
    if (!(CLAIM_TYPES as readonly string[]).includes(input.type)) {
      throw new ClaimError(`type must be one of: ${CLAIM_TYPES.join(", ")}.`, 422, "claim-type");
    }
    const description = input.description.trim().slice(0, 2000);
    if (description.length < 3) throw new ClaimError("Write what happened.", 422, "claim-description");
    if (input.amountMinor !== null) checkAmount(input.amountMinor);
    const wanted = input.orderId.trim();
    return withOrg(this.pool, tenantId, async (c) => {
      const order = (await c.query<{ id: string; currency: string }>(
        `select id, currency from orders where organization_id = $1 and (id::text = $2 or order_number = any($3::text[]))
          order by id::text = $2 desc limit 1`,
        [tenantId, wanted, [wanted, wanted.startsWith("#") ? wanted.slice(1) : `#${wanted}`]])).rows[0];
      if (!order) throw new ClaimError("Order not found.", 404, "claim-order");
      const shipment = (await c.query<{ id: string; carrier: string }>(
        `select id, carrier from shipments where organization_id = $1 and order_id = $2 and status <> 'label_created' and status <> 'cancelled'
          order by created_at desc limit 1`, [tenantId, order.id])).rows[0];
      if (!shipment) throw new ClaimError("No parcel of this order was ever with a courier.", 409, "claim-no-parcel");
      if (input.returnId !== null) {
        const own = await c.query("select 1 from returns where organization_id = $1 and id::text = $2 and order_id = $3", [tenantId, input.returnId, order.id]);
        if (own.rows.length === 0) throw new ClaimError("This return belongs to another order.", 422, "claim-order");
      }
      const r = await c.query<{ id: string }>(
        `insert into claims (organization_id, carrier, shipment_id, type, status, description, order_id, return_id, claimed_minor, currency, created_by)
         values ($1, $2, $3, $4, 'open', $5, $6, $7, $8, $9, $10)
         on conflict (organization_id, order_id, type) where order_id is not null and status in ('open', 'sent') do nothing
         returning id`,
        [tenantId, shipment.carrier, shipment.id, input.type, description, order.id, input.returnId, input.amountMinor, order.currency, userId]);
      if (!r.rows[0]) throw new ClaimError("This order already has a running claim of this kind.", 409, "claim-exists");
      return this.one(c, tenantId, r.rows[0].id);
    });
  }

  /** Moves a claim one step. Each step asks for what makes it true. */
  async step(
    tenantId: string,
    id: string,
    input: { to: string; amountMinor: number | null; answer: string },
  ): Promise<{ before: Claim; claim: Claim }> {
    const to = input.to as ClaimStep;
    if (!CLAIM_STEPS.includes(to)) throw new ClaimError(`to must be one of: ${CLAIM_STEPS.join(", ")}.`, 422, "claim-step");
    const answer = input.answer.trim().slice(0, 1000);
    if ((to === "refused" || to === "dropped") && answer.length < 3) throw new ClaimError("Write the reason.", 422, "claim-reason");
    if (input.amountMinor !== null) checkAmount(input.amountMinor);
    return withOrg(this.pool, tenantId, async (c) => {
      await c.query("select 1 from claims where organization_id = $1 and id::text = $2 for update", [tenantId, id]);
      const before = await this.one(c, tenantId, id);
      if (!FROM[to].includes(before.status)) throw new ClaimError("The claim has moved on. Look at it again.", 409, "claim-moved");
      const claimed = to === "sent" ? input.amountMinor ?? before.claimedMinor : before.claimedMinor;
      if (to === "sent" && claimed === null) throw new ClaimError("Write how much you ask for.", 422, "claim-amount");
      if (to === "accepted" && input.amountMinor === null) throw new ClaimError("Write how much the courier agreed to pay.", 422, "claim-amount");
      await c.query(
        `update claims set status = $3, claimed_minor = $4, agreed_minor = $5, answer = coalesce(nullif($6, ''), answer),
                currency = coalesce(currency, (select default_currency from organizations where id = $1)),
                sent_at = case when $3 = 'sent' then now() else sent_at end,
                closed_at = case when $3 = 'sent' then null else now() end
          where organization_id = $1 and id = $2`,
        [tenantId, before.id, to, claimed, to === "accepted" ? input.amountMinor : null, answer]);
      return { before, claim: await this.one(c, tenantId, before.id) };
    });
  }

  private async one(c: PoolClient, tenantId: string, id: string): Promise<Claim> {
    const r = await c.query(`${SELECT} where c.organization_id = $1 and c.id::text = $2`, [tenantId, id]);
    if (!r.rows[0]) throw new ClaimError("Claim not found.", 404, "claim-not-found");
    return toClaim(r.rows[0]);
  }
}

function checkAmount(amountMinor: number): void {
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0 || amountMinor > MAX_MINOR) {
    throw new ClaimError("The amount must be more than zero.", 422, "claim-amount");
  }
}
