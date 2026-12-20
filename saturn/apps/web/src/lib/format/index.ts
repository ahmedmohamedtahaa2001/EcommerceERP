import type { Locale } from "../i18n";

/**
 * Domain formatting helpers (UI_PLAN §4). Locale-aware via
 * `Intl.NumberFormat('ar-EG' | 'en-EG')`, defaulting to the stored locale
 * so plain imports work outside React.
 */

function currentLocale(): Locale {
  try {
    const raw = window.localStorage.getItem("saturn.locale");
    return raw === "ar" ? "ar" : "en";
  } catch {
    return "en";
  }
}

function intlLocale(locale: Locale): string {
  return locale === "ar" ? "ar-EG" : "en-EG";
}

/**
 * Money is always integer minor units (piastres) — never floats.
 * `formatMoney(123456, "EGP")` → `1,234.56 ج.م` (ar) / `EGP 1,234.56` (en).
 */
export function formatMoney(
  minor: number,
  currency = "EGP",
  locale?: Locale,
): string {
  return new Intl.NumberFormat(intlLocale(locale ?? currentLocale()), {
    style: "currency",
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
    currencyDisplay: "narrowSymbol",
    // Never "-E£0.00": a zero is a zero whatever sign it was computed with.
  }).format(minor === 0 ? 0 : minor / 100);
}

export function formatNumber(value: number, locale?: Locale): string {
  return new Intl.NumberFormat(intlLocale(locale ?? currentLocale())).format(
    value,
  );
}

/** A share as a percent: `0.875` → "87.5%" / "٨٧٫٥٪". */
export function formatPercent(share: number, locale?: Locale): string {
  return new Intl.NumberFormat(intlLocale(locale ?? currentLocale()), {
    style: "percent",
    maximumFractionDigits: 1,
  }).format(share);
}

export function formatDate(
  iso: string,
  locale?: Locale,
  options?: Intl.DateTimeFormatOptions,
): string {
  return new Intl.DateTimeFormat(
    intlLocale(locale ?? currentLocale()),
    options ?? {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    },
  ).format(new Date(iso));
}

const RELATIVE_UNITS: readonly [Intl.RelativeTimeFormatUnit, number][] = [
  ["second", 60],
  ["minute", 60],
  ["hour", 24],
  ["day", 7],
  ["week", 4.348121415],
  ["month", 12],
  ["year", Number.POSITIVE_INFINITY],
];

/** "قبل ٣ ساعات" / "3 hours ago" — for timelines and audit rows. */
export function formatRelative(iso: string, locale?: Locale): string {
  const formatter = new Intl.RelativeTimeFormat(
    intlLocale(locale ?? currentLocale()),
    { numeric: "auto" },
  );
  let delta = (new Date(iso).getTime() - Date.now()) / 1000;
  for (const [unit, span] of RELATIVE_UNITS) {
    if (Math.abs(delta) < span) {
      return formatter.format(Math.round(delta), unit);
    }
    delta /= span;
  }
  return formatter.format(Math.round(delta), "year");
}

/**
 * When an order was placed, as its day and its clock time in the viewer's
 * time zone: `{ date: "18/12", time: "3:00 PM" }` (the year is added when it
 * is not this year: "18/12/2025"). Arabic gets Arabic digits ("١٨/١٢",
 * "٣:٠٠ م"). Pages join the two with their own words ("18/12 at 3:00 PM").
 */
export function formatDayAndTime(
  iso: string,
  locale?: Locale,
  now: Date = new Date(),
): { date: string; time: string } {
  const at = new Date(iso);
  const tag = intlLocale(locale ?? currentLocale());
  // Built from parts so it is always day/month, whatever order the locale
  // data uses (some engines write en-EG month-first).
  const parts = new Intl.DateTimeFormat(tag, { day: "2-digit", month: "2-digit", year: "numeric" }).formatToParts(at);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? "";
  const date = [part("day"), part("month"), ...(at.getFullYear() !== now.getFullYear() ? [part("year")] : [])].join("/");
  const time = new Intl.DateTimeFormat(tag, { hour: "numeric", minute: "2-digit", hour12: true }).format(at);
  return { date, time };
}

/** E.164 display: shown as-is; search accepts raw input (server normalizes). */
export function formatPhone(e164: string): string {
  return e164;
}

/** A calendar day as YYYY-MM-DD in the viewer's time zone (never UTC). */
export function isoDay(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}
