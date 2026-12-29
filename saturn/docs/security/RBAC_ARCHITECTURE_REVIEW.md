# Roles, permissions and access: architecture review

Date: 2026-12-29. Reviewer: Agent 7 (security, RBAC and access control).
Code read: branch `fix/p0-cod-partial-collection` (`32c0ee1704`). The customer-join lines were re-checked on ERP-ops (`8765c1b683`).
"QA branch" means `fix/qa-e2e-20261228` (`1f8bc33f8e`), which is **not merged** here.

**How it was checked.** Scripts read all 409 API routes, their guard, and the tables their SQL touches. They compared these with the row-security (RLS) policies and the console's calls. Findings marked CONFIRMED were then read by eye in the code. "CONFIRMED" here means confirmed in code, not reproduced.
**Not done.** No tests, browser, database or live checks were run. No code was changed.

API paths are relative to `apps/api/src/contexts/`. Console paths are relative to `apps/web/src/`.

## 1. Summary

The design is sound. Every business route has a guard, the platform-admin area is separate, and people cannot raise their own role. The live figures the Lead gave (owner 29, manager 23) match the code.

The main weakness is **silence**. The API guard is coarse and the database is finer. When the database hides rows, the screen shows an empty list or a zero instead of "hidden for your role".

| # | Priority | Finding | Status |
|---|---|---|---|
| 1 | P1 | Warehouse and factory roles see **empty order lists**, because the query needs the hidden customer row | CONFIRMED; partly fixed on the QA branch |
| 2 | P1 | A person with no assigned location sees stock as **zero**, with misleading advice | CONFIRMED |
| 3 | P1 | Checking an order against an unassigned location can wrongly put it **on hold** for lack of stock | CONFIRMED in code; API only |
| 4 | P1 | The MCP `search_orders` tool returns customer names and phones **unmasked** | CONFIRMED |
| 5 | P1 | An API key with `users:write` can manage members **beyond the key's own scopes** | CONFIRMED in code; needs an owner to create the key |
| 6 | P1 | The finance role cannot read products, so cost and profit-by-product screens are empty | CONFIRMED |
| 7 | P2 | `customers:read_pii` and `orders:export` exist in the database but nothing enforces them | CONFIRMED |
| 8 | P2 | The dashboard returns the unpaid COD total to every role with `orders:read` | CONFIRMED |
| 9 | P2 | The console shows many buttons the API or the database will refuse | CONFIRMED |
| 10 | P2 | In Supabase login mode, logout ends **all** the account's sessions | LIKELY |

No P0 was found. Nothing here needs a new permission or an automatic grant.

## 2. How access works

1. **Console.** Menu and page guards use the permission names in the session.
2. **API.** `requirePermission` checks one coarse name. That name passes if the role holds **any** of the mapped database keys (`apps/api/src/infrastructure/supabase/permissions.ts:13-58`).
3. **Database.** RLS checks the exact key, and for stock the assigned location.

When RLS refuses:

| Operation | What the caller sees |
|---|---|
| Read | Fewer or no rows, no error |
| Update, delete | Nothing changed, no error unless the code checks the row count |
| Insert | 403 "Your role or location assignment does not allow this" (`app.ts:811-831`) |

- **API keys, webhooks and jobs do not go through RLS.** No user is bound (`platform/auth/request-authenticator.ts:55-80`). For them, tenant separation depends on each query's `organization_id` filter. A script scan found no missing filter. That is a spot check, not proof.
- **Location scope** applies only to locations, bins, stock balances, movements, reservations, cycle counts and receipts. Orders have no location scope. Only owner and warehouse supervisor see all locations.

## 3. Role × permission matrix

### 3.1 Console and API permissions

✔ = granted. ✔ᴰ = granted through the database mapping but missing from the fallback list in `packages/domain/src/rbac.ts`.

