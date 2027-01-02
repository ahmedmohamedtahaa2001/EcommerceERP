import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

import { DomainError } from "@saturn/shared";

/** A URL the server must not call: wrong scheme, or a private/internal address. */
export class UnsafeUrlError extends DomainError {
  readonly statusCode = 422;
  constructor(message: string) {
    super("unsafe-url", message);
  }
}

/** An IPv4 address hidden in an IPv6 one (mapped, compatible, NAT64), in any spelling: "::ffff:7f00:1" is 127.0.0.1. */
function hiddenIpv4(ip: string): string | null {
  // URL writes every spelling of an address the same way.
  const short = new URL(`http://[${ip.split("%")[0]}]`).hostname.slice(1, -1);
  const tail = /^(?:::ffff:|::|64:ff9b::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(short);
  if (!tail) return null;
  const [high, low] = [parseInt(tail[1]!, 16), parseInt(tail[2]!, 16)];
  return [high >> 8, high & 255, low >> 8, low & 255].join(".");
}

/** Private, loopback, link-local, CGNAT and cloud-metadata addresses. */
export function isPrivateAddress(ip: string): boolean {
  if (isIP(ip) === 6) {
    const v4 = hiddenIpv4(ip);
    if (v4) return isPrivateAddress(v4);
    const v = new URL(`http://[${ip.split("%")[0]}]`).hostname.slice(1, -1);
    return v === "::1" || v === "::" || /^f[cd]/.test(v) || /^fe[89a-f]/.test(v) ||
      // Groups, and the ways of writing an IPv4 address that only old bridges use.
      /^ff/.test(v) || /^2002:/.test(v) || /^64:ff9b:1:/.test(v) || /^::ffff:0:/.test(v);
  }
  const [a, b, c] = ip.split(".").map(Number) as [number, number, number];
  return (
    a === 10 || a === 127 || a === 0 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127) ||
    // Protocol use, test networks inside a company, and everything that is no single host.
    (a === 192 && b === 0 && c === 0) || (a === 198 && (b === 18 || b === 19)) || a >= 224
  );
}

export type Resolve = (host: string) => Promise<string[]>;

const systemResolve: Resolve = async (host) =>
  (await lookup(host, { all: true })).map((entry) => entry.address);

/**
 * Checks that `raw` is an http(s) URL (https only in production) whose host
 * resolves only to public addresses. Throws UnsafeUrlError otherwise.
 * Call it when the URL is saved and again right before each request
 * (a DNS answer can change), and send the request with `redirect: "manual"`.
 */
export async function assertPublicUrl(
  raw: string,
  options: { resolve?: Resolve; production?: boolean } = {},
): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new UnsafeUrlError("The URL is not valid.");
  }
  const production = options.production ?? process.env.NODE_ENV === "production";
  const allowed = production ? ["https:"] : ["https:", "http:"];
  if (!allowed.includes(url.protocol)) {
    throw new UnsafeUrlError(production ? "Only https URLs are allowed." : "Only http(s) URLs are allowed.");
  }
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".internal")) {
    throw new UnsafeUrlError("That address is on a private network.");
  }
  let addresses: string[];
  if (isIP(host)) {
    addresses = [host];
  } else {
    try {
      addresses = await (options.resolve ?? systemResolve)(host);
    } catch {
      throw new UnsafeUrlError("The host name could not be resolved.");
    }
  }
  if (addresses.length === 0 || addresses.some(isPrivateAddress)) {
    throw new UnsafeUrlError("That address is on a private network.");
  }
  return url;
}

/** Reads at most `max` characters of a response body (the rest is discarded). */
export async function readCapped(res: Response, max = 2048): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  try {
    while (text.length < max) {
      const { value, done } = await reader.read();
      if (done) return text;
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return `${text.slice(0, max)}…`;
}
