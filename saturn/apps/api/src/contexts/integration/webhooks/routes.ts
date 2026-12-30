import { paginationOf, toPage } from "../../platform/platform/list-contract";
import type { FastifyInstance } from "fastify";

import {
  actorAndTenant,
  requirePermission,
  requirePrincipal,
  type RequestAuthenticator,
} from "../../platform/auth/context";
import { recordAudit } from "../../platform/audit/record";
import type { AuditWriter } from "../../platform/audit/types";
import { WebhooksNotAvailableError } from "./outbound-service";
import type { OutboundWebhookService } from "./outbound-service";

export function registerOutboundWebhookRoutes(
  app: FastifyInstance,
  options: {
    service: OutboundWebhookService;
    requestAuth: RequestAuthenticator;
    audit: AuditWriter;
  },
): void {
  const { service, requestAuth, audit } = options;

  // Nothing in SATURN queues or sends these messages yet, so a new
  // subscription would wait for ever. Refused until sending is built (G31).
  app.post(
    "/v1/webhook-subscriptions",
    { preHandler: requirePermission(requestAuth, "settings:write") },
    async (request): Promise<never> => {
      const { url } = (request.body ?? {}) as { url?: unknown };
      await recordAudit(request, audit, {
        action: "webhook_subscription.refused",
        objectType: "webhook_subscription",
        objectId: null,
        after: { url: typeof url === "string" ? url.split("?")[0]! : null, reason: "webhooks-not-available" },
      });
      throw new WebhooksNotAvailableError();
    },
  );

  app.get(
    "/v1/webhook-subscriptions",
    { preHandler: requirePermission(requestAuth, "settings:write") },
    async (request) => {
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      const { limit, cursor } = paginationOf(request);
      const rows = await service.listSubscriptions(tenantId, {
        limit: limit + 1,
        cursor,
      });
      const page = toPage(rows, limit);
      return { subscriptions: page.items.map(({ secret: _secret, ...sub }) => sub), nextCursor: page.nextCursor };
    },
  );

  app.delete(
    "/v1/webhook-subscriptions/:id",
    { preHandler: requirePermission(requestAuth, "settings:write") },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      const deleted = await service.deleteSubscription(tenantId, id);
      await recordAudit(request, audit, {
        action: "webhook_subscription.deleted",
        objectType: "webhook_subscription",
        objectId: id,
      });
      if (!deleted) {
        reply.status(404);
        return { error: "not found" };
      }
      return { deleted: true };
    },
  );

  app.get(
    "/v1/webhook-deliveries",
    { preHandler: requirePermission(requestAuth, "settings:write") },
    async (request) => {
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      const query = request.query as {
        subscriptionId?: string;
        status?: string;
      };
      const { limit, cursor } = paginationOf(request);
      const rows = await service.listDeliveries(tenantId, {
        ...(query.subscriptionId !== undefined
          ? { subscriptionId: query.subscriptionId }
          : {}),
        ...(query.status !== undefined ? { status: query.status } : {}),
        limit: limit + 1,
        cursor,
      });
      const page = toPage(rows, limit);
      return { deliveries: page.items, nextCursor: page.nextCursor };
    },
  );

  app.post(
    "/v1/webhook-deliveries/:id/replay",
    { preHandler: requirePermission(requestAuth, "settings:write") },
    async (request) => {
      const { id } = request.params as { id: string };
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      const delivery = await service.replay(tenantId, id);
      await recordAudit(request, audit, {
        action: "webhook_delivery.replayed",
        objectType: "webhook_delivery",
        objectId: id,
        after: delivery,
      });
      return delivery;
    },
  );
}
