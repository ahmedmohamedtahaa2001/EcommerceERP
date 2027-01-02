import { fireEvent, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

import type { HealthIssue, HealthOverviewResponse, ProviderOverview } from "../../../lib/api/integration-health";
import { I18nContext, translate } from "../../../lib/i18n";
import { formatDuration, ProviderMark } from "./bits";
import { FreshnessTable, IssueList, ProviderCard, SummaryTiles } from "./overview-parts";
import { lastDays } from "./SyncTrends";

const NOW = Date.now();
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const HOUR = 3_600_000;

function shopify(over: Partial<ProviderOverview> = {}): ProviderOverview {
  return {
    provider: "shopify",
    state: "attention",
    reasons: ["sync-partial"],
    connection: { state: "connected", identity: "je-x.myshopify.com", connectedSince: ago(90 * 24 * HOUR), lastCheckedAt: null, lastError: null },
    sync: { state: "partial", runId: "00000000-0000-4000-8000-000000000001", lastResultAt: ago(HOUR), lastSuccessAt: ago(5 * HOUR), failedSteps: ["products"], skippedSteps: ["order-status"], activeElapsedMs: null },
    history: { complete: false, readBackTo: ago(400 * 24 * HOUR) },
    pending: { editsWaiting: 0, editsFailed: 2, oldestWaitingEditAt: null, webhooksWaiting: null, webhooksDead: null, oldestWaitingWebhookAt: null, lastWebhookAt: null, failedImports: 0 },
    freshness: [
      { provider: "shopify", domain: "orders", step: "orders", lastSuccessAt: ago(HOUR), lastSuccessRunId: null, lastSuccessSource: "sync-run", lastAttemptAt: ago(HOUR), lastAttemptStatus: "success", lastAttemptError: null, sourceReadUpTo: ago(HOUR), ageMs: HOUR, targetMs: 2 * HOUR, level: "fresh", failureStreak: 0 },
      { provider: "shopify", domain: "products", step: "products", lastSuccessAt: ago(5 * HOUR), lastSuccessRunId: null, lastSuccessSource: "sync-run", lastAttemptAt: ago(HOUR), lastAttemptStatus: "failed", lastAttemptError: "Throttled", sourceReadUpTo: null, ageMs: 5 * HOUR, targetMs: 2 * HOUR, level: "late", failureStreak: 3 },
    ],
    ...over,
  };
}

function overview(providers: ProviderOverview[]): HealthOverviewResponse {
  return {
    checkedAt: new Date(NOW).toISOString(),
    summary: { integrations: 2, connected: 1, needingAttention: 1, activeRuns: 0, failedItems: null, oldestData: { provider: "shopify", domain: "products", ageMs: 5 * HOUR, level: "late" } },
    sync: { activeRun: null, lastCompletedRun: null, lastInterruption: null, inProgress: false, nextScheduledAt: null },
    providers,
    issues: [],
    visibility: { webhooks: false },
    windowDays: 30,
  };
}

function inLocale(locale: "ar" | "en", ui: ReactElement) {
  return render(
    <MemoryRouter>
      <I18nContext.Provider value={{ locale, setLocale: () => undefined }}>
        <div dir={locale === "ar" ? "rtl" : "ltr"}>{ui}</div>
      </I18nContext.Provider>
    </MemoryRouter>,
  );
}

describe("Health Center helpers", () => {
  const t = (key: string, params?: Record<string, string | number>) => translate("en", key, params);
  it("formats durations in words", () => {
    expect(formatDuration(45_000, t)).toBe("45 s");
    expect(formatDuration(12 * 60_000, t)).toBe("12 min");
    expect(formatDuration(65 * 60_000, t)).toBe("1 h 5 min");
    expect(formatDuration(50 * HOUR, t)).toBe("2 d 2 h");
    expect(formatDuration(null, t)).toBe("—");
  });
  it("builds a day range ending today", () => {
    expect(lastDays(7, new Date("2026-12-20T10:00:00"))).toEqual({ from: "2026-12-14", to: "2026-12-20" });
  });
});

describe("Health Center parts", () => {
  it("has a mark and a name for WhatsApp, and a mark for a provider it does not know", () => {
    inLocale("en", <><ProviderMark provider="whatsapp" /><ProviderMark provider={"new_one" as "whatsapp"} /></>);
    expect(screen.getByText("W")).toBeInTheDocument();
    expect(screen.getByText("?")).toBeInTheDocument();
    expect([translate("en", "health.provider.whatsapp"), translate("ar", "health.provider.whatsapp")]).toEqual(["WhatsApp", "واتساب (WhatsApp)"]);
  });

  it("shows connection and sync as two facts, and links to the details", () => {
    inLocale("en", <ProviderCard p={shopify()} />);
    expect(screen.getByText("Connected")).toBeInTheDocument();
    expect(screen.getByText("Partly succeeded")).toBeInTheDocument();
    expect(screen.getByText("Needs attention")).toBeInTheDocument();
    expect(screen.getAllByText("Products").length).toBeGreaterThan(0);
    expect(screen.getByRole("link", { name: "Shopify details" })).toHaveAttribute("href", "/integrations/health/shopify");
  });

  it("says a hidden count is hidden, never 0", () => {
    inLocale("en", <ProviderCard p={shopify()} />);
    expect(screen.getAllByText("Hidden").length).toBeGreaterThan(0);
    inLocale("en", <SummaryTiles data={overview([shopify()])} />);
    expect(screen.getAllByText("Hidden").length).toBeGreaterThan(1);
  });

  it("explains a link that is not set up instead of showing empty figures", () => {
    inLocale("en", <ProviderCard p={shopify({ provider: "bosta", state: "disconnected", connection: { state: "not-set-up", identity: null, connectedSince: null, lastCheckedAt: null, lastError: null }, freshness: [] })} />);
    expect(screen.getByText(/No Bosta account is linked yet/)).toBeInTheDocument();
  });

  it("lists freshness with streaks and errors, in Arabic too", () => {
    inLocale("en", <FreshnessTable rows={shopify().freshness} windowDays={30} />);
    expect(screen.getByText("Late")).toBeInTheDocument();
    expect(screen.getByText("Failed 3 times in a row")).toBeInTheDocument();
    expect(screen.getByText("Throttled")).toBeInTheDocument();
    inLocale("ar", <FreshnessTable rows={shopify().freshness} windowDays={30} />);
    expect(screen.getByText("متأخرة")).toBeInTheDocument();
    expect(screen.getByRole("table", { name: "حداثة البيانات" })).toBeInTheDocument();
  });

  it("shows an honest empty state with no issues, and offers only actions the role can take", () => {
    const onAction = vi.fn();
    inLocale("en", <IssueList issues={[]} onAction={onAction} canWrite canRun />);
    expect(screen.getByText("No open issues")).toBeInTheDocument();
    const issues: HealthIssue[] = [
      { id: "failed-edits:shopify", severity: "critical", provider: "shopify", category: "failed-edits", firstSeenAt: ago(HOUR), lastSeenAt: ago(HOUR), count: 2, domain: null, steps: [], runId: null, error: null, action: "retry-edits" },
      { id: "disconnected:shopify", severity: "critical", provider: "shopify", category: "disconnected", firstSeenAt: null, lastSeenAt: null, count: null, domain: null, steps: [], runId: null, error: null, action: "ask-platform-admin" },
    ];
    inLocale("en", <IssueList issues={issues} onAction={onAction} canWrite={false} canRun />);
    expect(screen.getByText("Edits that did not reach Shopify: 2")).toBeInTheDocument();
    // No retry button for a role without settings:write, and no fake button for the admin-only fix.
    expect(screen.queryByRole("button", { name: "Review edits" })).toBeNull();
    expect(screen.getByText("Retrying needs the settings permission.")).toBeInTheDocument();
    expect(screen.getByText("Only the platform admin can re-link the store.")).toBeInTheDocument();
  });

  it("an action button calls back with its issue", () => {
    const onAction = vi.fn();
    const issue: HealthIssue = { id: "sync-partial:shopify", severity: "warning", provider: "shopify", category: "sync-partial", firstSeenAt: null, lastSeenAt: ago(HOUR), count: null, domain: null, steps: ["products"], runId: "00000000-0000-4000-8000-000000000001", error: "Throttled", action: "open-run" };
    inLocale("ar", <IssueList issues={[issue]} onAction={onAction} canWrite canRun />);
    fireEvent.click(screen.getByRole("button", { name: "افتح التشغيل" }));
    expect(onAction).toHaveBeenCalledWith(issue);
  });
});
