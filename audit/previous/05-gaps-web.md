# Gaps: ops-hub web (apps/web/src)

All paths are relative to `ops-hub/apps/web/src`. Items marked `unverified` could not be fully confirmed from static reading.

Counts: **critical 2, high 3, medium 5, low 4** (14 gaps).

## Critical

| # | Feature | Path | Line | Severity | Gap | Fix |
|---|---|---|---|---|---|---|
| 1 | reports | `pages/reports/ReportsPage.tsx` | 81, 89, 97, 105, 117, 217 | critical | JSX attribute quoting is broken: `className="... dir="ltr""` puts `dir` inside the class string and closes the attribute early. The file fails to compile. Routed at `/reports` (`app/router.tsx:198`), so the build fails. | Change each to `className="... "` followed by a separate `dir="ltr"` attribute, e.g. `<p className="mt-1 text-h3 font-bold text-ink-900" dir="ltr">`. |
| 2 | reports | `pages/reports/ReportsPage.tsx` | 47-50, 59 (missing imports; import block 6-19) | critical | `Breadcrumbs` (used at 47 and 50) and `Input` (used at 59) are not imported. Both are exported from `components/ui/index.ts`. `useToast` is imported at line 18 but never used. | Add `Breadcrumbs` and `Input` to the `../../components/ui` import list, and remove the unused `useToast` import. |

## High

| # | Feature | Path | Line | Severity | Gap | Fix |
|---|---|---|---|---|---|---|
| 3 | auth | `lib/auth/store.ts` | 29, 48, 52 | high | The bearer token is stored in `localStorage` under `ops-hub.session`. Any XSS can read it. The storage choice is documented in `apps/web/UI_PLAN.md:13`, so it is a known decision, not an oversight. | Move the session to an httpOnly cookie set by the API, or add a strict CSP and a short token lifetime. Record the accepted risk in UI_PLAN. |
| 4 | error handling (multiple) | see list below | see list below | high | Queries with no error branch in the file. Blank or stale UI on failure. | Render `ErrorState` on `isError`, as `ReportsPage` does at lines 129-134. `unverified`: the check is by grep for `isError` or `.error` in the file. A child component may render the error. Confirm per page. |
| 5 | test coverage (all routed pages) | `pages/*/**.tsx` | n/a | high | No routed page component has a test. Every test file covers pure helpers. Feature folders with zero tests: agents, analytics, auth, dashboard, delivery, exceptions, exports, leads, performance, returns, shared, system, tracking, warehouse. Mutation-heavy pages (exceptions, returns, warehouse, leads, delivery) carry the most risk. | Add component tests for the mutation flows, starting with `exceptions/ExceptionsPage.tsx`, `returns/ReturnsPage.tsx` and `warehouse/WarehousePage.tsx`. |

Gap 4 detail (queries with no `isError` or `.error` reference in the file, per `useQuery(` line):

- `pages/dashboard/DashboardKpis.tsx` 118, 123, 128
- `pages/inventory/PutawayModal.tsx` 36, 41, 46
- `pages/inventory/AdjustmentsPage.tsx` 52, 57, 63
- `pages/inventory/TransfersPage.tsx` 45, 51
- `pages/inventory/ReservationsPage.tsx` 44
- `pages/delivery/DeliveryPage.tsx` 29
- `pages/returns/ReturnsPage.tsx` 41, 46, 63
- `pages/orders/ValidateOrderDialog.tsx` 34
- `pages/orders/OrderShippingCard.tsx` 34, 98
- `pages/orders/NewOrderPage.tsx` 183, 313, 314
- `pages/warehouse/WarehousePage.tsx` 59
- `pages/performance/PerformancePage.tsx` 17, 18
- `pages/leads/LeadsPage.tsx` 33, 34
- `pages/admin/ApiKeysPage.tsx` 167
- `layout/Topbar.tsx` 27

