# Quality Review

Scores are 0–5. Columns: Acc = technical accuracy, Comp = completeness, Src = source quality, Code = code correctness, Prac = practical applicability, Clar = clarity, Arch = architecture consistency. A doc passes when every score is ≥ 4 and no critical issue is open.

| Doc | Cycle | Acc | Comp | Src | Code | Prac | Clar | Arch | Verdict | Open critical |
|---|---|---|---|---|---|---|---|---|---|---|
| 02 | 1 | 3 | 4 | 4 | 3 | 4 | 4 | 5 | FAIL | #1 `hidden="until-found"` breaks in React 18 (boolean prop, does not typecheck) |
| 02 | 2 | 4 | 5 | 5 | 4 | 5 | 4 | 5 | **PASS** | none (3 minor polish items A–C sent to the author) |
| 01 | 1 | 4 | 4 | 4 | 3 | 5 | 5 | 5 | FAIL | #1 §3.14 code fails tsc (optional `canStartReturn`) |
| 01 | 2 | 4 | 5 | 5 | 5 | 5 | 5 | 5 | **PASS** | none (1 minor: stale present-tense wording after the app fix, sent to the author) |
| 03 | 1 | 4 | 5 | 5 | 4 | 5 | 4 | 5 | **PASS** | none (1 major: idempotency key changes on re-review without an edit; sent to the author) |

### 01, cycle 1: issues sent to the author
1 (critical) tsc TS2322 in §3.14 · 2 Tabs example unreachable when nothing selected · 3 density attribute misses portalled overlays · 4 wrong function named for nav filtering · 5 icon-export claim wrong · 6 text-variant danger links render green (explain) · 7 `<alpha-value>` citation · 8 react.dev quote wording · 9 missing template answers in §3.10/3.11/3.13 · 10 links to future docs (no change).
Reviewer ran every code block through tsc with SATURN's strict options, and confirmed all three §5.4 defects in the CLI build and the shipped CSS.

### 02, cycle 1: issues sent to the author
1 (critical) until-found in React 18 · 2 OfflineBanner fix breaks sticky · 3 Mermaid: visibility:hidden labelled "visible" · 4 exceptions route verified (`exception-routes.ts:33`) · 5 `inert` missing from @types/react 18 · 6 wrong citation for showModal inertness · 7 EditMemberModal stale frame is empty, not old values; second caller · 8 CommandPalette needs a shell/body split · 9 unlabelled fragments, missing imports · 10 autosave interval restarts on every keystroke · 11 HOC displayName fallback · 12 thin 10-question coverage for a few techniques · 13 canonical file names (now in RESEARCH_PLAN §3) · 14 prefer `useSyncExternalStore` for `useOnline`.
