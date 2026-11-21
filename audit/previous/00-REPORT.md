# Project audit — Operix ERP (2026-11-16)

Scope: the whole working tree at `/Users/ahmedaboelsnoon/Desktop/PROjects/ERP`, branch `feature/manager-requests-mr`. Modules audited: `ops-hub/apps/api`, `ops-hub/apps/web`, `ops-hub/packages/db`, the top-level project (legacy root Next.js app, `genz-portal`, `docs`, scripts). Method: four parallel read-only researchers, then spot checks by the orchestrator. No project file was modified by the audit.

## 1. Summary

Operix is a multi-part e-commerce operations system. The active product is `ops-hub`, a pnpm TypeScript monorepo: a Fastify 5 API, a React 18 + Vite ops console, Drizzle with Postgres 16, Redis, and an MCP server. Its test suite is strong on paper (102 test files; 688 API/package tests pass with database tests on; 97 web tests pass), and CI is defined. Health is mixed. The core API is well built, but the repository around it is not clean: the root Next.js app is deleted in the working tree, the `genz-portal` nested project has an empty manifest and a committed-looking API key, and the web app does not compile. The top risks are below.

Top five risks:
1. **Committed secrets** — `genz-portal/.env:9` holds a non-empty `GOOGLE_GENAI_API_KEY` (53 characters), tracked in the nested repo. Root `.env.local` secrets (service-role key, database URL, JWT and API secrets) were committed in history (commit `1d300fee`). Whether these values are still live is **unverified**; rotation is already requested in `NEEDS_FROM_YOU.md`.
2. **Sandbox reset is unguarded** — `ops-hub/apps/api/src/phase4/routes.ts:97-101` wipes ten tenant tables for any user with `settings:write`, with no environment check (verified by the orchestrator).
3. **Web app does not compile** — `ops-hub/apps/web/src/pages/reports/ReportsPage.tsx` has broken JSX (`dir="ltr"` inside `className`) and missing imports; it is routed at `/reports`. The orchestrator's typecheck reproduced 50 errors, all in that file.
4. **Public cross-tenant order lookup** — `ops-hub/apps/api/src/tracking/routes.ts:11-29` returns order data by order number and phone with no tenant scope on the query and an unverified rate limit.
5. **No schema validation on request bodies** — `request.body` is read in about 90 places across 51 API files with casts and no validation (largest: `phase3/routes.ts:86`, `phase2/routes.ts:80`, `orders/routes.ts:41`). Malformed input reaches the services.

## 2. Feature table

File counts and test presence come from the feature-map files; the gap counts are the workers' totals. The web figures are interim (see section 6).

| Feature area | Location | Has tests | Open gaps (critical / high / medium / low) |
|---|---|---|---|
| Orders, catalog, inventory, stock | `ops-hub/apps/api/src`, `packages/db` | yes (integration suites) | included in API total |
| Returns, refunds, exchanges | `apps/api/src/returns`, `phase2` | partial (policy and list-contract) | included in API total |
| Leads, delivery analytics, warehouse, observability (new this session) | `apps/api/src/leads`, `delivery-analytics`, `warehouse`, `observability` | unit and database tests added | included in API total |
| Shipments, Bosta, webhooks | `apps/api/src/shipments`, `integrations/bosta`, `webhooks` | yes | included in API total |
| Phase 4 (sandbox, playbooks, agents) | `apps/api/src/phase4`, `playbooks` | no test file for accounting, playbooks, phase4 | included in API total (H1) |
| Tracking (public) | `apps/api/src/tracking` | unverified | included in API total (H2) |
| Ops console (all pages) | `ops-hub/apps/web/src/pages` | no routed page has a test | web: 2 / 3 / 5 / 4 (interim) |
| Legacy root Next.js app | deleted in working tree; in HEAD | n/a | root: 2 / 6 / 6 / 9 |
| `genz-portal` | nested repo | unverified | included in root total |

API totals: 0 critical, 7 high, 9 medium, 12 low (28).
Root totals: 2 critical, 6 high, 6 medium, 9 low (23).
Web totals (interim): 2 critical, 3 high, 5 medium, 4 low (14).

## 3. Verified findings (orchestrator spot checks)

- `genz-portal/.env` contains `GOOGLE_GENAI_API_KEY` with a 53-character value; the file is tracked in the nested `genz-portal` repository. Value not printed here.
- `genz-portal/package.json` and `genz-portal/src/package.json` are 0 bytes and not tracked in HEAD (`genz-portal/nul` is also 0 bytes).
- `ops-hub/apps/api/src/phase4/routes.ts:97-101`: sandbox reset requires only `settings:write` and has no environment gate.
- `ReportsPage.tsx` compile failure reproduced by `tsc --noEmit` (50 errors, all in that file).

## 4. Reorganization status

**Proposed, not approved, not applied.** `04-reorganization-plan.md` was not written, because the top-level project has no clean folder structure to propose yet. Candidate moves (for discussion only):
- Remove or archive the deleted root app's remnants and the stray `genz-portal/nul`.
- Resolve the two conflicting Supabase schema files (`SUPABASE_SCHEMA.sql` and `SUPABASE_COMPLETE_SCHEMA.sql`) and the overlapping env templates (`.env.example`, `.env.firebase.example`).
- Decide whether `genz-portal` stays in this repo; its `.gitignore` entry (`/genz-portal/`) hides its nested repo.
- `CLEANUP_PROJECT.sh:161-163` would delete `SUPABASE_SCHEMA.sql` and `SUPABASE_RLS_POLICIES.sql` if run. Do not run it until the schema decision is made.

