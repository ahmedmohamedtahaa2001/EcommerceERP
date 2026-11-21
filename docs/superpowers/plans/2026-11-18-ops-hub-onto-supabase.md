# ops-hub onto the Supabase RBAC schema: Implementation Plan

> **Superseded 2026-11-18 (evening):** the module-by-module port below was replaced by a single portable schema. ops-hub's own 78 tables, renamed to `organization_id` and with RBAC and RLS layered on top, run unchanged on Supabase and on any PostgreSQL. The whole API now runs on it. See `docs/operix-database.md`. The earlier v1 migrations are archived in `docs/archive/supabase-rbac-v1/`.


> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Run the ops-hub API against the Supabase schema in `supabase/migrations/`, with database-enforced RBAC, while the existing Drizzle/Postgres implementation stays in place and keeps working.

**Architecture:** Every ops-hub module already splits into `service.ts`, a store interface in `types.ts`, and `pg-store.ts`. We add a `supabase-store.ts` beside each `pg-store.ts` that implements the same interface against the new schema. `OPS_HUB_DB_BACKEND=postgres|supabase` picks the implementation in `wiring.ts`.

In Supabase mode:
- every request runs its queries as the signed-in user, using `set local role authenticated` plus `request.jwt.claims` inside a transaction, so RLS and the RBAC triggers apply;
- login and session verification use Supabase Auth;
- route guards read the user's permissions from `role_permissions`.

**Tech stack:** TypeScript, Fastify, `pg` (through the Supabase session pooler), Supabase Auth (GoTrue REST), Vitest.

**Spec:**
- `docs/design/rbac-erp-schema.md` (design)
- `supabase/migrations/*.sql` (source of truth)
- user decisions recorded in this session: standalone organizations; location scope only for `org_admin` and `warehouse_supervisor`; transfers between locations; shipping and purchasing later; rewrite ops-hub onto the new schema; keep the Postgres files.

## Progress (updated 2026-11-18)

