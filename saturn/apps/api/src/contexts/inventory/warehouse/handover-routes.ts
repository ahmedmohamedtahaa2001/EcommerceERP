import type { FastifyInstance } from "fastify";

import { requirePermission, type RequestAuthenticator } from "../../platform/auth/context";
import { routeActor } from "../../platform/auth/route-helpers";
import { recordAudit } from "../../platform/audit/record";
import type { AuditWriter } from "../../platform/audit/types";
import type { HandoverService } from "./handover-service";

/** Courier handover sheets: scan, close with proof, void. */
export function registerHandoverRoutes(
  app: FastifyInstance,
  options: { handovers: HandoverService; requestAuth: RequestAuthenticator; audit: AuditWriter },
): void {
  const { handovers, requestAuth, audit } = options;
  const read = { preHandler: requirePermission(requestAuth, "orders:read") };
  const write = { preHandler: requirePermission(requestAuth, "shipments:write") };
  const who = (request: Parameters<typeof routeActor>[0]) => {
    const { tenantId, actor } = routeActor(request);
    return { tenantId, userId: actor.type === "user" ? actor.id : null };
  };
  const bodyOf = (request: { body: unknown }) => (request.body ?? {}) as Record<string, unknown>;

  app.get("/v1/warehouse/handovers", read, async (request) => ({ handovers: await handovers.list(who(request).tenantId) }));

  app.get("/v1/warehouse/handovers/:id", read, async (request) =>
    handovers.get(who(request).tenantId, (request.params as { id: string }).id));

  app.post("/v1/warehouse/handovers", write, async (request, reply) => {
    const { tenantId, userId } = who(request);
    const sheet = await handovers.open(tenantId, userId);
    await recordAudit(request, audit, { action: "handover.opened", objectType: "handover", objectId: sheet.id });
    reply.status(201);
    return sheet;
  });

  app.post("/v1/warehouse/handovers/:id/scans", write, async (request) => {
    const { tenantId, userId } = who(request);
    const { id } = request.params as { id: string };
    const scan = await handovers.scan(tenantId, id, String(bodyOf(request).code ?? ""), userId);
    // Refused scans are kept with the sheet itself.
    if (scan.result === "added") {
      await recordAudit(request, audit, { action: "handover.parcel_added", objectType: "handover", objectId: id, after: { orderId: scan.orderId } });
    }
    return scan;
  });

  app.post("/v1/warehouse/handovers/:id/parcels/:orderId/remove", write, async (request) => {
    const { tenantId, userId } = who(request);
    const { id, orderId } = request.params as { id: string; orderId: string };
    const sheet = await handovers.remove(tenantId, id, orderId, userId);
    await recordAudit(request, audit, { action: "handover.parcel_removed", objectType: "handover", objectId: id, after: { orderId } });
    return sheet;
  });

  app.post("/v1/warehouse/handovers/:id/close", write, async (request) => {
    const { tenantId, userId } = who(request);
    const { id } = request.params as { id: string };
    const body = bodyOf(request);
    const { handover, replayed } = await handovers.close(tenantId, id, {
      parcels: Number(body.parcels),
      receiverName: String(body.receiverName ?? ""),
      proofPhoto: typeof body.proofPhoto === "string" && body.proofPhoto !== "" ? body.proofPhoto : null,
    }, userId);
    if (!replayed) {
      await recordAudit(request, audit, {
        action: "handover.closed", objectType: "handover", objectId: id,
        after: { carrier: handover.carrier, parcels: handover.parcels, receiverName: handover.receiverName, photo: handover.proofPhoto !== null },
      });
    }
    return handover;
  });

  app.post("/v1/warehouse/handovers/:id/void", write, async (request) => {
    const { tenantId, userId } = who(request);
    const { id } = request.params as { id: string };
    const { handover, replayed } = await handovers.void(tenantId, id, String(bodyOf(request).reason ?? ""), userId);
    if (!replayed) {
      await recordAudit(request, audit, { action: "handover.voided", objectType: "handover", objectId: id, after: { reason: handover.voidReason } });
    }
    return handover;
  });
}
