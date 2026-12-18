<!-- GENERATED from src/design-system by `pnpm --filter @saturn/web tokens`. Do not edit by hand. -->

# SATURN colour token reference

Three layers: **primitives** (12 families × 10 shades, `--c-<family>-<shade>`), **semantic** tokens (`--color-*`, one value per theme), and **component** tokens (`--cmp-*`, each pointing at a semantic token). Usage rules: `COLOR_USAGE_GUIDE.md`. Contrast results: `COLOR_ACCESSIBILITY_AUDIT.md`.

## Primitives

| Family | Role | 50 | 100 | 200 | 300 | 400 | 500 | 600 | 700 | 800 | 900 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| primaryGreen | brand | #E6F5EF | #BDE8D4 | #83D2AE | #4DBB88 | #1A8A5C | #006B3F | #005532 | #004D2D | #003520 | #002518 |
| premiumGold | brand | #FBF5E6 | #F5EDDA | #E8D6A5 | #D4B86E | #C5A34D | #A6873D | #8D7132 | #7A632D | #604D25 | #46391B |
| botanicalTeal | functional | #E4F5F4 | #BCE5E1 | #8AD0CA | #55B7AE | #279A90 | #147F76 | #106B64 | #0C5853 | #084641 | #063631 |
| skyBlue | functional | #EFF7FF | #D9EBFF | #B6D9FF | #8BC2F7 | #5CA5E8 | #3186D3 | #246FB5 | #1B5891 | #15436F | #10304F |
| indigo | functional | #F0F0FF | #DFDFFF | #C2C2FF | #A1A0F3 | #7D7CE2 | #625FCC | #504CB0 | #403D91 | #302D70 | #22204F |
| violet | functional | #F6F0FF | #EBDDFF | #D4B9FA | #B995EF | #9A72DC | #8055C4 | #6C43A9 | #57358B | #42296A | #301D4D |
| rose | functional | #FFF0F2 | #FFDDE2 | #FFBFCB | #F99CAD | #EC7890 | #D95775 | #BD405E | #98324B | #732638 | #501A29 |
| red | functional | #FFF0EF | #FFDBD8 | #FFB8B2 | #F58E85 | #E7655B | #D64545 | #B83232 | #922727 | #6D1E1E | #4B1515 |
| amber | functional | #FFF8E8 | #FFEDC2 | #FFDB91 | #F9C365 | #E9A83F | #D38D24 | #AF711B | #895716 | #654011 | #432B0B |
| successGreen | functional | #ECF8EF | #D2EED8 | #A8DDB5 | #7AC88E | #4EAD69 | #2E7D32 | #246A2A | #1C5622 | #143F19 | #0D2B11 |
| warmNeutral | neutral | #FFFFFF | #FAFAF8 | #F5F5F3 | #EEEEEC | #E0E0DE | #D0D0CC | #BDBDBB | #8E8E8C | #6B6B6B | #4A4A4A |
| deepNeutral | neutral | #E8E8E5 | #D0D0CC | #AFAFAA | #94948F | #666660 | #4A4A4A | #383835 | #2D2D2D | #20201F | #151515 |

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
- `deepNeutral.300` #858580 → **#94948F**. In the dark theme this shade draws strong borders, meaningful icons, placeholders, sidebar labels and the previous-period line. It was 3.6:1 on the dark panel (#2D2D2D), too low for placeholder text; now 4.52:1 there and 5.35:1 on the dark canvas. Same hue, 15 steps lighter.

## Semantic and chart tokens

