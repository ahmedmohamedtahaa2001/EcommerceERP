/**
 * Semantic colour tokens: what a colour is FOR, resolved per theme to a
 * primitive. Components use these (through Tailwind classes or CSS
 * variables), never the primitives. Each token becomes `--color-<group>-<name>`
 * (RGB channels) in src/styles/tokens.css, under :root (light) and
 * [data-theme="dark"].
 */
import type { PrimitiveRef } from "./colors.primitives";
import type { DatavizName } from "./colors.dataviz";

export interface SemanticToken {
  light: PrimitiveRef;
  dark: PrimitiveRef;
  use: string;
  avoid?: string;
}

const tok = (light: PrimitiveRef, dark: PrimitiveRef, use: string, avoid?: string): SemanticToken =>
  avoid ? { light, dark, use, avoid } : { light, dark, use };

export const semantic = {
  // Actions
  "action.primary": tok("primaryGreen.500", "primaryGreen.300", "Primary button fill, active nav, selected controls", "Success states"),
  "action.primaryHover": tok("primaryGreen.600", "primaryGreen.200", "Primary button hover; brand text on tints"),
  "action.primaryActive": tok("primaryGreen.700", "primaryGreen.100", "Primary button pressed; strongest brand text"),
  "action.primaryMuted": tok("primaryGreen.400", "primaryGreen.400", "Brand marks, progress fills, sparkline strokes", "Text"),
  "action.primaryDisabled": tok("warmNeutral.400", "deepNeutral.600", "Disabled primary button fill"),
  "action.onPrimary": tok("warmNeutral.50", "deepNeutral.900", "Text and icons on primary, destructive and status fills"),
  "action.secondary": tok("warmNeutral.50", "deepNeutral.600", "Secondary (outlined) button fill"),
  "action.secondaryHover": tok("warmNeutral.200", "deepNeutral.500", "Secondary and ghost button hover"),
  "action.tertiary": tok("primaryGreen.600", "primaryGreen.200", "Ghost / text button label"),
  "action.destructive": tok("red.600", "red.300", "Delete and destructive buttons", "Negative trends"),
  "action.destructiveHover": tok("red.700", "red.200", "Destructive hover"),
  "action.focusRing": tok("primaryGreen.500", "primaryGreen.300", "Keyboard focus outline on every control"),

  // Surfaces
  "surface.canvas": tok("warmNeutral.200", "deepNeutral.800", "Page background behind panels"),
  "surface.default": tok("warmNeutral.50", "deepNeutral.700", "Cards, panels, tables, inputs"),
  "surface.subtle": tok("warmNeutral.100", "deepNeutral.800", "Quiet areas inside a panel (footers, headers)"),
  "surface.elevated": tok("warmNeutral.50", "deepNeutral.600", "Menus, popovers, dialogs, drawers"),
  "surface.sunken": tok("warmNeutral.300", "deepNeutral.800", "Tracks, wells, segmented-control rails"),
  "surface.overlay": tok("deepNeutral.900", "deepNeutral.900", "Modal backdrop (used at 40–60% opacity)"),
  "surface.inverse": tok("deepNeutral.800", "deepNeutral.50", "Tooltips and toasts that stand out from the page"),
  "surface.selected": tok("primaryGreen.50", "primaryGreen.900", "Selected rows, active chips, current nav tint"),
  "surface.hover": tok("warmNeutral.200", "deepNeutral.600", "Row and item hover"),

  // Text
  "text.primary": tok("deepNeutral.900", "deepNeutral.50", "Headings, body text, figures"),
  "text.secondary": tok("deepNeutral.600", "deepNeutral.100", "Labels, table cells"),
  "text.tertiary": tok("deepNeutral.500", "deepNeutral.100", "Supporting text"),
  "text.muted": tok("warmNeutral.800", "deepNeutral.200", "Hints, meta, timestamps, placeholders"),
  "text.disabled": tok("warmNeutral.700", "deepNeutral.400", "Disabled labels (exempt from contrast, still readable)"),
  "text.inverse": tok("warmNeutral.50", "deepNeutral.900", "Text on surface.inverse"),
  "text.link": tok("skyBlue.700", "skyBlue.300", "Links inside sentences", "Navigation and buttons (use brand)"),
  "text.linkHover": tok("skyBlue.800", "skyBlue.200", "Link hover"),

  // Borders
  "border.subtle": tok("warmNeutral.400", "deepNeutral.600", "Dividers between rows and sections"),
  "border.default": tok("warmNeutral.500", "deepNeutral.500", "Card and panel outlines"),
  "border.strong": tok("warmNeutral.700", "deepNeutral.300", "Input, select and checkbox borders (3:1)"),
  "border.interactive": tok("primaryGreen.500", "primaryGreen.300", "Selected card or option outline"),
  "border.focus": tok("primaryGreen.500", "primaryGreen.300", "Focused input border"),
  "border.error": tok("red.600", "red.300", "Invalid field border"),

  // Status (fg = text on bg; icon = dot, icon or solid mark)
  "status.success.fg": tok("successGreen.700", "successGreen.200", "Success text and badge label"),
  "status.success.bg": tok("successGreen.50", "successGreen.900", "Success banner and badge fill"),
  "status.success.border": tok("successGreen.200", "successGreen.700", "Success banner outline"),
  "status.success.icon": tok("successGreen.600", "successGreen.300", "Success icon, dot, solid fill"),
  "status.warning.fg": tok("amber.700", "amber.200", "Warning text", "Premium"),
  "status.warning.bg": tok("amber.50", "amber.900", "Warning banner fill"),
  "status.warning.border": tok("amber.200", "amber.700", "Warning outline"),
  "status.warning.icon": tok("amber.600", "amber.300", "Warning icon, dot"),
  "status.danger.fg": tok("red.700", "red.200", "Error text"),
  "status.danger.bg": tok("red.50", "red.900", "Error banner fill"),
  "status.danger.border": tok("red.200", "red.700", "Error outline"),
  "status.danger.icon": tok("red.600", "red.300", "Error icon, dot, solid fill"),
  "status.info.fg": tok("skyBlue.700", "skyBlue.200", "Information text"),
  "status.info.bg": tok("skyBlue.50", "skyBlue.900", "Information banner fill"),
  "status.info.border": tok("skyBlue.200", "skyBlue.700", "Information outline"),
  "status.info.icon": tok("skyBlue.600", "skyBlue.300", "Information icon, dot"),
  "status.pending.fg": tok("amber.800", "amber.100", "Pending text (always with a clock icon)"),
  "status.pending.bg": tok("amber.100", "amber.800", "Pending badge fill"),
  "status.pending.border": tok("amber.300", "amber.600", "Pending outline"),
  "status.pending.icon": tok("amber.700", "amber.200", "Pending icon"),

  // Features
  "feature.ai": tok("violet.600", "violet.300", "AI-generated content and assistants", "Human-entered data"),
  "feature.aiSubtle": tok("violet.50", "violet.900", "AI badge and panel fill"),
  "feature.aiBorder": tok("violet.200", "violet.700", "AI panel outline"),
  "feature.automation": tok("violet.500", "violet.400", "Automation workflow marks (icons, lines)"),
  "feature.analytics": tok("indigo.600", "indigo.300", "Analytics feature marks and headers"),
  "feature.analyticsSubtle": tok("indigo.50", "indigo.900", "Analytics badge fill"),
  "feature.premium": tok("premiumGold.700", "premiumGold.300", "Premium label text", "Warnings"),
  "feature.premiumSubtle": tok("premiumGold.50", "premiumGold.900", "Premium badge fill"),
  "feature.premiumAccent": tok("premiumGold.400", "premiumGold.400", "Logo ring, premium decorative marks", "Text"),
  "feature.premiumAccentLight": tok("premiumGold.300", "premiumGold.300", "Premium highlights on dark surfaces"),
  "feature.premiumStrong": tok("premiumGold.800", "premiumGold.200", "Premium text on gold tints"),

  // Trends (change pills)
  "trend.positive": tok("successGreen.700", "successGreen.200", "Up change text"),
  "trend.positiveBg": tok("successGreen.50", "successGreen.900", "Up change fill"),
  "trend.negative": tok("rose.700", "rose.200", "Down change text (a trend, not an error)"),
  "trend.negativeBg": tok("rose.50", "rose.900", "Down change fill"),

  // Shell (the sidebar stays dark in both themes)
  "shell.bg": tok("deepNeutral.900", "deepNeutral.900", "Sidebar background"),
  "shell.raised": tok("deepNeutral.700", "deepNeutral.700", "Sidebar hover and active item"),
  "shell.border": tok("deepNeutral.800", "deepNeutral.700", "Sidebar edge and dividers"),
  "shell.fg": tok("deepNeutral.50", "deepNeutral.50", "Sidebar item text"),
  "shell.muted": tok("deepNeutral.200", "deepNeutral.200", "Sidebar idle text and icons"),
  "shell.label": tok("deepNeutral.300", "deepNeutral.300", "Sidebar section labels"),
  "shell.indicator": tok("primaryGreen.300", "primaryGreen.300", "Active page rail"),

  // Neutral ramp behind the long-standing `ink-*` classes: low numbers are
  // fills, high numbers are text, in both themes.
  "ink.100": tok("warmNeutral.300", "deepNeutral.800", "Sunken fill, chip and track background"),
  "ink.200": tok("warmNeutral.400", "deepNeutral.600", "Dividers"),
  "ink.300": tok("warmNeutral.500", "deepNeutral.500", "Borders"),
  "ink.400": tok("warmNeutral.700", "deepNeutral.300", "Meaningful icons, strong borders"),
  "ink.500": tok("warmNeutral.800", "deepNeutral.200", "Muted text"),
  "ink.600": tok("deepNeutral.500", "deepNeutral.100", "Secondary text"),
  "ink.700": tok("deepNeutral.600", "deepNeutral.100", "Labels"),
  "ink.800": tok("deepNeutral.700", "deepNeutral.50", "Strong text"),
  "ink.900": tok("deepNeutral.900", "deepNeutral.50", "Primary text"),
} as const satisfies Record<string, SemanticToken>;

