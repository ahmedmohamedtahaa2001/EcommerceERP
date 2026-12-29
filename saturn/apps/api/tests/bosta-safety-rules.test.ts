import { describe, expect, it } from "vitest";

import { createDecision, IN_FLIGHT_MS } from "../src/contexts/integration/integrations/bosta/create-guard";
import { mayChangeStatus } from "../src/contexts/integration/integrations/bosta/status";

const t = (iso: string) => new Date(iso);

describe("mayChangeStatus (Bosta updates can arrive late or twice)", () => {
  it("lets a newer update move the shipment", () => {
    expect(
      mayChangeStatus({ current: "in_transit", next: "out_for_delivery", occurredAt: t("2026-12-17T10:00:00Z"), newestRecordedAt: t("2026-12-17T09:00:00Z") }),
    ).toBe(true);
  });

  it("keeps an older update as history only", () => {
    expect(
      mayChangeStatus({ current: "out_for_delivery", next: "in_transit", occurredAt: t("2026-12-17T08:00:00Z"), newestRecordedAt: t("2026-12-17T09:00:00Z") }),
    ).toBe(false);
  });

  it("allows Bosta's own back-and-forth (exception, then out for delivery again)", () => {
    expect(
      mayChangeStatus({ current: "delivery_exception", next: "out_for_delivery", occurredAt: t("2026-12-17T11:00:00Z"), newestRecordedAt: t("2026-12-17T10:00:00Z") }),
    ).toBe(true);
  });

  it("never reopens a delivered parcel with a non-final state", () => {
    expect(
      mayChangeStatus({ current: "delivered", next: "out_for_delivery", occurredAt: t("2026-12-18T10:00:00Z"), newestRecordedAt: t("2026-12-17T10:00:00Z") }),
    ).toBe(false);
  });

  it("moves between final states when newer (delivered, then returned)", () => {
    expect(
      mayChangeStatus({ current: "delivered", next: "returned_to_sender", occurredAt: t("2026-12-18T10:00:00Z"), newestRecordedAt: t("2026-12-17T10:00:00Z") }),
    ).toBe(true);
  });

  it("applies the first update of a new shipment", () => {
    expect(mayChangeStatus({ current: "label_created", next: "carrier_accepted", occurredAt: t("2026-12-17T10:00:00Z"), newestRecordedAt: null })).toBe(true);
  });
});

describe("createDecision (never two Bosta parcels for one order)", () => {
  const now = t("2026-12-17T12:00:00Z");
  const ago = (ms: number) => new Date(now.getTime() - ms);

  it("sends when nothing was sent before, or the last try was refused", () => {
    expect(createDecision(null, now)).toEqual({ kind: "send" });
    expect(createDecision({ status: "failed", createdAt: ago(1000), delivery: null }, now)).toEqual({ kind: "send" });
  });

  it("reuses the parcel Bosta already made instead of making another", () => {
    const delivery = { id: "b1", trackingNumber: "123456" };
    expect(createDecision({ status: "succeeded", createdAt: ago(1000), delivery }, now)).toEqual({ kind: "reuse", delivery });
  });

  it("a request just sent is still in flight", () => {
    expect(createDecision({ status: "pending", createdAt: ago(60_000), delivery: null }, now).kind).toBe("in_flight");
  });

  it("an unanswered request stays unclear however long ago it was: time proves nothing", () => {
    for (const age of [60_000, IN_FLIGHT_MS + 1, 31 * 60_000, 365 * 86_400_000]) {
      expect(createDecision({ status: "unknown", createdAt: ago(age), delivery: null }, now).kind).toBe("unclear");
    }
    expect(createDecision({ status: "pending", createdAt: ago(IN_FLIGHT_MS + 1), delivery: null }, now).kind).toBe("unclear");
    expect(createDecision({ status: "succeeded", createdAt: ago(1000), delivery: null }, now).kind).toBe("unclear");
  });

  it("sends again after a person released it", () => {
    expect(createDecision({ status: "released", createdAt: ago(1000), delivery: null }, now)).toEqual({ kind: "send" });
  });
});
