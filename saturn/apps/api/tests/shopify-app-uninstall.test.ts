import Fastify from "fastify";
import type { Pool } from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  parseTriggeredAt,
  uninstallDecision,
  type ShopifyAppLifecycle,
  type UninstallResult,
} from "../src/contexts/integration/integrations/shopify/app-lifecycle";
import { registerShopifyRoutes } from "../src/contexts/integration/integrations/shopify/routes";
import type { ShopifyService } from "../src/contexts/integration/integrations/shopify/service";
import { appWebhookUrl, ShopifyWebhookRegistrar } from "../src/contexts/integration/integrations/shopify/webhook-registration";
import { SyncScheduler } from "../src/contexts/integration/sync/scheduler";
import type { SyncService } from "../src/contexts/integration/sync/sync-service";

const TENANT = "00000000-0000-4000-8000-0000000000d1";
const T = (iso: string) => new Date(iso);

describe("uninstallDecision", () => {
  const installed = { active: true, uninstalledAt: null, linkedAt: T("2026-12-01T10:00:00Z") };

  it("switches an installed link off", () => {
    expect(uninstallDecision(installed, T("2026-12-19T10:00:00Z"))).toBe("uninstall");
  });

  it("a duplicate delivery changes nothing", () => {
    const off = { active: false, uninstalledAt: T("2026-12-19T10:00:00Z"), linkedAt: installed.linkedAt };
    expect(uninstallDecision(off, T("2026-12-19T10:00:00Z"))).toBe("already-uninstalled");
    expect(uninstallDecision(off, null)).toBe("already-uninstalled");
  });

  it("a late delivery from before the store was re-linked never switches off the new install", () => {
    const reinstalled = { active: true, uninstalledAt: null, linkedAt: T("2026-12-19T12:00:00Z") };
    expect(uninstallDecision(reinstalled, T("2026-12-19T10:00:00Z"))).toBe("stale");
    // An uninstall after the re-link is real.
    expect(uninstallDecision(reinstalled, T("2026-12-19T13:00:00Z"))).toBe("uninstall");
  });

  it("without a trigger time, trusts the delivery (switching off is the safe side)", () => {
    expect(uninstallDecision(installed, null)).toBe("uninstall");
  });

  it("a link the super admin paused still records the uninstall (tokens are dropped)", () => {
    expect(uninstallDecision({ active: false, uninstalledAt: null, linkedAt: null }, null)).toBe("uninstall");
  });
});

describe("parseTriggeredAt", () => {
  it("reads Shopify's RFC 3339 time with nanoseconds", () => {
    expect(parseTriggeredAt("2026-03-30T14:30:00.123456789Z")?.toISOString()).toBe("2026-03-30T14:30:00.123Z");
    expect(parseTriggeredAt("2026-03-30T14:30:00Z")?.toISOString()).toBe("2026-03-30T14:30:00.000Z");
    expect(parseTriggeredAt("2026-03-30T16:30:00.5+02:00")?.toISOString()).toBe("2026-03-30T14:30:00.500Z");
  });

  it("returns null for a missing or unreadable header", () => {
    expect(parseTriggeredAt(undefined)).toBeNull();
    expect(parseTriggeredAt("")).toBeNull();
    expect(parseTriggeredAt("yesterday")).toBeNull();
    expect(parseTriggeredAt("1712345678")).toBeNull();
  });
});

