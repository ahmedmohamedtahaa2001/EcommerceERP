import Redis from "ioredis";

import { createOperixPool } from "./supabase/pool";
import { registerWebConsole } from "./web-console";
import { buildFullApp } from "./wiring";

// Any PostgreSQL 15+ holding the Operix schema (Supabase or not):
// DATABASE_URL, plus DATABASE_SSL / DATABASE_CA for TLS. Login provider:
// SATURN_AUTH=local|supabase. Schema: `pnpm db:migrate:operix`.
const pool = createOperixPool();
// Long-lived connections: LISTEN, one per running sync, one per running
// background job (each holds an advisory lock for its run).
const controlPool = createOperixPool({
  ...process.env,
  DATABASE_POOL_MAX: process.env.DATABASE_CONTROL_POOL_MAX ?? "6",
});
const redis = new Redis(process.env.REDIS_URL ?? "redis://localhost:6379", {
  maxRetriesPerRequest: 1,
});

const app = buildFullApp(pool, redis, {}, controlPool);

// Deployed builds serve the web console from this same server (see Dockerfile).
if (process.env.WEB_DIST_DIR) {
  registerWebConsole(app, process.env.WEB_DIST_DIR);
}

app.addHook("onClose", async () => {
  await pool.end();
  await controlPool.end();
  redis.disconnect();
});

const port = Number(process.env.PORT ?? 3001);
await app.listen({ host: "0.0.0.0", port });
