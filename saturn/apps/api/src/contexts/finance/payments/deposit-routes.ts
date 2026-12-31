import { depositSettingSchema } from "@saturn/contracts";
import type { FastifyInstance } from "fastify";

import { recordAudit } from "../../platform/audit/record";
import type { AuditWriter } from "../../platform/audit/types";
import { actorAndTenant, requirePermission, requirePrincipal, type RequestAuthenticator } from "../../platform/auth/context";
import type { DepositService } from "./deposit-service";

/** Whether a deposit paid in the shop comes off what the courier collects. */
export function registerDepositRoutes(
  app: FastifyInstance,
  options: { deposits: DepositService; requestAuth: RequestAuthenticator; audit: AuditWriter },
): void {
  const { deposits, requestAuth, audit } = options;

  app.get("/v1/finance/deposits", { preHandler: requirePermission(requestAuth, "finance:read") }, async (request) =>
    deposits.get(actorAndTenant(requirePrincipal(request)).tenantId));

  // The right of the other business settings (finance.estimates): settings:write.
  // Idempotency: setting the same value again changes nothing more.
  app.put("/v1/finance/deposits", { preHandler: requirePermission(requestAuth, "settings:write") }, async (request, reply) => {
    const input = depositSettingSchema.safeParse(request.body);
    if (!input.success) {
      reply.status(422);
      return { error: "enabled must be true or false." };
    }
    const { tenantId } = actorAndTenant(requirePrincipal(request));
    const { before, after, ordersChanged, ordersToRead } = await deposits.set(tenantId, input.data.enabled);
    await recordAudit(request, audit, {
      action: "finance.deposits_switched", objectType: "setting", objectId: "payments.shopify_deposits",
      before, after: { ...after, ordersChanged, ordersToRead },
    });
    return { ...after, ordersChanged, ordersToRead };
  });
}
