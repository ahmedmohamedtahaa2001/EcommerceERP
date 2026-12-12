import { randomUUID } from "node:crypto";

import { supabaseSettings, type SupabaseSettings } from "../../src/infrastructure/supabase/config";
import { createOperixPool, type OperixPool } from "../../src/infrastructure/supabase/pool";

/**
 * Live Supabase tests run only with RUN_SUPABASE_TESTS=1 and:
 * SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, SUPABASE_SECRET_KEY, and
 * DATABASE_URL pointing at the project's session pooler (DATABASE_SSL=require).
 * Every organization and user they create is deleted in `cleanup`.
 */
export const liveSupabase = process.env.RUN_SUPABASE_TESTS === "1";

export interface LiveEnv {
  settings: SupabaseSettings;
  pool: OperixPool;
  secretKey: string;
  createdUsers: string[];
  createdOrgs: string[];
}

export function liveEnv(): LiveEnv {
  const settings = supabaseSettings();
  const secretKey = process.env.SUPABASE_SECRET_KEY;
  if (!secretKey) throw new Error("SUPABASE_SECRET_KEY is required for live tests");
  return {
    settings,
    pool: createOperixPool(process.env, () => undefined),
    secretKey,
    createdUsers: [],
    createdOrgs: [],
  };
}

/** A confirmed Supabase Auth user, created through the admin API. */
export async function createAuthUser(
  env: LiveEnv,
): Promise<{ id: string; email: string; password: string }> {
  const email = `saturn-test-${randomUUID()}@test.invalid`;
  const password = `T3st-${randomUUID()}`;
  const res = await fetch(`${env.settings.url}/auth/v1/admin/users`, {
    method: "POST",
    headers: {
      apikey: env.secretKey,
      authorization: `Bearer ${env.secretKey}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ email, password, email_confirm: true }),
  });
  if (!res.ok) throw new Error(`admin create user failed: ${res.status} ${await res.text()}`);
  const user = (await res.json()) as { id: string };
  env.createdUsers.push(user.id);
  return { id: user.id, email, password };
}

/** A Supabase access token straight from Supabase Auth. */
export async function supabaseToken(env: LiveEnv, email: string, password: string): Promise<string> {
  const res = await fetch(`${env.settings.url}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: env.settings.publishableKey, "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  if (!res.ok) throw new Error(`token failed: ${res.status}`);
  return ((await res.json()) as { access_token: string }).access_token;
}

/** Every slug handed out, so cleanup can find organizations whose id a timed-out test never saw. */
const issuedSlugs: string[] = [];

export function testSlug(): string {
  const slug = `t-${randomUUID().slice(0, 8)}`;
  issuedSlugs.push(slug);
  return slug;
}

/** Deletes the organizations (cascades) and the users this run created. */
export async function cleanup(env: LiveEnv): Promise<void> {
  for (const id of env.createdOrgs) {
    await env.pool.query("delete from organizations where id = $1", [id]);
  }
  if (issuedSlugs.length > 0) {
    await env.pool.query("delete from organizations where slug = any($1::text[])", [issuedSlugs]);
  }
  for (const id of env.createdUsers) {
    await env.pool.query("delete from users where id = $1", [id]);
    await fetch(`${env.settings.url}/auth/v1/admin/users/${id}`, {
      method: "DELETE",
      headers: { apikey: env.secretKey, authorization: `Bearer ${env.secretKey}` },
    });
  }
  await env.pool.end();
}
