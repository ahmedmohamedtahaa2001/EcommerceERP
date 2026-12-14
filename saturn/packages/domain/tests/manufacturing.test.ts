import { describe, expect, it } from "vitest";

import {
  canMoTransition,
  checkCompletion,
  checkRouting,
  checkRunQuantities,
  checkSettlement,
  formatMfgNumber,
  jobStatuses,
  materialRequirements,
  moOutput,
  receivedByJob,
  suggestedToMake,
  toTenThousandths,
  topologicalOrder,
  type JobState,
  type RoutingLink,
} from "../src/manufacturing";

const job = (key: string, over: Partial<JobState> = {}): JobState => ({
  key,
  good: 0,
  rework: 0,
  scrap: 0,
  hold: 0,
  skipped: false,
  cancelled: false,
  hasOpenRun: false,
  ...over,
});

// Printed and embroidered hoodie: cutting feeds printing and embroidery in
// parallel; sewing waits for both (merge gate), then finishing and packing.
const STEPS = ["cut", "print", "embroider", "sew", "finish", "pack"];
const LINKS: RoutingLink[] = [
  { from: "cut", to: "print" },
  { from: "cut", to: "embroider" },
  { from: "print", to: "sew" },
  { from: "embroider", to: "sew" },
  { from: "sew", to: "finish" },
  { from: "finish", to: "pack" },
];

describe("routing graph", () => {
  it("accepts a parallel routing with a merge gate", () => {
    expect(checkRouting(STEPS, LINKS)).toEqual([]);
    const order = topologicalOrder(STEPS, LINKS);
    expect(order.indexOf("sew")).toBeGreaterThan(order.indexOf("print"));
    expect(order.indexOf("sew")).toBeGreaterThan(order.indexOf("embroider"));
  });

  it("refuses a cycle and names the steps on it", () => {
    const problems = checkRouting(["a", "b", "c"], [
      { from: "a", to: "b" },
      { from: "b", to: "c" },
      { from: "c", to: "b" },
    ]);
    expect(problems).toEqual([{ code: "cycle", steps: ["b", "c"] }]);
  });

  it("refuses empty routings, unknown steps, self links and repeated links", () => {
    expect(checkRouting([], [])).toEqual([{ code: "empty" }]);
    expect(checkRouting(["a"], [{ from: "a", to: "z" }])).toContainEqual({ code: "unknown_step", step: "z" });
    expect(checkRouting(["a"], [{ from: "a", to: "a" }])).toContainEqual({ code: "self_link", step: "a" });
    expect(checkRouting(["a", "b"], [{ from: "a", to: "b" }, { from: "a", to: "b" }])).toContainEqual({
      code: "duplicate_link",
      from: "a",
      to: "b",
    });
    expect(checkRouting(["a", "a"], [])).toContainEqual({ code: "duplicate_step", step: "a" });
  });
});

describe("quantities through the routing", () => {
  it("sewing receives only what both printing and embroidery finished", () => {
    const jobs = [
      job("cut", { good: 100 }),
      job("print", { good: 90, scrap: 10 }),
      job("embroider", { good: 70 }),
      job("sew"),
      job("finish"),
      job("pack"),
    ];
    const received = receivedByJob(jobs, LINKS, 100);
    expect(received.get("cut")).toBe(100);
    expect(received.get("print")).toBe(100);
    expect(received.get("sew")).toBe(70);
    expect(received.get("finish")).toBe(0);
  });

  it("a skipped step passes on what it received", () => {
    const jobs = [job("a", { good: 50 }), job("b", { skipped: true }), job("c")];
    const links = [{ from: "a", to: "b" }, { from: "b", to: "c" }];
    expect(receivedByJob(jobs, links, 50).get("c")).toBe(50);
  });

  it("refuses a run that books more than the job received", () => {
    expect(checkRunQuantities({ good: 60, rework: 0, scrap: 0, hold: 0 }, 100, 50)).toEqual({
      code: "exceeds_input",
      available: 50,
      requested: 60,
    });
    expect(checkRunQuantities({ good: 45, rework: 3, scrap: 2, hold: 0 }, 100, 50)).toBeNull();
  });

  it("refuses negative and fractional pieces", () => {
    expect(checkRunQuantities({ good: -1, rework: 0, scrap: 0, hold: 0 }, 10, 0)).toEqual({ code: "negative", field: "good" });
    expect(checkRunQuantities({ good: 1.5, rework: 0, scrap: 0, hold: 0 }, 10, 0)).toEqual({ code: "not_whole", field: "good" });
  });

  it("settles rework and hold only up to what is in the bucket", () => {
    const counts = { good: 40, rework: 5, scrap: 0, hold: 2 };
    expect(checkSettlement("rework", 4, 1, counts)).toBeNull();
    expect(checkSettlement("hold", 3, 0, counts)).toEqual({ code: "exceeds_bucket", bucket: "hold", available: 2, requested: 3 });
    expect(checkSettlement("rework", 0, 0, counts)).toEqual({ code: "invalid", reason: "empty" });
  });
});

