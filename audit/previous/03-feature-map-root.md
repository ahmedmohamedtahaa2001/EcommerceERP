# Feature map: root project (outside ops-hub)

Scope: everything in `/Users/ahmedaboelsnoon/Desktop/PROjects/ERP` except `ops-hub/`. Read-only audit, no project files changed.

## Key finding: the root Next.js app is deleted in the working tree

- `git status` shows 112 `D` entries (uncommitted deletions) for the root app: `app/`, `components/`, `lib/`, `db/`, `types/`, `styles/`, `tools/`, `package.json`, `package-lock.json`, `middleware.ts`, `next.config.js`, `tsconfig.json`, `vitest.config.ts`, `turbo.json`, `demo-full.png`, `demo-step1-login.png`, `firebase-schema.json`, `firestore.rules`, `storage.rules`, `knip*.json`, `product-page.liquid`, `test-login.*`.
- Confirmed absent on disk: `package.json`, `app`, `components`, `lib`, `db`, `types`, `middleware.ts`, `next.config.js`.
- Still present on disk: `utils/` (empty directory, no files).
- Because `package.json` is gone, no root `package.json` script can be checked by grep. Every "referenced by package.json" question below is answered as "not applicable, root manifest deleted" unless noted.
- The deleted files still exist in `HEAD` (`git ls-tree HEAD`), so they can be restored with `git checkout -- <path>` if the deletion was not intended.

## Top-level folders

| Folder | Purpose (one line, source) | Feature areas | File roles | Status |
|---|---|---|---|---|
| `ops-hub/` | Active ERP app ("Ops Hub"), pnpm monorepo. Source: `ops-hub/README.md` line 1 `# Ops Hub`. | Orders, returns, leads, warehouse, delivery, performance, Shopify integration, tenant settings, observability. Modules in `ops-hub/apps/api/src/*` and `ops-hub/apps/web/src/pages/*`. | entry: `apps/api`, `apps/web`; data: `packages/db` (Drizzle migrations 0001-0032, `src/schema`); tests: `apps/api/tests`; config: `pnpm-workspace.yaml`, `tsconfig.base.json`, `vitest.config.ts`; docs: `docs/` | Out of scope for this audit (separate auditor). Note: several untracked new modules (`leads`, `warehouse`, `delivery-analytics`, `observability`). |
| `genz-portal/` | "GenZ's Portal" Next.js + Firebase app. Source: `genz-portal/README.md` line 1-3. Has its own nested `.git`; the root `.gitignore` line 92 ignores `/genz-portal/`. | Portal pages (`src/`), Firebase Functions, Firestore rules and indexes, Gemini/Gmail integration. | entry: `src/`; logic: `functions/`; data: `firestore.rules`, `firestore.indexes.json`, `storage.rules`; config: `firebase.json`, `.firebaserc`, `next.config.ts`, `vercel.json`, `tsconfig.json`, `tailwind.config.ts`; docs: `docs/blueprint.md` (app spec), `docs/backend.json`, `docs/backlog.md`; secrets: `.env` (tracked in nested repo, see gaps) | `package.json` is 0 bytes in the working tree (HEAD has 2320 bytes). `nul` is a 0-byte Windows artifact committed to git. |
| `docs/` | Reverse-engineering toolkit docs for "REA". Source: `docs/index.md` line 5 `name: REA`, `text: Reverse Engineer Anything`. | APK, binary, Ghidra, IDA, Electron, Flutter, EVM, firmware, packet capture docs. About 110 files. | docs only; `docs/archive/` holds older Firebase/Supabase setup notes; `docs/error-contract.schema.json`, `docs/user-visible-errors.csv` | Does not describe the ERP. Mostly unrelated to root ERP. See gaps. |
| `Skills/` | Third-party agent skill packs. Source: each subfolder has its own `.git` or README (e.g., `Skills/rea/README.md`, `Skills/superpowers/README.md`). | `epic-design`, `frontend-ui-engineering`, `planning-with-files`, `rea` (full REA repo with `node_modules`), `superpowers` (full repo), `Senior project audit-v1` (dir + zip copy). | `SKILL.md` files; plugin manifests in `.claude-plugin` etc. | Vendored copies. `Senior project audit-v1` exists both as a folder and as `.zip` (duplicate). `Skills/rea` contains a `node_modules` directory. |
| `hooks/` | Three React hooks, not a harness hook system. Source: file headers `hooks/useApi.ts` line 1 `import { useState, useCallback } from 'react'`. Untracked in git. | `useApi`, `useAuth`, `useInventory` (client hooks for the deleted root app). | logic only, no tests, no config | Stale. These hooks target the deleted root app's API (`lib/api/...`). Untracked. |
| `.claude/` | Local Claude Code settings and worktrees. Source: `.claude/settings.local.json`. Untracked in git. | `settings.local.json` (permissions), `worktrees/` (7 agent worktrees plus `integration`). | config | Local-only. Worktrees are stale checkouts of the repo. |
| `.github/` | CI and repo governance for the REA repo plus `ops-hub` CI. Source: `.github/workflows/ops-hub-ci.yml` lines 7-24 (`ops-hub/**`); `.github/CODEOWNERS`. | 40+ workflows (`real-*.yml`, `ci.yml`, `release.yml`, `codeql`, `mutation.yml`), issue templates, `actions/npm-cache`, `actions/publish-mcp`. | config (YAML), governance (CODEOWNERS, templates) | Most workflows target REA, not ERP. Only `ops-hub-ci.yml` is ERP-related. |
| `utils/` | Empty directory. `ls -la utils` shows no files. | none | none | Stale/empty. |
| `.agents/`, `.codex-plugin/`, `.claude-plugin/`, `.freebuff/`, `.toolchain/`, `.husky/`, `.playwright-mcp/` | Tool plugin and agent manifests, git hooks, and Playwright MCP snapshots (279 entries in `.playwright-mcp/`). | — | config | `.freebuff/` is untracked and has `drwx------` permissions (contents not reviewed). |

