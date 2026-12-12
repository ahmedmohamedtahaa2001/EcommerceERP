/**
 * Creates the platform administrator (super admin): the account that creates
 * businesses, their accounts and their Shopify store links. Run once per
 * administrator, on the server:
 *
 *   SUPER_ADMIN_EMAIL=admin@example.com SUPER_ADMIN_PASSWORD='a-long-password' \
 *   SUPER_ADMIN_NAME='Platform admin' pnpm --filter @saturn/api bootstrap:super-admin
 *
 * The account belongs to no business. Running it again for the same email
 * only makes sure the account is an administrator (the password is kept);
 * an email that already belongs to a business is refused.
 */
import { randomUUID } from "node:crypto";

import { argon2Hasher } from "./contexts/platform/auth/passwords";
import { createOperixPool } from "./infrastructure/supabase/pool";

const MIN_PASSWORD_LENGTH = 12;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required.`);
  return value;
}

async function main(): Promise<void> {
  const email = required("SUPER_ADMIN_EMAIL").toLowerCase();
  if (!EMAIL_PATTERN.test(email)) throw new Error("SUPER_ADMIN_EMAIL must be a valid address.");
  const name = process.env.SUPER_ADMIN_NAME?.trim() || "Platform admin";

  const pool = createOperixPool();
  const client = await pool.connect();
  try {
    await client.query("begin");
    const existing = await client.query<{ id: string; member: boolean }>(
      `select u.id, exists(select 1 from memberships m where m.user_id = u.id) as member
         from users u where lower(u.email) = $1`,
      [email],
    );
    let userId = existing.rows[0]?.id;
    if (existing.rows[0]?.member) {
      throw new Error(
        "This email belongs to an account in a business; use a separate email for the administrator.",
      );
    }
    if (!userId) {
      const password = required("SUPER_ADMIN_PASSWORD");
      if (password.length < MIN_PASSWORD_LENGTH) {
        throw new Error(`SUPER_ADMIN_PASSWORD must be at least ${MIN_PASSWORD_LENGTH} characters.`);
      }
      userId = randomUUID();
      await client.query(
        `insert into users (id, email, full_name, password_hash) values ($1, $2, $3, $4)`,
        [userId, email, name, await argon2Hasher.hash(password)],
      );
    }
    await client.query(
      `insert into platform_admins (user_id) values ($1) on conflict do nothing`,
      [userId],
    );
    await client.query("commit");
    console.log(`${email} is a platform administrator. Sign in to the console and open Platform.`);
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
