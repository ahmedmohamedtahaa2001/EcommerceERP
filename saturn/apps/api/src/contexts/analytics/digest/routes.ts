import type { FastifyInstance } from "fastify";

import { recordAudit } from "../../platform/audit/record";
import type { AuditWriter } from "../../platform/audit/types";
import { actorAndTenant, requirePermission, requirePrincipal, type RequestAuthenticator } from "../../platform/auth/context";
import { withOrg } from "../../../infrastructure/supabase/with-org";
import type { Pool } from "pg";
import { renderDigest, type DigestService } from "./service";

/** Morning report settings, preview and "send now" (owner: settings:write). */
export function registerDigestRoutes(
  app: FastifyInstance,
  options: { digest: DigestService; pool: Pool; requestAuth: RequestAuthenticator; audit: AuditWriter },
): void {
  const { digest, requestAuth, audit } = options;
  const manage = { preHandler: requirePermission(requestAuth, "settings:write") };
  const orgName = (tenantId: string) =>
    withOrg(options.pool, tenantId, async (c) =>
      (await c.query<{ name: string }>("select name from organizations where id = $1", [tenantId])).rows[0]?.name ?? "",
    );

  app.get("/v1/digest/settings", manage, async (request) => {
    const { tenantId } = actorAndTenant(requirePrincipal(request));
    return { ...(await digest.getSettings(tenantId)), lastReport: await digest.lastReport(tenantId) };
  });

  app.put("/v1/digest/settings", manage, async (request) => {
    const { tenantId } = actorAndTenant(requirePrincipal(request));
    const before = await digest.getSettings(tenantId);
    const saved = await digest.saveSettings(tenantId, request.body);
    await recordAudit(request, audit, { action: "digest.settings_changed", objectType: "digest", objectId: null, before, after: saved });
    return saved;
  });

  app.get("/v1/digest/preview", manage, async (request) => {
    const { tenantId } = actorAndTenant(requirePrincipal(request));
    const settings = await digest.getSettings(tenantId);
    const lang = (request.query as { lang?: string } | undefined)?.lang === "en" ? "en" : settings.lang;
    const data = await digest.build(tenantId);
    return { data, text: renderDigest(data, await orgName(tenantId), lang) };
  });

  app.post("/v1/digest/send-now", manage, async (request) => {
    const { tenantId } = actorAndTenant(requirePrincipal(request));
    const result = await digest.send(tenantId, await orgName(tenantId));
    await recordAudit(request, audit, { action: "digest.sent", objectType: "digest", objectId: null, after: result });
    return result;
  });
}
