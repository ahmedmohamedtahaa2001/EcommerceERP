/**
 * Manufacturing: the factory's business rules, free of database and HTTP.
 *
 * - routing graphs (steps and links): checks and order;
 * - the quantity law of an operation job:
 *     received = good + rework + scrap + hold + remaining;
 * - job status, computed from quantities (never set by hand);
 * - manufacturing order (MO) lifecycle;
 * - material requirements from a BOM;
 * - document numbers and the planning suggestion.
 *
 * Spec: saturn/docs/plans/2026-12-14-manufacturing.md.
 */

export const MFG_DEPARTMENTS = [
  "cutting",
  "sewing",
  "washing",
  "printing",
  "embroidery",
  "finishing",
  "packing",
  "other",
] as const;
export type MfgDepartment = (typeof MFG_DEPARTMENTS)[number];

export const MFG_EXECUTION_TYPES = ["in_house", "outsourced"] as const;
export type MfgExecutionType = (typeof MFG_EXECUTION_TYPES)[number];

export const MFG_MATERIAL_CATEGORIES = [
  "fabric",
  "trim",
  "thread",
  "label",
  "packaging",
  "chemical",
  "other",
] as const;
export type MfgMaterialCategory = (typeof MFG_MATERIAL_CATEGORIES)[number];

/** Units a material is counted in. Quantities keep 4 decimals. */
export const MFG_UNITS = ["m", "cm", "kg", "g", "piece", "cone", "roll", "liter"] as const;
export type MfgUnit = (typeof MFG_UNITS)[number];

/** BOM and routing versions. Only a draft can be edited. */
export const MFG_VERSION_STATUSES = ["draft", "active", "archived"] as const;
export type MfgVersionStatus = (typeof MFG_VERSION_STATUSES)[number];

export const MFG_DEMAND_SOURCES = ["sales_order", "replenishment", "manual"] as const;
export type MfgDemandSource = (typeof MFG_DEMAND_SOURCES)[number];

export const MFG_DEMAND_STATUSES = ["open", "fulfilled", "cancelled"] as const;
export type MfgDemandStatus = (typeof MFG_DEMAND_STATUSES)[number];

export const MFG_PRIORITIES = ["low", "normal", "high", "urgent"] as const;
export type MfgPriority = (typeof MFG_PRIORITIES)[number];

// ---------------------------------------------------------------------------
// Manufacturing order lifecycle
// ---------------------------------------------------------------------------

export const MO_STATUSES = ["draft", "released", "in_progress", "on_hold", "completed", "cancelled"] as const;
export type MoStatus = (typeof MO_STATUSES)[number];

const MO_TRANSITIONS: Readonly<Record<MoStatus, readonly MoStatus[]>> = {
  draft: ["released", "cancelled"],
  // A released MO with no work recorded can still be cancelled; the service
  // refuses it once a run exists.
  released: ["in_progress", "on_hold", "cancelled"],
  in_progress: ["on_hold", "completed"],
  // Resuming goes back to the status it was held from.
  on_hold: ["released", "in_progress", "cancelled"],
  completed: [],
  cancelled: [],
};

export function canMoTransition(from: MoStatus, to: MoStatus): boolean {
  return MO_TRANSITIONS[from].includes(to);
}

export function moTransitionsFrom(from: MoStatus): readonly MoStatus[] {
  return MO_TRANSITIONS[from];
}

// ---------------------------------------------------------------------------
// Routing graph
// ---------------------------------------------------------------------------

export interface RoutingLink {
  from: string;
  to: string;
}

export type RoutingProblem =
  | { code: "empty" }
  | { code: "duplicate_step"; step: string }
  | { code: "unknown_step"; step: string }
  | { code: "self_link"; step: string }
  | { code: "duplicate_link"; from: string; to: string }
  | { code: "cycle"; steps: string[] };

/**
 * Everything wrong with a routing graph (empty when it is valid): steps are
 * unique, links name existing steps, no step links to itself, no link is
 * repeated, and there is no cycle.
 */
