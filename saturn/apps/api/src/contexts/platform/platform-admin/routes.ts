import type { FastifyInstance, FastifyRequest } from "fastify";

import { recordAudit, type AuditContext } from "../audit/record";
import type { AuditWriter } from "../audit/types";
import {
  requirePlatformAdmin,
  type RequestAuthenticator,
} from "../auth/context";
import { UnauthorizedError } from "../auth/errors";
import { runAsServer } from "../../../infrastructure/supabase/request-context";
import { UserValidationError } from "../users/errors";
import type { LinkOptions, PlatformAdminService, StoreDetail } from "./service";

function asObject(body: unknown): Record<string, unknown> {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new UserValidationError("A JSON object body is required.");
  }
  return body as Record<string, unknown>;
}

/** Path parameters of `/v1/platform/stores/:id[/members/:memberId]`. */
function params(request: { params: unknown }): {
  id: string;
  memberId: string;
} {
  const raw = (request.params ?? {}) as Record<string, string | undefined>;
  return { id: raw.id ?? "", memberId: raw.memberId ?? "" };
}

function maybeObject(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** The store link as it may appear in an audit entry: never a secret. */
/** Saving the link made the business currency the store's: written to that business's log. */
async function auditCurrencyChange(
  request: Parameters<typeof recordAudit>[0],
  audit: Parameters<typeof recordAudit>[1],
  store: StoreDetail,
  context: AuditContext,
): Promise<void> {
  const change = store.currencyChange;
  if (!change) return;
  await runAsServer(() =>
    recordAudit(
      request,
      audit,
      {
        action: "company.currency_followed_store",
        objectType: "tenant",
        objectId: store.id,
        before: { defaultCurrency: change.from },
        after: { defaultCurrency: change.to, otherCurrencyRecords: change.otherCurrencyRecords },
      },
      context,
    ),
  );
}

function linkSummary(store: StoreDetail) {
  const c = store.connection;
  return c
    ? {
        shopDomain: c.shopDomain,
        active: c.active,
        authType: c.authType,
        clientId: c.clientId,
      }
    : null;
}

/**
 * Platform administration (super admin only): businesses, their accounts and
 * the Shopify store each one is linked to. No API key reaches these routes.
 *
 * The administrator belongs to no business, so each change is written to the
 * audit log of the business it touched, under the administrator's own id:
 * the business's owner can see what was done to their store and accounts.
 */
/**
 * Where Shopify can reach this API: PUBLIC_BASE_URL when set, otherwise the
 * address the administrator is using (behind the trusted proxy).
 */
function linkOptions(request: FastifyRequest): LinkOptions {
  const configured = process.env.PUBLIC_BASE_URL?.trim();
  return { publicBaseUrl: configured || `${request.protocol}://${request.host}` };
}

export function registerPlatformAdminRoutes(
  app: FastifyInstance,
  options: {
    service: PlatformAdminService;
    requestAuth: RequestAuthenticator;
    audit: AuditWriter;
  },
): void {
  const { service, requestAuth, audit } = options;
  const guard = { preHandler: requirePlatformAdmin(requestAuth) };
  const adminId = (request: FastifyRequest): string => {
    if (!request.currentUser) throw new UnauthorizedError();
    return request.currentUser.id;
  };
  const inStore = (request: FastifyRequest, storeId: string): AuditContext => ({
    tenantId: storeId,
    actorType: "user",
    actorId: adminId(request),
  });

  app.get("/v1/platform/stores", guard, async () => ({
    stores: await service.listStores(),
  }));

  app.post("/v1/platform/stores", guard, async (request, reply) => {
    const body = asObject(request.body);
    const owner = maybeObject(body.owner);
    const shopify = maybeObject(body.shopify);
    const store = await service.createStore(
      {
        businessName: body.businessName,
        ...(owner ? { owner } : {}),
        ...(shopify ? { shopify } : {}),
      },
      linkOptions(request),
    );
    // In the service context: the administrator is a member of no business,
    // so RLS would refuse the entry in that business's log.
    await runAsServer(() =>
      recordAudit(
        request,
        audit,
        {
          action: "platform.store_created",
          objectType: "organization",
          objectId: store.id,
          after: {
            name: store.name,
            owner: store.members[0]?.email ?? null,
            link: linkSummary(store),
          },
        },
        inStore(request, store.id),
      ),
    );
    await auditCurrencyChange(request, audit, store, inStore(request, store.id));
    reply.status(201);
    return { store };
  });

  app.get("/v1/platform/stores/:id", guard, async (request) => ({
    store: await service.getStore(params(request).id),
  }));

  app.patch("/v1/platform/stores/:id", guard, async (request) => {
    const body = asObject(request.body);
    const { id } = params(request);
    const { before, after } = await service.renameStore(id, body.name);
    // In the service context: the administrator is a member of no business,
    // so RLS would refuse the entry in that business's log.
    await runAsServer(() =>
      recordAudit(
        request,
        audit,
        {
          action: "platform.store_renamed",
          objectType: "organization",
          objectId: id,
          before: { name: before.name },
          after: { name: after.name },
        },
        inStore(request, id),
      ),
    );
    return { store: after };
  });

  // Not in the business's audit log: that log is deleted with the business.
  // The service records the deletion in the platform audit log instead.
  app.delete("/v1/platform/stores/:id", guard, async (request, reply) => {
    const body = maybeObject(request.body) ?? {};
    const { id } = params(request);
    await service.deleteStore(adminId(request), id, body.confirmName, linkOptions(request));
    reply.status(204);
    return null;
  });

  app.put("/v1/platform/stores/:id/shopify", guard, async (request) => {
    const body = asObject(request.body);
    const { id } = params(request);
    const { before, after } = await service.updateStoreLink(id, body, linkOptions(request));
    // In the service context: the administrator is a member of no business,
    // so RLS would refuse the entry in that business's log.
    await runAsServer(() =>
      recordAudit(
        request,
        audit,
        {
          action: "platform.store_link_updated",
          objectType: "shopify_connection",
          objectId: id,
          before: linkSummary(before),
          after: linkSummary(after),
        },
        inStore(request, id),
      ),
    );
    await auditCurrencyChange(request, audit, after, inStore(request, id));
    return { store: after };
  });

  app.get("/v1/platform/stores/:id/shopify/instant-updates", guard, async (request) => ({
    instantUpdates: await service.instantUpdates(params(request).id, linkOptions(request)),
  }));

  app.put("/v1/platform/stores/:id/shopify/instant-updates", guard, async (request) => {
    const body = asObject(request.body);
    const { id } = params(request);
    const { before, after } = await service.setInstantUpdates(id, body.enabled, linkOptions(request));
    // In the service context: the administrator is a member of no business,
    // so RLS would refuse the entry in that business's log.
    await runAsServer(() =>
      recordAudit(
        request,
        audit,
        {
          action: after.enabled ? "platform.instant_updates_on" : "platform.instant_updates_off",
          objectType: "shopify_connection",
          objectId: id,
          before,
          after,
        },
        inStore(request, id),
      ),
    );
    return { instantUpdates: after };
  });

  app.post("/v1/platform/stores/:id/shopify/webhooks/check", guard, async (request) => {
    const { id } = params(request);
    const repair = asObject(request.body).repair === true;
    const look = await service.checkWebhooks(id, repair, inStore(request, id).actorId, linkOptions(request));
    await runAsServer(() => recordAudit(request, audit, {
      action: repair ? "platform.webhooks_repaired" : "platform.webhooks_checked", objectType: "shopify_connection", objectId: id, after: look,
    }, inStore(request, id)));
    return { webhooks: look };
  });

  app.delete("/v1/platform/stores/:id/shopify", guard, async (request) => {
    const { id } = params(request);
    const { before, after } = await service.disconnectStore(id, linkOptions(request));
    // In the service context: the administrator is a member of no business,
    // so RLS would refuse the entry in that business's log.
    await runAsServer(() =>
      recordAudit(
        request,
        audit,
        {
          action: "platform.store_link_removed",
          objectType: "shopify_connection",
          objectId: id,
          before: linkSummary(before),
          after: null,
        },
        inStore(request, id),
      ),
    );
    return { store: after };
  });

  app.post("/v1/platform/stores/:id/members", guard, async (request, reply) => {
    const body = asObject(request.body);
    const { id } = params(request);
    const member = await service.addMember(id, body);
    // In the service context: the administrator is a member of no business,
    // so RLS would refuse the entry in that business's log.
    await runAsServer(() =>
      recordAudit(
        request,
        audit,
        {
          action: "platform.member_added",
          objectType: "membership",
          objectId: member.id,
          after: { email: member.email, role: member.role },
        },
        inStore(request, id),
      ),
    );
    reply.status(201);
    return { member };
  });

  app.patch(
    "/v1/platform/stores/:id/members/:memberId",
    guard,
    async (request) => {
      const body = asObject(request.body);
      const { id, memberId } = params(request);
      const { before, after } = await service.updateMember(
        adminId(request),
        id,
        memberId,
        {
          ...(body.role !== undefined ? { role: body.role } : {}),
          ...(body.active !== undefined ? { active: body.active } : {}),
          ...(body.fullName !== undefined ? { fullName: body.fullName } : {}),
          ...(body.email !== undefined ? { email: body.email } : {}),
        },
      );
      // In the service context: the administrator is a member of no business,
      // so RLS would refuse the entry in that business's log.
      await runAsServer(() =>
        recordAudit(
          request,
          audit,
          {
            action: "platform.member_updated",
            objectType: "membership",
            objectId: memberId,
            before: {
              role: before.role,
              active: before.active,
              fullName: before.fullName,
              email: before.email,
            },
            after: {
              role: after.role,
              active: after.active,
              fullName: after.fullName,
              email: after.email,
            },
          },
          inStore(request, id),
        ),
      );
      return { member: after };
    },
  );

  app.delete(
    "/v1/platform/stores/:id/members/:memberId",
    guard,
    async (request, reply) => {
      const { id, memberId } = params(request);
      const removed = await service.removeMember(adminId(request), id, memberId);
      // In the service context: the administrator is a member of no business,
      // so RLS would refuse the entry in that business's log.
      await runAsServer(() =>
        recordAudit(
          request,
          audit,
          {
            action: "platform.member_removed",
            objectType: "membership",
            objectId: memberId,
            before: { email: removed.email, fullName: removed.fullName, role: removed.role },
            after: null,
          },
          inStore(request, id),
        ),
      );
      reply.status(204);
      return null;
    },
  );

  app.put(
    "/v1/platform/stores/:id/members/:memberId/password",
    guard,
    async (request, reply) => {
      const body = asObject(request.body);
      const { id, memberId } = params(request);
      const { email } = await service.setMemberPassword(
        id,
        memberId,
        body.password,
      );
      // In the service context: the administrator is a member of no business,
      // so RLS would refuse the entry in that business's log.
      await runAsServer(() =>
        recordAudit(
          request,
          audit,
          {
            action: "platform.member_password_set",
            objectType: "membership",
            objectId: memberId,
            after: { email },
          },
          inStore(request, id),
        ),
      );
      reply.status(204);
      return null;
    },
  );
}
