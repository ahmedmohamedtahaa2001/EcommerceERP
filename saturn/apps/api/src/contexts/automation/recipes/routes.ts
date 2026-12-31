import type { FastifyInstance } from "fastify";

import { recordAudit } from "../../platform/audit/record";
import type { AuditWriter } from "../../platform/audit/types";
import { actorAndTenant, principalCan, requirePermission, requirePrincipal, type RequestAuthenticator } from "../../platform/auth/context";
import type { TeamNoticeService } from "../notifications/team-notices";
import type { RecipeService } from "./service";

/** Automation recipes: settings (owner), run inspector, run now. */
export function registerRecipeRoutes(
  app: FastifyInstance,
  options: { recipes: RecipeService; notices?: TeamNoticeService | undefined; requestAuth: RequestAuthenticator; audit: AuditWriter },
): void {
  const { recipes, requestAuth, audit } = options;
  const manage = { preHandler: requirePermission(requestAuth, "settings:write") };
  const tenant = (r: Parameters<typeof requirePrincipal>[0]) => actorAndTenant(requirePrincipal(r)).tenantId;

  app.get("/v1/recipes", manage, async (request) => recipes.getSettings(tenant(request)));

  app.put("/v1/recipes", manage, async (request) => {
    const before = await recipes.getSettings(tenant(request));
    const saved = await recipes.saveSettings(tenant(request), request.body);
    await recordAudit(request, audit, { action: "recipes.changed", objectType: "settings", objectId: null, before, after: saved });
    return saved;
  });

  app.get("/v1/recipes/runs", { preHandler: requirePermission(requestAuth, "orders:read") }, async (request) => {
    const runs = await recipes.runs(tenant(request), { problems: (request.query as { view?: string }).view === "problems" });
    // What was written holds the customer's name and what they pay.
    return { runs: principalCan(requirePrincipal(request), "customers:read") ? runs : runs.map((r) => ({ ...r, recipient: null, body: null, detail: null })) };
  });

  app.post("/v1/recipes/runs/:id/settle", { preHandler: requirePermission(requestAuth, "orders:write") }, async (request) => {
    const { id } = request.params as { id: string };
    const { outcome } = (request.body ?? {}) as { outcome?: unknown };
    const result = await recipes.settle(tenant(request), id, outcome);
    await recordAudit(request, audit, { action: "recipe_run.settled", objectType: "recipe_run", objectId: id, before: { state: "uncertain" }, after: { outcome, state: result.status } });
    return result;
  });

  // Asking twice is safe: only a failed run can be put back in the queue.
  app.post("/v1/recipes/runs/:id/retry", { preHandler: requirePermission(requestAuth, "orders:write") }, async (request) => {
    const { id } = request.params as { id: string };
    const mayRepeat = ((request.body ?? {}) as { mayRepeat?: unknown }).mayRepeat === true;
    const result = await recipes.retry(tenant(request), id, mayRepeat);
    await recordAudit(request, audit, { action: "recipe_run.retried", objectType: "recipe_run", objectId: id, before: { state: result.before }, after: { mayRepeat } });
    return result;
  });

  const { notices } = options;
  if (notices) {
    app.get("/v1/team-notices", manage, async (request) => ({ settings: await notices.getSettings(tenant(request)), recent: await notices.recent(tenant(request)) }));
    app.put("/v1/team-notices", manage, async (request) => {
      const { before, settings } = await notices.saveSettings(tenant(request), request.body);
      await recordAudit(request, audit, { action: "team_notices.settings_changed", objectType: "settings", objectId: null, before, after: settings });
      return { settings, recent: await notices.recent(tenant(request)) };
    });
  }

  app.post("/v1/recipes/run-now", manage, async (request) => {
    const runs = await recipes.runFor(tenant(request));
    await recordAudit(request, audit, { action: "recipes.ran", objectType: "settings", objectId: null, after: { runs } });
    return { runs };
  });
}
