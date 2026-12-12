import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";

import { UnauthorizedError, ValidationError } from "../../contexts/platform/auth/errors";
import { bearerToken } from "../../contexts/platform/auth/http";
import type { SupabaseAuthService } from "./auth";

const SLUG = /^[a-z0-9](?:[a-z0-9-]{1,46}[a-z0-9])$/;

export class SlugTakenError extends ValidationError {
  constructor() {
    super("That organization slug is already taken.");
  }
}

/**
 * Supabase-only routes.
 *
 * `POST /v1/auth/bootstrap`: a signed-in Supabase user who belongs to no
 * organization creates one and becomes its `org_admin`, through the
 * `bootstrap_organization` RPC. It is the only way to create an organization.
 */
export function registerSupabaseRoutes(
  app: FastifyInstance,
  deps: { pool: Pool; auth: SupabaseAuthService },
): void {
  app.post("/v1/auth/bootstrap", async (request, reply) => {
    const token = bearerToken(request);
    const identity = token ? await deps.auth.verify(token) : null;
    if (!identity) {
      throw new UnauthorizedError();
    }

    const body = (request.body ?? {}) as Record<string, unknown>;
    const name = typeof body.organizationName === "string" ? body.organizationName.trim() : "";
    const slug = typeof body.slug === "string" ? body.slug.trim().toLowerCase() : "";
    const fullName = typeof body.fullName === "string" ? body.fullName.trim() : "";
    if (!name || !fullName || !SLUG.test(slug)) {
      throw new ValidationError(
        "organizationName and fullName are required; slug must be 3-48 lowercase letters, digits or dashes.",
      );
    }

    try {
      // The RPC derives the user (and their email) from the JWT claims of
      // this transaction, never from the request body.
      const client = await deps.pool.connect();
      let orgId: string;
      try {
        await client.query("begin");
        await client.query("select set_config('request.jwt.claims', $1, true)", [
          JSON.stringify({ sub: identity.id, email: identity.email, role: "authenticated" }),
        ]);
        await client.query("set local role ops_app");
        const { rows } = await client.query<{ id: string }>(
          "select bootstrap_organization($1, $2, $3) as id",
          [name, slug, fullName],
        );
        await client.query("commit");
        orgId = rows[0]!.id;
      } catch (error) {
        await client.query("rollback");
        throw error;
      } finally {
        client.release();
      }
      reply.code(201);
      return { organizationId: orgId };
    } catch (error) {
      const pg = error as { code?: string; message?: string };
      if (pg.code === "23505") {
        throw new SlugTakenError();
      }
      if (pg.message === "already_in_organization") {
        throw new ValidationError("You already belong to an organization.");
      }
      throw error;
    }
  });
}
