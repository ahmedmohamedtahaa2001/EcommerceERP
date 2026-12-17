import Redis from "ioredis";

import { installShopifyThrottle } from "./contexts/integration/integrations/shopify/admin-throttle";
import { installShopifyWriteGuard } from "./contexts/integration/integrations/shopify/write-guard";
import { RedisRateLimitStore } from "./contexts/platform/platform/service";
import { createOperixPool } from "./infrastructure/supabase/pool";
import { registerWebConsole } from "./web-console";
import { buildFullApp } from "./wiring";

// Read-only toward Shopify unless SHOPIFY_WRITE_SHOPS allows a store: a
// connected store may be a live production store. Installed before anything
// that talks to Shopify is built.
installShopifyWriteGuard((error) => console.warn(`[shopify] ${error.message}`));
// Waits and resends when Shopify's GraphQL cost bucket is empty (THROTTLED/429),
// instead of failing the whole sync step.
installShopifyThrottle({
  onThrottled: ({ shop, attempt, waitMs }) =>
    console.warn(`[shopify] ${shop} throttled; retry ${attempt} in ${waitMs} ms`),
});

// Any PostgreSQL 15+ holding the Operix schema (Supabase or not):
// DATABASE_URL, plus DATABASE_SSL / DATABASE_CA for TLS. Login provider:
// SATURN_AUTH=local|supabase. Schema: `pnpm db:migrate:operix`.
const pool = createOperixPool();
// Long-lived connections: LISTEN, one per running sync, one per running
// background job (each holds an advisory lock for its run).
const controlPool = createOperixPool({
  ...process.env,
  DATABASE_POOL_MAX: process.env.DATABASE_CONTROL_POOL_MAX ?? "4",
});
const redis = new Redis(process.env.REDIS_URL ?? "redis://localhost:6379", {
  maxRetriesPerRequest: 1,
});

const rateLimitStore = new RedisRateLimitStore(redis);
const isApi = (url: string) => url.startsWith("/v1/");
// Signed by the sender and verified per request; Shopify can burst.
const isWebhook = (url: string) => url.startsWith("/v1/webhooks/");
// Unauthenticated and guessable: limited per IP, much lower.
const isPublicSensitive = (url: string) =>
  url.startsWith("/v1/auth/login") ||
  url.startsWith("/v1/auth/refresh") ||
  url.startsWith("/v1/track");

const app = buildFullApp(
  pool,
  redis,
  {
    trustProxyHops: Number(process.env.TRUST_PROXY_HOPS ?? "1"),
    readiness: async () => {
      await Promise.all([
        pool.query("select 1"),
        redis.ping(),
      ]);
    },
    rateLimit: [
      {
        store: rateLimitStore,
        limit: Number(process.env.RATE_LIMIT_PER_MINUTE ?? "600"),
        windowSeconds: 60,
        match: (request) => isApi(request.url) && !isWebhook(request.url),
      },
      {
        store: rateLimitStore,
        limit: Number(process.env.LOGIN_RATE_LIMIT_PER_MINUTE ?? "20"),
        windowSeconds: 60,
        match: (request) => isPublicSensitive(request.url),
        keyFor: (request) => `ratelimit:public:${request.ip}`,
      },
    ],
  },
  controlPool,
);

redis.on("error", (error) => app.log.warn({ err: error }, "redis error"));

if (process.env.NODE_ENV === "production" && !process.env.OPERIX_SECRETS_KEY) {
  app.log.error(
    "OPERIX_SECRETS_KEY is not set: Shopify and Bosta credentials cannot be saved until it is.",
  );
}

// Deployed builds serve the web console from this same server (see Dockerfile).
if (process.env.WEB_DIST_DIR) {
  registerWebConsole(app, process.env.WEB_DIST_DIR);
}

app.addHook("onClose", async () => {
  await pool.end();
  await controlPool.end();
  redis.disconnect();
});

// Graceful shutdown: on a deploy or restart the platform sends SIGTERM.
// Stop accepting requests, let in-flight ones finish, run every onClose hook
// (timers, activity flush, pools), then exit. A hung close is cut off.
let closing = false;
function shutdown(reason: string, exitCode: number): void {
  if (closing) return;
  closing = true;
  app.log.info({ reason }, "shutting down");
  setTimeout(() => process.exit(exitCode || 1), 15_000).unref();
  app.close().then(
    () => process.exit(exitCode),
    (error: unknown) => {
      app.log.error({ err: error }, "shutdown failed");
      process.exit(1);
    },
  );
}
process.once("SIGTERM", () => shutdown("SIGTERM", 0));
process.once("SIGINT", () => shutdown("SIGINT", 0));
process.on("unhandledRejection", (error) => {
  app.log.error({ err: error }, "unhandled promise rejection");
});
process.on("uncaughtException", (error) => {
  app.log.fatal({ err: error }, "uncaught exception");
  shutdown("uncaughtException", 1);
});

const port = Number(process.env.PORT ?? 3001);
await app.listen({ host: "0.0.0.0", port });
