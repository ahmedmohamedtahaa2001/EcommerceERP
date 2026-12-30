import { createHash } from "node:crypto";

import type { AccessPolicy } from "@saturn/domain";
import type { Clock } from "@saturn/shared";
import type { Pool } from "pg";

import {
  InvalidCredentialsError,
  RateLimitedError,
  UnauthorizedError,
} from "../../contexts/platform/auth/errors";
import type { AuthProvider, LoginResult } from "../../contexts/platform/auth/service";
import type { AuthUser, RateLimiter } from "../../contexts/platform/auth/types";
import type { SupabaseSettings } from "./config";

/** The organization, role and database permissions of a staff user. */
export interface StaffProfile {
  userId: string;
  email: string;
  fullName: string | null;
  orgId: string;
  roleName: string;
  permissions: string[];
  accessPolicy?: AccessPolicy;
}

export interface ProfileLoader {
  /** Returns null when the user has no active membership. */
  load(userId: string, email: string): Promise<StaffProfile | null>;
}

/** Reads `memberships` → `roles` → `role_permissions` in the service context. */
export class PgProfileLoader implements ProfileLoader {
  constructor(private readonly pool: Pool) {}

  async load(userId: string, email: string): Promise<StaffProfile | null> {
    const { rows } = await this.pool.query<{
      organization_id: string;
      full_name: string | null;
      role_name: string;
      permissions: string[];
      access_policy: AccessPolicy;
    }>(
      `select m.organization_id, u.full_name, m.role as role_name,
              (select o.access_policy from organizations o where o.id = m.organization_id) as access_policy,
              coalesce(array_agg(rp.permission_key order by rp.permission_key)
                       filter (where rp.permission_key is not null), '{}') as permissions
         from memberships m
         join users u on u.id = m.user_id
         join roles r on r.organization_id = m.organization_id and r.name = m.role
         left join role_permissions rp on rp.role_id = r.id
        where m.user_id = $1 and m.active
        group by m.organization_id, u.full_name, m.role`,
      [userId],
    );
    const row = rows[0];
    if (!row) {
      return null;
    }
    return {
      userId,
      email,
      fullName: row.full_name,
      orgId: row.organization_id,
      roleName: row.role_name,
      permissions: row.permissions,
      accessPolicy: row.access_policy,
    };
  }
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface SupabaseAuthDeps {
  settings: Pick<SupabaseSettings, "url" | "publishableKey">;
  profiles: ProfileLoader;
  limiter: RateLimiter;
  clock: Clock;
  fetch?: FetchLike;
  /** How long a verified token is trusted without asking Supabase again. */
  verifyCacheSeconds?: number;
}

interface TokenResponse {
  access_token: string;
  expires_in: number;
  refresh_token?: string;
  user: { id: string; email: string };
}

interface CachedToken {
  user: { id: string; email: string };
  until: number;
}

const MAX_CACHE_ENTRIES = 5000;

function tokenKey(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function toAuthUser(profile: StaffProfile): AuthUser {
  return {
    id: profile.userId,
    email: profile.email,
    fullName: profile.fullName,
    tenantId: profile.orgId,
    // Legacy role field: Supabase roles are per organization and are not
    // saturn `Role`s. Guards use `permissions` instead.
    role: null,
    permissions: profile.permissions,
    ...(profile.accessPolicy ? { accessPolicy: profile.accessPolicy } : {}),
  };
}

/**
 * Staff authentication against Supabase Auth. Tokens are Supabase access
 * tokens; each is verified by Supabase itself (`GET /auth/v1/user`), never by
 * trusting the token's payload, then cached briefly by its SHA-256.
 */
export class SupabaseAuthService implements AuthProvider {
  private readonly fetch: FetchLike;
  private readonly cacheMs: number;
  private readonly cache = new Map<string, CachedToken>();

  constructor(private readonly deps: SupabaseAuthDeps) {
    this.fetch = deps.fetch ?? ((input, init) => fetch(input, init));
    this.cacheMs = (deps.verifyCacheSeconds ?? 60) * 1000;
  }

  async login(rawEmail: string, password: string): Promise<LoginResult> {
    const email = rawEmail.trim().toLowerCase();
    const retryAfter = await this.deps.limiter.blockedFor(email);
    if (retryAfter > 0) {
      throw new RateLimitedError(retryAfter);
    }

    const res = await this.fetch(
      `${this.deps.settings.url}/auth/v1/token?grant_type=password`,
      {
        method: "POST",
        headers: {
          apikey: this.deps.settings.publishableKey,
          "content-type": "application/json",
        },
        body: JSON.stringify({ email, password }),
      },
    );
    if (res.status === 400 || res.status === 401) {
      await this.deps.limiter.recordFailure(email);
      throw new InvalidCredentialsError();
    }
    if (!res.ok) {
      throw new Error(`Supabase Auth login failed with status ${res.status}`);
    }
    const body = (await res.json()) as TokenResponse;

    const profile = await this.deps.profiles.load(body.user.id, body.user.email);
    // No organization or deactivated: same answer as a wrong password.
    if (!profile) {
      throw new InvalidCredentialsError();
    }
    await this.deps.limiter.reset(email);
    return this.session(body, profile);
  }

  /**
   * A new access token from a refresh token (Supabase rotates it: the old one
   * stops working shortly after). A refused token, or a member who was removed
   * or deactivated meanwhile, ends the session.
   */
  async refresh(refreshToken: string): Promise<LoginResult> {
    if (refreshToken.trim() === "") throw new UnauthorizedError();
    const res = await this.fetch(
      `${this.deps.settings.url}/auth/v1/token?grant_type=refresh_token`,
      {
        method: "POST",
        headers: {
          apikey: this.deps.settings.publishableKey,
          "content-type": "application/json",
        },
        body: JSON.stringify({ refresh_token: refreshToken }),
      },
    );
    if (res.status === 400 || res.status === 401 || res.status === 403) {
      throw new UnauthorizedError();
    }
    if (!res.ok) {
      // An outage is not a refused session: the client keeps it and retries.
      throw new Error(`Supabase Auth refresh failed with status ${res.status}`);
    }
    const body = (await res.json()) as TokenResponse;
    const profile = await this.deps.profiles.load(body.user.id, body.user.email);
    if (!profile) throw new UnauthorizedError();
    return this.session(body, profile);
  }

  private session(body: TokenResponse, profile: StaffProfile): LoginResult {
    const now = this.deps.clock.now().getTime();
    this.remember(body.access_token, body.user, now);
    return {
      token: body.access_token,
      expiresAt: new Date(now + body.expires_in * 1000),
      user: toAuthUser(profile),
      ...(typeof body.refresh_token === "string" && body.refresh_token !== ""
        ? { refreshToken: body.refresh_token }
        : {}),
    };
  }

  async logout(token: string): Promise<void> {
    this.cache.delete(tokenKey(token));
    // Best effort: end this session only. Without a scope Supabase signs the
    // person out on every device.
    await this.fetch(`${this.deps.settings.url}/auth/v1/logout?scope=local`, {
      method: "POST",
      headers: {
        apikey: this.deps.settings.publishableKey,
        authorization: `Bearer ${token}`,
      },
    }).catch(() => undefined);
  }

  async authenticate(token: string): Promise<AuthUser> {
    const identity = await this.verify(token);
    if (!identity) {
      throw new UnauthorizedError();
    }
    // The profile is read on every request so a role change or deactivation
    // applies immediately, not when the token expires.
    const profile = await this.deps.profiles.load(identity.id, identity.email);
    if (!profile) {
      throw new UnauthorizedError();
    }
    return toAuthUser(profile);
  }

  /** The Supabase user behind `token`, or null when Supabase rejects it. */
  async verify(token: string): Promise<{ id: string; email: string } | null> {
    const now = this.deps.clock.now().getTime();
    const key = tokenKey(token);
    const hit = this.cache.get(key);
    if (hit && hit.until > now) {
      return hit.user;
    }
    this.cache.delete(key);

    const res = await this.fetch(`${this.deps.settings.url}/auth/v1/user`, {
      headers: {
        apikey: this.deps.settings.publishableKey,
        authorization: `Bearer ${token}`,
      },
    });
    if (res.status === 401 || res.status === 403) {
      return null;
    }
    if (!res.ok) {
      throw new Error(`Supabase Auth verify failed with status ${res.status}`);
    }
    const user = (await res.json()) as { id: string; email: string };
    this.remember(token, user, now);
    return { id: user.id, email: user.email };
  }

  private remember(
    token: string,
    user: { id: string; email: string },
    now: number,
  ): void {
    if (this.cache.size >= MAX_CACHE_ENTRIES) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) {
        this.cache.delete(oldest);
      }
    }
    this.cache.set(tokenKey(token), {
      user: { id: user.id, email: user.email },
      until: now + this.cacheMs,
    });
  }
}
