// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { apiFetch } from "../api/client";
import { getToken, logout } from "./store";

const KEY = "saturn.session";
const user = { id: "u1", email: "a@example.com", fullName: null, tenantId: "t1", role: "owner", permissions: [] };

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": status >= 400 ? "application/problem+json" : "application/json" },
  });
const refused = () => json(401, { title: "Unauthorized", status: 401 });

function store(session: Record<string, unknown>): void {
  window.localStorage.setItem(KEY, JSON.stringify(session));
}

function authOf(init: RequestInit | undefined): string | undefined {
  return (init?.headers as Record<string, string> | undefined)?.authorization;
}

describe("session renewal (lib/auth/store + api client)", () => {
  beforeEach(() => {
    window.localStorage.clear();
    // On /login the 401 handler clears the session without navigating (jsdom has no navigation).
    window.history.pushState({}, "", "/login");
  });
  afterEach(() => vi.unstubAllGlobals());

  it("requests refused together share ONE renewal, then each is sent again with the new token", async () => {
    store({ token: "old", refreshToken: "rt-1", user });
    let refreshCalls = 0;
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/v1/auth/refresh")) {
        refreshCalls += 1;
        await new Promise((r) => setTimeout(r, 10));
        return json(200, { token: "new", refreshToken: "rt-2", expiresAt: "2030-01-01T00:00:00Z", user });
      }
      return authOf(init) === "Bearer new" ? json(200, { ok: true }) : refused();
    });
    vi.stubGlobal("fetch", fetchMock);

    const results = await Promise.all([apiFetch("/v1/orders"), apiFetch("/v1/customers"), apiFetch("/v1/products")]);

    expect(results).toEqual([{ ok: true }, { ok: true }, { ok: true }]);
    expect(refreshCalls).toBe(1);
    expect(JSON.parse(window.localStorage.getItem(KEY)!)).toMatchObject({ token: "new", refreshToken: "rt-2" });
  });

  it("a refused renewal ends the session, without looping", async () => {
    store({ token: "old", refreshToken: "rt-revoked", user });
    const fetchMock = vi.fn(async () => refused());
    vi.stubGlobal("fetch", fetchMock);

    await expect(apiFetch("/v1/orders")).rejects.toMatchObject({ status: 401 });
    expect(fetchMock).toHaveBeenCalledTimes(2); // the request + one renewal attempt
    expect(getToken()).toBeNull();
  });

  it("a local session (no refresh token) that the server refuses is cleared, with no renewal call", async () => {
    store({ token: "old", user });
    const fetchMock = vi.fn(async () => refused());
    vi.stubGlobal("fetch", fetchMock);

    await expect(apiFetch("/v1/orders")).rejects.toMatchObject({ status: 401 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(getToken()).toBeNull();
  });

  it("a renewal that cannot reach the server keeps the session (network blip, deploy)", async () => {
    store({ token: "old", refreshToken: "rt-1", user });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.endsWith("/v1/auth/refresh")) throw new TypeError("Failed to fetch");
        return refused();
      }),
    );

    await expect(apiFetch("/v1/orders")).rejects.toMatchObject({ status: 401 });
    expect(getToken()).toBe("old");
  });

  it("a network error on a normal request never signs out", async () => {
    store({ token: "old", user });
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    await expect(apiFetch("/v1/orders")).rejects.toMatchObject({ status: 0 });
    expect(getToken()).toBe("old");
  });

  it("a late 401 for a token replaced meanwhile (signed in again in another tab) keeps the new session", async () => {
    store({ token: "old", user });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        if (authOf(init) === "Bearer old") {
          store({ token: "fresh", user }); // the other tab signs in while this request is out
          return refused();
        }
        return json(200, { ok: true });
      }),
    );

    await expect(apiFetch("/v1/orders")).resolves.toEqual({ ok: true });
    expect(getToken()).toBe("fresh");
  });

  it("logout tells the server while the token is still attached, then clears it", async () => {
    store({ token: "tok", user });
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);

    await logout();

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/\/v1\/auth\/logout$/);
    expect(authOf(init)).toBe("Bearer tok");
    expect(getToken()).toBeNull();
  });
});
