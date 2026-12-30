import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ActionToastNotifier } from "../../components/ActionToastNotifier";
import { ToastProvider } from "../../components/ui";
import { CodReconciliationPage } from "./CodReconciliationPage";

const summary = {
  currency: "EGP", orders: 1, expectedMinor: 50_000, paidMinor: 30_000, feesMinor: 5_000, feesUnknownOrders: 0, netMinor: 25_000,
  unpaidOrders: 0, unpaidMinor: 0, shortOrders: 1, shortMinor: 20_000, overOrders: 0, overMinor: 0,
};
const report = {
  summary,
  otherCurrencies: [],
  orders: [{
    orderId: "o1", orderNumber: "OP-1", customerName: null, trackingNumber: "T1", currency: "EGP",
    deliveredAt: "2026-12-20T10:00:00Z", daysWaiting: 0, expectedMinor: 50_000, paidMinor: 30_000, feesMinor: 5_000,
    differenceMinor: -20_000, outstandingMinor: 20_000, overMinor: 0, otherCurrencyLines: 0, status: "short",
  }],
  unmatched: [],
  importsAllowedFor: ["bosta"],
};
const imported = {
  fileId: "f1", imported: 1, matched: 1, unmatched: 0, duplicate: false, totalDeductionMinor: 0, collected: 0, partial: 1,
  reopened: 0, overCollected: 0, otherCurrency: 0, noCodPayment: 0, skippedRepeats: 2, addedToEarlier: 0, rowsWithoutTracking: 1,
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("COD reconciliation page", () => {
  const sent: Array<Record<string, unknown>> = [];

  beforeEach(() => {
    sent.length = 0;
    window.localStorage.setItem("saturn.locale", "en");
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (!String(url).includes("/import")) return json(report);
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      sent.push(body);
      return body.repeats
        ? json(imported, 201)
        : json({ type: "https://x/problems/settlement-repeats", title: "SettlementError", status: 409, params: { count: "7", identical: "2", added: "1", fees: "4", tracking: "T1" } }, 409);
    }));
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    window.localStorage.clear();
  });

  const open = () =>
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <ToastProvider>
          <ActionToastNotifier />
          <MemoryRouter><CodReconciliationPage /></MemoryRouter>
        </ToastProvider>
      </QueryClientProvider>,
    );

  it("shows a part collection as partly collected, never as paid", async () => {
    open();
    const row = (await screen.findByText("OP-1")).closest("tr")!;
    expect(row.textContent).toContain("Partly collected");
    expect(row.textContent).toContain("200");
    expect(document.body.textContent).not.toMatch(/paid by courier/i);
  });

  it("doesn't offer an import for a courier whose columns nobody confirmed, and says why", async () => {
    open();
    await screen.findByText("OP-1");
    expect(screen.getByRole("button", { name: "Import statement (CSV)" })).toHaveProperty("disabled", false);
    fireEvent.change(screen.getByDisplayValue("Bosta"), { target: { value: "jt" } });
    expect(screen.getByRole("button", { name: "Import statement (CSV)" })).toHaveProperty("disabled", true);
    expect(screen.getByRole("note").textContent).toContain("amount to collect or the amount collected");
  });

  it("asks before importing repeated lines, then sends the person's choice", async () => {
    const { container } = open();
    const file = new File(["tracking,amount\nT1,1"], "s.csv", { type: "text/csv" });
    Object.defineProperty(file, "text", { value: async () => "tracking,amount\nT1,1" });
    fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: [file] } });
    const text = (await screen.findByRole("dialog")).textContent;
    expect(text).toContain("Nothing has been saved yet");
    expect(text).toContain("2 are the same as earlier lines");
    expect(text).toContain("1 have cash for an order that already has some");
    expect(text).toContain("4 have a fee of a type the order already has");
    // Past the app-wide notifier's 700 ms: only the page's own neutral message.
    await new Promise((resolve) => setTimeout(resolve, 900));
    expect(screen.getAllByTestId("toast").map((toast) => toast.textContent)).toEqual(["Nothing saved yet: your decision is needed."]);
    fireEvent.click(screen.getByRole("button", { name: "Skip these lines" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent.map((b) => b.repeats)).toEqual([undefined, "skip"]);
    expect(sent[1]).toMatchObject({ carrier: "bosta", content: "tracking,amount\nT1,1" });
    expect(document.body.textContent).toContain("1 rows have an amount but no tracking number");
  });
});
