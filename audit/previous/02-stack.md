# 02 - Stack

Paths are relative to `/Users/ahmedaboelsnoon/Desktop/PROjects/ERP`. Nothing under `.claude/worktrees/` was used as a source of truth, since those are separate checkouts.

## Overview

| Area | Location | Stack |
|---|---|---|
| Ops Hub (main product) | `ops-hub/` | TypeScript monorepo, pnpm workspaces, Fastify API, React + Vite web, Postgres via Drizzle, Redis, MCP server |
| GenZ Portal | `genz-portal/` | Next.js (config present), Firebase (Functions, Firestore rules, Storage rules), Vercel cron |
| Legacy root app | repo root | Next.js app removed in working tree (see 01-inventory.md); root has no `package.json` |
| Docs and agent tooling | `docs/`, `Skills/`, `.agents/`, `.claude-plugin/` | Markdown and VitePress docs; bundled third-party skill repos |

## Root (repo level)

- No root `package.json` exists. Verified: `ls` at root shows none; `find` for `package.json` (excluding node_modules, worktrees, Skills, .toolchain) lists only `ops-hub/` and `genz-portal/` manifests.
- No `turbo.json`, `pnpm-workspace.yaml`, or Dockerfile at root (verified by `find`).
- Root CI: `.github/workflows/ci.yml` (line 1 `name: CI`, line 3-11 triggers on push/PR to `main` and `release/*`, plus schedule). This workflow runs release qualification, not ops-hub (not inspected further; unverified what jobs it contains beyond the header).
- `.nvmrc` = `24.22.1` (`/.nvmrc`).
- `.release-please-manifest.json`, `release-please-config.json`: release tooling present.
- Root `.github/workflows/` contains about 37 workflow files (`.github/workflows/*.yml`), including many `real-*.yml` jobs.

## ops-hub/ (main monorepo)

### Workspace and tooling

- `ops-hub/package.json`
  - name `ops-hub`, `"type": "module"`, `packageManager: pnpm@10.34.9`, `engines.node: ">=20"` (line 7-10).
  - Root devDependencies: eslint 9, typescript ^5.7, typescript-eslint, vitest ^3, tsx, @types/node 22.
- `ops-hub/pnpm-workspace.yaml`: packages `apps/*` and `packages/*`.
- `ops-hub/tsconfig.json`: extends `tsconfig.base.json`, includes `apps/**/*.ts`, `packages/**/*.ts`, `tests/**/*.ts`, excludes `apps/web`.
- `ops-hub/vitest.config.ts`: environment node, includes `tests/**`, `apps/**`, `packages/**` `*.test.ts`.
- `ops-hub/eslint.config.mjs` and `ops-hub/tsconfig.base.json` exist.
- `ops-hub/turbo.json`: MISSING (only found under `.claude/worktrees/`). Turborepo is not used in the main tree (unverified whether intended).
- `ops-hub/docker-compose.yml`: services `postgres` (postgres:16-alpine, user/db `ops_hub`, port 5432), `redis` (redis:7-alpine, 6379), `mailpit` (axllent/mailpit:v1.21, SMTP 1025, UI 8025). Volumes `postgres_data`, `redis_data`.
- Dockerfiles: `ops-hub/apps/api/Dockerfile` and `ops-hub/apps/web/Dockerfile` are MISSING from the main tree (present only in `.claude/worktrees/`). `docker-compose.prod.yml` is also absent from the main tree. No deploy target configured in the main tree.

### Workspace packages

