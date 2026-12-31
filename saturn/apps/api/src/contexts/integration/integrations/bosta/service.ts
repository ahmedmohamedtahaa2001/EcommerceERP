import { addressProblems, type AddressProblem, type OrderState } from "@saturn/domain";
import { openField, sealField } from "../../connections/vault";
import { withOrg } from "../../../../infrastructure/supabase/with-org";
import { randomBytes, timingSafeEqual } from "node:crypto";

import type { CarrierStatus } from "@saturn/integrations";
import { DomainError, normalizePhone } from "@saturn/shared";
import type { Pool, PoolClient } from "pg";

import type { OrderLifecycleService } from "../../../sales/orders/lifecycle-service";
import type { ShipmentStore } from "../../../fulfillment/shipments/types";
import { BostaApiError, BostaClient, type BostaDelivery } from "./client";
import { BOSTA_STATES, mayChangeStatus, orderTargetFor, pathTo } from "./status";
import type { TenantSyncLock } from "../../sync/tenant-lock";
import { runAsServer } from "../../../../infrastructure/supabase/request-context";
import {
  createDecision,
  createRequestKey,
  DECIDE_AFTER_MS,
  IN_FLIGHT_MS,
  type CreateRequestRecord,
  type CreateRequestStatus,
} from "./create-guard";
import { checkShipmentLinks, closeMatchConflicts, openMatchConflict } from "../../../fulfillment/shipments/link-check";
import type { ShipmentLinkMethod } from "../../../fulfillment/shipments/types";
import { hasLinkedShipment, openShopifyNumber } from "../../../sales/orders/custody-sql";
import { findMatch, HISTORICAL_DAYS, referenceNames, type MatchResult } from "./match";
import { codOutstanding } from "../../../finance/payments/collection-sql";
import { applySavedMoney, cashToAsk, checkParcelCash } from "../../../finance/payments/deposits";

export class BostaSettingsError extends DomainError {
  readonly statusCode = 422;
  constructor(message: string) {
    super("invalid-request", message);
  }
}

export class BostaInvalidTrackingError extends DomainError {
  readonly statusCode = 422;
  constructor() {
    super("bosta-invalid-tracking", "A Bosta tracking number is digits only.");
  }
}

export class BostaNotConnectedError extends DomainError {
  readonly statusCode = 404;
  constructor() {
    super("bosta-not-connected", "No Bosta account is connected.");
  }
}

export class BostaOrderNotFoundError extends DomainError {
  readonly statusCode = 404;
  constructor() {
    super("order-not-found", "Order not found.");
  }
}

/** A person's "send it again" that can't be accepted; the message says why. */
export class BostaResendRefusedError extends DomainError {
  readonly statusCode = 409;
}

export class BostaOrderCancelledError extends DomainError {
  readonly statusCode = 409;
  constructor() {
    super("order-cancelled", "This order is cancelled, so no delivery can be attached to it.");
  }
}

/** The parcel looks like another customer's: linked only when a person says so. */
export class BostaParcelMismatchError extends DomainError {
  readonly statusCode = 409;
  constructor(why: "order" | "phone") {
    super(why === "order" ? "bosta-parcel-other-order" : "bosta-parcel-other-phone",
      why === "order" ? "Bosta's reference on this parcel names another order." : "The phone on this parcel is not this customer's.");
  }
}

export class BostaTrackingTakenError extends DomainError {
  readonly statusCode = 409;
  constructor() {
    super(
      "bosta-tracking-linked-elsewhere",
      "That tracking number is already attached to another order.",
    );
  }
}

export interface BostaConnectionView {
  active: boolean;
  hasApiKey: boolean;
  /** Only filled for people who may change settings; it is pasted into Bosta's dashboard. */
  webhookSecret: string | null;
  lastSyncedAt: string | null;
  lastSyncError: string | null;
}

export type HistoryStatus = "not_started" | "running" | "partial" | "complete" | "failed";

/** What Bosta says about one order's parcel, next to the order. Nothing is saved. */
export interface BostaOrderCheck {
  orderId: string;
  orderNumber: string;
  orderStatus: string;
  trackingNumber: string | null;
  alreadyLinked: boolean;
  linkedElsewhere: boolean;
  result: "found" | "ambiguous" | "not_found" | "no_number" | "not_a_bosta_number";
  bosta: {
    state: string;
    status: CarrierStatus | null;
    outcome: "delivered" | "returned" | "cancelled" | "in_transit" | "manual_review";
    updatedAt: string | null;
    reference: string | null;
    codToCollectMinor: number | null;
  } | null;
}

export interface SyncSummary {
  checked: number;
  linked: number;
  updated: number;
  unmatched: number;
  /** Parcels a person must match: several possible orders, or a doubt. */
  conflicts: number;
  /** Parcels of old orders still marked as sent, waiting for a person. */
  toReview: number;
  /** Deliveries that could not be saved this time; they are tried again. */
  failed: number;
  /** True only when Bosta's list was read to its end. */
  historyComplete: boolean;
  /**
   * running: more to read next time. partial: Bosta repeated a page, so older
   * deliveries cannot be reached this way. failed: Bosta did not answer.
   */
  historyStatus: HistoryStatus;
  /** Set when another Bosta pass for this business was already running. */
  busy?: boolean;
}

/** Newest deliveries read on every sync (new ones and recent changes). */
const RECENT_PAGES = 4;
/** Pause between two pages, to stay under Bosta's rate limit. */
const PAGE_PAUSE_MS = 400;
/** Tracking numbers kept for another try. */
const UNSAVED_LIMIT = 100;
/** How long one sync may spend reading older deliveries. */
const HISTORY_BUDGET_MS = 60_000;
/** Numbers saved from Shopify looked up one by one per sync, for recent orders only. */
const LOOKUP_LIMIT = 20;

/**
 * True when a page has at least one delivery not read earlier in this run.
 * A full page of repeats means the paging stopped moving. Pure, for tests.
 */
export function pageBringsNew(
  deliveries: ReadonlyArray<{ trackingNumber: string }>,
  seen: ReadonlySet<string>,
): boolean {
  return deliveries.some((d) => !seen.has(d.trackingNumber));
}

export { referenceNames } from "./match";

const TERMINAL = [
  "delivered",
  "returned_to_sender",
  "cancelled",
  "lost_claim_required",
];
const REFRESH_LIMIT = 50;
/** Finished parcels asked about again in one run. */
const FINISHED_LIMIT = 10;

type ClientFactory = (
  apiKey: string,
) => Pick<BostaClient, "getDelivery" | "searchDeliveries" | "searchByReference" | "createDelivery" | "massAwb">;

const DOUBTFUL_PARCEL =
  "Bosta has a parcel that may be this order's. Link it in Bosta matching, or say on the Exceptions page that it isn't this order's.";

export interface ToShipRow {
  orderId: string;
  orderNumber: string;
  status: string;
  customerName: string | null;
  phone: string;
  governorateCode: string | null;
  city: string | null;
  /** What a courier would miss in the address; a warning only. */
  addressProblems: AddressProblem[];
  /** What the courier collects. */
  codMinor: number;
  /** The order's total, and what of it was paid before delivery (a deposit). */
  totalMinor: number;
  prepaidMinor: number;
  currency: string;
  items: number;
  trackingNumber: string | null;
  /** Bosta gave no clear answer to a request at this time: the parcel may exist. */
  unclearSince: Date | null;
  /** Shopify's tracking number that SATURN has no parcel for and nobody ruled out: it stops sending. */
  shopifyNumber: string | null;
  createdAt: Date;
}

interface FoundParcel {
  delivery: BostaDelivery;
  method: ShipmentLinkMethod;
}
interface ExistingParcels {
  /** By order id. */
  parcels: Map<string, FoundParcel>;
  /** Orders a parcel may belong to, but not certainly. */
  doubtful: Set<string>;
}

export interface BulkCreateResult {
  orderId: string;
  ok: boolean;
  trackingNumber?: string;
  error?: string;
  /** Bosta gave no clear answer: the parcel may exist. */
  unclear?: boolean;
  /** Somebody else is sending it right now; what comes of it is not known here. */
  busy?: boolean;
}

/**
 * Follows a business's Bosta deliveries: links each one to its order (by the
 * reference Bosta keeps, or by hand), records every status change on the
 * shipment, and moves the order along its normal steps so stock is handled
 * as if a person had done it.
 */
export class BostaService {
  constructor(
    private readonly pool: Pool,
    private readonly shipments: ShipmentStore,
    private readonly lifecycle: Pick<OrderLifecycleService, "transition">,
    private readonly clientFor: ClientFactory = (key) => new BostaClient(key),
    /**
     * One Bosta pass per business at a time, whoever starts it (the Bosta
     * timer, the whole-system sync's deliveries step, the manual button):
     * two passes at once could both record the same state and move the order
     * twice. Postgres advisory lock in production; none in unit tests.
     */
    private readonly tenantLock: TenantSyncLock = async (_tenantId, work) => work({ lost: () => false }),
    /** One "create delivery" per order at a time (double clicks, two tabs). Keyed by order id. */
    private readonly createLock: TenantSyncLock = async (_orderId, work) => work({ lost: () => false }),
  ) {}