| Console/API permission | owner | mgr | wh sup | wh | sales | supp | fin | view | prod mgr | prod sup | prod op |
|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|
| `products:read` | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ |  | ✔ | ✔ | ✔ | ✔ |
| `products:write` | ✔ | ✔ |  |  |  |  |  |  |  |  |  |
| `orders:read` | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ |  |  |
| `orders:write` | ✔ | ✔ |  |  | ✔ | ✔ᴰ |  |  |  |  |  |
| `inventory:read` | ✔ | ✔ | ✔ | ✔ | ✔ᴰ |  | ✔ᴰ | ✔ | ✔ | ✔ |  |
| `inventory:write` | ✔ | ✔ | ✔ | ✔ |  |  |  |  |  |  |  |
| `shipments:read` | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ |  | ✔ |  |  |  |
| `shipments:write` | ✔ | ✔ | ✔ | ✔ |  |  |  |  |  |  |  |
| `refunds:read` | ✔ | ✔ |  |  | ✔ | ✔ | ✔ | ✔ᴰ |  |  |  |
| `refunds:approve` | ✔ |  |  |  |  |  | ✔ |  |  |  |  |
| `customers:read` | ✔ | ✔ |  |  | ✔ | ✔ | ✔ᴰ | ✔ᴰ |  |  |  |
| `customers:write` | ✔ | ✔ |  |  | ✔ | ✔ |  |  |  |  |  |
| `reports:read` | ✔ | ✔ | ✔ |  | ✔ᴰ |  | ✔ | ✔ | ✔ |  |  |
| `audit:read` | ✔ | ✔ |  |  |  |  | ✔ |  |  |  |  |
| `users:read` | ✔ | ✔ |  |  |  |  |  |  |  |  |  |
| `users:write` | ✔ | ✔ |  |  |  |  |  |  |  |  |  |
| `api_keys:read` | ✔ |  |  |  |  |  |  |  |  |  |  |
| `api_keys:write` | ✔ |  |  |  |  |  |  |  |  |  |  |
| `settings:read` | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ |
| `settings:write` | ✔ |  |  |  |  |  |  |  |  |  |  |
| `finance:read` | ✔ |  |  |  |  |  | ✔ |  |  |  |  |
| `finance:write` | ✔ |  |  |  |  |  | ✔ |  |  |  |  |
| `approvals:decide` | ✔ | ✔ |  |  |  |  | ✔ |  |  |  |  |
| `customers:merge` | ✔ | ✔ |  |  |  |  |  |  |  |  |  |
| `manufacturing:read` | ✔ | ✔ | ✔ | ✔ |  |  |  | ✔ | ✔ | ✔ | ✔ |
| `manufacturing:write` | ✔ | ✔ |  |  |  |  |  |  | ✔ |  |  |
| `manufacturing:approve` | ✔ | ✔ |  |  |  |  |  |  | ✔ |  |  |
| `manufacturing:execute` | ✔ | ✔ |  |  |  |  |  |  | ✔ | ✔ | ✔ |
| `manufacturing:materials` | ✔ | ✔ | ✔ | ✔ |  |  |  |  | ✔ | ✔ |  |
| **count (live rule)** | 29 | 23 | 10 | 9 | 10 | 8 | 11 | 9 | 10 | 6 | 4 |
| **count (code list)** | 29 | 23 | 10 | 9 | 8 | 7 | 9 | 7 | 10 | 6 | 4 |


The two sources disagree for sales agent, support, finance and viewer. The database mapping is what runs when a member's keys are loaded; the domain list is a fallback (`platform/auth/routes.ts:22`). Fix (P3): align the fallback list, and add a test that fails on drift.

### 3.2 Database keys (44)

Source: `supabase/migrations/20261215000100_manufacturing_materials.sql:153-217`. Live roles could have been edited since; not checked.

