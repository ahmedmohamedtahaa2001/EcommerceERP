import { describe, expect, it } from "vitest";

import { csvSettlementParser, SettlementError } from "../src/contexts/finance/settlements/service";

/**
 * Courier statements are money records: an amount the parser can't read is
 * refused with its row, never saved as 0 or as a different number.
 * Design: docs/engineering/p0-cod-partial-collection/DOMAIN_DESIGN.md §4.
 */
const parse = (...rows: string[]) => csvSettlementParser("bosta").parse(rows.join("\n"));

/** The refusal of a file, or a failed test when it was accepted. */
function refusal(...rows: string[]): SettlementError & { code?: string } {
  let lines: unknown;
  try {
    lines = parse(...rows);
  } catch (error) {
    expect(error).toBeInstanceOf(SettlementError);
    return error as SettlementError & { code?: string };
  }
  throw new Error(`accepted as ${JSON.stringify(lines)}`);
}

describe("COD statement parser: SATURN's simple format (piastres)", () => {
  const header = "tracking,amount,currency,deduction_type,deduction_amount";

  it("reads whole piastres, negative reversals, and an amount with its fee on one line", () => {
    expect(parse(header, "T1,15000,EGP,delivery_fee,500", "T2,-15000,EGP,,", "T3,0,EGP,return_fee,700")).toEqual([
      { trackingNumber: "T1", amountMinor: 15_000, currency: "EGP", deductionType: "delivery_fee", deductionMinor: 500 },
      { trackingNumber: "T2", amountMinor: -15_000, currency: "EGP" },
      { trackingNumber: "T3", amountMinor: 0, currency: "EGP", deductionType: "return_fee", deductionMinor: 700 },
    ].map((line) => expect.objectContaining(line)));
  });

  it.each(["", "-"])("an amount of %j is no cash", (raw) => {
    expect(parse(header, `T1,${raw},EGP,,`)![0]).toMatchObject({ amountMinor: 0 });
  });

  it.each(["150.75", '"15,000"', "1e5", "N/A", "(500)", "500 USD", "0x10", "99999999999"])(
    "refuses the amount %s instead of saving another number", (raw) => {
      expect(refusal(header, `T1,${raw},EGP,,`)).toMatchObject({ statusCode: 400, code: "settlement-unreadable" });
    });

  it("refuses a fee it can't read", () => {
    expect(refusal(header, "T1,15000,EGP,delivery_fee,N/A")).toMatchObject({ statusCode: 400, code: "settlement-unreadable" });
  });

  it("refuses a currency it doesn't know; no currency named means the order's", () => {
    expect(refusal(header, "T1,15000,XYZZY,,")).toMatchObject({ statusCode: 400, code: "settlement-unreadable" });
    expect(parse(header, "T1,15000,,,")![0]).toMatchObject({ currency: null });
    expect(parse("tracking,amount", "T1,15000")![0]).toMatchObject({ currency: null });
  });

  it("the refusal names the row", () => {
    const error = refusal(header, "T1,15000,EGP,,", "T2,N/A,EGP,,", "T3,15000,EGP,,") as SettlementError & { problemParams?: unknown };
    // Row 3 of the file, or the second parcel: either finds it.
    expect(`${error.message} ${JSON.stringify(error.problemParams ?? {})}`).toMatch(/(^|\D)[23](\D|$)/);
  });

  it("takes 'amount', never 'net', whichever comes first", () => {
    expect(parse("tracking,net,amount", "T1,14500,15000")![0]).toMatchObject({ amountMinor: 15_000 });
    expect(parse("tracking,amount,net", "T1,15000,14500")![0]).toMatchObject({ amountMinor: 15_000 });
  });

  it("a file whose only money column is 'net' is not accepted", () => {
    let lines: unknown = null;
    try {
      lines = parse("tracking,net,currency", "T1,14500,EGP");
    } catch (error) {
      expect(error).toMatchObject({ statusCode: 400 });
    }
    expect(lines).toBeNull();
  });
});

