import { actorAndTenant, requirePrincipal } from "./context";

/** Tenant id of the authenticated principal for a route handler. */
export function routeTenantId(request: Parameters<typeof requirePrincipal>[0]): string {
  return actorAndTenant(requirePrincipal(request)).tenantId;
}

/** Tenant plus the actor shape the domain services expect. */
export function routeActor(request: Parameters<typeof requirePrincipal>[0]) {
  const { actor: a, tenantId } = actorAndTenant(requirePrincipal(request));
  return {
    tenantId,
    actor: {
      type: a.kind === "user" ? ("user" as const) : ("api_key" as const),
      id: a.id,
    },
  };
}