  /**
   * Orders ready to hand to the courier (confirmed or allocated), oldest
   * first, with their Bosta tracking number once a delivery exists. The COD to
   * ask for is what is still outstanding, never cash already reported collected.
   */
  async toShip(tenantId: string, limit = 200, orderId: string | null = null): Promise<ToShipRow[]> {
    return withOrg(this.pool, tenantId, async (c) => {
      const { rows } = await c.query(
        `select o.id, o.order_number, o.status, o.currency, cu.full_name, cu.phone, a.governorate_code, a.city, a.id as address_id, a.line1, a.line2,
                coalesce((select sum(${codOutstanding("p")}) from payments p
                           where p.organization_id = o.organization_id and p.order_id = o.id
                             and p.method = 'cod' and p.status <> 'collected'), 0) as cod,
                o.total_minor,
                coalesce((select sum(p.prepaid_minor) from payments p
                           where p.organization_id = o.organization_id and p.order_id = o.id), 0) as prepaid,
                coalesce((select sum(ol.quantity) from order_lines ol where ol.order_id = o.id), 0) as items,
                (select s.tracking_number from shipments s
                  where s.organization_id = o.organization_id and s.order_id = o.id
                    and s.status <> 'cancelled'
                  order by s.created_at desc limit 1) as tracking,
                q.created_at as unclear_since,
                (select ${openShopifyNumber("o.organization_id", "o.id")}) as shopify_number,
                o.created_at
           from orders o
           left join customers cu on cu.id = o.customer_id
           left join addresses a on a.id = o.address_id
           left join shipment_requests q on q.organization_id = o.organization_id and q.order_id = o.id
                and q.status in ('pending', 'unknown')
          -- An unclear request stays here to be decided, also when its order was cancelled.
          where o.organization_id = $1 and (o.status in ('confirmed','allocated','label_created') or q.id is not null)
            and ($3::uuid is null or o.id = $3)
          order by (q.id is not null) desc, o.created_at asc
          limit $2`,
        [tenantId, limit, orderId],
      );
      return rows.map((r) => ({
        orderId: r.id,
        orderNumber: r.order_number,
        status: r.status,
        customerName: r.full_name,
        // Empty for warehouse roles, which may not read customers.
        phone: r.phone ?? "",
        governorateCode: r.governorate_code,
        city: r.city,
        addressProblems: r.address_id ? addressProblems({ governorateCode: r.governorate_code, city: r.city, line1: r.line1, line2: r.line2 }) : [],
        codMinor: Number(r.cod),
        totalMinor: Number(r.total_minor),
        prepaidMinor: Number(r.prepaid),
        currency: r.currency as string,
        items: Number(r.items),
        trackingNumber: r.tracking,
        unclearSince: r.unclear_since ?? null,
        shopifyNumber: r.tracking ? null : (r.shopify_number ?? null),
        createdAt: r.created_at,
      }));
    });
  }

  /**
   * Creates a Bosta delivery for each order, records the shipment, and moves
   * the order to label_created. One failure doesn't stop the others.
   */
  async createDeliveries(
    tenantId: string,
    orderIds: string[],
    actor: { type: "user" | "api_key"; id: string } | null,
    governorateName: (code: string | null) => string | null,
  ): Promise<BulkCreateResult[]> {
    const row = await this.connection(tenantId);
    if (!row || !row.active || row.api_key === "") throw new BostaNotConnectedError();
    const client = this.clientFor(row.api_key);
    // Look before sending: a parcel made by Bosta's own app, or by a request
    // whose answer was lost, is linked instead of made again. If Bosta can't
    // be asked, nothing is sent.
    let atBosta: ExistingParcels;
    try {
      atBosta = await this.parcelsAtBosta(tenantId, orderIds, client, "newest");
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      return orderIds.map((orderId) => ({ orderId, ok: false, error: `Nothing was sent: Bosta couldn't be checked first. ${why}` }));
    }
    const results: BulkCreateResult[] = [];
    let stopped = false;
    for (const orderId of orderIds) {
      if (stopped) {
        results.push({ orderId, ok: false, error: "Not sent: Bosta gave no clear answer for the order before this one." });
        continue;
      }
      const outcome = await this.createLock(orderId, () =>
        this.createOne(tenantId, orderId, client, actor, governorateName, atBosta),
      );
      const result = outcome ?? { orderId, ok: false, busy: true, error: "This order is being sent to Bosta right now." };
      results.push(result);
      // Going on would only make more orders unclear.
      if (result.unclear) stopped = true;
    }
    if (stopped) await checkShipmentLinks(this.pool, tenantId);
    return results;
  }

  /**
   * Parcels at Bosta that belong to these orders and that SATURN doesn't have
   * yet: from Bosta's newest deliveries, or by searching for each order's own
   * references. Links nothing. An empty answer is not proof: Bosta doesn't say
   * how soon a new parcel can be found.
   */
  private parcelsAtBosta(tenantId: string, orderIds: string[], client: ReturnType<ClientFactory>, by: "newest" | "reference"): Promise<ExistingParcels> {
    // As the server: a warehouse role may not read the phones compared here.
    return runAsServer(() => this.readParcelsAtBosta(tenantId, orderIds, client, by));
  }

  private async readParcelsAtBosta(tenantId: string, orderIds: string[], client: ReturnType<ClientFactory>, by: "newest" | "reference"): Promise<ExistingParcels> {
    const found: ExistingParcels = { parcels: new Map(), doubtful: new Set() };
    const clues = await withOrg(this.pool, tenantId, async (c) =>
      (await c.query<{ name: string | null; phone: string | null; tracking: string | null }>(
        `select unnest(array[o.order_number, o.previous_order_number, i.shopify_order_name]) as name, cu.phone, i.tracking_number as tracking
           from orders o
           left join customers cu on cu.id = o.customer_id
           left join shopify_order_imports i on i.organization_id = o.organization_id and i.order_id = o.id
          where o.organization_id = $1 and o.id = any($2::uuid[])`,
        [tenantId, orderIds],
      )).rows);
    const names = new Set(clues.flatMap((c) => (c.name ? referenceNames(c.name) : [])));
    const phones = new Set(clues.map((c) => c.phone));
    const numbers = new Set(clues.map((c) => c.tracking));
    const samePhone = (raw: string | null | undefined) => {
      try {
        return raw ? phones.has(normalizePhone(raw)) : false;
      } catch {
        return false;
      }
    };
    const wanted = new Set(orderIds);
    const seen = new Set<string>();
    const collect = async (deliveries: BostaDelivery[]) => {
      for (const d of deliveries) {
        if (seen.has(d.trackingNumber)) continue;
        seen.add(d.trackingNumber);
        const near = numbers.has(d.trackingNumber) || samePhone(d.receiverPhone)
          || (d.businessReference ? referenceNames(d.businessReference).some((n) => names.has(n)) : false);
        if (!near || BOSTA_STATES[d.stateCode] === "cancelled") continue;
        if (await this.shipments.getByTrackingNumber(tenantId, d.trackingNumber)) continue;
        const match = await this.matchOrder(tenantId, d);
        if (match.kind === "match" && wanted.has(match.orderId)) {
          found.parcels.set(match.orderId, { delivery: d, method: match.method });
        } else if (match.kind === "conflict") {
          const parcel = { trackingNumber: d.trackingNumber, reason: match.reason };
          await openMatchConflict(this.pool, tenantId, match.orderIds, parcel);
          const asked = match.orderIds.filter((id) => wanted.has(id));
          // It stops these orders, so there must be an open question to answer.
          for (const id of await openMatchConflict(this.pool, tenantId, asked, parcel, { untilRuledOut: true })) found.doubtful.add(id);
        }
      }
    };
    if (by === "reference") {
      for (const name of new Set(clues.flatMap((c) => (c.name ? [c.name] : [])))) await collect(await client.searchByReference(name));
      return found;
    }
    for (let page = 1; page <= RECENT_PAGES; page++) {
      if (page > 1) await new Promise((r) => setTimeout(r, PAGE_PAUSE_MS));
      const deliveries = await client.searchDeliveries(page);
      if (!pageBringsNew(deliveries, seen)) break;
      await collect(deliveries);
    }
    return found;
  }

  /**
   * Sends one order to Bosta, at most once. The per-order lock only keeps
   * double clicks apart; what counts is `claimCreate`, one transaction that
   * checks everything again and records the request before it is sent.
   */
  private async createOne(
    tenantId: string,
    orderId: string,
    client: ReturnType<ClientFactory>,
    actor: { type: "user" | "api_key"; id: string } | null,
    governorateName: (code: string | null) => string | null,
    atBosta: ExistingParcels,
  ): Promise<BulkCreateResult> {
    try {
      const already = atBosta.parcels.get(orderId);
      if (already) {
        const trackingNumber = await this.linkExisting(tenantId, orderId, already);
        return { orderId, ok: true, trackingNumber };
      }
      if (atBosta.doubtful.has(orderId)) {
        return { orderId, ok: false, error: DOUBTFUL_PARCEL };
      }
      // Read now, not when the batch started: the order may have changed since.
      const order = (await this.toShip(tenantId, 1, orderId))[0];
      if (!order) return { orderId, ok: false, error: "Order isn't confirmed or ready to ship." };
      if (order.trackingNumber) return { orderId, ok: true, trackingNumber: order.trackingNumber };
      const address = await withOrg(this.pool, tenantId, async (c) =>
        (await c.query<{ line1: string; line2: string | null }>(
          `select a.line1, a.line2 from orders o
             join addresses a on a.id = o.address_id where o.organization_id = $1 and o.id = $2`,
          [tenantId, orderId],
        )).rows[0],
      );
      const city = governorateName(order.governorateCode) ?? order.city;
      if (!address || !city) return { orderId, ok: false, error: "The order has no complete address." };

      // Asked by its own reference, right before sending.
      let byReference: ExistingParcels;
      try {
        byReference = await this.parcelsAtBosta(tenantId, [orderId], client, "reference");
      } catch (error) {
        return { orderId, ok: false, error: `Nothing was sent: Bosta couldn't be checked first. ${(error as Error).message}` };
      }
      const found = byReference.parcels.get(orderId);
      if (found) return { orderId, ok: true, trackingNumber: await this.linkExisting(tenantId, orderId, found) };

      const claim = await this.claimCreate(tenantId, orderId);
      if (claim.kind === "exists") return { orderId, ok: true, trackingNumber: claim.trackingNumber };
      if (claim.kind === "refused") return { orderId, ok: false, error: claim.why };
      let delivery: { id: string; trackingNumber: string };
      if (claim.kind === "reuse") {
        delivery = claim.delivery;
      } else {
        const [first, ...rest] = (order.customerName ?? "Customer").trim().split(/\s+/);
        try {
          delivery = await client.createDelivery({
            businessReference: order.orderNumber,
            uniqueBusinessReference: claim.uniqueReference,
            receiverFirstName: first ?? "Customer",
            receiverLastName: rest.join(" "),
            receiverPhone: order.phone,
            city,
            firstLine: address.line1.length > 5 ? address.line1 : `${address.line1} - ${order.city ?? city}`,
            ...(address.line2 ? { secondLine: address.line2 } : {}),
            ...(order.city && order.city !== city ? { districtName: order.city } : {}),
            // Read under the lock that allowed this request, not with the order above.
            codAmount: claim.codMinor / 100,
            itemsCount: Math.max(1, order.items),
            description: `Order ${order.orderNumber}`,
          });
        } catch (error) {
          // Only a clear refusal means "no parcel", and only on a first try:
          // after an unclear one it may mean "I already have this reference".
          const refused = error instanceof BostaApiError && !error.outcomeUnknown && !claim.again;
          await this.finishCreateRequest(tenantId, claim.requestId, refused ? "failed" : "unknown", null);
          if (refused) throw error;
          return {
            orderId, ok: false, unclear: true,
            error: `Bosta gave no clear answer (${(error as Error).message}), so the parcel may exist. It won't be sent again until it's found or someone decides. Reference: ${order.orderNumber}.`,
          };
        }
        await this.finishCreateRequest(tenantId, claim.requestId, "succeeded", delivery);
      }
      await this.recordCreated(tenantId, orderId, delivery);
      if (order.status === "confirmed") {
        await this.lifecycle.transition(tenantId, orderId, "allocated", actor, "Sent to Bosta");
      }
      if (order.status !== "label_created") {
        await this.lifecycle.transition(tenantId, orderId, "label_created", actor, `Bosta ${delivery.trackingNumber}`);
      }
      return { orderId, ok: true, trackingNumber: delivery.trackingNumber };
    } catch (error) {
      return { orderId, ok: false, error: (error as Error).message };
    }
  }