| Package | Path | Role | Key deps (manifest) |
|---|---|---|---|
| `@ops-hub/api` | `ops-hub/apps/api/package.json` | Fastify REST API | fastify ^5.2, pg ^8.23, ioredis ^5.11, pg-boss ^10.4, @node-rs/argon2, xlsx 0.18.5 |
| `@ops-hub/mcp` | `ops-hub/apps/mcp/package.json` | MCP server (stdio) | @modelcontextprotocol/sdk ^1.32, zod ^3.25 |
| `@ops-hub/web` | `ops-hub/apps/web/package.json` | Ops console SPA | react 18.3, react-router-dom 7, @tanstack/react-query 5, Vite 6, Tailwind 3, Vitest 3 |
| `@ops-hub/db` | `ops-hub/packages/db/package.json` | Drizzle schema, migrations | drizzle-orm ^0.38.3, drizzle-kit ^0.30.1, pg, ioredis |
| `@ops-hub/contracts` | `ops-hub/packages/contracts/package.json` | API contracts | zod, zod-to-json-schema |
| `@ops-hub/domain` | `ops-hub/packages/domain/package.json` | Domain logic | none |
| `@ops-hub/events` | `ops-hub/packages/events/package.json` | Events, dispatcher | none |
| `@ops-hub/integrations` | `ops-hub/packages/integrations/package.json` | External integrations | none |
| `@ops-hub/shared` | `ops-hub/packages/shared/package.json` | Shared utilities | none |

### Languages and frameworks

- Language: TypeScript (about 392 `.ts` and 91 `.tsx` under `ops-hub/`, from 01-inventory.md).
- Backend: Fastify 5, Postgres (`pg`), Drizzle ORM, pg-boss (Postgres-backed job queue), Redis (ioredis), argon2 password hashing.
- Frontend: React 18, Vite 6, React Router 7, TanStack Query 5, Tailwind CSS 3.
- Database: PostgreSQL 16 (compose and CI). Migrations in `ops-hub/packages/db/migrations/` (e.g. `0000_striped_amazoness.sql`, `0001_app_role.sql`, `0002_rls.sql`, `0003_neat_whizzer.sql`, `0004_clean_masque.sql`). Row-level security is used (`0002_rls.sql`, README mentions RLS isolation test).
- Drizzle config: `ops-hub/packages/db/drizzle.config.ts` (dialect postgresql, schema `./src/schema/index.ts` which exists, out `./migrations`, default URL `postgres://ops_hub:ops_hub@localhost:5432/ops_hub`, `strict: true`).

### Scripts and whether their targets exist

Root scripts in `ops-hub/package.json` (lines 11-25):

| Script | Command | Target exists? |
|---|---|---|
| lint | `eslint . --max-warnings 0` | config present |
| typecheck | `tsc --noEmit -p tsconfig.json` | yes |
| test | `vitest run` | yes |
| test:db | `RUN_DB_TESTS=1 vitest run` | yes |
| build | `pnpm -r --if-present build` | runs per package (only web has build) |
| dev:api / dev:web | `pnpm --filter ...` | packages exist |
| db:ping | `tsx packages/db/src/ping.ts` | yes |
| db:generate / db:migrate / db:reset | pnpm filter to `@ops-hub/db` | scripts exist (`generate`, `migrate`, `reset`) |
| db:seed | `tsx packages/db/src/seed.ts` | yes |
| db:seed:password | `tsx apps/api/src/seed-password.ts` | yes |

Package scripts:

| Package | Script | Target | Exists? |
|---|---|---|---|
| api | `dev` | `tsx watch src/server.ts` | yes |
| api | `start` | `tsx src/server.ts` | yes |
| api | `bootstrap:owner` | `tsx src/bootstrap-owner.ts` | yes |
| api | exports `.` | `./src/app.ts` | yes |
| mcp | `start` | `tsx src/index.ts` | yes |
| web | `dev` / `preview` | vite | `vite.config.ts` yes |
| web | `build` / `typecheck` / `test` | vite build, tsc, vitest | `vitest.config.ts`, `tsconfig.json` present |
| db | `generate` / `migrate` | drizzle-kit | `drizzle.config.ts` yes |
| db | `reset` | `tsx src/reset.ts` | yes |
| events | exports `./dispatcher`, `./idempotent-consumer` | `src/dispatcher.ts`, `src/idempotent-consumer.ts` | yes |

No broken script targets were found in `ops-hub/`. Caveat: `apps/web/src/main.tsx` exists; `apps/api/src/app.ts` exists.

### CI

