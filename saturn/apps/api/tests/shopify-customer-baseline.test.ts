import { describe, expect, it } from "vitest";

import {
  baselineAfter,
  customerDecision,
  fingerprint,
} from "../src/contexts/integration/integrations/shopify/customer-sync";

const shopify = { fullName: "Mona Ali", email: "mona@example.test", phone: "+201000000001" };
const edited = { ...shopify, fullName: "Mona A. Hassan" };

describe("customer baseline on a read-only store", () => {
  it("keeps a SATURN edit across repeated pulls (the baseline does not move)", () => {
    let stored: string | null = fingerprint(shopify); // agreed before the edit
    for (let pull = 0; pull < 3; pull += 1) {
      const decision = customerDecision(shopify, edited, stored);
      expect(decision).toBe("send");
      stored = baselineAfter(decision, false, edited) ?? stored;
    }
    expect(stored).toBe(fingerprint(shopify));
  });

  it("would lose the edit on the second pull if the baseline moved (old behaviour)", () => {
    const moved = fingerprint(edited);
    expect(customerDecision(shopify, edited, moved)).toBe("take");
  });

  it("stores the agreed details after a take, a send to a writable store, or no change", () => {
    expect(baselineAfter("take", false, shopify)).toBe(fingerprint(shopify));
    expect(baselineAfter("send", true, edited)).toBe(fingerprint(edited));
    expect(baselineAfter("none", false, shopify)).toBe(fingerprint(shopify));
  });
});
