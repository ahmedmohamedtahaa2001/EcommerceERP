import { describe, expect, it } from "vitest";

import { translate } from "../../lib/i18n";
import { importProblem } from "../../lib/held-orders";
import { webhookUrl, buildAdminAuth } from "./IntegrationsPage";

const ar = (key: string, params?: Record<string, string | number>) =>
  translate("ar", key, params);

describe("Shopify integration screen", () => {
  it("builds the webhook URL from the console address", () => {
    expect(
      webhookUrl("https://ops.example.com/", "/v1/webhooks/shopify/abc/orders"),
    ).toBe("https://ops.example.com/v1/webhooks/shopify/abc/orders");
  });

  it("explains a failed import in Arabic and keeps the missing SKU", () => {
    expect(
      importProblem(
        {
          errorCode: "unknown-sku",
          errorDetail: "No variant found for sku: TSHIRT-RED",
        },
        ar,
      ),
    ).toBe("يوجد SKU غير مسجل في المنتجات. (SKU: TSHIRT-RED)");
    expect(
      importProblem(
        { errorCode: "shopify-missing-phone", errorDetail: "x" },
        ar,
      ),
    ).toContain("رقم هاتف");
    expect(
      importProblem({ errorCode: "something-new", errorDetail: "x" }, ar),
    ).toBe("مشكلة غير معروفة في بيانات الطلب");
  });
});

describe("Shopify Admin API connection (I-03)", () => {
  it("leaves the Admin API untouched when the select is on not-configured", () => {
    expect(
      buildAdminAuth({
        authType: "",
        clientId: "",
        clientSecret: "",
        legacyToken: "",
      }),
    ).toBeUndefined();
  });

  it("sends Dev Dashboard credentials, omitting an empty secret so the stored one is kept", () => {
    expect(
      buildAdminAuth({
        authType: "dev_dashboard",
        clientId: " cid ",
        clientSecret: "",
        legacyToken: "",
      }),
    ).toEqual({ authType: "dev_dashboard", clientId: "cid" });
    expect(
      buildAdminAuth({
        authType: "dev_dashboard",
        clientId: "cid",
        clientSecret: " s3 ",
        legacyToken: "",
      }),
    ).toEqual({
      authType: "dev_dashboard",
      clientId: "cid",
      clientSecret: "s3",
    });
  });

  it("sends a pasted legacy token and nothing else", () => {
    expect(
      buildAdminAuth({
        authType: "legacy_token",
        clientId: "cid",
        clientSecret: "s",
        legacyToken: " shpat_x ",
      }),
    ).toEqual({ authType: "legacy_token", legacyToken: "shpat_x" });
  });

  it("names the Admin API section in Arabic and English", () => {
    for (const key of [
      "shopify.admin.title",
      "shopify.admin.intro",
      "shopify.admin.authType",
      "shopify.admin.authType.notConfigured",
      "shopify.admin.authType.devDashboard",
      "shopify.admin.authType.legacyToken",
      "shopify.admin.clientId",
      "shopify.admin.clientSecret",
      "shopify.admin.legacyToken",
      "shopify.admin.test",
      "shopify.admin.scopes",
      "shopify.admin.lastTest",
    ]) {
      expect(ar(key)).not.toBe(key);
      expect(translate("en", key)).not.toBe(key);
    }
  });
});
