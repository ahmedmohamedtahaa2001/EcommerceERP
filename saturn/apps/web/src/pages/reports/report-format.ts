import { formatMoney } from "../../lib/format";
import type { KpiUnit } from "../../lib/api/reports";

/** Renders a KPI value in its unit. Money uses the business currency; percents keep one decimal. */
export function formatKpi(
  value: number,
  unit: KpiUnit,
  currency: string,
): string {
  switch (unit) {
    case "count":
      return String(Math.round(value));
    case "percent":
      return `${Math.round(value * 10) / 10}%`;
    case "hours":
      return `${Math.round(value * 10) / 10}`;
    case "minor":
      return formatMoney(Math.round(value), currency);
  }
}

/** The day a report is about, as YYYY-MM-DD in the viewer's calendar. */
export { isoDay } from "../../lib/format";