describe("job status", () => {
  it("is computed from quantities and predecessors", () => {
    const jobs = [
      job("cut", { good: 100 }),
      job("print", { good: 40, hasOpenRun: true }),
      job("embroider", { good: 100 }),
      job("sew", { good: 20 }),
      job("finish"),
      job("pack"),
    ];
    const s = jobStatuses(jobs, LINKS, 100);
    expect(s.get("cut")).toBe("completed");
    expect(s.get("print")).toBe("in_progress");
    expect(s.get("embroider")).toBe("completed");
    // Sewing finished all it received (40) but printing is still going.
    expect(s.get("sew")).toBe("paused");
    expect(s.get("finish")).toBe("ready");
    expect(s.get("pack")).toBe("waiting");
  });

  it("is not completed while rework or hold pieces are open", () => {
    const s = jobStatuses([job("a", { good: 8, rework: 2 })], [], 10);
    expect(s.get("a")).toBe("paused");
  });
});

describe("MO completion", () => {
  const links = [{ from: "a", to: "b" }];
  it("needs every job done and the lines to add up to the output", () => {
    const done = [job("a", { good: 10 }), job("b", { good: 9, scrap: 1 })];
    const statuses = jobStatuses(done, links, 10);
    const output = moOutput(done, links, 10);
    expect(output).toBe(9);
    expect(checkCompletion(statuses, output, { l1: 5, l2: 4 }, ["l1", "l2"])).toBeNull();
    expect(checkCompletion(statuses, output, { l1: 5, l2: 5 }, ["l1", "l2"])).toEqual({
      code: "total_mismatch",
      output: 9,
      entered: 10,
    });
  });

  it("refuses while a job is open", () => {
    const open = [job("a", { good: 10 }), job("b", { good: 5 })];
    expect(checkCompletion(jobStatuses(open, links, 10), 5, { l1: 5 }, ["l1"])).toEqual({
      code: "jobs_open",
      steps: ["b"],
    });
  });

  it("follows the MO lifecycle", () => {
    expect(canMoTransition("draft", "released")).toBe(true);
    expect(canMoTransition("released", "cancelled")).toBe(true);
    expect(canMoTransition("in_progress", "cancelled")).toBe(false);
    expect(canMoTransition("completed", "draft")).toBe(false);
  });
});

describe("material requirements", () => {
  it("adds waste and applies variant-only lines to their variant", () => {
    const req = materialRequirements(
      [
        { materialId: "fabric-black", quantityPerPiece: "1.2", wastePercent: "5", variantId: "black-m" },
        { materialId: "label", quantityPerPiece: 1, wastePercent: 0, variantId: null },
        { materialId: "thread", quantityPerPiece: "0.1", wastePercent: "0", variantId: null },
      ],
      [
        { variantId: "black-m", quantity: 500 },
        { variantId: "grey-m", quantity: 200 },
      ],
    );
    expect(req.get("fabric-black")).toBe(630); // 1.2 × 500 × 1.05
    expect(req.get("label")).toBe(700);
    expect(req.get("thread")).toBe(70); // no floating-point drift
  });

  it("parses decimals exactly", () => {
    expect(toTenThousandths("0.3")).toBe(3000);
    expect(toTenThousandths("1.23456")).toBeNull();
    expect(toTenThousandths("-1")).toBeNull();
  });
});

describe("numbers and planning", () => {
  it("formats document numbers", () => {
    expect(formatMfgNumber("MO", 2026, 1)).toBe("MO-2026-0001");
    expect(formatMfgNumber("DM", 2026, 12345)).toBe("DM-2026-12345");
  });

  it("suggests what to make from demand, plans and stock", () => {
    expect(suggestedToMake({ openDemand: 300, allocated: 0, availableStock: 50 })).toBe(250);
    expect(suggestedToMake({ openDemand: 300, allocated: 280, availableStock: 50 })).toBe(0);
    expect(suggestedToMake({ openDemand: 200, allocated: 0, availableStock: -5 })).toBe(200);
  });
});
