import type { FastifyInstance } from "fastify";

import {
  actorAndTenant,
  requirePermission,
  requirePrincipal,
  type RequestAuthenticator,
} from "../../platform/auth/context";
import { recordAudit } from "../../platform/audit/record";
import type { AuditWriter } from "../../platform/audit/types";
import { DEFAULT_HANDOVER_CUTOFF, HANDOVER_CUTOFF_KEY, WarehouseService } from "./service";

/** Warehouse routes (MR-13 to MR-16). */
export function registerWarehouseRoutes(
  app: FastifyInstance,
  options: {
    warehouse: WarehouseService;
    settings: { get<T>(tenantId: string, key: string, fallback: T): Promise<T> };
    requestAuth: RequestAuthenticator;
    audit: AuditWriter;
  },
): void {
  const { warehouse, settings, requestAuth, audit } = options;
  const who = (request: Parameters<typeof requirePrincipal>[0]) =>
    actorAndTenant(requirePrincipal(request));

  app.post(
    "/v1/warehouse/batches",
    { preHandler: requirePermission(requestAuth, "inventory:write") },
    async (request, reply) => {
      const { tenantId } = who(request);
      const body = (request.body ?? {}) as Record<string, unknown>;
      const orderIds = Array.isArray(body.orderIds) ? body.orderIds.map(String) : [];
      const result = await warehouse.createBatch(tenantId, orderIds);
      await recordAudit(request, audit, {
        action: "pick_batch.created",
        objectType: "pick_batch",
        objectId: result.batchId,
        after: { orders: orderIds.length, lines: result.lines },
      });
      reply.status(201);
      return result;
    },
  );

  app.post(
    "/v1/warehouse/batches/:id/lines/:lineId/pick",
    { preHandler: requirePermission(requestAuth, "inventory:write") },
    async (request) => {
      const { id, lineId } = request.params as { id: string; lineId: string };
      const { tenantId, actor } = who(request);
      const body = (request.body ?? {}) as Record<string, unknown>;
      const result = await warehouse.pickLine(
        tenantId,
        id,
        lineId,
        Number(body.quantity ?? 0),
        actor.id,
      );
      await recordAudit(request, audit, {
        action: "pick_line.picked",
        objectType: "pick_line",
        objectId: lineId,
        after: result,
      });
      return result;
    },
  );

  app.post(
    "/v1/warehouse/orders/:id/pack",
    { preHandler: requirePermission(requestAuth, "inventory:write") },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const { tenantId, actor } = who(request);
      const body = (request.body ?? {}) as Record<string, unknown>;
      const scanned = Array.isArray(body.scannedBarcodes)
        ? body.scannedBarcodes.map(String)
        : [];
      const result = await warehouse.packOrder(tenantId, id, {
        scannedBarcodes: scanned,
        photoUrl: typeof body.photoUrl === "string" ? body.photoUrl : null,
        workerId: actor.id,
      });
      await recordAudit(request, audit, {
        action: "order.packed",
        objectType: "order",
        objectId: id,
        after: result,
      });
      reply.status(201);
      return result;
    },
  );

  app.post(
    "/v1/warehouse/orders/:id/pack-problem",
    { preHandler: requirePermission(requestAuth, "inventory:write") },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const { tenantId, actor } = who(request);
      const body = (request.body ?? {}) as Record<string, unknown>;
      const input = { reason: String(body.reason ?? ""), note: typeof body.note === "string" ? body.note : "", workerId: actor.id };
      const result = await warehouse.packProblem(tenantId, id, input);
      await recordAudit(request, audit, {
        action: "order.pack_problem", objectType: "order", objectId: result.orderId,
        after: { problemId: result.problemId, reason: input.reason, note: input.note },
      });
      reply.status(201);
      return result;
    },
  );

  // Reads only; a POST because the scanned list can be long. Nothing to audit.
  app.post(
    "/v1/warehouse/orders/:id/pack-check",
    { preHandler: requirePermission(requestAuth, "inventory:write") },
    async (request) => {
      const { id } = request.params as { id: string };
      const { scannedBarcodes } = (request.body ?? {}) as { scannedBarcodes?: unknown };
      return warehouse.packCheck(who(request).tenantId, id, Array.isArray(scannedBarcodes) ? scannedBarcodes.map(String) : []);
    },
  );

  app.post(
    "/v1/warehouse/handover",
    { preHandler: requirePermission(requestAuth, "shipments:write") },
    async (request) => {
      const { tenantId } = who(request);
      const body = (request.body ?? {}) as Record<string, unknown>;
      const orderIds = Array.isArray(body.orderIds) ? body.orderIds.map(String) : [];
      const result = await warehouse.handover(tenantId, orderIds);
      await recordAudit(request, audit, {
        action: "warehouse.handover",
        objectType: "handover",
        objectId: tenantId,
        after: { handedOver: result.handedOver, notPacked: result.notPacked.length },
      });
      return result;
    },
  );

  app.get(
    "/v1/warehouse/queue",
    { preHandler: requirePermission(requestAuth, "orders:read") },
    async (request) => {
      const { tenantId } = who(request);
      return { orders: await warehouse.queue(tenantId) };
    },
  );

  app.get(
    "/v1/warehouse/orders/:id/progress",
    { preHandler: requirePermission(requestAuth, "orders:read") },
    async (request, reply) => {
      const { tenantId } = who(request);
      const { id } = request.params as { id: string };
      const progress = await warehouse.progress(tenantId, id);
      if (!progress) {
        reply.status(404);
        return { error: "Order not found." };
      }
      return progress;
    },
  );

  app.get(
    "/v1/warehouse/metrics",
    { preHandler: requirePermission(requestAuth, "reports:read") },
    async (request, reply) => {
      const { tenantId } = who(request);
      const query = request.query as { from?: string; to?: string };
      const to = query.to ? new Date(query.to) : new Date();
      const from = query.from ? new Date(query.from) : new Date(to.getTime() - 7 * 24 * 3600 * 1000);
      if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || from >= to) {
        reply.status(422);
        return { error: "from and to must be valid dates with from before to." };
      }
      const cutoff = await settings.get<string>(tenantId, HANDOVER_CUTOFF_KEY, DEFAULT_HANDOVER_CUTOFF);
      return { cutoff, workers: await warehouse.workerMetrics(tenantId, { from, to }, cutoff) };
    },
  );
}
