import type { SendFailure } from "../errors";

/** Meta's codes for limits and outages that pass. 131048 (too many people blocked us) is not one: sending more makes it worse. */
const TEMPORARY = new Set([2, 4, 80007, 130429, 131000, 131016, 131056, 131057]);
/** Access, account, number and template problems: the same for every customer. */
const ACCOUNT = new Set([
  0, 3, 10, 33, 190, 368, 131005, 131030, 131031, 131032, 131037, 131042, 131045, 131048, 131063, 131064,
  132001, 132007, 132015, 132016, 133010, 134011,
]);
/** 200 to 299: a right is missing or was taken away. */
export const isMetaAccountCode = (code: number): boolean => ACCOUNT.has(code) || (code >= 200 && code <= 299);

/**
 * What a refusal means. Meta asks to build on its code; the HTTP status counts
 * only when the code says nothing known. Pure.
 */
export function metaFailure(status: number, code: number | undefined, hasText: boolean): SendFailure {
  if (code !== undefined && TEMPORARY.has(code)) return "temporary";
  if (code !== undefined && isMetaAccountCode(code)) return "account";
  if (status === 429) return "temporary";
  if (status === 401 || status === 403) return "account";
  if (status < 500) return "refused";
  // Its own error text means it did not take the message; a bare 502 or 504 says nothing.
  return hasText ? "temporary" : "uncertain";
}
