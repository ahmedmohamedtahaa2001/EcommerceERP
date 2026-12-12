import type { FastifyRequest } from "fastify";

import { InvalidApiKeyError } from "../api-keys/errors";
import { isApiKeySecret } from "../api-keys/keys";
import type { ApiKeyService } from "../api-keys/service";
import { bindUser } from "../../../infrastructure/supabase/request-context";
import type { Principal, RequestAuthenticator } from "./context";
import { UnauthorizedError } from "./errors";
import { bearerToken } from "./http";
import type { AuthProvider } from "./service";

/**
 * Client IP for allow-list checks. Behind a reverse proxy, set
 * TRUST_PROXY_HOPS to the number of proxies (Railway/Render: 1).
 */
export function clientIp(request: FastifyRequest): string | null {
  // `request.ip` honours X-Forwarded-For only for the configured number of
  // trusted proxy hops (Fastify trustProxy), so a client cannot spoof it.
  return request.ip || (request.socket.remoteAddress ?? null);
}

function headerString(value: unknown): string | null {
  if (Array.isArray(value)) {
    const first = value[0];
    return typeof first === "string" && first !== "" ? first : null;
  }
  return typeof value === "string" && value !== "" ? value : null;
}

/**
 * Authenticates a request from either channel:
 * - `X-API-Key` header or a `Bearer ohk_...` token → API key scopes;
 * - any other bearer token → staff session.
 */
export class CompositeRequestAuthenticator implements RequestAuthenticator {
  constructor(
    private readonly auth?: AuthProvider,
    private readonly apiKeys?: ApiKeyService,
  ) {}

  async authenticate(request: FastifyRequest): Promise<Principal> {
    const headerKey = headerString(request.headers["x-api-key"]);
    if (headerKey) {
      return this.authenticateApiKey(headerKey, clientIp(request));
    }

    const token = bearerToken(request);
    if (!token) {
      throw new UnauthorizedError();
    }

    if (isApiKeySecret(token)) {
      return this.authenticateApiKey(token, clientIp(request));
    }

    if (!this.auth) {
      throw new UnauthorizedError();
    }
    const user = await this.auth.authenticate(token);
    // Lets the Supabase stores run this request's queries as the user.
    bindUser(user.id);
    return { kind: "user", user };
  }

  private async authenticateApiKey(
    secret: string,
    ip: string | null,
  ): Promise<Principal> {
    if (!this.apiKeys) {
      throw new InvalidApiKeyError();
    }
    const apiKey = await this.apiKeys.authenticate(secret, ip);
    return { kind: "apiKey", apiKey };
  }
}
