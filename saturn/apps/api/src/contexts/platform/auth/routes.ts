import { type AccessPolicy, APPROVED_ONLY, permissionsFor, type Role } from "@saturn/domain";
import type { FastifyInstance } from "fastify";

import { recordAudit } from "../audit/record";
import type { AuditWriter } from "../audit/types";
import { legacyPermissionsFrom } from "../../../infrastructure/supabase/permissions";
import { UnauthorizedError, ValidationError } from "./errors";
import { bearerToken } from "./http";
import type { AuthProvider } from "./service";
import type { Workspace, WorkspaceLookup } from "./workspace";

/**
 * The client uses this list to show only the modules a person may use. On the
 * Supabase backend it comes from the user's database permissions.
 */
function withPermissions<
  T extends { role: Role | null; permissions?: readonly string[]; accessPolicy?: AccessPolicy },
>(user: T): Omit<T, "permissions"> & { permissions: string[] } {
  const permissions =
    user.permissions !== undefined
      ? legacyPermissionsFrom(user.permissions)
      : permissionsFor(user.role);
  return { ...user, permissions: user.accessPolicy === "approved" ? permissions : permissions.filter((p) => !APPROVED_ONLY.has(p)) };
}

export function registerAuthRoutes(
  app: FastifyInstance,
  service: AuthProvider,
  audit?: AuditWriter,
  workspaceLookup?: WorkspaceLookup,
): void {
  /** The account's business and linked store; a failed lookup never blocks sign-in. */
  const workspaceFor = async (
    tenantId: string | null,
  ): Promise<{ workspace?: Workspace | null }> => {
    if (!workspaceLookup || tenantId === null) return {};
    try {
      return { workspace: await workspaceLookup(tenantId) };
    } catch (error) {
      app.log.warn({ err: error }, "workspace lookup failed");
      return {};
    }
  };

  app.post("/v1/auth/login", async (request, reply) => {
    const body = request.body;
    if (typeof body !== "object" || body === null) {
      throw new ValidationError("email and password are required.");
    }

    const { email, password } = body as {
      email?: unknown;
      password?: unknown;
    };
    if (
      typeof email !== "string" ||
      email.trim() === "" ||
      typeof password !== "string" ||
      password === ""
    ) {
      throw new ValidationError("email and password are required.");
    }

    const result = await service.login(email, password);
    reply.header("cache-control", "no-store");

    if (audit && result.user.tenantId) {
      await recordAudit(
        request,
        audit,
        {
          action: "auth.login",
          objectType: "session",
          objectId: null,
          after: { userId: result.user.id, email: result.user.email },
        },
        {
          tenantId: result.user.tenantId,
          actorType: "user",
          actorId: result.user.id,
        },
      );
    }

    return {
      token: result.token,
      expiresAt: result.expiresAt.toISOString(),
      ...(result.refreshToken ? { refreshToken: result.refreshToken } : {}),
      user: {
        ...withPermissions(result.user),
        ...(await workspaceFor(result.user.tenantId)),
      },
    };
  });

  /**
   * New access token for a session whose provider uses refresh tokens
   * (Supabase Auth). Local sessions slide on use and have no refresh token:
   * for them this always answers 401.
   */
  app.post("/v1/auth/refresh", async (request, reply) => {
    const body = request.body as { refreshToken?: unknown } | null | undefined;
    const refreshToken = typeof body?.refreshToken === "string" ? body.refreshToken : "";
    if (refreshToken === "" || !service.refresh) {
      throw new UnauthorizedError();
    }
    const result = await service.refresh(refreshToken);
    reply.header("cache-control", "no-store");
    return {
      token: result.token,
      expiresAt: result.expiresAt.toISOString(),
      ...(result.refreshToken ? { refreshToken: result.refreshToken } : {}),
      user: {
        ...withPermissions(result.user),
        ...(await workspaceFor(result.user.tenantId)),
      },
    };
  });

  app.post("/v1/auth/logout", async (request, reply) => {
    const token = bearerToken(request);
    if (token) {
      await service.logout(token);
    }
    reply.status(204);
  });

  app.get("/v1/auth/me", async (request, reply) => {
    const token = bearerToken(request);
    if (!token) {
      throw new UnauthorizedError();
    }

    const user = await service.authenticate(token);
    reply.header("cache-control", "no-store");
    return {
      user: { ...withPermissions(user), ...(await workspaceFor(user.tenantId)) },
    };
  });
}
