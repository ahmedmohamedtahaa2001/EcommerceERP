import { describe, expect, it } from "vitest";

import { callTimeOn, daysToOffer, readTap, REASONS_TO_ASK, requestIdOf } from "../src/contexts/sales/confirmations/by-message";

const TASK = "0f8fad5b-d9cb-469f-a165-70867728950e";

describe("answers by message", () => {
  it("reads only the ids SATURN gives out", () => {
    expect(readTap(`cod_cancel:${TASK}`)).toEqual({ kind: "cancel", taskId: TASK });
    expect(readTap(`cod_day:${TASK}:2027-01-01`)).toEqual({ kind: "day", taskId: TASK, day: "2027-01-01" });
    expect(readTap(`cod_why:${TASK}:price`)).toEqual({ kind: "why", taskId: TASK, reason: "price" });
    for (const id of [undefined, "cod_confirm", `cod_day:${TASK}:soon`, `cod_why:${TASK}:customer_reply`, `cod_drop:${TASK}`, "cod_cancel:x"]) expect(readTap(id)).toBeNull();
  });
  it("offers days in Egypt's calendar, also just after midnight there", () => {
    expect(daysToOffer(new Date("2026-12-30T22:30:00Z")).map((d) => d.day)).toEqual(["2027-01-01", "2027-01-02", "2027-01-03"]);
  });
  it("calls at 10:00 in Cairo, in winter and in summer time", () => {
    expect(callTimeOn("2027-01-05").toISOString()).toBe("2027-01-05T08:00:00.000Z");
    expect(callTimeOn("2027-07-05").toISOString()).toBe("2027-07-05T07:00:00.000Z");
  });
  it("fits WhatsApp's limits", () => {
    for (const r of REASONS_TO_ASK) expect(r.title.length).toBeLessThanOrEqual(24);
    for (let i = 0; i < 365; i++) for (const d of daysToOffer(new Date(Date.UTC(2027, 0, 1 + i, 12)))) expect(d.title.length).toBeLessThan(20);
  });
  it("gives one message one number", () => {
    expect(requestIdOf("wamid.1")).toBe(requestIdOf("wamid.1"));
    expect(requestIdOf("wamid.1")).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});
