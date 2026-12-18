# SATURN colour usage guide

How to use colour in the SATURN console. The values live in code; this guide
explains what each colour is for. Companion documents:

- `COLOR_TOKEN_REFERENCE.md`: every token and its value per theme (generated).
- `COLOR_ACCESSIBILITY_AUDIT.md`: contrast and colour-blindness results (generated).

SATURN is an operational tool, not a marketing site. Neutrals carry most of
the screen; colour marks action, state and data. Twelve families exist so
every meaning has a home, not so that all twelve appear on one page.

## 1. How the system is built

Three layers, one source (`apps/web/src/design-system/`):

| Layer | File | What it holds | CSS variable |
| --- | --- | --- | --- |
| Primitives | `tokens/colors.primitives.ts` | 12 families × 10 shades = 120 colours | `--c-<family>-<shade>` (e.g. `--c-primary-green-500`) |
| Semantic | `tokens/colors.semantic.ts`, `tokens/colors.dataviz.ts` | An intent (`action.primary`, `status.danger.fg`, `chart.series2`) with one primitive per theme | `--color-<group>-<name>` (e.g. `--color-action-primary`) |
| Component | `tokens/colors.components.ts` | Parts of components (`button.primaryBg`, `table.headerBg`) pointing at semantic tokens | `--cmp-<component>-<part>` |

`themes/index.ts` resolves every semantic token for the light and dark themes.

**Generation.** `pnpm --filter @saturn/web tokens` writes three files from the TypeScript:
- `src/styles/tokens.css`;
- `docs/design/COLOR_TOKEN_REFERENCE.md`;
- `docs/design/COLOR_ACCESSIBILITY_AUDIT.md`.

Never edit those three by hand.

**Format.** Every variable holds RGB channels (`0 107 63`), so Tailwind
opacity modifiers work (`bg-primary/20`). In plain CSS, SVG or inline styles,
write `rgb(var(--color-action-primary))`.

**Tests that guard it** (all in `src/design-system/`):

| Test | Checks |
| --- | --- |
| `colors.test.ts` | There are 12 × 10 valid shades, getting darker from 50 to 900. Every semantic token resolves in both themes. Component tokens point only at semantic tokens. The dark theme is not a copy of the light one. |
| `contrast.test.ts` | Every real foreground/background pair meets WCAG 2.2 AA in both themes. The six chart series stay apart under three kinds of colour blindness. |
| `tokens-sync.test.ts` | The generated CSS and docs match the TypeScript source. |

### The one rule

Components use **semantic Tailwind classes** (`bg-primary`, `text-ink-500`,
`bg-alert-light`) or `rgb(var(--color-…))`. They never use a primitive
variable, a hex value, or Tailwind's built-in palette (`red-500`, `gray-200`).

Two exceptions, both commented in the code:
- **The logo** (`layout/SaturnLogo.tsx`) is brand artwork. It uses the Primary
  Green and Premium Gold primitives directly and looks the same in both themes.
- **Printed bundle tickets** (`pages/manufacturing/BundleTicketsPage.tsx`) are
  pure black on white, so barcodes scan in any theme.

### Tailwind class → semantic token

