import { describe, expect, it } from "vitest";

import { readTemplate, templateState, type MessageTemplate } from "../src/contexts/integration/connections/templates";

const now = new Date("2026-12-30T12:00:00Z");
const good: MessageTemplate = { name: "confirm", language: "ar", status: "APPROVED", category: "UTILITY", body: "{{1}} {{2}} {{3}}", values: 3, needsMore: false };
const state = (t: Partial<MessageTemplate>, use = { name: "confirm", values: 3 }, hoursAgo = 1) =>
  templateState(use, "ar", { templates: [{ ...good, ...t }], checkedAt: new Date(now.getTime() - hoursAgo * 3_600_000) }, now).state;

describe("WhatsApp templates", () => {
  it("is ready only when Meta approved exactly what SATURN sends, lately", () => {
    expect(state({})).toBe("ready");
    expect(state({}, undefined, 25)).toBe("old");
    expect(templateState({ name: "confirm", values: 3 }, "ar", null, now)).toEqual({ state: "not_checked", status: null });
  });

  it("never calls another status approved, also one it does not know", () => {
    for (const status of ["PENDING", "REJECTED", "PAUSED", "DISABLED", "SOMETHING_NEW"]) {
      expect(state({ status })).toBe("not_approved");
      expect(state({ status }, undefined, 100)).toBe("not_approved");
    }
  });

  it("says what does not fit", () => {
    expect(state({ name: "other" })).toBe("missing");
    expect(state({ language: "en_US" })).toBe("other_language");
    expect(state({ values: 2 })).toBe("wrong_values");
    expect(state({ needsMore: true })).toBe("needs_more");
  });

  it("reads Meta's shape", () => {
    const raw = (components: unknown) => readTemplate({ name: "t", language: "ar", status: "approved", category: "UTILITY", components });
    const body = { type: "BODY", text: "{{1}}: {{2}} ({{1}})" };
    expect(raw([body, { type: "FOOTER", text: "x" }])).toMatchObject({ status: "APPROVED", values: 2, needsMore: false });
    expect(raw([body, { type: "HEADER", format: "TEXT", text: "Hi" }, { type: "BUTTONS", buttons: [{ type: "QUICK_REPLY", text: "Yes" }] }])).toMatchObject({ needsMore: false });
    expect(raw([body, { type: "HEADER", format: "IMAGE" }])).toMatchObject({ needsMore: true });
    expect(raw([body, { type: "BUTTONS", buttons: [{ type: "URL", url: "https://x.test/{{1}}" }] }])).toMatchObject({ needsMore: true });
    expect(raw([{ type: "BODY", text: "{{first_name}}" }])).toMatchObject({ needsMore: true });
    expect(raw(undefined)).toMatchObject({ needsMore: true });
    expect(readTemplate({ name: "t", language: "ar" })).toBeNull();
  });
});
