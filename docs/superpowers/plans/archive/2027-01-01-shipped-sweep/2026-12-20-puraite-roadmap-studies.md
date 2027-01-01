---
status: shipped
last_reviewed: 2026-12-21
owner: '@raphaelfh'
shipped_on: 2026-12-20
---

# Slice `studies`: related publications Implementation Plan

> **Archived: historical record, not the current state.** Shipped in #1115.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Spec:** [`docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-12-20-puraite-roadmap-design.md`](../../../specs/archive/2027-01-01-shipped-sweep/2026-12-20-puraite-roadmap-design.md) §5.8 `studies` (inherited rules in §5, anti-goals in §2, delivery order in §6, decision D4 "related publications now" in §7; problem statement in [`docs/reference/puraite-ux-review.md`](../../../../reference/puraite-ux-review.md) "Linking decision"). Built on `dev` AFTER slices `routing`, `scope_api`, `entry`, `scope_ui`, `fulltext`, `external`, `overview` and `ai_prescreen` have merged. `external` brought migration `0098_external_selections`, `overview` has none, `ai_prescreen` brings `0099_screening_ai`; so this slice's migration is `0100_related_publications` with `down_revision = "0099_screening_ai"`. Re-check with `ls backend/alembic/versions` before Task 1: if `dev` holds a later head, take the next free number and that head as `down_revision`, and move every literal below accordingly.

**Goal:** a project manager can say "these reports are one study" without touching what each report already has. From an article's detail (Articles tab, a new **Related** view of the docked panel) a manager searches another report of the project, compares identifiers side by side, gives a justification and confirms; the link can be reversed and the reversal stays in a visible history. Every member reads the links read-only. A suspected shared dataset can be flagged (open, dismissed, confirmed) and never merges anything. PRISMA gains `studies_included`: the number of distinct studies among the included reports, where a report with no link counts as its own study ONLY after the manager marked the project's links reconciled; until then it is `null` and every output shows "not verified". Per-report screening decisions, extraction runs and evidence are untouched.

**Architecture:** Backend first, five tasks. Migration `0100_related_publications` creates three tables, each with RLS enabled, ONE member `SELECT` policy over `public.is_project_member` and every client write privilege revoked (writes go through the API only): `studies` (`project_id`, `label`, `created_by`, `created_at`; unique `(id, project_id)`), `study_reports` (`project_id`, `study_id`, `article_id`, `role` `primary|secondary`, `justification`, `created_by`, `created_at`, `removed_at`, `removed_by`; composite FK `(study_id, project_id)` to `studies`; partial unique indexes: ONE live row per `(project_id, article_id)` and ONE live primary per study) and `study_overlap_flags` (`project_id`, `article_a`, `article_b` with `article_a < article_b`, `reason`, `status open|dismissed|confirmed`, creator and decider columns). `study_reports` is the append-only membership history: a reversal stamps `removed_at/removed_by` on the row and a re-link inserts a NEW row. `study_service` owns the three guards (`owned_study`, `owned_report`, `owned_overlap_flag`), the reads and writes, the reconciliation setting writer (`ProjectRepository.update_settings_key(project_id, "reporting", ...)`) and `studies_included` (built on `screening_review_service.included_article_ids`, the ONE included-set rule). Endpoints in `endpoints/studies.py` (sibling `endpoints/duplicates.py`: `require_project_scope` for the member read, `require_project_manager` for every write): `GET /studies`, `POST /studies`, `POST /studies/{study_id}/reports`, `DELETE /studies/{study_id}/reports/{article_id}`, `POST /study-overlap-flags`, `PATCH /study-overlap-flags/{flag_id}`, `PUT /reporting/reconciliation`. `PrismaCountsRead` gains `studies_included` and `studies_reconciled_at`. Frontend: `studiesService` -> `useStudies` (key `screeningKeys.studies`, nested under `screeningKeys.project`) -> `RelatedPublicationsPanel`, mounted as a third view (`?articleView=related`) of `ArticleSidePanel`; `LinkRelatedReportDialog` (search over the cached library list, side-by-side compare, role, justification), reverse with confirm and history, `OverlapFlagsSection`, and `StudiesReconciliation` in `PrismaCountsPanel`.

**Tech Stack:** FastAPI, Pydantic v2, SQLAlchemy 2 async, Alembic, pytest against the local Supabase Postgres; React 19, TanStack Query, react-router, Vitest + Testing Library + MSW, Playwright.

## Reports are not duplicates (read this first)

| | Duplicate (`article_duplicate_verdicts`, `duplicate_predicates.removed_duplicate`, Screening > Duplicates) | Related publication (this slice) |
|---|---|---|
| Meaning | The SAME report was imported twice | DIFFERENT reports (abstract, paper, protocol, secondary analysis) of ONE study |
| Effect | One side leaves the project's live set, screening, scope and counts | Both reports stay live: each is screened, included and extracted on its own |
| Tables | verdicts per pair, append-only | `studies`, `study_reports`, `study_overlap_flags` |
| Counts | `duplicates_removed` | `studies_included` (distinct studies among included reports) |
| Who | managers | managers write, every member reads |

Nothing in this slice writes or reads `article_duplicate_verdicts`, and nothing in the duplicates code reads the study tables. The only meeting point is the read side: a report that is currently a removed duplicate is hidden from study reads (Ruling 2), because it is not part of the live review.

## Global Constraints

- **Worktree.** `WT=/Users/agent/claude-remote/Apps/prumo/.claude/worktrees/roadmap-studies` (branch `claude/roadmap-studies`, cut from `dev` after `external`, `overview` and `ai_prescreen` merged). Use `git -C "$WT"` and absolute paths; never touch the main checkout. Confirm with `git -C "$WT" status` that edits landed in `$WT`.
- **English only** in code, comments, commits, docs and copy keys.
- **Frontend tooling runs from the repo root** (`$WT`): `npx vitest run <file>`, `npm run typecheck`, `npm run lint`, `npx knip --no-tag-hints`, `npx knip --production --no-tag-hints`. Never `cd frontend && npm ...`.
- **Data path.** `component -> hook (TanStack Query) -> service -> apiClient`. Services return `ErrorResult<T>` = `{ok: true, data} | {ok: false, error}` through `toResult(fn, label)` from `@/lib/error-utils`, never throw, never toast. No new `supabase.from(...)` read or write (spec §2 anti-goal: no new direct-PostgREST write): the candidate search reads the already cached library list (`useLibraryArticlesQuery`), every write is a typed endpoint.
- **Migrations (verbatim from `backend/AGENTS.md`).** App schema = Alembic only. From `backend/`: `alembic revision --autogenerate -m "..."` then `alembic upgrade head`. Revision ids must be **<= 32 chars** (`alembic_version.version_num` is varchar(32); overflow breaks CI and the Coolify deploy): `0100_related_publications` is 25. The `ck` naming convention (`app/models/base.py`) wraps explicit names too: pass the SHORT name (`role`, `justification_len`) to both `CheckConstraint` and `op.create_check_constraint`; a pre-expanded `ck_<table>_...` literal double-wraps and is md5-truncated to 63 chars. Check the emitted DDL with `alembic upgrade 0099_screening_ai:0100_related_publications --sql`. Autogenerate is a draft only (`docs/reference/migrations.md`): rewrite the docstring and the body by hand, one logical change per migration.
- **Local database (verbatim).** ONE local Supabase stack (ports 54321/54322) serves every worktree and session. `make db-fresh`, `make reset-db` and `supabase db reset` wipe other sessions' data: never run them, never `alembic stamp`. Keep the shared DB at `dev`'s head: applying a migration that exists only in your worktree stamps an `alembic_version` other checkouts cannot resolve, so **after verifying locally run `alembic downgrade 0099_screening_ai`** (or the later head `dev` holds at build time). `Can't locate revision` means the DB is ahead of your checkout: never downgrade another session's revision. **Tests that need the new tables run only while the migration is applied: apply -> run tests -> downgrade within the SAME task**, never leave the DB at `0100` between tasks, and never have two tasks (or two sessions) applying at once: backend Tasks 1 to 5 are strictly serial. `test_migration_roundtrip.py` builds its own scratch database and needs no shared-DB state.
- **New tables (spec §5).** RLS enabled with policies in the SAME migration (`docs/reference/migrations.md` § RLS in migrations: member read through `public.is_project_member`, writes through the API only), `project_id` on every row, an RLS integration test per table (`check_rls_coverage.py` gates only `extraction_*`/`project_*` names, so it does not cover `studies`, `study_reports`, `study_overlap_flags`), and the roundtrip head pin in `test_migration_roundtrip.py` moves in the same change as the migration.
- **Guards.** Three new row-in-parent predicates, each ONE named guard in `study_service`: `owned_study` (a study in its project), `owned_report` (the LIVE link of an article in its study, in the project) and `owned_overlap_flag` (a flag in its project). Each is added to the `backend/AGENTS.md` § Ownership guards enumeration in the task that adds its first production caller. The article side reuses `article_read_service.owned_articles` (one 404 for any missing or foreign id, scope in the WHERE clause). The included set is `screening_review_service.included_article_ids`; nothing here re-derives it. Scope goes in the WHERE clause; "missing" and "foreign" are the same 404-class error naming no foreign field. Run `python3 scripts/fitness/check_scope_guards.py` before each backend commit.
- **Ownership and authorization.** Layering `api -> services -> repositories -> models`. Membership and role come from `api/deps/security.py`: `require_project_scope` (member read, as `endpoints/prisma.py`) and `require_project_manager` (every write, as `endpoints/duplicates.py`), never `FROM public.project_members`. A non-member and a reviewer or viewer who writes both get 403. Envelope `ApiResponse[T]` with typed models (never `ApiResponse[dict[str, Any]]`); errors raise `HTTPException`/`AppError`; every `responses=` entry is an INLINE dict literal with a literal `"description"` (`check_response_descriptions.py` rejects module-level names). Limiter from `app.utils.rate_limiter`.
- **All-or-none writes.** A request that names several reports writes all of them or none; any missing or foreign article id is ONE `404 Article not found` that writes nothing (the pre-checks run before the first flush and the insert sits in a savepoint).
- **Blind review (spec §2).** No study read carries a decision, reviewer, pending state or conflict. `studies_included` is an outcome-only derivative of the included set (the exposure `scope=included` already has).
- **Query keys** come from `frontend/lib/query-keys/`. Every mutation names the families it invalidates. This slice's writes invalidate exactly `screeningKeys.studies(projectId)` and `screeningKeys.prisma(projectId)` (`invalidateStudies`): grouping reports changes no scope id, no export preview, no record list, no article list and nothing the Overview shows. A reconciliation write invalidates the same two.
- **Copy.** Every string goes through `frontend/lib/copy/studies.ts` (namespace `studies`); a copy key lands in the task that first reads it; `python3 scripts/fitness/check_copy_keys.py` baseline only shrinks.
- **Icon-only controls** are `IconButton`. A label that folds on a narrow bar folds to `sr-only`, never `hidden`. No new raw `<button>`; the button-scale baseline only shrinks.
- **React Compiler.** No `try/finally` or `throw` inside `try` in component/hook bodies (IO lives in services); bind computed keys to a const; every hook call above early returns.
- **States rule (spec §5).** Every new read renders loading (skeleton, never an empty list), error (message + retry), empty (explanatory text), not-found and unauthorized (control absent or disabled with a reason; the API answers 403); a component test covers each state the slice adds; in-flight writes disable their trigger and show progress.
- **Dead code.** `npx knip --no-tag-hints` and `npx knip --production --no-tag-hints` stay at zero after EVERY commit. A symbol gets its first production caller in the SAME task that adds it (service function with its endpoint, hook with its component, service export with its hook). `backend/.vulture_baseline` stays untouched or shrinks; command from `backend/`: `uv run python ../scripts/vulture_baseline.py --baseline .vulture_baseline --exec`.
- **Tests.** MSW runs with `onUnhandledRequest: 'error'`: a suite that mounts a new read mocks it inline (`vi.mock` of the service module with `importOriginal`, or `server.use(...)`); a `vi.mock` inside a shared helper does not hoist. Every test has a full body. E2E role queries cannot see behind an open Radix menu or dialog, short accessible names need `{exact: true}`, a Radix single ToggleGroup is `radiogroup`, a Select trigger is `combobox`, and the CI E2E stack has no Celery worker. The E2E step is a trailing serial test in `screening.ui.e2e.ts` (a new file would run in parallel on the same project and wipe it).
- **API types.** Tasks 2 to 5 change routes or schemas: run `npm run generate:api-types` from `$WT` and commit `frontend/types/api/{openapi.json,schema.d.ts}`. Never hand-edit them.
- **File-size ratchet.** `backend/.venv/bin/python scripts/fitness/check_file_size.py` (without `--warn-only`) and `cd backend && uv run pytest tests/unit/scripts -q` run before each PR-bound commit. Baselined files this slice touches: none grows. `ArticleForm.tsx` (815 lines, cap 1213) and `ArticlesList.tsx` (1303, cap 1303) are NOT edited (the entry is the side panel, Ruling 10); `PrismaCountsPanel.tsx` (about 230 lines) and `ArticleSidePanel.tsx` (104) stay far under 800; `study_service.py` is planned at about 380 lines, and if it nears 700 the flag functions move to `study_flag_service.py` before they land. `extraction_export_service.py` (cap 1599) is not touched.
- **Backend lint** before each backend commit: `cd "$WT/backend" && uv run ruff check --fix . && uv run ruff format .`. **Backend tests**: `cd "$WT/backend" && uv run pytest <files> -q -p no:randomly`.
- **MCP.** `backend/app/api/mcp/` has no study tool and this slice changes no schema or error those tools use (`list_articles`, `get_article` read `articles` only). Task 5 runs the MCP integration suite to prove it; no new MCP tool (MCP tools for screening and deduplication are spec non-goals).
- **Extraction impact (`docs/reference/extraction-hitl-architecture.md`).** This slice touches no `extraction_*` table, adds no foreign key into one, and changes no run or instance coordinate: a Run stays `(article x project_template x kind)`, so two reports of one study keep two independent runs, two sets of proposals, decisions and published values, exactly as before. The migration does not touch `extraction_*`, so that document's migration-head line is NOT edited. Export rows stay keyed by article; no export shape changes (Ruling 4).
- **Spelling.** A new prose word unknown to cspell goes into `.github/cspell-words.txt`.
- **Commits.** One conventional commit per task, never push. End each commit message with the `Co-Authored-By:` line the implementing session is told to use.

## Rulings

Format: `Ruling: what — why — cost if wrong`.

1. Ruling: **Study membership is an append-only history; a re-link inserts a new row.** — the spec says "history is the append-only rows" and "reversal keeps history"; the partial unique indexes allow one LIVE row per article and many reversed rows. This differs on purpose from `external` Ruling 1 (which reuses one row). — Cost if wrong: more rows per article; collapsing them later needs a data migration.
2. Ruling: **A report that is currently a removed duplicate is hidden from study reads, its rows stay in the table.** — it is not part of the live review (the included set already drops it), and a revived duplicate (cleared verdict) finds its link intact. Writes do not special-case it. — Cost if wrong: a manager cannot see or reverse a link of a removed duplicate until it is revived.
3. Ruling: **`studies_included` and `studies_reconciled_at` live on `PrismaCountsRead`, owned by this slice** (as `external` owns `externally_selected`); `outputs` only renders them and adds `screened_decided`. Spec §5.10 lists `studies_included` among the fields `outputs` adds: the `outputs` plan must NOT add it again. — the §5.8 acceptance ("null before reconciliation, a number after") must be provable in this slice. — Cost if wrong: a duplicate field definition at the `outputs` merge.
4. Ruling: **Extraction, Quality and export are NOT changed.** Reports of one study are extracted and exported one row set each; no study column, no consolidation, no change to scope. `analysis` reads `study_service` later (flags rows that share a study or an open overlap flag). — the spec's §5.8 contract has no export or extraction effect, and `analysis` owns "rows sharing a study". — Cost if wrong: a reviewer extracts the same trial twice until `analysis` flags it.
5. Ruling: **`studies_included` counts the INCLUDED set only** (`included_article_ids`: full-text include with full text on, else title/abstract include); externally selected reports have their own PRISMA line and are not counted. A project whose screening is unconfigured and which is reconciled reports `0`. — spec: "distinct studies among included reports". — Cost if wrong: a review that works from an external selection sees `studies_included` ignore it; widening is one union in `studies_included`.
6. Ruling: **Reconciliation is manual and sticky.** `PUT /reporting/reconciliation {reconciled: true}` stamps `settings.reporting.studies_reconciled_at` (UTC ISO); `false` removes only that key (sibling keys of `settings.reporting` survive). Later link changes do NOT clear it; the Reporting panel shows the date it was verified. — the manager owns the claim "every report that belongs to a study is linked"; auto-clearing would silently turn a number back into "not verified". — Cost if wrong: a stale number after late links; mitigation is the visible date.
7. Ruling: **A study is created WITH its first reports** (`POST /studies` takes 1 to 50 reports) and `POST /studies/{id}/reports` adds one. — one atomic write for the common "abstract + paper" case (all-or-none) and no empty study from a half-finished UI flow. A study whose links were all reversed stays as a row with history and is listed with no live report. — Cost if wrong: none.
8. Ruling: **Database invariants: one live link per article, at most one live primary per study, `(study_id, project_id)` composite FK.** A second primary is a 409 `STUDY_PRIMARY_EXISTS`; swapping the primary means reversing it, then linking the other. — "a second live membership for one article is refused by a constraint" is a spec acceptance item; the single primary keeps `analysis` and the Reporting panel unambiguous. — Cost if wrong: an extra click to swap, or drop `uq_study_reports_live_primary` in a follow-up migration.
9. Ruling: **Guards and roles follow `endpoints/duplicates.py` and `endpoints/prisma.py`** (`require_project_scope` read, `require_project_manager` writes), not `external_selection`'s local `_member`/`_manager` split: a non-member and a reviewer both get 403 on a write. A third guard `owned_report` is added to the spec's two. — no second copy of the 404/403 dependency; the existence signal is the same as every duplicates call. — Cost if wrong: an outsider learns 403 instead of 404 for an existing project id (the same signal `GET /duplicates` gives today).
10. Ruling: **The entry is a third view `related` of the Articles side panel (`?articleView=related`), not `ArticleForm`, not `ArticlesSelectionBar`, not the full-text record view.** — the spec puts it in "Article detail"; `ArticleForm` (815 of 1213) and `ArticlesList` (1303 of 1303) are baselined and must not grow; a bulk "group these" action would need a role and a justification per report, which the single-link flow collects. — Cost if wrong: reviewers reading a full-text record do not see the link; a read-only chip there is a later, additive change.
11. Ruling: **Candidate search is client-side over `useLibraryArticlesQuery`** (title, authors, DOI, PMID, case-insensitive substring; at most 50 rows shown) and the side-by-side compare uses the same rows. — the spec lists no search endpoint; the library list already holds every identifier; no new request. — Cost if wrong: a project with tens of thousands of articles filters slowly in the browser; a server search is additive.
12. Ruling: **Overlap flags are one row per unordered pair, statuses move freely (`open`, `dismissed`, `confirmed`, including back to `open`), and they ride `GET /studies`** (no separate read route). `created_by/created_at` and `decided_by/decided_at` columns are added to the spec's list for audit. A flag never creates, merges or counts anything (tested). — the spec fixes only the columns it names; every sibling table carries actor and time. — Cost if wrong: a flag cannot be re-opened with its history; add rows instead of updating.
13. Ruling: **Deleting an article cascades its links and flags** (`ON DELETE CASCADE`, as `external_selections` and verdicts). The history of that report's links is lost with it. — an article delete is already destructive and guarded; a RESTRICT would block it. — Cost if wrong: an audit gap after an intentional delete.
14. Ruling: **Created and reversed links record who and when but a reversal takes no reason** (`DELETE` has no body); the original justification stays on the row. — the spec fixes `DELETE /studies/{study_id}/reports/{article_id}`. — Cost if wrong: add an optional reason column later.

## Task map

| # | Task | Seat | Depends on |
|---|---|---|---|
| 1 | Models, migration `0100_related_publications`, RLS and roundtrip tests | backend | none |
| 2 | Study schemas, `GET /studies`, `POST /studies`, conflict error, API types | backend | 1 |
| 3 | Link and reverse a report: `owned_study`, `owned_report`, two endpoints, guard registration | backend | 2 |
| 4 | Overlap flags: `owned_overlap_flag`, `POST`/`PATCH`, flags on the studies read | backend | 3 |
| 5 | Reconciliation, `studies_included`, PRISMA fields, blind and MCP proofs | backend | 4 |
| 6 | Related view: service, key, `useStudies`, `RelatedPublicationsPanel`, third panel view | frontend | 5 |
| 7 | Link a related report: `ReportSearch`, compare, role, justification, write | frontend | 6 |
| 8 | Reverse a link, overlap flags section | frontend | 7 |
| 9 | Reporting: `StudiesReconciliation` in the PRISMA panel | frontend | 8 |
| 10 | E2E block, docs and final gates | frontend | 9 |

**Order and overlaps (run strictly in order):** Tasks 1 to 5 are serial: each applies the migration locally, runs its tests and downgrades before it ends (Global Constraints); Tasks 2 to 5 each end by regenerating `frontend/types/api/*` (the later regenerates over the earlier). Tasks 2 to 4 all edit `backend/app/services/study_service.py`, `backend/app/schemas/study.py`, `backend/app/api/v1/endpoints/studies.py` and `backend/tests/integration/test_study_endpoints.py`; Task 5 edits `prisma_service.py` and `schemas/prisma.py`. Frontend Tasks 6 to 9 are serial: they share `lib/copy/studies.ts`, `services/studiesService.ts`, `hooks/screening/useStudies.ts`, `lib/studies.ts`, `lib/query-keys/screening.ts` and `RelatedPublicationsPanel.tsx`. Task 6 may start once Task 3's types are committed only if the working branch is the same; because every task commits to one branch, run them in order. Task 10 last.

---

### Task 1: Models, migration `0100_related_publications`, RLS and roundtrip tests

seat: backend. Depends on: none. Overlaps: none.

**Files:**
- Create: `backend/app/models/study.py`; modify `backend/app/models/__init__.py` (import and `__all__`: `Study`, `StudyReport`, `StudyOverlapFlag`)
- Create: `backend/alembic/versions/0100_related_publications.py`
- Create: `backend/tests/integration/helpers/study_fixtures.py` (direct-insert helpers used by every later backend test)
- Create: `backend/tests/integration/test_study_schema.py`
- Modify: `backend/tests/integration/test_migration_roundtrip.py` (head pin at `expected_head = "0099_screening_ai"` becomes `"0100_related_publications"`; one roundtrip test appended)

- [ ] **Step 1: Write the failing tests**

`backend/tests/integration/helpers/study_fixtures.py`:

```python
"""Direct inserts for the related-publication tables (tests only; flush, never commit)."""

from __future__ import annotations

from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.models.study import Study, StudyOverlapFlag, StudyReport
from tests.integration.conftest import SEED

MANAGER = SEED.primary_profile


async def add_study(
    db: AsyncSession, project_id: UUID, label: str = "ACME trial", *, by: UUID = MANAGER
) -> UUID:
    study = Study(project_id=project_id, label=label, created_by=by)
    db.add(study)
    await db.flush()
    return study.id


async def add_report(
    db: AsyncSession,
    project_id: UUID,
    study_id: UUID,
    article_id: UUID,
    *,
    role: str = "secondary",
    justification: str = "Same trial",
    by: UUID = MANAGER,
    removed: bool = False,
) -> UUID:
    row = StudyReport(
        project_id=project_id,
        study_id=study_id,
        article_id=article_id,
        role=role,
        justification=justification,
        created_by=by,
    )
    if removed:
        row.removed_at = datetime.now(UTC)
        row.removed_by = by
    db.add(row)
    await db.flush()
    return row.id


async def add_flag(
    db: AsyncSession,
    project_id: UUID,
    article_x: UUID,
    article_y: UUID,
    *,
    reason: str = "Shared cohort",
    status: str = "open",
    by: UUID = MANAGER,
) -> UUID:
    """A flag between two articles; the pair is stored ordered (``article_a < article_b``)."""
    article_a, article_b = sorted((article_x, article_y))
    row = StudyOverlapFlag(
        project_id=project_id,
        article_a=article_a,
        article_b=article_b,
        reason=reason,
        status=status,
        created_by=by,
    )
    if status != "open":
        row.decided_by = by
        row.decided_at = datetime.now(UTC)
    db.add(row)
    await db.flush()
    return row.id
```

`backend/tests/integration/test_study_schema.py` (runs only while `0100` is applied):

