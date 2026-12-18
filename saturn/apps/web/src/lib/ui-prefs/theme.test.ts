// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { applyTheme, resolveTheme, setThemePref } from "./theme";

describe("theme preference", () => {
  afterEach(() => {
    window.localStorage.clear();
    delete document.documentElement.dataset.theme;
  });

  it("defaults to dark and puts the theme on <html>", () => {
    applyTheme();
    expect(document.documentElement.dataset.theme).toBe("dark");
  });

  it("remembers a choice and applies it", () => {
    setThemePref("light");
    expect(window.localStorage.getItem("saturn.theme")).toBe("light");
    expect(document.documentElement.dataset.theme).toBe("light");
  });

  it("system follows the device", () => {
    expect(["light", "dark"]).toContain(resolveTheme("system"));
    expect(resolveTheme("dark")).toBe("dark");
  });
});
