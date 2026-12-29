# Who can do what, as enforced

2026-12-29, `c1ff82538f`. Role grants were read from a freshly migrated database; the live one was not checked. Lines marked **[ran]** were tried there as the `ops_app` role. Related: [RBAC review](../../security/RBAC_ARCHITECTURE_REVIEW.md), [schema](../rbac-schema.md).

## 1. How a request is checked

```mermaid
flowchart LR
  A[Request] --> B{API guard<br/>requirePermission}
  B -->|maps the route permission to database keys| C[permissions.ts:12]
  C --> D[Service rules]
  D --> E{Row security<br/>app_any_perm_orgs}
  E --> F[(Table)]
```

| Layer | Truth | Precision |
| --- | --- | --- |
| API guard | The person's `role_permissions` in the database, through `DB_PERMISSIONS_FOR` (`apps/api/src/infrastructure/supabase/permissions.ts:12`) | Coarse: any one listed key passes |
| Row security | The same rows | Also coarse: "any of these keys" |
| Static list `packages/domain/src/rbac.ts` | **Only a fallback** when no permissions were loaded (`C/platform/auth/context.ts:15`) | Differs from the database |
| API keys | Scopes only; row security is off for them | – |
| Background work | No person: row security off | – |

## 2. Database keys by role

44 keys, 11 roles. ● = holds it.

| Key | owner | manager | sales_agent | support | finance | viewer | warehouse | wh. supervisor |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| orders:read | ● | ● | ● | ● | ● | ● | ● | ● |
| orders:create | ● | ● | ● | | | | | |
| orders:update | ● | ● | ● | ● | | | | |
| orders:cancel | ● | ● | ● | | | | | |
| orders:export | ● | ● | | | ● | | | |
| customers:read | ● | ● | ● | ● | ● | ● | | |
| customers:read_pii | ● | ● | ● | ● | | | | |
| customers:update | ● | ● | ● | ● | | | | |
| payments:read | ● | ● | ● | ● | ● | ● | | |
| payments:record | ● | | | | ● | | | |
| refunds:request | ● | ● | | ● | ● | | | |
| refunds:approve | ● | | | | ● | | | |
| reports:read | ● | ● | ● | | ● | ● | | ● |
| reports:finance | ● | | | | ● | | | |
| shipments:read | ● | ● | ● | ● | | ● | ● | ● |
| shipments:manage | ● | ● | | | | | ● | ● |
| catalog:read | ● | ● | ● | ● | | ● | ● | ● |
| catalog: create, update, import | ● | ● | | | | | | |
| catalog:export | ● | ● | | | ● | | | |
| inventory:read | ● | ● | ● | | ● | ● | ● | ● |
| inventory: adjust, count, putaway, receive, transfer, receive_transfer | ● | ● | | | | | ● | ● |
| inventory:export | ● | ● | | | ● | | | ● |
| inventory:approve | ● | | | | | | | ● |
| warehouses:read | ● | ● | | | | ● | ● | ● |
| warehouses:manage | ● | | | | | | | ● |
| purchasing:read | ● | ● | | | ● | | | ● |
| purchasing:manage | ● | ● | | | | | | ● |
| manufacturing:read | ● | ● | | | | ● | ● | ● |
| manufacturing:materials | ● | ● | | | | | ● | ● |
| manufacturing: plan, execute, approve | ● | ● | | | | | | |
| users: read, manage | ● | ● | | | | | | |
| audit:read | ● | ● | | | ● | | | |
| settings:manage, roles:manage | ● | | | | | | | |

Factory roles: `production_manager` has all five manufacturing keys plus catalog, inventory, orders, reports and warehouses read. `production_supervisor` has manufacturing execute, materials, read plus catalog, inventory and warehouses read. `production_operator` has manufacturing execute and read, and catalog read.

Only `owner` and `warehouse_supervisor` see every location by default; the others need locations assigned.

## 3. What each API permission really needs

| API permission | Any one of these keys |
| --- | --- |
| `orders:write` | orders:create, orders:update, **orders:cancel** |
| `products:write` | catalog:create, update, import |
| `inventory:read` | inventory:read, warehouses:read |
| `inventory:write` | inventory adjust, receive, putaway, count, transfer, receive_transfer; warehouses:manage |
| `shipments:write` | shipments:manage |
| `refunds:read` · `refunds:approve` | payments:read · refunds:approve |
| `customers:write` · `customers:merge` | customers:update · users:read |
| `users:write` | users:manage |
| `settings:read` | Any member |
| `settings:write`, `api_keys:*` | settings:manage |
| `finance:read`, `finance:write` | reports:finance |
| `approvals:decide` | users:read, refunds:approve |
| `manufacturing:write` | manufacturing:plan |

## 4. Row security on the main tables

| Table | Read | Change |
| --- | --- | --- |
| `orders` | orders:read | orders: create, update, cancel; shipments:manage |
| `order_events` | orders:read | Those, payments:record, refunds:*. **Update and delete too** |
| `cod_tasks`, `cod_attempts` | orders:read | orders:update, payments:record |
| `exceptions` | orders:read, inventory:read | orders:*, shipments:manage, inventory adjust or receive, payments:record |
| `payments` | payments:read, orders:read | payments:record, refunds:*, orders: create, update |
| `shipments` | shipments:read, orders:read | shipments:manage, orders:update |
| `returns` | orders:read | orders:update, refunds:request, inventory:receive |
| `customers` | customers:read | customers:update, orders: create, update |
| `leads`, `tickets` | customers:read | customers:update |
| `stock_reservations` | inventory:read, orders:read | inventory adjust or transfer, orders:*, shipments:manage |
| `purchase_orders` | purchasing:read | purchasing:manage |
| `tenant_settings` | Members | settings:manage |
| `users` | Oneself, and those with member rights | – |
| `audit_log` | audit:read | Insert only, as oneself |

## 5. Differences that matter

| # | Finding | Effect |
| --- | --- | --- |
| P1 | **`orders:cancel` protects nothing.** The guard and the policy both accept `orders:update` | Support cannot hold it, yet can cancel orders. **[ran]** the database accepted it |
| P2 | The comment in `permissions.ts` says the exact key (naming `orders:cancel`) is checked in the database. It is not | Misleading for builders |
| P3 | **`customers:read_pii` is granted but never checked**: it appears only in role seeds | `viewer` and `finance` can read phone numbers and addresses |
| P4 | **Finance passes the approvals guard but cannot decide.** The row lock needs `orders:update` | **[ran]** 0 rows: finance would get "Approval request not found" |
| P5 | `rbac.ts` differs from the database: support without `orders:write`; sales agent without reports and inventory | Wrong answers from the file, and from any test that uses only it |
| P6 | Finance can write `cod_tasks` in the database, though not through the API | Matters if a route is opened with another permission |
| P7 | A manager cannot change rotation or shift settings (`settings:manage`) | A call-queue manager cannot run the shift |
| P8 | Agents cannot read coworkers' names from `users` | Use `app_member_name`; **[ran]** it works |
| P9 | Timeline rows can be edited or deleted under row security | The history is not proof; the audit log is |

## 6. For V2

| Need | Suggestion |
| --- | --- |
| Assign calls | New `orders:assign`, or `users:write` at first |
| Cancel apart from edit | Make P1 true: a guard on cancel that needs `orders:cancel`. **Decide first whether support should keep cancelling** |
| Hide phones | Enforce P3 or remove the key |
| Hand over parcels, cash | `warehouse:handover`, `cash:write`, when those are built |

A new key needs: a migration (key and grants), `rbac.ts`, `permissions.ts`, [API scopes](../../api/scopes.md), and the web menu.