```python
"""Related-publication tables (migration 0100): constraints, cascades, RLS and privilege probes."""

from __future__ import annotations

import json
from datetime import UTC, datetime
from typing import Any, NamedTuple
from uuid import UUID

import pytest
from sqlalchemy import delete, func, select, text
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.article import Article
from app.models.study import Study, StudyOverlapFlag, StudyReport
from tests.integration.conftest import SEED
from tests.integration.helpers.screening_fixtures import make_screening_article
from tests.integration.helpers.shared_fixtures import make_project
from tests.integration.helpers.study_fixtures import add_flag, add_report, add_study

pytestmark = [pytest.mark.asyncio, pytest.mark.integration]

MANAGER = SEED.primary_profile
TABLES = ("studies", "study_reports", "study_overlap_flags")


async def _seeded(db: AsyncSession) -> tuple[UUID, UUID, UUID]:
    """A fresh project with two reports (an abstract and its paper)."""
    project_id = await make_project(db)
    abstract = await make_screening_article(db, project_id, title="ACME abstract")
    paper = await make_screening_article(db, project_id, title="ACME paper")
    return project_id, abstract, paper


async def _count(db: AsyncSession, model: type[Any], project_id: UUID) -> int:
    stmt = select(func.count()).select_from(model).where(model.project_id == project_id)
    return int((await db.execute(stmt)).scalar_one())


# ----------------------------- study_reports constraints -----------------------------


async def test_one_live_link_per_article(db_session: AsyncSession) -> None:
    project_id, abstract, _ = await _seeded(db_session)
    first = await add_study(db_session, project_id, "First")
    second = await add_study(db_session, project_id, "Second")
    await add_report(db_session, project_id, first, abstract)
    with pytest.raises(IntegrityError, match="uq_study_reports_live_article"):
        async with db_session.begin_nested():
            await add_report(db_session, project_id, second, abstract)


async def test_a_reversed_link_can_be_made_again_and_both_rows_stay(
    db_session: AsyncSession,
) -> None:
    project_id, abstract, _ = await _seeded(db_session)
    study = await add_study(db_session, project_id)
    await add_report(db_session, project_id, study, abstract, removed=True)
    await add_report(db_session, project_id, study, abstract)
    assert await _count(db_session, StudyReport, project_id) == 2


async def test_one_live_primary_per_study(db_session: AsyncSession) -> None:
    project_id, abstract, paper = await _seeded(db_session)
    study = await add_study(db_session, project_id)
    await add_report(db_session, project_id, study, abstract, role="primary")
    with pytest.raises(IntegrityError, match="uq_study_reports_live_primary"):
        async with db_session.begin_nested():
            await add_report(db_session, project_id, study, paper, role="primary")


async def test_a_reversed_primary_frees_the_primary_slot(db_session: AsyncSession) -> None:
    project_id, abstract, paper = await _seeded(db_session)
    study = await add_study(db_session, project_id)
    await add_report(db_session, project_id, study, abstract, role="primary", removed=True)
    await add_report(db_session, project_id, study, paper, role="primary")
    assert await _count(db_session, StudyReport, project_id) == 2


async def test_role_must_be_primary_or_secondary(db_session: AsyncSession) -> None:
    project_id, abstract, _ = await _seeded(db_session)
    study = await add_study(db_session, project_id)
    with pytest.raises(IntegrityError, match="ck_study_reports_role"):
        async with db_session.begin_nested():
            await add_report(db_session, project_id, study, abstract, role="owner")


@pytest.mark.parametrize("justification", ["", "   ", "x" * 2001])
async def test_justification_must_be_one_to_two_thousand_characters(
    db_session: AsyncSession, justification: str
) -> None:
    project_id, abstract, _ = await _seeded(db_session)
    study = await add_study(db_session, project_id)
    with pytest.raises(IntegrityError, match="ck_study_reports_justification_len"):
        async with db_session.begin_nested():
            await add_report(
                db_session, project_id, study, abstract, justification=justification
            )


@pytest.mark.parametrize("half", ["removed_at", "removed_by"])
async def test_the_removal_columns_travel_together(db_session: AsyncSession, half: str) -> None:
    project_id, abstract, _ = await _seeded(db_session)
    study = await add_study(db_session, project_id)
    fields = {"removed_at": datetime.now(UTC)} if half == "removed_at" else {"removed_by": MANAGER}
    with pytest.raises(IntegrityError, match="ck_study_reports_removed_pair"):
        async with db_session.begin_nested():
            db_session.add(
                StudyReport(
                    project_id=project_id,
                    study_id=study,
                    article_id=abstract,
                    role="secondary",
                    justification="Same trial",
                    created_by=MANAGER,
                    **fields,
                )
            )
            await db_session.flush()


async def test_a_report_cannot_point_at_another_projects_study(
    db_session: AsyncSession,
) -> None:
    project_id, abstract, _ = await _seeded(db_session)
    study = await add_study(db_session, project_id)
    other_project = await make_project(db_session)
    with pytest.raises(IntegrityError, match="study_reports_study_id_fkey"):
        async with db_session.begin_nested():
            await add_report(db_session, other_project, study, abstract)


async def test_deleting_the_article_deletes_its_links_and_flags(
    db_session: AsyncSession,
) -> None:
    project_id, abstract, paper = await _seeded(db_session)
    study = await add_study(db_session, project_id)
    await add_report(db_session, project_id, study, abstract, role="primary")
    await add_report(db_session, project_id, study, paper)
    await add_flag(db_session, project_id, abstract, paper)
    await db_session.execute(delete(Article).where(Article.id == abstract))
    assert await _count(db_session, StudyReport, project_id) == 1
    assert await _count(db_session, StudyOverlapFlag, project_id) == 0
    assert await _count(db_session, Study, project_id) == 1  # the study row is the project's


# ----------------------------- studies and flags constraints -----------------------------


@pytest.mark.parametrize("label", ["", "   ", "x" * 201])
async def test_a_study_label_is_one_to_two_hundred_characters(
    db_session: AsyncSession, label: str
) -> None:
    project_id, _, _ = await _seeded(db_session)
    with pytest.raises(IntegrityError, match="ck_studies_label_len"):
        async with db_session.begin_nested():
            await add_study(db_session, project_id, label)


async def test_a_flag_pair_is_stored_ordered(db_session: AsyncSession) -> None:
    project_id, abstract, paper = await _seeded(db_session)
    low, high = sorted((abstract, paper))
    with pytest.raises(IntegrityError, match="ck_study_overlap_flags_pair_order"):
        async with db_session.begin_nested():
            db_session.add(
                StudyOverlapFlag(
                    project_id=project_id,
                    article_a=high,
                    article_b=low,
                    reason="Shared cohort",
                    status="open",
                    created_by=MANAGER,
                )
            )
            await db_session.flush()


async def test_a_flag_cannot_name_one_article_twice(db_session: AsyncSession) -> None:
    project_id, abstract, _ = await _seeded(db_session)
    with pytest.raises(IntegrityError, match="ck_study_overlap_flags_pair_order"):
        async with db_session.begin_nested():
            await add_flag(db_session, project_id, abstract, abstract)


async def test_one_flag_per_pair(db_session: AsyncSession) -> None:
    project_id, abstract, paper = await _seeded(db_session)
    await add_flag(db_session, project_id, abstract, paper)
    with pytest.raises(IntegrityError, match="uq_study_overlap_flags_pair"):
        async with db_session.begin_nested():
            await add_flag(db_session, project_id, paper, abstract)


@pytest.mark.parametrize("reason", ["", "   ", "x" * 1001])
async def test_a_flag_reason_is_one_to_one_thousand_characters(
    db_session: AsyncSession, reason: str
) -> None:
    project_id, abstract, paper = await _seeded(db_session)
    with pytest.raises(IntegrityError, match="ck_study_overlap_flags_reason_len"):
        async with db_session.begin_nested():
            await add_flag(db_session, project_id, abstract, paper, reason=reason)


async def test_a_flag_status_is_one_of_three(db_session: AsyncSession) -> None:
    project_id, abstract, paper = await _seeded(db_session)
    with pytest.raises(IntegrityError, match="ck_study_overlap_flags_status"):
        async with db_session.begin_nested():
            await add_flag(db_session, project_id, abstract, paper, status="merged")


async def test_the_decider_is_set_exactly_when_the_flag_is_decided(
    db_session: AsyncSession,
) -> None:
    project_id, abstract, paper = await _seeded(db_session)
    low, high = sorted((abstract, paper))
    with pytest.raises(IntegrityError, match="ck_study_overlap_flags_decided_matches_status"):
        async with db_session.begin_nested():
            db_session.add(
                StudyOverlapFlag(
                    project_id=project_id,
                    article_a=low,
                    article_b=high,
                    reason="Shared cohort",
                    status="open",
                    created_by=MANAGER,
                    decided_by=MANAGER,
                    decided_at=datetime.now(UTC),
                )
            )
            await db_session.flush()
    for status in ("dismissed", "confirmed"):
        await add_flag(db_session, project_id, abstract, paper, status=status)
        await db_session.execute(
            delete(StudyOverlapFlag).where(StudyOverlapFlag.project_id == project_id)
        )


# ----------------------------- RLS and privileges -----------------------------


class Outcome(NamedTuple):
    rows: int
    error: str | None


async def _attempt(
    db: AsyncSession,
    *,
    user_id: UUID,
    sql: str,
    params: dict[str, Any] | None = None,
    role: str = "authenticated",
    regrant: tuple[str, str] | None = None,
) -> Outcome:
    """Run one statement as ``user_id`` under ``role``, then roll back.

    ``regrant=(table, privilege)`` restores one privilege inside the rolled-back
    transaction so the statement reaches the POLICY floor instead of the missing grant.
    """
    await db.commit()
    try:
        if regrant is not None:
            table, privilege = regrant
            await db.execute(text(f"GRANT {privilege} ON public.{table} TO {role}"))
        await db.execute(
            text("SELECT set_config('request.jwt.claims', :claims, true)"),
            {"claims": json.dumps({"sub": str(user_id), "role": role})},
        )
        await db.execute(text(f"SET LOCAL ROLE {role}"))
        result = await db.execute(text(sql), params or {})
        rows = result.scalar_one() if result.returns_rows else result.rowcount
        return Outcome(rows=int(rows), error=None)
    except DBAPIError as exc:
        return Outcome(rows=0, error=str(exc.orig))
    finally:
        await db.rollback()


async def _all_three(db: AsyncSession) -> tuple[UUID, UUID, UUID]:
    project_id, abstract, paper = await _seeded(db)
    study = await add_study(db, project_id)
    await add_report(db, project_id, study, abstract, role="primary")
    await add_flag(db, project_id, abstract, paper)
    return project_id, abstract, paper


@pytest.mark.parametrize("table", TABLES)
async def test_a_member_reads_and_an_outsider_reads_nothing(
    db_session: AsyncSession, table: str
) -> None:
    project_id, _, _ = await _all_three(db_session)
    sql = f"SELECT count(*) FROM public.{table} WHERE project_id = :p"
    params = {"p": str(project_id)}
    member = await _attempt(db_session, user_id=MANAGER, sql=sql, params=params)
    outsider = await _attempt(
        db_session, user_id=SEED.outsider_profile, sql=sql, params=params
    )
    assert member == Outcome(rows=1, error=None)
    assert outsider == Outcome(rows=0, error=None)


@pytest.mark.parametrize("table", TABLES)
@pytest.mark.parametrize("verb", ["UPDATE", "DELETE"])
async def test_client_updates_and_deletes_are_denied_by_the_missing_grant(
    db_session: AsyncSession, table: str, verb: str
) -> None:
    await _all_three(db_session)
    sql = (
        f"UPDATE public.{table} SET project_id = project_id"
        if verb == "UPDATE"
        else f"DELETE FROM public.{table}"
    )
    outcome = await _attempt(db_session, user_id=MANAGER, sql=sql)
    assert outcome.error is not None and "permission denied" in outcome.error, outcome


@pytest.mark.parametrize(
    ("table", "columns", "values"),
    [
        ("studies", "(project_id, label, created_by)", "(:p, 'forged', :u)"),
        (
            "study_reports",
            "(project_id, study_id, article_id, role, justification, created_by)",
            "(:p, :s, :a, 'primary', 'forged', :u)",
        ),
        (
            "study_overlap_flags",
            "(project_id, article_a, article_b, reason, status, created_by)",
            "(:p, :a, :b, 'forged', 'open', :u)",
        ),
    ],
)
async def test_client_inserts_are_denied_by_grant_and_by_the_policy_floor(
    db_session: AsyncSession, table: str, columns: str, values: str
) -> None:
    project_id, abstract, paper = await _seeded(db_session)
    study = await add_study(db_session, project_id)
    low, high = sorted((abstract, paper))
    sql = f"INSERT INTO public.{table} {columns} VALUES {values}"
    params = {
        "p": str(project_id),
        "s": str(study),
        "a": str(low if table == "study_overlap_flags" else abstract),
        "b": str(high),
        "u": str(MANAGER),
    }
    no_grant = await _attempt(db_session, user_id=MANAGER, sql=sql, params=params)
    assert no_grant.error is not None and "permission denied" in no_grant.error, no_grant
    floor = await _attempt(
        db_session,
        user_id=MANAGER,
        sql=sql,
        params=params,
        regrant=(table, "INSERT"),
    )
    assert floor.error is not None and "row-level security" in floor.error, floor


@pytest.mark.parametrize("table", TABLES)
async def test_anon_holds_no_privilege(db_session: AsyncSession, table: str) -> None:
    for privilege in ("SELECT", "INSERT", "UPDATE", "DELETE"):
        granted = (
            await db_session.execute(
                text("SELECT has_table_privilege('anon', :t, :p)"),
                {"t": f"public.{table}", "p": privilege},
            )
        ).scalar_one()
        assert granted is False, f"anon holds {privilege} on {table}"
    outcome = await _attempt(
        db_session, user_id=MANAGER, sql=f"SELECT count(*) FROM public.{table}", role="anon"
    )
    assert outcome.error is not None and "permission denied" in outcome.error, outcome
```

Append to `backend/tests/integration/test_migration_roundtrip.py`, and change `expected_head = "0099_screening_ai"` to `expected_head = "0100_related_publications"` in `test_alembic_head_is_expected_revision`:

```python
# --- 0100: related publications -------------------------------------------------
_STUDIES_POSTURE = text(
    "SELECT t.name, to_regclass('public.' || t.name) IS NOT NULL, "
    "COALESCE((SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.' || t.name)), "
    "false), "
    "COALESCE((SELECT array_agg(policyname::text ORDER BY policyname) FROM pg_policies "
    "WHERE schemaname = 'public' AND tablename = t.name), ARRAY[]::text[]), "
    "CASE WHEN to_regclass('public.' || t.name) IS NOT NULL "
    "THEN has_table_privilege('authenticated', 'public.' || t.name, 'INSERT') END "
    "FROM unnest(ARRAY['studies', 'study_reports', 'study_overlap_flags']) AS t(name) "
    "ORDER BY t.name"
)


@pytest.mark.asyncio
async def test_0100_related_publications_roundtrip(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    """At head the three tables exist with RLS on, ONE member-read policy each and no client
    INSERT; the downgrade to 0099 drops them (rows included); the re-upgrade restores it."""
    session = migration_session
    expected = [
        ("studies", True, True, ["studies_select"], False),
        ("study_overlap_flags", True, True, ["study_overlap_flags_select"], False),
        ("study_reports", True, True, ["study_reports_select"], False),
    ]

    async def posture() -> list[tuple[object, ...]]:
        rows = [tuple(row) for row in (await session.execute(_STUDIES_POSTURE)).all()]
        await session.rollback()
        return rows

    assert await posture() == expected
    try:
        _run_alembic("downgrade", "0099_screening_ai", database_url=migration_db_url)
        assert [row[1] for row in await posture()] == [False, False, False]
    finally:
        _run_alembic("upgrade", "head", database_url=migration_db_url)
    assert await posture() == expected
```

Note on `_attempt` (RLS probe): it is modelled on the probe in `backend/tests/integration/test_external_selection_schema.py`; before running, diff its transaction handling (commit/rollback around `SET LOCAL ROLE`) against that file and copy the sibling's version verbatim if they differ. The assertions (member 1 row, outsider 0, `permission denied` without grant, `row-level security` at the policy floor, anon denied) stay as written.

- [ ] **Step 2: Run them and watch them fail**

```bash
cd "$WT/backend" && uv run pytest tests/integration/test_study_schema.py -q -p no:randomly
```
Expected: collection error `ModuleNotFoundError: No module named 'app.models.study'`.

- [ ] **Step 3: Implement**

`backend/app/models/study.py`:

```python
"""Related publications (spec 5.8): studies, their reports and suspected overlaps.

Backend-written (RLS: member read, no client write). ``study_reports`` is the
membership history: a reversal stamps ``removed_at``/``removed_by`` on the row and a
re-link inserts a NEW row (the partial unique indexes allow one LIVE row per article
and one LIVE primary per study), so a row is never deleted or rewritten otherwise.
``study_overlap_flags`` never feeds a count. A related publication is NOT a duplicate:
nothing here reads ``article_duplicate_verdicts``.
"""

from __future__ import annotations

from datetime import datetime
from uuid import UUID

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Text,
    UniqueConstraint,
    func,
)
from sqlalchemy import text as sql_text
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, UUIDMixin


def _project() -> Mapped[UUID]:
    return mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("public.projects.id", ondelete="CASCADE"), nullable=False
    )


def _profile(*, nullable: bool = False) -> Mapped[UUID]:
    return mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("public.profiles.id", ondelete="RESTRICT"),
        nullable=nullable,
    )


def _article() -> Mapped[UUID]:
    return mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("public.articles.id", ondelete="CASCADE"), nullable=False
    )


class Study(Base, UUIDMixin):
    """One study of the project; its reports are the rows of ``study_reports``."""

    __tablename__ = "studies"

    project_id: Mapped[UUID] = _project()
    label: Mapped[str] = mapped_column(Text, nullable=False)
    created_by: Mapped[UUID] = _profile()
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.clock_timestamp()
    )

    # SHORT CHECK names: the "ck" convention expands them to ck_<table>_<name>.
    __table_args__ = (
        CheckConstraint("char_length(btrim(label)) BETWEEN 1 AND 200", name="label_len"),
        UniqueConstraint("id", "project_id", name="uq_studies_id_project"),
        Index("ix_studies_project_id", "project_id"),
        Index("ix_studies_created_by", "created_by"),
        {"schema": "public"},
    )


class StudyReport(Base, UUIDMixin):
    """One report's membership of a study, with the justification given when it was linked."""

    __tablename__ = "study_reports"

    project_id: Mapped[UUID] = _project()
    study_id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), nullable=False)
    article_id: Mapped[UUID] = _article()
    role: Mapped[str] = mapped_column(Text, nullable=False)
    justification: Mapped[str] = mapped_column(Text, nullable=False)
    created_by: Mapped[UUID] = _profile()
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.clock_timestamp()
    )
    removed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    removed_by: Mapped[UUID | None] = _profile(nullable=True)

    __table_args__ = (
        ForeignKeyConstraint(
            ["study_id", "project_id"],
            ["public.studies.id", "public.studies.project_id"],
            ondelete="CASCADE",
            name="study_reports_study_id_fkey",
        ),
        CheckConstraint("role IN ('primary', 'secondary')", name="role"),
        CheckConstraint(
            "char_length(btrim(justification)) BETWEEN 1 AND 2000", name="justification_len"
        ),
        CheckConstraint("(removed_at IS NULL) = (removed_by IS NULL)", name="removed_pair"),
        Index(
            "uq_study_reports_live_article",
            "project_id",
            "article_id",
            unique=True,
            postgresql_where=sql_text("removed_at IS NULL"),
        ),
        Index(
            "uq_study_reports_live_primary",
            "study_id",
            unique=True,
            postgresql_where=sql_text("role = 'primary' AND removed_at IS NULL"),
        ),
        Index("ix_study_reports_project_id", "project_id"),
        Index("ix_study_reports_study_id", "study_id"),
        Index("ix_study_reports_article_id", "article_id"),
        Index("ix_study_reports_created_by", "created_by"),
        Index(
            "ix_study_reports_removed_by",
            "removed_by",
            postgresql_where=sql_text("removed_by IS NOT NULL"),
        ),
        {"schema": "public"},
    )


class StudyOverlapFlag(Base, UUIDMixin):
    """A suspected shared dataset between two reports; it never merges or counts anything."""

    __tablename__ = "study_overlap_flags"

    project_id: Mapped[UUID] = _project()
    article_a: Mapped[UUID] = _article()
    article_b: Mapped[UUID] = _article()
    reason: Mapped[str] = mapped_column(Text, nullable=False)
    status: Mapped[str] = mapped_column(Text, nullable=False, server_default="open")
    created_by: Mapped[UUID] = _profile()
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.clock_timestamp()
    )
    decided_by: Mapped[UUID | None] = _profile(nullable=True)
    decided_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    __table_args__ = (
        CheckConstraint("article_a < article_b", name="pair_order"),
        CheckConstraint("char_length(btrim(reason)) BETWEEN 1 AND 1000", name="reason_len"),
        CheckConstraint("status IN ('open', 'dismissed', 'confirmed')", name="status"),
        CheckConstraint("(decided_at IS NULL) = (decided_by IS NULL)", name="decided_pair"),
        CheckConstraint("(status = 'open') = (decided_by IS NULL)", name="decided_matches_status"),
        UniqueConstraint("project_id", "article_a", "article_b", name="uq_study_overlap_flags_pair"),
        Index("ix_study_overlap_flags_article_a", "article_a"),
        Index("ix_study_overlap_flags_article_b", "article_b"),
        Index("ix_study_overlap_flags_created_by", "created_by"),
        Index(
            "ix_study_overlap_flags_decided_by",
            "decided_by",
            postgresql_where=sql_text("decided_by IS NOT NULL"),
        ),
        {"schema": "public"},
    )
```

If `mapped_column` helpers returning shared `Mapped[UUID]` factories trip mypy/SQLAlchemy declarative scanning (a `mapped_column` returned from a function is valid, one call per attribute), inline the three helpers per column as `external_selection.py` does; behaviour is identical.

`backend/app/models/__init__.py`: add `from app.models.study import Study, StudyOverlapFlag, StudyReport` beside the `ExternalSelection` import and the three names in `__all__`.

`backend/alembic/versions/0100_related_publications.py`:

```python
"""Create ``studies``, ``study_reports`` and ``study_overlap_flags``: related publications.

A manager groups several reports of one study (an abstract and its paper, a protocol and
its results). The tables hold only what the manager decided; whether a report is
included, and how many studies the included reports make, is derived on read.

``study_reports`` is the append-only membership history: a reversal stamps
``removed_at``/``removed_by`` (CHECK: both or neither) and a re-link inserts a new row.
Two partial unique indexes make the database refuse a second LIVE link for one article
and a second LIVE primary report in one study; the composite FK ``(study_id, project_id)``
keeps a link in the study's own project. ``study_overlap_flags`` stores one row per
unordered pair (``article_a < article_b``) and never feeds a count.

RLS enabled in this migration: ONE member ``SELECT`` policy per table over
``public.is_project_member`` (links and flags are not blind: every member reads them), no
INSERT/UPDATE/DELETE policy, and every client write privilege revoked (``anon`` loses
everything), so writes go through the API only. ``created_by``/``removed_by``/``decided_by``
are ``RESTRICT`` as ``article_duplicate_verdicts.decided_by``; ``project_id``, ``study_id``
and ``article_*`` cascade.

Additive; writes no rows. Downgrade drops the three tables: links and flags recorded under
this revision are lost.

Revision ID: 0100_related_publications
Revises: 0099_screening_ai
"""

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import UUID as PG_UUID

from alembic import op

revision = "0100_related_publications"
down_revision = "0099_screening_ai"
branch_labels = None
depends_on = None

_TABLES = ("studies", "study_reports", "study_overlap_flags")


def _link(
    table: str, column: str, target: str, ondelete: str, *, nullable: bool = False
) -> sa.Column:
    return sa.Column(
        column,
        PG_UUID(as_uuid=True),
        sa.ForeignKey(f"public.{target}.id", ondelete=ondelete, name=f"{table}_{column}_fkey"),
        nullable=nullable,
    )


def _id() -> sa.Column:
    return sa.Column(
        "id", PG_UUID(as_uuid=True), primary_key=True, server_default=sa.text("gen_random_uuid()")
    )


def _created_at() -> sa.Column:
    return sa.Column(
        "created_at",
        sa.DateTime(timezone=True),
        server_default=sa.text("clock_timestamp()"),
        nullable=False,
    )


def upgrade() -> None:
    op.create_table(
        "studies",
        _id(),
        _link("studies", "project_id", "projects", "CASCADE"),
        sa.Column("label", sa.Text(), nullable=False),
        _link("studies", "created_by", "profiles", "RESTRICT"),
        _created_at(),
        # SHORT names: the "ck" convention expands them to ck_<table>_<name>.
        sa.CheckConstraint("char_length(btrim(label)) BETWEEN 1 AND 200", name="label_len"),
        sa.UniqueConstraint("id", "project_id", name="uq_studies_id_project"),
        schema="public",
    )
    op.create_index("ix_studies_project_id", "studies", ["project_id"], schema="public")
    op.create_index("ix_studies_created_by", "studies", ["created_by"], schema="public")

    op.create_table(
        "study_reports",
        _id(),
        _link("study_reports", "project_id", "projects", "CASCADE"),
        sa.Column("study_id", PG_UUID(as_uuid=True), nullable=False),
        _link("study_reports", "article_id", "articles", "CASCADE"),
        sa.Column("role", sa.Text(), nullable=False),
        sa.Column("justification", sa.Text(), nullable=False),
        _link("study_reports", "created_by", "profiles", "RESTRICT"),
        _created_at(),
        sa.Column("removed_at", sa.DateTime(timezone=True), nullable=True),
        _link("study_reports", "removed_by", "profiles", "RESTRICT", nullable=True),
        sa.ForeignKeyConstraint(
            ["study_id", "project_id"],
            ["public.studies.id", "public.studies.project_id"],
            ondelete="CASCADE",
            name="study_reports_study_id_fkey",
        ),
        sa.CheckConstraint("role IN ('primary', 'secondary')", name="role"),
        sa.CheckConstraint(
            "char_length(btrim(justification)) BETWEEN 1 AND 2000", name="justification_len"
        ),
        sa.CheckConstraint("(removed_at IS NULL) = (removed_by IS NULL)", name="removed_pair"),
        schema="public",
    )
    op.create_index(
        "uq_study_reports_live_article",
        "study_reports",
        ["project_id", "article_id"],
        unique=True,
        schema="public",
        postgresql_where=sa.text("removed_at IS NULL"),
    )
    op.create_index(
        "uq_study_reports_live_primary",
        "study_reports",
        ["study_id"],
        unique=True,
        schema="public",
        postgresql_where=sa.text("role = 'primary' AND removed_at IS NULL"),
    )
    for column in ("project_id", "study_id", "article_id", "created_by"):
        op.create_index(f"ix_study_reports_{column}", "study_reports", [column], schema="public")
    op.create_index(
        "ix_study_reports_removed_by",
        "study_reports",
        ["removed_by"],
        schema="public",
        postgresql_where=sa.text("removed_by IS NOT NULL"),
    )

    op.create_table(
        "study_overlap_flags",
        _id(),
        _link("study_overlap_flags", "project_id", "projects", "CASCADE"),
        _link("study_overlap_flags", "article_a", "articles", "CASCADE"),
        _link("study_overlap_flags", "article_b", "articles", "CASCADE"),
        sa.Column("reason", sa.Text(), nullable=False),
        sa.Column("status", sa.Text(), nullable=False, server_default="open"),
        _link("study_overlap_flags", "created_by", "profiles", "RESTRICT"),
        _created_at(),
        _link("study_overlap_flags", "decided_by", "profiles", "RESTRICT", nullable=True),
        sa.Column("decided_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint("article_a < article_b", name="pair_order"),
        sa.CheckConstraint("char_length(btrim(reason)) BETWEEN 1 AND 1000", name="reason_len"),
        sa.CheckConstraint("status IN ('open', 'dismissed', 'confirmed')", name="status"),
        sa.CheckConstraint("(decided_at IS NULL) = (decided_by IS NULL)", name="decided_pair"),
        sa.CheckConstraint(
            "(status = 'open') = (decided_by IS NULL)", name="decided_matches_status"
        ),
        sa.UniqueConstraint(
            "project_id", "article_a", "article_b", name="uq_study_overlap_flags_pair"
        ),
        schema="public",
    )
    for column in ("article_a", "article_b", "created_by"):
        op.create_index(
            f"ix_study_overlap_flags_{column}", "study_overlap_flags", [column], schema="public"
        )
    op.create_index(
        "ix_study_overlap_flags_decided_by",
        "study_overlap_flags",
        ["decided_by"],
        schema="public",
        postgresql_where=sa.text("decided_by IS NOT NULL"),
    )

    for table in _TABLES:
        op.execute(f'ALTER TABLE "public"."{table}" ENABLE ROW LEVEL SECURITY;')
        op.execute(
            f'CREATE POLICY "{table}_select" ON "public"."{table}" FOR SELECT '
            'USING ("public"."is_project_member"("project_id", (SELECT "auth"."uid"())));'
        )
        op.execute(f'REVOKE ALL ON "public"."{table}" FROM "anon";')
        op.execute(
            f'REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON "public"."{table}" '
            'FROM "authenticated";'
        )


def downgrade() -> None:
    op.drop_table("study_overlap_flags", schema="public")
    op.drop_table("study_reports", schema="public")
    op.drop_table("studies", schema="public")
```

- [ ] **Step 4: Apply, test, check, downgrade (one sitting; no other task applies meanwhile)**

```bash
cd "$WT/backend"
uv run alembic upgrade head
uv run alembic check                         # expected: "No new upgrade operations detected."
uv run alembic upgrade 0099_screening_ai:0100_related_publications --sql | grep -E "ck_|uq_|CREATE POLICY|CREATE TABLE"
# expected: ck_studies_label_len, ck_study_reports_role, ck_study_reports_justification_len,
# ck_study_reports_removed_pair, ck_study_overlap_flags_{pair_order,reason_len,status,decided_pair,
# decided_matches_status}, uq_study_overlap_flags_pair, three CREATE POLICY ..._select; no md5-looking names
uv run pytest tests/integration/test_study_schema.py tests/integration/test_migration_roundtrip.py -q -p no:randomly
# expected: all pass (roundtrip includes test_0100_related_publications_roundtrip and test_alembic_head_is_expected_revision)
uv run alembic downgrade 0099_screening_ai
uv run alembic current                       # expected: 0099_screening_ai (head)
uv run ruff check --fix . && uv run ruff format .
uv run python ../scripts/vulture_baseline.py --baseline .vulture_baseline --exec   # expected: no new finding
cd "$WT" && python3 scripts/fitness/check_scope_guards.py && python3 scripts/fitness/check_rls_coverage.py
```

- [ ] **Step 5: Commit**

```bash
git -C "$WT" add backend/app/models/study.py backend/app/models/__init__.py backend/alembic/versions/0100_related_publications.py backend/tests/integration/helpers/study_fixtures.py backend/tests/integration/test_study_schema.py backend/tests/integration/test_migration_roundtrip.py
git -C "$WT" commit -m "feat(studies): tables for related publications, RLS, roundtrip pin"
```

---

### Task 2: Study schemas, `GET /studies`, `POST /studies`, conflict error, API types

seat: backend. Depends on: Task 1. Overlaps: Tasks 3 to 5 extend every file named here.

Sibling followed: `endpoints/duplicates.py` (`require_project_manager` write) and `endpoints/prisma.py` (`require_project_scope` read).

**Files:**
- Create: `backend/app/schemas/study.py`, `backend/app/services/study_service.py`, `backend/app/api/v1/endpoints/studies.py`
- Modify: `backend/app/schemas/common.py` (two `ApiErrorCode` members: `STUDY_ARTICLE_ALREADY_LINKED`, `STUDY_PRIMARY_EXISTS`; Task 4 adds `STUDY_FLAG_EXISTS`), `backend/app/api/v1/router.py` (import + `include_router(studies.router, tags=["studies"])` after `external_selection`)
- Create: `backend/tests/integration/test_study_endpoints.py`
- Modify (generated): `frontend/types/api/openapi.json`, `frontend/types/api/schema.d.ts`

- [ ] **Step 1: Write the failing tests**

`backend/tests/integration/test_study_endpoints.py`:

