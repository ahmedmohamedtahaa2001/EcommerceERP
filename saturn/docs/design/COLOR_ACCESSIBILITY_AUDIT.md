<!-- GENERATED from src/design-system by `pnpm --filter @saturn/web tokens`. Do not edit by hand. -->

# SATURN colour accessibility audit

Baseline WCAG 2.2 AA: text 4.5:1, large text 3:1, non-text (control borders, focus rings, icons, chart marks) 3:1. Every row is a pair the interface really draws, taken from the semantic tokens, checked in both themes. `src/design-system/contrast.test.ts` fails the build if any pair drops below AA.

**Result:** 156 of 156 pairs pass AA (78/78 light, 78/78 dark); 91 also pass AAA.

## Failing pairs

None.

## Palette adjustments made

- `warmNeutral.700` #9E9E9C → #8E8E8C: Was 2.68:1 on white. Input borders, chart lines and meaningful icons need 3:1 (WCAG 1.4.11); now 3.28:1 on white and 3.01:1 on the canvas. Same hue, 16 steps darker.
- `deepNeutral.300` #858580 → #94948F: In the dark theme this shade draws strong borders, meaningful icons, placeholders, sidebar labels and the previous-period line. It was 3.6:1 on the dark panel (#2D2D2D), too low for placeholder text; now 4.52:1 there and 5.35:1 on the dark canvas. Same hue, 15 steps lighter.
- Usage rules instead of value changes: Gold text uses 700 (600 is 4.25:1 on its own tint); Amber text uses 700 (600 is 4.04:1 on white); Gold and Amber fills carry dark text (white on Gold-500 is 3.41:1, on Amber-500 2.76:1); Warm Neutral text starts at 800.

## Light theme pairs