export function checkRouting(stepKeys: readonly string[], links: readonly RoutingLink[]): RoutingProblem[] {
  const problems: RoutingProblem[] = [];
  if (stepKeys.length === 0) return [{ code: "empty" }];
  const steps = new Set<string>();
  for (const key of stepKeys) {
    if (steps.has(key)) problems.push({ code: "duplicate_step", step: key });
    steps.add(key);
  }
  const seen = new Set<string>();
  for (const link of links) {
    for (const end of [link.from, link.to]) {
      if (!steps.has(end)) problems.push({ code: "unknown_step", step: end });
    }
    if (link.from === link.to) problems.push({ code: "self_link", step: link.from });
    const id = `${link.from}\u0000${link.to}`;
    if (seen.has(id)) problems.push({ code: "duplicate_link", from: link.from, to: link.to });
    seen.add(id);
  }
  if (problems.length > 0) return problems;
  const order = topologicalOrder(stepKeys, links);
  if (order.length < steps.size) {
    const placed = new Set(order);
    problems.push({ code: "cycle", steps: stepKeys.filter((k) => !placed.has(k)) });
  }
  return problems;
}

/**
 * Steps in an order where every step comes after its predecessors (Kahn's
 * algorithm, keeping the given order among steps that are free at the same
 * time). Steps on a cycle are left out, so a shorter result means a cycle.
 */
export function topologicalOrder(stepKeys: readonly string[], links: readonly RoutingLink[]): string[] {
  const indegree = new Map<string, number>(stepKeys.map((k) => [k, 0]));
  const successors = new Map<string, string[]>(stepKeys.map((k) => [k, []]));
  for (const { from, to } of links) {
    if (!indegree.has(from) || !indegree.has(to)) continue;
    indegree.set(to, (indegree.get(to) ?? 0) + 1);
    successors.get(from)!.push(to);
  }
  const position = new Map(stepKeys.map((k, i) => [k, i]));
  const ready = stepKeys.filter((k) => indegree.get(k) === 0);
  const order: string[] = [];
  while (ready.length > 0) {
    ready.sort((a, b) => position.get(a)! - position.get(b)!);
    const next = ready.shift()!;
    order.push(next);
    for (const succ of successors.get(next)!) {
      const left = indegree.get(succ)! - 1;
      indegree.set(succ, left);
      if (left === 0) ready.push(succ);
    }
  }
  return order;
}

/** Each step's direct predecessors. */
export function predecessorMap(stepKeys: readonly string[], links: readonly RoutingLink[]): Map<string, string[]> {
  const preds = new Map<string, string[]>(stepKeys.map((k) => [k, []]));
  for (const { from, to } of links) preds.get(to)?.push(from);
  return preds;
}

/** Steps nothing follows: the routing's final output comes from them. */
export function terminalSteps(stepKeys: readonly string[], links: readonly RoutingLink[]): string[] {
  const hasSuccessor = new Set(links.map((l) => l.from));
  return stepKeys.filter((k) => !hasSuccessor.has(k));
}

// ---------------------------------------------------------------------------
// Operation jobs: the quantity law and status
// ---------------------------------------------------------------------------

export const JOB_STATUSES = [
  "waiting",
  "ready",
  "in_progress",
  "paused",
  "completed",
  "skipped",
  "cancelled",
] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

export interface JobCounts {
  good: number;
  rework: number;
  scrap: number;
  hold: number;
}

export interface JobState extends JobCounts {
  key: string;
  skipped: boolean;
  cancelled: boolean;
  hasOpenRun: boolean;
}

/** Pieces a job has taken and accounted for. */
export function processedQty(counts: JobCounts): number {
  return counts.good + counts.rework + counts.scrap + counts.hold;
}

/**
 * How many pieces each job has received, from the MO's planned quantity at
 * the first steps and from predecessors after that. A merge step (several
 * predecessors) receives only what all of them finished: the smallest good
 * output. A skipped step passes on what it received.
 */
export function receivedByJob(
  jobs: readonly JobState[],
  links: readonly RoutingLink[],
  plannedQty: number,
): Map<string, number> {
  const keys = jobs.map((j) => j.key);
  const byKey = new Map(jobs.map((j) => [j.key, j]));
  const preds = predecessorMap(keys, links);
  const received = new Map<string, number>();
  const output = (key: string): number => {
    const job = byKey.get(key)!;
    return job.skipped ? (received.get(key) ?? 0) : job.good;
  };
  for (const key of topologicalOrder(keys, links)) {
    const from = preds.get(key) ?? [];
    received.set(key, from.length === 0 ? plannedQty : Math.min(...from.map(output)));
  }
  return received;
}

