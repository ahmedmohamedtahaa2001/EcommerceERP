import { describe, expect, it } from "vitest";

import { hoursBetween, ratio } from "../src/contexts/fulfillment/delivery-analytics/service";
import {
  DELIVERY_EXCEPTION_SLA_MINUTES,
  planDeliveryException,
} from "../src/contexts/fulfillment/delivery-analytics/exception-routing";

describe("Delivery KPI helpers (MR-09)", () => {
  it("divides safely and rounds to three decimals", () => {
    expect(ratio(1, 3)).toBe(0.333);
    expect(ratio(0, 0)).toBeNull();
  });

  it("measures hours between two instants", () => {
    const a = new Date("2026-01-01T10:00:00Z");
    const b = new Date("2026-01-01T17:30:00Z");
    expect(hoursBetween(a, b)).toBe(7.5);
  });
});

describe("Delivery exception routing (MR-11)", () => {
  it("opens a normal exception task before the escalation limit", () => {
    const plan = planDeliveryException({ attempts: 1, escalateAfter: 2 });
    expect(plan).toEqual({
      reasonCode: "DELIVERY_EXCEPTION",
      slaMinutes: DELIVERY_EXCEPTION_SLA_MINUTES,
      escalate: false,
    });
  });

  it("escalates at the configured attempt count", () => {
    const plan = planDeliveryException({ attempts: 2, escalateAfter: 2 });
    expect(plan.reasonCode).toBe("DELIVERY_ESCALATION");
    expect(plan.escalate).toBe(true);
  });

  it("gives every exception a 2-hour first-response SLA", () => {
    expect(DELIVERY_EXCEPTION_SLA_MINUTES).toBe(120);
  });
});