describe("POST /v1/webhooks/shopify/:tenantId/app", () => {
  function appWith(
    check: "ok" | "not-connected" | "bad-signature",
    result: UninstallResult = { decision: "uninstall", editsHeld: 2 },
  ) {
    const app = Fastify();
    const uninstalled: Array<{ tenantId: string; at: Date | null }> = [];
    const callbacks: string[] = [];
    const audits: Array<{ action: string; after: unknown }> = [];
    const service = { verifyLifecycleWebhook: async () => check } as unknown as ShopifyService;
    const lifecycle: Pick<ShopifyAppLifecycle, "uninstalled"> = {
      uninstalled: async (tenantId, at) => {
        uninstalled.push({ tenantId, at });
        return result;
      },
    };
    registerShopifyRoutes(app, {
      service,
      requestAuth: (async () => null) as never,
      audit: { record: async (entry: { action: string; after: unknown }) => void audits.push(entry) } as never,
      lifecycle,
      onUninstalled: (tenantId) => callbacks.push(tenantId),
    });
    return { app, uninstalled, callbacks, audits };
  }
  const post = (app: ReturnType<typeof Fastify>, headers: Record<string, string> = {}, tenant = TENANT) =>
    app.inject({
      method: "POST",
      url: `/v1/webhooks/shopify/${tenant}/app`,
      headers: {
        "x-shopify-topic": "app/uninstalled",
        "x-shopify-triggered-at": "2026-12-19T10:00:00.123456789Z",
        "x-shopify-webhook-id": "delivery-1",
        ...headers,
      },
      payload: { id: 1, domain: "x.myshopify.com" },
    });

  it("switches the link off, drops waiting syncs and audits it", async () => {
    const { app, uninstalled, callbacks, audits } = appWith("ok");
    const res = await post(app);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, decision: "uninstall" });
    expect(uninstalled).toEqual([{ tenantId: TENANT, at: T("2026-12-19T10:00:00.123Z") }]);
    expect(callbacks).toEqual([TENANT]);
    expect(audits[0]).toMatchObject({
      action: "shopify.app_uninstalled",
      after: { decision: "uninstall", editsHeld: 2, deliveryId: "delivery-1" },
    });
  });

  it("answers a duplicate with 200 and changes nothing else", async () => {
    const { app, callbacks, audits } = appWith("ok", { decision: "already-uninstalled", editsHeld: 0 });
    const res = await post(app);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, decision: "already-uninstalled" });
    expect(callbacks).toEqual([]);
    expect(audits[0]?.action).toBe("shopify.app_uninstalled_ignored");
  });

  it("ignores a late delivery from an earlier install", async () => {
    const { app, callbacks } = appWith("ok", { decision: "stale", editsHeld: 0 });
    expect((await post(app)).json()).toEqual({ ok: true, decision: "stale" });
    expect(callbacks).toEqual([]);
  });

  it("refuses a bad signature before touching the link", async () => {
    const { app, uninstalled, callbacks } = appWith("bad-signature");
    expect((await post(app)).statusCode).toBe(401);
    expect(uninstalled).toEqual([]);
    expect(callbacks).toEqual([]);
  });

  it("answers 404 for a business with no store link, or a malformed id", async () => {
    const { app, uninstalled } = appWith("not-connected");
    expect((await post(app)).statusCode).toBe(404);
    expect((await post(app, {}, "not-a-uuid")).statusCode).toBe(404);
    expect(uninstalled).toEqual([]);
  });

  it("acknowledges other topics on this address without acting", async () => {
    const { app, uninstalled } = appWith("ok");
    const res = await post(app, { "x-shopify-topic": "app/scopes_update" });
    expect(res.json()).toEqual({ ok: true, ignored: "app/scopes_update" });
    expect(uninstalled).toEqual([]);
  });
});

