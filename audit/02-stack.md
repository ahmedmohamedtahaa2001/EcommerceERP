# 02 — Stack (2026-11-18)

## ops-hub (live)
- TypeScript 5.7, ESM, Node 20 or later (engines); CI runs Node 22. Package manager is `pnpm@10.34.9`, with workspaces `apps/*` and `packages/*`.
- **api** (`@ops-hub/api`): Fastify, pg, pg-boss, ioredis, `@node-rs/argon2`, xlsx. Runs under tsx; there is no build step.
- **web** (`@ops-hub/web`): React, Vite, react-router-dom, TanStack Query, Tailwind. Tests use Vitest, jsdom and Testing Library.
- **mcp** (`@ops-hub/mcp`): `@modelcontextprotocol/sdk` and zod.
- **db**: Drizzle ORM and drizzle-kit, configured in `packages/db/drizzle.config.ts`. It reads `DATABASE_URL` and falls back to the local `postgres://ops_hub:ops_hub@localhost:5432/ops_hub`. Migrations run `0000`–`0036`.
- **Local services** (`ops-hub/docker-compose.yml`): Postgres 16, Redis 7, Mailpit.
- **Lint and tests:** ESLint 9 with typescript-eslint, Vitest 3.

## Two separate databases
- **ops-hub** uses its own Postgres through Drizzle, with `tenant_id`, `tenants` and `memberships`. By default that is a local Docker database. No ops-hub code mentions Supabase.
- **Supabase** (`nhalhrwoiyqurndsbujz`) now runs the new RBAC schema from `supabase/migrations/`. The only code that called it was the root Next.js app, which is deleted.

## Commands (run from `ops-hub/`)
- Setup:
  ```
  docker compose up -d
  pnpm install
  pnpm db:migrate
  pnpm db:seed
  pnpm db:seed:password
  pnpm --filter @ops-hub/api bootstrap:owner
  ```
- Run: `pnpm dev:api`, `pnpm dev:web`, and `pnpm --filter @ops-hub/mcp start`.
- Checks: `pnpm lint`, `pnpm typecheck`, `pnpm test`, and `pnpm test:db` (sets `RUN_DB_TESTS=1`).
- **CI** (`.github/workflows/ops-hub-ci.yml`): install, lint, typecheck, migrate, a `db:generate` no-diff check, then the DB tests.

## Deploy
- No Dockerfile exists, and no deploy target for ops-hub was found (unverified).
- `vercel.json` exists only in `genz-portal/`. `DEPLOY_TO_VERCEL.sh` likely targets the deleted root app.

## Risks
- The schema files and `_journal.json` are modified and migrations `0029`–`0036` are untracked. Committing only part of this fails the CI no-diff check.
- The root `package.json` is deleted, so the root-level workflows (`ci.yml`, `real-*`) are probably broken. Unverified.
- Every ops-hub and genz-portal script path was checked and exists.
