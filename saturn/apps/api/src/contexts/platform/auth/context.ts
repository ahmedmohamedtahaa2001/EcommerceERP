import { can, type Permission } from "@saturn/domain";
import type { FastifyRequest } from "fastify";

import { ApiKeyScopeError } from "../api-keys/errors";
import type { ApiKeyActor, ApiKeyPrincipal } from "../api-keys/types";
import { satisfies } from "../../../infrastructure/supabase/permissions";
import { bindPhoneAccess } from "../../../infrastructure/supabase/request-context";
import { phoneAccessFor } from "./access";
import { ForbiddenError, UnauthorizedError } from "./errors";
import type { AuthUser } from "./types";

/**
 * Whether a staff user holds `permission`: from their database permissions on
 * the Supabase backend, otherwise from their role.
 */
export function userCan(user: AuthUser, permission: Permission): boolean {
  if (user.permissions !== undefined) {
    return satisfies(user.permissions, permission);
  }
  return can(user.role, permission);
}

declare module "fastify" {
  interface FastifyRequest {
    currentUser?: AuthUser;
    currentApiKey?: ApiKeyPrincipal;
    principal?: Principal;
  }
}

/** The authenticated caller: a staff session or an API key principal. */
export type Principal =
  | { kind: "user"; user: AuthUser }
  | { kind: "apiKey"; apiKey: ApiKeyPrincipal };

export interface RequestAuthenticator {
  /** Resolves the caller from request headers; throws 401/403 on failure. */
  authenticate(request: FastifyRequest): Promise<Principal>;
}

/** The caller, and how much of customers' phones this answer may show them. */
function recognise(request: FastifyRequest, principal: Principal): void {
  request.principal = principal;
  bindPhoneAccess(phoneAccessFor(principal, request.url ?? ""));
}

/**
 * Fastify `preHandler` that authenticates the request (session bearer token
 * or API key via `X-API-Key` / `Bearer ohk_...`) and enforces one permission.
 * Staff callers need the permission through their role; API keys need it in
 * their scopes.
 */
export function requirePermission(
  authenticator: RequestAuthenticator,
  permission: Permission,
) {
  return async (request: FastifyRequest): Promise<void> => {
    const principal = await authenticator.authenticate(request);
    recognise(request, principal);

    if (principal.kind === "user") {
      if (!userCan(principal.user, permission)) {
        throw new ForbiddenError(permission);
      }
      request.currentUser = principal.user;
      return;
    }

    if (!principal.apiKey.scopes.includes(permission)) {
      throw new ApiKeyScopeError(permission);
    }
    request.currentApiKey = principal.apiKey;
  };
}

/**
 * Fastify `preHandler` for data every member of the business may see whatever
 * their role (fixed reference lists, the live "something changed" signal):
 * the caller must sign in and belong to a business, nothing more.
 */
export function requireMember(authenticator: RequestAuthenticator) {
  return async (request: FastifyRequest): Promise<void> => {
    const principal = await authenticator.authenticate(request);
    recognise(request, principal);
    actorAndTenant(principal);
    if (principal.kind === "user") request.currentUser = principal.user;
    else request.currentApiKey = principal.apiKey;
  };
}

/** Whether the caller (staff user or API key) itself holds `permission`. */
export function principalCan(principal: Principal, permission: Permission): boolean {
  return principal.kind === "user"
    ? userCan(principal.user, permission)
    : principal.apiKey.scopes.includes(permission);
}

/** The principal set by `requirePermission`; throws when it is absent. */
export function requirePrincipal(request: FastifyRequest): Principal {
  if (!request.principal) {
    throw new UnauthorizedError();
  }
  return request.principal;
}

/** Who acted, and within which tenant, for audit and scoping purposes. */
export function actorAndTenant(principal: Principal): {
  actor: ApiKeyActor;
  tenantId: string;
} {
  if (principal.kind === "apiKey") {
    return {
      actor: { kind: "apiKey", id: principal.apiKey.id },
      tenantId: principal.apiKey.tenantId,
    };
  }
  const user = principal.user;
  if (!user.tenantId) {
    throw new ForbiddenError("tenant membership");
  }
  return { actor: { kind: "user", id: user.id }, tenantId: user.tenantId };
}

/**
 * Fastify `preHandler` for `/v1/platform/*`: only a signed-in platform
 * administrator passes. API keys never do, whatever their scopes, because
 * keys belong to one business and these routes span all of them.
 */
export function requirePlatformAdmin(authenticator: RequestAuthenticator) {
  return async (request: FastifyRequest): Promise<void> => {
    const principal = await authenticator.authenticate(request);
    recognise(request, principal);
    if (principal.kind !== "user" || principal.user.platformAdmin !== true) {
      throw new ForbiddenError("platform administration");
    }
    request.currentUser = principal.user;
  };
}
