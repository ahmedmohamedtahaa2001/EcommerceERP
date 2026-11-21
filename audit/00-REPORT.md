# Operix ERP — Senior Project Audit (2026-11-18)

Detail files:
- `01-inventory.md`: files and git state
- `02-stack.md`: tools, commands and CI
- `03-feature-map.md`: where each module lives
- `04-reorganization-plan.md`: proposed moves, **not applied**
- `05-gaps.md`: every finding with path, line, severity and status

The previous audit (2026-11-16) is in `previous/`.

## 1. Summary

Operix is an ecommerce operations ERP for the Egyptian market: catalog, stock ledger, orders, COD, couriers, Shopify, returns, purchasing and CRM.

The working product is **`ops-hub/`**, a TypeScript monorepo (Fastify API, React web app, Drizzle on its own Postgres) with 78 API test files and an active commit history. The original root Next.js app is retired; its files are deleted in the working tree.

Today the Supabase project was rebuilt with a role-based schema. That rebuild is solid now:
- 27 tables, with row-level security on all of them
- 7 roles, scoped per location
- the stock ledger
- 3 migrations, tested by 41 rollback-only checks

But **no code uses that Supabase schema yet.** The product and the database now model the same business twice.

### Top five risks
1. **Exposed Supabase secret key (critical, C0/C1).** The current secret and publishable keys are hardcoded in the tracked `DEPLOY_TO_VERCEL.sh`. Older keys and connection strings are in git history, and the repo has a GitHub remote. They are redacted in the working copy, but **the key must be rotated.**
2. **Two sources of truth (high, B1).** ops-hub (Drizzle, `tenant_id`, about 80 tables) and Supabase (`organization_id`, 27 tables) disagree. One has to become the target.
3. **RBAC holes, now closed (were critical, A1/A16).** An internal stock function was callable by any signed-in user, and two admin-takeover paths existed. All three were found, fixed on the live database, and tested.
4. **Untested integration code (medium, D2).** The Shopify integration (18 files) and shipments (9 files) have no matching tests, even though they handle real money and orders.
5. **Uncommitted state (medium, D5).** 260 changes are uncommitted, including untracked migrations `0029`–`0036`. A partial commit will fail CI.

## 2. Feature table (ops-hub unless noted)

| Feature | API files | Tests | Open gaps (by severity) |
|---|---|---|---|
| Catalog / Products | 7 | yes | — |
| Inventory + stock ledger | 22 | yes | — |
| Warehouses / Putaway / Bins | 6 | yes | — |
| Receiving | 2 | **no** | medium (tests) |
| Orders | 16 | yes | low (SLA placeholder) |
| Customers | 5 | yes | — |
| Analytics / Reports / KPIs | 9 | partial | — |
| Bulk / Import / Export | 7 | yes | — |
| Audit log | 4 | yes | — |
| Users / Settings / Auth / RBAC / API keys | 27 | yes | — |
| Outbox / Webhooks / DLQ | 8 | partial | medium (DLQ tests) |
| Shipments / Couriers | 9 | **no** | medium ×3 (tests, placeholder keys, placeholder endpoints) |
| Shopify | 18 | **no** | medium (tests) |
| COD / Settlements / Payments | 9 | partial | medium (tests) |
| Returns / Risk | 6 | yes | — |
| Purchasing / Suppliers | 4 | partial | medium (tests) |
| CRM / Inbox / Leads / Tickets | 8 | partial | medium (tests) |
| Notifications / Automations | 10 | partial | medium (WhatsApp stub) |
| **Supabase RBAC schema** (`supabase/`) | 3 migrations | **yes (41 checks)** | high ×1 (order RPCs), medium ×3, low ×4 |

## 3. Reorganization status

**Proposed, not applied** (`04-reorganization-plan.md`):
- Archive the 6 legacy Supabase SQL files and 6 root-app scripts.
- Delete the unused `hooks/`, the empty `utils/` and `genz-portal/nul`.

No code imports any of these. Waiting for your approval.

## 4. First ten next steps, in order
1. **Rotate the Supabase secret key and the DB password now.** Do it in Dashboard → Settings → API Keys and Database. Then update `.env.local`, and delete the duplicate keys from `.env`.
2. **Decide what to do with the git history.** Either purge the keys with `git filter-repo` and force-push, or accept the exposure once the keys are rotated.
3. **Choose the target database.** Option (a): move ops-hub onto Supabase and port its RBAC to the new schema. Option (b): keep ops-hub on its own Postgres and drop the Supabase track. Everything else depends on this.
4. **Commit ops-hub's work in progress** (schema, migrations `0029`–`0036`, journal) as one change so CI stays green. Commit the root-app deletion separately.
5. **Approve or adjust `04-reorganization-plan.md`.**
6. **If Supabase is the target:** add the order RPCs (`create_order`, `reserve_order`, `cancel_order`, A15) and an invite and accept flow (A20).
7. **Fix the transfer gaps:** `receive_transfer` must handle every line and write audit rows (A12), and references should be per organization (A13).
8. **Add tests for Shopify and shipments**, the largest untested folders.
9. **Make the API fail at startup in production** when courier keys are placeholders (C4), and complete `ops-hub/.env.example` (D1).
10. **Replace the WhatsApp stub** with a real provider (D3).

## 5. What was skipped and why
- **Moving files:** the skill requires your approval first.
- **Rewriting git history:** destructive and outward-facing (force-push), so it needs your decision.
- **Rotating keys:** only you can do it in the Supabase dashboard.
- **Running ops-hub's own test suite:** it needs Docker Postgres and Redis. Nothing in ops-hub was changed by this audit.
- **Auditing `genz-portal/` in depth:** it's a separate, gitignored app.
- **Tracing every route for missing auth guards in ops-hub:** the first pass ran out of budget (unverified, see `05-gaps.md`).

## Changes made during this audit
- **Live Supabase:** applied `supabase/migrations/20261118010000_rbac_security_fixes.sql` and `20261118020000_rbac_escalation_hardening.sql`.
- **New tests:** `supabase/tests/` (run with `npm i && npm test`). 41/41 pass. All tests are rollback-only.
- **Redaction:** removed the hardcoded Supabase keys from `DEPLOY_TO_VERCEL.sh` (working copy only; history is unchanged).
- **Preserved:** moved the earlier audit files to `audit/previous/`.
