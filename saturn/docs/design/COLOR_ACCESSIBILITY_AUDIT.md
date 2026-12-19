<!-- GENERATED from src/design-system by `pnpm --filter @saturn/web tokens`. Do not edit by hand. -->

# SATURN colour accessibility audit

Baseline WCAG 2.2 AA: text 4.5:1, large text 3:1, non-text (control borders, focus rings, icons, chart marks) 3:1. Every row is a pair the interface really draws, taken from the semantic tokens, checked in both themes. `src/design-system/contrast.test.ts` fails the build if any pair drops below AA.

**Result:** 192 of 192 pairs pass AA (96/96 light, 96/96 dark); 115 also pass AAA.

## Failing pairs

None.

## Palette adjustments made

- `warmNeutral.700` #9E9E9C → #8E8E8C: Was 2.68:1 on white. Input borders, chart lines and meaningful icons need 3:1 (WCAG 1.4.11); now 3.28:1 on white and 3.01:1 on the canvas. Same hue, 16 steps darker.
- `red.300` #F58E85 → #F3727F: The dark theme's error colour ("negative red"): 6.4:1 on the #181818 panel.
- `amber.300` #F9C365 → #FFA42B: The dark theme's warning orange: 9.0:1 on the #181818 panel. Still lighter than Amber 400, so the ramp stays in order.
- `skyBlue.400` #5CA5E8 → #539DF5: The dark theme's information blue: 6.4:1 on the #181818 panel.
- Usage rules instead of value changes: Gold text uses 700 (600 is 4.25:1 on its own tint); Amber text uses 700 (600 is 4.04:1 on white); Gold and Amber fills carry dark text (white on Gold-500 is 3.41:1, on Amber-500 2.76:1); Warm Neutral text starts at 800.

## Light theme pairs

