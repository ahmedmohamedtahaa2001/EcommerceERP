# 01 - Inventory

Snapshot taken 2026-11-16 from `/Users/ahmedaboelsnoon/Desktop/PROjects/ERP`.
Excluded from all counts: node_modules, .git, dist, build, .next, vendor, __pycache__, coverage, .turbo, .cache, `.claude/worktrees`, and `.toolchain` (bundled Node binaries). Lockfiles excluded from size and recency rankings.

## Branch and git status

- Current branch: `feature/manager-requests-mr` (`git branch --show-current`).
- `git status --short` reports 177 entries: 112 deleted (` D`), 25 modified (` M`), 40 untracked (`??`).
- The deletions are the legacy top-level Next.js app: `app/(dashboard)/...`, `app/api/...`, `app/auth/...`, `app/dashboard/...`. The root has no `app/` directory and no `next.config.*` now (verified with `ls`).
- Modified: `ROADMAP.md` among others.

## Tree (depth 3, generated folders skipped)

```
.
├── .agents/            plugins/, skills/ (5 rea-*/reverse-engineer-anything)
├── .claude/            settings.local.json (worktrees skipped)
├── .claude-plugin/     marketplace.json, plugin.json
├── .codex-plugin/      mcp.json, plugin.json
├── .freebuff/
├── .github/            ISSUE_TEMPLATE/, actions/, codeql/, workflows/ (38 yml)
├── .husky/             pre-commit, pre-push, _/
├── .playwright-mcp/    277 files (console logs, page snapshots, PNGs)
├── Skills/             bundled third-party skill repos: rea/, superpowers/,
│                       planning-with-files/, "Senior project audit-v1/", epic-design/,
│                       frontend-ui-engineering/
├── audit/              this report folder
├── docs/               .vitepress/, archive/, assets/, design/, readme/, releases/,
│                       specs/, verification/
├── genz-portal/        .agents/, .idx/, .vscode/, docs/, functions/, image/, src/
├── hooks/
├── ops-hub/            apps/{api,mcp,web}, packages/{contracts,db,domain,events,integrations,shared},
│                       docs/, fixtures/, scripts/, tests/
├── utils/
└── (root files)        CLAUDE.md, README.md, ROADMAP.md, CHANGELOG.md, *.sql schemas,
                        *.sh setup scripts, .env* files, release-please-config.json
```

Root contains no `package.json`. Manifests exist only under `ops-hub/` and `genz-portal/`.

## File counts per top-level folder (all files, excluding .claude/worktrees and .toolchain-free counts noted)

Counts from `find` with the exclusion list above. `.toolchain` (2,818 files) is listed for completeness but is a binary Node distribution.

| Top-level folder | Files |
|---|---|
| Skills/ | 8,190 |
| .toolchain/ (binary, excluded from analysis) | 2,818 |
| ops-hub/ | 620 |
| docs/ | 394 |
| .playwright-mcp/ | 277 |
| genz-portal/ | 261 |
| .github/ | 52 |
| root files | 39 |
| .husky/ | 19 |
| .agents/ | 17 |
| hooks/ | 3 |
| .freebuff/ | 2 |
| .codex-plugin/ | 2 |
| .claude-plugin/ | 2 |
| .claude/ | 1 |

## File counts per extension (excluding Skills/ and .toolchain/)

| Extension | Count |
|---|---|
| ts | 452 |
| md | 429 |
| tsx | 238 |
| yml | 215 |
| json | 108 |
| log | 98 (all under .playwright-mcp/) |
| sql | 38 |
| png | 26 |
| txt | 8 |
| sh | 7 |
| mjs | 5 |
| yaml | 5 |

Full-repo totals (including Skills/ and .toolchain/): ts 6,136; h 2,808 (mostly .toolchain); md 1,129; mjs 505; sh 275; yml 269; py 251; tsx 238; json 213.

Per-folder breakdown:
- `ops-hub/`: ts 392, tsx 91, json 62, sql 33, md 16, png 13, mjs 3, yaml 2.
- `genz-portal/`: tsx 147, ts 56, md 28, json 16, rules 3, nix 1, mjs 1, `modified` 1.
- `docs/`: md 360, json 17, txt 8, svg 3, jsonl 2, ts 1, png 1, mermaid 1.
- `.github/`: yml 47, yaml 1, mts 1, mjs 1, md 1.

## 10 largest source files (excluding lockfiles)

Entries 1-10 are duplicate pairs (same size, same name under the repo root and under `Skills/rea/`), so the list shows five distinct files.

| Bytes | Path |
|---|---|
| 2,168,477 | `docs/releases/6.8.0.contributions.json` (also `Skills/rea/docs/releases/6.8.0.contributions.json`) |
| 461,458 | `CHANGELOG.md` (also `Skills/rea/CHANGELOG.md`) |
| 408,890 | `docs/verification/electron-ipc-listeners-2026-10-16.json` (also under `Skills/rea/`) |
| 339,198 | `docs/verification/javascript-retained-facts-2026-10-15.json` (also under `Skills/rea/`) |
| 276,747 | `docs/verification/analysis-efficiency/mcp-integer-allocation.json` (also under `Skills/rea/`) |

Note: `ROADMAP.md` is 135,547 bytes (root), not in the top 10.

## 10 most recently changed source files (excluding lockfiles)

All dated Nov 16 (time-of-day from `ls -lt`, file system mtime):

1. `ROADMAP.md` (12:48)
2. `ops-hub/apps/web/src/lib/i18n/ar.ts` (12:48)
3. `ops-hub/apps/web/src/lib/i18n/en.ts` (12:48)
4. `ops-hub/apps/web/src/pages/performance/PerformancePage.tsx` (12:48)
5. `ops-hub/apps/web/src/lib/api/observability.ts` (12:48)
6. `ops-hub/apps/api/tests/module-analytics.integration.test.ts` (12:48)
7. `ops-hub/apps/api/src/observability/routes.ts` (12:48)
8. `ops-hub/apps/api/src/observability/module-analytics.ts` (12:47)
9. `ops-hub/docs/superpowers/plans/2026-11-16-system-observability.md` (12:31)
10. `.playwright-mcp/page-2026-11-16T10-27-56-326Z.yml` (12:27)

Recent work is concentrated on the system-observability feature in `ops-hub`.

## Notes and caveats

- Recent-change ranking uses mtime, which can reflect checkouts, not authorship.
- `genz-portal/package.json` and `genz-portal/src/package.json` are 0 bytes on disk and are not in `HEAD` (`git cat-file` fails). Treated as untracked/empty; see 02-stack.md.
- A `genz-portal/nul` file exists (a Windows-style artifact name). Unverified whether it is tracked.
- Duplicate trees: `Skills/rea/` and parts of `docs/` contain the same large files; counts above include both.
