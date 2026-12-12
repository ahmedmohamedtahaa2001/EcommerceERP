import type { FastifyInstance, FastifyRequest } from "fastify";

import {
  actorAndTenant,
  requirePermission,
  requirePrincipal,
  userCan,
  type RequestAuthenticator,
} from "../../platform/auth/context";
import { REPORTS, type ReportDefinition } from "./catalogue";
import type { ReportLibraryService } from "./service";

/** May this caller see this report? Money reports also need finance:read. */
function allowed(request: FastifyRequest, def: ReportDefinition): boolean {
  if (def.permission === "reports:read") return true;
  if (request.currentUser) return userCan(request.currentUser, "finance:read");
  return request.currentApiKey?.scopes.includes("finance:read") ?? false;
}

export function registerReportLibraryRoutes(
  app: FastifyInstance,
  options: { library: ReportLibraryService; requestAuth: RequestAuthenticator },
): void {
  const { library, requestAuth } = options;
  const read = { preHandler: requirePermission(requestAuth, "reports:read") };

  app.get("/v1/report-library", read, async (request) => ({
    reports: REPORTS.filter((r) => allowed(request, r)).map(({ sql: _sql, ...r }) => r),
  }));

  app.get("/v1/report-library/:id", read, async (request, reply) => {
    const { tenantId } = actorAndTenant(requirePrincipal(request));
    const { id } = request.params as { id: string };
    const def = library.definition(id);
    if (!allowed(request, def)) {
      reply.status(403);
      return { error: "This report needs finance access." };
    }
    const { from, to } = (request.query ?? {}) as { from?: unknown; to?: unknown };
    return library.run(tenantId, id, from, to);
  });

  app.get("/v1/report-library/:id/export", read, async (request, reply) => {
    const { tenantId } = actorAndTenant(requirePrincipal(request));
    const { id } = request.params as { id: string };
    const def = library.definition(id);
    if (!allowed(request, def)) {
      reply.status(403);
      return { error: "This report needs finance access." };
    }
    const q = (request.query ?? {}) as { from?: unknown; to?: unknown; format?: unknown; lang?: unknown };
    const format = q.format === "csv" ? "csv" : "xlsx";
    const result = await library.run(tenantId, id, q.from, q.to);
    const file = library.export(result, def, format, q.lang === "en" ? "en" : "ar");
    reply.header(
      "content-type",
      format === "csv" ? "text/csv; charset=utf-8" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );
    reply.header("content-disposition", `attachment; filename="${id}-${result.from}-${result.to}.${format}"`);
    return reply.send(file);
  });
}
