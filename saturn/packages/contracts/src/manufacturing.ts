import { z } from "zod";

/**
 * Manufacturing request bodies (published language). The API parses with
 * these schemas and the OpenAPI document is generated from them.
 * Spec: saturn/docs/plans/2026-12-14-manufacturing.md.
 */

const department = z.enum(["cutting", "sewing", "washing", "printing", "embroidery", "finishing", "packing", "other"]);
const executionType = z.enum(["in_house", "outsourced"]);
const priority = z.enum(["low", "normal", "high", "urgent"]);
const code = z.string().trim().min(1).max(40);
const name = z.string().trim().min(1).max(200);
const uuid = z.string().uuid();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "use YYYY-MM-DD");
/** Up to 4 decimals, as text or number (kept exact). */
const decimal4 = z.union([z.number(), z.string()]).transform(String).refine(
  (v) => /^\d+(\.\d{1,4})?$/.test(v.trim()),
  "a positive number with at most 4 decimals",
);
const pieces = z.number().int().min(0).max(10_000_000);

export const mfgWorkCenterInputSchema = z.object({
  code,
  name,
  department,
  capacityMinutesPerDay: z.number().int().min(0).max(100_000).default(0),
  hourlyRateMinor: z.number().int().min(0).default(0),
  active: z.boolean().default(true),
});
export type MfgWorkCenterInput = z.infer<typeof mfgWorkCenterInputSchema>;

export const mfgOperationInputSchema = z.object({
  code,
  name,
  department,
  defaultWorkCenterId: uuid.nullable().default(null),
  standardMinutes: z.number().min(0).max(100_000).default(0),
  executionType: executionType.default("in_house"),
  qcRequired: z.boolean().default(false),
  instructions: z.string().max(5000).nullable().default(null),
  active: z.boolean().default(true),
});
export type MfgOperationInput = z.infer<typeof mfgOperationInputSchema>;

export const mfgMaterialInputSchema = z.object({
  /** Also the inventory SKU, as MAT-<CODE>: letters, digits, '.', '_' and '-'. */
  code: z
    .string()
    .trim()
    .min(1)
    .max(56)
    .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, "letters, digits, '.', '_' and '-', starting with a letter or digit"),
  name,
  category: z.enum(["fabric", "trim", "thread", "label", "packaging", "chemical", "other"]),
  unit: z.enum(["m", "cm", "kg", "g", "piece", "cone", "roll", "liter"]),
  standardCostMinor: z.number().int().min(0).default(0),
  notes: z.string().max(2000).nullable().default(null),
  active: z.boolean().default(true),
  /** Kept as individual rolls (fabric): each receipt is a roll with its dye lot. Default: true for fabric. */
  tracksRolls: z.boolean().optional(),
});
export type MfgMaterialInput = z.infer<typeof mfgMaterialInputSchema>;

/** New version: empty, or a copy of an existing version of the same product. */
export const mfgNewVersionSchema = z.object({
  productId: uuid,
  copyFromId: uuid.optional(),
});

export const mfgBomDraftSchema = z.object({
  notes: z.string().max(2000).nullable().default(null),
  lines: z
    .array(
      z.object({
        materialId: uuid,
        quantityPerPiece: decimal4,
        wastePercent: decimal4.default("0"),
        variantId: uuid.nullable().default(null),
        notes: z.string().max(500).nullable().default(null),
      }),
    )
    .max(200),
});
export type MfgBomDraft = z.infer<typeof mfgBomDraftSchema>;

export const mfgRoutingDraftSchema = z.object({
  notes: z.string().max(2000).nullable().default(null),
  steps: z
    .array(
      z.object({
        key: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,39}$/, "lowercase letters, digits, - and _"),
        name,
        operationId: uuid,
        workCenterId: uuid.nullable().default(null),
        executionType: executionType.optional(),
        standardMinutes: z.number().min(0).max(100_000).optional(),
        qcGate: z.boolean().default(false),
        optional: z.boolean().default(false),
      }),
    )
    .max(100),
  links: z.array(z.object({ from: z.string(), to: z.string() })).max(500),
});
export type MfgRoutingDraft = z.infer<typeof mfgRoutingDraftSchema>;

export const mfgDemandInputSchema = z.object({
  source: z.enum(["replenishment", "manual"]).default("replenishment"),
  variantId: uuid,
  quantity: z.number().int().positive().max(10_000_000),
  dueDate: isoDate.nullable().default(null),
  priority: priority.default("normal"),
  notes: z.string().max(2000).nullable().default(null),
});
export type MfgDemandInput = z.infer<typeof mfgDemandInputSchema>;

export const mfgDemandFromOrderSchema = z
  .object({
    orderId: uuid.optional(),
    /** The order's number as people know it (`#1234`, `OP-10001`), instead of its id. */
    orderNumber: z.string().trim().min(1).max(60).optional(),
    /** Only these order lines; all lines when absent. */
    orderLineIds: z.array(uuid).optional(),
    dueDate: isoDate.nullable().default(null),
    priority: priority.default("normal"),
  })
  .refine((v) => v.orderId !== undefined || v.orderNumber !== undefined, "orderId or orderNumber is required");

