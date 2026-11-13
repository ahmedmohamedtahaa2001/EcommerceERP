import { describe, expect, it } from "vitest";

import { translate } from "../../lib/i18n";
import { importProblem, webhookUrl } from "./IntegrationsPage";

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