| Class | Token(s) | Notes |
| --- | --- | --- |
| `primary`, `-light`, `-lightest`, `-dark`, `-darkest` | `action.primary`, `action.primaryMuted`, `surface.selected`, `action.primaryHover`, `action.primaryActive` | Brand green |
| `secondary`, `-light`, `-lightest`, `-dark`, `-darkest` | `feature.premiumAccent`, `premiumAccentLight`, `premiumSubtle`, `feature.premium`, `premiumStrong` | Premium gold (the old name is kept) |
| `premium`, `-light`, `-accent`, `-strong` | `feature.premium*` | New code should use this name |
| `ai`, `-light`, `-border`, `-automation` | `feature.ai`, `aiSubtle`, `aiBorder`, `automation` | Violet |
| `analytics`, `-light` | `feature.analytics`, `analyticsSubtle` | Indigo |
| `bg` | `surface.canvas` | Page background |
| `surface`, `-subtle`, `-elevated`, `-sunken`, `-hover`, `-selected`, `-inverse` | `surface.*` | |
| `overlay` | `surface.overlay` | Use with opacity, e.g. `bg-overlay/50` |
| `on-accent` | `action.onPrimary` | Text on primary, destructive and status fills (white in light, near-black in dark) |
| `on-inverse` | `text.inverse` | Text on `surface-inverse` |
| `link`, `link-hover` | `text.link`, `text.linkHover` | Links inside sentences |
| `line-subtle`, `line`, `line-strong`, `line-error` | `border.*` | Borders |
| `shell`, `-raised`, `-border`, `-fg`, `-muted`, `-label`, `-indicator` | `shell.*` | Sidebar, dark in both themes |
| `ink-100` … `ink-900` | `ink.*` | Theme-aware neutral ramp: low numbers are fills, high numbers are text, in both themes |
| `success`, `warning`, `alert`, `info`, `pending` | `status.<name>.icon` (DEFAULT), `.bg` (`-light`), `.fg` (`-dark`), `.border` (`-border`) | `alert` is `status.danger` |
| `trend-up`, `-up-bg`, `-down`, `-down-bg` | `trend.*` | Change pills |
| `chart-1` … `chart-6`, `chart-prev`, `-grid`, `-axis`, `-tooltip`, `-tooltip-fg`, `-tooltip-up`, `-tooltip-down` | `chart.*` | Data visualisation |

## 2. Governance rules

1. **Brand and function are separate.** Primary Green and Premium Gold carry
   the Flora identity. Functional colours (Teal, Blue, Indigo, Violet, Rose,
   Red, Amber, Success Green) carry meaning and never stand in for the brand.
2. **Gold is never a warning.** Warnings, pending work and delays are Amber.
3. **Red is only for real errors and destructive actions:** failed operations,
   invalid fields, delete buttons, critical alerts.
4. **Rose is for negative trends and sentiment:** falling metrics, returns,
   cancellations. Never put Rose and Red in the same chart.
5. **Success Green means "it worked":** paid, delivered, connected. It is not
   the brand green and is never used for primary actions.
6. **Violet means AI and automation.** Use it only for machine output, never
   for data a person typed.
7. **Indigo means analytics:** reports, insights, analytical series.
8. **Blue means information:** info banners, help, and links inside sentences.
9. **Neutrals carry most of the interface.** Surfaces, text, borders and
   dividers are Warm and Deep Neutral. A screen should read as calm grey with
   a few marks of colour.
10. **Status is never colour alone.** Every badge has a word. Banners and
    errors have an icon. Order stages show a label next to the dot. The
    previous period is a dashed line, not just a grey one.

## 3. Shades

### Default role per shade

| Shade | Default role |
| --- | --- |
| 50 | Very subtle background, tinted panels |
| 100 | Soft background, selected surface |
| 200 | Hover background, subtle borders |
| 300 | Borders and dividers; text and fills in the dark theme |
| 400 | Muted icons, disabled elements |
| 500 | Secondary emphasis, chart series |
| 600 | Standard interactive colour |
| 700 | Strong emphasis, hover; text on tints |
| 800 | High-emphasis text, dark surfaces |
| 900 | Deepest contrast, dark-theme tints |

Families differ where contrast requires it. The per-family "Text" and "Fill"
rows below are the tested choices; use a shade as text only where this guide
or the audit says it passes.

### Primary Green (brand)

- **Purpose:** brand identity. Main actions, active navigation, selection,
  primary progress.
- **Allowed:** primary buttons, active navigation, selected rows and chips,
  focus ring, main chart series.
- **Prohibited:** success states (use Success Green); large decorative fills;
  body text.
- **Shades:**
  - text on light: 500;
  - text on dark: 300;
  - fill: 500 with white text in light, 300 with near-black text in dark;
  - hover: 600 light / 200 dark;
  - pressed: 700 / 100;
  - tint: 50 light / 900 dark (`surface.selected`).
- **Light vs dark:** in dark (the default) the accent is 400 #1ED760 with
  near-black text (`on-accent`); in light it deepens to 700 #117535 with white
  text. Green is never a background or a decoration: selected rows and chips
  are neutral.
