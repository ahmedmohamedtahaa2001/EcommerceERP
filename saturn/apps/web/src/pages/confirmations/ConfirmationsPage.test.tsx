import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "../../components/ui";
import type { QueueRow } from "../../lib/api/call-queue";
import { ConfirmationsPage } from "./ConfirmationsPage";

/** The real page against an invented server that keeps its tasks in memory. */
const ME = "11111111-1111-4111-8111-111111111111";
let tasks: QueueRow[] = [];
let posts: { url: string; body: Record<string, unknown> }[] = [];
/** `lost`: the call is saved, its answer never arrives. */
let calls: "ok" | "lost" | "down" = "ok";

const order = (n: number, customerName: string, assignedTo: string | null): QueueRow => ({
  taskId: `t${n}`, orderId: `o${n}`, orderNumber: `CC-${n}`, orderStatus: "validated", customerName, phone: "+201110000001", governorateCode: null, city: null,
  address: "1 Street", addressProblems: [], amountMinor: 100, paidMinor: 0, currency: "EGP", items: [], status: "pending", lastResult: null, attempts: 0, unanswered: 0,
  sends: 0, lastSentAt: null, otherPhones: [], messageStatus: null, messageProblem: null, assignedTo, assignedName: null, nextCallAt: null,
  dueAt: "2026-12-31T10:00:00Z", createdAt: "2026-12-31T10:00:00Z", totalMinor: 100, shippingMinor: 0, tags: [], notes: [], alsoWaiting: [],
});
const served = () => tasks.map((t) => ({
  ...t, alsoWaiting: tasks.filter((x) => x !== t && x.customerName === t.customerName)
    .map((x) => ({ taskId: x.taskId, orderNumber: x.orderNumber, assignedTo: x.assignedTo, assignedName: null })),
}));
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });

beforeEach(() => {
  posts = [];
  calls = "ok";
  sessionStorage.clear();
  localStorage.setItem("saturn.locale", "en");
  localStorage.setItem("saturn.session", JSON.stringify({ token: "x", user: { id: ME, permissions: ["orders:read", "orders:write", "users:write"], role: "manager", tenantId: "o" } }));
  vi.stubGlobal("confirm", () => true);
  vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input, "http://x");
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    const post = init?.method === "POST";
    if (post) posts.push({ url: url.pathname.replace("/v1/confirmations", ""), body });
    if (url.pathname.endsWith("/queue")) {
      const only = url.searchParams.get("taskId");
      const rows = served().filter((r) => !only || r.taskId === only);
      return json({ rows, total: rows.length, counts: { due: 1, mine: 0, free: 0, late: 0, later: 0, decide: 0, overdue: 0, all: 1 }, page: 1, pageSize: 25 });
    }
    if (url.pathname.endsWith("/next")) return json({ task: served().find((t) => t.customerName === "Other") ?? null });
    if (url.pathname.endsWith("/callers")) return json({ callers: [{ userId: ME, name: "Me", open: 1 }, { userId: "p2", name: "Omar", open: 0 }] });
    if (url.pathname.endsWith("/team")) {
      return json({ free: { open: 0, due: 0, late: 0 }, people: [{ userId: "gone", name: "Left", open: 3, due: 3, late: 0, decide: 0, onCall: null, callsToday: 0, confirmedToday: 0, cancelledToday: 0, lastCallAt: null }] });
    }
    if (url.pathname.endsWith("/calls")) {
      if (!post) return json({ calls: [], buyer: null });
      if (calls === "down") throw new TypeError("network");
      const id = url.pathname.split("/").at(-2);
      if (body.result === "confirmed") tasks = tasks.filter((t) => t.taskId !== id);
      else tasks = tasks.map((t) => (t.taskId === id ? { ...t, attempts: t.attempts + 1 } : t));
      if (calls === "lost") throw new TypeError("network");
      return json({ orderStatus: "validated", status: "needs_agent", nextCallAt: "2026-12-31T18:00:00Z" });
    }
    if (url.pathname.includes("work-locks")) return json({ locks: [], held: [] });
    if (url.pathname.endsWith("/me")) return json({ user: (JSON.parse(localStorage.getItem("saturn.session")!) as { user: unknown }).user });
    return json({ governorates: [] });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function Order() {
  const go = useNavigate();
  return <button onClick={() => void go("/")}>back</button>;
}
const show = (at = "/") => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <ToastProvider>
      <MemoryRouter initialEntries={[at]}>
        <Routes><Route path="/" element={<ConfirmationsPage />} /><Route path="/orders/:id" element={<Order />} /></Routes>
      </MemoryRouter>
    </ToastProvider>
  </QueryClientProvider>,
);
const opened = (n: number) => screen.findByRole("dialog", { name: `Call about CC-${n}` });
const openFirst = async () => { await screen.findByText("CC-1"); fireEvent.click(screen.getAllByRole("button", { name: "Call" })[0]!); await opened(1); };
const press = (digit: number, extra = {}) => fireEvent.keyDown(window, { code: `Digit${digit}`, ...extra });
const chosen = () => screen.getAllByRole("button").filter((b) => b.getAttribute("aria-pressed") === "true").length;
const save = (name: "Save" | "Save and next") => fireEvent.click(screen.getByRole("button", { name }));
const saved = () => posts.filter((p) => p.url.endsWith("/calls"));

