import { readFileSync } from "node:fs";

import { Pool, type PoolClient } from "pg";

import { currentUserId } from "./request-context";

/**
 * The API's pool for any PostgreSQL holding the Operix schema.
 *
 * TLS:
 * - `DATABASE_CA=/path/ca.crt`: encrypted and the server certificate is verified
 *   (for Supabase, download the CA from Dashboard → Database → SSL);
 * - `DATABASE_SSL=require`: encrypted, server not verified (a warning is logged);
 * - neither: plain connection, for local databases.
 */
export function createOperixPool(
  env: NodeJS.ProcessEnv = process.env,
  warn: (message: string) => void = (m) => console.warn(m),
): OperixPool {
  const url = env.DATABASE_URL;
  if (!url) {
    throw new Error("DATABASE_URL is required");
  }
  const parsed = new URL(url);
  // An sslmode in the URL would override the ssl object below.
  parsed.searchParams.delete("sslmode");

  let ssl: { ca?: string; rejectUnauthorized: boolean } | undefined;
  if (env.DATABASE_CA) {
    ssl = { ca: readFileSync(env.DATABASE_CA, "utf8"), rejectUnauthorized: true };
  } else if (env.DATABASE_SSL === "require") {
    ssl = { rejectUnauthorized: false };
    warn("DATABASE_SSL=require without DATABASE_CA: encrypted, but the server certificate is not verified.");
  }

  return new OperixPool({
    connectionString: parsed.toString(),
    ...(ssl ? { ssl } : {}),
    max: Number(env.DATABASE_POOL_MAX ?? 10),
  });
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type ConnectCallback = (
  err: Error | undefined,
  client: PoolClient | undefined,
  done: (release?: unknown) => void,
) => void;

/**
 * A pool whose connections act as the signed-in user.
 *
 * When a connection is checked out inside a request with a bound user (see
 * `bindUser`), it switches to `ops_app` and carries that user's JWT claims for
 * as long as it is checked out, so RLS and the RBAC guards apply to every
 * query, including services that call `pool.query` directly rather than
 * `withOrg`. On release the connection is reset before it returns to the pool;
 * if the reset fails, the connection is destroyed instead.
 *
 * Without a bound user (jobs, webhooks, API keys) connections are unchanged.
 * Use a session pooler (Supabase port 5432), not a transaction pooler.
 */
export class OperixPool extends Pool {
  override connect(): Promise<PoolClient>;
  override connect(callback: ConnectCallback): void;
  override connect(callback?: ConnectCallback): Promise<PoolClient> | void {
    const scoped = this.connectScoped();
    if (!callback) {
      return scoped;
    }
    scoped.then(
      (client) => callback(undefined, client, (err) => client.release(err as Error | undefined)),
      (error: Error) => callback(error, undefined, () => undefined),
    );
  }

  private async connectScoped(): Promise<PoolClient> {
    const client = await super.connect();
    const userId = currentUserId();
    if (userId === null) {
      return client;
    }
    if (!UUID_PATTERN.test(userId)) {
      client.release();
      throw new Error("OperixPool requires a UUID user id");
    }
    try {
      await client.query("select set_config('request.jwt.claims', $1, false)", [
        JSON.stringify({ sub: userId, role: "authenticated" }),
      ]);
      await client.query("set role ops_app");
    } catch (error) {
      client.release(error as Error);
      throw error;
    }

    const release = client.release.bind(client);
    let released = false;
    client.release = (err?: Error | boolean) => {
      if (released) return;
      released = true;
      if (err) {
        release(err);
        return;
      }
      client
        .query("reset role")
        .then(() => client.query("select set_config('request.jwt.claims', '', false)"))
        .then(
          () => release(),
          (resetError: Error) => release(resetError),
        );
    };
    return client;
  }
}
