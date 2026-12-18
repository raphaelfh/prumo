---
status: stable
last_reviewed: 2026-12-18
owner: '@raphaelfh'
---

# prumo Development Guidelines

## Reporting

When reporting information to me, be extremely concise and sacrifice grammar for
sake of concision.

## Working principles

- **Surface ambiguity; don't choose silently.** Multiple readings or a simpler
  path → say so, push back with evidence. The call is the user's → ask.
  Otherwise act. Feature/creative work starts with `superpowers:brainstorming`.
- **YAGNI.** Minimum code for the asked problem; complexity beyond a principle
  must be justified (constitution §Governance).
- **Structural fix over minimal patch; dead code is deleted, never flagged.**
  A replacement deletes the path it replaces in the same PR. Orphans found
  outside the task go in a sibling `refactor(<area>): ...` commit — stale code
  is context agents read as live.
- **Red first, evidence before "done".** Failing test → pass; run the command
  and read the output (`verification-before-completion`).
- **AI decisions are traceable** (constitution §IX): every suggestion records
  its generation snapshot; human selections are append-only; "no information" is
  a recorded proposal, not a silent drop.
- **Harness budget:** keep harness-only commits `≤ 10%` of merges; try removing
  a stale hook, skill, or check before adding one. Claude Code and Antigravity
  are Tier 1 (hooks + skills); other harnesses (Codex, Zed) are Tier 2
  (`AGENTS.md` + `.agents/skills/` + `.githooks/pre-push` + CI only).

## Skills & layer rules

Canonical project skills live in `.agents/skills/` (read natively by Codex,
Antigravity, and Zed). `.claude/skills/<name>` holds
individual symlinks to `../../.agents/skills/<name>` so Claude Code reads them
without picking up external plugin links (e.g. `webstack` from
`my-skills/install.sh --project`, hidden in `git info/exclude`). Local skills
shadow globals in `~/.agents/skills/` and `~/.gemini/config/skills/`
(`ship-spec`, `handoff`, `writing-for-agents`).

Layer conventions live in `backend/AGENTS.md` (also governs `supabase/**`) and
`frontend/AGENTS.md` (also governs `vite.config.ts`, `vitest.config.ts`), with
thin `paths:` wrappers in `.claude/rules/{backend,frontend}.md`.

Claude Code declares **superpowers** (7.x) and
`frontend-design@claude-plugins-official` in `.claude/settings.json`;
`ship-spec` and several skills defer generic process to `superpowers:*`.
Antigravity does not currently have `superpowers` installed — follow the
underlying procedure directly, or run `/ship-spec` in Claude Code/Codex.
`frontend-design@claude-plugins-official` serves Claude Code while `webstack`
(via `orca.yaml`) serves Codex/Antigravity; if `webstack@my-skills` is later
enabled in Claude settings, disable the official plugin to avoid duplication.

## Stack

FastAPI + SQLAlchemy 2 async + Alembic + Celery/Redis on a **Coolify VPS**
(Hostinger); Postgres/Auth/Storage on **Supabase** (`sa-east-1`); React 19 +
Vite + TanStack Query + Zustand + shadcn on **Vercel**. In-house i18n at
`frontend/lib/copy/` (no i18n lib).

## Layout gotchas

- Frontend tooling runs from the **repo root** (`package.json`,
  `vite.config.ts`, `vitest.config.ts`). There is no `frontend/package.json` —
  never `cd frontend && npm ...`.
- `.claude/hooks/` holds the canonical hook scripts. In Claude Code,
  `post-edit-format.sh` runs `ruff check --fix` / `eslint --fix` after every
  Edit/Write (add an import in the same edit as its first use, else it is
  stripped; enable an eslint rule before adding `eslint-disable`).
  Antigravity mirrors `bash-guard.sh`, `post-edit-format.sh`, and the
  Supabase MCP `apply_migration` deny (both eager `mcp_*_apply_migration` and
  lazy `call_mcp_tool`) in `.agents/hooks.json` via the thin adapter
  `scripts/hooks/agy-adapter.sh` (no duplicated hook logic; `ask` maps to
  `force_ask`). Antigravity workspace hooks fail open on error, so
  `.githooks/pre-push`, `scripts/fitness/run_all.sh`, and CI remain the
  authoritative gates for git/code changes; `apply_migration` calls the remote
  Supabase API directly and relies on MCP server/config restriction as the
  fail-closed boundary. `/ship-spec`-only hooks (`protect-run-state.sh`,
  `stop-ship-gate.sh`, `reinject-run-state.sh`) stay Claude-only. In Codex,
  run `make lint-backend` / `npm run lint` manually.
- `supabase/` = **auth/storage migrations only**; app schema is Alembic
  (`backend/alembic/versions/`).

## Commands

