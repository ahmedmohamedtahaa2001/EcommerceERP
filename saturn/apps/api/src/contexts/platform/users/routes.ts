import type { FastifyInstance } from "fastify";

import {
  actorAndTenant,
  principalCan,
  requirePermission,
  requirePrincipal,
  type Principal,
  type RequestAuthenticator,
} from "../auth/context";
import { recordAudit } from "../audit/record";
import type { AuditWriter } from "../audit/types";
import { ForbiddenError } from "../auth/errors";
import { UserValidationError } from "./errors";
import type { UserAdminService } from "./service";

function asObject(body: unknown): Record<string, unknown> {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new UserValidationError("A JSON object body is required.");
  }
  return body as Record<string, unknown>;
}

/**
 * Accounts are managed by people. An API key has no role of its own, so the
 * "only roles you fully cover" rule could not hold it back.
 */
function requirePerson(principal: Principal): void {
  if (principal.kind !== "user") throw new ForbiddenError("users:write (signed-in person)");
}

/** API keys are never owners: they cannot mint or change owners. */
function isOwner(principal: Principal): boolean {
  // The right as well: signed in through Supabase, a person has no role name here.
  return principal.kind === "user" && (principal.user.role === "owner" || principalCan(principal, "roles:manage"));
}

export function registerUserRoutes(
  app: FastifyInstance,
  options: {
    service: UserAdminService;
    requestAuth: RequestAuthenticator;
    audit: AuditWriter;
  },
): void {
  const { service, requestAuth, audit } = options;

  app.get(
    "/v1/users",
    { preHandler: requirePermission(requestAuth, "users:read") },
    async (request) => {
      const principal = requirePrincipal(request);
      const { tenantId } = actorAndTenant(principal);
      const [members, assignableRoles] = await Promise.all([
        service.list(tenantId),
        // Only someone who may manage members can assign anything.
        principalCan(principal, "users:write")
          ? service.assignableRoles(tenantId)
          : Promise.resolve([]),
      ]);
      return { members, assignableRoles };
    },
  );

  app.post(
    "/v1/users",
    { preHandler: requirePermission(requestAuth, "users:write") },
    async (request, reply) => {
      const body = asObject(request.body);
      const principal = requirePrincipal(request);
      requirePerson(principal);
      const { tenantId } = actorAndTenant(principal);
      const member = await service.invite(
        tenantId,
        {
          email: body.email,
          fullName: body.fullName,
          role: body.role,
          password: body.password,
        },
        { actorIsOwner: isOwner(principal) },
      );
      await recordAudit(request, audit, {
        action: "user.invited",
        objectType: "membership",
        objectId: member.id,
        after: { email: member.email, role: member.role },
      });
      reply.status(201);
      return member;
    },
  );

  app.patch(
    "/v1/users/:id",
    { preHandler: requirePermission(requestAuth, "users:write") },
    async (request) => {
      const { id } = request.params as { id: string };
      const body = asObject(request.body);
      const principal = requirePrincipal(request);
      requirePerson(principal);
      const { actor, tenantId } = actorAndTenant(principal);
      const { before, after } = await service.update(
        tenantId,
        actor.id,
        id,
        {
          role: body.role,
          active: body.active,
          ...(body.seen !== undefined ? { seen: body.seen } : {}),
          ...(body.fullName !== undefined ? { fullName: body.fullName } : {}),
          ...(body.email !== undefined ? { email: body.email } : {}),
        },
        { actorIsOwner: isOwner(principal) },
      );
      const snapshot = (m: typeof before) => ({
        role: m.role,
        active: m.active,
        fullName: m.fullName,
        email: m.email,
      });
      if (JSON.stringify(snapshot(before)) !== JSON.stringify(snapshot(after))) {
        await recordAudit(request, audit, {
          action: "user.updated",
          objectType: "membership",
          objectId: id,
          before: snapshot(before),
          after: snapshot(after),
        });
      }
      return after;
    },
  );

  app.get(
    "/v1/users/:id/role-change",
    { preHandler: requirePermission(requestAuth, "users:write") },
    async (request) => {
      const principal = requirePrincipal(request);
      requirePerson(principal);
      return service.roleChange(actorAndTenant(principal).tenantId, (request.params as { id: string }).id,
        (request.query as { role?: string }).role, { actorIsOwner: isOwner(principal) });
    },
  );

  app.delete(
    "/v1/users/:id",
    { preHandler: requirePermission(requestAuth, "users:write") },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const principal = requirePrincipal(request);
      requirePerson(principal);
      const { actor, tenantId } = actorAndTenant(principal);
      const removed = await service.remove(tenantId, actor.id, id, {
        actorIsOwner: isOwner(principal),
      });
      await recordAudit(request, audit, {
        action: "user.removed",
        objectType: "membership",
        objectId: id,
        before: { email: removed.email, fullName: removed.fullName, role: removed.role },
        after: null,
      });
      reply.status(204);
      return null;
    },
  );

  app.put(
    "/v1/users/:id/locations",
    { preHandler: requirePermission(requestAuth, "users:write") },
    async (request) => {
      requirePerson(requirePrincipal(request));
      const { id } = request.params as { id: string };
      const body = asObject(request.body);
      const { actor, tenantId } = actorAndTenant(requirePrincipal(request));
      const { before, after } = await service.setLocations(
        tenantId,
        actor.id,
        id,
        body.locationIds,
      );
      await recordAudit(request, audit, {
        action: "user.locations_changed",
        objectType: "membership",
        objectId: id,
        before: { locationIds: before.locationIds },
        after: { locationIds: after.locationIds },
      });
      return after;
    },
  );
}