| Database key | owner | mgr | wh sup | wh | sales | supp | fin | view | prod mgr | prod sup | prod op |
|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|
| `catalog:read` | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ |  | ✔ | ✔ | ✔ | ✔ |
| `catalog:create` | ✔ | ✔ |  |  |  |  |  |  |  |  |  |
| `catalog:update` | ✔ | ✔ |  |  |  |  |  |  |  |  |  |
| `catalog:import` | ✔ | ✔ |  |  |  |  |  |  |  |  |  |
| `catalog:export` | ✔ | ✔ |  |  |  |  | ✔ |  |  |  |  |
| `warehouses:read` | ✔ | ✔ | ✔ | ✔ |  |  |  | ✔ | ✔ | ✔ |  |
| `warehouses:manage` | ✔ |  | ✔ |  |  |  |  |  |  |  |  |
| `inventory:read` | ✔ | ✔ | ✔ | ✔ | ✔ |  | ✔ | ✔ | ✔ | ✔ |  |
| `inventory:receive` | ✔ | ✔ | ✔ | ✔ |  |  |  |  |  |  |  |
| `inventory:putaway` | ✔ | ✔ | ✔ | ✔ |  |  |  |  |  |  |  |
| `inventory:count` | ✔ | ✔ | ✔ | ✔ |  |  |  |  |  |  |  |
| `inventory:adjust` | ✔ | ✔ | ✔ | ✔ |  |  |  |  |  |  |  |
| `inventory:approve` | ✔ |  | ✔ |  |  |  |  |  |  |  |  |
| `inventory:transfer` | ✔ | ✔ | ✔ | ✔ |  |  |  |  |  |  |  |
| `inventory:receive_transfer` | ✔ | ✔ | ✔ | ✔ |  |  |  |  |  |  |  |
| `inventory:export` | ✔ | ✔ | ✔ |  |  |  | ✔ |  |  |  |  |
| `orders:read` | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ |  |  |
| `orders:create` | ✔ | ✔ |  |  | ✔ |  |  |  |  |  |  |
| `orders:update` | ✔ | ✔ |  |  | ✔ | ✔ |  |  |  |  |  |
| `orders:cancel` | ✔ | ✔ |  |  | ✔ |  |  |  |  |  |  |
| `orders:export` | ✔ | ✔ |  |  |  |  | ✔ |  |  |  |  |
| `shipments:read` | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ |  | ✔ |  |  |  |
| `shipments:manage` | ✔ | ✔ | ✔ | ✔ |  |  |  |  |  |  |  |
| `customers:read` | ✔ | ✔ |  |  | ✔ | ✔ | ✔ | ✔ |  |  |  |
| `customers:read_pii` | ✔ | ✔ |  |  | ✔ | ✔ |  |  |  |  |  |
| `customers:update` | ✔ | ✔ |  |  | ✔ | ✔ |  |  |  |  |  |
| `payments:read` | ✔ | ✔ |  |  | ✔ | ✔ | ✔ | ✔ |  |  |  |
| `payments:record` | ✔ |  |  |  |  |  | ✔ |  |  |  |  |
| `refunds:request` | ✔ | ✔ |  |  |  | ✔ | ✔ |  |  |  |  |
| `refunds:approve` | ✔ |  |  |  |  |  | ✔ |  |  |  |  |
| `purchasing:read` | ✔ | ✔ | ✔ |  |  |  | ✔ |  |  |  |  |
| `purchasing:manage` | ✔ | ✔ | ✔ |  |  |  |  |  |  |  |  |
| `reports:read` | ✔ | ✔ | ✔ |  | ✔ |  | ✔ | ✔ | ✔ |  |  |
| `reports:finance` | ✔ |  |  |  |  |  | ✔ |  |  |  |  |
| `audit:read` | ✔ | ✔ |  |  |  |  | ✔ |  |  |  |  |
| `users:read` | ✔ | ✔ |  |  |  |  |  |  |  |  |  |
| `users:manage` | ✔ | ✔ |  |  |  |  |  |  |  |  |  |
| `roles:manage` | ✔ |  |  |  |  |  |  |  |  |  |  |
| `settings:manage` | ✔ |  |  |  |  |  |  |  |  |  |  |
| `manufacturing:read` | ✔ | ✔ | ✔ | ✔ |  |  |  | ✔ | ✔ | ✔ | ✔ |
| `manufacturing:plan` | ✔ | ✔ |  |  |  |  |  |  | ✔ |  |  |
| `manufacturing:approve` | ✔ | ✔ |  |  |  |  |  |  | ✔ |  |  |
| `manufacturing:execute` | ✔ | ✔ |  |  |  |  |  |  | ✔ | ✔ | ✔ |
| `manufacturing:materials` | ✔ | ✔ | ✔ | ✔ |  |  |  |  | ✔ | ✔ |  |
| **count** | 44 | 37 | 20 | 14 | 12 | 9 | 14 | 9 | 10 | 6 | 3 |

### 3.3 Route guards (409 routes)

