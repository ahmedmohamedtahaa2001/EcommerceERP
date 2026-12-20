# Agent Assignments

How work is actually delegated. This is honest about tooling. Subagents are Claude Code `general-purpose` agents started with the Agent tool. "Parallel" means several agents launched in one message, which run concurrently. Agent Teams are not available in this environment. Each line in the Log below is added only after the agent really ran.

## Roles

| # | Role (directive) | How it is realised |
|---|---|---|
| 0 | Orchestrator | Main session. Plans, writes briefs, synthesizes, resolves conflicts, owns the tracking files (RESEARCH_PLAN, AGENT_ASSIGNMENTS, PROGRESS, SOURCE_REGISTER, QUALITY_REVIEW) and the README. |
| 1 | Research Architect | Orchestrator for the taxonomy and glossary ([RESEARCH_PLAN.md](RESEARCH_PLAN.md)). Author of 07. Final whole-library reviewer in Batch 6. |
| 2 | Frontend Data-Fetching Specialist | Author of 01 (with the Backend role). Co-voice in 03. |
| 3 | Backend & API Specialist | Co-author of 02. Author of 05 (with DB). Reviewer for 08. |
| 4 | Database Performance Specialist | Author of 02. Co-author of 05. Runs SQL checks on PGlite. |
| 5 | Distributed Systems & Caching Specialist | Author of 03 and 06. |
| 6 | Browser & Rendering Specialist | Author of 04. Reviewer for 08 (frontend). |
| 7 | Research Verification Specialist | One fresh reviewer agent per document. Re-fetches official sources and checks claims, APIs and versions. |
| 8 | Documentation Quality Specialist | The same reviewer agent also checks structure, cross-links, Markdown and duplication. |

## File ownership (one writer per file)

| File | Writer |
|---|---|
| 01–10 research docs | The author agent for that doc only. Fixes are made by the same agent (via SendMessage). If it is unavailable, a fresh fixer agent is used. |
| README.md, tracking files | Orchestrator only |

Reviewers never edit. They return scores and a numbered list of issues.

## Delegation brief contents (every agent)

Objective · exact owned topics (from RESEARCH_PLAN §3) · file path it owns · source tiers · depth · template (RESEARCH_PLAN §5) · glossary (§4) · "never invent URLs/numbers/API behaviour, and mark unverified items" · acceptance criteria · required report: topics covered, URLs actually fetched, unverified claims, open questions.

## Log of agents actually run

| Batch | Agent | Role | Task | Result |
|---|---|---|---|---|
| 1 | author-01 | Frontend Data-Fetching + Backend/API | research + write 01; fix cycle 1 | 1,316 lines; 85 tool uses; all 11 review issues fixed |
| 1 | author-02 | Database + Backend/API | research + write 02; SQL on PGlite | ~1,525 lines; 5 SQL files + TS handler test executed |
| 1 | reviewer-01 | Verification + Doc Quality | independent review of 01, then re-review | cycle 1 FAIL (Code 3) → cycle 2 PASS |
| 1 | reviewer-02 | Verification + Doc Quality | independent review of 02 incl. SQL re-run | interrupted by usage limit; resumed |