No deletion is proposed without proof of non-use; none has been proven yet.

## 5. First ten next steps (in order)

1. Rotate the Google GenAI key, the Supabase service-role key, the database URL, and the JWT and API secrets (`NEEDS_FROM_YOU.md` items 1.1–1.3); then remove `genz-portal/.env` from its repository history.
2. Add an environment gate to `POST /v1/sandbox/reset` (refuse outside a sandbox environment; add a test).
3. Fix `ReportsPage.tsx` (JSX quoting at lines 81, 89, 97, 105, 117, 217; missing `Breadcrumbs` and `Input` imports; unused `useToast`), then re-run `tsc`.
4. Scope the public tracking lookup to a tenant and require a second factor (order number and phone), and confirm the rate limit.
5. Add request-body validation (zod or Fastify JSON schema) to the highest-risk routes first: `phase3`, `phase2`, `orders`.
6. Restore `genz-portal/package.json` from HEAD (2320 bytes) and add run instructions.
7. Align the Node version: CI uses 22, `ops-hub/package.json` says `>=20`, `.nvmrc` says 24.22.1. Pick one.
8. Add timeouts to outbound fetches (`bosta/adapter.ts`, `http-carrier-adapter.ts`, `shopify/outbound.ts:197`, `webhooks/outbound-service.ts:187`).
9. Add `VITE_API_URL` to `ops-hub/.env.example` and document the 18 missing API env vars in `ops-hub/README.md`.
10. Decide the Supabase/Firebase question and delete or archive the stale SQL and env templates; add tests for the modules listed without any (accounting, playbooks, phase4).

## 6. What was skipped and why

- **Web gap check is interim.** The web researcher was still running background work when its report arrived; its counts may change.
- **Reorganization plan (phase 4)** was not written; it needs the decisions in section 4 first.
- **Live status of the committed keys** is unverified; no external service was contacted.
- **Generated and binary folders** were excluded: `Skills/` (8,190 files, reference material), `.toolchain/`, `node_modules`, `.git`, build output, and `.claude/worktrees/` (copies of the project).
- **Unverified items** are marked as such in the four gap files: the root CI job graph beyond its header, the `genz-portal` test setup, whether the 41 skipped database test blocks run in CI, and the `AdminTokenManager` wiring.
- **Grep-based checks** (for example, the 15 queries without an error branch in the web app) are estimates and are marked unverified.

## 7. Source files

- `01-inventory.md`, `02-stack.md`
- `03-feature-map-api.md`, `03-feature-map-web.md`, `03-feature-map-root.md`
- `05-gaps-api.md`, `05-gaps-web.md`, `05-gaps-root.md`

## 8. Remediation status (2026-11-16, after the fix pass)

Fixed in code and verified (API suite 695/695 with database tests on; web tests 97/97; API typecheck clean; lint at the original 30):
- Sandbox reset is refused unless `SANDBOX_RESET_ENABLED=1` and not in production (audit H1). Tested.
- `ReportsPage.tsx` compiles (broken `dir` quoting, missing `Breadcrumbs`/`Input` imports, unused code). Duplicate route entries in `router.tsx` removed.
- Outbound calls to Bosta, Posta/J&T, Shopify and webhook receivers now have a 15-second timeout (`integrations/fetch-timeout.ts`). Tested against a hung server.
- Production startup fails when a carrier key or base URL is missing (audit H3). Tested. Development defaults are unchanged.
- The demo seed refuses to run in production (audit H7 for `packages/db/src/seed.ts`).
- `genz-portal/package.json` and `genz-portal/src/package.json` restored from the nested repo's HEAD (both 2320 bytes; were 0 bytes).
- Every environment variable read by the code is documented in `ops-hub/.env.example`, commented out so copying the file keeps the defaults working (audit L2, `VITE_API_URL`).

Not fixed, and why:
- **Rotate the leaked keys** (critical). This needs your action in each provider's dashboard, then removing `genz-portal/.env` from the nested repo's history. I haven't contacted any provider.
- **Public tracking lookup** (audit H2, `tracking/routes.ts`). Fixing it means changing how customers prove who they are (for example a tracking link with a token). That is a product decision.
- **Request-body validation** (audit H6, about 90 places). Too large for one pass; I'd start with `phase3`, `phase2` and `orders`.
- **Five uncommitted web files still fail to compile** (40 type errors): `ApiKeysPage.tsx` (21), `CustomersPage.tsx` (8), `SettingsPage.tsx` (5), `DashboardKpis.tsx` (4), `TrackPage.tsx` (2). The audit missed them. They contain undefined names (`navigate`, `canManageCustomers`, `error`), missing imports, and API shape mismatches. The right fix depends on the intended permissions and API shapes.
- **`ReportsPage` permission check removed.** It was unused, so the page does not check `reports:write` today. Decide whether the export action should be gated.
- **Node version** (CI 22, `package.json` >=20, `.nvmrc` 24.22.1) and the **Supabase vs Firebase** schema and env files: decisions needed. `CLEANUP_PROJECT.sh` still deletes two schema files if run; do not run it until that is decided.
- **`genz-portal` placement** (nested repo, ignored by the root `.gitignore`): decision needed.
- **Missing tests** for accounting, playbooks and phase4; and the WhatsApp stub in production wiring. Not started.
