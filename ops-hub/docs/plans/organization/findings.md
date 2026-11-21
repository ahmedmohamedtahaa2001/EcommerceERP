# Findings: Ops Hub baseline (2026-11-17)

## Health

| Check | Result |
| --- | --- |
| `pnpm typecheck` | Pass (exit 0) |
| `pnpm lint` | FAIL, 29 errors in 4 files |
| `pnpm test` | FAIL, 2 failed tests + 1 suite failed to load (no Postgres). 502 passed, 198 skipped |

Failing:
- `apps/api/tests/audit-coverage.test.ts`: a mutating route does not call the audit writer (violates ROADMAP section 0 rule)
- `apps/api/tests/openapi.test.ts`: a registered route is missing from the OpenAPI spec (violates P0-S2-T11)
- `apps/api/tests/outbound-webhooks.integration.test.ts`: needs Postgres on 5432

Lint files: `apps/api/src/integrations/shopify/outbound.ts`, `apps/web/src/pages/admin/ApiKeysPage.tsx`, `apps/web/src/pages/customers/CustomersPage.tsx`, `apps/web/src/pages/tracking/TrackPage.tsx`

## Structure

- Monorepo: `ops-hub/` with `apps/api`, `apps/web`, `apps/mcp`, and `packages/{contracts,db,domain,events,integrations,shared}`
- About 70k lines of TypeScript excluding node_modules
- `apps/api/src` has about 50 folders. Three are named by roadmap phase: `phase2/`, `phase3/`, `phase4/`. Phase names are a planning concept and should not be code structure.
- Composition: `apps/api/src/wiring.ts` (445 lines) builds all services; `apps/api/src/app.ts` (680 lines) registers routes. Both are large and are where the data flow is hard to see.
- Duplicate worktree copies exist under `.claude/worktrees/*`, each with its own node_modules. These inflate file searches and should be excluded from tooling.
- Root of ERP contains legacy Next.js app (deleted in git status) and many one-off SQL and shell scripts (`SUPABASE_*.sql`, `*_SETUP.sh`, `CLEANUP_PROJECT.sh`). These should move to `archive/` or be removed once confirmed unused.
- Duplicate docs: `ROADMAP.md` (Section 18/19 tasks) and `docs/plans/agent-brief.md`. Pick one owner per topic.

## Performance

- docs/perf.md (2026-11-12): POST /v1/orders p95 47.5 ms (target 300 ms); webhooks p95 6.0 ms (target 100 ms). Zero errors. Single dev process, local Docker Postgres.
- Caveats in perf.md: no soak run, no pool sizing, no multi-tenant contention test. These are the gaps Phase 5 must close.
- ROADMAP X-06 (observability dashboards) is not started. There is a `observability/request-metrics.ts` already, so metrics exist but are not dashboarded.

## Skills available

- superpowers: brainstorming, writing-plans, executing-plans, test-driven-development, verification-before-completion, systematic-debugging, subagent-driven-development
- planning-with-files: task_plan.md / findings.md / progress.md with templates in `Skills/planning-with-files/templates/`