```python
"""Related-publication endpoints: roles, 404-class foreign ids, conflicts, validation, reads."""

from __future__ import annotations

from typing import Any
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient, Response
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.study import Study, StudyReport
from tests.integration.conftest import SEED
from tests.integration.helpers.engine_setup import client_as
from tests.integration.helpers.screening_fixtures import (
    add_member,
    make_screening_article,
    remove_duplicate,
)
from tests.integration.helpers.shared_fixtures import make_project
from tests.integration.helpers.study_fixtures import add_report, add_study

pytestmark = [pytest.mark.asyncio, pytest.mark.integration]

MANAGER = SEED.primary_profile
OUTSIDER = SEED.outsider_profile


def _url(project_id: UUID, suffix: str = "") -> str:
    return f"/api/v1/projects/{project_id}/studies{suffix}"


def _report(article_id: UUID, **fields: object) -> dict[str, object]:
    return {"article_id": str(article_id), "justification": "Same trial", **fields}


def _create(label: str = "ACME trial", *reports: dict[str, object]) -> dict[str, object]:
    return {"label": label, "reports": list(reports)}


async def _post(client: AsyncClient, project_id: UUID, body: dict[str, object]) -> Response:
    return await client.post(_url(project_id), json=body)


async def _counts(db: AsyncSession, project_id: UUID) -> tuple[int, int]:
    studies = select(func.count()).select_from(Study).where(Study.project_id == project_id)
    reports = (
        select(func.count()).select_from(StudyReport).where(StudyReport.project_id == project_id)
    )
    return (
        int((await db.execute(studies)).scalar_one()),
        int((await db.execute(reports)).scalar_one()),
    )


async def _project_with_articles(db: AsyncSession, n: int = 3) -> tuple[UUID, list[UUID]]:
    project_id = await make_project(db)
    ids = [
        await make_screening_article(db, project_id, title=f"ACME report {i}") for i in range(n)
    ]
    return project_id, ids


# ----------------------------- create -----------------------------


async def test_a_manager_creates_a_study_with_its_first_reports(db_session: AsyncSession) -> None:
    project_id, (abstract, paper, _) = await _project_with_articles(db_session)
    async with client_as(str(MANAGER), db_session) as client:
        response = await _post(
            client,
            project_id,
            _create(
                "ACME trial",
                _report(paper, role="primary", justification="Full results"),
                _report(abstract, justification="Conference abstract of the same trial"),
            ),
        )
    assert response.status_code == 200, response.text
    study = response.json()["data"]
    assert study["label"] == "ACME trial"
    assert [(r["article_id"], r["role"]) for r in study["reports"]] == [
        (str(paper), "primary"),
        (str(abstract), "secondary"),
    ]
    assert study["reports"][0]["justification"] == "Full results"
    assert study["reports"][0]["title"] == "ACME report 1"
    assert study["reports"][0]["removed_at"] is None
    assert await _counts(db_session, project_id) == (1, 2)


async def test_role_defaults_to_secondary(db_session: AsyncSession) -> None:
    project_id, (abstract, *_) = await _project_with_articles(db_session)
    async with client_as(str(MANAGER), db_session) as client:
        response = await _post(client, project_id, _create("ACME", _report(abstract)))
    assert response.json()["data"]["reports"][0]["role"] == "secondary"


@pytest.mark.parametrize("role", ["reviewer", "viewer"])
async def test_a_non_manager_member_cannot_create(db_session: AsyncSession, role: str) -> None:
    project_id, (abstract, *_) = await _project_with_articles(db_session)
    member = await add_member(db_session, project_id, role)
    async with client_as(str(member), db_session) as client:
        response = await _post(client, project_id, _create("ACME", _report(abstract)))
    assert response.status_code == 403
    assert await _counts(db_session, project_id) == (0, 0)


async def test_an_outsider_cannot_create_or_read(db_session: AsyncSession) -> None:
    project_id, (abstract, *_) = await _project_with_articles(db_session)
    async with client_as(str(OUTSIDER), db_session) as client:
        created = await _post(client, project_id, _create("ACME", _report(abstract)))
        read = await client.get(_url(project_id))
    assert created.status_code == 403
    assert read.status_code == 403
    assert await _counts(db_session, project_id) == (0, 0)


async def test_a_foreign_or_missing_article_is_one_404_and_writes_nothing(
    db_session: AsyncSession,
) -> None:
    project_id, (abstract, *_) = await _project_with_articles(db_session)
    other_project = await make_project(db_session)
    foreign = await make_screening_article(db_session, other_project, title="Foreign")
    async with client_as(str(MANAGER), db_session) as client:
        foreign_response = await _post(
            client, project_id, _create("ACME", _report(abstract), _report(foreign))
        )
        missing_response = await _post(
            client, project_id, _create("ACME", _report(abstract), _report(uuid4()))
        )
    assert foreign_response.status_code == 404
    assert missing_response.status_code == 404
    # one answer for "foreign" and "missing": same status, same message shape
    assert (
        foreign_response.json()["error"]["message"].split()[0]
        == missing_response.json()["error"]["message"].split()[0]
    )
    assert await _counts(db_session, project_id) == (0, 0)


async def test_an_article_already_in_a_study_is_a_409_and_writes_nothing(
    db_session: AsyncSession,
) -> None:
    project_id, (abstract, paper, _) = await _project_with_articles(db_session)
    first = await add_study(db_session, project_id, "First")
    await add_report(db_session, project_id, first, abstract)
    async with client_as(str(MANAGER), db_session) as client:
        response = await _post(
            client, project_id, _create("Second", _report(paper), _report(abstract))
        )
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "STUDY_ARTICLE_ALREADY_LINKED"
    assert await _counts(db_session, project_id) == (1, 1)


async def test_a_reversed_link_does_not_block_a_new_study(db_session: AsyncSession) -> None:
    project_id, (abstract, *_) = await _project_with_articles(db_session)
    first = await add_study(db_session, project_id, "First")
    await add_report(db_session, project_id, first, abstract, removed=True)
    async with client_as(str(MANAGER), db_session) as client:
        response = await _post(client, project_id, _create("Second", _report(abstract)))
    assert response.status_code == 200, response.text


@pytest.mark.parametrize(
    "body",
    [
        {"label": "", "reports": [{"article_id": str(uuid4()), "justification": "x"}]},
        {"label": "ACME", "reports": []},
        {"label": "ACME", "reports": [{"article_id": str(uuid4()), "justification": "   "}]},
        {"label": "ACME", "reports": [{"article_id": str(uuid4()), "justification": "x" * 2001}]},
        {
            "label": "ACME",
            "reports": [{"article_id": str(uuid4()), "justification": "x", "role": "owner"}],
        },
    ],
)
async def test_invalid_bodies_are_422(db_session: AsyncSession, body: dict[str, Any]) -> None:
    project_id, _ = await _project_with_articles(db_session)
    async with client_as(str(MANAGER), db_session) as client:
        response = await _post(client, project_id, body)
    assert response.status_code == 422
    assert await _counts(db_session, project_id) == (0, 0)


async def test_the_same_article_twice_or_two_primaries_is_422(db_session: AsyncSession) -> None:
    project_id, (abstract, paper, _) = await _project_with_articles(db_session)
    async with client_as(str(MANAGER), db_session) as client:
        twice = await _post(client, project_id, _create("ACME", _report(abstract), _report(abstract)))
        two_primaries = await _post(
            client,
            project_id,
            _create("ACME", _report(abstract, role="primary"), _report(paper, role="primary")),
        )
    assert twice.status_code == 422
    assert two_primaries.status_code == 422
    assert await _counts(db_session, project_id) == (0, 0)


# ----------------------------- read -----------------------------


async def test_every_member_reads_the_studies_with_history(db_session: AsyncSession) -> None:
    project_id, (abstract, paper, _) = await _project_with_articles(db_session)
    study = await add_study(db_session, project_id, "ACME trial")
    await add_report(db_session, project_id, study, paper, role="primary")
    await add_report(db_session, project_id, study, abstract, removed=True)
    reviewer = await add_member(db_session, project_id, "reviewer")
    viewer = await add_member(db_session, project_id, "viewer")
    for user in (MANAGER, reviewer, viewer):
        async with client_as(str(user), db_session) as client:
            response = await client.get(_url(project_id))
        assert response.status_code == 200, response.text
        studies = response.json()["data"]["studies"]
        assert [s["label"] for s in studies] == ["ACME trial"]
        reports = studies[0]["reports"]
        assert {(r["article_id"], r["role"], r["removed_at"] is None) for r in reports} == {
            (str(paper), "primary", True),
            (str(abstract), "secondary", False),
        }
        assert reports[0]["created_by"] == str(MANAGER)


async def test_the_read_carries_no_screening_state(db_session: AsyncSession) -> None:
    """Blind review: a study read names reports and links, never a decision or a reviewer."""
    project_id, (abstract, *_) = await _project_with_articles(db_session)
    study = await add_study(db_session, project_id)
    await add_report(db_session, project_id, study, abstract)
    async with client_as(str(MANAGER), db_session) as client:
        report = (await client.get(_url(project_id))).json()["data"]["studies"][0]["reports"][0]
    assert set(report) == {
        "article_id",
        "title",
        "doi",
        "pmid",
        "publication_year",
        "journal_title",
        "role",
        "justification",
        "created_by",
        "created_by_name",
        "created_at",
        "removed_at",
        "removed_by",
        "removed_by_name",
    }


async def test_another_projects_studies_are_never_listed(db_session: AsyncSession) -> None:
    project_id, (abstract, *_) = await _project_with_articles(db_session)
    other_project, (other_article, *_) = await _project_with_articles(db_session)
    other_study = await add_study(db_session, other_project, "Elsewhere")
    await add_report(db_session, other_project, other_study, other_article)
    async with client_as(str(MANAGER), db_session) as client:
        data = (await client.get(_url(project_id))).json()["data"]
    assert data["studies"] == []


async def test_a_removed_duplicate_is_hidden_from_the_read_and_its_row_stays(
    db_session: AsyncSession,
) -> None:
    project_id, (abstract, paper, kept) = await _project_with_articles(db_session)
    study = await add_study(db_session, project_id)
    await add_report(db_session, project_id, study, paper, role="primary")
    await add_report(db_session, project_id, study, abstract)
    await remove_duplicate(db_session, project_id, abstract, kept)
    async with client_as(str(MANAGER), db_session) as client:
        reports = (await client.get(_url(project_id))).json()["data"]["studies"][0]["reports"]
    assert [r["article_id"] for r in reports] == [str(paper)]
    assert await _counts(db_session, project_id) == (1, 2)

- [ ] **Step 2: Run them and watch them fail**

```bash
cd "$WT/backend" && uv run alembic upgrade head && uv run pytest tests/integration/test_study_endpoints.py -q -p no:randomly
```
Expected: every test fails with 404 (route not registered) or a collection error on missing imports.

- [ ] **Step 3: Implement**

`backend/app/schemas/common.py`: add, beside the duplicate codes,

```python
    STUDY_ARTICLE_ALREADY_LINKED = "STUDY_ARTICLE_ALREADY_LINKED"
    STUDY_PRIMARY_EXISTS = "STUDY_PRIMARY_EXISTS"
```

`backend/app/schemas/study.py`:

```python
"""Wire models of the related-publication endpoints (spec 5.8)."""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

StudyRole = Literal["primary", "secondary"]
_Justification = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=2000)]
_Label = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]


class StudyReportWrite(BaseModel):
    """One report to link, with the role and the manager's justification."""

    model_config = ConfigDict(extra="forbid")

    article_id: UUID
    role: StudyRole = "secondary"
    justification: _Justification


class StudyCreate(BaseModel):
    """A new study with its first reports, written all-or-none."""

    model_config = ConfigDict(extra="forbid")

    label: _Label
    reports: list[StudyReportWrite] = Field(min_length=1, max_length=50)

    @model_validator(mode="after")
    def _distinct_reports_one_primary(self) -> "StudyCreate":
        ids = [report.article_id for report in self.reports]
        if len(set(ids)) != len(ids):
            raise ValueError("A report can be listed once")
        if sum(report.role == "primary" for report in self.reports) > 1:
            raise ValueError("A study has at most one primary report")
        return self


class StudyReportRead(BaseModel):
    """A link and the report's identifying fields; never a decision or a reviewer."""

    article_id: UUID
    title: str
    doi: str | None
    pmid: str | None
    publication_year: int | None
    journal_title: str | None
    role: StudyRole
    justification: str
    created_by: UUID
    created_by_name: str | None
    created_at: datetime
    removed_at: datetime | None
    removed_by: UUID | None
    removed_by_name: str | None


class StudyRead(BaseModel):
    id: UUID
    label: str
    created_by: UUID
    created_by_name: str | None
    created_at: datetime
    reports: list[StudyReportRead]


class StudiesRead(BaseModel):
    studies: list[StudyRead]
```

`backend/app/services/study_service.py`:

```python
"""Related publications (spec 5.8): the guards, the reads and the writes.

``owned_study``, ``owned_report`` and ``owned_overlap_flag`` are THE row-in-parent guards of
this family (`backend/AGENTS.md` § Ownership guards): scope in the WHERE clause, "missing"
and "foreign" the same ``StudyNotFoundError``. ``studies_included`` is the PRISMA figure,
built on ``screening_review_service.included_article_ids`` (THE included-set rule) and
written to nothing. A related publication is not a duplicate: nothing here reads the
duplicate verdicts except through ``removed_duplicate`` (a removed duplicate is not part of
the live review, so it is hidden from reads, Ruling 2).
"""

from __future__ import annotations

from collections.abc import Sequence
from uuid import UUID

from sqlalchemy import ColumnElement, and_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_handler import AppError
from app.core.integrity import violates_constraint
from app.models.article import Article
from app.models.study import Study, StudyReport
from app.repositories.duplicate_predicates import removed_duplicate
from app.schemas.common import ApiErrorCode
from app.schemas.study import (
    StudiesRead,
    StudyCreate,
    StudyRead,
    StudyReportRead,
    StudyReportWrite,
)
from app.services.article_read_service import owned_articles
from app.services.profile_names import profile_names

_LIVE_ARTICLE_UQ = "uq_study_reports_live_article"
_LIVE_PRIMARY_UQ = "uq_study_reports_live_primary"


class StudyNotFoundError(Exception):
    """A study, link or flag is missing or belongs to another project (same answer)."""


class StudyConflictError(AppError):
    """A 409: the request contradicts a live link or the study's primary report."""

    def __init__(self, code: ApiErrorCode, message: str) -> None:
        super().__init__(code=code.value, message=message, status_code=409)


def _study_where(project_id: UUID, study_id: UUID | None = None) -> ColumnElement[bool]:
    """THE study predicate: the project's studies, narrowed to one id when given."""
    scope = Study.project_id == project_id
    return scope if study_id is None else and_(Study.id == study_id, scope)


def _live_report_where(project_id: UUID) -> ColumnElement[bool]:
    """THE live-link predicate: the project's links that have not been reversed."""
    return and_(StudyReport.project_id == project_id, StudyReport.removed_at.is_(None))


async def _linked_article_ids(
    db: AsyncSession, project_id: UUID, article_ids: Sequence[UUID]
) -> set[UUID]:
    stmt = select(StudyReport.article_id).where(
        _live_report_where(project_id), StudyReport.article_id.in_(article_ids)
    )
    return set((await db.execute(stmt)).scalars())


async def _insert_reports(
    db: AsyncSession,
    project_id: UUID,
    study_id: UUID,
    user_id: UUID,
    items: Sequence[StudyReportWrite],
) -> None:
    """Insert the links; a lost race on a partial unique index is the same 409 as the pre-check."""
    db.add_all(
        StudyReport(
            project_id=project_id,
            study_id=study_id,
            article_id=item.article_id,
            role=item.role,
            justification=item.justification,
            created_by=user_id,
        )
        for item in items
    )
    try:
        await db.flush()
    except IntegrityError as exc:
        if violates_constraint(exc, _LIVE_ARTICLE_UQ):
            raise StudyConflictError(
                ApiErrorCode.STUDY_ARTICLE_ALREADY_LINKED,
                "A report is already linked to a study",
            ) from exc
        if violates_constraint(exc, _LIVE_PRIMARY_UQ):
            raise StudyConflictError(
                ApiErrorCode.STUDY_PRIMARY_EXISTS, "The study already has a primary report"
            ) from exc
        raise


async def _study_reads(
    db: AsyncSession, project_id: UUID, study_id: UUID | None = None
) -> list[StudyRead]:
    studies = list(
        (
            await db.execute(
                select(Study).where(_study_where(project_id, study_id)).order_by(Study.created_at, Study.id)
            )
        ).scalars()
    )
    if not studies:
        return []
    rows = (
        await db.execute(
            select(StudyReport, Article)
            .join(Article, Article.id == StudyReport.article_id)
            .where(
                StudyReport.project_id == project_id,
                Article.project_id == project_id,
                StudyReport.study_id.in_([study.id for study in studies]),
                ~removed_duplicate(Article),
            )
            .order_by(StudyReport.created_at, StudyReport.id)
        )
    ).all()
    actors = {study.created_by for study in studies}
    for link, _ in rows:
        actors.add(link.created_by)
        if link.removed_by is not None:
            actors.add(link.removed_by)
    names = await profile_names(db, actors)
    by_study: dict[UUID, list[StudyReportRead]] = {study.id: [] for study in studies}
    for link, article in rows:
        by_study[link.study_id].append(
            StudyReportRead(
                article_id=article.id,
                title=article.title,
                doi=article.doi,
                pmid=article.pmid,
                publication_year=article.publication_year,
                journal_title=article.journal_title,
                role=link.role,  # type: ignore[arg-type]
                justification=link.justification,
                created_by=link.created_by,
                created_by_name=names.get(link.created_by),
                created_at=link.created_at,
                removed_at=link.removed_at,
                removed_by=link.removed_by,
                removed_by_name=names.get(link.removed_by) if link.removed_by else None,
            )
        )
    return [
        StudyRead(
            id=study.id,
            label=study.label,
            created_by=study.created_by,
            created_by_name=names.get(study.created_by),
            created_at=study.created_at,
            reports=by_study[study.id],
        )
        for study in studies
    ]


async def read_studies(db: AsyncSession, project_id: UUID) -> StudiesRead:
    """Every study of the project with all its links, reversed ones included."""
    return StudiesRead(studies=await _study_reads(db, project_id))


async def create_study(
    db: AsyncSession, project_id: UUID, user_id: UUID, body: StudyCreate
) -> StudyRead:
    """A study and its first links, all or none (one savepoint, one 404, one 409)."""
    article_ids = await owned_articles(
        db, project_id=project_id, article_ids=[item.article_id for item in body.reports]
    )
    if await _linked_article_ids(db, project_id, article_ids):
        raise StudyConflictError(
            ApiErrorCode.STUDY_ARTICLE_ALREADY_LINKED, "A report is already linked to a study"
        )
    async with db.begin_nested():
        study = Study(project_id=project_id, label=body.label, created_by=user_id)
        db.add(study)
        await db.flush()
        await _insert_reports(db, project_id, study.id, user_id, body.reports)
    return (await _study_reads(db, project_id, study.id))[0]
```

`backend/app/api/v1/endpoints/studies.py`:

```python
"""Related publications: every member reads, managers write (sibling: ``duplicates.py``)."""

from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, status

from app.api.deps.security import require_project_manager, require_project_scope
from app.core.deps import DbSession
from app.schemas.common import ApiResponse
from app.schemas.study import StudiesRead, StudyCreate, StudyRead
from app.services import study_service
from app.services.article_read_service import ArticleNotFoundError
from app.utils.rate_limiter import limiter

router = APIRouter()


def _trace(request: Request) -> str | None:
    return getattr(request.state, "trace_id", None)


@router.get(
    "/projects/{project_id}/studies",
    responses={403: {"description": "Not a member of this project"}},
)
@limiter.limit("120/minute")
async def get_studies(
    request: Request,
    project_id: UUID,
    db: DbSession,
    _user: UUID = Depends(require_project_scope),
) -> ApiResponse[StudiesRead]:
    """Every study with all its links (reversed ones too), for any project member."""
    read = await study_service.read_studies(db, project_id)
    return ApiResponse.success(read, trace_id=_trace(request))


@router.post(
    "/projects/{project_id}/studies",
    responses={
        403: {"description": "Only project managers group reports"},
        404: {"description": "A report is not in this project"},
        409: {"description": "A report is already linked to a study"},
    },
)
@limiter.limit("30/minute")
async def post_study(
    request: Request,
    project_id: UUID,
    body: StudyCreate,
    db: DbSession,
    user_sub: UUID = Depends(require_project_manager),
) -> ApiResponse[StudyRead]:
    """Create a study with its first reports; one report missing or foreign writes nothing."""
    try:
        study = await study_service.create_study(db, project_id, user_sub, body)
    except ArticleNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Article not found") from exc
    return ApiResponse.success(study, trace_id=_trace(request))
```
Check how `duplicates.py` maps `ArticleNotFoundError` (its body continues past line 60) and use the same `detail` shape so the envelope `error.message` is the one the tests read. `StudyNotFoundError` is mapped by Tasks 3 and 4 (a module-level `_STUDY_NOT_FOUND = HTTPException(...)`-free helper `_not_found(detail)` is added then).

`backend/app/api/v1/router.py`: add `studies` to the endpoint imports (alphabetical) and `api_router.include_router(studies.router, tags=["studies"])` after `external_selection`.

- [ ] **Step 4: Run the tests, the gates and regenerate types**

```bash
cd "$WT/backend"
uv run pytest tests/integration/test_study_endpoints.py tests/integration/test_study_schema.py -q -p no:randomly   # expected: all pass
uv run ruff check --fix . && uv run ruff format .
uv run python ../scripts/vulture_baseline.py --baseline .vulture_baseline --exec   # expected: no new finding (read_studies/create_study are called by the endpoints)
cd "$WT" && python3 scripts/fitness/check_scope_guards.py && python3 scripts/fitness/check_response_descriptions.py
backend/.venv/bin/python scripts/fitness/check_file_size.py && (cd backend && uv run pytest tests/unit/scripts -q)
npm run generate:api-types      # expected: frontend/types/api/{openapi.json,schema.d.ts} change; StudiesRead, StudyCreate, StudyRead present
cd "$WT/backend" && uv run alembic downgrade 0099_screening_ai && uv run alembic current   # expected: 0099_screening_ai (head)
```

- [ ] **Step 5: Commit**

```bash
git -C "$WT" add backend/app/schemas/study.py backend/app/schemas/common.py backend/app/services/study_service.py backend/app/api/v1/endpoints/studies.py backend/app/api/v1/router.py backend/tests/integration/test_study_endpoints.py frontend/types/api
git -C "$WT" commit -m "feat(studies): read and create studies, manager-only writes"
```

---

### Task 3: Link and reverse a report: `owned_study`, `owned_report`, two endpoints, guard registration

seat: backend. Depends on: Task 2. Overlaps: `study_service.py`, `schemas/study.py` (no change needed), `endpoints/studies.py`, `test_study_endpoints.py` (new tests appended), `backend/AGENTS.md`.

Sibling followed: `endpoints/duplicates.py`.

**Files:**
- Modify: `backend/app/services/study_service.py`, `backend/app/api/v1/endpoints/studies.py`, `backend/AGENTS.md`
- Create: `backend/tests/integration/test_study_links.py`
- Modify (generated): `frontend/types/api/{openapi.json,schema.d.ts}`

- [ ] **Step 1: Write the failing tests**

`backend/tests/integration/test_study_links.py`:

```python
"""Link a report to a study and reverse the link: guards, conflicts, history, atomicity."""

from __future__ import annotations

from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient, Response
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.study import StudyReport
from tests.integration.conftest import SEED
from tests.integration.helpers.engine_setup import client_as
from tests.integration.helpers.screening_fixtures import add_member, make_screening_article
from tests.integration.helpers.shared_fixtures import make_project
from tests.integration.helpers.study_fixtures import add_report, add_study

pytestmark = [pytest.mark.asyncio, pytest.mark.integration]

MANAGER = SEED.primary_profile
OUTSIDER = SEED.outsider_profile


def _url(project_id: UUID, study_id: UUID, suffix: str = "") -> str:
    return f"/api/v1/projects/{project_id}/studies/{study_id}/reports{suffix}"


async def _link(
    client: AsyncClient, project_id: UUID, study_id: UUID, article_id: UUID, **fields: object
) -> Response:
    body = {"article_id": str(article_id), "justification": "Same trial", **fields}
    return await client.post(_url(project_id, study_id), json=body)


async def _rows(db: AsyncSession, project_id: UUID) -> list[StudyReport]:
    stmt = select(StudyReport).where(StudyReport.project_id == project_id)
    return list((await db.execute(stmt.order_by(StudyReport.created_at))).scalars())


async def _setup(db: AsyncSession) -> tuple[UUID, UUID, list[UUID]]:
    project_id = await make_project(db)
    articles = [
        await make_screening_article(db, project_id, title=f"ACME {i}") for i in range(3)
    ]
    study = await add_study(db, project_id)
    return project_id, study, articles


# ----------------------------- link -----------------------------


async def test_a_manager_links_a_report(db_session: AsyncSession) -> None:
    project_id, study, (abstract, paper, _) = await _setup(db_session)
    await add_report(db_session, project_id, study, paper, role="primary")
    async with client_as(str(MANAGER), db_session) as client:
        response = await _link(client, project_id, study, abstract, justification="Abstract")
    assert response.status_code == 200, response.text
    reports = response.json()["data"]["reports"]
    assert {(r["article_id"], r["role"]) for r in reports} == {
        (str(paper), "primary"),
        (str(abstract), "secondary"),
    }


@pytest.mark.parametrize("role", ["reviewer", "viewer"])
async def test_a_non_manager_cannot_link_or_reverse(db_session: AsyncSession, role: str) -> None:
    project_id, study, (abstract, paper, _) = await _setup(db_session)
    await add_report(db_session, project_id, study, paper)
    member = await add_member(db_session, project_id, role)
    async with client_as(str(member), db_session) as client:
        linked = await _link(client, project_id, study, abstract)
        reversed_ = await client.delete(_url(project_id, study, f"/{paper}"))
    assert linked.status_code == 403
    assert reversed_.status_code == 403
    assert [row.removed_at for row in await _rows(db_session, project_id)] == [None]


async def test_an_outsider_cannot_link_or_reverse(db_session: AsyncSession) -> None:
    project_id, study, (abstract, paper, _) = await _setup(db_session)
    await add_report(db_session, project_id, study, paper)
    async with client_as(str(OUTSIDER), db_session) as client:
        linked = await _link(client, project_id, study, abstract)
        reversed_ = await client.delete(_url(project_id, study, f"/{paper}"))
    assert (linked.status_code, reversed_.status_code) == (403, 403)


async def test_a_second_live_link_for_one_article_is_a_409(db_session: AsyncSession) -> None:
    project_id, study, (abstract, *_) = await _setup(db_session)
    other = await add_study(db_session, project_id, "Other")
    await add_report(db_session, project_id, other, abstract)
    async with client_as(str(MANAGER), db_session) as client:
        response = await _link(client, project_id, study, abstract)
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "STUDY_ARTICLE_ALREADY_LINKED"
    assert len(await _rows(db_session, project_id)) == 1


async def test_a_second_primary_is_a_409(db_session: AsyncSession) -> None:
    project_id, study, (abstract, paper, _) = await _setup(db_session)
    await add_report(db_session, project_id, study, paper, role="primary")
    async with client_as(str(MANAGER), db_session) as client:
        response = await _link(client, project_id, study, abstract, role="primary")
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "STUDY_PRIMARY_EXISTS"
    assert len(await _rows(db_session, project_id)) == 1


async def test_a_foreign_study_and_a_foreign_article_are_404(db_session: AsyncSession) -> None:
    project_id, study, (abstract, *_) = await _setup(db_session)
    other_project = await make_project(db_session)
    foreign_study = await add_study(db_session, other_project, "Elsewhere")
    foreign_article = await make_screening_article(db_session, other_project, title="Foreign")
    async with client_as(str(MANAGER), db_session) as client:
        wrong_study = await _link(client, project_id, foreign_study, abstract)
        missing_study = await _link(client, project_id, uuid4(), abstract)
        wrong_article = await _link(client, project_id, study, foreign_article)
    assert (wrong_study.status_code, missing_study.status_code, wrong_article.status_code) == (
        404,
        404,
        404,
    )
    assert wrong_study.json()["error"]["message"] == missing_study.json()["error"]["message"]
    assert await _rows(db_session, project_id) == []


@pytest.mark.parametrize("justification", ["", "   ", "x" * 2001])
async def test_an_invalid_justification_is_422(
    db_session: AsyncSession, justification: str
) -> None:
    project_id, study, (abstract, *_) = await _setup(db_session)
    async with client_as(str(MANAGER), db_session) as client:
        response = await _link(client, project_id, study, abstract, justification=justification)
    assert response.status_code == 422
    assert await _rows(db_session, project_id) == []


# ----------------------------- reverse -----------------------------


async def test_a_reversal_keeps_the_row_and_a_relink_adds_a_new_one(
    db_session: AsyncSession,
) -> None:
    project_id, study, (abstract, *_) = await _setup(db_session)
    await add_report(db_session, project_id, study, abstract, role="primary")
    async with client_as(str(MANAGER), db_session) as client:
        reversed_ = await client.delete(_url(project_id, study, f"/{abstract}"))
        assert reversed_.status_code == 200, reversed_.text
        listed = (await client.get(f"/api/v1/projects/{project_id}/studies")).json()["data"]
        relinked = await _link(client, project_id, study, abstract, role="primary")
    assert relinked.status_code == 200, relinked.text
    link = listed["studies"][0]["reports"][0]
    assert link["removed_at"] is not None and link["removed_by"] == str(MANAGER)
    rows = await _rows(db_session, project_id)
    assert [(row.removed_at is None) for row in rows] == [False, True]


async def test_reversing_a_link_that_is_not_live_is_404(db_session: AsyncSession) -> None:
    project_id, study, (abstract, paper, _) = await _setup(db_session)
    await add_report(db_session, project_id, study, abstract, removed=True)
    other = await add_study(db_session, project_id, "Other")
    await add_report(db_session, project_id, other, paper)
    async with client_as(str(MANAGER), db_session) as client:
        already = await client.delete(_url(project_id, study, f"/{abstract}"))
        wrong_study = await client.delete(_url(project_id, study, f"/{paper}"))
        unknown = await client.delete(_url(project_id, study, f"/{uuid4()}"))
    assert (already.status_code, wrong_study.status_code, unknown.status_code) == (404, 404, 404)
    assert already.json()["error"]["message"] == unknown.json()["error"]["message"]


async def test_a_reversal_in_another_project_is_404(db_session: AsyncSession) -> None:
    project_id, study, (abstract, *_) = await _setup(db_session)
    await add_report(db_session, project_id, study, abstract)
    other_project = await make_project(db_session)
    async with client_as(str(MANAGER), db_session) as client:
        response = await client.delete(_url(other_project, study, f"/{abstract}"))
    assert response.status_code == 404
    assert [row.removed_at for row in await _rows(db_session, project_id)] == [None]
```
- [ ] **Step 2: Run them and watch them fail**

```bash
cd "$WT/backend" && uv run alembic upgrade head && uv run pytest tests/integration/test_study_links.py -q -p no:randomly
```
Expected: 404/405 on the new routes for every test.

- [ ] **Step 3: Implement**

Append to `backend/app/services/study_service.py` (add `from datetime import UTC, datetime`):

```python
async def owned_study(db: AsyncSession, *, project_id: UUID, study_id: UUID) -> Study:
    """THE study-in-project guard: the study, only when it belongs to ``project_id``."""
    study = (
        await db.execute(select(Study).where(_study_where(project_id, study_id)))
    ).scalar_one_or_none()
    if study is None:
        raise StudyNotFoundError("Study not found")
    return study


async def owned_report(
    db: AsyncSession, *, project_id: UUID, study_id: UUID, article_id: UUID
) -> StudyReport:
    """THE live-link guard: the article's LIVE link in ``study_id``, in ``project_id``.

    A reversed link, a link of another study and a link of another project are all the
    same ``StudyNotFoundError``.
    """
    link = (
        await db.execute(
            select(StudyReport).where(
                _live_report_where(project_id),
                StudyReport.study_id == study_id,
                StudyReport.article_id == article_id,
            )
        )
    ).scalar_one_or_none()
    if link is None:
        raise StudyNotFoundError("Study link not found")
    return link


async def link_report(
    db: AsyncSession, project_id: UUID, study_id: UUID, user_id: UUID, item: StudyReportWrite
) -> StudyRead:
    """Add one report to a study; 404 for a foreign study or article, 409 for a live conflict."""
    await owned_study(db, project_id=project_id, study_id=study_id)
    await owned_articles(db, project_id=project_id, article_ids=[item.article_id])
    if await _linked_article_ids(db, project_id, [item.article_id]):
        raise StudyConflictError(
            ApiErrorCode.STUDY_ARTICLE_ALREADY_LINKED, "A report is already linked to a study"
        )
    async with db.begin_nested():
        await _insert_reports(db, project_id, study_id, user_id, [item])
    return (await _study_reads(db, project_id, study_id))[0]


