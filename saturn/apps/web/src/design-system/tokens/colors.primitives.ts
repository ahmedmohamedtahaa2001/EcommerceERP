/**
 * SATURN primitive colours: 12 families × 10 shades (120 tokens).
 *
 * The single source of truth for every colour in the console. Components
 * never use these directly: they use semantic tokens (colors.semantic.ts),
 * which name an intent and pick a primitive per theme. The CSS variables in
 * src/styles/tokens.css are generated from this file
 * (`pnpm --filter @saturn/web tokens`), and a test fails if they drift.
 *
 * v4 "near-black" look: Primary Green is built around #1ED760 (the dark
 * theme's accent, black text on it) and Deep Neutral is the near-black
 * ramp #121212 → #FFFFFF that carries the default dark theme. Red 300,
 * Amber 300 and Sky Blue 400 are the dark theme's error, warning and info
 * colours. Shades moved from earlier values are listed in `adjusted`.
 */

export const SHADES = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900] as const;
export type Shade = (typeof SHADES)[number];
export type Ramp = Readonly<Record<Shade, string>>;

export const palette = {
  primaryGreen: {
    50: "#E8FBEF", 100: "#C1F4D3", 200: "#8CECAE", 300: "#54E087", 400: "#1ED760",
    500: "#1DB954", 600: "#169443", 700: "#117535", 800: "#0C5726", 900: "#073A19",
  },
  premiumGold: {
    50: "#FBF5E6", 100: "#F5EDDA", 200: "#E8D6A5", 300: "#D4B86E", 400: "#C5A34D",
    500: "#A6873D", 600: "#8D7132", 700: "#7A632D", 800: "#604D25", 900: "#46391B",
  },
  botanicalTeal: {
    50: "#E4F5F4", 100: "#BCE5E1", 200: "#8AD0CA", 300: "#55B7AE", 400: "#279A90",
    500: "#147F76", 600: "#106B64", 700: "#0C5853", 800: "#084641", 900: "#063631",
  },
  skyBlue: {
    50: "#EFF7FF", 100: "#D9EBFF", 200: "#B6D9FF", 300: "#8BC2F7", 400: "#539DF5",
    500: "#3186D3", 600: "#246FB5", 700: "#1B5891", 800: "#15436F", 900: "#10304F",
  },
  indigo: {
    50: "#F0F0FF", 100: "#DFDFFF", 200: "#C2C2FF", 300: "#A1A0F3", 400: "#7D7CE2",
    500: "#625FCC", 600: "#504CB0", 700: "#403D91", 800: "#302D70", 900: "#22204F",
  },
  violet: {
    50: "#F6F0FF", 100: "#EBDDFF", 200: "#D4B9FA", 300: "#B995EF", 400: "#9A72DC",
    500: "#8055C4", 600: "#6C43A9", 700: "#57358B", 800: "#42296A", 900: "#301D4D",
  },
  rose: {
    50: "#FFF0F2", 100: "#FFDDE2", 200: "#FFBFCB", 300: "#F99CAD", 400: "#EC7890",
    500: "#D95775", 600: "#BD405E", 700: "#98324B", 800: "#732638", 900: "#501A29",
  },
  red: {
    50: "#FFF0EF", 100: "#FFDBD8", 200: "#FFB8B2", 300: "#F3727F", 400: "#E7655B",
    500: "#D64545", 600: "#B83232", 700: "#922727", 800: "#6D1E1E", 900: "#4B1515",
  },
  amber: {
    50: "#FFF8E8", 100: "#FFEDC2", 200: "#FFDB91", 300: "#FFA42B", 400: "#E9A83F",
    500: "#D38D24", 600: "#AF711B", 700: "#895716", 800: "#654011", 900: "#432B0B",
  },
  successGreen: {
    50: "#ECF8EF", 100: "#D2EED8", 200: "#A8DDB5", 300: "#7AC88E", 400: "#4EAD69",
    500: "#2E7D32", 600: "#246A2A", 700: "#1C5622", 800: "#143F19", 900: "#0D2B11",
  },
  warmNeutral: {
    50: "#FFFFFF", 100: "#FAFAF8", 200: "#F5F5F3", 300: "#EEEEEC", 400: "#E0E0DE",
    500: "#D0D0CC", 600: "#BDBDBB", 700: "#8E8E8C", 800: "#6B6B6B", 900: "#4A4A4A",
  },
  deepNeutral: {
    50: "#FFFFFF", 100: "#CBCBCB", 200: "#B3B3B3", 300: "#7C7C7C", 400: "#4D4D4D",
    500: "#2A2A2A", 600: "#252525", 700: "#1F1F1F", 800: "#181818", 900: "#121212",
  },
} as const satisfies Record<string, Ramp>;

