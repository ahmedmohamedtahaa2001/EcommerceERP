# SATURN console — current UI audit (before the redesign)

Date: 2026-12-17. Branch `feature/ui-redesign`, console v1.8.
Method: the console was run locally (API + Vite) against a local demo database
(`saturn_ui`: 19 orders, 75 products, 8 customers; no live store, no live DB).
Screenshots were taken with Playwright at 1440 px and 390 px, signed in as the
owner, English. Code read: `apps/web/src/layout/*`, `components/ui/*`,
`pages/dashboard/*`, `pages/orders/*`, `tailwind.config.ts`, `styles/globals.css`.

## 1. What the console is built with

| Area | Today |
| --- | --- |
| Framework | React 18 + TypeScript + Vite 6, `react-router-dom` 7 (68 routes in `app/router.tsx`) |
| Server state | TanStack Query 5; lists page through `lib/api/pages.ts` (server-side, newest first) |
| Styling | Tailwind 3.4; tokens as CSS variables in `styles/globals.css` mirrored in `tailwind.config.ts` ("Flora.ds") |
| Components | Own kit, `components/ui/` (Button, Input, Select, Card, StatCard, Table, DataTable, Tabs, Modal, Drawer, Toast, Skeleton, EmptyState, ErrorState, StatusPill, Tag, Charts …) |
| Icons | One hand-written set, `layout/icons.tsx` (Lucide-style 24px strokes) — consistent |
| Charts | Hand-written SVG (`components/ui/Charts.tsx`: TrendChart, DonutChart, Sparkline) — no chart library |
| Forms | Plain controlled inputs; pure form helpers per page (`*-form.ts`) with tests |
| i18n | Per-page `i18n.ts` (ar + en), RTL by `dir` on `<html>` |
| Fonts | Nunito Sans (Latin) + Cairo (Arabic) |

The base is sound: one kit, tokens in one place, good empty/error/loading
states on most pages, real permissions checks, live updates. The problems are
mostly composition, hierarchy and shell, not missing components.

## 2. Problems, worst first

1. **The shell dominates the product.** A solid dark-green sidebar (`#003520`)
   with ~50 links in 12 sections, plus a "My work" section that repeats five of
   them. It is the heaviest thing on every screen and pulls the eye away from the
   work. Section labels are all-caps grey on green at low contrast.
2. **No hierarchy on the home screen.** The dashboard stacks nine blocks of equal
   weight: setup checklist (first, even when 6 of 8 are done), "Needs attention
   today", "Needs you now" (4 tiles), Sales overview (4 KPI tiles), Daily sales,
   Top revenue, Orders by stage, two more KPI tiles (Low stock, Orders today) and
   "Orders needing attention". The owner cannot tell in five seconds how the
   business is doing or what to do first. Three blocks answer the same question
   ("what needs me?").
3. **Every page looks the same.** Title → row of four white KPI boxes → white
   table. Same weight, same radius, same shadow. Nothing says "this is the
   number that matters".
4. **The floating sync button covers content.** It is fixed bottom-right (56 px)
   and sits on top of table actions ("Edit" on Customers), the "Connect Bosta"
   button on Integrations and KPI tiles on the dashboard, on desktop and phone.
5. **Crowded, duplicated topbar.** Search box + a separate "Jump to ⌘K" button,
   a "New order" button that repeats the page's own "New order", an unlabeled
   "≡" icon (density toggle) that looks like a second menu button, a round "ع"
   button, bell, and the store domain under the name.
6. **KPI tiles lack context.** Most tiles show a number without a comparison;
   where a sparkline exists it is a single spike, which reads as noise. Empty
   tiles ("$0.00", "0 orders") take the same space as meaningful ones.
7. **Filters read as forms.** On Orders the period tabs, status tiles, search,
   a labelled "Channel" select and a "More filters" button sit on four separate
   rows with misaligned baselines; the active filters are not shown as chips.
8. **Tables waste width and wrap badly.** Products: dates wrap onto two lines,
   "0 units" is red for every draft product (alarm fatigue), names wrap to three
   lines while numeric columns have spare room. Phone numbers use a monospace
   face that looks like code.
9. **Mobile overflows.** At 390 px the dashboard scrolls sideways (23 px; the
   period switch and chart row), KPI tiles stack into a very long page, and the
   sync button covers the first tile.
10. **Rounded, friendly type for a money tool.** Nunito Sans is soft and its
    figures are not as easy to compare in columns as a neo-grotesk with true
    tabular figures.
11. **Inconsistent emphasis.** Links are blue (`info`) in some places and green
    in others; "Open a ticket" and "Integration health" are plain text links
    where buttons are expected.

## 3. What works and must be kept

- Server-side paging with "load older" on Orders (default range: last 3 days,
  then wider) — right for the live store's volume; keep it.
- The order stage grouping (Needs action / Preparing / On the way / Delivered …)
  is a good owner vocabulary.
- Money page's "From orders to profit" waterfall with a source tag per line is
  honest and explainable — keep the content, improve the presentation.
- Permissions-aware rendering, empty states with guidance, error states with
  retry, live updates, compact density, the warehouse "floor" layout.

## 4. Screens reviewed

Dashboard, Orders, Order detail, Products, Product detail, Customers,
Availability, To ship, Delivery, Returns, Money & profit, Analytics,
Integrations, Manufacturing overview, Exceptions, Settings, Team, Reports,
Confirmations, Warehouse — at 1440 px; Dashboard, Orders, Order detail,
Products at 390 px. Console errors seen: one 404 on an order detail
(a timeline/extra resource for a cancelled order; not a UI fault).

Note on the screenshots: the local demo data mixes USD and EGP orders, so some
totals show `$`. That is the data, not the formatter.
