/** Shared helpers for list filters (orders, customers, products). Pure. */

/** "2026-12-01" (a day in the browser's time zone) → that day's start, ISO. */
export function dayStart(day: string): string | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return undefined;
  const date = new Date(`${day}T00:00:00`);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

/** The start of the day AFTER `day` (an inclusive "to" date), ISO. */
export function dayEnd(day: string): string | undefined {
  const start = dayStart(day);
  if (!start) return undefined;
  const date = new Date(start);
  date.setDate(date.getDate() + 1);
  return date.toISOString();
}

/** "1,250.5" EGP → 125050 minor units; undefined when empty or not a number. */
export function toMinor(amount: string): number | undefined {
  const clean = amount.replace(/[,\s]/g, "");
  if (clean === "") return undefined;
  const n = Number(clean);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : undefined;
}

/** "3" → 3; undefined when empty or not a whole number ≥ 0. */
export function toWhole(value: string): number | undefined {
  const clean = value.trim();
  if (clean === "") return undefined;
  const n = Number(clean);
  return Number.isSafeInteger(n) && n >= 0 ? n : undefined;
}
