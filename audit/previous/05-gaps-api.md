# Gaps: API and DB (ops-hub)

Scope: `ops-hub/apps/api` (src and tests) and `ops-hub/packages/db` (schema, migrations, tests). No project files were modified.

Totals: **Critical 0, High 7, Medium 9, Low 12 (28 gaps)**.

Paths are relative to `ops-hub/`. Line numbers come from grep at the time of the audit.

## Checked and clean (no finding)

- Hardcoded secrets: no real keys, tokens, or private keys in `apps/api` or `packages/db` source. Matches were the `shpat_` format prefix and the `.env.example` placeholders.
- `eval` / `new Function`: none. `redis.eval` in `apps/api/src/stock/redis-lock.ts:47` is a Redis Lua call.
- TLS: no `rejectUnauthorized: false`, `NODE_TLS_REJECT_UNAUTHORIZED`, or `verify: false`.
- Empty `catch` blocks: none found in 49 catch sites (single-line and multi-line patterns both checked).
- `it.skip`, `describe.skip`, `it.todo`: none. Only `describe.skipIf(!runDbTests)` (see M3).
- Commented-out code blocks of 6 or more lines: none found.
- Files over 800 lines: none. Largest is `apps/api/src/phase3/routes.ts` (776).
- SQL built by concatenation: none. Template-literal interpolation found only in the places listed in L8 and in non-SQL strings.
- Routes without auth: the public set is `/healthz`, `/readyz`, `/v1/openapi.json`, `/docs` (`app.ts`), `/v1/auth/login`, `/v1/auth/logout` (`auth/routes.ts`), `/v1/track` (`tracking/routes.ts`, see H2), and two signed webhooks (`integrations/bosta/routes.ts:38`, `integrations/shopify/routes.ts:41`, plus `shipments/webhook-routes.ts:49`). All other route files register `preHandler: requirePermission(...)` or call `requestAuth`.

## Gaps by feature

### Platform and sandbox (phase 4)

**H1 (high)** `apps/api/src/phase4/routes.ts:97-101`: `POST /v1/sandbox/reset` runs `sandbox.reset(tenantId)`. The tenant falls back to the caller's own tenant when `sandboxTenantId` is not set (line 100). The only gate is the `settings:write` permission. There is no environment gate. `apps/api/src/platform/service.ts:392` then runs `delete from <table> where tenant_id=$1` across 10 transactional tables (orders, payments, stock_movements, and others). Fix: require an explicit sandbox flag or `NODE_ENV !== "production"`, and refuse the reset when `sandboxTenantId` is unset.

**L8 (low)** `apps/api/src/platform/service.ts:392`: table name is interpolated into SQL. The list is a constant array (lines 370-389), so this is not exploitable today. Fix: map the names to literal queries or keep the allowlist check next to the loop.

**L1-platform (low)** `apps/api/src/platform/pagination.ts:1`: orphan. `paginate`, `listQuery`, `registerListRoute` have no importers. Fix: delete the file or switch `platform/list-contract.ts` callers to it.

### Tracking (public)

**H2 (high)** `apps/api/src/tracking/routes.ts:11-12`: unauthenticated `GET /v1/track` reads `order` and `phone` from the query with a cast and no validation. Lines 26-29 run an unscoped lookup across tenants through `trackingPool` (`app.ts:155-157` documents this as intentional). The phone check is the only guard. Rate limiting for this route was not confirmed (`unverified`). Fix: validate both params with a schema, add a per-IP rate limit on this route, and return only status and order number (already the case).

### Carriers and shipments

**H3 (high)** `apps/api/src/wiring.ts:197-212`: carrier adapters fall back to `apiKey: "placeholder"` when `BOSTA_API_KEY`, `POSTA_API_KEY`, or `JT_API_KEY` is unset. They also hardcode `environment: "test"` and default to `http://localhost:4010-4012`. This wiring is not gated by `NODE_ENV`. Fix: throw at startup when a carrier key or base URL is missing outside tests, and derive `environment` from config.

**H4 (high, unverified)** `apps/api/src/integrations/http-carrier-adapter.ts:23-26` and `apps/api/src/integrations/bosta/adapter.ts:23-24`: doc comments say the endpoints are "placeholders pending verification" against each carrier's docs. Real Bosta, Posta, and J&T calls have not been confirmed. Fix: verify each endpoint against the carrier's current API docs, and add a contract test that runs against a recorded sandbox response.

**M2a (medium)** `apps/api/src/integrations/bosta/adapter.ts:51, 67, 90, 104, 119` and `apps/api/src/integrations/http-carrier-adapter.ts:53, 70, 97, 115, 132`: every `fetch` has no `signal`/timeout. A slow carrier can hang the request. Each call does check `res.ok`. Fix: pass `signal: AbortSignal.timeout(ms)` to each call.