| Guard | Routes | Guard | Routes |
|---|--:|---|--:|
| `orders:read` | 68 | `manufacturing:approve` | 10 |
| `orders:write` | 55 | `products:read`, `settings:read` | 7 each |
| `settings:write` | 45 | `customers:write`, `finance:write` | 5 each |
| `manufacturing:read`, `:write` | 28 each | `users:write` | 4 |
| `inventory:write` | 23 | `refunds:approve`, `manufacturing:materials` | 3 each |
| `inventory:read` | 18 | `api_keys:write` | 2 |
| `reports:read` | 17 | `api_keys:read`, `audit:read`, `users:read`, `approvals:decide`, `customers:merge`, `shipments:write` | 1 each |
| Platform admin | 13 | Any member (area names, event stream) | 3 |
| `products:write`, `manufacturing:execute` | 11 each | No guard, by design | 17 |
| `customers:read`, `finance:read` | 10 each | | |

- The 17 open routes are login and session routes, signed webhooks, public tracking, health checks and API docs.
- `shipments:read` and `refunds:read` guard no route.
- Database keys that change nothing at the API: `customers:read_pii`, `orders:export`, `catalog:export`, `inventory:export`, `refunds:request`, `roles:manage`. Any role screen that lists them would promise a control that does not exist.
- `docs/architecture/rbac-schema.md` is an old draft with different role names. Mark it as outdated.

## 4. The API allows it, the database hides it, nobody is told

### 4.1 P1: orders vanish for warehouse and factory roles (CONFIRMED)

Affected: warehouse supervisor, warehouse, production manager. They hold `orders:read` but not `customers:read`. An inner join on `customers` then drops every order.

| Screen or route | Evidence | QA branch |
|---|---|---|
| Orders list and totals | `sales/orders/pg-store.ts:434,467` | Fixed |
| Order page | `sales/orders/pg-store.ts:228` (throws "has no customer row") | Fixed |
| Order board | `fulfillment/fulfillment/service.ts:187` | Fixed |
| To-ship list | `integration/integrations/bosta/service.ts:198` | Fixed |
| Confirmations | `sales/confirmations/service.ts:100` | **Still open** |
| `orders.csv` (empty file, audited as a success) | `analytics/exports/service.ts:50` | **Still open** |

**Fix.** Bring the QA branch's `left join` changes into this release. Apply the same to the two open rows. The QA branch returns an empty phone (`""`), so also return `customerHidden: true` and show "Hidden for your role". Do not grant `customers:read`.
**Test.** For each role, the order count equals the owner's count on every route above.

### 4.2 P1: finance sees empty money screens (CONFIRMED)

Finance has no `catalog:read`, so products and variants are hidden.

| Effect | Evidence |
|---|---|
| Unit-cost list is empty | `finance/finance/service.ts:621` |
| Saving a cost answers "Variant not found" | `finance/finance/service.ts:599` |
| Cost import marks every SKU unknown | `finance/finance/service.ts:391` |
| Profit by product is empty | `finance/finance/service.ts:301` |

**Fix.** A read-only, organisation-checked database function that returns only SKU and product name to holders of `reports:finance`. Until then, show "Product names are hidden for your role". Giving finance `catalog:read` is the owner's decision.

### 4.3 P2: other silent gaps

| Area | API guard | Database needs | Result | Evidence |
|---|---|---|---|---|
| Support, leads | `orders:read` | `customers:read` | Warehouse and factory roles see "no tickets" | RLS in `20261119000200_operix_rbac.sql` |
| Purchase orders | `inventory:read` | `purchasing:read` | Warehouse, sales, viewer and production see none | same |
| KPIs, settlement analysis | `reports:read` | Several keys | Hidden parts count as **0** | `analytics/kpis/service.ts:156-251`, `finance/settlements/service.ts:643` |
| Integration health, webhook inbox | `settings:read` | `settings:manage` | Failures count as 0, so health looks good | `integration/health/service.ts:61-81`, `integration/webhook-inbox/service.ts:185` |
| Quotes and new orders by support | `orders:write` | `orders:create` | Insert refused; "lost" or "accepted" may change nothing | RLS on `quotes` |
| Locations, bins, capacity by manager or warehouse | `inventory:write` | `warehouses:manage` | Refused, or "not found" | `inventory/inventory/pg-store.ts:80-160` |
| Approvals decided by finance | `approvals:decide` | `orders:update` | "Approval request not found" (LIKELY) | `automation/approvals/service.ts:155-175` |
| Colleagues' names | various | `users:read` | Blank names (P3) | use the existing `app_member_name` |

