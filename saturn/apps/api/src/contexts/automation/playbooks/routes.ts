import { requirePermission } from "../../platform/auth/context";
import { recordAudit } from "../../platform/audit/record";
import { routeTenantId as tenantOf } from "../../platform/auth/route-helpers";
import type { AuditWriter } from "../../platform/audit/types";
import type { FastifyInstance } from "fastify";
import { PlaybookService } from "./service";
import type { RequestAuthenticator } from "../../platform/auth/context";
import { SafetyGuard } from "../../platform/platform/service";

export interface PlaybookRouteDeps {
  requestAuth: RequestAuthenticator;
  audit: AuditWriter;
  playbooks: PlaybookService;
  safety: SafetyGuard;
}

export function registerPlaybookRoutes(
  app: FastifyInstance,
  deps: PlaybookRouteDeps,
): void {
  const { requestAuth, audit, playbooks, safety } = deps;

  app.post(
    "/v1/playbooks/morning-report",
    { preHandler: requirePermission(requestAuth, "reports:read") },
    async (request) => {
      const tenantId = tenantOf(request);
      const body = (request.body ?? {}) as Record<string, unknown>;
      const date = body.date ? new Date(String(body.date)) : new Date();
      const result = await playbooks.morningReport(
        tenantId,
        Number.isNaN(date.getTime()) ? new Date() : date,
      );
      await recordAudit(request, audit, {
        action: "playbook.morning_report",
        objectType: "playbook",
        objectId: "morning_report",
        after: result,
      });
      return result;
    },
  );

  app.post(
    "/v1/playbooks/exception-triage",
    { preHandler: requirePermission(requestAuth, "orders:read") },
    async (request) => {
      const tenantId = tenantOf(request);
      const result = await playbooks.exceptionTriage(tenantId);
      await recordAudit(request, audit, {
        action: "playbook.exception_triage",
        objectType: "playbook",
        objectId: "exception_triage",
        after: result,
      });
      return result;
    },
  );

  app.post(
    "/v1/playbooks/settlement-analysis",
    { preHandler: requirePermission(requestAuth, "reports:read") },
    async (request) => {
      const tenantId = tenantOf(request);
      const body = (request.body ?? {}) as Record<string, unknown>;
      const result = await playbooks.settlementAnalysis(
        tenantId,
        String(body.fileId ?? ""),
      );
      await recordAudit(request, audit, {
        action: "playbook.settlement_analysis",
        objectType: "playbook",
        objectId: "settlement_analysis",
        after: result,
      });
      return result;
    },
  );

  // ---- Sandbox -------------------------------------------------------------

  app.post(
    "/v1/safety/check",
    { preHandler: requirePermission(requestAuth, "settings:write") },
    async (request) => {
      const body = (request.body ?? {}) as Record<string, unknown>;
      const decision = safety.check({
        keyId: String(body.keyId ?? ""),
        action: String(body.action ?? ""),
        ...(body.amountMinor !== undefined
          ? { amountMinor: Number(body.amountMinor) }
          : {}),
        ...(body.dryRun !== undefined ? { dryRun: body.dryRun === true } : {}),
      });
      await recordAudit(request, audit, {
        action: "safety.checked",
        objectType: "safety_decision",
        objectId: String(body.keyId ?? ""),
        after: decision,
      });
      return decision;
    },
  );
}