- `make start` / `make stop` — local stack (Supabase + backend + frontend)
- `make test-backend` (needs local Supabase Docker) · `make lint-backend`
- `npm run test:run` / `npm run lint` — frontend, from repo root
- `make quality-scan` — full gate (lint + typecheck + tests + fitness)
- `make db-fresh` — migrate + seed; prefer over `make reset-db`. Both wipe the
  ONE local Supabase stack every session and worktree shares — coordinate first
  (`backend/AGENTS.md` § Local database)

## Read before touching

Changing `extraction_*` tables, `/api/v1/runs/...`, or `/api/v1/hitl/sessions` →
read first:

- [`docs/reference/extraction-hitl-architecture.md`](docs/reference/extraction-hitl-architecture.md)
  — schema
- [`docs/reference/migrations.md`](docs/reference/migrations.md) — migrations,
  RLS conventions
- [`docs/reference/constitution.md`](docs/reference/constitution.md) — layering,
  typing

Doc index: [`docs/README.md`](docs/README.md).

## Hard rules

- **English only** — code, comments, commits, docs, copy keys.
- **Model change ⇒ Alembic migration**
  (`cd backend && alembic revision --autogenerate -m "..."`). Never apply
  app-schema DDL through the Supabase MCP.
- **Seed via `cd backend && uv run python -m app.seed`**, never in migrations.
- **No dead code ships (CI-gated).** Frontend: `npx knip` and
  `npx knip --production` both at zero; exceptions in `knip.jsonc` with a
  reason; triage `--production` per
  `.agents/skills/frontend-development/references/dead-code.md`. Copy keys:
  `scripts/fitness/check_copy_keys.py`. Backend: vulture shrink-only baseline
  (`backend/.vulture_baseline`); tighten it in the same PR as the deletion.
- **One ownership predicate, in the WHERE clause** (BOLA). Gate:
  `scripts/fitness/check_scope_guards.py`; rules:
  `backend/AGENTS.md` § Ownership guards.
- PRs target `dev`, squash-merged, conventional commits.
- No changelogs in AGENTS.md — history is `git log` + `docs/adr/`.

## Branch & merge

- `dev` stays strict (up-to-date required) — don't relax it.
- **One armed auto-merge at a time** (`/merge-train`); arm the next only after
  the current lands. Squash with `--subject "<conventional title>"` when the
  branch tip is a merge commit.
- Unstick a `BEHIND` PR with `gh api -X PUT .../pulls/<n>/update-branch` — never
  hand-rebase, never `@dependabot rebase` a grouped PR. Nothing updates PRs for
  you: an update made by `github-actions[bot]` leaves its `pull_request` CI
  awaiting approval, so the required checks never report.
- Promotion `dev → main` is hook-enforced in Claude Code
  (`.claude/hooks/bash-guard.sh`) via `/ship-spec` with `ceiling=prod`, and
  guarded for all agents by GitHub branch protection and `.githooks/pre-push`
  (blocks direct pushes to `main`).

## Worktrees

- Scope concurrent agents to non-overlapping paths/worktrees.
- Never `git switch`/`checkout` in the main checkout — another session may be
  live there. Move a file out: `git -C <main> diff -- <file> > p`,
  `git worktree add <path> -b <branch> dev`, then `git apply --3way p` there.
- Subagents start in the main checkout. Name the absolute worktree path in
  every brief, require `git -C "$WT"`, translate agent-reported paths before
  editing, and confirm with `git -C "$WT" status` that edits landed there.
- `orca.yaml` bootstraps new Orca worktrees idempotently: `make hooks`,
  `my-skills/install.sh --project "$PWD" --plugins webstack` (when executable),
  `[ -d node_modules ] || npm ci --prefer-offline`, and
  `uv --directory backend sync --frozen --extra dev`. Trade-off: `npm ci --prefer-offline`
  adds a one-time setup cost even on docs/backend-only worktrees, skipped on
  re-runs, so root linters/tests work immediately. Give manual worktrees their
  own `node_modules` with `npm ci` (a symlink to the main checkout's is emptied
  by the first `npm run`). Copy the gitignored root `.env` and `backend/.env`
  only for a dev server or E2E, then restart Vite.
- Remove a worktree once its PR merges, from the main checkout — else its
  skills register twice. Squash-merge makes `git branch -d` refuse and
  `git branch --merged` lie: confirm MERGED with `gh pr view <n> --json state`,
  then `git worktree remove` + `git branch -D`.

## Compaction

Preserve: active `/ship-spec` ceiling and run-state path
(`<main>/.superpowers/ship-spec/<basename>/state`); spec, plan, ledger paths;
modified files; every test/gate command with last result and SHA; open questions
and rulings. Drop raw tool output. After compaction, trust the ledger and
`git log` over recollection.
