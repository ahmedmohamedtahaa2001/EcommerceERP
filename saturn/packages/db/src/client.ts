import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

import * as schema from "./schema";

export const DEFAULT_DATABASE_URL =
  "postgres://saturn:saturn@localhost:5432/saturn";

export function createDb(
  connectionString = process.env.DATABASE_URL ?? DEFAULT_DATABASE_URL,
) {
  const pool = new Pool({ connectionString });
  return { db: drizzle(pool, { schema }), pool };
}
