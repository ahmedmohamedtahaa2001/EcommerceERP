import type { FastifyInstance, FastifyRequest } from "fastify";

import { recordAudit } from "../../platform/audit/record";
import type { AuditWriter } from "../../platform/audit/types";
import { actorAndTenant, requirePermission, requirePrincipal, type RequestAuthenticator } from "../../platform/auth/context";
import type { TenantSettingsService } from "../../platform/settings/service";
import { isWhatsAppProvider, PROVIDER_KEY, type WhatsAppGateway } from "./gateway";
import type { WhatsAppMonitor } from "./monitor";
import { type MessageOutbox, OUTBOX_STATUSES, type OutboxStatus } from "./outbox";
import { type SessionControl, WHATSAPP_PROVIDERS, type WhatsAppProviderId } from "./types";

class WhatsAppError extends Error {
  constructor(message: string, readonly statusCode: number, readonly code: string) { super(message); }
}

/** Who carries the business's WhatsApp messages, and how that connection stands. Owner only, like the vault. No secret, number or text of a customer leaves here. */
export function registerWhatsAppRoutes(app: FastifyInstance, options: {
  gateway: WhatsAppGateway; monitor: WhatsAppMonitor; outbox: MessageOutbox; settings: Pick<TenantSettingsService, "set">; requestAuth: RequestAuthenticator; audit: AuditWriter;
}): void {
  const { gateway, monitor, outbox, settings, requestAuth, audit } = options;
  const manage = { preHandler: requirePermission(requestAuth, "settings:write") };
  const tenantOf = (request: FastifyRequest) => actorAndTenant(requirePrincipal(request)).tenantId;

  const status = async (tenantId: string) => {
    const [choice, active, views, counts] = await Promise.all([gateway.choice(tenantId), gateway.active(tenantId), monitor.view(tenantId), outbox.counts(tenantId)]);
    return {
      choice, active: active?.adapter.id ?? null,
      providers: WHATSAPP_PROVIDERS.map((id) => {
        const view = views.find((v) => v.provider === id);
        return { id, connectionId: view?.connectionId ?? null, capabilities: gateway.adapter(id)!.capabilities, live: view?.live ?? null };
      }),
      outbox: counts,
    };
  };
  const named = (v: unknown): WhatsAppProviderId => {
    if (!isWhatsAppProvider(v)) throw new WhatsAppError("Unknown WhatsApp provider.", 422, "whatsapp-unknown-provider");
    return v;
  };
  const connected = async (tenantId: string, id: WhatsAppProviderId) => {
    const found = await gateway.account(tenantId, id);
    if (!found) throw new WhatsAppError("Connect this provider first.", 409, "whatsapp-not-connected");
    return found;
  };

  app.get("/v1/whatsapp/status", manage, (request) => status(tenantOf(request)));

  app.put("/v1/whatsapp/provider", manage, async (request) => {
    const tenantId = tenantOf(request);
    const wanted = (request.body as { provider?: unknown } | null)?.provider;
    const provider = wanted === null ? null : named(wanted);
    // Choosing one that is not there would stop every message without a word.
    if (provider) await connected(tenantId, provider);
    const before = await gateway.choice(tenantId);
    await settings.set(tenantId, PROVIDER_KEY, { provider });
    await recordAudit(request, audit, { action: "whatsapp.provider_chosen", objectType: "settings", objectId: null, before: { provider: before }, after: { provider } });
    return status(tenantId);
  });

  app.post("/v1/whatsapp/check", manage, async (request) => {
    const tenantId = tenantOf(request);
    const provider = named((request.body as { provider?: unknown } | null)?.provider);
    await connected(tenantId, provider);
    const health = await monitor.check(tenantId, provider);
    await recordAudit(request, audit, { action: "whatsapp.checked", objectType: "settings", objectId: null, after: { provider, state: health?.state ?? null } });
    return status(tenantId);
  });

  const session = async (tenantId: string, v: unknown) => {
    const found = await connected(tenantId, named(v));
    const control: SessionControl | undefined = found.adapter.session;
    if (!control) throw new WhatsAppError("This provider has no phone session.", 422, "whatsapp-no-session");
    return { ...found, control };
  };
  const control = async (request: FastifyRequest, what: "start" | "stop") => {
    const tenantId = tenantOf(request);
    const now = await session(tenantId, (request.body as { provider?: unknown } | null)?.provider);
    await now.control[what](now.account);
    return { tenantId, provider: now.adapter.id, about: { objectType: "provider_connection", objectId: now.account.connectionId, after: { provider: now.adapter.id } } };
  };
  // On record before anything else can go wrong; then a fresh look.
  const looked = async (tenantId: string, provider: WhatsAppProviderId) => { await monitor.check(tenantId, provider); return status(tenantId); };
  app.post("/v1/whatsapp/session/start", manage, async (request) => {
    const done = await control(request, "start");
    await recordAudit(request, audit, { action: "whatsapp.session_started", ...done.about });
    return looked(done.tenantId, done.provider);
  });
  app.post("/v1/whatsapp/session/stop", manage, async (request) => {
    const done = await control(request, "stop");
    await recordAudit(request, audit, { action: "whatsapp.session_stopped", ...done.about });
    return looked(done.tenantId, done.provider);
  });

  const shown = new Map<string, number>();
  /** Whoever scans it holds the WhatsApp account: shown to the owner only, kept nowhere. */
  app.get("/v1/whatsapp/session/qr", manage, async (request, reply) => {
    const tenantId = tenantOf(request);
    const now = await session(tenantId, (request.query as { provider?: unknown }).provider);
    const qr = await now.control.qr(now.account);
    // The open window asks again and again: on record once in ten minutes, per person.
    const viewer = `${now.account.connectionId} ${actorAndTenant(requirePrincipal(request)).actor.id}`;
    if (qr && (shown.get(viewer) ?? 0) < Date.now() - 600_000) {
      await recordAudit(request, audit, { action: "whatsapp.code_shown", objectType: "provider_connection", objectId: now.account.connectionId, after: { provider: now.adapter.id } });
      shown.set(viewer, Date.now());
    }
    const health = await monitor.check(tenantId, now.adapter.id);
    reply.header("cache-control", "no-store");
    return { qr: health?.state === "ready" || health?.state === "limited" ? null : qr, state: health?.state ?? "unreachable" };
  });

  app.get("/v1/messages/outbox", manage, async (request) => {
    const q = request.query as { status?: string; limit?: string };
    const limit = Math.min(Math.max(Math.trunc(Number(q.limit)) || 50, 1), 200);
    return { messages: await outbox.list(tenantOf(request), { limit, ...((OUTBOX_STATUSES as readonly string[]).includes(q.status ?? "") ? { status: q.status as OutboxStatus } : {}) }) };
  });
}
