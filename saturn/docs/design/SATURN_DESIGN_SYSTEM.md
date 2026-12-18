# SATURN design system — v3 colour system on the v2 layout

One design system. Colours come from `apps/web/src/design-system/` (the
single source), generated into `apps/web/src/styles/tokens.css` and exposed
through `apps/web/tailwind.config.ts`. Components live in
`apps/web/src/components/ui/`. Directions explored: `SATURN_VISUAL_DIRECTIONS.md`.

Personality: calm, financial-grade, warm. Neutrals carry the screen, brand
green means "action" or "money in", and gold is kept for premium accents and
the Saturn ring. Built for hours of daily use in English and Arabic, in a
light and a dark theme.

## 1. Colour

The full rules live in three documents:

- `COLOR_USAGE_GUIDE.md`: what each family and token is for, the rules, the
  states, charts, and how to add a token.
- `COLOR_TOKEN_REFERENCE.md`: every primitive, semantic and component token
  with its light and dark value (generated).
- `COLOR_ACCESSIBILITY_AUDIT.md`: contrast for every real pair in both themes,
  and the colour-blindness check for charts (generated). 156 of 156 pairs pass AA.

### Families

There are 12 families × 10 shades (50–900), 120 primitives in all:

- **Brand:** Primary Green, Premium Gold.
- **Functional:**
  - Botanical Teal (operational data);
  - Sky Blue (information);
  - Indigo (analytics);
  - Violet (AI and automation);
  - Rose (negative trends);
  - Red (errors);
  - Amber (warning and pending);
  - Success Green.
- **Neutral:** Warm Neutral (light UI), Deep Neutral (text and dark UI).

### Key semantic values

| Role | Class | Light | Dark |
| --- | --- | --- | --- |
| Canvas | `bg` | #F5F5F3 | #20201F |
| Panel | `surface` | #FFFFFF | #2D2D2D |
| Menu / dialog | `surface-elevated` | #FFFFFF | #383835 |
| Sidebar | `shell` | #151515 | #151515 |
| Text primary | `ink-900` | #151515 | #E8E8E5 |
| Text muted | `ink-500` | #6B6B6B | #AFAFAA |
| Divider / border | `ink-200` / `ink-300` | #E0E0DE / #D0D0CC | #383835 / #4A4A4A |
| Input border (3:1) | `line-strong` | #8E8E8C | #94948F |
| Brand / focus | `primary` | #006B3F | #4DBB88 |
| Text on brand | `on-accent` | #FFFFFF | #151515 |
| Selected tint | `primary-lightest` | #E6F5EF | #002518 |
| Premium accent | `secondary` / `premium-accent` | #C5A34D | #C5A34D |
| Success (icon / text / tint) | `success` / `-dark` / `-light` | #246A2A / #1C5622 / #ECF8EF | #7AC88E / #A8DDB5 / #0D2B11 |
| Warning | `warning` / `-dark` / `-light` | #AF711B / #895716 / #FFF8E8 | #F9C365 / #FFDB91 / #432B0B |
| Error | `alert` / `-dark` / `-light` | #B83232 / #922727 / #FFF0EF | #F58E85 / #FFB8B2 / #4B1515 |
| Information | `info` / `-dark` / `-light` | #246FB5 / #1B5891 / #EFF7FF | #8BC2F7 / #B6D9FF / #10304F |
| AI | `ai` / `ai-light` | #6C43A9 / #F6F0FF | #B995EF / #301D4D |

Charts use `chart-1` … `chart-6` in this order:
1. green;
2. sky blue;
3. gold;
4. violet;
5. teal;
6. rose.

The shades were chosen so the series stay apart for colour-blind readers.
The previous period is `chart-prev`, always dashed.

Order stages:
- needs action: warning;
- preparing: info blue;
- on the way: violet (`chart-4`);
- delivered: brand green;
- cancelled: grey;
- returned: error.

Rules:
- Gold and Amber are never body text below shade 700.
- Status is always a word plus a colour (dot, pill or icon).
- Rose (trend) and Red (error) never share a chart.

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
  `sunken` (warm-neutral fill, secondary info), `alert` (warning rail at inline start).
- `.kpi-strip`: supporting figures share one surface split by hairlines.
- `.panel-embed`: a list screen's toolbar and table read as one panel.

## 4. Components

AreaChart (current vs previous, crosshair, tooltip with both values and the
change, keyboard, click to drill into that day), StatCard (figure, delta pill,
visible comparison text, full-width sparkline), Segmented (sliding thumb),
Tabs (sliding underline), Table (sticky translucent header, brand-tint hover),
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
