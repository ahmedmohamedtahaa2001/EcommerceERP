import type { AccessPolicy, Role } from "@saturn/domain";
import type { Clock } from "@saturn/shared";

/**
 * A session ends after this long WITHOUT use. Each use pushes the end back
 * (sliding), so people who work in SATURN every day stay signed in.
 */
export const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;
/** A used session is extended at most this often (saves a Redis write per request). */
export const SESSION_RENEW_AFTER_SECONDS = 60 * 60;
export const LOGIN_ATTEMPT_LIMIT = 5;
export const LOGIN_WINDOW_SECONDS = 15 * 60;

export interface AuthUser {
  id: string;
  email: string;
  fullName: string | null;
  tenantId: string | null;
  role: Role | null;
  /**
   * Supabase backend only: the user's database permission keys from
   * `role_permissions`. When set, route guards use these instead of `role`.
   */
  permissions?: readonly string[];
  /** Which access rules count in their business; absent means "current". */
  accessPolicy?: AccessPolicy;
  /**
   * Platform administrator (super admin): belongs to no business, creates
   * businesses, their accounts and their store links (`/v1/platform/*`).
   */
  platformAdmin?: boolean;
}

export interface UserRecord extends AuthUser {
  passwordHash: string;
}

export interface SessionRecord {
  token: string;
  userId: string;
  tenantId: string | null;
  expiresAt: Date;
}

export interface UserDirectory {
  findByEmail(email: string): Promise<UserRecord | null>;
  findById(id: string): Promise<UserRecord | null>;
}

export interface SessionStore {
  create(session: SessionRecord, ttlSeconds: number): Promise<void>;
  get(token: string): Promise<SessionRecord | null>;
  delete(token: string): Promise<void>;
  /** Moves a live session's end to `session.expiresAt` (sliding expiry). */
  renew(session: SessionRecord, ttlSeconds: number): Promise<void>;
  /** Ends every session of one user (password reset, removal). */
  deleteAllForUser(userId: string): Promise<void>;
}

export interface RateLimiter {
  /** Seconds until the identifier may try again, or 0 when it is allowed. */
  blockedFor(key: string): Promise<number>;
  recordFailure(key: string): Promise<void>;
  reset(key: string): Promise<void>;
}

export interface PasswordHasher {
  hash(password: string): Promise<string>;
  verify(digest: string, password: string): Promise<boolean>;
}

export interface AuthServiceDeps {
  users: UserDirectory;
  passwords: PasswordHasher;
  sessions: SessionStore;
  limiter: RateLimiter;
  clock: Clock;
  sessionTtlSeconds: number;
  /** Defaults to SESSION_RENEW_AFTER_SECONDS. */
  sessionRenewAfterSeconds?: number;
}