export type Family = keyof typeof palette;
export const FAMILIES = Object.keys(palette) as Family[];

/** A reference to one primitive, e.g. "primaryGreen.500". */
export type PrimitiveRef = `${Family}.${Shade}`;

export function hexOf(ref: PrimitiveRef): string {
  const [family, shade] = ref.split(".") as [Family, string];
  return palette[family][Number(shade) as Shade];
}

/** CSS custom property for a primitive: --c-primary-green-500 (RGB channels). */
export function primitiveVar(ref: PrimitiveRef): string {
  const [family, shade] = ref.split(".");
  return `--c-${kebab(family!)}-${shade}`;
}

export function kebab(name: string): string {
  return name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
}

/** Shades changed from the brief's starting values after contrast testing. */
export const adjusted: ReadonlyArray<{ ref: PrimitiveRef; from: string; to: string; why: string }> = [
  {
    ref: "warmNeutral.700",
    from: "#9E9E9C",
    to: "#8E8E8C",
    why: "Was 2.68:1 on white. Input borders, chart lines and meaningful icons need 3:1 (WCAG 1.4.11); now 3.28:1 on white and 3.01:1 on the canvas. Same hue, 16 steps darker.",
  },
  {
    ref: "red.300",
    from: "#F58E85",
    to: "#F3727F",
    why: "The dark theme's error colour (\"negative red\"): 6.4:1 on the #181818 panel.",
  },
  {
    ref: "amber.300",
    from: "#F9C365",
    to: "#FFA42B",
    why: "The dark theme's warning orange: 9.0:1 on the #181818 panel. Still lighter than Amber 400, so the ramp stays in order.",
  },
  {
    ref: "skyBlue.400",
    from: "#5CA5E8",
    to: "#539DF5",
    why: "The dark theme's information blue: 6.4:1 on the #181818 panel.",
  },
];

export type FamilyRole = "brand" | "functional" | "neutral";

/** What each family is for. Shown in the Colour Explorer and the usage guide. */
export const families: Readonly<
  Record<
    Family,
    {
      role: FamilyRole;
      purpose: string;
      use: readonly string[];
      avoid: readonly string[];
      /** Shades that carry text on a light surface / on the dark surface. */
      textLight: Shade;
      textDark: Shade;
      /** Fill for buttons and solid badges, and the text colour that sits on it. */
      fill: Shade;
      onFill: "white" | "dark";
    }
  >
