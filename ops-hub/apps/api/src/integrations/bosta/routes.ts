import type { FastifyInstance } from "fastify";

import { can } from "@ops-hub/domain";

import {
  actorAndTenant,
  requirePermission,
  requirePrincipal,
  type RequestAuthenticator,
} from "../../auth/context";
import { recordAudit } from "../../audit/record";
import type { AuditWriter } from "../../audit/types";
import {
  BostaNotConnectedError,
  BostaOrderNotFoundError,
  BostaSettingsError,
  type BostaService,
} from "./service";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function registerBostaRoutes(
  app: FastifyInstance,
  options: {
    service: BostaService;
    requestAuth: RequestAuthenticator;
    audit: AuditWriter;
  },
): void {
  const { service, requestAuth, audit } = options;

  /**
   * Bosta status-change webhook. Bosta sends the Authorization value set in
   * its dashboard; it must equal this business's webhook secret. A delivery
   * that matches no order is acknowledged so Bosta doesn't keep resending it.
   */
  app.post("/v1/webhooks/bosta/:tenantId", async (request, reply) => {
    const { tenantId } = request.params as { tenantId: string };
    if (!UUID_PATTERN.test(tenantId)) {
      reply.status(404);
      return { error: "unknown business" };
    }
    const authorization = request.headers.authorization;
    const outcome = await service.receiveWebhook(
      tenantId,
      typeof authorization === "string" ? authorization : "",
      request.body,
    );
    switch (outcome) {
      case "not-connected":
        reply.status(404);
        return { error: "no Bosta account is connected" };
      case "unauthorized":
        reply.status(401);
        return { error: "invalid authorization" };
      case "invalid":
        reply.status(422);
        return { error: "trackingNumber and state are required" };
      case "unmatched":
        return { ok: true, matched: false };
      case "applied":
        await recordAudit(
          request,
          audit,
          {
            action: "bosta.status_received",
            objectType: "shipment",
            objectId: null,
            after: request.body,
          },
          { tenantId, actorType: "system", actorId: null },
        );
        return { ok: true, matched: true };
    }
  });

  app.get(
    "/v1/integrations/bosta",
    { preHandler: requirePermission(requestAuth, "settings:read") },
    async (request) => {
      const principal = requirePrincipal(request);
      const { tenantId } = actorAndTenant(principal);
      const canWrite =
        principal.kind === "user"
          ? can(principal.user.role, "settings:write")
          : principal.apiKey.scopes.includes("settings:write");
      return {
        connection: await service.getConnection(tenantId, canWrite),
        webhookPath: `/v1/webhooks/bosta/${tenantId}`,
      };
    },
  );

  app.put(
    "/v1/integrations/bosta",
    { preHandler: requirePermission(requestAuth, "settings:write") },
    async (request) => {
      const body = request.body;
      if (typeof body !== "object" || body === null || Array.isArray(body)) {
        throw new BostaSettingsError("A JSON object body is required.");
      }
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      const before = await service.getConnection(tenantId, false);
      await service.saveConnection(
        tenantId,
        body as { apiKey?: unknown; active?: unknown },
      );
      const after = await service.getConnection(tenantId, false);
      await recordAudit(request, audit, {
        action: before ? "bosta.connection_updated" : "bosta.connected",
        objectType: "bosta_connection",
        objectId: tenantId,
        before,
        after,
      });
      return { connection: await service.getConnection(tenantId, true) };
    },
  );

  app.delete(
    "/v1/integrations/bosta",
    { preHandler: requirePermission(requestAuth, "settings:write") },
    async (request, reply) => {
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      const before = await service.getConnection(tenantId, false);
      if (!(await service.deleteConnection(tenantId))) {
        throw new BostaNotConnectedError();
      }
      await recordAudit(request, audit, {
        action: "bosta.disconnected",
        objectType: "bosta_connection",
        objectId: tenantId,
        before,
      });
      reply.status(204);
      return null;
    },
  );

  app.post(
    "/v1/integrations/bosta/sync",
    { preHandler: requirePermission(requestAuth, "orders:write") },
    async (request) => {
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      const summary = await service.sync(tenantId);
      await recordAudit(request, audit, {
        action: "bosta.synced",
        objectType: "bosta_connection",
        objectId: tenantId,
        after: summary,
      });
      return summary;
    },
  );

  app.post(
    "/v1/orders/:id/bosta-tracking",
    { preHandler: requirePermission(requestAuth, "orders:write") },
    async (request) => {
      const { id } = request.params as { id: string };
      if (!UUID_PATTERN.test(id)) throw new BostaOrderNotFoundError();
      const body = (request.body ?? {}) as { trackingNumber?: unknown };
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      const shipment = await service.trackOrder(
        tenantId,
        id,
        body.trackingNumber,
      );
      await recordAudit(request, audit, {
        action: "bosta.tracking_attached",
        objectType: "shipment",
        objectId: shipment.id,
        after: shipment,
      });
      return shipment;
    },
  );
}
