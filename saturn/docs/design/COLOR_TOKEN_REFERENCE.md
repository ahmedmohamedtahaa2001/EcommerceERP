<!-- GENERATED from src/design-system by `pnpm --filter @saturn/web tokens`. Do not edit by hand. -->

# SATURN colour token reference

Three layers: **primitives** (12 families × 10 shades, `--c-<family>-<shade>`), **semantic** tokens (`--color-*`, one value per theme), and **component** tokens (`--cmp-*`, each pointing at a semantic token). Usage rules: `COLOR_USAGE_GUIDE.md`. Contrast results: `COLOR_ACCESSIBILITY_AUDIT.md`.

## Primitives

| Family | Role | 50 | 100 | 200 | 300 | 400 | 500 | 600 | 700 | 800 | 900 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| primaryGreen | brand | #E8FBEF | #C1F4D3 | #8CECAE | #54E087 | #1ED760 | #1DB954 | #169443 | #117535 | #0C5726 | #073A19 |
| premiumGold | brand | #FBF5E6 | #F5EDDA | #E8D6A5 | #D4B86E | #C5A34D | #A6873D | #8D7132 | #7A632D | #604D25 | #46391B |
| botanicalTeal | functional | #E4F5F4 | #BCE5E1 | #8AD0CA | #55B7AE | #279A90 | #147F76 | #106B64 | #0C5853 | #084641 | #063631 |
| skyBlue | functional | #EFF7FF | #D9EBFF | #B6D9FF | #8BC2F7 | #539DF5 | #3186D3 | #246FB5 | #1B5891 | #15436F | #10304F |
| indigo | functional | #F0F0FF | #DFDFFF | #C2C2FF | #A1A0F3 | #7D7CE2 | #625FCC | #504CB0 | #403D91 | #302D70 | #22204F |
| violet | functional | #F6F0FF | #EBDDFF | #D4B9FA | #B995EF | #9A72DC | #8055C4 | #6C43A9 | #57358B | #42296A | #301D4D |
| rose | functional | #FFF0F2 | #FFDDE2 | #FFBFCB | #F99CAD | #EC7890 | #D95775 | #BD405E | #98324B | #732638 | #501A29 |
| red | functional | #FFF0EF | #FFDBD8 | #FFB8B2 | #F3727F | #E7655B | #D64545 | #B83232 | #922727 | #6D1E1E | #4B1515 |
| amber | functional | #FFF8E8 | #FFEDC2 | #FFDB91 | #FFA42B | #E9A83F | #D38D24 | #AF711B | #895716 | #654011 | #432B0B |
| successGreen | functional | #ECF8EF | #D2EED8 | #A8DDB5 | #7AC88E | #4EAD69 | #2E7D32 | #246A2A | #1C5622 | #143F19 | #0D2B11 |
| warmNeutral | neutral | #FFFFFF | #FAFAF8 | #F5F5F3 | #EEEEEC | #E0E0DE | #D0D0CC | #BDBDBB | #8E8E8C | #6B6B6B | #4A4A4A |
| deepNeutral | neutral | #FFFFFF | #CBCBCB | #B3B3B3 | #7C7C7C | #4D4D4D | #2A2A2A | #252525 | #1F1F1F | #181818 | #121212 |

