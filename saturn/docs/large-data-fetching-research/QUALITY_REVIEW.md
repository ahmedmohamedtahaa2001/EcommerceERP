# Quality Review

Scores from independent reviewer agents (never the author). Rubric: [RESEARCH_PLAN.md §6](RESEARCH_PLAN.md#6-review-rubric-part-12-step-7). Pass = every criterion ≥ 4/5, with no unresolved critical error.

Criteria: Acc = technical accuracy, Comp = research completeness, Src = source authority, Code = code correctness, Prac = practical applicability, Clar = clarity, Arch = architecture consistency.

| Doc | Cycle | Acc | Comp | Src | Code | Prac | Clar | Arch | Verdict | Reviewer notes |
|---|---|---|---|---|---|---|---|---|---|---|
| 01 | 1 | 4 | 5 | 5 | 3 | 4 | 5 | 5 | FAIL | Major: `fetchJson` dropped `Headers`/tuple headers; prefetch link used `<a href>` (full reload loses cache); `keepPreviousData` + `skipToken` kept stale results. 8 minors (citations, batcher sync throw, eager-loading thin). |
| 01 | 2 | 4 | 5 | 5 | 4 | 4 | 5 | 5 | PASS | All 11 issues confirmed fixed by re-running tests. New N1 (loader example implied no refetch with staleTime 0) + N2 (wording) fixed by orchestrator; N3 (react.dev `use` quote) verified by orchestrator with curl. |
| 02 | 1 | 4 | 5 | 4 | 3 | 4 | 4 | 5 | FAIL | Major: infinite-scroll effect retried forever after a page error; `limit=NaN`/`2.5` → 500 (reproduced on PGlite); 2 quotes not verbatim (TanStack, Shopify). 10 minors (estimate varies per ANALYZE, undefined tables in Tested blocks, lenient base64url cursor decode, Relay `first`+`before`, DateStyle-dependent output, MySQL claims unverifiable: dev.mysql.com 403). All SQL re-ran and matched. |
| 02 | 2 | 5 | 5 | 4 | 4 | 5 | 4 | 5 | PASS | All 13 issues confirmed fixed by re-run (NaN/2.5/-5 limits, junk-suffixed cursor rejected, Relay 2,500-row walks). Remaining minors fixed by orchestrator: removed `'test-secret'` fallback (now throws), verbatim Use The Index, Luke quote (checked with curl), dropped the unused Relay `status` arg. MySQL quotes: author re-fetched; reviewer got HTTP 403 → recorded as single-source verification. |

## Code actually executed

| Doc | Snippet | How | Result |
|---|---|---|---|
| 01 | `fetchJson` (404, timeout, abort, 2nd body read; object/`Headers`/tuple headers) | Node 24.19.0 vs local server (author + reviewer re-ran) | pass |
| 01 | debounce, throttle, latest-wins search, dedupe, batcher (incl. sync throw), sequential vs parallel | Node 24.19.0 (author; reviewer re-ran) | pass (throttle output timing-dependent) |
| 01 | all TanStack Query / React Router TS(X) blocks | `tsc 5.9.3 --noEmit`, react-query 5.107.1, react-router-dom 7.18.5, @types/react 18 (reviewer) | pass, type-check only, not run in a browser |
| 01 | 3 Mermaid diagrams; 38 internal anchors | mermaid parser; anchor script (reviewer) | pass |
| 02 | 5 SQL files (OFFSET vs keyset 1M rows, ties/NULLs/consistency, filters/backward/mixed, counts/deferred join/hybrid, window count) + JSON timestamp file | PGlite 0.6.3 (PostgreSQL 19.0 dev) — author ran, reviewer re-ran | plans and counts match the doc; timings framed as single observation |
| 02 | SQL blocks copied straight from the doc text | PGlite (reviewer) | run; same plans |
| 02 | Cursor Node handler (`pg`), forward/backward walks, tamper rejection | tsx on PGlite (author); reviewer added NaN-limit test | pass, except NaN/2.5 limit → 500 (fix requested) |
| 02 | React infinite list TSX | `tsc --strict`, react-query 5.107.1 | type-check pass; logic bug (retry loop) found by reading |

## Exceptions / unresolved
- 02: MySQL 8.4 row-constructor claims verified by the author only (dev.mysql.com returned 403 to the reviewer). Marked in the doc.
