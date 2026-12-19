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
  // Actions. One accent: Primary Green. Dark (the default): #1ED760 with
  // near-black text, like a play button. Light: a deeper green for contrast.
  "action.primary": tok("primaryGreen.700", "primaryGreen.400", "Primary button fill, active nav, selected controls, brand links", "Backgrounds and decoration"),
  "action.primaryHover": tok("primaryGreen.800", "primaryGreen.300", "Primary button hover; brand text on selected fills"),
  "action.primaryActive": tok("primaryGreen.900", "primaryGreen.200", "Primary button pressed"),
  "action.primaryMuted": tok("primaryGreen.600", "primaryGreen.500", "Progress fills, sparkline strokes, brand marks", "Text"),
  "action.primaryDisabled": tok("warmNeutral.400", "deepNeutral.600", "Disabled primary button fill"),
  "action.onPrimary": tok("warmNeutral.50", "deepNeutral.900", "Text and icons on primary, destructive and status fills"),
  "action.secondary": tok("warmNeutral.50", "deepNeutral.700", "Secondary (dark pill) button fill"),
  "action.secondaryHover": tok("warmNeutral.300", "deepNeutral.600", "Secondary and ghost button hover"),
  "action.tertiary": tok("primaryGreen.700", "deepNeutral.50", "Ghost / text button label"),
  "action.destructive": tok("red.600", "red.300", "Delete and destructive buttons"),
  "action.destructiveHover": tok("red.700", "red.200", "Destructive hover"),
  "action.focusRing": tok("primaryGreen.700", "primaryGreen.400", "Keyboard focus outline on every control"),

  // Surfaces: depth by shade, not borders.
  "surface.canvas": tok("warmNeutral.200", "deepNeutral.900", "Page background (#121212 in dark)"),
  "surface.default": tok("warmNeutral.50", "deepNeutral.800", "Cards, panels, tables (#181818 in dark)"),
  "surface.subtle": tok("warmNeutral.100", "deepNeutral.900", "Quiet areas inside a panel"),
  "surface.elevated": tok("warmNeutral.50", "deepNeutral.700", "Menus, popovers, dialogs (#1F1F1F, heavy shadow)"),
  "surface.sunken": tok("warmNeutral.300", "deepNeutral.700", "Tracks, wells, segmented rails, search pill"),
  "surface.overlay": tok("deepNeutral.900", "deepNeutral.900", "Modal backdrop (used at 40–60% opacity)"),
  "surface.inverse": tok("deepNeutral.800", "deepNeutral.50", "Tooltips and toasts that stand out from the page"),
  "surface.selected": tok("warmNeutral.300", "deepNeutral.500", "Selected rows and chips (neutral: green is never a background)"),
  "surface.hover": tok("warmNeutral.200", "deepNeutral.600", "Row and card hover (a slight lightening in dark)"),

  // Text: white and silver.
  "text.primary": tok("deepNeutral.900", "deepNeutral.50", "Headings, body text, figures"),
  "text.secondary": tok("deepNeutral.700", "deepNeutral.100", "Labels, table cells"),
  "text.tertiary": tok("deepNeutral.500", "deepNeutral.100", "Supporting text"),
  "text.muted": tok("warmNeutral.800", "deepNeutral.200", "Hints, meta, inactive nav (silver #B3B3B3 in dark)"),
  "text.disabled": tok("warmNeutral.700", "deepNeutral.300", "Disabled labels (exempt from contrast, still readable)"),
  "text.inverse": tok("warmNeutral.50", "deepNeutral.900", "Text on surface.inverse"),
  "text.link": tok("skyBlue.700", "skyBlue.400", "Links inside sentences", "Navigation and buttons"),
  "text.linkHover": tok("skyBlue.800", "skyBlue.300", "Link hover"),

  // Borders: rare; shade and shadow do the separating.
  "border.subtle": tok("warmNeutral.400", "deepNeutral.600", "Dividers between rows and sections"),
  "border.default": tok("warmNeutral.500", "deepNeutral.500", "Card outlines where one is needed"),
  "border.strong": tok("warmNeutral.700", "deepNeutral.300", "Input, select, checkbox and outlined-pill borders (3:1)"),
  "border.interactive": tok("primaryGreen.700", "primaryGreen.400", "Selected option outline"),
  "border.focus": tok("primaryGreen.700", "primaryGreen.400", "Focused input border"),
  "border.error": tok("red.600", "red.300", "Invalid field border"),

  // Status (fg = text on bg; icon = dot, icon or solid mark)
  "status.success.fg": tok("successGreen.700", "successGreen.200", "Success text and badge label"),
  "status.success.bg": tok("successGreen.50", "successGreen.900", "Success banner and badge fill"),
  "status.success.border": tok("successGreen.200", "successGreen.700", "Success banner outline"),
  "status.success.icon": tok("successGreen.600", "successGreen.300", "Success icon, dot, solid fill"),
  "status.warning.fg": tok("amber.700", "amber.300", "Warning text (orange #FFA42B in dark)"),
  "status.warning.bg": tok("amber.50", "amber.900", "Warning banner fill"),
  "status.warning.border": tok("amber.200", "amber.700", "Warning outline"),
  "status.warning.icon": tok("amber.600", "amber.300", "Warning icon, dot"),
  "status.danger.fg": tok("red.700", "red.300", "Error text (negative red #F3727F in dark)"),
  "status.danger.bg": tok("red.50", "red.900", "Error banner fill"),
  "status.danger.border": tok("red.200", "red.700", "Error outline"),
  "status.danger.icon": tok("red.600", "red.300", "Error icon, dot, solid fill"),
  "status.info.fg": tok("skyBlue.700", "skyBlue.400", "Information text (blue #539DF5 in dark)"),
  "status.info.bg": tok("skyBlue.50", "skyBlue.900", "Information banner fill"),
  "status.info.border": tok("skyBlue.200", "skyBlue.700", "Information outline"),
  "status.info.icon": tok("skyBlue.600", "skyBlue.400", "Information icon, dot"),
  "status.pending.fg": tok("amber.800", "amber.200", "Pending text (always with a clock icon)"),
  "status.pending.bg": tok("amber.100", "amber.800", "Pending badge fill"),
  "status.pending.border": tok("amber.300", "amber.600", "Pending outline"),
  "status.pending.icon": tok("amber.700", "amber.200", "Pending icon"),

  // Features: no extra hues (green + greys is the palette); these stay
  // neutral so AI, analytics and premium marks read as quiet labels.
  "feature.ai": tok("deepNeutral.500", "deepNeutral.100", "AI-generated content label"),
  "feature.aiSubtle": tok("warmNeutral.300", "deepNeutral.700", "AI badge and panel fill"),
  "feature.aiBorder": tok("warmNeutral.500", "deepNeutral.500", "AI panel outline"),
  "feature.automation": tok("warmNeutral.800", "deepNeutral.200", "Automation marks (icons, lines)"),
  "feature.analytics": tok("deepNeutral.500", "deepNeutral.100", "Analytics labels"),
  "feature.analyticsSubtle": tok("warmNeutral.300", "deepNeutral.700", "Analytics badge fill"),
  "feature.premium": tok("deepNeutral.600", "deepNeutral.100", "Premium label text", "Warnings"),
  "feature.premiumSubtle": tok("warmNeutral.300", "deepNeutral.700", "Premium badge fill; light-pill button in dark"),
  "feature.premiumAccent": tok("warmNeutral.700", "deepNeutral.300", "Neutral decorative marks", "Text"),
  "feature.premiumAccentLight": tok("warmNeutral.500", "deepNeutral.200", "Neutral highlights"),
  "feature.premiumStrong": tok("deepNeutral.800", "warmNeutral.300", "Inverted pill fill (dark pill in light, light pill #EEEEEC in dark)"),

  // Accents: six named hues that give tiles, selected controls and highlights
  // their own colour. `x` is text, icons, bars and lines on a surface;
  // `xSubtle` is the tint behind them. Status meaning still uses status.*.
  "accent.green": tok("primaryGreen.700", "primaryGreen.400", "Green accent: text, icon, bar"),
  "accent.greenSubtle": tok("primaryGreen.50", "primaryGreen.900", "Green tint"),
  "accent.blue": tok("skyBlue.700", "skyBlue.400", "Blue accent: text, icon, bar"),
  "accent.blueSubtle": tok("skyBlue.50", "skyBlue.900", "Blue tint"),
  "accent.violet": tok("violet.700", "violet.300", "Violet accent: text, icon, bar"),
  "accent.violetSubtle": tok("violet.50", "violet.900", "Violet tint"),
  "accent.amber": tok("amber.700", "amber.300", "Amber accent: text, icon, bar", "Error states"),
  "accent.amberSubtle": tok("amber.50", "amber.900", "Amber tint"),
  "accent.teal": tok("botanicalTeal.700", "botanicalTeal.300", "Teal accent: text, icon, bar"),
  "accent.tealSubtle": tok("botanicalTeal.50", "botanicalTeal.900", "Teal tint"),
  "accent.rose": tok("rose.700", "rose.300", "Rose accent: text, icon, bar", "Next to error red"),
  "accent.roseSubtle": tok("rose.50", "rose.900", "Rose tint"),

  // Trends (change pills): up = success, down = the error red (a trend, so no icon beyond the arrow).
  "trend.positive": tok("successGreen.700", "successGreen.200", "Up change text"),
  "trend.positiveBg": tok("successGreen.50", "successGreen.900", "Up change fill"),
  "trend.negative": tok("red.700", "red.300", "Down change text"),
  "trend.negativeBg": tok("red.50", "red.900", "Down change fill"),

  // Shell (the sidebar is near-black in both themes)
  "shell.bg": tok("deepNeutral.900", "deepNeutral.900", "Sidebar background"),
  "shell.raised": tok("deepNeutral.700", "deepNeutral.700", "Sidebar hover and active item"),
  "shell.border": tok("deepNeutral.800", "deepNeutral.700", "Sidebar edge and dividers"),
  "shell.fg": tok("deepNeutral.50", "deepNeutral.50", "Active and hovered sidebar text (white, bold)"),
  "shell.muted": tok("deepNeutral.200", "deepNeutral.200", "Inactive sidebar text and icons (silver)"),
  "shell.label": tok("deepNeutral.200", "deepNeutral.200", "Sidebar section labels"),
  "shell.indicator": tok("primaryGreen.400", "primaryGreen.400", "Active page rail and focus in the sidebar"),

  // Neutral ramp behind the long-standing `ink-*` classes: low numbers are
  // fills, high numbers are text, in both themes.
  "ink.100": tok("warmNeutral.300", "deepNeutral.700", "Sunken fill, chip and track background"),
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
  ...textOn(["surface.default", "surface.canvas", "accent.greenSubtle"], "accent.green", "Green accent text and tile figure"),
  ...textOn(["surface.default", "surface.canvas", "accent.blueSubtle"], "accent.blue", "Blue accent text and tile figure"),
  ...textOn(["surface.default", "surface.canvas", "accent.violetSubtle"], "accent.violet", "Violet accent text and tile figure"),
  ...textOn(["surface.default", "surface.canvas", "accent.amberSubtle"], "accent.amber", "Amber accent text and tile figure"),
  ...textOn(["surface.default", "surface.canvas", "accent.tealSubtle"], "accent.teal", "Teal accent text and tile figure"),
  ...textOn(["surface.default", "surface.canvas", "accent.roseSubtle"], "accent.rose", "Rose accent text and tile figure"),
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
