import type { FastifyInstance } from "fastify";

import {
  actorAndTenant,
  requirePermission,
  requirePrincipal,
  type RequestAuthenticator,
} from "../auth/context";
import { recordAudit } from "../audit/record";
import type { AuditWriter } from "../audit/types";

const MAX_PER_MINUTE = 20;
const SEEN_LIMIT = 2_000;

const text = (value: unknown, max: number): string | null =>
  typeof value === "string" && value.trim() !== "" ? value.trim().slice(0, max) : null;

/**
 * `POST /v1/client-errors`: the console reports a screen crash or a problem
 * the user chose to report, so it is tracked like everything else — who,
 * where, what — in the audit log and the server log, under the reference
 * code the user sees on screen.
 *
 * Idempotency: a reference is recorded once; repeating the same report (a
 * retry, or the same crash re-rendering) is accepted and ignored. Each user
 * can send at most 20 reports a minute, so a crash loop can't flood the log.
 */
export function registerClientErrorRoutes(
  app: FastifyInstance,
  options: { requestAuth: RequestAuthenticator; audit: AuditWriter },
): void {
  const { requestAuth, audit } = options;
  const seen = new Set<string>();
  const recent = new Map<string, number[]>();

  app.post(
    "/v1/client-errors",
    { preHandler: requirePermission(requestAuth, "orders:read") },
    async (request, reply) => {
      const { actor, tenantId } = actorAndTenant(requirePrincipal(request));
      const body = (request.body ?? {}) as Record<string, unknown>;
      const reference = text(body.reference, 64);
      const message = text(body.message, 500);
      if (!reference || !message) {
        reply.status(422);
        return { error: "reference and message are required." };
      }
      const key = `${tenantId}:${reference}`;
      if (seen.has(key)) {
        reply.status(202);
        return { recorded: false, reference };
      }
      const now = Date.now();
      const times = (recent.get(actor.id) ?? []).filter((t) => now - t < 60_000);
      if (times.length >= MAX_PER_MINUTE) {
        reply.status(429);
        return { error: "Too many reports; try again in a minute." };
      }
      times.push(now);
      recent.set(actor.id, times);
      seen.add(key);
      if (seen.size > SEEN_LIMIT) seen.delete(seen.values().next().value as string);

      const kind = body.kind === "report" ? "report" : "crash";
      const detail = {
        kind,
        message,
        page: text(body.page, 300),
        note: text(body.note, 1_000),
        stack: text(body.stack, 2_000),
        userAgent: text(request.headers["user-agent"], 200),
      };
      request.log.warn({ tenantId, actorId: actor.id, reference, ...detail }, "console error reported");
      await recordAudit(request, audit, {
        action: kind === "report" ? "client.problem_reported" : "client.crashed",
        objectType: "client_error",
        objectId: reference,
        after: detail,
      });
      reply.status(201);
      return { recorded: true, reference };
    },
  );
}