**Fix pattern.** `integration/health/center-service.ts:134,463` already does it right: it returns `null`, not 0, when the caller may not see a number. Copy that. For updates, treat 0 changed rows as a 403 or 404, never as success.

Two **writes** sit behind `reports:read`: landed cost (`inventory/purchase-orders/routes.ts`) and `POST /v1/alerts/evaluate`. Move them to `inventory:write` and `settings:write` (P2).

`POST /v1/integrations/shopify/stock/sync` runs as the signed-in person (`shopify/routes.ts:502-513`), but writes a table where that database role may only read. It is LIKELY to fail even for the owner. Sibling routes use `runAsServer`. The console does not call it (P2).

## 5. The manager with no assigned location

**Does the screen say why it is empty? No.** It looks like zero stock (CONFIRMED).

| Screen | What it says now | Problem |
|---|---|---|
| Availability | "No stock recorded yet" (`pages/inventory/i18n.ts:34,305`) | False |
| Availability by SKU | "No balances recorded…", and suggests recording an opening balance (`:18-20,290-292`) | **Harmful advice**: it could lead to a double count |
| Movements | "No matching movements" (`:56,328`) | False |
| Locations | "No locations yet", create the first one (`:165-166,439-441`) | The manager cannot create one |
| Products | 0 units; the "out of stock" filter matches everything (`catalog/catalog/pg-store.ts:214,269,337`) | False zero |
| Dashboard low stock | Counts sold items as out (`analytics/dashboard/service.ts:86-103`) | False alarm |
| Reorder suggestions | On hand 0 | Could cause needless buying |

The help text on the Users page says a person "sees stock and orders only at the selected locations" (`pages/users/i18n.ts:19,79`). That is wrong: orders are not limited by location.

**Proposed fix.** Add `locationScope: "all" | "some" | "none"` to `/v1/auth/me`, read from the role and the person's assigned locations. When it is `none`, show the notice and print "—", never 0. Assign nothing automatically.

| Case | English | Arabic |
|---|---|---|
| None | You have no warehouse assigned, so stock is hidden. This does not mean stock is zero. Ask the owner to assign your work locations in Users. | لم يُحدَّد لك أي مخزن، لذلك المخزون مخفي عنك. هذا لا يعني أن الرصيد صفر. اطلب من المالك تحديد مواقع عملك من صفحة المستخدمين. |
| Some | Showing stock at your {n} assigned locations only. | يظهر المخزون في مواقعك المحددة فقط ({n}). |
| Users page | No locations assigned: this person will not see any stock. | بدون مواقع: لن يرى هذا الشخص أي مخزون. |

A manager cannot assign their own locations. That is correct; keep it.

**P1: false "out of stock" hold.** Validating an order with an unassigned location reads the hidden stock as 0. The order then goes on hold with a shortage exception (`validation-service.ts:140-175`, `reservation-service.ts:55-72`, `pg-reservation-store.ts:122-160`). With no locations to pick, the console cannot reach this; the API can. Fix: refuse with 403 when the location is not visible, before checking stock.

**Related, fixed on the QA branch.** Cancelling an order as someone without a location left its stock reserved, with no error. Migration `20261228000400_release_order_stock.sql` fixes it. It should ship together with the code that calls it.

## 6. Console against API

### 6.1 Shown, but refused

