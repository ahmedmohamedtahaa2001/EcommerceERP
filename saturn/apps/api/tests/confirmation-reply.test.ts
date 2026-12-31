import { normalizeReply } from "@saturn/domain";
import { describe, expect, it } from "vitest";

import { parseConfirmationReply } from "../src/contexts/sales/risk/service";

describe("confirmation reply parsing (Egyptian Arabic and English)", () => {
  it.each([
    ["1", "confirmed"], ["١", "confirmed"], ["تمام", "confirmed"], ["تمام يا فندم", "confirmed"],
    ["أيوه", "confirmed"], ["ايوة", "confirmed"], ["Yes!", "confirmed"], ["ok", "confirmed"],
    ["أكيد", "confirmed"], ["موافق", "confirmed"],
    ["2", "cancelled"], ["٢", "cancelled"], ["لأ", "cancelled"], ["لا شكرا", "cancelled"],
    ["الغي الطلب", "cancelled"], ["مش عايز", "cancelled"], ["cancel", "cancelled"], ["canceling", "cancelled"],
    ["غير العنوان لو سمحت", "changed"], ["عايز أعدل", null], ["change address", "changed"],
    ["", null], ["مين حضرتك؟", null], ["3", null],
  ])("%s → %s", (text, outcome) => {
    expect(parseConfirmationReply(text)).toBe(outcome);
  });

  it("normalizes spelling variants and digits", () => {
    expect(normalizeReply("  أيوة ١٢  ")).toBe("ايوه 12");
    expect(normalizeReply("إلغاءـــ")).toBe("الغاء");
  });
});
