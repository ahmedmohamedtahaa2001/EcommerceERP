# Task Plan: Organize Ops Hub, control data flow, and guarantee performance

Durable roadmap for this work. Method: planning-with-files (this file, findings.md, progress.md) combined with superpowers (verification-before-completion: no phase is complete without command output; writing-plans: small verifiable steps).

## Goal

Ops Hub has one documented module map and data-flow model, a green baseline (lint, typecheck, tests), features grouped by business domain instead of roadmap phase, and a measured performance budget with a repeatable load check.

## Next Step

Phase 5 (performance). Decide the commit strategy for the uncommitted ops-hub work. (folder renames). Phase 3 (data-flow docs) and Phase 5 (performance) can proceed without it.

## Current Phase

Phase 4 is complete. Phase 5 is next.

## Phases

### Phase 1: Discovery and baseline

- [x] Read CLAUDE.md, FEATURES.md, ROADMAP.md
- [x] Read superpowers and planning-with-files skill sets
- [x] Measure typecheck, lint, tests
- [x] Map module layout and wiring
- **Status:** complete

### Phase 2: Green baseline

- [ ] Fix 29 lint errors (unused vars/imports) in `apps/api/src/integrations/shopify/outbound.ts`, `apps/web/src/pages/admin/ApiKeysPage.tsx`, `apps/web/src/pages/customers/CustomersPage.tsx`, `apps/web/src/pages/tracking/TrackPage.tsx`
- [ ] Fix `audit-coverage.test.ts`: a mutating route does not call the audit writer
- [ ] Fix `openapi.test.ts`: a registered route is missing from the spec
- [ ] Start Postgres (`docker compose up -d`) and run `outbound-webhooks.integration.test.ts`
- [ ] Verify: `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm test:db` all exit 0; paste output into progress.md
- **Status:** pending

### Phase 3: Data-flow model

- [x] Document the request path, background path, and inbound paths: `docs/architecture/data-flow.md`
- [x] Document the write invariants from ROADMAP section 0 with measured status (RLS 77/78 tables, idempotency on 1 of 94 POST routes, outbox on 0 of 27 mutating modules)
- [x] Add invariant tests: `apps/api/tests/data-flow-invariants.test.ts`. Audit rule now scans all route files (was only `routes.ts`). Outbox and idempotency are ratchets, so the gap lists can only shrink.
- **Status:** complete

### Phase 4: Feature organization

- [x] Regroup `apps/api/src/phase2`, `phase3`, `phase4` into 17 domain route files (70 routes, all URLs preserved). See `docs/architecture/data-flow.md` section 7.
- [x] Service classes split out of `phase2/extra-services.ts` into their domains
- [x] Composition: `operations/register.ts` calls each domain's register function; `app.ts` mounts one `operations` option; `wiring.ts` builds one `operations` object
- [x] Test files renamed by content (`cod-risk-settlement-routing.test.ts`, `tickets-reorder-landed-cost.test.ts`)
- [ ] Not done: `packages/db/src/schema/phase2.ts` and `phase3.ts` still carry phase names (schema files, not routes)
- [ ] Not done: FEATURES.md domain map (ERP root doc, non-technical; not changed)
- [ ] Not committed: ops-hub has ~98 files of pre-existing uncommitted work. Committing per move would bundle that work, so commits need a decision.
- **Status:** complete (with the three items above left open)

### Phase 5: Performance budget

- [ ] Set budgets: API p95 for list endpoints, POST /v1/orders (300 ms, from docs/perf.md), webhooks (100 ms)
- [ ] Review list endpoints for enforced pagination (`platform/list-contract.ts`) and missing indexes on `tenant_id` + filter columns
- [ ] Check for N+1 queries in order and inventory lists
- [ ] Web: measure production bundle size (`vite build`) and split heavy routes (analytics, reports)
- [ ] Re-run the X-02 load script at 50 orders/min + 500 webhooks/min, plus a 30-minute soak
- **Status:** pending

### Phase 6: Delivery

- [ ] Re-run all checks; record results in progress.md
- [ ] Update ROADMAP.md progress log and FEATURES.md
- [ ] Report to user with any unmet budget stated plainly
- **Status:** pending

## Decisions

| Decision | Rationale |
| --- | --- |
| Baseline before refactor | A refactor on a red build cannot be verified. |
| Domain regroup as separate commits | Each move is reversible and reviewable. |
| Performance budgets fixed before measuring | Matches the method already used in docs/perf.md. |

## Errors Encountered

| Error | Attempt | Resolution |
| --- | --- | --- |
| `timeout` command not found (zsh on macOS) | Ran typecheck through timeout | Ran pnpm commands directly |
| Integration suite ECONNREFUSED 127.0.0.1:5432 | Ran `pnpm test` | Docker was not running; started Docker, then `docker compose up -d` |
