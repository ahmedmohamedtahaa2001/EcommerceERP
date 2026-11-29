# Running SATURN locally

SATURN — the Commerce Operating System. *Your Business. In Perfect Orbit.*

The console opens in **English** by default. Use the language switch in the top bar to change to Arabic (ساترن). The choice is remembered in the browser under `saturn.locale`.

## Quick start (one command)

```sh
cd saturn
./start.sh
```

This starts Docker Desktop if it isn't running, installs dependencies, creates `.env`, starts Postgres, Redis and Mailpit, applies migrations, creates the demo owner, runs the API and the console, and opens http://localhost:5173 in your browser. Press **Ctrl+C** to stop. The Docker containers keep running; stop them with `docker compose stop`.

The steps below do the same thing by hand.

## 1. Prerequisites

- Node.js 20+
- pnpm 10 (`corepack enable pnpm`)
- Docker (for Postgres 16, Redis 7 and Mailpit)

## 2. Install

```sh
cd saturn
pnpm install
cp .env.example .env    # the defaults match docker-compose
```

## 3. Start the local services

```sh
docker compose up -d    # Postgres :5432, Redis :6379, Mailpit SMTP :1025 / UI http://localhost:8025
pnpm db:ping            # confirms Postgres and Redis are reachable
```

> The database, user and password are all `saturn`. If you had an older local volume, recreate it first with `docker compose down -v`. This deletes all local data.

## 4. Create the schema and the first owner

```sh
DATABASE_URL=postgres://saturn:saturn@localhost:5432/saturn pnpm db:migrate:operix

DATABASE_URL=postgres://saturn:saturn@localhost:5432/saturn \
BOOTSTRAP_BUSINESS_NAME="Demo Brand" \
BOOTSTRAP_EMAIL=owner@saturn.local \
BOOTSTRAP_PASSWORD=saturn-demo-password \
  pnpm --filter @saturn/api bootstrap:owner
```

## 5. Run the apps (two terminals)

```sh
pnpm dev:api    # API on http://localhost:3001
pnpm dev:web    # Console on http://localhost:5173 (proxies /v1 to the API)
```

Open http://localhost:5173 and sign in with a test user below.

## 6. Test users

| Role | Email | Password | Notes |
|---|---|---|---|
| Owner | `owner@saturn.local` | `saturn-demo-password` | Created in step 4. Has full access. |
| Manager | `manager@saturn.local` | `saturn-manager-password` | Sara Manager. Added from the Team page for the multi-user test. Exists only in a database where it was created. |

**Adding users for other roles.** Sign in as the owner, open **Team**, and invite a user with one of these roles: `manager`, `warehouse_supervisor`, `warehouse`, `sales_agent`, `support`, `finance`, `viewer`. Then add a row to this table. Only local and test credentials belong here. Never put production passwords in this file.

To reset the owner's password:

```sh
pnpm db:seed:password owner@saturn.local saturn-demo-password
```

## 7. Checks

```sh
pnpm lint
pnpm typecheck
pnpm test        # RUN_DB_TESTS=1 pnpm test also runs the database tests
```

## Useful environment variables

| Variable | Default | Meaning |
|---|---|---|
| `DATABASE_URL` | `postgres://saturn:saturn@localhost:5432/saturn` | Any PostgreSQL 15+. On Supabase, use the Session pooler URL and `DATABASE_SSL=require`. |
| `REDIS_URL` | `redis://localhost:6379` | Sessions and rate limits |
| `SATURN_AUTH` | `local` | `local` checks passwords in the API. `supabase` uses Supabase Auth and also needs `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY`. |

See `docs/operix-database.md` for database details and `.env.example` for every variable.