| Screen | Problem | Needs | QA branch |
|---|---|---|---|
| Returns | Status buttons shown to all | `orders:write` | Fixed |
| Returns, Refunds tab | Shown to the manager, who gets an error | `refunds:approve` | Open |
| Locations | "Add" shown to all | `warehouses:manage` in the database | Partly: checks `inventory:write`, so the manager still sees it |
| Locations | Delete, capacity, bins | same | Open |
| Quotes, leads | Actions shown to all | `orders:write` | Guard added |
| Support | Actions shown to all | `orders:write` | Guard added |
| Exceptions, new order | Actions shown to all | `orders:write` | Open |
| Reservations | Actions shown to all | `inventory:write` | No guard added |
| Purchasing | Reads suppliers, which need `settings:write` | The manager gets a refusal and cannot create an order | Open |
| Settings | Form editable by every member | `settings:write` | Open |
| Exports | All four files offered | One permission per file | Open |
| Warehouse | Calls metrics | `reports:read` | Open |
| Dashboard | COD link leads to a money page | `finance:read` | Open |
| API keys | Offers the scope `admin:write`, which the API rejects (`pages/admin/ApiKeysPage.tsx:38`) | Remove it | Open |
| Dashboard | Checks `support:read`, which does not exist (`pages/dashboard/DashboardPage.tsx:41`), so the ticket alert never shows | `customers:read` | Open |

**Locations fix.** There is no console permission for `warehouses:manage`. Return `canManageLocations` from `/v1/locations`, worked out from the existing key, and hide the buttons with it.
**Suppliers fix.** Keep suppliers restricted. Tell the manager "Only the owner can manage suppliers" instead of failing in the background.

### 6.2 Hidden, but allowed

| Route | Allowed to | View |
|---|---|---|
| `GET /v1/dashboard/today` | `orders:read` | **P2.** Returns the unpaid COD total (`analytics/dashboard/service.ts:112-142`). Omit the amount without `finance:read` |
| Daily reconciliation, KPIs | `reports:read` | P2. Same rule for money totals |
| `orders.csv`, `customers.csv` | `orders:read`, `customers:read` | P2. Names and phones. Viewer and finance lack `customers:read_pii` but still see phones. Mask phones without that key |
| Integration health overview and runs | `orders:read` | Accept. Webhook counts are already hidden |
| `POST /v1/sync/run`, `bosta/sync`, `orders/backfill` | `orders:write` | Accept. Sales and support can start them; they are audited |
| `POST /v1/orders/:id/transition` | `orders:write` | Know this: sales and support can already mark an order delivered |
| Cart recovery, cycle counts, claims, exchanges | their write permission | No screen, but callable. Accept |

## 7. Guards for "shipped without a linked shipment"

| Action | Permission | Who has it | Why |
|---|---|---|---|
| See the list | `orders:read` | All except production supervisor and operator | Same as the existing `GET /v1/shipping/unmatched-orders` (`bosta/routes.ts:252`) |
| Link a tracking number | `orders:write` | Owner, manager, sales, support | Same as the existing `POST /v1/orders/:id/bosta-tracking` (`bosta/routes.ts:216-233`). A stricter rule could be bypassed through that route |
| Record a review outcome | `orders:write` **and** `shipments:write` | Owner, manager | It is a judgement about an order and its shipment. No other role holds both |
| COD amount of one order | `orders:read` | As the list | Order totals are already visible |
| COD **total** of the list | `finance:read` | Owner, finance | The API must leave it out, not only the screen |

- Extend the existing list; do not build a second one. Left-join customers.
- For a new outcome table: read needs `orders:read`; insert needs `shipments:manage` **and** `orders:update`; no update or delete, so history stays.
- Require a signed-in person for an outcome, as approvals do. API keys skip RLS.
- An outcome must never mark COD as collected. That stays with `finance:write`.
- Every action calls `recordAudit`.

## 8. Keys, sessions, users, MCP and webhooks

### 8.1 API keys

- **P1: member management beyond scope.** With a key, no user is bound, so `serviceContext()` is true (`platform/users/service.ts:90,263,368,422`). The role-coverage check is then skipped. A key holding only `users:write` could create a finance member with a known password, though not an owner. Only an owner can create such a key. Fix: refuse member changes from API keys, as approvals already do.
- P2: keys never expire, and keep working after their creator leaves. Show both facts on the keys page first.
- Good: only a hash is stored, the secret is shown once, and a creator cannot exceed their own permissions.

### 8.2 MCP server (`apps/mcp/src/client.ts`)

- **P1: unmasked personal data.** `search_orders` calls `ok()` without the client (`:170`), so nothing is masked. Masking also covers only `phone`, `line1`, `line2` and `address`, not `customerPhone`, `customerName` or email. Fix: always pass the client and add those fields. Existing tests check only the simple fields.
- P2: `pii:read` and `auto_approve:*` come from an environment variable, not from the key. The API rejects those scopes when a key is created, so `docs/api/scopes.md` and `docs/agents/claude.md` are wrong.
- P2: `refund` (`:247`) and `cancel_order` (`:256`) call routes that do not exist, so they always fail.

