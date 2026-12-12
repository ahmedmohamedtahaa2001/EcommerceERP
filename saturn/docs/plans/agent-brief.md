# Brief for every worker on the production-readiness plan

Read this whole file before writing code. It is the shared contract; the plan
is in `docs/plans/production-readiness.md`.

## The product

Operix ERP ("saturn"): a multi-tenant ecommerce operations backend and web
console for Egyptian online shops. Arabic first (RTL), English second.
Repo root for the app: `saturn/` inside the git repo. Specs:
`FEATURES.md` (what each module is for), `ROADMAP.md` (sections 17 and 18 hold
the open work). Architecture: pnpm monorepo, Node 24, TypeScript, Fastify API
(`apps/api`), React + Vite + React Query + Tailwind console (`apps/web`),
Postgres with row-level security per tenant, Redis, Drizzle migrations
(`packages/db`), shared contracts (`packages/contracts`), domain rules
(`packages/domain`).

## Environment

- Use `export PATH="$HOME/.npm-global/bin:$PATH"` for `pnpm`.
- In your worktree, run `pnpm install --frozen-lockfile` first (add
  dependencies only if your task needs them, with `pnpm --filter <pkg> add`).
- Postgres and Redis run in Docker (`saturn-postgres-1`, `saturn-redis-1`).
  **Use your own database** so workers never collide: create it once with
  `docker exec saturn-postgres-1 createdb -U saturn <your_db>` and export
  `DATABASE_URL=postgres://saturn:saturn@localhost:5432/<your_db>` for every
  migrate and test command. Apply migrations with `pnpm db:migrate`.
- **Do not start servers on ports 3001 or 5173** (the human is using them). If
  you must run the API, use `PORT=<your port>`. Browser verification is done by
  the orchestrator after merging; your proof is tests, typecheck and lint.
- Checks (from `saturn/`): `pnpm typecheck`, `pnpm lint`,
  `RUN_DB_TESTS=1 pnpm test` (API and packages, needs DATABASE_URL),
  `pnpm --filter @saturn/web exec vitest run` (web). All must pass before you
  finish. Never weaken or skip an existing test to make it pass.
- zsh pitfall: never name a shell variable `path` (it overwrites `PATH`).

## Conventions you must follow

- **Feature folders** in `apps/api/src/<feature>/` with `service.ts`,
  `routes.ts`, errors as `DomainError` subclasses (`@saturn/shared`) carrying
  a kebab-case `code` and a 4xx `statusCode`. Errors with status >= 500 are
  hidden from users by the app's error handler, so business errors must be 4xx.
- **Every mutating route calls `recordAudit`** (`apps/api/src/contexts/platform/audit/record.ts`);
  `tests/audit-coverage.test.ts` enforces this. Public webhooks pass an explicit
  `{ tenantId, actorType: "system", actorId: null }` context.
- **Every route is listed in `packages/contracts/src/openapi.ts`**
  (`tests/openapi.test.ts` enforces this), with its permission `scope`, or
  `public: true` for webhooks.
- **Permissions** come from `packages/domain/src/rbac.ts`; routes use
  `requirePermission(requestAuth, "<perm>")`. Look at
  `apps/api/src/contexts/integration/integrations/bosta/routes.ts` as a reference.
- **New tables**: Drizzle schema in `packages/db/src/schema/<name>.ts`, exported
  from `schema/index.ts`, migration via `pnpm --filter @saturn/db generate`,
  then append to the generated SQL: `GRANT ... TO saturn_app`, `ENABLE ROW
LEVEL SECURITY`, and a `<table>_tenant_isolation` policy on
  `tenant_id = public.current_tenant_id()` (copy the pattern from
  `packages/db/migrations/0025_*.sql`). All tenant data access goes through
  `withTenant(pool, tenantId, ...)` from `@saturn/db`. Keep all your schema
  changes in **one** new migration; the orchestrator may renumber it at merge.
- **Wiring**: services are constructed in `apps/api/src/wiring.ts` and routes
  registered in `apps/api/src/app.ts` behind an optional `BuildAppOptions` field.
- **Web**: pages in `apps/web/src/pages/<area>/`, API clients in
  `apps/web/src/lib/api/<name>.ts` using `apiFetch`, routes in
  `apps/web/src/app/router.tsx`, sidebar entries in
  `apps/web/src/layout/nav-model.ts` with a permission. UI components only from
  `apps/web/src/components/ui` (Button, Card, Input, Select, Checkbox, Table,
  THead, TH, TD, Tag, Modal, ConfirmDialog, EmptyState, ErrorState, Skeleton,
  PageHeader, Timeline, useToast). Every screen has loading, empty and error
  states, works at 390px width, and uses logical properties (`ps-`, `ms-`) for
  RTL.
- **Text**: every user-visible string goes through `useT()` with keys in a
  per-area dictionary `pages/<area>/i18n.ts` (`{ ar: {...}, en: {...} }`,
  registered in `apps/web/src/lib/i18n/index.ts`). Arabic must be natural
  Egyptian-business Arabic, not machine-literal. Server error codes are
  translated in `apps/web/src/lib/i18n/problems.ts`; show errors with
  `problemMessage(error, fallback)` from `lib/api/problem-message.ts`.
  Money uses `formatMoney`, dates `formatDate` / `formatRelative`, numbers
  `formatNumber` from `lib/format`.
- **UI quality** (frontend-ui-engineering skill): use the existing design tokens
  and components, no new colour palette, no gradients, purpose-driven layout,
  accessible labels, keyboard reachable controls, no fake or placeholder data.
- **Tests**: integration tests against Postgres use `describe.skipIf(!runDbTests)`
  and a **tenant UUID unique to your workstream** (the plan gives you a prefix).
  Clean up your rows in `beforeAll`/`afterAll`. Write tests for behaviour, not
  implementation details.
- **Security**: never commit secrets, real API keys or `.env` files. Credentials
  for outside services are stored per business in the database, entered on a
  screen, never returned by the API, and never logged. Validate every input at
  the boundary.
- **Commits**: commit your work in your worktree branch with clear messages
  ending in `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. The
  pre-commit hook runs prettier. Do not push, do not merge, do not use
  `--no-verify`.

## When you finish

Reply with: what you built (files and routes), the decisions you made, test
and check results with counts, anything you could not finish and why, and any
action a human must take (API keys, accounts, settings). Be factual; do not
claim anything you did not run.
