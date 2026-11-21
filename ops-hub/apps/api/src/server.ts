import Redis from "ioredis";

import { createOperixPool } from "./supabase/pool";
import { buildFullApp } from "./wiring";

// Any PostgreSQL 15+ holding the Operix schema (Supabase or not):
// DATABASE_URL, plus DATABASE_SSL / DATABASE_CA for TLS. Login provider:
// OPS_HUB_AUTH=local|supabase. Schema: `pnpm db:migrate:operix`.
const pool = createOperixPool();
const redis = new Redis(process.env.REDIS_URL ?? "redis://localhost:6379", {
  maxRetriesPerRequest: 1,
});

const app = buildFullApp(pool, redis);

app.addHook("onClose", async () => {
  await pool.end();
  redis.disconnect();
});

const port = Number(process.env.PORT ?? 3001);
await app.listen({ host: "0.0.0.0", port });