### 8.3 Sessions

- **Logout.** Supabase mode calls `/auth/v1/logout` with no scope (`infrastructure/supabase/auth.ts:205-214`). Supabase's default is global, so every session of the account ends, while the code comment says "this session". LIKELY, from knowledge of Supabase; not tested. Fix: add `?scope=local`.
- Local mode ends only the one session. Which mode live uses is UNKNOWN; local is LIKELY, because platform admin works only there. The Lead can confirm `SATURN_AUTH`.
- Good: permissions are re-read on every request, so deactivating a person works at once.
- P3: deactivating through the Users page leaves old sessions stored. They work again if the person is reactivated within 30 days. Call the existing `deleteAllForUser`.
- P2: people cannot change their own password. The inviter chooses it, and so knows it.
- P3: the login limit counts by email, so anyone can lock an account out for 15 minutes. No Content-Security-Policy was found.

### 8.4 User management and store ownership

These are good and should stay:

- No one changes their own role, and only an owner manages owners. The last owner is protected.
- A manager cannot create an owner, finance or warehouse supervisor.
- Only the platform admin changes a store link, enforced by the API and by a database trigger. API keys never pass.

### 8.5 Webhooks

| Source | Check | View |
|---|---|---|
| Shopify | HMAC over the raw body, timing-safe, plus shop domain | Good |
| Bosta | Shared secret, always random, timing-safe | Good. The secret is static, so replay protection is the inbox's duplicate check |
| Carriers, Salla, Meta | HMAC | Good. Meta's verify token uses a plain comparison (P3) |
| EasyOrders | Shared secret | Accept |

The Bosta webhook stores its whole body in the audit log (`integration/integrations/bosta/routes.ts:84,116`), which may include personal data. Store only tracking number, state and time (P2).

## 9. What to do

### This release

1. Bring in the QA branch's customer-join and stock-release fixes. Fix confirmations and `orders.csv` the same way.
2. Add `locationScope` and the honest stock notice. Remove the "record an initial balance" advice for people without a location.
3. Refuse validation at a location the person cannot see.
4. Use section 7 for the new review list, including the hidden COD total.
5. Mask MCP results.
6. Refuse member changes from API keys.
7. Add `?scope=local` to the Supabase logout.
8. Omit the unpaid COD amount from the dashboard without `finance:read`.

### Later

Finance product names; `null` instead of 0 in KPIs and health; remaining button guards; masking by `customers:read_pii`; own password change; key expiry; role-list alignment.

### Decisions for the owner

- Should finance see product names and SKUs?
- Should viewer and finance see customer phones?
- Should the manager be able to create warehouses and suppliers?

## 10. Tests to add

| Test | Kind |
|---|---|
| Per role: orders, board, to-ship, confirmations and CSV counts equal the owner's, with the customer marked hidden | Database |
| Domain role lists equal the seeded database roles | Database |
| Each console action's permission equals its API route's guard | Unit |
| No location: `locationScope` is `none`, and the screens show the notice and no zeros | Database and web |
| Validation at an unassigned location answers 403 and leaves the order unchanged | Database |
| Review list: each role against see, link, record and COD total | Database |
| API key with `users:write` cannot add or change a member | API |
| MCP `search_orders` hides name and phone; every tool's route is in `openapi.ts` | Unit |
| Supabase logout sends `scope=local` | Unit |
| Dashboard and KPIs leave out money totals without `finance:read` | API |
| Finance deciding an approval works or is clearly refused | Database |

Existing tests to extend: `rbac-e2e.integration`, `rbac-guards.integration`, `stock-and-leads-permissions.integration`, `api-keys`, and `apps/mcp/tests/tools.test.ts`.

## 11. Not checked

- Live role definitions, live members' roles and locations, and the live login mode.
- Any behaviour in a running app. Failures marked LIKELY need a local reproduction.
- QA-branch cells come from its diff. The branch was not run.
- Realtime event contents, file storage rules and dependency vulnerabilities.
- Whether every query filters by organisation; the scan was a spot check.
