import type { Config } from "tailwindcss";

/**
 * SATURN design tokens. Colours come from src/design-system (the single
 * source; see docs/design/COLOR_USAGE_GUIDE.md) through the generated
 * `--color-*` channel variables in src/styles/tokens.css.
 */
/** A themed colour class reading a `--color-*` channel variable (keeps opacity modifiers working). */
const c = (name: string) => `rgb(var(--color-${name}) / <alpha-value>)`;
const status = (name: string) => ({
  DEFAULT: c(`status-${name}-icon`),
  light: c(`status-${name}-bg`),
  dark: c(`status-${name}-fg`),
  border: c(`status-${name}-border`),
});
/** Shadow colour follows the theme (deeper in dark). */
const sh = (alpha: number) => `rgb(var(--shadow-color) / calc(${alpha} * var(--shadow-strength)))`;

export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      // Every colour is a semantic token from src/design-system (generated into
      // src/styles/tokens.css), so each class follows the light / dark theme.
      // The long-standing names (primary, ink-*, alert, ...) keep working.
      colors: {
        primary: {
          DEFAULT: c("action-primary"),
          light: c("action-primary-muted"),
          lightest: c("surface-selected"),
          dark: c("action-primary-hover"),
          darkest: c("action-primary-active"),
        },
        // Premium gold: the Saturn ring and premium accents, never warnings.
        secondary: {
          DEFAULT: c("feature-premium-accent"),
          light: c("feature-premium-accent-light"),
          lightest: c("feature-premium-subtle"),
          dark: c("feature-premium"),
          darkest: c("feature-premium-strong"),
        },
        premium: {
          DEFAULT: c("feature-premium"),
          light: c("feature-premium-subtle"),
          accent: c("feature-premium-accent"),
          strong: c("feature-premium-strong"),
        },
        ai: {
          DEFAULT: c("feature-ai"),
          light: c("feature-ai-subtle"),
          border: c("feature-ai-border"),
          automation: c("feature-automation"),
        },
        analytics: { DEFAULT: c("feature-analytics"), light: c("feature-analytics-subtle") },
        bg: c("surface-canvas"),
        surface: {
          DEFAULT: c("surface-default"),
          subtle: c("surface-subtle"),
          elevated: c("surface-elevated"),
          sunken: c("surface-sunken"),
          hover: c("surface-hover"),
          selected: c("surface-selected"),
          inverse: c("surface-inverse"),
        },
        overlay: c("surface-overlay"),
        "on-accent": c("action-on-primary"),
        "on-inverse": c("text-inverse"),
        link: { DEFAULT: c("text-link"), hover: c("text-link-hover") },
        line: {
          subtle: c("border-subtle"),
          DEFAULT: c("border-default"),
          strong: c("border-strong"),
          error: c("border-error"),
        },
        shell: {
          DEFAULT: c("shell-bg"),
          raised: c("shell-raised"),
          border: c("shell-border"),
          fg: c("shell-fg"),
          muted: c("shell-muted"),
          label: c("shell-label"),
          indicator: c("shell-indicator"),
        },
        ink: {
          100: c("ink-100"),
          200: c("ink-200"),
          300: c("ink-300"),
          400: c("ink-400"),
          500: c("ink-500"),
          600: c("ink-600"),
          700: c("ink-700"),
          800: c("ink-800"),
          900: c("ink-900"),
        },
        success: status("success"),
        warning: status("warning"),
        alert: status("danger"),
        info: status("info"),
        pending: status("pending"),
        // Six accent hues (src/design-system: accent.*): hue-blue, hue-blue-subtle, ...
        hue: Object.fromEntries(
          ["green", "blue", "violet", "amber", "teal", "rose"].map((h) => [
            h,
            { DEFAULT: c(`accent-${h}`), subtle: c(`accent-${h}-subtle`) },
          ]),
        ),
        trend: {
          up: c("trend-positive"),
          "up-bg": c("trend-positive-bg"),
          down: c("trend-negative"),
          "down-bg": c("trend-negative-bg"),
        },
        chart: {
          1: c("chart-series1"),
          2: c("chart-series2"),
          3: c("chart-series3"),
          4: c("chart-series4"),
          5: c("chart-series5"),
          6: c("chart-series6"),
          prev: c("chart-previous"),
          grid: c("chart-grid"),
          axis: c("chart-axis"),
          tooltip: c("chart-tooltip-bg"),
          "tooltip-fg": c("chart-tooltip-fg"),
          "tooltip-up": c("chart-tooltip-up"),
          "tooltip-down": c("chart-tooltip-down"),
        },
      },
      fontFamily: {
        sans: ["Inter", "IBM Plex Sans Arabic", "system-ui", "sans-serif"],
        arabic: ["IBM Plex Sans Arabic", "Inter", "system-ui", "sans-serif"],
        // Order numbers, phones and SKUs: same face as the text, figures
        // tabular (see globals.css), so they align without looking like code.
        mono: ["Inter", "IBM Plex Sans Arabic", "ui-monospace", "monospace"],
        code: ["ui-monospace", "SFMono-Regular", "Menlo", "monospace"],
      },
      // Inter is loaded as a variable font, so weights sit between the usual
      // steps: headings read firm without the heaviness of a true 700.
      fontWeight: {
        medium: "500",
        semibold: "600",
        bold: "700",
        extrabold: "700",
      },
      fontSize: {
        // 12 / 13 / 14 / 16 / 18 / 20 / 22 / 24 / 28 / 32 — one scale for the whole console.
        caption: ["12px", { lineHeight: "16px", letterSpacing: "0.005em" }],
        small: ["13px", { lineHeight: "18px" }],
        body2: ["14px", { lineHeight: "20px" }],
        body1: ["16px", { lineHeight: "24px" }],
        subtitle2: ["18px", { lineHeight: "26px", letterSpacing: "-0.01em" }],
        subtitle1: ["20px", { lineHeight: "28px", letterSpacing: "-0.01em" }],
        heading6: ["22px", { lineHeight: "28px", letterSpacing: "-0.015em" }],
        heading5: ["24px", { lineHeight: "32px", letterSpacing: "-0.02em" }],
        heading4: ["28px", { lineHeight: "34px", letterSpacing: "-0.02em" }],
        heading3: ["32px", { lineHeight: "38px", letterSpacing: "-0.025em" }],
        display: ["40px", { lineHeight: "44px", letterSpacing: "-0.03em" }],
      },
      borderRadius: {
        // Compact corners on surfaces; buttons and search are pills (rounded-pill).
        DEFAULT: "6px",
        sm: "4px",
        md: "6px",
        lg: "8px",
        xl: "10px",
        "2xl": "16px",
        pill: "999px",
      },
      boxShadow: {
        // Tier 1 (resting panel): a hairline plus a 1px contact shadow.
        // Tier 2 (hero / hover): a soft long shadow. Floats (menus, dialogs): lg.
        xs: `0 1px 2px 0 ${sh(0.05)}`,
        sm: `0 0 0 1px ${sh(0.07)}, 0 1px 2px 0 ${sh(0.04)}`,
        // Heavy on purpose: on near-black, light shadows vanish.
        md: `0 8px 8px ${sh(0.12)}`,
        lg: `0 0 0 1px ${sh(0.06)}, 0 8px 24px ${sh(0.21)}`,
        hero: `0 0 0 1px ${sh(0.07)}, 0 1px 2px ${sh(0.05)}, 0 8px 24px -18px ${sh(0.16)}`,
        ring: "0 0 0 3px rgb(var(--color-action-focus-ring) / 0.28)",
      },
      keyframes: {
        "fade-up": {
          from: { opacity: "0", transform: "translateY(4px)" },
          to: { opacity: "1", transform: "translateY(0)" },
        },
        pop: {
          from: { opacity: "0", transform: "translateY(-4px) scale(0.98)" },
          to: { opacity: "1", transform: "translateY(0) scale(1)" },
        },
        "fade-in": { from: { opacity: "0" }, to: { opacity: "1" } },
        "area-in": {
          from: { opacity: "0", transform: "scaleY(0.6)" },
          to: { opacity: "1", transform: "scaleY(1)" },
        },
        "slide-down": {
          from: { opacity: "0", transform: "translateY(-6px)" },
          to: { opacity: "1", transform: "translateY(0)" },
        },
        shimmer: {
          from: { backgroundPosition: "200% 0" },
          to: { backgroundPosition: "-200% 0" },
        },
        // The drawer slides in from the inline end (right in LTR, left in RTL).
        drawer: {
          from: { transform: "translateX(var(--drawer-from, 100%))" },
          to: { transform: "translateX(0)" },
        },
      },
      animation: {
        "fade-up": "fade-up 220ms cubic-bezier(0.2,0.8,0.2,1) both",
        pop: "pop 160ms cubic-bezier(0.2,0.8,0.2,1) both",
        "fade-in": "fade-in 160ms ease-out both",
        drawer: "drawer 260ms cubic-bezier(0.2,0.8,0.2,1) both",
        "area-in": "area-in 700ms cubic-bezier(0.2,0.8,0.2,1) both",
        "slide-down": "slide-down 180ms cubic-bezier(0.2,0.8,0.2,1) both",
        shimmer: "shimmer 1.6s linear infinite",
      },
      maxWidth: {
        content: "80rem",
        wide: "90rem",
      },
    },
  },
  plugins: [],
} satisfies Config;
