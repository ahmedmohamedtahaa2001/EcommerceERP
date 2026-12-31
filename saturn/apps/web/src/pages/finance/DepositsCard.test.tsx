import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "../../components/ui";
import { DueAmount } from "../confirmations/DueAmount";
import { DepositsCard } from "./DepositsCard";

let allowed = true;
vi.mock("../../lib/auth/use-can", () => ({ useCan: () => allowed }));

describe("deposits", () => {
  const sent: unknown[] = [];
  beforeEach(() => {
    sent.length = 0;
    allowed = true;
    window.localStorage.setItem("saturn.locale", "en");
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "PUT") sent.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify(init?.method === "PUT" ? { enabled: true, ordersChanged: 2, ordersToRead: 1 } : { enabled: false }), { headers: { "content-type": "application/json" } });
    }));
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    window.localStorage.clear();
  });
  const show = () => render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><ToastProvider><DepositsCard /></ToastProvider></QueryClientProvider>);

  it("is off, and changes only after a yes", async () => {
    show();
    const box = await screen.findByRole("checkbox");
    expect((box as HTMLInputElement).checked).toBe(false);
    fireEvent.click(box);
    expect(sent).toEqual([]);
    fireEvent.click(await screen.findByRole("button", { name: "Switch on" }));
    await waitFor(() => expect(sent).toEqual([{ enabled: true }]));
    expect(await screen.findByText(/new amount to collect: 2/)).toBeTruthy();
  });

  it("can't be changed without the right", async () => {
    allowed = false;
    show();
    expect(((await screen.findByRole("checkbox")) as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByText("Only the account owner can change this.")).toBeTruthy();
  });

  it("a caller sees what is left, and nothing to collect on a paid order", () => {
    const view = (amountMinor: number, paidMinor: number) => {
      cleanup();
      return render(<DueAmount row={{ amountMinor, paidMinor, currency: "EGP" }} />).container.textContent;
    };
    expect(view(0, 100_000)).toBe("Paid: nothing to collect");
    expect(view(80_000, 20_000)).toMatch(/800.*200.*was paid already/);
    expect(view(100_000, 0)).not.toMatch(/paid/);
  });
});