async def reverse_report(
    db: AsyncSession, project_id: UUID, study_id: UUID, article_id: UUID, user_id: UUID
) -> StudyRead:
    """Stamp the live link as removed; the row and its justification stay as history."""
    link = await owned_report(db, project_id=project_id, study_id=study_id, article_id=article_id)
    link.removed_at = datetime.now(UTC)
    link.removed_by = user_id
    await db.flush()
    return (await _study_reads(db, project_id, study_id))[0]
```

`endpoints/studies.py`: add the imports `StudyReportWrite`, `StudyNotFoundError`, `StudyConflictError` is raised by the service (the global handler turns an `AppError` into the envelope; `ScreeningStateError` is raised the same way) and

```python
_STUDY_NOT_FOUND = "Study not found"


@router.post(
    "/projects/{project_id}/studies/{study_id}/reports",
    responses={
        403: {"description": "Only project managers group reports"},
        404: {"description": "The study or the report is not in this project"},
        409: {"description": "The report is already linked, or the study has a primary report"},
    },
)
@limiter.limit("30/minute")
async def post_study_report(
    request: Request,
    project_id: UUID,
    study_id: UUID,
    body: StudyReportWrite,
    db: DbSession,
    user_sub: UUID = Depends(require_project_manager),
) -> ApiResponse[StudyRead]:
    """Link one more report to the study."""
    try:
        study = await study_service.link_report(db, project_id, study_id, user_sub, body)
    except (StudyNotFoundError, ArticleNotFoundError) as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=_STUDY_NOT_FOUND) from exc
    return ApiResponse.success(study, trace_id=_trace(request))


@router.delete(
    "/projects/{project_id}/studies/{study_id}/reports/{article_id}",
    responses={
        403: {"description": "Only project managers reverse a link"},
        404: {"description": "That report is not linked to this study"},
    },
)
@limiter.limit("30/minute")
async def delete_study_report(
    request: Request,
    project_id: UUID,
    study_id: UUID,
    article_id: UUID,
    db: DbSession,
    user_sub: UUID = Depends(require_project_manager),
) -> ApiResponse[StudyRead]:
    """Reverse a link; the history keeps it with who reversed it and when."""
    try:
        study = await study_service.reverse_report(db, project_id, study_id, article_id, user_sub)
    except StudyNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=_STUDY_NOT_FOUND) from exc
    return ApiResponse.success(study, trace_id=_trace(request))
```
Both 404 branches carry the same detail so a missing, foreign and reversed id answer alike; the test compares `["error"]["message"]` of the study 404s only (the article 404 of Task 2 keeps its own message), so make `post_study_report` answer `_STUDY_NOT_FOUND` for both exceptions as written.

`backend/AGENTS.md`: in § Ownership guards, in the "Row-in-parent guards" enumeration that already lists `external_selection_service.owned_selections`, add `study_service.owned_study` (a study in its project), `study_service.owned_report` (the live link of an article in its study) and say `study_service.owned_overlap_flag` is added in Task 4; the predicates `_study_where` and `_live_report_where` are the only copies.

- [ ] **Step 4: Run the tests, the gates and regenerate types**

```bash
cd "$WT/backend"
uv run pytest tests/integration/test_study_links.py tests/integration/test_study_endpoints.py tests/integration/test_study_schema.py -q -p no:randomly   # all pass
uv run ruff check --fix . && uv run ruff format .
uv run python ../scripts/vulture_baseline.py --baseline .vulture_baseline --exec   # no new finding
cd "$WT" && python3 scripts/fitness/check_scope_guards.py && python3 scripts/fitness/check_response_descriptions.py
backend/.venv/bin/python scripts/fitness/check_file_size.py && (cd backend && uv run pytest tests/unit/scripts -q)
npm run generate:api-types
cd "$WT/backend" && uv run alembic downgrade 0099_screening_ai && uv run alembic current
```

- [ ] **Step 5: Commit**

```bash
git -C "$WT" add backend/app/services/study_service.py backend/app/api/v1/endpoints/studies.py backend/AGENTS.md backend/tests/integration/test_study_links.py frontend/types/api
git -C "$WT" commit -m "feat(studies): link and reverse a report with guards"
```

---

### Task 4: Overlap flags: `owned_overlap_flag`, `POST`/`PATCH`, flags on the studies read

seat: backend. Depends on: Task 3. Overlaps: `study_service.py`, `schemas/study.py`, `endpoints/studies.py`, `schemas/common.py`, `test_study_endpoints.py` (the read-shape test gains `overlap_flags`), `backend/AGENTS.md`.

Sibling followed: `endpoints/duplicates.py` (`require_project_manager`; the read rides `GET /studies` for `require_project_scope`).

**Files:**
- Modify: `backend/app/schemas/common.py` (`STUDY_FLAG_EXISTS`), `backend/app/schemas/study.py`, `backend/app/services/study_service.py`, `backend/app/api/v1/endpoints/studies.py`, `backend/AGENTS.md`
- Create: `backend/tests/integration/test_study_flags.py`
- Modify: `backend/tests/integration/test_study_endpoints.py` (every `GET` shape assertion keeps passing; add the one test below), generated `frontend/types/api/*`

- [ ] **Step 1: Write the failing tests**

`backend/tests/integration/test_study_flags.py`:

```python
"""Suspected-overlap flags: create, decide, read, and the proof that a flag counts nothing."""

from __future__ import annotations

from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient, Response
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.study import Study, StudyOverlapFlag, StudyReport
from tests.integration.conftest import SEED
from tests.integration.helpers.engine_setup import client_as
from tests.integration.helpers.screening_fixtures import (
    add_member,
    make_screening_article,
    remove_duplicate,
)
from tests.integration.helpers.shared_fixtures import make_project
from tests.integration.helpers.study_fixtures import add_flag

pytestmark = [pytest.mark.asyncio, pytest.mark.integration]

MANAGER = SEED.primary_profile
OUTSIDER = SEED.outsider_profile


def _flags(project_id: UUID, suffix: str = "") -> str:
    return f"/api/v1/projects/{project_id}/study-overlap-flags{suffix}"


async def _create(
    client: AsyncClient, project_id: UUID, a: UUID, b: UUID, reason: str = "Shared cohort"
) -> Response:
    return await client.post(_flags(project_id), json={"article_a": str(a), "article_b": str(b), "reason": reason})


async def _setup(db: AsyncSession) -> tuple[UUID, UUID, UUID, UUID]:
    project_id = await make_project(db)
    first = await make_screening_article(db, project_id, title="Cohort paper one")
    second = await make_screening_article(db, project_id, title="Cohort paper two")
    third = await make_screening_article(db, project_id, title="Cohort paper three")
    return project_id, first, second, third


async def _count(db: AsyncSession, model: type, project_id: UUID) -> int:
    stmt = select(func.count()).select_from(model).where(model.project_id == project_id)  # type: ignore[attr-defined]
    return int((await db.execute(stmt)).scalar_one())


async def test_a_manager_flags_a_pair_in_either_order(db_session: AsyncSession) -> None:
    project_id, first, second, _ = await _setup(db_session)
    async with client_as(str(MANAGER), db_session) as client:
        response = await _create(client, project_id, max(first, second), min(first, second))
    assert response.status_code == 200, response.text
    flag = response.json()["data"]
    assert (flag["article_a"], flag["article_b"]) == tuple(sorted((str(first), str(second))))
    assert flag["status"] == "open"
    assert flag["decided_by"] is None and flag["decided_at"] is None
    assert flag["created_by"] == str(MANAGER)
    assert {flag["title_a"], flag["title_b"]} == {"Cohort paper one", "Cohort paper two"}


@pytest.mark.parametrize("role", ["reviewer", "viewer"])
async def test_a_non_manager_cannot_flag_or_decide(db_session: AsyncSession, role: str) -> None:
    project_id, first, second, _ = await _setup(db_session)
    flag_id = await add_flag(db_session, project_id, first, second)
    member = await add_member(db_session, project_id, role)
    async with client_as(str(member), db_session) as client:
        created = await _create(client, project_id, first, second)
        decided = await client.patch(_flags(project_id, f"/{flag_id}"), json={"status": "confirmed"})
    assert (created.status_code, decided.status_code) == (403, 403)


async def test_an_outsider_cannot_flag_or_decide(db_session: AsyncSession) -> None:
    project_id, first, second, _ = await _setup(db_session)
    flag_id = await add_flag(db_session, project_id, first, second)
    async with client_as(str(OUTSIDER), db_session) as client:
        created = await _create(client, project_id, first, second)
        decided = await client.patch(_flags(project_id, f"/{flag_id}"), json={"status": "dismissed"})
    assert (created.status_code, decided.status_code) == (403, 403)


async def test_the_same_pair_twice_is_a_409(db_session: AsyncSession) -> None:
    project_id, first, second, _ = await _setup(db_session)
    await add_flag(db_session, project_id, first, second)
    async with client_as(str(MANAGER), db_session) as client:
        response = await _create(client, project_id, second, first)
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "STUDY_FLAG_EXISTS"
    assert await _count(db_session, StudyOverlapFlag, project_id) == 1


async def test_one_article_twice_or_a_foreign_article_is_rejected(db_session: AsyncSession) -> None:
    project_id, first, _, _ = await _setup(db_session)
    other_project = await make_project(db_session)
    foreign = await make_screening_article(db_session, other_project, title="Foreign")
    async with client_as(str(MANAGER), db_session) as client:
        same = await _create(client, project_id, first, first)
        foreign_response = await _create(client, project_id, first, foreign)
        missing = await _create(client, project_id, first, uuid4())
        blank = await _create(client, project_id, first, uuid4(), reason="   ")
    assert same.status_code == 422
    assert (foreign_response.status_code, missing.status_code) == (404, 404)
    assert blank.status_code == 422
    assert await _count(db_session, StudyOverlapFlag, project_id) == 0


async def test_a_manager_decides_and_can_reopen_a_flag(db_session: AsyncSession) -> None:
    project_id, first, second, _ = await _setup(db_session)
    flag_id = await add_flag(db_session, project_id, first, second)
    async with client_as(str(MANAGER), db_session) as client:
        confirmed = await client.patch(_flags(project_id, f"/{flag_id}"), json={"status": "confirmed"})
        dismissed = await client.patch(_flags(project_id, f"/{flag_id}"), json={"status": "dismissed"})
        reopened = await client.patch(_flags(project_id, f"/{flag_id}"), json={"status": "open"})
        invalid = await client.patch(_flags(project_id, f"/{flag_id}"), json={"status": "merged"})
    data = confirmed.json()["data"]
    assert data["status"] == "confirmed" and data["decided_by"] == str(MANAGER)
    assert data["decided_at"] is not None
    assert dismissed.json()["data"]["status"] == "dismissed"
    reopen = reopened.json()["data"]
    assert reopen["status"] == "open" and reopen["decided_by"] is None and reopen["decided_at"] is None
    assert invalid.status_code == 422


async def test_a_foreign_or_unknown_flag_is_one_404(db_session: AsyncSession) -> None:
    project_id, first, second, _ = await _setup(db_session)
    other_project = await make_project(db_session)
    other_a = await make_screening_article(db_session, other_project, title="O1")
    other_b = await make_screening_article(db_session, other_project, title="O2")
    foreign_flag = await add_flag(db_session, other_project, other_a, other_b)
    async with client_as(str(MANAGER), db_session) as client:
        foreign = await client.patch(_flags(project_id, f"/{foreign_flag}"), json={"status": "dismissed"})
        unknown = await client.patch(_flags(project_id, f"/{uuid4()}"), json={"status": "dismissed"})
    assert (foreign.status_code, unknown.status_code) == (404, 404)
    assert foreign.json()["error"]["message"] == unknown.json()["error"]["message"]


async def test_every_member_reads_the_flags_with_the_studies(db_session: AsyncSession) -> None:
    project_id, first, second, _ = await _setup(db_session)
    await add_flag(db_session, project_id, first, second, status="confirmed")
    viewer = await add_member(db_session, project_id, "viewer")
    async with client_as(str(viewer), db_session) as client:
        response = await client.get(f"/api/v1/projects/{project_id}/studies")
    flags = response.json()["data"]["overlap_flags"]
    assert [(f["status"], f["reason"]) for f in flags] == [("confirmed", "Shared cohort")]
    assert set(flags[0]) == {
        "id", "article_a", "article_b", "title_a", "title_b", "reason", "status",
        "created_by", "created_by_name", "created_at", "decided_by", "decided_by_name", "decided_at",
    }  # fmt: skip


async def test_a_flag_of_a_removed_duplicate_is_hidden(db_session: AsyncSession) -> None:
    project_id, first, second, kept = await _setup(db_session)
    await add_flag(db_session, project_id, first, second)
    await remove_duplicate(db_session, project_id, second, kept)
    async with client_as(str(MANAGER), db_session) as client:
        flags = (await client.get(f"/api/v1/projects/{project_id}/studies")).json()["data"]["overlap_flags"]
    assert flags == []
    assert await _count(db_session, StudyOverlapFlag, project_id) == 1


async def test_a_flag_never_creates_or_links_anything(db_session: AsyncSession) -> None:
    project_id, first, second, _ = await _setup(db_session)
    async with client_as(str(MANAGER), db_session) as client:
        created = await _create(client, project_id, first, second)
        flag_id = created.json()["data"]["id"]
        confirmed = await client.patch(_flags(project_id, f"/{flag_id}"), json={"status": "confirmed"})
        studies = (await client.get(f"/api/v1/projects/{project_id}/studies")).json()["data"]["studies"]
    assert confirmed.status_code == 200
    assert studies == []
    assert await _count(db_session, Study, project_id) == 0
    assert await _count(db_session, StudyReport, project_id) == 0
```

- [ ] **Step 2: Run them and watch them fail**

```bash
cd "$WT/backend" && uv run alembic upgrade head && uv run pytest tests/integration/test_study_flags.py -q -p no:randomly
```
Expected: 404/405 on the flag routes; the read test fails on the missing `overlap_flags` key.

- [ ] **Step 3: Implement**

`schemas/common.py`: add `STUDY_FLAG_EXISTS = "STUDY_FLAG_EXISTS"`.

`schemas/study.py`: add

```python
FlagStatus = Literal["open", "dismissed", "confirmed"]
_Reason = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1000)]


class OverlapFlagCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    article_a: UUID
    article_b: UUID
    reason: _Reason

    @model_validator(mode="after")
    def _two_articles(self) -> "OverlapFlagCreate":
        if self.article_a == self.article_b:
            raise ValueError("A flag names two different reports")
        return self


class OverlapFlagStatusWrite(BaseModel):
    model_config = ConfigDict(extra="forbid")

    status: FlagStatus


class OverlapFlagRead(BaseModel):
    """A suspected shared dataset; it merges and counts nothing."""

    id: UUID
    article_a: UUID
    article_b: UUID
    title_a: str
    title_b: str
    reason: str
    status: FlagStatus
    created_by: UUID
    created_by_name: str | None
    created_at: datetime
    decided_by: UUID | None
    decided_by_name: str | None
    decided_at: datetime | None
```
and change `StudiesRead` to `studies: list[StudyRead]` plus `overlap_flags: list[OverlapFlagRead]`.

`study_service.py` (imports: `from sqlalchemy.orm import aliased`, `StudyOverlapFlag`, the new schemas):

```python
_FLAG_PAIR_UQ = "uq_study_overlap_flags_pair"


def _flag_where(project_id: UUID, flag_id: UUID | None = None) -> ColumnElement[bool]:
    """THE flag predicate: the project's flags, narrowed to one id when given."""
    scope = StudyOverlapFlag.project_id == project_id
    return scope if flag_id is None else and_(StudyOverlapFlag.id == flag_id, scope)


async def owned_overlap_flag(
    db: AsyncSession, *, project_id: UUID, flag_id: UUID
) -> StudyOverlapFlag:
    """THE flag-in-project guard (same 404-class answer for a foreign and a missing id)."""
    flag = (
        await db.execute(select(StudyOverlapFlag).where(_flag_where(project_id, flag_id)))
    ).scalar_one_or_none()
    if flag is None:
        raise StudyNotFoundError("Overlap flag not found")
    return flag


async def _flag_reads(
    db: AsyncSession, project_id: UUID, flag_id: UUID | None = None
) -> list[OverlapFlagRead]:
    first, second = aliased(Article), aliased(Article)
    rows = (
        await db.execute(
            select(StudyOverlapFlag, first.title, second.title)
            .join(first, first.id == StudyOverlapFlag.article_a)
            .join(second, second.id == StudyOverlapFlag.article_b)
            .where(
                _flag_where(project_id, flag_id),
                first.project_id == project_id,
                second.project_id == project_id,
                ~removed_duplicate(first),
                ~removed_duplicate(second),
            )
            .order_by(StudyOverlapFlag.created_at, StudyOverlapFlag.id)
        )
    ).all()
    actors = {flag.created_by for flag, _, _ in rows} | {
        flag.decided_by for flag, _, _ in rows if flag.decided_by is not None
    }
    names = await profile_names(db, actors)
    return [
        OverlapFlagRead(
            id=flag.id,
            article_a=flag.article_a,
            article_b=flag.article_b,
            title_a=title_a,
            title_b=title_b,
            reason=flag.reason,
            status=flag.status,  # type: ignore[arg-type]
            created_by=flag.created_by,
            created_by_name=names.get(flag.created_by),
            created_at=flag.created_at,
            decided_by=flag.decided_by,
            decided_by_name=names.get(flag.decided_by) if flag.decided_by else None,
            decided_at=flag.decided_at,
        )
        for flag, title_a, title_b in rows
    ]


async def create_flag(
    db: AsyncSession, project_id: UUID, user_id: UUID, body: OverlapFlagCreate
) -> OverlapFlagRead:
    """Flag one unordered pair; 404 for a foreign article, 409 when the pair is already flagged."""
    await owned_articles(db, project_id=project_id, article_ids=[body.article_a, body.article_b])
    low, high = sorted((body.article_a, body.article_b))
    flag = StudyOverlapFlag(
        project_id=project_id,
        article_a=low,
        article_b=high,
        reason=body.reason,
        status="open",
        created_by=user_id,
    )
    try:
        async with db.begin_nested():
            db.add(flag)
            await db.flush()
    except IntegrityError as exc:
        if violates_constraint(exc, _FLAG_PAIR_UQ):
            raise StudyConflictError(
                ApiErrorCode.STUDY_FLAG_EXISTS, "These reports are already flagged"
            ) from exc
        raise
    return (await _flag_reads(db, project_id, flag.id))[0]


async def set_flag_status(
    db: AsyncSession, project_id: UUID, flag_id: UUID, user_id: UUID, status: str
) -> OverlapFlagRead:
    """Move a flag between open, dismissed and confirmed; ``open`` clears the decider."""
    flag = await owned_overlap_flag(db, project_id=project_id, flag_id=flag_id)
    flag.status = status
    flag.decided_by = None if status == "open" else user_id
    flag.decided_at = None if status == "open" else datetime.now(UTC)
    await db.flush()
    reads = await _flag_reads(db, project_id, flag.id)
    if not reads:  # a flag whose report left the live review is not editable
        raise StudyNotFoundError("Overlap flag not found")
    return reads[0]
```
and change `read_studies` to `return StudiesRead(studies=await _study_reads(db, project_id), overlap_flags=await _flag_reads(db, project_id))`.

`endpoints/studies.py`: add (`OverlapFlagCreate`, `OverlapFlagRead`, `OverlapFlagStatusWrite` imports)

```python
@router.post(
    "/projects/{project_id}/study-overlap-flags",
    responses={
        403: {"description": "Only project managers flag overlaps"},
        404: {"description": "A report is not in this project"},
        409: {"description": "These two reports are already flagged"},
    },
)
@limiter.limit("30/minute")
async def post_overlap_flag(
    request: Request,
    project_id: UUID,
    body: OverlapFlagCreate,
    db: DbSession,
    user_sub: UUID = Depends(require_project_manager),
) -> ApiResponse[OverlapFlagRead]:
    """Flag two reports that may share a dataset; the flag merges and counts nothing."""
    try:
        flag = await study_service.create_flag(db, project_id, user_sub, body)
    except ArticleNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Article not found") from exc
    return ApiResponse.success(flag, trace_id=_trace(request))


@router.patch(
    "/projects/{project_id}/study-overlap-flags/{flag_id}",
    responses={
        403: {"description": "Only project managers decide a flag"},
        404: {"description": "That flag is not in this project"},
    },
)
@limiter.limit("60/minute")
async def patch_overlap_flag(
    request: Request,
    project_id: UUID,
    flag_id: UUID,
    body: OverlapFlagStatusWrite,
    db: DbSession,
    user_sub: UUID = Depends(require_project_manager),
) -> ApiResponse[OverlapFlagRead]:
    """Dismiss, confirm or re-open a flag."""
    try:
        flag = await study_service.set_flag_status(db, project_id, flag_id, user_sub, body.status)
    except StudyNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Overlap flag not found") from exc
    return ApiResponse.success(flag, trace_id=_trace(request))
```
`backend/AGENTS.md`: add `study_service.owned_overlap_flag` to the guards enumeration beside the two registered in Task 3.

If `study_service.py` passes 650 lines here, move the flag functions (`_flag_where`, `owned_overlap_flag`, `_flag_reads`, `create_flag`, `set_flag_status`) to `backend/app/services/study_flag_service.py` before committing (the file-size gate caps at 800); the endpoints import them from there and `read_studies` imports `_flag_reads` as `flag_reads` (public name) from it.

- [ ] **Step 4: Run the tests, the gates and regenerate types**

```bash
cd "$WT/backend"
uv run pytest tests/integration/test_study_flags.py tests/integration/test_study_links.py tests/integration/test_study_endpoints.py tests/integration/test_study_schema.py -q -p no:randomly   # all pass
uv run ruff check --fix . && uv run ruff format .
uv run python ../scripts/vulture_baseline.py --baseline .vulture_baseline --exec
cd "$WT" && python3 scripts/fitness/check_scope_guards.py && python3 scripts/fitness/check_response_descriptions.py
backend/.venv/bin/python scripts/fitness/check_file_size.py && (cd backend && uv run pytest tests/unit/scripts -q)
npm run generate:api-types
cd "$WT/backend" && uv run alembic downgrade 0099_screening_ai && uv run alembic current
```

- [ ] **Step 5: Commit**

```bash
git -C "$WT" add backend/app backend/AGENTS.md backend/tests/integration/test_study_flags.py frontend/types/api
git -C "$WT" commit -m "feat(studies): suspected-overlap flags that count nothing"
```

---

### Task 5: Reconciliation, `studies_included`, PRISMA fields, blind and MCP proofs

seat: backend. Depends on: Task 4. Overlaps: `study_service.py`, `schemas/study.py`, `endpoints/studies.py`, `prisma_service.py`, `schemas/prisma.py`, two unit-test files that build `PrismaCountsRead`.

Sibling followed: `endpoints/duplicates.py` for the write and `endpoints/prisma.py` for the read (unchanged route, two new fields).

**Files:**
- Modify: `backend/app/schemas/study.py`, `backend/app/services/study_service.py`, `backend/app/api/v1/endpoints/studies.py`, `backend/app/schemas/prisma.py`, `backend/app/services/prisma_service.py`
- Modify: `backend/tests/unit/test_prisma_endpoint_unit.py` (the `PrismaCountsRead(...)` construction gains `studies_included=None, studies_reconciled_at=None`), `backend/tests/unit/test_prisma_screening_box.py` (the exact field-set assertion near line 63 gains the two names)
- Create: `backend/tests/integration/test_prisma_studies.py`
- Modify (generated): `frontend/types/api/*`

- [ ] **Step 1: Write the failing tests**

`backend/tests/integration/test_prisma_studies.py`:

```python
"""Reconciliation and ``studies_included``: null until the manager verifies, then distinct studies."""

from __future__ import annotations

from datetime import datetime
from uuid import UUID

import pytest
from httpx import AsyncClient, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.project import Project
from app.repositories.project_repository import ProjectRepository
from app.services.prisma_service import prisma_counts
from tests.integration.conftest import SEED
from tests.integration.fixtures.review_scope import ReviewScope, build_review_scope
from tests.integration.helpers.engine_setup import client_as
from tests.integration.helpers.screening_fixtures import add_member, make_screening_article
from tests.integration.helpers.shared_fixtures import make_project
from tests.integration.helpers.study_fixtures import add_flag, add_report, add_study

pytestmark = [pytest.mark.asyncio, pytest.mark.integration]

MANAGER = SEED.primary_profile
OUTSIDER = SEED.outsider_profile


def _put_url(project_id: UUID) -> str:
    return f"/api/v1/projects/{project_id}/reporting/reconciliation"


async def _reconcile(client: AsyncClient, project_id: UUID, reconciled: bool) -> Response:
    return await client.put(_put_url(project_id), json={"reconciled": reconciled})


async def _studies_included(db: AsyncSession, project_id: UUID) -> int | None:
    return (await prisma_counts(db, project_id)).studies_included


async def _settings(db: AsyncSession, project_id: UUID) -> dict:
    project = await db.get(Project, project_id)
    await db.refresh(project)
    return dict(project.settings or {})


async def test_the_figure_is_null_until_the_manager_reconciles(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    study = await add_study(db_session, scope.project_id)
    await add_report(db_session, scope.project_id, study, scope.inclusion_a, role="primary")
    await add_report(db_session, scope.project_id, study, scope.inclusion_b)
    counts = await prisma_counts(db_session, scope.project_id)
    assert counts.studies_included is None
    assert counts.studies_reconciled_at is None


async def test_reconciled_with_no_links_every_included_report_is_its_own_study(
    db_session: AsyncSession,
) -> None:
    scope = await build_review_scope(db_session)
    async with client_as(str(MANAGER), db_session) as client:
        response = await _reconcile(client, scope.project_id, True)
    assert response.status_code == 200, response.text
    body = response.json()["data"]
    assert body["studies_included"] == len(scope.included)
    assert datetime.fromisoformat(body["studies_reconciled_at"])
    counts = await prisma_counts(db_session, scope.project_id)
    assert counts.studies_included == len(scope.included)
    assert counts.studies_reconciled_at is not None


async def test_two_included_reports_of_one_study_count_once(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    study = await add_study(db_session, scope.project_id)
    await add_report(db_session, scope.project_id, study, scope.inclusion_a, role="primary")
    await add_report(db_session, scope.project_id, study, scope.inclusion_b)
    async with client_as(str(MANAGER), db_session) as client:
        await _reconcile(client, scope.project_id, True)
    assert await _studies_included(db_session, scope.project_id) == 1
    assert (await prisma_counts(db_session, scope.project_id)).reports_included == 2


async def test_a_study_is_counted_by_its_included_reports_only(db_session: AsyncSession) -> None:
    """An included report linked to a report that is not included is still one study."""
    scope = await build_review_scope(db_session)
    study = await add_study(db_session, scope.project_id)
    await add_report(db_session, scope.project_id, study, scope.inclusion_a, role="primary")
    await add_report(db_session, scope.project_id, study, scope.full_text_exclusion)
    other = await add_study(db_session, scope.project_id, "Only excluded")
    await add_report(db_session, scope.project_id, other, scope.unresolved)
    async with client_as(str(MANAGER), db_session) as client:
        await _reconcile(client, scope.project_id, True)
    assert await _studies_included(db_session, scope.project_id) == len(scope.included)


async def test_a_removed_duplicate_never_reaches_the_figure(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    study = await add_study(db_session, scope.project_id)
    await add_report(db_session, scope.project_id, study, scope.inclusion_a, role="primary")
    await add_report(db_session, scope.project_id, study, scope.removed_duplicate)
    async with client_as(str(MANAGER), db_session) as client:
        await _reconcile(client, scope.project_id, True)
    assert await _studies_included(db_session, scope.project_id) == len(scope.included)


async def test_a_reversed_link_stops_grouping(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    study = await add_study(db_session, scope.project_id)
    await add_report(db_session, scope.project_id, study, scope.inclusion_a, role="primary")
    await add_report(db_session, scope.project_id, study, scope.inclusion_b, removed=True)
    async with client_as(str(MANAGER), db_session) as client:
        await _reconcile(client, scope.project_id, True)
    assert await _studies_included(db_session, scope.project_id) == 2


async def test_a_confirmed_overlap_flag_never_changes_the_figure(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    await add_flag(db_session, scope.project_id, scope.inclusion_a, scope.inclusion_b, status="confirmed")
    async with client_as(str(MANAGER), db_session) as client:
        await _reconcile(client, scope.project_id, True)
    assert await _studies_included(db_session, scope.project_id) == len(scope.included)


async def test_later_link_changes_do_not_clear_the_verification(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    async with client_as(str(MANAGER), db_session) as client:
        await _reconcile(client, scope.project_id, True)
        verified_at = (await prisma_counts(db_session, scope.project_id)).studies_reconciled_at
        created = await client.post(
            f"/api/v1/projects/{scope.project_id}/studies",
            json={
                "label": "Late link",
                "reports": [
                    {"article_id": str(scope.inclusion_a), "role": "primary", "justification": "Late"},
                    {"article_id": str(scope.inclusion_b), "justification": "Late"},
                ],
            },
        )
    assert created.status_code == 200, created.text
    counts = await prisma_counts(db_session, scope.project_id)
    assert counts.studies_reconciled_at == verified_at
    assert counts.studies_included == 1


async def test_clearing_the_verification_keeps_the_other_reporting_keys(
    db_session: AsyncSession,
) -> None:
    scope = await build_review_scope(db_session)
    await ProjectRepository(db_session).update_settings_key(
        scope.project_id, "reporting", lambda old: {**(old or {}), "other": "kept"}
    )
    async with client_as(str(MANAGER), db_session) as client:
        await _reconcile(client, scope.project_id, True)
        assert "studies_reconciled_at" in (await _settings(db_session, scope.project_id))["reporting"]
        cleared = await _reconcile(client, scope.project_id, False)
    assert cleared.status_code == 200
    assert cleared.json()["data"] == {"studies_reconciled_at": None, "studies_included": None}
    assert (await _settings(db_session, scope.project_id))["reporting"] == {"other": "kept"}
    assert await _studies_included(db_session, scope.project_id) is None


async def test_an_unconfigured_project_reconciles_to_zero(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    await make_screening_article(db_session, project_id, title="Alone")
    async with client_as(str(MANAGER), db_session) as client:
        response = await _reconcile(client, project_id, True)
    assert response.json()["data"]["studies_included"] == 0


@pytest.mark.parametrize("role", ["reviewer", "viewer"])
async def test_only_a_manager_reconciles(db_session: AsyncSession, role: str) -> None:
    scope = await build_review_scope(db_session)
    member = await add_member(db_session, scope.project_id, role)
    async with client_as(str(member), db_session) as client:
        denied = await _reconcile(client, scope.project_id, True)
    async with client_as(str(OUTSIDER), db_session) as client:
        outsider = await _reconcile(client, scope.project_id, True)
    assert (denied.status_code, outsider.status_code) == (403, 403)
    assert await _studies_included(db_session, scope.project_id) is None


async def test_any_member_reads_the_figure_on_the_prisma_endpoint(db_session: AsyncSession) -> None:
    scope: ReviewScope = await build_review_scope(db_session)
    async with client_as(str(MANAGER), db_session) as client:
        await _reconcile(client, scope.project_id, True)
    async with client_as(str(scope.viewer), db_session) as client:
        response = await client.get(f"/api/v1/projects/{scope.project_id}/prisma")
    data = response.json()["data"]
    assert data["studies_included"] == len(scope.included)
    assert data["studies_reconciled_at"] is not None
```

- [ ] **Step 2: Run them and watch them fail**

```bash
cd "$WT/backend" && uv run alembic upgrade head && uv run pytest tests/integration/test_prisma_studies.py -q -p no:randomly
```
Expected: `AttributeError: 'PrismaCountsRead' object has no attribute 'studies_included'` and 404/405 on the PUT.

- [ ] **Step 3: Implement**

`schemas/study.py`:

```python
class ReconciliationWrite(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reconciled: bool


class ReconciliationRead(BaseModel):
    studies_reconciled_at: datetime | None
    studies_included: int | None
```

`study_service.py` (imports: `from collections.abc import Mapping`, `from typing import Any`, `ProjectRepository`, `included_article_ids`, `ReconciliationRead`):

```python
_REPORTING = "reporting"
_RECONCILED_KEY = "studies_reconciled_at"


def _reconciled_at(project_settings: Mapping[str, Any] | None) -> datetime | None:
    raw = ((project_settings or {}).get(_REPORTING) or {}).get(_RECONCILED_KEY)
    return datetime.fromisoformat(raw) if isinstance(raw, str) else None


async def studies_included(
    db: AsyncSession, project_id: UUID, project_settings: Mapping[str, Any] | None
) -> tuple[int | None, datetime | None]:
    """PRISMA ``studies_included`` and when the manager verified the links.

    ``(None, None)`` until ``settings.reporting.studies_reconciled_at`` is set: an included
    report with no link is one study only once the manager vouched that every grouping is
    recorded. Then: included reports with no live link, plus the distinct studies of the
    included reports that have one. The included set is ``included_article_ids``; flags,
    history and reversed links never enter.
    """
    reconciled_at = _reconciled_at(project_settings)
    if reconciled_at is None:
        return None, None
    included = set((await included_article_ids(db, project_id)).ids)
    if not included:
        return 0, reconciled_at
    rows = (
        await db.execute(
            select(StudyReport.article_id, StudyReport.study_id).where(_live_report_where(project_id))
        )
    ).all()
    study_of = {article_id: study_id for article_id, study_id in rows if article_id in included}
    return len(included - study_of.keys()) + len(set(study_of.values())), reconciled_at


async def set_reconciliation(
    db: AsyncSession, project_id: UUID, reconciled: bool
) -> ReconciliationRead:
    """Stamp or clear ``settings.reporting.studies_reconciled_at`` (only that key changes)."""

    def _update(old: Any) -> dict[str, Any]:
        reporting = dict(old or {})
        if reconciled:
            reporting[_RECONCILED_KEY] = datetime.now(UTC).isoformat()
        else:
            reporting.pop(_RECONCILED_KEY, None)
        return reporting

    project = await ProjectRepository(db).update_settings_key(project_id, _REPORTING, _update)
    if project is None:
        raise StudyNotFoundError("Project not found")
    figure, stamped = await studies_included(db, project_id, project.settings)
    return ReconciliationRead(studies_reconciled_at=stamped, studies_included=figure)
```

`endpoints/studies.py`:

```python
@router.put(
    "/projects/{project_id}/reporting/reconciliation",
    responses={
        403: {"description": "Only project managers verify the study links"},
        404: {"description": "Project not found"},
    },
)
@limiter.limit("30/minute")
async def put_reconciliation(
    request: Request,
    project_id: UUID,
    body: ReconciliationWrite,
    db: DbSession,
    user_sub: UUID = Depends(require_project_manager),
) -> ApiResponse[ReconciliationRead]:
    """Verify that every grouping of reports is recorded (or withdraw the verification)."""
    del user_sub  # the dependency is the guard; the stamp is project-level
    try:
        result = await study_service.set_reconciliation(db, project_id, body.reconciled)
    except StudyNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Project not found") from exc
    return ApiResponse.success(result, trace_id=_trace(request))
```

`schemas/prisma.py` (add `from datetime import datetime` if missing) next to `externally_selected_groups`:

```python
    studies_included: int | None = Field(
        description="Distinct studies among the included reports; null until a manager "
        "verifies the study links (settings.reporting.studies_reconciled_at)."
    )
    studies_reconciled_at: datetime | None = Field(
        description="When a manager verified the study links, or null."
    )
```
(no defaults: a caller that forgets them fails loudly, as `externally_selected`).

`prisma_service.py`: add `from app.services import study_service`; before the `return PrismaCountsRead(`:
```python
    studies_figure, studies_verified_at = await study_service.studies_included(
        db, project_id, project_settings
    )
```
and pass `studies_included=studies_figure, studies_reconciled_at=studies_verified_at,` before `**reports`.

Unit tests: in `tests/unit/test_prisma_endpoint_unit.py` add `studies_included=None, studies_reconciled_at=None` to the `PrismaCountsRead(...)` construction (`rg -n "PrismaCountsRead\(" backend/tests` lists every site; fix each), and in `tests/unit/test_prisma_screening_box.py` add `"studies_included"`, `"studies_reconciled_at"` to the exact field-set literal.

- [ ] **Step 4: Run the suites and the gates**

```bash
cd "$WT/backend"
uv run pytest tests/integration/test_prisma_studies.py tests/integration/test_study_flags.py tests/integration/test_study_links.py tests/integration/test_study_endpoints.py tests/integration/test_study_schema.py tests/integration/test_prisma_external.py tests/unit/test_prisma_endpoint_unit.py tests/unit/test_prisma_screening_box.py -q -p no:randomly   # all pass
uv run pytest tests/integration -q -p no:randomly -k "mcp" # the MCP suite: this slice changes nothing it reads; expected: all pass
uv run pytest tests/integration/test_blind_review_isolation.py tests/integration/test_screening_records.py -q -p no:randomly   # expected: all pass
uv run ruff check --fix . && uv run ruff format .
uv run python ../scripts/vulture_baseline.py --baseline .vulture_baseline --exec
cd "$WT" && python3 scripts/fitness/check_scope_guards.py && python3 scripts/fitness/check_response_descriptions.py && python3 scripts/fitness/check_rls_coverage.py
backend/.venv/bin/python scripts/fitness/check_file_size.py && (cd backend && uv run pytest tests/unit/scripts -q)
npm run generate:api-types      # PrismaCountsRead gains studies_included / studies_reconciled_at
cd "$WT/backend" && uv run alembic downgrade 0099_screening_ai && uv run alembic current
```
Then, with the DB at `0099_screening_ai`, `cd "$WT/backend" && uv run pytest tests/unit -q -p no:randomly` (expected: pass; unit tests need no study tables).

- [ ] **Step 5: Commit**

```bash
git -C "$WT" add backend/app backend/tests frontend/types/api
git -C "$WT" commit -m "feat(studies): reconciliation and studies_included on PRISMA"
```

---

### Task 6: Related view: service, key, `useStudies`, `RelatedPublicationsPanel`, third panel view

seat: frontend. Depends on: Task 5 (the committed `frontend/types/api/schema.d.ts` carries `StudiesRead`, `StudyRead`, `StudyReportRead`). Overlaps: Tasks 7 to 9 extend `lib/copy/studies.ts`, `services/studiesService.ts`, `hooks/screening/useStudies.ts`, `lib/studies.ts`, `RelatedPublicationsPanel.tsx` and `test/relatedPublicationsPanel.test.tsx`.

Data path: `RelatedPublicationsPanel -> useStudies -> studiesService.fetchStudies -> apiClient('/api/v1/projects/{id}/studies')`. Read-only in this task: no write control exists yet, so every member sees the same panel.

**Files:**
- Create: `frontend/lib/copy/studies.ts`; modify `frontend/lib/copy/index.ts` (import `studies` beside `external`, register it in the `copy` object); modify `frontend/lib/copy/articles.ts` (`panelViewRelated: 'Related'`)
- Create: `frontend/services/studiesService.ts`, `frontend/hooks/screening/useStudies.ts`, `frontend/lib/studies.ts`, `frontend/components/articles/RelatedPublicationsPanel.tsx`
- Modify: `frontend/lib/query-keys/screening.ts` (`screeningKeys.studies`), `frontend/lib/query-keys/screening.test.ts`
- Modify: `frontend/components/articles/ArticleSidePanel.tsx` (third view `'related'`), `frontend/pages/ProjectView.tsx` (`setArticleView` type and the `view=` parse; find them by the names `setArticleView` and `articleView`, not by line)
- Create: `frontend/lib/studies.test.ts`, `frontend/test/relatedPublicationsPanel.test.tsx`
- Modify: `frontend/test/components/ArticleSidePanel.test.tsx` (the strip assertion lists three buttons and a click on Related reports `onViewChange('related')`)

- [ ] **Step 1: Write the failing tests**

`frontend/lib/studies.test.ts`:

```ts
import {describe, expect, it} from 'vitest';

import {isoDay, liveReports, reversedReports, studyOfArticle} from '@/lib/studies';
import type {StudyRead, StudyReportRead} from '@/services/studiesService';

const report = (articleId: string, over: Partial<StudyReportRead> = {}): StudyReportRead => ({
  article_id: articleId,
  title: `Report ${articleId}`,
  doi: null,
  pmid: null,
  publication_year: null,
  journal_title: null,
  role: 'secondary',
  justification: 'Same trial',
  created_by: 'u1',
  created_by_name: 'Ada',
  created_at: '2026-03-12T10:00:00Z',
  removed_at: null,
  removed_by: null,
  removed_by_name: null,
  ...over,
});

const study = (id: string, reports: StudyReportRead[]): StudyRead => ({
  id,
  label: `Study ${id}`,
  created_by: 'u1',
  created_by_name: 'Ada',
  created_at: '2026-03-12T10:00:00Z',
  reports,
});

describe('studies helpers', () => {
  it('splits a study into live and reversed links', () => {
    const s = study('s1', [report('a'), report('b', {removed_at: '2026-03-13T00:00:00Z', removed_by: 'u1'})]);
    expect(liveReports(s).map((r) => r.article_id)).toEqual(['a']);
    expect(reversedReports(s).map((r) => r.article_id)).toEqual(['b']);
  });

  it('finds the study the article is linked to now', () => {
    const studies = [study('s1', [report('a')]), study('s2', [report('b')])];
    expect(studyOfArticle(studies, 'b')).toEqual({study: studies[1], live: true});
  });

  it('falls back to the study the article was reversed from', () => {
    const studies = [study('s1', [report('a', {removed_at: '2026-03-13T00:00:00Z', removed_by: 'u1'})])];
    expect(studyOfArticle(studies, 'a')).toEqual({study: studies[0], live: false});
  });

  it('is null for an article no study ever held', () => {
    expect(studyOfArticle([study('s1', [report('a')])], 'z')).toBeNull();
  });

  it('prefers the live study over an older reversed one', () => {
    const old = study('s1', [report('a', {removed_at: '2026-03-13T00:00:00Z', removed_by: 'u1'})]);
    const current = study('s2', [report('a')]);
    expect(studyOfArticle([old, current], 'a')?.study.id).toBe('s2');
  });

  it('cuts a timestamp to its day', () => {
    expect(isoDay('2026-03-12T23:59:00Z')).toBe('2026-03-12');
  });
});
```

Add to `frontend/lib/query-keys/screening.test.ts`:

```ts
describe('screeningKeys.studies', () => {
  it('sits under the project prefix', () => {
    expect(screeningKeys.studies('p')).toEqual(['screening', 'project', 'p', 'studies']);
    expect(partialMatchKey(screeningKeys.studies('p'), screeningKeys.project('p'))).toBe(true);
  });
});
```

`frontend/test/relatedPublicationsPanel.test.tsx`:

```tsx
/**
 * The Related view of the article panel: what every member reads about the study an
 * article belongs to, with the history of reversed links.
 */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/services/studiesService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/studiesService')>()),
  fetchStudies: vi.fn(),
}));

