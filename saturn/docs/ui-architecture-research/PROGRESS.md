# Progress (source of truth for execution status)

Resume rule: if work is interrupted, continue from the last batch marked ✅.

| Batch | Documents | Status | Review result |
|---|---|---|---|
| 0 | RESEARCH_PLAN, AGENT_ASSIGNMENTS, PROGRESS, SOURCE_REGISTER, QUALITY_REVIEW | ✅ done 2026-12-12 | Gate: every Part 2 item mapped to one doc (RESEARCH_PLAN §3) |
| 1 | 01, 02 | ✅ done 2026-12-12 | 01 PASS (cycle 2), 02 PASS (cycle 2); see QUALITY_REVIEW |
| 2 | 03 | ✅ done 2026-12-12 | 03 PASS (cycle 1); 9 review items then fixed |
| 3 | 04, 05 | ✅ done 2026-12-13 (budget mode) | author type-check only; no reviewer |
| 4 | 06, 07 | ✅ done 2026-12-13 (budget mode) | author type-check only; no reviewer |
| 5 | 08, 09 | ✅ done 2026-12-13 (budget mode) | author type-check only; no reviewer |
| 6 | 10 | ✅ done 2026-12-13 (budget mode) | author type-check only; no reviewer |
| 7 | 11, README | ✅ done 2026-12-13 | written by orchestrator; not reviewed |
| B | SATURN UI redesign | ready: backlog in 11 §4, waiting for the owner's go | — |

## Notes
- Location: `saturn/docs/ui-architecture-research/`. The repo root is plumbing-only per CLAUDE.md.
- Phase A changes no application code. Nothing is committed unless the owner asks.
- Document numbering follows the directive's Part 4 list (01–11 + README).

## Outstanding issues
- 01: a few sources timed out (atomicdesign.bradfrost.com ch. 2, storybook.js.org, designtokens.org) and are marked unverified in the doc.
- 02: React 19 native `hidden="until-found"` support is unverified.
- Batch 3: both authors were stopped by the 5-hour usage limit on 2026-12-12 before writing their files. They were resumed (not restarted) on 2026-12-13.

## App changes shipped during Phase A
- **v1.7** (commit `bcd382dda5`, pushed to `neworigin/main` 2026-12-12 at the owner's request): the three 01 §5.4 defects; 02 R1, R2, R3, R5, R6, R7, R8; 03 F1 and F2; calm AA palette; compact density. See CHANGELOG v1.7.
- Still open for Phase B: 01 §5.6 items 2, 4–11; 02 R4, R9, R10; 03 F3–F11.

## Lessons applied to later briefs
- Reviewers run every code block through `tsc` with SATURN's strict options (exactOptionalPropertyTypes, noUncheckedIndexedAccess). Authors should do the same before reporting.
- Both docs' first reviews failed on code correctness, so briefs now require authors to type-check examples in a scratchpad, never inside `apps/web/src`.

## Budget mode (owner, 2026-12-13)
Token use was too high. From now on:
- Batch 3 authors finish with what they already fetched, ~700 lines max, no new fetches.
- No separate reviewer agents. The orchestrator spot-checks each doc instead (links, key code, SATURN claims).
- Docs 06–10 are written by one agent per batch, ~600 lines each, only a few official sources per doc.
- Doc 11 and README are written by the orchestrator, short.

## Research stopped (owner, 2026-12-13)
The owner chose to go straight to the redesign. Docs 04–11 and README were not written; the Batch 3 authors were stopped before writing their files. Docs 01–03 are complete and reviewed. Their "In SATURN" findings are the backlog for the redesign.

## Research resumed (owner, 2026-12-13)
The owner reversed the stop and asked for the docs first. 04–11 and README were written with smaller briefs (≤4 fetches per doc, ~600 lines target; 08–10 ran longer). No reviewer agents for 04–10. Each doc lists its unverified claims.
