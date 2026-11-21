# Feature map: ops-hub web (apps/web/src)

Scope: `ops-hub/apps/web/src`. Routes come from `src/app/router.tsx`. Every page is lazy-loaded through `lazyImports`. Feature folders are the `src/pages/*` directories. Feature files are listed by role.

Legend: "none" means no file of that role exists in the folder. Tests counted are page-folder tests only (pure helper tests, not page component tests).

## Feature table

| Feature | Routes (router.tsx) | Entry page | Components | API client (lib/api) | Tests | i18n |
|---|---|---|---|---|---|---|
| auth | `/login` (L161) | `pages/auth/LoginPage.tsx` | none | `auth.ts`, `client.ts` (via `lib/auth/store.ts`) | none | `pages/auth/i18n.ts` |
| tracking | `/track` (L165) | `pages/tracking/TrackPage.tsx` | none | `orders.ts` | none | shared `lib/i18n` only |
| dashboard | `/` index (L175) | `pages/dashboard/DashboardPage.tsx` | `AttentionPanel.tsx`, `DashboardKpis.tsx` | `inventory.ts`, `orders.ts`, `reports.ts` | none | `pages/dashboard/i18n.ts` |
| orders | `orders` (L176), `orders/new` (L182), `orders/:orderId` (L183) | `OrdersPage.tsx`, `NewOrderPage.tsx`, `OrderDetailPage.tsx` | `OrdersTable.tsx`, `OrdersFilters.tsx`, `OrderDetailsCard.tsx`, `OrderShippingCard.tsx`, `StartReturnDialog.tsx`, `ValidateOrderDialog.tsx` | `orders.ts`, `returns.ts`, `customers.ts`, `inventory.ts`, `products.ts`, `bosta.ts` | `order-draft.test.ts` | `pages/orders/i18n.ts` |
| returns | `returns` (L177) | `pages/returns/ReturnsPage.tsx` | none | `returns.ts` | none | none own |
| delivery | `delivery` (L178) | `pages/delivery/DeliveryPage.tsx` | none | `delivery.ts` | none | none own |
| leads | `leads` (L179) | `pages/leads/LeadsPage.tsx` | none | `leads.ts` | none | none own |
| warehouse | `warehouse` (L181) | `pages/warehouse/WarehousePage.tsx` | none | `warehouse.ts` | none | none own |
| performance | `performance` (L180) | `pages/performance/PerformancePage.tsx` | none | `observability.ts` | none | none own |
| exceptions | `exceptions` (L184) | `pages/exceptions/ExceptionsPage.tsx` | `AssignDialog.tsx`, `ResolveDialog.tsx` | `orders.ts` | none | none own |
| products | `products` (L185), `products/import` (L186), `products/:productId` (L187) | `ProductsPage.tsx`, `ProductImportPage.tsx`, `ProductDetailPage.tsx` | `AvailabilityBuckets.tsx` | `products.ts`, `inventory.ts` | `product-attributes.test.ts` | `pages/products/i18n.ts` |
| inventory | `inventory/availability` (L188), `movements` (L189), `adjustments` (L190), `transfers` (L191), `reservations` (L192), `locations` (L193) | `AvailabilityPage.tsx`, `MovementsPage.tsx`, `AdjustmentsPage.tsx`, `TransfersPage.tsx`, `ReservationsPage.tsx`, `LocationsPage.tsx` | `PutawayModal.tsx` | `inventory.ts`, `transfers.ts`, `meta.ts`, `products.ts`, `client.ts` | `capacity-form.test.ts`, `movement-reason.test.ts`, `putaway-form.test.ts`, `stock-overview.test.ts` | `pages/inventory/i18n.ts` |
| customers | `customers` (L194), `customers/new` (L199), `customers/:customerId` (L200) | `CustomersPage.tsx`, `NewCustomerPage.tsx`, `CustomerDetailPage.tsx` | `hooks.ts`, `customer-form.ts` | `customers.ts`, `orders.ts` | `customer-form.test.ts` | `pages/customers/i18n.ts` |
| exports | `exports` (L195) | `pages/exports/ExportsPage.tsx` | none | `exports.ts`, `download.ts` | `lib/api/download.test.ts` (shared) | `pages/exports/i18n.ts` |
| bulk | `bulk` (L196) | `pages/bulk/BulkPage.tsx` | `bulk-form.ts` | `bulk.ts`, `products.ts` | `bulk-form.test.ts` | `pages/bulk/i18n.ts` |
| users | `users` (L197) | `pages/users/UsersPage.tsx` | `member-form.ts` | `users.ts` | `member-form.test.ts` | `pages/users/i18n.ts` |
| reports | `reports` (L198) | `pages/reports/ReportsPage.tsx` (does not compile, see gaps) | `report-format.ts` | `reports.ts`, `company.ts` | `report-format.test.ts` | `pages/reports/i18n.ts` |
| analytics | `analytics` (L201) | `pages/analytics/AnalyticsPage.tsx` | `AnalyticsView.tsx`, `KpiSection.tsx`, `ChartsSection.tsx`, `charts.tsx`, `hooks.ts` | `inventory.ts`, `orders.ts`, `products.ts` | none | `pages/analytics/i18n.ts` |
| admin: audit | `audit` (L202) | `pages/admin/AuditLogPage.tsx` | none | `admin.ts` | none | `pages/admin/i18n.ts` |
| admin: api-keys | `api-keys` (L203) | `pages/admin/ApiKeysPage.tsx` | none | `admin.ts` | none | `pages/admin/i18n.ts` |
| admin: settings | `settings` (L204) | `pages/admin/SettingsPage.tsx` | none | `company.ts` | `company-form.test.ts` (in admin) | `pages/admin/i18n.ts` |
| admin: agents | `agents` (L205) | `pages/admin/AgentsPage.tsx` (not in `pages/agents`) | none | `automations.ts` | none | `pages/agents/i18n.ts`, `pages/admin/i18n.ts` |
| integrations | `integrations` (L206) | `pages/integrations/IntegrationsPage.tsx` | `BostaCard.tsx` | `bosta.ts`, `shopify.ts` | `integrations.test.ts` | `pages/integrations/i18n.ts`, `bosta-i18n.ts` |
| system | `*` (L207) | `pages/system/NotFoundPage.tsx` | none | none | none | none own |
| shared | none | `pages/shared/PlaceholderPage.tsx` | n/a | n/a | none | none own |

