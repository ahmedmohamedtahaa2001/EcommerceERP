import type { FastifyInstance } from "fastify";

import { recordAudit } from "../../platform/audit/record";
import type { AuditWriter } from "../../platform/audit/types";
import { principalCan, requirePermission, requirePrincipal, type RequestAuthenticator } from "../../platform/auth/context";
import { routeActor } from "../../platform/auth/route-helpers";
import type { OrderTagService } from "./tag-service";

/**
 * Order tags and saved views. Idempotency: adding a tag twice changes nothing;
 * a second tag or view with the same name is a 409.
 */
export function registerOrderTagRoutes(
  app: FastifyInstance,
  options: { tags: OrderTagService; requestAuth: RequestAuthenticator; audit: AuditWriter },
): void {
  const { tags, requestAuth, audit } = options;
  const read = { preHandler: requirePermission(requestAuth, "orders:read") };
  const write = { preHandler: requirePermission(requestAuth, "orders:write") };
  // Whoever leads the team keeps the list of tags and shares views.
  const manage = { preHandler: requirePermission(requestAuth, "users:write") };
  const who = (request: Parameters<typeof routeActor>[0]) => {
    const { tenantId, actor } = routeActor(request);
    return { tenantId, userId: actor.type === "user" ? actor.id : null };
  };
  const bodyOf = (request: { body: unknown }) => (request.body ?? {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const list = (v: unknown) => (Array.isArray(v) ? v.map(str) : []);
  const leads = (request: Parameters<typeof requirePrincipal>[0]) => principalCan(requirePrincipal(request), "users:write");
  const idOf = (request: { params: unknown }) => (request.params as { id: string }).id;

  app.get("/v1/order-tags", read, async (request) => ({ tags: await tags.list(who(request).tenantId) }));

  app.get("/v1/orders/:id/tags", read, async (request) => ({ tags: await tags.forOrder(who(request).tenantId, idOf(request)) }));

  app.post("/v1/order-tags", manage, async (request, reply) => {
    const { tenantId, userId } = who(request);
    const body = bodyOf(request);
    const tag = await tags.create(tenantId, str(body.name), str(body.tone) || "neutral", userId);
    await recordAudit(request, audit, { action: "order_tag.created", objectType: "order_tag", objectId: tag.id, after: tag });
    reply.status(201);
    return tag;
  });

  app.patch("/v1/order-tags/:id", manage, async (request) => {
    const { tenantId } = who(request);
    const body = bodyOf(request);
    const { before, tag } = await tags.change(tenantId, idOf(request), {
      ...(typeof body.name === "string" ? { name: body.name } : {}),
      ...(typeof body.tone === "string" ? { tone: body.tone } : {}),
      ...(typeof body.archived === "boolean" ? { archived: body.archived } : {}),
    });
    await recordAudit(request, audit, { action: "order_tag.changed", objectType: "order_tag", objectId: tag.id, before, after: tag });
    return tag;
  });

  app.post("/v1/orders/tags", write, async (request) => {
    const { tenantId, userId } = who(request);
    const body = bodyOf(request);
    const change = await tags.apply(tenantId, { orderIds: list(body.orderIds), add: list(body.add), remove: list(body.remove) }, userId);
    const orders = new Set([...change.added, ...change.removed].map((x) => x.orderId));
    if (orders.size > 0) {
      const only = orders.size === 1 ? [...orders][0]! : null;
      await recordAudit(request, audit, {
        action: "order.tagged", objectType: only ? "order" : "orders", objectId: only ?? "bulk", after: { added: change.added, removed: change.removed },
      });
    }
    return { changed: orders.size, missing: change.missing };
  });

  app.get("/v1/order-views", read, async (request) => {
    const { tenantId, userId } = who(request);
    return { views: await tags.views(tenantId, userId) };
  });

  app.post("/v1/order-views", read, async (request, reply) => {
    const { tenantId, userId } = who(request);
    const body = bodyOf(request);
    const view = await tags.saveView(tenantId, { name: str(body.name), query: str(body.query), shared: body.shared === true }, userId, leads(request));
    await recordAudit(request, audit, { action: "order_view.saved", objectType: "order_view", objectId: view.id, after: { name: view.name, query: view.query, shared: view.shared } });
    reply.status(201);
    return view;
  });

  app.delete("/v1/order-views/:id", read, async (request) => {
    const { tenantId, userId } = who(request);
    const view = await tags.deleteView(tenantId, idOf(request), userId, leads(request));
    await recordAudit(request, audit, { action: "order_view.deleted", objectType: "order_view", objectId: idOf(request), before: view });
    return { deleted: true };
  });
}
