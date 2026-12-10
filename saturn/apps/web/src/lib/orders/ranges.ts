import { ORDER_STAGES, stageOf, type OrderStageId } from "./stages";

/**
 * Date windows for the orders list, smallest first. The list opens on the
 * last 3 days and widens one step at a time, so a store with thousands of
 * orders never loads them all at once.
 */
export const ORDER_RANGES = ["today", "3d", "7d", "14d", "30d", "90d", "all"] as const;
export type OrderRange = (typeof ORDER_RANGES)[number];
export const DEFAULT_RANGE: OrderRange = "3d";

const DAYS: Record<Exclude<OrderRange, "all">, number> = {
  today: 1,
  "3d": 3,
  "7d": 7,
  "14d": 14,
  "30d": 30,
  "90d": 90,
};

export function isOrderRange(value: string): value is OrderRange {
  return (ORDER_RANGES as readonly string[]).includes(value);
}

/** Start of the window (local midnight, `days - 1` days ago), or undefined for all time. */
export function rangeSince(range: OrderRange, now: Date = new Date()): string | undefined {
  if (range === "all") return undefined;
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - (DAYS[range] - 1));
  return start.toISOString();
}

/** The next wider window, or null after "all". */
export function nextRange(range: OrderRange): OrderRange | null {
  const i = ORDER_RANGES.indexOf(range);
  return ORDER_RANGES[i + 1] ?? null;
}

interface StatusTotals {
  status: string;
  count: number;
  totalMinor: number;
  codCount: number;
  codMinor: number;
  staleCount: number;
}

/** Stage and status counts from a server summary (every order in the window). */
export function summaryCounts(statuses: readonly StatusTotals[]): {
  total: number;
  byStatus: Record<string, number>;
  byStage: Record<OrderStageId, number>;
} {
  const byStatus: Record<string, number> = {};
  const byStage = Object.fromEntries(ORDER_STAGES.map((s) => [s.id, 0])) as Record<OrderStageId, number>;
  let total = 0;
  for (const row of statuses) {
    byStatus[row.status] = (byStatus[row.status] ?? 0) + row.count;
    const stage = stageOf(row.status);
    if (stage) byStage[stage] += row.count;
    total += row.count;
  }
  return { total, byStatus, byStage };
}

/** Totals for the statuses on screen (all statuses when the list is empty). */
export function summaryTotals(
  statuses: readonly StatusTotals[],
  only: readonly string[],
): { count: number; valueMinor: number; codCount: number; codMinor: number; stale: number } {
  const rows = only.length === 0 ? statuses : statuses.filter((s) => only.includes(s.status));
  return rows.reduce(
    (acc, row) => ({
      count: acc.count + row.count,
      valueMinor: acc.valueMinor + row.totalMinor,
      codCount: acc.codCount + row.codCount,
      codMinor: acc.codMinor + row.codMinor,
      // "Waiting too long" only means something for orders still needing action.
      stale: acc.stale + (stageOf(row.status) === "action" ? row.staleCount : 0),
    }),
    { count: 0, valueMinor: 0, codCount: 0, codMinor: 0, stale: 0 },
  );
}