export type SemanticName = keyof typeof semantic;
export const SEMANTIC_NAMES = Object.keys(semantic) as SemanticName[];

/** CSS custom property for a semantic token: status.success.fg → --color-status-success-fg */
export function semanticVar(name: SemanticName | string): string {
  return `--color-${name.replace(/\./g, "-").replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
}

/** Real foreground/background pairs the interface draws. The audit checks each in both themes. */
export interface Pair {
  fg: SemanticName | DatavizName;
  bg: SemanticName | DatavizName;
  kind: "text" | "large-text" | "ui";
  where: string;
}

const textOn = (bgs: SemanticName[], fg: SemanticName, where: string, kind: Pair["kind"] = "text"): Pair[] =>
  bgs.map((bg) => ({ fg, bg, kind, where }));

const READING: SemanticName[] = ["surface.default", "surface.canvas", "surface.subtle", "surface.sunken"];

export const pairs: readonly Pair[] = [
  ...textOn(READING, "text.primary", "Body text"),
  ...textOn(READING, "text.secondary", "Labels"),
  ...textOn(READING, "text.tertiary", "Supporting text"),
  ...textOn(READING, "text.muted", "Hints and meta"),
  ...textOn(READING, "ink.500", "Muted text (ink-500)"),
  ...textOn(READING, "ink.600", "Secondary text (ink-600)"),
  ...textOn(["surface.default", "surface.canvas"], "text.link", "Inline links"),
  ...textOn(["surface.default", "surface.canvas"], "action.primary", "Brand text (links, active tabs)"),
  ...textOn(["surface.selected"], "action.primaryHover", "Selected chip label"),
  ...textOn(["surface.selected"], "text.primary", "Selected row text"),
  ...textOn(["surface.hover"], "text.primary", "Hovered row text"),
  ...textOn(["surface.elevated"], "text.primary", "Menu text"),
  ...textOn(["surface.elevated"], "text.muted", "Menu hint"),
  { fg: "action.onPrimary", bg: "action.primary", kind: "text", where: "Primary button" },
  { fg: "action.onPrimary", bg: "action.primaryHover", kind: "text", where: "Primary button hover" },
  { fg: "action.onPrimary", bg: "action.destructive", kind: "text", where: "Destructive button" },
  { fg: "action.onPrimary", bg: "status.success.icon", kind: "text", where: "Solid success badge" },
  { fg: "action.onPrimary", bg: "status.danger.icon", kind: "text", where: "Solid error badge" },
  { fg: "action.tertiary", bg: "surface.default", kind: "text", where: "Ghost button" },
  { fg: "text.primary", bg: "action.secondary", kind: "text", where: "Secondary button" },
  { fg: "text.inverse", bg: "surface.inverse", kind: "text", where: "Tooltip and toast" },
  { fg: "status.success.fg", bg: "status.success.bg", kind: "text", where: "Success badge / banner" },
  { fg: "status.warning.fg", bg: "status.warning.bg", kind: "text", where: "Warning badge / banner" },
  { fg: "status.danger.fg", bg: "status.danger.bg", kind: "text", where: "Error badge / banner" },
  { fg: "status.info.fg", bg: "status.info.bg", kind: "text", where: "Info badge / banner" },
  { fg: "status.pending.fg", bg: "status.pending.bg", kind: "text", where: "Pending badge" },
  ...textOn(["surface.default"], "status.danger.fg", "Field error message"),
  ...textOn(["surface.default"], "status.warning.fg", "Inline warning text"),
  ...textOn(["surface.default"], "status.success.fg", "Inline success text"),
  { fg: "feature.ai", bg: "feature.aiSubtle", kind: "text", where: "AI badge" },
  { fg: "feature.ai", bg: "surface.default", kind: "text", where: "AI label" },
  { fg: "feature.analytics", bg: "feature.analyticsSubtle", kind: "text", where: "Analytics badge" },
  { fg: "feature.premium", bg: "feature.premiumSubtle", kind: "text", where: "Premium badge" },
  { fg: "feature.premiumStrong", bg: "feature.premiumSubtle", kind: "text", where: "Premium figure on tint" },
  { fg: "trend.positive", bg: "trend.positiveBg", kind: "text", where: "Up change pill" },
  { fg: "trend.negative", bg: "trend.negativeBg", kind: "text", where: "Down change pill" },
  { fg: "shell.fg", bg: "shell.bg", kind: "text", where: "Sidebar item" },
  { fg: "shell.fg", bg: "shell.raised", kind: "text", where: "Sidebar active item" },
  { fg: "shell.muted", bg: "shell.bg", kind: "text", where: "Sidebar idle item" },
  { fg: "shell.label", bg: "shell.bg", kind: "text", where: "Sidebar section label" },
  { fg: "shell.indicator", bg: "shell.bg", kind: "ui", where: "Sidebar active rail" },
  { fg: "chart.tooltipFg", bg: "chart.tooltipBg", kind: "text", where: "Chart tooltip" },
  { fg: "chart.tooltipUp", bg: "chart.tooltipBg", kind: "text", where: "Tooltip up change" },
  { fg: "chart.tooltipDown", bg: "chart.tooltipBg", kind: "text", where: "Tooltip down change" },
  { fg: "chart.axis", bg: "surface.default", kind: "text", where: "Chart axis labels" },
  { fg: "chart.previous", bg: "surface.default", kind: "ui", where: "Previous-period line" },
  { fg: "chart.series1", bg: "surface.default", kind: "ui", where: "Main chart line" },
  // Non-text: controls and marks that must be seen (WCAG 1.4.11).
  ...textOn(["surface.default", "surface.canvas"], "border.strong", "Input and checkbox border", "ui"),
  ...textOn(["surface.default", "surface.canvas"], "action.focusRing", "Focus ring", "ui"),
  ...textOn(["surface.default"], "border.error", "Invalid input border", "ui"),
  ...textOn(["surface.default"], "status.success.icon", "Success icon / dot", "ui"),
  ...textOn(["surface.default"], "status.warning.icon", "Warning icon / dot", "ui"),
  ...textOn(["surface.default"], "status.danger.icon", "Error icon / dot", "ui"),
  ...textOn(["surface.default"], "status.info.icon", "Info icon / dot", "ui"),
  ...textOn(["surface.default"], "ink.400", "Meaningful icon (ink-400)", "ui"),
  ...textOn(["surface.default"], "action.primary", "Selected control / toggle", "ui"),
];