/** Each job's status, from its quantities and its predecessors' (in one pass, in graph order). */
export function jobStatuses(
  jobs: readonly JobState[],
  links: readonly RoutingLink[],
  plannedQty: number,
): Map<string, JobStatus> {
  const keys = jobs.map((j) => j.key);
  const byKey = new Map(jobs.map((j) => [j.key, j]));
  const preds = predecessorMap(keys, links);
  const received = receivedByJob(jobs, links, plannedQty);
  const status = new Map<string, JobStatus>();
  for (const key of topologicalOrder(keys, links)) {
    const job = byKey.get(key)!;
    const predecessorsDone = (preds.get(key) ?? []).every((p) => {
      const s = status.get(p);
      return s === "completed" || s === "skipped";
    });
    status.set(
      key,
      jobStatus({
        received: received.get(key) ?? 0,
        counts: job,
        hasOpenRun: job.hasOpenRun,
        predecessorsDone,
        skipped: job.skipped,
        cancelled: job.cancelled,
      }),
    );
  }
  return status;
}

export function jobStatus(input: {
  received: number;
  counts: JobCounts;
  hasOpenRun: boolean;
  predecessorsDone: boolean;
  skipped: boolean;
  cancelled: boolean;
}): JobStatus {
  if (input.cancelled) return "cancelled";
  if (input.skipped) return "skipped";
  if (input.hasOpenRun) return "in_progress";
  const processed = processedQty(input.counts);
  if (
    input.predecessorsDone &&
    processed === input.received &&
    input.counts.rework === 0 &&
    input.counts.hold === 0
  ) {
    return "completed";
  }
  if (input.received === 0) return "waiting";
  return processed === 0 ? "ready" : "paused";
}

export type QuantityProblem =
  | { code: "not_whole"; field: keyof JobCounts }
  | { code: "negative"; field: keyof JobCounts }
  | { code: "exceeds_input"; available: number; requested: number };

/**
 * Whether a run's quantities can be booked on a job that has received
 * `received` pieces and already accounted for `processed`. Pieces are whole
 * numbers; the run can't take more than what is left.
 */
export function checkRunQuantities(
  run: JobCounts,
  received: number,
  processed: number,
): QuantityProblem | null {
  for (const field of ["good", "rework", "scrap", "hold"] as const) {
    if (!Number.isInteger(run[field])) return { code: "not_whole", field };
    if (run[field] < 0) return { code: "negative", field };
  }
  const requested = processedQty(run);
  const available = Math.max(0, received - processed);
  if (requested > available) return { code: "exceeds_input", available, requested };
  return null;
}

export type SettlementProblem =
  | { code: "invalid"; reason: "not_whole" | "negative" | "empty" }
  | { code: "exceeds_bucket"; bucket: "rework" | "hold"; available: number; requested: number };

/** Moving rework or held pieces to good or scrap. */
export function checkSettlement(
  from: "rework" | "hold",
  toGood: number,
  toScrap: number,
  counts: JobCounts,
): SettlementProblem | null {
  if (!Number.isInteger(toGood) || !Number.isInteger(toScrap)) return { code: "invalid", reason: "not_whole" };
  if (toGood < 0 || toScrap < 0) return { code: "invalid", reason: "negative" };
  if (toGood + toScrap === 0) return { code: "invalid", reason: "empty" };
  const available = counts[from];
  if (toGood + toScrap > available) {
    return { code: "exceeds_bucket", bucket: from, available, requested: toGood + toScrap };
  }
  return null;
}

/** The MO's finished output: what its last step(s) produced (the smallest, if several). */
export function moOutput(
  jobs: readonly JobState[],
  links: readonly RoutingLink[],
  plannedQty: number,
): number {
  const keys = jobs.map((j) => j.key);
  const received = receivedByJob(jobs, links, plannedQty);
  const byKey = new Map(jobs.map((j) => [j.key, j]));
  const outputs = terminalSteps(keys, links).map((k) => {
    const job = byKey.get(k)!;
    return job.skipped ? (received.get(k) ?? 0) : job.good;
  });
  return outputs.length === 0 ? 0 : Math.min(...outputs);
}

export type CompletionProblem =
  | { code: "jobs_open"; steps: string[] }
  | { code: "line_quantity"; lineId: string }
  | { code: "total_mismatch"; output: number; entered: number };

/**
 * Whether an MO can be completed with these finished quantities per line:
 * every job is completed or skipped, and the lines add up to the output of
 * the last step(s).
 */
