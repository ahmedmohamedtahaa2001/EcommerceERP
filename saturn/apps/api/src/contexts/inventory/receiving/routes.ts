import { requirePermission } from "../../platform/auth/context";
import { recordAudit } from "../../platform/audit/record";
import { routeActor as actor } from "../../platform/auth/route-helpers";
import type { AuditWriter } from "../../platform/audit/types";
import type { FastifyInstance } from "fastify";
import { ReceivingService } from "./service";
import type { RequestAuthenticator } from "../../platform/auth/context";

export interface ReceivingRouteDeps {
  requestAuth: RequestAuthenticator;
  audit: AuditWriter;
  receiving: ReceivingService;
}

export function registerReceivingRoutes(
  app: FastifyInstance,
  deps: ReceivingRouteDeps,
): void {
  const { requestAuth, audit, receiving } = deps;

  // ---- Receiving -----------------------------------------------------------
  app.post(
    "/v1/receipts",
    { preHandler: requirePermission(requestAuth, "inventory:write") },
    async (request, reply) => {
      const { tenantId, actor: who } = actor(request);
      const body = (request.body ?? {}) as Record<string, unknown>;
      const result = await receiving.createReceipt(
        tenantId,
        {
          locationId: String(body.locationId),
          poId: typeof body.poId === "string" ? body.poId : null,
          lines: (body.lines ?? []) as {
            variantId: string;
            sku: string;
            expectedQty?: number;
            receivedQty: number;
            damagedQty?: number;
            substitutionSku?: string;
          }[],
        },
        who,
      );
      await recordAudit(request, audit, {
        action: "receipt.created",
        objectType: "receipt",
        objectId: result.receipt.id,
        after: result,
      });
      reply.status(201);
      return result;
    },
  );

  app.get(
    "/v1/receipts",
    { preHandler: requirePermission(requestAuth, "inventory:read") },
    async (request) => {
      const { tenantId } = actor(request);
      return { receipts: await receiving.listReceipts(tenantId) };
    },
  );

  app.get(
    "/v1/receipts/pending-lines",
    { preHandler: requirePermission(requestAuth, "inventory:read") },
    async (request) => {
      const { tenantId } = actor(request);
      return { lines: await receiving.pendingLines(tenantId) };
    },
  );

  app.post(
    "/v1/receipts/:id/lines/:lineId/release",
    { preHandler: requirePermission(requestAuth, "inventory:write") },
    async (request) => {
      const { id, lineId } = request.params as { id: string; lineId: string };
      const { tenantId, actor: who } = actor(request);
      const body = (request.body ?? {}) as Record<string, unknown>;
      const line = await receiving.releaseToBin(
        tenantId,
        {
          receiptId: id,
          lineId,
          scannedSku: String(body.scannedSku ?? ""),
          binCode: String(body.binCode ?? ""),
          quantity: Number(body.quantity ?? 0),
        },
        who,
      );
      await recordAudit(request, audit, {
        action: "receipt.released",
        objectType: "receipt_line",
        objectId: lineId,
        after: line,
      });
      return line;
    },
  );

  app.get(
    "/v1/putaway/suggestion",
    { preHandler: requirePermission(requestAuth, "inventory:read") },
    async (request) => {
      const { tenantId } = actor(request);
      const query = request.query as {
        variantId?: string;
        locationId?: string;
        zone?: string;
      };
      return receiving.suggestPutaway(tenantId, {
        variantId: String(query.variantId ?? ""),
        locationId: String(query.locationId ?? ""),
        ...(query.zone !== undefined ? { zone: query.zone } : {}),
      });
    },
  );
}
