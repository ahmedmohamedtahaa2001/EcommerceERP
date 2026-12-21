/**
 * Finds phone-like text (Egyptian mobile numbers) in text read from an image,
 * and decides what the check reports. Pure: no files, no processes.
 *
 * Matches the forms people and the console write: `01016064140`,
 * `+201016064140`, `+20 10 1606 4140`, `0020-101-606-4140`, `(010) 1606 4140`,
 * `010/1606/4140`, Arabic-Indic and Persian digits, and up to 3 separator
 * characters (spaces, dots, dashes, slashes, brackets) between digits, since
 * text recognition often doubles spaces. Demo numbers (`010 0000 NNNN`) and
 * the field placeholder `01012345678` are allowed. Money, dates, order
 * numbers and SKUs do not match: a hit needs an operator code (10, 11, 12,
 * 15) and exactly 8 more digits, not running into other digits.
 *
 * Not detected: names, emails or addresses shown without a phone number.
 */
import { DEMO_NATIONAL, PLACEHOLDER_NATIONAL } from "../demo-data/phones.mjs";

const ARABIC_DIGITS = /[\u0660-\u0669\u06F0-\u06F9]/g;

const SEP = String.raw`[\s.\-/()]{0,3}`;
// Optional country code (+20, 0020, 20, maybe bracketed) or the local leading
// 0, then 1[0125] and 8 digits, separators allowed between digits.
const PHONE = new RegExp(
  String.raw`(?<![\d+])(?:(?:\+|00)?\(?20\)?${SEP}|\(?0)(1[0125](?:${SEP}\d){8})(?!\d)`,
  "g",
);

/** @param {string} text @returns {{ match: string, national: string }[]} */
export function findPhoneLikeText(text) {
  const normal = text.replace(ARABIC_DIGITS, (c) => String(c.charCodeAt(0) & 0xf));
  const found = [];
  for (const m of normal.matchAll(PHONE)) {
    const national = m[1].replace(/\D/g, "");
    if (DEMO_NATIONAL.test(national) || national === PLACEHOLDER_NATIONAL) continue;
    found.push({ match: m[0], national });
  }
  return found;
}

/** `+20 10 •••• •140`: enough to find it in the image, not enough to read it back. */
export function maskPhone(national) {
  return `+20 ${national.slice(0, 2)} •••• •${national.slice(-3)}`;
}

/**
 * Parses the Vision helper's output: one line per image,
 * `OK\t<file>\t<text>` or `ERR\t<file>\t<reason>`.
 * @returns {Map<string, { ok: boolean, text: string }>}
 */
export function parseOcrOutput(out) {
  const results = new Map();
  for (const line of out.split("\n")) {
    const [status, file, ...rest] = line.split("\t");
    if ((status === "OK" || status === "ERR") && file) results.set(file, { ok: status === "OK", text: rest.join("\t") });
  }
  return results;
}

/**
 * What the check reports for each image. An image with no readable result
 * (missing, unreadable, reader failed) is `unreadable`: the check fails
 * closed rather than pass something it could not read.
 * @param {{ label: string, file: string }[]} images
 * @param {Map<string, { ok: boolean, text: string }>} results keyed by `file`
 */
export function verdict(images, results) {
  const flagged = [];
  const unreadable = [];
  for (const image of images) {
    const r = results.get(image.file);
    if (!r || !r.ok) {
      unreadable.push({ label: image.label, reason: r?.text || "no result from the text reader" });
      continue;
    }
    const hits = findPhoneLikeText(r.text);
    if (hits.length > 0) flagged.push({ label: image.label, count: hits.length, masked: [...new Set(hits.map((h) => maskPhone(h.national)))] });
  }
  return { flagged, unreadable, pass: flagged.length === 0 && unreadable.length === 0 };
}