  /** Links a parcel Bosta already has to its order; returns its number. */
  private async linkExisting(tenantId: string, orderId: string, parcel: FoundParcel): Promise<string> {
    const { delivery, method } = parcel;
    await runAsServer(async () => {
      const { shipment } = await this.shipmentFor(tenantId, orderId, delivery, method);
      await this.apply(tenantId, shipment.id, delivery, delivery.updatedAt ?? new Date());
      await checkShipmentLinks(this.pool, tenantId);
    });
    return delivery.trackingNumber;
  }

  /** The shipment of a parcel Bosta just made; the sync may have linked it a moment earlier. */
  private async recordCreated(tenantId: string, orderId: string, delivery: { id: string; trackingNumber: string }): Promise<void> {
    try {
      await this.shipments.create(tenantId, {
        orderId,
        sequence: await this.nextSequence(tenantId, orderId),
        carrier: "bosta",
        carrierShipmentId: delivery.id,
        trackingNumber: delivery.trackingNumber,
        status: "label_created",
        serviceLevel: null,
        labelUrl: null,
        linkMethod: "created",
      });
    } catch (error) {
      const linked = await this.shipments.getByTrackingNumber(tenantId, delivery.trackingNumber);
      if (linked?.orderId !== orderId) throw error;
    }
  }

  /**
   * The one place that allows a request to Bosta. Under a lock on the order's
   * row, in one transaction: checks its state, its parcels and its last
   * request, and saves the new request as "pending". Two servers, a lost
   * lock or a restart can't both get "send"; a unique index backs this up.
   * The cash to collect is read under the same lock, so a deposit saved a
   * moment earlier counts and one saved later finds the request.
   */
  private async claimCreate(tenantId: string, orderId: string): Promise<
    | { kind: "send"; requestId: string; uniqueReference: string; again: boolean; codMinor: number }
    | { kind: "reuse"; delivery: { id: string; trackingNumber: string } }
    | { kind: "exists"; trackingNumber: string }
    | { kind: "refused"; why: string }
  > {
    return runAsServer(() =>
      withOrg(this.pool, tenantId, async (c) => {
        const order = (await c.query<{ status: string; order_number: string }>(
          `select status, order_number from orders where organization_id = $1 and id = $2 for update`, [tenantId, orderId])).rows[0];
        if (!order || !["confirmed", "allocated", "label_created"].includes(order.status)) {
          return { kind: "refused", why: "Order isn't confirmed or ready to ship." };
        }
        // Both sides lock the order, so a parcel and a cancellation can't pass each other.
        const cancelling = await c.query(
          "select 1 from order_cancellations where organization_id = $1 and order_id = $2 and status in ('waiting_approval', 'blocked', 'authorized')", [tenantId, orderId]);
        if (cancelling.rowCount) return { kind: "refused", why: "A cancellation of this order is waiting. Close it first, or say that the order goes on." };
        const parcels = (await c.query<{ tracking_number: string; status: string }>(
          `select tracking_number, status from shipments
            where organization_id = $1 and order_id = $2 and nullif(btrim(tracking_number), '') is not null`, [tenantId, orderId])).rows;
        // A parcel cancelled at the courier doesn't stand in the way of a new one.
        const live = parcels.find((p) => p.status !== "cancelled");
        if (live) return { kind: "exists", trackingNumber: live.tracking_number };

        const last = await this.lastCreateRequest(c, tenantId, createRequestKey(orderId));
        const cancelled = last?.status === "succeeded" && parcels.some((p) => p.tracking_number === last.delivery?.trackingNumber);
        if (cancelled && last.matched) {
          // Bosta never said that this parcel was the answer to our request;
          // another one may exist. The question is open again, for a person.
          await c.query(
            `update shipment_requests set status = 'unknown', response_body = null
              where organization_id = $1 and idempotency_key = $2 and id = $3`,
            [tenantId, createRequestKey(orderId), last.id]);
          return {
            kind: "refused",
            why: `The parcel found for this order was cancelled, but the first request to Bosta never got an answer, so another parcel may exist. Look for reference ${order.order_number} at Bosta, then decide on the To ship page.`,
          };
        }
        const decision = createDecision(cancelled ? null : last, new Date());
        if (decision.kind === "reuse") return decision;
        if (decision.kind === "in_flight") return { kind: "refused", why: "This order is being sent to Bosta right now." };
        if (decision.kind === "unclear") {
          return {
            kind: "refused",
            why: `An earlier request to Bosta got no clear answer, so the parcel may exist. Look for reference ${order.order_number} at Bosta, then decide on the To ship page.`,
          };
        }
        {
          const doubt = (await c.query<{ tracking: string | null; conflict: boolean }>(
            `select (select ${openShopifyNumber("$1", "$2")}) as tracking,
                    exists (select 1 from exceptions x where x.organization_id = $1 and x.order_id = $2
                              and x.status = 'open' and x.reason_code = 'SHIPMENT_MATCH_CONFLICT') as conflict`,
            [tenantId, orderId])).rows[0]!;
          if (doubt.tracking) return { kind: "refused", why: `Shopify already shows tracking number ${doubt.tracking} for this order. Link it, or say on the To ship page that there is no parcel.` };
          if (doubt.conflict) return { kind: "refused", why: DOUBTFUL_PARCEL };
        }
        // No parcel can exist now, also not one that was cancelled or ruled out:
        // what was paid meanwhile comes off before the amount is read.
        await applySavedMoney(c, tenantId, orderId);
        const cash = await cashToAsk(c, tenantId, orderId);
        if (cash.kind === "refused") return cash;
        // A new reference only after a parcel that Bosta itself reports as
        // cancelled; every other try repeats the last one.
        const uniqueReference = `SATURN-${orderId}-${parcels.length + 1}`;
        const { rows } = await c.query<{ id: string; again: boolean }>(
          `insert into shipment_requests (organization_id, idempotency_key, order_id, status, unique_reference)
           values ($1, $2, $3, 'pending', $4)
           returning id, exists (select 1 from shipment_requests q where q.organization_id = $1 and q.idempotency_key = $2
                                   and q.status in ('released', 'superseded')
                                   and coalesce(q.unique_reference, $4) = $4) as again`,
          [tenantId, createRequestKey(orderId), orderId, uniqueReference]);
        return { kind: "send", requestId: rows[0]!.id, uniqueReference, again: rows[0]!.again, codMinor: cash.codMinor };
      }),
    );
  }

  private async lastCreateRequest(c: PoolClient, tenantId: string, key: string): Promise<(CreateRequestRecord & { id: string }) | null> {
    const r = await c.query<{ id: string; status: CreateRequestStatus; created_at: Date; response_body: string | null }>(
      // An open request decides, whatever came after it.
      `select id, status, created_at, response_body from shipment_requests
        where organization_id = $1 and idempotency_key = $2 and status <> 'superseded'
        order by (status in ('pending', 'unknown')) desc, created_at desc limit 1`,
      [tenantId, key],
    );
    const row = r.rows[0];
    if (!row) return null;
    let delivery: CreateRequestRecord["delivery"] = null;
    let matched = false;
    try {
      const parsed = row.response_body
        ? (JSON.parse(row.response_body) as { id?: unknown; trackingNumber?: unknown; matched?: unknown }) : null;
      matched = parsed?.matched === true;
      if (parsed && typeof parsed.id === "string" && typeof parsed.trackingNumber === "string") {
        delivery = { id: parsed.id, trackingNumber: parsed.trackingNumber };
      }
    } catch {
      delivery = null;
    }
    return { id: row.id, status: row.status, createdAt: row.created_at, delivery, matched };
  }

  /* The request record is SATURN's own bookkeeping, written as the server
     (the person was already authorized by the route). */
  private async finishCreateRequest(
    tenantId: string,
    id: string,
    status: "succeeded" | "failed" | "unknown",
    delivery: { id: string; trackingNumber: string } | null,
  ): Promise<void> {
    await runAsServer(() =>
      withOrg(this.pool, tenantId, (c) =>
        c.query(
          `update shipment_requests set status = $3, response_body = $4
            where organization_id = $1 and id = $2 and (status in ('pending', 'unknown') or $3 = 'succeeded')`,
          [tenantId, id, status, delivery ? JSON.stringify(delivery) : null],
        ),
      ),
    );
  }

