import { act, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { expect, it, vi } from "vitest";

const calls: Array<[string, { expectedFrom?: string }]> = [];
const waits: Array<() => void> = [];
vi.mock("../../lib/api/orders", async (original) => ({
  ...(await original<object>()),
  listCheckLocations: async () => ({ locations: [{ id: "l", name: "L", code: null }] }),
  transitionOrder: (id: string, body: { expectedFrom?: string }) => { calls.push([id, body]); return new Promise((r) => waits.push(() => r({}))); },
}));
vi.mock("../../lib/i18n", async (original) => ({ ...(await original<object>()), useT: () => (k: string) => k }));

import { ToastProvider } from "../../components/ui/Toast";
import { OrdersBulkBar } from "./OrdersBulkBar";

it("sends the status the person saw, and stops when they leave the page", async () => {
  const ui = render(
    <MemoryRouter><QueryClientProvider client={new QueryClient()}><ToastProvider>
      <OrdersBulkBar orders={["1", "2", "3"].map((id) => ({ id, orderNumber: id, status: "validated" }))} onDone={() => undefined} />
    </ToastProvider></QueryClientProvider></MemoryRouter>,
  );
  fireEvent.click(screen.getByText("orders.bulk.confirm"));
  await act(async () => { waits[0]!(); await new Promise((r) => setTimeout(r, 10)); });
  expect(calls.map(([id, b]) => [id, b.expectedFrom])).toEqual([["1", "validated"], ["2", "validated"]]);
  ui.unmount();
  await act(async () => { waits[1]!(); await new Promise((r) => setTimeout(r, 10)); });
  expect(calls).toHaveLength(2);
});