Shade roles (defaults; each family's text and fill shades are listed in the usage guide):

- **50**: Very subtle background, tinted panels
- **100**: Soft background, selected surface
- **200**: Hover background, subtle borders
- **300**: Borders and dividers; text and fills in the dark theme
- **400**: Muted icons, disabled elements
- **500**: Secondary emphasis, chart series
- **600**: Standard interactive colour
- **700**: Strong emphasis, hover; text on tints
- **800**: High-emphasis text, dark surfaces
- **900**: Deepest contrast, dark-theme tints

### Adjusted from the brief

- `warmNeutral.700` #9E9E9C → **#8E8E8C**. Was 2.68:1 on white. Input borders, chart lines and meaningful icons need 3:1 (WCAG 1.4.11); now 3.28:1 on white and 3.01:1 on the canvas. Same hue, 16 steps darker.
- `red.300` #F58E85 → **#F3727F**. The dark theme's error colour ("negative red"): 6.4:1 on the #181818 panel.
- `amber.300` #F9C365 → **#FFA42B**. The dark theme's warning orange: 9.0:1 on the #181818 panel. Still lighter than Amber 400, so the ramp stays in order.
- `skyBlue.400` #5CA5E8 → **#539DF5**. The dark theme's information blue: 6.4:1 on the #181818 panel.

## Semantic and chart tokens

| Token | CSS variable | Light | Dark | Use | Avoid |
| --- | --- | --- | --- | --- | --- |
| `action.primary` | `--color-action-primary` | primaryGreen.700 #117535 | primaryGreen.400 #1ED760 | Primary button fill, active nav, selected controls, brand links | Backgrounds and decoration |
| `action.primaryHover` | `--color-action-primary-hover` | primaryGreen.800 #0C5726 | primaryGreen.300 #54E087 | Primary button hover; brand text on selected fills |  |
| `action.primaryActive` | `--color-action-primary-active` | primaryGreen.900 #073A19 | primaryGreen.200 #8CECAE | Primary button pressed |  |
| `action.primaryMuted` | `--color-action-primary-muted` | primaryGreen.600 #169443 | primaryGreen.500 #1DB954 | Progress fills, sparkline strokes, brand marks | Text |
| `action.primaryDisabled` | `--color-action-primary-disabled` | warmNeutral.400 #E0E0DE | deepNeutral.600 #252525 | Disabled primary button fill |  |
| `action.onPrimary` | `--color-action-on-primary` | warmNeutral.50 #FFFFFF | deepNeutral.900 #121212 | Text and icons on primary, destructive and status fills |  |
| `action.secondary` | `--color-action-secondary` | warmNeutral.50 #FFFFFF | deepNeutral.700 #1F1F1F | Secondary (dark pill) button fill |  |
| `action.secondaryHover` | `--color-action-secondary-hover` | warmNeutral.300 #EEEEEC | deepNeutral.600 #252525 | Secondary and ghost button hover |  |
| `action.tertiary` | `--color-action-tertiary` | primaryGreen.700 #117535 | deepNeutral.50 #FFFFFF | Ghost / text button label |  |
| `action.destructive` | `--color-action-destructive` | red.600 #B83232 | red.300 #F3727F | Delete and destructive buttons |  |
| `action.destructiveHover` | `--color-action-destructive-hover` | red.700 #922727 | red.200 #FFB8B2 | Destructive hover |  |
| `action.focusRing` | `--color-action-focus-ring` | primaryGreen.700 #117535 | primaryGreen.400 #1ED760 | Keyboard focus outline on every control |  |
| `surface.canvas` | `--color-surface-canvas` | warmNeutral.200 #F5F5F3 | deepNeutral.900 #121212 | Page background (#121212 in dark) |  |
| `surface.default` | `--color-surface-default` | warmNeutral.50 #FFFFFF | deepNeutral.800 #181818 | Cards, panels, tables (#181818 in dark) |  |
| `surface.subtle` | `--color-surface-subtle` | warmNeutral.100 #FAFAF8 | deepNeutral.900 #121212 | Quiet areas inside a panel |  |
| `surface.elevated` | `--color-surface-elevated` | warmNeutral.50 #FFFFFF | deepNeutral.700 #1F1F1F | Menus, popovers, dialogs (#1F1F1F, heavy shadow) |  |
| `surface.sunken` | `--color-surface-sunken` | warmNeutral.300 #EEEEEC | deepNeutral.700 #1F1F1F | Tracks, wells, segmented rails, search pill |  |
| `surface.overlay` | `--color-surface-overlay` | deepNeutral.900 #121212 | deepNeutral.900 #121212 | Modal backdrop (used at 40–60% opacity) |  |
| `surface.inverse` | `--color-surface-inverse` | deepNeutral.800 #181818 | deepNeutral.50 #FFFFFF | Tooltips and toasts that stand out from the page |  |
| `surface.selected` | `--color-surface-selected` | warmNeutral.300 #EEEEEC | deepNeutral.500 #2A2A2A | Selected rows and chips (neutral: green is never a background) |  |
| `surface.hover` | `--color-surface-hover` | warmNeutral.200 #F5F5F3 | deepNeutral.600 #252525 | Row and card hover (a slight lightening in dark) |  |
| `text.primary` | `--color-text-primary` | deepNeutral.900 #121212 | deepNeutral.50 #FFFFFF | Headings, body text, figures |  |
| `text.secondary` | `--color-text-secondary` | deepNeutral.700 #1F1F1F | deepNeutral.100 #CBCBCB | Labels, table cells |  |
| `text.tertiary` | `--color-text-tertiary` | deepNeutral.500 #2A2A2A | deepNeutral.100 #CBCBCB | Supporting text |  |
| `text.muted` | `--color-text-muted` | warmNeutral.800 #6B6B6B | deepNeutral.200 #B3B3B3 | Hints, meta, inactive nav (silver #B3B3B3 in dark) |  |
| `text.disabled` | `--color-text-disabled` | warmNeutral.700 #8E8E8C | deepNeutral.300 #7C7C7C | Disabled labels (exempt from contrast, still readable) |  |
| `text.inverse` | `--color-text-inverse` | warmNeutral.50 #FFFFFF | deepNeutral.900 #121212 | Text on surface.inverse |  |
| `text.link` | `--color-text-link` | skyBlue.700 #1B5891 | skyBlue.400 #539DF5 | Links inside sentences | Navigation and buttons |
| `text.linkHover` | `--color-text-link-hover` | skyBlue.800 #15436F | skyBlue.300 #8BC2F7 | Link hover |  |
| `border.subtle` | `--color-border-subtle` | warmNeutral.400 #E0E0DE | deepNeutral.600 #252525 | Dividers between rows and sections |  |
| `border.default` | `--color-border-default` | warmNeutral.500 #D0D0CC | deepNeutral.500 #2A2A2A | Card outlines where one is needed |  |
| `border.strong` | `--color-border-strong` | warmNeutral.700 #8E8E8C | deepNeutral.300 #7C7C7C | Input, select, checkbox and outlined-pill borders (3:1) |  |
| `border.interactive` | `--color-border-interactive` | primaryGreen.700 #117535 | primaryGreen.400 #1ED760 | Selected option outline |  |
| `border.focus` | `--color-border-focus` | primaryGreen.700 #117535 | primaryGreen.400 #1ED760 | Focused input border |  |
| `border.error` | `--color-border-error` | red.600 #B83232 | red.300 #F3727F | Invalid field border |  |
| `status.success.fg` | `--color-status-success-fg` | successGreen.700 #1C5622 | successGreen.200 #A8DDB5 | Success text and badge label |  |
| `status.success.bg` | `--color-status-success-bg` | successGreen.50 #ECF8EF | successGreen.900 #0D2B11 | Success banner and badge fill |  |
| `status.success.border` | `--color-status-success-border` | successGreen.200 #A8DDB5 | successGreen.700 #1C5622 | Success banner outline |  |
| `status.success.icon` | `--color-status-success-icon` | successGreen.600 #246A2A | successGreen.300 #7AC88E | Success icon, dot, solid fill |  |
| `status.warning.fg` | `--color-status-warning-fg` | amber.700 #895716 | amber.300 #FFA42B | Warning text (orange #FFA42B in dark) |  |
| `status.warning.bg` | `--color-status-warning-bg` | amber.50 #FFF8E8 | amber.900 #432B0B | Warning banner fill |  |
| `status.warning.border` | `--color-status-warning-border` | amber.200 #FFDB91 | amber.700 #895716 | Warning outline |  |
| `status.warning.icon` | `--color-status-warning-icon` | amber.600 #AF711B | amber.300 #FFA42B | Warning icon, dot |  |
| `status.danger.fg` | `--color-status-danger-fg` | red.700 #922727 | red.300 #F3727F | Error text (negative red #F3727F in dark) |  |
| `status.danger.bg` | `--color-status-danger-bg` | red.50 #FFF0EF | red.900 #4B1515 | Error banner fill |  |
| `status.danger.border` | `--color-status-danger-border` | red.200 #FFB8B2 | red.700 #922727 | Error outline |  |
| `status.danger.icon` | `--color-status-danger-icon` | red.600 #B83232 | red.300 #F3727F | Error icon, dot, solid fill |  |
| `status.info.fg` | `--color-status-info-fg` | skyBlue.700 #1B5891 | skyBlue.400 #539DF5 | Information text (blue #539DF5 in dark) |  |
| `status.info.bg` | `--color-status-info-bg` | skyBlue.50 #EFF7FF | skyBlue.900 #10304F | Information banner fill |  |
| `status.info.border` | `--color-status-info-border` | skyBlue.200 #B6D9FF | skyBlue.700 #1B5891 | Information outline |  |
| `status.info.icon` | `--color-status-info-icon` | skyBlue.600 #246FB5 | skyBlue.400 #539DF5 | Information icon, dot |  |
| `status.pending.fg` | `--color-status-pending-fg` | amber.800 #654011 | amber.200 #FFDB91 | Pending text (always with a clock icon) |  |
| `status.pending.bg` | `--color-status-pending-bg` | amber.100 #FFEDC2 | amber.800 #654011 | Pending badge fill |  |
| `status.pending.border` | `--color-status-pending-border` | amber.300 #FFA42B | amber.600 #AF711B | Pending outline |  |
| `status.pending.icon` | `--color-status-pending-icon` | amber.700 #895716 | amber.200 #FFDB91 | Pending icon |  |
| `feature.ai` | `--color-feature-ai` | deepNeutral.500 #2A2A2A | deepNeutral.100 #CBCBCB | AI-generated content label |  |
| `feature.aiSubtle` | `--color-feature-ai-subtle` | warmNeutral.300 #EEEEEC | deepNeutral.700 #1F1F1F | AI badge and panel fill |  |
| `feature.aiBorder` | `--color-feature-ai-border` | warmNeutral.500 #D0D0CC | deepNeutral.500 #2A2A2A | AI panel outline |  |
| `feature.automation` | `--color-feature-automation` | warmNeutral.800 #6B6B6B | deepNeutral.200 #B3B3B3 | Automation marks (icons, lines) |  |
| `feature.analytics` | `--color-feature-analytics` | deepNeutral.500 #2A2A2A | deepNeutral.100 #CBCBCB | Analytics labels |  |
| `feature.analyticsSubtle` | `--color-feature-analytics-subtle` | warmNeutral.300 #EEEEEC | deepNeutral.700 #1F1F1F | Analytics badge fill |  |
| `feature.premium` | `--color-feature-premium` | deepNeutral.600 #252525 | deepNeutral.100 #CBCBCB | Premium label text | Warnings |
| `feature.premiumSubtle` | `--color-feature-premium-subtle` | warmNeutral.300 #EEEEEC | deepNeutral.700 #1F1F1F | Premium badge fill; light-pill button in dark |  |
| `feature.premiumAccent` | `--color-feature-premium-accent` | warmNeutral.700 #8E8E8C | deepNeutral.300 #7C7C7C | Neutral decorative marks | Text |
| `feature.premiumAccentLight` | `--color-feature-premium-accent-light` | warmNeutral.500 #D0D0CC | deepNeutral.200 #B3B3B3 | Neutral highlights |  |
| `feature.premiumStrong` | `--color-feature-premium-strong` | deepNeutral.800 #181818 | warmNeutral.300 #EEEEEC | Inverted pill fill (dark pill in light, light pill #EEEEEC in dark) |  |
| `accent.green` | `--color-accent-green` | primaryGreen.700 #117535 | primaryGreen.400 #1ED760 | Green accent: text, icon, bar |  |
| `accent.greenSubtle` | `--color-accent-green-subtle` | primaryGreen.50 #E8FBEF | primaryGreen.900 #073A19 | Green tint |  |
| `accent.blue` | `--color-accent-blue` | skyBlue.700 #1B5891 | skyBlue.400 #539DF5 | Blue accent: text, icon, bar |  |
| `accent.blueSubtle` | `--color-accent-blue-subtle` | skyBlue.50 #EFF7FF | skyBlue.900 #10304F | Blue tint |  |
| `accent.violet` | `--color-accent-violet` | violet.700 #57358B | violet.300 #B995EF | Violet accent: text, icon, bar |  |
| `accent.violetSubtle` | `--color-accent-violet-subtle` | violet.50 #F6F0FF | violet.900 #301D4D | Violet tint |  |
| `accent.amber` | `--color-accent-amber` | amber.700 #895716 | amber.300 #FFA42B | Amber accent: text, icon, bar | Error states |
| `accent.amberSubtle` | `--color-accent-amber-subtle` | amber.50 #FFF8E8 | amber.900 #432B0B | Amber tint |  |
| `accent.teal` | `--color-accent-teal` | botanicalTeal.700 #0C5853 | botanicalTeal.300 #55B7AE | Teal accent: text, icon, bar |  |
| `accent.tealSubtle` | `--color-accent-teal-subtle` | botanicalTeal.50 #E4F5F4 | botanicalTeal.900 #063631 | Teal tint |  |
| `accent.rose` | `--color-accent-rose` | rose.700 #98324B | rose.300 #F99CAD | Rose accent: text, icon, bar | Next to error red |
| `accent.roseSubtle` | `--color-accent-rose-subtle` | rose.50 #FFF0F2 | rose.900 #501A29 | Rose tint |  |
| `trend.positive` | `--color-trend-positive` | successGreen.700 #1C5622 | successGreen.200 #A8DDB5 | Up change text |  |
| `trend.positiveBg` | `--color-trend-positive-bg` | successGreen.50 #ECF8EF | successGreen.900 #0D2B11 | Up change fill |  |
| `trend.negative` | `--color-trend-negative` | red.700 #922727 | red.300 #F3727F | Down change text |  |
| `trend.negativeBg` | `--color-trend-negative-bg` | red.50 #FFF0EF | red.900 #4B1515 | Down change fill |  |
| `shell.bg` | `--color-shell-bg` | deepNeutral.900 #121212 | deepNeutral.900 #121212 | Sidebar background |  |
| `shell.raised` | `--color-shell-raised` | deepNeutral.700 #1F1F1F | deepNeutral.700 #1F1F1F | Sidebar hover and active item |  |
| `shell.border` | `--color-shell-border` | deepNeutral.800 #181818 | deepNeutral.700 #1F1F1F | Sidebar edge and dividers |  |
| `shell.fg` | `--color-shell-fg` | deepNeutral.50 #FFFFFF | deepNeutral.50 #FFFFFF | Active and hovered sidebar text (white, bold) |  |
| `shell.muted` | `--color-shell-muted` | deepNeutral.200 #B3B3B3 | deepNeutral.200 #B3B3B3 | Inactive sidebar text and icons (silver) |  |
| `shell.label` | `--color-shell-label` | deepNeutral.200 #B3B3B3 | deepNeutral.200 #B3B3B3 | Sidebar section labels |  |
| `shell.indicator` | `--color-shell-indicator` | primaryGreen.400 #1ED760 | primaryGreen.400 #1ED760 | Active page rail and focus in the sidebar |  |
| `ink.100` | `--color-ink-100` | warmNeutral.300 #EEEEEC | deepNeutral.700 #1F1F1F | Sunken fill, chip and track background |  |
| `ink.200` | `--color-ink-200` | warmNeutral.400 #E0E0DE | deepNeutral.600 #252525 | Dividers |  |
| `ink.300` | `--color-ink-300` | warmNeutral.500 #D0D0CC | deepNeutral.500 #2A2A2A | Borders |  |
| `ink.400` | `--color-ink-400` | warmNeutral.700 #8E8E8C | deepNeutral.300 #7C7C7C | Meaningful icons, strong borders |  |
| `ink.500` | `--color-ink-500` | warmNeutral.800 #6B6B6B | deepNeutral.200 #B3B3B3 | Muted text |  |
| `ink.600` | `--color-ink-600` | deepNeutral.500 #2A2A2A | deepNeutral.100 #CBCBCB | Secondary text |  |
| `ink.700` | `--color-ink-700` | deepNeutral.600 #252525 | deepNeutral.100 #CBCBCB | Labels |  |
| `ink.800` | `--color-ink-800` | deepNeutral.700 #1F1F1F | deepNeutral.50 #FFFFFF | Strong text |  |
| `ink.900` | `--color-ink-900` | deepNeutral.900 #121212 | deepNeutral.50 #FFFFFF | Primary text |  |
| `chart.series1` | `--color-chart-series1` | primaryGreen.700 #117535 | primaryGreen.400 #1ED760 | Main series, this period |  |
| `chart.series2` | `--color-chart-series2` | skyBlue.500 #3186D3 | skyBlue.100 #D9EBFF | Second series |  |
| `chart.series3` | `--color-chart-series3` | premiumGold.500 #A6873D | premiumGold.200 #E8D6A5 | Third series |  |
| `chart.series4` | `--color-chart-series4` | violet.600 #6C43A9 | violet.300 #B995EF | Fourth series |  |
| `chart.series5` | `--color-chart-series5` | botanicalTeal.700 #0C5853 | botanicalTeal.500 #147F76 | Fifth series |  |
| `chart.series6` | `--color-chart-series6` | rose.500 #D95775 | rose.300 #F99CAD | Sixth series | In a chart that also shows errors in Red |
| `chart.previous` | `--color-chart-previous` | warmNeutral.700 #8E8E8C | deepNeutral.300 #7C7C7C | Previous period (always dashed) |  |
| `chart.positive` | `--color-chart-positive` | successGreen.600 #246A2A | successGreen.300 #7AC88E | Gains, delivered, paid |  |
| `chart.negative` | `--color-chart-negative` | red.600 #B83232 | red.300 #F3727F | Losses and falling trends |  |
| `chart.neutral` | `--color-chart-neutral` | warmNeutral.700 #8E8E8C | deepNeutral.300 #7C7C7C | Neither good nor bad, 'other' |  |
| `chart.target` | `--color-chart-target` | warmNeutral.800 #6B6B6B | deepNeutral.100 #CBCBCB | Goal and target lines (dashed) |  |
| `chart.grid` | `--color-chart-grid` | warmNeutral.400 #E0E0DE | deepNeutral.500 #2A2A2A | Gridlines (dashed) |  |
| `chart.axis` | `--color-chart-axis` | warmNeutral.800 #6B6B6B | deepNeutral.200 #B3B3B3 | Axis labels and ticks |  |
| `chart.tooltipBg` | `--color-chart-tooltip-bg` | deepNeutral.800 #181818 | deepNeutral.600 #252525 | Tooltip background |  |
| `chart.tooltipFg` | `--color-chart-tooltip-fg` | warmNeutral.50 #FFFFFF | deepNeutral.50 #FFFFFF | Tooltip text |  |
| `chart.tooltipUp` | `--color-chart-tooltip-up` | successGreen.200 #A8DDB5 | successGreen.200 #A8DDB5 | Up change inside the (always dark) tooltip |  |
| `chart.tooltipDown` | `--color-chart-tooltip-down` | rose.200 #FFBFCB | rose.200 #FFBFCB | Down change inside the (always dark) tooltip |  |
| `chart.empty` | `--color-chart-empty` | warmNeutral.300 #EEEEEC | deepNeutral.700 #1F1F1F | Empty chart area and skeleton |  |

## Component tokens

| Component | Part | Variable | Semantic token |
| --- | --- | --- | --- |
| button | primaryBg | `--cmp-button-primary-bg` | `action.primary` |
| button | primaryHoverBg | `--cmp-button-primary-hover-bg` | `action.primaryHover` |
| button | primaryActiveBg | `--cmp-button-primary-active-bg` | `action.primaryActive` |
| button | primaryFg | `--cmp-button-primary-fg` | `action.onPrimary` |
| button | secondaryBg | `--cmp-button-secondary-bg` | `action.secondary` |
| button | secondaryHoverBg | `--cmp-button-secondary-hover-bg` | `action.secondaryHover` |
| button | secondaryFg | `--cmp-button-secondary-fg` | `text.primary` |
| button | outlinedBorder | `--cmp-button-outlined-border` | `border.strong` |
| button | ghostFg | `--cmp-button-ghost-fg` | `action.tertiary` |
| button | ghostHoverBg | `--cmp-button-ghost-hover-bg` | `action.secondaryHover` |
| button | destructiveBg | `--cmp-button-destructive-bg` | `action.destructive` |
| button | destructiveHoverBg | `--cmp-button-destructive-hover-bg` | `action.destructiveHover` |
| button | destructiveFg | `--cmp-button-destructive-fg` | `action.onPrimary` |
| button | disabledBg | `--cmp-button-disabled-bg` | `action.primaryDisabled` |
| button | disabledFg | `--cmp-button-disabled-fg` | `text.disabled` |
| button | focusRing | `--cmp-button-focus-ring` | `action.focusRing` |
| input | bg | `--cmp-input-bg` | `surface.default` |
| input | border | `--cmp-input-border` | `border.strong` |
| input | hoverBorder | `--cmp-input-hover-border` | `text.muted` |
| input | focusBorder | `--cmp-input-focus-border` | `border.focus` |
| input | focusRing | `--cmp-input-focus-ring` | `action.focusRing` |
| input | errorBorder | `--cmp-input-error-border` | `border.error` |
| input | errorBg | `--cmp-input-error-bg` | `status.danger.bg` |
| input | disabledBg | `--cmp-input-disabled-bg` | `surface.sunken` |
| input | placeholder | `--cmp-input-placeholder` | `text.muted` |
| input | text | `--cmp-input-text` | `text.primary` |
| card | bg | `--cmp-card-bg` | `surface.default` |
| card | elevatedBg | `--cmp-card-elevated-bg` | `surface.elevated` |
| card | selectedBg | `--cmp-card-selected-bg` | `surface.selected` |
| card | hoverBg | `--cmp-card-hover-bg` | `surface.hover` |
| card | border | `--cmp-card-border` | `border.subtle` |
| card | headerBg | `--cmp-card-header-bg` | `surface.default` |
| card | footerBg | `--cmp-card-footer-bg` | `surface.subtle` |
| table | headerBg | `--cmp-table-header-bg` | `surface.subtle` |
| table | headerFg | `--cmp-table-header-fg` | `text.muted` |
| table | rowBg | `--cmp-table-row-bg` | `surface.default` |
| table | rowAltBg | `--cmp-table-row-alt-bg` | `surface.subtle` |
| table | rowHoverBg | `--cmp-table-row-hover-bg` | `surface.hover` |
| table | rowSelectedBg | `--cmp-table-row-selected-bg` | `surface.selected` |
| table | border | `--cmp-table-border` | `border.subtle` |
| table | mutedCell | `--cmp-table-muted-cell` | `text.muted` |
| table | numericEmphasis | `--cmp-table-numeric-emphasis` | `text.primary` |
| badge | successFg | `--cmp-badge-success-fg` | `status.success.fg` |
| badge | successBg | `--cmp-badge-success-bg` | `status.success.bg` |
| badge | warningFg | `--cmp-badge-warning-fg` | `status.warning.fg` |
| badge | warningBg | `--cmp-badge-warning-bg` | `status.warning.bg` |
| badge | errorFg | `--cmp-badge-error-fg` | `status.danger.fg` |
| badge | errorBg | `--cmp-badge-error-bg` | `status.danger.bg` |
| badge | infoFg | `--cmp-badge-info-fg` | `status.info.fg` |
| badge | infoBg | `--cmp-badge-info-bg` | `status.info.bg` |
| badge | pendingFg | `--cmp-badge-pending-fg` | `status.pending.fg` |
| badge | pendingBg | `--cmp-badge-pending-bg` | `status.pending.bg` |
| badge | neutralFg | `--cmp-badge-neutral-fg` | `text.secondary` |
| badge | neutralBg | `--cmp-badge-neutral-bg` | `surface.sunken` |
| badge | premiumFg | `--cmp-badge-premium-fg` | `feature.premium` |
| badge | premiumBg | `--cmp-badge-premium-bg` | `feature.premiumSubtle` |
| badge | aiFg | `--cmp-badge-ai-fg` | `feature.ai` |
| badge | aiBg | `--cmp-badge-ai-bg` | `feature.aiSubtle` |
| nav | sidebarBg | `--cmp-nav-sidebar-bg` | `shell.bg` |
| nav | sidebarFg | `--cmp-nav-sidebar-fg` | `shell.fg` |
| nav | sidebarMuted | `--cmp-nav-sidebar-muted` | `shell.muted` |
| nav | sidebarLabel | `--cmp-nav-sidebar-label` | `shell.label` |
| nav | activeBg | `--cmp-nav-active-bg` | `shell.raised` |
| nav | activeIndicator | `--cmp-nav-active-indicator` | `shell.indicator` |
| nav | hoverBg | `--cmp-nav-hover-bg` | `shell.raised` |
| nav | headerBg | `--cmp-nav-header-bg` | `surface.canvas` |
| nav | breadcrumb | `--cmp-nav-breadcrumb` | `text.muted` |
| nav | breadcrumbCurrent | `--cmp-nav-breadcrumb-current` | `text.primary` |
| chart | series1 | `--cmp-chart-series1` | `chart.series1` |
| chart | series2 | `--cmp-chart-series2` | `chart.series2` |
| chart | series3 | `--cmp-chart-series3` | `chart.series3` |
| chart | series4 | `--cmp-chart-series4` | `chart.series4` |
| chart | series5 | `--cmp-chart-series5` | `chart.series5` |
| chart | series6 | `--cmp-chart-series6` | `chart.series6` |
| chart | previous | `--cmp-chart-previous` | `chart.previous` |
| chart | axis | `--cmp-chart-axis` | `chart.axis` |
| chart | grid | `--cmp-chart-grid` | `chart.grid` |
| chart | tooltipBg | `--cmp-chart-tooltip-bg` | `chart.tooltipBg` |
| chart | tooltipFg | `--cmp-chart-tooltip-fg` | `chart.tooltipFg` |
| chart | selectedPoint | `--cmp-chart-selected-point` | `action.primary` |
| chart | positive | `--cmp-chart-positive` | `chart.positive` |
| chart | negative | `--cmp-chart-negative` | `chart.negative` |
| chart | empty | `--cmp-chart-empty` | `chart.empty` |
