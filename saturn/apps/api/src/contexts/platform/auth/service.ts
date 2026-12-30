import { randomBytes } from "node:crypto";

import {
  InvalidCredentialsError,
  RateLimitedError,
  UnauthorizedError,
} from "./errors";
import {
  SESSION_RENEW_AFTER_SECONDS,
  type AuthServiceDeps,
  type AuthUser,
  type SessionRecord,
  type UserRecord,
} from "./types";

export interface LoginResult {
  token: string;
  expiresAt: Date;
  user: AuthUser;
  /**
   * Only for providers whose access token expires on a fixed clock (Supabase
   * Auth): exchanged at `POST /v1/auth/refresh` for a new token. Local
   * sessions slide on use instead and have none.
   */
  refreshToken?: string;
}

/**
 * What the auth routes and the request authenticator need. Implemented by
 * `AuthService` (local password login) and `SupabaseAuthService`.
 */
export interface AuthProvider {
  login(email: string, password: string): Promise<LoginResult>;
  logout(token: string): Promise<void>;
  authenticate(token: string): Promise<AuthUser>;
  /**
   * Trades a refresh token for a new session. Providers without refresh
   * tokens leave it out; a refused or revoked token throws UnauthorizedError.
   */
  refresh?(refreshToken: string): Promise<LoginResult>;
}

function toPublicUser(user: UserRecord): AuthUser {
  return {
    id: user.id,
    email: user.email,
    fullName: user.fullName,
    tenantId: user.tenantId,
    role: user.role,
    ...(user.permissions !== undefined ? { permissions: user.permissions } : {}),
    ...(user.accessPolicy !== undefined ? { accessPolicy: user.accessPolicy } : {}),
    ...(user.platformAdmin ? { platformAdmin: true } : {}),
  };
}

/**
 * Who may hold a session: an active member of a business, or a platform
 * administrator (who belongs to none). A removed or deactivated member has
 * no active membership.
 */
function maySignIn(user: UserRecord): boolean {
  if (user.platformAdmin) return true;
  return !(user.tenantId === null || (user.role === null && user.permissions === undefined));
}

export class AuthService implements AuthProvider {
  /** A real hash checked for unknown emails, so they take as long as known ones. */
  private dummyDigest: Promise<string> | null = null;

  constructor(private readonly deps: AuthServiceDeps) {}

  private async burnVerify(password: string): Promise<void> {
    this.dummyDigest ??= this.deps.passwords.hash(randomBytes(16).toString("hex"));
    try {
      await this.deps.passwords.verify(await this.dummyDigest, password);
    } catch {
      // Timing only: the answer is "invalid credentials" either way.
    }
  }

  async login(rawEmail: string, password: string): Promise<LoginResult> {
    const email = rawEmail.trim().toLowerCase();

    const retryAfter = await this.deps.limiter.blockedFor(email);
    if (retryAfter > 0) {
      throw new RateLimitedError(retryAfter);
    }

    const user = await this.deps.users.findByEmail(email);
    let valid = false;
    if (user) valid = await this.deps.passwords.verify(user.passwordHash, password);
    else await this.burnVerify(password);

    if (!user || !valid) {
      await this.deps.limiter.recordFailure(email);
      throw new InvalidCredentialsError();
    }
    // A removed or deactivated member: same answer as a wrong password.
    if (!maySignIn(user)) {
      throw new InvalidCredentialsError();
    }

    await this.deps.limiter.reset(email);

    const token = randomBytes(32).toString("base64url");
    const expiresAt = new Date(
      this.deps.clock.now().getTime() + this.deps.sessionTtlSeconds * 1000,
    );
    await this.deps.sessions.create(
      { token, userId: user.id, tenantId: user.tenantId, expiresAt },
      this.deps.sessionTtlSeconds,
    );

    return { token, expiresAt, user: toPublicUser(user) };
  }

  async logout(token: string): Promise<void> {
    await this.deps.sessions.delete(token);
  }

  /**
   * Sliding expiry: a session in use is pushed back to a full TTL from now,
   * at most once per SESSION_RENEW_AFTER_SECONDS. A failed renewal never
   * fails the request (the session is still valid as it is).
   */
  private async renewIfDue(session: SessionRecord): Promise<void> {
    const now = this.deps.clock.now().getTime();
    const ttlMs = this.deps.sessionTtlSeconds * 1000;
    const renewAfterMs = (this.deps.sessionRenewAfterSeconds ?? SESSION_RENEW_AFTER_SECONDS) * 1000;
    if (session.expiresAt.getTime() - now > ttlMs - renewAfterMs) return;
    await this.deps.sessions
      .renew({ ...session, expiresAt: new Date(now + ttlMs) }, this.deps.sessionTtlSeconds)
      .catch(() => undefined);
  }

  async authenticate(token: string): Promise<AuthUser> {
    const session = await this.deps.sessions.get(token);
    if (!session) {
      throw new UnauthorizedError();
    }

    const user = await this.deps.users.findById(session.userId);
    if (!user || !maySignIn(user)) {
      throw new UnauthorizedError();
    }

    await this.renewIfDue(session);
    return toPublicUser(user);
  }
}