- **Components:** `Button variant="primary"` (`bg-primary text-on-accent`),
  active tab or link (`text-primary`), selected row (`bg-primary-lightest`),
  focus outline (automatic).
- **Charts:** `chart-1`, the main series and this period (500 light, 400 dark).

### Premium Gold (brand)

- **Purpose:** premium accents. The Saturn ring, premium labels, special
  metrics, achievements.
- **Allowed:** premium badge, best-seller and record highlights, logo ring,
  target lines.
- **Prohibited:** warnings (use Amber); errors; text below shade 700 on tints
  (600 is only 4.25:1 on its own 50).
- **Shades:**
  - text on light: 700;
  - text on dark: 300;
  - fill: 300 with dark text (white on Gold-500 is only 3.41:1);
  - tint: 50 / 900;
  - accent marks: 400.
- **Light vs dark:** the accent (400) stays the same; label text moves from
  700 to 300 and the tint from 50 to 900.
- **Components:**
  - premium badge: `bg-premium-light text-premium`;
  - decorative mark: `bg-premium-accent`;
  - figure on a tint: `text-premium-strong`;
  - the older `secondary-*` names map here too.
- **Charts:** `chart-3` (500 light, 400 dark) and the target line (`chart.target`).

### Botanical Teal (functional)

- **Purpose:** secondary operational data, supporting metrics and series.
- **Allowed:** second-tier data series, operational counters, secondary
  informational chips.
- **Prohibited:** primary actions (it reads as brand green); success states.
- **Shades:** text on light 600 (6.35:1 on white); text on dark 200; fill 600
  with white text.
- **Light vs dark:** dark uses 200–300.
- **Components:** no dedicated Tailwind class yet. Charts take it through
  `chart-5`.
- **Charts:** `chart-5` (400 light, 300 dark).

### Sky Blue (functional)

- **Purpose:** information. Info states, help, notices, links in body text.
- **Allowed:** info banners and badges, help and tips, links inside
  paragraphs, shipping-in-progress status.
- **Prohibited:** primary actions; errors or warnings.
- **Shades:**
  - text on light: 700;
  - text on dark: 300 (link) or 200 (status text);
  - icon: 600 light / 300 dark;
  - fill: 600 with white text;
  - tint: 50 / 900;
  - border: 200 / 700.
- **Components:** info badge `bg-info-light text-info-dark`, info icon
  `text-info`, inline link `text-link hover:text-link-hover`.
- **Charts:** `chart-2` (600 light, 200 dark).

### Indigo (functional)

- **Purpose:** advanced analytics. Analytical series, performance insights,
  reporting.
- **Allowed:** analytics feature marks, report and insight headers,
  comparison series.
- **Prohibited:** status (it carries no status meaning); AI features (use Violet).
- **Shades:** text on light 600 (7.0:1 on white); text on dark 300; tint 50 / 900.
- **Components:** analytics badge `bg-analytics-light text-analytics`.
- **Charts:** use it for an extra analytical comparison when Indigo is the
  only accent on the chart; the six default series don't include it.

### Violet (functional)

- **Purpose:** AI and automation. Generated insights, assistants, automation
  workflows.
- **Allowed:** AI-generated badge, Agents and Automations screens,
  recommendations.
- **Prohibited:** anything a person typed; analytics without AI (use Indigo).
- **Shades:**
  - text on light: 600;
  - text on dark: 300;
  - tint: 50 / 900;
  - border: 200 / 700;
  - automation marks: 500 light / 400 dark.
- **Components:** AI badge `bg-ai-light text-ai`, AI panel
  `border-ai-border bg-ai-light`, automation icon `text-ai-automation`.
- **Charts:** `chart-4` (400 light, 300 dark).

### Rose (functional)

- **Purpose:** negative trends and customer sentiment. Falling metrics,
  returns, cancellations.
- **Allowed:** down-trend change pills, returns and cancellation analytics,
  negative sentiment.
- **Prohibited:** errors and destructive actions (use Red); any chart that
  also shows Red.
