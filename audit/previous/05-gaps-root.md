# Gaps: root project (outside ops-hub)

Secret values are never printed here. Only key names, line numbers, and value lengths are recorded.

Severity counts: **critical 2, high 6, medium 6, low 9** (23 total).

## Critical

| # | Path : line | Severity | Gap | Fix |
|---|---|---|---|---|
| 1 | `genz-portal/.env` : 9 (`GOOGLE_GENAI_API_KEY`) | critical | A non-empty API key (53 characters) is tracked in the nested `genz-portal` git repo (`git -C genz-portal ls-files` lists `.env`). The file was touched by 12 commits, and commit `69cd93cc` contains a key-shaped string in its message. The root `.gitignore` line 92 (`/genz-portal/`) does not protect it. | Revoke and regenerate the key in Google AI Studio, run `git rm --cached .env` in `genz-portal`, add `.env` to `genz-portal/.gitignore`, and purge history with `git filter-repo`. |
| 2 | `.env.local` : 4 (`SUPABASE_SERVICE_ROLE_KEY`), 7 (`DATABASE_URL`), 15 (`API_SECRET`), 18 (`JWT_SECRET`) | critical | Supabase service-role key, database URL, `API_SECRET`, and `JWT_SECRET` were committed in the past. Commit `1d300fee` ("stop tracking env secrets") removed the file, but the values remain in history (`git log --all -- .env.local`). The file still exists on disk, and `DATABASE_URL` is 66 characters long, which looks like a real connection string. Whether these values are live is unverified. `NEEDS_FROM_YOU.md` lines 12-14 already ask for rotation. | Rotate all four secrets in Supabase and the app config, then run `git filter-repo --path .env.local --invert-paths` and force-push. Keep only the rotated values in a secret manager. |

## High

| # | Path : line | Severity | Gap | Fix |
|---|---|---|---|---|
| 3 | `package.json` (deleted; `git status` shows `D package.json`; HEAD has it) | high | The root app manifest is deleted in the working tree, along with about 112 root app files (`app/`, `lib/`, `components/`, `db/`, `middleware.ts`, and others). These are uncommitted deletions. | Decide whether the root app is retired. If it is, commit the deletion. If not, run `git checkout -- <path>` to restore it. |
| 4 | `genz-portal/package.json` : 1 (file is 0 bytes; HEAD version is 2320 bytes) | high | The working-tree manifest is truncated, so `npm install` and `npm run` will fail for `genz-portal`. | Run `git -C genz-portal checkout -- package.json`, then review the diff before committing. |
| 5 | `SUPABASE_SCHEMA.sql` : 8 (`companies`) vs `SUPABASE_COMPLETE_SCHEMA.sql` : 19 (`organizations`) | high | Two Supabase schemas define the same tables (`users`, `inventory`, `products`, `warehouses`, `stock_movements`, `audit_logs`) with different tenancy models. Nothing marks which one is current. | Keep one schema (the `_COMPLETE_` version is newer), move the other to `docs/archive/`, and add a header comment naming the active file. |
| 6 | `CLEANUP_PROJECT.sh` : 68-71 (moves SQL to `docs/setup/`), 161-163 (`rm -f SUPABASE_SCHEMA.sql`, `SUPABASE_RLS_POLICIES.sql`, `SUPABASE_COMPLETE_REFERENCE.md`) | high | The script is destructive: running it deletes schema and RLS files that are still in use. It also moves files into `docs/setup/`, which does not exist, and removes a `.md` that is not present. | Delete `CLEANUP_PROJECT.sh`, or add a dry-run guard and fix the paths before any further use. |
| 7 | `docs/index.md` : 5 (`name: REA`) and `docs/index.md` : 6 (`text: Reverse Engineer Anything`) | high | The top-level `docs/` folder (about 110 files, 394 tracked) documents the REA reverse-engineering toolkit, not the ERP. The ERP docs are in `ops-hub/docs/`. | Move `docs/` into the REA repo or into `Skills/rea/docs/`, and leave only ERP docs at the root. |
| 8 | `CLAUDE.md` : 3 ("for the Operix ERP system"), 50 (`Create a new file lib/agents/config.ts`), 442 (`framework: "Next.js 14"`) | high | `CLAUDE.md` describes a Next.js 14 app with `lib/agents/*.ts`, which is deleted. The current ERP is `ops-hub` (pnpm, Drizzle). | Rewrite `CLAUDE.md` for `ops-hub`, or move the agent guide to `docs/archive/` and remove the references to deleted paths. |

## Medium

