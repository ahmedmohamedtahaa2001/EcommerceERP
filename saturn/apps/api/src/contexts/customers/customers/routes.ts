import type { FastifyInstance } from "fastify";

import {
  actorAndTenant,
  requirePermission,
  requirePrincipal,
  type RequestAuthenticator,
} from "../../platform/auth/context";
import { recordAudit } from "../../platform/audit/record";
import type { AuditWriter } from "../../platform/audit/types";
import { paginationOf, toPage } from "../../platform/platform/list-contract";
import { CustomerValidationError } from "./errors";
import type { CustomerPhoneService } from "./phone-service";
import type { CustomerService } from "./service";
import type { CreateCustomerRequest, UpdateCustomerRequest } from "./types";

function asObject(body: unknown): Record<string, unknown> {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new CustomerValidationError("A JSON object body is required.");
  }
  return body as Record<string, unknown>;
}

export function registerCustomerRoutes(
  app: FastifyInstance,
  options: {
    service: CustomerService;
    phones?: CustomerPhoneService;
    requestAuth: RequestAuthenticator;
    audit: AuditWriter;
  },
): void {
  const { service, phones, requestAuth, audit } = options;
  if (phones) registerPhoneRoutes(app, { phones, requestAuth, audit });

  app.get(
    "/v1/customers",
    { preHandler: requirePermission(requestAuth, "customers:read") },
    async (request) => {
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      const query = request.query as {
        q?: string;
        kind?: string;
        minOrders?: string;
        minSpent?: string;
        governorate?: string;
        lastOrderSince?: string;
        lastOrderUntil?: string;
        firstOrderSince?: string;
        firstOrderUntil?: string;
        maxOrders?: string;
        maxSpent?: string;
        minAvg?: string;
        maxAvg?: string;
        /** "cancelled" and/or "refunded", comma-separated. */
        has?: string;
      };
      const { q } = query;
      const whole = (value: string | undefined, name: string): number | undefined => {
        if (value === undefined || value === "") return undefined;
        const n = Number(value);
        if (!Number.isSafeInteger(n) || n < 0) {
          throw new CustomerValidationError(`${name} must be a whole number, 0 or more.`);
        }
        return n;
      };
      const minOrders = whole(query.minOrders, "minOrders");
      const minSpentMinor = whole(query.minSpent, "minSpent");
      const maxOrders = whole(query.maxOrders, "maxOrders");
      const maxSpentMinor = whole(query.maxSpent, "maxSpent");
      const minAvgMinor = whole(query.minAvg, "minAvg");
      const maxAvgMinor = whole(query.maxAvg, "maxAvg");
      const has = new Set((query.has ?? "").split(",").map((s) => s.trim()).filter(Boolean));
      for (const value of has) {
        if (value !== "cancelled" && value !== "refunded") {
          throw new CustomerValidationError("has must be cancelled and/or refunded.");
        }
      }
      const { limit, cursor } = paginationOf(request);
      const rows = await service.list(tenantId, {
        ...(query.kind ? { kind: query.kind as "none" | "new" | "repeat" } : {}),
        ...(minOrders !== undefined ? { minOrders } : {}),
        ...(minSpentMinor !== undefined ? { minSpentMinor } : {}),
        ...(query.governorate ? { governorate: query.governorate } : {}),
        ...(query.lastOrderSince ? { lastOrderSince: query.lastOrderSince } : {}),
        ...(query.lastOrderUntil ? { lastOrderUntil: query.lastOrderUntil } : {}),
        ...(query.firstOrderSince ? { firstOrderSince: query.firstOrderSince } : {}),
        ...(query.firstOrderUntil ? { firstOrderUntil: query.firstOrderUntil } : {}),
        ...(maxOrders !== undefined ? { maxOrders } : {}),
        ...(maxSpentMinor !== undefined ? { maxSpentMinor } : {}),
        ...(minAvgMinor !== undefined ? { minAvgMinor } : {}),
        ...(maxAvgMinor !== undefined ? { maxAvgMinor } : {}),
        ...(has.has("cancelled") ? { hasCancelled: true } : {}),
        ...(has.has("refunded") ? { hasRefunded: true } : {}),
        ...(q !== undefined ? { q } : {}),
        limit: limit + 1,
        cursor,
      });
      const page = toPage(rows, limit);
      return { customers: page.items, nextCursor: page.nextCursor };
    },
  );

  app.post(
    "/v1/customers",
    { preHandler: requirePermission(requestAuth, "customers:write") },
    async (request, reply) => {
      const body = asObject(request.body);
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      const customer = await service.create(
        tenantId,
        pick<CreateCustomerRequest>(body, ["phone", "fullName", "email"]),
      );
      await recordAudit(request, audit, {
        action: "customer.created",
        objectType: "customer",
        objectId: customer.id,
        after: customer,
      });
      reply.status(201);
      return customer;
    },
  );

  app.get(
    "/v1/customers/summary",
    { preHandler: requirePermission(requestAuth, "customers:read") },
    async (request) => {
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      return service.summary(tenantId);
    },
  );

  app.get(
    "/v1/customers/:id",
    { preHandler: requirePermission(requestAuth, "customers:read") },
    async (request) => {
      const { id } = request.params as { id: string };
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      return service.get(tenantId, id);
    },
  );

  app.patch(
    "/v1/customers/:id",
    { preHandler: requirePermission(requestAuth, "customers:write") },
    async (request) => {
      const { id } = request.params as { id: string };
      const body = asObject(request.body);
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      const before = (await service.get(tenantId, id)).customer;
      const updated = await service.update(
        tenantId,
        id,
        pick<UpdateCustomerRequest>(body, ["phone", "fullName", "email"]),
      );
      await recordAudit(request, audit, {
        action: "customer.updated",
        objectType: "customer",
        objectId: id,
        before,
        after: updated,
      });
      return updated;
    },
  );
}