| Where | Foreground | Background | Ratio | Kind | AA | AAA |
| --- | --- | --- | --- | --- | --- | --- |
| Body text | `text.primary` #121212 | `surface.default` #FFFFFF | 18.73 | text | pass | pass |
| Body text | `text.primary` #121212 | `surface.canvas` #F5F5F3 | 17.16 | text | pass | pass |
| Body text | `text.primary` #121212 | `surface.subtle` #FAFAF8 | 17.93 | text | pass | pass |
| Body text | `text.primary` #121212 | `surface.sunken` #EEEEEC | 16.13 | text | pass | pass |
| Labels | `text.secondary` #1F1F1F | `surface.default` #FFFFFF | 16.48 | text | pass | pass |
| Labels | `text.secondary` #1F1F1F | `surface.canvas` #F5F5F3 | 15.10 | text | pass | pass |
| Labels | `text.secondary` #1F1F1F | `surface.subtle` #FAFAF8 | 15.77 | text | pass | pass |
| Labels | `text.secondary` #1F1F1F | `surface.sunken` #EEEEEC | 14.19 | text | pass | pass |
| Supporting text | `text.tertiary` #2A2A2A | `surface.default` #FFFFFF | 14.35 | text | pass | pass |
| Supporting text | `text.tertiary` #2A2A2A | `surface.canvas` #F5F5F3 | 13.15 | text | pass | pass |
| Supporting text | `text.tertiary` #2A2A2A | `surface.subtle` #FAFAF8 | 13.73 | text | pass | pass |
| Supporting text | `text.tertiary` #2A2A2A | `surface.sunken` #EEEEEC | 12.36 | text | pass | pass |
| Hints and meta | `text.muted` #6B6B6B | `surface.default` #FFFFFF | 5.33 | text | pass | no |
| Hints and meta | `text.muted` #6B6B6B | `surface.canvas` #F5F5F3 | 4.88 | text | pass | no |
| Hints and meta | `text.muted` #6B6B6B | `surface.subtle` #FAFAF8 | 5.10 | text | pass | no |
| Hints and meta | `text.muted` #6B6B6B | `surface.sunken` #EEEEEC | 4.59 | text | pass | no |
| Muted text (ink-500) | `ink.500` #6B6B6B | `surface.default` #FFFFFF | 5.33 | text | pass | no |
| Muted text (ink-500) | `ink.500` #6B6B6B | `surface.canvas` #F5F5F3 | 4.88 | text | pass | no |
| Muted text (ink-500) | `ink.500` #6B6B6B | `surface.subtle` #FAFAF8 | 5.10 | text | pass | no |
| Muted text (ink-500) | `ink.500` #6B6B6B | `surface.sunken` #EEEEEC | 4.59 | text | pass | no |
| Secondary text (ink-600) | `ink.600` #2A2A2A | `surface.default` #FFFFFF | 14.35 | text | pass | pass |
| Secondary text (ink-600) | `ink.600` #2A2A2A | `surface.canvas` #F5F5F3 | 13.15 | text | pass | pass |
| Secondary text (ink-600) | `ink.600` #2A2A2A | `surface.subtle` #FAFAF8 | 13.73 | text | pass | pass |
| Secondary text (ink-600) | `ink.600` #2A2A2A | `surface.sunken` #EEEEEC | 12.36 | text | pass | pass |
| Inline links | `text.link` #1B5891 | `surface.default` #FFFFFF | 7.36 | text | pass | pass |
| Inline links | `text.link` #1B5891 | `surface.canvas` #F5F5F3 | 6.75 | text | pass | no |
| Brand text (links, active tabs) | `action.primary` #117535 | `surface.default` #FFFFFF | 5.80 | text | pass | no |
| Brand text (links, active tabs) | `action.primary` #117535 | `surface.canvas` #F5F5F3 | 5.31 | text | pass | no |
| Selected chip label | `action.primaryHover` #0C5726 | `surface.selected` #EEEEEC | 7.51 | text | pass | pass |
| Selected row text | `text.primary` #121212 | `surface.selected` #EEEEEC | 16.13 | text | pass | pass |
| Hovered row text | `text.primary` #121212 | `surface.hover` #F5F5F3 | 17.16 | text | pass | pass |
| Menu text | `text.primary` #121212 | `surface.elevated` #FFFFFF | 18.73 | text | pass | pass |
| Menu hint | `text.muted` #6B6B6B | `surface.elevated` #FFFFFF | 5.33 | text | pass | no |
| Primary button | `action.onPrimary` #FFFFFF | `action.primary` #117535 | 5.80 | text | pass | no |
| Primary button hover | `action.onPrimary` #FFFFFF | `action.primaryHover` #0C5726 | 8.72 | text | pass | pass |
| Destructive button | `action.onPrimary` #FFFFFF | `action.destructive` #B83232 | 5.93 | text | pass | no |
| Solid success badge | `action.onPrimary` #FFFFFF | `status.success.icon` #246A2A | 6.62 | text | pass | no |
| Solid error badge | `action.onPrimary` #FFFFFF | `status.danger.icon` #B83232 | 5.93 | text | pass | no |
| Ghost button | `action.tertiary` #117535 | `surface.default` #FFFFFF | 5.80 | text | pass | no |
| Secondary button | `text.primary` #121212 | `action.secondary` #FFFFFF | 18.73 | text | pass | pass |
| Tooltip and toast | `text.inverse` #FFFFFF | `surface.inverse` #181818 | 17.76 | text | pass | pass |
| Success badge / banner | `status.success.fg` #1C5622 | `status.success.bg` #ECF8EF | 8.00 | text | pass | pass |
| Warning badge / banner | `status.warning.fg` #895716 | `status.warning.bg` #FFF8E8 | 5.77 | text | pass | no |
| Error badge / banner | `status.danger.fg` #922727 | `status.danger.bg` #FFF0EF | 7.46 | text | pass | pass |
| Info badge / banner | `status.info.fg` #1B5891 | `status.info.bg` #EFF7FF | 6.81 | text | pass | no |
| Pending badge | `status.pending.fg` #654011 | `status.pending.bg` #FFEDC2 | 7.91 | text | pass | pass |
| Field error message | `status.danger.fg` #922727 | `surface.default` #FFFFFF | 8.26 | text | pass | pass |
| Inline warning text | `status.warning.fg` #895716 | `surface.default` #FFFFFF | 6.11 | text | pass | no |
| Inline success text | `status.success.fg` #1C5622 | `surface.default` #FFFFFF | 8.74 | text | pass | pass |
| AI badge | `feature.ai` #2A2A2A | `feature.aiSubtle` #EEEEEC | 12.36 | text | pass | pass |
| AI label | `feature.ai` #2A2A2A | `surface.default` #FFFFFF | 14.35 | text | pass | pass |
| Analytics badge | `feature.analytics` #2A2A2A | `feature.analyticsSubtle` #EEEEEC | 12.36 | text | pass | pass |
| Premium badge | `feature.premium` #252525 | `feature.premiumSubtle` #EEEEEC | 13.19 | text | pass | pass |
| Premium figure on tint | `feature.premiumStrong` #181818 | `feature.premiumSubtle` #EEEEEC | 15.28 | text | pass | pass |
| Up change pill | `trend.positive` #1C5622 | `trend.positiveBg` #ECF8EF | 8.00 | text | pass | pass |
| Down change pill | `trend.negative` #922727 | `trend.negativeBg` #FFF0EF | 7.46 | text | pass | pass |
| Sidebar item | `shell.fg` #FFFFFF | `shell.bg` #121212 | 18.73 | text | pass | pass |
| Sidebar active item | `shell.fg` #FFFFFF | `shell.raised` #1F1F1F | 16.48 | text | pass | pass |
| Sidebar idle item | `shell.muted` #B3B3B3 | `shell.bg` #121212 | 8.93 | text | pass | pass |
| Sidebar section label | `shell.label` #B3B3B3 | `shell.bg` #121212 | 8.93 | text | pass | pass |
| Sidebar active rail | `shell.indicator` #1ED760 | `shell.bg` #121212 | 9.76 | ui | pass | n/a |
| Chart tooltip | `chart.tooltipFg` #FFFFFF | `chart.tooltipBg` #181818 | 17.76 | text | pass | pass |
| Tooltip up change | `chart.tooltipUp` #A8DDB5 | `chart.tooltipBg` #181818 | 11.56 | text | pass | pass |
| Tooltip down change | `chart.tooltipDown` #FFBFCB | `chart.tooltipBg` #181818 | 11.47 | text | pass | pass |
| Chart axis labels | `chart.axis` #6B6B6B | `surface.default` #FFFFFF | 5.33 | text | pass | no |
| Previous-period line | `chart.previous` #8E8E8C | `surface.default` #FFFFFF | 3.28 | ui | pass | n/a |
| Main chart line | `chart.series1` #117535 | `surface.default` #FFFFFF | 5.80 | ui | pass | n/a |
| Green accent text and tile figure | `accent.green` #117535 | `surface.default` #FFFFFF | 5.80 | text | pass | no |
| Green accent text and tile figure | `accent.green` #117535 | `surface.canvas` #F5F5F3 | 5.31 | text | pass | no |
| Green accent text and tile figure | `accent.green` #117535 | `accent.greenSubtle` #E8FBEF | 5.38 | text | pass | no |
| Blue accent text and tile figure | `accent.blue` #1B5891 | `surface.default` #FFFFFF | 7.36 | text | pass | pass |
| Blue accent text and tile figure | `accent.blue` #1B5891 | `surface.canvas` #F5F5F3 | 6.75 | text | pass | no |
| Blue accent text and tile figure | `accent.blue` #1B5891 | `accent.blueSubtle` #EFF7FF | 6.81 | text | pass | no |
| Violet accent text and tile figure | `accent.violet` #57358B | `surface.default` #FFFFFF | 9.18 | text | pass | pass |
| Violet accent text and tile figure | `accent.violet` #57358B | `surface.canvas` #F5F5F3 | 8.41 | text | pass | pass |
| Violet accent text and tile figure | `accent.violet` #57358B | `accent.violetSubtle` #F6F0FF | 8.23 | text | pass | pass |
| Amber accent text and tile figure | `accent.amber` #895716 | `surface.default` #FFFFFF | 6.11 | text | pass | no |
| Amber accent text and tile figure | `accent.amber` #895716 | `surface.canvas` #F5F5F3 | 5.59 | text | pass | no |
| Amber accent text and tile figure | `accent.amber` #895716 | `accent.amberSubtle` #FFF8E8 | 5.77 | text | pass | no |
| Teal accent text and tile figure | `accent.teal` #0C5853 | `surface.default` #FFFFFF | 8.28 | text | pass | pass |
| Teal accent text and tile figure | `accent.teal` #0C5853 | `surface.canvas` #F5F5F3 | 7.58 | text | pass | pass |
| Teal accent text and tile figure | `accent.teal` #0C5853 | `accent.tealSubtle` #E4F5F4 | 7.36 | text | pass | pass |
| Rose accent text and tile figure | `accent.rose` #98324B | `surface.default` #FFFFFF | 7.26 | text | pass | pass |
| Rose accent text and tile figure | `accent.rose` #98324B | `surface.canvas` #F5F5F3 | 6.65 | text | pass | no |
| Rose accent text and tile figure | `accent.rose` #98324B | `accent.roseSubtle` #FFF0F2 | 6.57 | text | pass | no |
| Input and checkbox border | `border.strong` #8E8E8C | `surface.default` #FFFFFF | 3.28 | ui | pass | n/a |
| Input and checkbox border | `border.strong` #8E8E8C | `surface.canvas` #F5F5F3 | 3.01 | ui | pass | n/a |
| Focus ring | `action.focusRing` #117535 | `surface.default` #FFFFFF | 5.80 | ui | pass | n/a |
| Focus ring | `action.focusRing` #117535 | `surface.canvas` #F5F5F3 | 5.31 | ui | pass | n/a |
| Invalid input border | `border.error` #B83232 | `surface.default` #FFFFFF | 5.93 | ui | pass | n/a |
| Success icon / dot | `status.success.icon` #246A2A | `surface.default` #FFFFFF | 6.62 | ui | pass | n/a |
| Warning icon / dot | `status.warning.icon` #AF711B | `surface.default` #FFFFFF | 4.04 | ui | pass | n/a |
| Error icon / dot | `status.danger.icon` #B83232 | `surface.default` #FFFFFF | 5.93 | ui | pass | n/a |
| Info icon / dot | `status.info.icon` #246FB5 | `surface.default` #FFFFFF | 5.23 | ui | pass | n/a |
| Meaningful icon (ink-400) | `ink.400` #8E8E8C | `surface.default` #FFFFFF | 3.28 | ui | pass | n/a |
| Selected control / toggle | `action.primary` #117535 | `surface.default` #FFFFFF | 5.80 | ui | pass | n/a |

