import type { ShipmentServiceDeps, ShipmentRecord } from "./types";
import { normalizeStatus, type StatusMapping } from "./normalize";
import type { CarrierStatus } from "@saturn/integrations";
import { mayChangeStatus, orderTargetFor, pathTo } from "../../integration/integrations/bosta/status";

export class ShipmentNotFoundError extends Error {
  readonly statusCode = 404;
  readonly code = "shipment-not-found";
  constructor() {
    super("Shipment not found.");
    this.name = "ShipmentNotFoundError";
  }
}

export class ShipmentService {
  constructor(private readonly deps: ShipmentServiceDeps) {}

  async list(
    tenantId: string,
    filter: {
      orderId?: string;
      status?: string;
      limit?: number;
      cursor?: { createdAt: string; id: string } | null;
    } = {},
  ): Promise<ShipmentRecord[]> {
    return this.deps.store.list(tenantId, filter);
  }

  async findByTrackingNumber(
    tenantId: string,
    trackingNumber: string,
  ): Promise<ShipmentRecord | null> {
    return this.deps.store.getByTrackingNumber(tenantId, trackingNumber);
  }

  async getById(tenantId: string, id: string): Promise<ShipmentRecord> {
    const s = await this.deps.store.getById(tenantId, id);
    if (!s) throw new ShipmentNotFoundError();
    return s;
  }

  async getStatus(tenantId: string, id: string) {
    const s = await this.deps.store.getById(tenantId, id);
    if (!s) throw new ShipmentNotFoundError();
    const events = await this.deps.store.listEvents(tenantId, id);
    return { shipment: s, events };
  }

  async getStatusByTrackingNumber(tenantId: string, trackingNumber: string) {
    const s = await this.deps.store.getByTrackingNumber(
      tenantId,
      trackingNumber,
    );
    if (!s) throw new ShipmentNotFoundError();
    const events = await this.deps.store.listEvents(tenantId, s.id);
    return { shipment: s, events };
  }

  /** Apply a raw carrier status update: normalize, record the event, update
   * the shipment, and transition the order to `shipped` only when the
   * normalized status is `carrier_accepted`. */
  async applyCarrierStatus(
    tenantId: string,
    shipmentId: string,
    rawStatus: string,
    mapping: StatusMapping,
    occurredAt: Date = this.deps.clock.now(),
  ): Promise<{ unmapped: boolean; status: string | null }> {
    const norm = normalizeStatus(mapping, rawStatus);
    const shipment = await this.deps.store.getById(tenantId, shipmentId);
    if (!shipment) throw new ShipmentNotFoundError();

    if (norm.unmapped) {
      return { unmapped: true, status: null };
    }

    const newest = (await this.deps.store.listEvents(tenantId, shipmentId)).reduce<Date | null>((n, e) => (n === null || e.occurredAt > n ? e.occurredAt : n), null);
    await this.deps.store.addEvent(tenantId, shipmentId, {
      carrierStatus: rawStatus,
      status: norm.status!,
      occurredAt,
      raw: JSON.stringify({ raw: rawStatus }),
    });
    // Late news stays in the history, but doesn't undo what is known by now.
    const late = !mayChangeStatus({ current: shipment.status as CarrierStatus, next: norm.status! as CarrierStatus, occurredAt, newestRecordedAt: newest });
    // Except that the parcel left: the order still has to be told, however late, unless the parcel was cancelled.
    if (late && (norm.status !== "carrier_accepted" || shipment.status === "cancelled")) {
      return { unmapped: false, status: shipment.status };
    }
    if (!late) {
      await this.deps.store.updateStatus(
        tenantId,
        shipmentId,
        norm.status!,
        shipment.carrierShipmentId,
        shipment.trackingNumber,
      );
    }

    if (norm.status === "delivery_exception" && this.deps.onDeliveryException) {
      await this.deps.onDeliveryException(
        tenantId,
        { id: shipmentId, orderId: shipment.orderId },
        rawStatus,
        occurredAt,
      );
    }

    if (norm.status === "carrier_accepted" && this.deps.orderStore) {
      const order = await this.deps.orderStore.getById(
        tenantId,
        shipment.orderId,
      );
      const current = order?.order.status;
      const target = orderTargetFor("carrier_accepted");
      if (current && target) {
        if (this.deps.lifecycle) {
          // Roadmap I-14: the same path the Bosta service takes, so reserved
          // stock is handled as if a person moved the order themselves. An
          // order still pending (never validated) gets no automatic steps.
          const steps = pathTo(current as never, target);
          for (const [index, step] of steps.entries()) {
            await this.deps.lifecycle.transition(
              tenantId,
              shipment.orderId,
              step,
              null,
              `Carrier: ${rawStatus}`,
              { source: "carrier", at: occurredAt, implied: index < steps.length - 1 },
            );
          }
        } else {
          // Legacy direct update for callers wired without a lifecycle.
          await this.deps.orderStore.updateStatus(
            tenantId,
            shipment.orderId,
            target,
            null,
            `Carrier: ${rawStatus}`,
            { source: "carrier", at: occurredAt },
          );
        }
      }
    }

    return { unmapped: false, status: late ? shipment.status : norm.status };
  }
}
