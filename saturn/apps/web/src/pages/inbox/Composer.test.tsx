import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "../../components/ui";
import * as api from "../../lib/api/conversations";
import type { ConversationDetail } from "../../lib/api/conversations";
import { I18nContext } from "../../lib/i18n";
import { Composer } from "./Composer";

vi.mock("../../lib/api/conversations", () => ({ addConversationNote: vi.fn(), conversationTemplates: vi.fn(), sendMessage: vi.fn() }));
vi.mock("../../lib/auth/use-can", () => ({ useCan: () => false }));

const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
const chat = (id: string, more: Partial<ConversationDetail> = {}) => ({ id, canReceive: true, whatsappConnected: true, freeUntil: null, orders: [], noOffers: false, ...more }) as unknown as ConversationDetail;
const ui = (c: ConversationDetail, locale: "ar" | "en" = "en") => (
  <QueryClientProvider client={qc}>
    <I18nContext.Provider value={{ locale, setLocale: () => undefined }}>
      <ToastProvider><Composer chat={c} seen={1} ready onSent={() => undefined} onRefresh={() => undefined} /></ToastProvider>
    </I18nContext.Provider>
  </QueryClientProvider>
);

describe("the answer box", () => {
  beforeEach(() => vi.mocked(api.conversationTemplates).mockResolvedValue({ templates: [] }));

  it("with an older server works as before: a template once the day is over", async () => {
    render(ui(chat("a")));
    expect(screen.getByRole("button", { name: "Template" })).toBeInTheDocument();
    expect(await screen.findByText(/There are no approved templates/)).toBeInTheDocument();
  });

  it("takes free words at any time, without templates or an end, where there is no such rule", () => {
    render(ui(chat("b", { freeAlways: true, usesTemplates: false, freeUntil: new Date(Date.now() + 3_600_000).toISOString() }), "ar"));
    expect(screen.queryByRole("button", { name: "قالب" })).toBeNull();
    expect(screen.queryByText(/الكتابة الحرة/)).toBeNull();
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "أهلا" } });
    expect(screen.getByRole("button", { name: "ابعت" })).toBeEnabled();
  });

  it("leaves the template mode when the business moves to a provider without templates", async () => {
    const view = render(ui(chat("c")));
    fireEvent.click(screen.getByRole("button", { name: "Template" }));
    await screen.findByText(/There are no approved templates/);
    view.rerender(ui(chat("c", { freeAlways: true, usesTemplates: false })));
    expect(screen.queryByText(/There are no approved templates/)).toBeNull();
    expect(screen.getByRole("textbox")).toBeInTheDocument();
  });
});
