import { asPersonEdit } from "./write-guard";
import type { FastifyInstance } from "fastify";

import {
  actorAndTenant,
  requirePermission,
  requirePrincipal,
  type RequestAuthenticator,
} from "../../../platform/auth/context";
import { runAsServer } from "../../../../infrastructure/supabase/request-context";
import { recordAudit } from "../../../platform/audit/record";
import type { AuditWriter } from "../../../platform/audit/types";
import type { ShopifyProductSync } from "./product-sync";
import type { TenantSyncLock } from "../../sync/tenant-lock";
import type { ShopifyOrderBackfill } from "./order-backfill";
import type { ShopifyStockSync } from "./stock-sync";
import type { ShopifyOrderLink } from "./order-link";
import type { PendingWriteStatus, ShopifyPendingWrites } from "./pending-writes";
import type { InboxService } from "../../webhook-inbox/service";
import { shopifyDeliveryId } from "../../webhook-inbox/rules";
import { parseTriggeredAt, type ShopifyAppLifecycle } from "./app-lifecycle";
import {
  ShopifyImportNotFoundError,
  ShopifySettingsError,
  type ShopifyService,
} from "./service";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function header(value: string | string[] | undefined): string {
  return typeof value === "string" ? value : "";
}

export function registerShopifyRoutes(
  app: FastifyInstance,
  options: {
    service: ShopifyService;
    requestAuth: RequestAuthenticator;
    audit: AuditWriter;
    productSync?: ShopifyProductSync;
    orderBackfill?: ShopifyOrderBackfill;
    stockSync?: ShopifyStockSync;
    /**
     * Durable webhook inbox: order webhooks are stored and answered at once,
     * then processed by the inbox worker (`kick` wakes it). Without it (unit
     * tests), the order is imported inside the request as before.
     */
    inbox?: { store: Pick<InboxService, "enqueue">; kick: () => void };
    /** The queue of people's edits waiting to go to Shopify. */
    pendingWrites?: ShopifyPendingWrites;
    orderLink?: ShopifyOrderLink;
    /** The per-business sync lock shared with scheduled and change-triggered syncs. */
    syncLock?: TenantSyncLock;
    /** Asks for a sync of this business soon (optional store-change webhooks). */
    onStoreChange?: (tenantId: string) => void;
    /** App lifecycle (`app/uninstalled`): switches the store link off. */
    lifecycle?: Pick<ShopifyAppLifecycle, "uninstalled">;
    /** Called once the link was switched off: drop waiting syncs, refresh consoles. */
    onUninstalled?: (tenantId: string) => void;
  },
): void {
  const { service, requestAuth, audit, productSync, orderBackfill, stockSync } = options;
  const exclusive: TenantSyncLock =
    options.syncLock ?? (async (_tenantId, work) => work({ lost: () => false }));
  const busy = { error: "A sync is already running for this store; try again when it finishes." };

  /**
   * Shopify `orders/create` webhook. Public, but every call must carry a
   * valid signature from the connected store. Orders that can't be imported
   * are still acknowledged (and logged as failed) so Shopify doesn't retry
   * them for two days and then switch the webhook off.
   */
  app.post("/v1/webhooks/shopify/:tenantId/orders", async (request, reply) => {
    const { tenantId } = request.params as { tenantId: string };
    if (!UUID_PATTERN.test(tenantId)) {
      reply.status(404);
      return { error: "unknown business" };
    }
    if (options.inbox) {
      const rawBody = request.rawBody ?? "";
      const topic = header(request.headers["x-shopify-topic"]);
      const check = await service.verifyWebhook(
        tenantId,
        { hmac: header(request.headers["x-shopify-hmac-sha256"]), shopDomain: header(request.headers["x-shopify-shop-domain"]) },
        rawBody,
      );
      if (check === "not-connected") {
        reply.status(404);
        return { error: "no Shopify store is connected" };
      }
      if (check === "bad-signature") {
        reply.status(401);
        return { error: "invalid signature" };
      }
      if (topic !== "orders/create") return { ok: true, ignored: topic };
      let payload: { id?: unknown };
      try {
        payload = JSON.parse(rawBody) as { id?: unknown };
      } catch {
        reply.status(422);
        return { error: "The webhook body is not valid JSON." };
      }
      if (payload.id === undefined || payload.id === null) {
        reply.status(422);
        return { error: "The order has no id." };
      }
      // Stored once per delivery (Shopify resends keep the same webhook id),
      // answered within Shopify's 5 s, imported by the inbox worker.
      const stored = await options.inbox.store.enqueue(tenantId, {
        provider: "shopify",
        topic,
        deliveryId: shopifyDeliveryId(header(request.headers["x-shopify-webhook-id"]) || undefined, topic, rawBody),
        eventId: header(request.headers["x-shopify-event-id"]) || null,
        externalResourceId: String(payload.id),
        payload,
      });
      if (!stored.duplicate) {
        options.inbox.kick();
        await recordAudit(
          request,
          audit,
          {
            action: "shopify.order_webhook_received",
            objectType: "integration_inbox",
            objectId: stored.id,
            after: { topic, shopifyOrderId: String(payload.id) },
          },
          { tenantId, actorType: "system", actorId: null },
        );
      }
      return { ok: true, queued: true, duplicate: stored.duplicate };
    }
    const outcome = await service.receiveWebhook(
      tenantId,
      {
        hmac: header(request.headers["x-shopify-hmac-sha256"]),
        shopDomain: header(request.headers["x-shopify-shop-domain"]),
        topic: header(request.headers["x-shopify-topic"]),
      },
      request.rawBody ?? "",
    );
    switch (outcome.kind) {
      case "not-connected":
        reply.status(404);
        return { error: "no Shopify store is connected" };
      case "bad-signature":
        reply.status(401);
        return { error: "invalid signature" };
      case "ignored":
        return { ok: true, ignored: outcome.topic };
      case "processed":
        await recordAudit(
          request,
          audit,
          {
            action:
              outcome.import.status === "imported"
                ? "shopify.order_imported"
                : "shopify.order_import_failed",
            objectType: "shopify_order_import",
            objectId: outcome.import.id,
            after: outcome.import,
          },
          { tenantId, actorType: "system", actorId: null },
        );
        return {
          ok: true,
          status: outcome.import.status,
          orderId: outcome.import.orderId,
        };
    }
  });

  /**
   * Optional instant updates: Shopify's store-change webhooks (products/*,
   * inventory_levels/*, orders/*, customers/*…) start a sync within seconds.
   * The scheduled sync is the main path and reads the same data, so this
   * endpoint only speeds things up. Signed by the connected store; the body
   * is not used. Each accepted change is audited as a system action.
   */
  app.post("/v1/webhooks/shopify/:tenantId/changes", async (request, reply) => {
    const { tenantId } = request.params as { tenantId: string };
    if (!UUID_PATTERN.test(tenantId)) {
      reply.status(404);
      return { error: "unknown business" };
    }
    const outcome = await service.receiveStoreChange(
      tenantId,
      {
        hmac: header(request.headers["x-shopify-hmac-sha256"]),
        shopDomain: header(request.headers["x-shopify-shop-domain"]),
        topic: header(request.headers["x-shopify-topic"]),
      },
      request.rawBody ?? "",
    );
    switch (outcome.kind) {
      case "not-connected":
        reply.status(404);
        return { error: "no Shopify store is connected" };
      case "bad-signature":
        reply.status(401);
        return { error: "invalid signature" };
      case "ignored":
        return { ok: true, ignored: outcome.topic };
      case "sync":
        if (options.inbox) {
          // Stored once per delivery (only the topic and resource id: the
          // body may hold customer data); the inbox worker asks for the sync.
          const rawBody = request.rawBody ?? "";
          let resourceId: string | null = null;
          try {
            const id = (JSON.parse(rawBody) as { id?: unknown; inventory_item_id?: unknown }).id;
            resourceId = id === undefined || id === null ? null : String(id);
          } catch {
            resourceId = null;
          }
          const stored = await options.inbox.store.enqueue(tenantId, {
            provider: "shopify",
            topic: "store-change",
            deliveryId: shopifyDeliveryId(header(request.headers["x-shopify-webhook-id"]) || undefined, outcome.topic, rawBody),
            eventId: header(request.headers["x-shopify-event-id"]) || null,
            externalResourceId: resourceId,
            payload: { topic: outcome.topic },
          });
          if (stored.duplicate) return { ok: true, sync: "soon", duplicate: true };
          options.inbox.kick();
        } else {
          options.onStoreChange?.(tenantId);
        }
        await recordAudit(
          request,
          audit,
          {
            action: "shopify.store_change_received",
            objectType: "shopify_webhook",
            objectId: outcome.topic,
            after: { topic: outcome.topic, sync: "soon" },
          },
          { tenantId, actorType: "system", actorId: null },
        );
        return { ok: true, sync: "soon" };
    }
  });

  /**
   * Shopify `app/uninstalled`: the store owner removed SATURN's app. Signed
   * by the app (checked even when the link is already off, so a resend is
   * still answered 200). The link is switched off and the revoked tokens
   * forgotten inside one transaction before Shopify gets its answer; no
   * business data is touched. Duplicates and late deliveries from an
   * earlier install change nothing (`uninstallDecision`).
   */
  app.post("/v1/webhooks/shopify/:tenantId/app", async (request, reply) => {
    const { tenantId } = request.params as { tenantId: string };
    if (!UUID_PATTERN.test(tenantId) || !options.lifecycle) {
      reply.status(404);
      return { error: "unknown business" };
    }
    const rawBody = request.rawBody ?? "";
    const check = await service.verifyLifecycleWebhook(
      tenantId,
      { hmac: header(request.headers["x-shopify-hmac-sha256"]), shopDomain: header(request.headers["x-shopify-shop-domain"]) },
      rawBody,
    );
    if (check === "not-connected") {
      reply.status(404);
      return { error: "no Shopify store is connected" };
    }
    if (check === "bad-signature") {
      reply.status(401);
      return { error: "invalid signature" };
    }
    const topic = header(request.headers["x-shopify-topic"]);
    if (topic !== "app/uninstalled") return { ok: true, ignored: topic };
    const triggeredAt = parseTriggeredAt(header(request.headers["x-shopify-triggered-at"]));
    const result = await options.lifecycle.uninstalled(tenantId, triggeredAt);
    if (result.decision === "uninstall") options.onUninstalled?.(tenantId);
    await recordAudit(
      request,
      audit,
      {
        action: result.decision === "uninstall" ? "shopify.app_uninstalled" : "shopify.app_uninstalled_ignored",
        objectType: "shopify_connection",
        objectId: tenantId,
        after: {
          decision: result.decision,
          editsHeld: result.editsHeld,
          triggeredAt: triggeredAt?.toISOString() ?? null,
          deliveryId: header(request.headers["x-shopify-webhook-id"]) || null,
        },
      },
      { tenantId, actorType: "system", actorId: null },
    );
    return { ok: true, decision: result.decision };
  });

  app.get(
    "/v1/integrations/shopify",
    { preHandler: requirePermission(requestAuth, "settings:read") },
    async (request) => {
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      const connection = await service.getConnection(tenantId);
      return {
        connection,
        webhookPath: `/v1/webhooks/shopify/${tenantId}/orders`,
        changesWebhookPath: `/v1/webhooks/shopify/${tenantId}/changes`,
      };
    },
  );

  // Linking, changing and unlinking the store are platform-administrator
  // actions (`/v1/platform/stores/:id/shopify`); members only read it here.

  app.post(
    "/v1/integrations/shopify/test-connection",
    { preHandler: requirePermission(requestAuth, "settings:write") },
    async (request) => {
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      const result = await service.testConnection(tenantId);
      await recordAudit(request, audit, {
        action: "shopify.admin_connection_tested",
        objectType: "shopify_connection",
        objectId: tenantId,
        after: result,
      });
      return result;
    },
  );

  app.get(
    "/v1/integrations/shopify/imports",
    { preHandler: requirePermission(requestAuth, "orders:read") },
    async (request) => {
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      const { status } = request.query as { status?: string };
      return {
        imports: await service.listImports(tenantId, status ? { status } : {}),
      };
    },
  );

  /** Store orders that need a person before they can enter SATURN. */
  app.get(
    "/v1/integrations/shopify/imports/held",
    { preHandler: requirePermission(requestAuth, "orders:read") },
    async (request) => {
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      return service.listHeld(tenantId);
    },
  );

  app.post(
    "/v1/integrations/shopify/imports/:id/retry",
    { preHandler: requirePermission(requestAuth, "orders:write") },
    async (request) => {
      const { id } = request.params as { id: string };
      if (!UUID_PATTERN.test(id)) throw new ShopifyImportNotFoundError();
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      // Shopify's data, not this person's edit: run as the server (like the
      // scheduled sync) so the DB triggers don't queue it back to Shopify.
      const result = await runAsServer(() => service.retryImport(tenantId, id, true));
      await recordAudit(request, audit, {
        action: "shopify.import_retried",
        objectType: "shopify_order_import",
        objectId: id,
        after: result,
      });
      return result;
    },
  );

  /** Full two-way product sync with the connected store. */
  app.post(
    "/v1/integrations/shopify/product-sync",
    { preHandler: requirePermission(requestAuth, "products:write") },
    async (request, reply) => {
      if (!productSync) {
        reply.status(503);
        return { error: "product sync is not configured" };
      }
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      // A person asked for it: list the whole catalog, archiving deleted products.
      // Pulled data is Shopify's, not this person's edit: run as the server,
      // exactly like the scheduled sync (no echo back to Shopify).
      const report = await runAsServer(() =>
        exclusive(tenantId, () => productSync.runFullSync(tenantId, { full: true })),
      );
      if (report === null) {
        reply.status(409);
        return busy;
      }
      await recordAudit(request, audit, {
        action: "shopify.product_sync_run",
        objectType: "shopify_product_sync",
        objectId: report.runId,
        after: { status: report.status, fetched: report.fetched, error: report.error },
      });
      return report;
    },
  );

  /** Pushes one ERP product to Shopify now (used by automations on each change). */
  app.post(
    "/v1/integrations/shopify/products/:id/push",
    { preHandler: requirePermission(requestAuth, "products:write") },
    async (request, reply) => {
      if (!productSync) {
        reply.status(503);
        return { error: "product sync is not configured" };
      }
      const { id } = request.params as { id: string };
      if (!UUID_PATTERN.test(id)) {
        reply.status(404);
        return { error: "unknown product" };
      }
      const { actor, tenantId } = actorAndTenant(requirePrincipal(request));
      // A person asked for this product to be sent: their edit goes to Shopify.
      const report = await asPersonEdit(actor.kind === "user" ? actor.id : null, () =>
        // A person's edit stays waiting, with the reason, until Shopify confirms it.
        actor.kind === "user"
          ? productSync.pushOrQueue(tenantId, id, actor.id)
          : productSync.pushProduct(tenantId, id),
      );
      await recordAudit(request, audit, {
        action: "shopify.product_pushed",
        objectType: "product",
        objectId: id,
        after: report,
      });
      if (report === null) {
        reply.status(409);
        return { error: "the Shopify store is not connected" };
      }
      return report;
    },
  );

  /** Whether this product's latest edit reached Shopify; when not, why. */
  app.get(
    "/v1/integrations/shopify/products/:id/pending-edit",
    { preHandler: requirePermission(requestAuth, "products:read") },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      if (!UUID_PATTERN.test(id)) {
        reply.status(404);
        return { error: "unknown product" };
      }
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      return { edit: (await options.pendingWrites?.openProductEdit(tenantId, id)) ?? null };
    },
  );

  /** People's edits waiting for Shopify, or ones that failed (newest first). */
  app.get(
    "/v1/integrations/shopify/pending-writes",
    { preHandler: requirePermission(requestAuth, "settings:read") },
    async (request, reply) => {
      if (!options.pendingWrites) {
        reply.status(503);
        return { error: "the Shopify edit queue is not configured" };
      }
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      const q = request.query as { status?: string; limit?: string; before?: string };
      const allowed = ["open", "pending", "succeeded", "skipped", "failed"];
      const status = allowed.includes(q.status ?? "") ? (q.status as PendingWriteStatus | "open") : "open";
      const before = q.before && !Number.isNaN(Date.parse(q.before)) ? q.before : null;
      const items = await options.pendingWrites.list(tenantId, {
        status,
        limit: Number(q.limit) || 50,
        before,
      });
      return { items, nextBefore: items.length > 0 ? items[items.length - 1]!.createdAt : null };
    },
  );

  /** Sends a failed edit again at the next sync, and asks for that sync soon. */
  app.post(
    "/v1/integrations/shopify/pending-writes/:id/retry",
    { preHandler: requirePermission(requestAuth, "settings:write") },
    async (request, reply) => {
      if (!options.pendingWrites) {
        reply.status(503);
        return { error: "the Shopify edit queue is not configured" };
      }
      const { id } = request.params as { id: string };
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      if (!UUID_PATTERN.test(id) || !(await options.pendingWrites.retry(tenantId, id))) {
        reply.status(404);
        return { error: "no open edit with that id" };
      }
      options.onStoreChange?.(tenantId);
      await recordAudit(request, audit, {
        action: "shopify.pending_write_retried",
        objectType: "shopify_pending_write",
        objectId: id,
        after: { status: "pending" },
      });
      return { ok: true, sync: "soon" };
    },
  );

  /** A person found the stock change in Shopify: close it without sending it again. */
  app.post(
    "/v1/integrations/shopify/pending-writes/:id/arrived",
    { preHandler: requirePermission(requestAuth, "settings:write") },
    async (request, reply) => {
      if (!options.pendingWrites) {
        reply.status(503);
        return { error: "the Shopify edit queue is not configured" };
      }
      const { id } = request.params as { id: string };
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      if (!UUID_PATTERN.test(id) || !(await options.pendingWrites.markArrived(tenantId, id))) {
        reply.status(404);
        return { error: "no stock edit in doubt with that id" };
      }
      await recordAudit(request, audit, {
        action: "shopify.pending_write_arrived",
        objectType: "shopify_pending_write",
        objectId: id,
        after: { status: "succeeded" },
      });
      return { ok: true };
    },
  );

  /** An order and its store: what each says, and edits that have not arrived. */
  app.get(
    "/v1/orders/:id/sync",
    { preHandler: requirePermission(requestAuth, "orders:read") },
    async (request) => {
      const { id } = request.params as { id: string };
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      return { sync: UUID_PATTERN.test(id) ? await options.orderLink?.view(tenantId, id) ?? null : null };
    },
  );

  app.post(
    "/v1/orders/:id/sync/edits/:editId",
    { preHandler: requirePermission(requestAuth, "orders:write") },
    async (request) => {
      const { id, editId } = request.params as { id: string; editId: string };
      const { decision } = (request.body ?? {}) as { decision?: unknown };
      const { actor, tenantId } = actorAndTenant(requirePrincipal(request));
      if (decision !== "send" && decision !== "drop") throw new ShopifySettingsError('decision must be "send" or "drop".');
      if (actor.kind !== "user") throw Object.assign(new Error("Only a signed-in person can change the store."), { statusCode: 403, code: "person-needed" });
      if (!options.orderLink || !UUID_PATTERN.test(id) || !UUID_PATTERN.test(editId) || !(await options.orderLink.decide(tenantId, id, editId, decision))) {
        throw Object.assign(new Error("This change is not waiting any more. Look again."), { statusCode: 409, code: "nothing-to-send" });
      }
      options.onStoreChange?.(tenantId);
      await recordAudit(request, audit, { action: `shopify.order_edit_${decision === "send" ? "resent" : "dropped"}`, objectType: "order", objectId: id, after: { editId, decision } });
      return { ok: true, sync: "soon" };
    },
  );

  /** Which product an unknown item of the store's orders is. */
  app.post(
    "/v1/integrations/shopify/product-matches",
    { preHandler: requirePermission(requestAuth, "products:write") },
    async (request) => {
      const body = (request.body ?? {}) as { sku?: unknown; variantId?: unknown; orderId?: unknown; item?: unknown };
      const { actor, tenantId } = actorAndTenant(requirePrincipal(request));
      const text = (v: unknown): v is string => typeof v === "string" && v.length <= 300 && !v.includes("\u0000");
      if (!text(body.sku) || body.sku === "" || typeof body.variantId !== "string" || !UUID_PATTERN.test(body.variantId)
        || (body.orderId !== undefined && (typeof body.orderId !== "string" || !UUID_PATTERN.test(body.orderId))) || (body.item !== undefined && !text(body.item))) {
        throw new ShopifySettingsError("sku and variantId are required.");
      }
      if (!options.orderLink) throw new ShopifySettingsError("Matching is not configured.");
      const result = await options.orderLink.matchProduct(tenantId, {
        sku: body.sku, variantId: body.variantId, ...(body.orderId ? { orderId: body.orderId as string } : {}), ...(body.item !== undefined ? { item: body.item as string } : {}),
      }, actor.kind === "user" ? actor.id : null).catch((error: unknown) => {
        // Its order has to be read from the store again first: ask for that soon.
        if ((error as { code?: string }).code === "size-not-read") options.onStoreChange?.(tenantId);
        throw error;
      });
      await recordAudit(request, audit, { action: "shopify.product_matched", objectType: "variant", objectId: body.variantId, after: { storeSku: body.sku, storeItem: body.item ?? null, sku: result.sku, orders: result.orders.length } });
      return result;
    },
  );

  /** A person sends a cancellation made here to Shopify. Never a program: a store change is a person's. */
  app.post(
    "/v1/orders/:id/shopify-cancel",
    { preHandler: requirePermission(requestAuth, "orders:write") },
    async (request) => {
      const { id } = request.params as { id: string };
      const { actor, tenantId } = actorAndTenant(requirePrincipal(request));
      if (actor.kind !== "user") {
        throw Object.assign(new Error("Only a signed-in person can change the store."), { statusCode: 403, code: "person-needed" });
      }
      if (!options.pendingWrites || !UUID_PATTERN.test(id) || !(await options.pendingWrites.sendCancellation(tenantId, id, actor.id))) {
        throw Object.assign(new Error("There is no cancellation to send for this order."), { statusCode: 409, code: "nothing-to-send" });
      }
      options.onStoreChange?.(tenantId);
      await recordAudit(request, audit, { action: "shopify.cancellation_sent", objectType: "order", objectId: id, after: { queued: true } });
      return { ok: true, sync: "soon" };
    },
  );

  /** Imports the store's existing orders into the ERP (safe to rerun). */
  app.post(
    "/v1/integrations/shopify/orders/backfill",
    { preHandler: requirePermission(requestAuth, "orders:write") },
    async (request, reply) => {
      if (!orderBackfill) {
        reply.status(503);
        return { error: "order import is not configured" };
      }
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      // Refreshed addresses/items are Shopify's own data: without this the
      // person's session made the DB triggers queue them back to Shopify.
      const report = await runAsServer(() => exclusive(tenantId, () => orderBackfill.run(tenantId)));
      if (report === null) {
        reply.status(409);
        return busy;
      }
      await recordAudit(request, audit, {
        action: "shopify.orders_backfilled",
        objectType: "shopify_connection",
        objectId: tenantId,
        after: report,
      });
      return report;
    },
  );

  /** Mirrors Shopify locations and available stock into SATURN (safe to rerun). */
  app.post(
    "/v1/integrations/shopify/stock/sync",
    { preHandler: requirePermission(requestAuth, "inventory:write") },
    async (request, reply) => {
      if (!stockSync) {
        reply.status(503);
        return { error: "stock sync is not configured" };
      }
      const { actor, tenantId } = actorAndTenant(requirePrincipal(request));
      const report = await exclusive(tenantId, () =>
        stockSync.run(tenantId, actor.kind === "user" ? actor.id : null),
      );
      if (report === null) {
        reply.status(409);
        return busy;
      }
      await recordAudit(request, audit, {
        action: "shopify.stock_synced",
        objectType: "shopify_connection",
        objectId: tenantId,
        after: report,
      });
      return report;
    },
  );

  app.get(
    "/v1/integrations/shopify/product-syncs",
    { preHandler: requirePermission(requestAuth, "products:read") },
    async (request) => {
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      if (!productSync) return { runs: [] };
      return { runs: await productSync.listRuns(tenantId) };
    },
  );
}
