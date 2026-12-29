# Verification report: COD partial collection

Agent F, 2026-12-29. Branch `fix/p0-cod-partial-collection`, uncommitted work on `fe7a40be86`. I wrote none of the change and edited nothing but this file.

**Verdict: the change is verified on a local database. It is not verified with a real Bosta statement or on the live system.**

No failure was traced to the change. The full suite passes (1,993 passed, 3 skipped), but it does not pass every time: three older test files interfere with each other. See "Full suite".

## Environment

| Item | Value |
| --- | --- |
| Machine | macOS 26.5.1, arm64, Node 24.19.0, pnpm 10.34.9, Vitest 3.2.7 |
| Database | PostgreSQL 16.16 at `127.0.0.1:55439`: `verify`, plus throwaway `verify_*` databases made from `clean` (dropped afterwards) |
| Not used | Any live system, `.env` file, Shopify, Bosta |
| Redis | Only what the test suite does itself |

## Source unchanged

`git status`, the hash of `git diff` and the MD5 of every untracked file were taken before, after the build, and after the test runs. All were identical.

- `git diff` MD5: `7ba0323509d3fab104ba6590c843e65b`
- Migration MD5: `06a75a4391b333a45e86b43b61e8c5a2`, as expected
- The build replaced `apps/web/dist`, and test runs updated Vitest's saved timings in `node_modules/.vite`. Git ignores both.

## Results

| # | Check | Result |
| --- | --- | --- |
| 1 | Source unchanged | VERIFIED |
| 2 | Migration, refusal, lock timeout, rollback, migrate again | VERIFIED |
| 3 | Targeted tests | VERIFIED: 22 files, 294 passed, 0 failed, 0 skipped |
| 3 | Concurrency file, 5 runs | VERIFIED: 67 of 67 each time |
| 4 | Full suite | VERIFIED with a limit: passes, but not on every run |
| 5 | Typecheck, lint, web tests, build | VERIFIED: web 49 files, 411 passed. The build has a chunk-size warning, which the implementation report lists as existing |
| 6 | The 18 scenarios | VERIFIED: 16 fully, 2 with a small gap |
| 6 | Mutation checks | 10 made, 9 caught |
| 7 | Routes, translations, context map, writers | VERIFIED |
| 8 | Release step 5 | VERIFIED |

## Migration

`pnpm db:migrate:operix` on a fresh copy of `clean`: 1 applied, 49 already applied. Second run: 0 applied, 50 already applied.

New objects: `payments.collected_minor` (integer, not null, default 0), the unique index `settlement_files_tenant_hash_key`, the trigger `trg_payment_collection_status`, and the replaced function `trg_payment_follows_total`. `public` may not execute either function.

On a database that already held payments (due 500.00 each, unless noted):

| Before | After |
| --- | --- |
| `collected`, 300.00 on statements | `partially_collected`, 300.00, audited |
| `pending`, 300.00 | `partially_collected`, 300.00 |
| `collected`, 500.00 | `collected`, time kept |
| `collected`, 700.00 | `collected`, 700.00 |
| `collected`, 500.00 in USD | `pending`, 0, audited |
| `collected`, 499.99 | `partially_collected`, 499.99, audited |
| `collected`, no line | `pending`, 0, audited |
| `pending`, no line | Unchanged |
| Prepaid, `collected` | Unchanged |
| Due 500.00, order total 450.00, 450.00 on statements | `partially_collected`, due unchanged |

- **Duplicate file hash:** the migration stopped with "imported more than once". Schema, payments and audit log were unchanged. The step 3 query found the file.
- **Lock timeout:** with `payments` locked by another session, then `settlement_files`, it stopped after about 5.4 s each time and changed nothing.
- **Rollback:** the block was taken from the implementation report and run as written. Columns, indexes, triggers, functions, constraints, policies, grants, comments and the migration ledger were identical to `clean` (catalog queries; `pg_dump` is not installed). The 7 statement lines were kept.
- **Migrating again:** applied. Schema and payments were the same as after the first time, except that the column's internal number is 12 instead of 11.