import {RelatedPublicationsPanel} from '@/components/articles/RelatedPublicationsPanel';
import {fetchStudies, type StudiesRead} from '@/services/studiesService';

const ok = <T,>(data: T) => ({ok: true as const, data});
const fail = (error: Error) => ({ok: false as const, error});

const LINK = {
  doi: null,
  pmid: null,
  publication_year: 2024,
  journal_title: 'Lancet',
  created_by: 'u1',
  created_by_name: 'Ada Manager',
  created_at: '2026-03-12T10:00:00Z',
  removed_at: null,
  removed_by: null,
  removed_by_name: null,
};

const STUDIES: StudiesRead = {
  overlap_flags: [],
  studies: [
    {
      id: 's1',
      label: 'ACME trial',
      created_by: 'u1',
      created_by_name: 'Ada Manager',
      created_at: '2026-03-12T10:00:00Z',
      reports: [
        {...LINK, article_id: 'a1', title: 'ACME full paper', role: 'primary', justification: 'The full results'},
        {...LINK, article_id: 'a2', title: 'ACME conference abstract', role: 'secondary', justification: 'Same cohort and arms'},
        {
          ...LINK,
          article_id: 'a3',
          title: 'ACME protocol',
          role: 'secondary',
          justification: 'Protocol of the same trial',
          removed_at: '2026-03-14T09:00:00Z',
          removed_by: 'u1',
          removed_by_name: 'Ada Manager',
        },
      ],
    },
  ],
};

function renderPanel(articleId: string) {
  const client = new QueryClient({defaultOptions: {queries: {retry: false, gcTime: 0}}});
  return render(
    <QueryClientProvider client={client}>
      <RelatedPublicationsPanel projectId="p1" articleId={articleId} />
    </QueryClientProvider>,
  );
}

describe('RelatedPublicationsPanel', () => {
  beforeEach(() => vi.clearAllMocks());

  it('shows a busy region while the studies load', () => {
    vi.mocked(fetchStudies).mockReturnValue(new Promise(() => {}));
    renderPanel('a1');
    expect(screen.getByRole('status', {name: 'Loading related publications'})).toHaveAttribute('aria-busy', 'true');
  });

  it('shows the error and retries', async () => {
    vi.mocked(fetchStudies).mockResolvedValueOnce(fail(new Error('boom'))).mockResolvedValueOnce(ok(STUDIES));
    renderPanel('a1');
    expect(await screen.findByText('Could not load related publications')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', {name: 'Try again'}));
    expect(await screen.findByRole('heading', {name: 'ACME trial'})).toBeInTheDocument();
  });

  it('explains the empty state for a report no study holds', async () => {
    vi.mocked(fetchStudies).mockResolvedValue(ok(STUDIES));
    renderPanel('zzz');
    expect(await screen.findByText('Not linked to a study')).toBeInTheDocument();
    expect(screen.getByText(/each keeps its own screening and extraction/)).toBeInTheDocument();
  });

  it('lists the live reports of the study with role, justification and who linked them', async () => {
    vi.mocked(fetchStudies).mockResolvedValue(ok(STUDIES));
    renderPanel('a2');
    const list = await screen.findByRole('list', {name: 'Reports of this study'});
    const items = within(list).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(within(items[0]).getByText('ACME full paper')).toBeInTheDocument();
    expect(within(items[0]).getByText('Primary')).toBeInTheDocument();
    expect(within(items[0]).getByText('The full results')).toBeInTheDocument();
    expect(within(items[1]).getByText('Secondary')).toBeInTheDocument();
    expect(within(items[1]).getByText('This report')).toBeInTheDocument();
    expect(within(items[1]).getByText('Linked by Ada Manager on 2026-03-12')).toBeInTheDocument();
  });

  it('keeps reversed links in a history that names who reversed them', async () => {
    vi.mocked(fetchStudies).mockResolvedValue(ok(STUDIES));
    renderPanel('a1');
    const history = await screen.findByRole('list', {name: 'History'});
    const [entry] = within(history).getAllByRole('listitem');
    expect(within(entry).getByText('ACME protocol')).toBeInTheDocument();
    expect(within(entry).getByText('Reversed by Ada Manager on 2026-03-14')).toBeInTheDocument();
    expect(within(screen.getByRole('list', {name: 'Reports of this study'})).queryByText('ACME protocol')).toBeNull();
  });

  it('says so when no link was ever reversed', async () => {
    const clean: StudiesRead = {
      overlap_flags: [],
      studies: [{...STUDIES.studies[0], reports: STUDIES.studies[0].reports.slice(0, 2)}],
    };
    vi.mocked(fetchStudies).mockResolvedValue(ok(clean));
    renderPanel('a1');
    expect(await screen.findByText('No links were reversed.')).toBeInTheDocument();
  });

  it('shows the history of a study the report was reversed from, under the empty state', async () => {
    vi.mocked(fetchStudies).mockResolvedValue(ok(STUDIES));
    renderPanel('a3');
    expect(await screen.findByText('Not linked to a study')).toBeInTheDocument();
    expect(within(screen.getByRole('list', {name: 'History'})).getByText('ACME protocol')).toBeInTheDocument();
  });

  it('reads the studies of the project it is mounted on', async () => {
    vi.mocked(fetchStudies).mockResolvedValue(ok(STUDIES));
    renderPanel('a1');
    await screen.findByRole('heading', {name: 'ACME trial'});
    expect(fetchStudies).toHaveBeenCalledWith('p1');
  });
});
```

In `frontend/test/components/ArticleSidePanel.test.tsx`: the assertion that lists the strip's buttons becomes `['panelViewDetails', 'panelViewDocument', 'panelViewRelated']` (resolve each through `t('articles', ...)` the way the existing assertion does); add a test that, with an article id, `userEvent.click(screen.getByRole('button', {name: 'Related'}))` calls `onViewChange` with `'related'`, and one that `view="related"` renders the panel (`vi.mock('@/components/articles/RelatedPublicationsPanel', () => ({RelatedPublicationsPanel: () => <div data-testid="related-panel" />}))` at the top of the file, so this suite makes no new request and needs no QueryClient).

- [ ] **Step 2: Run them and watch them fail**

```bash
cd "$WT" && npx vitest run frontend/lib/studies.test.ts frontend/test/relatedPublicationsPanel.test.tsx frontend/lib/query-keys/screening.test.ts frontend/test/components/ArticleSidePanel.test.tsx
```
Expected: import errors for `@/lib/studies`, `@/services/studiesService`, `RelatedPublicationsPanel`; the key and strip tests fail.

- [ ] **Step 3: Implement**

`frontend/lib/copy/studies.ts`:

```ts
/** Copy for related publications: one study, several reports (roadmap spec §5.8). */
export const studies = {
  loadingLabel: 'Loading related publications',
  loadErrorTitle: 'Could not load related publications',
  loadErrorMessage: 'The related publications could not be loaded. Try again.',
  emptyTitle: 'Not linked to a study',
  emptyBody:
    'Reports of one study (an abstract, a protocol, a secondary analysis) can be linked here. Linked reports are not duplicates: each keeps its own screening and extraction.',
  reportsHeading: 'Reports of this study',
  thisReport: 'This report',
  rolePrimary: 'Primary',
  roleSecondary: 'Secondary',
  linkedBy: 'Linked by {{name}} on {{date}}',
  reversedBy: 'Reversed by {{name}} on {{date}}',
  historyHeading: 'History',
  historyEmpty: 'No links were reversed.',
  unknownUser: 'A project member',
  untitled: 'Untitled report',
} as const;
```
Register in `lib/copy/index.ts`: `import {studies} from './studies';` and `studies,` in the `copy` object. `lib/copy/articles.ts`: `panelViewRelated: 'Related',`.

`frontend/lib/query-keys/screening.ts`: next to `externalSelection`, add

```ts
  /** Every study of the project with its links and overlap flags. */
  studies: (projectId: string) => [...screeningKeys.project(projectId), 'studies'] as const,
```

`frontend/services/studiesService.ts`:

```ts
/**
 * Related publications: the project's studies, their links and overlap flags. Every call
 * routes through the typed client and returns `ErrorResult<T>`: never throws across the
 * boundary, never toasts. Writes are manager-only on the server (403 for every other member).
 */

import {apiClient} from '@/integrations/api/client';
import {toResult, type ErrorResult} from '@/lib/error-utils';
import type {components} from '@/types/api/schema';

export type StudiesRead = components['schemas']['StudiesRead'];
export type StudyRead = components['schemas']['StudyRead'];
export type StudyReportRead = components['schemas']['StudyReportRead'];

const base = (projectId: string) => `/api/v1/projects/${projectId}/studies`;

/** Every study with all its links (reversed ones too) and the overlap flags; any project member. */
export function fetchStudies(projectId: string): Promise<ErrorResult<StudiesRead>> {
  return toResult(() => apiClient<StudiesRead>(base(projectId)), 'studiesService.fetchStudies');
}
```

`frontend/hooks/screening/useStudies.ts`:

```ts
/**
 * Related publications. The read sits under `screeningKeys.project`; the writes of Tasks 7 to 9
 * invalidate exactly the studies read and the PRISMA counts (`invalidateStudies`).
 */
import {useQuery} from '@tanstack/react-query';

import {screeningKeys} from '@/lib/query-keys/screening';
import {fetchStudies, type StudiesRead} from '@/services/studiesService';

export function useStudies(projectId: string) {
  return useQuery<StudiesRead, Error>({
    queryKey: screeningKeys.studies(projectId),
    enabled: Boolean(projectId),
    refetchOnMount: 'always',
    queryFn: async () => {
      const result = await fetchStudies(projectId);
      if (!result.ok) throw result.error;
      return result.data;
    },
  });
}
```

`frontend/lib/studies.ts`:

```ts
/** Pure helpers over the studies read; no I/O. */
import type {StudyRead, StudyReportRead} from '@/services/studiesService';

export const liveReports = (study: StudyRead): StudyReportRead[] =>
  study.reports.filter((report) => report.removed_at === null);

export const reversedReports = (study: StudyRead): StudyReportRead[] =>
  study.reports.filter((report) => report.removed_at !== null);

/**
 * The study to show for a report: the one it is linked to now, else the latest one it was
 * reversed from (its history), else null.
 */
export function studyOfArticle(
  studies: StudyRead[],
  articleId: string,
): {study: StudyRead; live: boolean} | null {
  const live = studies.find((study) => liveReports(study).some((report) => report.article_id === articleId));
  if (live) return {study: live, live: true};
  const past = [...studies]
    .reverse()
    .find((study) => reversedReports(study).some((report) => report.article_id === articleId));
  return past ? {study: past, live: false} : null;
}

export const isoDay = (timestamp: string): string => timestamp.slice(0, 10);
```

`frontend/components/articles/RelatedPublicationsPanel.tsx`:

```tsx
/**
 * The Related view of the article panel: the study this report belongs to, its other
 * reports with role and justification, and the history of reversed links. Every project
 * member reads it; the write controls arrive with Tasks 7 and 8.
 */
import {ErrorState} from '@/components/patterns/ErrorState';
import {Badge} from '@/components/ui/badge';
import {Skeleton} from '@/components/ui/skeleton';
import {useStudies} from '@/hooks/screening/useStudies';
import {t} from '@/lib/copy';
import {isoDay, liveReports, reversedReports, studyOfArticle} from '@/lib/studies';
import type {StudyReportRead} from '@/services/studiesService';

const fill = (template: string, values: Record<string, string>) =>
  Object.entries(values).reduce((text, [key, value]) => text.replace(`{{${key}}}`, value), template);

function PanelSkeleton() {
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label={t('studies', 'loadingLabel')}
      className="flex flex-col gap-3 p-4"
    >
      <Skeleton className="h-5 w-40" />
      <Skeleton className="h-16 w-full" />
      <Skeleton className="h-16 w-full" />
    </div>
  );
}

function ReportItem({report, isThis}: {report: StudyReportRead; isThis: boolean}) {
  const who = report.created_by_name ?? t('studies', 'unknownUser');
  return (
    <li className="flex flex-col gap-1 rounded-md border border-border/50 p-3">
      <div className="flex items-start justify-between gap-2">
        <span className="text-[13px] font-medium text-foreground">
          {report.title || t('studies', 'untitled')}
        </span>
        <span className="flex shrink-0 items-center gap-1">
          {isThis && <Badge variant="outline">{t('studies', 'thisReport')}</Badge>}
          <Badge variant={report.role === 'primary' ? 'default' : 'secondary'}>
            {report.role === 'primary' ? t('studies', 'rolePrimary') : t('studies', 'roleSecondary')}
          </Badge>
        </span>
      </div>
      <p className="text-xs text-muted-foreground">
        {[report.journal_title, report.publication_year, report.doi, report.pmid && `PMID ${report.pmid}`]
          .filter(Boolean)
          .join(' · ')}
      </p>
      <p className="text-[13px] text-foreground">{report.justification}</p>
      <p className="text-xs text-muted-foreground">
        {fill(t('studies', 'linkedBy'), {name: who, date: isoDay(report.created_at)})}
      </p>
    </li>
  );
}

