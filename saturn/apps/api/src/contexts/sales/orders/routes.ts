import { windowFromQuery, type WindowQuery } from "./window";
import { type CancelReason, CANCEL_REASONS, canStartReturn, isCancelReason, nextStates, type OrderState } from "@saturn/domain";
import { askerOf } from "./cancellation-routes";
import type { CancellationService } from "./cancellation-service";
import type { OrderLifecycleService } from "./lifecycle-service";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import {
  actorAndTenant,
  requirePermission,
  principalCan,
  requirePrincipal,
  type RequestAuthenticator,
} from "../../platform/auth/context";
import { recordAudit } from "../../platform/audit/record";
import { paginationOf, toPage } from "../../platform/platform/list-contract";
import type { AuditWriter } from "../../platform/audit/types";
import { OrderValidationError } from "./errors";
import type { DuplicateDetectionService } from "./duplicate-detection-service";
import { parseAddressEdit, parseLinesEdit, type OrderEditService } from "./edit-service";
import type { OrderService } from "./service";
import type { OrderValidationService } from "./validation-service";

export function registerOrderRoutes(
  app: FastifyInstance,
  options: {
    service: OrderService;
    validation: OrderValidationService;
    duplicateDetection: DuplicateDetectionService;
    lifecycle?: OrderLifecycleService;
    cancellations?: CancellationService;
    /** Editing an order's address and items (sent to Shopify for imported orders). */
    edits?: OrderEditService;
    requestAuth: RequestAuthenticator;
    audit: AuditWriter;
  },
): void {
  const { service, validation, duplicateDetection, requestAuth, audit } =
    options;

  if (options.lifecycle) {
    const lifecycle = options.lifecycle;
    app.post(
      "/v1/orders/:id/transition",
      { preHandler: requirePermission(requestAuth, "orders:write") },
      async (request) => {
        const { id } = request.params as { id: string };
        const body = (
          typeof request.body === "object" && request.body !== null
            ? request.body
            : {}
        ) as { to?: unknown; note?: unknown; cancelReason?: unknown };
        const { actor, tenantId } = actorAndTenant(requirePrincipal(request));
        const note =
          typeof body.note === "string" && body.note.trim() !== ""
            ? body.note.trim().slice(0, 500)
            : undefined;
        if (body.cancelReason !== undefined && !isCancelReason(body.cancelReason)) {
          throw new OrderValidationError(`cancelReason must be one of: ${CANCEL_REASONS.join(", ")}.`);
        }
        const cancelReason = body.to === "cancelled" ? body.cancelReason : undefined;
        if (cancelReason === "other" && !note) throw new OrderValidationError("Write the reason in the note.");
        if (body.to === "cancelled" && (await options.cancellations?.approved(tenantId))) {
          if (!cancelReason) throw new OrderValidationError("Choose why the order is cancelled (cancelReason).");
          const cancellation = await options.cancellations!.ask(tenantId, id, askerOf(requirePrincipal(request)),
            { reason: cancelReason as CancelReason, source: actor.kind === "user" ? "console" : "program", note });
          await recordAudit(request, audit, { action: "order.cancellation_asked", objectType: "order", objectId: id, after: cancellation });
          return { to: cancellation.orderStatus, cancellation };
        }
        const result = await lifecycle.transition(
          tenantId,
          id,
          body.to,
          { type: actor.kind === "user" ? "user" : "api_key", id: actor.id },
          note,
          cancelReason ? { cancelReason } : undefined,
        );
        await recordAudit(request, audit, {
          action: "order.transitioned",
          objectType: "order",
          objectId: id,
          before: { status: result.from },
          after: {
            status: result.to,
            releasedReservations: result.releasedReservations,
            note,
            ...(cancelReason ? { cancelReason } : {}),
          },
        });
        return result;
      },
    );
  }

  app.post(
    "/v1/orders",
    { preHandler: requirePermission(requestAuth, "orders:write") },
    async (request, reply) => {
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      const idempotencyKey = request.headers["idempotency-key"];

      const { result, created, duplicate } = await service.createOrder(
        tenantId,
        typeof idempotencyKey === "string" ? idempotencyKey : undefined,
        request.body,
      );

      if (created) {
        await recordAudit(request, audit, {
          action: "order.created",
          objectType: "order",
          objectId: result.order.id,
          after: { ...result, duplicate },
        });
      }

      reply.status(created ? 201 : 200);
      return { ...result, duplicate };
    },
  );

  /**
   * Counts and money per status for a date window (and channel / search),
   * so the console can show exact totals while it loads rows a page at a time.
   */
  app.get(
    "/v1/orders/summary",
    { preHandler: requirePermission(requestAuth, "orders:read") },
    async (request) => {
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      return service.summary(tenantId, windowFromQuery(request.query as WindowQuery));
    },
  );

  app.get(
    "/v1/orders",
    { preHandler: requirePermission(requestAuth, "orders:read") },
    async (request) => {
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      const query = request.query as {
        status?: string;
        phone?: string;
        orderNumber?: string;
        externalOrderId?: string;
        limit?: string;
        offset?: string;
      } & WindowQuery;
      const { limit, cursor } = paginationOf(request);
      const rows = await service.list(tenantId, {
        ...windowFromQuery(query),
        ...(query.status !== undefined ? { status: query.status } : {}),
        ...(query.phone !== undefined ? { phone: query.phone } : {}),
        ...(query.orderNumber !== undefined
          ? { orderNumber: query.orderNumber }
          : {}),
        ...(query.externalOrderId !== undefined
          ? { externalOrderId: query.externalOrderId }
          : {}),
        limit: limit + 1,
        cursor,
      });
      const page = toPage(rows, limit);
      return { orders: page.items, nextCursor: page.nextCursor };
    },
  );

  app.get(
    "/v1/orders/:id",
    { preHandler: requirePermission(requestAuth, "orders:read") },
    async (request) => {
      const { id } = request.params as { id: string };
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      const detail = await service.getById(tenantId, id);
      return {
        ...detail,
        nextStatuses: nextStates(detail.order.status as OrderState),
        canStartReturn: canStartReturn(detail.order.status),
      };
    },
  );

  app.get(
    "/v1/orders/:id/events",
    { preHandler: requirePermission(requestAuth, "orders:read") },
    async (request) => {
      const { id } = request.params as { id: string };
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      const query = request.query as {
        customerVisible?: string;
        customer_visible?: string;
        visible?: string;
      };
      const raw =
        query.customerVisible ?? query.customer_visible ?? query.visible;
      const filter: { customerVisible?: boolean } = {};
      if (raw === "true") {
        filter.customerVisible = true;
      } else if (raw === "false") {
        filter.customerVisible = false;
      }
      const events = await service.listEvents(tenantId, id, filter);
      if (principalCan(requirePrincipal(request), "customers:read")) return { events };
      // A customer's own words can hold their address or another number, and so can what an automation filled in.
      return { events: events.map((e) => (e.note?.startsWith('Customer wrote "') ? { ...e, note: "The customer wrote a message." } : e.automated ? { ...e, note: "An automation wrote a note." } : e)) };
    },
  );

  const addNoteHandler = async (
    request: FastifyRequest,
    reply: FastifyReply,
  ) => {
    const { id } = request.params as { id: string };
    const body = (
      typeof request.body === "object" && request.body !== null
        ? request.body
        : {}
    ) as Record<string, unknown>;
    const noteValue = body.note ?? body.text ?? body.message ?? body.body;
    if (typeof noteValue !== "string" || noteValue.trim() === "") {
      throw new OrderValidationError("note is required.");
    }
    const visibleRaw =
      body.customerVisible ?? body.customer_visible ?? body.visible;
    const customerVisible = visibleRaw === true || visibleRaw === "true";
    const { actor, tenantId } = actorAndTenant(requirePrincipal(request));
    const event = await service.addNote(
      tenantId,
      id,
      noteValue,
      customerVisible,
      {
        type: actor.kind === "user" ? "user" : "api_key",
        id: actor.id,
      },
    );
    await recordAudit(request, audit, {
      action: "order.note_added",
      objectType: "order",
      objectId: id,
      after: event,
    });
    reply.status(201);
    return event;
  };

  app.post(
    "/v1/orders/:id/events",
    { preHandler: requirePermission(requestAuth, "orders:write") },
    addNoteHandler,
  );

  app.post(
    "/v1/orders/:id/validate",
    { preHandler: requirePermission(requestAuth, "orders:write") },
    async (request) => {
      const { id } = request.params as { id: string };
      const body = (
        typeof request.body === "object" && request.body !== null
          ? request.body
          : {}
      ) as { locationId?: unknown };
      if (typeof body.locationId !== "string" || body.locationId === "") {
        throw new OrderValidationError("locationId is required.");
      }

      const { actor, tenantId } = actorAndTenant(requirePrincipal(request));
      const result = await validation.validate(tenantId, id, body.locationId, {
        type: actor.kind === "user" ? "user" : "api_key",
        id: actor.id,
      });

      await recordAudit(request, audit, {
        action: "order.validated",
        objectType: "order",
        objectId: id,
        after: result,
      });

      return result;
    },
  );

  if (options.edits) {
    const edits = options.edits;
    app.put(
      "/v1/orders/:id/address",
      { preHandler: requirePermission(requestAuth, "orders:write") },
      async (request) => {
        const { id } = request.params as { id: string };
        const edit = parseAddressEdit(request.body);
        const { tenantId } = actorAndTenant(requirePrincipal(request));
        const result = await edits.editAddress(tenantId, id, edit);
        await recordAudit(request, audit, {
          action: "order.address_changed",
          objectType: "order",
          objectId: id,
          before: result.before,
          after: result.after,
        });
        return service.getById(tenantId, id);
      },
    );
    app.put(
      "/v1/orders/:id/lines",
      { preHandler: requirePermission(requestAuth, "orders:write") },
      async (request) => {
        const { id } = request.params as { id: string };
        const edit = parseLinesEdit(request.body);
        const { tenantId } = actorAndTenant(requirePrincipal(request));
        const result = await edits.editLines(tenantId, id, edit);
        await recordAudit(request, audit, {
          action: "order.items_changed",
          objectType: "order",
          objectId: id,
          before: result.before,
          after: result.after,
        });
        return service.getById(tenantId, id);
      },
    );
  }

  app.post(
    "/v1/order-exceptions/:id/duplicate-review",
    { preHandler: requirePermission(requestAuth, "orders:write") },
    async (request) => {
      const { id } = request.params as { id: string };
      const body = (
        typeof request.body === "object" && request.body !== null
          ? request.body
          : {}
      ) as { action?: unknown };
      if (body.action !== "accept" && body.action !== "merge") {
        throw new OrderValidationError('action must be "accept" or "merge".');
      }

      const { actor, tenantId } = actorAndTenant(requirePrincipal(request));
      const result = await duplicateDetection.review(tenantId, id, body.action, {
        type: actor.kind === "user" ? "user" : "api_key",
        id: actor.id,
      }, askerOf(requirePrincipal(request)));

      await recordAudit(request, audit, {
        action: "order.duplicate_reviewed",
        objectType: "exception",
        objectId: id,
        after: result,
      });

      return result;
    },
  );
}







