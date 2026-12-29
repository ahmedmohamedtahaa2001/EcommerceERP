import { describe, expect, it } from "vitest";

import { codState } from "./payment-state";

const cod = (status: string, amountMinor: number, collectedMinor: number) =>
  codState({ method: "cod", status, amountMinor, collectedMinor });

describe("COD state on the order page", () => {
  it("shows what is collected and what is left", () => {
    expect(cod("partially_collected", 50_000, 30_000)).toMatchObject({
      state: "partially_collected", known: true, collectedMinor: 30_000, outstandingMinor: 20_000, overMinor: 0,
    });
    expect(cod("collected", 50_000, 50_000)).toMatchObject({ outstandingMinor: 0, overMinor: 0 });
  });

  it("shows more than was due as over-collected, and a reversal as nothing collected", () => {
    expect(cod("collected", 50_000, 60_000)).toMatchObject({ outstandingMinor: 0, overMinor: 10_000 });
    expect(cod("pending", 50_000, -5_000)).toMatchObject({ collectedMinor: -5_000, outstandingMinor: 50_000, overMinor: 0 });
  });

  it("leaves prepaid orders alone and doesn't hide a state it doesn't know", () => {
    expect(codState({ method: "prepaid", status: "pending", amountMinor: 1, collectedMinor: 0 })).toBeNull();
    expect(cod("pending_collection", 1, 0)?.state).toBe("pending");
    expect(cod("odd", 1, 0)).toMatchObject({ state: "odd", known: false });
  });
});
