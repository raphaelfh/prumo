---
status: shipped
last_reviewed: 2026-12-21
owner: '@raphaelfh'
shipped_on: 2026-12-20
---

# Slice `external`: externally selected reports Implementation Plan

> **Archived: historical record, not the current state.** Shipped in #1112.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Spec:** [`docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-12-20-puraite-roadmap-design.md`](../../../specs/archive/2027-01-01-shipped-sweep/2026-12-20-puraite-roadmap-design.md) §5.6 (inherited rules in §5, delivery order in §6, decision D2 and D9 in §7). Built on `dev` AFTER slices `routing`, `scope_api`, `entry`, `scope_ui` and `fulltext` have merged (none of them adds a migration, so the Alembic head on `dev` is still `0097_project_protocol_metadata`; re-check with `ls backend/alembic/versions` before Task 1). Read `.claude/worktrees/roadmap-scope_ui` for the shipped scope code until it lands. This is the last slice of delivery 02 and the first with a migration since `0097`.

**Goal:** a manager can record that reports were chosen outside prumo (hand search, a registry, an earlier review): select articles in the Articles list, see a preview of exactly which will enter, give a source and an optional date, confirm. Those reports become a third review scope, **Externally selected**, in Extraction and Quality (selector, worklists, dashboards, export, AI batches), and PRISMA counts them on their own line "Selected outside prumo (source, date)" instead of "removed for other reasons", with the historical screening totals shown as "Not recorded", never as zero. An internal screening exclusion always wins: such a report is flagged as an overlap, left out of the scope, and the manager resolves it by removing the selection. Everyone in the project can read the selection (source and date) read-only.

**Architecture:** Backend first. Migration `0098_external_selections` creates table `external_selections` (`project_id`, `article_id`, `source`, `selected_on`, `note`, `created_by`, `created_at`, `removed_at`, `removed_by`; unique `(project_id, article_id)`), RLS enabled with ONE member `SELECT` policy over `public.is_project_member` and every client write privilege revoked (writes go through the API only). `external_selection_service` owns the one guard `owned_selection` (the ACTIVE selection of an article in its project), the write (`select_articles`: one `INSERT ... ON CONFLICT DO UPDATE ... WHERE removed_at IS NOT NULL`), `preview`, `remove`, the read, and the external scope id rule `external_scope_ids` (selected, still in the project, not a removed duplicate, minus overlaps). "Internally excluded" is one new function beside the included-set rule, `screening_review_service.excluded_article_ids` (outcome `exclude` in a live title/abstract or full-text assignment). Endpoints: `GET`, `PUT` and `DELETE /api/v1/projects/{id}/external-selection[/{article_id}]` plus `POST .../external-selection/preview` (writes manager only; read any member). `resolve_scope("external")` stops raising `ScopeUnavailableError` (the class and `SCOPE_UNAVAILABLE` are deleted) and `ArticleScopeRead` gains `external_selected` so the selector knows whether to offer the option without a third request. `prisma_service` subtracts never-enrolled selected reports from `other_removed` and returns `externally_selected` plus `externally_selected_groups` (source, date, count). Frontend: `ListScope` gains `external`; `useScopeSelection`/`ScopeSelector`/`ScopedView` learn the third option; `PrismaCountsPanel` renders the external section; `ArticlesSelectionBar` (extracted from `ArticlesList`) carries **Mark as externally selected** into `ExternalSelectionDialog` (preview, source, date, note, confirm); `ExternalSelectionEntry` + `ExternalSelectionSheet` show the selection read-only to members and let a manager remove a selection (which is how an overlap is resolved).

**Tech Stack:** FastAPI, Pydantic v2, SQLAlchemy 2 async, Alembic, pytest against the local Supabase Postgres; React 19, TanStack Query, react-router, Vitest + Testing Library + MSW, Playwright.

## Global Constraints

- **Worktree.** `WT=/Users/agent/claude-remote/Apps/prumo/.claude/worktrees/roadmap-external` (branch `claude/roadmap-external`, cut from `dev` after `routing`, `scope_api`, `entry`, `scope_ui` and `fulltext` merged). Use `git -C "$WT"` and absolute paths; never touch the main checkout. Confirm with `git -C "$WT" status` that edits landed in `$WT`.
- **English only** in code, comments, commits, docs and copy keys.
- **Frontend tooling runs from the repo root** (`$WT`): `npx vitest run <file>`, `npm run typecheck`, `npm run lint`, `npx knip --no-tag-hints`, `npx knip --production --no-tag-hints`. Never `cd frontend && npm ...`.
- **Data path.** `component -> hook (TanStack Query) -> service -> apiClient`. Services return `ErrorResult<T>` (`toResult`), never throw, never toast. No new `supabase.from(...)`; the selection is written only through the API (spec §2 anti-goal: no new direct-PostgREST write).
- **Migrations (verbatim from `backend/AGENTS.md`).** App schema = Alembic only. From `backend/`: `alembic revision --autogenerate -m "..."` then `alembic upgrade head`. Revision ids must be **≤ 32 chars** (`alembic_version.version_num` is varchar(32); overflow breaks CI and the Coolify deploy). The `ck` naming convention (`app/models/base.py`) wraps explicit names too: pass the SHORT name (`source_len`) to both `CheckConstraint` and `op.create_check_constraint`; a pre-expanded `ck_<table>_...` literal double-wraps and is md5-truncated to 63 chars. Check the emitted DDL with `alembic upgrade <range> --sql`. Autogenerate is a draft only (`docs/reference/migrations.md`): rewrite the docstring and the body by hand, one logical change per migration.
- **Local database (verbatim).** ONE local Supabase stack (ports 54321/54322) serves every worktree and session. `make db-fresh`, `make reset-db` and `supabase db reset` wipe other sessions' data: never run them. Keep the shared DB at `dev`'s head: applying a migration that exists only in your worktree stamps an `alembic_version` other checkouts cannot resolve, so **after verifying the migration locally run `alembic downgrade 0097_project_protocol_metadata`** (unless a later head exists on `dev`: then that head). `Can't locate revision` means the DB is ahead of your checkout; never `alembic stamp`, never downgrade another session's revision. **Tests that need the new table run only while the migration is applied: apply -> run tests -> downgrade within the same task**, never leave the DB at `0098` between tasks. `test_migration_roundtrip.py` builds its own scratch database and does not need the shared DB at `0098`.
- **New tables (spec §5).** RLS enabled with the policy in the SAME migration (`docs/reference/migrations.md` § RLS in migrations; member read through `public.is_project_member`, writes through the API only), `project_id` on the row, an RLS integration test (`check_rls_coverage.py` does not gate `external_*` names), and the roundtrip head pin in `test_migration_roundtrip.py` moves in the same change as the migration.
- **Guards.** The one new row-in-parent predicate is `external_selection_service.owned_selection`; it is added to the `backend/AGENTS.md` enumeration in Task 3 (the PR that registers its first caller). "Is this article in the external scope" is `external_selection_service.external_scope_ids` (reached through `article_scope_service.resolve_scope`), "is it internally excluded" is `screening_review_service.excluded_article_ids`: nothing re-derives either (not from `assignment_states`, not from a client id list). No `Article.id == x, Article.project_id == y` copy: the project's article guard is `article_read_service.owned_articles`.
- **Ownership and authorization.** Layering `api -> services -> repositories -> models`. Membership and role come from `api/deps/security.py` (`require_project_scope`, `require_project_manager`, `is_project_manager`), never `FROM public.project_members`. Envelope `ApiResponse[T]` with typed models (never `ApiResponse[dict[str, Any]]`); errors raise `HTTPException`/`AppError`; every `responses=` entry has a literal `"description"`. Outcomes only: no decision, reviewer or conflict leaves a new projection (anti-goal, spec §2).
- **Query keys** come from the factories in `frontend/lib/query-keys/`; every mutation names the key families it invalidates. This slice's writes invalidate `screeningKeys.project(projectId)` (through `invalidateScreening`), which already holds the scope read (`screeningKeys.scope`), the PRISMA read and the new external-selection reads, so a selection write refreshes every scoped list, count and export preview (spec §8 "stale cache").
- **Copy.** Every string goes through `frontend/lib/copy/<namespace>.ts`; a copy key lands in the task that first reads it; `python3 scripts/fitness/check_copy_keys.py` baseline only shrinks; deleted UI deletes its keys.
- **Icon-only controls** are `IconButton`. A label that folds on a narrow bar folds to `sr-only`, never `hidden`.
- **React Compiler.** No `try/finally` or `throw` inside `try` in component/hook bodies (IO lives in services); bind computed keys to a const; destructure `*Ref` props; every hook call above early returns.
- **States rule (spec §5).** Every new read renders loading (skeleton, never an empty list), error (message + retry), empty (explanatory text), not-found and unauthorized (control absent or disabled with a reason; the API answers 403); a component test covers each state the slice adds; in-flight writes disable their trigger and show progress.
- **Dead code.** `npx knip --no-tag-hints` and `npx knip --production --no-tag-hints` stay at zero after EVERY commit: a component or hook is created in the task that first mounts it. `backend/.vulture_baseline` stays untouched or shrinks (Task 4 deletes code).
- **Tests.** MSW runs with `onUnhandledRequest: 'error'`: a suite that mounts a new read mocks it (`server.use(...)` or `vi.mock`); a `vi.mock` inside a shared helper does not hoist, so mocks are written inline. Every test has a full body. E2E role queries cannot see behind an open Radix menu or dialog, and short accessible names need `{exact: true}`.
- **API types.** Tasks 3, 4 and 5 change routes or schemas: run `npm run generate:api-types` from `$WT` and commit `frontend/types/api/{openapi.json,schema.d.ts}`. Never hand-edit them.
- **File size ratchet.** `frontend/components/articles/ArticlesList.tsx` is a baselined oversized file and may not grow (`scripts/fitness/check_file_size.baseline`): Task 8 extracts the selection bar in the same commit that adds the new action, and Task 9 adds only an import and one line.
- **Backend lint** before each backend commit: `cd "$WT/backend" && uv run ruff check --fix . && uv run ruff format .`. **Backend tests**: `cd "$WT/backend" && uv run pytest <files> -q -p no:randomly`.
- **MCP.** `backend/app/api/mcp/` has no scope or selection tool; Task 4 changes a response schema (`ArticleScopeRead`) and deletes an error code that no MCP module references, and runs the MCP suite to prove it.
- **Spelling.** A new prose word unknown to cspell goes into `.github/cspell-words.txt`.
- **Commits.** One conventional commit per task, never push. End each commit message with the `Co-Authored-By:` line the implementing session is told to use (sibling plans use `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`).

## Rulings

1. **Re-selecting a removed report reuses its row.** The spec fixes `unique (project_id, article_id)` and soft removal, so the row cannot be duplicated: a PUT over a removed row runs `ON CONFLICT DO UPDATE ... WHERE removed_at IS NOT NULL`, clearing `removed_at`/`removed_by` and overwriting `source`, `selected_on`, `note`, `created_by` and `created_at` with the new selection. "Never updated in place otherwise" holds: an ACTIVE row is never touched. Cost if wrong: the earlier selection's source/date is lost on re-select; keeping history would need a partial unique index `WHERE removed_at IS NULL` (a new migration).
2. **A second PUT of an active selection is a no-op, reported.** It counts as `already_selected`; the manager who wants another source removes the selection first. Cost if wrong: one extra click.
3. **"Internally excluded" = outcome `exclude` in a live title/abstract or full-text assignment** (`screening_review_service.excluded_article_ids`, a sibling of `included_article_ids`). Pending, conflict and `not_retrieved` are not overlaps: the first two have no outcome (and must stay invisible), the third is "could not be read", not "excluded by criteria". A full-text outcome is read only while full text is on (same rule as the included set). Cost if wrong: a `not_retrieved` report stays in the external scope; flip one comparison.
4. **A removed duplicate cannot be selected**: PUT skips it with reason `removed_duplicate` (the rest of the request proceeds), the preview shows it as refused, and an existing selection of an article later removed as a duplicate leaves the scope and the count (`active_ids` filters `~removed_duplicate`). A foreign or unknown article id is a 404 for the whole request and writes nothing (`owned_articles`, no existence oracle).
5. **`ArticleScopeRead.external_selected` rides every scope read.** The selector must show the third option "when the project has at least one selection", and Extraction/Quality already read `included` on mount; a separate `GET external-selection` per list page (or a third scope read) would add a request to every screen. The count is active, still-in-project, not-removed-duplicate selections INCLUDING overlaps (the manager must be able to reach the option to see why it is empty). Cost if wrong: a later field rename.
6. **The preview is `POST .../external-selection/preview`** (manager, read-only, body `{article_ids}`): up to 5,000 ids do not fit a query string, and `scope_ui` already uses a read-only POST for the export preview. Statuses: `will_enter`, `overlap` (will enter, flagged), `already_selected`, `removed_duplicate` (refused). The PUT recomputes everything; the preview is advisory and the PUT result is the truth.
7. **The overlap flag is shown to managers only.** `GET external-selection` returns `overlap: null` and `overlap_count: null` to a non-manager. The scope list necessarily omits overlaps for everyone (outcomes only, the same exposure `included` already has); no per-report decision, reviewer or conflict is returned.
8. **PRISMA "not recorded" is a frontend rendering, not a field.** The backend never emits a number for screening done outside prumo; the panel prints the line "Screened before selection: Not recorded" whenever `externally_selected > 0`. `externally_selected` counts only ACTIVE selections of live, never-enrolled (no live title/abstract assignment) articles; a selected report that is enrolled is already in `screened`. `other_removed` loses exactly those, so `identified_total == duplicates_removed + other_removed + externally_selected + screened` stays true.
9. **RLS is a member `SELECT` policy plus revoked client writes, not `deny_all`** (the spec asks for member read through `is_project_member`; the selection is not blind). `anon` loses everything; `authenticated` keeps only `SELECT`. `created_by`/`removed_by` reference `profiles` with `ON DELETE RESTRICT` (as `article_duplicate_verdicts.decided_by`), `project_id`/`article_id` cascade.
10. **`ScopeUnavailableError` and `ApiErrorCode.SCOPE_UNAVAILABLE` are deleted** (nothing raises them after this slice; dead code is deleted, never flagged). The four tests that asserted the 409 are rewritten to assert the resolution.
11. **`selected_on` may not be in the future** (422), `source` is trimmed, 1 to 200 characters, `note` at most 2,000. A request holds 1 to 5,000 ids (the cap the RIS import uses).
12. **The toolbar entry is hidden at zero selections.** `ExternalSelectionEntry` renders a skeleton while its read loads, a retry affordance on error, nothing at zero, and **External selection (n)** otherwise, for every member; only managers see remove actions inside the sheet.

## Task map

| # | Task | Seat | Depends on |
|---|---|---|---|
| 1 | Model, migration `0098_external_selections`, RLS and roundtrip tests | backend | none |
| 2 | Schemas, `external_selection_service`, `excluded_article_ids` | backend | 1 |
| 3 | `GET`/`PUT`/`DELETE`/preview endpoints, authorization tests, guard registration, API types | backend | 2 |
| 4 | `scope=external` resolves, `external_selected`, delete the 409, rewrite its tests | backend | 3 |
| 5 | PRISMA `externally_selected` | backend | 2 (4 for the shared regenerated types) |
| 6 | Third scope option: `ListScope`, `useScopeSelection`, `ScopeSelector`, `ScopedView` | frontend | 4 |
| 7 | PRISMA panel: Selected outside prumo | frontend | 5 |
| 8 | **Mark as externally selected**: selection bar, preview dialog, write | frontend | 3 (types from 5) |
| 9 | External selection sheet: read-only for members, remove for managers | frontend | 8 |
| 10 | E2E flow and final gates | frontend | 6 to 9 |

**Order and overlaps (run strictly in order unless stated):** Tasks 1 to 5 are serial: each applies the migration locally, runs its tests, and downgrades before it ends (Global Constraints). Tasks 3, 4 and 5 each end by regenerating `frontend/types/api/*` (the later one regenerates over the earlier). Task 4 edits `backend/app/services/article_scope_service.py`, `backend/app/schemas/article_scope.py`, `backend/app/schemas/common.py` and four test files owned by `scope_ui`; Task 5 edits `prisma_service.py`/`schemas/prisma.py` and may run in parallel with Task 4 only if the second to finish regenerates the API types. Frontend: Tasks 6 and 7 are disjoint (`copy/scope.ts` vs `copy/screening.ts`) and may run in parallel after Tasks 4 and 5; Tasks 8 and 9 both edit `frontend/lib/copy/external.ts`, `frontend/services/externalSelectionService.ts`, `frontend/lib/query-keys/screening.ts` and `ArticlesList.tsx`: run 8 then 9. Task 10 last.

---

### Task 1: Model, migration `0098_external_selections`, RLS and roundtrip tests

seat: backend. Depends on: none. Overlaps: none.

**Files:**
- Create: `backend/app/models/external_selection.py`; modify `backend/app/models/__init__.py` (export `ExternalSelection`)
- Create: `backend/alembic/versions/0098_external_selections.py`
- Create: `backend/tests/integration/test_external_selection_schema.py`
- Modify: `backend/tests/integration/test_migration_roundtrip.py` (head pin at line ~1336, one new roundtrip test appended)

- [ ] **Step 1: Write the failing tests**

`backend/tests/integration/test_external_selection_schema.py` (runs only while `0098` is applied):

