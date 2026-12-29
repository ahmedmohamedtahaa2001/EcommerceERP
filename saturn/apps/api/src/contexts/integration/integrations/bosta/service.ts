import { openField, sealField } from "../../connections/vault";
import { withOrg } from "../../../../infrastructure/supabase/with-org";
import { randomBytes, timingSafeEqual } from "node:crypto";

import type { OrderState } from "@saturn/domain";
import type { CarrierStatus } from "@saturn/integrations";
import { DomainError, normalizePhone } from "@saturn/shared";
import type { Pool } from "pg";

import type { OrderLifecycleService } from "../../../sales/orders/lifecycle-service";
import type { ShipmentStore } from "../../../fulfillment/shipments/types";
import { BostaApiError, BostaClient, type BostaDelivery } from "./client";
import { BOSTA_STATES, mayChangeStatus, orderTargetFor, pathTo } from "./status";
import type { TenantSyncLock } from "../../sync/tenant-lock";
import { runAsServer } from "../../../../infrastructure/supabase/request-context";
import {
  createDecision,
  createRequestKey,
  type CreateRequestRecord,
  type CreateRequestStatus,
} from "./create-guard";
import { codOutstanding } from "../../../finance/payments/collection-sql";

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

export class BostaOrderCancelledError extends DomainError {
  readonly statusCode = 409;
  constructor() {
    super("order-cancelled", "This order is cancelled, so no delivery can be attached to it.");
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

export interface SyncSummary {
  checked: number;
  linked: number;
  updated: number;
  unmatched: number;
  /** True once every older Bosta delivery has been read at least once. */
  historyComplete: boolean;
  /** Set when another Bosta pass for this business was already running. */
  busy?: boolean;
}

/** Newest deliveries read on every sync (new ones and recent changes). */
const RECENT_PAGES = 4;
/** Pause between two pages, to stay under Bosta's rate limit. */
const PAGE_PAUSE_MS = 400;
/** How long one sync may spend reading older deliveries. */
const HISTORY_BUDGET_MS = 60_000;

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

/**
 * Shopify order names a Bosta reference may hold: "store:#1234", "#1234",
 * "1234" or "Order 1234" all name Shopify order #1234.
 */
export function referenceNames(reference: string): string[] {
  const ref = reference.trim();
  const tail = ref.includes(":") ? ref.slice(ref.lastIndexOf(":") + 1).trim() : ref;
  const names = new Set<string>([tail]);
  const digits = /#?\s*(\d{3,})\s*$/.exec(tail)?.[1];
  if (digits) {
    names.add(`#${digits}`);
    names.add(digits);
  }
  return [...names].filter(Boolean);
}

const TERMINAL = [
  "delivered",
  "returned_to_sender",
  "cancelled",
  "lost_claim_required",
];
const REFRESH_LIMIT = 50;

type ClientFactory = (
  apiKey: string,
) => Pick<BostaClient, "getDelivery" | "searchDeliveries" | "createDelivery" | "massAwb">;

export interface ToShipRow {
  orderId: string;
  orderNumber: string;
  status: string;
  customerName: string | null;
  phone: string;
  governorateCode: string | null;
  city: string | null;
  codMinor: number;
  currency: string;
  items: number;
  trackingNumber: string | null;
  createdAt: Date;
}

export interface BulkCreateResult {
  orderId: string;
  ok: boolean;
  trackingNumber?: string;
  error?: string;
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
    private readonly tenantLock: TenantSyncLock = async (_tenantId, work) => work(),
    /** One "create delivery" per order at a time (double clicks, two tabs). Keyed by order id. */
    private readonly createLock: TenantSyncLock = async (_orderId, work) => work(),
  ) {}

  /**
   * Orders ready to hand to the courier (confirmed or allocated), oldest
   * first, with their Bosta tracking number once a delivery exists. The COD to
   * ask for is what is still outstanding, never cash already reported collected.
   */
  async toShip(tenantId: string, limit = 200): Promise<ToShipRow[]> {
    return withOrg(this.pool, tenantId, async (c) => {
      const { rows } = await c.query(
        `select o.id, o.order_number, o.status, o.currency, cu.full_name, cu.phone, a.governorate_code, a.city,
                coalesce((select sum(${codOutstanding("p")}) from payments p
                           where p.organization_id = o.organization_id and p.order_id = o.id
                             and p.method = 'cod' and p.status <> 'collected'), 0) as cod,
                coalesce((select sum(ol.quantity) from order_lines ol where ol.order_id = o.id), 0) as items,
                (select s.tracking_number from shipments s
                  where s.organization_id = o.organization_id and s.order_id = o.id
                  order by s.created_at desc limit 1) as tracking,
                o.created_at
           from orders o
           left join customers cu on cu.id = o.customer_id
           left join addresses a on a.id = o.address_id
          where o.organization_id = $1 and o.status in ('confirmed','allocated','label_created')
          order by o.created_at asc
          limit $2`,
        [tenantId, limit],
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
        codMinor: Number(r.cod),
        currency: r.currency as string,
        items: Number(r.items),
        trackingNumber: r.tracking,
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
    const queue = new Map((await this.toShip(tenantId, 1000)).map((r) => [r.orderId, r]));
    const results: BulkCreateResult[] = [];
    for (const orderId of orderIds) {
      const order = queue.get(orderId);
      if (!order) {
        results.push({ orderId, ok: false, error: "Order isn't confirmed or ready to ship." });
        continue;
      }
      if (order.trackingNumber) {
        results.push({ orderId, ok: true, trackingNumber: order.trackingNumber });
        continue;
      }
      const outcome = await this.createLock(orderId, () =>
        this.createOne(tenantId, order, client, actor, governorateName),
      );
      results.push(outcome ?? { orderId, ok: false, error: "This order is being sent to Bosta right now." });
    }
    return results;
  }

  /**
   * Sends one order to Bosta, at most once. Runs under a per-order lock, and
   * keeps a record of the request (`shipment_requests`) so a timeout or a
   * crash after Bosta made the parcel never leads to a second parcel.
   */
  private async createOne(
    tenantId: string,
    order: ToShipRow,
    client: ReturnType<ClientFactory>,
    actor: { type: "user" | "api_key"; id: string } | null,
    governorateName: (code: string | null) => string | null,
  ): Promise<BulkCreateResult> {
    const orderId = order.orderId;
    // Checked again under the lock: another request may have just made it.
    const existing = (await this.shipments.list(tenantId, { orderId })).find(
      (s) => s.carrier === "bosta" && s.trackingNumber,
    );
    if (existing?.trackingNumber) return { orderId, ok: true, trackingNumber: existing.trackingNumber };

    const key = createRequestKey(orderId);
    const decision = createDecision(await this.lastCreateRequest(tenantId, key), new Date());
    if (decision.kind === "hold") {
      return {
        orderId,
        ok: false,
        error: `An earlier request to Bosta for this order got no clear answer. Check Bosta for reference ${order.orderNumber} before ${decision.until.toISOString().slice(11, 16)} UTC; the Bosta sync links it automatically if it was made.`,
      };
    }
    try {
      let delivery: { id: string; trackingNumber: string };
      if (decision.kind === "reuse") {
        delivery = decision.delivery;
      } else {
        const address = await withOrg(this.pool, tenantId, async (c) =>
          (await c.query<{ line1: string; line2: string | null }>(
            `select a.line1, a.line2 from orders o
               join addresses a on a.id = o.address_id where o.organization_id = $1 and o.id = $2`,
            [tenantId, orderId],
          )).rows[0],
        );
        const city = governorateName(order.governorateCode) ?? order.city;
        if (!address || !city) throw new Error("The order has no complete address.");
        const [first, ...rest] = (order.customerName ?? "Customer").trim().split(/\s+/);
        const requestId = await this.startCreateRequest(tenantId, key);
        try {
          delivery = await client.createDelivery({
            businessReference: order.orderNumber,
            receiverFirstName: first ?? "Customer",
            receiverLastName: rest.join(" "),
            receiverPhone: order.phone,
            city,
            firstLine: address.line1.length > 5 ? address.line1 : `${address.line1} - ${order.city ?? city}`,
            ...(address.line2 ? { secondLine: address.line2 } : {}),
            ...(order.city && order.city !== city ? { districtName: order.city } : {}),
            codAmount: order.codMinor / 100,
            itemsCount: Math.max(1, order.items),
            description: `Order ${order.orderNumber}`,
          });
        } catch (error) {
          const unknown = error instanceof BostaApiError && error.outcomeUnknown;
          await this.finishCreateRequest(tenantId, requestId, unknown ? "unknown" : "failed", null);
          throw error;
        }
        await this.finishCreateRequest(tenantId, requestId, "succeeded", delivery);
      }
      await this.shipments.create(tenantId, {
        orderId,
        sequence: await this.nextSequence(tenantId, orderId),
        carrier: "bosta",
        carrierShipmentId: delivery.id,
        trackingNumber: delivery.trackingNumber,
        status: "label_created",
        serviceLevel: null,
        labelUrl: null,
      });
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

  /* The request record is SATURN's own bookkeeping, written as the server
     (the person was already authorized by the route). */
  private async lastCreateRequest(tenantId: string, key: string): Promise<CreateRequestRecord | null> {
    return runAsServer(() =>
      withOrg(this.pool, tenantId, async (c) => {
        const r = await c.query<{ status: CreateRequestStatus; created_at: Date; response_body: string | null }>(
          `select status, created_at, response_body from shipment_requests
            where organization_id = $1 and idempotency_key = $2
            order by created_at desc limit 1`,
          [tenantId, key],
        );
        const row = r.rows[0];
        if (!row) return null;
        let delivery: CreateRequestRecord["delivery"] = null;
        try {
          const parsed = row.response_body ? (JSON.parse(row.response_body) as { id?: unknown; trackingNumber?: unknown }) : null;
          if (parsed && typeof parsed.id === "string" && typeof parsed.trackingNumber === "string") {
            delivery = { id: parsed.id, trackingNumber: parsed.trackingNumber };
          }
        } catch {
          delivery = null;
        }
        return { status: row.status, createdAt: row.created_at, delivery };
      }),
    );
  }

  private async startCreateRequest(tenantId: string, key: string): Promise<string> {
    return runAsServer(() =>
      withOrg(this.pool, tenantId, async (c) => {
        const r = await c.query<{ id: string }>(
          `insert into shipment_requests (organization_id, idempotency_key, status) values ($1, $2, 'pending') returning id`,
          [tenantId, key],
        );
        return r.rows[0]!.id;
      }),
    );
  }

  private async finishCreateRequest(
    tenantId: string,
    id: string,
    status: CreateRequestStatus,
    delivery: { id: string; trackingNumber: string } | null,
  ): Promise<void> {
    await runAsServer(() =>
      withOrg(this.pool, tenantId, (c) =>
        c.query(
          `update shipment_requests set status = $3, response_body = $4 where organization_id = $1 and id = $2`,
          [tenantId, id, status, delivery ? JSON.stringify(delivery) : null],
        ),
      ),
    );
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
        history_done: boolean;
      }>(
        `select api_key, webhook_secret, active, last_synced_at, last_sync_error,
                history_page, history_done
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

  /** The order a Bosta reference points to: `store:#1234` (Shopify) or an SATURN order number. */
  /**
   * The order a Bosta reference names: a Shopify order name in any of the
   * forms Bosta stores it ("store:#1234", "#1234", "1234"), or a SATURN
   * order number.
   */
  private async orderForReference(
    tenantId: string,
    reference: string | null,
  ): Promise<string | null> {
    if (!reference || !reference.trim()) return null;
    const names = referenceNames(reference);
    return withOrg(this.pool, tenantId, async (client) => {
      const r = await client.query<{ order_id: string }>(
        `select order_id from shopify_order_imports
          where organization_id = $1 and shopify_order_name = any($2::text[]) and order_id is not null
          order by received_at desc limit 1`,
        [tenantId, names],
      );
      if (r.rows[0]) return r.rows[0].order_id;
      const own = await client.query<{ id: string }>(
        `select id from orders
          where organization_id = $1
            and (order_number = any($2::text[]) or previous_order_number = any($2::text[]))
          limit 1`,
        [tenantId, [reference.trim(), ...names]],
      );
      return own.rows[0]?.id ?? null;
    });
  }

  /**
   * When the reference names no order: the receiver's mobile, among orders
   * placed in the 14 days before the delivery that have no Bosta shipment
   * yet. Taken only when it is unambiguous: one such order, or exactly one
   * whose total equals the cash Bosta collects.
   */
  private async orderForReceiver(tenantId: string, delivery: BostaDelivery): Promise<string | null> {
    if (!delivery.receiverPhone) return null;
    let phone: string;
    try {
      phone = normalizePhone(delivery.receiverPhone);
    } catch {
      return null;
    }
    const at = delivery.createdAt ?? delivery.updatedAt ?? new Date();
    return withOrg(this.pool, tenantId, async (client) => {
      const r = await client.query<{ id: string; total_minor: number }>(
        `select o.id, o.total_minor
           from orders o
           join customers c on c.id = o.customer_id
          where o.organization_id = $1 and c.phone = $2
            and o.created_at between $3::timestamptz - interval '14 days' and $3::timestamptz + interval '1 day'
            and not exists (select 1 from shipments s
                             where s.organization_id = o.organization_id and s.order_id = o.id
                               and s.carrier = 'bosta')
          order by o.created_at desc
          limit 5`,
        [tenantId, phone, at.toISOString()],
      );
      if (r.rows.length === 1) return r.rows[0]!.id;
      if (delivery.codMinor !== null && delivery.codMinor !== undefined) {
        const same = r.rows.filter((o) => o.total_minor === delivery.codMinor);
        if (same.length === 1) return same[0]!.id;
      }
      return null;
    });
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
    if (last && last.carrierStatus === String(delivery.stateCode)) return false;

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

    const target = orderTargetFor(status);
    if (target) {
      const current = await withOrg(this.pool, tenantId, async (client) => {
        const r = await client.query<{ status: OrderState }>(
          `select status from orders where organization_id = $1 and id = $2`,
          [tenantId, shipment.orderId],
        );
        return r.rows[0]?.status ?? null;
      });
      if (current) {
        // The state machine walks every step up to Bosta's state; only the
        // last one is what Bosta reported. The ones before it (e.g.
        // "confirmed" for an order that was only validated) are marked as
        // implied, so the timeline never shows them as someone's action.
        const steps = pathTo(current, target);
        for (const [index, step] of steps.entries()) {
          await this.lifecycle.transition(
            tenantId,
            shipment.orderId,
            step,
            null,
            `Bosta: ${delivery.stateValue}`,
            { source: "carrier", at: occurredAt, implied: index < steps.length - 1 },
          );
        }
      }
    }
    return true;
  }

  /** Finds or creates the shipment for a Bosta delivery that belongs to `orderId`. */
  private async shipmentFor(
    tenantId: string,
    orderId: string,
    delivery: BostaDelivery,
  ) {
    const found = await this.shipments.getByTrackingNumber(
      tenantId,
      delivery.trackingNumber,
    );
    if (found) {
      if (found.orderId !== orderId) throw new BostaTrackingTakenError();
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
    });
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
  async trackOrder(tenantId: string, orderId: string, trackingNumber: unknown) {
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
    const { shipment } = await this.shipmentFor(tenantId, orderId, delivery);
    await this.apply(
      tenantId,
      shipment.id,
      delivery,
      delivery.updatedAt ?? new Date(),
    );
    return (await this.shipments.getById(tenantId, shipment.id))!;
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
    { orderId: string; orderNumber: string; status: string; since: Date }[]
  > {
    return withOrg(this.pool, tenantId, async (c) => {
      const { rows } = await c.query(
        `select o.id, o.order_number, o.status, o.updated_at
           from orders o
          where o.organization_id = $1
            and o.status in ('label_created','shipped','out_for_delivery')
            and not exists (select 1 from shipments s
                             where s.organization_id = o.organization_id and s.order_id = o.id
                               and s.tracking_number is not null)
          order by o.updated_at asc limit 500`,
        [tenantId],
      );
      return rows.map((r) => ({ orderId: r.id, orderNumber: r.order_number, status: r.status, since: r.updated_at }));
    });
  }

  async sync(tenantId: string): Promise<SyncSummary> {
    const result = await this.tenantLock(tenantId, () => this.syncUnlocked(tenantId));
    if (result !== null) return result;
    // Another pass for this business is running right now; it covers this one.
    return { checked: 0, linked: 0, updated: 0, unmatched: 0, historyComplete: false, busy: true };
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
      historyComplete: row.history_done,
    };
    const seen = new Set<string>();
    try {
      // The newest pages every time, then older history from where the last
      // sync stopped, within a time budget (newest first, like orders).
      const deadline = Date.now() + HISTORY_BUDGET_MS;
      let historyPage = Math.max(row.history_page, RECENT_PAGES + 1);
      const pages = (function* () {
        for (let p = 1; p <= RECENT_PAGES; p++) yield { page: p, history: false };
        if (!row.history_done) {
          for (;;) yield { page: historyPage, history: true };
        }
      })();
      for (const { page, history } of pages) {
        if (history && Date.now() >= deadline) break;
        if (page > 1) await new Promise((r) => setTimeout(r, PAGE_PAUSE_MS));
        let deliveries: BostaDelivery[];
        try {
          deliveries = await client.searchDeliveries(page);
        } catch (error) {
          // Older history can wait: keep what this run read and continue
          // from the same page next sync (the newest pages are still required).
          if (history) break;
          throw error;
        }
        if (history) {
          historyPage = page + 1;
          if (deliveries.length < 50) summary.historyComplete = true;
        }
        if (page > 1 && !pageBringsNew(deliveries, seen)) {
          // The page repeats deliveries already read in this run: Bosta did
          // not move to the next page, so nothing older can be read. Stop
          // here instead of asking for the same page again every sync.
          summary.historyComplete = true;
          break;
        }
        for (const delivery of deliveries) {
          if (seen.has(delivery.trackingNumber)) continue;
          seen.add(delivery.trackingNumber);
          summary.checked++;
          let shipment = await this.shipments.getByTrackingNumber(
            tenantId,
            delivery.trackingNumber,
          );
          if (!shipment) {
            const orderId =
              (await this.orderForReference(tenantId, delivery.businessReference)) ??
              (await this.orderForReceiver(tenantId, delivery));
            if (!orderId) {
              summary.unmatched++;
              continue;
            }
            shipment = (await this.shipmentFor(tenantId, orderId, delivery))
              .shipment;
            summary.linked++;
          }
          if (
            await this.apply(
              tenantId,
              shipment.id,
              delivery,
              delivery.updatedAt ?? new Date(),
            )
          ) {
            summary.updated++;
          }
        }
        if (deliveries.length < 50) {
          // A short page is the oldest delivery: everything has been read.
          summary.historyComplete = true;
          if (!history) historyPage = page + 1;
          break;
        }
      }
      await withOrg(this.pool, tenantId, (c) =>
        c.query(
          `update bosta_connections set history_page = $2, history_done = $3 where organization_id = $1`,
          [tenantId, historyPage, summary.historyComplete],
        ),
      );

      const active = (await this.shipments.list(tenantId, {}))
        .filter(
          (s) =>
            s.carrier === "bosta" &&
            s.trackingNumber &&
            !seen.has(s.trackingNumber) &&
            !TERMINAL.includes(s.status),
        )
        .slice(0, REFRESH_LIMIT);
      for (const shipment of active) {
        try {
          const delivery = await client.getDelivery(shipment.trackingNumber!);
          summary.checked++;
          if (
            await this.apply(
              tenantId,
              shipment.id,
              delivery,
              delivery.updatedAt ?? new Date(),
            )
          ) {
            summary.updated++;
          }
        } catch (error) {
          if (!(
            error instanceof BostaApiError && error.code === "bosta-not-found"
          ))
            throw error;
        }
      }
      await this.recordSync(tenantId, null);
      return summary;
    } catch (error) {
      await this.recordSync(
        tenantId,
        error instanceof Error ? error.message : String(error),
      );
      throw error;
    }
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

    let shipment = await this.shipments.getByTrackingNumber(
      tenantId,
      trackingNumber,
    );
    if (!shipment) {
      const orderId = await this.orderForReference(
        tenantId,
        b.businessReference ?? null,
      );
      if (!orderId) return "unmatched";
      shipment = (
        await this.shipmentFor(tenantId, orderId, {
          id: b._id ?? trackingNumber,
          trackingNumber,
          stateCode,
          stateValue: "",
          businessReference: b.businessReference ?? null,
          updatedAt: occurredAt,
          timeline: [],
        })
      ).shipment;
    }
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
