import { describe, expect, it } from "vitest";

import type { ShipmentStore } from "../src/contexts/fulfillment/shipments/types";
import { ShipmentService } from "../src/contexts/fulfillment/shipments/service";

const TENANT = "00000000-0000-4000-8000-00000000a901";

function makeService(options: {
  known?: { occurredAt: Date }[];
  orderStatus: string;
  shipmentStatus?: string;
  lifecycle?: { transitions: Array<{ to: unknown; note?: string }> };
}) {
  const events: string[] = [];
  const store = {
    getById: async () => ({
      id: "shipment-1",
      tenantId: TENANT,
      orderId: "order-1",
      sequence: 1,
      carrier: "testco",
      carrierShipmentId: "c-1",
      trackingNumber: "TRK-1",
      status: options.shipmentStatus ?? "label_created",
      serviceLevel: null,
      labelUrl: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    }),
    addEvent: async () => {
      events.push("event");
      return {} as never;
    },
    listEvents: async () => options.known ?? [],
    updateStatus: async (_t: string, _i: string, status: string) => { events.push(status); },
  } as unknown as ShipmentStore;

  const orderUpdates: string[] = [];
  const orderStore = {
    getById: async () => ({
      order: { id: "order-1", status: options.orderStatus },
    }),
    updateStatus: async (_t: string, _o: string, status: string) => {
      orderUpdates.push(status);
    },
  };

  return {
    service: new ShipmentService({
      store,
      carrier: {} as never,
      clock: { now: () => new Date("2026-11-14T10:00:00Z") },
      orderStore,
      ...(options.lifecycle
        ? {
            lifecycle: {
              transition: async (
                _t: string,
                _o: string,
                to: unknown,
                actor: unknown,
                note?: string,
              ) => {
                options.lifecycle!.transitions.push({
                  to,
                  ...(note !== undefined ? { note } : {}),
                });
                return {
                  from: "x",
                  to: to as never,
                  releasedReservations: 0,
                  shippedReservations: 1,
                };
              },
            },
          }
        : {}),
    } as never),
    orderUpdates,
    events,
  };
}

const MAPPING = { carrier_accepted: "carrier_accepted" as const };

describe("carrier status → order lifecycle (I-14)", () => {
  it("walks the lifecycle to shipped instead of writing the order status directly", async () => {
    const transitions: Array<{ to: unknown; note?: string }> = [];
    const { service, orderUpdates } = makeService({
      orderStatus: "confirmed",
      lifecycle: { transitions },
    });

    const result = await service.applyCarrierStatus(
      TENANT,
      "shipment-1",
      "carrier_accepted",
      MAPPING,
    );

    expect(result).toEqual({ unmapped: false, status: "carrier_accepted" });
    expect(transitions.map((t) => t.to)).toEqual([
      "allocated",
      "label_created",
      "shipped",
    ]);
    expect(transitions[0]!.note).toContain("carrier_accepted");
    expect(orderUpdates).toEqual([]);
  });

  it("never skips validation: an order still pending gets no automatic transitions", async () => {
    const transitions: Array<{ to: unknown; note?: string }> = [];
    const { service, orderUpdates } = makeService({
      orderStatus: "pending",
      lifecycle: { transitions },
    });

    const result = await service.applyCarrierStatus(
      TENANT,
      "shipment-1",
      "carrier_accepted",
      MAPPING,
    );

    expect(result).toEqual({ unmapped: false, status: "carrier_accepted" });
    expect(transitions).toEqual([]);
    expect(orderUpdates).toEqual([]);
  });

  it("keeps the direct update for callers wired without a lifecycle", async () => {
    const { service, orderUpdates } = makeService({ orderStatus: "confirmed" });

    await service.applyCarrierStatus(
      TENANT,
      "shipment-1",
      "carrier_accepted",
      MAPPING,
    );

    expect(orderUpdates).toEqual(["shipped"]);
  });

  it("late news is kept in the history and does not turn the parcel back", async () => {
    const { service, orderUpdates, events } = makeService({ orderStatus: "confirmed", known: [{ occurredAt: new Date("2026-11-14T09:00:00Z") }] });
    expect(await service.applyCarrierStatus(TENANT, "shipment-1", "carrier_accepted", MAPPING, new Date("2026-11-14T08:00:00Z"))).toEqual({ unmapped: false, status: "label_created" });
    expect(events).toEqual(["event"]);
    // Yet the parcel did leave: the order is told, however late.
    expect(orderUpdates).toContain("shipped");
  });

  it("news of a parcel cancelled since moves no order", async () => {
    const { service, orderUpdates } = makeService({ orderStatus: "confirmed", shipmentStatus: "cancelled", known: [{ occurredAt: new Date("2026-11-14T09:00:00Z") }] });
    await service.applyCarrierStatus(TENANT, "shipment-1", "carrier_accepted", MAPPING, new Date("2026-11-14T08:00:00Z"));
    expect(orderUpdates).toEqual([]);
  });
});