- **Shades:** text on light 700; text on dark 200; tint 50 / 900.
- **Components:** down change pill `bg-trend-down-bg text-trend-down`.
- **Charts:**
  - `chart-6` (500 light, 100 dark);
  - `chart.negative` (600 / 300) for losses;
  - inside the always-dark tooltip, `chart.tooltipDown` (200).

### Red (functional)

- **Purpose:** critical errors. Failed operations, destructive actions,
  validation failures.
- **Allowed:** error messages and fields, delete buttons, failed sync or
  delivery, critical alerts.
- **Prohibited:** negative trends (use Rose); decoration; showing it without
  an icon or text label.
- **Shades:**
  - text on light: 700 (badge and banner) or 600 (field border and icon);
  - text on dark: 200;
  - fill: 600 with white text in light, 300 with dark text in dark;
  - tint: 50 / 900;
  - border: 200 / 700.
- **Components:**
  - error banner: `bg-alert-light text-alert-dark` plus an icon;
  - invalid field: `border-line-error`;
  - delete button: `Button variant="danger"` (`bg-alert text-on-accent`).
- **Charts:** only for errors such as failed deliveries, and never next to Rose.

### Amber (functional)

- **Purpose:** warning and attention. Pending work, low stock, delays, things
  to check.
- **Allowed:** warnings, pending and on-hold states, low stock, overdue counts.
- **Prohibited:**
  - premium (use Gold);
  - text below shade 700 (600 is only 4.04:1 on white);
  - white text on amber fills (2.76:1 on 500).
- **Shades:**
  - warning text: 700 light / 200 dark;
  - icon: 600 / 300;
  - tint: 50 / 900;
  - border: 200 / 700.
  - **Pending** is also Amber but a step deeper: text 800 on tint 100 (dark:
    100 on 800), border 300, always with a clock icon. That keeps it distinct
    from a warning.
- **Components:**
  - warning banner: `bg-warning-light text-warning-dark`;
  - dot: `bg-warning`;
  - pending badge: `bg-pending-light text-pending-dark`.
- **Charts:** use it for a "needs action" segment (for example the order
  stages bar), not as a general series.

### Success Green (functional)

- **Purpose:** successful operations. Paid, delivered, completed, in stock,
  connected.
- **Allowed:** success messages, delivered and paid states, healthy
  integrations, positive change.
- **Prohibited:** primary actions (use Primary Green); showing it without an
  icon or label.
- **Shades:**
  - text: 700 light / 200 dark;
  - icon and solid fill: 600 / 300;
  - tint: 50 / 900;
  - border: 200 / 700.
- **Components:**
  - success badge: `bg-success-light text-success-dark`;
  - success toast: `bg-success text-on-accent`;
  - up change pill: `bg-trend-up-bg text-trend-up`.
- **Charts:** `chart.positive` (600 / 300) for gains; `chart.tooltipUp` (200)
  in tooltips.

### Warm Neutral (neutral)

- **Purpose:** the light UI foundation. Canvas, cards, borders, dividers,
  secondary text.
- **Allowed:** backgrounds and surfaces, borders and dividers, muted text
  (800 and above), disabled states.
- **Prohibited:** text below 800; control borders below 700.
- **Shades (light theme):**
  - surfaces: canvas 200 #F5F5F3, panels 50 #FFFFFF, subtle areas 100, wells
    and tracks 300;
  - lines: dividers 400, borders 500, input and checkbox borders 700 (3:1);
  - text: muted 800.
- **Light vs dark:** not used for dark surfaces; Deep Neutral takes over.
  White (50) is the on-accent colour in light.
- **Components:** `bg-bg`, `bg-surface`, `bg-surface-sunken`, `border-ink-200`,
  `border-line-strong`, `text-ink-500`.
- **Charts:** gridlines 400, axis labels 800, previous period and "other" 700.

### Deep Neutral (neutral)

- **Purpose:** typography and dark UI. Primary text, sidebar, dark-theme
  surfaces.