export function RelatedPublicationsPanel({projectId, articleId}: {projectId: string; articleId: string}) {
  const query = useStudies(projectId);

  if (query.isPending) return <PanelSkeleton />;
  if (query.isError) {
    return (
      <ErrorState
        title={t('studies', 'loadErrorTitle')}
        message={t('studies', 'loadErrorMessage')}
        onRetry={() => void query.refetch()}
      />
    );
  }

  const found = studyOfArticle(query.data.studies, articleId);
  const history = found ? reversedReports(found.study) : [];

  return (
    <div className="flex h-full min-h-0 flex-col gap-4 overflow-y-auto p-4" data-testid="related-publications">
      {found?.live ? (
        <section className="flex flex-col gap-2">
          <h3 className="text-sm font-medium text-foreground">{found.study.label}</h3>
          <ul aria-label={t('studies', 'reportsHeading')} className="flex flex-col gap-2">
            {liveReports(found.study).map((report) => (
              <ReportItem key={report.article_id} report={report} isThis={report.article_id === articleId} />
            ))}
          </ul>
        </section>
      ) : (
        <div className="flex flex-col gap-1">
          <h3 className="text-sm font-medium text-foreground">{t('studies', 'emptyTitle')}</h3>
          <p className="max-w-sm text-[13px] text-muted-foreground">{t('studies', 'emptyBody')}</p>
        </div>
      )}

      {found && (
        <section className="flex flex-col gap-2">
          <h3 className="text-xs font-medium text-muted-foreground">{t('studies', 'historyHeading')}</h3>
          {history.length === 0 ? (
            <p className="text-[13px] text-muted-foreground">{t('studies', 'historyEmpty')}</p>
          ) : (
            <ul aria-label={t('studies', 'historyHeading')} className="flex flex-col gap-2">
              {history.map((report) => (
                <li key={`${report.article_id}-${report.removed_at}`} className="flex flex-col gap-0.5">
                  <span className="text-[13px] text-foreground">{report.title || t('studies', 'untitled')}</span>
                  <span className="text-xs text-muted-foreground">
                    {fill(t('studies', 'reversedBy'), {
                      name: report.removed_by_name ?? t('studies', 'unknownUser'),
                      date: isoDay(report.removed_at as string),
                    })}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}
```
Two things to adjust while writing it: the test queries `findByRole('heading', {name: 'ACME trial'})`, which the `h3` satisfies; and when the article has no study the section "History" shows only if a past study exists (`found` non-null), which the `a3` test covers. A reversed link's `<li>` shows the reversed report's title, so the history `<ul>` carries `aria-label` equal to its `<h3>`: give the heading `id` and use `aria-labelledby` if the duplicate label trips `getByRole('list', {name: 'History'})` ambiguity (it does not: only the `<ul>` is a list).

`ArticleSidePanel.tsx`: `export type ArticleSidePanelView = 'details' | 'document' | 'related';` add a third `ArticleViewButton` after the document one:

```tsx
          <ArticleViewButton
            active={effectiveView === 'related'}
            onClick={() => {
              if (!documentAvailable) return;
              onViewChange('related');
            }}
            label={t('articles', 'panelViewRelated')}
            disabled={!documentAvailable}
            title={documentAvailable ? undefined : t('articles', 'panelViewDocumentAfterSave')}
            describedById={documentAvailable ? undefined : documentHintId}
          />
```
and replace the body ternary with a three-way: `effectiveView === 'details'` -> `ArticleForm` (unchanged), `effectiveView === 'related'` -> `<RelatedPublicationsPanel projectId={projectId} articleId={effectiveArticleId as string} />`, else the documents body. The existing `{!documentAvailable && <span id={documentHintId} ...>}` already describes both disabled buttons.

`ProjectView.tsx`: `setArticleView = (view: 'details' | 'document' | 'related')` and `view={articleViewFromUrl}` where, once above the return, `const articleViewParam = searchParams.get('articleView'); const articleView = articleViewParam === 'document' || articleViewParam === 'related' ? articleViewParam : 'details';` replaces the inline `searchParams.get('articleView') === 'document' ? ...` expression (the `ArticlesSplitShell` prop type follows `ArticleSidePanelView`).

- [ ] **Step 4: Run the tests and the gates**

```bash
cd "$WT"
npx vitest run frontend/lib/studies.test.ts frontend/test/relatedPublicationsPanel.test.tsx frontend/lib/query-keys/screening.test.ts frontend/test/components   # expected: all pass
npm run typecheck && npm run lint
npx knip --no-tag-hints && npx knip --production --no-tag-hints          # expected: zero findings
python3 scripts/fitness/check_copy_keys.py && python3 scripts/fitness/check_react_query_keys.py && python3 scripts/fitness/check_file_size.py
```
`StudyReportRead`/`StudyRead`/`StudiesRead` are consumed here (panel, helpers, hook); `OverlapFlagRead` is NOT exported yet (Task 8 adds it with its caller). If `check_ui_primitives.py` is part of `npm run lint`, it passes: no raw `<button>`, no icon-sized `Button`.

- [ ] **Step 5: Commit**

```bash
git -C "$WT" add frontend
git -C "$WT" commit -m "feat(studies): related view in the article panel"
```

---

### Task 7: Link a related report: `ReportPicker`, compare, role, justification, write

seat: frontend. Depends on: Task 6. Overlaps: `lib/copy/studies.ts`, `services/studiesService.ts`, `hooks/screening/useStudies.ts`, `lib/studies.ts`, `lib/query-keys/screening.ts`, `RelatedPublicationsPanel.tsx`, `test/relatedPublicationsPanel.test.tsx`.

Data path: `LinkRelatedReportDialog -> useCreateStudy / useLinkReport -> studiesService.postStudy / postStudyReport -> apiClient`. The candidate list is `useLibraryArticlesQuery(projectId)` (the Articles tab's cached list, `articleKeys.library`), so no new request; the panel suite gains the library read via a mock (`@/hooks/shared/useLibraryArticlesQuery`).

**Files:**
- Modify: `frontend/lib/query-keys/screening.ts` (`invalidateStudies`), `frontend/lib/query-keys/screening.test.ts`
- Modify: `frontend/services/studiesService.ts` (`postStudy`, `postStudyReport`, types `StudyCreate`, `StudyReportWrite`), `frontend/hooks/screening/useStudies.ts` (`useCreateStudy`, `useLinkReport`), `frontend/lib/studies.ts` (`searchReports`, `linkedArticleIds`, `primaryOf`), `frontend/lib/studies.test.ts`, `frontend/lib/copy/studies.ts`
- Create: `frontend/components/articles/ReportPicker.tsx`, `frontend/components/articles/LinkRelatedReportDialog.tsx`, `frontend/test/linkRelatedReportDialog.test.tsx`
- Modify: `frontend/components/articles/RelatedPublicationsPanel.tsx` (manager action), `frontend/test/relatedPublicationsPanel.test.tsx` (mock `useProjectMemberRole` and `useLibraryArticlesQuery`)

- [ ] **Step 1: Write the failing tests**

Add to `frontend/lib/query-keys/screening.test.ts`:

```ts
describe('invalidateStudies', () => {
  it('refetches the studies read and the PRISMA counts, and nothing else', async () => {
    const client = new QueryClient();
    const spy = vi.spyOn(client, 'invalidateQueries').mockResolvedValue();
    await invalidateStudies(client, 'p');
    expect(spy.mock.calls.map(([filters]) => filters?.queryKey)).toEqual([
      screeningKeys.studies('p'),
      screeningKeys.prisma('p'),
    ]);
  });
});
```
(import `invalidateStudies`, `vi`).

Add to `frontend/lib/studies.test.ts`:

```ts
import {linkedArticleIds, primaryOf, searchReports} from '@/lib/studies';
import type {Article} from '@/types/article';

const article = (id: string, over: Partial<Article> = {}): Article =>
  ({id, title: `Title ${id}`, doi: null, pmid: null, authors: null, journal_title: null, publication_year: null, ...over}) as Article;

describe('searchReports', () => {
  const library = [
    article('a', {title: 'Deep learning for sepsis', doi: '10.1/abc', authors: ['Smith J']}),
    article('b', {title: 'Sepsis protocol', pmid: '123456'}),
    article('c', {title: 'Unrelated'}),
  ];

  it('matches title, author, DOI and PMID case-insensitively', () => {
    expect(searchReports(library, 'SEPSIS', new Set()).map((a) => a.id)).toEqual(['a', 'b']);
    expect(searchReports(library, 'smith', new Set()).map((a) => a.id)).toEqual(['a']);
    expect(searchReports(library, '10.1/ABC', new Set()).map((a) => a.id)).toEqual(['a']);
    expect(searchReports(library, '123456', new Set()).map((a) => a.id)).toEqual(['b']);
  });

  it('leaves out excluded ids and returns nothing for a blank query', () => {
    expect(searchReports(library, 'sepsis', new Set(['a'])).map((a) => a.id)).toEqual(['b']);
    expect(searchReports(library, '   ', new Set())).toEqual([]);
  });

  it('caps the list', () => {
    const many = Array.from({length: 80}, (_, i) => article(`x${i}`, {title: 'Same title'}));
    expect(searchReports(many, 'same', new Set())).toHaveLength(50);
  });
});

describe('linked ids and primary', () => {
  const studies = [
    study('s1', [report('a', {role: 'primary'}), report('b', {removed_at: '2026-03-13T00:00:00Z', removed_by: 'u1'})]),
  ];
  it('lists the articles with a live link, across studies', () => {
    expect(linkedArticleIds(studies)).toEqual(new Set(['a']));
  });
  it('finds the live primary of a study', () => {
    expect(primaryOf(studies[0])?.article_id).toBe('a');
    expect(primaryOf(study('s2', [report('c')]))).toBeUndefined();
  });
});
```

`frontend/test/linkRelatedReportDialog.test.tsx`:

```tsx
/**
 * Linking a report: search the library, compare identifiers side by side, choose a role,
 * give the justification, and write. A manager-only flow; the server's 409s are explained.
 */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';

import {ApiError} from '@/integrations/api/client';
import {screeningKeys} from '@/lib/query-keys/screening';

vi.mock('@/services/studiesService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/studiesService')>()),
  postStudy: vi.fn(),
  postStudyReport: vi.fn(),
}));
vi.mock('@/hooks/shared/useLibraryArticlesQuery', () => ({useLibraryArticlesQuery: vi.fn()}));

import {LinkRelatedReportDialog} from '@/components/articles/LinkRelatedReportDialog';
import {useLibraryArticlesQuery} from '@/hooks/shared/useLibraryArticlesQuery';
import {postStudy, postStudyReport, type StudyRead} from '@/services/studiesService';

const ok = <T,>(data: T) => ({ok: true as const, data});
const fail = (error: Error) => ({ok: false as const, error});

const ARTICLES = [
  {id: 'a1', title: 'ACME full paper', doi: '10.1/acme', pmid: '111', authors: ['Smith J'], journal_title: 'Lancet', publication_year: 2024},
  {id: 'a2', title: 'ACME conference abstract', doi: null, pmid: '222', authors: ['Smith J'], journal_title: 'ESC', publication_year: 2023},
  {id: 'a3', title: 'Unrelated cohort', doi: null, pmid: null, authors: null, journal_title: null, publication_year: 2020},
  {id: 'a4', title: 'ACME already linked', doi: null, pmid: null, authors: null, journal_title: null, publication_year: 2022},
];

const STUDY: StudyRead = {
  id: 's1',
  label: 'ACME trial',
  created_by: 'u1',
  created_by_name: 'Ada',
  created_at: '2026-03-12T10:00:00Z',
  reports: [
    {
      article_id: 'a1', title: 'ACME full paper', doi: '10.1/acme', pmid: '111', publication_year: 2024,
      journal_title: 'Lancet', role: 'primary', justification: 'Full results', created_by: 'u1',
      created_by_name: 'Ada', created_at: '2026-03-12T10:00:00Z', removed_at: null, removed_by: null, removed_by_name: null,
    },
  ],
}; // fmt: skip

const OTHER_STUDY: StudyRead = {
  ...STUDY,
  id: 's2',
  label: 'Other',
  reports: [{...STUDY.reports[0], article_id: 'a4', title: 'ACME already linked', role: 'secondary'}],
};

function setup(props: Partial<React.ComponentProps<typeof LinkRelatedReportDialog>> = {}) {
  const client = new QueryClient({defaultOptions: {queries: {retry: false, gcTime: 0}}});
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  const onOpenChange = vi.fn();
  render(
    <QueryClientProvider client={client}>
      <LinkRelatedReportDialog
        projectId="p1"
        article={ARTICLES[0] as never}
        study={null}
        allStudies={[OTHER_STUDY]}
        open
        onOpenChange={onOpenChange}
        {...props}
      />
    </QueryClientProvider>,
  );
  return {invalidate, onOpenChange};
}

async function pick(query: string, title: string) {
  await userEvent.type(screen.getByRole('searchbox', {name: 'Search the project reports'}), query);
  await userEvent.click(await screen.findByRole('button', {name: new RegExp(title)}));
}

describe('LinkRelatedReportDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(useLibraryArticlesQuery).mockReturnValue({
      data: ARTICLES,
      isPending: false,
      isError: false,
      refetch: vi.fn(),
    } as never);
  });

  it('asks for a search first and lists nothing', () => {
    setup();
    expect(screen.getByText('Search by title, author, DOI or PMID.')).toBeInTheDocument();
    expect(screen.queryByRole('list', {name: 'Matching reports'})).toBeNull();
  });

  it('lists matches, leaving out this report and reports already in a study', async () => {
    setup();
    await userEvent.type(screen.getByRole('searchbox', {name: 'Search the project reports'}), 'acme');
    const list = await screen.findByRole('list', {name: 'Matching reports'});
    const names = within(list).getAllByRole('button').map((b) => b.textContent);
    expect(names).toHaveLength(1);
    expect(names[0]).toContain('ACME conference abstract');
  });

  it('says so when nothing matches', async () => {
    setup();
    await userEvent.type(screen.getByRole('searchbox', {name: 'Search the project reports'}), 'zzzz');
    expect(await screen.findByText('No report matches this search.')).toBeInTheDocument();
  });

  it('shows a busy state while the library loads and an error with retry when it fails', async () => {
    const refetch = vi.fn();
    vi.mocked(useLibraryArticlesQuery).mockReturnValue({data: undefined, isPending: true, isError: false, refetch} as never);
    const {} = setup();
    expect(screen.getByRole('status', {name: 'Loading project reports'})).toBeInTheDocument();
  });

  it('shows the library error and retries', async () => {
    const refetch = vi.fn();
    vi.mocked(useLibraryArticlesQuery).mockReturnValue({data: undefined, isPending: false, isError: true, refetch} as never);
    setup();
    await userEvent.click(screen.getByRole('button', {name: 'Try again'}));
    expect(refetch).toHaveBeenCalled();
  });

  it('compares the two reports side by side once one is chosen', async () => {
    setup();
    await pick('conference', 'ACME conference abstract');
    const compare = screen.getByRole('table', {name: 'Compare the two reports'});
    expect(within(compare).getByRole('columnheader', {name: 'This report'})).toBeInTheDocument();
    expect(within(compare).getByRole('columnheader', {name: 'Selected report'})).toBeInTheDocument();
    expect(within(compare).getByRole('row', {name: /^PMID 111 222$/})).toBeInTheDocument();
    expect(within(compare).getByRole('row', {name: /^DOI 10.1\/acme/})).toBeInTheDocument();
  });

  it('keeps Link disabled until a report is chosen and the justification is written', async () => {
    setup();
    const link = screen.getByRole('button', {name: 'Link reports'});
    expect(link).toBeDisabled();
    await pick('conference', 'ACME conference abstract');
    expect(link).toBeDisabled();
    await userEvent.type(screen.getByRole('textbox', {name: 'Why are these one study?'}), '   ');
    expect(link).toBeDisabled();
    await userEvent.type(screen.getByRole('textbox', {name: 'Why are these one study?'}), 'Same cohort');
    expect(link).toBeEnabled();
  });

  it('creates a study with both reports, this report primary, then closes and refreshes the studies and PRISMA reads only', async () => {
    vi.mocked(postStudy).mockResolvedValue(ok(STUDY));
    const {invalidate, onOpenChange} = setup();
    await pick('conference', 'ACME conference abstract');
    await userEvent.type(screen.getByRole('textbox', {name: 'Study label'}), 'ACME trial');
    await userEvent.type(screen.getByRole('textbox', {name: 'Why are these one study?'}), 'Same cohort');
    await userEvent.click(screen.getByRole('button', {name: 'Link reports'}));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(postStudy).toHaveBeenCalledWith('p1', {
      label: 'ACME trial',
      reports: [
        {article_id: 'a1', role: 'primary', justification: 'Same cohort'},
        {article_id: 'a2', role: 'secondary', justification: 'Same cohort'},
      ],
    });
    const keys = invalidate.mock.calls.map(([filters]) => filters?.queryKey);
    expect(keys).toEqual(expect.arrayContaining([screeningKeys.studies('p1'), screeningKeys.prisma('p1')]));
    expect(keys).not.toContainEqual(screeningKeys.scope('p1'));
    expect(keys).not.toContainEqual(screeningKeys.records('p1'));
  });

  it('defaults the label to this report title and swaps the primary when the other is chosen primary', async () => {
    vi.mocked(postStudy).mockResolvedValue(ok(STUDY));
    setup();
    await pick('conference', 'ACME conference abstract');
    expect(screen.getByRole('textbox', {name: 'Study label'})).toHaveValue('ACME full paper');
    await userEvent.click(screen.getByRole('combobox', {name: 'Role of the selected report'}));
    await userEvent.click(await screen.findByRole('option', {name: 'Primary'}));
    await userEvent.type(screen.getByRole('textbox', {name: 'Why are these one study?'}), 'Abstract is first');
    await userEvent.click(screen.getByRole('button', {name: 'Link reports'}));
    await waitFor(() => expect(postStudy).toHaveBeenCalled());
    expect(vi.mocked(postStudy).mock.calls[0][1].reports).toEqual([
      {article_id: 'a1', role: 'secondary', justification: 'Abstract is first'},
      {article_id: 'a2', role: 'primary', justification: 'Abstract is first'},
    ]);
  });

  it('adds one report to an existing study with no label field, and offers no second primary', async () => {
    vi.mocked(postStudyReport).mockResolvedValue(ok(STUDY));
    setup({study: STUDY});
    await pick('conference', 'ACME conference abstract');
    expect(screen.queryByRole('textbox', {name: 'Study label'})).toBeNull();
    await userEvent.click(screen.getByRole('combobox', {name: 'Role of the selected report'}));
    expect(screen.queryByRole('option', {name: 'Primary'})).toBeNull();
    await userEvent.keyboard('{Escape}');
    await userEvent.type(screen.getByRole('textbox', {name: 'Why are these one study?'}), 'Abstract');
    await userEvent.click(screen.getByRole('button', {name: 'Link reports'}));
    await waitFor(() => expect(postStudyReport).toHaveBeenCalledWith('p1', 's1', {
      article_id: 'a2',
      role: 'secondary',
      justification: 'Abstract',
    }));
  });

  it('explains a 409 and stays open', async () => {
    vi.mocked(postStudy).mockResolvedValue(
      fail(new ApiError('STUDY_ARTICLE_ALREADY_LINKED', 'x', 409)),
    );
    const {onOpenChange} = setup();
    await pick('conference', 'ACME conference abstract');
    await userEvent.type(screen.getByRole('textbox', {name: 'Why are these one study?'}), 'Same');
    await userEvent.click(screen.getByRole('button', {name: 'Link reports'}));
    expect(await screen.findByRole('alert')).toHaveTextContent('already linked to a study');
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });

  it('disables the form while the write is in flight', async () => {
    let release: (value: ReturnType<typeof ok>) => void = () => {};
    vi.mocked(postStudy).mockReturnValue(new Promise((resolve) => (release = resolve)) as never);
    setup();
    await pick('conference', 'ACME conference abstract');
    await userEvent.type(screen.getByRole('textbox', {name: 'Why are these one study?'}), 'Same');
    await userEvent.click(screen.getByRole('button', {name: 'Link reports'}));
    expect(await screen.findByRole('button', {name: 'Linking…'})).toBeDisabled();
    release(ok(STUDY));
  });
});
```

Edit `frontend/test/relatedPublicationsPanel.test.tsx` (an existing suite gaining mocks): add at the top

```tsx
vi.mock('@/hooks/useProjectMemberRole', () => ({useProjectMemberRole: vi.fn()}));
vi.mock('@/hooks/shared/useLibraryArticlesQuery', () => ({
  useLibraryArticlesQuery: () => ({data: [], isPending: false, isError: false, refetch: vi.fn()}),
}));
import {useProjectMemberRole} from '@/hooks/useProjectMemberRole';
```
a `beforeEach` that returns `{role: 'manager', isManager: true, loading: false}`, and these tests:

```tsx
  it('offers a manager the link action, which opens the dialog', async () => {
    vi.mocked(fetchStudies).mockResolvedValue(ok(STUDIES));
    renderPanel('a1');
    await userEvent.click(await screen.findByRole('button', {name: 'Link a related report'}));
    expect(await screen.findByRole('dialog', {name: 'Link a related report'})).toBeInTheDocument();
  });

  it('offers other members no write action and says who can link', async () => {
    vi.mocked(useProjectMemberRole).mockReturnValue({role: 'reviewer', isManager: false, loading: false});
    vi.mocked(fetchStudies).mockResolvedValue(ok(STUDIES));
    renderPanel('a1');
    await screen.findByRole('heading', {name: 'ACME trial'});
    expect(screen.queryByRole('button', {name: 'Link a related report'})).toBeNull();
    expect(screen.getByText('Only project managers can link reports.')).toBeInTheDocument();
  });

  it('shows no write action while the role loads', async () => {
    vi.mocked(useProjectMemberRole).mockReturnValue({role: null, isManager: false, loading: true});
    vi.mocked(fetchStudies).mockResolvedValue(ok(STUDIES));
    renderPanel('a1');
    await screen.findByRole('heading', {name: 'ACME trial'});
    expect(screen.queryByRole('button', {name: 'Link a related report'})).toBeNull();
  });
```
The panel resolves the current `Article` from the library list for the dialog; the mock returns `[]`, so the dialog's "this report" column must tolerate a missing article (fall back to the study report's title; see the component below), which the first test exercises.

- [ ] **Step 2: Run them and watch them fail**

```bash
cd "$WT" && npx vitest run frontend/lib/studies.test.ts frontend/lib/query-keys/screening.test.ts frontend/test/linkRelatedReportDialog.test.tsx frontend/test/relatedPublicationsPanel.test.tsx
```
Expected: missing exports (`invalidateStudies`, `searchReports`, `postStudy`...) and a missing `LinkRelatedReportDialog`.

- [ ] **Step 3: Implement**

`lib/query-keys/screening.ts`: add `invalidateStudies` beside `invalidateScreening` (read how `invalidateScreening` builds its promise and follow it):

```ts
/**
 * A study link, flag or verification changed: only the studies read and the PRISMA counts
 * refetch. Grouping reports changes no scope id, export preview, record list, article list
 * or Overview figure, so none of those is invalidated.
 */
export function invalidateStudies(queryClient: QueryClient, projectId: string) {
  return Promise.all([
    queryClient.invalidateQueries({queryKey: screeningKeys.studies(projectId)}),
    queryClient.invalidateQueries({queryKey: screeningKeys.prisma(projectId)}),
  ]);
}
```

`services/studiesService.ts` add:

```ts
export type StudyCreate = components['schemas']['StudyCreate'];
export type StudyReportWrite = components['schemas']['StudyReportWrite'];

/** A new study with its first reports, all or none. Manager only. */
export function postStudy(projectId: string, body: StudyCreate): Promise<ErrorResult<StudyRead>> {
  return toResult(
    () => apiClient<StudyRead>(base(projectId), {method: 'POST', body}),
    'studiesService.postStudy',
  );
}

/** Link one more report to a study. Manager only; 409 when it is already linked or the study has a primary. */
export function postStudyReport(
  projectId: string,
  studyId: string,
  body: StudyReportWrite,
): Promise<ErrorResult<StudyRead>> {
  return toResult(
    () => apiClient<StudyRead>(`${base(projectId)}/${studyId}/reports`, {method: 'POST', body}),
    'studiesService.postStudyReport',
  );
}
```

`hooks/screening/useStudies.ts` add (`useMutation`, `useQueryClient`, `ApiError`, `invalidateStudies`):

```ts
export function useCreateStudy(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation<StudyRead, ApiError, StudyCreate>({
    mutationFn: async (body) => {
      const result = await postStudy(projectId, body);
      if (!result.ok) throw result.error;
      return result.data;
    },
    // A refusal means the links moved under the caller: refetch on failure too.
    onSettled: () => invalidateStudies(queryClient, projectId),
  });
}

export function useLinkReport(projectId: string, studyId: string) {
  const queryClient = useQueryClient();
  return useMutation<StudyRead, ApiError, StudyReportWrite>({
    mutationFn: async (body) => {
      const result = await postStudyReport(projectId, studyId, body);
      if (!result.ok) throw result.error;
      return result.data;
    },
    onSettled: () => invalidateStudies(queryClient, projectId),
  });
}
```

`lib/studies.ts` add:

```ts
import type {Article} from '@/types/article';

export const MAX_SEARCH_RESULTS = 50;

/** Client-side candidate search over the cached library: title, authors, DOI, PMID. */
export function searchReports(articles: Article[], query: string, excludeIds: Set<string>): Article[] {
  const needle = query.trim().toLowerCase();
  if (needle === '') return [];
  const matches = (article: Article) =>
    [article.title, article.doi, article.pmid, ...(article.authors ?? [])].some((field) =>
      field?.toLowerCase().includes(needle),
    );
  return articles.filter((article) => !excludeIds.has(article.id) && matches(article)).slice(0, MAX_SEARCH_RESULTS);
}

/** Articles with a live link in any study (the server refuses a second one). */
export function linkedArticleIds(studies: StudyRead[]): Set<string> {
  return new Set(studies.flatMap((study) => liveReports(study).map((report) => report.article_id)));
}

export const primaryOf = (study: StudyRead): StudyReportRead | undefined =>
  liveReports(study).find((report) => report.role === 'primary');
```
(`MAX_SEARCH_RESULTS` stays unexported if no other module reads it: make it a plain `const`.)

`lib/copy/studies.ts` add:

```ts
  linkAction: 'Link a related report',
  linkDialogTitle: 'Link a related report',
  linkDialogDescription:
    'Choose another report of the same study. Both stay in screening and extraction as they are; this only records that they belong together.',
  managersOnly: 'Only project managers can link reports.',
  searchLabel: 'Search the project reports',
  searchHint: 'Search by title, author, DOI or PMID.',
  noMatch: 'No report matches this search.',
  matchesLabel: 'Matching reports',
  libraryLoading: 'Loading project reports',
  libraryErrorTitle: 'Could not load the project reports',
  libraryErrorMessage: 'The report list could not be loaded. Try again.',
  compareLabel: 'Compare the two reports',
  compareThis: 'This report',
  compareSelected: 'Selected report',
  fieldTitle: 'Title',
  fieldAuthors: 'Authors',
  fieldYear: 'Year',
  fieldJournal: 'Journal',
  fieldDoi: 'DOI',
  fieldPmid: 'PMID',
  labelLabel: 'Study label',
  roleLabel: 'Role of the selected report',
  justificationLabel: 'Why are these one study?',
  justificationHint: 'Recorded with the link and shown to every member.',
  confirmLink: 'Link reports',
  linking: 'Linking…',
  cancel: 'Cancel',
  errorAlreadyLinked: 'A report is already linked to a study. Reverse that link first.',
  errorPrimaryExists: 'This study already has a primary report. Reverse it first, or link this one as secondary.',
  errorGeneric: 'The reports could not be linked. Try again.',
```
(copy keys read by the dialog and picker in this task; the keys of Tasks 8 and 9 arrive with their tasks.)

`components/articles/ReportPicker.tsx` (shared with the flag dialog of Task 8):

```tsx
/**
 * Search the project's reports (the cached library list) and pick one. Loading, error,
 * no-match and the prompt are all states; nothing is listed before the user types.
 */
import {useState} from 'react';

import {ErrorState} from '@/components/patterns/ErrorState';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {Skeleton} from '@/components/ui/skeleton';
import {useLibraryArticlesQuery} from '@/hooks/shared/useLibraryArticlesQuery';
import {t} from '@/lib/copy';
import {searchReports} from '@/lib/studies';
import type {Article} from '@/types/article';

interface ReportPickerProps {
  projectId: string;
  excludeIds: Set<string>;
  selectedId: string | null;
  onSelect: (article: Article) => void;
}

