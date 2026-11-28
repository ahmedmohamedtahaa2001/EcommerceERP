import { randomUUID } from "node:crypto";

import type { ClientBase } from "pg";

/** Users created by this test file (vitest loads helpers once per file). */
const created = new Set<string>();

/**
 * Deletes only the users this test file created. Never clean up by email
 * pattern: test files run in parallel and would delete each other's users.
 */
export async function removeTestMembers(client: ClientBase): Promise<void> {
  if (created.size === 0) return;
  await client.query("delete from users where id = any($1::uuid[])", [[...created]]);
  created.clear();
}

/**
 * Adds a real member to an organization (service context) and returns their
 * user id. RLS needs an actual membership: a user with none sees nothing.
 */
export async function addTestMember(
  client: ClientBase,
  organizationId: string,
  role = "owner",
  userId: string = randomUUID(),
): Promise<string> {
  await client.query(
    `insert into users (id, email, full_name) values ($1, $2, $3)
     on conflict (id) do nothing`,
    [userId, `${userId}@test.invalid`, `Test ${role}`],
  );
  await client.query(
    `insert into memberships (organization_id, user_id, role) values ($1, $2, $3)
     on conflict (user_id) do update set organization_id = excluded.organization_id,
       role = excluded.role, active = true`,
    [organizationId, userId, role],
  );
  created.add(userId);
  return userId;
}

/**
 * Runs `work` in a transaction as the API runs a signed-in user's queries:
 * role `ops_app` with that user's JWT claims. `userId = null` is an
 * unauthenticated ops_app session, which must see nothing.
 */
export async function asUser<T>(
  client: ClientBase,
  userId: string | null,
  work: () => Promise<T>,
): Promise<T> {
  await client.query("begin");
  try {
    if (userId !== null) {
      await client.query("select set_config('request.jwt.claims', $1, true)", [
        JSON.stringify({ sub: userId, role: "authenticated" }),
      ]);
    }
    await client.query("set local role ops_app");
    const result = await work();
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback");
    throw error;
  }
}