- **Allowed:** body and heading text, sidebar, tooltips, dark-theme backgrounds.
- **Prohibited:** large dark fills in the light theme other than the sidebar
  and tooltips.
- **Shades:**
  - light theme text: 900 #151515 primary, 600 secondary, 500 tertiary;
  - sidebar: 900, with raised items 700.
  - dark theme surfaces (near-black): canvas 900 #121212, panels 800 #181818,
    menus, controls and search 700 #1F1F1F, hover 600 #252525;
  - dark theme text: 50 #FFFFFF primary, 100 #CBCBCB secondary, 200 #B3B3B3
    muted (silver), 300 #7C7C7C input borders and meaningful icons.
- **Components:** `text-ink-900`, `bg-shell`, `bg-surface-inverse text-on-inverse` (toasts).
- **Charts:** the tooltip background (800 in light, 600 in dark) and dark-theme
  gridlines (600).

## 4. Changes from the brief's starting palette

| Shade | From | To | Why |
| --- | --- | --- | --- |
| `warmNeutral.700` | #9E9E9C | **#8E8E8C** | Was 2.68:1 on white. Input borders, chart lines and meaningful icons need 3:1 (WCAG 1.4.11). Now 3.28:1 on white. |
| `primaryGreen.*` | #006B3F ramp | **#1ED760 ramp** | Near-black look: the ramp is rebuilt around #1ED760 (400). |
| `deepNeutral.*` | #151515 ramp | **#121212 → #FFFFFF** | Near-black look: canvas #121212, panels #181818, controls #1F1F1F, silver #B3B3B3, white text. |
| `red.300` | #F58E85 | **#F3727F** | Dark-theme error red, 6.4:1 on #181818. |
| `amber.300` | #F9C365 | **#FFA42B** | Dark-theme warning orange, 9.0:1 on #181818. |
| `skyBlue.400` | #5CA5E8 | **#539DF5** | Dark-theme information blue, 6.4:1 on #181818. |

Usage rules were used instead of further value changes:
- Gold text uses 700.
- Amber text uses 700.
- Gold and Amber fills carry dark text.
- Warm Neutral text starts at 800.

## 5. Light and dark themes

The dark theme is the default ("content-first darkness": the interface
recedes, data and product photos carry the colour). It is designed on its own,
not inverted:

| | Light | Dark (default) |
| --- | --- | --- |
| Canvas | Warm 200 #F5F5F3 | Deep 900 #121212 |
| Panels | Warm 50 #FFFFFF | Deep 800 #181818 |
| Menus, dialogs, search | Warm 50 + shadow | Deep 700 #1F1F1F + heavy shadow |
| Primary text | Deep 900 #121212 | Deep 50 #FFFFFF |
| Muted text | Warm 800 #6B6B6B | Deep 200 #B3B3B3 (silver) |
| Accent | Green 700 #117535, white text | Green 400 #1ED760, near-black text |
| Status | 600–700 on 50 tints | red #F3727F, orange #FFA42B, blue #539DF5 on 900 tints |
| Sidebar | Deep 900 | Deep 900 (near-black in both) |
| Shadows | Soft, strength 1 | Black, strength 2.4 (cards 0.3, menus and dialogs 0.5) |

**Shape and type:**
- Buttons are full pills. Solid and outlined buttons use bold labels; in
  English they are uppercase with 0.1em tracking. Arabic keeps normal case and
  spacing (letter-spacing breaks joined letters).
