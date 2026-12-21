/**
 * Phone numbers for demo and test data.
 *
 * The app accepts only real Egyptian mobile formats (`packages/shared/src/phone.ts`),
 * so demo numbers must have that shape. To make them unmistakably fake, every
 * demo number is `010 0000 NNNN`: four zeros after the operator code, then a
 * sequence number. Screenshots of demo data then show `+20 10 0000 0042`, not a
 * number that looks like a real customer's.
 *
 * `scripts/screenshot-pii` allows exactly this pattern, and the well-known
 * placeholder `01012345678` (the console's phone-field hint), and flags every
 * other Egyptian mobile number it reads in a screenshot.
 */

/** Demo number `n` (0–9999) in local form, e.g. `01000000042`. */
export function demoPhone(n) {
  const i = Math.abs(Math.trunc(n)) % 10_000;
  return `0100000${String(i).padStart(4, "0")}`;
}

/** The 10 digits after the country code (`10 0000 NNNN`) of every demo number. */
export const DEMO_NATIONAL = /^100000\d{4}$/;

/** The console's input placeholder; it appears in screenshots of empty forms. */
export const PLACEHOLDER_NATIONAL = "1012345678";