export const mfgOrderInputSchema = z.object({
  productId: uuid,
  priority: priority.default("normal"),
  plannedStart: isoDate.nullable().default(null),
  plannedFinish: isoDate.nullable().default(null),
  notes: z.string().max(2000).nullable().default(null),
  lines: z
    .array(
      z.object({
        variantId: uuid,
        plannedQty: z.number().int().positive().max(10_000_000),
        /** Demands this line serves; filled oldest due date first when absent. */
        allocations: z.array(z.object({ demandId: uuid, quantity: z.number().int().positive() })).optional(),
      }),
    )
    .min(1)
    .max(200),
  /** Allocate open demand for each variant automatically (oldest due date first). */
  autoAllocate: z.boolean().default(true),
});
export type MfgOrderInput = z.infer<typeof mfgOrderInputSchema>;

export const mfgOrderUpdateSchema = mfgOrderInputSchema.omit({ productId: true, autoAllocate: true });

export const mfgCompleteOrderSchema = z.object({
  /** Finished pieces per MO line id; they must add up to the last step's good output. */
  finished: z.record(z.string(), pieces),
});

export const mfgRunCountsSchema = z.object({
  good: pieces.default(0),
  rework: pieces.default(0),
  scrap: pieces.default(0),
  hold: pieces.default(0),
  notes: z.string().max(2000).nullable().default(null),
  /** Who did the work: one worker, or a team that shares the good pieces. */
  workerIds: z.array(uuid).max(50).default([]),
});

export const mfgStartRunSchema = z.object({
  workstation: z.string().max(100).nullable().default(null),
  idempotencyKey: z.string().min(8).max(100).optional(),
});

export const mfgRecordRunSchema = mfgRunCountsSchema.extend({
  workstation: z.string().max(100).nullable().default(null),
  startedAt: z.string().datetime({ offset: true }).optional(),
  endedAt: z.string().datetime({ offset: true }).optional(),
  idempotencyKey: z.string().min(8).max(100).optional(),
});

export const mfgSettlementSchema = z.object({
  from: z.enum(["rework", "hold"]),
  toGood: pieces.default(0),
  toScrap: pieces.default(0),
  reason: z.string().max(1000).nullable().default(null),
});

export const mfgSkipJobSchema = z.object({
  reason: z.string().max(1000).nullable().default(null),
});

// ---- Materials store (Phase 2) ---------------------------------------------

const requestKey = z.string().trim().min(8).max(100);
const shortText = (max: number) => z.string().trim().max(max).nullable().default(null);

/** One roll's details, when the material is kept as rolls. */
export const mfgRollDetailsSchema = z.object({
  rollCode: z.string().trim().min(1).max(60),
  supplierRef: shortText(100),
  lot: shortText(60),
  dyeLot: shortText(60),
  shade: shortText(40),
  widthCm: z.number().positive().max(1000).nullable().default(null),
  gsm: z.number().int().positive().max(5000).nullable().default(null),
  grade: shortText(20),
});

/** Material arriving at a store location (quantity in the material's unit). */
export const mfgMaterialReceiptSchema = z.object({
  locationId: uuid,
  quantity: decimal4,
  roll: mfgRollDetailsSchema.optional(),
  notes: z.string().max(1000).nullable().default(null),
  idempotencyKey: requestKey,
});
export type MfgMaterialReceiptInput = z.infer<typeof mfgMaterialReceiptSchema>;

/** Material issued to, or returned from, a manufacturing order. */
export const mfgMaterialIssueSchema = z.object({
  materialId: uuid,
  locationId: uuid,
  kind: z.enum(["issue", "return"]),
  quantity: decimal4,
  /** Required for materials kept as rolls: which roll it came from or goes back to. */
  rollId: uuid.optional(),
  notes: z.string().max(1000).nullable().default(null),
  idempotencyKey: requestKey,
});
export type MfgMaterialIssueInput = z.infer<typeof mfgMaterialIssueSchema>;

/** Hold a roll back (quality), release it, or correct its length after a re-measure. */
export const mfgRollUpdateSchema = z.object({
  status: z.enum(["available", "quarantined"]).optional(),
  /** New measured balance, in the material's unit. */
  measuredQuantity: decimal4.optional(),
  reason: z.string().trim().min(1).max(200).optional(),
});
export type MfgRollUpdateInput = z.infer<typeof mfgRollUpdateSchema>;

// ---- Cutting (Phase 2b) -------------------------------------------------------------

const ratio = z.object({ variantId: uuid, pieces: z.number().int().min(1).max(100) });

/** A marker: one cutting layout of a product on a fabric (ply length in the fabric's unit, e.g. metres). */
export const mfgMarkerInputSchema = z.object({
  code: z.string().trim().min(1).max(60),
  name,
  productId: uuid,
  materialId: uuid,
  plyLength: decimal4,
  widthCm: z.number().positive().max(1000).nullable().default(null),
  efficiencyPct: z.number().positive().max(100).nullable().default(null),
  ratios: z.array(ratio).min(1).max(50),
  notes: z.string().max(2000).nullable().default(null),
  active: z.boolean().default(true),
});
export type MfgMarkerInput = z.infer<typeof mfgMarkerInputSchema>;