export function checkCompletion(
  statuses: ReadonlyMap<string, JobStatus>,
  output: number,
  finishedByLine: Readonly<Record<string, number>>,
  lineIds: readonly string[],
): CompletionProblem | null {
  const open = [...statuses.entries()]
    .filter(([, s]) => s !== "completed" && s !== "skipped" && s !== "cancelled")
    .map(([k]) => k);
  if (open.length > 0) return { code: "jobs_open", steps: open };
  let entered = 0;
  for (const lineId of lineIds) {
    const qty = finishedByLine[lineId] ?? 0;
    if (!Number.isInteger(qty) || qty < 0) return { code: "line_quantity", lineId };
    entered += qty;
  }
  if (entered !== output) return { code: "total_mismatch", output, entered };
  return null;
}

// ---------------------------------------------------------------------------
// BOM: material requirements
// ---------------------------------------------------------------------------

export interface BomRequirementLine {
  materialId: string;
  /** Quantity per finished piece, in the material's unit (up to 4 decimals). */
  quantityPerPiece: number | string;
  /** Expected waste on top, in percent (e.g. 5 = 5%). */
  wastePercent: number | string;
  /** When set, the line only applies to this variant (e.g. black fabric). */
  variantId: string | null;
}

const SCALE = 10_000;

/** Parses a non-negative decimal with up to 4 places into ten-thousandths, or null. */
export function toTenThousandths(value: number | string): number | null {
  const text = typeof value === "number" ? String(value) : value.trim();
  if (!/^\d+(\.\d{1,4})?$/.test(text)) return null;
  const [whole, fraction = ""] = text.split(".");
  return Number(whole) * SCALE + Number(fraction.padEnd(4, "0"));
}

/**
 * Total quantity of each material an MO needs, waste included, rounded up to
 * 4 decimals. Integer arithmetic in ten-thousandths, so 0.1 + 0.2 is 0.3.
 */
export function materialRequirements(
  bom: readonly BomRequirementLine[],
  lines: readonly { variantId: string; quantity: number }[],
): Map<string, number> {
  const totals = new Map<string, number>();
  for (const item of bom) {
    const per = toTenThousandths(item.quantityPerPiece);
    const waste = toTenThousandths(item.wastePercent);
    if (per === null || waste === null) continue;
    const pieces = lines
      .filter((l) => item.variantId === null || l.variantId === item.variantId)
      .reduce((sum, l) => sum + l.quantity, 0);
    // per × pieces × (100 + waste%) / 100, with waste in ten-thousandths of a percent.
    const scaled = Math.ceil((per * pieces * (100 * SCALE + waste)) / (100 * SCALE));
    totals.set(item.materialId, (totals.get(item.materialId) ?? 0) + scaled);
  }
  return new Map([...totals].map(([k, v]) => [k, v / SCALE]));
}

// ---------------------------------------------------------------------------
// Numbers and planning
// ---------------------------------------------------------------------------

/** `MO-2026-0001`, `DM-2026-0042`: the counter grows past 4 digits when needed. */
export function formatMfgNumber(prefix: "MO" | "DM", year: number, sequence: number): string {
  return `${prefix}-${year}-${String(sequence).padStart(4, "0")}`;
}

/**
 * How many pieces of a variant to make: open demand not yet planned on an
 * MO, less the finished stock already available. Never negative.
 */
export function suggestedToMake(input: {
  openDemand: number;
  allocated: number;
  availableStock: number;
}): number {
  return Math.max(0, input.openDemand - input.allocated - Math.max(0, input.availableStock));
}

// ---------------------------------------------------------------------------
// Materials in inventory (Phase 2)
// ---------------------------------------------------------------------------

/**
 * Every material is an inventory item whose SKU starts with this prefix.
 * The prefix is reserved: store products may not use it, and the Shopify
 * sync never sends, links or adopts an item that carries it.
 */
export const MATERIAL_SKU_PREFIX = "MAT-";

/** True when a SKU is reserved for factory materials. */
export function isMaterialSku(sku: string | null | undefined): boolean {
  return typeof sku === "string" && sku.toUpperCase().startsWith(MATERIAL_SKU_PREFIX);
}

/** The inventory SKU of a material code: `MAT-` + the code in upper case. */
export function materialSku(code: string): string {
  return `${MATERIAL_SKU_PREFIX}${code.trim().toUpperCase()}`;
}