  /**
   * A parcel that can be the one of an unclear request was found. It is only
   * matched, not named by Bosta's own answer, so it is marked as such. Not used:
   * a parcel of unknown age (a webhook doesn't say) or older than the request,
   * a cancelled one, and a request that is still waiting for its answer.
   */
  private async settleCreateRequest(tenantId: string, orderId: string, delivery: BostaDelivery): Promise<void> {
    if (!delivery.createdAt || BOSTA_STATES[delivery.stateCode] === "cancelled") return;
    await runAsServer(() =>
      withOrg(this.pool, tenantId, (c) =>
        c.query(
          `update shipment_requests set status = 'succeeded', response_body = $3
            where organization_id = $1 and idempotency_key = $2 and status in ('pending', 'unknown')
              and (status = 'unknown' or created_at < now() - make_interval(secs => $5))
              and $4::timestamptz >= created_at - interval '5 minutes'`,
          [tenantId, createRequestKey(orderId),
            JSON.stringify({ id: delivery.id, trackingNumber: delivery.trackingNumber, matched: true }), delivery.createdAt, IN_FLIGHT_MS / 1000],
        ),
      ),
    );
  }

  /** Asks Bosta again about an order with an unclear request, and links its parcel if it is there. */
  async recheckCreate(tenantId: string, orderId: string): Promise<{ trackingNumber: string | null; doubtful: boolean }> {
    const row = await this.connection(tenantId);
    if (!row || !row.active || row.api_key === "") throw new BostaNotConnectedError();
    const client = this.clientFor(row.api_key);
    let doubtful = false;
    for (const by of ["reference", "newest"] as const) {
      const atBosta = await this.parcelsAtBosta(tenantId, [orderId], client, by);
      const parcel = atBosta.parcels.get(orderId);
      if (parcel) return { trackingNumber: await this.linkExisting(tenantId, orderId, parcel), doubtful: false };
      doubtful ||= atBosta.doubtful.has(orderId);
    }
    // A parcel that was linked earlier may be the answer.
    const linked = await withOrg(this.pool, tenantId, async (c) =>
      (await c.query<{ tracking_number: string }>(
        `select tracking_number from shipments
          where organization_id = $1 and order_id = $2 and carrier = 'bosta' and status <> 'cancelled' and tracking_number is not null
          order by created_at desc limit 3`, [tenantId, orderId])).rows);
    for (const { tracking_number } of linked) {
      try {
        await this.settleCreateRequest(tenantId, orderId, await client.getDelivery(tracking_number));
      } catch (error) {
        // Bosta doesn't know this number (another account, a wrong link): it answers nothing.
        if (error instanceof BostaApiError && error.refused) continue;
        throw error;
      }
      if (!(await this.undecided(tenantId, orderId))?.since) {
        await runAsServer(() => checkShipmentLinks(this.pool, tenantId));
        return { trackingNumber: tracking_number, doubtful: false };
      }
    }
    return { trackingNumber: null, doubtful };
  }

  /** What is still open about an order's parcel: an unclear request, a live parcel, a number from Shopify. */
  private async undecided(tenantId: string, orderId: string) {
    return withOrg(this.pool, tenantId, async (c) =>
      (await c.query<{ since: Date | null; tracking: string | null; shopify: string | null; status: string }>(
        `select o.status,
                (select max(q.created_at) from shipment_requests q
                  where q.organization_id = $1 and q.order_id = o.id and q.status in ('pending', 'unknown')) as since,
                (select s.tracking_number from shipments s where s.organization_id = $1 and s.order_id = o.id
                    and s.status <> 'cancelled' and s.tracking_number is not null limit 1) as tracking,
                (select ${openShopifyNumber("$1", "o.id")}) as shopify
           from orders o where o.organization_id = $1 and o.id = $2`, [tenantId, orderId])).rows[0]);
  }

  /**
   * A person looked at Bosta and says the unclear request made no parcel (or
   * that Shopify's number is not one). The question is closed; without a
   * linked parcel the order may be sent once more. Bosta is asked again first,
   * and a parcel found then is linked instead.
   */
  async allowResend(tenantId: string, orderId: string, userId: string): Promise<void> {
    const order = await this.undecided(tenantId, orderId);
    if (!order) throw new BostaOrderNotFoundError();
    if (!order.since) {
      if (order.tracking) throw new BostaResendRefusedError("bosta-parcel-exists", `This order already has parcel ${order.tracking}.`);
      if (!order.shopify) throw new BostaResendRefusedError("bosta-nothing-to-decide", "Nothing is unclear about this order. Send it as usual.");
    }
    if (order.since && Date.now() - order.since.getTime() < DECIDE_AFTER_MS) {
      throw new BostaResendRefusedError("bosta-too-early", "Bosta may still list the parcel. Decide 30 minutes after it was sent.");
    }
    const again = await this.recheckCreate(tenantId, orderId);
    if (again.trackingNumber) {
      throw new BostaResendRefusedError("bosta-parcel-exists", `Bosta has parcel ${again.trackingNumber} for this order; it is linked now.`);
    }
    // Nothing is sent for a cancelled order, so there the question can be closed.
    if (again.doubtful && order.status !== "cancelled") {
      throw new BostaResendRefusedError("bosta-parcel-doubtful", DOUBTFUL_PARCEL);
    }
    if (order.shopify && order.status !== "cancelled" && (await this.numberIsLive(tenantId, orderId, order.shopify))) {
      throw new BostaResendRefusedError("bosta-parcel-doubtful", `Bosta has, or may have, parcel ${order.shopify}. ${DOUBTFUL_PARCEL}`);
    }
    // The number the person ruled out; another one that arrives later counts again.
    const decided = order.shopify ? JSON.stringify({ dismissed: order.shopify }) : null;
    await runAsServer(async () => {
      await withOrg(this.pool, tenantId, async (c) => {
        await c.query(`select 1 from orders where organization_id = $1 and id = $2 for update`, [tenantId, orderId]);
        const open = await c.query(
          `update shipment_requests set status = 'released', decided_by = $3, decided_at = now(), response_body = $5
            where organization_id = $1 and idempotency_key = $2 and status in ('pending', 'unknown')
              and created_at <= now() - make_interval(secs => $4)`,
          [tenantId, createRequestKey(orderId), userId, DECIDE_AFTER_MS / 1000, decided]);
        if (!open.rowCount) {
          // No request of ours: the doubt was a number from Shopify. 'none' says nothing was sent.
          await c.query(
            `insert into shipment_requests (organization_id, idempotency_key, order_id, status, unique_reference, decided_by, decided_at, response_body)
             select $1, $2, $3, 'released', 'none', $4, now(), $5
              where not exists (select 1 from shipment_requests where organization_id = $1 and idempotency_key = $2 and status in ('pending', 'unknown'))`,
            [tenantId, createRequestKey(orderId), orderId, userId, decided]);
        }
      });
      await checkShipmentLinks(this.pool, tenantId);
    });
  }

  /**
   * Whether Bosta has, or may have, a live parcel with the number that Shopify
   * shows. A search by reference can miss it, so the number itself is asked
   * for. Only a clear "not found" or a cancelled parcel says no. Anything else
   * stops the order until it is linked or someone says it isn't this order's.
   */
  private async numberIsLive(tenantId: string, orderId: string, trackingNumber: string): Promise<boolean> {
    // Another courier's number: Bosta's are digits only.
    if (!/^[0-9]{6,20}$/.test(trackingNumber.trim())) return false;
    const row = await this.connection(tenantId);
    if (!row) throw new BostaNotConnectedError();
    try {
      const parcel = await this.clientFor(row.api_key).getDelivery(trackingNumber);
      if (BOSTA_STATES[parcel.stateCode] === "cancelled") return false;
    } catch (error) {
      if (!(error instanceof BostaApiError)) throw error;
      if (error.code === "bosta-not-found") return false;
      // Bosta is down or the key is wrong: nothing to decide yet, try again later.
      if (!error.refused) throw error;
    }
    const open = await openMatchConflict(this.pool, tenantId, [orderId], { trackingNumber, reason: "shopify-number" }, { untilRuledOut: true });
    return open.length > 0;
  }

  /** One PDF with the airway bills of the given tracking numbers (max 50). */
  async labels(tenantId: string, trackingNumbers: string[], lang: "ar" | "en"): Promise<Buffer> {
    const row = await this.connection(tenantId);
    if (!row || !row.active || row.api_key === "") throw new BostaNotConnectedError();
    return this.clientFor(row.api_key).massAwb(trackingNumbers, lang);
  }

  private async connection(tenantId: string) {
    return withOrg(this.pool, tenantId, async (client) => {
      const r = await client.query<{
        api_key: string;
        webhook_secret: string;
        active: boolean;
        last_synced_at: Date | null;
        last_sync_error: string | null;
        history_page: number;
        history_status: HistoryStatus;
        history_unsaved: string[];
      }>(
        `select api_key, webhook_secret, active, last_synced_at, last_sync_error,
                history_page, history_status, history_unsaved
           from bosta_connections where organization_id = $1`,
        [tenantId],
      );
      const row = r.rows[0];
      return row
        ? { ...row, api_key: openField(row.api_key), webhook_secret: openField(row.webhook_secret) }
        : null;
    });
  }

  async getConnection(
    tenantId: string,
    revealSecret: boolean,
  ): Promise<BostaConnectionView | null> {
    const row = await this.connection(tenantId);
    if (!row) return null;
    return {
      active: row.active,
      hasApiKey: row.api_key !== "",
      webhookSecret: revealSecret ? row.webhook_secret : null,
      lastSyncedAt: row.last_synced_at?.toISOString() ?? null,
      lastSyncError: row.last_sync_error,
    };
  }