## Dark theme pairs

| Where | Foreground | Background | Ratio | Kind | AA | AAA |
| --- | --- | --- | --- | --- | --- | --- |
| Body text | `text.primary` #FFFFFF | `surface.default` #181818 | 17.76 | text | pass | pass |
| Body text | `text.primary` #FFFFFF | `surface.canvas` #121212 | 18.73 | text | pass | pass |
| Body text | `text.primary` #FFFFFF | `surface.subtle` #121212 | 18.73 | text | pass | pass |
| Body text | `text.primary` #FFFFFF | `surface.sunken` #1F1F1F | 16.48 | text | pass | pass |
| Labels | `text.secondary` #CBCBCB | `surface.default` #181818 | 10.94 | text | pass | pass |
| Labels | `text.secondary` #CBCBCB | `surface.canvas` #121212 | 11.55 | text | pass | pass |
| Labels | `text.secondary` #CBCBCB | `surface.subtle` #121212 | 11.55 | text | pass | pass |
| Labels | `text.secondary` #CBCBCB | `surface.sunken` #1F1F1F | 10.16 | text | pass | pass |
| Supporting text | `text.tertiary` #CBCBCB | `surface.default` #181818 | 10.94 | text | pass | pass |
| Supporting text | `text.tertiary` #CBCBCB | `surface.canvas` #121212 | 11.55 | text | pass | pass |
| Supporting text | `text.tertiary` #CBCBCB | `surface.subtle` #121212 | 11.55 | text | pass | pass |
| Supporting text | `text.tertiary` #CBCBCB | `surface.sunken` #1F1F1F | 10.16 | text | pass | pass |
| Hints and meta | `text.muted` #B3B3B3 | `surface.default` #181818 | 8.47 | text | pass | pass |
| Hints and meta | `text.muted` #B3B3B3 | `surface.canvas` #121212 | 8.93 | text | pass | pass |
| Hints and meta | `text.muted` #B3B3B3 | `surface.subtle` #121212 | 8.93 | text | pass | pass |
| Hints and meta | `text.muted` #B3B3B3 | `surface.sunken` #1F1F1F | 7.86 | text | pass | pass |
| Muted text (ink-500) | `ink.500` #B3B3B3 | `surface.default` #181818 | 8.47 | text | pass | pass |
| Muted text (ink-500) | `ink.500` #B3B3B3 | `surface.canvas` #121212 | 8.93 | text | pass | pass |
| Muted text (ink-500) | `ink.500` #B3B3B3 | `surface.subtle` #121212 | 8.93 | text | pass | pass |
| Muted text (ink-500) | `ink.500` #B3B3B3 | `surface.sunken` #1F1F1F | 7.86 | text | pass | pass |
| Secondary text (ink-600) | `ink.600` #CBCBCB | `surface.default` #181818 | 10.94 | text | pass | pass |
| Secondary text (ink-600) | `ink.600` #CBCBCB | `surface.canvas` #121212 | 11.55 | text | pass | pass |
| Secondary text (ink-600) | `ink.600` #CBCBCB | `surface.subtle` #121212 | 11.55 | text | pass | pass |
| Secondary text (ink-600) | `ink.600` #CBCBCB | `surface.sunken` #1F1F1F | 10.16 | text | pass | pass |
| Inline links | `text.link` #539DF5 | `surface.default` #181818 | 6.35 | text | pass | no |
| Inline links | `text.link` #539DF5 | `surface.canvas` #121212 | 6.70 | text | pass | no |
| Brand text (links, active tabs) | `action.primary` #1ED760 | `surface.default` #181818 | 9.25 | text | pass | pass |
| Brand text (links, active tabs) | `action.primary` #1ED760 | `surface.canvas` #121212 | 9.76 | text | pass | pass |
| Selected chip label | `action.primaryHover` #54E087 | `surface.selected` #2A2A2A | 8.47 | text | pass | pass |
| Selected row text | `text.primary` #FFFFFF | `surface.selected` #2A2A2A | 14.35 | text | pass | pass |
| Hovered row text | `text.primary` #FFFFFF | `surface.hover` #252525 | 15.33 | text | pass | pass |
| Menu text | `text.primary` #FFFFFF | `surface.elevated` #1F1F1F | 16.48 | text | pass | pass |
| Menu hint | `text.muted` #B3B3B3 | `surface.elevated` #1F1F1F | 7.86 | text | pass | pass |
| Primary button | `action.onPrimary` #121212 | `action.primary` #1ED760 | 9.76 | text | pass | pass |
| Primary button hover | `action.onPrimary` #121212 | `action.primaryHover` #54E087 | 11.05 | text | pass | pass |
| Destructive button | `action.onPrimary` #121212 | `action.destructive` #F3727F | 6.71 | text | pass | no |
| Solid success badge | `action.onPrimary` #121212 | `status.success.icon` #7AC88E | 9.35 | text | pass | pass |
| Solid error badge | `action.onPrimary` #121212 | `status.danger.icon` #F3727F | 6.71 | text | pass | no |
| Ghost button | `action.tertiary` #FFFFFF | `surface.default` #181818 | 17.76 | text | pass | pass |
| Secondary button | `text.primary` #FFFFFF | `action.secondary` #1F1F1F | 16.48 | text | pass | pass |
| Tooltip and toast | `text.inverse` #121212 | `surface.inverse` #FFFFFF | 18.73 | text | pass | pass |
| Success badge / banner | `status.success.fg` #A8DDB5 | `status.success.bg` #0D2B11 | 9.98 | text | pass | pass |
| Warning badge / banner | `status.warning.fg` #FFA42B | `status.warning.bg` #432B0B | 6.67 | text | pass | no |
| Error badge / banner | `status.danger.fg` #F3727F | `status.danger.bg` #4B1515 | 5.31 | text | pass | no |
| Info badge / banner | `status.info.fg` #539DF5 | `status.info.bg` #10304F | 4.82 | text | pass | no |
| Pending badge | `status.pending.fg` #FFDB91 | `status.pending.bg` #654011 | 6.88 | text | pass | no |
| Field error message | `status.danger.fg` #F3727F | `surface.default` #181818 | 6.36 | text | pass | no |
| Inline warning text | `status.warning.fg` #FFA42B | `surface.default` #181818 | 8.96 | text | pass | pass |
| Inline success text | `status.success.fg` #A8DDB5 | `surface.default` #181818 | 11.56 | text | pass | pass |
| AI badge | `feature.ai` #CBCBCB | `feature.aiSubtle` #1F1F1F | 10.16 | text | pass | pass |
| AI label | `feature.ai` #CBCBCB | `surface.default` #181818 | 10.94 | text | pass | pass |
| Analytics badge | `feature.analytics` #CBCBCB | `feature.analyticsSubtle` #1F1F1F | 10.16 | text | pass | pass |
| Premium badge | `feature.premium` #CBCBCB | `feature.premiumSubtle` #1F1F1F | 10.16 | text | pass | pass |
| Premium figure on tint | `feature.premiumStrong` #EEEEEC | `feature.premiumSubtle` #1F1F1F | 14.19 | text | pass | pass |
| Up change pill | `trend.positive` #A8DDB5 | `trend.positiveBg` #0D2B11 | 9.98 | text | pass | pass |
| Down change pill | `trend.negative` #F3727F | `trend.negativeBg` #4B1515 | 5.31 | text | pass | no |
| Sidebar item | `shell.fg` #FFFFFF | `shell.bg` #121212 | 18.73 | text | pass | pass |
| Sidebar active item | `shell.fg` #FFFFFF | `shell.raised` #1F1F1F | 16.48 | text | pass | pass |
| Sidebar idle item | `shell.muted` #B3B3B3 | `shell.bg` #121212 | 8.93 | text | pass | pass |
| Sidebar section label | `shell.label` #B3B3B3 | `shell.bg` #121212 | 8.93 | text | pass | pass |
| Sidebar active rail | `shell.indicator` #1ED760 | `shell.bg` #121212 | 9.76 | ui | pass | n/a |
| Chart tooltip | `chart.tooltipFg` #FFFFFF | `chart.tooltipBg` #252525 | 15.33 | text | pass | pass |
| Tooltip up change | `chart.tooltipUp` #A8DDB5 | `chart.tooltipBg` #252525 | 9.98 | text | pass | pass |
| Tooltip down change | `chart.tooltipDown` #FFBFCB | `chart.tooltipBg` #252525 | 9.90 | text | pass | pass |
| Chart axis labels | `chart.axis` #B3B3B3 | `surface.default` #181818 | 8.47 | text | pass | pass |
| Previous-period line | `chart.previous` #7C7C7C | `surface.default` #181818 | 4.25 | ui | pass | n/a |
| Main chart line | `chart.series1` #1ED760 | `surface.default` #181818 | 9.25 | ui | pass | n/a |
| Green accent text and tile figure | `accent.green` #1ED760 | `surface.default` #181818 | 9.25 | text | pass | pass |
| Green accent text and tile figure | `accent.green` #1ED760 | `surface.canvas` #121212 | 9.76 | text | pass | pass |
| Green accent text and tile figure | `accent.green` #1ED760 | `accent.greenSubtle` #073A19 | 6.72 | text | pass | no |
| Blue accent text and tile figure | `accent.blue` #539DF5 | `surface.default` #181818 | 6.35 | text | pass | no |
| Blue accent text and tile figure | `accent.blue` #539DF5 | `surface.canvas` #121212 | 6.70 | text | pass | no |
| Blue accent text and tile figure | `accent.blue` #539DF5 | `accent.blueSubtle` #10304F | 4.82 | text | pass | no |
| Violet accent text and tile figure | `accent.violet` #B995EF | `surface.default` #181818 | 7.28 | text | pass | pass |
| Violet accent text and tile figure | `accent.violet` #B995EF | `surface.canvas` #121212 | 7.68 | text | pass | pass |
| Violet accent text and tile figure | `accent.violet` #B995EF | `accent.violetSubtle` #301D4D | 6.11 | text | pass | no |
| Amber accent text and tile figure | `accent.amber` #FFA42B | `surface.default` #181818 | 8.96 | text | pass | pass |
| Amber accent text and tile figure | `accent.amber` #FFA42B | `surface.canvas` #121212 | 9.45 | text | pass | pass |
| Amber accent text and tile figure | `accent.amber` #FFA42B | `accent.amberSubtle` #432B0B | 6.67 | text | pass | no |
| Teal accent text and tile figure | `accent.teal` #55B7AE | `surface.default` #181818 | 7.42 | text | pass | pass |
| Teal accent text and tile figure | `accent.teal` #55B7AE | `surface.canvas` #121212 | 7.82 | text | pass | pass |
| Teal accent text and tile figure | `accent.teal` #55B7AE | `accent.tealSubtle` #063631 | 5.55 | text | pass | no |
| Rose accent text and tile figure | `accent.rose` #F99CAD | `surface.default` #181818 | 8.78 | text | pass | pass |
| Rose accent text and tile figure | `accent.rose` #F99CAD | `surface.canvas` #121212 | 9.27 | text | pass | pass |
| Rose accent text and tile figure | `accent.rose` #F99CAD | `accent.roseSubtle` #501A29 | 6.83 | text | pass | no |
| Input and checkbox border | `border.strong` #7C7C7C | `surface.default` #181818 | 4.25 | ui | pass | n/a |
| Input and checkbox border | `border.strong` #7C7C7C | `surface.canvas` #121212 | 4.49 | ui | pass | n/a |
| Focus ring | `action.focusRing` #1ED760 | `surface.default` #181818 | 9.25 | ui | pass | n/a |
| Focus ring | `action.focusRing` #1ED760 | `surface.canvas` #121212 | 9.76 | ui | pass | n/a |
| Invalid input border | `border.error` #F3727F | `surface.default` #181818 | 6.36 | ui | pass | n/a |
| Success icon / dot | `status.success.icon` #7AC88E | `surface.default` #181818 | 8.86 | ui | pass | n/a |
| Warning icon / dot | `status.warning.icon` #FFA42B | `surface.default` #181818 | 8.96 | ui | pass | n/a |
| Error icon / dot | `status.danger.icon` #F3727F | `surface.default` #181818 | 6.36 | ui | pass | n/a |
| Info icon / dot | `status.info.icon` #539DF5 | `surface.default` #181818 | 6.35 | ui | pass | n/a |
| Meaningful icon (ink-400) | `ink.400` #7C7C7C | `surface.default` #181818 | 4.25 | ui | pass | n/a |
| Selected control / toggle | `action.primary` #1ED760 | `surface.default` #181818 | 9.25 | ui | pass | n/a |

