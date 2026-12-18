import type { Config } from "tailwindcss";

/**
 * Flora.ds tokens (see UI_PLAN.md §2 and design.md at the repo root),
 * mirrored one-to-one with the CSS variables in src/styles/globals.css.
 * Colours read the `--flora-*-rgb` channel variables through
 * `rgb(var(...) / <alpha-value>)` so opacity modifiers (`bg-ink-900/70`)
 * generate CSS; a plain `var(--hex)` colour makes Tailwind 3 drop them.
 */
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        primary: {
          DEFAULT: "rgb(var(--flora-primary-rgb) / <alpha-value>)",
          light: "rgb(var(--flora-primary-light-rgb) / <alpha-value>)",
          lightest: "rgb(var(--flora-primary-lightest-rgb) / <alpha-value>)",
          dark: "rgb(var(--flora-primary-dark-rgb) / <alpha-value>)",
          darkest: "rgb(var(--flora-primary-darkest-rgb) / <alpha-value>)",
        },
        secondary: {
          DEFAULT: "rgb(var(--flora-secondary-rgb) / <alpha-value>)",
          light: "rgb(var(--flora-secondary-light-rgb) / <alpha-value>)",
          lightest: "rgb(var(--flora-secondary-lightest-rgb) / <alpha-value>)",
          dark: "rgb(var(--flora-secondary-dark-rgb) / <alpha-value>)",
          darkest: "rgb(var(--flora-secondary-darkest-rgb) / <alpha-value>)",
        },
        bg: "rgb(var(--flora-bg-rgb) / <alpha-value>)",
        shell: {
          DEFAULT: "rgb(var(--saturn-shell-rgb) / <alpha-value>)",
          raised: "rgb(var(--saturn-shell-raised-rgb) / <alpha-value>)",
        },
        surface: "rgb(var(--flora-surface-rgb) / <alpha-value>)",
        ink: {
          100: "rgb(var(--flora-ink-100-rgb) / <alpha-value>)",
          200: "rgb(var(--flora-ink-200-rgb) / <alpha-value>)",
          300: "rgb(var(--flora-ink-300-rgb) / <alpha-value>)",
          400: "rgb(var(--flora-ink-400-rgb) / <alpha-value>)",
          500: "rgb(var(--flora-ink-500-rgb) / <alpha-value>)",
          600: "rgb(var(--flora-ink-600-rgb) / <alpha-value>)",
          700: "rgb(var(--flora-ink-700-rgb) / <alpha-value>)",
          800: "rgb(var(--flora-ink-800-rgb) / <alpha-value>)",
          900: "rgb(var(--flora-ink-900-rgb) / <alpha-value>)",
        },
        success: {
          DEFAULT: "rgb(var(--flora-success-rgb) / <alpha-value>)",
          light: "rgb(var(--flora-success-light-rgb) / <alpha-value>)",
          dark: "rgb(var(--flora-success-dark-rgb) / <alpha-value>)",
        },
        warning: {
          DEFAULT: "rgb(var(--flora-warning-rgb) / <alpha-value>)",
          light: "rgb(var(--flora-warning-light-rgb) / <alpha-value>)",
          dark: "rgb(var(--flora-warning-dark-rgb) / <alpha-value>)",
        },
        alert: {
          DEFAULT: "rgb(var(--flora-alert-rgb) / <alpha-value>)",
          light: "rgb(var(--flora-alert-light-rgb) / <alpha-value>)",
          dark: "rgb(var(--flora-alert-dark-rgb) / <alpha-value>)",
        },
        info: {
          DEFAULT: "rgb(var(--flora-info-rgb) / <alpha-value>)",
          light: "rgb(var(--flora-info-light-rgb) / <alpha-value>)",
          dark: "rgb(var(--flora-info-dark-rgb) / <alpha-value>)",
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
        semibold: "580",
        bold: "640",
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
        DEFAULT: "8px",
        sm: "6px",
        md: "8px",
        lg: "12px",
        xl: "14px",
        "2xl": "20px",
        pill: "999px",
      },
      boxShadow: {
        // Tier 1 (resting panel): a hairline plus a 1px contact shadow.
        // Tier 2 (hero / hover): a soft long shadow. Floats (menus, dialogs): lg.
        xs: "0 1px 2px 0 rgba(22,25,27,0.05)",
        sm: "0 0 0 1px rgba(22,25,27,0.07), 0 1px 2px 0 rgba(22,25,27,0.04)",
        md: "0 0 0 1px rgba(22,25,27,0.07), 0 6px 16px -6px rgba(22,25,27,0.14)",
        lg: "0 0 0 1px rgba(22,25,27,0.06), 0 20px 48px -12px rgba(22,25,27,0.24)",
        hero: "0 0 0 1px rgba(22,25,27,0.07), 0 1px 2px rgba(22,25,27,0.05), 0 8px 24px -18px rgba(22,25,27,0.16)",
        ring: "0 0 0 3px rgba(14,110,85,0.22)",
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
