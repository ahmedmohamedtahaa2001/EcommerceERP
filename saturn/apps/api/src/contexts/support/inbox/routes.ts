import { principalCan, requirePermission, requirePrincipal } from "../../platform/auth/context";
import { recordAudit } from "../../platform/audit/record";
import { paginationOf, toPage } from "../../platform/platform/list-contract";
import { requestKeyOf, routeTenantId as tenantOf } from "../../platform/auth/route-helpers";
import type { AuditWriter } from "../../platform/audit/types";
import type { FastifyInstance } from "fastify";
import { InboxService } from "./service";
import type { RequestAuthenticator } from "../../platform/auth/context";

export interface InboxRouteDeps {
  requestAuth: RequestAuthenticator;
  audit: AuditWriter;
  inbox: InboxService;
}

export function registerInboxRoutes(
  app: FastifyInstance,
  deps: InboxRouteDeps,
): void {
  const { requestAuth, audit, inbox } = deps;

  app.post(
    "/v1/tickets",
    { preHandler: requirePermission(requestAuth, "orders:write") },
    async (request, reply) => {
      const tenantId = tenantOf(request);
      const body = (request.body ?? {}) as Record<string, unknown>;
      const ticket = await inbox.createTicket(tenantId, {
        customerId: (body.customerId as string) ?? null,
        orderId: (body.orderId as string) ?? null,
        shipmentId: (body.shipmentId as string) ?? null,
        type: (body.type as string) ?? "general",
        ...(typeof body.subject === "string" ? { subject: body.subject } : {}),
        body: (body.body as string) ?? undefined,
        unknownCustomer: body.unknownCustomer === true,
      });
      await recordAudit(request, audit, {
        action: "ticket.created",
        objectType: "ticket",
        objectId: ticket.id,
        after: ticket,
      });
      reply.status(201);
      return ticket;
    },
  );

  app.get(
    "/v1/tickets",
    { preHandler: requirePermission(requestAuth, "orders:read") },
    async (request) => {
      const tenantId = tenantOf(request);
      const query = request.query as {
        status?: string;
        priority?: string;
        ownerId?: string;
      };
      const { limit, cursor } = paginationOf(request);
      const rows = await inbox.listTickets(tenantId, {
        ...(query.status !== undefined ? { status: query.status } : {}),
        ...(query.priority !== undefined ? { priority: query.priority } : {}),
        ...(query.ownerId !== undefined ? { ownerId: query.ownerId } : {}),
        limit: limit + 1,
        cursor,
      });
      const page = toPage(rows, limit);
      return { tickets: page.items, nextCursor: page.nextCursor };
    },
  );

  app.post(
    "/v1/tickets/:id/assign",
    { preHandler: requirePermission(requestAuth, "orders:write") },
    async (request) => {
      const { id } = request.params as { id: string };
      const tenantId = tenantOf(request);
      const body = (request.body ?? {}) as Record<string, unknown>;
      const ticket = await inbox.assignTicket(
        tenantId,
        id,
        String(body.ownerId ?? ""),
      );
      await recordAudit(request, audit, {
        action: "ticket.assigned",
        objectType: "ticket",
        objectId: id,
        after: ticket,
      });
      return ticket;
    },
  );

  app.post(
    "/v1/tickets/:id/reply",
    { preHandler: requirePermission(requestAuth, "orders:write") },
    async (request) => {
      const { id } = request.params as { id: string };
      const tenantId = tenantOf(request);
      const body = (request.body ?? {}) as Record<string, unknown>;
      const result = await inbox.reply(tenantId, id, {
        body: String(body.body ?? ""),
        internal: body.internal !== false,
        channel: (body.channel as string) ?? "internal",
        requestId: requestKeyOf(request),
        seen: typeof body.seen === "number" && Number.isSafeInteger(body.seen) && body.seen >= 0 ? body.seen : null,
        recordOnly: body.recordOnly === true,
        mayAnswer: principalCan(requirePrincipal(request), "customers:write"),
      });
      await recordAudit(request, audit, {
        action: "ticket.replied",
        objectType: "ticket",
        objectId: id,
        after: { id: result.id, sent: result.sent, state: result.state },
      });
      return result;
    },
  );

  app.post(
    "/v1/tickets/sweep-overdue",
    { preHandler: requirePermission(requestAuth, "orders:write") },
    async (request) => {
      const tenantId = tenantOf(request);
      const result = await inbox.sweepOverdue(tenantId);
      await recordAudit(request, audit, {
        action: "ticket.swept_overdue",
        objectType: "ticket",
        objectId: "sweep",
        after: result,
      });
      return result;
    },
  );

  app.post(
    "/v1/inbox/messages",
    { preHandler: requirePermission(requestAuth, "orders:write") },
    async (request, reply) => {
      const tenantId = tenantOf(request);
      const body = (request.body ?? {}) as Record<string, unknown>;
      const result = await inbox.ingestInbound(tenantId, {
        channelId: String(body.channelId ?? ""),
        phone: String(body.phone ?? ""),
        body: String(body.body ?? ""),
        ...(body.attachmentBytes !== undefined
          ? { attachmentBytes: Number(body.attachmentBytes) }
          : {}),
      });
      await recordAudit(request, audit, {
        action: "inbox.message_received",
        objectType: "ticket",
        objectId: result.ticketId,
        after: result,
      });
      reply.status(201);
      return result;
    },
  );

  app.post(
    "/v1/macros",
    { preHandler: requirePermission(requestAuth, "orders:write") },
    async (request, reply) => {
      const tenantId = tenantOf(request);
      const body = (request.body ?? {}) as Record<string, unknown>;
      const macro = await inbox.createMacro(tenantId, {
        key: String(body.key ?? ""),
        name: String(body.name ?? ""),
        ar: String(body.ar ?? ""),
        en: String(body.en ?? ""),
        variables: (body.variables as string[]) ?? [],
      });
      await recordAudit(request, audit, {
        action: "macro.created",
        objectType: "macro",
        objectId: macro.id,
        after: macro,
      });
      reply.status(201);
      return macro;
    },
  );

  app.get(
    "/v1/macros",
    { preHandler: requirePermission(requestAuth, "orders:read") },
    async (request) => {
      const tenantId = tenantOf(request);
      return { macros: await inbox.listMacros(tenantId) };
    },
  );

  app.get(
    "/v1/macros/:key/render",
    { preHandler: requirePermission(requestAuth, "orders:read") },
    async (request) => {
      const { key } = request.params as { key: string };
      const tenantId = tenantOf(request);
      const query = request.query as { locale?: string; orderNumber?: string };
      return {
        text: await inbox.renderMacro(
          tenantId,
          key,
          query.locale === "en" ? "en" : "ar",
          {
            ...(query.orderNumber !== undefined
              ? { orderNumber: query.orderNumber }
              : {}),
          },
        ),
      };
    },
  );

  // ---- CRM, segments, automations, KPIs ------------------------------------
}