describe("app/uninstalled subscription (registrar)", () => {
  function fakeShopify() {
    const subs: Array<{ id: string; topic: string; uri: string }> = [];
    const queries: string[] = [];
    let n = 0;
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      const { query, variables } = JSON.parse(String(init.body)) as { query: string; variables: Record<string, string> };
      queries.push(query);
      const topic = /APP_UNINSTALLED/.test(query) ? "APP_UNINSTALLED" : "ORDERS_CREATE";
      let data: unknown;
      if (query.includes("webhookSubscriptionCreate")) {
        subs.push({ id: `gid://${++n}`, topic, uri: variables.url! });
        data = { webhookSubscriptionCreate: { webhookSubscription: { id: "x" }, userErrors: [] } };
      } else if (query.includes("webhookSubscriptionDelete")) {
        subs.splice(subs.findIndex((s) => s.id === variables.id), 1);
        data = { webhookSubscriptionDelete: { deletedWebhookSubscriptionId: variables.id, userErrors: [] } };
      } else {
        data = { webhookSubscriptions: { nodes: subs.filter((s) => s.topic === topic) } };
      }
      return new Response(JSON.stringify({ data }), { status: 200 });
    }) as unknown as typeof fetch;
    return { registrar: new ShopifyWebhookRegistrar({ getAccessToken: async () => "t" }, fetchImpl), subs, queries };
  }
  const url = appWebhookUrl("https://saturn.example.com/", TENANT);

  it("points at the business's app address", () => {
    expect(url).toBe(`https://saturn.example.com/v1/webhooks/shopify/${TENANT}/app`);
  });

  it("subscribes once with `uri`, and removes only its own subscription", async () => {
    const { registrar, subs, queries } = fakeShopify();
    expect(await registrar.ensureUninstallWebhook(TENANT, "x.myshopify.com", url)).toEqual({ registered: true, error: null });
    expect(await registrar.ensureUninstallWebhook(TENANT, "x.myshopify.com", url)).toEqual({ registered: true, error: null });
    expect(subs).toEqual([{ id: "gid://1", topic: "APP_UNINSTALLED", uri: url }]);
    expect(queries.filter((q) => q.includes("webhookSubscriptionCreate"))[0]).toContain("uri: $url");
    await registrar.ensureOrderWebhook(TENANT, "x.myshopify.com", "https://saturn.example.com/orders");
    expect(await registrar.removeUninstallWebhook(TENANT, "x.myshopify.com", url)).toBe(1);
    expect(subs.map((s) => s.topic)).toEqual(["ORDERS_CREATE"]);
  });

  it("refuses a non-https address", async () => {
    const { registrar } = fakeShopify();
    expect((await registrar.ensureUninstallWebhook(TENANT, "x.myshopify.com", "http://localhost/app")).registered).toBe(false);
  });
});

describe("scheduler after an uninstall", () => {
  let runs: string[];
  let release: (() => void) | null;
  let sync: SyncService;

  beforeEach(() => {
    vi.useFakeTimers();
    runs = [];
    release = null;
    sync = {
      run: vi.fn(async (tenantId: string) => {
        runs.push(tenantId);
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return { status: "success", durationMs: 1 };
      }),
      lastFinishedAt: vi.fn(async () => null),
      syncableTenants: vi.fn(async () => []),
      historyPendingTenants: vi.fn(async () => []),
    } as unknown as SyncService;
  });
  afterEach(() => vi.useRealTimers());

  const scheduler = () =>
    new SyncScheduler(sync, { query: vi.fn(async () => ({ rows: [] })) } as unknown as Pool, {
      autoSync: true,
      intervalMinutes: 0,
      debounceSeconds: 20,
      minGapSeconds: 60,
    });

  it("drops a waiting sync request", async () => {
    const s = scheduler();
    s.requestSoon(TENANT, null, ["products"]);
    s.forget(TENANT);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(runs).toEqual([]);
  });

  it("drops the follow-up a running sync would have started; other businesses keep theirs", async () => {
    const other = "00000000-0000-4000-8000-0000000000d2";
    const s = scheduler();
    s.requestSoon(TENANT, null);
    await vi.advanceTimersByTimeAsync(21_000);
    expect(runs).toEqual([TENANT]);
    s.requestSoon(TENANT, null, ["stock"]); // arrives while running: queued as follow-up
    s.forget(TENANT);
    const firstRelease = release;
    firstRelease?.();
    s.requestSoon(other, null);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(runs).toEqual([TENANT, other]);
    release?.();
  });
});
