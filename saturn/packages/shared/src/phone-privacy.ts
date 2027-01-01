/** How much of a customer's phone someone may see. */
export type PhoneAccess = "full" | "masked" | "none";

/** Egyptian mobiles inside any text, as people type them: Arabic digits, dots, spaces, without the first 0. Not inside a longer number, code or id. */
const USUAL = String.raw`(?:\+?20[\s.-]?|0020[\s.-]?)?0?1[0125](?:[\s.-]?\d){8}`;
/** With its 0 or country code it is surely a number, so up to three signs may stand between the digits: "(010) 5551-2345", "010 / 5551 2345". */
const GAP = String.raw`[\s.()/_\u200e\u200f\u202a-\u202e\u2066-\u2069-]{0,3}`;
const LOOSE = String.raw`(?:(?:\+|00)${GAP}2${GAP}0${GAP}0?|0)1${GAP}[0125](?:${GAP}\d){8}`;
/** Any other country's, when written with its plus. */
const ABROAD = String.raw`\+(?:\d[\s.()/_\u200e\u200f-]{0,2}){7,14}\d`;
const DATE = String.raw`\d{1,2}[/.-]\d{1,2}[/.-]\d{4}(?!\d)`;
const IN_TEXT = new RegExp(String.raw`(?<![A-Za-z0-9-])(?!${DATE})(?:${LOOSE}|${ABROAD}|${USUAL})(?![A-Za-z0-9-])`, "g");
/** One character each, so places in the text stay the same. */
const latin = (text: string): string => text.replace(/[\u0660-\u0669\u06f0-\u06f9]/g, (d) => String(d.charCodeAt(0) & 0xf));
const PHONE_FIELD = /phone|^recipient$|^whatsapp$/i;
/** Field names with "phone" in them that hold something else. */
const NOT_A_NUMBER = /phone_?number_?id|phoneAccess/i;
export const HIDDEN_PHONE = "•••";

/** "+201012345678" → "•••5678", or only dots. */
export function maskPhone(phone: string, access: PhoneAccess): string {
  if (access === "full" || phone === "") return phone;
  const digits = latin(phone).replace(/\D/g, "");
  return access === "none" || digits.length < 8 ? HIDDEN_PHONE : `${HIDDEN_PHONE}${digits.slice(-4)}`;
}

export const maskPhonesInText = (text: string, access: PhoneAccess): string => {
  if (access === "full") return text;
  const plain = latin(text);
  let [out, from] = ["", 0];
  for (const found of plain.matchAll(IN_TEXT)) {
    out += text.slice(from, found.index) + maskPhone(found[0], access);
    from = found.index + found[0].length;
  }
  return out + text.slice(from);
};

/**
 * A copy of `value` without readable phones: whole fields by their name,
 * and numbers written inside other text. Dates, files and the like pass as they are.
 */
export function maskPhones(value: unknown, access: PhoneAccess, field = ""): unknown {
  if (access === "full") return value;
  if (typeof value === "string") {
    return PHONE_FIELD.test(field) && !NOT_A_NUMBER.test(field) && /\d{4}/.test(latin(value)) ? maskPhone(value, access) : maskPhonesInText(value, access);
  }
  if (Array.isArray(value)) return value.map((v) => maskPhones(v, access, field));
  if (value !== null && typeof value === "object") {
    const proto: unknown = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return value;
    // An audit row names the field as a value: { field: "phone", from, to }.
    const named = (value as { field?: unknown }).field;
    const about = typeof named === "string" && PHONE_FIELD.test(named) ? named : null;
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, maskPhones(v, access, typeof v === "string" && about && k !== "field" ? about : k)]));
  }
  return value;
}

/** Whether a search text looks for a phone, so it could be used to find out a hidden one. */
export const searchesPhone = (text: string): boolean => latin(text).replace(/\D/g, "").length >= 3 && !/[a-z\u0621-\u064a#]/i.test(text);
