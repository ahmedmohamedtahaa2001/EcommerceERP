import type { FastifyInstance } from "fastify";

import {
  actorAndTenant,
  requirePermission,
  requirePrincipal,
  type RequestAuthenticator,
} from "../../platform/auth/context";
import { recordAudit } from "../../platform/audit/record";
import type { AuditWriter } from "../../platform/audit/types";
import type { NotificationService } from "./service";

export function registerNotificationRoutes(
  app: FastifyInstance,
  options: {
    service: NotificationService;
    requestAuth: RequestAuthenticator;
    audit?: AuditWriter;
  },
): void {
  const { service, requestAuth, audit } = options;

  app.get(
    "/v1/notifications/templates",
    { preHandler: requirePermission(requestAuth, "orders:read") },
    async () => ({ templates: await service.listTemplates() }),
  );

  app.post(
    "/v1/notifications",
    { preHandler: requirePermission(requestAuth, "orders:write") },
    async (request, reply) => {
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      const body = (request.body ?? {}) as Record<string, unknown>;
      const noted = (after: object, action: string) => (audit
        ? recordAudit(request, audit, { action, objectType: "notification", objectId: `${body.orderId ?? ""}:${body.templateKey ?? ""}`, after }) : undefined);
      const result = await service.notify(tenantId, {
        orderId: String(body.orderId ?? ""),
        templateKey: String(body.templateKey ?? ""),
        to: String(body.to ?? ""),
        vars: (body.vars as Record<string, string>) ?? {},
        ...(body.channel ? { channel: body.channel as "email" } : {}),
        ...(typeof body.locale === "string" ? { locale: body.locale } : {}),
      }).catch(async (error: unknown) => {
        await noted({ sent: false, reason: (error as Error).message.slice(0, 200) }, "notification.failed");
        throw error;
      });
      await noted(result, result.sent ? "notification.sent" : "notification.not_sent");
      reply.status(result.sent ? 201 : 200);
      return result;
    },
  );
}
