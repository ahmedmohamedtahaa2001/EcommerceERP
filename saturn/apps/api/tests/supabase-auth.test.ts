import { describe, expect, it } from "vitest";

import {
  InvalidCredentialsError,
  RateLimitedError,
  UnauthorizedError,
} from "../src/contexts/platform/auth/errors";
import type { RateLimiter } from "../src/contexts/platform/auth/types";
import {
  SupabaseAuthService,
  type FetchLike,
  type ProfileLoader,
  type StaffProfile,
} from "../src/infrastructure/supabase/auth";

const USER = "11111111-1111-4111-8111-111111111111";
const ORG = "22222222-2222-4222-8222-222222222222";
const SETTINGS = { url: "https://ref.supabase.co", publishableKey: "pk_test" };

const profile: StaffProfile = {
  userId: USER,
  email: "staff@example.com",
  fullName: "Staff",
  orgId: ORG,
  roleName: "warehouse_staff",
  permissions: ["inventory:adjust", "inventory:read"],
};

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

class MemoryLimiter implements RateLimiter {
  failures = new Map<string, number>();
  blocked = 0;
  async blockedFor() {
    return this.blocked;
  }
  async recordFailure(key: string) {
    this.failures.set(key, (this.failures.get(key) ?? 0) + 1);
  }
  async reset(key: string) {
    this.failures.delete(key);
  }
}

function setup(opts: {
  fetch: FetchLike;
  profile?: StaffProfile | null;
  now?: () => number;
}) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const limiter = new MemoryLimiter();
  let t = 1_000_000;
  const profiles: ProfileLoader = {
    load: async () => (opts.profile === undefined ? profile : opts.profile),
  };
  const service = new SupabaseAuthService({
    settings: SETTINGS,
    profiles,
    limiter,
    clock: { now: () => new Date(opts.now ? opts.now() : t) },
    fetch: async (url, init) => {
      calls.push({ url, ...(init ? { init } : {}) });
      return opts.fetch(url, init);
    },
  });
  return { service, calls, limiter, advance: (ms: number) => (t += ms) };
}

describe("SupabaseAuthService.login", () => {
  it("returns the Supabase access token and the staff profile", async () => {
    const { service, calls } = setup({
      fetch: async () =>
        json(200, {
          access_token: "jwt-1",
          expires_in: 3600,
          user: { id: USER, email: "staff@example.com" },
        }),
    });
    const result = await service.login(" Staff@Example.com ", "pw");
    expect(result.token).toBe("jwt-1");
    expect(result.user).toMatchObject({
      id: USER,
      tenantId: ORG,
      permissions: profile.permissions,
    });
    expect(calls[0]!.url).toBe(
      "https://ref.supabase.co/auth/v1/token?grant_type=password",
    );
    expect(JSON.parse(String(calls[0]!.init!.body))).toEqual({
      email: "staff@example.com",
      password: "pw",
    });
    expect((calls[0]!.init!.headers as Record<string, string>).apikey).toBe(
      "pk_test",
    );
  });

  it("a wrong password is a generic error and counts as a failure", async () => {
    const { service, limiter } = setup({
      fetch: async () => json(400, { error: "invalid_grant" }),
    });
    await expect(service.login("a@example.com", "x")).rejects.toBeInstanceOf(
      InvalidCredentialsError,
    );
    expect(limiter.failures.get("a@example.com")).toBe(1);
  });

  it("a user with no active organization row gets the same generic error", async () => {
    const { service } = setup({
      profile: null,
      fetch: async () =>
        json(200, {
          access_token: "jwt",
          expires_in: 60,
          user: { id: USER, email: "a@example.com" },
        }),
    });
    await expect(service.login("a@example.com", "pw")).rejects.toBeInstanceOf(
      InvalidCredentialsError,
    );
  });

  it("respects the rate limiter before calling Supabase", async () => {
    const { service, calls, limiter } = setup({ fetch: async () => json(200, {}) });
    limiter.blocked = 30;
    await expect(service.login("a@example.com", "pw")).rejects.toBeInstanceOf(
      RateLimitedError,
    );
    expect(calls).toHaveLength(0);
  });

  it("a Supabase outage is not reported as bad credentials", async () => {
    const { service } = setup({ fetch: async () => json(503, {}) });
    await expect(service.login("a@example.com", "pw")).rejects.toThrow(/503/);
  });
});

