/**
 * The 15 order statuses grouped into the six stages people think in. Used by
 * the orders list (stage tabs) and the dashboard (orders by stage). Pure.
 */
export const ORDER_STAGES = [
  { id: "action", statuses: ["pending", "validated", "on_hold"], color: "rgb(var(--color-status-warning-icon))", hue: "amber" },
  {
    id: "preparing",
    statuses: ["confirmed", "allocated", "picking", "label_created"],
    color: "rgb(var(--color-status-info-icon))",
    hue: "blue",
  },
  {
    id: "shipping",
    statuses: ["carrier_accepted", "shipped", "out_for_delivery"],
    color: "rgb(var(--color-chart-series4))",
    hue: "violet",
  },
  { id: "done", statuses: ["delivered", "closed"], color: "rgb(var(--color-action-primary))", hue: "green" },
  { id: "cancelled", statuses: ["cancelled"], color: "rgb(var(--color-ink-500))", hue: "teal" },
  { id: "returned", statuses: ["returned", "returned_to_sender"], color: "rgb(var(--color-status-danger-icon))", hue: "rose" },
] as const;

export type OrderStageId = (typeof ORDER_STAGES)[number]["id"];

export function stageOf(status: string): OrderStageId | null {
  for (const stage of ORDER_STAGES) {
    if ((stage.statuses as readonly string[]).includes(status)) return stage.id;
  }
  return null;
}

export function isStageId(value: string): value is OrderStageId {
  return ORDER_STAGES.some((stage) => stage.id === value);
}

/** Counts per status and per stage for a list of orders. */
export function countOrders(orders: ReadonlyArray<{ status: string }>): {
  byStatus: Record<string, number>;
  byStage: Record<OrderStageId, number>;
} {
  const byStatus: Record<string, number> = {};
  const byStage = Object.fromEntries(ORDER_STAGES.map((s) => [s.id, 0])) as Record<OrderStageId, number>;
  for (const order of orders) {
    byStatus[order.status] = (byStatus[order.status] ?? 0) + 1;
    const stage = stageOf(order.status);
    if (stage) byStage[stage] += 1;
  }
  return { byStatus, byStage };
}

/**
 * Splits a run of days into the current period (the last `days`) and the one
 * before it, summing a value for each; the change is null when there is
 * nothing to compare with.
 */
export function comparePeriods<D extends { date: string }>(
  daily: readonly D[],
  days: number,
  value: (day: D) => number,
): { current: number; previous: number; change: number | null } {
  const sorted = [...daily].sort((a, b) => a.date.localeCompare(b.date));
  const current = sorted.slice(-days).reduce((sum, d) => sum + value(d), 0);
  const previous = sorted.slice(-2 * days, -days).reduce((sum, d) => sum + value(d), 0);
  return { current, previous, change: previous === 0 ? null : (current - previous) / previous };
}