## Top-level files

| File | Role | Referenced by docs/scripts? |
|---|---|---|
| `README.md` | REA readme (`README.md` line 8: "One MCP for reverse engineering across binaries, applications, and runtime behavior.") | — |
| `FEATURES.md` | Operix ERP feature guide (`FEATURES.md` line 1 `# Operix ERP`). | Not referenced by any script. Describes a different system than the README. |
| `CLAUDE.md` | Agent-teams guide for "Operix ERP". Describes Next.js 14 and `lib/agents/*.ts` (line 50, line 442 `framework: "Next.js 14"`). | Refers to files that no longer exist (`lib/agents/config.ts`). |
| `CONTRIBUTING.md` | REA contributing guide (`CONTRIBUTING.md` line 1 `# Contributing to REA`). | — |
| `SECURITY.md`, `LICENSE`, `DISCLAIMER.md`, `THIRD_PARTY_NOTICES.md` | Generic REA policy files. | — |
| `CHANGELOG.md` (461 KB), `ROADMAP.md` (135 KB) | Changelog and roadmap. | `ROADMAP.md` is modified in working tree. |
| `NEEDS_FROM_YOU.md` | ERP open-items list (Shopify, Bosta, secret rotation). Untracked. Lines 12-14 ask to rotate leaked Supabase service role, DB URL, `JWT_SECRET`, `API_SECRET`. | Not referenced by scripts. |
| `AUTOMATED_SETUP.sh` | Supabase setup helper. Lines 59-60 list `RLS_SETUP.sql` and `DEMO_DATA.sql`. | Referenced only by `CLEANUP_PROJECT.sh` line 132 (`mv`). Not by package.json (deleted). Stale. |
| `CLEANUP_PROJECT.sh` | One-off cleanup script. Moves `RLS_SETUP.sql` etc. into `docs/setup/` (lines 68-71), which does not exist, and `rm`s `SUPABASE_SCHEMA.sql` and `SUPABASE_RLS_POLICIES.sql` (lines 161-162) even though both still exist. Also `rm`s `SUPABASE_COMPLETE_REFERENCE.md` (line 163), which does not exist. | Self-contained. Stale: its actions were not applied, and running it now would break references. |
| `SETUP_TOOLS.sh` | Tool installer. Line 196 says "All tools installed via `./SETUP_TOOLS.sh`". | Self-referenced. |
| `DEPLOY_TO_VERCEL.sh`, `TEST_SUITE.sh` | Deploy and test helpers, both written for the deleted root app. | Not referenced elsewhere. Stale. |
| `install.sh` | REA installer (usage line 71). Also referenced in `docs/user-visible-errors.csv` lines 88-95. | REA-only. Not ERP. |
| `server.json`, `release-please-config.json`, `.release-please-manifest.json` | REA release/MCP metadata. | — |
| `DEMO_DATA.sql` | Demo seed data for Supabase. | Referenced by `AUTOMATED_SETUP.sh` lines 60, 156, 205 only. Duplicate concept of `db/seed.sql` (tracked in HEAD, 1218 bytes, deleted in working tree). |
| `RLS_SETUP.sql` | RLS policies (9 KB). | Referenced by `AUTOMATED_SETUP.sh` lines 59, 149, 205 and `CLEANUP_PROJECT.sh` line 68. |
| `SUPABASE_RLS_POLICIES.sql` | RLS policies (8 KB). Duplicates `RLS_SETUP.sql` purpose. | Targeted for `rm` by `CLEANUP_PROJECT.sh` line 161. Stale duplicate. |
| `SUPABASE_SCHEMA.sql` | Original schema (7 tables: companies, warehouses, products, inventory, stock_movements, users, audit_logs). | Targeted for `rm` by `CLEANUP_PROJECT.sh` line 162. Duplicate. |
| `SUPABASE_COMPLETE_SCHEMA.sql` | Newer schema (organizations, roles, plus the same inventory/products/users/warehouses/stock_movements/audit_logs, plus auth helper functions). | Moved by `CLEANUP_PROJECT.sh` line 71 to `docs/setup/` (missing). Stale vs `SUPABASE_SCHEMA.sql`; the two conflict (`companies` vs `organizations`). |
| `firebase-schema.json`, `firestore.rules`, `storage.rules` | Firebase data rules for the deleted root app. Deleted in working tree. | Not referenced by any script. |
| `product-page.liquid`, `test-login.js`, `test-login.ts` | Shopify product template and test scripts for the deleted root app. Deleted in working tree. | Not referenced. |
| `.env.example` | Documents REA analysis variables (`TARGET_URL`, `HEADLESS`, `SLOW_MO`, line 1 `Reverse Engineering Analysis Configuration`) and also Supabase vars (lines 38-40). | Mixed purpose. |
| `.env.firebase.example` | Firebase config template with Supabase fallback variables (lines 22-24). | Overlaps `.env.example` lines 38-40. |
| `.env.agents.example` | Agent-team variables (`ANTHROPIC_API_KEY` line 7, model names). Line 2 says "Copy this file to .env.agents.local". | Matches `CLAUDE.md` setup, which refers to deleted files. |
| `.env`, `.env.local` | Local env files. Both ignored by root `.gitignore` lines 82-83. `.env.local` holds Supabase and JWT values (see gaps). | Not tracked now. |
| `ops-hub/.env.example` | ERP env template: `DATABASE_URL`, `REDIS_URL` (lines 1-2). | Correct for ops-hub. |

