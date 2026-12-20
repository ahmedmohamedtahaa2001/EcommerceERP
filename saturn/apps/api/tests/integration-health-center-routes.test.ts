import Fastify from "fastify";
import { describe, expect, it } from "vitest";

import { registerIntegrationHealthRoutes } from "../src/contexts/integration/health/routes";
import type { IntegrationHealthCenterService } from "../src/contexts/integration/health/center-service";
import type { IntegrationHealthService } from "../src/contexts/integration/health/service";

const TENANT = "00000000-0000-4000-8000-0000000000c7";

/**
 * The server, not the console, decides what each caller may see: every
 * Health Center route needs orders:read, and webhook counts need the
 * caller's own settings:write (an API key has no user for row security).
 */
describe("Integration Health Center routes: permissions on the server", () => {
  function appFor(scopes: string[]) {
    const seen: { tenant?: string; webhooks?: boolean } = {};
    const app = Fastify();
    registerIntegrationHealthRoutes(app, {
      health: { read: async () => ({}) } as unknown as IntegrationHealthService,
      center: {
        overview: async (tenant: string, webhooks: boolean) => {
          Object.assign(seen, { tenant, webhooks });
          return {};
        },
        runs: async () => ({ items: [], nextCursor: null }),
        run: async () => null,
        metrics: async () => ({}),
      } as unknown as IntegrationHealthCenterService,
      requestAuth: {
        authenticate: async () => ({ kind: "apiKey", apiKey: { id: "k", tenantId: TENANT, scopes } }),
      } as never,
    });
    return { app, seen };
  }

  it("refuses every Health Center route without orders:read", async () => {
    const { app } = appFor(["settings:read"]);
    for (const url of [
      "/v1/integrations/health/overview",
      "/v1/integrations/health/runs",
      "/v1/integrations/health/runs/00000000-0000-4000-8000-0000000000e7",
      "/v1/integrations/health/metrics",
    ]) {
      const res = await app.inject({ method: "GET", url });
      expect(res.statusCode, url).toBe(403);
    }
  });

  it("asks for webhook counts only when the caller itself holds settings:write", async () => {
    const reader = appFor(["orders:read"]);
    expect((await reader.app.inject({ method: "GET", url: "/v1/integrations/health/overview" })).statusCode).toBe(200);
    expect(reader.seen).toEqual({ tenant: TENANT, webhooks: false });

    const admin = appFor(["orders:read", "settings:write"]);
    await admin.app.inject({ method: "GET", url: "/v1/integrations/health/overview" });
    expect(admin.seen).toEqual({ tenant: TENANT, webhooks: true });
  });

  it("answers 404 for a run id that is not a uuid or not found", async () => {
    const { app } = appFor(["orders:read"]);
    expect((await app.inject({ method: "GET", url: "/v1/integrations/health/runs/not-a-uuid" })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: "/v1/integrations/health/runs/00000000-0000-4000-8000-0000000000e7" })).statusCode).toBe(404);
  });
});
