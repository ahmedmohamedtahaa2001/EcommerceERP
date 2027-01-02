import { isIP } from "node:net";

import { assertPublicUrl, type Resolve, UnsafeUrlError } from "../../../../infrastructure/net/public-url";

/**
 * The owner of a business types the gateway's address, and SATURN's server
 * calls it. Without a check that is a way into the server's own network. So
 * an address is either a public https one, or an exact origin that whoever
 * runs the server listed in OPENWA_INTERNAL_ORIGINS
 * (e.g. "http://openwa.railway.internal:2785").
 */
export class GatewayAddressError extends UnsafeUrlError {
  /** `unresolved`: the name has no address right now. That can pass; a refused address can't. */
  constructor(message: string, readonly unresolved = false) { super(message); }
}

/** The address without what does not belong in it; null when it can't be one. */
function parse(raw: string): URL | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  const plain = (url.protocol === "https:" || url.protocol === "http:") && url.hostname !== "" && !url.username && !url.password;
  // `url.search` is empty for a bare "?", so the text itself is looked at.
  return plain && !/[?#]/.test(raw) ? url : null;
}

/** "https://wa.example.com/gateway/" → "https://wa.example.com"; null when it is not a usable address. */
export const gatewayOrigin = (raw: string): string | null => parse(raw)?.origin ?? null;

/** The origins whoever runs the server allows inside its own network. An entry that is not an origin counts for nothing. */
export function internalOrigins(env: NodeJS.ProcessEnv = process.env): string[] {
  return (env.OPENWA_INTERNAL_ORIGINS ?? "").split(",").flatMap((entry) => {
    const url = parse(entry);
    return url && url.pathname === "/" ? [url.origin] : [];
  });
}

/** Scheme, host and port must all be the same as a listed one. */
export function isInternalGateway(url: string, origins: readonly string[]): boolean {
  const origin = gatewayOrigin(url);
  return origin !== null && origins.includes(origin);
}

/**
 * The checked address to put paths behind, without a slash at the end. Called
 * before every request, because a name can point somewhere else tomorrow;
 * the request itself must not follow redirects.
 */
export async function assertGateway(baseUrl: string, options: { resolve?: Resolve; internal?: readonly string[] } = {}): Promise<string> {
  const url = parse(baseUrl);
  if (!url) throw new GatewayAddressError("The gateway's address must look like https://wa.example.com, without a password, '?' or '#'.");
  const base = `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
  if (isInternalGateway(base, options.internal ?? internalOrigins())) return base;
  // An IPv6 address can hide a private IPv4 one in several spellings; nobody needs one here.
  if (isIP(url.hostname.replace(/^\[|\]$/g, "")) === 6) throw new GatewayAddressError("Use a host name, not an IPv6 address.");
  try {
    await assertPublicUrl(url.href, { production: true, ...(options.resolve ? { resolve: options.resolve } : {}) });
  } catch (error) {
    const message = (error as Error).message;
    throw new GatewayAddressError(message, message.includes("could not be resolved"));
  }
  return base;
}
