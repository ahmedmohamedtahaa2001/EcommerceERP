# 04 — Reorganization Plan (PROPOSED, awaiting approval)

Nothing below has been moved. Every reference was found with
`grep -rlI --exclude-dir={node_modules,.git,.claude,Skills,audit}`. No code imports any of these files.
The only references are in other legacy scripts and notes under `docs/archive/`.

## Target layout (root)

```
ERP/
├─ ops-hub/              # live application (unchanged)
├─ supabase/
│  ├─ migrations/        # single source of truth for the Supabase schema
│  └─ tests/             # RBAC isolation + escalation tests
├─ docs/
│  ├─ design/            # rbac-erp-schema.md, limits-and-recovery.md
│  └─ archive/
│     ├─ supabase-legacy/   # old SQL (moved below)
│     └─ root-app-scripts/  # old setup/deploy scripts (moved below)
├─ audit/
├─ FEATURES.md  ROADMAP.md  CLAUDE.md  NEEDS_FROM_YOU.md
```

## Moves (`git mv` where tracked, plain `mv` where untracked)

| Current path | Proposed path | Reason | References that will point to the old path |
|---|---|---|---|
| `SUPABASE_COMPLETE_SCHEMA.sql` | `docs/archive/supabase-legacy/` | Its tables were dropped by the 2026-11-18 migration | `CLEANUP_PROJECT.sh`, `SUPABASE_FIXES_DRAFT.sql`, `NEEDS_FROM_YOU.md`, 4 notes in `docs/archive/` |
| `SUPABASE_SCHEMA.sql` | `docs/archive/supabase-legacy/` | Older model based on `companies`, also obsolete | `CLEANUP_PROJECT.sh`, `NEEDS_FROM_YOU.md`, 4 notes in `docs/archive/` |
| `DEMO_DATA.sql` | `docs/archive/supabase-legacy/` | Inserts into the dropped `warehouses` and `inventory` tables | `CLEANUP_PROJECT.sh`, `AUTOMATED_SETUP.sh`, 12 notes in `docs/archive/` |
| `RLS_SETUP.sql` | `docs/archive/supabase-legacy/` | RLS is now owned by `supabase/migrations/` | `CLEANUP_PROJECT.sh`, `AUTOMATED_SETUP.sh`, 11 notes in `docs/archive/` |
| `SUPABASE_RLS_POLICIES.sql` | `docs/archive/supabase-legacy/` | Same as above | `CLEANUP_PROJECT.sh`, `NEEDS_FROM_YOU.md`, 4 notes in `docs/archive/` |
| `SUPABASE_FIXES_DRAFT.sql` | `docs/archive/supabase-legacy/` | A draft fix for the old schema | none |
| `AUTOMATED_SETUP.sh`, `DEPLOY_TO_VERCEL.sh`, `CLEANUP_PROJECT.sh`, `SETUP_TOOLS.sh`, `TEST_SUITE.sh`, `install.sh` | `docs/archive/root-app-scripts/` | They target the deleted root Next.js app | each other, `NEEDS_FROM_YOU.md`, `ops-hub/docs/plans/organization/findings.md`, notes in `docs/archive/` |

Breaking references: none in code. The notes in `docs/archive/` are historical and can stay as they are. `NEEDS_FROM_YOU.md` would need 3 paths updated.

## Deletion candidates (each shown unused)

| Path | Proof |
|---|---|
| `hooks/useApi.ts`, `hooks/useAuth.ts`, `hooks/useInventory.ts` | Untracked. Referenced only by notes in `docs/archive/`. Their consumers (`app/`, `components/`) are deleted. |
| `utils/` | Empty folder. |
| `genz-portal/nul` | 0-byte Windows redirect artifact. `genz-portal/` is gitignored (`.gitignore:92`). |
| `.claude/worktrees/*` | Stale full copies of the repo from earlier agent runs. Remove with `git worktree prune` after checking that none hold unmerged work. |

## Out of scope (needs a decision, not a move)
- **The 118 tracked deletions of the root Next.js app** (`app/`, `lib/`, `components/`, root `package.json`, and so on). Commit them as "retire root Next.js app", or restore them. The files are retired either way.
- **35 non-ERP workflows in `.github/workflows/`** and about 390 non-ERP docs in `docs/`, which look inherited from another project. Don't delete them until you confirm they aren't needed.
- **`genz-portal/`**, a separate app. Keep it or move it to its own repository.

## After approval
1. Apply the moves and deletions listed above.
2. Update `NEEDS_FROM_YOU.md`.
3. Run `cd ops-hub && pnpm lint && pnpm typecheck && pnpm test` to confirm nothing in ops-hub changed.
4. A reviewer checks for any broken reference.
