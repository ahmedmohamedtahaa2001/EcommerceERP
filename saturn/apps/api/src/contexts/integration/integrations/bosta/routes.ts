import { ForbiddenError } from "../../../platform/auth/errors";
import { allowed } from "../../../platform/auth/access";
import { GOVERNORATES } from "@saturn/domain";
import type { FastifyInstance } from "fastify";

import {
  actorAndTenant,
  requirePermission,
  requirePrincipal,
  userCan,
  type RequestAuthenticator,
} from "../../../platform/auth/context";
import { runAsServer } from "../../../../infrastructure/supabase/request-context";
import { recordAudit } from "../../../platform/audit/record";
import type { AuditWriter } from "../../../platform/audit/types";
import {
  BostaNotConnectedError,
  BostaOrderNotFoundError,
  BostaService,
  BostaSettingsError,
} from "./service";
import type { InboxService } from "../../webhook-inbox/service";
import { bostaDeliveryId } from "../../webhook-inbox/rules";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function registerBostaRoutes(
  app: FastifyInstance,
  options: {
    service: BostaService;
    requestAuth: RequestAuthenticator;
    audit: AuditWriter;
    /** Durable webhook inbox; without it (unit tests) webhooks apply inside the request. */
    inbox?: { store: Pick<InboxService, "enqueue">; kick: () => void };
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
    if (options.inbox) {
      const check = await service.verifyWebhook(tenantId, typeof authorization === "string" ? authorization : "");
      if (check === "not-connected") {
        reply.status(404);
        return { error: "no Bosta account is connected" };
      }
      if (check === "unauthorized") {
        reply.status(401);
        return { error: "invalid authorization" };
      }
      if (!BostaService.webhookIsValid(request.body)) {
        reply.status(422);
        return { error: "trackingNumber and state are required" };
      }
      // Stored once (Bosta sends no id: tracking number + state + time is
      // the key), answered at once, applied by the inbox worker under the
      // same per-business lock as the Bosta sync.
      const body = request.body as { trackingNumber: unknown };
      const stored = await options.inbox.store.enqueue(tenantId, {
        provider: "bosta",
        topic: "delivery-state",
        deliveryId: bostaDeliveryId(request.body),
        externalResourceId: String(body.trackingNumber),
        payload: request.body,
      });
      if (!stored.duplicate) {
        options.inbox.kick();
        await recordAudit(
          request,
          audit,
          {
            action: "bosta.status_received",
            objectType: "integration_inbox",
            objectId: stored.id,
            after: request.body,
          },
          { tenantId, actorType: "system", actorId: null },
        );
      }
      return { ok: true, queued: true, duplicate: stored.duplicate };
    }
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
          ? userCan(principal.user, "settings:write")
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

  app.get(
    "/v1/integrations/bosta/deliveries",
    { preHandler: requirePermission(requestAuth, "orders:read") },
    async (request) => {
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      const { page } = request.query as { page?: string };
      const pageNumber = Math.max(1, Math.min(50, Number(page ?? 1) || 1));
      return service.listDeliveries(tenantId, pageNumber);
    },
  );

  app.post(
    "/v1/integrations/bosta/sync",
    { preHandler: requirePermission(requestAuth, "orders:write") },
    async (request) => {
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      // Bosta's states are the courier's facts, not this person's edits: run as
      // the server like the Bosta timer, so nothing is queued to Shopify.
      const summary = await runAsServer(() => service.sync(tenantId));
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
      const body = (request.body ?? {}) as { trackingNumber?: unknown; sure?: unknown };
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      const shipment = await service.trackOrder(
        tenantId,
        id,
        body.trackingNumber,
        body.sure === true,
      );
      await recordAudit(request, audit, {
        action: "bosta.tracking_attached",
        objectType: "shipment",
        objectId: shipment.id,
        after: { ...shipment, ...(body.sure === true ? { linkedDespiteWarning: true } : {}) },
      });
      return shipment;
    },
  );

  /** Orders ready to ship (confirmed / allocated / label created), oldest first. */
  app.get(
    "/v1/shipping/to-ship",
    { preHandler: requirePermission(requestAuth, "orders:read") },
    async (request) => {
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      return { orders: await service.toShip(tenantId) };
    },
  );

  /** Orders marked as with the courier but without a tracking number. */
  app.get(
    "/v1/shipping/unmatched-orders",
    { preHandler: requirePermission(requestAuth, "orders:read") },
    async (request) => {
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      return { orders: await service.ordersWithoutDelivery(tenantId) };
    },
  );

  /**
   * What Bosta says about one order's parcel, next to the order. Read-only:
   * nothing is saved here or at Bosta.
   */
  app.get(
    "/v1/orders/:id/bosta-check",
    { preHandler: requirePermission(requestAuth, "orders:read") },
    async (request, reply) => {
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      const { id } = request.params as { id: string };
      const { trackingNumber } = request.query as { trackingNumber?: string };
      if (!UUID_PATTERN.test(id) || (trackingNumber !== undefined && !/^\d{6,20}$/.test(trackingNumber))) {
        reply.status(422);
        return { error: "An order id and, if given, a tracking number of 6 to 20 digits are required." };
      }
      return { check: await service.checkOrder(tenantId, id, trackingNumber) };
    },
  );

  /** Creates Bosta deliveries for many orders at once. */
  app.post(
    "/v1/shipping/bosta/bulk-create",
    { preHandler: requirePermission(requestAuth, "orders:write") },
    async (request, reply) => {
      const { actor, tenantId } = actorAndTenant(requirePrincipal(request));
      const { orderIds } = (request.body ?? {}) as { orderIds?: unknown };
      if (!Array.isArray(orderIds) || orderIds.length === 0 || orderIds.length > 100
          || !orderIds.every((x) => typeof x === "string" && UUID_PATTERN.test(x))) {
        reply.status(422);
        return { error: "orderIds must be a list of 1 to 100 order ids." };
      }
      const results = await service.createDeliveries(
        tenantId,
        orderIds as string[],
        { type: actor.kind === "user" ? "user" : "api_key", id: actor.id },
        (code) => GOVERNORATES.find((g) => g.code === code)?.nameEn ?? null,
      );
      await recordAudit(request, audit, {
        action: "bosta.deliveries_created",
        objectType: "shipment",
        objectId: null,
        after: { created: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length },
      });
      return { results };
    },
  );

  /** Asks Bosta again whether it made the parcel of a request without a clear answer. */
  app.post(
    "/v1/shipping/bosta/recheck",
    { preHandler: requirePermission(requestAuth, "orders:write") },
    async (request, reply) => {
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      const { orderId } = (request.body ?? {}) as { orderId?: unknown };
      if (typeof orderId !== "string" || !UUID_PATTERN.test(orderId)) {
        reply.status(422);
        return { error: "orderId must be an order id." };
      }
      const result = await service.recheckCreate(tenantId, orderId);
      await recordAudit(request, audit, { action: "bosta.create_rechecked", objectType: "order", objectId: orderId, after: result });
      return result;
    },
  );

  /** A person checked Bosta and says there is no parcel: the order may be sent once more. */
  app.post(
    "/v1/shipping/bosta/allow-resend",
    { preHandler: requirePermission(requestAuth, "shipments:write") },
    async (request, reply) => {
      const { actor, tenantId } = actorAndTenant(requirePrincipal(request));
      const { orderId, checkedBosta } = (request.body ?? {}) as { orderId?: unknown; checkedBosta?: unknown };
      if (actor.kind !== "user") {
        reply.status(403);
        return { error: "Only a signed-in person can decide this." };
      }
      if (typeof orderId !== "string" || !UUID_PATTERN.test(orderId) || checkedBosta !== true) {
        reply.status(422);
        return { error: "An order id is required, and checkedBosta must be true." };
      }
      await service.allowResend(tenantId, orderId, actor.id);
      await recordAudit(request, audit, { action: "bosta.resend_allowed", objectType: "order", objectId: orderId, after: { checkedBosta: true } });
      return { allowed: true };
    },
  );

  /** One PDF with the airway bills of up to 50 deliveries. */
  app.post(
    "/v1/shipping/bosta/labels",
    { preHandler: requirePermission(requestAuth, "orders:read") },
    async (request, reply) => {
      // A label shows the customer's whole phone and address; it is for who sends the parcels.
      if (!allowed(requirePrincipal(request), "shipments:write", "orders:read")) throw new ForbiddenError("shipments:write");
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      const { trackingNumbers, lang } = (request.body ?? {}) as { trackingNumbers?: unknown; lang?: unknown };
      if (!Array.isArray(trackingNumbers) || trackingNumbers.length === 0 || trackingNumbers.length > 50
          || !trackingNumbers.every((x) => typeof x === "string" && /^[A-Za-z0-9-]{3,40}$/.test(x))) {
        reply.status(422);
        return { error: "trackingNumbers must be a list of 1 to 50 tracking numbers." };
      }
      const pdf = await service.labels(tenantId, trackingNumbers as string[], lang === "en" ? "en" : "ar");
      await recordAudit(request, audit, {
        action: "bosta.labels_printed",
        objectType: "shipment",
        objectId: null,
        after: { trackingNumbers },
      });
      reply.header("content-type", "application/pdf");
      reply.header("content-disposition", 'attachment; filename="bosta-labels.pdf"');
      return reply.send(pdf);
    },
  );
}
