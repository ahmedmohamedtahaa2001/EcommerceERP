import type { FastifyInstance } from "fastify";

import { recordAudit } from "../../platform/audit/record";
import type { AuditWriter } from "../../platform/audit/types";
import {
  actorAndTenant,
  principalCan,
  requirePermission,
  requirePrincipal,
  type RequestAuthenticator,
} from "../../platform/auth/context";
import type { CartRecoveryService } from "./service";

const STATUSES = new Set(["pending", "sent", "recovered", "skipped", "expired", "uncertain"]);

/** Our own codes stay; the provider's words can name the customer's number. */
const codeOnly = (said: string | null) => (said !== null && !/^[a-z0-9_]+$/.test(said) ? "provider" : said);

export function registerCartRecoveryRoutes(
  app: FastifyInstance,
  options: { cartRecovery: CartRecoveryService; requestAuth: RequestAuthenticator; audit: AuditWriter },
): void {
  const { cartRecovery, requestAuth, audit } = options;
  const read = { preHandler: requirePermission(requestAuth, "orders:read") };
  const write = { preHandler: requirePermission(requestAuth, "orders:write") };

  const manage = { preHandler: requirePermission(requestAuth, "settings:write") };

  /**
   * One pass now. Without `dryRun` it sends, and only while the owner has it
   * switched on; how it sends comes from the stored settings, never from the call.
   */
  app.post("/v1/cart-recovery/run", write, async (request) => {
    const { tenantId } = actorAndTenant(requirePrincipal(request));
    const dryRun = ((request.body ?? {}) as { dryRun?: unknown }).dryRun === true;
    const note = (action: string, after: object) => recordAudit(request, audit, { action, objectType: "cart_recovery", objectId: null, after });
    // Written before the first message: a run that dies half-way is not a run nobody started.
    if (!dryRun && (await cartRecovery.getSettings(tenantId)).enabled) await note("cart_recovery.run_started", { dryRun });
    const report = await cartRecovery.run(tenantId, { dryRun });
    const { would, ...counts } = report;
    await note("cart_recovery.run", { ...counts, errors: counts.errors.length, would: would.length });
    return principalCan(requirePrincipal(request), "customers:read") ? report : { ...counts, errors: counts.errors.map(() => "provider"), would: would.map(({ id, nth }) => ({ id, nth, name: null, phone: null, text: null })) };
  });

  app.get("/v1/cart-recovery/settings", read, async (request) => {
    const { tenantId } = actorAndTenant(requirePrincipal(request));
    return { settings: await cartRecovery.getSettings(tenantId), missing: await cartRecovery.missing(tenantId) };
  });
  app.put("/v1/cart-recovery/settings", manage, async (request) => {
    const { tenantId } = actorAndTenant(requirePrincipal(request));
    const { before, settings } = await cartRecovery.saveSettings(tenantId, request.body);
    await recordAudit(request, audit, { action: "cart_recovery.settings_changed", objectType: "settings", objectId: null, before, after: settings });
    return { settings, missing: await cartRecovery.missing(tenantId) };
  });

  app.post("/v1/cart-recovery/:id/settle", write, async (request) => {
    const { actor, tenantId } = actorAndTenant(requirePrincipal(request));
    const { id } = request.params as { id: string };
    const { outcome } = (request.body ?? {}) as { outcome?: unknown };
    const result = await cartRecovery.settle(tenantId, id, outcome, actor.kind === "user" ? actor.id : null);
    await recordAudit(request, audit, { action: "cart_recovery.settled", objectType: "cart_recovery", objectId: id, after: { outcome, ...result } });
    return result;
  });

  app.get("/v1/cart-recovery", read, async (request) => {
    const { tenantId } = actorAndTenant(requirePrincipal(request));
    const { status, limit } = (request.query ?? {}) as { status?: string; limit?: string };
    const carts = await cartRecovery.list(tenantId, {
      ...(status && STATUSES.has(status) ? { status } : {}),
      ...(limit ? { limit: Number(limit) || 50 } : {}),
    });
    // The link opens the customer's own checkout, with their address in it.
    return { carts: principalCan(requirePrincipal(request), "customers:read") ? carts : carts.map((c) => ({ ...c, customerName: null, phone: null, recoveryUrl: null, lastError: codeOnly(c.lastError) })) };
  });

  app.get("/v1/cart-recovery/stats", read, async (request) => {
    const { tenantId } = actorAndTenant(requirePrincipal(request));
    const { days } = (request.query ?? {}) as { days?: string };
    return cartRecovery.stats(tenantId, days ? Number(days) : 30);
  });
}
