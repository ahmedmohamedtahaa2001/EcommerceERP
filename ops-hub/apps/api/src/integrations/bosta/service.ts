import { randomBytes, timingSafeEqual } from "node:crypto";

import { withTenant } from "@ops-hub/db";
import type { OrderState } from "@ops-hub/domain";
import { DomainError } from "@ops-hub/shared";
import type { Pool } from "pg";

import type { OrderLifecycleService } from "../../orders/lifecycle-service";
import type { ShipmentStore } from "../../shipments/types";
import { BostaApiError, BostaClient, type BostaDelivery } from "./client";
import { BOSTA_STATES, orderTargetFor, pathTo } from "./status";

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
}

const TERMINAL = [
  "delivered",
  "returned_to_sender",
  "cancelled",
  "lost_claim_required",
];
const SEARCH_PAGES = 4;
const REFRESH_LIMIT = 50;

type ClientFactory = (
  apiKey: string,
) => Pick<BostaClient, "getDelivery" | "searchDeliveries">;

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
  ) {}

  private async connection(tenantId: string) {
    return withTenant(this.pool, tenantId, async (client) => {
      const r = await client.query<{
        api_key: string;
        webhook_secret: string;
        active: boolean;
        last_synced_at: Date | null;
        last_sync_error: string | null;
      }>(
        `select api_key, webhook_secret, active, last_synced_at, last_sync_error
           from bosta_connections where tenant_id = $1`,
        [tenantId],
      );
      return r.rows[0] ?? null;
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
    await withTenant(this.pool, tenantId, async (client) => {
      if (!existing) {
        await client.query(
          `insert into bosta_connections (tenant_id, api_key, webhook_secret, active)
           values ($1, $2, $3, $4)`,
          [tenantId, apiKey, randomBytes(24).toString("hex"), active],
        );
      } else {
        await client.query(
          `update bosta_connections
              set api_key = case when $2 = '' then api_key else $2 end,
                  active = $3, updated_at = now()
            where tenant_id = $1`,
          [tenantId, apiKey, active],
        );
      }
    });
  }

  async deleteConnection(tenantId: string): Promise<boolean> {
    return withTenant(this.pool, tenantId, async (client) => {
      const r = await client.query(
        `delete from bosta_connections where tenant_id = $1`,
        [tenantId],
      );
      return (r.rowCount ?? 0) > 0;
    });
  }

  /** The order a Bosta reference points to: `store:#1234` (Shopify) or an Ops Hub order number. */
  private async orderForReference(
    tenantId: string,
    reference: string | null,
  ): Promise<string | null> {
    if (!reference) return null;
    const shopifyName = reference.includes(":")
      ? reference.slice(reference.lastIndexOf(":") + 1)
      : null;
    return withTenant(this.pool, tenantId, async (client) => {
      if (shopifyName) {
        const r = await client.query<{ order_id: string }>(
          `select order_id from shopify_order_imports
            where tenant_id = $1 and shopify_order_name = $2 and order_id is not null
            order by received_at desc limit 1`,
          [tenantId, shopifyName.trim()],
        );
        if (r.rows[0]) return r.rows[0].order_id;
      }
      const r = await client.query<{ id: string }>(
        `select id from orders where tenant_id = $1 and order_number = $2 limit 1`,
        [tenantId, reference.trim()],
      );
      return r.rows[0]?.id ?? null;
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
    if (status !== shipment.status) {
      await this.shipments.updateStatus(tenantId, shipmentId, status);
    }

    const target = orderTargetFor(status);
    if (target) {
      const current = await withTenant(this.pool, tenantId, async (client) => {
        const r = await client.query<{ status: OrderState }>(
          `select status from orders where tenant_id = $1 and id = $2`,
          [tenantId, shipment.orderId],
        );
        return r.rows[0]?.status ?? null;
      });
      if (current) {
        for (const step of pathTo(current, target)) {
          await this.lifecycle.transition(
            tenantId,
            shipment.orderId,
            step,
            null,
            `Bosta: ${delivery.stateValue}`,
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
    const exists = await withTenant(
      this.pool,
      tenantId,
      async (client) =>
        (
          await client.query(
            `select 1 from orders where tenant_id = $1 and id = $2`,
            [tenantId, orderId],
          )
        ).rowCount,
    );
    if (!exists) throw new BostaOrderNotFoundError();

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
  async sync(tenantId: string): Promise<SyncSummary> {
    const row = await this.connection(tenantId);
    if (!row || !row.active) throw new BostaNotConnectedError();
    const client = this.clientFor(row.api_key);
    const summary: SyncSummary = {
      checked: 0,
      linked: 0,
      updated: 0,
      unmatched: 0,
    };
    const seen = new Set<string>();
    try {
      for (let page = 1; page <= SEARCH_PAGES; page++) {
        const deliveries = await client.searchDeliveries(page);
        for (const delivery of deliveries) {
          seen.add(delivery.trackingNumber);
          summary.checked++;
          let shipment = await this.shipments.getByTrackingNumber(
            tenantId,
            delivery.trackingNumber,
          );
          if (!shipment) {
            const orderId = await this.orderForReference(
              tenantId,
              delivery.businessReference,
            );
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
        if (deliveries.length < 50) break;
      }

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
    await withTenant(this.pool, tenantId, async (client) => {
      await client.query(
        `update bosta_connections set last_synced_at = now(), last_sync_error = $2 where tenant_id = $1`,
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
    const row = await this.connection(tenantId);
    if (!row || !row.active) return "not-connected";
    const given = Buffer.from(authorization);
    const expected = Buffer.from(row.webhook_secret);
    if (given.length !== expected.length || !timingSafeEqual(given, expected))
      return "unauthorized";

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