| Token | CSS variable | Light | Dark | Use | Avoid |
| --- | --- | --- | --- | --- | --- |
| `action.primary` | `--color-action-primary` | primaryGreen.500 #006B3F | primaryGreen.300 #4DBB88 | Primary button fill, active nav, selected controls | Success states |
| `action.primaryHover` | `--color-action-primary-hover` | primaryGreen.600 #005532 | primaryGreen.200 #83D2AE | Primary button hover; brand text on tints |  |
| `action.primaryActive` | `--color-action-primary-active` | primaryGreen.700 #004D2D | primaryGreen.100 #BDE8D4 | Primary button pressed; strongest brand text |  |
| `action.primaryMuted` | `--color-action-primary-muted` | primaryGreen.400 #1A8A5C | primaryGreen.400 #1A8A5C | Brand marks, progress fills, sparkline strokes | Text |
| `action.primaryDisabled` | `--color-action-primary-disabled` | warmNeutral.400 #E0E0DE | deepNeutral.600 #383835 | Disabled primary button fill |  |
| `action.onPrimary` | `--color-action-on-primary` | warmNeutral.50 #FFFFFF | deepNeutral.900 #151515 | Text and icons on primary, destructive and status fills |  |
| `action.secondary` | `--color-action-secondary` | warmNeutral.50 #FFFFFF | deepNeutral.600 #383835 | Secondary (outlined) button fill |  |
| `action.secondaryHover` | `--color-action-secondary-hover` | warmNeutral.200 #F5F5F3 | deepNeutral.500 #4A4A4A | Secondary and ghost button hover |  |
| `action.tertiary` | `--color-action-tertiary` | primaryGreen.600 #005532 | primaryGreen.200 #83D2AE | Ghost / text button label |  |
| `action.destructive` | `--color-action-destructive` | red.600 #B83232 | red.300 #F58E85 | Delete and destructive buttons | Negative trends |
| `action.destructiveHover` | `--color-action-destructive-hover` | red.700 #922727 | red.200 #FFB8B2 | Destructive hover |  |
| `action.focusRing` | `--color-action-focus-ring` | primaryGreen.500 #006B3F | primaryGreen.300 #4DBB88 | Keyboard focus outline on every control |  |
| `surface.canvas` | `--color-surface-canvas` | warmNeutral.200 #F5F5F3 | deepNeutral.800 #20201F | Page background behind panels |  |
| `surface.default` | `--color-surface-default` | warmNeutral.50 #FFFFFF | deepNeutral.700 #2D2D2D | Cards, panels, tables, inputs |  |
| `surface.subtle` | `--color-surface-subtle` | warmNeutral.100 #FAFAF8 | deepNeutral.800 #20201F | Quiet areas inside a panel (footers, headers) |  |
| `surface.elevated` | `--color-surface-elevated` | warmNeutral.50 #FFFFFF | deepNeutral.600 #383835 | Menus, popovers, dialogs, drawers |  |
| `surface.sunken` | `--color-surface-sunken` | warmNeutral.300 #EEEEEC | deepNeutral.800 #20201F | Tracks, wells, segmented-control rails |  |
| `surface.overlay` | `--color-surface-overlay` | deepNeutral.900 #151515 | deepNeutral.900 #151515 | Modal backdrop (used at 40–60% opacity) |  |
| `surface.inverse` | `--color-surface-inverse` | deepNeutral.800 #20201F | deepNeutral.50 #E8E8E5 | Tooltips and toasts that stand out from the page |  |
| `surface.selected` | `--color-surface-selected` | primaryGreen.50 #E6F5EF | primaryGreen.900 #002518 | Selected rows, active chips, current nav tint |  |
| `surface.hover` | `--color-surface-hover` | warmNeutral.200 #F5F5F3 | deepNeutral.600 #383835 | Row and item hover |  |
| `text.primary` | `--color-text-primary` | deepNeutral.900 #151515 | deepNeutral.50 #E8E8E5 | Headings, body text, figures |  |
| `text.secondary` | `--color-text-secondary` | deepNeutral.600 #383835 | deepNeutral.100 #D0D0CC | Labels, table cells |  |
| `text.tertiary` | `--color-text-tertiary` | deepNeutral.500 #4A4A4A | deepNeutral.100 #D0D0CC | Supporting text |  |
| `text.muted` | `--color-text-muted` | warmNeutral.800 #6B6B6B | deepNeutral.200 #AFAFAA | Hints, meta, timestamps, placeholders |  |
| `text.disabled` | `--color-text-disabled` | warmNeutral.700 #8E8E8C | deepNeutral.400 #666660 | Disabled labels (exempt from contrast, still readable) |  |
| `text.inverse` | `--color-text-inverse` | warmNeutral.50 #FFFFFF | deepNeutral.900 #151515 | Text on surface.inverse |  |
| `text.link` | `--color-text-link` | skyBlue.700 #1B5891 | skyBlue.300 #8BC2F7 | Links inside sentences | Navigation and buttons (use brand) |
| `text.linkHover` | `--color-text-link-hover` | skyBlue.800 #15436F | skyBlue.200 #B6D9FF | Link hover |  |
| `border.subtle` | `--color-border-subtle` | warmNeutral.400 #E0E0DE | deepNeutral.600 #383835 | Dividers between rows and sections |  |
| `border.default` | `--color-border-default` | warmNeutral.500 #D0D0CC | deepNeutral.500 #4A4A4A | Card and panel outlines |  |
| `border.strong` | `--color-border-strong` | warmNeutral.700 #8E8E8C | deepNeutral.300 #94948F | Input, select and checkbox borders (3:1) |  |
| `border.interactive` | `--color-border-interactive` | primaryGreen.500 #006B3F | primaryGreen.300 #4DBB88 | Selected card or option outline |  |
| `border.focus` | `--color-border-focus` | primaryGreen.500 #006B3F | primaryGreen.300 #4DBB88 | Focused input border |  |
| `border.error` | `--color-border-error` | red.600 #B83232 | red.300 #F58E85 | Invalid field border |  |
| `status.success.fg` | `--color-status-success-fg` | successGreen.700 #1C5622 | successGreen.200 #A8DDB5 | Success text and badge label |  |
| `status.success.bg` | `--color-status-success-bg` | successGreen.50 #ECF8EF | successGreen.900 #0D2B11 | Success banner and badge fill |  |
| `status.success.border` | `--color-status-success-border` | successGreen.200 #A8DDB5 | successGreen.700 #1C5622 | Success banner outline |  |
| `status.success.icon` | `--color-status-success-icon` | successGreen.600 #246A2A | successGreen.300 #7AC88E | Success icon, dot, solid fill |  |
| `status.warning.fg` | `--color-status-warning-fg` | amber.700 #895716 | amber.200 #FFDB91 | Warning text | Premium |
| `status.warning.bg` | `--color-status-warning-bg` | amber.50 #FFF8E8 | amber.900 #432B0B | Warning banner fill |  |
| `status.warning.border` | `--color-status-warning-border` | amber.200 #FFDB91 | amber.700 #895716 | Warning outline |  |
| `status.warning.icon` | `--color-status-warning-icon` | amber.600 #AF711B | amber.300 #F9C365 | Warning icon, dot |  |
| `status.danger.fg` | `--color-status-danger-fg` | red.700 #922727 | red.200 #FFB8B2 | Error text |  |
| `status.danger.bg` | `--color-status-danger-bg` | red.50 #FFF0EF | red.900 #4B1515 | Error banner fill |  |
| `status.danger.border` | `--color-status-danger-border` | red.200 #FFB8B2 | red.700 #922727 | Error outline |  |
| `status.danger.icon` | `--color-status-danger-icon` | red.600 #B83232 | red.300 #F58E85 | Error icon, dot, solid fill |  |
| `status.info.fg` | `--color-status-info-fg` | skyBlue.700 #1B5891 | skyBlue.200 #B6D9FF | Information text |  |
| `status.info.bg` | `--color-status-info-bg` | skyBlue.50 #EFF7FF | skyBlue.900 #10304F | Information banner fill |  |
| `status.info.border` | `--color-status-info-border` | skyBlue.200 #B6D9FF | skyBlue.700 #1B5891 | Information outline |  |
| `status.info.icon` | `--color-status-info-icon` | skyBlue.600 #246FB5 | skyBlue.300 #8BC2F7 | Information icon, dot |  |
| `status.pending.fg` | `--color-status-pending-fg` | amber.800 #654011 | amber.100 #FFEDC2 | Pending text (always with a clock icon) |  |
| `status.pending.bg` | `--color-status-pending-bg` | amber.100 #FFEDC2 | amber.800 #654011 | Pending badge fill |  |
| `status.pending.border` | `--color-status-pending-border` | amber.300 #F9C365 | amber.600 #AF711B | Pending outline |  |
| `status.pending.icon` | `--color-status-pending-icon` | amber.700 #895716 | amber.200 #FFDB91 | Pending icon |  |
| `feature.ai` | `--color-feature-ai` | violet.600 #6C43A9 | violet.300 #B995EF | AI-generated content and assistants | Human-entered data |
| `feature.aiSubtle` | `--color-feature-ai-subtle` | violet.50 #F6F0FF | violet.900 #301D4D | AI badge and panel fill |  |
| `feature.aiBorder` | `--color-feature-ai-border` | violet.200 #D4B9FA | violet.700 #57358B | AI panel outline |  |
| `feature.automation` | `--color-feature-automation` | violet.500 #8055C4 | violet.400 #9A72DC | Automation workflow marks (icons, lines) |  |
| `feature.analytics` | `--color-feature-analytics` | indigo.600 #504CB0 | indigo.300 #A1A0F3 | Analytics feature marks and headers |  |
| `feature.analyticsSubtle` | `--color-feature-analytics-subtle` | indigo.50 #F0F0FF | indigo.900 #22204F | Analytics badge fill |  |
| `feature.premium` | `--color-feature-premium` | premiumGold.700 #7A632D | premiumGold.300 #D4B86E | Premium label text | Warnings |
| `feature.premiumSubtle` | `--color-feature-premium-subtle` | premiumGold.50 #FBF5E6 | premiumGold.900 #46391B | Premium badge fill |  |
| `feature.premiumAccent` | `--color-feature-premium-accent` | premiumGold.400 #C5A34D | premiumGold.400 #C5A34D | Logo ring, premium decorative marks | Text |
| `feature.premiumAccentLight` | `--color-feature-premium-accent-light` | premiumGold.300 #D4B86E | premiumGold.300 #D4B86E | Premium highlights on dark surfaces |  |
| `feature.premiumStrong` | `--color-feature-premium-strong` | premiumGold.800 #604D25 | premiumGold.200 #E8D6A5 | Premium text on gold tints |  |
| `trend.positive` | `--color-trend-positive` | successGreen.700 #1C5622 | successGreen.200 #A8DDB5 | Up change text |  |
| `trend.positiveBg` | `--color-trend-positive-bg` | successGreen.50 #ECF8EF | successGreen.900 #0D2B11 | Up change fill |  |
| `trend.negative` | `--color-trend-negative` | rose.700 #98324B | rose.200 #FFBFCB | Down change text (a trend, not an error) |  |
| `trend.negativeBg` | `--color-trend-negative-bg` | rose.50 #FFF0F2 | rose.900 #501A29 | Down change fill |  |
| `shell.bg` | `--color-shell-bg` | deepNeutral.900 #151515 | deepNeutral.900 #151515 | Sidebar background |  |
| `shell.raised` | `--color-shell-raised` | deepNeutral.700 #2D2D2D | deepNeutral.700 #2D2D2D | Sidebar hover and active item |  |
| `shell.border` | `--color-shell-border` | deepNeutral.800 #20201F | deepNeutral.700 #2D2D2D | Sidebar edge and dividers |  |
| `shell.fg` | `--color-shell-fg` | deepNeutral.50 #E8E8E5 | deepNeutral.50 #E8E8E5 | Sidebar item text |  |
| `shell.muted` | `--color-shell-muted` | deepNeutral.200 #AFAFAA | deepNeutral.200 #AFAFAA | Sidebar idle text and icons |  |
| `shell.label` | `--color-shell-label` | deepNeutral.300 #94948F | deepNeutral.300 #94948F | Sidebar section labels |  |
| `shell.indicator` | `--color-shell-indicator` | primaryGreen.300 #4DBB88 | primaryGreen.300 #4DBB88 | Active page rail |  |
| `ink.100` | `--color-ink-100` | warmNeutral.300 #EEEEEC | deepNeutral.800 #20201F | Sunken fill, chip and track background |  |
| `ink.200` | `--color-ink-200` | warmNeutral.400 #E0E0DE | deepNeutral.600 #383835 | Dividers |  |
| `ink.300` | `--color-ink-300` | warmNeutral.500 #D0D0CC | deepNeutral.500 #4A4A4A | Borders |  |
| `ink.400` | `--color-ink-400` | warmNeutral.700 #8E8E8C | deepNeutral.300 #94948F | Meaningful icons, strong borders |  |
| `ink.500` | `--color-ink-500` | warmNeutral.800 #6B6B6B | deepNeutral.200 #AFAFAA | Muted text |  |
| `ink.600` | `--color-ink-600` | deepNeutral.500 #4A4A4A | deepNeutral.100 #D0D0CC | Secondary text |  |
| `ink.700` | `--color-ink-700` | deepNeutral.600 #383835 | deepNeutral.100 #D0D0CC | Labels |  |
| `ink.800` | `--color-ink-800` | deepNeutral.700 #2D2D2D | deepNeutral.50 #E8E8E5 | Strong text |  |
| `ink.900` | `--color-ink-900` | deepNeutral.900 #151515 | deepNeutral.50 #E8E8E5 | Primary text |  |
| `chart.series1` | `--color-chart-series1` | primaryGreen.500 #006B3F | primaryGreen.400 #1A8A5C | Main series, this period |  |
| `chart.series2` | `--color-chart-series2` | skyBlue.600 #246FB5 | skyBlue.200 #B6D9FF | Second series |  |
| `chart.series3` | `--color-chart-series3` | premiumGold.500 #A6873D | premiumGold.400 #C5A34D | Third series |  |
| `chart.series4` | `--color-chart-series4` | violet.400 #9A72DC | violet.300 #B995EF | Fourth series |  |
| `chart.series5` | `--color-chart-series5` | botanicalTeal.400 #279A90 | botanicalTeal.300 #55B7AE | Fifth series |  |
| `chart.series6` | `--color-chart-series6` | rose.500 #D95775 | rose.100 #FFDDE2 | Sixth series | In a chart that also shows errors in Red |
| `chart.previous` | `--color-chart-previous` | warmNeutral.700 #8E8E8C | deepNeutral.300 #94948F | Previous period (always dashed) |  |
| `chart.positive` | `--color-chart-positive` | successGreen.600 #246A2A | successGreen.300 #7AC88E | Gains, delivered, paid |  |
| `chart.negative` | `--color-chart-negative` | rose.600 #BD405E | rose.300 #F99CAD | Losses and falling trends |  |
| `chart.neutral` | `--color-chart-neutral` | warmNeutral.700 #8E8E8C | deepNeutral.300 #94948F | Neither good nor bad, 'other' |  |
| `chart.target` | `--color-chart-target` | premiumGold.600 #8D7132 | premiumGold.300 #D4B86E | Goal and target lines |  |
| `chart.grid` | `--color-chart-grid` | warmNeutral.400 #E0E0DE | deepNeutral.600 #383835 | Gridlines (dashed) |  |
| `chart.axis` | `--color-chart-axis` | warmNeutral.800 #6B6B6B | deepNeutral.200 #AFAFAA | Axis labels and ticks |  |
| `chart.tooltipBg` | `--color-chart-tooltip-bg` | deepNeutral.800 #20201F | deepNeutral.600 #383835 | Tooltip background |  |
| `chart.tooltipFg` | `--color-chart-tooltip-fg` | warmNeutral.50 #FFFFFF | deepNeutral.50 #E8E8E5 | Tooltip text |  |
| `chart.tooltipUp` | `--color-chart-tooltip-up` | successGreen.200 #A8DDB5 | successGreen.200 #A8DDB5 | Up change inside the (always dark) tooltip |  |
| `chart.tooltipDown` | `--color-chart-tooltip-down` | rose.200 #FFBFCB | rose.200 #FFBFCB | Down change inside the (always dark) tooltip |  |
| `chart.empty` | `--color-chart-empty` | warmNeutral.300 #EEEEEC | deepNeutral.800 #20201F | Empty chart area and skeleton |  |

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