  /**
   * Links the account. A new key is checked with Bosta before it is saved,
   * so a mistyped key is caught here rather than at the first sync.
   */
  async saveConnection(
    tenantId: string,
    input: { apiKey?: unknown; active?: unknown },
  ): Promise<void> {
    const apiKey = typeof input.apiKey === "string" ? input.apiKey.trim() : "";
    if (input.active !== undefined && typeof input.active !== "boolean") {
      throw new BostaSettingsError("active must be true or false.");
    }
    const existing = await this.connection(tenantId);
    if (!existing && apiKey === "") {
      throw new BostaSettingsError("The Bosta API key is required.");
    }
    if (apiKey !== "") {
      await this.clientFor(apiKey).searchDeliveries(1, 1);
    }
    const active = (input.active as boolean | undefined) ?? true;
    await withOrg(this.pool, tenantId, async (client) => {
      if (!existing) {
        await client.query(
          `insert into bosta_connections (organization_id, api_key, webhook_secret, active)
           values ($1, $2, $3, $4)`,
          [tenantId, sealField(apiKey), sealField(randomBytes(24).toString("hex")), active],
        );
      } else {
        await client.query(
          `update bosta_connections
              set api_key = case when $2 = '' then api_key else $2 end,
                  active = $3, updated_at = now()
            where organization_id = $1`,
          [tenantId, sealField(apiKey), active],
        );
      }
    });
  }

  async deleteConnection(tenantId: string): Promise<boolean> {
    return withOrg(this.pool, tenantId, async (client) => {
      const r = await client.query(
        `delete from bosta_connections where organization_id = $1`,
        [tenantId],
      );
      return (r.rowCount ?? 0) > 0;
    });
  }

  /** Which order a parcel belongs to, from every clue it carries (see match.ts). */
  private async matchOrder(tenantId: string, delivery: BostaDelivery): Promise<MatchResult> {
    return withOrg(this.pool, tenantId, (client) => findMatch(client, tenantId, delivery));
  }

  /**
   * Links a parcel SATURN has no shipment for, or records why it can't.
   * Returns null when nothing was linked.
   */
  private async linkNew(tenantId: string, delivery: BostaDelivery, summary?: SyncSummary) {
    const match = await this.matchOrder(tenantId, delivery);
    if (match.kind === "match") {
      const { shipment } = await this.shipmentFor(tenantId, match.orderId, delivery, match.method);
      await closeMatchConflicts(this.pool, tenantId, delivery.trackingNumber);
      if (summary) summary.linked++;
      return shipment;
    }
    if (match.kind === "conflict") {
      await openMatchConflict(this.pool, tenantId, match.orderIds, { trackingNumber: delivery.trackingNumber, reason: match.reason });
      if (summary) summary.conflicts++;
    } else if (match.kind === "historical") {
      if (summary) summary.toReview++;
    } else if (summary) summary.unmatched++;
    return null;
  }

  private async nextSequence(
    tenantId: string,
    orderId: string,
  ): Promise<number> {
    const existing = await this.shipments.list(tenantId, { orderId });
    return existing.reduce((max, s) => Math.max(max, s.sequence), 0) + 1;
  }

  /**
   * Records Bosta's current state on the shipment (only when it changed) and
   * moves the order to match. Returns whether anything changed.
   */
  private async apply(
    tenantId: string,
    shipmentId: string,
    delivery: Pick<BostaDelivery, "stateCode" | "stateValue">,
    occurredAt: Date,
  ): Promise<boolean> {
    const shipment = await this.shipments.getById(tenantId, shipmentId);
    if (!shipment) return false;
    const status = BOSTA_STATES[delivery.stateCode];
    const lastEvents = await this.shipments.listEvents(tenantId, shipmentId);
    const last = lastEvents[lastEvents.length - 1];
    if (last && last.carrierStatus === String(delivery.stateCode)) {
      // Nothing new from Bosta, but an earlier run may have stopped between
      // saving the update and moving the order: finish that.
      // It may also have stopped before the parcel itself was moved: finish
      // that first, by the same rules, or the parcel shows the old state for good.
      const now = shipment.status as CarrierStatus;
      const newestBefore = lastEvents.slice(0, -1).reduce<Date | null>(
        (newest, e) => (newest === null || e.occurredAt.getTime() > newest.getTime() ? e.occurredAt : newest), null);
      if (status && status !== now && mayChangeStatus({ current: now, next: status, occurredAt: last.occurredAt, newestRecordedAt: newestBefore })) {
        await this.shipments.updateStatus(tenantId, shipmentId, status);
        await this.advanceOrder(tenantId, shipment, status, delivery.stateValue, last.occurredAt);
        return true;
      }
      return this.advanceOrder(tenantId, shipment, now, delivery.stateValue, last.occurredAt);
    }

    await this.shipments.addEvent(tenantId, shipmentId, {
      carrierStatus: String(delivery.stateCode),
      status: status ?? shipment.status,
      occurredAt,
      description: delivery.stateValue,
      raw: JSON.stringify({
        code: delivery.stateCode,
        value: delivery.stateValue,
      }),
    });
    if (!status) return true;
    // Late or replayed updates stay in the history but don't move anything.
    const newestRecordedAt = lastEvents.reduce<Date | null>(
      (newest, e) => (newest === null || e.occurredAt.getTime() > newest.getTime() ? e.occurredAt : newest),
      null,
    );
    if (!mayChangeStatus({ current: shipment.status as CarrierStatus, next: status, occurredAt, newestRecordedAt })) return true;
    if (status !== shipment.status) {
      await this.shipments.updateStatus(tenantId, shipmentId, status);
    }

    await this.advanceOrder(tenantId, shipment, status, delivery.stateValue, occurredAt);
    return true;
  }

  /**
   * Takes the order to where its parcel is, through every allowed step. Only
   * the newest parcel that still counts decides: an older one that came back
   * must not undo a later attempt. Returns whether the order moved.
   */
  private async advanceOrder(
    tenantId: string,
    shipment: { id: string; orderId: string },
    status: CarrierStatus,
    stateValue: string,
    occurredAt: Date,
  ): Promise<boolean> {
    const target = orderTargetFor(status);
    if (!target) return false;
    const current = await withOrg(this.pool, tenantId, async (client) => {
      const r = await client.query<{ status: OrderState; newest: string | null; historical: boolean }>(
        // Linked by the sync when the order was already old: a person decides
        // (link-check.ts asks). A parcel linked in time, or by a person, is followed.
        `select o.status,
                coalesce((select l.created_at > o.created_at + make_interval(days => $4)
                             and coalesce(l.link_method, '') not in ('manual', 'created')
                             -- Sent from SATURN by a person, though the answer got lost.
                             and not exists (select 1 from shipment_requests q where q.organization_id = $1
                                              and q.idempotency_key = $5 and q.status <> 'failed')
                            from shipments l where l.organization_id = $1 and l.id = $3), false) as historical,
                (select s.id from shipments s where s.organization_id = $1 and s.order_id = o.id and s.status <> 'cancelled'
                  order by s.sequence desc, s.created_at desc limit 1) as newest
           from orders o where o.organization_id = $1 and o.id = $2`,
        [tenantId, shipment.orderId, shipment.id, HISTORICAL_DAYS, createRequestKey(shipment.orderId)],
      );
      return r.rows[0] ?? null;
    });
    if (!current || current.historical || (current.newest !== null && current.newest !== shipment.id)) return false;
    // The state machine walks every step up to Bosta's state; only the last
    // one is what Bosta reported. The ones before it (e.g. "confirmed" for an
    // order that was only validated) are marked as implied, so the timeline
    // never shows them as someone's action.
    const steps = pathTo(current.status, target);
    for (const [index, step] of steps.entries()) {
      await this.lifecycle.transition(tenantId, shipment.orderId, step, null, `Bosta: ${stateValue}`, {
        source: "carrier",
        at: occurredAt,
        implied: index < steps.length - 1,
      });
    }
    return steps.length > 0;
  }

  /** Finds or creates the shipment for a Bosta delivery that belongs to `orderId`. */
  private async shipmentFor(
    tenantId: string,
    orderId: string,
    delivery: BostaDelivery,
    linkMethod: ShipmentLinkMethod,
  ) {
    const found = await this.shipments.getByTrackingNumber(
      tenantId,
      delivery.trackingNumber,
    );
    if (found) {
      if (found.orderId !== orderId) throw new BostaTrackingTakenError();
      await this.settleCreateRequest(tenantId, orderId, delivery);
      return { shipment: found, created: false };
    }
    const shipment = await this.shipments.create(tenantId, {
      orderId,
      sequence: await this.nextSequence(tenantId, orderId),
      carrier: "bosta",
      carrierShipmentId: delivery.id,
      trackingNumber: delivery.trackingNumber,
      status: "label_created",
      serviceLevel: null,
      labelUrl: null,
      linkMethod,
    });
    await this.settleCreateRequest(tenantId, orderId, delivery);
    const state = BOSTA_STATES[delivery.stateCode];
    if (typeof delivery.codMinor === "number" && !(state && (TERMINAL as readonly string[]).includes(state))) {
      const parcel = { trackingNumber: delivery.trackingNumber, codMinor: delivery.codMinor };
      // Only a warning: the parcel is linked whether or not it can be written.
      await runAsServer(() => withOrg(this.pool, tenantId, (c) => checkParcelCash(c, tenantId, orderId, parcel)))
        .catch((error: unknown) => console.warn(`[bosta] cash of parcel ${parcel.trackingNumber} could not be compared: ${error instanceof Error ? error.message : String(error)}`));
    }
    // Keep the steps Bosta already went through, so the history starts complete.
    // The current step is recorded by apply(), which also moves the order.
    const earlier = delivery.timeline.filter(
      (step) => step.done && step.date && step.code !== delivery.stateCode,
    );
    for (const step of earlier) {
      await this.shipments.addEvent(tenantId, shipment.id, {
        carrierStatus: String(step.code),
        status: BOSTA_STATES[step.code] ?? "label_created",
        occurredAt: step.date!,
        description: BOSTA_STATE_NAMES[step.code] ?? step.value,
        raw: JSON.stringify(step),
      });
    }
    return { shipment, created: true };
  }

