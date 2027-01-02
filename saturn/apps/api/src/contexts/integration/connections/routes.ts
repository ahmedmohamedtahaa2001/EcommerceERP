import { createHash, timingSafeEqual } from "node:crypto";

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import { recordAudit } from "../../platform/audit/record";
import type { AuditWriter } from "../../platform/audit/types";
import {
  actorAndTenant,
  requirePermission,
  requirePrincipal,
  type RequestAuthenticator,
} from "../../platform/auth/context";
import type { ChannelImportService } from "../../sales/channels/service";
import { verifyEasyOrders, verifySalla } from "../../sales/channels/mappers";
import type { InboxService as WebhookInboxService } from "../webhook-inbox/service";
import type { WhatsAppGateway } from "../whatsapp/gateway";
import type { WhatsAppInbound } from "../whatsapp/inbound";
import type { ConnectionService } from "./service";
import type { TemplateRegistry } from "./templates";

const WEBHOOK_BYTES = 8 * 1024 * 1024;
/** In constant time, whatever the lengths. */
const sameText = (a: string, b: string) => timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());
const SMALL_BYTES = 1024 * 1024;
const MAX_PARTS = 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Credentials center (owner only: settings:write → settings:manage).
 * Responses never contain a secret value; the audit trail records which
 * fields changed, never what they were changed to.
 */
