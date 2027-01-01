import { asksToStop } from "@saturn/domain";
import type { FastifyInstance } from "fastify";

import { recordAudit } from "../../platform/audit/record";
import type { AuditWriter } from "../../platform/audit/types";
import {
  actorAndTenant,
  requirePermission,
  requirePrincipal,
  type RequestAuthenticator,
} from "../../platform/auth/context";
import type { ConfirmationService } from "../../sales/confirmations/service";
import { deliveryReports, type MessageLog } from "./message-log";
import type { MarketingGate } from "./marketing-gate";
import { inboundWhatsAppTexts, inboundWithoutNumber, verifyMetaSignature } from "./messaging";
import type { ChannelImportService } from "../../sales/channels/service";
import { verifyEasyOrders, verifySalla } from "../../sales/channels/mappers";
import type { ConnectionService } from "./service";
import type { TemplateRegistry } from "./templates";
import { inboundForThreads, type ThreadPort } from "./threads";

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
    confirmations?: ConfirmationService;
    channels?: ChannelImportService;
    messageLog?: MessageLog;
    marketing?: Pick<MarketingGate, "optOut">;
    templates?: TemplateRegistry;
    /** Asked first: not null when the message belongs to an automation, so nobody else reads it as something else. */
    automationReply?: (tenantId: string, message: ReturnType<typeof inboundWhatsAppTexts>[number]) => Promise<{ orderId: string | null } | null>;
    /** Keeps the customers' conversations. */
    threads?: ThreadPort;
    requestAuth: RequestAuthenticator;
    audit: AuditWriter;
  },
): void {
  const { connections, requestAuth, audit } = options;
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
    if (q["hub.mode"] !== "subscribe" || !conn.secrets.verify_token || q["hub.verify_token"] !== conn.secrets.verify_token) {
      reply.status(403);
      return { error: "verify token mismatch" };
    }
    reply.type("text/plain");
    return q["hub.challenge"] ?? "";
  });

  app.post("/v1/webhooks/connections/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    const conn = UUID.test(id) ? await connections.forWebhook(id) : null;
    if (!conn) {
      reply.status(404);
      return { error: "unknown connection" };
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
    if (conn.provider !== "whatsapp_cloud") {
      reply.status(202);
      return { ok: true, processed: 0 };
    }
    if (!verifyMetaSignature(request.rawBody, request.headers["x-hub-signature-256"], conn.secrets.app_secret)) {
      reply.status(401);
      return { error: "invalid signature" };
    }
    // What became of messages we sent. Kept as the provider's word, in its own table.
    const reports = deliveryReports(request.body);
    await options.messageLog?.report(conn.organizationId, reports);
    let processed = 0;
    let again = false;
    // The customer's words are kept before anybody acts on them. A thread that
    // can't be written stops no answer to an order; Meta brings the message again.
    const thread = async (what: (threads: ThreadPort) => Promise<void>): Promise<void> => {
      if (!options.threads) return;
      try {
        await what(options.threads);
      } catch (error) {
        request.log.warn({ err: error, connectionId: id }, "conversation not written");
        again = true;
      }
    };
    if (reports.length > 0) await thread((x) => x.reported(conn.organizationId, reports.map((r) => r.messageId)));
    for (const message of inboundForThreads(request.body, new Date())) await thread((x) => x.received(conn.organizationId, message));
    for (const message of inboundWhatsAppTexts(request.body)) {
      const turn = await options.messageLog?.take(conn.organizationId, message.messageId);
      const readBy = (by: Parameters<ThreadPort["readBy"]>[2]) => thread((x) => x.readBy(conn.organizationId, message.messageId, by));
      if (turn === "read before") {
        await thread(async (x) => x.readBefore(conn.organizationId, message.messageId, await options.messageLog?.readerOf(conn.organizationId, message.messageId) ?? null));
        continue;
      }
      // Still in other hands, which may break down: Meta brings it again.
      if (turn === "being read") { again = true; continue; }
      const broken = async (error: unknown, what: string) => {
        request.log.warn({ err: error, connectionId: id }, what);
        if (await options.messageLog?.unread(conn.organizationId, message.messageId)) again = true;
        else {
          await readBy("nobody");
          await recordAudit(request, audit, { action: "connection.message_unread", objectType: "connection", objectId: id, after: { messageId: message.messageId } },
            { tenantId: conn.organizationId, actorType: "system", actorId: null });
        }
      };
      // "Stop writing to me" is no answer to a question about an order: nobody else reads it.
      let stop = false;
      try {
        stop = options.marketing !== undefined && !message.choiceId && asksToStop(message.text);
      } catch (error) {
        await broken(error, "whatsapp reply not read");
        continue;
      }
      if (options.marketing && stop) {
        try {
          const first = await options.marketing.optOut(conn.organizationId, message.from, "whatsapp_reply", message.messageId);
          await options.confirmations?.leaveOptOut(conn.organizationId, message.from, message.text, message.messageId);
          await options.messageLog?.taken(conn.organizationId, message.messageId, "opt_out");
          await readBy("opt_out");
          processed++;
          if (first) {
            await recordAudit(request, audit, { action: "customer.opted_out", objectType: "connection", objectId: id, after: { channel: "whatsapp", purpose: "marketing" } },
              { tenantId: conn.organizationId, actorType: "system", actorId: null });
          }
        } catch (error) {
          await broken(error, "whatsapp opt-out not saved");
        }
        continue;
      }
      let forFlow: { orderId: string | null } | null | undefined;
      try {
        forFlow = await options.automationReply?.(conn.organizationId, message);
      } catch (error) {
        // Never read as an answer to the usual question instead: it may be about something else.
        await broken(error, "whatsapp reply not given to the automation");
        continue;
      }
      if (forFlow) {
        processed++;
        await options.messageLog?.taken(conn.organizationId, message.messageId, "flow");
        await readBy("flow");
        if (forFlow.orderId) {
          await recordAudit(
            request,
            audit,
            { action: "flow.customer_replied", objectType: "order", objectId: forFlow.orderId, after: { channel: "whatsapp", button: message.choiceId !== undefined } },
            { tenantId: conn.organizationId, actorType: "system", actorId: null },
          );
        }
        continue;
      }
      let result: Awaited<ReturnType<ConfirmationService["replyFromPhone"]>> | undefined;
      try {
        result = await options.confirmations?.replyFromPhone(conn.organizationId, message.from, message.text, message);
      } catch (error) {
        const status = (error as { statusCode?: number }).statusCode;
        if (status === undefined || status >= 500) { await broken(error, "whatsapp reply not applied"); continue; }
        // Refused for a reason that will not change.
        request.log.warn({ err: error, connectionId: id }, "whatsapp reply not applied");
      }
      const reader = result?.understood ? "confirmation" as const : "nobody" as const;
      await options.messageLog?.taken(conn.organizationId, message.messageId, reader);
      await readBy(reader);
      if (result) {
        processed++;
        await recordAudit(
          request,
          audit,
          {
            action: "confirmation.customer_replied",
            objectType: "cod_task",
            objectId: result.taskId,
            after: { channel: "whatsapp", understood: result.understood, outcome: result.outcome },
          },
          { tenantId: conn.organizationId, actorType: "system", actorId: null },
        );
      }
    }
    for (const message of inboundWithoutNumber(request.body)) {
      const turn = await options.messageLog?.take(conn.organizationId, message.messageId);
      if (turn === "read before") continue;
      if (turn === "being read") { again = true; continue; }
      // On the record without the words: a person can open WhatsApp and read them.
      await recordAudit(request, audit, {
        action: "connection.message_without_number", objectType: "connection", objectId: id,
        after: { messageId: message.messageId, askedToStop: message.text !== null && asksToStop(message.text) },
      }, { tenantId: conn.organizationId, actorType: "system", actorId: null });
      await options.messageLog?.taken(conn.organizationId, message.messageId);
    }
    if (again) {
      reply.status(503);
      return { error: "not read yet" };
    }
    // Meta expects 200 quickly, even for messages we didn't act on.
    return { ok: true, processed };
  });
}