**L1-scan-gap (low)** `apps/api/src/shipments/scan-gap.ts:13`: orphan `findStalledShipments`. Fix: wire it into the scan job or delete it.

### Bosta and Shopify integrations

**M5 (medium, unverified)** `apps/api/src/integrations/shopify/admin-token.ts:26`: `AdminTokenManager` has no call site in `src`. Only `apps/api/tests/shopify-admin-token.test.ts` imports it. If token refresh is needed in production, it is not wired. Fix: wire it into `integrations/shopify/service.ts` or remove it.

**L1-shopify-outbound (low)** `apps/api/src/integrations/shopify/outbound.ts:16`: orphan `ShopifyOutbound` class (inventory push to Shopify). It is not wired in `wiring.ts`. Fix: wire it for inventory sync or delete it.

**M2b (medium)** `apps/api/src/integrations/shopify/outbound.ts:197`: `fetch` to Shopify GraphQL has no timeout. Fix: add `AbortSignal.timeout`.

### Events and workers

**H5 (high, unverified)** `apps/api/src/events/worker.ts:27`: `startEventWorker` (domain-event queue consumer, `DOMAIN_EVENTS_QUEUE`) has no caller outside `apps/api/tests/events.integration.test.ts`. If nothing else starts it, outbox events are written but never delivered. Fix: call `startEventWorker` from `server.ts` or `wiring.ts` behind a config flag, and add a boot-time test.

### Request validation (cross-feature)

**H6 (high)** Route handlers read `request.body` with no schema check. The count is 90 `request.body` reads across 51 files, and about 29 of those lines contain an `as` cast. Fastify route `schema:` is not used anywhere (0 matches), and no `zod` import was found in `apps/api/src`. Largest sites: `apps/api/src/phase3/routes.ts:86, 143` (19 reads, first at line 86), `apps/api/src/phase2/routes.ts:80, 123` (15 reads), `apps/api/src/orders/routes.ts:41-42` (9 reads). Fix: add Fastify JSON schemas or a zod parser per route, starting with `phase2`, `phase3`, and `orders`.

**M6 (medium)** `apps/api/src/integrations/bosta/routes.ts:44-49` and `apps/api/src/integrations/shopify/routes.ts:47-55` pass raw body and headers to services without a shape check. The Bosta route trusts `authorization` against the stored secret, which is fine. The body shape is validated only inside the service. Fix: validate the body with a schema before calling `receiveWebhook`.

### Auth and seed data

**H7 (high, unverified production use)** `apps/api/src/seed-password.ts:17-19` and `packages/db/src/seed.ts:23-24`: default owner email `owner@ops-hub.local` and default password `ops-hub-demo-password` fall back when env vars are unset. `seed-password.ts:12` blocks only `NODE_ENV === "production"`. `packages/db/src/seed.ts` has no such guard. Fix: fail when `DEMO_PASSWORD` is unset and `NODE_ENV === "production"`, and make `packages/db/src/seed.ts` refuse to run in production.

**L7 (low)** `packages/db/src/seed.ts:58`: seed inserts `"argon2id-placeholder"` as the password hash. This is not a valid hash, so login fails until `db:seed:password` runs. Fix: document the two-step seed, or insert a real hash in the seed.

### Notifications

**M1 (medium)** `apps/api/src/wiring.ts:311` and `apps/api/src/notifications/service.ts:104-105`: production wiring uses `WhatsAppStubSender`, which "records the message instead of sending it". Customers receive nothing on the WhatsApp channel. Fix: implement a real WhatsApp sender or disable the channel in the config.

### Orders

**M7 (medium)** `apps/api/src/orders/exception-sla.ts:1-4`: flat SLA for every exception reason, documented as a placeholder until P3-S11-T07. Fix: add a per-reason SLA table in tenant settings, or track the placeholder in the roadmap.

### Settlements

**M8 (medium)** `apps/api/src/settlements/import.ts:17` (`parseSettlementCsv`) and `:39` (`reconcileSettlement`) duplicate the parser and `SettlementLine` in `apps/api/src/settlements/service.ts:17` and `:36`. The live path uses `service.ts`. Fix: delete `import.ts` or move the parser into `service.ts` and import it.

**L1-cod (low)** `apps/api/src/payments/cod-service.ts:7`: orphan `CodService` class. COD runs through `phase2/routes.ts`. Fix: route COD through this service or delete it.

### Tests