export function registerConnectionRoutes(
  app: FastifyInstance,
  options: {
    connections: ConnectionService;
    channels?: ChannelImportService;
    templates?: TemplateRegistry;
    gateway: Pick<WhatsAppGateway, "adapter">;
    inbound: Pick<WhatsAppInbound, "process">;
    /** The durable webhook inbox. Without it (tests) a webhook is read before it is answered. */
    inbox?: { store: Pick<WebhookInboxService, "enqueue">; kick: () => void };
    requestAuth: RequestAuthenticator;
    audit: AuditWriter;
  },
): void {
  const { connections, gateway, inbound, requestAuth, audit } = options;
  const manage = { preHandler: requirePermission(requestAuth, "settings:write") };
  const changedFields = (body: unknown) =>
    Object.keys(((body ?? {}) as { values?: Record<string, unknown> }).values ?? {});

  app.get("/v1/connections/providers", manage, async () => ({
    vaultConfigured: connections.vaultConfigured,
    providers: connections.catalogue().map(({ test, ...p }) => ({ ...p, testable: !!test || p.id === "smtp" })),
  }));

  app.get("/v1/connections", manage, async (request) => {
    const { tenantId } = actorAndTenant(requirePrincipal(request));
    return { vaultConfigured: connections.vaultConfigured, connections: await connections.list(tenantId) };
  });

  app.post("/v1/connections", manage, async (request, reply) => {
    const { actor, tenantId } = actorAndTenant(requirePrincipal(request));
    const body = (request.body ?? {}) as { provider?: unknown; label?: unknown; values?: unknown };
    const created = await connections.create(tenantId, actor.kind === "user" ? actor.id : null, body);
    await recordAudit(request, audit, {
      action: "connection.created",
      objectType: "provider_connection",
      objectId: created.id,
      after: { provider: created.provider, label: created.label, fields: changedFields(body) },
    });
    reply.status(201);
    return created;
  });

  app.patch("/v1/connections/:id", manage, async (request) => {
    const { actor, tenantId } = actorAndTenant(requirePrincipal(request));
    const { id } = request.params as { id: string };
    const body = (request.body ?? {}) as Record<string, unknown>;
    const updated = await connections.update(tenantId, actor.kind === "user" ? actor.id : null, id, body);
    await recordAudit(request, audit, {
      action: "connection.updated",
      objectType: "provider_connection",
      objectId: id,
      after: {
        provider: updated.provider,
        fields: changedFields(body),
        active: updated.active,
        cleared: Array.isArray(body.clear) ? body.clear : [],
      },
    });
    return updated;
  });

  app.delete("/v1/connections/:id", manage, async (request, reply) => {
    const { tenantId } = actorAndTenant(requirePrincipal(request));
    const { id } = request.params as { id: string };
    const before = await connections.get(tenantId, id);
    await connections.remove(tenantId, id);
    await recordAudit(request, audit, {
      action: "connection.deleted",
      objectType: "provider_connection",
      objectId: id,
      before: { provider: before.provider, label: before.label },
    });
    reply.status(204);
    return null;
  });

  app.post("/v1/connections/:id/test", manage, async (request) => {
    const { tenantId } = actorAndTenant(requirePrincipal(request));
    const { id } = request.params as { id: string };
    const result = await connections.test(tenantId, id);
    await recordAudit(request, audit, {
      action: "connection.tested",
      objectType: "provider_connection",
      objectId: id,
      after: { status: result.status },
    });
    return result;
  });

  if (options.templates) {
    const templates = options.templates;
    app.get("/v1/message-templates", manage, async (request) =>
      templates.overview(actorAndTenant(requirePrincipal(request)).tenantId));

    /** Reads Meta's list; nothing is written at Meta and no message is sent. */
    app.post("/v1/message-templates/check", manage, async (request) => {
      const { actor, tenantId } = actorAndTenant(requirePrincipal(request));
      const result = await templates.check(tenantId, actor.kind === "user" ? actor.id : null);
      await recordAudit(request, audit, { action: "message_templates.checked", objectType: "message_templates", objectId: tenantId, after: result });
      return templates.overview(tenantId);
    });
  }

  app.get(
    "/v1/channel-imports",
    { preHandler: requirePermission(requestAuth, "orders:read") },
    async (request) => {
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      const { status } = (request.query ?? {}) as { status?: string };
      return { imports: (await options.channels?.list(tenantId, status)) ?? [] };
    },
  );

  app.post(
    "/v1/channel-imports/:id/retry",
    { preHandler: requirePermission(requestAuth, "orders:write") },
    async (request, reply) => {
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      const { id } = request.params as { id: string };
      if (!options.channels || !UUID.test(id)) {
        reply.status(404);
        return { error: "Import not found." };
      }
      const result = await options.channels.retry(tenantId, id);
      await recordAudit(request, audit, {
        action: "channel.order_retried",
        objectType: "channel_order_import",
        objectId: id,
        after: { status: result.status, orderId: result.orderId },
      });
      return result;
    },
  );

  // ---------------------------------------------------------------------------
  // Inbound webhooks (public; verified per provider)
  // ---------------------------------------------------------------------------

  /** Meta's subscription handshake: echo hub.challenge when the verify token matches. */
  app.get("/v1/webhooks/connections/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    const q = (request.query ?? {}) as Record<string, string | undefined>;
    const conn = UUID.test(id) ? await connections.forWebhook(id) : null;
    if (!conn || conn.provider !== "whatsapp_cloud") {
      reply.status(404);
      return { error: "unknown connection" };
    }
    if (q["hub.mode"] !== "subscribe" || !conn.secrets.verify_token || typeof q["hub.verify_token"] !== "string" || !sameText(q["hub.verify_token"], conn.secrets.verify_token)) {
      reply.status(403);
      return { error: "verify token mismatch" };
    }
    reply.type("text/plain");
    return q["hub.challenge"] ?? "";
  });

  // Meta's webhooks can be 3 MB, and OpenWA may put a whole picture in one. So
  // the connection is looked up before the body is read: nobody else gets to send that much.
  const callers = new WeakMap<FastifyRequest, NonNullable<Awaited<ReturnType<ConnectionService["forWebhook"]>>>>();
  const known = async (request: FastifyRequest, reply: FastifyReply) => {
    const { id } = request.params as { id: string };
    const conn = UUID.test(id) ? await connections.forWebhook(id) : null;
    if (!conn) return reply.status(404).send({ error: "unknown connection" });
    if (!gateway.adapter(conn.provider) && Number(request.headers["content-length"] ?? 0) > SMALL_BYTES) return reply.status(413).send({ error: "too large" });
    callers.set(request, conn);
  };
  app.post("/v1/webhooks/connections/:id", { bodyLimit: WEBHOOK_BYTES, onRequest: known }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const conn = callers.get(request)!;
    // A body sent without saying its length is measured here.
    if (!gateway.adapter(conn.provider) && (request.rawBody?.length ?? 0) > SMALL_BYTES) {
      reply.status(413);
      return { error: "too large" };
    }
    if (conn.provider === "salla" || conn.provider === "easyorders") {
      const headers = request.headers as Record<string, unknown>;
      const verified =
        conn.provider === "salla"
          ? verifySalla(request.rawBody, headers, conn.secrets.webhook_secret)
          : verifyEasyOrders(headers, conn.secrets.webhook_secret);
      if (!verified) {
        reply.status(401);
        return { error: "invalid signature" };
      }
      const imported = await options.channels?.receive(conn.organizationId, conn.connectionId, conn.provider, request.body);
      if (imported) {
        await recordAudit(
          request,
          audit,
          {
            action: "channel.order_received",
            objectType: "channel_order_import",
            objectId: imported.id,
            after: { provider: conn.provider, status: imported.status, orderId: imported.orderId, error: imported.errorCode },
          },
          { tenantId: conn.organizationId, actorType: "system", actorId: null },
        );
      }
      // Acknowledge even a failed import: it's kept for retry, so the channel needn't resend.
      return { ok: true, status: imported?.status ?? "ignored" };
    }
    const adapter = gateway.adapter(conn.provider);
    if (!adapter) {
      reply.status(202);
      return { ok: true, processed: 0 };
    }
    if (!adapter.verifyWebhook(request.rawBody, request.headers as Record<string, unknown>, conn)) {
      reply.status(401);
      return { error: "invalid signature" };
    }
    const news = adapter.read(request.body, conn, new Date());
    // Meta promises at most 1,000 in one. More would keep everybody else's messages waiting.
    if (news.reports.length + news.messages.length > MAX_PARTS) {
      reply.status(413);
      return { error: "too many parts" };
    }
    const work = { tenantId: conn.organizationId, connectionId: id, provider: adapter.id, numbered: !adapter.capabilities.choices };
    if (options.inbox) {
      // Kept first, answered at once, read afterwards (`storedWebhook`): a provider that waits brings everything again.
      await options.inbox.store.enqueue(conn.organizationId, {
        provider: "whatsapp", topic: adapter.id, // Two connections of one business may get the very same words, and only one of them is meant.
        deliveryId: `${id}:${adapter.deliveryKey(request.rawBody ?? "", request.body)}`, externalResourceId: id,
        payload: { connectionId: id, body: adapter.trim(request.body) },
      });
      options.inbox.kick();
      return { ok: true };
    }
    const { processed, again } = await inbound.process(work, news);
    if (again) {
      reply.status(503);
      return { error: "not read yet" };
    }
    // Meta expects 200 quickly, even for messages we didn't act on.
    return { ok: true, processed };
  });
}