export function ReportPicker({projectId, excludeIds, selectedId, onSelect}: ReportPickerProps) {
  const library = useLibraryArticlesQuery(projectId);
  const [query, setQuery] = useState('');

  if (library.isPending) {
    return (
      <div role="status" aria-busy="true" aria-label={t('studies', 'libraryLoading')} className="flex flex-col gap-2">
        <Skeleton className="h-9 w-full" />
        <Skeleton className="h-9 w-full" />
      </div>
    );
  }
  if (library.isError) {
    return (
      <ErrorState
        title={t('studies', 'libraryErrorTitle')}
        message={t('studies', 'libraryErrorMessage')}
        onRetry={() => void library.refetch()}
      />
    );
  }

  const matches = searchReports(library.data, query, excludeIds);
  const typed = query.trim() !== '';
  return (
    <div className="flex flex-col gap-2">
      <Input
        type="search"
        aria-label={t('studies', 'searchLabel')}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      {!typed && <p className="text-[13px] text-muted-foreground">{t('studies', 'searchHint')}</p>}
      {typed && matches.length === 0 && (
        <p className="text-[13px] text-muted-foreground">{t('studies', 'noMatch')}</p>
      )}
      {matches.length > 0 && (
        <ul aria-label={t('studies', 'matchesLabel')} className="flex max-h-48 flex-col gap-1 overflow-y-auto">
          {matches.map((article) => (
            <li key={article.id}>
              <Button
                type="button"
                variant={article.id === selectedId ? 'secondary' : 'ghost'}
                className="h-auto w-full justify-start whitespace-normal py-2 text-left"
                aria-pressed={article.id === selectedId}
                onClick={() => onSelect(article)}
              >
                {article.title || t('studies', 'untitled')}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
```

`components/articles/LinkRelatedReportDialog.tsx`:

```tsx
/**
 * Link a related report: choose it from the project's reports, compare the identifiers
 * side by side, set its role, give the justification, write. Managers only (the panel
 * mounts it for a manager; the server answers 403 to anyone else).
 *
 * A report with no study yet starts one with both reports: the report this panel is on
 * takes the role the chosen one does not. A report with a study adds to it, and cannot be
 * made a second primary.
 */
import {useState} from 'react';

import {ReportPicker} from '@/components/articles/ReportPicker';
import {Button} from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {Input} from '@/components/ui/input';
import {Label} from '@/components/ui/label';
import {Select, SelectContent, SelectItem, SelectTrigger, SelectValue} from '@/components/ui/select';
import {Textarea} from '@/components/ui/textarea';
import {useCreateStudy, useLinkReport} from '@/hooks/screening/useStudies';
import {ApiError} from '@/integrations/api/client';
import {t} from '@/lib/copy';
import {linkedArticleIds, primaryOf} from '@/lib/studies';
import type {StudyRead} from '@/services/studiesService';
import type {Article} from '@/types/article';

type Role = 'primary' | 'secondary';

const ERRORS: Record<string, 'errorAlreadyLinked' | 'errorPrimaryExists'> = {
  STUDY_ARTICLE_ALREADY_LINKED: 'errorAlreadyLinked',
  STUDY_PRIMARY_EXISTS: 'errorPrimaryExists',
};

interface Props {
  projectId: string;
  /** The report whose panel this is. */
  article: Article;
  /** Its study, or null when it has none yet. */
  study: StudyRead | null;
  /** Every study of the project: reports already linked anywhere are not offered. */
  allStudies: StudyRead[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

const FIELDS: {key: 'fieldTitle' | 'fieldAuthors' | 'fieldYear' | 'fieldJournal' | 'fieldDoi' | 'fieldPmid'; read: (a: Article) => string}[] = [
  {key: 'fieldTitle', read: (a) => a.title ?? ''},
  {key: 'fieldAuthors', read: (a) => (a.authors ?? []).join('; ')},
  {key: 'fieldYear', read: (a) => (a.publication_year ? String(a.publication_year) : '')},
  {key: 'fieldJournal', read: (a) => a.journal_title ?? ''},
  {key: 'fieldDoi', read: (a) => a.doi ?? ''},
  {key: 'fieldPmid', read: (a) => a.pmid ?? ''},
];

export function LinkRelatedReportDialog({projectId, article, study, allStudies, open, onOpenChange}: Props) {
  const create = useCreateStudy(projectId);
  const add = useLinkReport(projectId, study?.id ?? '');
  const [selected, setSelected] = useState<Article | null>(null);
  const [role, setRole] = useState<Role>('secondary');
  const [justification, setJustification] = useState('');
  const [label, setLabel] = useState<string | null>(null);
  const [errorKey, setErrorKey] = useState<'errorAlreadyLinked' | 'errorPrimaryExists' | 'errorGeneric' | null>(null);

  const pending = create.isPending || add.isPending;
  const hasPrimary = study ? primaryOf(study) !== undefined : false;
  const excluded = linkedArticleIds(allStudies).add(article.id);
  const effectiveLabel = (label ?? article.title ?? '').trim();
  const ready =
    selected !== null && justification.trim() !== '' && (study !== null || effectiveLabel !== '') && !pending;

  const onResult = {
    onSuccess: () => onOpenChange(false),
    onError: (error: Error) => {
      const code = error instanceof ApiError ? error.code : '';
      setErrorKey(ERRORS[code] ?? 'errorGeneric');
    },
  };

  const submit = () => {
    if (!selected) return;
    setErrorKey(null);
    const text = justification.trim();
    if (study) {
      add.mutate({article_id: selected.id, role, justification: text}, onResult);
      return;
    }
    const thisRole: Role = role === 'primary' ? 'secondary' : 'primary';
    create.mutate(
      {
        label: effectiveLabel,
        reports: [
          {article_id: article.id, role: thisRole, justification: text},
          {article_id: selected.id, role, justification: text},
        ],
      },
      onResult,
    );
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !pending && onOpenChange(next)}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>{t('studies', 'linkDialogTitle')}</DialogTitle>
          <DialogDescription>{t('studies', 'linkDialogDescription')}</DialogDescription>
        </DialogHeader>

        <ReportPicker
          projectId={projectId}
          excludeIds={excluded}
          selectedId={selected?.id ?? null}
          onSelect={(next) => {
            setSelected(next);
            setErrorKey(null);
          }}
        />

        {selected && (
          <div className="flex flex-col gap-3">
            <table aria-label={t('studies', 'compareLabel')} className="w-full text-[13px]">
              <thead>
                <tr className="text-left text-xs text-muted-foreground">
                  <td />
                  <th scope="col" className="font-medium">{t('studies', 'compareThis')}</th>
                  <th scope="col" className="font-medium">{t('studies', 'compareSelected')}</th>
                </tr>
              </thead>
              <tbody>
                {FIELDS.map(({key, read}) => (
                  <tr key={key} className="border-t border-border/30 align-top">
                    <th scope="row" className="py-1 pr-2 text-left font-normal text-muted-foreground">
                      {t('studies', key)}
                    </th>
                    <td className="py-1 pr-2">{read(article)}</td>
                    <td className="py-1">{read(selected)}</td>
                  </tr>
                ))}
              </tbody>
            </table>

            {!study && (
              <div className="flex flex-col gap-1">
                <Label htmlFor="study-label">{t('studies', 'labelLabel')}</Label>
                <Input
                  id="study-label"
                  value={label ?? article.title ?? ''}
                  maxLength={200}
                  onChange={(event) => setLabel(event.target.value)}
                />
              </div>
            )}

            <div className="flex flex-col gap-1">
              <Label htmlFor="study-role">{t('studies', 'roleLabel')}</Label>
              <Select value={role} onValueChange={(next) => setRole(next as Role)}>
                <SelectTrigger id="study-role" aria-label={t('studies', 'roleLabel')}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {!hasPrimary && <SelectItem value="primary">{t('studies', 'rolePrimary')}</SelectItem>}
                  <SelectItem value="secondary">{t('studies', 'roleSecondary')}</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="flex flex-col gap-1">
              <Label htmlFor="study-justification">{t('studies', 'justificationLabel')}</Label>
              <Textarea
                id="study-justification"
                value={justification}
                maxLength={2000}
                onChange={(event) => setJustification(event.target.value)}
              />
              <p className="text-xs text-muted-foreground">{t('studies', 'justificationHint')}</p>
            </div>
          </div>
        )}

        {errorKey && (
          <p role="alert" className="text-[13px] text-destructive">
            {t('studies', errorKey)}
          </p>
        )}

        <DialogFooter>
          <Button type="button" variant="outline" disabled={pending} onClick={() => onOpenChange(false)}>
            {t('studies', 'cancel')}
          </Button>
          <Button type="button" disabled={!ready} onClick={submit}>
            {pending ? t('studies', 'linking') : t('studies', 'confirmLink')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
```
The component stays under the React Compiler rules (no `try/finally`; the mutations' callbacks carry the IO result). The dialog resets by remount: the panel renders it only while open (`{open && <LinkRelatedReportDialog ... />}`), so a closed dialog holds no stale selection.

`RelatedPublicationsPanel.tsx`: add `useProjectMemberRole`, `useLibraryArticlesQuery`, a `useState` for the dialog above the early returns (hooks first), and under the header a manager action:

```tsx
  const {isManager, loading: roleLoading} = useProjectMemberRole(projectId);
  const library = useLibraryArticlesQuery(projectId);
  const [linking, setLinking] = useState(false);
  ...
  const current = library.data?.find((article) => article.id === articleId);
  ...
      {isManager ? (
        <Button type="button" variant="outline" size="sm" className="self-start" onClick={() => setLinking(true)}>
          {t('studies', 'linkAction')}
        </Button>
      ) : (
        !roleLoading && <p className="text-xs text-muted-foreground">{t('studies', 'managersOnly')}</p>
      )}
      {linking && (
        <LinkRelatedReportDialog
          projectId={projectId}
          article={current ?? ({id: articleId, title: found?.study.reports.find((r) => r.article_id === articleId)?.title ?? ''} as Article)}
          study={found?.live ? found.study : null}
          allStudies={query.data.studies}
          open
          onOpenChange={setLinking}
        />
      )}
```
`useProjectMemberRole` needs `useAuth`; the panel is mounted under the app providers already (the Articles tab). The hook calls sit above the `isPending`/`isError` early returns.

- [ ] **Step 4: Run the tests and the gates**

```bash
cd "$WT"
npx vitest run frontend/lib frontend/test/linkRelatedReportDialog.test.tsx frontend/test/relatedPublicationsPanel.test.tsx frontend/test/components   # all pass
npm run typecheck && npm run lint
npx knip --no-tag-hints && npx knip --production --no-tag-hints
python3 scripts/fitness/check_copy_keys.py && python3 scripts/fitness/check_react_query_keys.py && python3 scripts/fitness/check_file_size.py
```
Suites that gain a request or a mock in this task: `test/relatedPublicationsPanel.test.tsx` (mocks `useProjectMemberRole` and `useLibraryArticlesQuery`) and the new `test/linkRelatedReportDialog.test.tsx`. No other existing suite mounts the panel (`ArticleSidePanel.test.tsx` mocks it).

- [ ] **Step 5: Commit**

```bash
git -C "$WT" add frontend
git -C "$WT" commit -m "feat(studies): link a related report from the article panel"
```

---

### Task 8: Reverse a link, overlap flags section

seat: frontend. Depends on: Task 7. Overlaps: `lib/copy/studies.ts`, `services/studiesService.ts`, `hooks/screening/useStudies.ts`, `RelatedPublicationsPanel.tsx`, `test/relatedPublicationsPanel.test.tsx`.

**Files:**
- Modify: `frontend/services/studiesService.ts` (`deleteStudyReport`, `postOverlapFlag`, `patchOverlapFlag`, types `OverlapFlagRead`), `frontend/hooks/screening/useStudies.ts` (`useReverseReport`, `useCreateFlag`, `useSetFlagStatus`), `frontend/lib/studies.ts` (`flagsOfArticle`), `frontend/lib/studies.test.ts`, `frontend/lib/copy/studies.ts`
- Create: `frontend/components/articles/ReverseLinkDialog.tsx`, `frontend/components/articles/OverlapFlagsSection.tsx`, `frontend/components/articles/FlagOverlapDialog.tsx`, `frontend/test/studyReverseAndFlags.test.tsx`
- Modify: `frontend/components/articles/RelatedPublicationsPanel.tsx`, `frontend/test/relatedPublicationsPanel.test.tsx` (the fixture's `overlap_flags: []` stays; no request added)

- [ ] **Step 1: Write the failing tests**

`frontend/test/studyReverseAndFlags.test.tsx`:

```tsx
/**
 * Reversing a link (confirmed, history kept) and the overlap flags of a report:
 * a manager flags and decides, every other member reads.
 */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';

import {ApiError} from '@/integrations/api/client';
import {screeningKeys} from '@/lib/query-keys/screening';

vi.mock('@/services/studiesService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/studiesService')>()),
  fetchStudies: vi.fn(),
  deleteStudyReport: vi.fn(),
  postOverlapFlag: vi.fn(),
  patchOverlapFlag: vi.fn(),
}));
vi.mock('@/hooks/useProjectMemberRole', () => ({useProjectMemberRole: vi.fn()}));
vi.mock('@/hooks/shared/useLibraryArticlesQuery', () => ({
  useLibraryArticlesQuery: () => ({
    data: [
      {id: 'a1', title: 'ACME full paper', doi: null, pmid: null, authors: null, journal_title: null, publication_year: 2024},
      {id: 'a9', title: 'Cohort twin paper', doi: null, pmid: null, authors: null, journal_title: null, publication_year: 2023},
    ],
    isPending: false,
    isError: false,
    refetch: vi.fn(),
  }),
}));

import {RelatedPublicationsPanel} from '@/components/articles/RelatedPublicationsPanel';
import {useProjectMemberRole} from '@/hooks/useProjectMemberRole';
import {
  deleteStudyReport,
  fetchStudies,
  patchOverlapFlag,
  postOverlapFlag,
  type StudiesRead,
} from '@/services/studiesService';

const ok = <T,>(data: T) => ({ok: true as const, data});
const fail = (error: Error) => ({ok: false as const, error});

const LINK = {
  doi: null, pmid: null, publication_year: 2024, journal_title: null, created_by: 'u1',
  created_by_name: 'Ada', created_at: '2026-03-12T10:00:00Z', removed_at: null, removed_by: null, removed_by_name: null,
}; // fmt: skip

const FLAG = {
  id: 'f1', article_a: 'a1', article_b: 'a9', title_a: 'ACME full paper', title_b: 'Cohort twin paper',
  reason: 'Same registry cohort', status: 'open' as const, created_by: 'u1', created_by_name: 'Ada',
  created_at: '2026-03-12T10:00:00Z', decided_by: null, decided_by_name: null, decided_at: null,
}; // fmt: skip

const STUDIES: StudiesRead = {
  overlap_flags: [FLAG],
  studies: [
    {
      id: 's1', label: 'ACME trial', created_by: 'u1', created_by_name: 'Ada', created_at: '2026-03-12T10:00:00Z',
      reports: [
        {...LINK, article_id: 'a1', title: 'ACME full paper', role: 'primary', justification: 'Full'},
        {...LINK, article_id: 'a2', title: 'ACME abstract', role: 'secondary', justification: 'Abstract'},
      ],
    },
  ],
}; // fmt: skip

function setup(role: 'manager' | 'reviewer' = 'manager', articleId = 'a1') {
  vi.mocked(useProjectMemberRole).mockReturnValue({role, isManager: role === 'manager', loading: false});
  vi.mocked(fetchStudies).mockResolvedValue(ok(STUDIES));
  const client = new QueryClient({defaultOptions: {queries: {retry: false, gcTime: 0}}});
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  render(
    <QueryClientProvider client={client}>
      <RelatedPublicationsPanel projectId="p1" articleId={articleId} />
    </QueryClientProvider>,
  );
  return {invalidate};
}

describe('reversing a link', () => {
  beforeEach(() => vi.clearAllMocks());

  it('asks first, keeps the report in the project, then reverses and refreshes studies and PRISMA', async () => {
    vi.mocked(deleteStudyReport).mockResolvedValue(ok(STUDIES.studies[0]));
    const {invalidate} = setup();
    await userEvent.click(await screen.findByRole('button', {name: 'Reverse link of ACME abstract'}));
    const confirm = await screen.findByRole('alertdialog');
    expect(within(confirm).getByText(/stays in the project and keeps its screening and extraction/)).toBeInTheDocument();
    expect(deleteStudyReport).not.toHaveBeenCalled();
    await userEvent.click(within(confirm).getByRole('button', {name: 'Reverse link'}));
    await waitFor(() => expect(deleteStudyReport).toHaveBeenCalledWith('p1', 's1', 'a2'));
    const keys = invalidate.mock.calls.map(([f]) => f?.queryKey);
    expect(keys).toEqual(expect.arrayContaining([screeningKeys.studies('p1'), screeningKeys.prisma('p1')]));
    expect(keys).not.toContainEqual(screeningKeys.scope('p1'));
  });

  it('cancelling writes nothing', async () => {
    setup();
    await userEvent.click(await screen.findByRole('button', {name: 'Reverse link of ACME abstract'}));
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', {name: 'Cancel'}));
    expect(deleteStudyReport).not.toHaveBeenCalled();
  });

  it('shows the refusal and stays open', async () => {
    vi.mocked(deleteStudyReport).mockResolvedValue(fail(new ApiError('NOT_FOUND', 'x', 404)));
    setup();
    await userEvent.click(await screen.findByRole('button', {name: 'Reverse link of ACME abstract'}));
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', {name: 'Reverse link'}));
    expect(await screen.findByRole('alert')).toHaveTextContent('could not be reversed');
  });

  it('is not offered to a member who is not a manager', async () => {
    setup('reviewer');
    await screen.findByRole('heading', {name: 'ACME trial'});
    expect(screen.queryByRole('button', {name: /Reverse link of/})).toBeNull();
  });
});

describe('overlap flags', () => {
  beforeEach(() => vi.clearAllMocks());

  it('lists the flags of this report with the other report, the reason and the status', async () => {
    setup('reviewer');
    const list = await screen.findByRole('list', {name: 'Suspected overlaps'});
    const item = within(list).getByRole('listitem');
    expect(within(item).getByText('Cohort twin paper')).toBeInTheDocument();
    expect(within(item).getByText('Same registry cohort')).toBeInTheDocument();
    expect(within(item).getByText('Open')).toBeInTheDocument();
    expect(screen.queryByRole('combobox', {name: /Status of/})).toBeNull();
  });

  it('says so when this report has no flag', async () => {
    setup('manager', 'a2');
    expect(await screen.findByText('No suspected overlaps.')).toBeInTheDocument();
  });

  it('lets a manager decide a flag', async () => {
    vi.mocked(patchOverlapFlag).mockResolvedValue(ok({...FLAG, status: 'confirmed'}));
    setup();
    await userEvent.click(await screen.findByRole('combobox', {name: 'Status of the overlap with Cohort twin paper'}));
    await userEvent.click(await screen.findByRole('option', {name: 'Confirmed'}));
    await waitFor(() => expect(patchOverlapFlag).toHaveBeenCalledWith('p1', 'f1', {status: 'confirmed'}));
  });

  it('lets a manager flag another report with a reason', async () => {
    vi.mocked(postOverlapFlag).mockResolvedValue(ok({...FLAG, id: 'f2'}));
    const {invalidate} = setup('manager', 'a2');
    await userEvent.click(await screen.findByRole('button', {name: 'Flag suspected overlap'}));
    const dialog = await screen.findByRole('dialog', {name: 'Flag suspected overlap'});
    await userEvent.type(within(dialog).getByRole('searchbox', {name: 'Search the project reports'}), 'twin');
    await userEvent.click(await within(dialog).findByRole('button', {name: /Cohort twin paper/}));
    const confirm = within(dialog).getByRole('button', {name: 'Flag overlap'});
    expect(confirm).toBeDisabled();
    await userEvent.type(within(dialog).getByRole('textbox', {name: 'Why do these reports overlap?'}), 'Same cohort');
    await userEvent.click(confirm);
    await waitFor(() =>
      expect(postOverlapFlag).toHaveBeenCalledWith('p1', {article_a: 'a2', article_b: 'a9', reason: 'Same cohort'}),
    );
    expect(invalidate.mock.calls.map(([f]) => f?.queryKey)).toContainEqual(screeningKeys.studies('p1'));
  });

  it('explains a flag that already exists', async () => {
    vi.mocked(postOverlapFlag).mockResolvedValue(fail(new ApiError('STUDY_FLAG_EXISTS', 'x', 409)));
    setup('manager', 'a2');
    await userEvent.click(await screen.findByRole('button', {name: 'Flag suspected overlap'}));
    const dialog = await screen.findByRole('dialog');
    await userEvent.type(within(dialog).getByRole('searchbox', {name: 'Search the project reports'}), 'twin');
    await userEvent.click(await within(dialog).findByRole('button', {name: /Cohort twin paper/}));
    await userEvent.type(within(dialog).getByRole('textbox', {name: 'Why do these reports overlap?'}), 'Same');
    await userEvent.click(within(dialog).getByRole('button', {name: 'Flag overlap'}));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('already flagged');
  });

  it('offers no flag action to a reviewer', async () => {
    setup('reviewer', 'a2');
    await screen.findByText('No suspected overlaps.');
    expect(screen.queryByRole('button', {name: 'Flag suspected overlap'})).toBeNull();
  });
});
```

Add to `frontend/lib/studies.test.ts`:

```ts
import {flagsOfArticle} from '@/lib/studies';

describe('flagsOfArticle', () => {
  const flag = (id: string, a: string, b: string) => ({id, article_a: a, article_b: b}) as never;
  it('keeps the flags that name the article on either side', () => {
    const flags = [flag('1', 'a', 'b'), flag('2', 'c', 'a'), flag('3', 'c', 'd')];
    expect(flagsOfArticle(flags, 'a').map((f) => f.id)).toEqual(['1', '2']);
  });
});
```

- [ ] **Step 2: Run them and watch them fail**

```bash
cd "$WT" && npx vitest run frontend/test/studyReverseAndFlags.test.tsx frontend/lib/studies.test.ts
```
Expected: missing exports and elements.

- [ ] **Step 3: Implement**

`services/studiesService.ts` add:

```ts
export type OverlapFlagRead = components['schemas']['OverlapFlagRead'];
export type OverlapFlagCreate = components['schemas']['OverlapFlagCreate'];
export type OverlapFlagStatusWrite = components['schemas']['OverlapFlagStatusWrite'];

/** Reverse a link: the row stays in the history with who reversed it. Manager only. */
export function deleteStudyReport(
  projectId: string,
  studyId: string,
  articleId: string,
): Promise<ErrorResult<StudyRead>> {
  return toResult(
    () => apiClient<StudyRead>(`${base(projectId)}/${studyId}/reports/${articleId}`, {method: 'DELETE'}),
    'studiesService.deleteStudyReport',
  );
}

const flagsBase = (projectId: string) => `/api/v1/projects/${projectId}/study-overlap-flags`;

export function postOverlapFlag(projectId: string, body: OverlapFlagCreate): Promise<ErrorResult<OverlapFlagRead>> {
  return toResult(
    () => apiClient<OverlapFlagRead>(flagsBase(projectId), {method: 'POST', body}),
    'studiesService.postOverlapFlag',
  );
}

export function patchOverlapFlag(
  projectId: string,
  flagId: string,
  body: OverlapFlagStatusWrite,
): Promise<ErrorResult<OverlapFlagRead>> {
  return toResult(
    () => apiClient<OverlapFlagRead>(`${flagsBase(projectId)}/${flagId}`, {method: 'PATCH', body}),
    'studiesService.patchOverlapFlag',
  );
}
```
(Export `OverlapFlagCreate` and `OverlapFlagStatusWrite` only if the hooks name them in type arguments; they do, below.)

`hooks/screening/useStudies.ts` add `useReverseReport(projectId)` (`useMutation<StudyRead, ApiError, {studyId: string; articleId: string}>`), `useCreateFlag(projectId)` (`useMutation<OverlapFlagRead, ApiError, OverlapFlagCreate>`) and `useSetFlagStatus(projectId)` (`useMutation<OverlapFlagRead, ApiError, {flagId: string; status: OverlapFlagStatusWrite['status']}>`); each throws `result.error` when `!result.ok` and runs `onSettled: () => invalidateStudies(queryClient, projectId)`, exactly as `useCreateStudy`.

`lib/studies.ts` add `export const flagsOfArticle = (flags: OverlapFlagRead[], articleId: string) => flags.filter((flag) => flag.article_a === articleId || flag.article_b === articleId);`.

`lib/copy/studies.ts` add:

```ts
  reverseAction: 'Reverse link of {{title}}',
  reverseTitle: 'Reverse this link?',
  reverseBody:
    'The report stays in the project and keeps its screening and extraction. The link is kept in the history with your name.',
  reverseConfirm: 'Reverse link',
  reversing: 'Reversing…',
  errorReverse: 'The link could not be reversed. Try again.',
  flagsHeading: 'Suspected overlaps',
  flagsEmpty: 'No suspected overlaps.',
  flagsNote: 'A flag records a suspected shared dataset. It merges and counts nothing.',
  flagAction: 'Flag suspected overlap',
  flagDialogTitle: 'Flag suspected overlap',
  flagDialogDescription: 'Choose the report that may share a dataset with this one.',
  flagReasonLabel: 'Why do these reports overlap?',
  flagConfirm: 'Flag overlap',
  flagging: 'Flagging…',
  flagStatusLabel: 'Status of the overlap with {{title}}',
  statusOpen: 'Open',
  statusDismissed: 'Dismissed',
  statusConfirmed: 'Confirmed',
  errorFlagExists: 'These two reports are already flagged.',
  errorFlagGeneric: 'The overlap could not be saved. Try again.',
```

`components/articles/ReverseLinkDialog.tsx`: an `AlertDialog` (`@/components/ui/alert-dialog`: AlertDialog, AlertDialogContent, AlertDialogHeader, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter, AlertDialogCancel, AlertDialogAction) with props `{projectId, studyId, articleId, onOpenChange}`; it calls `useReverseReport(projectId)`; the confirm action uses `event.preventDefault()` so the dialog stays open until the mutation settles; on success `onOpenChange(false)`; on error it shows `<p role="alert">` with `errorReverse`; `AlertDialogCancel` and the action are `disabled` while pending and the action reads `reversing`.

`components/articles/FlagOverlapDialog.tsx`: a `Dialog` with `ReportPicker` (`excludeIds` = this report plus every report already flagged with it), a `Textarea` labelled `flagReasonLabel`, `Flag overlap` button disabled until a report is chosen and the reason is non-blank, `useCreateFlag(projectId).mutate({article_a: articleId, article_b: selected.id, reason}, ...)` (the server orders the pair), `STUDY_FLAG_EXISTS` -> `errorFlagExists`, other errors -> `errorFlagGeneric` in a `<p role="alert">`, pending disables the form.

`components/articles/OverlapFlagsSection.tsx`: props `{projectId, articleId, flags: OverlapFlagRead[], isManager}`; renders `<h3>` `flagsHeading`, the `flagsNote`, then `flagsEmpty` or `<ul aria-label={flagsHeading}>` with one `<li>` per `flagsOfArticle(...)`: the OTHER report's title (`flag.article_a === articleId ? flag.title_b : flag.title_a`), the reason, and a status `Badge` (`Open`/`Dismissed`/`Confirmed`); for a manager the status is a `Select` (`aria-label` = `flagStatusLabel` with the title, items Open, Dismissed, Confirmed) whose change calls `useSetFlagStatus(projectId).mutate({flagId, status})`, disabled while pending; a manager also gets the `Flag suspected overlap` button that opens `FlagOverlapDialog` (rendered only while open).

`RelatedPublicationsPanel.tsx`: for a manager each live `ReportItem` that is NOT this report gets an `IconButton` (`label` = `reverseAction` with the title, `icon` = lucide `Unlink`, `variant="ghost"`) that opens `ReverseLinkDialog` (state holds the `articleId` to reverse; the dialog mounts only while set); mount `<OverlapFlagsSection projectId articleId flags={query.data.overlap_flags} isManager={isManager} />` at the end of the panel (below the history), shown for every state with data (a report with no study can still be flagged).

- [ ] **Step 4: Run the tests and the gates**

```bash
cd "$WT"
npx vitest run frontend/test/studyReverseAndFlags.test.tsx frontend/test/relatedPublicationsPanel.test.tsx frontend/test/linkRelatedReportDialog.test.tsx frontend/lib   # all pass
npm run typecheck && npm run lint
npx knip --no-tag-hints && npx knip --production --no-tag-hints
python3 scripts/fitness/check_copy_keys.py && python3 scripts/fitness/check_react_query_keys.py && python3 scripts/fitness/check_file_size.py
```
`RelatedPublicationsPanel.tsx` grows to about 230 lines, far under the 800 cap; if it passes 300, move `ReportItem` to its own file before the commit.

- [ ] **Step 5: Commit**

```bash
git -C "$WT" add frontend
git -C "$WT" commit -m "feat(studies): reverse a link and flag suspected overlaps"
```

---

### Task 9: Reporting: `StudiesReconciliation` in the PRISMA panel

seat: frontend. Depends on: Task 8 (and on `ai_prescreen`'s Task 9 only for placement). Overlaps: `lib/copy/studies.ts`, `services/studiesService.ts`, `hooks/screening/useStudies.ts`.

**Files:**
- Modify: `frontend/services/studiesService.ts` (`putReconciliation`, `ReconciliationRead`), `frontend/hooks/screening/useStudies.ts` (`useSetReconciliation`), `frontend/lib/copy/studies.ts`
- Create: `frontend/components/prisma/StudiesReconciliation.tsx`, `frontend/components/prisma/__tests__/StudiesReconciliation.test.tsx`
- Modify: `frontend/components/prisma/PrismaCountsPanel.tsx` (mount in BOTH branches), `frontend/components/prisma/__tests__/PrismaCountsPanel.test.tsx` (existing suite: fixtures gain two fields, and it mocks `useProjectMemberRole`)

- [ ] **Step 1: Write the failing tests**

`frontend/components/prisma/__tests__/StudiesReconciliation.test.tsx`:

```tsx
/**
 * The unique-studies line of the PRISMA tab: "Not verified" until a manager verifies the
 * study links, then the number and the date; only a manager can verify or withdraw.
 */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';

import {ApiError} from '@/integrations/api/client';
import {screeningKeys} from '@/lib/query-keys/screening';

vi.mock('@/services/studiesService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/studiesService')>()),
  putReconciliation: vi.fn(),
}));
vi.mock('@/hooks/useProjectMemberRole', () => ({useProjectMemberRole: vi.fn()}));

import {StudiesReconciliation} from '@/components/prisma/StudiesReconciliation';
import {useProjectMemberRole} from '@/hooks/useProjectMemberRole';
import {putReconciliation} from '@/services/studiesService';

const ok = <T,>(data: T) => ({ok: true as const, data});
const fail = (error: Error) => ({ok: false as const, error});

function setup(
  counts: {studies_included: number | null; studies_reconciled_at: string | null},
  role: 'manager' | 'reviewer' = 'manager',
) {
  vi.mocked(useProjectMemberRole).mockReturnValue({role, isManager: role === 'manager', loading: false});
  const client = new QueryClient({defaultOptions: {queries: {retry: false, gcTime: 0}}});
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  render(
    <QueryClientProvider client={client}>
      <StudiesReconciliation projectId="p1" counts={counts} />
    </QueryClientProvider>,
  );
  return {invalidate};
}

describe('StudiesReconciliation', () => {
  beforeEach(() => vi.clearAllMocks());

  it('says not verified when the links were never verified', () => {
    setup({studies_included: null, studies_reconciled_at: null});
    expect(screen.getByRole('row', {name: 'Unique studies Not verified'})).toBeInTheDocument();
    expect(screen.getByText(/not counted as one study until a manager verifies/)).toBeInTheDocument();
  });

  it('shows the number and the date once verified', () => {
    setup({studies_included: 7, studies_reconciled_at: '2026-03-12T10:00:00Z'});
    expect(screen.getByRole('row', {name: 'Unique studies 7'})).toBeInTheDocument();
    expect(screen.getByText('Links verified on 2026-03-12')).toBeInTheDocument();
  });

  it('shows zero as a number, never as not verified', () => {
    setup({studies_included: 0, studies_reconciled_at: '2026-03-12T10:00:00Z'});
    expect(screen.getByRole('row', {name: 'Unique studies 0'})).toBeInTheDocument();
  });

  it('lets a manager verify, then refreshes the PRISMA counts and the studies read', async () => {
    vi.mocked(putReconciliation).mockResolvedValue(ok({studies_included: 3, studies_reconciled_at: '2026-03-12T10:00:00Z'}));
    const {invalidate} = setup({studies_included: null, studies_reconciled_at: null});
    await userEvent.click(screen.getByRole('button', {name: 'Mark links as verified'}));
    await waitFor(() => expect(putReconciliation).toHaveBeenCalledWith('p1', {reconciled: true}));
    const keys = invalidate.mock.calls.map(([f]) => f?.queryKey);
    expect(keys).toEqual(expect.arrayContaining([screeningKeys.prisma('p1'), screeningKeys.studies('p1')]));
  });

  it('lets a manager withdraw the verification', async () => {
    vi.mocked(putReconciliation).mockResolvedValue(ok({studies_included: null, studies_reconciled_at: null}));
    setup({studies_included: 3, studies_reconciled_at: '2026-03-12T10:00:00Z'});
    await userEvent.click(screen.getByRole('button', {name: 'Withdraw verification'}));
    await waitFor(() => expect(putReconciliation).toHaveBeenCalledWith('p1', {reconciled: false}));
  });

  it('offers other members no button', () => {
    setup({studies_included: null, studies_reconciled_at: null}, 'reviewer');
    expect(screen.queryByRole('button', {name: /verif/i})).toBeNull();
  });

  it('shows the refusal and disables the button while saving', async () => {
    let release: (value: ReturnType<typeof fail>) => void = () => {};
    vi.mocked(putReconciliation).mockReturnValue(new Promise((resolve) => (release = resolve)) as never);
    setup({studies_included: null, studies_reconciled_at: null});
    await userEvent.click(screen.getByRole('button', {name: 'Mark links as verified'}));
    expect(await screen.findByRole('button', {name: 'Saving…'})).toBeDisabled();
    release(fail(new ApiError('FORBIDDEN', 'x', 403)));
    expect(await screen.findByRole('alert')).toHaveTextContent('could not be saved');
  });
});
```

Edit `frontend/components/prisma/__tests__/PrismaCountsPanel.test.tsx` (existing suite): add `studies_included: null, studies_reconciled_at: null` to the `FT_OFF` object (so `COUNTS`, `EMPTY` and the other spreads carry them), add `vi.mock('@/hooks/useProjectMemberRole', () => ({useProjectMemberRole: () => ({role: 'reviewer', isManager: false, loading: false})}));` beside the supabase mock, and add:

```tsx
  it('shows the unique-studies line in the counts and in the empty state', async () => {
    server.use(http.get(PRISMA_URL, () => ok({...COUNTS, studies_included: 4, studies_reconciled_at: '2026-03-12T10:00:00Z'})));
    renderPanel();
    expect(await screen.findByRole('row', {name: 'Unique studies 4'})).toBeInTheDocument();
  });

  it('shows not verified when nothing is screened yet', async () => {
    server.use(http.get(PRISMA_URL, () => ok(EMPTY)));
    renderPanel();
    expect(await screen.findByRole('row', {name: 'Unique studies Not verified'})).toBeInTheDocument();
  });
```
No new request: the section renders from the counts payload the panel already reads.

- [ ] **Step 2: Run them and watch them fail**

```bash
cd "$WT" && npx vitest run frontend/components/prisma
```

- [ ] **Step 3: Implement**

`services/studiesService.ts` add:

```ts
export type ReconciliationRead = components['schemas']['ReconciliationRead'];
export type ReconciliationWrite = components['schemas']['ReconciliationWrite'];

/** Verify (or withdraw) that every grouping of reports is recorded. Manager only. */
export function putReconciliation(
  projectId: string,
  body: ReconciliationWrite,
): Promise<ErrorResult<ReconciliationRead>> {
  return toResult(
    () =>
      apiClient<ReconciliationRead>(`/api/v1/projects/${projectId}/reporting/reconciliation`, {
        method: 'PUT',
        body,
      }),
    'studiesService.putReconciliation',
  );
}
```
`hooks/screening/useStudies.ts`: `useSetReconciliation(projectId)` = `useMutation<ReconciliationRead, ApiError, boolean>` with `mutationFn: async (reconciled) => {const result = await putReconciliation(projectId, {reconciled}); if (!result.ok) throw result.error; return result.data;}` and `onSettled: () => invalidateStudies(queryClient, projectId)` (that is the PRISMA counts and the studies read, the two this write moves).

`lib/copy/studies.ts` add:

```ts
  uniqueStudies: 'Unique studies',
  notVerified: 'Not verified',
  notVerifiedHint:
    'Related reports are not counted as one study until a manager verifies that every grouping is recorded.',
  verifiedOn: 'Links verified on {{date}}',
  verify: 'Mark links as verified',
  withdraw: 'Withdraw verification',
  saving: 'Saving…',
  errorReconcile: 'The verification could not be saved. Try again.',
```

`components/prisma/StudiesReconciliation.tsx`:

```tsx
/**
 * The unique-studies line of the PRISMA tab. `studies_included` is null until a manager
 * verifies that every grouping of related reports is recorded; then it counts distinct
 * studies among the included reports. Zero is a number, never "Not verified".
 */
import {useId} from 'react';

import {Button} from '@/components/ui/button';
import {useSetReconciliation} from '@/hooks/screening/useStudies';
import {useProjectMemberRole} from '@/hooks/useProjectMemberRole';
import {t} from '@/lib/copy';
import {isoDay} from '@/lib/studies';

interface Props {
  projectId: string;
  counts: {studies_included: number | null; studies_reconciled_at: string | null};
}

export function StudiesReconciliation({projectId, counts}: Props) {
  const headingId = useId();
  const {isManager} = useProjectMemberRole(projectId);
  const save = useSetReconciliation(projectId);
  const verified = counts.studies_included !== null && counts.studies_reconciled_at !== null;

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <h3 id={headingId} className="text-xs font-medium text-muted-foreground">
        {t('studies', 'uniqueStudies')}
      </h3>
      <table className="w-full text-[13px]">
        <tbody>
          <tr className="h-9 border-b border-border/30">
            <th scope="row" className="py-1.5 text-left font-normal text-foreground">
              {t('studies', 'uniqueStudies')}
            </th>
            <td className="py-1.5 text-right font-medium tabular-nums text-foreground">
              {verified ? counts.studies_included : t('studies', 'notVerified')}
            </td>
          </tr>
        </tbody>
      </table>
      <p className="text-xs text-muted-foreground">
        {verified
          ? t('studies', 'verifiedOn').replace('{{date}}', isoDay(counts.studies_reconciled_at as string))
          : t('studies', 'notVerifiedHint')}
      </p>
      {isManager && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="self-start"
          disabled={save.isPending}
          onClick={() => save.mutate(!verified)}
        >
          {save.isPending ? t('studies', 'saving') : verified ? t('studies', 'withdraw') : t('studies', 'verify')}
        </Button>
      )}
      {save.isError && (
        <p role="alert" className="text-[13px] text-destructive">
          {t('studies', 'errorReconcile')}
        </p>
      )}
    </section>
  );
}
```
The row's accessible name is "Unique studies Not verified" (the `th` then the `td`), matching the test.

`PrismaCountsPanel.tsx`: import the component; in the empty-state `Notice` add `<StudiesReconciliation projectId={projectId} counts={counts} />` after the external section (inside the `Notice` children), and in the non-empty branch insert it immediately BEFORE `{method && <p ...>}` (find the line by `method &&`, not by number; when `ai_prescreen` has merged, `<AiUseStatement ... />` follows the method line, so the studies section stays above both). `counts` is `PrismaCountsRead`, which carries both fields after Task 5's type regeneration.

- [ ] **Step 4: Run the tests and the gates**

```bash
cd "$WT"
npx vitest run frontend/components/prisma frontend/test frontend/lib   # all pass
npm run typecheck && npm run lint
npx knip --no-tag-hints && npx knip --production --no-tag-hints
python3 scripts/fitness/check_copy_keys.py && python3 scripts/fitness/check_react_query_keys.py && python3 scripts/fitness/check_file_size.py
```
The suite gaining a mock and two fixture fields: `components/prisma/__tests__/PrismaCountsPanel.test.tsx`. Any other test that renders `PrismaCountsPanel` (`rg -l "PrismaCountsPanel" frontend --glob "*.test.tsx"`) gets the same `useProjectMemberRole` mock.

- [ ] **Step 5: Commit**

```bash
git -C "$WT" add frontend
git -C "$WT" commit -m "feat(studies): unique-studies line and verification on PRISMA"
```

---

### Task 10: E2E block, docs and final gates

seat: frontend. Depends on: Task 9. Overlaps: `frontend/e2e/flows/screening.ui.e2e.ts` (also the `external` and `ai_prescreen` blocks), `frontend/e2e/_fixtures/screening.ts`.

**Files:**
- Modify: `frontend/e2e/_fixtures/screening.ts` (`resetScreeningProject` deletes the project's `studies` rows: they do not cascade from articles; `study_reports` and `study_overlap_flags` cascade from `studies`/`articles`)
- Modify: `frontend/e2e/flows/screening.ui.e2e.ts` (a trailing serial test, AFTER the last block of `ai_prescreen`; the header comment gains one sentence)
- Modify: `docs/ROADMAP.md` (the roadmap line for `studies`), `.github/cspell-words.txt` (only if cspell flags a new word)

- [ ] **Step 1: Write the failing test (the E2E block)**

Append to `frontend/e2e/flows/screening.ui.e2e.ts` AFTER the last test in the file (do not insert it before the reset test; it runs last, serially, on the project the earlier blocks left clean):

```ts
test("links related reports into one study, verifies the unique-studies count, and reverses the link", async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const articlesUrl = `/projects/${SCREENING_PROJECT_ID}?tab=articles`;
  const relatedUrl = (articleId: string) =>
    `${articlesUrl}&articleEditor=edit&articleId=${articleId}&articleView=related`;
  await resetScreeningProject();

  const ownerContext = await browser.newContext();
  const owner = await ownerContext.newPage();
  await loginViaUiAs(owner, OWNER_EMAIL, FIXTURE_PASSWORD);

  // Alpha has no study yet.
  await owner.goto(relatedUrl(ALPHA.id));
  await expect(owner.getByText("Not linked to a study", { exact: true })).toBeVisible();

  // Link Beta to Alpha: search, compare, justify, confirm.
  await owner.getByRole("button", { name: "Link a related report", exact: true }).click();
  const link = owner.getByRole("dialog", { name: "Link a related report", exact: true });
  await link.getByRole("searchbox", { name: "Search the project reports", exact: true }).fill("Beta");
  await link.getByRole("button", { name: new RegExp(BETA.title) }).click();
  await expect(link.getByRole("table", { name: "Compare the two reports", exact: true })).toBeVisible();
  await link.getByRole("textbox", { name: "Why are these one study?", exact: true }).fill("Same cohort and arms");
  await link.getByRole("button", { name: "Link reports", exact: true }).click();
  await expect(link).toBeHidden();
  const reports = owner.getByRole("list", { name: "Reports of this study", exact: true });
  await expect(reports.getByRole("listitem")).toHaveCount(2);
  await expect(reports.getByText(BETA.title, { exact: true })).toBeVisible();

  // A reviewer reads the link and is offered no write action.
  const reviewerContext = await browser.newContext();
  const reviewer = await reviewerContext.newPage();
  await loginViaUiAs(reviewer, REVIEWER_B_EMAIL, FIXTURE_PASSWORD);
  await reviewer.goto(relatedUrl(BETA.id));
  await expect(
    reviewer.getByRole("list", { name: "Reports of this study", exact: true }).getByText(ALPHA.title, { exact: true }),
  ).toBeVisible();
  await expect(reviewer.getByRole("button", { name: "Link a related report", exact: true })).toHaveCount(0);
  await expect(reviewer.getByText("Only project managers can link reports.", { exact: true })).toBeVisible();
  await reviewerContext.close();

  // PRISMA: not verified until the manager verifies; then a number (the project is not
  // screened here, so the line sits in the empty-state notice).
  await owner.goto(PRISMA_URL);
  await expect(owner.getByRole("row", { name: "Unique studies Not verified", exact: true })).toBeVisible();
  await owner.getByRole("button", { name: "Mark links as verified", exact: true }).click();
  await expect(owner.getByRole("row", { name: "Unique studies 0", exact: true })).toBeVisible();
  await expect(owner.getByText(/^Links verified on \d{4}-\d{2}-\d{2}$/)).toBeVisible();
  await owner.getByRole("button", { name: "Withdraw verification", exact: true }).click();
  await expect(owner.getByRole("row", { name: "Unique studies Not verified", exact: true })).toBeVisible();

  // Reverse the link: the report stays and the history names it.
  await owner.goto(relatedUrl(ALPHA.id));
  await owner.getByRole("button", { name: `Reverse link of ${BETA.title}`, exact: true }).click();
  const confirm = owner.getByRole("alertdialog");
  await confirm.getByRole("button", { name: "Reverse link", exact: true }).click();
  await expect(confirm).toBeHidden();
  await expect(owner.getByRole("list", { name: "History", exact: true }).getByText(BETA.title, { exact: true })).toBeVisible();
  await expect(owner.getByText("Not linked to a study", { exact: true })).toBeVisible();
  await ownerContext.close();

  // Leave the project clean for the next run (studies do not cascade from articles).
  await resetScreeningProject();
});
```
Do not add Playwright assertions behind an open Radix dialog: every assertion above targets the dialog itself, or runs after it closes. The Select-based role control is not exercised here (its default `secondary` is the path); Task 7's component tests cover it.

`frontend/e2e/_fixtures/screening.ts`: in `resetScreeningProject`, before `adminDelete("articles", ...)`, add `await adminDelete("studies", \`project_id=eq.${SCREENING_PROJECT_ID}\`);` (the `ai_prescreen` plan adds its own `adminDelete("screening_ai_runs", ...)` line in the same function; keep both, order does not matter).

- [ ] **Step 2: Run the block and watch it fail before the reset line exists**

```bash
cd "$WT" && npx playwright test --project=local-ui frontend/e2e/flows/screening.ui.e2e.ts -g "links related reports" 2>&1 | tail -20
```
Expected on a stack running the merged branch: the block passes. Run once with the fixture line temporarily absent to see the second `resetScreeningProject` leave the `studies` row behind (a FK-free orphan study the next run lists), then restore the line. If no local E2E stack is available, say so in the commit body and rely on CI's "Frontend E2E (ephemeral stack)".

- [ ] **Step 3: Docs and the cspell list**

`docs/ROADMAP.md`: in the roadmap line for the Puraite roadmap, record that `studies` (related publications) shipped: a manager links reports of one study from the Related view of an article, the PRISMA tab shows unique studies once verified, and nothing in extraction or export changed. Do not touch `docs/reference/extraction-hitl-architecture.md` (no `extraction_*` migration). Run `npx cspell --no-progress "frontend/lib/copy/studies.ts" "backend/app/**/study*.py" "docs/ROADMAP.md"` and add any flagged word to `.github/cspell-words.txt`.

- [ ] **Step 4: Final gates**

```bash
cd "$WT"
npm run typecheck && npm run lint
npx vitest run                                                       # the whole frontend unit suite
npx knip --no-tag-hints && npx knip --production --no-tag-hints      # zero findings
python3 scripts/fitness/check_copy_keys.py && python3 scripts/fitness/check_react_query_keys.py
python3 scripts/fitness/check_file_size.py && backend/.venv/bin/python scripts/fitness/check_file_size.py
cd backend && uv run pytest tests/unit -q -p no:randomly && uv run pytest tests/unit/scripts -q
uv run alembic current        # expected: the shared DB at dev's head (0099_screening_ai), not 0100
```
Then run the backend integration files of this slice ONE more time in a single sitting (apply, test, downgrade) as in Task 5 Step 4, to prove the five tasks together: `tests/integration/test_study_schema.py test_study_endpoints.py test_study_links.py test_study_flags.py test_prisma_studies.py test_migration_roundtrip.py`.

- [ ] **Step 5: Commit**

```bash
git -C "$WT" add frontend/e2e docs/ROADMAP.md .github/cspell-words.txt
git -C "$WT" commit -m "test(studies): E2E block for related publications"
```
(Pull request body, when the user asks for one, ends with `🤖 Generated with [Claude Code](https://claude.com/claude-code)`.)

---

## Acceptance map

Every item of spec §5.8 "Acceptance" and every inherited-rule check maps to a named test (backend names are in `backend/tests/integration/`, frontend names in `frontend/`).

| Spec acceptance item | Test |
|---|---|
| Only a manager writes; a reviewer, viewer or outsider writing gets 403 and writes nothing | `test_study_endpoints.py::test_a_non_manager_member_cannot_create`, `::test_an_outsider_cannot_create_or_read`; `test_study_links.py::test_a_non_manager_cannot_link_or_reverse`, `::test_an_outsider_cannot_link_or_reverse`; `test_study_flags.py::test_a_non_manager_cannot_flag_or_decide`, `::test_an_outsider_cannot_flag_or_decide`; `test_prisma_studies.py::test_only_a_manager_reconciles` |
| Every member reads the links and the history, read-only | `test_study_endpoints.py::test_every_member_reads_the_studies_with_history`; `test_study_flags.py::test_every_member_reads_the_flags_with_the_studies`; frontend `relatedPublicationsPanel.test.tsx` "offers other members no write action and says who can link"; E2E `links related reports into one study...` (reviewer block) |
| A second live membership for one article is refused by a constraint | `test_study_schema.py::test_one_live_link_per_article`; `test_study_links.py::test_a_second_live_link_for_one_article_is_a_409`; `test_study_endpoints.py::test_an_article_already_in_a_study_is_a_409_and_writes_nothing` |
| A reversal keeps history (who, when, the row) and a re-link is a new row | `test_study_links.py::test_a_reversal_keeps_the_row_and_a_relink_adds_a_new_one`; `test_study_schema.py::test_a_reversed_link_can_be_made_again_and_both_rows_stay`; frontend "keeps reversed links in a history that names who reversed them" |
| A foreign or missing id is one 404, all-or-none | `test_study_endpoints.py::test_a_foreign_or_missing_article_is_one_404_and_writes_nothing`; `test_study_links.py::test_a_foreign_study_and_a_foreign_article_are_404`, `::test_reversing_a_link_that_is_not_live_is_404`, `::test_a_reversal_in_another_project_is_404`; `test_study_flags.py::test_a_foreign_or_unknown_flag_is_one_404`, `::test_one_article_twice_or_a_foreign_article_is_rejected` |
| `studies_included` is null before reconciliation | `test_prisma_studies.py::test_the_figure_is_null_until_the_manager_reconciles`; frontend `StudiesReconciliation.test.tsx` "says not verified when the links were never verified" |
| After reconciliation it counts distinct studies of the included reports; an unlinked included report is its own study | `test_prisma_studies.py::test_reconciled_with_no_links_every_included_report_is_its_own_study`, `::test_two_included_reports_of_one_study_count_once`, `::test_a_study_is_counted_by_its_included_reports_only`, `::test_an_unconfigured_project_reconciles_to_zero` |
| A removed duplicate never reaches the figure; reversed links stop grouping; flags count nothing | `test_prisma_studies.py::test_a_removed_duplicate_never_reaches_the_figure`, `::test_a_reversed_link_stops_grouping`, `::test_a_confirmed_overlap_flag_never_changes_the_figure`; `test_study_flags.py::test_a_flag_never_creates_or_links_anything` |
| Reconciliation is sticky and keeps sibling settings keys | `test_prisma_studies.py::test_later_link_changes_do_not_clear_the_verification`, `::test_clearing_the_verification_keeps_the_other_reporting_keys` |
| Overlap flags: one per unordered pair, ordered storage, open/dismissed/confirmed, decider | `test_study_schema.py::test_a_flag_pair_is_stored_ordered`, `::test_one_flag_per_pair`, `::test_a_flag_status_is_one_of_three`, `::test_the_decider_is_set_exactly_when_the_flag_is_decided`; `test_study_flags.py::test_a_manager_flags_a_pair_in_either_order`, `::test_the_same_pair_twice_is_a_409`, `::test_a_manager_decides_and_can_reopen_a_flag` |
| One primary report per study | `test_study_schema.py::test_one_live_primary_per_study`, `::test_a_reversed_primary_frees_the_primary_slot`; `test_study_links.py::test_a_second_primary_is_a_409`; `test_study_endpoints.py::test_the_same_article_twice_or_two_primaries_is_422` |
| New tables: RLS on, member read, no client write, anon denied (rls coverage gate does not cover these names) | `test_study_schema.py::test_a_member_reads_and_an_outsider_reads_nothing`, `::test_client_updates_and_deletes_are_denied_by_the_missing_grant`, `::test_client_inserts_are_denied_by_grant_and_by_the_policy_floor`, `::test_anon_holds_no_privilege`; `test_migration_roundtrip.py::test_0100_related_publications_roundtrip`, `::test_alembic_head_is_expected_revision` |
| Blind review: no decision, reviewer or pending state in any study read | `test_study_endpoints.py::test_the_read_carries_no_screening_state`; `test_blind_review_isolation.py` and `test_screening_records.py` re-run in Task 5 |
| Removed duplicates are not part of the live review (hidden from reads, rows kept) | `test_study_endpoints.py::test_a_removed_duplicate_is_hidden_from_the_read_and_its_row_stays`; `test_study_flags.py::test_a_flag_of_a_removed_duplicate_is_hidden` |
| Extraction and export unchanged; MCP unchanged | the MCP integration suite and `tests/integration/test_prisma_external.py` re-run in Task 5 (no extraction file is in the diff); `git -C "$WT" diff --stat origin/dev -- backend/app/models/extraction* backend/app/services/exports backend/app/api/mcp` must print nothing |
| UI states: loading, error, empty, history, role-gated controls, pending, 409 | `relatedPublicationsPanel.test.tsx` (busy, error + retry, empty, live list, history, no-history, manager and non-manager), `linkRelatedReportDialog.test.tsx` (library loading and error, no match, disabled until valid, in-flight, 409), `studyReverseAndFlags.test.tsx` (confirm, cancel, refusal, role gating, flag create/decide, 409), `StudiesReconciliation.test.tsx` (not verified, number, zero, verify, withdraw, role gating, refusal and in-flight) |
| Invalidation names exactly the studies read and PRISMA | `screening.test.ts` "invalidateStudies"; the `invalidate` spy assertions of `linkRelatedReportDialog.test.tsx`, `studyReverseAndFlags.test.tsx` and `StudiesReconciliation.test.tsx` (none touches scope or records) |
| Panel entry: third view, URL-owned | `ArticleSidePanel.test.tsx` (three buttons, `onViewChange('related')`, related view renders the panel) |
| End to end: link, reviewer read-only, verify, withdraw, reverse with history | `screening.ui.e2e.ts` "links related reports into one study, verifies the unique-studies count, and reverses the link" |

## Migration safety

Filled checklist for `0100_related_publications` (`docs/reference/migrations.md`):

- [x] Revision id is 25 characters (`<= 32`), `down_revision = "0099_screening_ai"`, one logical change (three tables of one feature), docstring rewritten by hand.
- [x] `ck` constraints use SHORT names (`label_len`, `role`, `justification_len`, `removed_pair`, `pair_order`, `reason_len`, `status`, `decided_pair`, `decided_matches_status`); the emitted DDL is checked with `alembic upgrade 0099_screening_ai:0100_related_publications --sql` (Task 1 Step 4).
- [x] Additive only: three new tables, no change to an existing table, no data written, no backfill. Safe under the rolling deploy: the previous app version never touches them.
- [x] Foreign keys: `project_id` -> `projects` CASCADE; `study_id, project_id` -> `studies(id, project_id)` CASCADE (composite, same project); `article_*` -> `articles` CASCADE; `created_by`/`removed_by`/`decided_by` -> `profiles` RESTRICT. Every FK column has an index (`ix_...`; the nullable `removed_by`/`decided_by` have partial indexes).
- [x] Partial unique indexes carry the invariants (`uq_study_reports_live_article`, `uq_study_reports_live_primary`); `uq_study_overlap_flags_pair` and `uq_studies_id_project` are plain unique constraints.
- [x] RLS enabled and policies in the SAME migration: `ENABLE ROW LEVEL SECURITY` plus ONE member `SELECT` policy per table over `public.is_project_member(project_id, (SELECT auth.uid()))`; no write policy; `REVOKE ALL FROM anon`; `REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER FROM authenticated` (copied from `0098_external_selections`). Verified by `test_study_schema.py` (read, outsider, missing grant, policy floor, anon) because `check_rls_coverage.py` gates only `extraction_*`/`project_*` names.
- [x] Upgrade AND downgrade written; downgrade drops `study_overlap_flags`, `study_reports`, `studies` in dependency order and says in the docstring that recorded links and flags are lost. `alembic check` is clean after upgrade (Task 1 Step 4); `test_0100_related_publications_roundtrip` proves downgrade to `0099_screening_ai` and re-upgrade.
- [x] The head pin in `test_migration_roundtrip.py` moves from `0099_screening_ai` to `0100_related_publications` in the same commit.
- [x] Shared local DB protocol: apply -> test -> `alembic downgrade 0099_screening_ai` inside each of Tasks 1 to 5; never `db-fresh`, `reset-db`, `supabase db reset` or `alembic stamp`; no two tasks apply at once; `alembic current` is printed at the end of every backend task and must read `0099_screening_ai (head)`.
- [x] No `extraction_*` table, no Run/instance coordinate touched; `docs/reference/extraction-hitl-architecture.md` migration-head line is NOT edited.
- [x] Settings: `settings.reporting.studies_reconciled_at` is written only through `ProjectRepository.update_settings_key` (row-locked, one key); no schema change.
- [x] Deploy order: the migration ships before or with the API that reads the tables; the frontend regenerated types ship with the API change; a rollback of the code leaves the tables unused and harmless.

## Assumptions about earlier slices

Symbols and facts this plan relies on. Re-verify each before Task 1 (`rg`), and adjust literals, not the design, if one moved.

From `ai_prescreen` (migration `0099_screening_ai`):
- Alembic head is `0099_screening_ai` and `test_alembic_head_is_expected_revision` pins `"0099_screening_ai"` (this plan moves it to `0100_related_publications`; if `dev` holds a later head at build time, `down_revision`, the downgrade target and every `0099_screening_ai` literal move to it).
- It adds `ApiErrorCode` members to `app/schemas/common.py`; this plan adds three more (`STUDY_ARTICLE_ALREADY_LINKED`, `STUDY_PRIMARY_EXISTS`, `STUDY_FLAG_EXISTS`) beside them: a merge conflict at most, no semantic overlap.
- It adds NO field to `PrismaCountsRead`; this plan adds `studies_included` and `studies_reconciled_at` (Ruling 3). If `outputs` has not shipped, nothing else renders them yet.
- Its Task 9 mounts `<AiUseStatement .../>` AFTER the method line of `PrismaCountsPanel` and gives `PrismaCountsPanel.test.tsx` two extra handlers (`*/screening/ai-run`, `*/screening/calibration`); Task 9 here inserts `StudiesReconciliation` BEFORE the method line and adds a `useProjectMemberRole` mock to the same suite, no conflict.
- It appends a trailing block to `screening.ui.e2e.ts` and a `screening_ai_runs` delete to `resetScreeningProject`; Task 10 appends after that block and adds a `studies` delete beside it.
- It may add `PrismaCountsRead`-shaped fixtures in backend unit tests; Task 5 searches every `PrismaCountsRead(` construction (`rg -n "PrismaCountsRead\("`) and updates the ones present at build time.

From `overview` (no migration):
- None needed. `ProjectView.tsx` may have gained an `OverviewTab`; Task 6 edits `setArticleView` and the `articleView` parse by name, not by line. `screeningKeys.overview` may exist under the project prefix; nothing here reads or invalidates it (Ruling: grouping reports moves no Overview figure; if `overview` later shows a studies figure, it adds its own invalidation).

From already-merged slices (re-verified on `dev` while planning):
- `ProjectRepository.update_settings_key(project_id, key, update_fn)`; `screening_review_service.included_article_ids(db, project_id) -> ScopeResolution` (`.ids`); `duplicate_predicates.removed_duplicate(Article)` (accepts an alias); `article_read_service.owned_articles` and `ArticleNotFoundError`; `profile_names(db, ids)`; `api/deps/security.py::require_project_scope` and `require_project_manager`; `app.core.integrity.violates_constraint`; `app.core.error_handler.AppError`; `ApiErrorCode` as a `StrEnum`; `prisma_service.prisma_counts(db, project_id)` and `PrismaCountsRead` (`externally_selected` and `reports_included` exist).
- Test helpers: `add_member`, `make_screening_article`, `remove_duplicate`, `set_reviewer_count`, `make_project`, `client_as`, `build_review_scope` / `ReviewScope` (`inclusion_a`, `inclusion_b`, `full_text_exclusion`, `unresolved`, `removed_duplicate`, `viewer`, `included`), `SEED.primary_profile` / `outsider_profile`, `_run_alembic`, `migration_db_url`, `migration_session`.
- Frontend: `useLibraryArticlesQuery` (`articleKeys.library`), `useProjectMemberRole` (`{role, isManager, loading}`), `screeningKeys` and `invalidateScreening`, `toResult`, `apiClient` and `ApiError` (`code`, `status`), `ArticleSidePanel` / `ArticleViewButton`, `ErrorState`, `IconButton`, the ui primitives (`dialog`, `alert-dialog`, `select`, `textarea`, `input`, `label`, `badge`, `skeleton`, `button`), `PrismaCountsPanel` (`Notice` empty branch and the table branch ending in the method line), `loginViaUiAs`, `resetScreeningProject`, `SCREENING_ARTICLES`, `PRISMA_URL`.
- Exact export names of the ui primitives and the Select-in-jsdom behaviour (Radix Select needs `hasPointerCapture`/`scrollIntoView` stubs; the repo's `vitest` setup already provides them for the external sheet suite): if a Select test cannot open the listbox, copy the stub the external suite uses.

## Panel amendments

(To be filled by the review panel. Seeded with the points the planning pass already settled so the panel can contest them.)

1. Spec §5.10 lists `studies_included` among the fields `outputs` adds; this plan adds it in Task 5 so the §5.8 acceptance is provable in this slice (Ruling 3). The `outputs` plan must render it and must not redefine it; the two plans must agree before either merges.
2. The third guard `owned_report` and the fourth predicate helper `_live_report_where` go beyond the spec's two guards (`owned_study`, `owned_overlap_flag`): a link is a row-in-parent pair (article in study, in project) and the repo rule is one guard per pair. Registered in `backend/AGENTS.md` in Tasks 3 and 4.
3. Product choices taken by default (each one reversible, see Rulings): at most one live primary per study (Ruling 8); reconciliation never auto-clears (Ruling 6); `studies_included` counts the included set only and does not union external selections (Ruling 5); the entry is the article panel's Related view only (Ruling 10); a re-link inserts a new row (Ruling 1).
4. No change to extraction, quality, export, MCP or `ArticlesSelectionBar` (Ruling 4, Ruling 10): `analysis` is the slice that flags rows sharing a study.
5. Panel check list for reviewers: (a) every `StudyNotFoundError` branch answers one message; (b) no write is reachable by a reviewer through any new endpoint; (c) the unique-studies figure never leaks a decision (it is a count over the included set, the same exposure `scope=included` has); (d) `removed_duplicate` is applied on every read that joins `Article` (studies, flags); (e) the `check_scope_guards` baseline is unchanged.

## Panel amendments, second pass (2026-12-20) — binding, they override the task text

1. **Reconciliation staleness (Default).** Reconciliation stays sticky, but it
   stores the included-report count at verification time in
   `settings.reporting`; the read returns it and the PRISMA panel shows
   "N reports included since verification" when the current count differs.
   Test both states.
2. **`studies_included` counts the included set only** (spec text). The union
   with external selections is left to the owner; say so in the PR body.
3. **Task 5** adds `test_study_writes_change_no_outcome_and_no_duplicate_verdict`:
   snapshot `included_article_ids(...).ids`, `prisma_counts` minus the new
   fields and the duplicate-verdict row count before and after create, link,
   reverse, flag and reconcile.
4. **Shared DB:** in every backend task run
   `alembic downgrade <dev head at build time>` right after the pytest lines,
   before ruff, vulture, fitness and `generate:api-types`.
5. **Task 3** `reverse_report` loads the link `with_for_update()`.
6. Removed duplicates are excluded from `searchReports`, so a manager never
   meets an untraceable 409.
7. No `isoDay` helper: use `formatCalendarDate` from
   `frontend/lib/format-date.ts`; align the E2E text.
8. Order study reads by `(created_at, id)`; order assertions use sets or an
   explicit sequence.
9. Task 4: either write the endpoint test named in "Files" or drop the clause.
10. **Splits:** 7a (`searchReports`, `ReportPicker`, compare table), 7b
    (dialog, write, 409 handling, invalidation); 8a (reverse + history), 8b
    (overlap-flag UI — ships in this slice so flags can exist).
11. The spec's `outputs` section renders `studies_included` from this slice;
    the `outputs` plan must not redefine the field.
12. Before the PR: `check_file_size.py` without `--warn-only` and
    `uv run pytest tests/unit/scripts -q`; verify every E2E locator against
    the component (the PRISMA empty-state branch may not render a table row).
