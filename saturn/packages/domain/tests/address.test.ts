import { describe, expect, it } from "vitest";

import { addressProblems } from "../src/address";

const at = (line1: string | null, city: string | null = "مدينة نصر", governorateCode: string | null = "CAI", line2: string | null = null) =>
  addressProblems({ line1, city, governorateCode, line2 });

describe("addressProblems", () => {
  it.each([
    ["12 شارع عباس العقاد", "مدينة نصر"],
    ["١٢ شارع عباس العقاد", "مدينة نصر"],
    ["شارع التحرير بجوار مسجد النور", "الدقي"],
    ["عزبة الشيخ علي أمام المدرسة", "طنطا"],
    ["12 Abbas El Akkad St", "Nasr City"],
    ["Tahrir street next to the pharmacy", "Dokki"],
    ["بيت الحاج محمود، قرية ميت غراب", "السنبلاوين"],
    // The area is inside the street line.
    ["عمارة 5 شارع النصر المعادي الجديدة", "القاهرة"],
  ])("finds nothing wrong with %s", (line1, city) => {
    expect(at(line1, city)).toEqual([]);
  });

  it("asks for a governorate", () => {
    expect(at("12 شارع عباس العقاد", "مدينة نصر", null)).toEqual(["no_governorate"]);
  });

  it("calls an address too short when it only repeats the city", () => {
    expect(at("القاهرة", "القاهرة")).toEqual(["too_short"]);
    expect(at("Cairo Egypt", "Cairo")).toEqual(["too_short"]);
    expect(at("شقة 3")).toEqual(["too_short"]);
    expect(at(null, null, null)).toEqual(["no_governorate", "too_short"]);
  });

  it("asks for the area when it is only the governorate again", () => {
    expect(at("12 شارع النصر", "القاهره")).toEqual(["no_area"]);
    expect(at("12 El Nasr street", null)).toEqual(["no_area"]);
  });

  it("asks for a building or a landmark", () => {
    expect(at("شارع عباس العقاد")).toEqual(["no_street_or_landmark"]);
    expect(at("شارع عباس العقاد", "مدينة نصر", "CAI", "الدور الثالث شقة 5")).toEqual([]);
    // "بيتزا" is not "بيت".
    expect(at("شارع بيتزا الملك")).toEqual(["no_street_or_landmark"]);
  });
});
