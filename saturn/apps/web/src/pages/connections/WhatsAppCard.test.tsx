import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "../../components/ui";
import * as connections from "../../lib/api/connections";
import * as api from "../../lib/api/whatsapp";
import type { LiveState, WhatsAppLive, WhatsAppProvider, WhatsAppStatus } from "../../lib/api/whatsapp";
import { I18nContext, translate } from "../../lib/i18n";
import { ConnectionsPage } from "./ConnectionsPage";
import { TemplatesCard } from "./TemplatesCard";
import { WhatsAppCard } from "./WhatsAppCard";

vi.mock("../../lib/api/whatsapp", async (original) => ({
  ...(await original<typeof api>()),
  getWhatsAppStatus: vi.fn(), chooseWhatsAppProvider: vi.fn(), checkWhatsApp: vi.fn(), startWhatsAppSession: vi.fn(), stopWhatsAppSession: vi.fn(), getWhatsAppQr: vi.fn(),
}));
vi.mock("../../lib/api/connections", async (original) => ({
  ...(await original<typeof connections>()),
  getTemplates: vi.fn(), listProviders: vi.fn(), listConnections: vi.fn(), listChannelImports: vi.fn(), createConnection: vi.fn(),
}));
const m = vi.mocked(api);
const c = vi.mocked(connections);

const PNG = "data:image/png;base64,aGVsbG8=";
const live = (state: LiveState, more: Partial<WhatsAppLive> = {}): WhatsAppLive =>
  ({ state, problems: [], detail: null, identity: null, facts: {}, checkedAt: new Date().toISOString(), since: new Date().toISOString(), ...more });
function status(more: { choice?: WhatsAppProvider | null; active?: WhatsAppProvider | null; meta?: WhatsAppLive | null | "none"; openwa?: WhatsAppLive | null | "none"; outbox?: WhatsAppStatus["outbox"] } = {}): WhatsAppStatus {
  const { choice = null, active = "whatsapp_cloud", meta = live("ready", { identity: "Shop · +201000000001" }), openwa = live("ready", { identity: "+201000000002" }), outbox = { waiting: 0, failed: 0, uncertain: 0 } } = more;
  const shared = { safeRepeat: false, media: ["image"], maxText: 4096, maxCaption: 1024, gapMs: 0 };
  return {
    choice, active, outbox,
    providers: [
      { id: "whatsapp_cloud", connectionId: meta === "none" ? null : "c1", live: meta === "none" ? null : meta, capabilities: { ...shared, templates: true, choices: true, freeWindowHours: 24, session: false } },
      { id: "whatsapp_openwa", connectionId: openwa === "none" ? null : "c2", live: openwa === "none" ? null : openwa, capabilities: { ...shared, templates: false, choices: false, freeWindowHours: null, session: true } },
    ],
  };
}

function show(ui = <WhatsAppCard />, locale: "ar" | "en" = "en") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <MemoryRouter>
      <QueryClientProvider client={qc}>
        <I18nContext.Provider value={{ locale, setLocale: () => undefined }}>
          <ToastProvider>{ui}</ToastProvider>
        </I18nContext.Provider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
  return qc;
}

beforeEach(() => vi.resetAllMocks());