/**
 * Stock is counted in whole base units, so fabric is kept in centimetres
 * and yarn in grams: stock units per material unit.
 */
export function stockFactor(unit: MfgUnit): 1 | 100 | 1000 {
  if (unit === "m") return 100;
  if (unit === "kg" || unit === "liter") return 1000;
  return 1;
}

/** Material quantity (up to 4 decimals) to whole stock units, rounded up; null when not a valid amount. */
export function toStockUnits(quantity: number | string, unit: MfgUnit): number | null {
  const scaled = toTenThousandths(quantity);
  if (scaled === null) return null;
  return Math.ceil((scaled * stockFactor(unit)) / SCALE);
}

/** Whole stock units back to the material's unit (for display). */
export function fromStockUnits(units: number, unit: MfgUnit): number {
  return units / stockFactor(unit);
}

/** Issued and returned so far for one material on an MO, in stock units. */
export interface MaterialIssueTotals {
  issued: number;
  returned: number;
}

/**
 * Checks an issue or a return of `quantity` stock units. Returning more than
 * is still out on the order is refused; issuing is limited only by stock
 * (checked against the ledger). Returns a problem code, or null when fine.
 */
export function checkMaterialMove(
  kind: "issue" | "return",
  quantity: number,
  totals: MaterialIssueTotals,
): "quantity-not-positive" | "return-exceeds-issued" | null {
  if (!Number.isInteger(quantity) || quantity <= 0) return "quantity-not-positive";
  if (kind === "return" && quantity > totals.issued - totals.returned) return "return-exceeds-issued";
  return null;
}

/** Needed, issued and still to issue for one material, in stock units. */
export function materialProgress(required: number, totals: MaterialIssueTotals): {
  net: number;
  outstanding: number;
} {
  const net = totals.issued - totals.returned;
  return { net, outstanding: Math.max(0, required - net) };
}

// ---------------------------------------------------------------------------
// Cutting (Phase 2b): markers, lays, roll consumption and bundles
// ---------------------------------------------------------------------------

/** How many pieces of each variant one ply of a marker yields. */
export interface MarkerRatio {
  variantId: string;
  pieces: number;
}

/** Pieces per variant cut by `plies` layers of a marker. */
export function layPieces(ratios: readonly MarkerRatio[], plies: number): Map<string, number> {
  const out = new Map<string, number>();
  for (const r of ratios) out.set(r.variantId, (out.get(r.variantId) ?? 0) + r.pieces * plies);
  return out;
}

/** Splits `pieces` into bundles of `size` (the last one smaller). */
export function splitBundles(pieces: number, size: number): number[] {
  if (!Number.isInteger(pieces) || pieces <= 0 || !Number.isInteger(size) || size <= 0) return [];
  const out: number[] = [];
  for (let left = pieces; left > 0; left -= size) out.push(Math.min(size, left));
  return out;
}

/** `MO-2026-0001-L2`, and its bundles `MO-2026-0001-L2-007`. */
export function layNumber(moNumber: string, sequence: number): string {
  return `${moNumber}-L${sequence}`;
}
export function bundleCode(lay: string, sequence: number): string {
  return `${lay}-${String(sequence).padStart(3, "0")}`;
}

/**
 * One roll used on a lay, in stock units (cm for fabric): plies × ply length
 * is cut; the end bit is fabric lost at the end of the roll; the remnant is
 * a reusable piece that goes back to the store as its own (child) roll.
 * Everything must come out of what this order still holds of that roll.
 */
export function checkRollUse(input: {
  plies: number;
  plyLength: number;
  endBit: number;
  remnant: number;
  /** Issued from the roll to the order, less returned, less used on earlier lays. */
  heldByOrder: number;
}): "plies-not-positive" | "negative-length" | "exceeds-issued" | null {
  if (!Number.isInteger(input.plies) || input.plies <= 0) return "plies-not-positive";
  if (![input.endBit, input.remnant].every((v) => Number.isInteger(v) && v >= 0)) return "negative-length";
  if (input.plies * input.plyLength + input.endBit + input.remnant > input.heldByOrder) return "exceeds-issued";
  return null;
}

/** Marker efficiency check: planned fabric for a lay (stock units). */
export function layFabric(plyLength: number, plies: number): number {
  return plyLength * plies;
}

// ---------------------------------------------------------------------------
// Bundles on the floor (Phase 3)
// ---------------------------------------------------------------------------