  /** Attaches a Bosta tracking number to an order by hand and brings it up to date. */
  async trackOrder(tenantId: string, orderId: string, trackingNumber: unknown, sure = false) {
    if (
      typeof trackingNumber !== "string" ||
      !/^\d{6,20}$/.test(trackingNumber.trim())
    ) {
      throw new BostaInvalidTrackingError();
    }
    const row = await this.connection(tenantId);
    if (!row || !row.active) throw new BostaNotConnectedError();
    const order = await withOrg(
      this.pool,
      tenantId,
      async (client) =>
        (
          await client.query<{ status: string }>(
            `select status from orders where organization_id = $1 and id = $2`,
            [tenantId, orderId],
          )
        ).rows[0],
    );
    if (!order) throw new BostaOrderNotFoundError();
    if (order.status === "cancelled") throw new BostaOrderCancelledError();

    const delivery = await this.clientFor(row.api_key).getDelivery(
      trackingNumber.trim(),
    );
    if (!sure) await this.looksRight(tenantId, orderId, delivery);
    const { shipment, created } = await this.shipmentFor(tenantId, orderId, delivery, "manual");
    if (!created) {
      // The sync had linked it; now a person confirmed it.
      await withOrg(this.pool, tenantId, (client) =>
        client.query(
          `update shipments set link_method = 'manual' where organization_id = $1 and id = $2 and link_method is distinct from 'created'`,
          [tenantId, shipment.id]));
    }
    // The person chose the parcel; what it says is the courier's word, so it
    // is recorded as the courier's update and not sent on as a person's edit.
    await runAsServer(async () => {
      await this.apply(tenantId, shipment.id, delivery, delivery.updatedAt ?? new Date());
      await closeMatchConflicts(this.pool, tenantId, delivery.trackingNumber);
      await checkShipmentLinks(this.pool, tenantId);
    });
    return (await this.shipments.getById(tenantId, shipment.id))!;
  }

  /** Refuses a parcel that names another order or carries a phone that isn't this customer's. One linked here already passes. */
  private async looksRight(tenantId: string, orderId: string, delivery: BostaDelivery): Promise<void> {
    const same = await withOrg(this.pool, tenantId, async (c) => (await c.query<{ linked: boolean; elsewhere: boolean; phone: boolean | null }>(
      `select exists (select 1 from shipments s where s.organization_id = $1 and s.order_id = $2 and s.tracking_number = $3) as linked,
              -- Refused as "taken" further on, which says more.
              exists (select 1 from shipments s where s.organization_id = $1 and s.order_id <> $2 and s.tracking_number = $3) as elsewhere,
              (select bool_or(right(regexp_replace(p.phone, '\\D', '', 'g'), 10) = right(regexp_replace($4, '\\D', '', 'g'), 10))
                 from orders o join lateral (select phone from customers where id = o.customer_id
                        union all select phone from customer_phones where organization_id = $1 and customer_id = o.customer_id) p on p.phone is not null
                where o.organization_id = $1 and o.id = $2) as phone`,
      [tenantId, orderId, delivery.trackingNumber, delivery.receiverPhone ?? ""])).rows[0]!);
    if (same.linked || same.elsewhere) return;
    const match = await this.matchOrder(tenantId, delivery);
    if ((match.kind === "match" || match.kind === "historical") && match.orderId !== orderId) throw new BostaParcelMismatchError("order");
    if ((delivery.receiverPhone ?? "").replace(/\D/g, "").length >= 10 && same.phone === false) throw new BostaParcelMismatchError("phone");
  }

  /**
   * Asks Bosta about one order's parcel and compares it with the order.
   * Changes nothing here or at Bosta: a person decides what to do with the
   * answer. Without `trackingNumber`, the number saved from Shopify is used.
   */
  async checkOrder(tenantId: string, orderId: string, trackingNumber?: string): Promise<BostaOrderCheck> {
    const row = await this.connection(tenantId);
    if (!row || !row.active) throw new BostaNotConnectedError();
    const order = await withOrg(this.pool, tenantId, async (client) =>
      (await client.query<{ order_number: string; status: string; saved: string | null; elsewhere: string | null; linked: string | null }>(
        `select o.order_number, o.status, coalesce($3::text, i.tracking_number) as saved,
                (select s.status from shipments s where s.organization_id = $1 and s.order_id = o.id
                    and s.tracking_number = coalesce($3::text, i.tracking_number) limit 1) as linked,
                (select s.order_id from shipments s where s.organization_id = $1 and s.order_id <> o.id
                    and s.tracking_number = coalesce($3::text, i.tracking_number) limit 1) as elsewhere
           from orders o
           left join lateral (select tracking_number from shopify_order_imports
                               where organization_id = $1 and order_id = o.id
                               order by received_at desc limit 1) i on true
          where o.organization_id = $1 and o.id = $2`,
        [tenantId, orderId, trackingNumber?.trim() || null],
      )).rows[0]);
    if (!order) throw new BostaOrderNotFoundError();
    const base = {
      orderId, orderNumber: order.order_number, orderStatus: order.status, trackingNumber: order.saved,
      alreadyLinked: order.linked !== null, linkedElsewhere: order.elsewhere !== null, bosta: null,
    };
    if (!order.saved) return { ...base, result: "no_number" };
    if (!/^\d{6,20}$/.test(order.saved)) return { ...base, result: "not_a_bosta_number" };
    let delivery: BostaDelivery;
    try {
      delivery = await this.clientFor(row.api_key).getDelivery(order.saved);
    } catch (error) {
      // "Not found" on this account is an answer, not proof there was no parcel.
      if (error instanceof BostaApiError && error.code === "bosta-not-found") return { ...base, result: "not_found" };
      throw error;
    }
    const match = await this.matchOrder(tenantId, delivery);
    const same = (match.kind === "match" || match.kind === "historical") && match.orderId === orderId;
    const status = BOSTA_STATES[delivery.stateCode] ?? null;
    return {
      ...base,
      result: order.elsewhere !== null || !same ? "ambiguous" : "found",
      bosta: {
        state: delivery.stateValue,
        status,
        outcome:
          status === "delivered" ? "delivered"
          : status === "returned_to_sender" ? "returned"
          : status === "cancelled" ? "cancelled"
          : status === null || status === "lost_claim_required" ? "manual_review"
          : "in_transit",
        updatedAt: delivery.updatedAt?.toISOString() ?? null,
        reference: delivery.businessReference,
        /** The cash Bosta was asked to collect; never what it did collect. */
        codToCollectMinor: delivery.codMinor ?? null,
      },
    };
  }

  /**
   * Pulls recent deliveries from Bosta, links new ones to their orders and
   * applies any status changes; then refreshes older active shipments one by
   * one. Safe to run as often as needed.
   */
  /**
   * Bosta deliveries for the console, newest first, each with the ERP order it
   * matches (if any). Read-only: nothing is written to the ERP.
   */
  async listDeliveries(
    tenantId: string,
    page: number,
  ): Promise<{
    page: number;
    deliveries: Array<{
      trackingNumber: string;
      stateValue: string;
      businessReference: string | null;
      updatedAt: string | null;
      orderId: string | null;
      linked: boolean;
    }>;
  }> {
    const row = await this.connection(tenantId);
    if (!row || !row.active) throw new BostaNotConnectedError();
    const deliveries = await this.clientFor(row.api_key).searchDeliveries(page);
    // Three queries for the whole page (was two or three per delivery).
    const matches = await this.matchPage(
      tenantId,
      deliveries.map((d) => ({ trackingNumber: d.trackingNumber, reference: d.businessReference })),
    );
    const rows = deliveries.map((delivery) => ({
      trackingNumber: delivery.trackingNumber,
      stateValue: delivery.stateValue,
      businessReference: delivery.businessReference,
      updatedAt: delivery.updatedAt ? delivery.updatedAt.toISOString() : null,
      orderId: matches.orderFor(delivery.businessReference),
      linked: matches.linked.has(delivery.trackingNumber),
    }));
    return { page, deliveries: rows };
  }

  /**
   * For a page of deliveries: which tracking numbers already have a
   * shipment, and which order each reference names (same rules as
   * `orderForReference`: an imported Shopify order name first, then the
   * order's own or previous number).
   */
  private async matchPage(
    tenantId: string,
    items: Array<{ trackingNumber: string; reference: string | null }>,
  ): Promise<{ linked: Set<string>; orderFor: (reference: string | null) => string | null }> {
    const tracking = items.map((i) => i.trackingNumber);
    const refs = items.map((i) => i.reference?.trim() ?? "").filter((r) => r !== "");
    const names = [...new Set(refs.flatMap((r) => referenceNames(r)))];
    const own = [...new Set([...refs, ...names])];
    return withOrg(this.pool, tenantId, async (client) => {
      const linked = await client.query<{ tracking_number: string }>(
        `select distinct tracking_number from shipments
          where organization_id = $1 and tracking_number = any($2::text[])`,
        [tenantId, tracking],
      );
      const imports = names.length
        ? await client.query<{ shopify_order_name: string; order_id: string }>(
            `select distinct on (shopify_order_name) shopify_order_name, order_id from shopify_order_imports
              where organization_id = $1 and shopify_order_name = any($2::text[]) and order_id is not null
              order by shopify_order_name, received_at desc`,
            [tenantId, names],
          )
        : { rows: [] };
      const orders = own.length
        ? await client.query<{ id: string; order_number: string; previous_order_number: string | null }>(
            `select id, order_number, previous_order_number from orders
              where organization_id = $1
                and (order_number = any($2::text[]) or previous_order_number = any($2::text[]))`,
            [tenantId, own],
          )
        : { rows: [] };
      const byImport = new Map(imports.rows.map((r) => [r.shopify_order_name, r.order_id]));
      const byNumber = new Map<string, string>();
      for (const o of orders.rows) {
        if (!byNumber.has(o.order_number)) byNumber.set(o.order_number, o.id);
        if (o.previous_order_number && !byNumber.has(o.previous_order_number)) byNumber.set(o.previous_order_number, o.id);
      }
      return {
        linked: new Set(linked.rows.map((r) => r.tracking_number)),
        orderFor: (reference) => {
          if (!reference || !reference.trim()) return null;
          const n = referenceNames(reference);
          for (const name of n) {
            const id = byImport.get(name);
            if (id) return id;
          }
          for (const key of [reference.trim(), ...n]) {
            const id = byNumber.get(key);
            if (id) return id;
          }
          return null;
        },
      };
    });
  }

