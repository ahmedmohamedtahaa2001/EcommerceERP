# 01 — Inventory (2026-11-18)

## Git state
- Branch `feature/manager-requests-mr`. Latest commit `150530b1c [I-04] product/SKU import`.
- 260 uncommitted entries:
  - **Deleted:** the whole root Next.js app. That covers `app/` (57), `lib/` (20), `components/` (6), `db/` (4) and `types/` (2), plus root files `package.json`, `next.config.js`, `tsconfig.json`, `middleware.ts`, `tailwind.config.js`, `vitest.config.ts`, the firebase rules, and others. 6 files under `ops-hub/` are also deleted.
  - **Modified:** 50 under `ops-hub/` (API services, web pages, db schema files, `migrations/meta/_journal.json`, `contracts/src/openapi.ts`), plus `ROADMAP.md`.
  - **Untracked:** 84 under `ops-hub/`. These are new API modules (cod, leads, warehouse, sandbox, observability, operations, delivery-analytics), 17 tests, new web pages, and Drizzle migrations `0029`–`0036`. At the root: `supabase/`, `hooks/`, `audit/`, `compatators/`, `docs/design/rbac-erp-schema.md`, `SUPABASE_FIXES_DRAFT.sql` and `NEEDS_FROM_YOU.md`.

## Layout
- `ops-hub/` is the live monorepo:
  - apps: `api`, `web`, `mcp`
  - packages: `contracts`, `db`, `domain`, `events`, `integrations`, `shared`
  - also `automations/`, `fixtures/`, `scripts/`, `tests/`
- `genz-portal/` is a separate Next.js + Firebase app.
- `supabase/migrations/20261118000000_clean_rbac_schema.sql` is the new Supabase schema, applied 2026-11-18.
- `hooks/` holds `useApi.ts`, `useAuth.ts` and `useInventory.ts`. They are untracked and nothing references them.
- `docs/` holds about 394 tracked files. Almost all are reverse-engineering and MCP tool docs (ghidra, apk, pcap) unrelated to the ERP.
- `.github/workflows/` holds 36 workflows. Only `ops-hub-ci.yml` relates to the ERP; the rest look inherited from another project.
- `utils/` is empty. `compatators/` holds competitor notes.
- Root SQL files: `SUPABASE_COMPLETE_SCHEMA.sql` (566 lines), `DEMO_DATA.sql` (364), `RLS_SETUP.sql` (294), `SUPABASE_RLS_POLICIES.sql` (215), `SUPABASE_SCHEMA.sql` (203), `SUPABASE_FIXES_DRAFT.sql` (81).

## Counts
- Tracked files by folder: `ops-hub` 563, `docs` 394, `app` 57 (deleted), `.github` 52, `lib` 20 (deleted).
- Source files on disk by extension: `.ts` 473, `.tsx` 238, `.sql` 38.

## Largest source files (lines)
1. `ops-hub/packages/contracts/src/openapi.ts`: 1537
2. `genz-portal/src/components/requests/RequestDetailsDialog.tsx`: 1242
3. `genz-portal/src/components/requests/UpdateRequestStatusDialog.tsx`: 1094
4. `ops-hub/apps/api/src/integrations/shopify/product-sync.ts`: 993
5. `genz-portal/src/components/requests/RequestForm.tsx`: 957
6. `supabase/migrations/20261118000000_clean_rbac_schema.sql`: 920
7. `ops-hub/apps/web/src/pages/products/ProductDetailPage.tsx`: 885

## Root Next.js app
It can't run. `app/`, `lib/`, `components/`, `package.json` and `next.config.js` are all gone from disk.

The earlier audit run (2026-11-16) is preserved in `audit/previous/`.
