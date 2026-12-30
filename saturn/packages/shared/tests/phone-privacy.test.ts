import { describe, expect, it } from "vitest";

import { maskPhone, maskPhones, maskPhonesInText } from "../src/phone-privacy";

describe("hiding customers' phones", () => {
  it("keeps the last four digits, or nothing", () => {
    expect(maskPhone("+201012345678", "masked")).toBe("•••5678");
    expect(maskPhone("+201012345678", "none")).toBe("•••");
    expect(maskPhone("+201012345678", "full")).toBe("+201012345678");
    expect(maskPhone("12345", "masked")).toBe("•••");
  });

  it("finds them by field, inside text, and in audit rows", () => {
    const at = new Date();
    expect(maskPhones({
      customer: { phone: "+4915112345678", name: "A", otherPhones: ["01012345678"] }, note: "call 0101 234 5678 today",
      changes: [{ field: "phone", from: "+4915112345678" }], at, total: 1012345678, hasPhone: true,
    }, "masked")).toEqual({
      customer: { phone: "•••5678", name: "A", otherPhones: ["•••5678"] }, note: "call •••5678 today",
      changes: [{ field: "phone", from: "•••5678" }], at, total: 1012345678, hasPhone: true,
    });
  });

  it("leaves ids, order numbers and tracking numbers alone", () => {
    for (const text of ["00000000-0000-4000-8000-201012345678", "SKU-01012345678", "9010123456789", "#1024"]) expect(maskPhonesInText(text, "none")).toBe(text);
  });

  it("finds numbers the way people type them, and leaves other numbers", () => {
    for (const typed of ["٠١٠١٢٣٤٥٦٧٨", "010.1234.5678", "1012345678", "+20 10 1234 5678", "0020-1012345678"]) {
      const out = maskPhonesInText(`call ${typed} today`, "masked");
      expect(out, typed).toBe("call •••5678 today");
    }
    expect(maskPhonesInText("طلب ١٢٣٤ بـ ٥٠٠ جنيه", "none")).toBe("طلب ١٢٣٤ بـ ٥٠٠ جنيه");
    expect(maskPhonesInText("ref 201012345678901", "none")).toBe("ref 201012345678901");
  });
});
