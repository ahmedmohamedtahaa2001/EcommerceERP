import type { Pool, PoolClient } from "pg";

import { currentUserId } from "./request-context";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Supabase counterpart of `withTenant`: runs `work` in one transaction.
 *
 * With a signed-in user (see `runWithUser`), the transaction switches to the
 * `authenticated` role and carries the user's JWT claims, so every RLS policy
 * and RBAC trigger in `supabase/migrations/` applies exactly as it would for a
 * Supabase client. Without one, it runs in the service context (background
 * jobs); callers must then filter by `organization_id` themselves.
 *
 * `orgId` is validated here even though RLS scopes by membership, because
 * stores also use it as a filter.
 */
export async function withOrg<T>(
  pool: Pool,
  orgId: string,
  work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  if (!UUID_PATTERN.test(orgId)) {
    throw new Error("withOrg requires a UUID organization id");
  }
  const userId = currentUserId();
  if (userId !== null && !UUID_PATTERN.test(userId)) {
    throw new Error("withOrg requires a UUID user id");
  }

  const client = await pool.connect();
  try {
    await client.query("begin");
    if (userId !== null) {
      await client.query("select set_config('request.jwt.claims', $1, true)", [
        JSON.stringify({ sub: userId, role: "authenticated" }),
      ]);
      await client.query("set local role ops_app");
    }
    const result = await work(client);
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}
