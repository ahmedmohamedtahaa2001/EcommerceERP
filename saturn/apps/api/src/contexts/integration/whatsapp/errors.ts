/**
 * What a failed send means for trying again:
 *  - `temporary`: the provider clearly did not take it, and may take it later;
 *  - `refused`: it said no to this message, and will say no again;
 *  - `account`: it takes nothing from this account or template until someone
 *    fixes it (expired access, paused template, phone logged out). Nothing was
 *    sent, and it is not this customer's fault, so messages wait instead of
 *    being given up;
 *  - `uncertain`: no clear answer. It may have been sent, so it must not be
 *    sent again by itself.
 */
export type SendFailure = "temporary" | "refused" | "account" | "uncertain";

export class MessagingError extends Error {
  readonly statusCode = 502;
  readonly code = "provider-failed";
  constructor(message: string, readonly failure: SendFailure = "refused", readonly providerCode: string | null = null) {
    super(message);
  }
}

export const failureOf = (error: unknown): SendFailure => (error instanceof MessagingError ? error.failure : "uncertain");

/** The connection was never made, so nothing was sent. */
const NOT_CONNECTED = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT"]);

/** A request that got no answer: whether it can have arrived. */
export function noAnswer(error: unknown): { failure: SendFailure; code: string | null; text: string } {
  const e = error as Error & { code?: unknown; cause?: { code?: unknown } };
  const raw = e.cause?.code ?? e.code;
  const code = typeof raw === "string" ? raw : null;
  return { failure: code !== null && NOT_CONNECTED.has(code) ? "temporary" : "uncertain", code, text: e.message };
}
