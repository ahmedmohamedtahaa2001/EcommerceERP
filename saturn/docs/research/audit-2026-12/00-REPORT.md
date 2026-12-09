# SATURN production-readiness audit — December 2026

Five read-only audits (web, ops, security, performance, database) ran on
2026-12-09, followed by fixes in small, tested batches pushed to `main`.
Every batch passed `pnpm lint`, `pnpm typecheck` and the unit tests; DB
integration tests run in CI (`RUN_DB_TESTS=1`).

Status: **Fixed** (in `main`), **Ready** (in `main`, needs an operator step),
**Open** (not done yet), **Accepted** (deliberately left, with the reason).

## Structure

| Finding | Status | Where |
| --- | --- | --- |
| Repo mixed SATURN with an unrelated project (REA) and Firebase-era files | Fixed | 44fc14e1b |
| Schema, docs and n8n workflows outside `saturn/` | Fixed | 44fc14e1b |
| CLAUDE.md / README described the old layout | Fixed | 44fc14e1b |
| Secrets patterns missing from `.gitignore` | Fixed | 44fc14e1b |

## Security

| Sev | Finding | Status | Where |
| --- | --- | --- | --- |
| High | Outbound webhooks could target internal/metadata addresses (SSRF); redirects followed; unbounded response read | Fixed | `net/public-url.ts`, 3e2fe6846 |
| High | Tickets could reference another business's customer/order/shipment; ticket joins not tenant-scoped | Fixed | `inbox/service.ts`, `support/service.ts` |
| High | API key could mint keys with permissions its creator lacks | Fixed | `api-keys/routes.ts` |
| High | Hand-written SMTP client open to header/command injection | Fixed | nodemailer, validated recipient |
| High | Members with `users:write` could grant the owner role | Fixed | `OwnerOnlyError`, 598acb508 |
| High | Dependencies with known CVEs (xlsx, nodemailer, zod, drizzle-orm, cross-spawn) | Fixed | `pnpm audit --prod`: no high/critical; enforced in CI |
| Med | API-key IP allow-list bypassable via spoofed `X-Forwarded-For` | Fixed | `TRUST_PROXY_HOPS`, bbd130eff |
| Med | Login: per-email limit only; unknown emails answered faster | Fixed | per-IP limit + dummy hash |
| Med | Password reset did not end existing sessions | Fixed | `deleteAllForUser` |
| Med | No security headers; API answers cacheable | Fixed | `app.ts` onSend |
| Med | Vault silently stored plaintext when the key was missing in production | Fixed | `VaultError` |
| Med | Malformed ids caused 500s | Fixed | 22P02/22003 → 400 |
| Low | `/v1/track` picked an arbitrary business on shared order numbers | Fixed | be3e6460a |
| High | API-key requests bypass RLS (service context; scoped by code only) | Open | architectural: run key requests as a per-business role |
| Med | Outbound webhook signing secrets stored in plaintext and returned by GET | Open | seal with the vault, show once |
| Med | Bosta webhooks: no replay window; one carrier HMAC shared by all businesses | Open | per-business secret + timestamp check |
| Med | `shopify_connections` / `bosta_connections` readable by any member (RLS) | Open | migration: require `settings:manage` |
| Low | Session token in `localStorage` | Open | httpOnly cookie needs CSRF design |
| Low | `DATABASE_SSL=require` does not verify the certificate | Open | set `DATABASE_CA` (Supabase CA) in Railway |
| Low | `/v1/system/performance` shows server-wide request counts | Accepted | route templates and counts only, no business data |

## Data flow and performance

| Sev | Finding | Status | Where |
| --- | --- | --- | --- |
| High | Shopify order pull dropped everything past 1000 orders and advanced the mark | Fixed | `pullMark`, 2aa995348 |
| High | Manual sync buttons ran without the per-business lock (double stock adjustment) | Fixed | `sync/tenant-lock.ts` |
| Med | No statement / idle-transaction timeouts | Fixed | `pool.ts` |
| Med | Pools 10 + 6 exceeded Supabase's 15 | Fixed | 8 + 4 |
| Med | LISTEN setup failure and failed unlocks leaked connections | Fixed | `event-bus.ts`, `jobs/exclusive.ts` |
| High | Missing indexes on hot lookups; unique keys the code assumes | Ready | `20261209000100_indexes_and_constraints.sql`, validated on live in a rolled-back transaction; **apply with `pnpm db:migrate:operix`** |
| Med | Shopify GraphQL: no THROTTLED handling, six copies of the client, API version 2025-01 | Open | one shared client with cost-aware retry |
| Med | Bosta sync N+1 queries; unbounded `shipments.list`, receipts and cycle-counts lists | Open | batch + paginate |
| Med | Order status push loads all terminal orders | Open | |
| Med | No retention for `sync_runs`, `webhook_deliveries`, `processed_events`, `outbox_events` | Open | daily cleanup job |
| Med | Outbox worker never started (pg-boss unused) | Open | start or remove |
| Low | customer-insights nests `withOrg` (pool deadlock risk under load) | Open | |

## Operations

| Finding | Status | Where |
| --- | --- | --- |
| No graceful shutdown; 5xx not logged; readiness didn't check DB/Redis | Fixed | bbd130eff |
| No rate limits | Fixed | Redis store, 600/min API, 20/min login per IP |
| Container ran as root with no healthcheck | Fixed | `USER node`, `HEALTHCHECK` |
| CI on Node 22 (prod 24); web tests and build not run; no audit; no Dependabot | Fixed | df7ebf42a |
| `.env.example` missing many variables | Fixed | df7ebf42a |
| Image ships dev dependencies and runs TypeScript through `tsx` | Open | multi-stage build with a compiled bundle |
| CI doesn't build the Docker image | Open | |

## Web console

| Finding | Status |
| --- | --- |
| Network errors logged users out | Fixed |
| Live refresh refetched every query | Fixed |
| Dialogs stole focus; no focus trap | Fixed |
| Dates off by one day in Cairo after midnight | Fixed |
| Uncaught browser errors not reported | Fixed |
| Orders list downloads up to 5000 rows | Open (server paging) |
| Both locale dictionaries in the entry chunk | Open |
| Dashboard downloads on-hold orders to count them | Open |
| Large page files (ProductDetailPage 885 lines) | Open |