```python
"""external_selections (migration 0098): constraints, cascade, RLS and privilege probes."""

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
from app.models.external_selection import ExternalSelection
from tests.integration.conftest import SEED
from tests.integration.helpers.screening_fixtures import make_screening_article
from tests.integration.helpers.shared_fixtures import make_project

MANAGER = SEED.primary_profile
_TABLE = "public.external_selections"


async def _selection(
    db: AsyncSession, project_id: UUID, article_id: UUID, **fields: Any
) -> ExternalSelection:
    fields.setdefault("source", "Hand search")
    row = ExternalSelection(
        project_id=project_id, article_id=article_id, created_by=MANAGER, **fields
    )
    db.add(row)
    await db.flush()
    return row


async def _seeded(db: AsyncSession) -> tuple[UUID, UUID]:
    project_id = await make_project(db)
    return project_id, await make_screening_article(db, project_id, title="Selected outside")


# ----------------------------- constraints -----------------------------


async def test_one_row_per_article_in_a_project(db_session: AsyncSession) -> None:
    project_id, article_id = await _seeded(db_session)
    await _selection(db_session, project_id, article_id)
    with pytest.raises(IntegrityError, match="uq_external_selections_article"):
        async with db_session.begin_nested():
            await _selection(db_session, project_id, article_id)


@pytest.mark.parametrize("source", ["", "   ", "x" * 201])
async def test_source_must_be_one_to_two_hundred_characters(
    db_session: AsyncSession, source: str
) -> None:
    project_id, article_id = await _seeded(db_session)
    with pytest.raises(IntegrityError, match="ck_external_selections_source_len"):
        async with db_session.begin_nested():
            await _selection(db_session, project_id, article_id, source=source)


async def test_note_is_at_most_two_thousand_characters(db_session: AsyncSession) -> None:
    project_id, article_id = await _seeded(db_session)
    with pytest.raises(IntegrityError, match="ck_external_selections_note_len"):
        async with db_session.begin_nested():
            await _selection(db_session, project_id, article_id, note="n" * 2001)


@pytest.mark.parametrize("fields", ["removed_at", "removed_by"])
async def test_the_removal_columns_travel_together(
    db_session: AsyncSession, fields: str
) -> None:
    project_id, article_id = await _seeded(db_session)
    half = {"removed_at": datetime.now(UTC)} if fields == "removed_at" else {"removed_by": MANAGER}
    with pytest.raises(IntegrityError, match="ck_external_selections_removed_pair"):
        async with db_session.begin_nested():
            await _selection(db_session, project_id, article_id, **half)


async def test_a_complete_removal_is_accepted(db_session: AsyncSession) -> None:
    project_id, article_id = await _seeded(db_session)
    row = await _selection(
        db_session, project_id, article_id, removed_at=datetime.now(UTC), removed_by=MANAGER
    )
    assert row.removed_by == MANAGER


async def test_deleting_the_article_deletes_its_selection(db_session: AsyncSession) -> None:
    project_id, article_id = await _seeded(db_session)
    await _selection(db_session, project_id, article_id)
    await db_session.execute(delete(Article).where(Article.id == article_id))
    count = (
        await db_session.execute(
            select(func.count())
            .select_from(ExternalSelection)
            .where(ExternalSelection.project_id == project_id)
        )
    ).scalar_one()
    assert count == 0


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
    regrant: str | None = None,
) -> Outcome:
    """Run one statement as ``user_id`` under ``role``, then roll back.

    ``regrant`` restores one privilege inside the rolled-back transaction so the
    statement reaches the POLICY floor instead of the missing grant.
    """
    await db.commit()
    try:
        if regrant is not None:
            await db.execute(text(f"GRANT {regrant} ON {_TABLE} TO {role}"))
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


_COUNT = f"SELECT count(*) FROM {_TABLE} WHERE article_id = :a"


async def test_a_member_reads_the_selection_and_an_outsider_reads_nothing(
    db_session: AsyncSession,
) -> None:
    project_id, article_id = await _seeded(db_session)
    await _selection(db_session, project_id, article_id)
    params = {"a": str(article_id)}
    member = await _attempt(db_session, user_id=MANAGER, sql=_COUNT, params=params)
    outsider = await _attempt(
        db_session, user_id=SEED.outsider_profile, sql=_COUNT, params=params
    )
    assert member == Outcome(rows=1, error=None)
    assert outsider == Outcome(rows=0, error=None)


@pytest.mark.parametrize(
    "sql",
    [
        f"INSERT INTO {_TABLE} (project_id, article_id, source, created_by) "
        "VALUES (:p, :a, 'x', :u)",
        f"UPDATE {_TABLE} SET source = 'forged'",
        f"DELETE FROM {_TABLE}",
    ],
    ids=["insert", "update", "delete"],
)
async def test_client_writes_are_denied_by_the_missing_grant(
    db_session: AsyncSession, sql: str
) -> None:
    project_id, article_id = await _seeded(db_session)
    await _selection(db_session, project_id, article_id)
    outcome = await _attempt(
        db_session,
        user_id=MANAGER,
        sql=sql,
        params={"p": str(project_id), "a": str(article_id), "u": str(MANAGER)},
    )
    assert outcome.error is not None and "permission denied" in outcome.error, outcome


async def test_the_policy_floor_has_no_insert_policy(db_session: AsyncSession) -> None:
    project_id, article_id = await _seeded(db_session)
    outcome = await _attempt(
        db_session,
        user_id=MANAGER,
        sql=f"INSERT INTO {_TABLE} (project_id, article_id, source, created_by) "
        "VALUES (:p, :a, 'x', :u)",
        params={"p": str(project_id), "a": str(article_id), "u": str(MANAGER)},
        regrant="INSERT",
    )
    assert outcome.error is not None and "row-level security" in outcome.error, outcome


async def test_anon_holds_no_privilege(db_session: AsyncSession) -> None:
    for privilege in ("SELECT", "INSERT", "UPDATE", "DELETE"):
        granted = (
            await db_session.execute(
                text("SELECT has_table_privilege('anon', :t, :p)"),
                {"t": _TABLE, "p": privilege},
            )
        ).scalar_one()
        assert granted is False, f"anon holds {privilege} on {_TABLE}"
    outcome = await _attempt(
        db_session,
        user_id=MANAGER,
        sql=f"SELECT count(*) FROM {_TABLE}",
        role="anon",
    )
    assert outcome.error is not None and "permission denied" in outcome.error, outcome
```

In `backend/tests/integration/test_migration_roundtrip.py`: change `expected_head = "0097_project_protocol_metadata"` to `expected_head = "0098_external_selections"` and append, after the `0096` roundtrip test:

```python
# --- 0098: external selections -------------------------------------------------
_EXTERNAL_POSTURE = text(
    "SELECT to_regclass('public.external_selections') IS NOT NULL, "
    "(SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.external_selections')), "
    "COALESCE((SELECT array_agg(policyname::text ORDER BY policyname) FROM pg_policies "
    "WHERE schemaname = 'public' AND tablename = 'external_selections'), ARRAY[]::text[]), "
    "CASE WHEN to_regclass('public.external_selections') IS NOT NULL "
    "THEN has_table_privilege('authenticated', 'public.external_selections', 'INSERT') END"
)


@pytest.mark.asyncio
async def test_0098_external_selections_roundtrip(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    """At head the table exists with RLS on, ONE member-read policy and no client INSERT;
    the downgrade to 0097 drops it (rows included); the re-upgrade restores the posture."""
    session = migration_session
    expected = (True, True, ["external_selections_select"], False)

    async def posture() -> tuple[object, ...]:
        row = tuple((await session.execute(_EXTERNAL_POSTURE)).one())
        await session.rollback()
        return row

    assert await posture() == expected
    try:
        _run_alembic("downgrade", "0097_project_protocol_metadata", database_url=migration_db_url)
        assert (await posture())[0] is False
    finally:
        _run_alembic("upgrade", "head", database_url=migration_db_url)
    assert await posture() == expected
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd "$WT/backend" && uv run pytest tests/integration/test_external_selection_schema.py -q -p no:randomly`
Expected: collection error `ModuleNotFoundError: app.models.external_selection`. `test_alembic_head_is_expected_revision` now fails too (expected `0098_external_selections`).

- [ ] **Step 3: Implement the model and the migration**

`backend/app/models/external_selection.py`:

```python
"""Reports chosen outside prumo (spec 5.6): one row per article, soft-removed.

Backend-written (RLS: member read, no client write). A row is never updated in
place except to remove it, or to re-select it after a removal (the unique
``(project_id, article_id)`` leaves no room for a second row).
"""

from __future__ import annotations

from datetime import date, datetime
from uuid import UUID

from sqlalchemy import CheckConstraint, Date, DateTime, ForeignKey, Index, Text, UniqueConstraint, func
from sqlalchemy import text as sql_text
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, UUIDMixin


class ExternalSelection(Base, UUIDMixin):
    """One report a manager recorded as selected outside prumo."""

    __tablename__ = "external_selections"

    project_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("public.projects.id", ondelete="CASCADE"), nullable=False
    )
    article_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("public.articles.id", ondelete="CASCADE"), nullable=False
    )
    source: Mapped[str] = mapped_column(Text, nullable=False)
    selected_on: Mapped[date | None] = mapped_column(Date)
    note: Mapped[str | None] = mapped_column(Text)
    created_by: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("public.profiles.id", ondelete="RESTRICT"), nullable=False
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    removed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    removed_by: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("public.profiles.id", ondelete="RESTRICT")
    )

    # SHORT CHECK names: the "ck" convention expands them to ck_<table>_<name>.
    __table_args__ = (
        CheckConstraint("char_length(btrim(source)) BETWEEN 1 AND 200", name="source_len"),
        CheckConstraint("note IS NULL OR char_length(note) <= 2000", name="note_len"),
        CheckConstraint("(removed_at IS NULL) = (removed_by IS NULL)", name="removed_pair"),
        UniqueConstraint("project_id", "article_id", name="uq_external_selections_article"),
        Index("ix_external_selections_article_id", "article_id"),
        Index("ix_external_selections_created_by", "created_by"),
        Index(
            "ix_external_selections_removed_by",
            "removed_by",
            postgresql_where=sql_text("removed_by IS NOT NULL"),
        ),
        {"schema": "public"},
    )
```

In `backend/app/models/__init__.py` add `from app.models.external_selection import ExternalSelection  # noqa: F401` beside the other imports (match how `ArticleDuplicateVerdict` is exported, including `__all__` if the file has one).

Draft the migration with autogenerate, then rewrite it by hand: `cd "$WT/backend" && uv run alembic revision --autogenerate -m "external selections" --rev-id 0098_external_selections`, `git mv` the generated file to `backend/alembic/versions/0098_external_selections.py`, and replace its contents with:

```python
"""Create ``external_selections``: reports chosen outside prumo.

A manager records that an article was selected outside prumo (hand search, a
registry, an earlier review) with a source, an optional date and a note. The
row is the only fact stored; whether the report is in the external review scope
is derived on read (the internal screening outcome wins, spec 5.6).

Soft removal: ``removed_at``/``removed_by`` travel together (CHECK). One row per
``(project_id, article_id)``; a re-selection after a removal reuses the row
(the API clears the removal columns), so nothing else is ever updated in place.

RLS enabled in this migration: ONE member ``SELECT`` policy over
``public.is_project_member`` (the selection is not blind: every member reads
source and date), no INSERT/UPDATE/DELETE policy, and every client write
privilege revoked (``anon`` loses everything), so writes go through the API only.
``created_by``/``removed_by`` are ``RESTRICT`` as ``article_duplicate_verdicts.decided_by``;
``project_id``/``article_id`` cascade.

Additive; writes no rows. Downgrade drops the table: selections recorded under
this revision are lost.

Revision ID: 0098_external_selections
Revises: 0097_project_protocol_metadata
"""

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import UUID as PG_UUID

from alembic import op

revision = "0098_external_selections"
down_revision = "0097_project_protocol_metadata"
branch_labels = None
depends_on = None

_TABLE = "external_selections"


def _link(column: str, target: str, ondelete: str, *, nullable: bool = False) -> sa.Column:
    return sa.Column(
        column,
        PG_UUID(as_uuid=True),
        sa.ForeignKey(f"public.{target}.id", ondelete=ondelete, name=f"{_TABLE}_{column}_fkey"),
        nullable=nullable,
    )


def upgrade() -> None:
    op.create_table(
        _TABLE,
        sa.Column(
            "id",
            PG_UUID(as_uuid=True),
            primary_key=True,
            server_default=sa.text("gen_random_uuid()"),
        ),
        _link("project_id", "projects", "CASCADE"),
        _link("article_id", "articles", "CASCADE"),
        sa.Column("source", sa.Text(), nullable=False),
        sa.Column("selected_on", sa.Date(), nullable=True),
        sa.Column("note", sa.Text(), nullable=True),
        _link("created_by", "profiles", "RESTRICT"),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column("removed_at", sa.DateTime(timezone=True), nullable=True),
        _link("removed_by", "profiles", "RESTRICT", nullable=True),
        # SHORT names: the "ck" convention expands them to ck_<table>_<name>.
        sa.CheckConstraint("char_length(btrim(source)) BETWEEN 1 AND 200", name="source_len"),
        sa.CheckConstraint("note IS NULL OR char_length(note) <= 2000", name="note_len"),
        sa.CheckConstraint("(removed_at IS NULL) = (removed_by IS NULL)", name="removed_pair"),
        sa.UniqueConstraint("project_id", "article_id", name="uq_external_selections_article"),
        schema="public",
    )
    # project_id leads the unique index above; the other FK columns need their own.
    op.create_index(f"ix_{_TABLE}_article_id", _TABLE, ["article_id"], schema="public")
    op.create_index(f"ix_{_TABLE}_created_by", _TABLE, ["created_by"], schema="public")
    op.create_index(
        f"ix_{_TABLE}_removed_by",
        _TABLE,
        ["removed_by"],
        schema="public",
        postgresql_where=sa.text("removed_by IS NOT NULL"),
    )

    op.execute(f'ALTER TABLE "public"."{_TABLE}" ENABLE ROW LEVEL SECURITY;')
    op.execute(
        f'CREATE POLICY "{_TABLE}_select" ON "public"."{_TABLE}" FOR SELECT '
        'USING ("public"."is_project_member"("project_id", (SELECT "auth"."uid"())));'
    )
    op.execute(f'REVOKE ALL ON "public"."{_TABLE}" FROM "anon";')
    op.execute(
        f'REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON "public"."{_TABLE}" '
        'FROM "authenticated";'
    )


def downgrade() -> None:
    op.drop_table(_TABLE, schema="public")
```

- [ ] **Step 4: Verify (the migration is applied, tested and rolled back inside this task)**

```bash
cd "$WT/backend"
uv run alembic heads                                   # 0098_external_selections (head), a single head
uv run alembic upgrade 0097_project_protocol_metadata:0098_external_selections --sql
```
Read the emitted DDL: `CREATE TABLE public.external_selections` with the three `ck_external_selections_*` names (not `ck_external_selections_ck_...`), `CONSTRAINT uq_external_selections_article UNIQUE (project_id, article_id)`, the three indexes (the last one `WHERE removed_by IS NOT NULL`), `ENABLE ROW LEVEL SECURITY`, exactly one `CREATE POLICY "external_selections_select" ... FOR SELECT`, the two `REVOKE`s, and an `UPDATE alembic_version ... '0098_external_selections'` of 24 characters.
```bash
uv run alembic upgrade head                            # applies 0098 to the shared local DB
uv run alembic check                                   # No new upgrade operations detected.
uv run pytest tests/integration/test_external_selection_schema.py -q -p no:randomly   # all pass
uv run alembic downgrade 0097_project_protocol_metadata && uv run alembic upgrade head && uv run alembic downgrade 0097_project_protocol_metadata
uv run pytest tests/integration/test_migration_roundtrip.py -q -p no:randomly -k "0098 or head_is_expected or history_chain"   # 3 pass (scratch DB)
uv run alembic current                                 # 0097_project_protocol_metadata (head, local DB back at dev's head)
uv run ruff check --fix . && uv run ruff format . && uv run mypy app/models/external_selection.py
cd "$WT" && python3 scripts/fitness/check_rls_coverage.py && bash scripts/fitness/check_migration_split.sh
```
Expected: the `alembic check` message above, every named test passing, `alembic current` at `0097`.

- [ ] **Step 5: Commit**

```bash
git -C "$WT" add backend/app/models backend/alembic/versions/0098_external_selections.py backend/tests/integration
git -C "$WT" commit -m "feat(external): external_selections table with member-read RLS"
```

---

### Task 2: Schemas, `external_selection_service`, `excluded_article_ids`

seat: backend. Depends on: Task 1. Overlaps: `screening_review_service.py` (adds one function; no other task edits it).

**Files:**
- Create: `backend/app/schemas/external_selection.py`
- Create: `backend/app/services/external_selection_service.py`
- Modify: `backend/app/services/screening_review_service.py` (add `excluded_article_ids` after `included_article_ids`)
- Create: `backend/tests/integration/test_external_selection_service.py`

**Interfaces fixed by this task**

- Schemas (`extra="forbid"` on requests): `ExternalSelectionWrite {article_ids: list[UUID] (1..5000), source: str (stripped, 1..200), selected_on: date | None (not in the future), note: str | None (<= 2000, blank -> None)}`; `ExternalPreviewRequest {article_ids}`; `ExternalPreviewItem {article_id, title: str | None, status: Literal["will_enter","overlap","already_selected","removed_duplicate"]}`; `ExternalPreviewRead {items, entering: int, overlapping: int, already_selected: int, refused: int}` (`entering` counts `will_enter` plus `overlap`; `overlapping` is the subset flagged); `ExternalSkipped {article_id, reason: Literal["removed_duplicate"]}`; `ExternalSelectionResult {selected, already_selected, overlapping, skipped: list[ExternalSkipped]}`; `ExternalSelectionItem {article_id, title: str | None, source, selected_on: date | None, note: str | None, selected_at: datetime, overlap: bool | None}`; `ExternalSelectionRead {items, count, overlap_count: int | None}`; `ExternalSelectionRemoved {article_id}`.
- Service (module-level async functions, like `screening_review_service`): `owned_selection(db, *, project_id, article_id) -> ExternalSelection` (raises `ExternalSelectionNotFoundError`), `active_ids(db, project_id) -> list[UUID]`, `active_count(db, project_id) -> int`, `external_scope_ids(db, project_id) -> list[UUID]`, `preview(db, project_id, article_ids) -> ExternalPreviewRead`, `select_articles(db, project_id, user_id, body) -> ExternalSelectionResult`, `remove(db, project_id, article_id, user_id) -> None`, `read(db, project_id, *, include_overlap) -> ExternalSelectionRead`.
- `screening_review_service.excluded_article_ids(db, project_id) -> frozenset[UUID]`.

- [ ] **Step 1: Write the failing tests**

`backend/tests/integration/test_external_selection_service.py`:

