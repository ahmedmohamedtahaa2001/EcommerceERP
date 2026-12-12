/**
 * Tracking normalization: map raw carrier status codes to internal statuses.
 * The mapping is data (JSON per carrier), not code. An unknown raw code does
 * NOT throw — it creates an exception `UNMAPPED_CARRIER_STATUS` and leaves
 * the shipment unchanged.
 */

import type { CarrierStatus } from "@saturn/integrations";

import { BOSTA_STATES } from "../../integration/integrations/bosta/status";

export type StatusMapping = Record<string, CarrierStatus>;

export interface NormalizeResult {
  raw: string;
  status: CarrierStatus | null; // null when unmapped
  unmapped: boolean;
}

export function normalizeStatus(
  mapping: StatusMapping,
  rawCode: string,
): NormalizeResult {
  const status = mapping[rawCode];
  if (!status) {
    return { raw: rawCode, status: null, unmapped: true };
  }
  return { raw: rawCode, status, unmapped: false };
}

/** Bosta's real state codes (see integrations/bosta/status.ts), keyed as text. */
export const BOSTA_STATUS_MAP: StatusMapping = Object.fromEntries(
  Object.entries(BOSTA_STATES).map(([code, status]) => [code, status]),
);
