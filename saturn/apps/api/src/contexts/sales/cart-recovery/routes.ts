import type { FastifyInstance } from "fastify";

import { recordAudit } from "../../platform/audit/record";
import type { AuditWriter } from "../../platform/audit/types";
import {
  actorAndTenant,
  requirePermission,
  requirePrincipal,
  type RequestAuthenticator,
} from "../../platform/auth/context";
import type { CartRecoveryService, RunOptions } from "./service";

const STATUSES = new Set(["pending", "sent", "recovered", "skipped", "expired"]);

export function registerCartRecoveryRoutes(
  app: FastifyInstance,
  options: { cartRecovery: CartRecoveryService; requestAuth: RequestAuthenticator; audit: AuditWriter },
): void {
  const { cartRecovery, requestAuth, audit } = options;
  const read = { preHandler: requirePermission(requestAuth, "orders:read") };
  const write = { preHandler: requirePermission(requestAuth, "orders:write") };

  /** Pull abandoned checkouts from Shopify and send due WhatsApp reminders (n8n calls this). */
  app.post("/v1/cart-recovery/run", write, async (request) => {
    const { tenantId } = actorAndTenant(requirePrincipal(request));
    const body = (request.body ?? {}) as Record<string, unknown>;
    const report = await cartRecovery.run(tenantId, {
      firstDelayMinutes: body.firstDelayMinutes,
      followUpHours: body.followUpHours,
      maxSends: body.maxSends,
      maxAgeHours: body.maxAgeHours,
      lookbackHours: body.lookbackHours,
      dryRun: body.dryRun === true,
    } as RunOptions);
    await recordAudit(request, audit, {
      action: "cart_recovery.run",
      objectType: "cart_recovery",
      objectId: null,
      after: report,
    });
    return report;
  });

  app.get("/v1/cart-recovery", read, async (request) => {
    const { tenantId } = actorAndTenant(requirePrincipal(request));
    const { status, limit } = (request.query ?? {}) as { status?: string; limit?: string };
    return {
      carts: await cartRecovery.list(tenantId, {
        ...(status && STATUSES.has(status) ? { status } : {}),
        ...(limit ? { limit: Number(limit) || 50 } : {}),
      }),
    };
  });

  app.get("/v1/cart-recovery/stats", read, async (request) => {
    const { tenantId } = actorAndTenant(requirePrincipal(request));
    const { days } = (request.query ?? {}) as { days?: string };
    return cartRecovery.stats(tenantId, days ? Number(days) : 30);
  });
}