Cross-cutting, not a feature folder:

- `src/app/` — `router.tsx`, `providers.tsx`
- `src/layout/` — `AppShell.tsx`, `Sidebar.tsx`, `Topbar.tsx`, `ProtectedRoute.tsx`, `nav-model.ts`, `icons.tsx`, `index.ts`
- `src/components/ui/` — about 30 shared components plus `index.ts` barrel. Four tests (`Button`, `DataTable`, `StatusPill`, `Toast`).
- `src/lib/api/` — about 30 API modules plus `client.ts`, `pages.ts` (paging helper), `problem-message.ts`, `download.ts`.
- `src/lib/auth/store.ts` — session in localStorage (`ops-hub.session`).
- `src/lib/i18n/` — `ar.ts`, `en.ts`, `problems.ts`, `index.ts` (aggregates all page dictionaries).
- `src/lib/format`, `src/lib/money` — formatting and money helpers.

## Orphan and suspicious files

Checked with path-based import search across `src` (excluding tests).

| File | Finding | Evidence |
|---|---|---|
| `src/pages/shared/PlaceholderPage.tsx` | Orphan. Defined, never imported. No route renders it. | Only self-reference, no importers. |
| `src/components/ui/Drawer.tsx` | Orphan in practice. Exported from `components/ui/index.ts:27` but no page, layout or app file uses it. | Symbol search over `pages`, `layout`, `app` returned 0. |
| `src/layout/index.ts` | Barrel with no path importer found. | Router imports `../layout/AppShell` and `../layout/ProtectedRoute` directly. Unverified whether anything else imports the barrel. |
| `src/test/setup.ts` | Not imported, expected. Used by `vitest.config.ts`. | Not an orphan. |
| `src/pages/orders/order-draft.ts` | Matches the `draft` name pattern. Used by the order flow, so it is a false positive. | Test file exists beside it. |
| `src/lib/api/download.ts` | Used. Imported by `lib/api/exports.ts:2`. | Not an orphan. |

No files named like `old`, `backup`, `copy` or `test2` were found. The only matches were the false positives listed above.

## Test coverage by feature

All 12 page test files cover pure helpers (form, format, draft, attribute logic). No routed page component has a test. Feature folders with zero tests: agents, analytics, auth, dashboard, delivery, exceptions, exports, leads, performance, returns, shared, system, tracking, warehouse. The `pages/admin` folder has one test, for `company-form`, which covers no admin page component.
