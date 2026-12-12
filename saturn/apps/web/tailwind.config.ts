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
        sans: ["Nunito Sans", "Cairo", "system-ui", "sans-serif"],
        arabic: ["Cairo", "Nunito Sans", "system-ui", "sans-serif"],
      },
      fontSize: {
        caption: ["12px", { lineHeight: "1.5" }],
        body2: ["14px", { lineHeight: "1.5" }],
        body1: ["16px", { lineHeight: "1.5" }],
        subtitle2: ["18px", { lineHeight: "1.2" }],
        subtitle1: ["20px", { lineHeight: "1.2" }],
        heading6: ["22px", { lineHeight: "1.2" }],
        heading5: ["24px", { lineHeight: "1.2" }],
        heading4: ["28px", { lineHeight: "1.2" }],
        heading3: ["32px", { lineHeight: "1.2" }],
      },
      borderRadius: {
        DEFAULT: "8px",
        sm: "6px",
        lg: "12px",
        xl: "16px",
        "2xl": "20px",
        pill: "999px",
      },
      boxShadow: {
        // Hairline ring + soft lift: cards read as surfaces without heavy shadows.
        xs: "0 1px 2px 0 rgba(16,24,20,0.05)",
        sm: "0 0 0 1px rgba(16,24,20,0.06), 0 1px 3px 0 rgba(16,24,20,0.05)",
        md: "0 0 0 1px rgba(16,24,20,0.06), 0 6px 16px -4px rgba(16,24,20,0.10)",
        lg: "0 0 0 1px rgba(16,24,20,0.06), 0 16px 32px -8px rgba(16,24,20,0.16)",
      },
      keyframes: {
        "fade-up": {
          from: { opacity: "0", transform: "translateY(4px)" },
          to: { opacity: "1", transform: "translateY(0)" },
        },
      },
      animation: {
        "fade-up": "fade-up 220ms ease-out both",
      },
      maxWidth: {
        content: "80rem",
        wide: "90rem",
      },
    },
  },
  plugins: [],
} satisfies Config;
