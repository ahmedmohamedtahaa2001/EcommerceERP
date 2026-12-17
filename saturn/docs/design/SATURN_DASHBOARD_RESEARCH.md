# SATURN dashboard and console research

Research notes for the SATURN console redesign (December 2026). The aim is a
console the business owner can read at a glance and act on fast, in English and
Arabic (RTL). Each rule below names its source, so we can check it later.

## Sources

| # | Source | Read? | One-line takeaway |
| --- | --- | --- | --- |
| 1 | NHS Scotland Turas, "Designing a dashboard" — https://www.turasdesignsystem.nhs.scot/design/data-visualisation/data-dashboards/designing-a-dashboard/ | Yes | Build around the user's questions and decisions, not around the data you happen to have; never show a number without context. |
| 2 | USWDS, Data visualizations — https://designsystem.digital.gov/components/data-visualizations/ | Yes | One idea per chart, familiar chart types, never color alone, always a plain-language summary and a text/table equivalent. |
| 3 | USWDS, Table — https://designsystem.digital.gov/components/table/ | Yes (first ~100k chars; guidance section on the page is short) | Caption + scoped headers, sortable headers with `aria-sort` and a live region, sticky header, right-aligned tabular numbers, stacked layout on mobile. |
| 3b | USWDS components index — https://designsystem.digital.gov/components/ | Not fetched separately (time); the table page covered what we need | — |
| 4 | Tableau Blueprint, Visual best practices — https://help.tableau.com/current/blueprint/en-us/bp_visual_best_practices.htm | Yes, via redirect to docs.salesforce.com/tableau/.../bp_visual_best_practices.md | Owners need aggregated KPIs; Z-pattern with the most important item top-left (top-right in RTL); neutral base colors, accent only for meaning. |
| 5 | Michelin Design System, Principles of a dashboard — https://designsystem.michelin.com/data-visualization/design-guidelines/principles-of-a-dashboard | Yes | Grey canvas, white cards, filters in their own panel; label everything so each chart stands alone; no 3D/decoration. |
| 6 | Dashboard Design Patterns — https://dashboarddesignpatterns.github.io/patterns.html | Yes | A vocabulary: numbers, trend arrows, thresholds, sparklines ("signature charts"), detail-on-demand, stratified layout, hierarchical drill-down, update information. |
| 7 | Shopify Polaris — Index table (GitHub source of polaris.shopify.com: `content/components/tables/index-table.mdx`) | Yes. polaris-react.shopify.com now 301-redirects to shopify.dev/docs/api/polaris (web components), which does not carry the old guidance, so the MDX source on GitHub was read instead | Index table for lists of one object type; row click opens detail; bulk actions are verb+noun; paginate above 50; right-align numbers. |
| 8 | Polaris — Index filters (`index-filters.mdx`) | Yes (same route) | Saved views as tabs; promote only 2–3 filters; applied filters as removable pills; announce filter changes. |
| 9 | Polaris — Badge (`badge.mdx`) | Yes | Fixed tone set (info, success, attention, warning, critical) + progress; one or two words, past tense; never invent new labels. |
| 10 | Polaris — Page (`page.mdx`) and Empty state (`empty-state.mdx`) | Yes | One primary action per page; plural object titles; breadcrumbs to parent; prev/next on detail pages; empty states explain and offer one action. |
| 11 | Stripe Dashboard basics — https://docs.stripe.com/dashboard/basics | Yes | Home = performance charts + "needs attention" items, customizable widgets; pinned/recent shortcuts in the sidebar; `?` shows shortcuts. |
| 12 | Stripe Dashboard search — https://docs.stripe.com/dashboard/search | Yes | One global search over every object; IDs jump straight to the object; search terms live in the URL so views can be bookmarked and shared. |
| 13 | Linear display options — https://linear.app/docs/display-options | Yes | Grouping with sticky group headers and counts; display properties (which columns show) are separate from filters; views persist; keyboard shortcuts for display. |
| 13b | Linear views — https://linear.app/docs/views | Failed (404) | Covered by 13. |

## Principles that matter