/** Plan a lay for a released order from a marker. */
export const mfgLayInputSchema = z.object({
  markerId: uuid,
  plannedPlies: z.number().int().min(1).max(10_000),
  bundleSize: z.number().int().min(1).max(1000).default(20),
  notes: z.string().max(1000).nullable().default(null),
});
export type MfgLayInput = z.infer<typeof mfgLayInputSchema>;

/** Record a cut: which rolls (already issued to the order) were spread, how many plies each, and what was left. */
export const mfgCutLaySchema = z.object({
  rolls: z
    .array(
      z.object({
        rollId: uuid,
        plies: z.number().int().min(1).max(10_000),
        /** Lost at the end of the roll, in the fabric's unit. */
        endBit: decimal4.default("0"),
        /** A reusable piece that goes back to the store as its own roll. */
        remnant: decimal4.default("0"),
      }),
    )
    .min(1)
    .max(100),
  bundleSize: z.number().int().min(1).max(1000).optional(),
});
export type MfgCutLayInput = z.infer<typeof mfgCutLaySchema>;

// ---- Floor (Phase 3) ----------------------------------------------------------------

/** Holding a running order stops all work on it until it is resumed. */
export const mfgHoldOrderSchema = z.object({ reason: z.string().trim().min(1).max(500) });
export type MfgHoldOrderInput = z.infer<typeof mfgHoldOrderSchema>;

/** A department taking a bundle in at a step (who holds it now). */
export const mfgBundleReceiveSchema = z.object({ jobId: uuid, idempotencyKey: requestKey });

/** Recording a bundle at a step: every piece in it is good, rework, scrap or held. */
export const mfgBundleRecordSchema = z.object({
  jobId: uuid,
  good: pieces,
  rework: pieces.default(0),
  scrap: pieces.default(0),
  hold: pieces.default(0),
  workstation: z.string().trim().max(100).nullable().default(null),
  notes: z.string().max(1000).nullable().default(null),
  workerIds: z.array(uuid).max(50).default([]),
  idempotencyKey: requestKey,
});
export type MfgBundleRecordInput = z.infer<typeof mfgBundleRecordSchema>;

/** A rework or held bundle decided: its pieces to good (it carries on) or to scrap. */
export const mfgBundleSettleSchema = z.object({
  toGood: pieces,
  toScrap: pieces,
  reason: z.string().max(500).nullable().default(null),
});
export type MfgBundleSettleInput = z.infer<typeof mfgBundleSettleSchema>;

// ---- People, lines, shifts, downtime (Phase 3b) --------------------------------------

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM (24 hours).");
const skillLevel = z.enum(["learning", "able", "skilled", "trainer"]);
const downtimeReason = z.enum(["machine", "material", "power", "quality", "no_operator", "changeover", "waiting_work", "other"]);

export const mfgLineInputSchema = z.object({
  code,
  name,
  department,
  workCenterId: uuid.nullable().default(null),
  active: z.boolean().default(true),
});

export const mfgWorkerInputSchema = z.object({
  code,
  name,
  department: department.nullable().default(null),
  lineId: uuid.nullable().default(null),
  /** Optional link to the worker's SATURN account. */
  userId: uuid.nullable().default(null),
  active: z.boolean().default(true),
});

export const mfgWorkerSkillsSchema = z.object({
  skills: z.array(z.object({ operationId: uuid, level: skillLevel })).max(200),
});

export const mfgShiftInputSchema = z.object({
  code: z.string().trim().min(1).max(20),
  name: z.string().trim().min(1).max(100),
  startsAt: hhmm,
  endsAt: hhmm,
  active: z.boolean().default(true),
});

export const mfgLineTargetSchema = z.object({ day: isoDate, targetPieces: z.number().int().min(1).max(1_000_000) });

export const mfgJobLineSchema = z.object({ lineId: uuid.nullable() });

export const mfgDowntimeInputSchema = z
  .object({
    lineId: uuid.nullable().default(null),
    workCenterId: uuid.nullable().default(null),
    jobId: uuid.nullable().default(null),
    reason: downtimeReason,
    notes: z.string().max(1000).nullable().default(null),
    /** When it stopped; now if left out. */
    startedAt: z.string().datetime({ offset: true }).optional(),
  })
  .refine((v) => v.lineId !== null || v.workCenterId !== null, { message: "Name the line or work center that stopped.", path: ["lineId"] });

export const mfgDowntimeEndSchema = z.object({ endedAt: z.string().datetime({ offset: true }).optional() });

export const mfgHandoverInputSchema = z.object({
  day: isoDate,
  shiftId: uuid.nullable().default(null),
  lineId: uuid.nullable().default(null),
  notes: z.string().trim().min(1).max(4000),
  openIssues: z.string().trim().max(2000).nullable().default(null),
});