- Search fields are pills on the control fill (#1F1F1F in dark).
- Cards and panels use 8px corners, inputs 6px.
- Weights are 400 / 600 / 700; the active sidebar item is bold white,
  inactive items are regular silver.
- AI, analytics and premium marks are neutral. Green plus greys is the
  interface palette; only status colours and chart series add hue.

**Switching:**
- In the profile menu (top right), "Theme" offers Light, Dark or Device. The
  default is Dark.
- The choice is stored in `localStorage` as `saturn.theme` and applied as
  `data-theme` on `<html>`, so dialogs and drawers follow it.
- A small script in `index.html` sets the theme before the first paint, so
  there is no white flash.
- "Device" follows `prefers-color-scheme` and updates live.
- The switch cross-fades colours for 240ms, except under reduced motion.

**Scoping a theme:** any element can carry `data-theme="dark"` or
`data-theme="light"`, and everything inside it uses that theme. The Colour
Explorer uses this to show both themes side by side.

## 6. Interaction states

| State | Token | Class |
| --- | --- | --- |
| Hover (button) | `action.primaryHover`, `action.secondaryHover` | `hover:bg-primary-dark`, `hover:bg-ink-100` |
| Hover (row, item) | `surface.hover` | `hover:bg-surface-hover` |
| Active / pressed | `action.primaryActive`, plus a 0.98 scale | `active:bg-primary-darkest` |
| Focus | `action.focusRing`: 2px outline, 2px offset, global | automatic via `:focus-visible` |
| Selected | `surface.selected` + `border.interactive` | `bg-primary-lightest`, `border-primary` |
| Disabled | `action.primaryDisabled`, `text.disabled`; keeps a 3:1 border so the shape stays visible | `disabled:` variants in `Button`/`Input` |
| Loading | `chart.empty` / `ink-100` → `ink-200` shimmer | `Skeleton` |
| Success | `status.success.*` | `bg-success-light text-success-dark` |
| Error | `status.danger.*`, `border.error` | `bg-alert-light text-alert-dark`, `border-line-error` |
| Pending | `status.pending.*` + clock icon | `bg-pending-light text-pending-dark` |

## 7. Charts

- **Series order:**
  1. Green;
  2. Sky Blue;
  3. Gold;
  4. Violet;
  5. Teal;
  6. Rose.

  Shades were chosen by search so that any two series stay far apart (CIE76
  ΔE ≥ 12) for normal vision and for simulated protanopia, deuteranopia and
  tritanopia.
- **At most six series.** Group the rest as "Other" in `chart.neutral`.
- **Previous period:** `chart.previous`, always dashed and never filled.
- **Meaning colours:**
  - `chart.positive` (Success Green) and `chart.negative` (Rose) for
    gains and losses;
  - `chart.target` (Gold 600) for goals;
  - status colours only when the chart shows status.
- **Furniture:** `chart.grid` (dashed), `chart.axis` (labels, 4.5:1 or
  better), `chart.empty` for empty areas.
- **Tooltip:** always dark (`chart.tooltipBg` / `tooltipFg`), with
  `tooltipUp` / `tooltipDown` for the change.

## 8. Accessibility summary

From the generated audit (`COLOR_ACCESSIBILITY_AUDIT.md`), which checks every
pair the interface really draws:

- **Contrast:** 156 of 156 pairs pass WCAG 2.2 AA (78 light, 78 dark); 91 of
  them also pass AAA.
- **Thresholds:** text 4.5:1; large text 3:1; control borders, focus ring,
  icons and chart marks 3:1.
- **Chart series, smallest ΔE:**

  | Vision | Light | Dark |
  | --- | --- | --- |
  | Normal | 28.3 | 29.1 |
  | Protanopia | 12.0 | 18.8 |
  | Deuteranopia | 12.7 | 22.7 |
  | Tritanopia | 14.7 | 19.1 |

- **Enforcement:** `src/design-system/contrast.test.ts` turns each pair and
  each vision check into a test, so a token change that breaks one fails the
  build.

## 9. Adding or changing a colour token

1. **Pick the layer.** A new primitive is rare; prefer a new semantic token
   that points at an existing shade.
2. **Add the token** in `tokens/colors.semantic.ts` (or `colors.dataviz.ts`)
   with a light and a dark primitive, a "use" line and, if useful, an "avoid"
   line.
3. **If it draws text or a meaningful mark,** add the pair it appears in to
   `pairs` in the same file.
4. **Expose it in Tailwind if components need a class:** add it to the
   `colors` block in `tailwind.config.ts` with `c("<group>-<name>")`, then
   restart the dev server.
5. **Regenerate:** run `pnpm --filter @saturn/web tokens`.
6. **Test:** run `pnpm --filter @saturn/web test`. Fix any failing contrast
   pair by choosing another shade, not by lowering the bar.