| Where | Foreground | Background | Ratio | Kind | AA | AAA |
| --- | --- | --- | --- | --- | --- | --- |
| Body text | `text.primary` #151515 | `surface.default` #FFFFFF | 18.26 | text | pass | pass |
| Body text | `text.primary` #151515 | `surface.canvas` #F5F5F3 | 16.73 | text | pass | pass |
| Body text | `text.primary` #151515 | `surface.subtle` #FAFAF8 | 17.47 | text | pass | pass |
| Body text | `text.primary` #151515 | `surface.sunken` #EEEEEC | 15.72 | text | pass | pass |
| Labels | `text.secondary` #383835 | `surface.default` #FFFFFF | 11.76 | text | pass | pass |
| Labels | `text.secondary` #383835 | `surface.canvas` #F5F5F3 | 10.78 | text | pass | pass |
| Labels | `text.secondary` #383835 | `surface.subtle` #FAFAF8 | 11.26 | text | pass | pass |
| Labels | `text.secondary` #383835 | `surface.sunken` #EEEEEC | 10.13 | text | pass | pass |
| Supporting text | `text.tertiary` #4A4A4A | `surface.default` #FFFFFF | 8.86 | text | pass | pass |
| Supporting text | `text.tertiary` #4A4A4A | `surface.canvas` #F5F5F3 | 8.12 | text | pass | pass |
| Supporting text | `text.tertiary` #4A4A4A | `surface.subtle` #FAFAF8 | 8.48 | text | pass | pass |
| Supporting text | `text.tertiary` #4A4A4A | `surface.sunken` #EEEEEC | 7.63 | text | pass | pass |
| Hints and meta | `text.muted` #6B6B6B | `surface.default` #FFFFFF | 5.33 | text | pass | no |
| Hints and meta | `text.muted` #6B6B6B | `surface.canvas` #F5F5F3 | 4.88 | text | pass | no |
| Hints and meta | `text.muted` #6B6B6B | `surface.subtle` #FAFAF8 | 5.10 | text | pass | no |
| Hints and meta | `text.muted` #6B6B6B | `surface.sunken` #EEEEEC | 4.59 | text | pass | no |
| Muted text (ink-500) | `ink.500` #6B6B6B | `surface.default` #FFFFFF | 5.33 | text | pass | no |
| Muted text (ink-500) | `ink.500` #6B6B6B | `surface.canvas` #F5F5F3 | 4.88 | text | pass | no |
| Muted text (ink-500) | `ink.500` #6B6B6B | `surface.subtle` #FAFAF8 | 5.10 | text | pass | no |
| Muted text (ink-500) | `ink.500` #6B6B6B | `surface.sunken` #EEEEEC | 4.59 | text | pass | no |
| Secondary text (ink-600) | `ink.600` #4A4A4A | `surface.default` #FFFFFF | 8.86 | text | pass | pass |
| Secondary text (ink-600) | `ink.600` #4A4A4A | `surface.canvas` #F5F5F3 | 8.12 | text | pass | pass |
| Secondary text (ink-600) | `ink.600` #4A4A4A | `surface.subtle` #FAFAF8 | 8.48 | text | pass | pass |
| Secondary text (ink-600) | `ink.600` #4A4A4A | `surface.sunken` #EEEEEC | 7.63 | text | pass | pass |
| Inline links | `text.link` #1B5891 | `surface.default` #FFFFFF | 7.36 | text | pass | pass |
| Inline links | `text.link` #1B5891 | `surface.canvas` #F5F5F3 | 6.75 | text | pass | no |
| Brand text (links, active tabs) | `action.primary` #006B3F | `surface.default` #FFFFFF | 6.61 | text | pass | no |
| Brand text (links, active tabs) | `action.primary` #006B3F | `surface.canvas` #F5F5F3 | 6.06 | text | pass | no |
| Selected chip label | `action.primaryHover` #005532 | `surface.selected` #E6F5EF | 7.96 | text | pass | pass |
| Selected row text | `text.primary` #151515 | `surface.selected` #E6F5EF | 16.24 | text | pass | pass |
| Hovered row text | `text.primary` #151515 | `surface.hover` #F5F5F3 | 16.73 | text | pass | pass |
| Menu text | `text.primary` #151515 | `surface.elevated` #FFFFFF | 18.26 | text | pass | pass |
| Menu hint | `text.muted` #6B6B6B | `surface.elevated` #FFFFFF | 5.33 | text | pass | no |
| Primary button | `action.onPrimary` #FFFFFF | `action.primary` #006B3F | 6.61 | text | pass | no |
| Primary button hover | `action.onPrimary` #FFFFFF | `action.primaryHover` #005532 | 8.95 | text | pass | pass |
| Destructive button | `action.onPrimary` #FFFFFF | `action.destructive` #B83232 | 5.93 | text | pass | no |
| Solid success badge | `action.onPrimary` #FFFFFF | `status.success.icon` #246A2A | 6.62 | text | pass | no |
| Solid error badge | `action.onPrimary` #FFFFFF | `status.danger.icon` #B83232 | 5.93 | text | pass | no |
| Ghost button | `action.tertiary` #005532 | `surface.default` #FFFFFF | 8.95 | text | pass | pass |
| Secondary button | `text.primary` #151515 | `action.secondary` #FFFFFF | 18.26 | text | pass | pass |
| Tooltip and toast | `text.inverse` #FFFFFF | `surface.inverse` #20201F | 16.31 | text | pass | pass |
| Success badge / banner | `status.success.fg` #1C5622 | `status.success.bg` #ECF8EF | 8.00 | text | pass | pass |
| Warning badge / banner | `status.warning.fg` #895716 | `status.warning.bg` #FFF8E8 | 5.77 | text | pass | no |
| Error badge / banner | `status.danger.fg` #922727 | `status.danger.bg` #FFF0EF | 7.46 | text | pass | pass |
| Info badge / banner | `status.info.fg` #1B5891 | `status.info.bg` #EFF7FF | 6.81 | text | pass | no |
| Pending badge | `status.pending.fg` #654011 | `status.pending.bg` #FFEDC2 | 7.91 | text | pass | pass |
| Field error message | `status.danger.fg` #922727 | `surface.default` #FFFFFF | 8.26 | text | pass | pass |
| Inline warning text | `status.warning.fg` #895716 | `surface.default` #FFFFFF | 6.11 | text | pass | no |
| Inline success text | `status.success.fg` #1C5622 | `surface.default` #FFFFFF | 8.74 | text | pass | pass |
| AI badge | `feature.ai` #6C43A9 | `feature.aiSubtle` #F6F0FF | 6.25 | text | pass | no |
| AI label | `feature.ai` #6C43A9 | `surface.default` #FFFFFF | 6.97 | text | pass | no |
| Analytics badge | `feature.analytics` #504CB0 | `feature.analyticsSubtle` #F0F0FF | 6.20 | text | pass | no |
| Premium badge | `feature.premium` #7A632D | `feature.premiumSubtle` #FBF5E6 | 5.29 | text | pass | no |
| Premium figure on tint | `feature.premiumStrong` #604D25 | `feature.premiumSubtle` #FBF5E6 | 7.47 | text | pass | pass |
| Up change pill | `trend.positive` #1C5622 | `trend.positiveBg` #ECF8EF | 8.00 | text | pass | pass |
| Down change pill | `trend.negative` #98324B | `trend.negativeBg` #FFF0F2 | 6.57 | text | pass | no |
| Sidebar item | `shell.fg` #E8E8E5 | `shell.bg` #151515 | 14.87 | text | pass | pass |
| Sidebar active item | `shell.fg` #E8E8E5 | `shell.raised` #2D2D2D | 11.22 | text | pass | pass |
| Sidebar idle item | `shell.muted` #AFAFAA | `shell.bg` #151515 | 8.29 | text | pass | pass |
| Sidebar section label | `shell.label` #94948F | `shell.bg` #151515 | 5.99 | text | pass | no |
| Sidebar active rail | `shell.indicator` #4DBB88 | `shell.bg` #151515 | 7.63 | ui | pass | n/a |
| Chart tooltip | `chart.tooltipFg` #FFFFFF | `chart.tooltipBg` #20201F | 16.31 | text | pass | pass |
| Tooltip up change | `chart.tooltipUp` #A8DDB5 | `chart.tooltipBg` #20201F | 10.62 | text | pass | pass |
| Tooltip down change | `chart.tooltipDown` #FFBFCB | `chart.tooltipBg` #20201F | 10.53 | text | pass | pass |
| Chart axis labels | `chart.axis` #6B6B6B | `surface.default` #FFFFFF | 5.33 | text | pass | no |
| Previous-period line | `chart.previous` #8E8E8C | `surface.default` #FFFFFF | 3.28 | ui | pass | n/a |
| Main chart line | `chart.series1` #006B3F | `surface.default` #FFFFFF | 6.61 | ui | pass | n/a |
| Input and checkbox border | `border.strong` #8E8E8C | `surface.default` #FFFFFF | 3.28 | ui | pass | n/a |
| Input and checkbox border | `border.strong` #8E8E8C | `surface.canvas` #F5F5F3 | 3.01 | ui | pass | n/a |
| Focus ring | `action.focusRing` #006B3F | `surface.default` #FFFFFF | 6.61 | ui | pass | n/a |
| Focus ring | `action.focusRing` #006B3F | `surface.canvas` #F5F5F3 | 6.06 | ui | pass | n/a |
| Invalid input border | `border.error` #B83232 | `surface.default` #FFFFFF | 5.93 | ui | pass | n/a |
| Success icon / dot | `status.success.icon` #246A2A | `surface.default` #FFFFFF | 6.62 | ui | pass | n/a |
| Warning icon / dot | `status.warning.icon` #AF711B | `surface.default` #FFFFFF | 4.04 | ui | pass | n/a |
| Error icon / dot | `status.danger.icon` #B83232 | `surface.default` #FFFFFF | 5.93 | ui | pass | n/a |
| Info icon / dot | `status.info.icon` #246FB5 | `surface.default` #FFFFFF | 5.23 | ui | pass | n/a |
| Meaningful icon (ink-400) | `ink.400` #8E8E8C | `surface.default` #FFFFFF | 3.28 | ui | pass | n/a |
| Selected control / toggle | `action.primary` #006B3F | `surface.default` #FFFFFF | 6.61 | ui | pass | n/a |