describe("who carries the WhatsApp messages", () => {
  it("is one short line while nothing is connected", async () => {
    m.getWhatsAppStatus.mockResolvedValue(status({ active: null, meta: "none", openwa: "none" }));
    show();
    expect(await screen.findByText(/WhatsApp isn't connected/)).toBeInTheDocument();
    expect(screen.queryByRole("radio")).toBeNull();
  });

  it("changes only after a clear question about the other number", async () => {
    m.getWhatsAppStatus.mockResolvedValue(status());
    m.chooseWhatsAppProvider.mockResolvedValue(status({ choice: "whatsapp_openwa", active: "whatsapp_openwa" }));
    show();
    fireEvent.click(await screen.findByRole("radio", { name: /OpenWA \(own gateway\)/ }));
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByText("Customers will get messages from another number.")).toBeInTheDocument();
    expect(dialog.getByText(/never moves to the other one by itself/)).toBeInTheDocument();
    expect(dialog.getByText("Messages already on their way stay with Official WhatsApp (Meta).")).toBeInTheDocument();
    expect(m.chooseWhatsAppProvider).not.toHaveBeenCalled();
    fireEvent.click(dialog.getByRole("button", { name: "Yes, change it" }));
    await waitFor(() => expect(screen.getByRole("radio", { name: /OpenWA \(own gateway\)/ })).toBeChecked());
    expect(m.chooseWhatsAppProvider.mock.calls[0]![0]).toBe("whatsapp_openwa");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("does not speak of another number when the same one goes on, and cancelling changes nothing", async () => {
    m.getWhatsAppStatus.mockResolvedValue(status());
    show();
    fireEvent.click(await screen.findByRole("radio", { name: /Official WhatsApp/ }));
    expect(screen.getByText(/the number doesn't change/)).toBeInTheDocument();
    expect(screen.queryByText("Customers will get messages from another number.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(m.chooseWhatsAppProvider).not.toHaveBeenCalled();
    expect(screen.getByRole("radio", { name: /Automatic/ })).toBeChecked();
  });

  it("offers no provider that is not connected, and says when the chosen one is gone", async () => {
    m.getWhatsAppStatus.mockResolvedValue(status({ choice: "whatsapp_openwa", active: null, openwa: "none" }));
    show();
    expect(await screen.findByRole("alert")).toHaveTextContent("You chose OpenWA (own gateway), but it isn't connected");
    expect(screen.getByRole("radio", { name: /OpenWA \(own gateway\)/ })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Start" })).toBeNull();
  });

  it("says in Arabic what is wrong, also for a code it does not know, and counts only what needs a look", async () => {
    m.getWhatsAppStatus.mockResolvedValue(status({ meta: live("limited", { problems: ["quality_red", "brand_new"] }), outbox: { waiting: 0, failed: 2, uncertain: 0 } }));
    show(<WhatsAppCard />, "ar");
    expect(await screen.findByText(/جودة الرقم ضعيفة/)).toBeInTheDocument();
    expect(screen.getByText("فيه مشكلة تانية عند الخدمة.")).toBeInTheDocument();
    expect(screen.getByText("شغّال ومحتاج مراجعة")).toBeInTheDocument();
    expect(screen.getByText(/فشلت/)).toBeInTheDocument();
    expect(screen.queryByText(/مستنية تتبعت/)).toBeNull();
  });

  it("does not claim that messages go out while the one that carries them can't send", async () => {
    m.getWhatsAppStatus.mockResolvedValue(status({ active: "whatsapp_openwa", openwa: live("needs_login") }));
    show();
    expect(await screen.findByText(/it can't send now/)).toBeInTheDocument();
    expect(screen.queryByText(/Messages now go out/)).toBeNull();
  });

  it("looks again on request and shows the new state", async () => {
    m.getWhatsAppStatus.mockResolvedValue(status({ openwa: "none" }));
    m.checkWhatsApp.mockResolvedValue(status({ openwa: "none", meta: live("misconfigured", { problems: ["access_refused"] }) }));
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Check now" }));
    expect(await screen.findByText(/Meta refused the key/)).toBeInTheDocument();
    expect(m.checkWhatsApp).toHaveBeenCalledWith("whatsapp_cloud");
  });

  it("every state and known problem has words in both languages", () => {
    const states = ["ready", "limited", "connecting", "needs_login", "stopped", "blocked", "misconfigured", "unreachable", "other"];
    const problems = ["access_refused", "provider_down", "no_answer", "sending_blocked", "number_not_connected", "sending_limited", "quality_red", "no_account_id", "account_not_readable", "not_subscribed", "no_payment_method", "key_refused", "session_unknown", "session_failed", "version_too_old", "version_unknown", "address_refused", "no_webhook", "restricted", "rate_limited", "passkey_required", "action_required", "other"];
    const keys = [...states.flatMap((s) => [`wa.state.${s}`, `wa.do.${s}`]), ...problems.map((p) => `wa.problem.${p}`), ...["quality", "limit", "version"].map((f) => `wa.fact.${f}`), ...["waiting", "failed", "uncertain"].map((k) => `wa.outbox.${k}`),
      ...api.WHATSAPP_PROVIDERS.flatMap((p) => [`wa.name.${p}`, `wa.hint.${p}`, `wa.about.${p}`, `wa.confirm.${p}`]), "wa.qr.step1", "wa.qr.step2", "wa.qr.step3", "problem.whatsapp-not-connected", "problem.whatsapp-no-session", "alerts.checks.whatsapp_down", "alerts.kind.WHATSAPP_DOWN", "alerts.text.WHATSAPP_DOWN"];
    for (const key of keys) for (const locale of ["ar", "en"] as const) expect(translate(locale, key), `${locale} ${key}`).not.toBe(key);
  });
});

describe("linking the phone", () => {
  it("starts the session, shows the code, and leaves nothing behind when closed", async () => {
    m.getWhatsAppStatus.mockResolvedValue(status({ openwa: live("stopped") }));
    m.startWhatsAppSession.mockResolvedValue(status({ openwa: live("needs_login") }));
    m.getWhatsAppQr.mockResolvedValue({ qr: PNG, state: "needs_login" });
    const qc = show();
    fireEvent.click(await screen.findByRole("button", { name: "Start" }));
    expect(await screen.findByRole("img", { name: "Code for linking the phone" })).toHaveAttribute("src", PNG);
    expect(screen.getByText(/Don't photograph it/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(qc.getQueryCache().findAll({ queryKey: ["whatsapp-qr"] })).toEqual([]);
    expect(JSON.stringify(qc.getQueryCache().getAll().map((x) => x.state.data))).not.toContain("base64");
  });

  it("asks for a new code every 15 seconds while open, closes itself once linked, then asks no more", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      m.getWhatsAppStatus.mockResolvedValueOnce(status({ openwa: live("needs_login") })).mockResolvedValue(status());
      m.getWhatsAppQr.mockResolvedValueOnce({ qr: PNG, state: "needs_login" }).mockResolvedValue({ qr: null, state: "ready" });
      show(<WhatsAppCard />, "ar");
      fireEvent.click(await screen.findByRole("button", { name: "اربط الموبايل" }));
      expect(await screen.findByRole("img", { name: "كود ربط الموبايل" })).toBeInTheDocument();
      await act(() => vi.advanceTimersByTimeAsync(10_000));
      expect(m.getWhatsAppQr).toHaveBeenCalledTimes(1);
      await act(() => vi.advanceTimersByTimeAsync(6_000));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(screen.getByText("الموبايل اتربط")).toBeInTheDocument();
      await waitFor(() => expect(screen.queryByText("محتاج ربط الموبايل")).toBeNull());
      await act(() => vi.advanceTimersByTimeAsync(40_000));
      expect(m.getWhatsAppQr).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows nothing that is not a picture", async () => {
    m.getWhatsAppStatus.mockResolvedValue(status({ openwa: live("needs_login") }));
    m.getWhatsAppQr.mockResolvedValue({ qr: "https://elsewhere.example/x.png", state: "needs_login" });
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Link the phone" }));
    await waitFor(() => expect(m.getWhatsAppQr).toHaveBeenCalled());
    expect(screen.queryByRole("img", { name: "Code for linking the phone" })).toBeNull();
  });

  it("stops only after a question that says messages stop too", async () => {
    m.getWhatsAppStatus.mockResolvedValue(status({ active: "whatsapp_openwa" }));
    m.stopWhatsAppSession.mockResolvedValue(status({ active: "whatsapp_openwa", openwa: live("stopped") }));
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Stop" }));
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByText(/no WhatsApp messages go out until you start it again/)).toBeInTheDocument();
    expect(m.stopWhatsAppSession).not.toHaveBeenCalled();
    fireEvent.click(dialog.getByRole("button", { name: "Stop" }));
    expect(await screen.findByRole("button", { name: "Start" })).toBeInTheDocument();
  });
});

describe("around it", () => {
  it("says templates are not needed only when OpenWA carries messages", async () => {
    c.getTemplates.mockResolvedValue({ connected: false, hasAccount: false, language: "ar", checkedAt: null, templates: [], uses: [] });
    m.getWhatsAppStatus.mockResolvedValue(status({ active: "whatsapp_openwa", meta: "none" }));
    show(<TemplatesCard />);
    expect(await screen.findByText(/needs no approved templates/)).toBeInTheDocument();
  });

  it("refuses a secret that is too short before sending it", async () => {
    c.listProviders.mockResolvedValue({ vaultConfigured: true, providers: [{ id: "whatsapp_openwa", category: "messaging", name: { ar: "بوابة", en: "OpenWA" }, description: { ar: "وصف", en: "Words" }, testable: true,
      fields: [{ key: "webhook_secret", label: { ar: "السر", en: "Webhook secret" }, secret: true, required: true, minLength: 16 }] }] });
    c.listConnections.mockResolvedValue({ vaultConfigured: true, connections: [] });
    c.listChannelImports.mockResolvedValue({ imports: [] });
    c.getTemplates.mockResolvedValue({ connected: false, hasAccount: false, language: "ar", checkedAt: null, templates: [], uses: [] });
    m.getWhatsAppStatus.mockResolvedValue(status({ active: null, meta: "none", openwa: "none" }));
    show(<ConnectionsPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Connect" }));
    const field = screen.getByLabelText(/Webhook secret/);
    fireEvent.change(field, { target: { value: "short" } });
    expect(screen.getByText("At least 16 characters are needed.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    fireEvent.change(field, { target: { value: "0123456789abcdef" } });
    expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
  });
});