describe("SupabaseAuthService.refresh", () => {
  it("login hands back the refresh token so the session can be renewed", async () => {
    const { service } = setup({
      fetch: async () =>
        json(200, {
          access_token: "jwt-1",
          refresh_token: "rt-1",
          expires_in: 3600,
          user: { id: USER, email: "staff@example.com" },
        }),
    });
    const result = await service.login("staff@example.com", "pw");
    expect(result.refreshToken).toBe("rt-1");
  });

  it("trades a refresh token for a new access token and a rotated refresh token", async () => {
    const { service, calls } = setup({
      fetch: async () =>
        json(200, {
          access_token: "jwt-2",
          refresh_token: "rt-2",
          expires_in: 3600,
          user: { id: USER, email: "staff@example.com" },
        }),
    });
    const result = await service.refresh("rt-1");
    expect(result).toMatchObject({ token: "jwt-2", refreshToken: "rt-2", user: { id: USER } });
    expect(calls[0]!.url).toBe("https://ref.supabase.co/auth/v1/token?grant_type=refresh_token");
    expect(JSON.parse(String(calls[0]!.init!.body))).toEqual({ refresh_token: "rt-1" });
    // The new access token is trusted right away (no extra round trip).
    await expect(service.authenticate("jwt-2")).resolves.toMatchObject({ id: USER });
    expect(calls).toHaveLength(1);
  });

  it("a revoked or reused refresh token ends the session", async () => {
    const { service } = setup({ fetch: async () => json(400, { error: "invalid_grant" }) });
    await expect(service.refresh("rt-old")).rejects.toBeInstanceOf(UnauthorizedError);
  });

  it("a member removed meanwhile cannot renew", async () => {
    const { service } = setup({
      profile: null,
      fetch: async () =>
        json(200, { access_token: "jwt", refresh_token: "rt", expires_in: 60, user: { id: USER, email: "a@example.com" } }),
    });
    await expect(service.refresh("rt")).rejects.toBeInstanceOf(UnauthorizedError);
  });

  it("a Supabase outage is not a refused session", async () => {
    const { service } = setup({ fetch: async () => json(503, {}) });
    const error = await service.refresh("rt").catch((e: unknown) => e);
    expect(error).not.toBeInstanceOf(UnauthorizedError);
    expect(String(error)).toMatch(/503/);
  });

  it("an empty refresh token is refused without calling Supabase", async () => {
    const { service, calls } = setup({ fetch: async () => json(200, {}) });
    await expect(service.refresh(" ")).rejects.toBeInstanceOf(UnauthorizedError);
    expect(calls).toHaveLength(0);
  });
});

describe("SupabaseAuthService.authenticate", () => {
  it("asks Supabase to verify the token, then caches it briefly", async () => {
    const { service, calls, advance } = setup({
      fetch: async () => json(200, { id: USER, email: "staff@example.com" }),
    });
    await service.authenticate("jwt-1");
    await service.authenticate("jwt-1");
    expect(calls.filter((c) => c.url.endsWith("/auth/v1/user"))).toHaveLength(1);
    expect(
      (calls[0]!.init!.headers as Record<string, string>).authorization,
    ).toBe("Bearer jwt-1");
    advance(61_000);
    await service.authenticate("jwt-1");
    expect(calls.filter((c) => c.url.endsWith("/auth/v1/user"))).toHaveLength(2);
  });

  it("rejects a token Supabase does not accept", async () => {
    const { service } = setup({ fetch: async () => json(401, {}) });
    await expect(service.authenticate("forged")).rejects.toBeInstanceOf(
      UnauthorizedError,
    );
  });

  it("rejects a valid token when the user was deactivated", async () => {
    const { service } = setup({
      profile: null,
      fetch: async () => json(200, { id: USER, email: "a@example.com" }),
    });
    await expect(service.authenticate("jwt")).rejects.toBeInstanceOf(
      UnauthorizedError,
    );
  });

  it("logout drops the cached token", async () => {
    const { service, calls } = setup({
      fetch: async (url) =>
        url.endsWith("/logout")
          ? new Response(null, { status: 204 })
          : json(200, { id: USER, email: "a@example.com" }),
    });
    await service.authenticate("jwt");
    await service.logout("jwt");
    await service.authenticate("jwt");
    expect(calls.filter((c) => c.url.endsWith("/auth/v1/user"))).toHaveLength(2);
  });
});
