import { apiFetch } from "./client";

export interface BostaConnection {
  active: boolean;
  hasApiKey: boolean;
  /** Present only for people who may change settings. */
  webhookSecret: string | null;
  lastSyncedAt: string | null;
  lastSyncError: string | null;
}

export interface BostaSyncSummary {
  checked: number;
  linked: number;
  updated: number;
  unmatched: number;
  failed: number;
  historyStatus: "not_started" | "running" | "partial" | "complete" | "failed";
  /** Another sync was already running, so this one did nothing. */
  busy?: boolean;
}

export interface Shipment {
  id: string;
  orderId: string;
  sequence: number;
  carrier: string;
  carrierShipmentId: string | null;
  trackingNumber: string | null;
  status: string;
  createdAt: string;
  updatedAt: string;
}

export interface ShipmentEvent {
  id: string;
  carrierStatus: string;
  status: string;
  occurredAt: string;
  description: string | null;
}

export function getBostaConnection(): Promise<{
  connection: BostaConnection | null;
  webhookPath: string;
}> {
  return apiFetch("/v1/integrations/bosta");
}

/** Leave `apiKey` out to keep the saved key. A new key is checked with Bosta before saving. */
export function saveBostaConnection(body: {
  apiKey?: string;
  active?: boolean;
}): Promise<{ connection: BostaConnection }> {
  return apiFetch("/v1/integrations/bosta", { method: "PUT", body });
}

export function disconnectBosta(): Promise<void> {
  return apiFetch<void>("/v1/integrations/bosta", { method: "DELETE" });
}

export function syncBosta(): Promise<BostaSyncSummary> {
  return apiFetch("/v1/integrations/bosta/sync", { method: "POST" });
}

export function attachBostaTracking(
  orderId: string,
  trackingNumber: string,
  sure = false,
): Promise<Shipment> {
  return apiFetch(`/v1/orders/${encodeURIComponent(orderId)}/bosta-tracking`, {
    method: "POST",
    body: { trackingNumber, ...(sure ? { sure } : {}) },
  });
}

export function listOrderShipments(
  orderId: string,
): Promise<{ shipments: Shipment[] }> {
  return apiFetch("/v1/shipments", { searchParams: { orderId } });
}

export function getShipmentHistory(
  id: string,
): Promise<{ shipment: Shipment; events: ShipmentEvent[] }> {
  return apiFetch(`/v1/shipments/${encodeURIComponent(id)}/status`);
}

export interface BostaDeliveryRow {
  trackingNumber: string;
  stateValue: string;
  businessReference: string | null;
  updatedAt: string | null;
  orderId: string | null;
  linked: boolean;
}

/** One page of the business's Bosta deliveries, with the ERP order each matches. */
export function listBostaDeliveries(page = 1, signal?: AbortSignal): Promise<{
  page: number;
  deliveries: BostaDeliveryRow[];
}> {
  return apiFetch(`/v1/integrations/bosta/deliveries?page=${page}`, signal ? { signal } : {});
}
