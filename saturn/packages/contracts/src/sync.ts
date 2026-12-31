import { z } from "zod";

/** One sync step's result. */
export const syncStepSchema = z.object({
  name: z.enum(["edits", "products", "costs", "orders", "customers", "order-status", "stock", "deliveries", "order-history"]),
  status: z.enum(["success", "failed", "skipped"]),
  /** It worked, but stopped at the limit of one run: more waits at the provider and is read next. */
  partial: z.boolean().optional(),
  durationMs: z.number(),
  summary: z.string(),
  error: z.string().nullable(),
});

/** One sync run. */
export const syncRunSchema = z.object({
  id: z.string().uuid(),
  trigger: z.enum(["manual", "scheduled", "change", "startup"]),
  status: z.enum(["running", "success", "partial", "failed", "interrupted"]),
  requestedBy: z.string().uuid().nullable(),
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
  durationMs: z.number().nullable(),
  steps: z.array(syncStepSchema),
  error: z.string().nullable(),
});

/**
 * `GET /v1/sync/status`. Three separate facts:
 * - `activeRun`: a sync going on now (its business's sync lock is held, on
 *   any server), with how long it has run; no time limit;
 * - `lastCompletedRun`: the newest finished result, with its real status;
 * - `lastInterruption`: the newest run a stopped server cut off, only when
 *   newer than `lastCompletedRun`.
 * `running` and `last` repeat `activeRun` and `lastCompletedRun` for older consoles.
 */
export const syncStatusResponseSchema = z.object({
  activeRun: syncRunSchema.extend({ status: z.literal("running"), elapsedMs: z.number().nonnegative() }).nullable(),
  lastCompletedRun: syncRunSchema.extend({ status: z.enum(["success", "partial", "failed"]) }).nullable(),
  lastInterruption: syncRunSchema.extend({ status: z.literal("interrupted") }).nullable(),
  inProgress: z.boolean(),
  connections: z.object({ shopify: z.boolean(), bosta: z.boolean() }).passthrough(),
  nextScheduledAt: z.string().nullable(),
  running: syncRunSchema.nullable(),
  last: syncRunSchema.nullable(),
});
export type SyncStatusResponse = z.infer<typeof syncStatusResponseSchema>;