```python
"""external_selection_service on real Postgres: guard, write, preview, overlap, scope ids."""

from __future__ import annotations

from datetime import date
from uuid import UUID

import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.external_selection import ExternalSelection
from app.schemas.external_selection import ExternalSelectionWrite, ExternalSkipped
from app.services import external_selection_service as svc
from app.services.article_read_service import ArticleNotFoundError
from app.services.screening_review_service import excluded_article_ids
from tests.integration.conftest import SEED
from tests.integration.fixtures.review_scope import (
    ReviewScope,
    build_review_scope,
    turn_full_text_off,
)
from tests.integration.helpers.screening_fixtures import (
    add_decision,
    enroll_articles,
    make_screening_article,
    remove_duplicate,
)
from tests.integration.helpers.shared_fixtures import make_project

pytestmark = [pytest.mark.asyncio, pytest.mark.integration]
MANAGER = SEED.primary_profile


def _write(ids: list[UUID], **fields: object) -> ExternalSelectionWrite:
    return ExternalSelectionWrite(article_ids=ids, **{"source": "Hand search", **fields})


async def _rows(db: AsyncSession, project_id: UUID) -> int:
    stmt = select(func.count()).select_from(ExternalSelection).where(
        ExternalSelection.project_id == project_id
    )
    return int((await db.execute(stmt)).scalar_one())


async def _ta_excluded(db: AsyncSession, scope: ReviewScope) -> UUID:
    """A report excluded at title/abstract (the single title/abstract reviewer says exclude)."""
    article = await make_screening_article(db, scope.project_id, title="TA excluded")
    [assignment] = await enroll_articles(db, scope.project_id, [article], by=MANAGER)
    await add_decision(db, assignment, scope.reviewer_1, "exclude", reason="Wrong population")
    return article


# ----------------------------- the rule: internally excluded -----------------------------


async def test_excluded_names_only_exclude_outcomes(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    ta_excluded = await _ta_excluded(db_session, scope)
    excluded = await excluded_article_ids(db_session, scope.project_id)
    # pending/conflict (unresolved), not_retrieved and includes are never excluded
    assert excluded == frozenset({scope.full_text_exclusion, ta_excluded})


async def test_full_text_outcomes_are_ignored_while_full_text_is_off(
    db_session: AsyncSession,
) -> None:
    scope = await build_review_scope(db_session)
    ta_excluded = await _ta_excluded(db_session, scope)
    await turn_full_text_off(db_session, scope.project_id)
    assert await excluded_article_ids(db_session, scope.project_id) == frozenset({ta_excluded})


async def test_an_unconfigured_project_excludes_nothing(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    await make_screening_article(db_session, project_id)
    assert await excluded_article_ids(db_session, project_id) == frozenset()


# ----------------------------- write -----------------------------


async def test_select_writes_the_provenance(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    result = await svc.select_articles(
        db_session,
        scope.project_id,
        MANAGER,
        _write([scope.never_enrolled], selected_on=date(2026, 3, 12), note="From list X"),
    )
    assert (result.selected, result.already_selected, result.overlapping, result.skipped) == (
        1,
        0,
        0,
        [],
    )
    row = await svc.owned_selection(
        db_session, project_id=scope.project_id, article_id=scope.never_enrolled
    )
    assert (row.source, row.selected_on, row.note, row.created_by) == (
        "Hand search",
        date(2026, 3, 12),
        "From list X",
        MANAGER,
    )
    assert row.removed_at is None and row.removed_by is None


async def test_a_second_put_leaves_an_active_selection_untouched(
    db_session: AsyncSession,
) -> None:
    scope = await build_review_scope(db_session)
    await svc.select_articles(db_session, scope.project_id, MANAGER, _write([scope.never_enrolled]))
    again = await svc.select_articles(
        db_session, scope.project_id, MANAGER, _write([scope.never_enrolled], source="Other")
    )
    assert (again.selected, again.already_selected) == (0, 1)
    row = await svc.owned_selection(
        db_session, project_id=scope.project_id, article_id=scope.never_enrolled
    )
    assert row.source == "Hand search"


async def test_a_removed_duplicate_is_skipped_and_the_rest_proceeds(
    db_session: AsyncSession,
) -> None:
    scope = await build_review_scope(db_session)
    result = await svc.select_articles(
        db_session,
        scope.project_id,
        MANAGER,
        _write([scope.removed_duplicate, scope.never_enrolled]),
    )
    assert result.selected == 1
    assert result.skipped == [
        ExternalSkipped(article_id=scope.removed_duplicate, reason="removed_duplicate")
    ]
    assert await svc.active_ids(db_session, scope.project_id) == [scope.never_enrolled]


async def test_a_foreign_article_refuses_the_whole_request_and_writes_nothing(
    db_session: AsyncSession,
) -> None:
    scope = await build_review_scope(db_session)
    foreign = await make_screening_article(db_session, SEED.secondary_project, title="FOREIGN")
    with pytest.raises(ArticleNotFoundError):
        await svc.select_articles(
            db_session, scope.project_id, MANAGER, _write([scope.never_enrolled, foreign])
        )
    assert await _rows(db_session, scope.project_id) == 0


async def test_remove_records_who_and_when_and_ends_ownership(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    await svc.select_articles(db_session, scope.project_id, MANAGER, _write([scope.never_enrolled]))
    await svc.remove(db_session, scope.project_id, scope.never_enrolled, MANAGER)
    with pytest.raises(svc.ExternalSelectionNotFoundError):
        await svc.owned_selection(
            db_session, project_id=scope.project_id, article_id=scope.never_enrolled
        )
    row = (
        await db_session.execute(
            select(ExternalSelection).where(ExternalSelection.project_id == scope.project_id)
        )
    ).scalar_one()
    assert row.removed_by == MANAGER and row.removed_at is not None


async def test_selecting_again_after_a_removal_reuses_the_row(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    await svc.select_articles(db_session, scope.project_id, MANAGER, _write([scope.never_enrolled]))
    await svc.remove(db_session, scope.project_id, scope.never_enrolled, MANAGER)
    again = await svc.select_articles(
        db_session, scope.project_id, MANAGER, _write([scope.never_enrolled], source="Registry")
    )
    assert again.selected == 1
    row = await svc.owned_selection(
        db_session, project_id=scope.project_id, article_id=scope.never_enrolled
    )
    assert (row.source, row.removed_at, row.removed_by) == ("Registry", None, None)
    assert await _rows(db_session, scope.project_id) == 1


async def test_the_guard_does_not_cross_projects(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    other = await make_project(db_session)
    theirs = await make_screening_article(db_session, other, title="Theirs")
    await svc.select_articles(db_session, other, MANAGER, _write([theirs]))
    with pytest.raises(svc.ExternalSelectionNotFoundError):
        await svc.owned_selection(db_session, project_id=scope.project_id, article_id=theirs)
    with pytest.raises(svc.ExternalSelectionNotFoundError):
        await svc.remove(db_session, scope.project_id, theirs, MANAGER)
    assert await svc.active_ids(db_session, other) == [theirs]


# ----------------------------- preview, scope ids, read -----------------------------


async def test_preview_classifies_each_report_and_writes_nothing(
    db_session: AsyncSession,
) -> None:
    scope = await build_review_scope(db_session)
    await svc.select_articles(db_session, scope.project_id, MANAGER, _write([scope.never_enrolled]))
    ids = [
        scope.never_enrolled,
        scope.full_text_exclusion,
        scope.removed_duplicate,
        scope.inclusion_a,
    ]
    preview = await svc.preview(db_session, scope.project_id, ids)
    by_id = {item.article_id: item for item in preview.items}
    assert by_id[scope.never_enrolled].status == "already_selected"
    assert by_id[scope.full_text_exclusion].status == "overlap"
    assert by_id[scope.removed_duplicate].status == "removed_duplicate"
    assert by_id[scope.inclusion_a].status == "will_enter"
    assert by_id[scope.inclusion_a].title == "Inclusion A"
    assert (
        preview.entering,
        preview.overlapping,
        preview.already_selected,
        preview.refused,
    ) == (2, 1, 1, 1)
    assert await _rows(db_session, scope.project_id) == 1


async def test_the_external_scope_is_selected_minus_overlaps(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    await svc.select_articles(
        db_session,
        scope.project_id,
        MANAGER,
        _write([scope.never_enrolled, scope.inclusion_a, scope.full_text_exclusion]),
    )
    assert set(await svc.external_scope_ids(db_session, scope.project_id)) == {
        scope.never_enrolled,
        scope.inclusion_a,
    }
    assert await svc.active_count(db_session, scope.project_id) == 3  # the overlap still counts


async def test_removing_the_selection_resolves_the_overlap(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    await svc.select_articles(
        db_session, scope.project_id, MANAGER, _write([scope.full_text_exclusion])
    )
    assert await svc.external_scope_ids(db_session, scope.project_id) == []
    await svc.remove(db_session, scope.project_id, scope.full_text_exclusion, MANAGER)
    assert await svc.active_count(db_session, scope.project_id) == 0


async def test_an_article_removed_as_a_duplicate_leaves_the_scope_and_the_count(
    db_session: AsyncSession,
) -> None:
    scope = await build_review_scope(db_session)
    await svc.select_articles(db_session, scope.project_id, MANAGER, _write([scope.never_enrolled]))
    await remove_duplicate(db_session, scope.project_id, scope.never_enrolled, scope.inclusion_a)
    assert await svc.active_ids(db_session, scope.project_id) == []
    assert await svc.active_count(db_session, scope.project_id) == 0


async def test_the_read_flags_overlaps_only_when_asked(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    await svc.select_articles(
        db_session,
        scope.project_id,
        MANAGER,
        _write([scope.never_enrolled, scope.full_text_exclusion], selected_on=date(2026, 1, 5)),
    )
    manager_view = await svc.read(db_session, scope.project_id, include_overlap=True)
    flags = {item.article_id: item.overlap for item in manager_view.items}
    assert flags == {scope.never_enrolled: False, scope.full_text_exclusion: True}
    assert (manager_view.count, manager_view.overlap_count) == (2, 1)
    assert {item.title for item in manager_view.items} == {"Never enrolled", "Full-text exclusion"}
    member_view = await svc.read(db_session, scope.project_id, include_overlap=False)
    assert all(item.overlap is None for item in member_view.items)
    assert (member_view.count, member_view.overlap_count) == (2, None)
    assert {item.selected_on for item in member_view.items} == {date(2026, 1, 5)}
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd "$WT/backend" && uv run alembic upgrade head && uv run pytest tests/integration/test_external_selection_service.py -q -p no:randomly`
Expected: collection error `ModuleNotFoundError: app.schemas.external_selection`.

- [ ] **Step 3: Implement**

`backend/app/schemas/external_selection.py` (class docstrings and `Field(description=...)` are published in `openapi.json`):

```python
"""External selection contracts (spec 5.6): reports chosen outside prumo."""

from __future__ import annotations

from datetime import UTC, date, datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator

MAX_SELECTION_IDS = 5000

ExternalPreviewStatus = Literal["will_enter", "overlap", "already_selected", "removed_duplicate"]


class ExternalPreviewRequest(BaseModel):
    """The reports a manager is about to select."""

    model_config = ConfigDict(extra="forbid")

    article_ids: list[UUID] = Field(min_length=1, max_length=MAX_SELECTION_IDS)


class ExternalSelectionWrite(ExternalPreviewRequest):
    """Select reports as chosen outside prumo: one source, one optional date, one optional note."""

    source: str = Field(min_length=1, max_length=200, description="Where the reports were chosen.")
    selected_on: date | None = Field(default=None, description="When they were chosen.")
    note: str | None = Field(default=None, max_length=2000)

    @field_validator("source")
    @classmethod
    def _strip_source(cls, value: str) -> str:
        stripped = value.strip()
        if not stripped:
            raise ValueError("source must not be blank")
        return stripped

    @field_validator("note")
    @classmethod
    def _blank_note_is_none(cls, value: str | None) -> str | None:
        return value.strip() or None if value is not None else None

    @field_validator("selected_on")
    @classmethod
    def _not_in_the_future(cls, value: date | None) -> date | None:
        if value is not None and value > datetime.now(UTC).date():
            raise ValueError("selected_on must not be in the future")
        return value


class ExternalPreviewItem(BaseModel):
    article_id: UUID
    title: str | None
    status: ExternalPreviewStatus = Field(
        description="`overlap` enters but is left out of the scope until resolved; "
        "`removed_duplicate` is refused."
    )


class ExternalPreviewRead(BaseModel):
    """Exactly which reports a selection would add. Advisory: the write recomputes it."""

    items: list[ExternalPreviewItem]
    entering: int = Field(description="`will_enter` plus `overlap`.")
    overlapping: int = Field(description="The part of `entering` that is internally excluded.")
    already_selected: int
    refused: int


class ExternalSkipped(BaseModel):
    article_id: UUID
    reason: Literal["removed_duplicate"]


class ExternalSelectionResult(BaseModel):
    selected: int = Field(description="Rows written, re-selections included.")
    already_selected: int
    overlapping: int = Field(description="The part of `selected` that is internally excluded.")
    skipped: list[ExternalSkipped]


class ExternalSelectionItem(BaseModel):
    article_id: UUID
    title: str | None
    source: str
    selected_on: date | None
    note: str | None
    selected_at: datetime
    overlap: bool | None = Field(
        description="Internally excluded, so out of the external scope. Managers only; null otherwise."
    )


class ExternalSelectionRead(BaseModel):
    """The project's active external selection, newest first."""

    items: list[ExternalSelectionItem]
    count: int
    overlap_count: int | None = Field(description="Managers only; null otherwise.")


class ExternalSelectionRemoved(BaseModel):
    article_id: UUID
```

`backend/app/services/screening_review_service.py`, directly after `included_article_ids` (import `ProjectRepository`, `TITLE_ABSTRACT`, `FULL_TEXT` already present there):

```python
async def excluded_article_ids(db: AsyncSession, project_id: UUID) -> frozenset[UUID]:
    """Articles whose CURRENT outcome in a live phase is ``exclude``: THE "internally excluded" rule.

    The sibling of ``included_article_ids``: title/abstract always (when configured),
    full text only while it is on. Pending, conflict and ``not_retrieved`` have no
    ``exclude`` outcome, so they never appear here. Outcomes only: no decision,
    reviewer or conflict leaves this function.
    """
    project = await ProjectRepository(db).get_by_id(project_id)
    project_settings = project.settings if project else None
    repo = ScreeningRepository(db)
    excluded: set[UUID] = set()
    for phase in (TITLE_ABSTRACT, FULL_TEXT):
        count = reviewer_count_of(project_settings, phase)
        if count is None:
            continue
        snapshots = await assignment_states(
            db, project_id=project_id, phase=phase, reviewer_count=count
        )
        gone = {
            assignment_id
            for assignment_id, snap in snapshots.items()
            if snap.state.outcome is not None and snap.state.outcome.decision == "exclude"
        }
        if not gone:
            continue
        by_article = await repo.live_assignment_ids_by_article(project_id=project_id, phase=phase)
        excluded |= {article for article, assignment in by_article.items() if assignment in gone}
    return frozenset(excluded)
```

`backend/app/services/external_selection_service.py`:

```python
"""External selections (spec 5.6): the guard, the write, the preview, the read and the scope rule.

``owned_selection`` is THE selection-in-project guard (`backend/AGENTS.md` § Ownership
guards): the ACTIVE selection of an article in its project, scope in the WHERE clause;
a missing, foreign or removed one raise the same error. ``external_scope_ids`` is THE
external scope rule: the active selection of live articles minus the internally
excluded (``screening_review_service.excluded_article_ids``). Nothing re-derives either.
"""

from __future__ import annotations

from collections.abc import Sequence
from uuid import UUID

from sqlalchemy import Select, and_, func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.article import Article
from app.models.external_selection import ExternalSelection
from app.repositories.duplicate_predicates import removed_duplicate
from app.repositories.screening_repository import ScreeningRepository
from app.schemas.external_selection import (
    ExternalPreviewItem,
    ExternalPreviewRead,
    ExternalPreviewStatus,
    ExternalSelectionItem,
    ExternalSelectionRead,
    ExternalSelectionResult,
    ExternalSelectionWrite,
    ExternalSkipped,
)
from app.services.article_read_service import owned_articles
from app.services.screening_review_service import excluded_article_ids


class ExternalSelectionNotFoundError(Exception):
    """No ACTIVE selection of that article in this project (missing, foreign or removed)."""


async def owned_selection(
    db: AsyncSession, *, project_id: UUID, article_id: UUID
) -> ExternalSelection:
    stmt = select(ExternalSelection).where(
        ExternalSelection.project_id == project_id,
        ExternalSelection.article_id == article_id,
        ExternalSelection.removed_at.is_(None),
    )
    row = (await db.execute(stmt)).scalar_one_or_none()
    if row is None:
        raise ExternalSelectionNotFoundError("External selection not found")
    return row


def _active_live(project_id: UUID) -> Select[tuple[ExternalSelection]]:
    """Active selections whose article is still in the project and is not a removed duplicate."""
    return (
        select(ExternalSelection)
        .join(
            Article,
            and_(
                Article.id == ExternalSelection.article_id,
                Article.project_id == ExternalSelection.project_id,
            ),
        )
        .where(
            ExternalSelection.project_id == project_id,
            ExternalSelection.removed_at.is_(None),
            ~removed_duplicate(Article),
        )
    )


async def active_ids(db: AsyncSession, project_id: UUID) -> list[UUID]:
    stmt = _active_live(project_id).with_only_columns(ExternalSelection.article_id)
    return sorted((await db.execute(stmt)).scalars().all())


async def active_count(db: AsyncSession, project_id: UUID) -> int:
    stmt = _active_live(project_id).with_only_columns(func.count())
    return int((await db.execute(stmt)).scalar_one())


async def external_scope_ids(db: AsyncSession, project_id: UUID) -> list[UUID]:
    selected = await active_ids(db, project_id)
    if not selected:
        return []
    excluded = await excluded_article_ids(db, project_id)
    return [article_id for article_id in selected if article_id not in excluded]


async def preview(
    db: AsyncSession, project_id: UUID, article_ids: Sequence[UUID]
) -> ExternalPreviewRead:
    ids = await owned_articles(db, project_id=project_id, article_ids=article_ids)
    titles = dict(
        (
            await db.execute(
                select(Article.id, Article.title).where(
                    Article.id.in_(ids), Article.project_id == project_id
                )
            )
        ).tuples()
    )
    removed = await ScreeningRepository(db).removed_among(project_id=project_id, article_ids=ids)
    active = set(await active_ids(db, project_id))
    excluded = await excluded_article_ids(db, project_id)
    items: list[ExternalPreviewItem] = []
    for article_id in ids:
        status: ExternalPreviewStatus
        if article_id in removed:
            status = "removed_duplicate"
        elif article_id in active:
            status = "already_selected"
        elif article_id in excluded:
            status = "overlap"
        else:
            status = "will_enter"
        items.append(
            ExternalPreviewItem(article_id=article_id, title=titles.get(article_id), status=status)
        )
    overlapping = sum(1 for item in items if item.status == "overlap")
    will_enter = sum(1 for item in items if item.status == "will_enter")
    return ExternalPreviewRead(
        items=items,
        entering=will_enter + overlapping,
        overlapping=overlapping,
        already_selected=sum(1 for item in items if item.status == "already_selected"),
        refused=sum(1 for item in items if item.status == "removed_duplicate"),
    )


async def select_articles(
    db: AsyncSession, project_id: UUID, user_id: UUID, body: ExternalSelectionWrite
) -> ExternalSelectionResult:
    """Select the reports; an ACTIVE selection is left alone, a removed one is re-selected.

    One ``INSERT ... ON CONFLICT DO UPDATE ... WHERE removed_at IS NOT NULL``: the
    returned ids are exactly the rows written. A foreign or unknown id raises
    ``ArticleNotFoundError`` for the whole request before anything is written.
    """
    ids = await owned_articles(db, project_id=project_id, article_ids=body.article_ids)
    removed = await ScreeningRepository(db).removed_among(project_id=project_id, article_ids=ids)
    enterable = [article_id for article_id in ids if article_id not in removed]
    skipped = [
        ExternalSkipped(article_id=article_id, reason="removed_duplicate")
        for article_id in ids
        if article_id in removed
    ]
    written: list[UUID] = []
    if enterable:
        insertion = insert(ExternalSelection).values(
            [
                {
                    "project_id": project_id,
                    "article_id": article_id,
                    "source": body.source,
                    "selected_on": body.selected_on,
                    "note": body.note,
                    "created_by": user_id,
                }
                for article_id in enterable
            ]
        )
        stmt = insertion.on_conflict_do_update(
            index_elements=["project_id", "article_id"],
            set_={
                "source": insertion.excluded.source,
                "selected_on": insertion.excluded.selected_on,
                "note": insertion.excluded.note,
                "created_by": insertion.excluded.created_by,
                "created_at": func.now(),
                "removed_at": None,
                "removed_by": None,
            },
            where=ExternalSelection.removed_at.is_not(None),
        ).returning(ExternalSelection.article_id)
        written = list((await db.execute(stmt)).scalars().all())
    excluded = await excluded_article_ids(db, project_id) if written else frozenset()
    return ExternalSelectionResult(
        selected=len(written),
        already_selected=len(enterable) - len(written),
        overlapping=sum(1 for article_id in written if article_id in excluded),
        skipped=skipped,
    )


async def remove(db: AsyncSession, project_id: UUID, article_id: UUID, user_id: UUID) -> None:
    row = await owned_selection(db, project_id=project_id, article_id=article_id)
    row.removed_at = func.now()
    row.removed_by = user_id
    await db.flush()
    await db.refresh(row)


async def read(
    db: AsyncSession, project_id: UUID, *, include_overlap: bool
) -> ExternalSelectionRead:
    stmt = (
        _active_live(project_id)
        .with_only_columns(
            ExternalSelection.article_id,
            Article.title,
            ExternalSelection.source,
            ExternalSelection.selected_on,
            ExternalSelection.note,
            ExternalSelection.created_at,
        )
        .order_by(ExternalSelection.created_at.desc(), ExternalSelection.article_id)
    )
    rows = (await db.execute(stmt)).all()
    excluded = await excluded_article_ids(db, project_id) if include_overlap else None
    items = [
        ExternalSelectionItem(
            article_id=row.article_id,
            title=row.title,
            source=row.source,
            selected_on=row.selected_on,
            note=row.note,
            selected_at=row.created_at,
            overlap=None if excluded is None else row.article_id in excluded,
        )
        for row in rows
    ]
    return ExternalSelectionRead(
        items=items,
        count=len(items),
        overlap_count=None if excluded is None else sum(1 for item in items if item.overlap),
    )
```

