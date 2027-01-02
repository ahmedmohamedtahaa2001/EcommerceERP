import type { SendFailure } from "../errors";

type Json = Record<string, unknown>;

/** OpenWA's own words: a text, or a list of them. */
export const openWaWords = (body: Json): string => [body.message].flat().filter((x): x is string => typeof x === "string").join("; ");

/**
 * A 503 is usually "nobody knows". These are the ones the gateway gives only
 * before it hands the message to WhatsApp (read in its source, v0.43.1).
 */
const NOT_SENT_503 = new RegExp(`^(${[
  "WhatsApp rate-limited the send", "WhatsApp did not answer a lookup of the recipient", "WhatsApp could not check the recipient before send",
  "The WhatsApp connection closed before the message was sent", "Media fetch through the session proxy", "Image conversion queue is full", "Server is shutting down",
].join("|")})`);

/**
 * What a refusal of OpenWA means for trying again. Two of its 409s and two of
 * its 429s differ only in `code` or text, and the same number can mean
 * "nothing happened" or "it may be out". Whatever is not known to be safe is
 * `uncertain`, never `temporary`. Pure.
 */
export function openWaFailure(status: number, body: Json): { failure: SendFailure; code: string } {
  const words = openWaWords(body);
  const own = typeof body.code === "string" && body.code !== "" ? body.code.slice(0, 60) : null;
  return { failure: meaning(status, own, words, body.reason), code: own ?? String(status) };
}

function meaning(status: number, code: string | null, words: string, reason: unknown): SendFailure {
  if (/may (or may not )?have been sent/i.test(words)) return "uncertain";
  switch (status) {
    // Never started, or stopped: the same for every customer.
    case 400: return /is not active/i.test(words) ? "account" : "refused";
    case 401: return "account";
    // The key's role, sessions or address; only WhatsApp's own no is about this message.
    case 403: return /^WhatsApp/.test(words) ? "refused" : "account";
    // The quoted message is gone; otherwise the session or the address is wrong.
    case 404: return /^Message .*not found/is.test(words) ? "refused" : "account";
    case 409:
      if (code === "ENGINE_PAGE_RELOADING") return "temporary";
      return code === null && /not (connected|ready)/i.test(words) ? "account" : "uncertain";
    // The key was used for other words. Those may have arrived.
    case 422: return code === "IDEMPOTENCY_KEY_REUSED" ? "uncertain" : "refused";
    case 429:
      // Its pacing rules last from minutes to a day; the plain limit per address passes within seconds or an hour.
      return code === "SEND_PACING_LIMITED" && reason !== "min_gap" ? "account" : "temporary";
    case 501: return "refused";
    case 503: return NOT_SENT_503.test(words) ? "temporary" : "uncertain";
    case 408: return "uncertain";
    default: return status >= 400 && status < 500 ? "refused" : "uncertain";
  }
}