| # | Path : line | Severity | Gap | Fix |
|---|---|---|---|---|
| 9 | `.env.example` : 1 (`Reverse Engineering Analysis Configuration`), 38-40 (Supabase vars) | medium | One env template mixes REA analysis settings (`TARGET_URL`, `HEADLESS`, `PROXY_PASSWORD` at line 23) with ERP Supabase settings. The root is not the ERP, so the purpose is unclear. | Split into `.env.example` (REA) and move ERP vars to `ops-hub/.env.example`, which already has the ERP shape (`DATABASE_URL`, `REDIS_URL`). |
| 10 | `.env.firebase.example` : 22-24 vs `.env.example` : 38-40 | medium | Supabase vars are duplicated in two templates with the same names. Firebase is documented in one file and Supabase in another. | Keep one copy per backend. Remove the duplicates or link them in a comment. |
| 11 | `hooks/useApi.ts` : 1 (`import { useState, useCallback } from 'react'`); `hooks/useAuth.ts`, `hooks/useInventory.ts` | medium | The three hooks are untracked and target the deleted root app's API. Whether they call `lib/api/*` is unverified because the target files are gone. | Delete `hooks/` if the root app is retired, or move the hooks into `ops-hub/apps/web/src/lib` if still needed. |
| 12 | `AUTOMATED_SETUP.sh` : 59-60 (`RLS_SETUP.sql`, `DEMO_DATA.sql`), 149, 156, 205 | medium | The setup script points to root SQL files that duplicate schema and RLS content, and it can run against a schema that `CLEANUP_PROJECT.sh` removes. | Point the script at one schema and one seed. Remove it when the root app is retired. |
| 13 | `DEMO_DATA.sql` (root, 6697 bytes) vs `db/seed.sql` (deleted; HEAD 1218 bytes) | medium | Two seed files cover the same data with different sizes, and the `db/` one is deleted in the working tree. | Keep the ERP seed in `ops-hub/packages/db`, and delete the root one. |
| 14 | `.gitignore` : 92 (`/genz-portal/`) | medium | The root `.gitignore` ignores `genz-portal/`, yet the folder has its own `.git` and tracks secrets (gap 1). This hides the nested repo from the root repo's status. | Remove the root rule and add `genz-portal` as a git submodule, or decide the repo is separate and document it in the root README. |

## Low

| # | Path : line | Severity | Gap | Fix |
|---|---|---|---|---|
| 15 | `.env.agents.example` : 2 ("Copy this file to .env.agents.local") | low | The instructions name a file that is not checked by any loader in the root (unverified; loader code is in the deleted `lib/agents/`). | Confirm the loader and update the comment. |
| 16 | `Skills/Senior project audit-v1/` (folder) and `Skills/Senior project audit-v1.zip` | low | The skill exists as a folder and as an archive, which is a duplicate. | Keep one copy. |
| 17 | `genz-portal/nul` : 1 (0-byte file) | low | A Windows reserved-name artifact is tracked in the `genz-portal` repo. | `git -C genz-portal rm -- nul`. |
| 18 | `.claude/worktrees/` (7 agent worktrees, untracked) | low | Stale worktrees take disk space and can confuse tools that scan the repo. | Remove them with `git worktree prune` after checking they are merged. |
| 19 | `utils/` (empty directory) | low | No files. | Delete the directory. |
| 20 | `.github/workflows/` (about 40 files; only `ops-hub-ci.yml` lines 7-24 targets the ERP) | low | Most CI workflows target REA, not the ERP, and add review noise. | Move REA workflows to the REA repo. |
| 21 | `docs/archive/SUPABASE_PRODUCTION_SETUP.md` : 55-56 (`SUPABASE_SERVICE_ROLE_KEY` template line) | low (unverified) | Template lines name a service-role key. The grep matched the variable name only. The value is a placeholder, which is unverified. | Confirm the value is a placeholder, and add a comment that it is not a real key. |
| 22 | `SETUP_TOOLS.sh` : 150 (`PASSWORD=`) | low (unverified) | An assignment named `PASSWORD` in an installer script. The value was not inspected in full. It is unverified whether it is a prompt, a placeholder, or a literal. | Replace any literal with a prompt (`read -s`) or an env var. |
| 23 | `docs/archive/FIREBASE_BROWSER_SETUP.md` : 419 (`"private_key": "-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----"`) | low | A placeholder PEM block in a doc. It contains `...`, so it is not a real key. Not a secret, but it could be copied and used by mistake. | Leave as is, or mark the block as example text. |

## Scope notes

- Scanned: root `*.sh`, `*.sql`, `.env*`, `.github/`, `genz-portal/`, `docs/`, `Skills/`, `hooks/`, `.claude/`. Patterns: `api_key`, `secret`, `password`, `service_role`, `BEGIN PRIVATE KEY`, and token prefixes (`sk-`, `ghp_`, `AKIA`, `AIza`, `AQ.Ab8`).
- Excluded: `ops-hub/` (separate audit) and `.claude/worktrees/` for secret hits (copies of the repo; their `secrets:` matches are GitHub Actions keys, not values).
- No hardcoded secret values were found in `.github/workflows/`, root `*.sh`, or root `*.sql`.
- Not checked: whether any key in gaps 1-2 still works (requires provider access).