1. **Design for one named user and their questions.** The owner asks: "How much
   did I make? What is stuck? What needs me today?" Organise around those
   questions, not around the data tables we have. (Turas; Tableau)
2. **Every number needs context.** Show a comparison (previous period, target,
   or trend) and the period it covers. A bare "1,204 orders" is not information.
   (Turas; Dashboard Design Patterns "derived values", "thresholds")
3. **Headline first, detail on demand.** Summary at the top, supporting detail
   below or one click away (stratified layout + hierarchical structure).
   (Turas; DDP; Tableau)
4. **Most important item where the eye lands first.** Top-left in LTR — and
   therefore top-right in Arabic. F/Z scanning. Do not hide key content on the
   trailing side. (Michelin; Tableau)
5. **Neutral base, color only for meaning.** Grey/white structure; one accent;
   status colors (success/warning/critical) reserved for state. One color = one
   meaning across the whole product. (Tableau; Michelin; USWDS)
6. **Show freshness.** "Updated 3 min ago", reporting period, refresh cadence.
   (Turas; DDP "update information")
7. **Plan every state.** Loading, error, zero, no data yet, partial data.
   (Turas; Polaris empty state / index table loading)
8. **One primary action per page.** Everything else is secondary or in a menu.
   (Polaris Page; Polaris Empty state)
9. **Interaction must be discoverable and never required to understand the
   message.** No hover-only information. (USWDS; Turas; Tableau)
10. **Remove what doesn't answer a question; prune after release.** (Turas;
    Michelin "keep it simple")
11. **Consistency over novelty.** Same status labels, same tones, same table
    behaviour on every screen. (Polaris badge "don't invent labels"; Tableau)
12. **Performance is design.** Fewer widgets and queries per screen; load the
    above-the-fold summary first. (Tableau)

## Dashboard patterns

### Layout
- Grey app background, white cards, consistent gutters; filters in a distinct
  bar above the content they control. (Michelin)
- Stratified: row 1 = KPIs, row 2 = "needs attention" + main trend, row 3 =
  breakdowns and tables. (DDP stratified layout; Tableau)
- KPIs are the largest type on the page and bold; section titles lighter so
  they do not compete with data. (Tableau typography)
- Group related widgets with whitespace, not heavy borders. (Tableau; DDP grouped)
- Prefer "screenfit + detail-on-demand" for the owner's home: the summary fits
  one desktop screen; everything else is a click away. (DDP)

### KPI with comparison
- Anatomy: label → big number (with unit/currency) → delta vs previous period
  (arrow + signed % + text like "vs last 7 days") → optional sparkline. (DDP
  numbers, trend arrows, signature charts)
- Delta color carries meaning only together with an arrow and sign, never color
  alone. Note that "up" is not always good (returns, failed deliveries): the
  good/bad judgment must be per metric. (USWDS; DDP thresholds)
