/**
 * Component colour tokens: each names the semantic (or chart) token a part
 * of a component uses. They never hold a colour themselves, so a theme only
 * has to define semantic tokens. Generated as `--cmp-*` variables that point
 * at `--color-*` ones; the shared components in components/ui use the same
 * mapping through their Tailwind classes.
 */
import type { SemanticName } from "./colors.semantic";
import type { DatavizName } from "./colors.dataviz";

type Ref = SemanticName | DatavizName;

export const components = {
  button: {
    primaryBg: "action.primary",
    primaryHoverBg: "action.primaryHover",
    primaryActiveBg: "action.primaryActive",
    primaryFg: "action.onPrimary",
    secondaryBg: "action.secondary",
    secondaryHoverBg: "action.secondaryHover",
    secondaryFg: "text.primary",
    outlinedBorder: "border.strong",
    ghostFg: "action.tertiary",
    ghostHoverBg: "action.secondaryHover",
    destructiveBg: "action.destructive",
    destructiveHoverBg: "action.destructiveHover",
    destructiveFg: "action.onPrimary",
    disabledBg: "action.primaryDisabled",
    disabledFg: "text.disabled",
    focusRing: "action.focusRing",
  },
  input: {
    bg: "surface.default",
    border: "border.strong",
    hoverBorder: "text.muted",
    focusBorder: "border.focus",
    focusRing: "action.focusRing",
    errorBorder: "border.error",
    errorBg: "status.danger.bg",
    disabledBg: "surface.sunken",
    placeholder: "text.muted",
    text: "text.primary",
  },
  card: {
    bg: "surface.default",
    elevatedBg: "surface.elevated",
    selectedBg: "surface.selected",
    hoverBg: "surface.hover",
    border: "border.subtle",
    headerBg: "surface.default",
    footerBg: "surface.subtle",
  },
  table: {
    headerBg: "surface.subtle",
    headerFg: "text.muted",
    rowBg: "surface.default",
    rowAltBg: "surface.subtle",
    rowHoverBg: "surface.hover",
    rowSelectedBg: "surface.selected",
    border: "border.subtle",
    mutedCell: "text.muted",
    numericEmphasis: "text.primary",
  },
  badge: {
    successFg: "status.success.fg",
    successBg: "status.success.bg",
    warningFg: "status.warning.fg",
    warningBg: "status.warning.bg",
    errorFg: "status.danger.fg",
    errorBg: "status.danger.bg",
    infoFg: "status.info.fg",
    infoBg: "status.info.bg",
    pendingFg: "status.pending.fg",
    pendingBg: "status.pending.bg",
    neutralFg: "text.secondary",
    neutralBg: "surface.sunken",
    premiumFg: "feature.premium",
    premiumBg: "feature.premiumSubtle",
    aiFg: "feature.ai",
    aiBg: "feature.aiSubtle",
  },
  nav: {
    sidebarBg: "shell.bg",
    sidebarFg: "shell.fg",
    sidebarMuted: "shell.muted",
    sidebarLabel: "shell.label",
    activeBg: "shell.raised",
    activeIndicator: "shell.indicator",
    hoverBg: "shell.raised",
    headerBg: "surface.canvas",
    breadcrumb: "text.muted",
    breadcrumbCurrent: "text.primary",
  },
  chart: {
    series1: "chart.series1",
    series2: "chart.series2",
    series3: "chart.series3",
    series4: "chart.series4",
    series5: "chart.series5",
    series6: "chart.series6",
    previous: "chart.previous",
    axis: "chart.axis",
    grid: "chart.grid",
    tooltipBg: "chart.tooltipBg",
    tooltipFg: "chart.tooltipFg",
    selectedPoint: "action.primary",
    positive: "chart.positive",
    negative: "chart.negative",
    empty: "chart.empty",
  },
} as const satisfies Record<string, Record<string, Ref>>;

export type ComponentGroup = keyof typeof components;
