# SATURN redesign plan and status

Branch `feature/ui-redesign` (local, not pushed). Front end only: no API,
contract, database or permission changes. Inputs: `SATURN_CURRENT_UI_AUDIT.md`
(problems), `SATURN_DASHBOARD_RESEARCH.md` (what good ops consoles do),
`SATURN_USER_JOURNEYS.md` (what each screen is for), `SATURN_DESIGN_SYSTEM.md`
(the rules).

## Principles

1. Show what needs the owner first, then how the business is doing, then detail.
2. One way to do each thing (one search, one attention list, one sync control).
3. Colour = status. Brand green for actions and links, gold only as accent.
4. Real data only; say where each number comes from and what is missing.
5. Same structure on every page: header → key figures → filters → list.

## Batches

| # | Batch | Status |
| --- | --- | --- |
| 1 | Research and audit (3 docs) | done |
| 2 | Tokens: colour, Inter + Plex Arabic, weights, radii, hairline depth, motion, reduced motion | done |
| 3 | Shell: dark sidebar regrouped 12 → 10 sections; top bar with one search, sync chip (replaces floating button), avatar menu with density | done |
| 4 | Components: PageHeader, StatCard (honest sparklines), Table, Tabs, Segmented, Tag, StatusPill, Modal, Drawer, EmptyState, Skeleton, IconButton | done |
| 5 | Dashboard: "Needs your attention" list (real counts, each row links to the filtered list), sales overview with one period control, orders-by-stage bar, compact setup checklist | done |
| 6 | Modules: Orders (tabs, toolbar, phone cards), Products (muted drafts, truncation), Order detail (no false error on cancelled orders), Money (real profit first, missing-cost warning beside it), Integrations (status and actions first, credentials behind "Connection details"), Analytics (page header, lighter headings); links green everywhere; zebra rows removed | done |
| 7 | QA: lint, typecheck, unit tests; screenshots at 1920/1440/1280/768/390, EN and AR | done (see final report) |

## Deliberately kept

- Orders default range of 3 days (needed for live store volume) and server paging.
- All routes, permissions, filters, bulk actions and API calls.
- The dark green identity (refined, not replaced).

## Next (not done in this pass)

- Card layouts on phones for the other long tables (products, customers, stock).
- A dark theme (tokens are ready for it; no screens tested).
- Per-page review of the manufacturing floor screens with real factory data.
- Tablet: the full sidebar shows from 768px; an icon-only default for 768–1024px may suit tablets better.