describe("the call screen", () => {
  it("a customer who did not answer is not called again about their other order", async () => {
    tasks = [order(1, "Twin", ME), order(2, "Twin", ME), order(3, "Other", null)];
    show();
    await openFirst();
    press(4);
    save("Save and next");
    await opened(3);
    expect(saved()).toHaveLength(1);
  });

  it("a customer who answered is asked about each other order once, then comes the next customer", async () => {
    tasks = [order(1, "Twin", null), order(2, "Twin", null), order(3, "Other", null)];
    show();
    await openFirst();
    for (const n of [1, 2]) {
      await opened(n);
      press(3);
      fireEvent.change(screen.getByLabelText("What do they want to change?"), { target: { value: "Blue" } });
      save("Save and next");
    }
    await opened(3);
    expect(saved().map((p) => p.url)).toEqual(["/t1/calls", "/t2/calls"]);
  });

  it("the same answer tried again keeps its id", async () => {
    tasks = [order(1, "Solo", ME)];
    calls = "down";
    show();
    await openFirst();
    press(4);
    save("Save");
    await waitFor(() => expect(saved()).toHaveLength(1));
    await waitFor(() => expect(screen.getByRole<HTMLButtonElement>("button", { name: "Save" }).disabled).toBe(false));
    calls = "ok";
    save("Save");
    await waitFor(() => expect(saved()).toHaveLength(2));
    expect(saved()[0]!.body.requestId).toBe(saved()[1]!.body.requestId);
  });

  it("after a lost answer that was saved, coming back starts a new call", async () => {
    tasks = [order(1, "Solo", ME)];
    calls = "lost";
    show();
    await openFirst();
    press(4);
    save("Save");
    await waitFor(() => expect(saved()).toHaveLength(1));
    await waitFor(() => expect(screen.getByRole<HTMLButtonElement>("button", { name: "Save" }).disabled).toBe(false));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("link", { name: "Open the order" }));
    fireEvent.click(await screen.findByText("back"));
    calls = "ok";
    await waitFor(() => expect(tasks[0]!.attempts).toBe(1));
    await openFirst();
    expect(chosen()).toBe(0);
    press(4);
    save("Save");
    await waitFor(() => expect(saved()).toHaveLength(2));
    expect(saved()[0]!.body.requestId).not.toBe(saved()[1]!.body.requestId);
  });

  it("keys choose a result, never together with Shift", async () => {
    tasks = [order(1, "Solo", ME)];
    show();
    await openFirst();
    press(2, { shiftKey: true });
    expect(chosen()).toBe(0);
    press(4);
    expect(chosen()).toBe(1);
    expect(saved()).toHaveLength(0);
  });

  it("someone who left keeps their name in the dialog, and Show empties the old search", async () => {
    tasks = [order(1, "Solo", ME)];
    show("/?list=team&q=zzz");
    await screen.findByText("Left");
    fireEvent.click(screen.getByRole("button", { name: "Move their work" }));
    const dialog = await screen.findByRole("dialog");
    await waitFor(() => expect(within(dialog).getByLabelText<HTMLSelectElement>("From").selectedOptions[0]?.textContent).toBe("Left"));
    fireEvent.click(within(dialog).getByRole("button", { name: /close/i }));
    fireEvent.click(screen.getByRole("button", { name: "Show" }));
    await screen.findByText("CC-1");
    expect(screen.getByRole<HTMLInputElement>("searchbox").value).toBe("");
  });
});