## Release step 5

The old code was simulated by adding a statement line of 300.00 and running its `update payments set status = 'collected'`. The payment stayed `pending` with 0 collected. The check then returned one row. The correction made the payment `partially_collected` with 300.00, and the check returned nothing. Running the correction again was harmless.

## Full suite

`RUN_DB_TESTS=1 pnpm test`

| Code | Runs | Result |
| --- | --- | --- |
| Work tree, first run | 1 | 236 files passed, 1 skipped; 1,993 passed, 3 skipped, 0 failed |
| Work tree, next runs | 6 | **All 6 failed**: 3 with 1,977 passed, 0 failed, 19 skipped; 3 with 1,976 passed, 1 failed, 19 skipped. In each, two files failed in setup |
| Work tree, last run | 1 | 1,993 passed, 3 skipped, 0 failed |
| Exact copy, no saved Vitest results | 7 | All 7: 1,993 passed, 3 skipped, 0 failed (5 on a new database each) |
| HEAD without the change (copy) | 8 | 6 with 1,826 passed, 3 skipped; 2 with 1 failed |

**Skipped (3):** `supabase-auth.live.test.ts`, which needs a live Supabase project.

### Failure 1: `sync-stale-runs.integration.test.ts`

- **Failing test:** "real syncs running while recovery repeats".
- **Cause:** `recoverAbandonedRuns()` looks at all businesses in the database, and the test expects it to find none. When `shopify-history.integration.test.ts` runs at the same moment, its own "running" row is found.
- **Evidence:** at HEAD, without the change, it failed in 2 of 8 full runs. Both times the row belonged to the business of `shopify-history`.
- **Alone:** 10 of 10 runs passed.
- **Related to this change:** no.

### Failure 2: `connections` and `currency-new-records`

- **Cause:** both `.integration.test.ts` files use the same organization id (`…0000000c0e01`) and delete each other's data when they overlap. `currency-new-records` came with commit `8e84e2b003`, before this change.
- **Evidence:** run together at HEAD, they failed 5 of 5 times. Alone, each passes.
- **Why it repeats:** Vitest starts files that failed last time first, so once they collide they keep colliding. Marking both as failed in the saved results reproduced it 3 of 3 times. Running each alone once ended it.
- **Related to this change:** no. It could still fail a CI run.

## Coverage map

I read the assertions. M = `cod-partial-collection.integration.test.ts`, C = `cod-partial-collection-consumers.integration.test.ts`, R = `cod-settlement-reconcile.integration.test.ts`, P = `cod-partial-collection-parser.test.ts`, all in `apps/api/tests/`.