Mutations are not in this list. Every page that calls `useMutation` also passes `onError`, so mutation error handling is covered by a static check (the count of `onError` matches `useMutation(` in each file, except `warehouse/WarehousePage.tsx`, which has 4 mutations and 5 `onError` references).

## Medium

| # | Feature | Path | Line | Severity | Gap | Fix |
|---|---|---|---|---|---|---|
| 6 | shared (api) | `lib/api/client.ts` | 135 | medium | `JSON.parse(text)` is unguarded. A 2xx response with a non-JSON body throws a raw `SyntaxError` to callers. By contrast, `parseProblem` wraps its own parse in try/catch. | Wrap the parse in try/catch and throw an `ApiError` with a clear title, e.g. "Invalid server response". |
| 7 | config | `lib/api/client.ts` | 40 | medium | `import.meta.env.VITE_API_URL` is read but absent from `ops-hub/.env.example` (it contains only `DATABASE_URL` and `REDIS_URL`), and absent from the READMEs. It is documented only in `apps/web/UI_PLAN.md`. | Add `VITE_API_URL=` (empty for same-origin proxy) to `ops-hub/.env.example` and a line in the web README. |
| 8 | structure | `pages/products/ProductDetailPage.tsx` | 1-885 | medium | 885 lines, the only file over 800. | Split into tab or section components, e.g. variants, availability, and edit form. |
| 9 | structure (duplication) | `pages/returns/ReturnsPage.tsx`, `pages/exceptions/ExceptionsPage.tsx`, `pages/leads/LeadsPage.tsx`, `pages/admin/AuditLogPage.tsx`, `pages/inventory/AvailabilityPage.tsx`, `pages/orders/OrdersTable.tsx`, `pages/reports/ReportsPage.tsx` | (table markup, various) | medium | Table markup is repeated across pages with `Table`/`THead`/`TR`/`TD` and hand-written row classes (ReportsPage repeats `border-b border-ink-200 ... hover:bg-muted/50` at lines 155 and 214). `components/ui/DataTable.tsx` exists but is used in only one page file. | Migrate repeated tables to `DataTable`, or extract a shared row class. |
| 10 | structure | `app/router.tsx` | 176-179 | medium | Route entries for `orders`, `returns`, `delivery` and `leads` are duplicated on the same line (e.g. `{ path: "orders", lazy: ... },      { path: "orders", lazy: ... }`). React Router uses the first match, so behavior is unchanged, but the table is error-prone. | Delete the duplicate objects on lines 176-179. |

## Low

| # | Feature | Path | Line | Severity | Gap | Fix |
|---|---|---|---|---|---|---|
| 11 | shared (placeholder) | `pages/shared/PlaceholderPage.tsx` | 16-38 | low | Dead code. No route renders it. The router has no placeholder screens. | Delete the file, or keep it only if a planned route needs it. |
| 12 | shared (ui) | `components/ui/Drawer.tsx` | whole file | low | Exported from `components/ui/index.ts:27` but unused by any page, layout or app file. | Delete it, or use it in a page, e.g. a detail drawer. |
| 13 | admin (i18n) | `pages/admin/i18n.ts` | 310 | low | `settings.comingSoon` key is defined and not referenced by any `.tsx` file. | Remove the key or the feature that was meant to use it. |
| 14 | orders | `pages/orders/OrderShippingCard.tsx` | 78 | low | Hardcoded external URL `https://bosta.co/tracking-shipments?...`. | Move the base URL into the Bosta config or an env constant. |

## Checks with no finding

- `dangerouslySetInnerHTML`, `innerHTML`, `eval(`: none found in `src`.
- Skipped tests (`.skip`, `xit`, `it.todo`): none. The `skipped` matches are bulk-outcome strings, not test skips.
- Empty handlers (`() => {}`): none found.
- `as any`, `console.log`, `console.debug` in non-test code: none found.
- Hardcoded API secrets: none found. The only hardcoded URL is gap 14.
- Other `import.meta.env` variables: only `VITE_API_URL`.
- Files named `old`, `backup`, `copy`, `test2`: none.
