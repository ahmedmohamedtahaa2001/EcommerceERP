import { requirePermission } from "../auth/context";
import { recordAudit } from "../audit/record";
import { routeTenantId as tenantOf } from "../auth/route-helpers";
import type { AuditWriter } from "../audit/types";
import type { FastifyInstance } from "fastify";
import type { RequestAuthenticator } from "../auth/context";
import { SandboxService } from "../platform/service";


/**
 * The sandbox reset deletes tenant data. It only runs when explicitly
 * enabled for a non-production environment.
 */
export function sandboxResetAllowed(env: NodeJS.ProcessEnv): boolean {
  return env.SANDBOX_RESET_ENABLED === "1" && env.NODE_ENV !== "production";
}
export interface SandboxRouteDeps {
  requestAuth: RequestAuthenticator;
  audit: AuditWriter;
  sandbox: SandboxService;
  /** The tenant that is treated as the sandbox. */
  sandboxTenantId?: string;
}

export function registerSandboxRoutes(
  app: FastifyInstance,
  deps: SandboxRouteDeps,
): void {
  const { requestAuth, audit, sandbox, sandboxTenantId } = deps;

  app.post(
    "/v1/sandbox/reset",
    { preHandler: requirePermission(requestAuth, "settings:write") },
    async (request, reply) => {
      if (!sandboxResetAllowed(process.env)) {
        reply.status(403);
        return {
          error:
            "Sandbox reset is disabled. It needs SANDBOX_RESET_ENABLED=1 and must not run in production.",
        };
      }
      const tenantId = sandboxTenantId ?? tenantOf(request);
      const result = await sandbox.reset(tenantId);
      await recordAudit(request, audit, {
        action: "sandbox.reset",
        objectType: "tenant",
        objectId: tenantId,
        after: result,
      });
      return { tenantId, ...result };
    },
  );

  // ---- Agent safety preview -----------------------------------------------
}