  /** Orders the ERP thinks are with the courier but that have no tracking number. */
  async ordersWithoutDelivery(tenantId: string): Promise<
    {
      orderId: string; orderNumber: string; status: string; since: Date; placedAt: Date;
      /** Saved from Shopify; a claim to check, not a shipment. */
      savedTrackingNumber: string | null; savedCarrier: string | null; exceptionId: string | null;
      /** What a person recorded about this parcel; the order itself was not changed. */
      recordedOutcome: string | null;
    }[]
  > {
    return withOrg(this.pool, tenantId, async (c) => {
      const { rows } = await c.query(
        `select o.id, o.order_number, o.status, o.updated_at, o.created_at, i.tracking_number, i.tracking_company,
                x.id as exception_id, r.outcome as recorded_outcome
           from orders o
           left join lateral (select tracking_number, tracking_company from shopify_order_imports
                               where organization_id = o.organization_id and order_id = o.id
                               order by received_at desc limit 1) i on true
           left join lateral (select id from exceptions
                               where organization_id = o.organization_id and order_id = o.id and status = 'open'
                                 and reason_code = 'SHIPMENT_NOT_LINKED' limit 1) x on true
           left join lateral (select outcome from exceptions
                               where organization_id = o.organization_id and order_id = o.id and outcome is not null
                                 and reason_code = 'SHIPMENT_NOT_LINKED' order by resolved_at desc limit 1) r on true
          where o.organization_id = $1
            and o.status in ('label_created','shipped','out_for_delivery')
            and not ${hasLinkedShipment("o")}
          order by o.updated_at asc limit 500`,
        [tenantId],
      );
      return rows.map((r) => ({ orderId: r.id, orderNumber: r.order_number, status: r.status, since: r.updated_at,
        placedAt: r.created_at, savedTrackingNumber: r.tracking_number, savedCarrier: r.tracking_company, exceptionId: r.exception_id,
        recordedOutcome: r.recorded_outcome,
      }));
    });
  }

  async sync(tenantId: string): Promise<SyncSummary> {
    const result = await this.tenantLock(tenantId, () => this.syncUnlocked(tenantId));
    if (result !== null) return result;
    // Another pass for this business is running right now; it covers this one.
    return { checked: 0, linked: 0, updated: 0, unmatched: 0, conflicts: 0, toReview: 0, failed: 0, historyComplete: false, historyStatus: "running", busy: true };
  }

  private async syncUnlocked(tenantId: string): Promise<SyncSummary> {
    const row = await this.connection(tenantId);
    if (!row || !row.active) throw new BostaNotConnectedError();
    const client = this.clientFor(row.api_key);
    const summary: SyncSummary = {
      checked: 0,
      linked: 0,
      updated: 0,
      unmatched: 0,
      conflicts: 0,
      toReview: 0,
      failed: 0,
      historyComplete: row.history_status === "complete",
      historyStatus: row.history_status === "complete" ? "complete" : "running",
    };
    const seen = new Set<string>();
    let firstFailure: string | null = null;
    const unclear = new Set(await withOrg(this.pool, tenantId, async (c) =>
      (await c.query<{ order_id: string }>(
        `select order_id from shipment_requests where organization_id = $1 and status in ('pending', 'unknown') and order_id is not null`,
        [tenantId])).rows.map((r) => r.order_id)));
    try {
      // The newest pages every time, then older history from where the last
      // sync stopped, within a time budget (newest first, like orders).
      const deadline = Date.now() + HISTORY_BUDGET_MS;
      const resumedAt = Math.max(row.history_page, RECENT_PAGES + 1);
      let historyPage = resumedAt;
      /** Deliveries that couldn't be saved, in this run or before: asked again one by one. */
      const unsaved = new Set<string>();
      let reachedEnd = false;
      /** The last page was short. Only an empty page after it proves it was the last one. */
      let confirming = false;
      const pages = (function* () {
        for (let p = 1; p <= RECENT_PAGES; p++) yield { page: p, history: false };
        if (row.history_status !== "complete") {
          for (;;) yield { page: historyPage, history: true };
        }
      })();
      for (const { page, history } of pages) {
        if (history && !confirming && Date.now() >= deadline) break;
        if (page > 1) await new Promise((r) => setTimeout(r, PAGE_PAUSE_MS));
        let deliveries: BostaDelivery[];
        try {
          deliveries = await client.searchDeliveries(page);
        } catch (error) {
          // Older history can wait: keep what this run read and continue
          // from the same page next sync (the newest pages are still required).
          if (history || confirming) {
            if (summary.historyStatus !== "complete") summary.historyStatus = "failed";
            break;
          }
          throw error;
        }
        if (deliveries.length === 0) {
          if (history && page === resumedAt && page > RECENT_PAGES + 1 && !confirming) {
            // The saved place is past the end: it proves nothing about what
            // was read before it. Start the older pages again next time.
            summary.historyStatus = "partial";
            historyPage = RECENT_PAGES + 1;
          } else {
            summary.historyStatus = "complete";
            reachedEnd = true;
          }
          break;
        }
        if (history) {
          historyPage = page + 1;
        }
        if (page > 1 && !pageBringsNew(deliveries, seen)) {
          // The page repeats deliveries already read in this run: Bosta did
          // not move on. That says nothing about older deliveries, so the
          // history is partial, never complete, and stays on this page.
          if (summary.historyStatus !== "complete") summary.historyStatus = "partial";
          if (history) historyPage = page;
          break;
        }
        for (const delivery of deliveries) {
          if (seen.has(delivery.trackingNumber)) continue;
          seen.add(delivery.trackingNumber);
          summary.checked++;
          // One delivery that can't be saved must not stop the others.
          try {
            const shipment =
              (await this.shipments.getByTrackingNumber(tenantId, delivery.trackingNumber)) ??
              (await this.linkNew(tenantId, delivery, summary));
            // Linked before, for example by a webhook that didn't say how old it is.
            if (shipment && unclear.has(shipment.orderId)) await this.settleCreateRequest(tenantId, shipment.orderId, delivery);
            if (shipment && (await this.apply(tenantId, shipment.id, delivery, delivery.updatedAt ?? new Date()))) {
              summary.updated++;
            }
          } catch (error) {
            if (summary.failed++ === 0) firstFailure = error instanceof Error ? error.message : String(error);
            unsaved.add(delivery.trackingNumber);
          }
        }
        confirming = deliveries.length < 50;
      }
      const fromPages = unsaved.size;
      firstFailure = (await this.retryUnsaved(tenantId, client, summary, row.history_unsaved, seen, unsaved)) ?? firstFailure;
      // Every page was read but not every delivery saved: not complete. The
      // next run goes through the older pages again. One asked for by its number
      // is asked again the same way, which needs no page.
      if (fromPages > 0 && summary.historyStatus === "complete") {
        summary.historyStatus = "partial";
        if (reachedEnd) historyPage = RECENT_PAGES + 1;
      }
      summary.historyComplete = summary.historyStatus === "complete";
      const saveProgress = () => withOrg(this.pool, tenantId, (c) =>
        c.query(
          `update bosta_connections set history_page = $2, history_done = $3, history_status = $4, history_unsaved = $5 where organization_id = $1`,
          [tenantId, historyPage, summary.historyComplete, summary.historyStatus, [...unsaved].slice(0, UNSAVED_LIMIT)],
        ),
      );
      await saveProgress();
      const before = unsaved.size;
      try {
        firstFailure = (await this.lookUpSavedNumbers(tenantId, client, summary, unsaved)) ?? firstFailure;

        // Parcels still on their way that the list didn't show, the longest
        // unchecked first, so every one of them gets its turn.
        const active = await withOrg(this.pool, tenantId, async (c) =>
          (await c.query<{ id: string; tracking_number: string }>(
            `select id, tracking_number from shipments
              where organization_id = $1 and carrier = 'bosta' and tracking_number is not null
                and tracking_number <> all($2::text[]) and status <> all($3::text[])
              order by checked_at asc nulls first, created_at desc limit $4`,
            [tenantId, [...seen], TERMINAL, REFRESH_LIMIT],
          )).rows);
        // A finished parcel can still change (delivered by mistake, then
        // returned; lost, then found): asked about once a day for a month.
        const finished = await withOrg(this.pool, tenantId, async (c) =>
          (await c.query<{ id: string; tracking_number: string }>(
            `select s.id, s.tracking_number from shipments s
              where s.organization_id = $1 and s.carrier = 'bosta' and s.tracking_number is not null
                and s.tracking_number <> all($2::text[]) and s.status = any($3::text[])
                and (s.checked_at is null or s.checked_at < now() - interval '1 day')
                and s.created_at > now() - interval '90 days'
                and exists (select 1 from shipment_events e where e.organization_id = $1 and e.shipment_id = s.id
                             and e.occurred_at > now() - interval '30 days')
              order by s.checked_at asc nulls first, s.created_at desc limit $4`,
            [tenantId, [...seen], TERMINAL, FINISHED_LIMIT],
          )).rows);
        for (const shipment of [...active, ...finished]) {
          // Marked first: one that Bosta can't answer goes to the back of the queue.
          await withOrg(this.pool, tenantId, (c) =>
            c.query(`update shipments set checked_at = now() where organization_id = $1 and id = $2`, [tenantId, shipment.id]));
          try {
            const delivery = await client.getDelivery(shipment.tracking_number);
            summary.checked++;
            if (await this.apply(tenantId, shipment.id, delivery, delivery.updatedAt ?? new Date())) summary.updated++;
          } catch (error) {
            if (error instanceof BostaApiError && !error.refused) throw error;
            // Bosta answered and SATURN couldn't save it: asked again next run,
            // also when the parcel is finished by then and no longer in this list.
            if (!(error instanceof BostaApiError)) unsaved.add(shipment.tracking_number);
            if (!(error instanceof BostaApiError && error.code === "bosta-not-found") && summary.failed++ === 0) {
              firstFailure = error instanceof Error ? error.message : String(error);
            }
          }
        }
      } finally {
        if (unsaved.size > before) await saveProgress();
        // Needs nothing from Bosta: people see what to check even when Bosta stops answering.
        await checkShipmentLinks(this.pool, tenantId);
      }
      await this.recordSync(tenantId, summary.failed > 0 ? `${summary.failed} of ${Math.max(summary.checked, summary.failed)} deliveries could not be saved: ${firstFailure}` : null);
      return summary;
    } catch (error) {
      await this.recordSync(
        tenantId,
        error instanceof Error ? error.message : String(error),
      );
      throw error;
    }
  }

