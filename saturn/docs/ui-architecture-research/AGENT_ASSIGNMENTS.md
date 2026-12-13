# Agent Assignments

How the work is actually delegated. Subagents are Claude Code `general-purpose` agents started with the Agent tool. "Parallel" means several agents launched in one message, which then run at the same time. A row is added to the Log only after the agent has really run.

## Roles

| # | Role (directive) | How it is realised | Author of | Reviews |
|---|---|---|---|---|
| 0 | Orchestrator | Main session: plans, writes briefs, synthesizes, owns tracking files and README | README, tracking files | final pass |
| 1 | UI Architecture Specialist | author agent | 01, 11 (with orchestrator) | — |
| 2 | React Rendering Specialist | author agent | 02, 10 (perf half) | — |
| 3 | State Management Specialist | author agent | 03 | — |
| 4 | UX & Interaction Specialist | author agent | 06, 07 | — |
| 5 | Authorization & Access Control Specialist | author agent | 04 | — |
| 6 | Routing & Navigation Specialist | author agent | 05 | — |
| 7 | Responsive & Adaptive UI Specialist | author agent | 08, 10 (a11y half), 09 | — |
| 8 | Independent Verification Specialist | one fresh reviewer agent per doc | — | every doc |
| 9 | Documentation Quality Specialist | the same reviewer agent (one pass covers both roles) | — | every doc |

## Rules

- One writer per file. Fixes are made by the author (via SendMessage). If the author is gone, a fresh fixer agent makes them.
- Reviewers never edit. They return scores and a numbered list of issues.
- Every brief includes: objective, owned topics (RESEARCH_PLAN §3), exact file path and sibling file names, template (§5), glossary (§4), "never invent URLs, numbers or API behaviour; mark anything unverified", SATURN code anchors, and the required report (topics covered, URLs fetched, unverified claims).

## Log of agents actually run

| Batch | Agent | Role | Task | Result |
|---|---|---|---|---|
| 1 | author-02 | React Rendering | research + write 02 | ~1,400 lines; 42 tool uses; 18 sources fetched; 6 claims marked unverified |
| 1 | reviewer-02 | Verification + Doc Quality | independent review of 02; checked react-dom/@types/tailwind sources locally | cycle 1 FAIL (Acc 3, Code 3), 14 issues |
| 1 | author-02 | React Rendering | fix cycle 1 | all 14 issues addressed; ~1,550 lines |
| 1 | reviewer-02 | Verification + Doc Quality | re-review (cycle 2) | PASS (4,5,5,4,5,4,5); 3 minor items |
| 1 | author-02 | React Rendering | polish A–C (useLayoutEffect latest-ref, FindableSection, wording) | done; 02 final |
| 1 | author-01 | UI Architecture | research + write 01 | 1,453 lines; 58 tool uses; 14 sources fetched (4 timed out); built CSS with Tailwind 3.4.19 to confirm defects |
| 1 | reviewer-01 | Verification + Doc Quality | independent review of 01; tsc on all code blocks; Tailwind CLI build | cycle 1 FAIL (Code 3), 10 issues |
| 1 | author-01 | UI Architecture | fix cycle 1 | 9 issues fixed + registry hasOwnProperty guard; 1,544 lines |
| 1 | reviewer-01 | Verification + Doc Quality | re-review (cycle 2); tsc on changed blocks, Tailwind rebuild against the fixed app | PASS (4,5,5,5,5,5,5) |
| 1 | author-01 | UI Architecture | polish: stale wording after app fix | done; 01 final |
| 2 | author-03 | State Management | research + write 03 | ~1,980 lines; 92 tool uses; 17 blocks tsc-checked in scratchpad; runtime race test |
| 2 | reviewer-03 | Verification + Doc Quality | independent review; tsc, block diff, XState race test, Mermaid render | PASS (4,5,5,4,5,4,5), 1 major |
| 2 | author-03 | State Management | fixes (idempotency key per draft, 8 minor) | done; 03 final |
| 3 | author-04 (1st) | Authorization & Access Control | research | stopped by usage limit, then by owner; no file written |
| 3 | author-05 (1st) | Routing & Navigation | research | stopped by usage limit, then by owner; no file written |
| 3 | author-04 (2nd) | Authorization & Access Control | write 04, budget brief | 612 lines; 4 fetches; 2 blocks tsc-checked |
| 3 | author-05 (2nd) | Routing & Navigation | write 05, budget brief | 627 lines; 4 fetches; 15 snippets tsc-checked + 2 run with node |
| 4 | author-06-07 | UX & Interaction | write 06 and 07 | 645 + 668 lines; 3 fetches; 7 files tsc-checked |
| 5–6 | author-08-10 | Responsive + Rendering | write 08, 09, 10 | 648 + 711 + 918 lines; 4 fetches; 21 files tsc-checked; vite build in scratchpad |
| 7 | orchestrator | — | write 11 and README | not reviewed |

Orchestrator check (2026-12-12): `dist/assets/index-TmfI5mR5.css` contains `.bg-ink-100` but no `bg-ink-100/60`, `ring-primary/15` or `bg-ink-900/…` rule. This confirms doc 01's defect #1, that colour classes with an opacity modifier produce no CSS.

Orchestrator, with the owner's approval (2026-12-12): fixed the three live defects from 01 §5.4 in app code: colour channels, `danger*` Button variants, keyboard-accessible Tabs. See CHANGELOG "Unreleased".
