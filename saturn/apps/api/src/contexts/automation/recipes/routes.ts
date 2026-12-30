import type { FastifyInstance } from "fastify";

import { recordAudit } from "../../platform/audit/record";
import type { AuditWriter } from "../../platform/audit/types";
import { actorAndTenant, requirePermission, requirePrincipal, type RequestAuthenticator } from "../../platform/auth/context";
import type { RecipeService } from "./service";

/** Automation recipes: settings (owner), run inspector, run now. */
export function registerRecipeRoutes(
  app: FastifyInstance,
  options: { recipes: RecipeService; requestAuth: RequestAuthenticator; audit: AuditWriter },
): void {
  const { recipes, requestAuth, audit } = options;
  const manage = { preHandler: requirePermission(requestAuth, "settings:write") };
  const tenant = (r: Parameters<typeof requirePrincipal>[0]) => actorAndTenant(requirePrincipal(r)).tenantId;

  app.get("/v1/recipes", manage, async (request) => recipes.getSettings(tenant(request)));

  app.put("/v1/recipes", manage, async (request) => {
    const saved = await recipes.saveSettings(tenant(request), request.body);
    await recordAudit(request, audit, { action: "recipes.changed", objectType: "settings", objectId: null, after: saved });
    return saved;
  });

  app.get("/v1/recipes/runs", { preHandler: requirePermission(requestAuth, "orders:read") }, async (request) => ({
    runs: await recipes.runs(tenant(request), { problems: (request.query as { view?: string }).view === "problems" }),
  }));

  // Asking twice is safe: only a failed run can be put back in the queue.
  app.post("/v1/recipes/runs/:id/retry", { preHandler: requirePermission(requestAuth, "orders:write") }, async (request) => {
    const { id } = request.params as { id: string };
    const mayRepeat = ((request.body ?? {}) as { mayRepeat?: unknown }).mayRepeat === true;
    const result = await recipes.retry(tenant(request), id, mayRepeat);
    await recordAudit(request, audit, { action: "recipe_run.retried", objectType: "recipe_run", objectId: id, before: { state: result.before }, after: { mayRepeat } });
    return result;
  });

  app.post("/v1/recipes/run-now", manage, async (request) => {
    const runs = await recipes.runFor(tenant(request));
    await recordAudit(request, audit, { action: "recipes.ran", objectType: "settings", objectId: null, after: { runs } });
    return { runs };
  });
}
