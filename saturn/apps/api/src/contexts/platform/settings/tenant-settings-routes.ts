import type { FastifyInstance } from "fastify";

import {
  actorAndTenant,
  requirePermission,
  requirePrincipal,
  type RequestAuthenticator,
} from "../auth/context";
import { recordAudit } from "../audit/record";
import type { AuditWriter } from "../audit/types";
import { TenantSettingsService } from "./service";

/**
 * Operational settings that were previously code-only (roadmap: thresholds
 * live in tenant settings). Each key has a validator; unknown keys are refused.
 */
export const EDITABLE_SETTINGS: Record<string, (value: unknown) => string | null> = {
  // Used by profit per order when no courier statement covers the order yet.
  "finance.estimates": (v) => {
    const o = v as { shippingMinor?: unknown; codFeePercent?: unknown };
    if (typeof o !== "object" || o === null) return "must be an object";
    if (typeof o.shippingMinor !== "number" || !Number.isInteger(o.shippingMinor) || o.shippingMinor < 0) {
      return "shippingMinor must be a whole number of piastres, 0 or more";
    }
    if (typeof o.codFeePercent !== "number" || o.codFeePercent < 0 || o.codFeePercent > 20) {
      return "codFeePercent must be from 0 to 20";
    }
    return null;
  },
  "returns.policy": (v) => {
    const o = v as { windowDays?: unknown; finalSaleSkus?: unknown };
    if (typeof o !== "object" || o === null) return "must be an object";
    if (typeof o.windowDays !== "number" || !Number.isInteger(o.windowDays) || o.windowDays < 0 || o.windowDays > 365) {
      return "windowDays must be a whole number from 0 to 365";
    }
    if (!Array.isArray(o.finalSaleSkus) || !o.finalSaleSkus.every((s) => typeof s === "string")) {
      return "finalSaleSkus must be a list of SKUs";
    }
    return null;
  },
  "leads.routing": (v) => {
    const o = v as { agentRole?: unknown; offShiftUserIds?: unknown };
    if (typeof o !== "object" || o === null) return "must be an object";
    if (typeof o.agentRole !== "string" || o.agentRole === "") return "agentRole is required";
    if (!Array.isArray(o.offShiftUserIds) || !o.offShiftUserIds.every((s) => typeof s === "string")) {
      return "offShiftUserIds must be a list of user IDs";
    }
    return null;
  },
  "warehouse.handoverCutoff": (v) =>
    typeof v === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? null : "must be HH:MM",
  "delivery.escalateAfterAttempts": (v) =>
    typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 10
      ? null
      : "must be a whole number from 1 to 10",
};

export function registerTenantSettingsRoutes(
  app: FastifyInstance,
  options: { settings: TenantSettingsService; requestAuth: RequestAuthenticator; audit: AuditWriter },
): void {
  const { settings, requestAuth, audit } = options;

  app.get(
    "/v1/settings/operations/:key",
    { preHandler: requirePermission(requestAuth, "settings:read") },
    async (request, reply) => {
      const { key } = request.params as { key: string };
      if (!(key in EDITABLE_SETTINGS)) {
        reply.status(404);
        return { error: "Unknown setting." };
      }
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      return { key, value: await settings.get(tenantId, key, null) };
    },
  );

  app.put(
    "/v1/settings/operations/:key",
    { preHandler: requirePermission(requestAuth, "settings:write") },
    async (request, reply) => {
      const { key } = request.params as { key: string };
      const validate = EDITABLE_SETTINGS[key];
      if (!validate) {
        reply.status(404);
        return { error: "Unknown setting." };
      }
      const body = (request.body ?? {}) as { value?: unknown };
      const problem = validate(body.value);
      if (problem !== null) {
        reply.status(422);
        return { error: `${key} ${problem}.` };
      }
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      const before = await settings.get(tenantId, key, null);
      const value = await settings.set(tenantId, key, body.value);
      await recordAudit(request, audit, {
        action: "setting.updated",
        objectType: "setting",
        objectId: key,
        before: { value: before },
        after: { value },
      });
      return { key, value };
    },
  );
}