- Sparklines show shape only; do not expect precise reading from them. (DDP)
- Each KPI is clickable and drills to the filtered list behind it. (DDP hierarchical)
- Keep to 4–6 KPIs in the top row; more becomes noise. (Turas: remove what
  doesn't support a decision; USWDS 2–3 concepts per visual, by analogy)

### Attention / exception lists
- Stripe's Home surfaces "important notifications like unresolved disputes"
  next to the charts. The owner's equivalent: orders on hold, unconfirmed COD,
  failed deliveries, low stock, sync errors. (Stripe basics)
- Each item: count, short reason, severity badge, one action ("Review 12
  orders"). Zero state is a calm positive line ("Nothing waiting"), not an
  empty box. (Polaris badge tones; Turas zero states)
- Order by urgency, cap at ~5 rows, link to the full filtered list.

### Drill-down
- Hierarchical: Home KPI → filtered list → record detail. The filter that got
  you there must show as an applied pill so the user knows why they see these
  rows. (DDP hierarchical; Polaris index filters)
- Breadcrumbs back to the parent; detail pages have prev/next. (Polaris Page)

### Filters and date range
- One date-range control at page level, stated scope ("applies to the whole
  page"). Presets: Today, Yesterday, Last 7 days, Last 30 days, This month,
  Custom. Show the active range in words. (Turas filter guidance)
- Show which filters are active, the defaults, and a Clear/Reset. (Turas)
- Filters live in the URL so a view is bookmarkable and shareable. (Stripe search)
- Only offer filters that answer real questions. (Turas; Polaris "2–3 promoted")

### Information density
- Owner home: low density, big numbers, few widgets. Operational lists
  (orders, stock): higher density, compact rows, more columns. (Tableau: match
  detail to audience)
- Let the user choose visible columns separately from filtering — Linear's
  "display properties" vs filters. (Linear)
- Grouping with counts in sticky group headers is a good density tool for
  status-heavy lists. (Linear)

## Table and list patterns

- **Index table vs data table.** Lists of one object type that you open or act
  on (orders, products, customers, shipments) = index table. Comparing numbers
  (profit by governorate, product sales) = data table. (Polaris index table)
- **Row click → detail.** The whole row navigates to the record; keep a real
  link in the primary cell so open-in-new-tab and keyboard work. Inner controls
  (checkbox, buttons) must not trigger the row. (Polaris)
- **Selection and bulk actions.** Checkbox column; shift-click range select;
  bulk bar appears on selection with verb+noun actions ("Confirm orders",
  "Print labels"); allow "select all N matching" across pages. Hide bulk
  actions on very small screens only if not essential. (Polaris)
- **Saved views as tabs** above the table: All, Needs confirmation, On hold,
  Ready to ship, Shipped, Returned. Each tab is a saved filter+sort. (Polaris
  index filters)
- **Search + 2–3 promoted filters + "More filters".** Applied filters render as
  removable pills, grouped by category; add context to ambiguous values ("Risk:
  low"). Announce filter changes to screen readers. (Polaris index filters)
- **Sort** from header clicks or a sort menu; mark the sorted column with
  `aria-sort`; announce changes in a polite live region. (USWDS table)
- **Sticky header** for long lists; sticky first column if the table scrolls
  sideways. (USWDS table)
- **Numbers:** right-aligned (in LTR; follow logical "end" alignment in RTL),
  tabular figures so digits line up, currency formatted consistently. (USWDS;
  Polaris)
- **Pagination** above ~50 rows; show "Showing 1–50 of 1,204"; keep page and
  filters in the URL. (Polaris; Stripe)
- **Mobile:** stacked rows/cards with each value labelled (`data-label`), or
  horizontal scroll with a focusable container (`tabindex="0"`). (USWDS)
- **Loading:** skeleton rows matching the final layout; **empty:** explain and
  offer one action; **no results for filters:** say so and offer "Clear
  filters" (different from the "no data yet" empty state). (Polaris)
- **Headings:** plural object name, and say when the table is a subset ("Orders
  on hold", not "Orders"). (Polaris)
- **Accessibility:** `<caption>` (can be visually hidden), `th scope="col"`,
  row headers for the primary cell. (USWDS)

## Chart guidance

| Question the owner asks | Chart | Source |
| --- | --- | --- |
| How is revenue/orders trending? | Line (or column for daily counts) over time, with previous period as a lighter/dashed line | USWDS; Tableau |
| Which products/governorates sell or earn most? | Horizontal bar, sorted, labelled values | USWDS; Tableau |
| Am I at target? | Bullet chart or progress bar with target mark | Tableau; DDP gauges |
| How does the order pipeline split by status? | Single stacked bar or a simple counts row — only if the total matters | USWDS (stacked only when the total is meaningful) |
| Where do deliveries fail? (governorate) | Sorted bar first; map only as a secondary view (area map for rates) | Tableau |
| Exact values to look up | Table, optionally with inline bars/sparklines | DDP tables |

Rules:
- One idea per chart, 2–3 concepts max; titles say subject and period
  ("Net revenue, last 30 days"). A subtitle can state the takeaway. (USWDS;
  Tableau question-style titles)
- Single color for a single measure; categorical palette only when categories
  differ; never reuse a color for two meanings. Distinguish series with dashes
  or markers, not only hue. (USWDS)
- Axes labelled with text values; bar axes start at zero; note any axis break.
  (USWDS; Michelin)
- No 3D, no decorative gradients, no animation that delays reading; no pie with
  many slices. (Michelin)
- Tooltips add detail but never hold the only copy of key information. (USWDS;
  Turas)
- Every chart has a plain-language summary and a data table equivalent (visible
  toggle "View as table" or visually hidden), with the SVG `aria-hidden` when
  the table is the equivalent. (USWDS)
- No decorative charts: if a chart answers no question on the list above, cut it.
  (Turas; Michelin)
- RTL: time axes in Arabic can stay left-to-right (time flowing left→right is
  common in Arabic business software) but must be consistent across the app;
  labels, legends and numbers must render correctly in Arabic. (Our decision;
  not from the sources — validate with the owner.)

## Accessibility rules for dashboards (WCAG 2.2 AA)

- **Contrast:** text 4.5:1 (3:1 for large text); chart marks, focus rings,
  and UI component borders 3:1 against their background (1.4.3, 1.4.11).
- **Not color alone (1.4.1):** status badges have text; deltas have arrow +
  sign; chart series have labels/markers/dashes. (USWDS; Polaris badge)
- **Text alternatives (1.1.1):** chart summary + table; icons-only buttons
  have accessible names. (USWDS)
- **Keyboard (2.1.1, 2.4.7, 2.4.11 focus not obscured):** every filter, tab,
  row link, bulk action and drawer works with keyboard; visible focus; sticky
  headers/bars must not cover the focused element. (Turas; Polaris)
- **No hover-only content (1.4.13):** tooltips dismissible, hoverable,
  persistent; key data not only in tooltips. (USWDS; Turas)
- **Status messages (4.1.3):** filter results, sort changes, saves and errors
  announced via polite live regions. (USWDS table; Polaris filters)
- **Reflow and zoom (1.4.10, 1.4.4):** usable at 320 px wide and 200% zoom;
  tables scroll in a focusable container or stack. (Turas; USWDS)
- **Target size (2.5.8):** interactive targets at least 24×24 px — matters for
  row checkboxes and icon buttons in dense tables.
- **Tables:** caption, scoped headers, `aria-sort`. (USWDS)
- **Reduced motion:** respect `prefers-reduced-motion` for count-up numbers,
  chart animation, drawers.
- **Language/direction:** correct `lang` and `dir` on the root; mixed
  Arabic/Latin strings (SKUs, order numbers) wrapped so they don't reorder.

## Common mistakes to avoid

1. Designing for "everyone" — one screen trying to serve owner, packer and
   support agent. (Turas)
2. Numbers with no comparison, period or freshness. (Turas)
3. Too many KPIs and charts on Home; charts chosen for looks. (Turas; Michelin)
4. Color as the only signal; red/green with no text or arrow. (USWDS)
5. Inventing new status words per screen instead of one shared vocabulary.
   (Polaris badge)
6. Several equal-weight primary buttons on a page. (Polaris Page)
7. Filters that are invisible once applied, or with no reset. (Turas)
8. Hover-only details; tiny click targets in dense tables. (USWDS; WCAG 2.5.8)
9. Empty states that are blank boxes, or that make the user feel at fault.
   (Polaris empty state)
10. Same empty state for "no data yet" and "your filters hide everything".
11. Mixed layout patterns across pages; heavy borders and grid lines instead of
    whitespace. (Michelin; Tableau)
12. Decoration: 3D, gradients, shadows on every card, long count-up animations.
    (Michelin)
13. Losing filters/page on back navigation because state is not in the URL.
    (Stripe)
14. Shipping once and never pruning. (Turas)

## How this applies to SATURN

Existing building blocks in `apps/web/src/components/ui/` (StatCard, DataTable,
ActiveFilters, StatusPill/Badge, Drawer, EmptyState, Skeleton, Charts,
StaleDataNotice, Pagination, Tabs) map directly onto the patterns above; the
work is mostly making them consistent and applying them everywhere.

### Owner's home screen (`pages/dashboard`)
- Header: greeting is optional; the **date-range control** (Today / 7d / 30d /
  This month / Custom) and **"Updated N min ago · Shopify synced"** are not.
- Row 1, 4–6 KPIs, each with delta vs previous period and sparkline: Net
  revenue (EGP), Orders, Net profit, Delivered rate (or Return rate), COD
  outstanding with courier, Average order value. Each clicks through to the
  filtered list/report.
- Row 2 left (start side): **Needs your attention** — orders awaiting COD
  confirmation, orders on hold/exceptions, failed deliveries to act on, low or
  out-of-stock SKUs, Shopify/Bosta sync errors. Count + one action each; calm
  "all clear" state.
- Row 2 other side: revenue/profit trend line with previous period dashed.
- Row 3: top products (sorted bar with values), orders by governorate or
  delivery success by governorate (sorted bar), and a short recent-orders list.
- Manufacturing block only when the org uses it (personalization, DDP).

### Orders list (`pages/orders`)
- Index table. Saved-view tabs mapped to the order state machine: All, To
  confirm, On hold, Ready to ship, Shipped, Delivered, Returned/Failed.
- Search (order number, phone, customer name) + promoted filters: date,
  governorate, payment (COD/paid). More filters in a sheet. Applied filters as
  pills; everything in the URL.
- Columns: Shopify order # + placed time (primary link), customer, governorate,
  total (right/end-aligned, tabular), payment badge, fulfilment/delivery badge,
  check flags (address/phone/stock) as small icons with text labels.
- Bulk: Confirm orders, Put on hold, Create shipments, Print labels, Export.
- Sticky header; 50 per page with "of N"; skeleton rows; "no results — clear
  filters" vs "no orders yet".

### Order detail
- Page title = order number + status badges (title metadata); one primary
  action that depends on status (Confirm / Ship / Mark delivered); others in a
  menu. Prev/next order. Breadcrumb back to the list *with filters kept*.
- Two columns: main (items, money breakdown that matches Shopify, timeline),
  side (customer, address with edit, delivery/Bosta tracking, risk/check flags).
- Show the "sent to Shopify / waiting in queue" state of any edit.
- Consider a drawer "peek" from the list for quick checks (Linear/Stripe
  pattern) while keeping the full page.

### Products (`pages/products`)
- Index table with thumbnail, title, SKU count, stock (sum, with low-stock
  badge), price, cost, margin %. Views: Active, Draft, Archived, Shopify-order-only
  placeholders. Bulk: edit costs, archive, export.
- Product detail: sales trend sparkline, per-variant stock by location.

### Inventory and warehouses (`pages/inventory`, `pages/warehouse`)
- Data-table density; columns: SKU, location, on hand, reserved, available,
  reorder point. Low / out-of-stock as warning / critical badges with text.
- Group by location with sticky group headers and counts (Linear).
- Movements ledger as a time-ordered list with clear signs (+/−) and reasons.

### Shipping and COD (`pages/shipping`, `pages/delivery`, `pages/finance`)
- KPIs: shipments in transit, delivered rate, failed deliveries, COD collected
  vs outstanding, next settlement.
- Failed deliveries is an attention list with the action (reattempt / return /
  call customer).
- COD reconciliation table: expected vs received vs difference, difference
  flagged with text and color.

### Integrations health (`pages/integrations`, `pages/system`)
- One status card per connection (Shopify, Bosta, n8n): status badge with
  text ("Connected", "Degraded", "Failed"), last successful sync time, items
  waiting in the pending-writes queue, last error in plain words, and a single
  action ("Sync now" / "View errors").
- Sync step list (edits → products → costs → orders → customers →
  order-status → stock → deliveries) as a timeline with per-step result.
- Surface a short summary on Home only when something is wrong.

### App-wide
- One shared status vocabulary and tone map (success / info / attention /
  warning / critical / neutral) in `StatusPill`, used for every order,
  shipment, stock and sync state, in both languages.
- Global search (orders by number/phone, customers, products by SKU) with a
  keyboard shortcut; `?` lists shortcuts. (Stripe)
- Sidebar grouped by job (Sell, Fulfil, Stock, Money, Customers, Make,
  Settings), with pinned/recent shortcuts. (Stripe)
- Logical CSS properties (`margin-inline-start`, `text-align: end`) so the same
  layout mirrors correctly in Arabic.