describe("COD statement parser: the courier's export (pounds)", () => {
  it("keeps cash and fees apart, one line each", () => {
    expect(parse("Tracking Number,Business Reference,COD,Shipping Fees,COD Fees,Return Fees", 'T1,#1001,"1,250.50",65,EGP 12.5,0')).toEqual([
      expect.objectContaining({ trackingNumber: "T1", orderRef: "#1001", amountMinor: 125_050 }),
      expect.objectContaining({ trackingNumber: "T1", amountMinor: 0, deductionType: "delivery_fee", deductionMinor: 6_500 }),
      expect.objectContaining({ trackingNumber: "T1", amountMinor: 0, deductionType: "cod_commission", deductionMinor: 1_250 }),
    ]);
  });

  it("reads Arabic headers", () => {
    expect(parse("رقم التتبع,رقم الطلب,المبلغ المحصل,مصاريف الشحن,عمولة التحصيل", "T1,1001,300.50,50,5")).toEqual([
      expect.objectContaining({ trackingNumber: "T1", orderRef: "1001", amountMinor: 30_050 }),
      expect.objectContaining({ amountMinor: 0, deductionType: "delivery_fee", deductionMinor: 5_000 }),
      expect.objectContaining({ amountMinor: 0, deductionType: "cod_commission", deductionMinor: 500 }),
    ]);
  });

  it("no cash reported (blank or '-') is 0, and the fee still counts", () => {
    for (const cash of ["", "-"]) {
      const lines = parse("Tracking Number,COD,Shipping Fees", `T1,${cash},50`)!;
      expect(lines.reduce((sum, l) => sum + l.amountMinor, 0)).toBe(0);
      expect(lines).toContainEqual(expect.objectContaining({ deductionType: "delivery_fee", deductionMinor: 5_000 }));
    }
  });

  it.each(["N/A", "(500)", '"1.250,50"', "500.505", "500 USD", "99999999999"])("refuses the amount %s", (raw) => {
    expect(refusal("Tracking Number,COD,Shipping Fees", `T1,${raw},50`)).toMatchObject({ statusCode: 400, code: "settlement-unreadable" });
  });

  it("refuses a fee it can't read", () => {
    expect(refusal("Tracking Number,COD,Shipping Fees", "T1,500,N/A")).toMatchObject({ statusCode: 400, code: "settlement-unreadable" });
  });

  it("uses what was collected, not what was to be collected, whichever column comes first", () => {
    for (const [header, row] of [
      ["Tracking Number,COD Amount,Collected Amount", "T1,500,300"],
      ["Tracking Number,Collected Amount,COD Amount", "T1,300,500"],
      ["Tracking Number,COD,Cash Collected", "T1,500,300"],
    ] as const) {
      expect(parse(header, row), header).toEqual([expect.objectContaining({ amountMinor: 30_000 })]);
    }
  });

  it("a net column beside COD is ignored: amounts stay in pounds and fees are read", () => {
    expect(parse("Tracking Number,COD,Shipping Fees,Net", "T1,500,50,450")).toEqual([
      expect.objectContaining({ amountMinor: 50_000 }),
      expect.objectContaining({ amountMinor: 0, deductionType: "delivery_fee", deductionMinor: 5_000 }),
    ]);
  });
});

