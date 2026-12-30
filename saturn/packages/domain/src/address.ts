import { GOVERNORATES } from "./geo";

/**
 * Whether a courier could find an address, by plain rules: no AI, no list of
 * streets. A warning for the person who talks to the customer, never a block.
 * Design: madar-rea/modules/couriers/saturn-design.md (G36)
 */
export const ADDRESS_PROBLEMS = ["no_governorate", "too_short", "no_area", "no_street_or_landmark"] as const;
export type AddressProblem = (typeof ADDRESS_PROBLEMS)[number];

export interface AddressParts {
  governorateCode: string | null;
  /** The area as the customer wrote it; often just the governorate again. */
  city: string | null;
  line1: string | null;
  line2?: string | null;
}

/** Words that lead someone to a door without a building number. */
const LANDMARK = new RegExp(
  "(^|[^\\p{L}])(بجوار|بجانب|جنب|جمب|امام|قدام|قصاد|خلف|ورا|وراء|اعلي|فوق|عماره|عمارات|برج|ابراج|فيلا|بيت|منزل|كمبوند|كومباوند|قريه|عزبه|كفر|نجع|مسجد|جامع|كنيسه|صيدليه|مدرسه|مستشفي|محطه|ميدان|سوبر ?ماركت|بنزينه|"
    + "near|beside|behind|next to|in front of|opposite|above|building|bldg|tower|villa|house|compound|village|mosque|church|pharmacy|school|hospital|station|square)(?=$|[^\\p{L}])",
  "u",
);

function plain(text: string | null | undefined): string {
  return (text ?? "")
    .toLowerCase()
    .replace(/[\u064b-\u0652\u0640]/g, "")
    .replace(/[أإآ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/\s+/g, " ")
    .trim();
}

const GOVERNORATE_NAMES = new Set(
  GOVERNORATES.flatMap((g) => [g.nameAr, g.nameEn, g.code, ...g.aliases]).map(plain).concat(["egypt", "مصر"]),
);

export function addressProblems(address: AddressParts): AddressProblem[] {
  const problems: AddressProblem[] = [];
  if (!address.governorateCode) problems.push("no_governorate");
  const text = plain([address.line1, address.line2].filter(Boolean).join(" "));
  const words = text.split(/[^\p{L}\p{N}]+/u).filter((w) => w !== "" && !GOVERNORATE_NAMES.has(w));
  if (words.length < 2 || words.join("").length < 6) return [...problems, "too_short"];
  const city = plain(address.city);
  // People often write the area inside the street line, so only a short line without one is asked about.
  if ((city === "" || GOVERNORATE_NAMES.has(city)) && words.length < 5) problems.push("no_area");
  if (!/\d/.test(text) && !LANDMARK.test(text)) problems.push("no_street_or_landmark");
  return problems;
}
