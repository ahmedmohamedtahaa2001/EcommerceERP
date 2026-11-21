# 06 — Live UI walkthrough (2026-11-19)

**Setup:** ops-hub web (Vite, :5173) and API (:3001) on a fresh PostgreSQL 16 with the portable Operix schema (`supabase/migrations`), local password login, driven in Playwright. Business "Nile Goods", owner `owner@nile.test`. Screenshots are in `.playwright-mcp/`.

**Flow tested end to end through the UI:**
1. Login: wrong password, then the right one.
2. Two locations and a bin.
3. A product and a variant.
4. Stock in (+50 adjustment).
5. A COD order for 2 units.
6. Approval at a location with no stock (held), then re-approval at the right one.
7. Confirm, allocate, label, ship.
8. Public tracking.
9. A warehouse staff member scoped to one location.
10. Direct-API attack attempts as that staff member.
11. All 30 pages swept in Arabic and English.
12. Phone width.

**What works well:**
- **The core order-to-ship flow.** Stock math is right at every step: on hand 50 → 48, reserved 2 → 0, and the ledger rows are `RESERVATION_CREATED`, `RESERVATION_FULFILLED` and `ORDER_SHIPPED`.
- **Errors and holds.** The insufficient-stock hold and recovery work, phone numbers are normalized to E.164, money is correct, and the confirm dialogs on stock changes are clear.
- **Role-based access holds through the UI and the API.** Warehouse staff assigned to one location:
  - see only that location;
  - get 403 when adjusting another location's stock (refused by the database);
  - get 403 creating products, reading the team or audit log, or changing their own locations.
- **Every page loads without crashes or failed API calls.** No page scrolls sideways at 390px.
- **Tracking lookup.** It doesn't reveal which orders exist: a wrong phone gets the same not-found as an unknown order.

## Breaks (all fixed 2026-11-19 and re-verified in the browser)

| # | Where | What happened | Fix applied |
|---|---|---|---|
| B1 | `/track`, the public customer page (`pages/tracking/TrackPage.tsx`) | **Every label is a raw key** (`tracking.title`, `tracking.submit`…) in both languages. There's no `tracking` dictionary, and nothing is registered in `lib/i18n/index.ts`. | Added `pages/tracking/i18n.ts` (Arabic and English) and registered it. New `lib/i18n/coverage.test.ts` fails the build if any key the UI uses lacks a translation; it found 51 missing keys across pages, all now added. |
| B2 | `/settings` | Raw keys `company.defaultCurrency`, `company.allowNegativeStock`, `company.save`, `company.yes/no`. **Country is empty** although the business is in Egypt. Save stays disabled. | Added the missing keys. The country select read `country.iso2` from a list of plain codes; it now uses the codes, with names localized by `Intl.DisplayNames` (shows "مصر"). |
| B3 | `/customers` | Raw keys `customers.edit`, `customers.col.actions`, `customers.noEmail`, `breadcrumbs.customers`, plus a stray button labelled `customers.newCustomerDisabled`. | Added the keys and removed the stray always-disabled button. |
| B4 | Order: "إنشاء بوليصة الشحن" (create label) | The status becomes `label_created` but **no shipment is created** (0 rows) and no courier is called. The Shipping panel still says "no shipment yet". Users will think a label exists. | The order lifecycle refuses `label_created` unless the order has a shipment (409, "link its tracking number first"). The fake button is removed. Linking a Bosta tracking number creates the shipment and moves the order, as before. |
| B5 | Problems / dashboard | The `INSUFFICIENT_STOCK` problem from a failed approval **stays open** after the order is approved and even shipped. The dashboard shows 1 open problem for a finished order. | A successful validation now closes the order's open validation problems (`resolution = auto: order validated`). |
| B6 | Orders | A **draft** product can be ordered and shipped. | Validation holds the order with a new reason, `PRODUCT_NOT_ACTIVE`, for draft or archived products. The order form lists only active products, in the user's language. |

## Should fix

| # | Where | Finding |
|---|---|---|
| S1 | Order page | **Fixed:** returns can start only once an order has shipped (`RETURNABLE_STATES` in the domain package). The API refuses earlier returns, and the button follows a new `canStartReturn` flag. |
| S2 | Reservations | When a shipment consumes a reservation, the row is set to `released` while the ledger says `RESERVATION_FULFILLED`. Reports can't tell cancellations from shipments. Use `consumed`. |
| S3 | `/audit` | Actions show as codes (`order.validated`, `user.invited`) with no readable Arabic or English label. |
| S4 | `/performance` | Raw key `perf.mod.customers`. |
| S5 | Approve dialog | Defaults to the first location (the empty Alexandria shop) instead of the one with stock or the nearest. |
| S6 | New order form | **Name fixed:** the product dropdown now uses the UI language. *(Still open:)* the product dropdown showed the English name in the Arabic UI. Governorate is free text here but a dropdown elsewhere, so typos fail later address checks. |
| S7 | Session | The staff token lives in `localStorage` (`ops-hub.session`), so any XSS could read it. Prefer an HttpOnly cookie. |
| S8 | Team page | The owner's own row offers a role change and "deactivate". The API refuses these; the UI should disable them. New members get a password typed by the owner, with no invite email and no forced change at first login. |
| S9 | Availability | Opens with "no stock recorded yet" although stock exists. It only shows data after a SKU search. Show a stock overview by default. |
| S10 | Dashboard and problems | Problems show the order's internal UUID instead of its number (`OP-10001`). |
| S11 | Login | After login the app goes to `/` instead of back to the page that asked for it. |

## Polish

- **Dates:** formatted two ways. Locations shows `11/18/2026`; products show `١٨ نوفمبر ٢٠٢٦`.
- **Currency:** shown as `£E` on orders and `E£` on products.
- **Location form:** the governorate shows as the code `CAI` instead of "القاهرة". The create form has no capacity field (it can only be set afterwards).
- **Adjustment wording:** the reason `FOUND` is labelled "زيادة مرتجعة" ("returned surplus"). The confirm text reads "في مخزن مخزن مدينة نصر" (duplicated word). The "+" button sits far from the quantity field.
- **Products list:** names are clickable text, not links, so keyboard users can't reach them and they can't open in a new tab. The English name touches the Arabic name with no gap. "Products" appears twice above the title.
- **Catalog gaps:** product images are comma-separated URLs only, with no upload. Bundle components can't be managed yet (the form says so).
- **Sidebar icons:** several repeat (cart for Orders, Leads and Delivery; arrows for Returns, Movements and Transfers).
- **Warehouse role menu:** shows Leads, Delivery, Export and Integrations, which aren't warehouse work.
- **Phone width:**
  - the 15 status chips fill the first screen of Orders;
  - the order's line-items table is cut off at the edge;
  - the language switch is hidden.
- **Console:** `favicon.ico` 404, React Router "No HydrateFallback" warning, and a React "unique key" warning on `/settings`.
- **Analytics:** the `/analytics` heading reads "لوحة التحكم", the same as the dashboard.
