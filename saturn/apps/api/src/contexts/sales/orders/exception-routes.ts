import type { FastifyInstance } from "fastify";

import {
  actorAndTenant,
  principalCan,
  requirePermission,
  requirePrincipal,
  type RequestAuthenticator,
} from "../../platform/auth/context";
import { recordAudit } from "../../platform/audit/record";
import { paginationOf, toPage } from "../../platform/platform/list-contract";
import type { AuditWriter } from "../../platform/audit/types";
import { OrderValidationError } from "./errors";
import { ForbiddenError } from "../../platform/auth/errors";
import { isShipmentReview, isWaitingFor } from "./exception-service";
import type { ExceptionService } from "./exception-service";

function asObject(body: unknown): Record<string, unknown> {
  if (typeof body !== "object" || body === null) {
    throw new OrderValidationError("A JSON body is required.");
  }
  return body as Record<string, unknown>;
}

/** What a customer answered to an automation, or a flow wrote about them (name, address), is for those who may read customers. */
const withoutWords = (mayRead: boolean) => <T extends { reasonCode: string; metadata?: Record<string, unknown> | null }>(e: T): T => {
  if (!e.metadata) return e;
  // The provider's id of a message can hold the phone number: it is for matching inside SATURN only.
  const { messageId: _id, ...kept } = e.metadata;
  if (mayRead || !["FLOW_ADDRESS_ANSWER", "FLOW_CUSTOMER_ANSWER", "FLOW_ISSUE"].includes(e.reasonCode)) return { ...e, metadata: kept };
  const { note: _, ...metadata } = kept;
  return { ...e, metadata };
};

export function registerExceptionRoutes(
  app: FastifyInstance,
  options: {
    service: ExceptionService;
    requestAuth: RequestAuthenticator;
    audit: AuditWriter;
  },
): void {
  const { service, requestAuth, audit } = options;

  app.get(
    "/v1/exceptions",
    { preHandler: requirePermission(requestAuth, "orders:read") },
    async (request) => {
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      const query = request.query as { status?: string; orderId?: string; waitingFor?: string };
      const waiting = query.waitingFor;
      if (waiting !== undefined && waiting !== "none" && !isWaitingFor(waiting)) {
        throw new OrderValidationError("Unknown waitingFor filter.");
      }
      const { limit, cursor } = paginationOf(request);
      const rows = await service.list(tenantId, {
        ...(query.status !== undefined ? { status: query.status } : {}),
        ...(query.orderId !== undefined ? { orderId: query.orderId } : {}),
        ...(waiting !== undefined ? { waitingFor: waiting } : {}),
        limit: limit + 1,
        cursor,
      });
      const page = toPage(rows, limit);
      return { exceptions: page.items.map(withoutWords(principalCan(requirePrincipal(request), "customers:read"))), nextCursor: page.nextCursor };
    },
  );

  app.get(
    "/v1/exceptions/count",
    { preHandler: requirePermission(requestAuth, "orders:read") },
    async (request) => {
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      return service.countOpen(tenantId);
    },
  );

  app.get(
    "/v1/exceptions/:id",
    { preHandler: requirePermission(requestAuth, "orders:read") },
    async (request) => {
      const { id } = request.params as { id: string };
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      return withoutWords(principalCan(requirePrincipal(request), "customers:read"))(await service.getById(tenantId, id));
    },
  );

  app.post(
    "/v1/exceptions/:id/assign",
    { preHandler: requirePermission(requestAuth, "orders:write") },
    async (request) => {
      const { id } = request.params as { id: string };
      const body = asObject(request.body);
      if (typeof body.ownerId !== "string") {
        throw new OrderValidationError("ownerId is required.");
      }
      const { tenantId } = actorAndTenant(requirePrincipal(request));

      const before = await service.getById(tenantId, id);
      const updated = await service.assign(tenantId, id, body.ownerId);

      await recordAudit(request, audit, {
        action: "exception.assigned",
        objectType: "exception",
        objectId: id,
        before,
        after: updated,
      });

      return withoutWords(principalCan(requirePrincipal(request), "customers:read"))(updated);
    },
  );

  app.post(
    "/v1/exceptions/:id/waiting",
    { preHandler: requirePermission(requestAuth, "orders:write") },
    async (request) => {
      const { id } = request.params as { id: string };
      const { waitingFor } = asObject(request.body);
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      const before = await service.getById(tenantId, id);
      const updated = await service.setWaiting(tenantId, id, waitingFor);
      await recordAudit(request, audit, {
        action: "exception.waiting_changed", objectType: "exception", objectId: id,
        before: { waitingFor: before.waitingFor ?? null }, after: { waitingFor: updated.waitingFor ?? null },
      });
      return withoutWords(principalCan(requirePrincipal(request), "customers:read"))(updated);
    },
  );

  app.post(
    "/v1/exceptions/:id/resolve",
    { preHandler: requirePermission(requestAuth, "orders:write") },
    async (request) => {
      const { id } = request.params as { id: string };
      const body = asObject(request.body);
      if (typeof body.resolution !== "string") {
        throw new OrderValidationError("resolution is required.");
      }
      const principal = requirePrincipal(request);
      const { tenantId } = actorAndTenant(principal);

      const before = await service.getById(tenantId, id);
      if (isShipmentReview(before.reasonCode) && !principalCan(principal, "shipments:write")) {
        throw new ForbiddenError("shipments:write");
      }
      const updated = await service.resolve(tenantId, id, body.resolution, {
        outcome: body.outcome,
        by: principal.kind === "user" ? principal.user.id : null,
      });

      await recordAudit(request, audit, {
        action: "exception.resolved",
        objectType: "exception",
        objectId: id,
        before,
        after: updated,
      });

      return withoutWords(principalCan(requirePrincipal(request), "customers:read"))(updated);
    },
  );
}