## Dark theme pairs

| Where | Foreground | Background | Ratio | Kind | AA | AAA |
| --- | --- | --- | --- | --- | --- | --- |
| Body text | `text.primary` #E8E8E5 | `surface.default` #2D2D2D | 11.22 | text | pass | pass |
| Body text | `text.primary` #E8E8E5 | `surface.canvas` #20201F | 13.28 | text | pass | pass |
| Body text | `text.primary` #E8E8E5 | `surface.subtle` #20201F | 13.28 | text | pass | pass |
| Body text | `text.primary` #E8E8E5 | `surface.sunken` #20201F | 13.28 | text | pass | pass |
| Labels | `text.secondary` #D0D0CC | `surface.default` #2D2D2D | 8.90 | text | pass | pass |
| Labels | `text.secondary` #D0D0CC | `surface.canvas` #20201F | 10.54 | text | pass | pass |
| Labels | `text.secondary` #D0D0CC | `surface.subtle` #20201F | 10.54 | text | pass | pass |
| Labels | `text.secondary` #D0D0CC | `surface.sunken` #20201F | 10.54 | text | pass | pass |
| Supporting text | `text.tertiary` #D0D0CC | `surface.default` #2D2D2D | 8.90 | text | pass | pass |
| Supporting text | `text.tertiary` #D0D0CC | `surface.canvas` #20201F | 10.54 | text | pass | pass |
| Supporting text | `text.tertiary` #D0D0CC | `surface.subtle` #20201F | 10.54 | text | pass | pass |
| Supporting text | `text.tertiary` #D0D0CC | `surface.sunken` #20201F | 10.54 | text | pass | pass |
| Hints and meta | `text.muted` #AFAFAA | `surface.default` #2D2D2D | 6.25 | text | pass | no |
| Hints and meta | `text.muted` #AFAFAA | `surface.canvas` #20201F | 7.40 | text | pass | pass |
| Hints and meta | `text.muted` #AFAFAA | `surface.subtle` #20201F | 7.40 | text | pass | pass |
| Hints and meta | `text.muted` #AFAFAA | `surface.sunken` #20201F | 7.40 | text | pass | pass |
| Muted text (ink-500) | `ink.500` #AFAFAA | `surface.default` #2D2D2D | 6.25 | text | pass | no |
| Muted text (ink-500) | `ink.500` #AFAFAA | `surface.canvas` #20201F | 7.40 | text | pass | pass |
| Muted text (ink-500) | `ink.500` #AFAFAA | `surface.subtle` #20201F | 7.40 | text | pass | pass |
| Muted text (ink-500) | `ink.500` #AFAFAA | `surface.sunken` #20201F | 7.40 | text | pass | pass |
| Secondary text (ink-600) | `ink.600` #D0D0CC | `surface.default` #2D2D2D | 8.90 | text | pass | pass |
| Secondary text (ink-600) | `ink.600` #D0D0CC | `surface.canvas` #20201F | 10.54 | text | pass | pass |
| Secondary text (ink-600) | `ink.600` #D0D0CC | `surface.subtle` #20201F | 10.54 | text | pass | pass |
| Secondary text (ink-600) | `ink.600` #D0D0CC | `surface.sunken` #20201F | 10.54 | text | pass | pass |
| Inline links | `text.link` #8BC2F7 | `surface.default` #2D2D2D | 7.32 | text | pass | pass |
| Inline links | `text.link` #8BC2F7 | `surface.canvas` #20201F | 8.66 | text | pass | pass |
| Brand text (links, active tabs) | `action.primary` #4DBB88 | `surface.default` #2D2D2D | 5.76 | text | pass | no |
| Brand text (links, active tabs) | `action.primary` #4DBB88 | `surface.canvas` #20201F | 6.82 | text | pass | no |
| Selected chip label | `action.primaryHover` #83D2AE | `surface.selected` #002518 | 9.23 | text | pass | pass |
| Selected row text | `text.primary` #E8E8E5 | `surface.selected` #002518 | 13.39 | text | pass | pass |
| Hovered row text | `text.primary` #E8E8E5 | `surface.hover` #383835 | 9.58 | text | pass | pass |
| Menu text | `text.primary` #E8E8E5 | `surface.elevated` #383835 | 9.58 | text | pass | pass |
| Menu hint | `text.muted` #AFAFAA | `surface.elevated` #383835 | 5.34 | text | pass | no |
| Primary button | `action.onPrimary` #151515 | `action.primary` #4DBB88 | 7.63 | text | pass | pass |
| Primary button hover | `action.onPrimary` #151515 | `action.primaryHover` #83D2AE | 10.26 | text | pass | pass |
| Destructive button | `action.onPrimary` #151515 | `action.destructive` #F58E85 | 7.90 | text | pass | pass |
| Solid success badge | `action.onPrimary` #151515 | `status.success.icon` #7AC88E | 9.11 | text | pass | pass |
| Solid error badge | `action.onPrimary` #151515 | `status.danger.icon` #F58E85 | 7.90 | text | pass | pass |
| Ghost button | `action.tertiary` #83D2AE | `surface.default` #2D2D2D | 7.74 | text | pass | pass |
| Secondary button | `text.primary` #E8E8E5 | `action.secondary` #383835 | 9.58 | text | pass | pass |
| Tooltip and toast | `text.inverse` #151515 | `surface.inverse` #E8E8E5 | 14.87 | text | pass | pass |
| Success badge / banner | `status.success.fg` #A8DDB5 | `status.success.bg` #0D2B11 | 9.98 | text | pass | pass |
| Warning badge / banner | `status.warning.fg` #FFDB91 | `status.warning.bg` #432B0B | 9.94 | text | pass | pass |
| Error badge / banner | `status.danger.fg` #FFB8B2 | `status.danger.bg` #4B1515 | 9.00 | text | pass | pass |
| Info badge / banner | `status.info.fg` #B6D9FF | `status.info.bg` #10304F | 9.22 | text | pass | pass |
| Pending badge | `status.pending.fg` #FFEDC2 | `status.pending.bg` #654011 | 7.91 | text | pass | pass |
| Field error message | `status.danger.fg` #FFB8B2 | `surface.default` #2D2D2D | 8.36 | text | pass | pass |
| Inline warning text | `status.warning.fg` #FFDB91 | `surface.default` #2D2D2D | 10.36 | text | pass | pass |
| Inline success text | `status.success.fg` #A8DDB5 | `surface.default` #2D2D2D | 8.97 | text | pass | pass |
| AI badge | `feature.ai` #B995EF | `feature.aiSubtle` #301D4D | 6.11 | text | pass | no |
| AI label | `feature.ai` #B995EF | `surface.default` #2D2D2D | 5.65 | text | pass | no |
| Analytics badge | `feature.analytics` #A1A0F3 | `feature.analyticsSubtle` #22204F | 6.37 | text | pass | no |
| Premium badge | `feature.premium` #D4B86E | `feature.premiumSubtle` #46391B | 5.85 | text | pass | no |
| Premium figure on tint | `feature.premiumStrong` #E8D6A5 | `feature.premiumSubtle` #46391B | 7.84 | text | pass | pass |
| Up change pill | `trend.positive` #A8DDB5 | `trend.positiveBg` #0D2B11 | 9.98 | text | pass | pass |
| Down change pill | `trend.negative` #FFBFCB | `trend.negativeBg` #501A29 | 8.92 | text | pass | pass |
| Sidebar item | `shell.fg` #E8E8E5 | `shell.bg` #151515 | 14.87 | text | pass | pass |
| Sidebar active item | `shell.fg` #E8E8E5 | `shell.raised` #2D2D2D | 11.22 | text | pass | pass |
| Sidebar idle item | `shell.muted` #AFAFAA | `shell.bg` #151515 | 8.29 | text | pass | pass |
| Sidebar section label | `shell.label` #94948F | `shell.bg` #151515 | 5.99 | text | pass | no |
| Sidebar active rail | `shell.indicator` #4DBB88 | `shell.bg` #151515 | 7.63 | ui | pass | n/a |
| Chart tooltip | `chart.tooltipFg` #E8E8E5 | `chart.tooltipBg` #383835 | 9.58 | text | pass | pass |
| Tooltip up change | `chart.tooltipUp` #A8DDB5 | `chart.tooltipBg` #383835 | 7.66 | text | pass | pass |
| Tooltip down change | `chart.tooltipDown` #FFBFCB | `chart.tooltipBg` #383835 | 7.60 | text | pass | pass |
| Chart axis labels | `chart.axis` #AFAFAA | `surface.default` #2D2D2D | 6.25 | text | pass | no |
| Previous-period line | `chart.previous` #94948F | `surface.default` #2D2D2D | 4.52 | ui | pass | n/a |
| Main chart line | `chart.series1` #1A8A5C | `surface.default` #2D2D2D | 3.17 | ui | pass | n/a |
| Input and checkbox border | `border.strong` #94948F | `surface.default` #2D2D2D | 4.52 | ui | pass | n/a |
| Input and checkbox border | `border.strong` #94948F | `surface.canvas` #20201F | 5.35 | ui | pass | n/a |
| Focus ring | `action.focusRing` #4DBB88 | `surface.default` #2D2D2D | 5.76 | ui | pass | n/a |
| Focus ring | `action.focusRing` #4DBB88 | `surface.canvas` #20201F | 6.82 | ui | pass | n/a |
| Invalid input border | `border.error` #F58E85 | `surface.default` #2D2D2D | 5.96 | ui | pass | n/a |
| Success icon / dot | `status.success.icon` #7AC88E | `surface.default` #2D2D2D | 6.87 | ui | pass | n/a |
| Warning icon / dot | `status.warning.icon` #F9C365 | `surface.default` #2D2D2D | 8.54 | ui | pass | n/a |
| Error icon / dot | `status.danger.icon` #F58E85 | `surface.default` #2D2D2D | 5.96 | ui | pass | n/a |
| Info icon / dot | `status.info.icon` #8BC2F7 | `surface.default` #2D2D2D | 7.32 | ui | pass | n/a |
| Meaningful icon (ink-400) | `ink.400` #94948F | `surface.default` #2D2D2D | 4.52 | ui | pass | n/a |
| Selected control / toggle | `action.primary` #4DBB88 | `surface.default` #2D2D2D | 5.76 | ui | pass | n/a |