> = {
  primaryGreen: {
    role: "brand",
    purpose: "The one accent: main actions, play-style controls, active navigation, focus. Never decorative, never a background.",
    use: ["Primary buttons", "Active navigation", "Selected rows and chips", "Focus ring", "Main chart series"],
    avoid: ["Success states (use Success Green)", "Large decorative fills", "Body text"],
    textLight: 700,
    textDark: 400,
    fill: 400,
    onFill: "dark",
  },
  premiumGold: {
    role: "brand",
    purpose: "Premium accents: the Saturn ring, premium labels, special metrics, achievements.",
    use: ["Premium badge", "Best-seller and record highlights", "Logo ring", "Target lines in charts"],
    avoid: ["Warnings (use Amber)", "Errors", "Body text below shade 700 on tints"],
    textLight: 700,
    textDark: 300,
    fill: 300,
    onFill: "dark",
  },
  botanicalTeal: {
    role: "functional",
    purpose: "Secondary operational data: supporting metrics and secondary series.",
    use: ["Second data series", "Operational counters", "Secondary informational chips"],
    avoid: ["Primary actions (looks like brand green)", "Success states"],
    textLight: 600,
    textDark: 200,
    fill: 600,
    onFill: "white",
  },
  skyBlue: {
    role: "functional",
    purpose: "Information: info states, help text, informational notices and links in body text.",
    use: ["Info banners and badges", "Help and tips", "Links inside paragraphs", "Shipping-in-progress status"],
    avoid: ["Primary actions", "Errors or warnings"],
    textLight: 700,
    textDark: 300,
    fill: 600,
    onFill: "white",
  },
  indigo: {
    role: "functional",
    purpose: "Advanced analytics: analytical series, performance insights, reporting.",
    use: ["Analytics feature marks", "Report and insight headers", "Comparison series"],
    avoid: ["Status (it carries no status meaning)", "AI features (use Violet)"],
    textLight: 600,
    textDark: 300,
    fill: 600,
    onFill: "white",
  },
  violet: {
    role: "functional",
    purpose: "AI and automation: generated insights, assistants, automation workflows.",
    use: ["AI-generated badge", "Agents and automations screens", "Recommendations"],
    avoid: ["Anything a person typed (only machine output)", "Analytics without AI (use Indigo)"],
    textLight: 600,
    textDark: 300,
    fill: 600,
    onFill: "white",
  },
  rose: {
    role: "functional",
    purpose: "Negative trends and customer sentiment: falling metrics, returns, cancellations.",
    use: ["Down-trend change pills", "Returns and cancellation analytics", "Negative sentiment"],
    avoid: ["Errors and destructive actions (use Red)", "Charts that also show Red"],
    textLight: 700,
    textDark: 300,
    fill: 600,
    onFill: "white",
  },
  red: {
    role: "functional",
    purpose: "Critical errors: failed operations, destructive actions, validation failures.",
    use: ["Error messages and fields", "Delete buttons", "Failed sync or delivery", "Critical alerts"],
    avoid: ["Negative trends (use Rose)", "Decoration", "Without an icon or text label"],
    textLight: 600,
    textDark: 300,
    fill: 600,
    onFill: "white",
  },
  amber: {
    role: "functional",
    purpose: "Warning and attention: pending work, low stock, delays, things to check.",
    use: ["Warnings", "Pending and on-hold states", "Low stock", "Overdue counts"],
    avoid: ["Premium (use Gold)", "Text below shade 700", "White text on amber fills"],
    textLight: 700,
    textDark: 300,
    fill: 300,
    onFill: "dark",
  },
  successGreen: {
    role: "functional",
    purpose: "Successful operations: paid, delivered, completed, in stock, connected.",
    use: ["Success messages", "Delivered and paid states", "Healthy integrations", "Positive change"],
    avoid: ["Primary actions (use Primary Green)", "Without an icon or label"],
    textLight: 600,
    textDark: 300,
    fill: 600,
    onFill: "white",
  },
  warmNeutral: {
    role: "neutral",
    purpose: "Light UI foundation: canvas, cards, borders, dividers, secondary text.",
    use: ["Backgrounds and surfaces", "Borders and dividers", "Muted text (800+)", "Disabled states"],
    avoid: ["Text below shade 800", "Control borders below 700"],
    textLight: 800,
    textDark: 400,
    fill: 300,
    onFill: "dark",
  },
  deepNeutral: {
    role: "neutral",
    purpose: "The default near-black interface: canvas #121212, panels #181818, controls #1F1F1F, silver and white text.",
    use: ["Body and heading text", "Sidebar", "Tooltips", "Dark-theme backgrounds"],
    avoid: ["Large dark fills in the light theme other than the sidebar"],
    textLight: 900,
    textDark: 50,
    fill: 800,
    onFill: "white",
  },
};

/** The default role of each shade; families may deviate (see families[...]). */
export const shadeRoles: Readonly<Record<Shade, string>> = {
  50: "Very subtle background, tinted panels",
  100: "Soft background, selected surface",
  200: "Hover background, subtle borders",
  300: "Borders and dividers; text and fills in the dark theme",
  400: "Muted icons, disabled elements",
  500: "Secondary emphasis, chart series",
  600: "Standard interactive colour",
  700: "Strong emphasis, hover; text on tints",
  800: "High-emphasis text, dark surfaces",
  900: "Deepest contrast, dark-theme tints",
};
