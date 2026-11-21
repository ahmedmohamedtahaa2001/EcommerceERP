# 05 — Gap Analysis (2026-11-18)

Severity: critical / high / medium / low.
Status: **FIXED** means applied and tested on the live Supabase project. **OPEN** means not yet done.

## A. Supabase migration (`supabase/migrations/20261118000000_clean_rbac_schema.sql`)

| # | Where | Severity | Finding | Status / fix |
|---|---|---|---|---|
| A1 | line 915 (`grant execute on all functions`) + line 569 `_bump_balance` | **critical** | `_bump_balance` is a security-definer function with no checks, and it was executable by every signed-in user. Any logged-in user could change any organization's stock with no movement or audit row. Postgres's default `PUBLIC` execute grant also exposed it to `anon`. | **FIXED** in `20261118010000_rbac_security_fixes.sql` §1: revoked from public, anon and authenticated, then the 7 API functions were re-granted explicitly. Tested. |
| A2 | line 508 `seed_org_roles` | high | Any user could call it for any organization. | **FIXED** (§1, revoked). Tested. |
| A3 | no insert policy on `organizations` | high (missing feature, not a hole) | There was no way to create the first organization or admin through the API. | **FIXED** (§3): added `bootstrap_organization(name, slug, full_name)`. It refuses if the caller already belongs to an organization. Tested. |
| A4 | lines 800–802 `users_write` | high | A user with `users:manage` could change their own role or grant `org_admin`. | **FIXED** (§2): trigger `users_guard_role` blocks changing your own role and blocks granting a role that holds permissions you don't have. Tested. |
| A5 | lines 794–796 `role_permissions_write` (789 is `roles_write`) | high | `roles:manage` allowed adding any permission to any role, so a holder could escalate to everything. | **FIXED** (§2): you can only grant permissions you hold, and system roles are read-only. Tested. |
| A6 | line 881 `orders_insert`, line 889 `order_items_insert` | medium | Neither checked location scope, so a sales agent scoped to shop A could create orders at location B. | **FIXED** (§4). |
| A7 | lines 913–915 | medium | There were no default privileges, so future objects would get Supabase's default grants. | **FIXED** (§1, `alter default privileges`). |
| A8 | tables with `updated_at` | medium | No trigger maintained `updated_at`. | **FIXED** (§5) on users, products, customers and orders. |
| A9 | whole file | medium | Foreign keys and the columns the RLS helpers look up had no indexes. | **FIXED** (§6): 24 indexes added. |
| A10 | line 914 | low | Direct writes were possible on tables meant to be written only by functions. | **FIXED** (§1): revoked insert, update and delete. |
| A11 | lines 870–875 `customers_public` | medium | The view runs as owner and bypasses RLS. Its filter is `app_has_perm(organization_id, 'customers:read')`, which reads `auth.uid()` internally, so it is correct today but fragile. | OPEN: replace it with a security-definer function, or document it. |
| A12 | `receive_transfer` | medium | Variants missing from the payload are never processed, so their `in_transit` quantity gets stuck. `dispatch_transfer` and `receive_transfer` also write no `audit_logs` rows. | OPEN: loop over every transfer line, treating a missing line as 0 received, and add audit inserts. |
| A13 | line 653 `transfer_ref_seq` | low | The sequence is global, so transfer references aren't per organization. | OPEN: use a per-organization counter like `order_number_counters`. |
| A14 | line 708 | low | The four-eyes check compares only against `dispatched_by`, so the creator of a transfer can still receive it. | OPEN: decide whether the creator should be excluded too. |
| A16 | fixes migration §2: the trigger fired only on `update of role_id` | **high** | A `users:manage` holder could rewrite `users.id` to take over an admin's row, or deactivate every admin, without the guard running. Found by review. | **FIXED** in `20261118020000_rbac_escalation_hardening.sql`: column-level update grants, the guard runs on every update, `id` and `organization_id` are immutable, and you can only manage users you outrank. Tested. |
| A17 | users | high | An organization could be left with no active admin. | **FIXED**: deferred constraint trigger `users_keep_admin`. Tested. |
| A18 | `user_locations`, `roles.all_locations` | medium | Location scope could be escalated: you could assign locations to yourself, or create an `all_locations` role. | **FIXED**: guard triggers. Tested. |
| A19 | `role_permissions` UPDATE, `roles.is_system` | medium/low | Permissions could be moved off a system role, and a custom role could be flipped to `is_system`. | **FIXED**: UPDATE revoked, flip blocked. Tested. |
| A20 | `bootstrap_organization` | medium | An admin of another organization can insert a `users` row for any signed-up account that has no organization yet. That blocks the person's own bootstrap and puts them into the admin's organization. | OPEN: add an invite and accept flow (`invitations` table). |
| A21 | `app.bootstrap` flag | low | No client path can set it today (PostgREST doesn't expose `set_config`), but the bypass rests on a setting. | OPEN: gate it on a private-schema token instead. |
| A22 | `bootstrap_organization` | low | A slug collision raises a raw 23505 error, and there's no rate limit on creating organizations. | OPEN: map the error to `slug_taken` and validate the slug format. |
| A15 | no order RPCs | high | The orders flow (number generation, reserve, consume, cancel) has no functions yet. Order numbers can't be generated through the API, because `order_number_counters` has no write grant. | OPEN: add `create_order`, `reserve_order` and `cancel_order` RPCs. |

## B. Two databases, one product

| # | Where | Severity | Finding | Fix |
|---|---|---|---|---|
| B1 | `ops-hub/packages/db/src/client.ts:6-10`, `ops-hub/.env.example:1`, `ops-hub/docker-compose.yml` | **high** | ops-hub, the live code, runs on its own Drizzle Postgres (`tenant_id`, `memberships`, roughly 80 tables). The new Supabase schema (`organization_id`, 27 tables) is used by no code at all. The two schemas model the same domain differently. | **Decision needed:** either point ops-hub at Supabase and port its RBAC to the new model, or treat Supabase as the target for a new frontend. Don't keep two sources of truth. |
| B2 | root `SUPABASE_COMPLETE_SCHEMA.sql`, `SUPABASE_SCHEMA.sql`, `DEMO_DATA.sql` (line 27 `warehouses`, line 143 `inventory`), `RLS_SETUP.sql`, `SUPABASE_RLS_POLICIES.sql`, `SUPABASE_FIXES_DRAFT.sql` | medium | These target the dropped schema. Running any of them would fail or restore the old model. | Move them to `docs/archive/` (see 04 plan). |
| B3 | `DEPLOY_TO_VERCEL.sh:145-151`, `CLEANUP_PROJECT.sh:71`, root `.env.example:38-40` | low | They refer to the deleted root Next.js app. (The secret in `DEPLOY_TO_VERCEL.sh` is item C0.) | Archive or rewrite them for ops-hub. |

## C. Security

| # | Where | Severity | Finding | Fix |
|---|---|---|---|---|
| C0 | `DEPLOY_TO_VERCEL.sh:149,152` (tracked, committed in `7434fc031`; remote `neworigin` → GitHub `EcommerceERP`) | **critical** | The **current** Supabase publishable and secret keys (the same values as in `.env`) are hardcoded in a tracked file that was very likely pushed. Found by review. | Values redacted in the working copy. **Rotate the secret key now.** Then purge history with `git filter-repo` and force-push (needs your decision). |
| C1 | commits `7434fc031`, `c99264c49`, `111be427d`, `96345b0f5`, `056a98c88`; `1d300fee7` later untracked the files | **critical** | Supabase secret and service-role keys and DB connection strings were committed to git history. Whether they are the current keys is unverified. | Rotate the Supabase secret key, service-role key and DB password. If the repo was ever pushed, purge history with `git filter-repo`. |
| C2 | `.env:16-20` | high | The live DB password and secret key are in plaintext in `.env`. The file is gitignored (`.gitignore:82-85`), but both values were printed in this session. | Rotate both, and keep only `DATABASE_URL` in `.env.local`. |
| C3 | `.env:20` | low | The `supabase_db_password` value contains an unescaped `'`, so shell or dotenv parsers may read it wrong. | Rewrite it as `SUPABASE_DB_PASSWORD="..."`. |
| C4 | `ops-hub/apps/api/src/wiring.ts:201,208,213` | medium | The BOSTA, POSTA and JT API keys fall back to `"placeholder"`. | Fail at startup when they're missing and `NODE_ENV=production`. |
| C5 | `ops-hub/apps/api/src/integrations/http-carrier-adapter.ts:26`, `integrations/bosta/adapter.ts:24` | medium | The carrier endpoints are placeholders that haven't been verified against the real APIs. | Verify them against the carrier docs before going live. |
| C6 | root `.gitignore` | low | It doesn't cover `.env.production` or other `.env.*` variants. | Add `.env.*` with a `!.env*.example` exception. |
| — | `shipments/webhook-signature.ts:6-17`, `integrations/shopify/inbound.ts:47` | ok | Real HMAC checks with constant-time compare. ROADMAP's "placeholder" notes for these are out of date. | Update the ROADMAP notes. |

## D. Config, tests, completeness (ops-hub)

| # | Where | Severity | Finding | Fix |
|---|---|---|---|---|
| D1 | `ops-hub/.env.example` | medium | At least 20 env vars read by the code are missing from it, for example `BOSTA_API_KEY`, `BOSTA_WEBHOOK_SECRET`, `SMTP_HOST`, `REFUND_APPROVAL_THRESHOLD_MINOR` and `PORT`. | Add them with comments. |
| D2 | `ops-hub/apps/api/tests/` | medium | No test name matches shipments (9 files), the Shopify integration (18), receiving, settlements, payments, reconciliation, accounting, purchase-orders, suppliers, crm, inbox, dlq, observability, automations or playbooks. Combined tests may cover some of these (unverified). | Add focused tests for the largest folders first: Shopify, then shipments. |
| D3 | `ops-hub/apps/api/src/notifications/service.ts:104-105`, wired at `wiring.ts:315` | medium | WhatsApp sending is a stub that only records messages. | Add a real provider adapter. |
| D4 | `ops-hub/apps/api/src/orders/exception-sla.ts:4` | low | The exception SLA is a placeholder. | Make it a per-type SLA table. |
| D5 | git working tree | medium (release-process risk) | 260 uncommitted entries. Migrations `0029`–`0036` are untracked while the schema and `_journal.json` are modified, so the CI `db:generate` no-diff check will fail on a partial commit. | Commit ops-hub's schema, migrations and journal together. |
| D6 | ROADMAP P2-S6-T05 | low (unverified) | Cycle counts are marked done, but no `cycle-counts` folder was found. | Check whether the code lives somewhere else. |
| D7 | `ops-hub/package.json` vs a package manifest | low | TypeScript is `^5.7.0` in one and `^5.7.2` in the other. | Pin a single version at the root. |