## Chart series and colour blindness

Smallest CIE76 ΔE between any two of the six series, simulated with Machado et al. (2009) at full severity. Target ≥ 12.

| Theme | Vision | Smallest ΔE | Closest pair | Result |
| --- | --- | --- | --- | --- |
| light | normal | 28.3 | chart.series1 / chart.series5 | pass |
| light | protanopia | 12.0 | chart.series5 / chart.series6 | pass |
| light | deuteranopia | 12.7 | chart.series2 / chart.series4 | pass |
| light | tritanopia | 14.7 | chart.series1 / chart.series2 | pass |
| dark | normal | 29.1 | chart.series1 / chart.series5 | pass |
| dark | protanopia | 18.8 | chart.series5 / chart.series6 | pass |
| dark | deuteranopia | 22.7 | chart.series2 / chart.series4 | pass |
| dark | tritanopia | 19.1 | chart.series1 / chart.series5 | pass |

## Rules that do not depend on contrast

- Status is never colour alone: every badge has a word, banners have an icon, order stages have a label next to the dot.
- Rose (negative trend) and Red (error) are never in the same chart; Red always comes with an icon.
- The previous period is a dashed line, so it differs from the current one by pattern as well as colour.
- Disabled controls are exempt from contrast but keep a 3:1 border so their shape stays visible.
- Focus: a 2px outline in `action.focusRing` with 2px offset on every focusable element, 3:1 or better against both surfaces in both themes.
