// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { applyTheme, resolveTheme, setThemePref } from "./theme";

describe("theme preference", () => {
  afterEach(() => {
    window.localStorage.clear();
    delete document.documentElement.dataset.theme;
  });

  it("defaults to light and puts the theme on <html>", () => {
    applyTheme();
    expect(document.documentElement.dataset.theme).toBe("light");
  });

  it("remembers a choice and applies it", () => {
    setThemePref("dark");
    expect(window.localStorage.getItem("saturn.theme")).toBe("dark");
    expect(document.documentElement.dataset.theme).toBe("dark");
  });

  it("system follows the device", () => {
    expect(["light", "dark"]).toContain(resolveTheme("system"));
    expect(resolveTheme("dark")).toBe("dark");
  });
});
