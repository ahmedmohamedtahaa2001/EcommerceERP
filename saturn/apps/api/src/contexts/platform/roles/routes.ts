import { rightsChange } from "@saturn/domain";
import type { FastifyInstance, FastifyRequest } from "fastify";

import { recordAudit } from "../audit/record";
import type { AuditWriter } from "../audit/types";
import { requireRoleManager } from "../auth/access";
import { requireMember, requirePrincipal, type RequestAuthenticator } from "../auth/context";
import { routeTenantId } from "../auth/route-helpers";
import type { RoleService, RoleView } from "./service";

const kept = (r: RoleView) => ({
  key: r.key, nameAr: r.nameAr, nameEn: r.nameEn, description: r.description, active: r.active, allLocations: r.allLocations, version: r.version, rights: r.rights,
});

/** Custom roles. Only a signed-in person who manages roles: the owner. Programs never. */
export function registerRoleRoutes(app: FastifyInstance, options: { roles: RoleService; requestAuth: RequestAuthenticator; audit: AuditWriter }): void {
  const { roles, audit } = options;
  const signedIn = { preHandler: requireMember(options.requestAuth) };
  const owner = (request: FastifyRequest) => {
    requireRoleManager(requirePrincipal(request));
    return { tenantId: routeTenantId(request), id: (request.params as { id?: string }).id ?? "", body: (request.body ?? {}) as Record<string, unknown> };
  };

  app.get("/v1/roles", signedIn, async (request) => roles.list(owner(request).tenantId));

  app.post("/v1/roles", signedIn, async (request, reply) => {
    const { tenantId, body } = owner(request);
    const role = await roles.create(tenantId, body);
    await recordAudit(request, audit, { action: "role.created", objectType: "role", objectId: role.id, after: { ...kept(role), copiedFrom: typeof body.copiedFrom === "string" ? body.copiedFrom.slice(0, 60) : null } });
    reply.status(201);
    return role;
  });

  app.patch("/v1/roles/:id", signedIn, async (request) => {
    const { tenantId, id, body } = owner(request);
    const { before, after } = await roles.update(tenantId, id, body);
    await recordAudit(request, audit, {
      action: before.active !== after.active ? (after.active ? "role.activated" : "role.deactivated") : "role.updated", objectType: "role", objectId: id,
      before: kept(before), after: { ...kept(after), ...rightsChange(before.rights, after.rights), people: after.people.length },
    });
    return after;
  });

  app.delete("/v1/roles/:id", signedIn, async (request, reply) => {
    const { tenantId, id } = owner(request);
    const role = await roles.remove(tenantId, id);
    await recordAudit(request, audit, { action: "role.deleted", objectType: "role", objectId: id, before: kept(role), after: null });
    reply.status(204);
    return null;
  });
}
