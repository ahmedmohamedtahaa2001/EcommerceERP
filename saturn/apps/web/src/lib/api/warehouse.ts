import { apiFetch } from "./client";

/** Mirrors apps/api/src/warehouse (MR-13 to MR-16). */
export interface WorkerMetrics {
  workerId: string;
  name: string | null;
  linesPicked: number;
  linesPerHour: number | null;
  packs: number;
  packErrors: number;
  packAccuracy: number | null;
  handoverCutoffCompliance: number | null;
}

export function createBatch(orderIds: string[]) {
  return apiFetch<{
    batchId: string;
    lines: number;
    items: { lineId: string; orderNumber: string; sku: string; quantity: number }[];
  }>("/v1/warehouse/batches", {
    method: "POST",
    body: { orderIds },
  });
}

export function pickLine(batchId: string, lineId: string, quantity: number) {
  return apiFetch<{ pickedQuantity: number; batchStatus: string }>(
    `/v1/warehouse/batches/${encodeURIComponent(batchId)}/lines/${encodeURIComponent(lineId)}/pick`,
    { method: "POST", body: { quantity } },
  );
}

export function packOrder(orderId: string, scannedBarcodes: string[], photoUrl: string) {
  return apiFetch<{ packRecordId: string }>(`/v1/warehouse/orders/${encodeURIComponent(orderId)}/pack`, {
    method: "POST",
    body: { scannedBarcodes, photoUrl },
  });
}

export interface PackCheck {
  ok: boolean;
  missing: { barcode: string; quantity: number }[];
  unexpected: { barcode: string; quantity: number }[];
}
export const PACK_PROBLEM_REASONS = ["item_missing", "item_damaged", "wrong_item", "other"] as const;
/** The order can't be packed: opens a problem; the order itself stays as it is. */
export const reportPackProblem = (orderId: string, body: { reason: string; note: string }) =>
  apiFetch<{ problemId: string; orderId: string }>(`/v1/warehouse/orders/${encodeURIComponent(orderId)}/pack-problem`, { method: "POST", body });

/** Compares what was scanned so far with the order; saves nothing. */
export function checkPack(orderId: string, scannedBarcodes: string[]) {
  return apiFetch<PackCheck>(`/v1/warehouse/orders/${encodeURIComponent(orderId)}/pack-check`, { method: "POST", body: { scannedBarcodes } });
}

export function getWarehouseMetrics(params: { from?: string; to?: string }) {
  const search = new URLSearchParams();
  if (params.from) search.set("from", params.from);
  if (params.to) search.set("to", params.to);
  return apiFetch<{ cutoff: string; workers: WorkerMetrics[] }>(`/v1/warehouse/metrics?${search}`);
}

/** Where one order stands on the warehouse floor. */
export interface WarehouseProgress {
  orderId: string;
  orderNumber: string;
  status: string;
  customerName: string | null;
  units: number;
  inBatch: boolean;
  pickedUnits: number;
  packedAt: string | null;
  photoUrl: string | null;
  handedOverAt: string | null;
}

/** `GET /v1/warehouse/queue`: orders ready to pick or not yet handed over. */
export function getWarehouseQueue(): Promise<{ orders: WarehouseProgress[] }> {
  return apiFetch("/v1/warehouse/queue");
}

/** `GET /v1/warehouse/orders/:id/progress`. */
export function getWarehouseProgress(orderId: string): Promise<WarehouseProgress> {
  return apiFetch(`/v1/warehouse/orders/${encodeURIComponent(orderId)}/progress`);
}
