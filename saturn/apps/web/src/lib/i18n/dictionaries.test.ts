import { describe, expect, it } from "vitest";

import { DICTIONARIES } from "./index";

/** Arabic values that are correctly written in Latin script. */
const LATIN_IN_ARABIC = new Set([
  "topbar.toggleLocale", // the switch shows the *other* language's name
  "settings.preferences.languageEn",
  "perf.col.p50",
  "perf.col.p95",
  "costs.col.sku",
  "orders.detail.sku",
  "topbar.shortcut",
  "ci.stage.vip",
  "rc.placeholders",
  "orders.channel.shopify",
  "movements.noLocation",
  "locations.noZone",
  "locations.noCode",
  "login.emailPlaceholder",
  "apiKeys.scopesMore",
  "shopify.admin.authType.devDashboard",
  "shopify.admin.clientId",
  "shopify.admin.clientSecret",
  "tracking.phonePlaceholder",
]);

const ARABIC = /[؀-ۿ]/;
const placeholders = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort().join(",");

describe("translations", () => {
  const { ar, en } = DICTIONARIES;

  it("has every key in both Arabic and English", () => {
    expect(Object.keys(en).filter((k) => !(k in ar))).toEqual([]);
    expect(Object.keys(ar).filter((k) => !(k in en))).toEqual([]);
  });

  it("never leaves a text empty", () => {
    expect(Object.keys(en).filter((k) => !en[k]!.trim() || !ar[k]?.trim())).toEqual([]);
  });

  it("uses the same {placeholders} in both languages", () => {
    expect(Object.keys(en).filter((k) => placeholders(en[k]!) !== placeholders(ar[k] ?? ""))).toEqual([]);
  });

  it("writes Arabic texts in Arabic (except brand names and codes)", () => {
    expect(
      Object.keys(ar).filter((k) => !LATIN_IN_ARABIC.has(k) && !ARABIC.test(ar[k]!)),
    ).toEqual([]);
  });

  it("keeps Arabic out of English texts (except the language switch)", () => {
    const allowed = new Set(["topbar.toggleLocale", "settings.preferences.languageAr"]);
    expect(Object.keys(en).filter((k) => !allowed.has(k) && ARABIC.test(en[k]!))).toEqual([]);
  });
});
