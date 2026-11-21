/**
 * How staff sign in. The database is always the Operix schema
 * (`supabase/migrations/`), on Supabase or on any PostgreSQL 15+.
 *
 * - `local` (default): email + password checked by the API against
 *   `users.password_hash` (argon2id, or bcrypt for users exported from
 *   Supabase Auth). Works on any PostgreSQL.
 * - `supabase`: Supabase Auth issues and verifies the tokens.
 */
export type AuthProviderName = "local" | "supabase";

export function authProvider(env: NodeJS.ProcessEnv = process.env): AuthProviderName {
  const value = env.OPS_HUB_AUTH ?? "local";
  if (value === "local" || value === "supabase") {
    return value;
  }
  throw new Error(`OPS_HUB_AUTH must be "local" or "supabase", got "${value}"`);
}

export interface SupabaseSettings {
  /** Project URL, for example https://<ref>.supabase.co (no trailing slash). */
  url: string;
  /** Publishable (anon) key, used only to call Supabase Auth. */
  publishableKey: string;
}

export function supabaseSettings(env: NodeJS.ProcessEnv = process.env): SupabaseSettings {
  const missing = ["SUPABASE_URL", "SUPABASE_PUBLISHABLE_KEY"].filter((name) => !env[name]);
  if (missing.length > 0) {
    throw new Error(`Missing Supabase settings: ${missing.join(", ")}`);
  }
  return {
    url: env.SUPABASE_URL!.replace(/\/+$/, ""),
    publishableKey: env.SUPABASE_PUBLISHABLE_KEY!,
  };
}