**M3 (medium, unverified CI)** 41 `describe.skipIf(!runDbTests)` blocks in 39 files, for example `apps/api/tests/orders.integration.test.ts:43`, `apps/api/tests/stock.integration.test.ts:68`, `apps/api/tests/customers.integration.test.ts:29`, and `packages/db/tests/rls.integration.test.ts:38`. They run only when `RUN_DB_TESTS=1`. No `.github/` directory exists in the repo, so whether CI sets the flag is `unverified`. Fix: run the DB suite in CI with a Postgres and Redis service container, and fail the build when it is skipped.

**M4 (medium)** No test file references `apps/api/src/accounting/service.ts`, `apps/api/src/playbooks/service.ts`, or `apps/api/src/phase4/routes.ts` (0 references each). Fix: add unit tests for the playbook and sandbox routes, and a test for the accounting service.

**L3 (low)** Weak assertions: `apps/api/tests/api-keys.test.ts:212`, `apps/api/tests/api-keys.integration.test.ts:99` and `:114` use only `toBeDefined()`. There are 10 such lines in total. Fix: assert on the returned fields.

**L4 (low, unverified)** Thin test files with one `expect` each: `apps/api/tests/audit-coverage.test.ts`, `apps/api/tests/shopify-backfill.test.ts:34`, `apps/api/tests/shopify-order-reconcile.test.ts:30`. Fix: add assertions for the main success and failure paths.

**Assertion-free tests (none found)**: the only file without `expect(` is `apps/api/tests/fakes.ts`, which is a fixture.

### Configuration

**L2 (low)** `ops-hub/.env.example:1-2` documents only `DATABASE_URL` and `REDIS_URL`. Eighteen env vars read in code are not in `.env.example` or `README.md`: `APPROVAL_THRESHOLD_MINOR`, `PO_APPROVAL_THRESHOLD_MINOR`, `REFUND_APPROVAL_THRESHOLD_MINOR`, `VOLUME_CAP_PER_HOUR` (`apps/api/src/wiring.ts:256-300`), `SMTP_HOST`, `SMTP_PORT`, `SMTP_FROM` (`wiring.ts:307-309`), `BOSTA_SYNC_MINUTES` (`wiring.ts:405`), `BOSTA_WEBHOOK_SECRET`, `POSTA_WEBHOOK_SECRET`, `JT_WEBHOOK_SECRET` (`wiring.ts:356-358`), `POSTA_API_KEY`, `POSTA_BASE_URL`, `JT_API_KEY`, `JT_BASE_URL` (`wiring.ts:204-210`), `DEMO_EMAIL`, `DEMO_PASSWORD` (`seed-password.ts:17-19`), and `NODE_ENV` (`wiring.ts:407`). `BOSTA_API_KEY` and `BOSTA_BASE_URL` appear in `README.md` but not `.env.example`. Fix: add all of them to `.env.example` with comments and a README table.

### Structure

**L5 (low)** `apps/api/src/phase3/routes.ts:776` is close to the 800-line limit (no file is over it).

**L6 (low)** Folder names `apps/api/src/phase2/`, `phase3/`, `phase4/` hide the feature names (`phase2/routes.ts:1`). Fix: move each route group into its feature folder, as `orders/` and `inventory/` already do.

**Duplicated signature checks (low)**: `timingSafeEqual` appears in `apps/api/src/shipments/webhook-signature.ts:19`, `apps/api/src/integrations/shopify/inbound.ts:67`, and `apps/api/src/integrations/bosta/service.ts:473`. Fix: one shared helper.

## Summary of counts

| Severity | Count | Gaps |
|---|---|---|
| Critical | 0 | none |
| High | 7 | H1 sandbox reset, H2 public tracking, H3 carrier placeholder config, H4 unverified carrier endpoints, H5 event worker not started (unverified), H6 request body validation, H7 default demo credentials |
| Medium | 9 | M1 WhatsApp stub, M2a/M2b outbound fetch without timeout (two entries), M3 skipped DB tests (unverified CI), M4 untested modules, M5 AdminTokenManager not wired (unverified), M6 webhook body unvalidated, M7 exception SLA placeholder, M8 settlement duplication |
| Low | 12 | L1 orphans (`platform/pagination.ts:1`, `shipments/scan-gap.ts:13`, `integrations/shopify/outbound.ts:16`, `payments/cod-service.ts:7`), L2 undocumented env vars, L3 weak assertions, L4 thin tests, L5 near-limit file, L6 phase folder names, L7 placeholder password hash, L8 interpolated table names, duplicated `timingSafeEqual` checks |

Items marked `unverified` need a runtime or CI check before acting on them. Each entry cites a path and line from grep at audit time.
