/** Default time to wait for an outbound call before giving up (audit: no timeouts). */
export const OUTBOUND_TIMEOUT_MS = 15_000;

/**
 * `fetch` with a hard timeout. A slow or hung remote no longer holds the
 * caller open; the abort surfaces as a normal rejected promise.
 */
export function fetchWithTimeout(
  input: string | URL,
  init: RequestInit = {},
  timeoutMs = OUTBOUND_TIMEOUT_MS,
): Promise<Response> {
  const signal = init.signal
    ? AbortSignal.any([init.signal, AbortSignal.timeout(timeoutMs)])
    : AbortSignal.timeout(timeoutMs);
  return fetch(input, { ...init, signal });
}
