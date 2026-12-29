export interface ShipmentRecord {
  id: string;
  tenantId: string;
  orderId: string;
  sequence: number;
  carrier: string;
  carrierShipmentId: string | null;
  trackingNumber: string | null;
  status: string;
  serviceLevel: string | null;
  labelUrl: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/** How a shipment was tied to its order. */
export type ShipmentLinkMethod = "created" | "shopify_tracking" | "reference" | "phone_and_amount" | "manual";

export interface ShipmentEventRecord {
  id: string;
  tenantId: string;
  shipmentId: string;
  carrierStatus: string;
  status: string;
  occurredAt: Date;
  location: string | null;
  description: string | null;
  raw: string | null;
  createdAt: Date;
}

export interface ShipmentStore {
  getById(tenantId: string, id: string): Promise<ShipmentRecord | null>;
  list(
    tenantId: string,
    filter?: {
      orderId?: string;
      status?: string;
      limit?: number;
      cursor?: { createdAt: string; id: string } | null;
    },
  ): Promise<ShipmentRecord[]>;
  getByTrackingNumber(
    tenantId: string,
    trackingNumber: string,
  ): Promise<ShipmentRecord | null>;
  getByOrderSequence(
    tenantId: string,
    orderId: string,
    sequence: number,
  ): Promise<ShipmentRecord | null>;
  create(
    tenantId: string,
    data: {
      orderId: string;
      sequence: number;
      carrier: string;
      carrierShipmentId: string | null;
      trackingNumber: string | null;
      status: string;
      serviceLevel: string | null;
      labelUrl: string | null;
      /** Why it belongs to the order. */
      linkMethod?: ShipmentLinkMethod;
    },
  ): Promise<ShipmentRecord>;
  updateStatus(
    tenantId: string,
    id: string,
    status: string,
    carrierShipmentId?: string | null,
    trackingNumber?: string | null,
  ): Promise<void>;
  addEvent(
    tenantId: string,
    shipmentId: string,
    event: {
      carrierStatus: string;
      status: string;
      occurredAt: Date;
      location?: string | null;
      description?: string | null;
      raw?: string | null;
    },
  ): Promise<ShipmentEventRecord>;
  listEvents(
    tenantId: string,
    shipmentId: string,
  ): Promise<ShipmentEventRecord[]>;
}

export interface ShipmentServiceDeps {
  store: ShipmentStore;
  carrier: import("@saturn/integrations").ShippingCarrier;
  clock: { now(): Date };
  /**
   * The order lifecycle. When present, an order is moved through it (so
   * reserved stock is released or fulfilled as if a person did it);
   * `orderStore.updateStatus` is then only a fallback for callers wired
   * without one.
   */
  lifecycle?: Pick<
    import("../../sales/orders/lifecycle-service").OrderLifecycleService,
    "transition"
  >;
  /** Called after a delivery exception is stored (MR-11) to open its task. */
  onDeliveryException?: (
    tenantId: string,
    shipment: { id: string; orderId: string },
    carrierStatus: string,
    now: Date,
  ) => Promise<void>;
  orderStore?: {
    getById(
      tenantId: string,
      id: string,
    ): Promise<{ order: { id: string; status: string } } | null>;
    updateStatus(
      tenantId: string,
      orderId: string,
      status: string,
      actor?: { type: "user" | "api_key"; id: string } | null,
      note?: string,
      event?: import("../../sales/orders/types").OrderEventContext,
    ): Promise<void>;
  };
}
