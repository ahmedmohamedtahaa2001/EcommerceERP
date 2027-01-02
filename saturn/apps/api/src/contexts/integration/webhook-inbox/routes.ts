import type { FastifyInstance } from "fastify";

import {
  actorAndTenant,
  requirePermission,
  requirePrincipal,
  type RequestAuthenticator,
} from "../../platform/auth/context";
import { recordAudit } from "../../platform/audit/record";
import type { AuditWriter } from "../../platform/audit/types";
import type { InboxService } from "./service";
import type { InboxProvider, InboxStatus } from "./types";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STATUSES = ["open", "received", "processing", "processed", "failed", "dead"];
const PROVIDERS = ["shopify", "bosta", "whatsapp"];

/** Webhook deliveries as stored (without payloads), and retry of a failed one. */
export function registerWebhookInboxRoutes(
  app: FastifyInstance,
  options: { inbox: InboxService; requestAuth: RequestAuthenticator; audit: AuditWriter; kick: () => void },
): void {
  const { inbox, requestAuth, audit } = options;

  app.get(
    "/v1/integrations/webhook-inbox",
    { preHandler: requirePermission(requestAuth, "settings:read") },
    async (request) => {
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      const q = request.query as { status?: string; provider?: string; limit?: string; before?: string };
      const status = STATUSES.includes(q.status ?? "") ? (q.status as InboxStatus | "open") : "open";
      const provider = PROVIDERS.includes(q.provider ?? "") ? (q.provider as InboxProvider) : undefined;
      const before = q.before && !Number.isNaN(Date.parse(q.before)) ? q.before : null;
      const items = await inbox.list(tenantId, {
        status,
        ...(provider ? { provider } : {}),
        limit: Number(q.limit) || 50,
        before,
      });
      return { items, nextBefore: items.length > 0 ? items[items.length - 1]!.receivedAt : null };
    },
  );

  app.post(
    "/v1/integrations/webhook-inbox/:id/retry",
    { preHandler: requirePermission(requestAuth, "settings:write") },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      if (!UUID_PATTERN.test(id) || !(await inbox.retry(tenantId, id))) {
        reply.status(404);
        return { error: "no failed webhook delivery with that id" };
      }
      options.kick();
      await recordAudit(request, audit, {
        action: "webhook_inbox.retried",
        objectType: "integration_inbox",
        objectId: id,
        after: { status: "failed", attempts: 0 },
      });
      return { ok: true };
    },
  );
}
