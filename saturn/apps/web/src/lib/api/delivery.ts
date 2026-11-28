import { apiFetch } from "./client";

/** Wire shape of `GET /v1/analytics/delivery` (apps/api/src/delivery-analytics). */
export interface DeliveryKpis {
  period: { from: string; to: string };
  shipments: number;
  delivered: number;
  returnedToSender: number;
  withException: number;
  avgOrderToHandoverHours: number | null;
  avgTransitHours: number | null;
  avgFullCycleHours: number | null;
  deliverySuccessRate: number | null;
  rtoRate: number | null;
  exceptionRate: number | null;
  firstAttemptDeliveryRate: number | null;
  avgAttemptsPerDelivered: number | null;
  cod: {
    expectedMinor: number;
    collectedMinor: number;
    gapMinor: number;
    collectionRate: number | null;
  };
}

export async function getDeliveryKpis(params: {
  from?: string;
  to?: string;
}): Promise<DeliveryKpis> {
  const search = new URLSearchParams();
  if (params.from) search.set("from", params.from);
  if (params.to) search.set("to", params.to);
  const qs = search.toString();
  return apiFetch(`/v1/analytics/delivery${qs ? `?${qs}` : ""}`);
}