## Files that look stale or duplicated

1. Two Supabase schemas: `SUPABASE_SCHEMA.sql` and `SUPABASE_COMPLETE_SCHEMA.sql` define overlapping tables with different tenancy models (`companies` vs `organizations`).
2. RLS duplicates: `RLS_SETUP.sql` and `SUPABASE_RLS_POLICIES.sql`.
3. Seed duplicates: `DEMO_DATA.sql` (root) vs `db/seed.sql` (deleted root, 1218 bytes in HEAD).
4. Setup scripts: `AUTOMATED_SETUP.sh`, `SETUP_TOOLS.sh`, `DEPLOY_TO_VERCEL.sh`, `TEST_SUITE.sh`, `CLEANUP_PROJECT.sh`, `install.sh`. Only `CLEANUP_PROJECT.sh` cross-references the others by moving them into `scripts/` (which does not exist either). Mostly stale.
5. Env docs: three env templates (`.env.example`, `.env.firebase.example`, `.env.agents.example`) plus `ops-hub/.env.example`. Supabase vars are repeated in two templates.
6. Firebase vs Supabase variants: `.env.firebase.example` vs `.env.example`; `firebase-schema.json` vs `SUPABASE_*.sql`.
7. `Skills/Senior project audit-v1` folder and `.zip` are the same content.
8. `hooks/` (3 untracked React hooks) target the deleted root app.
9. `genz-portal/nul` (0 bytes, Windows artifact) is tracked in its nested repo.
10. `.claude/worktrees/` holds 7 stale agent worktrees (untracked).
11. `docs/` (about 110 REA files) and `Skills/rea/` duplicate large portions of the REA repo.

## package.json, docs, and grep references

- Root `package.json`: deleted in working tree, so no scripts to cross-check.
- `ops-hub/package.json` is out of scope; ops-hub CI is referenced by `.github/workflows/ops-hub-ci.yml`.
- `.github/workflows/` references none of the root `*.sh` or `*.sql` files (grep for `SETUP_TOOLS`, `DEMO_DATA`, `SUPABASE_` returned no workflow hits).
- Referenced only by scripts or docs: `RLS_SETUP.sql` (AUTOMATED_SETUP.sh), `DEMO_DATA.sql` (AUTOMATED_SETUP.sh), `SUPABASE_*` (CLEANUP_PROJECT.sh).
- Referenced by nothing (unused): `SUPABASE_SCHEMA.sql` and `SUPABASE_RLS_POLICIES.sql` (only targeted for deletion), `firebase-schema.json`, `test-login.*`, `product-page.liquid`, `DEPLOY_TO_VERCEL.sh`, `TEST_SUITE.sh`, `SETUP_TOOLS.sh` (self-referenced only), `hooks/*`, `utils/`.
