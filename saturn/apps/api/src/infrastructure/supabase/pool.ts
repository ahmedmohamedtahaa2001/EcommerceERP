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

  const pool = new OperixPool({
    connectionString: parsed.toString(),
    ...(ssl ? { ssl } : {}),
    // A connection that is only half there is noticed, instead of waited for.
    keepAlive: true,
    keepAliveInitialDelayMillis: 10_000,
    max: Number(env.DATABASE_POOL_MAX ?? 8),
    // Drop idle connections before a pooler/proxy silently does.
    idleTimeoutMillis: Number(env.DATABASE_IDLE_TIMEOUT_MS ?? 30_000),
    // Fail fast instead of queueing forever when the pool is exhausted.
    connectionTimeoutMillis: Number(env.DATABASE_CONNECT_TIMEOUT_MS ?? 10_000),
  });
  // An idle connection that dies (pooler restart, network blip) emits
  // "error" on the pool; unhandled, that would crash the process. pg has
  // already removed the client, so logging is enough.
  pool.on("error", (error) => warn(`database: idle connection lost: ${error.message}`));
  // Bound every statement and every idle open transaction, so one slow query
  // or a forgotten transaction cannot hold one of the few pooled connections
  // forever. Set per session (a pooler may drop startup parameters).
  const statementMs = Math.max(0, Number(env.DATABASE_STATEMENT_TIMEOUT_MS ?? 60_000)) || 0;
  const idleTxMs = Math.max(0, Number(env.DATABASE_IDLE_TX_TIMEOUT_MS ?? 120_000)) || 0;
  pool.on("connect", (client) => {
    client
      .query(
        `set statement_timeout = ${Math.trunc(statementMs)}; set idle_in_transaction_session_timeout = ${Math.trunc(idleTxMs)}`,
      )
      .catch((error: Error) => warn(`database: could not set timeouts: ${error.message}`));
  });
  return pool;
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Which user a pooled connection currently acts as (session level), or null
 * for the service context. Read by `withOrg` to skip a redundant switch.
 */
export const CONNECTION_USER = Symbol.for("saturn.pg.connectionUser");

type ScopedClient = PoolClient & { [CONNECTION_USER]?: string | null };

/** The user a checked-out client already acts as, if it came from an OperixPool. */
export function connectionUser(client: PoolClient): string | null | undefined {
  return (client as ScopedClient)[CONNECTION_USER];
}

/**
 * Claims and role for a user, as one simple-protocol statement. `local`
 * scopes both to the current transaction (reverted at commit/rollback).
 */
export function scopeStatement(userId: string, local = false): string {
  if (!UUID_PATTERN.test(userId)) {
    throw new Error("OperixPool requires a UUID user id");
  }
  // userId is a validated UUID, so inlining it cannot inject SQL.
  const claims = JSON.stringify({ sub: userId, role: "authenticated" });
  return local
    ? `select set_config('request.jwt.claims', '${claims}', true); set local role ops_app`
    : `select set_config('request.jwt.claims', '${claims}', false); set role ops_app`;
}

export const RESET_STATEMENT =
  "reset role; select set_config('request.jwt.claims', '', false)";

type ConnectCallback = (
  err: Error | undefined,
  client: PoolClient | undefined,
  done: (release?: unknown) => void,
) => void;

/**
 * A pool whose connections act as the signed-in user.
 *
 * When a connection is checked out inside a request with a bound user (see
 * `bindUser`), it acts as `ops_app` with that user's JWT claims, so RLS and
 * the RBAC guards apply to every query, including services that call
 * `pool.query` directly rather than `withOrg`.
 *
 * Each connection remembers who it acts as. A checkout only switches when the
 * caller differs (one round trip, or none for the same user / service
 * context), instead of switching on checkout and resetting on every release.
 * Every checkout goes through here, so a connection is always normalized
 * before use; if the switch fails, the connection is destroyed.
 *
 * Without a bound user (jobs, webhooks, API keys) connections run as the pool
 * login. Use a session pooler (Supabase port 5432), not a transaction pooler.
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
    const userId = currentUserId();
    if (userId !== null && !UUID_PATTERN.test(userId)) {
      throw new Error("OperixPool requires a UUID user id");
    }
    const client = (await super.connect()) as ScopedClient;
    const actingAs = client[CONNECTION_USER] ?? null;
    if (actingAs === userId) {
      client[CONNECTION_USER] = userId;
      return client;
    }
    try {
      await client.query(userId === null ? RESET_STATEMENT : scopeStatement(userId));
      client[CONNECTION_USER] = userId;
    } catch (error) {
      client.release(error as Error);
      throw error;
    }
    return client;
  }
}