- [ ] **Step 4: Verify**

```bash
cd "$WT/backend"
uv run pytest tests/integration/test_external_selection_service.py -q -p no:randomly      # all pass
uv run pytest tests/integration/test_article_scope_resolver.py tests/integration/test_screening_review_service.py -q -p no:randomly   # unchanged, still pass (ignore a missing file)
uv run alembic downgrade 0097_project_protocol_metadata && uv run alembic current         # 0097_project_protocol_metadata
uv run ruff check --fix . && uv run ruff format . && uv run mypy app/services/external_selection_service.py app/schemas/external_selection.py app/services/screening_review_service.py
cd "$WT" && python3 scripts/fitness/check_layered_arch.py && python3 scripts/fitness/check_scope_guards.py
```
Expected: every named test passes (the `remove` test relies on `db.refresh` after the `func.now()` assignment; if SQLAlchemy complains about assigning a SQL expression, set `removed_at=datetime.now(UTC)` instead and keep the test), the layering and scope-guard gates exit 0, the local DB is back at `0097`.

- [ ] **Step 5: Commit**

```bash
git -C "$WT" add backend/app backend/tests
git -C "$WT" commit -m "feat(external): selection service, preview and the internally-excluded rule"
```

---

### Task 3: Endpoints, authorization tests, guard registration, API types

seat: backend. Depends on: Task 2. Overlaps: `backend/app/api/v1/router.py` (one include line), `backend/AGENTS.md` (one enumeration line), `frontend/types/api/*` (regenerated).

**Files:**
- Create: `backend/app/api/v1/endpoints/external_selection.py`
- Modify: `backend/app/api/v1/router.py` (include the router, beside `duplicates`)
- Modify: `backend/AGENTS.md` (Ownership guards, "Row-in-parent" enumeration)
- Create: `backend/tests/integration/test_external_selection_endpoints.py`
- Regenerate: `frontend/types/api/openapi.json`, `frontend/types/api/schema.d.ts`

**Contract**

| Route | Who | Success | Errors |
|---|---|---|---|
| `GET /api/v1/projects/{project_id}/external-selection` | any member | `ApiResponse[ExternalSelectionRead]` (`overlap`/`overlap_count` null unless manager) | 403 non-member |
| `POST /api/v1/projects/{project_id}/external-selection/preview` | manager | `ApiResponse[ExternalPreviewRead]` | 403 reviewer/outsider, 404 foreign article, 422 |
| `PUT /api/v1/projects/{project_id}/external-selection` | manager | `ApiResponse[ExternalSelectionResult]` | 403, 404 foreign article (nothing written), 422 (blank source, future date, 0 or >5000 ids) |
| `DELETE /api/v1/projects/{project_id}/external-selection` (body `article_ids`, 1..5000) | manager | `ApiResponse[ExternalSelectionRemoved]` (`removed` count) | 403, 404 if any id has no active selection here (all or none) |

- [ ] **Step 1: Write the failing tests**

`backend/tests/integration/test_external_selection_endpoints.py` (view `test_duplicate_verdicts.py` for the exact `client_as`/`add_member` call style and mirror it; the role matrix below is the contract):

```python
"""External selection endpoints: roles, 404-class foreign ids, validation, and the writes."""

from __future__ import annotations

from datetime import date, timedelta
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.external_selection import ExternalSelection
from tests.integration.conftest import SEED
from tests.integration.fixtures.review_scope import ReviewScope, build_review_scope
from tests.integration.helpers.engine_setup import client_as
from tests.integration.helpers.screening_fixtures import add_member, make_screening_article

pytestmark = [pytest.mark.asyncio, pytest.mark.integration]

MANAGER = SEED.primary_profile
REVIEWER = SEED.reviewer_profile
OUTSIDER = SEED.outsider_profile


def _url(project_id: UUID, suffix: str = "") -> str:
    return f"/api/v1/projects/{project_id}/external-selection{suffix}"


async def _scope_with_reviewer(db: AsyncSession) -> ReviewScope:
    scope = await build_review_scope(db)
    await add_member(db, scope.project_id, REVIEWER, role="reviewer")
    return scope


async def _row_count(db: AsyncSession, project_id: UUID) -> int:
    stmt = select(func.count()).select_from(ExternalSelection).where(
        ExternalSelection.project_id == project_id
    )
    return int((await db.execute(stmt)).scalar_one())


def _body(ids: list[UUID], **fields: object) -> dict[str, object]:
    return {"article_ids": [str(i) for i in ids], "source": "Hand search", **fields}


async def _put(client: AsyncClient, project_id: UUID, ids: list[UUID], **fields: object):
    return await client.put(_url(project_id), json=_body(ids, **fields))


# ----------------------------- writes: manager only -----------------------------


async def test_a_manager_selects_then_reads_the_provenance(db_session: AsyncSession) -> None:
    scope = await _scope_with_reviewer(db_session)
    async with client_as(MANAGER, db_session) as client:
        put = await _put(client, scope.project_id, [scope.never_enrolled], selected_on="2026-03-12")
        assert put.status_code == 200
        assert put.json()["data"] == {
            "selected": 1,
            "already_selected": 0,
            "overlapping": 0,
            "skipped": [],
        }
        got = await client.get(_url(scope.project_id))
    [item] = got.json()["data"]["items"]
    assert (item["article_id"], item["source"], item["selected_on"]) == (
        str(scope.never_enrolled),
        "Hand search",
        "2026-03-12",
    )
    assert got.json()["data"]["overlap_count"] == 0


@pytest.mark.parametrize("who", [REVIEWER, OUTSIDER], ids=["reviewer", "outsider"])
async def test_only_a_manager_may_write_or_preview(
    db_session: AsyncSession, who: UUID
) -> None:
    scope = await _scope_with_reviewer(db_session)
    async with client_as(MANAGER, db_session) as client:
        await _put(client, scope.project_id, [scope.never_enrolled])
    async with client_as(who, db_session) as client:
        put = await _put(client, scope.project_id, [scope.inclusion_a])
        preview = await client.post(
            _url(scope.project_id, "/preview"), json={"article_ids": [str(scope.inclusion_a)]}
        )
        delete = await client.delete(_url(scope.project_id, f"/{scope.never_enrolled}"))
    assert (put.status_code, preview.status_code, delete.status_code) == (403, 403, 403)
    assert await _row_count(db_session, scope.project_id) == 1  # nothing written, nothing removed


async def test_a_foreign_article_is_a_404_and_writes_nothing(db_session: AsyncSession) -> None:
    scope = await _scope_with_reviewer(db_session)
    foreign = await make_screening_article(db_session, SEED.secondary_project, title="FOREIGN")
    async with client_as(MANAGER, db_session) as client:
        put = await _put(client, scope.project_id, [scope.never_enrolled, foreign])
        preview = await client.post(
            _url(scope.project_id, "/preview"), json={"article_ids": [str(foreign)]}
        )
        unknown = await _put(client, scope.project_id, [uuid4()])
    assert (put.status_code, preview.status_code, unknown.status_code) == (404, 404, 404)
    assert put.json()["error"]["code"] == unknown.json()["error"]["code"]  # no existence oracle
    assert await _row_count(db_session, scope.project_id) == 0


@pytest.mark.parametrize(
    "fields",
    [
        {"source": "   "},
        {"source": "x" * 201},
        {"selected_on": (date.today() + timedelta(days=1)).isoformat()},
        {"note": "n" * 2001},
        {"unexpected": True},
    ],
    ids=["blank_source", "long_source", "future_date", "long_note", "extra_field"],
)
async def test_invalid_bodies_are_422(db_session: AsyncSession, fields: dict[str, object]) -> None:
    scope = await _scope_with_reviewer(db_session)
    async with client_as(MANAGER, db_session) as client:
        response = await _put(client, scope.project_id, [scope.never_enrolled], **fields)
    assert response.status_code == 422
    assert await _row_count(db_session, scope.project_id) == 0


async def test_an_empty_or_oversized_id_list_is_422(db_session: AsyncSession) -> None:
    scope = await _scope_with_reviewer(db_session)
    async with client_as(MANAGER, db_session) as client:
        empty = await _put(client, scope.project_id, [])
        huge = await _put(client, scope.project_id, [uuid4() for _ in range(5001)])
    assert (empty.status_code, huge.status_code) == (422, 422)


async def test_the_preview_counts_what_the_write_will_do(db_session: AsyncSession) -> None:
    scope = await _scope_with_reviewer(db_session)
    ids = [scope.never_enrolled, scope.full_text_exclusion, scope.removed_duplicate]
    async with client_as(MANAGER, db_session) as client:
        preview = await client.post(
            _url(scope.project_id, "/preview"),
            json={"article_ids": [str(i) for i in ids]},
        )
        assert await _row_count(db_session, scope.project_id) == 0
        put = await _put(client, scope.project_id, ids)
    data = preview.json()["data"]
    assert (data["entering"], data["overlapping"], data["refused"]) == (2, 1, 1)
    assert put.json()["data"]["selected"] == data["entering"]
    assert put.json()["data"]["overlapping"] == data["overlapping"]
    assert [s["reason"] for s in put.json()["data"]["skipped"]] == ["removed_duplicate"]


# ----------------------------- delete -----------------------------


async def test_a_manager_removes_a_selection_and_a_second_remove_is_404(
    db_session: AsyncSession,
) -> None:
    scope = await _scope_with_reviewer(db_session)
    async with client_as(MANAGER, db_session) as client:
        await _put(client, scope.project_id, [scope.never_enrolled])
        first = await client.delete(_url(scope.project_id, f"/{scope.never_enrolled}"))
        second = await client.delete(_url(scope.project_id, f"/{scope.never_enrolled}"))
        got = await client.get(_url(scope.project_id))
    assert first.status_code == 200
    assert first.json()["data"] == {"article_id": str(scope.never_enrolled)}
    assert second.status_code == 404
    assert got.json()["data"]["items"] == []


async def test_a_manager_cannot_remove_another_projects_selection(
    db_session: AsyncSession,
) -> None:
    scope = await _scope_with_reviewer(db_session)
    other_article = await make_screening_article(db_session, SEED.secondary_project, title="Other")
    db_session.add(
        ExternalSelection(
            project_id=SEED.secondary_project,
            article_id=other_article,
            source="Elsewhere",
            created_by=MANAGER,
        )
    )
    await db_session.flush()
    async with client_as(MANAGER, db_session) as client:
        response = await client.delete(_url(scope.project_id, f"/{other_article}"))
    assert response.status_code == 404
    assert await _row_count(db_session, SEED.secondary_project) == 1


# ----------------------------- read -----------------------------


async def test_a_reviewer_reads_source_and_date_but_never_the_overlap_flag(
    db_session: AsyncSession,
) -> None:
    scope = await _scope_with_reviewer(db_session)
    async with client_as(MANAGER, db_session) as client:
        await _put(
            client,
            scope.project_id,
            [scope.never_enrolled, scope.full_text_exclusion],
            selected_on="2026-01-05",
        )
        manager_view = (await client.get(_url(scope.project_id))).json()["data"]
    async with client_as(REVIEWER, db_session) as client:
        response = await client.get(_url(scope.project_id))
    member_view = response.json()["data"]
    assert response.status_code == 200
    assert manager_view["overlap_count"] == 1
    assert member_view["overlap_count"] is None
    assert {i["overlap"] for i in member_view["items"]} == {None}
    assert {(i["source"], i["selected_on"]) for i in member_view["items"]} == {
        ("Hand search", "2026-01-05")
    }
    assert set(member_view["items"][0]) == {
        "article_id",
        "title",
        "source",
        "selected_on",
        "note",
        "selected_at",
        "overlap",
    }  # outcomes only: no reviewer, decision or conflict field


async def test_an_outsider_cannot_read_the_selection(db_session: AsyncSession) -> None:
    scope = await _scope_with_reviewer(db_session)
    async with client_as(OUTSIDER, db_session) as client:
        response = await client.get(_url(scope.project_id))
    assert response.status_code == 403
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd "$WT/backend" && uv run alembic upgrade head && uv run pytest tests/integration/test_external_selection_endpoints.py -q -p no:randomly`
Expected: every test fails with a 404/405 (route not registered), not an import error.

- [ ] **Step 3: Implement**

`backend/app/api/v1/endpoints/external_selection.py`, following `duplicates.py`'s style (read it first for the exact `limiter`, `get_db`, `get_current_user` and `ApiResponse` imports and the `require_project_scope`/`require_project_manager` dependency usage; copy them, do not invent):

```python
"""External selection endpoints (spec 5.6): reports chosen outside prumo."""

from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps.security import is_project_manager, require_project_manager, require_project_scope
from app.core.deps import DbSession  # use the alias duplicates.py uses
from app.core.rate_limit import limiter
from app.schemas.common import ApiResponse
from app.schemas.external_selection import (
    ExternalPreviewRead,
    ExternalPreviewRequest,
    ExternalSelectionRead,
    ExternalSelectionRemoved,
    ExternalSelectionResult,
    ExternalSelectionWrite,
)
from app.services import external_selection_service as service
from app.services.article_read_service import ArticleNotFoundError

router = APIRouter()

_ARTICLE_404 = {"description": "An article does not exist in this project."}
_FORBIDDEN = {"description": "The caller is not a manager of this project."}


def _trace(request: Request) -> str | None:
    return getattr(request.state, "trace_id", None)


@router.get(
    "/projects/{project_id}/external-selection",
    response_model=ApiResponse[ExternalSelectionRead],
    responses={403: {"description": "The caller is not a member of this project."}},
)
@limiter.limit("60/minute")
async def get_external_selection(
    request: Request, project_id: UUID, db: DbSession, user=Depends(require_project_scope)
) -> ApiResponse[ExternalSelectionRead]:
    """The project's active external selection; the overlap flag is for managers only."""
    manager = await is_project_manager(db, project_id=project_id, user_id=user.id)
    data = await service.read(db, project_id, include_overlap=manager)
    return ApiResponse.success(data, trace_id=_trace(request))


@router.post(
    "/projects/{project_id}/external-selection/preview",
    response_model=ApiResponse[ExternalPreviewRead],
    responses={403: _FORBIDDEN, 404: _ARTICLE_404},
)
@limiter.limit("30/minute")
async def preview_external_selection(
    request: Request,
    project_id: UUID,
    body: ExternalPreviewRequest,
    db: DbSession,
    user=Depends(require_project_manager),
) -> ApiResponse[ExternalPreviewRead]:
    """Which of these reports a selection would add, flag or refuse. Writes nothing."""
    try:
        data = await service.preview(db, project_id, body.article_ids)
    except ArticleNotFoundError as exc:
        raise HTTPException(status_code=404, detail="Article not found") from exc
    return ApiResponse.success(data, trace_id=_trace(request))


@router.put(
    "/projects/{project_id}/external-selection",
    response_model=ApiResponse[ExternalSelectionResult],
    responses={403: _FORBIDDEN, 404: _ARTICLE_404},
)
@limiter.limit("20/minute")
async def put_external_selection(
    request: Request,
    project_id: UUID,
    body: ExternalSelectionWrite,
    db: DbSession,
    user=Depends(require_project_manager),
) -> ApiResponse[ExternalSelectionResult]:
    """Select these reports as chosen outside prumo. An active selection is left alone."""
    try:
        data = await service.select_articles(db, project_id, user.id, body)
    except ArticleNotFoundError as exc:
        raise HTTPException(status_code=404, detail="Article not found") from exc
    await db.commit()
    return ApiResponse.success(data, trace_id=_trace(request))


@router.delete(
    "/projects/{project_id}/external-selection/{article_id}",
    response_model=ApiResponse[ExternalSelectionRemoved],
    responses={403: _FORBIDDEN, 404: {"description": "No active selection of this article."}},
)
@limiter.limit("60/minute")
async def delete_external_selection(
    request: Request,
    project_id: UUID,
    article_id: UUID,
    db: DbSession,
    user=Depends(require_project_manager),
) -> ApiResponse[ExternalSelectionRemoved]:
    """Remove a selection (soft). This is how an overlap is resolved."""
    try:
        await service.remove(db, project_id, article_id, user.id)
    except service.ExternalSelectionNotFoundError as exc:
        raise HTTPException(status_code=404, detail="External selection not found") from exc
    await db.commit()
    return ApiResponse.success(ExternalSelectionRemoved(article_id=article_id), trace_id=_trace(request))
```

