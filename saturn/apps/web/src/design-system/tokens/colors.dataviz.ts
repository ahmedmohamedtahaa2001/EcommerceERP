/**
 * Data-visualisation colours. Series are ordered so neighbours stay apart
 * for people with red-green and blue-yellow colour blindness; the test
 * checks the smallest ΔE in every vision type. Charts take series in order
 * and never use more than six; status in charts still uses status tokens.
 */
import type { PrimitiveRef } from "./colors.primitives";
import type { SemanticToken } from "./colors.semantic";

const tok = (light: PrimitiveRef, dark: PrimitiveRef, use: string, avoid?: string): SemanticToken =>
  avoid ? { light, dark, use, avoid } : { light, dark, use };

export const dataviz = {
  "chart.series1": tok("primaryGreen.700", "primaryGreen.400", "Main series, this period"),
  "chart.series2": tok("skyBlue.500", "skyBlue.100", "Second series"),
  "chart.series3": tok("premiumGold.500", "premiumGold.200", "Third series"),
  "chart.series4": tok("violet.600", "violet.300", "Fourth series"),
  "chart.series5": tok("botanicalTeal.700", "botanicalTeal.500", "Fifth series"),
  "chart.series6": tok("rose.500", "rose.300", "Sixth series", "In a chart that also shows errors in Red"),
  "chart.previous": tok("warmNeutral.700", "deepNeutral.300", "Previous period (always dashed)"),
  "chart.positive": tok("successGreen.600", "successGreen.300", "Gains, delivered, paid"),
  "chart.negative": tok("red.600", "red.300", "Losses and falling trends"),
  "chart.neutral": tok("warmNeutral.700", "deepNeutral.300", "Neither good nor bad, 'other'"),
  "chart.target": tok("warmNeutral.800", "deepNeutral.100", "Goal and target lines (dashed)"),
  "chart.grid": tok("warmNeutral.400", "deepNeutral.500", "Gridlines (dashed)"),
  "chart.axis": tok("warmNeutral.800", "deepNeutral.200", "Axis labels and ticks"),
  "chart.tooltipBg": tok("deepNeutral.800", "deepNeutral.600", "Tooltip background"),
  "chart.tooltipFg": tok("warmNeutral.50", "deepNeutral.50", "Tooltip text"),
  "chart.tooltipUp": tok("successGreen.200", "successGreen.200", "Up change inside the (always dark) tooltip"),
  "chart.tooltipDown": tok("rose.200", "rose.200", "Down change inside the (always dark) tooltip"),
  "chart.empty": tok("warmNeutral.300", "deepNeutral.700", "Empty chart area and skeleton"),
} as const satisfies Record<string, SemanticToken>;

export type DatavizName = keyof typeof dataviz;
export const SERIES: readonly DatavizName[] = [
  "chart.series1",
  "chart.series2",
  "chart.series3",
  "chart.series4",
  "chart.series5",
  "chart.series6",
];