  /**
   * Asks again for deliveries an earlier run couldn't save. Adds those still
   * not saved to `unsaved`. Never stops the run: the numbers stay for next time.
   */
  private async retryUnsaved(
    tenantId: string,
    client: ReturnType<ClientFactory>,
    summary: SyncSummary,
    earlier: string[],
    seen: ReadonlySet<string>,
    unsaved: Set<string>,
  ): Promise<string | null> {
    let failure: string | null = null;
    let tries = 0;
    for (const trackingNumber of earlier) {
      if (seen.has(trackingNumber)) continue; // read again in this run
      if (tries++ >= LOOKUP_LIMIT) {
        unsaved.add(trackingNumber);
        continue;
      }
      try {
        const delivery = await client.getDelivery(trackingNumber);
        summary.checked++;
        const shipment = (await this.shipments.getByTrackingNumber(tenantId, trackingNumber)) ?? (await this.linkNew(tenantId, delivery, summary));
        if (shipment && (await this.apply(tenantId, shipment.id, delivery, delivery.updatedAt ?? new Date()))) summary.updated++;
      } catch (error) {
        if (error instanceof BostaApiError && error.code === "bosta-not-found") continue;
        unsaved.add(trackingNumber);
        summary.failed++;
        failure ??= error instanceof Error ? error.message : String(error);
        // Bosta isn't answering: don't ask about the rest now.
        if (error instanceof BostaApiError && !error.refused) tries = LOOKUP_LIMIT;
      }
    }
    return failure;
  }

  /**
   * Recent orders with a tracking number saved from Shopify and no shipment:
   * asks Bosta about each number on its own, so linking doesn't depend on
   * the parcel being in the newest list. Old orders are left to a person
   * (`checkOrder`), because linking them changes history.
   */
  private async lookUpSavedNumbers(
    tenantId: string,
    client: ReturnType<ClientFactory>,
    summary: SyncSummary,
    unsaved: Set<string>,
  ): Promise<string | null> {
    const rows = await withOrg(this.pool, tenantId, async (c) =>
      (await c.query<{ id: string; tracking_number: string }>(
        `select i.id, i.tracking_number from shopify_order_imports i
           join orders o on o.organization_id = i.organization_id and o.id = i.order_id
          where i.organization_id = $1 and i.tracking_number ~ '^[0-9]{6,20}$'
            and (i.tracking_company is null or i.tracking_company = '' or i.tracking_company ilike '%bosta%')
            and o.status in ('confirmed', 'allocated', 'label_created', 'shipped', 'out_for_delivery', 'delivered', 'returned_to_sender')
            and o.created_at > now() - make_interval(days => $2)
            and (i.tracking_checked_at is null or i.tracking_checked_at < now() - interval '1 day')
            and not exists (select 1 from shipments s where s.organization_id = $1 and s.tracking_number = i.tracking_number)
          order by i.tracking_checked_at asc nulls first, o.created_at desc limit $3`,
        [tenantId, HISTORICAL_DAYS, LOOKUP_LIMIT],
      )).rows);
    let failure: string | null = null;
    const checked = (id: string, check: "linked" | "not_found" | "conflict" | null) =>
      withOrg(this.pool, tenantId, (c) =>
        c.query(
          `update shopify_order_imports set tracking_checked_at = now(), tracking_check = $3 where organization_id = $1 and id = $2`,
          [tenantId, id, check],
        ));
    for (const row of rows) {
      /** Null: Bosta refused the number without saying it doesn't exist. Asked again tomorrow. */
      let check: "linked" | "not_found" | "conflict" | null;
      try {
        const delivery = await client.getDelivery(row.tracking_number);
        summary.checked++;
        const shipment = await this.linkNew(tenantId, delivery, summary);
        if (shipment && (await this.apply(tenantId, shipment.id, delivery, delivery.updatedAt ?? new Date()))) summary.updated++;
        check = shipment ? "linked" : "conflict";
      } catch (error) {
        // A key or connection problem stops the run; one refused number must not.
        if (error instanceof BostaApiError && !error.refused) {
          await checked(row.id, null); // to the back of the queue, or it would block the others for good
          throw error;
        }
        check = error instanceof BostaApiError && error.code === "bosta-not-found" ? "not_found" : null;
        if (!(error instanceof BostaApiError)) unsaved.add(row.tracking_number);
        if (check === null) {
          summary.failed++;
          failure ??= error instanceof Error ? error.message : String(error);
        }
      }
      await checked(row.id, check);
    }
    return failure;
  }

  private async recordSync(
    tenantId: string,
    error: string | null,
  ): Promise<void> {
    await withOrg(this.pool, tenantId, async (client) => {
      await client.query(
        `update bosta_connections set last_synced_at = now(), last_sync_error = $2 where organization_id = $1`,
        [tenantId, error],
      );
    });
  }

  /** Every business with an active Bosta link; used by the background sync. */
  async connectedTenants(): Promise<string[]> {
    const r = await this.pool.query<{ id: string }>(
      `select bosta_connected_tenants() as id`,
    );
    return r.rows.map((row) => row.id);
  }

  /**
   * A status change pushed by Bosta. Bosta doesn't sign webhooks; it sends
   * the Authorization value set in its dashboard, which must equal this
   * business's webhook secret.
   */
  async receiveWebhook(
    tenantId: string,
    authorization: string,
    body: unknown,
  ): Promise<
    "not-connected" | "unauthorized" | "invalid" | "unmatched" | "applied"
  > {
    const check = await this.verifyWebhook(tenantId, authorization);
    if (check !== "ok") return check;
    return this.applyWebhookUnlocked(tenantId, body);
  }

  /** Whether a webhook carries this business's Bosta secret. */
  async verifyWebhook(tenantId: string, authorization: string): Promise<"ok" | "not-connected" | "unauthorized"> {
    const row = await this.connection(tenantId);
    if (!row || !row.active) return "not-connected";
    const given = Buffer.from(authorization);
    const expected = Buffer.from(row.webhook_secret);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return "unauthorized";
    return "ok";
  }

  /** The fields a Bosta webhook must carry to be stored. Pure check. */
  static webhookIsValid(body: unknown): boolean {
    const b = (body ?? {}) as { trackingNumber?: unknown; state?: unknown };
    return b.trackingNumber !== undefined && b.trackingNumber !== null && Number.isFinite(Number(b.state));
  }

  /**
   * Applies an already verified webhook (from the inbox) under the same
   * per-business lock as the Bosta sync, so the two never record the same
   * state twice. "busy" means a Bosta pass is running: try again shortly.
   */
  async applyWebhook(
    tenantId: string,
    body: unknown,
  ): Promise<"invalid" | "unmatched" | "applied" | "busy"> {
    const result = await this.tenantLock(tenantId, () => this.applyWebhookUnlocked(tenantId, body));
    return result ?? "busy";
  }

  private async applyWebhookUnlocked(
    tenantId: string,
    body: unknown,
  ): Promise<"invalid" | "unmatched" | "applied"> {
    const b = (body ?? {}) as {
      _id?: string;
      trackingNumber?: string | number;
      state?: number | string;
      timeStamp?: number | string;
      businessReference?: string;
    };
    const stateCode = Number(b.state);
    if (b.trackingNumber === undefined || !Number.isFinite(stateCode))
      return "invalid";
    const trackingNumber = String(b.trackingNumber);
    const occurredAt = b.timeStamp
      ? new Date(Number(b.timeStamp) || String(b.timeStamp))
      : new Date();

    const shipment =
      (await this.shipments.getByTrackingNumber(tenantId, trackingNumber)) ??
      (await this.linkNew(tenantId, {
        id: b._id ?? trackingNumber,
        trackingNumber,
        stateCode,
        stateValue: "",
        businessReference: b.businessReference ?? null,
        updatedAt: occurredAt,
        timeline: [],
      }));
    if (!shipment) return "unmatched";
    await this.apply(
      tenantId,
      shipment.id,
      {
        stateCode,
        stateValue: BOSTA_STATE_NAMES[stateCode] ?? `Bosta state ${stateCode}`,
      },
      Number.isNaN(occurredAt.getTime()) ? new Date() : occurredAt,
    );
    return "applied";
  }
}

/** Bosta's own names for its states, kept on the shipment history. */
export const BOSTA_STATE_NAMES: Record<number, string> = {
  10: "Pickup requested",
  11: "Waiting for route",
  20: "Route assigned",
  21: "Picked up from business",
  22: "Heading to customer",
  23: "Picked up from consignee",
  24: "Received at warehouse",
  25: "Fulfilled",
  30: "In transit between hubs",
  40: "Picking up",
  41: "Out for delivery",
  45: "Delivered",
  46: "Returned to business",
  47: "Exception",
  48: "Terminated",
  49: "Canceled",
  60: "Returned to stock",
  100: "Lost",
  101: "Damaged",
  102: "Investigation",
  103: "Awaiting your action",
  104: "Archived",
  105: "On hold",
};
