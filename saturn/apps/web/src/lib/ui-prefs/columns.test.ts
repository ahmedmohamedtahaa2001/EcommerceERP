// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import { toggleHidden, useColumnPrefs } from "./columns";

describe("toggleHidden", () => {
  it("hides a shown column and shows a hidden one", () => {
    const once = toggleHidden(new Set(), "payment");
    expect([...once]).toEqual(["payment"]);
    expect([...toggleHidden(once, "payment")]).toEqual([]);
  });

  it("never hides a locked column", () => {
    const hidden = new Set<string>();
    expect(toggleHidden(hidden, "orderNumber", new Set(["orderNumber"]))).toBe(hidden);
  });
});

describe("useColumnPrefs", () => {
  beforeEach(() => window.localStorage.clear());

  it("remembers hidden columns per table in this browser", () => {
    const { result } = renderHook(() => useColumnPrefs("test-a", ["name"]));
    expect(result.current.isVisible("status")).toBe(true);
    act(() => result.current.toggle("status"));
    expect(result.current.isVisible("status")).toBe(false);
    expect(JSON.parse(window.localStorage.getItem("saturn.columns.test-a") ?? "[]")).toEqual(["status"]);
    act(() => result.current.toggle("name"));
    expect(result.current.isVisible("name")).toBe(true);
    act(() => result.current.reset());
    expect(result.current.isVisible("status")).toBe(true);
    expect(window.localStorage.getItem("saturn.columns.test-a")).toBeNull();
  });
});