| # | Scenario | Proven by | |
| --- | --- | --- | --- |
| 1 | Exact collection | M:100 "all of it: collected, with the time"; C:183 "paid in full: nothing is owed anywhere" | Yes |
| 2 | Partial | M:106 "300 of 500: partially collected, never collected"; C:87–166 (every screen) | Yes |
| 3 | Zero | M:127 "zero: still pending" | Yes |
| 4 | Over-collection | M:141 "more than due: collected, with the surplus counted"; C:194 "extra cash on one order does not hide a shortage on another" | Yes |
| 5 | One minor unit below due | M:112 "one piastre short is still partial" | Yes |
| 6 | Courier fees are not cash | M:147 "only a courier fee, even one as big as the amount due: not a collection"; C:168 "a fee alone settles nothing…" | Yes |
| 7 | Deductions kept separate | M:153 "cash with a fee: the fee is neither taken from the cash nor added to it"; P:77 "keeps cash and fees apart, one line each"; C:96, C:123 | Yes |
| 8 | Several lines for one order | M:391 "two amounts for one order in one file…"; M:118 "the rest arriving in a later file…"; R:92 | Yes |
| 9 | Same file again | M:352 "the same bytes change nothing" | Yes |
| 10 | Overlapping files | M:364 "exported again: refused with 409 and nothing saved…"; M:375 "'skip' imports only the other lines"; R:67 | Yes |
| 11 | Concurrent imports | M:638 "one file uploaded five times is saved once"; M:647; M:662; M:674; M:724 | Yes |
| 12 | Currency mismatch | M:171 "another currency is kept as a line but never counted"; M:182; C:208; R:47 | Yes |
| 13 | Unmatched lines | M:559 "a reference naming two orders matches neither"; M:587 | **Mostly**, gap 2 |
| 14 | Reversal, negative line | M:190 "a negative line alone…"; M:196 "a reversal reopens a collected payment…"; C:217 | Yes |
| 15 | Order total changed after collection | M:290 "a refund that lowers the total changes nothing on a collected payment"; M:300; M:309; M:318; C:242 | Yes |
| 16 | Tenant isolation | M:574 "the same file, tracking and order number: each business only its own"; M:587; M:593 | Yes |
| 17 | Permission on the import route | C:339 "%s is refused, and nothing is recorded" (6 callers); C:349 (3 callers allowed) | Yes |
| 18 | Audit trail, history kept | C:349 "%s may import, and the audit entry has the outcome"; C:364; C:389; R:100; `cod-partial-collection-migration.integration.test.ts`:117 | **Mostly**, gap 1 |

M:750 also runs 40 random sequences of 20 steps and checks that `collected` always means enough cash in the payment's currency.

### Mutation checks

Made in a copy of the source or in throwaway databases. Five test files (M, C, R, P and `openapi.test.ts`): 166 passed without a mutation.

| Mutation | Failed tests |
| --- | --- |
| Trigger: any positive cash is `collected` | 52 |
| A collected payment never follows a higher total | 5 |
| Currency filter removed from the sum | 6 |
| Fee added to the cash | 25 |
| Import route back to `reports:read` | 6 |
| Added cash not asked about | 11 |
| Import lock removed | 2 |
| Tracking matched across businesses | 8 |
| Changed payments left out of the audit entry | 4 |
| **`before` state left out of the audit entry** | **0** |

## Consistency

- **Routes:** no route was added. The import route needs `finance:write` in the code, in `openapi.ts` and in `scopes.md`. `openapi.test.ts`, `audit-coverage.test.ts` and `context-map.test.ts` pass.
- **Translations:** Arabic and English have the same keys and the same placeholders in finance (265), orders (272), dashboard (93) and the common texts (442). Every literal key used on the COD page and the order card exists.
- **Writers of `payments`** (searched `apps/`, `packages/`, `supabase/migrations`, `automations/`, `scripts/`):
  - `sales/orders/pg-store.ts:625` inserts `pending`.
  - `finance/settlements/collections.ts:49` and `:72` set the collected amount, and the due of a reopened payment.
  - The database function `trg_payment_follows_total` and the migrations.
- **Writer of `settlement_lines`:** only `finance/settlements/service.ts:524`, followed by the recompute in the same transaction. The customer merge and store deletion code builds its SQL from table names; neither sets a status or a collected amount.
- **Conclusion:** no app code sets a COD payment to `collected`; the trigger decides. Someone with direct write access to the database could still set `collected_minor` by hand.

## Gaps

| # | Severity | Gap |
| --- | --- | --- |
| 1 | P3 | No test checks the `before` part of the import's audit entry, or the skipped amounts and fees in that entry (only the tracking number; R:109 checks them in the service). The code does write them (read) |
| 2 | P3 | No test checks that an unmatched line is saved with its amount and listed in `report().unmatched`. The code does both (read) |
| 3 | P2, older than this change | The two test interferences above. Fix: give one of the two files its own organization id, and make the stale-run test ignore other businesses' rows |

## NOT VERIFIED

