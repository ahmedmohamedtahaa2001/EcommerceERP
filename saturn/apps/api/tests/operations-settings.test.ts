import { describe, expect, it } from "vitest";

import { EDITABLE_SETTINGS } from "../src/contexts/platform/settings/tenant-settings-routes";

describe("Operations settings validation (MR-02, MR-06, MR-11, MR-16)", () => {
  it("accepts a valid return policy", () => {
    expect(EDITABLE_SETTINGS["returns.policy"]!({ windowDays: 30, finalSaleSkus: ["A"] })).toBeNull();
  });

  it("refuses a return window that is not a whole number of days", () => {
    expect(EDITABLE_SETTINGS["returns.policy"]!({ windowDays: 1.5, finalSaleSkus: [] })).not.toBeNull();
    expect(EDITABLE_SETTINGS["returns.policy"]!({ windowDays: -1, finalSaleSkus: [] })).not.toBeNull();
  });

  it("accepts a valid lead routing config and refuses one without a role", () => {
    expect(EDITABLE_SETTINGS["leads.routing"]!({ agentRole: "sales_agent", offShiftUserIds: [] })).toBeNull();
    expect(EDITABLE_SETTINGS["leads.routing"]!({ agentRole: "", offShiftUserIds: [] })).not.toBeNull();
  });

  it("accepts an HH:MM handover cutoff only", () => {
    expect(EDITABLE_SETTINGS["warehouse.handoverCutoff"]!("18:00")).toBeNull();
    expect(EDITABLE_SETTINGS["warehouse.handoverCutoff"]!("6pm")).not.toBeNull();
  });

  it("keeps the escalation threshold between 1 and 10", () => {
    expect(EDITABLE_SETTINGS["delivery.escalateAfterAttempts"]!(2)).toBeNull();
    expect(EDITABLE_SETTINGS["delivery.escalateAfterAttempts"]!(0)).not.toBeNull();
    expect(EDITABLE_SETTINGS["delivery.escalateAfterAttempts"]!(11)).not.toBeNull();
  });
});