## Chart series and colour blindness

Smallest CIE76 ΔE between any two of the six series, simulated with Machado et al. (2009) at full severity. Target ≥ 12.

| Theme | Vision | Smallest ΔE | Closest pair | Result |
| --- | --- | --- | --- | --- |
| light | normal | 37.7 | chart.series1 / chart.series5 | pass |
| light | protanopia | 13.3 | chart.series5 / chart.series6 | pass |
| light | deuteranopia | 14.5 | chart.series2 / chart.series4 | pass |
| light | tritanopia | 12.1 | chart.series1 / chart.series5 | pass |
| dark | normal | 38.7 | chart.series2 / chart.series3 | pass |
| dark | protanopia | 20.3 | chart.series5 / chart.series6 | pass |
| dark | deuteranopia | 19.5 | chart.series3 / chart.series6 | pass |
| dark | tritanopia | 23.3 | chart.series3 / chart.series4 | pass |

## Rules that do not depend on contrast

- Status is never colour alone: every badge has a word, banners have an icon, order stages have a label next to the dot.
- Rose (negative trend) and Red (error) are never in the same chart; Red always comes with an icon.
- The previous period is a dashed line, so it differs from the current one by pattern as well as colour.
- Disabled controls are exempt from contrast but keep a 3:1 border so their shape stays visible.
- Focus: a 2px outline in `action.focusRing` with 2px offset on every focusable element, 3:1 or better against both surfaces in both themes.
