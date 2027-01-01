import { describe, expect, it } from "vitest";

import { isAffected } from "./useLiveUpdates";

const areas = (...a: string[]) => new Set(a);

describe("isAffected (which screens a change refreshes)", () => {
  it("an order change refreshes order, stock and dashboard screens", () => {
    for (const key of ["orders", "order", "balances", "dashboard-today", "exceptions", "customers"]) {
      expect(isAffected([key], areas("orders"))).toBe(true);
    }
  });

  it("an order change leaves factory, people, automation and purchasing screens alone", () => {
    for (const key of ["mfg-floor", "mfg-orders", "users", "automations", "purchase-orders", "suppliers"]) {
      expect(isAffected([key], areas("orders"))).toBe(false);
    }
  });

  it("factory screens refresh on manufacturing and stock changes", () => {
    expect(isAffected(["mfg-floor"], areas("manufacturing"))).toBe(true);
    expect(isAffected(["mfg-rolls"], areas("inventory"))).toBe(true);
  });

  it("a whole sync, an unknown area or a reconnect refreshes everything live", () => {
    expect(isAffected(["mfg-floor"], areas("*"))).toBe(true);
    expect(isAffected(["mfg-floor"], areas())).toBe(true);
    expect(isAffected(["some-new-screen"], areas("orders"))).toBe(true);
  });

  it("a customer's message refreshes the Inbox and tickets, and no other screen", () => {
    for (const key of ["conversations", "tickets", "ticket"]) expect(isAffected([key], areas("conversations"))).toBe(true);
    for (const key of ["orders", "dashboard-today", "mfg-floor", "some-new-screen"]) expect(isAffected([key], areas("conversations"))).toBe(false);
    expect(isAffected(["orders"], areas("conversations", "orders"))).toBe(true);
  });

  it("never refreshes the session or reference data", () => {
    expect(isAffected(["session"], areas("*"))).toBe(false);
    expect(isAffected(["governorates"], areas("orders"))).toBe(false);
  });
});
