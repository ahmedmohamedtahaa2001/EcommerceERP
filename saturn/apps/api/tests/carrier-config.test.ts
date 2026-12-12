import { describe, expect, it } from "vitest";

import { missingCarrierSettings } from "../src/contexts/integration/integrations/carrier-config";

describe("Production carrier settings (audit H3)", () => {
  it("does not check anything outside production", () => {
    expect(missingCarrierSettings({ NODE_ENV: "development" })).toEqual([]);
  });

  it("lists every missing carrier variable in production", () => {
    const missing = missingCarrierSettings({ NODE_ENV: "production", BOSTA_API_KEY: "k" });
    expect(missing).toContain("BOSTA_BASE_URL");
    expect(missing).toContain("POSTA_API_KEY");
    expect(missing).not.toContain("BOSTA_API_KEY");
  });

  it("treats an empty value as missing", () => {
    expect(missingCarrierSettings({ NODE_ENV: "production", JT_API_KEY: "" })).toContain("JT_API_KEY");
  });
});