Adapt the dependency names to what `duplicates.py` actually imports (a manager dependency returning the user, `is_project_manager`'s real signature). `backend/app/api/v1/router.py`: `api_router.include_router(external_selection.router, tags=["external-selection"])` next to `duplicates`.

`backend/AGENTS.md`, in the Ownership guards "Row-in-parent" list add one line in the existing style: ``- `external_selection_service.owned_selection(db, *, project_id, article_id)`: an ACTIVE external selection of an article in its project (missing, foreign or removed raise `ExternalSelectionNotFoundError`, answered 404). The "is it in the external scope" rule is `external_selection_service.external_scope_ids`.``

- [ ] **Step 4: Verify**

```bash
cd "$WT/backend"
uv run pytest tests/integration/test_external_selection_endpoints.py tests/integration/test_external_selection_service.py -q -p no:randomly   # all pass
uv run alembic downgrade 0097_project_protocol_metadata && uv run alembic current        # 0097_project_protocol_metadata
uv run ruff check --fix . && uv run ruff format . && uv run mypy app/api/v1/endpoints/external_selection.py
cd "$WT"
python3 scripts/fitness/check_scope_guards.py && python3 scripts/fitness/check_layered_arch.py   # exit 0
grep -n "owned_selection" backend/AGENTS.md                                                      # one line
npm run generate:api-types && git status --short frontend/types/api                              # openapi.json + schema.d.ts modified
grep -c "external-selection" frontend/types/api/openapi.json                                     # >= 4
```
Expected: every test passes, the generated types list the four routes with typed `ExternalSelectionRead`/`ExternalSelectionResult` envelopes.

- [ ] **Step 5: Commit**

```bash
git -C "$WT" add backend frontend/types/api
git -C "$WT" commit -m "feat(external): selection endpoints, manager-only writes and the guard registration"
```

---

### Task 4: `scope=external` resolves, `external_selected`, delete the 409

seat: backend. Depends on: Task 3. Overlaps: files owned by `scope_ui` (listed below) and `frontend/types/api/*`.

**Files:**
- Modify: `backend/app/services/article_scope_service.py` (`resolve_scope`, drop `ScopeUnavailableError`)
- Modify: `backend/app/schemas/article_scope.py` (`ArticleScopeRead.external_selected`)
- Modify: `backend/app/schemas/common.py` (delete `ApiErrorCode.SCOPE_UNAVAILABLE`)
- Modify: `backend/app/api/v1/endpoints/article_scope.py` (remove the `ScopeUnavailableError` mapping and the 409 `responses` entry)
- Modify tests: `backend/tests/integration/test_article_scope_endpoint.py`, `test_extraction_export_scope.py`, `test_extraction_batch_scope.py` (and any other file that imports `ScopeUnavailableError`: `grep -rn "ScopeUnavailableError\|SCOPE_UNAVAILABLE" backend` is the checklist)
- Create: `backend/tests/integration/test_external_scope.py`
- Regenerate: `frontend/types/api/*`

Read `article_scope_service.py` as shipped by `scope_ui`/`scope_api` before editing: only the `external` branch and the `ArticleScopeRead(...)` construction change; the `included` and `all` paths, `screening` and `awaiting_full_text` stay as they are.

- [ ] **Step 1: Write the failing tests**

`backend/tests/integration/test_external_scope.py`:

```python
"""scope=external end to end: the resolver, the HTTP read, export and AI batches."""

from __future__ import annotations

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.schemas.external_selection import ExternalSelectionWrite
from app.services import external_selection_service as selection
from app.services.article_scope_service import resolve_scope
from tests.integration.conftest import SEED
from tests.integration.fixtures.review_scope import ReviewScope, build_review_scope
from tests.integration.helpers.engine_setup import client_as

pytestmark = [pytest.mark.asyncio, pytest.mark.integration]
MANAGER = SEED.primary_profile


async def _select(db: AsyncSession, scope: ReviewScope, *ids) -> None:
    await selection.select_articles(
        db, scope.project_id, MANAGER, ExternalSelectionWrite(article_ids=list(ids), source="Registry")
    )


async def test_external_resolves_to_the_selection_minus_overlaps(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    await _select(db_session, scope, scope.never_enrolled, scope.full_text_exclusion)
    read = await resolve_scope(db_session, scope.project_id, "external")
    assert read.scope == "external"
    assert read.ids == [scope.never_enrolled]
    assert read.count == 1
    assert read.external_selected == 2  # the overlap still counts toward the option


async def test_an_empty_selection_resolves_to_nothing_not_an_error(
    db_session: AsyncSession,
) -> None:
    scope = await build_review_scope(db_session)
    read = await resolve_scope(db_session, scope.project_id, "external")
    assert (read.ids, read.count, read.external_selected) == ([], 0, 0)


async def test_every_scope_reports_the_selection_count(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    await _select(db_session, scope, scope.never_enrolled)
    for name in ("included", "all", "external"):
        read = await resolve_scope(db_session, scope.project_id, name)
        assert read.external_selected == 1, name


async def test_external_does_not_change_the_included_scope(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    before = await resolve_scope(db_session, scope.project_id, "included")
    await _select(db_session, scope, scope.never_enrolled, scope.inclusion_a)
    after = await resolve_scope(db_session, scope.project_id, "included")
    assert after.ids == before.ids
    assert set(after.ids) == {scope.inclusion_a, scope.inclusion_b}


async def test_the_http_read_returns_external_with_the_new_field(
    db_session: AsyncSession,
) -> None:
    scope = await build_review_scope(db_session)
    await _select(db_session, scope, scope.never_enrolled)
    async with client_as(MANAGER, db_session) as client:
        response = await client.get(
            f"/api/v1/projects/{scope.project_id}/articles/scope", params={"scope": "external"}
        )
    assert response.status_code == 200
    data = response.json()["data"]
    assert data["ids"] == [str(scope.never_enrolled)]
    assert data["external_selected"] == 1
```

Rewrite the four scope_ui tests that assert the old behaviour (open each, keep its fixtures; the assertion changes only):
- `test_article_scope_endpoint.py::test_external_scope_is_unavailable` becomes `test_external_scope_with_no_selection_is_empty`: GET `scope=external` returns 200 with `ids == []`, `count == 0`, `external_selected == 0`. In `test_response_carries_outcomes_only` add `"external_selected"` to the exact expected key set.
- `test_extraction_export_scope.py::test_external_scope_is_unavailable` becomes `test_external_scope_exports_only_the_selection`: after `_select(never_enrolled)`, `authorize_export`/`resolve_request_ids` with `scope="external"` returns exactly `[never_enrolled]`; `test_http_external_scope_is_a_409_envelope` becomes `test_http_external_scope_exports_the_selection` (200, the exported article set is the selection). Use the file's existing export helper for the request body.
- `test_extraction_batch_scope.py::test_external_scope_is_unavailable` becomes `test_external_scope_batch_covers_the_selection`: `ExtractionBatchService.create` with `scope="external"` creates items for exactly the selected, non-overlapping articles; with an empty selection it raises the file's existing "empty scope" error (reuse whatever the `included` empty case asserts).

- [ ] **Step 2: Run to verify it fails**

Run: `cd "$WT/backend" && uv run alembic upgrade head && uv run pytest tests/integration/test_external_scope.py -q -p no:randomly`
Expected: `ScopeUnavailableError` raised by `resolve_scope('external')`, and `AttributeError: ... external_selected`.

- [ ] **Step 3: Implement**

`ArticleScopeRead` gains `external_selected: int = Field(description="Active, live external selections, overlaps included; the selector offers the external scope when above zero.")` (no default: required, so a missing count cannot be mistaken for zero). In `resolve_scope`:

```python
async def resolve_scope(db: AsyncSession, project_id: UUID, scope: ScopeName) -> ArticleScopeRead:
    selected = await external_selection_service.active_count(db, project_id)
    if scope == "external":
        ids = await external_selection_service.external_scope_ids(db, project_id)
        resolution = await screening_review_service.included_article_ids(db, project_id)
        return _read("external", ids, resolution, external_selected=selected)
    ...  # included / all unchanged, each passing external_selected=selected
```

Keep the existing helper that builds the read (name it as shipped) and add the `external_selected` argument; `screening` and `awaiting_full_text` still come from `included_article_ids` for every scope (they describe the screening gate, not the external selection). Delete `ScopeUnavailableError` and its `except` in the endpoint; delete `SCOPE_UNAVAILABLE` from `ApiErrorCode` and the endpoint's 409 `responses` entry. `grep -rn "SCOPE_UNAVAILABLE\|ScopeUnavailableError" backend frontend --include=*.py --include=*.ts --include=*.tsx --include=*.json` must come back empty after `npm run generate:api-types` (the generated enum loses the member).

- [ ] **Step 4: Verify**

```bash
cd "$WT/backend"
uv run pytest tests/integration/test_external_scope.py tests/integration/test_article_scope_endpoint.py tests/integration/test_extraction_export_scope.py tests/integration/test_extraction_batch_scope.py -q -p no:randomly   # all pass
uv run pytest tests -q -p no:randomly -k "mcp"          # MCP suite untouched, passes
uv run pytest tests/integration/test_article_scope_resolver.py -q -p no:randomly 2>/dev/null || true
uv run alembic downgrade 0097_project_protocol_metadata && uv run alembic current
uv run ruff check --fix . && uv run ruff format . && uv run mypy app/services/article_scope_service.py
cd "$WT"
grep -rn "SCOPE_UNAVAILABLE\|ScopeUnavailableError" backend frontend --include=*.py --include=*.ts --include=*.tsx --include=*.json | grep -v node_modules   # empty after regeneration
npm run generate:api-types && git diff --stat frontend/types/api
python3 scripts/fitness/check_scope_guards.py
cd backend && uv run vulture app --min-confidence 80 2>&1 | tail -3   # no new findings; the baseline only shrinks
```
Expected: all named tests pass; the grep is empty; the local DB is at `0097`.

- [ ] **Step 5: Commit**

```bash
git -C "$WT" add backend frontend/types/api
git -C "$WT" commit -m "feat(external): resolve the external scope and report the selection count"
```

---

### Task 5: PRISMA `externally_selected`

seat: backend. Depends on: Task 2. Overlaps: `frontend/types/api/*`; edits `prisma_service.py` and `schemas/prisma.py` only (Task 4 does not touch them).

**Files:**
- Modify: `backend/app/schemas/prisma.py` (`PrismaExternalGroup`, two fields, docstring invariant)
- Modify: `backend/app/services/external_selection_service.py` (add `never_enrolled_groups`)
- Modify: `backend/app/services/prisma_service.py` (`other_removed`, the two fields)
- Modify: `backend/tests/integration/test_prisma_counts.py`, `backend/tests/unit/test_prisma_endpoint_unit.py` (every `PrismaCountsRead(...)` constructor gains the two fields)
- Create: `backend/tests/integration/test_prisma_external.py`
- Modify: typed frontend PRISMA fixtures (the grep in Step 4)
- Regenerate: `frontend/types/api/*`

- [ ] **Step 1: Write the failing tests**

`backend/tests/integration/test_prisma_external.py`:

```python
"""PRISMA with externally selected reports: counted on their own line, never in other_removed."""

from __future__ import annotations

from datetime import date

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.schemas.external_selection import ExternalSelectionWrite
from app.services import external_selection_service as selection
from app.services.prisma_service import prisma_counts
from tests.integration.conftest import SEED
from tests.integration.fixtures.review_scope import ReviewScope, build_review_scope
from tests.integration.helpers.screening_fixtures import make_screening_article

pytestmark = [pytest.mark.asyncio, pytest.mark.integration]
MANAGER = SEED.primary_profile


async def _select(db: AsyncSession, project_id, ids, *, source="Hand search", on=None) -> None:
    await selection.select_articles(
        db, project_id, MANAGER, ExternalSelectionWrite(article_ids=ids, source=source, selected_on=on)
    )


async def _three_external(db: AsyncSession, scope: ReviewScope):
    extra = [
        await make_screening_article(db, scope.project_id, title=f"External {n}") for n in (1, 2)
    ]
    return [scope.never_enrolled, *extra]


async def test_three_external_reports_and_two_internal_inclusions(
    db_session: AsyncSession,
) -> None:
    scope = await build_review_scope(db_session)
    before = await prisma_counts(db_session, scope.project_id)
    external = await _three_external(db_session, scope)
    await _select(db_session, scope.project_id, external[:2], source="Hand search", on=date(2026, 3, 12))
    await _select(db_session, scope.project_id, external[2:], source="Registry")
    counts = await prisma_counts(db_session, scope.project_id)
    assert counts.reports_included == 2  # the two internal inclusions, untouched
    assert counts.externally_selected == 3
    groups = {(g.source, g.selected_on): g.count for g in counts.externally_selected_groups}
    assert groups == {("Hand search", date(2026, 3, 12)): 2, ("Registry", None): 1}
    # the two extras are new live records (+2), the three selections leave it (-3)
    assert counts.other_removed == before.other_removed - 1
    assert (
        counts.identified_total
        == counts.duplicates_removed
        + counts.other_removed
        + counts.externally_selected
        + counts.screened
    )


async def test_other_removed_loses_exactly_the_externally_selected(
    db_session: AsyncSession,
) -> None:
    scope = await build_review_scope(db_session)
    before = await prisma_counts(db_session, scope.project_id)
    await _select(db_session, scope.project_id, [scope.never_enrolled])
    after = await prisma_counts(db_session, scope.project_id)
    assert after.externally_selected == 1
    assert after.other_removed == before.other_removed - 1
    assert (after.screened, after.duplicates_removed, after.identified_total) == (
        before.screened,
        before.duplicates_removed,
        before.identified_total,
    )


async def test_an_enrolled_article_is_counted_where_it_was_screened(
    db_session: AsyncSession,
) -> None:
    scope = await build_review_scope(db_session)
    before = await prisma_counts(db_session, scope.project_id)
    await _select(db_session, scope.project_id, [scope.inclusion_a])
    after = await prisma_counts(db_session, scope.project_id)
    assert after.externally_selected == 0
    assert after.other_removed == before.other_removed
    assert after.externally_selected_groups == []


async def test_a_removed_duplicate_and_a_removed_selection_are_not_counted(
    db_session: AsyncSession,
) -> None:
    scope = await build_review_scope(db_session)
    await _select(db_session, scope.project_id, [scope.never_enrolled])
    await selection.remove(db_session, scope.project_id, scope.never_enrolled, MANAGER)
    await _select(db_session, scope.project_id, [scope.removed_duplicate])  # skipped, not written
    counts = await prisma_counts(db_session, scope.project_id)
    assert counts.externally_selected == 0


async def test_a_project_without_selections_reports_zero(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    counts = await prisma_counts(db_session, scope.project_id)
    assert (counts.externally_selected, counts.externally_selected_groups) == (0, [])
```


- [ ] **Step 2: Run to verify it fails**

Run: `cd "$WT/backend" && uv run alembic upgrade head && uv run pytest tests/integration/test_prisma_external.py -q -p no:randomly`
Expected: `AttributeError: 'PrismaCountsRead' object has no attribute 'externally_selected'`.

- [ ] **Step 3: Implement**

`schemas/prisma.py`:

```python
class PrismaExternalGroup(BaseModel):
    """Reports selected outside prumo with the same source and date."""

    source: str
    selected_on: date | None = Field(description="Null when the manager recorded no date.")
    count: int

# in PrismaCountsRead, required fields (no defaults), beside other_removed:
    externally_selected: int = Field(
        description="Active selections of live reports never enrolled in screening; "
        "taken out of other_removed."
    )
    externally_selected_groups: list[PrismaExternalGroup]
```
and the class docstring invariant becomes `identified_total == duplicates_removed + other_removed + externally_selected + screened`. No field describes screening done before selection: it is not recorded, and the API must not invent a number.

`external_selection_service.never_enrolled_groups(db, project_id) -> list[tuple[str, date | None, int]]`: select `ExternalSelection.source, selected_on, count(*)` from `_active_live(project_id)` with `ExternalSelection.article_id.notin_(<subquery of article ids with a live title/abstract assignment, from ScreeningRepository.live_assignments(project_id, TITLE_ABSTRACT)>)`, grouped by `(source, selected_on)`, ordered by `selected_on NULLS LAST, source`. Reuse the repository's live-assignment filter; do not re-derive "live".

`prisma_service.prisma_counts`: `groups = await never_enrolled_groups(...)`, `externally_selected = sum(count)`, `other_removed = total - enrolled - removed - externally_selected`; pass both new fields into `PrismaCountsRead`. Fix the other `PrismaCountsRead(...)` constructions in `test_prisma_counts.py` and `test_prisma_endpoint_unit.py` by adding `externally_selected=0, externally_selected_groups=[]`.

- [ ] **Step 4: Verify**

```bash
cd "$WT/backend"
uv run pytest tests/integration/test_prisma_external.py tests/integration/test_prisma_counts.py tests/unit/test_prisma_endpoint_unit.py -q -p no:randomly   # all pass
uv run alembic downgrade 0097_project_protocol_metadata && uv run alembic current
uv run ruff check --fix . && uv run ruff format . && uv run mypy app/services/prisma_service.py app/schemas/prisma.py
cd "$WT" && python3 scripts/fitness/check_scope_guards.py && npm run generate:api-types && git diff --stat frontend/types/api
```
Expected: all pass; `schema.d.ts` gains `externally_selected: number` and `externally_selected_groups` on `PrismaCountsRead`. Frontend fixtures typed `PrismaCountsRead` would now fail `npm run typecheck`, so this commit also adds `externally_selected: 0, externally_selected_groups: []` to the typed fixtures: `grep -rln "other_removed" frontend --include=*.ts --include=*.tsx` is the checklist (`PrismaCountsPanel.test.tsx` `COUNTS`/`EMPTY`, any hook/page test, `e2e/flows/screening.ui.e2e.ts` local type needs no change). Run `npm run typecheck` from `$WT` expecting exit 0.

- [ ] **Step 5: Commit**

```bash
git -C "$WT" add backend frontend
git -C "$WT" commit -m "feat(external): count externally selected reports on their own PRISMA line"
```

---

### Task 6: Third scope option: `ListScope`, `useScopeSelection`, `ScopeSelector`, `ScopedView`

seat: frontend. Depends on: Task 4 (regenerated types carry `external_selected` and `scope: 'external'`). Overlaps: none with Tasks 7 to 9 (this task owns `lib/copy/scope.ts`, `lib/scope.ts` and the scope components).

Read first, as shipped by `scope_ui` on `dev`: `frontend/lib/scope.ts`, `frontend/hooks/shared/useScopeSelection.ts`, `frontend/components/scope/ScopeSelector.tsx`, `frontend/components/scope/ScopedView.tsx`, `frontend/lib/copy/scope.ts`, `frontend/test/helpers/scopeMocks.ts` and the existing tests of each (`grep -rln "useScopeSelection\|ScopeSelector\|ScopedView" frontend --include=*.test.tsx`). The names below are the contract from the `scope_ui` plan (Assumptions section); if dev renamed one, follow dev and keep the behaviour.

**Files:**
- Modify: `frontend/lib/scope.ts` (`ListScope` becomes `ArticleScopeRead['scope']`, `parseScopeParam` accepts `'external'`, `SCOPE_PARAM` unchanged)
- Modify: `frontend/hooks/shared/useScopeSelection.ts`, `frontend/components/scope/ScopeSelector.tsx`, `frontend/components/scope/ScopedView.tsx`, `frontend/lib/copy/scope.ts`, `frontend/test/helpers/scopeMocks.ts`
- Create: `frontend/test/useScopeSelection.external.test.tsx`, `frontend/test/ScopeSelector.external.test.tsx`
- Modify (if they assert the old fallback): the existing `?scope=external` test of `useScopeSelection`

**Behaviour**

- `ScopeSelector` gets `externalAvailable: boolean` (default false). It renders the third ToggleGroup item **Externally selected** only when true; with it false the DOM is unchanged.
- `useScopeSelection` ready state gains `externalSelected: number` (read from the `included` scope read, which already runs). Effective-scope rule, in order: `requested === 'all'` -> `all`; `requested === 'external'` and the `included` read is known and `externalSelected > 0` -> `external` (while `included` is still loading -> `loading`); otherwise the shipped rule with `requested` treated as `null` (unconfigured -> `all`; else `included` when its count > 0, else `all`). When `effective === 'external'` a second `useArticleScopeQuery(projectId, 'external', {enabled: true})` supplies `count`/ids; it is `enabled: false` otherwise, so non-external pages issue no extra request. `setScope('external')` writes `?scope=external` through `withScopeParam`.
- `ScopedView`: when the effective scope is `external` and its ids are empty but `externalSelected > 0`, render the external empty state (title **No externally selected reports are in scope**, body: every selected report was excluded in screening; managers hint to open **External selection** and remove those selections; action **Show all reports**). Loading, error and the `included` empty states are unchanged.

- [ ] **Step 1: Write the failing tests**

Copy the harness (providers, `vi.mock` of `@/services/articleScopeService`, `MemoryRouter`) from the existing `useScopeSelection` test and keep its mocks of config/role hooks; `scopeServiceMock` is the helper in `scopeMocks.ts` extended below (`external_selected` is its new fourth argument, default 0).

`frontend/test/useScopeSelection.external.test.tsx`:

```tsx
import {renderHook, waitFor} from '@testing-library/react';
import {beforeEach, describe, expect, it, vi} from 'vitest';

import {useScopeSelection} from '@/hooks/shared/useScopeSelection';
import {scopeServiceMock} from '@/test/helpers/scopeMocks';
import {createScopeWrapper} from '@/test/helpers/scopeWrapper'; // the harness the existing test builds inline: extract it here if it is not shared yet

vi.mock('@/services/articleScopeService', () => ({fetchArticleScope: vi.fn()}));

import {fetchArticleScope} from '@/services/articleScopeService';

const included = ['a', 'b'];

function serve({external = 0, externalIds = [] as string[]} = {}) {
  vi.mocked(fetchArticleScope).mockImplementation(async (_project, scope) =>
    scope === 'external'
      ? scopeServiceMock(externalIds, undefined, 'external', external)
      : scopeServiceMock(scope === 'included' ? included : ['a', 'b', 'c'], undefined, scope, external),
  );
}

describe('useScopeSelection with an external selection', () => {
  beforeEach(() => vi.mocked(fetchArticleScope).mockReset());

  it('uses the external scope when it is requested and the project has a selection', async () => {
    serve({external: 2, externalIds: ['x', 'y']});
    const {result} = renderHook(() => useScopeSelection('p1'), {wrapper: createScopeWrapper('/?scope=external')});
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current).toMatchObject({scope: 'external', count: 2, externalSelected: 2});
  });

  it('falls back to the default when external is requested but nothing is selected', async () => {
    serve({external: 0});
    const {result} = renderHook(() => useScopeSelection('p1'), {wrapper: createScopeWrapper('/?scope=external')});
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current).toMatchObject({scope: 'included', externalSelected: 0});
  });

  it('never asks for the external read unless it is the effective scope', async () => {
    serve({external: 3, externalIds: ['x']});
    const {result} = renderHook(() => useScopeSelection('p1'), {wrapper: createScopeWrapper('/')});
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current).toMatchObject({scope: 'included', externalSelected: 3});
    expect(vi.mocked(fetchArticleScope).mock.calls.filter(([, s]) => s === 'external')).toHaveLength(0);
  });

  it('stays loading until the included read says whether the selection exists', async () => {
    vi.mocked(fetchArticleScope).mockImplementation(() => new Promise<never>(() => {}));
    const {result} = renderHook(() => useScopeSelection('p1'), {wrapper: createScopeWrapper('/?scope=external')});
    expect(result.current.status).toBe('loading');
  });

  it('keeps ?scope=all above an external selection', async () => {
    serve({external: 2, externalIds: ['x']});
    const {result} = renderHook(() => useScopeSelection('p1'), {wrapper: createScopeWrapper('/?scope=all')});
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current).toMatchObject({scope: 'all', externalSelected: 2});
  });

  it('switches to external through setScope', async () => {
    serve({external: 2, externalIds: ['x', 'y']});
    const {result} = renderHook(() => useScopeSelection('p1'), {wrapper: createScopeWrapper('/')});
    await waitFor(() => expect(result.current.status).toBe('ready'));
    if (result.current.status !== 'ready') throw new Error('not ready');
    result.current.setScope('external');
    await waitFor(() => expect(result.current).toMatchObject({status: 'ready', scope: 'external', count: 2}));
  });
});
```

`frontend/test/ScopeSelector.external.test.tsx`:

```tsx
import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {describe, expect, it, vi} from 'vitest';

import {ScopeSelector} from '@/components/scope/ScopeSelector';

describe('ScopeSelector external option', () => {
  it('shows the third option only when a selection exists', () => {
    const {rerender} = render(<ScopeSelector value="included" onChange={() => {}} />);
    expect(screen.queryByRole('radio', {name: 'Externally selected'})).not.toBeInTheDocument();
    rerender(<ScopeSelector value="included" onChange={() => {}} externalAvailable />);
    expect(screen.getByRole('radio', {name: 'Externally selected'})).toBeInTheDocument();
  });

  it('reports the external scope when it is picked', async () => {
    const onChange = vi.fn();
    render(<ScopeSelector value="included" onChange={onChange} externalAvailable />);
    await userEvent.setup().click(screen.getByRole('radio', {name: 'Externally selected'}));
    expect(onChange).toHaveBeenCalledWith('external');
  });

  it('marks the external option as the selected one', () => {
    render(<ScopeSelector value="external" onChange={() => {}} externalAvailable />);
    expect(screen.getByRole('radio', {name: 'Externally selected'})).toBeChecked();
  });
});
```

Add one `ScopedView` test beside the existing ones (same render helper): with an `external` selection whose ids are empty and `externalSelected: 2`, it shows **No externally selected reports are in scope** and the **Show all reports** button calls the selection's `showAll`/`setScope('all')`. If the ToggleGroup items expose `role="radio"` differently in this repo's `toggle-group`, copy the role the existing `ScopeSelector` test queries.

- [ ] **Step 2: Run to verify it fails**

Run: `cd "$WT" && npx vitest run frontend/test/useScopeSelection.external.test.tsx frontend/test/ScopeSelector.external.test.tsx`
Expected: failures (`externalSelected` undefined, no third radio); TypeScript may also flag `'external'`.

- [ ] **Step 3: Implement**

`scopeMocks.ts`: `scopeServiceMock(ids, screening?, scope = 'included', externalSelected = 0)` returns `{scope, ids, count: ids.length, screening: screening ?? <existing default>, awaiting_full_text: <existing>, external_selected: externalSelected}` wrapped the way it is today. `lib/copy/scope.ts`: add `external: 'Externally selected'`, `externalEmptyTitle`, `externalEmptyBody`, `externalEmptyManagerHint`, `showAllReports` (only the keys the components read; delete any key left unused). Wire `ScopeSelector`/`useScopeSelection`/`ScopedView` per the Behaviour section; `ScopeBar` passes `externalAvailable={selection.externalSelected > 0}`. No other consumer changes: `HITLExportDialog`, `ArticleExtractionTable`, `HITLArticleTable`, `useRunLifecycleScreen` are scope-agnostic; widen their `ListScope` imports only if the compiler asks.

- [ ] **Step 4: Verify**

```bash
cd "$WT"
npx vitest run frontend/test/useScopeSelection.external.test.tsx frontend/test/ScopeSelector.external.test.tsx   # all pass
npx vitest run $(grep -rl "useScopeSelection\|ScopeSelector\|ScopedView\|useProjectArticlesQuery\|useExportPreview" frontend --include=*.test.tsx --include=*.test.ts)   # existing scope suites still pass
npm run typecheck && npm run lint
npx knip --no-tag-hints && npx knip --production --no-tag-hints          # zero findings
python3 scripts/fitness/check_copy_keys.py                                # exit 0
```
Expected: pass, zero knip findings, no new baseline entry.

- [ ] **Step 5: Commit**

```bash
git -C "$WT" add frontend
git -C "$WT" commit -m "feat(external): offer the externally selected scope in the scope selector"
```

---

### Task 7: PRISMA panel: Selected outside prumo

seat: frontend. Depends on: Task 5. Overlaps: `frontend/lib/copy/screening.ts` (the PRISMA `prisma*` keys; `fulltext` edited other keys in the same file, so re-read it on `dev`).

**Files:**
- Modify: `frontend/components/prisma/PrismaCountsPanel.tsx`, `frontend/lib/copy/screening.ts`
- Modify: `frontend/components/prisma/__tests__/PrismaCountsPanel.test.tsx` (fixtures gain the two fields in Task 5; add the tests below)

**Behaviour.** When `externally_selected > 0` the panel renders, below the identification block, a section **Selected outside prumo** with one line per group, labelled `Selected outside prumo (<source>, <date>)` and valued with its count; a null date reads `date not recorded`; dates format with `new Intl.DateTimeFormat('en-US', {dateStyle: 'medium', timeZone: 'UTC'})` on the ISO date (UTC so a calendar date never shifts). Directly under the section a line **Screened before selection** with the value **Not recorded**: a literal frontend string, never `0`, never an API number (Ruling 8). The empty-state branch (`screened === 0`) must still render this section when `externally_selected > 0` (its Notice stays for the screening part). With `externally_selected === 0` nothing new renders.

- [ ] **Step 1: Write the failing tests** (append inside `describe('PrismaCountsPanel', ...)`)

```tsx
  const EXTERNAL = {
    ...COUNTS,
    other_removed: 1,
    externally_selected: 3,
    externally_selected_groups: [
      {source: 'Hand search', selected_on: '2026-03-12', count: 2},
      {source: 'Registry', selected_on: null, count: 1},
    ],
  };

  it('shows each external group with its source, date and count', async () => {
    server.use(http.get(PRISMA_URL, () => ok(EXTERNAL)));
    renderPanel();
    const section = await screen.findByRole('group', {name: 'Selected outside prumo'});
    expect(within(section).getByText('Selected outside prumo (Hand search, Mar 12, 2026)')).toBeInTheDocument();
    expect(within(section).getByText('Selected outside prumo (Registry, date not recorded)')).toBeInTheDocument();
    const lines = within(section).getAllByRole('listitem').map((li) => li.textContent);
    expect(lines).toEqual([
      'Selected outside prumo (Hand search, Mar 12, 2026)2',
      'Selected outside prumo (Registry, date not recorded)1',
    ]);
  });

  it('says "Not recorded" for the screening done before selection, never zero', async () => {
    server.use(http.get(PRISMA_URL, () => ok(EXTERNAL)));
    renderPanel();
    const row = (await screen.findByText('Screened before selection')).closest('li');
    expect(row).not.toBeNull();
    expect(within(row as HTMLElement).getByText('Not recorded')).toBeInTheDocument();
    expect(within(row as HTMLElement).queryByText('0')).not.toBeInTheDocument();
  });

  it('keeps the external section when nothing was screened inside prumo', async () => {
    server.use(
      http.get(PRISMA_URL, () =>
        ok({
          ...EMPTY,
          other_removed: 0,
          externally_selected: 3,
          externally_selected_groups: [{source: 'Registry', selected_on: null, count: 3}],
        }),
      ),
    );
    renderPanel();
    expect(await screen.findByText('Selected outside prumo (Registry, date not recorded)')).toBeInTheDocument();
    expect(screen.getByText('Not recorded')).toBeInTheDocument();
  });

  it('renders no external section when nothing was selected outside', async () => {
    server.use(http.get(PRISMA_URL, () => ok({...COUNTS, externally_selected: 0, externally_selected_groups: []})));
    renderPanel();
    await screen.findByText('Records screened');
    expect(screen.queryByText('Selected outside prumo')).not.toBeInTheDocument();
    expect(screen.queryByText('Not recorded')).not.toBeInTheDocument();
  });
```
Add `within` to the file's `@testing-library/react` import. Replace `'Records screened'` with a label the panel really renders for `screened` (read `lib/copy/screening.ts` `prisma*` keys).

- [ ] **Step 2: Run to verify it fails**

Run: `cd "$WT" && npx vitest run frontend/components/prisma/__tests__/PrismaCountsPanel.test.tsx`
Expected: the four new tests fail; the existing ones pass.

- [ ] **Step 3: Implement**

Copy keys (first read here): `prismaExternalTitle: 'Selected outside prumo'`, `prismaExternalLine: (source: string, date: string) => ...` (match how this file expresses parameterised strings, e.g. a template function or `{name}` placeholders), `prismaExternalDateUnknown: 'date not recorded'`, `prismaScreenedBefore: 'Screened before selection'`, `prismaNotRecorded: 'Not recorded'`. In the panel, an `ExternalSection` sub-component rendered from both the full branch and the empty branch; a `<section role="group" aria-label>` (or the panel's existing section primitive) containing a `<ul>` of group lines plus the `Screened before selection` `<li>`.

- [ ] **Step 4: Verify**

```bash
cd "$WT"
npx vitest run frontend/components/prisma frontend/test --reporter=dot -t "Prisma|PRISMA"   # panel suite and any page-level PRISMA test pass
npm run typecheck && npm run lint
npx knip --no-tag-hints && npx knip --production --no-tag-hints
python3 scripts/fitness/check_copy_keys.py
```
Expected: pass, zero knip findings.

- [ ] **Step 5: Commit**

```bash
git -C "$WT" add frontend
git -C "$WT" commit -m "feat(external): show externally selected reports on the PRISMA panel"
```

---

### Task 8: Mark as externally selected: selection bar, preview dialog, write

seat: frontend. Depends on: Task 3 (types) and Task 5 (final types). Overlaps: `frontend/lib/copy/external.ts`, `frontend/services/externalSelectionService.ts`, `frontend/lib/query-keys/screening.ts` and `ArticlesList.tsx` with Task 9 (run this first).

**Files:**
- Create: `frontend/lib/copy/external.ts` (namespace `external`); modify `frontend/lib/copy/index.ts` (register)
- Create: `frontend/services/externalSelectionService.ts` (`previewExternalSelection`, `putExternalSelection` only; Task 9 adds the read and delete)
- Modify: `frontend/lib/query-keys/screening.ts` (`externalSelection: (projectId) => [...screeningKeys.project(projectId), 'external-selection']` and `externalPreview: (projectId, ids) => [...screeningKeys.externalSelection(projectId), 'preview', ids]`)
- Create: `frontend/hooks/screening/useExternalSelection.ts` (`useExternalPreview`, `useSelectExternal`; Task 9 adds the list and remove hooks to this file)
- Create: `frontend/components/articles/ExternalSelectionDialog.tsx`
- Create: `frontend/components/articles/ArticlesSelectionBar.tsx` (the selection-bar block extracted from `ArticlesList.tsx` lines ~1226-1262: selected count, manager Delete, and the new manager action)
- Modify: `frontend/components/articles/ArticlesList.tsx` (uses `ArticlesSelectionBar`; net line count must go DOWN; update `scripts/fitness/check_file_size.baseline` only to the lower value if the repo's script asks for a ratchet)
- Create: `frontend/test/externalSelectionDialog.test.tsx`, `frontend/test/ArticlesList.externalAction.test.tsx`
- Modify: the five existing `frontend/test/ArticlesList.*.test.tsx` suites only if `onUnhandledRequest: 'error'` or a missing mock fails them (add `vi.mock('@/services/externalSelectionService', ...)` inline in the file that fails)

**Behaviour.** In the selection bar, when `isManager && selected.size > 0`, an action **Mark as externally selected** (icon-only on a narrow bar: `IconButton` with the label) opens `ExternalSelectionDialog` for the selected ids. The dialog (Radix `Dialog` from `components/ui/dialog`):
- Fields: **Source** (required, `Input`, max 200, trimmed), **Selection date** (optional, `Input type="date"`, `max` = today), **Note** (optional, `Textarea`, max 2000).
- The preview is a `useQuery` keyed by `screeningKeys.externalPreview(projectId, ids)`, run when the dialog opens (`enabled: open`): loading -> skeleton with `role="status"` and text **Checking the selected reports...**; error -> `ErrorState`-style message **Could not check these reports** with **Try again**; empty (`entering === 0` and `refused === 0` and `already_selected === 0`) is impossible for a non-empty selection, but `entering === 0` -> text **Nothing new to select: every report is already selected or cannot be selected.** and **Select reports** disabled; otherwise a summary **N reports will be selected**, plus lines for `already_selected` (**N already selected**), `refused` (**N removed duplicates cannot be selected**) and, when `overlapping > 0`, a warning **N were excluded in screening. They stay out of the external scope until you remove their selection.**
- **Select reports** is disabled until Source is non-blank, while the preview loads or errors, while `entering === 0`, and while the write is in flight (label becomes **Selecting...**, `aria-busy`). On success: close, `toast.success` **N reports selected as outside prumo** (singular form for 1), `onSelected()` clears the list selection; a 404 shows the inline error **A selected report is no longer in this project. Reload and try again.**; any other failure shows **Could not select these reports** with the dialog kept open.
- Hook calls above early returns; the dialog owns no `try/finally`.

- [ ] **Step 1: Write the failing tests**

`frontend/test/externalSelectionDialog.test.tsx` (mock the service module inline; the dialog reads preview and write through hooks over it):

```tsx
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/services/externalSelectionService', () => ({
  previewExternalSelection: vi.fn(),
  putExternalSelection: vi.fn(),
}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn()}}));

import {ExternalSelectionDialog} from '@/components/articles/ExternalSelectionDialog';
import {previewExternalSelection, putExternalSelection} from '@/services/externalSelectionService';

const IDS = ['a1', 'a2', 'a3'];
const ok = <T,>(data: T) => ({success: true as const, data});
const PREVIEW = {
  items: [],
  entering: 2,
  overlapping: 1,
  already_selected: 1,
  refused: 0,
};

function renderDialog(onSelected = vi.fn(), onOpenChange = vi.fn()) {
  const client = new QueryClient({defaultOptions: {queries: {retry: false, gcTime: 0}}});
  render(
    <QueryClientProvider client={client}>
      <ExternalSelectionDialog
        projectId="p1"
        articleIds={IDS}
        open
        onOpenChange={onOpenChange}
        onSelected={onSelected}
      />
    </QueryClientProvider>,
  );
  return {onSelected, onOpenChange, client};
}

describe('ExternalSelectionDialog', () => {
  beforeEach(() => {
    vi.mocked(previewExternalSelection).mockReset();
    vi.mocked(putExternalSelection).mockReset();
  });

  it('shows a busy status while the preview loads and keeps confirm disabled', async () => {
    vi.mocked(previewExternalSelection).mockReturnValue(new Promise<never>(() => {}));
    renderDialog();
    expect(await screen.findByRole('status')).toHaveTextContent('Checking the selected reports...');
    expect(screen.getByRole('button', {name: 'Select reports'})).toBeDisabled();
  });

  it('shows the error with a retry that asks again', async () => {
    vi.mocked(previewExternalSelection)
      .mockResolvedValueOnce({success: false, error: {message: 'boom'}} as never)
      .mockResolvedValueOnce(ok(PREVIEW) as never);
    const user = userEvent.setup();
    renderDialog();
    expect(await screen.findByText('Could not check these reports')).toBeInTheDocument();
    await user.click(screen.getByRole('button', {name: 'Try again'}));
    expect(await screen.findByText('2 reports will be selected')).toBeInTheDocument();
  });

  it('explains an empty outcome and keeps confirm disabled', async () => {
    vi.mocked(previewExternalSelection).mockResolvedValue(
      ok({items: [], entering: 0, overlapping: 0, already_selected: 3, refused: 0}) as never,
    );
    renderDialog();
    expect(
      await screen.findByText('Nothing new to select: every report is already selected or cannot be selected.'),
    ).toBeInTheDocument();
    await userEvent.setup().type(screen.getByLabelText('Source'), 'Registry');
    expect(screen.getByRole('button', {name: 'Select reports'})).toBeDisabled();
  });

  it('lists the counts and warns about overlaps', async () => {
    vi.mocked(previewExternalSelection).mockResolvedValue(ok(PREVIEW) as never);
    renderDialog();
    expect(await screen.findByText('2 reports will be selected')).toBeInTheDocument();
    expect(screen.getByText('1 already selected')).toBeInTheDocument();
    expect(
      screen.getByText(
        '1 were excluded in screening. They stay out of the external scope until you remove their selection.',
      ),
    ).toBeInTheDocument();
  });

  it('requires a source before it can confirm', async () => {
    vi.mocked(previewExternalSelection).mockResolvedValue(ok(PREVIEW) as never);
    const user = userEvent.setup();
    renderDialog();
    await screen.findByText('2 reports will be selected');
    expect(screen.getByRole('button', {name: 'Select reports'})).toBeDisabled();
    await user.type(screen.getByLabelText('Source'), '   ');
    expect(screen.getByRole('button', {name: 'Select reports'})).toBeDisabled();
    await user.type(screen.getByLabelText('Source'), 'Hand search');
    expect(screen.getByRole('button', {name: 'Select reports'})).toBeEnabled();
  });

  it('writes the provenance, closes and reports success', async () => {
    vi.mocked(previewExternalSelection).mockResolvedValue(ok(PREVIEW) as never);
    vi.mocked(putExternalSelection).mockResolvedValue(
      ok({selected: 2, already_selected: 1, overlapping: 1, skipped: []}) as never,
    );
    const user = userEvent.setup();
    const {onSelected, onOpenChange} = renderDialog();
    await screen.findByText('2 reports will be selected');
    await user.type(screen.getByLabelText('Source'), ' Hand search ');
    await user.type(screen.getByLabelText('Selection date'), '2026-03-12');
    await user.type(screen.getByLabelText('Note'), 'From list X');
    await user.click(screen.getByRole('button', {name: 'Select reports'}));
    await waitFor(() => expect(putExternalSelection).toHaveBeenCalledTimes(1));
    expect(vi.mocked(putExternalSelection).mock.calls[0]).toEqual([
      'p1',
      {article_ids: IDS, source: 'Hand search', selected_on: '2026-03-12', note: 'From list X'},
    ]);
    await waitFor(() => expect(onSelected).toHaveBeenCalledTimes(1));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('disables confirm and shows progress while the write is in flight', async () => {
    vi.mocked(previewExternalSelection).mockResolvedValue(ok(PREVIEW) as never);
    vi.mocked(putExternalSelection).mockReturnValue(new Promise<never>(() => {}));
    const user = userEvent.setup();
    renderDialog();
    await screen.findByText('2 reports will be selected');
    await user.type(screen.getByLabelText('Source'), 'Registry');
    await user.click(screen.getByRole('button', {name: 'Select reports'}));
    const busy = await screen.findByRole('button', {name: 'Selecting...'});
    expect(busy).toBeDisabled();
    expect(busy).toHaveAttribute('aria-busy', 'true');
  });

  it('keeps the dialog open with a message when a report left the project', async () => {
    vi.mocked(previewExternalSelection).mockResolvedValue(ok(PREVIEW) as never);
    vi.mocked(putExternalSelection).mockResolvedValue({
      success: false,
      error: {message: 'Article not found', status: 404},
    } as never);
    const user = userEvent.setup();
    const {onSelected} = renderDialog();
    await screen.findByText('2 reports will be selected');
    await user.type(screen.getByLabelText('Source'), 'Registry');
    await user.click(screen.getByRole('button', {name: 'Select reports'}));
    expect(
      await screen.findByText('A selected report is no longer in this project. Reload and try again.'),
    ).toBeInTheDocument();
    expect(onSelected).not.toHaveBeenCalled();
  });
});
```

Before using `ok(...)`/the failure shape, read `frontend/services/duplicatesService.ts` and `frontend/lib/duplicates/errors.ts` for the exact `ErrorResult` shape and how the 404 is detected (`error.status`/`ApiError`), and make the service mock return that shape.

`frontend/test/ArticlesList.externalAction.test.tsx` (mount `ArticlesList` with the mocks the sibling `ArticlesList.deleteGate.test.tsx` uses; copy its `vi.mock` block and render helper verbatim, then):

```tsx
  it('offers Mark as externally selected to a manager with a selection', async () => {
    mockRole({isManager: true});
    const user = userEvent.setup();
    renderList({articles: THREE});
    await user.click(screen.getAllByRole('checkbox')[1]);
    expect(screen.getByRole('button', {name: 'Mark as externally selected'})).toBeInTheDocument();
  });

  it('hides it from a reviewer', async () => {
    mockRole({isManager: false});
    const user = userEvent.setup();
    renderList({articles: THREE});
    await user.click(screen.getAllByRole('checkbox')[1]);
    expect(screen.queryByRole('button', {name: 'Mark as externally selected'})).not.toBeInTheDocument();
  });

  it('hides it while nothing is selected', () => {
    mockRole({isManager: true});
    renderList({articles: THREE});
    expect(screen.queryByRole('button', {name: 'Mark as externally selected'})).not.toBeInTheDocument();
  });
```
(Use the helper names the deleteGate suite already defines for its role mock and render; the three cases mirror its Delete-button cases.) Add to that suite's `vi.mock` list: `vi.mock('@/services/externalSelectionService', () => ({previewExternalSelection: vi.fn(), putExternalSelection: vi.fn()}))`.

- [ ] **Step 2: Run to verify it fails**

Run: `cd "$WT" && npx vitest run frontend/test/externalSelectionDialog.test.tsx frontend/test/ArticlesList.externalAction.test.tsx`
Expected: module-not-found for `ExternalSelectionDialog` / `externalSelectionService`.

- [ ] **Step 3: Implement**

`externalSelectionService.ts` (house style of `duplicatesService.ts`):

```ts
import {apiClient} from '@/integrations/api/client';
import type {components} from '@/types/api/schema';
import {toResult, type ErrorResult} from '@/services/result'; // use the module duplicatesService imports these from

type Schema = components['schemas'];
export type ExternalPreview = Schema['ExternalPreviewRead'];
export type ExternalSelectionBody = Schema['ExternalSelectionWrite'];
export type ExternalSelectionResult = Schema['ExternalSelectionResult'];

const base = (projectId: string) => `/api/v1/projects/${projectId}/external-selection`;

export function previewExternalSelection(projectId: string, articleIds: string[]) {
  return toResult(() =>
    apiClient<ExternalPreview>(`${base(projectId)}/preview`, {method: 'POST', body: {article_ids: articleIds}}),
  );
}

export function putExternalSelection(projectId: string, body: ExternalSelectionBody) {
  return toResult(() => apiClient<ExternalSelectionResult>(base(projectId), {method: 'PUT', body}));
}
```
Match the real `apiClient` call shape, path prefix and `toResult` signature used in `duplicatesService.ts`. Hooks in `hooks/screening/useExternalSelection.ts`: `useExternalPreview(projectId, ids, enabled)` (`useQuery`, key `screeningKeys.externalPreview`, throws the `ErrorResult` into the query so `isError` shows) and `useSelectExternal(projectId)` (`useMutation`, `onSettled: () => invalidateScreening(queryClient, projectId)`; the mutation returns the `ErrorResult`, the dialog branches on it). `ArticlesSelectionBar` receives `{selectedCount, isManager, onDelete, onMarkExternal, deleting}` and renders what lines ~1226-1262 render today plus the new `ToolbarAction`-style `IconButton` (label from `copy.external.markAction`); `ArticlesList` keeps the state (`externalOpen`), mounts `<ExternalSelectionDialog>` through `ArticlesListDialogs` only if that component already owns the sibling dialogs (otherwise next to them), and passes `onSelected={() => onArticlesChange?.()` plus clearing `selectedArticles}`. `wc -l frontend/components/articles/ArticlesList.tsx` must be below 1335 (the baseline), enforced by `check_file_size.py`.

- [ ] **Step 4: Verify**

```bash
cd "$WT"
npx vitest run frontend/test/externalSelectionDialog.test.tsx frontend/test/ArticlesList.externalAction.test.tsx   # pass
npx vitest run frontend/test/ArticlesList.deleteGate.test.tsx frontend/test/ArticlesList.emptyState.test.tsx frontend/test/ArticlesList.rowControls.test.tsx frontend/test/ArticlesList.screeningColumn.test.tsx frontend/test/ArticlesList.toolbar.test.tsx   # pass unchanged
npm run typecheck && npm run lint
npx knip --no-tag-hints && npx knip --production --no-tag-hints
python3 scripts/fitness/check_copy_keys.py && python3 scripts/fitness/check_file_size.py
wc -l frontend/components/articles/ArticlesList.tsx            # < 1335
```
Expected: pass, zero knip findings, `ArticlesList.tsx` smaller than the baseline.

- [ ] **Step 5: Commit**

```bash
git -C "$WT" add frontend scripts/fitness/check_file_size.baseline
git -C "$WT" commit -m "feat(external): mark selected articles as externally selected with a preview"
```

---

### Task 9: External selection sheet: read-only for members, remove for managers

seat: frontend. Depends on: Task 8. Overlaps: the files Task 8 created (it extends them); `ArticlesList.tsx` gets one import and one line.

**Files:**
- Modify: `frontend/services/externalSelectionService.ts` (add `fetchExternalSelection`, `deleteExternalSelection`), `frontend/hooks/screening/useExternalSelection.ts` (add `useExternalSelectionList`, `useRemoveExternalSelection`), `frontend/lib/copy/external.ts`
- Create: `frontend/components/articles/ExternalSelectionSheet.tsx`, `frontend/components/articles/ExternalSelectionEntry.tsx`
- Modify: `frontend/components/articles/ArticlesList.tsx` (mount `<ExternalSelectionEntry projectId isManager />` in the toolbar; one import + one line; the file stays under the baseline)
- Create: `frontend/test/externalSelectionSheet.test.tsx`
- Modify: existing `ArticlesList.*` suites only for the new service mock (`fetchExternalSelection: vi.fn(async () => ({success: true, data: {items: [], count: 0, overlap_count: null}}))` in their inline `vi.mock`)

**Behaviour.** `ExternalSelectionEntry` reads `useExternalSelectionList(projectId)`: loading -> a skeleton chip (not nothing: avoids layout shift); error -> a **Retry external selection** icon button; `count === 0` -> renders nothing (Ruling 12); otherwise a button **External selection (N)** opening `ExternalSelectionSheet` (`Sheet`, side right). The sheet lists each report: title, **Source: ...**, **Selected: <date>** or **date not recorded**, note when present. A manager also sees an **Excluded in screening** badge on overlaps with the text **Out of the external scope until you remove this selection**, and a **Remove** button per row (`useRemoveExternalSelection`: in flight -> that row's button disabled and **Removing...**; failure -> inline **Could not remove this selection**; success invalidates `screeningKeys.project`, so the scope count, PRISMA and this list refresh). A non-manager sees no Remove button and no overlap badge (`overlap` is null for them). Sheet states: loading skeleton, error + **Try again**, and the list.

- [ ] **Step 1: Write the failing tests**

`frontend/test/externalSelectionSheet.test.tsx`:

```tsx
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/services/externalSelectionService', () => ({
  fetchExternalSelection: vi.fn(),
  deleteExternalSelection: vi.fn(),
  previewExternalSelection: vi.fn(),
  putExternalSelection: vi.fn(),
}));

import {ExternalSelectionEntry} from '@/components/articles/ExternalSelectionEntry';
import {deleteExternalSelection, fetchExternalSelection} from '@/services/externalSelectionService';

const ok = <T,>(data: T) => ({success: true as const, data});
const ITEMS = [
  {
    article_id: 'a1',
    title: 'Registry trial',
    source: 'Hand search',
    selected_on: '2026-03-12',
    note: 'From list X',
    selected_at: '2026-03-13T10:00:00Z',
    overlap: false,
  },
  {
    article_id: 'a2',
    title: 'Excluded trial',
    source: 'Registry',
    selected_on: null,
    note: null,
    selected_at: '2026-03-13T10:00:00Z',
    overlap: true,
  },
];

function renderEntry(isManager: boolean) {
  const client = new QueryClient({defaultOptions: {queries: {retry: false, gcTime: 0}}});
  render(
    <QueryClientProvider client={client}>
      <ExternalSelectionEntry projectId="p1" isManager={isManager} />
    </QueryClientProvider>,
  );
  return client;
}

function listing(items = ITEMS, overlap: number | null = 1) {
  return ok({items, count: items.length, overlap_count: overlap});
}

describe('ExternalSelectionEntry and sheet', () => {
  beforeEach(() => {
    vi.mocked(fetchExternalSelection).mockReset();
    vi.mocked(deleteExternalSelection).mockReset();
  });

  it('renders nothing at zero selections', async () => {
    vi.mocked(fetchExternalSelection).mockResolvedValue(listing([], 0) as never);
    renderEntry(true);
    await waitFor(() => expect(fetchExternalSelection).toHaveBeenCalled());
    expect(screen.queryByRole('button', {name: /External selection/})).not.toBeInTheDocument();
  });

  it('shows a skeleton while loading', () => {
    vi.mocked(fetchExternalSelection).mockReturnValue(new Promise<never>(() => {}));
    renderEntry(true);
    expect(screen.getByTestId('external-selection-skeleton')).toBeInTheDocument();
  });

  it('offers a retry when the read fails', async () => {
    vi.mocked(fetchExternalSelection)
      .mockResolvedValueOnce({success: false, error: {message: 'boom'}} as never)
      .mockResolvedValueOnce(listing() as never);
    const user = userEvent.setup();
    renderEntry(true);
    await user.click(await screen.findByRole('button', {name: 'Retry external selection'}));
    expect(await screen.findByRole('button', {name: 'External selection (2)'})).toBeInTheDocument();
  });

  it('shows a member the source and date read-only, without overlap or remove', async () => {
    vi.mocked(fetchExternalSelection).mockResolvedValue(
      listing(
        ITEMS.map((i) => ({...i, overlap: null})),
        null,
      ) as never,
    );
    const user = userEvent.setup();
    renderEntry(false);
    await user.click(await screen.findByRole('button', {name: 'External selection (2)'}));
    const sheet = await screen.findByRole('dialog');
    expect(within(sheet).getByText('Registry trial')).toBeInTheDocument();
    expect(within(sheet).getByText('Source: Hand search')).toBeInTheDocument();
    expect(within(sheet).getByText('Selected: Mar 12, 2026')).toBeInTheDocument();
    expect(within(sheet).getByText('Selected: date not recorded')).toBeInTheDocument();
    expect(within(sheet).queryByRole('button', {name: /Remove/})).not.toBeInTheDocument();
    expect(within(sheet).queryByText('Excluded in screening')).not.toBeInTheDocument();
  });

  it('shows a manager the overlap and a remove action', async () => {
    vi.mocked(fetchExternalSelection).mockResolvedValue(listing() as never);
    const user = userEvent.setup();
    renderEntry(true);
    await user.click(await screen.findByRole('button', {name: 'External selection (2)'}));
    const sheet = await screen.findByRole('dialog');
    expect(within(sheet).getByText('Excluded in screening')).toBeInTheDocument();
    expect(within(sheet).getAllByRole('button', {name: 'Remove'})).toHaveLength(2);
  });

  it('removes a selection and refreshes the list', async () => {
    vi.mocked(fetchExternalSelection)
      .mockResolvedValueOnce(listing() as never)
      .mockResolvedValue(listing([ITEMS[0]], 0) as never);
    vi.mocked(deleteExternalSelection).mockResolvedValue(ok({article_id: 'a2'}) as never);
    const user = userEvent.setup();
    renderEntry(true);
    await user.click(await screen.findByRole('button', {name: 'External selection (2)'}));
    const sheet = await screen.findByRole('dialog');
    const row = within(sheet).getByText('Excluded trial').closest('li') as HTMLElement;
    await user.click(within(row).getByRole('button', {name: 'Remove'}));
    expect(deleteExternalSelection).toHaveBeenCalledWith('p1', 'a2');
    await waitFor(() => expect(within(sheet).queryByText('Excluded trial')).not.toBeInTheDocument());
  });

  it('disables the row while removing and reports a failure', async () => {
    vi.mocked(fetchExternalSelection).mockResolvedValue(listing() as never);
    vi.mocked(deleteExternalSelection).mockResolvedValue({success: false, error: {message: 'boom'}} as never);
    const user = userEvent.setup();
    renderEntry(true);
    await user.click(await screen.findByRole('button', {name: 'External selection (2)'}));
    const sheet = await screen.findByRole('dialog');
    const row = within(sheet).getByText('Registry trial').closest('li') as HTMLElement;
    await user.click(within(row).getByRole('button', {name: 'Remove'}));
    expect(await within(row).findByText('Could not remove this selection')).toBeInTheDocument();
    expect(within(row).getByRole('button', {name: 'Remove'})).toBeEnabled();
  });
});
```

Add a manager/non-manager case to `ArticlesList.externalAction.test.tsx` only if the entry needs props from the list; the entry is covered above.

- [ ] **Step 2: Run to verify it fails**

Run: `cd "$WT" && npx vitest run frontend/test/externalSelectionSheet.test.tsx`
Expected: module-not-found for `ExternalSelectionEntry`.

- [ ] **Step 3: Implement** the service functions (`GET`, `DELETE`), the two hooks (`useQuery` keyed `screeningKeys.externalSelection(projectId)`; `useMutation` with `onSettled: invalidateScreening`), the entry and the sheet per Behaviour; date formatting reuses the `Intl.DateTimeFormat('en-US', {dateStyle: 'medium', timeZone: 'UTC'})` helper written in Task 7 (move it to `frontend/lib/format-date.ts` if Task 7 inlined it, and import it in both). Copy keys land in `lib/copy/external.ts` in this task only if first read here.

- [ ] **Step 4: Verify**

```bash
cd "$WT"
npx vitest run frontend/test/externalSelectionSheet.test.tsx frontend/test/externalSelectionDialog.test.tsx frontend/test/ArticlesList.deleteGate.test.tsx frontend/test/ArticlesList.emptyState.test.tsx frontend/test/ArticlesList.rowControls.test.tsx frontend/test/ArticlesList.screeningColumn.test.tsx frontend/test/ArticlesList.toolbar.test.tsx frontend/test/ArticlesList.externalAction.test.tsx
npm run typecheck && npm run lint
npx knip --no-tag-hints && npx knip --production --no-tag-hints
python3 scripts/fitness/check_copy_keys.py && python3 scripts/fitness/check_file_size.py
```
Expected: pass, zero knip findings, file-size check exits 0.

- [ ] **Step 5: Commit**

```bash
git -C "$WT" add frontend
git -C "$WT" commit -m "feat(external): read-only external selection sheet with remove for managers"
```

---

### Task 10: E2E flow and final gates

seat: frontend. Depends on: Tasks 1 to 9. Overlaps: none.

**Files:**
- Create: `frontend/e2e/flows/external-selection.ui.e2e.ts`
- Modify (only if needed for seeding): `frontend/e2e/_fixtures/` helpers (reuse `resetScreeningProject`, `loginViaUiAs`, `authHeaders`, `SCREENING_PROJECT_ID`, `SCREENING_ARTICLES`, `OWNER_EMAIL`, `REVIEWER_B_EMAIL`)

The flow runs in `local-ui` on the screening project, serially, and ends by removing what it selected so a persisted database can run it again (`resetScreeningProject` must also soft-remove external selections: if it truncates by project, add a `DELETE FROM external_selections WHERE project_id = ...` line to that fixture, which is allowed because it is a test fixture, not app code).

- [ ] **Step 1: Write the E2E test**

```ts
/**
 * External selection end to end on the screening project: the owner marks two
 * records as selected outside prumo (source, date), sees the preview, confirms;
 * the Articles toolbar shows "External selection (2)"; the PRISMA tab counts them
 * on their own line with the historical screening "Not recorded"; reviewer B
 * reads the same selection read-only (no Remove); the owner removes one and the
 * count falls to 1. Serial; cleans up after itself.
 */
import {expect, test} from '@playwright/test';

import {loginViaUiAs} from '../_fixtures/auth';
import {FIXTURE_PASSWORD, OWNER_EMAIL, REVIEWER_B_EMAIL, SCREENING_PROJECT_ID} from '../_fixtures/fixture-ids';
import {resetScreeningProject} from '../_fixtures/screening';

const ARTICLES_URL = `/projects/${SCREENING_PROJECT_ID}?tab=articles`;
const PRISMA_URL = `/projects/${SCREENING_PROJECT_ID}?tab=prisma`;

test.describe.configure({mode: 'serial'});

test.beforeAll(async () => {
  await resetScreeningProject();
});
test.afterAll(async () => {
  await resetScreeningProject();
});

test('the owner marks two records as selected outside prumo', async ({page}) => {
  await loginViaUiAs(page, OWNER_EMAIL, FIXTURE_PASSWORD);
  await page.goto(ARTICLES_URL);
  const boxes = page.getByRole('checkbox');
  await boxes.nth(1).check();
  await boxes.nth(2).check();
  await page.getByRole('button', {name: 'Mark as externally selected', exact: true}).click();

  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('2 reports will be selected')).toBeVisible();
  await dialog.getByLabel('Source').fill('Hand search');
  await dialog.getByLabel('Selection date').fill('2026-03-12');
  await dialog.getByRole('button', {name: 'Select reports', exact: true}).click();
  await expect(dialog).toBeHidden();

  await expect(page.getByRole('button', {name: 'External selection (2)', exact: true})).toBeVisible();
});

test('PRISMA counts them on their own line and never invents a screening total', async ({page}) => {
  await loginViaUiAs(page, OWNER_EMAIL, FIXTURE_PASSWORD);
  await page.goto(PRISMA_URL);
  await expect(page.getByText('Selected outside prumo (Hand search, Mar 12, 2026)', {exact: true})).toBeVisible();
  await expect(page.getByText('Not recorded', {exact: true})).toBeVisible();
});

test('a reviewer reads the selection read-only', async ({page}) => {
  await loginViaUiAs(page, REVIEWER_B_EMAIL, FIXTURE_PASSWORD);
  await page.goto(ARTICLES_URL);
  await page.getByRole('button', {name: 'External selection (2)', exact: true}).click();
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByText('Source: Hand search').first()).toBeVisible();
  await expect(sheet.getByText('Selected: Mar 12, 2026').first()).toBeVisible();
  await expect(sheet.getByRole('button', {name: 'Remove', exact: true})).toHaveCount(0);
});

test('the owner removes a selection and the count falls', async ({page}) => {
  await loginViaUiAs(page, OWNER_EMAIL, FIXTURE_PASSWORD);
  await page.goto(ARTICLES_URL);
  await page.getByRole('button', {name: 'External selection (2)', exact: true}).click();
  const sheet = page.getByRole('dialog');
  await sheet.getByRole('button', {name: 'Remove', exact: true}).first().click();
  // role queries cannot see behind an open sheet: assert inside it, then close it
  await expect(sheet.getByRole('button', {name: 'Remove', exact: true})).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', {name: 'External selection (1)', exact: true})).toBeVisible();
});
```
Adapt the `loginViaUiAs` call signature and the checkbox indexes to the helpers the screening E2E uses (read its first test). The E2E cannot run in this plan's session (no Playwright run is part of any task's verify); it runs in CI "Frontend E2E (ephemeral stack)". Verify with `npx playwright test --list frontend/e2e/flows/external-selection.ui.e2e.ts` only if the repo's config allows listing without a stack; otherwise rely on `npm run typecheck`.

- [ ] **Step 2: Final gates (these are the task's failing-then-green check: run them all and fix what they report)**

```bash
cd "$WT"
npm run typecheck && npm run lint
npx knip --no-tag-hints && npx knip --production --no-tag-hints          # zero findings, both
python3 scripts/fitness/check_copy_keys.py && python3 scripts/fitness/check_file_size.py
python3 scripts/fitness/check_scope_guards.py && python3 scripts/fitness/check_layered_arch.py && python3 scripts/fitness/check_rls_coverage.py
npx vitest run                                                            # whole frontend unit suite
cd backend && uv run ruff check . && uv run ruff format --check . && uv run mypy app && uv run vulture app --min-confidence 80 | tail -3
uv run alembic current                                                    # 0097_project_protocol_metadata: the shared DB is back at dev's head
uv run alembic heads                                                      # 0098_external_selections (head), a single head
uv run pytest tests/integration/test_migration_roundtrip.py -q -p no:randomly -k "0098 or head_is_expected"
```
Expected: all exit 0; no `0098` left applied on the shared DB.

- [ ] **Step 3: Commit**

```bash
git -C "$WT" add frontend
git -C "$WT" commit -m "test(external): end-to-end external selection flow"
```

---

## Acceptance map

| Spec §5.6 / inherited item | Test that proves it |
|---|---|
| Writes manager only (reviewer and outsider 403, nothing written) | `test_external_selection_endpoints.py::test_only_a_manager_may_write_or_preview` |
| Cross-project/foreign article id is 404-class, nothing written | `test_external_selection_endpoints.py::test_a_foreign_article_is_a_404_and_writes_nothing`; `test_external_selection_service.py::test_a_foreign_article_refuses_the_whole_request_and_writes_nothing`; `::test_a_manager_cannot_remove_another_projects_selection` |
| Ownership guard registered and one guard | `check_scope_guards.py` (Task 3 Step 4) + `backend/AGENTS.md` grep; `test_the_guard_does_not_cross_projects` |
| Member read, outsider denied, writes API-only (RLS) | `test_external_selection_schema.py::test_a_member_reads_the_selection_and_an_outsider_reads_nothing`, `::test_client_writes_are_denied_by_the_missing_grant`, `::test_the_policy_floor_has_no_insert_policy`, `::test_anon_holds_no_privilege` |
| Migration roundtrip, head pin moved | `test_migration_roundtrip.py::test_0098_external_selections_roundtrip`, `::test_alembic_head_is_expected_revision` |
| Constraints (unique, source/note length, removed pair, cascade) | `test_external_selection_schema.py` constraint tests |
| Overlap listed and excluded from scope; internal outcome wins (D9) | `test_external_selection_service.py::test_the_external_scope_is_selected_minus_overlaps`, `::test_excluded_names_only_exclude_outcomes`; `test_external_scope.py::test_external_resolves_to_the_selection_minus_overlaps` |
| Overlap resolved by removal | `test_removing_the_selection_resolves_the_overlap`; E2E removal; `externalSelectionSheet.test.tsx::removes a selection and refreshes the list` |
| Overlap flag visible to managers only | `test_a_reviewer_reads_source_and_date_but_never_the_overlap_flag`; `externalSelectionSheet.test.tsx` member case |
| Non-manager read-only with source and date | `externalSelectionSheet.test.tsx::shows a member the source and date read-only...`; E2E "a reviewer reads the selection read-only" |
| Selector shows the third option only at 1 or more | `ScopeSelector.external.test.tsx::shows the third option only when a selection exists`; `useScopeSelection.external.test.tsx::falls back to the default when external is requested but nothing is selected` |
| Empty selection hides the scope option and the toolbar entry | same selector test; `externalSelectionSheet.test.tsx::renders nothing at zero selections` |
| External scope in export and AI batches | rewritten `test_extraction_export_scope.py` and `test_extraction_batch_scope.py` external tests |
| `ScopeUnavailableError` / 409 gone | rewritten `test_article_scope_endpoint.py::test_external_scope_with_no_selection_is_empty`; grep in Task 4 Step 4 |
| PRISMA fixture: three external reports, two internal inclusions | `test_prisma_external.py::test_three_external_reports_and_two_internal_inclusions` |
| `other_removed` shrinks; enrolled, removed-duplicate and removed selections not counted | `test_prisma_external.py` (the three following tests) |
| PRISMA renders the external line and "Not recorded", never zero | `PrismaCountsPanel.test.tsx` new tests; E2E PRISMA test |
| Preview loading / empty / error / counts / overlap warning | `externalSelectionDialog.test.tsx` (five state tests) |
| Source required; write sends the provenance; in-flight disabled; 404 handled | `externalSelectionDialog.test.tsx` (last three tests) |
| Manager-only action in the Articles list | `ArticlesList.externalAction.test.tsx` |
| Query keys invalidated after writes | `useSelectExternal`/`useRemoveExternalSelection` use `invalidateScreening` (asserted by the remove test refreshing the list); Task 8 Step 4 |
| API types regenerated | Tasks 3, 4 and 5 `git diff --stat frontend/types/api` |
| Copy keys and knip zero | Tasks 6 to 10 Step 4 gates |
| ArticlesList does not grow | Task 8 `check_file_size.py` and `wc -l` |
| Delivery-end E2E | Task 10 flow |

## Migration safety

Filled in for `0098_external_selections` (the checklist from `docs/reference/migrations.md`):

- [x] Revision id is 24 characters (`0098_external_selections`), at most 32; `down_revision = "0097_project_protocol_metadata"`, one head.
- [x] Hand-written from an autogenerate draft; file name equals the revision id; docstring states why, the RLS posture and that the downgrade loses rows.
- [x] Additive only: a new table, nothing altered or dropped on existing tables, no backfill, no data written. Safe to deploy before the code that uses it (the app code does not reference the table until Task 2 ships with it, and both ship together).
- [x] `ck` constraints use short names (`source_len`, `note_len`, `removed_pair`); the emitted names are checked with `alembic upgrade 0097_project_protocol_metadata:0098_external_selections --sql`.
- [x] Every FK column leads an index: `project_id` leads `uq_external_selections_article`; `ix_external_selections_article_id`, `ix_external_selections_created_by` and the partial `ix_external_selections_removed_by` cover the rest.
- [x] RLS enabled and the `external_selections_select` policy created in the same migration; `anon` loses all privileges, `authenticated` keeps SELECT only; covered by an RLS integration test (the fitness script does not gate this name).
- [x] Upgrade, downgrade and re-upgrade are exercised (`alembic downgrade` / `upgrade head` in Task 1, the scratch-DB roundtrip test); `alembic check` reports no drift.
- [x] Roundtrip head pin moved to `0098_external_selections` in the same commit.
- [x] The shared local DB is returned to `0097_project_protocol_metadata` at the end of Tasks 1 to 5 and verified with `alembic current`.
- [x] No data migration, no lock beyond `CREATE TABLE`; no `CONCURRENTLY` needed (empty table).
- [x] Rollback story: `alembic downgrade 0097_project_protocol_metadata` drops the table and every selection recorded under it; PRISMA and scopes fall back to pre-slice behaviour only after the code is also reverted.

## Assumptions about earlier slices

This plan builds on `dev` after `scope_ui` and `fulltext` merge. If a name below changed on `dev`, follow `dev` and keep the behaviour; re-read the file before editing it.

**Backend (`scope_api`/`scope_ui`)**
- `article_scope_service.resolve_scope(db, project_id, scope)` with `ScopeName` including `'external'`; `ArticleScopeRead` fields `scope, ids, count, screening, awaiting_full_text`; `ScopeUnavailableError` and `ApiErrorCode.SCOPE_UNAVAILABLE` (409) existing and raised for `external` (Task 4 deletes them).
- `screening_review_service.included_article_ids`, `ScopeResolution`, `assignment_states(db, project_id, phase, reviewer_count, assignment_ids)`, `snapshot.state.outcome.decision`, `live_assignment_ids_by_article`; `screening_settings.reviewer_count_of(project.settings, TITLE_ABSTRACT|FULL_TEXT)`.
- `ScreeningRepository.live_assignments(project_id, phase)`, `repositories/duplicate_predicates.removed_duplicate`, and a `ScreeningRepository` method returning which of a set of article ids are removed duplicates (`removed_among(project_id=, article_ids=)` in this plan; add it if `dev` has none, as a one-query `removed_duplicate` filter).
- `article_read_service.owned_articles(db, *, project_id, article_ids)` raising `ArticleNotFoundError`.
- Export: `ExtractionExportRequest.scope`, `authorize_export`/`resolve_request_ids` calling `resolve_scope`, `POST .../extraction-export/preview`; AI batches: `ExtractionBatchService.create` re-resolving `request.scope`, `BatchScopeError`.
- `prisma_service.prisma_counts`, `PrismaCountsRead` (`other_removed = total - enrolled - removed`), `GET /projects/{id}/prisma`.
- `api/deps/security.py`: `require_project_scope`, `require_project_manager`, `is_project_manager`.
- Test helpers: `tests/integration/fixtures/review_scope.py` (`build_review_scope`, `ReviewScope` with `project_id, never_enrolled, inclusion_a, inclusion_b, full_text_exclusion, removed_duplicate, reviewer_1`, `turn_full_text_off`), `helpers/screening_fixtures` (`add_member`, `make_screening_article`, `enroll_articles`, `add_decision`, `remove_duplicate`), `helpers/engine_setup.client_as`, `helpers/shared_fixtures.make_project`, `SEED` (`primary_profile`, `reviewer_profile`, `outsider_profile`, `primary_project`, `secondary_project`).
- `dev` Alembic head `0097_project_protocol_metadata`: neither `scope_ui` nor `fulltext` adds a migration.

**Frontend (`scope_ui`)**
- `frontend/lib/scope.ts`: `ListScope` (was `Exclude<ArticleScopeRead['scope'], 'external'>`), `SCOPE_PARAM`, `parseScopeParam`, `withScopeParam`.
- `lib/query-keys/screening.ts`: `screeningKeys.project`, `.scope(projectId, scope)`, `.exportPreview`, and `invalidateScreening(queryClient, projectId)` invalidating the `project` prefix.
- `services/articleScopeService.fetchArticleScope(projectId, scope)`; `hooks/shared/useArticleScopeQuery(projectId, scope, {enabled})`.
- `hooks/shared/useScopeSelection(projectId)` returning the `loading | error | ready` union (`ready`: `scope, requested, unconfigured, count, awaitingFullText, setScope`; `error`: `error, forbidden, canShowAll, retry, showAll`) with the default rule `included` when its count is above zero else `all`.
- `components/scope/ScopeSelector` (props `value, onChange, includedDisabled, describedBy`), `components/scope/ScopedView` (`ScopeBar`, loading/error/empty states), `hooks/.../useExportPreview`, `useProjectMemberRole`.
- `lib/copy/scope.ts` namespace `scope`; `test/helpers/scopeMocks.ts` `scopeServiceMock(ids, screening)`.
- `useProjectArticlesQuery(projectId, scope|null)`, `useProjectWorklist(projectId, scope)`, `articleKeys.byProject`/`library`, `invalidateProjectArticles`, `ImportMenu`; consumers `HITLExportDialog`, `ArticleExtractionTable`, `HITLArticleTable`, `useRunLifecycleScreen` are scope-agnostic.
- `scope_ui` tests asserting `external` is unavailable (named in Task 4) and `test_response_carries_outcomes_only` asserting the exact key set.

**Frontend (`fulltext`)**
- It edits `ScreeningWorkspace.tsx`, `ScreeningToolbarActions.tsx`, `lib/copy/screening.ts` (not the `prisma*` keys this plan adds) and `frontend/lib/screening/*`; adds `POST /projects/{id}/articles/match-files`, `?pdf=` filter, `MissingPdfsShortcut`, `FullTextFileNotice`, `BatchPdfAttachDialog`. This plan touches only `lib/copy/screening.ts` and the generated API types in common; no migration. `scope_ui`'s `OpenIncludedReportsLink` sits in the screening toolbar and is untouched here.
- `ArticlesList.tsx` is baselined at 1335 lines (`scripts/fitness/check_file_size.baseline`); if `fulltext`/`scope_ui` changed its size, use the baseline value on `dev`.

## Panel amendments (2026-12-20) — binding, they override the task text

Where a task's snippet and the tree disagree, the tree wins: re-read every
helper before using it. Every test is written with a full body.

1. **Task 3** — `responses=` entries are inline dict literals
   (`{403: {"description": "..."}}`); no module-level names
   (`check_response_descriptions.py` rejects them). Copy the dependency shape
   of `endpoints/duplicates.py`: `user_sub: UUID = Depends(...)`,
   `is_project_manager(db, project_id, user_sub)` positional, limiter from
   `app.utils.rate_limiter`.
2. **Task 4** — the old 409 is asserted in more places than the plan lists.
   Rewrite all of them in this task: `test_extraction_export_preview.py`
   (`test_authorization_and_refusals`), `test_extraction_export_scope.py`,
   `test_extraction_batch_scope.py`, the article-scope API tests,
   `frontend/e2e/flows/extraction-export.e2e.ts` ("scope=external is a 409"
   → 200 with an empty selection), and add `external_selected=0` to
   `tests/unit/test_article_scope_endpoint_unit.py`. Finish with
   `grep -rn "SCOPE_UNAVAILABLE\|ScopeUnavailable" backend frontend` → no hit.
3. **Task 5** — update the exact field set in
   `tests/unit/test_prisma_screening_box.py`. Task 5 runs strictly AFTER
   Task 4 (one shared DB; never two tasks applying/downgrading at once).
4. **Task 6** — move `'external'` to the accepted list in
   `frontend/lib/scope.test.ts`; `useScopeSelection.test.tsx` is colocated in
   `frontend/hooks/shared/`.
5. **Task 7** — `PrismaCountsPanel` renders a table: query rows/cells, not
   list items.
6. **Task 8** splits: 8a extracts `ArticlesSelectionBar` (pure refactor,
   mounted, size baseline shrinks); 8b adds service, keys, hooks, dialog,
   action and copy. The preview dialog lists the report titles that will
   enter (spec §5.6), using `items`; drop `overlap_count` / `selected_at` if
   nothing reads them.
7. **Tasks 8–9 tests** — `ErrorResult` is `{ok: true, data} | {ok: false,
   error}` from `@/lib/error-utils` (`toResult(fn, label)`);
   `scopeServiceMock(ids, screening)` returns a `vi.mock` factory;
   `createScopeWrapper`, `mockRole`, `renderList`, `THREE` do not exist —
   use the helpers the existing ArticlesList suites use (`asRole`). Add an
   `externalSelectionService` mock to every ArticlesList suite once the entry
   is mounted.
8. **Backend tests** — `add_member(db, project_id, role)` creates a user and
   returns its id; use `scope.reviewer_1` / `scope.viewer` from
   `build_review_scope` (SEED profiles are not members of that project);
   `client_as(profile_id: str, db)`; `live_assignments` is a module function.
9. **Task 10** — the E2E is a trailing serial block inside
   `screening.ui.e2e.ts` (a separate file would run in parallel on the same
   project and wipe it mid-flow). No explicit delete of `external_selections`
   (article delete cascades). Short role names use `exact: true`; nothing is
   asserted behind an open Radix dialog.
10. **Task 2** — add `is_exclude` beside `is_include` in
    `screening_outcome.py` and use it in `excluded_article_ids`; extend the
    "article in the project's review scope" paragraph of `backend/AGENTS.md`
    to name the external resolver.
11. **Task 1** — the member SELECT policy is
    `USING (removed_at IS NULL AND public.is_project_member(...))`. The PUT
    chunks its insert (5,000 ids × 6 columns nears asyncpg's 32,767 bind
    limit).
12. Vulture command is
    `uv run python ../scripts/vulture_baseline.py --baseline .vulture_baseline --exec`.
13. PR body notes Ruling 1: re-selecting a removed report reuses its row, so
    the earlier source/date is overwritten.