| Task | Status | Evidence |
|---|---|---|
| 1. Config, request context, `withOrg` | ✅ done | `supabase-foundation.test.ts`: 13 tests, including Fastify propagation and 20 concurrent requests |
| 2. Permission mapping and `userCan` | ✅ done | `supabase-permissions.test.ts`: 9 tests |
| 3. Supabase Auth and profile loader | ✅ done | `supabase-auth.test.ts`: 9 tests |
| 4. Authenticator, bootstrap route, wiring | ✅ done | `supabase-auth.live.test.ts`: 3 live tests |
| 5. Catalog | ✅ done | migration `20261118030000`; `supabase-catalog.live.test.ts`: 5 live tests (RLS blocks a store call that bypasses the route guard; cross-org reads denied) |
| 6. Locations and bins | ✅ done | migration `20261118050000`; `supabase-locations.live.test.ts`: 4 live tests (location scope; RLS denies staff who pass the coarse guard; a location with stock can't be deleted) |
| 10. Audit (writer) | ✅ writer done, reader open | migration `20261118040000` (`write_audit` forces the actor to `auth.uid()`) |
| Fix found on the way | ✅ | migration `20261118060000`: an organization with stock couldn't be deleted (missing org cascade keys on 5 tables) |
| 7. Stock ledger and reservations | ⏭ next | `stock/` has 14 files and uses a Redis lock; map onto `post_stock_movement`, `stock_reservations`, and the transfer RPCs |
| 8. Customers, 9. Orders | ⏳ | orders needs `create_order` / `reserve` / `cancel` RPCs (audit A15) |
| Phase 2: users and roles admin | ⏳ | |
| Phase 3: the other ~45 modules | ⏳ | each needs its own tables first |

**Known gaps to keep in view:**
- API-key requests run in the service context, so RLS doesn't apply to them. They're scoped by key scopes and explicit organization filters only.
- The audit reader isn't ported (`AuditEntryRecord.id` is a number in ops-hub but a uuid in Supabase).
- `CatalogImportService` (bulk import) isn't wired on Supabase yet.

**Running the live tests:**
```
RUN_SUPABASE_TESTS=1 SUPABASE_URL=… SUPABASE_PUBLISHABLE_KEY=… SUPABASE_SECRET_KEY=… SUPABASE_DB_URL=… npx vitest run apps/api/tests/supabase-*.live.test.ts
```
Each run creates its own users and organization and deletes them at the end.

## Global constraints
- The Postgres backend stays the default. `pnpm typecheck` must stay clean, and the unit baseline must not regress (510 passing, 1 file failing only on `ECONNREFUSED 127.0.0.1:5432`).
- Nothing under `ops-hub/packages/db/` is deleted or rewritten.
- Money stays as integer minor units, and phone numbers stay E.164.
- No secrets in code, tests, or logs. Configuration comes from env: `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_DB_URL`.
- Every new Supabase table, function, or grant ships as a new file in `supabase/migrations/`. Functions revoke EXECUTE from `public` and `anon` explicitly.
- Supabase-backed tests are gated by `RUN_SUPABASE_TESTS=1`. They create a throwaway organization and delete it at the end.

## Review focus
1. A request must never run as `postgres` when a user is signed in, because that silently bypasses RLS. Only background jobs run in the service context.
2. JWT verification must not trust unverified claims. The user id comes from Supabase Auth, not from the token payload alone.
3. The mapping from ops-hub's coarse keys (for example `products:write`) to the database keys must not grant more than RLS allows. RLS is the final gate.
4. Stores must keep the same error behaviour the services rely on, for example a duplicate SKU returns 409 (unique violation `23505`).
5. Writes by triggers or RPCs (outbox, audit) must still happen in the caller's transaction.

## File structure (new files under `ops-hub/apps/api/src/`)
- `supabase/config.ts`: reads and validates the backend selection and the Supabase env vars.
- `supabase/request-context.ts`: `AsyncLocalStorage` holding `{ userId }` for the current request.
- `supabase/with-org.ts`: `withOrg(pool, orgId, work)`. It runs a transaction as `authenticated` with claims when there's a request user, and as the service context otherwise.
- `supabase/permissions.ts`: maps ops-hub `Permission` keys to the database permission keys.
- `supabase/auth.ts`: Supabase Auth login and token verification, plus a loader for the `users`, `roles`, and `role_permissions` profile.
- `supabase/authenticator.ts`: a `RequestAuthenticator` for Supabase mode.
- `catalog/supabase-store.ts`, `inventory/supabase-store.ts`, `stock/supabase-store.ts`, `customers/supabase-store.ts`, `orders/supabase-store.ts`, `audit/supabase.ts`: Supabase stores, one per module, each implementing the existing interface.
- `supabase/migrations/2026111803xxxx_*.sql`: schema additions the ported modules need.

## Phases
- **Phase 0, foundation** (tasks 1–4): backend switch, request context, `withOrg`, permission mapping, Supabase Auth, authenticator, and `requirePermission` checking a permission set.
- **Phase 1, core modules matching existing tables** (tasks 5–10): catalog, locations and bins, stock ledger and reservations, customers, orders with items, events and payments, and audit.
- **Phase 2, users and roles admin** on `users` / `roles` / `user_locations`.
- **Phase 3, modules with no table yet:** one migration plus one store per module (shipments, Shopify, COD and settlements, returns, purchasing, CRM, and so on), in roadmap order.
- **Phase 4:** switch the default backend to Supabase once Phases 0–2 pass end to end.

---

### Task 1: Backend config, request context, `withOrg`
- [ ] Write `supabase/config.ts` with `dbBackend(): "postgres" | "supabase"` (default `postgres`) and `supabaseSettings()`, which throws if any of the three env vars is missing.
- [ ] Write `supabase/request-context.ts` with `runWithUser(userId, fn)` and `currentUserId()`.
- [ ] Write `supabase/with-org.ts`. It validates the UUID, opens a transaction, and either sets `request.jwt.claims` to `{sub, role:'authenticated'}` and runs `set local role authenticated`, or uses the service context. It commits or rolls back and releases the client.
- [ ] Unit test with a fake pool, checking the exact SQL sequence for the user case and the service case, and rollback on error.
- [ ] Commit.

### Task 2: Permission mapping and the `requirePermission` change
- [ ] Write `supabase/permissions.ts`. Each ops-hub `Permission` maps to a list of database keys, and holding any one of them satisfies it. `settings:read` is satisfied by membership alone.
- [ ] Add an optional `permissions?: readonly string[]` (database keys) to `AuthUser`.
- [ ] In `requirePermission`, when `user.permissions` is set, check it through the map. Otherwise keep `can(role, permission)`.
- [ ] Unit tests: every ops-hub permission has a mapping; `warehouse_staff` keys pass `inventory:write` and fail `products:write`; the Postgres path is unchanged.
- [ ] Commit.

### Task 3: Supabase Auth and the profile loader
- [ ] `SupabaseAuth.login(email, password)` calls `POST {SUPABASE_URL}/auth/v1/token?grant_type=password` and returns `{accessToken, refreshToken, expiresIn}`. A 400 becomes the existing generic invalid-credentials error.
- [ ] `SupabaseAuth.verify(token)` calls `GET /auth/v1/user` and returns the user id and email. Results are cached in memory for 60 seconds, keyed by SHA-256 of the token.
- [ ] `loadProfile(pool, userId)` reads `users`, `roles`, and `role_permissions` in the service context and returns `{orgId, roleName, permissions[], active}`. It returns null when there is no row or the user is inactive.
- [ ] Unit tests with a stubbed `fetch`; a gated live test against Supabase.
- [ ] Commit.

### Task 4: Authenticator, auth routes, and wiring in Supabase mode
- [ ] `SupabaseRequestAuthenticator.authenticate(req)` reads `Authorization: Bearer <jwt>`, verifies it, loads the profile, and returns `{kind:'user', user}` with `tenantId = orgId` and the permissions set. It also calls `runWithUser` so later store calls run as that user.
- [ ] Add `POST /v1/auth/login`, `GET /v1/auth/me`, and `POST /v1/auth/bootstrap` (which calls `bootstrap_organization`) for Supabase mode.
- [ ] In `buildFullApp`, branch on `dbBackend()`. In Supabase mode, use the Supabase authenticator and stores for the modules ported so far. Other modules keep running on the Postgres stores until they are ported.
- [ ] Gated live test: sign up a user, bootstrap an organization, log in, call `GET /v1/auth/me`, then delete the user and organization.
- [ ] Commit.

### Tasks 5–10: one module per task (catalog, locations and bins, stock, customers, orders, audit)
For each task:
- [ ] Add a migration for any columns the existing record types need (for example `products.tags`, `products.images`, `variants.dimensions`, `variants.images`, `variants.updated_at`).
- [ ] Write the Supabase store, implementing the existing interface method by method. Map `organization_id` to `tenantId`. Translate `23505` to the module's duplicate error.
- [ ] Write a gated live test that runs the module's existing service tests against the Supabase store.
- [ ] Add it to the wiring branch.
- [ ] Commit.
