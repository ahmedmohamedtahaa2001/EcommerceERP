/**
 * Three-way merge of one variant price (or compare-at price) when both
 * SATURN and Shopify changed a product, field by field instead of "the newer
 * side wins for the whole product".
 *
 * `baseline` is the value both sides last agreed on (stored on the variant
 * link at each pull and each push); `undefined` means it isn't known yet
 * (links made before the baseline existed), and SATURN's value is kept as
 * before. Pure; unit-tested in tests/shopify-price-merge.test.ts.
 *
 * - SATURN still has the baseline → only Shopify changed it (or nobody did):
 *   Shopify's value wins, so a SATURN edit to something else (a tag, the
 *   title) never undoes a price changed in Shopify.
 * - SATURN differs from the baseline → a person changed it in SATURN: their
 *   edit is kept and sent.
 */
export function mergePrice(
  saturn: number | null,
  baseline: number | null | undefined,
  shopify: number | null,
): number | null {
  if (baseline === undefined) return saturn;
  return saturn === baseline ? shopify : saturn;
}

export interface VariantPrices {
  priceMinor: number | null;
  compareAtPriceMinor: number | null;
}

/** Both prices of one variant; returns null when SATURN already holds the merged values. */
export function mergeVariantPrices(
  saturn: VariantPrices,
  baseline: VariantPrices | undefined,
  shopify: VariantPrices,
): VariantPrices | null {
  const merged: VariantPrices = {
    priceMinor: mergePrice(saturn.priceMinor, baseline?.priceMinor, shopify.priceMinor),
    compareAtPriceMinor: mergePrice(
      saturn.compareAtPriceMinor,
      baseline?.compareAtPriceMinor,
      shopify.compareAtPriceMinor,
    ),
  };
  return merged.priceMinor === saturn.priceMinor && merged.compareAtPriceMinor === saturn.compareAtPriceMinor
    ? null
    : merged;
}

/**
 * Shopify's decimal string ("199.99", "200", "0.5") → integer minor units
 * (hundredths), read from the digits rather than through floating point.
 * Blank or unreadable → null (the price is unknown, never 0).
 */
export function priceStringToMinor(value: string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const match = /^\s*(-?)(\d+)(?:\.(\d*))?\s*$/.exec(value);
  if (!match) return null;
  const [, sign, whole, fraction = ""] = match;
  const cents = (fraction + "00").slice(0, 2);
  // A third decimal (never sent for EGP) rounds half up, as Shopify displays it.
  const roundUp = fraction.length > 2 && Number(fraction[2]) >= 5 ? 1 : 0;
  const minor = Number(whole) * 100 + Number(cents) + roundUp;
  if (!Number.isSafeInteger(minor)) return null;
  return sign === "-" ? -minor : minor;
}

/** Integer minor units → Shopify's decimal string ("19999" → "199.99"). */
export function minorToPriceString(minor: number): string {
  const sign = minor < 0 ? "-" : "";
  const abs = Math.abs(minor);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}