- `.github/workflows/ops-hub-ci.yml`, name "Ops Hub CI": triggers on push to `main` and PRs touching `ops-hub/**`. Job `quality` runs in `ops-hub` working directory on ubuntu-latest.
  - Services: postgres:16-alpine and redis:7-alpine.
  - Env: `DATABASE_URL=postgres://ops_hub:ops_hub@localhost:5432/ops_hub`, `REDIS_URL=redis://localhost:6379`.
  - Steps: pnpm 10.34.9, Node 22 (line 60), `pnpm install --frozen-lockfile`, `pnpm lint`, `pnpm typecheck`, `pnpm db:migrate`, drizzle schema-sync check via `pnpm db:generate` plus `git status`, then `RUN_DB_TESTS=1 pnpm test`.
- Node version mismatch: CI uses Node 22 (`ops-hub-ci.yml` line 60), `ops-hub/package.json` says `>=20`, root `.nvmrc` says `24.22.1`. Flagged.

### Run instructions (from `ops-hub/README.md`)

- Prereqs: pnpm 10, Docker (lines 12, 51).
- Start: `docker compose up -d` then `pnpm install`, `pnpm db:migrate`, `pnpm db:seed`, `pnpm db:seed:password`, `pnpm dev:api` (port 3001), `pnpm dev:web` (port 5173) (README lines 111-117).
- Tests: `pnpm test` (default, skips DB), `pnpm test:db` (needs Postgres) (README lines 42, 81-82, 134).
- MCP: `pnpm --filter @ops-hub/mcp start` (stdio) (README line 137).
- Build web: `pnpm --filter @ops-hub/web build` (README line 138).

### Test footprint

- 102 `*.test.ts` files under `ops-hub/` (excluding node_modules), per `find`.

## genz-portal/

- Manifests:
  - `genz-portal/package.json`: exists on disk but is 0 bytes and is not tracked in HEAD. Unverified whether the project's real dependencies live here.
  - `genz-portal/src/package.json`: also 0 bytes and not in HEAD.
  - `genz-portal/functions/package.json` (name `functions`): scripts `build` (tsc), `serve`, `shell`, `start`, `deploy` (`firebase deploy --only functions`), `logs`. Deps: firebase-admin ^12, firebase-functions ^5, exceljs ^4.4, date-fns ^3.6. `main: lib/index.js`. Engines node 20.
- Next.js: `genz-portal/next.config.ts` and `genz-portal/src/next.config.ts` exist. `next-env.d.ts`, `tailwind.config.ts`, `components.json` (shadcn-style), `postcss.config.mjs`.
- Lockfile present: `genz-portal/package-lock.json` (not inspected, lockfiles excluded).
- Firebase: `genz-portal/firebase.json`, `firestore.rules`, `firestore.indexes.json`, `storage.rules`.
- Deploy: `genz-portal/vercel.json` defines a cron `/api/cron/sync-stats` at `0 3 * * *` (lines 3-7). Vercel target. Also `functions` deployed to Firebase.
- Languages: TSX (147) and TS (56) per 01-inventory.md.
- Stray file: `genz-portal/nul` (Windows artifact name). Unverified whether tracked.
- Test and lint tooling: no test script found in the readable manifests. Unverified.
- How to run: no usable README instructions found. `genz-portal/README.md` contains feature copy, no run steps (grep for npm/next/dev returned only a feature bullet). Unverified how to run locally.

## docs/

- VitePress site: `docs/.vitepress/`, pages workflow `.github/workflows/pages.yml` and `website-pages.yml`. Not inspected.

## Missing or unconfirmed

- `ops-hub/turbo.json`, `ops-hub/apps/api/Dockerfile`, `ops-hub/apps/web/Dockerfile`, `ops-hub/docker-compose.prod.yml`, `ops-hub/Dockerfile`: MISSING in main tree. Present only under `.claude/worktrees/`.
- Deploy target for Ops Hub: unverified. Nothing in the main tree defines it.
- `genz-portal/package.json`: empty, unverified scripts.
- Root `.github/workflows/ci.yml` job graph: unverified beyond header.
