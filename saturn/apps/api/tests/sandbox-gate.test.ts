import { describe, expect, it } from "vitest";

import { sandboxResetAllowed } from "../src/contexts/platform/sandbox/routes";

describe("Sandbox reset gate (audit H1)", () => {
  it("refuses by default", () => {
    expect(sandboxResetAllowed({})).toBe(false);
  });
  it("allows only when explicitly enabled outside production", () => {
    expect(sandboxResetAllowed({ SANDBOX_RESET_ENABLED: "1" })).toBe(true);
    expect(sandboxResetAllowed({ SANDBOX_RESET_ENABLED: "1", NODE_ENV: "production" })).toBe(false);
    expect(sandboxResetAllowed({ SANDBOX_RESET_ENABLED: "true" })).toBe(false);
  });
});