/**
 * Steps a bundle may be worked at next: not yet passed by it, not skipped
 * on the order, and every predecessor either passed by the bundle or
 * skipped. Parallel steps open together; a merge step waits for all its
 * branches.
 */
export function bundleNextSteps(
  stepKeys: readonly string[],
  links: readonly RoutingLink[],
  passed: ReadonlySet<string>,
  skipped: ReadonlySet<string>,
): string[] {
  const preds = predecessorMap(stepKeys, links);
  const through = (key: string) => passed.has(key) || skipped.has(key);
  return topologicalOrder(stepKeys, links).filter(
    (key) => !through(key) && (preds.get(key) ?? []).every(through),
  );
}

/** Whether the bundle has been through every step of the order (skipped steps excepted). */
export function bundleFinished(stepKeys: readonly string[], passed: ReadonlySet<string>, skipped: ReadonlySet<string>): boolean {
  return stepKeys.every((k) => passed.has(k) || skipped.has(k));
}

export type BundleRecordProblem = "not-whole" | "negative" | "must-account-for-bundle";

/**
 * Recording a bundle at a step accounts for every piece in it: good pieces
 * go on with the bundle; rework and held pieces split off into child
 * bundles; scrap leaves.
 */
export function checkBundleRecord(pieces: number, counts: JobCounts): BundleRecordProblem | null {
  for (const field of ["good", "rework", "scrap", "hold"] as const) {
    if (!Number.isInteger(counts[field])) return "not-whole";
    if (counts[field] < 0) return "negative";
  }
  return processedQty(counts) === pieces ? null : "must-account-for-bundle";
}

/** `B-001` → `B-001-R1` (rework) / `B-001-H2` (hold). */
export function childBundleCode(parent: string, kind: "rework" | "hold", sequence: number): string {
  return `${parent}-${kind === "rework" ? "R" : "H"}${sequence}`;
}

// ---------------------------------------------------------------------------
// People, lines, shifts and downtime (Phase 3b)
// ---------------------------------------------------------------------------

/** How well a worker does an operation. */
export const MFG_SKILL_LEVELS = ["learning", "able", "skilled", "trainer"] as const;
export type MfgSkillLevel = (typeof MFG_SKILL_LEVELS)[number];

export const MFG_DOWNTIME_REASONS = [
  "machine",
  "material",
  "power",
  "quality",
  "no_operator",
  "changeover",
  "waiting_work",
  "other",
] as const;
export type MfgDowntimeReason = (typeof MFG_DOWNTIME_REASONS)[number];

/**
 * A team's good pieces shared between its workers in whole pieces: equal
 * shares, the remainder one each to the first workers. Shares add up to the
 * pieces.
 */
export function splitOutput(pieces: number, workers: number): number[] {
  if (workers <= 0) return [];
  const base = Math.floor(pieces / workers);
  const extra = pieces - base * workers;
  return Array.from({ length: workers }, (_, i) => base + (i < extra ? 1 : 0));
}

/** Whole minutes of [start, end) inside [from, to); `end` null means still going (counted to `now`). */
export function overlapMinutes(start: Date, end: Date | null, from: Date, to: Date, now: Date): number {
  const s = Math.max(start.getTime(), from.getTime());
  const e = Math.min((end ?? now).getTime(), to.getTime());
  return e > s ? Math.floor((e - s) / 60_000) : 0;
}

const minuteOfDay = (hhmm: string): number => {
  const [h, m] = hhmm.split(":").map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
};

/**
 * The shift running at a time of day ("HH:MM"). A shift that ends before it
 * starts runs over midnight (22:00–06:00).
 */
export function shiftAt<T extends { startsAt: string; endsAt: string }>(time: string, shifts: readonly T[]): T | null {
  const t = minuteOfDay(time);
  return (
    shifts.find((s) => {
      const a = minuteOfDay(s.startsAt);
      const b = minuteOfDay(s.endsAt);
      return a < b ? t >= a && t < b : t >= a || t < b;
    }) ?? null
  );
}

/** Workers named on a run who have no skill recorded for its operation (a warning, not a refusal). */
export function skillGaps(
  workerIds: readonly string[],
  skills: ReadonlyMap<string, ReadonlySet<string>>,
  operationId: string | null,
): string[] {
  if (!operationId) return [];
  return workerIds.filter((w) => !skills.get(w)?.has(operationId));
}
