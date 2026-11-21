/**
 * Pure warehouse rules (MR-14, MR-15, MR-16), kept free of I/O so they can
 * be tested without a database.
 */

export interface ExpectedItem {
  barcode: string;
  quantity: number;
}

export interface ScanMatch {
  ok: boolean;
  /** Barcodes the order needs but were not scanned, with the shortfall. */
  missing: { barcode: string; quantity: number }[];
  /** Scanned barcodes the order does not contain (or too many of). */
  unexpected: { barcode: string; quantity: number }[];
}

/**
 * Compares the scanned barcodes with the order's lines. Barcodes are unique
 * per variant, so a black M scanned for a black L does not match.
 */
export function matchScans(expected: ExpectedItem[], scanned: string[]): ScanMatch {
  const need = new Map<string, number>();
  for (const item of expected) {
    need.set(item.barcode, (need.get(item.barcode) ?? 0) + item.quantity);
  }
  const got = new Map<string, number>();
  for (const barcode of scanned) {
    got.set(barcode, (got.get(barcode) ?? 0) + 1);
  }
  const missing: { barcode: string; quantity: number }[] = [];
  const unexpected: { barcode: string; quantity: number }[] = [];
  for (const [barcode, quantity] of need) {
    const have = got.get(barcode) ?? 0;
    if (have < quantity) missing.push({ barcode, quantity: quantity - have });
  }
  for (const [barcode, quantity] of got) {
    const want = need.get(barcode) ?? 0;
    if (quantity > want) unexpected.push({ barcode, quantity: quantity - want });
  }
  return { ok: missing.length === 0 && unexpected.length === 0, missing, unexpected };
}

/** "HH:MM" to minutes after midnight; null when malformed. */
export function parseCutoff(value: string): number | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

/**
 * True when the parcel left the warehouse by the cutoff on the day it was
 * packed. Times are compared in UTC; the tenant timezone is not applied yet.
 */
export function handoverMetCutoff(
  packedAt: Date,
  handedOverAt: Date,
  cutoff: string,
): boolean {
  const cutoffMinutes = parseCutoff(cutoff);
  if (cutoffMinutes === null) return false;
  const deadline = new Date(packedAt);
  deadline.setUTCHours(0, 0, 0, 0);
  deadline.setUTCMinutes(cutoffMinutes);
  return handedOverAt.getTime() <= deadline.getTime();
}

/** Units per hour over a span; a span under one hour counts as one hour. */
export function ratePerHour(units: number, first: Date, last: Date): number {
  const hours = Math.max((last.getTime() - first.getTime()) / 3_600_000, 1);
  return Math.round((units / hours) * 10) / 10;
}
