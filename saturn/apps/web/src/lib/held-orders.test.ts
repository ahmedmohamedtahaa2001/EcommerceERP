import { describe, expect, it } from "vitest";

import { heldFix, importProblem } from "./held-orders";
import { translate } from "./i18n";

const ar = (key: string, params?: Record<string, string | number>) => translate("ar", key, params);
const en = (key: string, params?: Record<string, string | number>) => translate("en", key, params);

describe("heldFix", () => {
  it.each([
    ["shopify-missing-phone", "x", "shopify"],
    ["shopify-no-items", null, "shopify"],
    ["invalid-request", "customer.email is not valid", "shopify"],
    ["invalid-request", "customer.phone is not a valid Egyptian mobile number", "shopify"],
    ["unknown-sku", "No variant found for sku: TEE-M", "product"],
    ["invalid-request", "lines: too long", "shopify"],
    [null, null, "retry"],
  ] as const)("%s (%s) is fixed in: %s", (errorCode, errorDetail, where) => {
    expect(heldFix({ errorCode, errorDetail })).toBe(where);
  });
});

describe("importProblem", () => {
  it("says an import that never finished was interrupted, not nothing", () => {
    expect(importProblem({ errorCode: null, errorDetail: null }, en)).toBe("Recording it stopped before the end.");
    expect(importProblem({ errorCode: null, errorDetail: null }, ar)).toMatch(/[\u0600-\u06ff]/);
  });
  it("names a bad phone instead of a general data problem", () => {
    expect(importProblem({ errorCode: "invalid-request", errorDetail: "customer.phone is not a valid Egyptian mobile number" }, en)).toContain("phone");
  });
});
