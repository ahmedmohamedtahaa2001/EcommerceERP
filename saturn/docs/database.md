# Operix database: run it on Supabase or any PostgreSQL

Operix (saturn) has **one schema**, kept in `supabase/migrations/`. The same three files run unchanged on Supabase and on any PostgreSQL 15+, including a local container, a managed Postgres, or your own server.

| File | What it does |
|---|---|
| `20261119000000_portability_shim.sql` | On plain PostgreSQL, creates the small part of Supabase the schema uses: `auth.uid()`, the `anon`/`authenticated` roles, and the API's own role `ops_app`. On Supabase every step is skipped. |
| `20261119000100_operix_base_schema.sql` | saturn's 78 tables, generated from its Drizzle migrations by `supabase/tools/generate-base-schema.mjs` (with `tenant_id` renamed to `organization_id` and `tenants` to `organizations`). |
| `20261119000200_operix_rbac.sql` | Roles and permissions per organization, location scope, escalation guards, `bootstrap_organization`, and row-level security on all 82 tables. |

The original Drizzle files in `saturn/packages/db` are kept unchanged. They describe the legacy schema; their own tests run with `LEGACY_DB_TESTS=1`.

## Set up a database

```sh
cd saturn
# Any empty PostgreSQL 15+ database:
DATABASE_URL=postgres://user:pass@host:5432/operix pnpm db:migrate:operix
```

The runner applies each file once, in its own transaction, and records it in `operix_meta.applied_migrations`. Running it again applies only new files. If an already-applied file has changed, the runner stops: add a new migration instead of editing an applied one.

Create the first business and its owner:

```sh
DATABASE_URL=... BOOTSTRAP_BUSINESS_NAME="Nile Goods" BOOTSTRAP_EMAIL=owner@nile.example \
  BOOTSTRAP_PASSWORD='a long password' pnpm --filter @saturn/api bootstrap:owner
```

## Run the API

| Variable | Meaning |
|---|---|
| `DATABASE_URL` | The database. On Supabase, use the **Session pooler** URL (port 5432), not the transaction pooler. |
| `DATABASE_CA` / `DATABASE_SSL=require` | TLS for remote databases. `DATABASE_CA` verifies the server certificate; for Supabase, download it from Dashboard → Database → SSL. |
| `SATURN_AUTH` | `local` (default): the API checks passwords against `users.password_hash`, so it works on any PostgreSQL. `supabase`: Supabase Auth issues the tokens, and `POST /v1/auth/bootstrap` lets a signed-up user create their business. |
| `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` | Required when `SATURN_AUTH=supabase`. |

## How access works

- **One business per person.** A business is an `organization`. Each person has one `membership` with one role.
- **System roles**, created automatically for every new business:
  - `owner`
  - `manager`
  - `warehouse_supervisor`
  - `warehouse`
  - `sales_agent`
  - `support`
  - `finance`
  - `viewer`

  Owners may also create custom roles, but only with permissions they hold themselves.
- **Locations.** Only `owner` and `warehouse_supervisor` see every location. Everyone else sees only the locations assigned to them, on the Team page or with `PUT /v1/users/:id/locations`. A person with no locations assigned sees none.
- **Enforcement happens twice:**
  - the API's route guards check the permission;
  - PostgreSQL's RLS checks the business, the permission and the location for every query of a signed-in user. The API runs those queries as `ops_app` with the user's identity, through `OperixPool`.
  When the database refuses, the API answers 403.
- **Guards in the database:**
  - nobody can change their own role, status or locations;
  - you can only grant roles and permissions you hold yourself;
  - system roles are read-only;
  - a business always keeps an active owner;
  - the audit log is append-only and can't name someone else as the actor.
- **Supabase's REST API** (`anon`, `authenticated`) has no access to any table. All access goes through the Operix API.

## Move to another PostgreSQL (or off Supabase)

The dump and restore were rehearsed again on 2026-12-29 with 7,000 made-up orders: every row and every permission identical. That was between two plain PostgreSQL databases, not from or to Supabase. An older dump taken with `--no-privileges` needs `supabase/tools/reapply-privileges.sql`, which gives `ops_app` **more** than the migrations do (for example writing courier approvals): use it only as a last resort. The procedure was run end to end on 2026-11-18: a business was moved to a fresh PostgreSQL 16 and its owner signed in there with the same password.

```sh
# 1. Export the schema and data. Keep the privileges: who may read or change
#    which table is part of the protection. Only the owners are left out.
pg_dump "$SOURCE_URL" --no-owner -n public -n operix_meta -Fc -f operix.dump

# 2. On the target: the portability shim first.
psql "$TARGET_URL" -v ON_ERROR_STOP=1 -f supabase/migrations/20261119000000_portability_shim.sql

#    A Supabase dump also names the roles postgres, anon, authenticated and
#    service_role: create those the target does not have ("create role anon").
#    Rehearsed with the live backup of 2026-12-29.
#    And the search extension, which the dump does not contain. Use the schema it
#    has at the source ("select extnamespace::regnamespace from pg_extension where
#    extname = 'pg_trgm'"): `extensions` on Supabase, `public` elsewhere. Without
#    this, step 3 stops halfway at the first search index.
psql "$TARGET_URL" -v ON_ERROR_STOP=1 -c "create schema if not exists extensions" \
  -c "create extension if not exists pg_trgm with schema extensions"

# 3. Restore everything except "CREATE SCHEMA public", which already exists.
pg_restore -l operix.dump | grep -v "SCHEMA - public" > restore.list
pg_restore -d "$TARGET_URL" --no-owner --exit-on-error -L restore.list operix.dump

# 4. Check: the runner should report "0 applied" and every file "already applied".
DATABASE_URL="$TARGET_URL" pnpm db:migrate:operix
```

**Leaving Supabase Auth.** Before step 1, copy each person's password hash into the Operix schema, then switch the API to `SATURN_AUTH=local`:

```sql
update users u set password_hash = a.encrypted_password
  from auth.users a
 where a.id = u.id and u.password_hash is null;
```

Supabase stores bcrypt hashes, and the API accepts them, so nobody has to reset their password. New passwords are stored as argon2id.

## Tests

```sh
# The whole suite against a database migrated with db:migrate:operix:
DATABASE_URL=... REDIS_URL=... RUN_DB_TESTS=1 pnpm test

# Live Supabase checks (create and delete their own users and businesses):
RUN_SUPABASE_TESTS=1 RUN_DB_TESTS=1 DATABASE_URL=<session pooler> DATABASE_SSL=require \
  SUPABASE_URL=... SUPABASE_PUBLISHABLE_KEY=... SUPABASE_SECRET_KEY=... \
  npx vitest run apps/api/tests/supabase-auth.live.test.ts apps/api/tests/rbac-*.test.ts
```

What covers RBAC:
- `rbac-e2e.integration.test.ts`: real logins as each role through the full API.
- `rbac-guards.integration.test.ts`: the database guards, one per escalation path.
- `list-contract.test.ts`: 20 list routes, as a real owner, under RLS.
