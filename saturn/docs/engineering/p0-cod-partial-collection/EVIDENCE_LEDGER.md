# Evidence ledger

**Verified** = run or read by someone other than the implementer. **Inferred** = follows from evidence, not run. **Unknown** = not checked.
Paths are under `saturn/`. `C/` = `apps/api/src/contexts/`. M, C, R, P are the test files named in `VERIFICATION_REPORT.md`; line numbers are those of its run.

| # | Claim | State | Evidence |
| --- | --- | --- | --- |
| 1 | The old code marked a payment `collected` on any matched line | Verified | `C/finance/settlements/service.ts:270-277` at `df3412f279`; Agent D's tests failed on the original code (66 of 78 core, 28 of 28 consumer tests) |
| 2 | 300 of 500 is partial; one piastre short is partial | Verified | M:106, M:112; browser (D-101) |
| 3 | A fee is never cash | Verified | M:147, M:153, P:77; mutation "fee added to the cash" fails 25 tests |
| 4 | Another currency is not counted | Verified | M:171, C:208; mutation fails 6 tests |
| 5 | The same file twice changes nothing | Verified | M:352 |
| 6 | Imports at the same time do not double cash | Verified | M:638–724, 5 of 5 runs; mutation "lock removed" fails 2 tests |
| 7 | Cash that may be counted twice needs a decision | Verified | M:364, M:391; browser: 409, dialog, skip saves nothing, count adds |
| 8 | The status follows a changed order total | Verified | M:290–318; reviewer's scripts |
| 9 | No app code sets a COD payment to `collected` | Verified | Writer search in `VERIFICATION_REPORT.md`. Direct database access could still set the amount by hand |
| 10 | Businesses are kept apart | Verified | M:574–593; mutation fails 8 tests |
| 11 | Import needs `finance:write` | Verified | `C/finance/settlements/routes.ts:43`; C:339, C:349 |
| 12 | The audit entry holds before, after and skipped amounts | Verified | Rows read from the local database after browser imports |
| 13 | Refused, closed orders are not owed | Verified | Reviewer's scripts; browser: D-104 (900) left out of "Courier owes you now" |
| 14 | Migration, second run, stop on duplicates, rollback, migrate again | Verified, local | `VERIFICATION_REPORT.md`, "Migration" |
| 15 | COD, order and Money pages show it correctly, English and Arabic | Verified, local | Orchestrator, in a browser. COD page in both languages, order page in both, Money page in English only |
| 16 | No page overflow at 390 and 768 px | Verified, local | COD page, after the fix |
| 17 | The older test files fail without this change too | Verified | 2 of 8 full runs at HEAD; the colliding pair 5 of 5. Keeping only `shopify-history` apart is **not** enough: see `VERIFICATION_REPORT.md`, "Before the commit" |
| 18 | The decision dialog always appears | Not fully verified | Once, right after an app restart, a language switch and an upload, it was not on screen. Four deliberate tries and all later uploads showed it. Cause unknown; nothing had been saved |
| 19 | Live has no imported statements, so nothing there needs correcting | Inferred | Earlier approved read-only audit: 6,682 COD payments, all pending; statement tables empty. Not checked again |
| 20 | The migration is quick on live | Inferred | Small tables, no lines; local tests only |
| 21 | Meaning of Bosta's "COD" column (**release blocker**) | Unknown | No real statement |
| 23 | A malformed comma row can be read as a false `collected` (**release blocker**) | Verified | Reviewer reproduced it, `INDEPENDENT_REVIEW.md`, round 2 |
| 24 | The migration was never run on a live database by this work | Verified for this work | Every database address in this session's commands is on this computer. The live ledger itself was not read |
| 22 | Supabase's `anon`/`authenticated` grants after the migration | Unknown | Local database differs |
