# SATURN design system

The console's look, written down so new screens match it. There is **one**
design system: tokens in `apps/web/src/styles/globals.css` (CSS variables),
mirrored in `apps/web/tailwind.config.ts`, and the components in
`apps/web/src/components/ui/`. Do not add a second one.

Direction in one line: **calm, dense, honest.** A quiet frame (dark green
sidebar, warm off-white page, white cards with hairline borders) so the data
is the loudest thing on screen. Colour means status, never decoration.

## 1. Colour

| Role | Token / class | Value | Use |
| --- | --- | --- | --- |
| Brand | `primary` | #006b3f | primary buttons, links, selected state, progress |
| Brand tint | `primary-lightest` | #e8f3ed | selected rows/options, soft highlights |
| Accent | `secondary` | #c5a34d | only the active-nav bar and the logo. Never as a fill for data |
| Shell | `shell` | #0c2a1e | sidebar background |
| Page | `bg` | #f6f6f3 | page background |
| Surface | `surface` | #ffffff | cards, tables, dialogs |
| Ink scale | `ink-100` … `ink-900` | #f2f3f0 … #14201a | text (900 main, 600 secondary, 500 meta), borders (200/300), fills (100) |
| Success | `success` / `-light` / `-dark` | #2e7d32 | done, paid, delivered |
| Warning | `warning` / `-light` / `-dark` | #f9a825, bg #fcf0d4 | needs attention soon |
| Alert | `alert` / `-light` / `-dark` | #c62828, bg #fbe6e4 | urgent, failed, losing money |
| Info | `info` | #1565c0 | neutral status only (e.g. "preparing"). **Not for links** |

Rules
- Links are `text-primary` (green), never `text-info`.
- Status is never colour alone: every coloured chip has a word, and urgency
  rows carry sr-only "Urgent"/"Soon" text.
- Warning text on light backgrounds uses `warning-dark`, not `warning` (contrast).
- Red only when something is wrong *now*. A draft product with no stock is
  muted grey, not red.

## 2. Type

- **Inter** (variable) for Latin, **IBM Plex Sans Arabic** for Arabic. In
  Arabic (`html[lang=ar]`) Plex comes first with line-height 1.6.
- Body 14px. Numbers are tabular everywhere in tables (`td` gets `tnum`) and via
  `.tabular-nums`. `font-mono` is Inter with tabular, slashed-zero numerals for order
  numbers and phones. Real code uses `font-code`.
- Weights: 400 body, 500 `medium` (labels, tabs), 580 `semibold` (titles,
  key numbers), 640 `bold` (rare). Avoid `font-bold` on headings.

| Class | Size | Used for |
| --- | --- | --- |
| `text-caption` | 12/16 | meta, table headers, hints |
| `text-small` | 13/18 | sidebar, breadcrumbs, KPI labels, segmented options |
| `text-body2` | 14/20 | default text |
| `text-body1` | 16/24 | emphasised single values |
| `text-subtitle1` | 20/28 | card titles (`font-semibold`) |
| `text-heading5` | 24/32 | page titles on desktop, KPI values |

## 3. Space, shape, depth

- 4px grid. Cards use `p-5` (`p-4` dense); page gutters `px-4 sm:px-6 lg:px-8`.
- Content width `max-w-wide` (90rem); text-heavy pages `max-w-content` (80rem).
- Radius: `rounded-sm` chips, `rounded-md` (8px) controls, `rounded-lg` cards.
- Depth is **borders, not shadows**: `shadow-sm` is a 1px hairline ring. Real
  elevation (`shadow-md`/`lg`) only for things that float: menus, dialogs,
  the selected segmented option.

## 4. Layout

- **Sidebar** (`layout/Sidebar.tsx`): dark `bg-shell`, 10 sections in
  sentence case, items h-9, active item lighter fill and a 2px gold bar at the
  inline start. Collapses to icons; on phones it is a drawer.
- **Top bar** (`layout/Topbar.tsx`, h-14): menu toggle, one search box
  (opens the ⌘K palette; order numbers and phones search orders first),
  sync status chip, the page's primary quick action, language, notifications,
  avatar menu (account, density, store, sign out).
- **Page header** (`PageHeader`): optional eyebrow, title, one-line
  description, actions on the end side. One primary button per page at most.

## 5. Components (in `components/ui`)

| Component | Notes |
| --- | --- |
| `Button` / `IconButton` | primary, outlined, ghost; h-10; IconButton always has an aria-label |
| `Card` | white, hairline border, `rounded-lg` |
| `StatCard` | label, value, optional hint and delta. Sparkline only when `isTrend()` (≥7 points, ≥3 non-zero) so flat noise isn't drawn. Tone colours the icon only |
| `Table` (+ `THead`, `TH`, `TD`, `TR`) | sentence-case grey header, no zebra, hover tint; wrap with `overflow-x-auto`. Lists people use on phones also get a card layout (see Orders) |
| `Tabs` | underline tabs with optional count chips |
| `Segmented` (Charts.tsx) | period / metric switches; scrolls horizontally rather than overflowing |
| `TrendChart`, `Sparkline` | hand-built SVG; only real data, weekly buckets for 90 days |
| `Tag`, `StatusPill` | small chips, word + colour |
| `Modal`, `Drawer`, `ConfirmDialog` | fade + pop/slide; drawer slides from the inline end (RTL aware) |
| `EmptyState`, `ErrorState`, `Skeleton`, `StaleDataNotice` | every query has loading, empty and error states |
| `SearchBar`, `Input`, `Select`, `Checkbox` | h-10 controls, visible labels or `aria-label` |

## 6. Motion

`--saturn-fast` 120ms, `--saturn-base` 180ms, one ease. Used for fades, menu
pops and drawers only. `prefers-reduced-motion` turns all animation and
transition off globally.

## 7. Accessibility (WCAG 2.2 AA)

- Text contrast ≥ 4.5:1 (ink-500 on white is the lowest text colour allowed).
- Visible focus ring on every interactive element; hit targets ≥ 24px, main
  controls 36–40px.
- Nothing only on hover: truncated names carry a `title` *and* the full name on
  the detail page; actions are visible buttons.
- RTL: use logical properties (`ms-`, `pe-`, `start-`), mirror chevrons with
  `rtl:-scale-x-100`, wrap LTR values (money, phones, SKUs) in `<bdi>` or `dir="ltr"`.
- Numbers in Arabic use `formatNumber` (Arabic-Indic digits); never print a raw
  number next to translated text.

## 8. Data honesty

No invented numbers, no decorative charts. Every KPI says what it counts and over
what period; estimates are marked (e.g. `*` estimated courier fees); missing
inputs (product costs) are called out next to the number they distort.
