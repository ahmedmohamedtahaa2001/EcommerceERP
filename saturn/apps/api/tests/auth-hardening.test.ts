import { describe, expect, it, vi } from "vitest";

import { InvalidCredentialsError } from "../src/contexts/platform/auth/errors";
import { AuthService } from "../src/contexts/platform/auth/service";
import { SESSION_TTL_SECONDS } from "../src/contexts/platform/auth/types";
import { FakeClock, FakeDirectory, FakeHasher, FakeLoginLimiter, FakeSessions, ownerUser } from "./fakes";

describe("login hardening", () => {
  it("checks a password hash even for an unknown email (no timing tell)", async () => {
    const clock = new FakeClock();
    const hasher = new FakeHasher();
    const verify = vi.spyOn(hasher, "verify");
    const auth = new AuthService({
      users: new FakeDirectory([ownerUser]),
      passwords: hasher,
      sessions: new FakeSessions(clock),
      limiter: new FakeLoginLimiter(clock),
      clock,
      sessionTtlSeconds: SESSION_TTL_SECONDS,
    });
    await expect(auth.login("nobody@example.com", "guess")).rejects.toBeInstanceOf(InvalidCredentialsError);
    expect(verify).toHaveBeenCalledTimes(1);
  });
});

describe("FakeSessions.deleteAllForUser", () => {
  it("ends only that user's sessions", async () => {
    const clock = new FakeClock();
    const sessions = new FakeSessions(clock);
    const expiresAt = new Date(clock.now().getTime() + 60_000);
    await sessions.create({ token: "a", userId: "u1", tenantId: null, expiresAt });
    await sessions.create({ token: "b", userId: "u1", tenantId: null, expiresAt });
    await sessions.create({ token: "c", userId: "u2", tenantId: null, expiresAt });
    await sessions.deleteAllForUser("u1");
    expect(await sessions.get("a")).toBeNull();
    expect(await sessions.get("b")).toBeNull();
    expect(await sessions.get("c")).not.toBeNull();
  });
});