describe("COD statement parser: which cell is which", () => {
  const unreadable = { statusCode: 400, code: "settlement-unreadable" };
  const cash = (...rows: string[]) => parse(...rows)!.reduce((sum, l) => sum + l.amountMinor, 0);
  const fees = (...rows: string[]) => parse(...rows)!.reduce((sum, l) => sum + (l.deductionMinor ?? 0), 0);

  it.each([
    ["a fee of 1,900", ["Tracking;Shipping Fees;COD;Notes", "T;1,900;300;"], 30_000, 190_000],
    ["an address", ["Tracking;Address;COD;Shipping Fees;Notes", "T;Nasr St, 1200;300;50;"], 30_000, 5_000],
    ["cash of 1,250.50", ["Tracking Number;COD;Shipping Fees;Notes", "T1;1,250.50;50;"], 125_050, 5_000],
    ["tabs, with commas and semicolons in a note", ["Tracking\tNotes\tCOD\tShipping Fees", "T1\ta, 1; b, 2\t300\t50"], 30_000, 5_000],
    ["commas inside a quoted header", ['Tracking;COD;Shipping Fees;"Notes, one, two, three"', "T1;300;50;x, y"], 30_000, 5_000],
  ])("the header's delimiter splits the rows: %s", (_name, rows, amount, fee) => {
    expect([cash(...rows), fees(...rows)]).toEqual([amount, fee]);
  });

  it("a decimal comma is refused, not read as another cell", () => {
    expect(refusal("Tracking Number;COD;Shipping Fees;Notes", "T1;500,50;40;")).toMatchObject(unreadable);
  });

  it.each([";", "\t"])("split by %j, extra empty cells at the end are fine only when every row has them", (d) => {
    const row = (cells: string) => cells.replaceAll("|", d);
    const header = row("Tracking Number|COD|Shipping Fees");
    expect(cash(header, row("T1|500|50||"), "", row("T2|300|50||"))).toBe(80_000);
    expect(refusal(header, row("T1|500|50|"), row("T2|300|50"))).toMatchObject(unreadable);
    expect(refusal(header, row("T1|500|50|9"))).toMatchObject(unreadable);
  });

  // An unquoted 1,900 pushes the cells along, and an empty last one hides it:
  // the 900 would be read as the cash. One such row, or every row, looks regular.
  it.each([
    ["a fee of 1,900 before the cash", ["Tracking,Shipping Fees,COD,Notes", "T1,1,900,300,"]],
    ["cash of 1,250.50 in every row", ["Tracking Number,COD,Shipping Fees,Notes", "T1,1,250.50,50,", "T2,2,300.00,50,"]],
    ["15,000 piastres", ["tracking,amount,note", "T1,15,000,"]],
    ["only empty cells", ["Tracking Number,COD,Shipping Fees", "T1,500,50,", "T2,300,50,"]],
    ["a value", ["Tracking Number,COD,Shipping Fees", "T1,500,50,9"]],
  ])("a comma file with more cells than its header is refused: %s", (_name, rows) => {
    const error = refusal(...rows) as SettlementError & { problemParams?: { rows: string } };
    expect(error).toMatchObject(unreadable);
    expect(error.problemParams!.rows).toMatch(/^2\b/);
  });

  it("a row that ends before a column in use is refused; an empty cell is still no cash", () => {
    const header = "Tracking Number,COD,Shipping Fees,Notes";
    for (const row of ["T1", "T1,500"]) expect(refusal(header, "T0,500,50,", row), row).toMatchObject(unreadable);
    expect(cash(header, "T1,500,50")).toBe(50_000); // only the note is missing
    expect(cash(header, "T1,,50,")).toBe(0);
    expect(refusal("tracking,amount,currency", "T1")).toMatchObject(unreadable);
  });

  it.each(["جنيه", "ج.م", "LE", "L.E.", "EGP", "egp"])("the currency %s is the Egyptian pound", (name) => {
    expect(parse("tracking,amount,currency", `T1,15000,${name}`)![0]).toMatchObject({ amountMinor: 15_000, currency: "EGP" });
    expect(parse("Tracking Number,COD,Currency", `T1,150,${name}`)![0]).toMatchObject({ amountMinor: 15_000, currency: "EGP" });
  });

  it("a fee of an unknown kind is kept as 'other'", () => {
    const header = "tracking,amount,currency,deduction_type,deduction_amount";
    for (const kind of ["handling", ""]) {
      expect(parse(header, `T1,15000,EGP,${kind},700`)![0]).toMatchObject({ amountMinor: 15_000, deductionType: "other", deductionMinor: 700 });
    }
    expect(fees(header, "T1,15000,EGP,handling,")).toBe(0);
  });
});

it("a file with no tracking or money column is still not this carrier's", () => {
  expect(parse("a,b", "1,2")).toBeNull();
  expect(parse("tracking,weight", "T1,2")).toBeNull();
});

describe("fee columns of no known type are never dropped silently", () => {
  const fees = (header: string, row: string) =>
    parse(header, row)!.filter((l) => l.deductionMinor).map((l) => [l.deductionType, l.deductionMinor]);
  it.each([
    ["tracking,COD,fees", "T1,225,10", [["other", 1000]]],
    ["tracking,COD,Total Fees", "T1,225,10", [["other", 1000]]],
    ["رقم التتبع,التحصيل,إجمالي الرسوم", "T1,225,10", [["other", 1000]]],
    // The parts are listed: their sum isn't a further fee.
    ["tracking,COD,Shipping Fees,Total Fees", "T1,225,8,8", [["delivery_fee", 800]]],
    ["tracking,COD,Shipping Fees,Insurance Fee,Packing Fee,Fees", "T1,225,8,2,1,11", [["delivery_fee", 800], ["other", 300]]],
    ["tracking,COD,Fee type", "T1,225,shipping", []],
  ])("%s", (header, row, expected) => {
    expect(fees(header, row)).toEqual(expected);
  });
  it("one that can't be read refuses the file", () => {
    expect(refusal("tracking,COD,fees", "T1,225,ten").code).toBe("settlement-unreadable");
  });
});
