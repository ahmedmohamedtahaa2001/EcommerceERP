# SATURN design system — v2 "Graphite & Jade"

One design system: CSS variables in `apps/web/src/styles/globals.css`,
mirrored in `apps/web/tailwind.config.ts`, components in
`apps/web/src/components/ui/`. Directions explored: `SATURN_VISUAL_DIRECTIONS.md`.

Personality: calm, financial-grade, warm. A graphite shell and stone canvas
so the brand jade means "action" or "money in", amber only for the Saturn
ring and attention. Built for hours of daily use in English and Arabic.

## 1. Colour (HEX)

| Role | Token / class | HEX |
| --- | --- | --- |
| Canvas (primary background) | `bg` | #F3F2EE |
| Sunken / secondary background | `ink-100` | #EEEDE8 |
| Content surface | `surface` | #FFFFFF |
| Elevated surface | `surface` + `shadow-md`/`lg` | #FFFFFF |
| Sidebar | `shell` | #14171A (raised #1E2226) |
| Text primary | `ink-900` | #16191B |
| Text secondary | `ink-600` / `ink-700` | #50565B / #3A3F43 |
| Text muted (lowest allowed) | `ink-500` | #62686D (5.1:1 on canvas) |
| Decorative only | `ink-400` | #9DA2A6 |
| Border / divider | `ink-200` / `ink-300` | #E3E1DB / #D3D1CA |
| Brand (jade) | `primary` | #0E6E55 (6.2:1 on white) |
| Brand hover / active | `primary-dark` / `primary-darkest` | #0A5643 / #073F31 |
| Brand tint (selected rows, chips) | `primary-lightest` | #E4F1EC |
| Focus | `primary` ring, 2px outline / `shadow-ring` | #0E6E55 @ 22–35% |
| Accent (amber, fills only) | `secondary` | #C8913A |
| Success | `success` / light / dark | #2E7D3A / #E5F2E4 / #1E5A28 |
| Warning | `warning` / light / dark | #B7791F / #FBF0DC / #8C5D12 (text) |
| Error | `alert` / light / dark | #B3261E / #FBE8E6 / #8E1F18 |
| Information | `info` / light / dark | #3B6EA5 / #E4EDF7 / #2A527F |
| Sidebar text / active rail | white @70% / `#3FB48E` | |

Charts: `--chart-1` #0E6E55 (current period), `--chart-prev` #A3ACB2 (previous
period, dashed, no fill), then #4F7CAC, #C8913A, #8E5A86, #B9A27A, #5E8C7A, one
hue per series, never a ramp. Gridlines dashed `ink-200`, axis text `ink-500`.

Order stages: needs action = warning, preparing = info blue, on the way =
plum, delivered = jade, cancelled = grey, returned = error.

Rules: amber and warning never as body text on light surfaces (use
`warning-dark`). Status is always a word plus colour (dot, pill or icon).

## 2. Type

Inter (variable) + IBM Plex Sans Arabic; body 14/22. Weights 400 / 500 /
580 semibold / 640. Figures use `.figure` (tabular, -0.025em; 0 in Arabic).
Arabic never gets negative tracking or uppercase.

| Class | Size | Use |
| --- | --- | --- |
| `.eyebrow` | 12, caps +0.06em (Arabic 13, plain) | panel context labels |
| `text-caption` / `text-small` | 12 / 13 | meta, labels |
| `text-body2` / `text-body1` | 14 / 16 | text, panel titles |
| `text-heading4` | 28 | page titles, KPI figures |
| `text-display` | 40 | the one focal figure per page |

## 3. Grid, space, surfaces

- 12-column grid, 20px gutters (`gap-5`), max width 90rem, page padding 16/24/32.
- 4px spacing scale; panels pad 20–24px.
- Radius: 6 chips, 8 controls (`rounded-lg` on buttons/inputs), 12 panels, 14 hero.
- Surface tiers (`Card variant`): `panel` (hairline + 1px contact shadow),
  `hero` (focal panel, faint long shadow, dotted `hero-surface` header),
  `sunken` (stone fill, secondary info), `alert` (amber rail at inline start).
- `.kpi-strip`: supporting figures share one surface split by hairlines.
- `.panel-embed`: a list screen's toolbar and table read as one panel.

## 4. Components

AreaChart (current vs previous, crosshair, tooltip with both values and the
change, keyboard, click to drill into that day), StatCard (figure, delta pill,
visible comparison text, full-width sparkline), Segmented (sliding thumb),
Tabs (sliding underline), Table (sticky translucent header, jade-tint hover),
Skeleton (shimmer), Card/CardHeader, AnimatedNumber, Select (custom chevron).

## 5. Motion

| What | Duration | Curve |
| --- | --- | --- |
| Panel rise on first paint (`.rise`, `--i` stagger 55ms) | 420ms | (0.2,0.8,0.2,1) |
| Nav rail, segmented thumb, tab underline | 300ms | (0.4,0,0.2,1) |
| Chart line draw / area grow | 900 / 700ms | same |
| Menus, tooltips, dialogs (`pop`) | 160ms | (0.2,0.8,0.2,1) |
| Hover lift / press scale 0.98 | 140–220ms | ease-out |
| Number count-up | 450ms | ease-out cubic |

All motion uses transform/opacity/stroke only and is switched off by
`prefers-reduced-motion`.
