/**
 * Carrier settings that must exist in production (audit H3). Outside
 * production the adapters keep their local defaults for development.
 */
export const CARRIER_REQUIRED_VARS = [
  "BOSTA_API_KEY",
  "BOSTA_BASE_URL",
  "POSTA_API_KEY",
  "POSTA_BASE_URL",
  "JT_API_KEY",
  "JT_BASE_URL",
] as const;

/** Names of the required carrier variables that are missing, in production only. */
export function missingCarrierSettings(env: NodeJS.ProcessEnv): string[] {
  if (env.NODE_ENV !== "production") return [];
  return CARRIER_REQUIRED_VARS.filter((name) => !env[name] || env[name] === "");
}

/** Throws at startup when a production carrier setting is missing. */
export function assertCarrierSettings(env: NodeJS.ProcessEnv): void {
  const missing = missingCarrierSettings(env);
  if (missing.length > 0) {
    throw new Error(`Missing carrier settings for production: ${missing.join(", ")}.`);
  }
}
