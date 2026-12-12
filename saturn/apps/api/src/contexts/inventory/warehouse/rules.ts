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
 * True when the parcel left the warehouse by the handover cutoff, in the
 * warehouse's local time (Cairo by default). An order packed after the day's
 * cutoff is due at the next day's.
 */
export function handoverMetCutoff(
  packedAt: Date,
  handedOverAt: Date,
  cutoff: string,
  timeZone = "Africa/Cairo",
): boolean {
  const cutoffMinutes = parseCutoff(cutoff);
  if (cutoffMinutes === null) return false;
  // The cutoff is a local time in the warehouse's zone. An order packed after
  // today's cutoff is due at tomorrow's cutoff.
  let deadline = zonedTime(packedAt, cutoffMinutes, timeZone);
  if (deadline.getTime() < packedAt.getTime()) {
    deadline = zonedTime(new Date(packedAt.getTime() + 86_400_000), cutoffMinutes, timeZone);
  }
  return handedOverAt.getTime() <= deadline.getTime();
}

/** The instant at `minutes` past local midnight in `timeZone`, on the local day of `at`. */
function zonedTime(at: Date, minutes: number, timeZone: string): Date {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone, year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
    }).formatToParts(at).map((p) => [p.type, p.value]),
  );
  // Offset of the zone at that moment = local wall time − UTC.
  const localAsUtc = Date.UTC(+parts.year!, +parts.month! - 1, +parts.day!, +parts.hour!, +parts.minute!, +parts.second!);
  const offset = localAsUtc - Math.floor(at.getTime() / 1000) * 1000;
  return new Date(Date.UTC(+parts.year!, +parts.month! - 1, +parts.day!) + minutes * 60_000 - offset);
}

/** Units per hour over a span; a span under one hour counts as one hour. */
export function ratePerHour(units: number, first: Date, last: Date): number {
  const hours = Math.max((last.getTime() - first.getTime()) / 3_600_000, 1);
  return Math.round((units / hours) * 10) / 10;
}
