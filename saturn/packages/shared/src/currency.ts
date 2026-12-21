/**
 * Currency codes (ISO 4217). SATURN never converts between currencies: every
 * amount carries its own code, and a business sells in one currency, its
 * business currency (the linked Shopify store's, when there is one).
 */

/** The currencies offered first in pickers (the region SATURN serves). */
export const COMMON_CURRENCIES = ["EGP", "USD", "EUR", "SAR", "AED", "QAR", "GBP"] as const;

const CODE = /^[A-Z]{3}$/;

let known: ReadonlySet<string> | null = null;
function knownCodes(): ReadonlySet<string> | null {
  if (known) return known;
  const intl = Intl as unknown as { supportedValuesOf?: (key: "currency") => string[] };
  if (typeof intl.supportedValuesOf !== "function") return null;
  known = new Set(intl.supportedValuesOf("currency"));
  return known;
}

/** True for an uppercase ISO 4217 code the runtime knows (any three letters when it can't tell). */
export function isCurrencyCode(value: unknown): value is string {
  if (typeof value !== "string" || !CODE.test(value)) return false;
  const codes = knownCodes();
  return codes === null || codes.has(value) || (COMMON_CURRENCIES as readonly string[]).includes(value);
}

/** A trimmed, uppercased currency code, or null when it isn't one. */
export function normalizeCurrency(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const code = value.trim().toUpperCase();
  return isCurrencyCode(code) ? code : null;
}

/**
 * The one currency every item shares, or a description of the clash.
 * `items` are already-normalized codes; an empty list has no currency.
 */
export function sharedCurrency(
  items: readonly string[],
): { ok: true; currency: string | null } | { ok: false; currencies: string[] } {
  const distinct = [...new Set(items)];
  if (distinct.length > 1) return { ok: false, currencies: distinct.sort() };
  return { ok: true, currency: distinct[0] ?? null };
}

/**
 * SATURN keeps money as integer hundredths (`*_minor`), so a business can sell
 * only in a currency with exactly two decimals (not KWD/JOD with three, nor
 * JPY with none).
 */
export function hasHundredths(code: string): boolean {
  try {
    const digits = new Intl.NumberFormat("en", { style: "currency", currency: code }).resolvedOptions()
      .maximumFractionDigits;
    return digits === 2;
  } catch {
    return false;
  }
}

/** A currency a business may sell in: a known ISO code with two decimals. */
export function normalizeBusinessCurrency(value: unknown): string | null {
  const code = normalizeCurrency(value);
  return code !== null && hasHundredths(code) ? code : null;
}

/**
 * An amount for a customer message, in the amount's own currency: Western
 * digits, two decimals, and the currency's name in the message language
 * (e.g. "275.00 EGP", "275.00 جنيه مصري").
 */
export function messageAmount(minor: number, currency: string, lang: "ar" | "en"): string {
  const amount = (minor / 100).toFixed(2);
  if (lang === "en") return `${amount} ${currency}`;
  let name = currency;
  try {
    name = new Intl.DisplayNames(["ar"], { type: "currency" }).of(currency) ?? currency;
  } catch {
    // An unknown code keeps its letters.
  }
  return `${amount} ${name}`;
}