/** The numbers beside the main one. The trail keeps only their last digits. */
function registerPhoneRoutes(
  app: FastifyInstance,
  { phones, requestAuth, audit }: { phones: CustomerPhoneService; requestAuth: RequestAuthenticator; audit: AuditWriter },
): void {
  const read = { preHandler: requirePermission(requestAuth, "customers:read") };
  const write = { preHandler: requirePermission(requestAuth, "customers:write") };
  const last = (phone: string) => `…${phone.slice(-4)}`;

  app.get("/v1/customers/:id/phones", read, async (request) => {
    const { id } = request.params as { id: string };
    return { phones: await phones.list(actorAndTenant(requirePrincipal(request)).tenantId, id) };
  });

  app.post("/v1/customers/:id/phones", write, async (request, reply) => {
    const { id } = request.params as { id: string };
    const { actor, tenantId } = actorAndTenant(requirePrincipal(request));
    const result = await phones.add(tenantId, id, actor.kind === "user" ? actor.id : null, asObject(request.body));
    if (result.added) await recordAudit(request, audit, { action: "customer.phone_added", objectType: "customer", objectId: id, after: { phone: last(result.phone) } });
    reply.status(result.added ? 201 : 200);
    return result;
  });

  app.delete("/v1/customers/:id/phones/:phoneId", write, async (request, reply) => {
    const { id, phoneId } = request.params as { id: string; phoneId: string };
    const { phone } = await phones.remove(actorAndTenant(requirePrincipal(request)).tenantId, id, phoneId);
    await recordAudit(request, audit, { action: "customer.phone_removed", objectType: "customer", objectId: id, before: { phone: last(phone) } });
    reply.status(204);
  });

  app.post("/v1/customers/:id/phones/:phoneId/main", write, async (request) => {
    const { id, phoneId } = request.params as { id: string; phoneId: string };
    const { actor, tenantId } = actorAndTenant(requirePrincipal(request));
    const result = await phones.makeMain(tenantId, id, phoneId, actor.kind === "user" ? actor.id : null);
    await recordAudit(request, audit, {
      action: "customer.main_phone_changed", objectType: "customer", objectId: id, before: { phone: last(result.before) }, after: { phone: last(result.after) },
    });
    return result;
  });
}

function pick<T>(body: Record<string, unknown>, keys: string[]): T {
  const out: Record<string, unknown> = {};
  for (const key of keys) {
    if (key in body) out[key] = body[key];
  }
  return out as T;
}