- **A real Bosta statement.** Whether its "COD" column means collected or to be collected is still open. Settle it before the first live import.
- **The live database:** its data, size and lock times.
- **Supabase's `anon` and `authenticated` grants** on `payments` and the new function. The local database does not have the same grants.
- **The Docker stack** (`./start.sh`), not started.
- **The screens in a browser.** Only component tests ran.
- **The audit entry in the database through the import route.** The route tests use a stand-in audit writer.

## Commands

Run in `saturn/`, with `DATABASE_URL=postgres://saturn:saturn@127.0.0.1:55439/<database>` for the first four.

```
pnpm db:migrate:operix
RUN_DB_TESTS=1 pnpm exec vitest run <22 files: cod, settlement, payment, finance, kpi, digest, report, delivery, bosta, dashboard, module-analytics, profit, context-map, audit-coverage, openapi, list-contract>
RUN_DB_TESTS=1 pnpm exec vitest run apps/api/tests/cod-partial-collection.integration.test.ts   (5 times)
RUN_DB_TESTS=1 pnpm test
pnpm typecheck
pnpm lint
pnpm exec vitest run   (in apps/web)
pnpm build
```

Logs and scripts, temporary: `/private/tmp/claude-502/s/515200131198/scratchpad/verify/`.

---

# Final run (orchestrator, after two tests were added)

Agent D closed gaps 1 and 2 with two tests in `cod-partial-collection-consumers.integration.test.ts`. The audit test writes through the import route and the real audit writer and reads the row from the database; login is still stubbed. No source file changed. New database `final`, made from `clean`.

| Command | Result |
| --- | --- |
| `RUN_DB_TESTS=1 pnpm test`, 2 runs | **Both failed on one test**: 1,994 passed, 1 failed, 3 skipped. The test is `sync-stale-runs`, "real syncs running while recovery repeats" (failure 1 above) |
| That file alone | 11 of 11 passed |
| `RUN_DB_TESTS=1 pnpm test --exclude '**/shopify-history.integration.test.ts'`, 3 runs | All passed: 1,988 passed, 3 skipped, 0 failed |
| `shopify-history.integration.test.ts` alone | 7 of 7 passed |
| `pnpm typecheck`, `pnpm lint`, `pnpm build` | Pass |
| Web `vitest run` | 49 files, 411 passed |

So all 1,995 tests pass, but not reliably in one run. The two test files interfere in the code without this change too. The added test files may change how often they overlap; that was not measured.

The screens and the audit entry in the database, listed above as not verified, were checked by the orchestrator in a browser on local data (`EVIDENCE_LEDGER.md`, 12, 15, 16).

---

# Before the commit (orchestrator, 2026-12-29)

**Correction to "Final run":** keeping `shopify-history` apart is not enough. `sync-stale-runs` failed once without it. Its recovery check covers every business in the database, so any file with a running sync row can disturb it. Which other file did was not traced.

| Run | Result |
| --- | --- |
| COD and finance suites (15 files) | 241 passed |
| Plain `RUN_DB_TESTS=1 pnpm test` | 1,995 passed, 3 skipped, 0 failed |
| Without `shopify-history` | 1,987 passed, **1 failed** (`sync-stale-runs`), 3 skipped |
| Without `sync-stale-runs`, 3 runs | **All 3 failed**, only in `connections` and `currency-new-records` (failure 2 above) |
| `--exclude '**/sync-stale-runs.integration.test.ts' --exclude '**/currency-new-records.integration.test.ts'`, 3 runs | All passed: 1,978 passed, 3 skipped, 0 failed |
| `sync-stale-runs` alone, own database | 11 passed (4 of 4 runs) |
| `currency-new-records` alone, own database | 6 passed |
| Web tests | 411 passed |
| `pnpm typecheck`, `pnpm lint`, `pnpm build` | Pass |

The last split is the dependable way to run the suite: 1,978 + 11 + 6 = 1,995 tests. The three older test files were not changed.
