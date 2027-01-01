---
status: shipped
last_reviewed: 2026-12-21
owner: '@raphaelfh'
shipped_on: 2026-12-20
---

# Slice `scope_ui`: one loader, scope selector, export and batch scope Implementation Plan

> **Archived: historical record, not the current state.** Shipped in #1110.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Spec:** [`docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-12-20-puraite-roadmap-design.md`](../../../specs/archive/2027-01-01-shipped-sweep/2026-12-20-puraite-roadmap-design.md) §5.4 (inherited rules in §5, delivery order in §6). Built on `dev` AFTER slice `routing`, slice `scope_api` (`GET /api/v1/projects/{id}/articles/scope`, `resolve_scope`, `backend/tests/integration/fixtures/review_scope.py`, generated `ArticleScopeRead`) and slice `entry` (`articleKeys.library`, `invalidateProjectArticles`, `ImportMenu`, PubMed dialog owned by `ProjectView`) have merged. Slice `external` is NOT built here: the `external` scope exists in the contract (409 `SCOPE_UNAVAILABLE`) and the UI never offers or requests it.

**Goal:** Extraction, Quality Assessment, AI batches and export work on one explicit, server-resolved article scope. The four independent loaders of "the project's articles" collapse into `useProjectArticlesQuery(projectId, scope)`; a `ScopeSelector` backed by `?scope=` drives the worklist, next-article pager, dashboard denominators, batch selection and export candidates; export takes `scope` (replacing `article_scope`, which is deleted); an AI batch start re-resolves the scope and refuses with `BatchScopeError` naming the reports that left it.

**Architecture:** Backend first. `ExtractionExportRequest.scope` is resolved by `resolve_scope` (the one included-set entry) inside `authorize_export` and again inside `build_export` (`resolve_request_ids`), intersected with any client `article_ids`; one eligibility implementation (`ExtractionExportService.eligibility`) feeds both the workbook layout and a new `POST …/extraction-export/preview` that returns `resolved_count`, `exportable_count` and `omitted: [{article_id, reason}]`. `ExtractionBatchService.create` re-resolves `request.scope` after the ownership guard and raises `BatchScopeError(left_scope=…)`, mapped to 409 `BATCH_SCOPE_CHANGED` (REST) and `PLAN_STALE` (MCP). Frontend: `scopeKeys` (nested under `screeningKeys.project`, so every screening invalidation refreshes it) and `articleScopeService`; `useScopeSelection(projectId)` turns `?scope=` + the `included` read into an effective scope or a loading/error state; `useProjectArticlesQuery(projectId, scope)` intersects the one cached row list (`articleKeys.byProject(projectId)`) with the cached scope ids; `ScopedView` (selector, counts, loading/error/unconfigured/empty states) wraps each consumer. Each consumer migrates and its old loader is deleted in the same task.

**Tech Stack:** FastAPI, Pydantic v2, SQLAlchemy 2 async, pytest against the local Supabase Postgres; React 19, TanStack Query, react-router, Vitest + Testing Library, Playwright.

## Global Constraints

- **Worktree.** `WT=/Users/agent/claude-remote/Apps/prumo/.claude/worktrees/roadmap-scope_ui` (branch `claude/roadmap-scope_ui`, cut from `dev` after `routing`, `scope_api` and `entry` merged). Use `git -C "$WT"` and absolute paths; never touch the main checkout. Confirm with `git -C "$WT" status` that edits landed in `$WT`.
- **English only** in code, comments, commits, docs and copy keys.
- **Frontend tooling runs from the repo root** (`$WT`): `npx vitest run <file>`, `npm run typecheck`, `npm run lint`, `npx knip --no-tag-hints`, `npx knip --production --no-tag-hints`. Never `cd frontend && npm ...`.
- **Data path.** `component -> hook (TanStack Query) -> service -> apiClient`. Services return `ErrorResult<T>` (`toResult`), never throw, never toast. No new `supabase.from(...)`. Known exception carried, not extended: the article row read (`selectAllProjectArticles`/`fetchProjectArticles`, `articlesService.ts`) stays on its baselined PostgREST path; this slice adds no call to it and deletes one of its two wrappers.
- **One rule for "in scope".** The only frontend source is the scope read (`GET …/articles/scope`); the only backend source is `article_scope_service.resolve_scope` (wrapping `screening_review_service.included_article_ids`). Never re-derive it from `articleStage.ts`, `assignment_states` or a client id list (`backend/AGENTS.md` § Ownership guards already names it). No new ownership predicate: no `backend/AGENTS.md` guard enumeration change beyond one sentence in Task 3.
- **Query keys** come from the factories in `frontend/lib/query-keys/`; every mutation names the key families it invalidates. This slice adds no mutation of its own; it adds `scopeKeys` (Task 4) and relies on `screeningKeys.project` invalidation (decisions, arbitration, enrolment, import) refreshing it.
- **Copy.** Every string goes through `frontend/lib/copy/<namespace>.ts` (new namespace `scope`, Task 4); `python3 scripts/fitness/check_copy_keys.py` baseline only shrinks; deleted UI deletes its keys (grep each key before deleting).
- **Icon-only controls** are `IconButton`. A label that folds on a narrow bar folds to `sr-only`, never `hidden`.
- **React Compiler.** No `try/finally` or `throw` inside `try` in component/hook bodies (IO lives in services); bind computed keys to a const; destructure `*Ref` props; every hook call above early returns.
- **States rule (spec §5).** Every new read renders loading (skeleton, never an empty list), error (message + retry), empty (explanatory text), not-found/unauthorized; a component test covers each state the slice adds; in-flight writes disable their trigger and show progress. `ScopedView` (Task 5) is where the scope read's states live; the export preview's states live in `HITLExportDialog` (Task 9).
- **Test mocks.** Any component or hook test that reaches `useProjectArticlesQuery` now also reaches the scope read: add `vi.mock('@/services/articleScopeService', async () => (await import('@/test/helpers/scopeMocks')).scopeServiceMock([...ids]))` with the ids the test's `fetchProjectArticles` mock returns (helper created in Task 4; default answers `screening: 'unconfigured'`, which resolves to `all`, the old behaviour).
- **Dead code.** `npx knip --no-tag-hints` and `npx knip --production --no-tag-hints` stay at zero; `backend/.vulture_baseline` stays untouched or shrinks.
- **Backend.** Layering `api -> services -> repositories -> models` (`scripts/fitness/check_layered_arch.py`). Envelope `ApiResponse[T]` with typed models; errors raise `AppError` subclasses or return `_envelope_failure`; every `responses=` entry has a literal `"description"`. Ownership in the WHERE clause; membership and role through `api/deps/security.py` or the existing `ExtractionExportService.assert_can_export`. Backend integration tests reuse `backend/tests/integration/fixtures/review_scope.py` (`build_review_scope`, `turn_full_text_off`) and `helpers/screening_fixtures.remove_duplicate` to move an article out of scope.
- **No migration**, no model change, no new table.
- **API types.** Task 3 changes routes and schemas: run `npm run generate:api-types` from `$WT` and commit `frontend/types/api/{openapi.json,schema.d.ts}`. Never hand-edit them. Frontend tasks 5 to 10 import the new shapes from `@/types/api/schema`.
- **Backend lint** before each backend commit: `cd "$WT/backend" && uv run ruff check --fix . && uv run ruff format .`.
- **Backend tests** run against the already-running local Supabase: `cd "$WT/backend" && uv run pytest <files> -q -p no:randomly` (`backend/.env` exists in the worktree). Never `make db-fresh`, `make reset-db` or `supabase db reset`; no `alembic upgrade`.
- **MCP.** `backend/app/api/mcp/tools/ai_runs.py` keeps building `CreateExtractionBatchRequest` (it never sets `scope`); `_ai_run_errors.start_error` maps the scope refusal (Task 3).
- **Spelling.** A new prose word unknown to cspell goes into `.github/cspell-words.txt`.
- **Commits.** One conventional commit per task, never push. End each commit message with the `Co-Authored-By:` line the implementing session is told to use (sibling plans use `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`).

## Rulings

1. **Rows stay one cache entry; the scope read is a second.** `articleKeys.byProject(projectId)` keeps caching the 5-column row list (unchanged key, so `invalidateProjectArticles` and every existing writer stay correct); `scopeKeys.read(projectId, scope)` caches the ids; `useProjectArticlesQuery(projectId, scope)` intersects them. The spec's `articleKeys.byProject(projectId, scope)` would store one copy of the rows per scope and need a paired invalidation on every screening write. Cost if wrong: one more key argument later; consumers are insulated behind the hook.
2. **`scopeKeys` is nested under `screeningKeys.project(projectId)`.** The spec says `invalidateScreening` also invalidates `scopeKeys`; eight call sites (`useScreeningMutations` decisions and arbitration, `usePubmedImport`, `useScreeningConfig`, `ScreeningSettings`) invalidate `screeningKeys.project` directly, so nesting is the only way every decision, arbitration and enrolment refreshes the scope. Cost if wrong: a scope refetch on every screening write (one cheap GET, only when mounted).
3. **Export: the POST response is unchanged; `resolved_count` and `omitted` come from `POST /projects/{id}/extraction-export/preview`.** The sync POST returns a binary blob, so a count cannot ride it without a header the CORS config would have to expose. The preview endpoint runs the same `authorize_export` and `resolve_request_ids` as the export, plus the one eligibility implementation the workbook uses (a test pins that they agree). Cost if wrong: a client wanting the counts at start time calls the preview first (the dialog already does).
4. **`BatchScopeError` gains `left_scope`; the REST mapping stays split.** An ownership failure (foreign or missing template/article) keeps its oracle-free 400 with `left_scope == ()`. Only ids the caller owns but that left the scope are named, in a 409 `BATCH_SCOPE_CHANGED` with `details.article_ids`, so naming them leaks nothing. The scope check runs after `owned_articles`. The MCP start never sets `scope`, so its mapping (`PLAN_STALE`, change `articles`) is defensive and unit-tested. Retry failed / Run remaining in `BatchDetailsSheet` do not send `scope`: they re-run articles of an earlier batch, and prior work is preserved (spec ruling).
5. **`article_scope` is deleted outright, no shim.** `ExtractionExportRequest` ignores unknown fields, so an old client sending `article_scope` still works (the field was never used). A Celery message queued by the old API at deploy time (`export_extraction_task(article_scope=…)`) would fail with a TypeError; jobs live seconds and the export is user-retriable. Cost if wrong: one failed export per in-flight job at the deploy instant.
6. **An explicit `?scope=included` with an empty set shows the explanatory empty state; only the absent param falls through to `all`.** The default rule (spec: `included` when ≥1 id, else `all`) is for "no choice made". Cost if wrong: none; the empty state offers **Show all articles**.
7. **`all` is now "every non-removed article".** The old loaders listed removed duplicates too; `scope=all` (spec §5.3) excludes them. This is a deliberate behaviour change in Extraction and Quality.
8. **Run screens carry `?scope=` in their URL.** Row hrefs append the list's effective scope; `exitRoute` and `articleRoute` keep an explicit `?scope=`. A run screen opened without it applies the default rule. An article outside the resolved scope gets no pager (`nextArticleTarget` returns null), and "next" leaves to the project tab.
9. **Dashboard figures are scoped on both sides.** Denominators and the "started" numerators (`valuesByArticle`, which spans the whole project) both count only in-scope articles, otherwise "3 of 2 started" is possible.
10. **A failed `included` read blocks the default only.** With `?scope=all` the `included` read is ignored (a failure there shows nothing); the explicit selector state and the unconfigured/awaiting figures are best-effort. Cost if wrong: none visible.

## Task map

| # | Task | Seat | Depends on |
|---|---|---|---|
| 1 | Export `scope` replaces `article_scope` (schema, resolution, endpoint, Celery) | backend | none |
| 2 | One eligibility implementation and `POST …/extraction-export/preview` | backend | 1 |
| 3 | Batch scope re-resolve, `BatchScopeError`, MCP mapping, API types, docs | backend | 1, 2 |
| 4 | Scope data layer: keys, service, hooks, `useProjectArticlesQuery(projectId, scope)` | frontend | 3 |
| 5 | `ScopeSelector`, `ScopedView` and the export preview hook | frontend | 4 |
| 6 | Extraction: scoped worklist and dashboard; delete `loadExtractionTableArticles` | frontend | 5 |
| 7 | Quality: scoped assessment, dashboard and export ids; delete `HITLArticleTable`'s fetch | frontend | 5, 6 |
| 8 | Run screens: scoped worklist and next-article; scope becomes required | frontend | 6, 7 |
| 9 | Export dialog: `scope`, preview line, `article_scope` removed from the client | frontend | 6, 7 |
| 10 | AI batch dialog: `scope`, `BATCH_SCOPE_CHANGED` message | frontend | 6, 7 |
| 11 | Screening link, e2e flows, final gates | frontend | 4 to 10 |

**Overlapping files (run strictly in order, never in parallel):** Tasks 1 and 2 both edit `backend/app/schemas/extraction_export.py`, `backend/app/api/v1/endpoints/extraction_export.py` and `backend/app/services/exports/extraction/run.py`; Tasks 2 and 3 share nothing but both end in `schema.d.ts` (only Task 3 regenerates it). Frontend: `frontend/lib/copy/scope.ts` (Tasks 4, 5, 9, 10), `useProjectArticlesQuery.ts` (4, 8), `ExtractionInterface.tsx` (6, 9), `ArticleExtractionTable.tsx` (6, 10), `HITLArticleTable.tsx` (7, 10), `QualityAssessmentInterface.tsx` (7, 8, 9), `RunAIBatchDialog.tsx` and `BatchSelectionBar.tsx` (10), `frontend/types/extraction-export.ts` and `extractionExportService.ts` (5, 9). `ScreeningWorkspace.tsx` is also touched by `entry` (already merged); Task 11 anchors on the `PubMedImportButton` usage, not on exact text.

---

### Task 1: Export `scope` replaces `article_scope`

seat: backend. Depends on: none. Overlaps: Task 2 (same three files).

**Files:**
- Modify: `backend/app/schemas/extraction_export.py` (delete `ExtractionArticleScope` and `article_scope`; add `scope`)
- Modify: `backend/app/services/exports/extraction/run.py` (`ExportRequest.scope`, `ScopedIds`, `resolve_request_ids`; `authorize_export` returns `ScopedIds`; `build_export` re-resolves)
- Modify: `backend/app/api/v1/endpoints/extraction_export.py` (pass `scope`, log it, sync decision, Celery kwargs)
- Modify: `backend/app/worker/tasks/extraction_export_tasks.py` (`article_scope` -> `scope`)
- Modify: `backend/tests/unit/test_extraction_export_schemas.py`, `backend/tests/unit/test_extraction_export_start_endpoint.py`, `backend/tests/integration/test_worker_eager_mode.py`, `backend/tests/integration/test_extraction_export_http.py`, `backend/tests/integration/test_extraction_export_run.py` (drop `article_scope`/`ExtractionArticleScope`; `authorize_export` now returns a value)
- Create: `backend/tests/integration/test_extraction_export_scope.py`

- [ ] **Step 1: Write the failing tests**

Create `backend/tests/integration/test_extraction_export_scope.py`:

```python
"""Export ``scope``: the server resolves the ids, intersects the client's, and resolves again at build."""

from __future__ import annotations

from unittest.mock import patch
from uuid import UUID

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_handler import AuthorizationError, NotFoundError
from app.main import app
from app.schemas.extraction_export import ExtractionExportRequest
from app.services.article_scope_service import ScopeUnavailableError
from app.services.exports.extraction import run as run_module
from app.services.exports.extraction.run import (
    ExportRequest,
    authorize_export,
    resolve_request_ids,
)
from app.services.exports.extraction.workbook import ExportShape
from app.services.extraction_export_service import ExportMode
from tests.integration.conftest import SEED, clone_charms
from tests.integration.fixtures.review_scope import ReviewScope, build_review_scope
from tests.integration.helpers.engine_setup import client_as
from tests.integration.helpers.screening_fixtures import make_screening_article, remove_duplicate

pytestmark = [pytest.mark.asyncio, pytest.mark.integration]
MANAGER = SEED.primary_profile


async def _world(db: AsyncSession) -> tuple[ReviewScope, UUID]:
    scope = await build_review_scope(db)
    clone = await clone_charms(db, scope.project_id, MANAGER)
    return scope, clone.project_template_id


def _req(
    scope: ReviewScope, template_id: UUID, *, ids: tuple[UUID, ...] = (), scope_name: str | None = "included", **kw
) -> ExportRequest:
    base = {
        "project_id": scope.project_id,
        "template_id": template_id,
        "mode": ExportMode.CONSENSUS,
        "article_ids": ids,
        "reviewer_id": None,
        "include_ai_metadata": False,
        "anonymize_reviewer_names": False,
        "shape": ExportShape.COMPLETE,
        "scope": scope_name,
    }
    return ExportRequest(**{**base, **kw})


async def test_scope_alone_resolves_the_included_ids(db_session: AsyncSession) -> None:
    scope, tpl = await _world(db_session)
    scoped = await authorize_export(db_session, _req(scope, tpl), user_id=str(MANAGER))
    assert set(scoped.ids) == scope.included
    assert scoped.omitted == ()


async def test_client_ids_are_intersected_and_the_rest_reported(db_session: AsyncSession) -> None:
    scope, tpl = await _world(db_session)
    req = _req(scope, tpl, ids=(scope.inclusion_a, scope.never_enrolled))
    scoped = await authorize_export(db_session, req, user_id=str(MANAGER))
    assert scoped.ids == (scope.inclusion_a,)
    assert scoped.omitted == ((scope.never_enrolled, "outside_scope"),)


async def test_without_scope_the_client_ids_are_used_as_given(db_session: AsyncSession) -> None:
    scope, tpl = await _world(db_session)
    req = _req(scope, tpl, ids=(scope.never_enrolled,), scope_name=None)
    scoped = await authorize_export(db_session, req, user_id=str(MANAGER))
    assert scoped.ids == (scope.never_enrolled,)


async def test_all_scope_excludes_the_removed_duplicate(db_session: AsyncSession) -> None:
    scope, tpl = await _world(db_session)
    scoped = await resolve_request_ids(db_session, _req(scope, tpl, scope_name="all"))
    assert set(scoped.ids) == scope.non_removed


async def test_external_scope_is_unavailable(db_session: AsyncSession) -> None:
    scope, tpl = await _world(db_session)
    with pytest.raises(ScopeUnavailableError):
        await authorize_export(db_session, _req(scope, tpl, scope_name="external"), user_id=str(MANAGER))


async def test_a_foreign_article_is_404_even_with_a_scope(db_session: AsyncSession) -> None:
    scope, tpl = await _world(db_session)
    foreign = await make_screening_article(db_session, SEED.secondary_project, title="FOREIGN-SENTINEL")
    with pytest.raises(NotFoundError) as exc:
        await authorize_export(db_session, _req(scope, tpl, ids=(foreign,)), user_id=str(MANAGER))
    assert "FOREIGN-SENTINEL" not in exc.value.message


async def test_a_non_member_is_refused_before_any_resolution(db_session: AsyncSession) -> None:
    scope, tpl = await _world(db_session)
    with pytest.raises(AuthorizationError):
        await authorize_export(
            db_session, _req(scope, tpl), user_id=str(SEED.outsider_profile)
        )


async def test_a_reopened_inclusion_leaves_the_export_scope(db_session: AsyncSession) -> None:
    scope, tpl = await _world(db_session)
    req = _req(scope, tpl)
    before = await resolve_request_ids(db_session, req)
    await remove_duplicate(db_session, scope.project_id, scope.inclusion_b, scope.inclusion_a)
    after = await resolve_request_ids(db_session, req)
    assert set(before.ids) == scope.included and after.ids == (scope.inclusion_a,)


async def test_build_export_resolves_the_scope_again(db_session: AsyncSession) -> None:
    scope, tpl = await _world(db_session)
    req = _req(scope, tpl, shape=ExportShape.DICTIONARY)
    with patch.object(run_module, "resolve_request_ids", wraps=run_module.resolve_request_ids) as spy:
        await run_module.build_export(db_session, req, user_id=str(MANAGER))
    spy.assert_awaited_once()


async def _post(db: AsyncSession, user: UUID, project_id: UUID, body: dict) -> object:
    try:
        async with client_as(str(user), db) as client:
            return await client.post(f"/api/v1/projects/{project_id}/extraction-export", json=body)
    finally:
        app.dependency_overrides.clear()


async def test_http_dictionary_export_with_a_scope_and_no_ids_is_200(db_session: AsyncSession) -> None:
    scope, tpl = await _world(db_session)
    body = {"template_id": str(tpl), "scope": "included", "shape": "dictionary"}
    response = await _post(db_session, MANAGER, scope.project_id, body)
    assert response.status_code == 200, response.text  # type: ignore[attr-defined]


async def test_http_external_scope_is_a_409_envelope(db_session: AsyncSession) -> None:
    scope, tpl = await _world(db_session)
    body = {"template_id": str(tpl), "scope": "external", "shape": "dictionary"}
    response = await _post(db_session, MANAGER, scope.project_id, body)
    assert response.status_code == 409  # type: ignore[attr-defined]
    assert response.json()["error"]["code"] == "SCOPE_UNAVAILABLE"  # type: ignore[attr-defined]


async def test_article_scope_is_gone_from_the_contract() -> None:
    assert "article_scope" not in ExtractionExportRequest.model_fields
    assert "scope" in ExtractionExportRequest.model_fields
    assert "article_scope" not in str(app.openapi()["components"]["schemas"]["ExtractionExportRequest"])
    assert "ExtractionArticleScope" not in str(app.openapi())
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd "$WT/backend" && uv run pytest tests/integration/test_extraction_export_scope.py -q -p no:randomly`
Expected: collection error (`ImportError: cannot import name 'resolve_request_ids'`).

- [ ] **Step 3: Schema**

In `backend/app/schemas/extraction_export.py`: add `from app.schemas.article_scope import ArticleScopeName`; delete `class ExtractionArticleScope`; delete the `article_scope` field; replace the `article_ids` field and add `scope`:

```python
    scope: ArticleScopeName | None = Field(
        default=None,
        description=(
            "Review scope the server resolves itself (included, all, external). When set it is "
            "intersected with article_ids; an empty article_ids then means every article in scope."
        ),
    )
    article_ids: list[UUID] = Field(
        default_factory=list,
        description=(
            "Candidate article ids. Optional when scope is set or shape=dictionary; "
            "ids outside the scope are omitted."
        ),
    )
```

and the validator becomes:

```python
    @model_validator(mode="after")
    def _require_articles_unless_dictionary(self) -> "ExtractionExportRequest":
        if not self.article_ids and self.scope is None and self.shape is not ExtractionExportShape.DICTIONARY:
            raise ValueError("article_ids must not be empty unless shape=dictionary or scope is set.")
        return self
```

- [ ] **Step 4: Resolution in `run.py`**

Add imports `from app.schemas.article_scope import ArticleScopeName` and `from app.services.article_scope_service import resolve_scope`. Add `scope: ArticleScopeName | None = None` as the LAST field of `ExportRequest` (after `shape`). Add:

```python
OUTSIDE_SCOPE: Final[str] = "outside_scope"


@dataclass(frozen=True, slots=True)
class ScopedIds:
    """The ids an export works on, plus the client ids the scope refused."""

    ids: tuple[UUID, ...]
    omitted: tuple[tuple[UUID, str], ...] = ()


async def resolve_request_ids(db: AsyncSession, req: ExportRequest) -> ScopedIds:
    """THE place an export request's ids meet the review scope. Called by
    ``authorize_export`` and again by ``build_export``: the second call is
    what keeps a queued job honest after a decision changed the scope."""
    if req.scope is None:
        return ScopedIds(req.article_ids)
    in_scope = (await resolve_scope(db, req.project_id, req.scope)).ids
    if not req.article_ids:
        return ScopedIds(tuple(in_scope))
    allowed = set(in_scope)
    return ScopedIds(
        tuple(a for a in req.article_ids if a in allowed),
        tuple((a, OUTSIDE_SCOPE) for a in req.article_ids if a not in allowed),
    )
```

`authorize_export` keeps its order (validation, membership, `owned_articles` on the CLIENT ids, template ownership) and ends with `return await resolve_request_ids(db, req)`; its return annotation becomes `-> ScopedIds`. In `build_export`, first line `scoped = await resolve_request_ids(db, req)` and pass `article_ids=list(scoped.ids)` to `resolve_layout`.

- [ ] **Step 5: Endpoint and task**

In `extraction_export.py`: `_export_request` adds `scope=payload.scope`; `scoped = await authorize_export(...)`; the log line replaces `article_scope=payload.article_scope.value` with `scope=payload.scope, resolved_count=len(scoped.ids)`; `_should_run_sync(payload, article_count)` takes the count, computed as `len(payload.article_ids) if payload.scope is None else len(scoped.ids)` (so tests that patch `authorize_export` with a bare `AsyncMock()` keep working when `scope` is unset); the Celery call sends `article_ids=[...client ids...]` and `scope=payload.scope` instead of `article_scope=...`. `ScopeUnavailableError` is an `AppError`: it is NOT caught by the three `except` branches and reaches the global handler (409 envelope).
In `extraction_export_tasks.py` replace the `article_scope: str,  # noqa: ARG001` parameter by `scope: str | None = None` placed after `user_id`, and build `ExportRequest(..., scope=scope)` (typed `ArticleScopeName | None`; cast with `typing.cast`).

- [ ] **Step 6: Update the existing tests**

Run `cd "$WT" && grep -rn "article_scope\|ExtractionArticleScope" backend/tests backend/app` and fix every hit: delete `TestExtractionArticleScope` and the two `article_scope` assertions in `test_extraction_export_schemas.py` (add a case `ExtractionExportRequest(template_id=uuid4(), scope="included")` is valid and `…, article_ids=[]` without scope is rejected for shape `complete`); in `test_worker_eager_mode.py` swap the kwarg for `scope=None`; in the HTTP and start-endpoint tests drop `article_scope` from bodies; in `test_extraction_export_run.py` the existing `authorize_export` calls still pass (the return value is simply unused).

- [ ] **Step 7: Verify**

Run:
```bash
cd "$WT/backend" && uv run ruff check --fix . && uv run ruff format .
uv run pytest tests/integration/test_extraction_export_scope.py tests/integration/test_extraction_export_run.py tests/integration/test_extraction_export_http.py tests/integration/test_worker_eager_mode.py tests/unit/test_extraction_export_schemas.py tests/unit/test_extraction_export_start_endpoint.py -q -p no:randomly
cd "$WT" && python3 scripts/fitness/check_layered_arch.py && python3 scripts/fitness/check_api_response_envelope.py
```
Expected: all tests pass; both fitness scripts exit 0.

- [ ] **Step 8: Commit**

```bash
git -C "$WT" add backend
git -C "$WT" commit -m "feat(export): resolve a review scope server-side and delete article_scope"
```

---

### Task 2: One eligibility implementation and the export preview endpoint

seat: backend. Depends on: Task 1. Overlaps: Task 1 files.

**Files:**
- Modify: `backend/app/services/extraction_export_service.py` (extract `_eligible_consensus` / `_eligible_single_user` / `_eligible_all_users`; add `eligibility`)
- Modify: `backend/app/schemas/extraction_export.py` (`ExportOmitReason`, `ExportOmittedRead`, `ExtractionExportPreviewRequest`, `ExtractionExportPreviewRead`)
- Modify: `backend/app/services/exports/extraction/run.py` (`ExportPreview`, `preview_export`)
- Modify: `backend/app/api/v1/endpoints/extraction_export.py` (`POST /{project_id}/extraction-export/preview`; one `_failure` helper shared with `start_extraction_export`)
- Create: `backend/tests/integration/test_extraction_export_preview.py`

- [ ] **Step 1: Write the failing tests**

Create `backend/tests/integration/test_extraction_export_preview.py`:

```python
"""POST /extraction-export/preview: scope ids, eligibility, and one reason per omitted article."""

from __future__ import annotations

from uuid import UUID

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.main import app
from app.models.extraction import ExtractionRun, ExtractionRunStage
from app.services.extraction_export_service import ExportMode
from tests.integration.conftest import SEED, clone_charms
from tests.integration.fixtures.review_scope import ReviewScope, build_review_scope
from tests.integration.helpers.engine_setup import client_as
from tests.integration.helpers.export_fixtures import export_service, make_run

pytestmark = [pytest.mark.asyncio, pytest.mark.integration]
MANAGER = SEED.primary_profile


async def _world(db: AsyncSession) -> tuple[ReviewScope, UUID]:
    scope = await build_review_scope(db)
    return scope, (await clone_charms(db, scope.project_id, MANAGER)).project_template_id


async def _run(db: AsyncSession, scope: ReviewScope, tpl: UUID, article: UUID, stage: str) -> None:
    run: ExtractionRun = await make_run(
        db, project_id=scope.project_id, article_id=article, template_id=tpl, profile_id=MANAGER
    )
    run.stage = stage
    await db.flush()


async def _preview(db: AsyncSession, user: UUID, project_id: UUID, body: dict) -> object:
    try:
        async with client_as(str(user), db) as client:
            return await client.post(f"/api/v1/projects/{project_id}/extraction-export/preview", json=body)
    finally:
        app.dependency_overrides.clear()


def _data(response: object) -> dict:
    assert response.status_code == 200, response.text  # type: ignore[attr-defined]
    return response.json()["data"]  # type: ignore[attr-defined]


async def test_one_finalized_extraction_of_two_reports_is_one_of_two(db_session: AsyncSession) -> None:
    scope, tpl = await _world(db_session)
    await _run(db_session, scope, tpl, scope.inclusion_a, ExtractionRunStage.FINALIZED.value)
    await _run(db_session, scope, tpl, scope.inclusion_b, ExtractionRunStage.EXTRACT.value)
    body = {"template_id": str(tpl), "scope": "included"}
    data = _data(await _preview(db_session, MANAGER, scope.project_id, body))
    assert (data["resolved_count"], data["exportable_count"]) == (2, 1)
    assert data["omitted"] == [{"article_id": str(scope.inclusion_b), "reason": "extract"}]


async def test_reason_no_run(db_session: AsyncSession) -> None:
    scope, tpl = await _world(db_session)
    data = _data(await _preview(db_session, MANAGER, scope.project_id, {"template_id": str(tpl), "scope": "included"}))
    assert {o["reason"] for o in data["omitted"]} == {"no_run"} and data["exportable_count"] == 0


async def test_reason_cancelled_and_consensus(db_session: AsyncSession) -> None:
    scope, tpl = await _world(db_session)
    await _run(db_session, scope, tpl, scope.inclusion_a, ExtractionRunStage.CANCELLED.value)
    await _run(db_session, scope, tpl, scope.inclusion_b, ExtractionRunStage.CONSENSUS.value)
    data = _data(await _preview(db_session, MANAGER, scope.project_id, {"template_id": str(tpl), "scope": "included"}))
    assert {o["reason"] for o in data["omitted"]} == {"cancelled", "consensus"}


async def test_reason_outside_scope_for_a_client_id(db_session: AsyncSession) -> None:
    scope, tpl = await _world(db_session)
    await _run(db_session, scope, tpl, scope.inclusion_a, ExtractionRunStage.FINALIZED.value)
    body = {"template_id": str(tpl), "scope": "included", "article_ids": [str(scope.inclusion_a), str(scope.never_enrolled)]}
    data = _data(await _preview(db_session, MANAGER, scope.project_id, body))
    assert (data["resolved_count"], data["exportable_count"]) == (1, 1)
    assert data["omitted"] == [{"article_id": str(scope.never_enrolled), "reason": "outside_scope"}]


async def test_reason_no_decisions_from_reviewer_in_single_user_mode(db_session: AsyncSession) -> None:
    scope, tpl = await _world(db_session)
    await _run(db_session, scope, tpl, scope.inclusion_a, ExtractionRunStage.FINALIZED.value)
    body = {"template_id": str(tpl), "scope": "included", "mode": "single_user", "reviewer_id": str(MANAGER)}
    data = _data(await _preview(db_session, MANAGER, scope.project_id, body))
    assert "no_decisions_from_reviewer" in {o["reason"] for o in data["omitted"]}


async def test_preview_and_workbook_layout_agree_on_who_is_omitted(db_session: AsyncSession) -> None:
    scope, tpl = await _world(db_session)
    await _run(db_session, scope, tpl, scope.inclusion_a, ExtractionRunStage.FINALIZED.value)
    await _run(db_session, scope, tpl, scope.inclusion_b, ExtractionRunStage.EXTRACT.value)
    ids = [scope.inclusion_a, scope.inclusion_b, scope.never_enrolled]
    service = export_service(db_session, profile_id=MANAGER)
    kept, omitted = await service.eligibility(
        project_id=scope.project_id, template_id=tpl, mode=ExportMode.CONSENSUS, candidate_ids=ids
    )
    layout = await service.resolve_layout(
        project_id=scope.project_id, template_id=tpl, mode=ExportMode.CONSENSUS, article_ids=ids,
        include_ai_metadata=False, anonymize_reviewer_names=False,
    )
    assert set(kept) == {a.article_id for a in layout.articles}
    assert {(a, r) for a, r in omitted} == {(o.article_id, o.reason) for o in layout.omitted}


async def test_authorization_and_refusals(db_session: AsyncSession) -> None:
    scope, tpl = await _world(db_session)
    body = {"template_id": str(tpl), "scope": "included"}
    assert (await _preview(db_session, scope.viewer, scope.project_id, body)).status_code == 200  # type: ignore[attr-defined]
    all_users = {**body, "mode": "all_users"}
    assert (await _preview(db_session, scope.viewer, scope.project_id, all_users)).status_code == 403  # type: ignore[attr-defined]
    assert (await _preview(db_session, SEED.outsider_profile, scope.project_id, body)).status_code == 403  # type: ignore[attr-defined]
    external = await _preview(db_session, MANAGER, scope.project_id, {**body, "scope": "external"})
    assert external.status_code == 409 and external.json()["error"]["code"] == "SCOPE_UNAVAILABLE"  # type: ignore[attr-defined]
    assert (await _preview(db_session, MANAGER, scope.project_id, {**body, "bogus": 1})).status_code == 422  # type: ignore[attr-defined]
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd "$WT/backend" && uv run pytest tests/integration/test_extraction_export_preview.py -q -p no:randomly`
Expected: every test fails with 404/405 (route missing) or `AttributeError: eligibility`.

- [ ] **Step 3: Extract the eligibility step (mechanical)**

In `extraction_export_service.py` add

```python
@dataclass(frozen=True, slots=True)
class _Eligibility:
    kept: list[UUID]
    omitted: list[tuple[UUID, str]]
    runs_by_article: Mapping[UUID, ExtractionRun]
```

For each of `_resolve_articles_for_consensus`, `_resolve_articles_for_single_user`, `_resolve_articles_for_all_users`, move everything BEFORE the `_build_article_descriptors` call (the `CurrentRunResolver` lookup, the stage / decision filtering loop, and the early `return [], []` for empty candidates) into `_eligible_consensus`, `_eligible_single_user`, `_eligible_all_users` with the SAME keyword arguments minus `refs`/`version_numbers`, returning `_Eligibility`. Each original method becomes:

```python
        elig = await self._eligible_consensus(template_id=template_id, project_id=project_id, candidate_ids=candidate_ids)
        if not elig.kept:
            return [], elig.omitted
        descriptors = await self._build_article_descriptors(
            article_ids=elig.kept,
            runs_by_article=elig.runs_by_article,
            kept_run_ids=[elig.runs_by_article[a].id for a in elig.kept],
            refs=refs,
            version_numbers=version_numbers,
        )
        return descriptors, elig.omitted
```

(the stage rules, reason strings and the single-user `no_run` short circuit move verbatim; use the repository's real run type name for `ExtractionRun`). Then add the public dispatcher:

```python
    async def eligibility(
        self, *, project_id: UUID, template_id: UUID, mode: ExportMode,
        candidate_ids: list[UUID], reviewer_id: UUID | None = None,
    ) -> tuple[list[UUID], list[tuple[UUID, str]]]:
        """The candidates an export of ``mode`` would include, and why the rest would not (FR-013/014)."""
        if mode is ExportMode.SINGLE_USER:
            if reviewer_id is None:
                raise NotFoundError("reviewer_id is required when mode=single_user.")
            elig = await self._eligible_single_user(
                template_id=template_id, project_id=project_id,
                candidate_ids=candidate_ids, reviewer_id=reviewer_id,
            )
        elif mode is ExportMode.ALL_USERS:
            elig = await self._eligible_all_users(
                template_id=template_id, project_id=project_id, candidate_ids=candidate_ids
            )
        else:
            elig = await self._eligible_consensus(
                template_id=template_id, project_id=project_id, candidate_ids=candidate_ids
            )
        return elig.kept, elig.omitted
```

Run the existing suites first (`uv run pytest tests/integration/test_extraction_export_*.py -q -p no:randomly`): they must stay green before the new code is added.

- [ ] **Step 4: Schemas and `preview_export`**

Add to `schemas/extraction_export.py`:

```python
ExportOmitReason = Literal[
    "outside_scope", "no_run", "pending", "extract", "consensus", "cancelled", "no_decisions_from_reviewer"
]


class ExportOmittedRead(BaseModel):
    article_id: UUID
    reason: ExportOmitReason


class ExtractionExportPreviewRequest(BaseModel):
    """What an export would include; the same ids and eligibility the export itself uses."""

    model_config = ConfigDict(extra="forbid")

    template_id: UUID
    mode: ExtractionExportMode = ExtractionExportMode.CONSENSUS
    reviewer_id: UUID | None = None
    scope: ArticleScopeName
    article_ids: list[UUID] = Field(default_factory=list)


class ExtractionExportPreviewRead(BaseModel):
    scope: ArticleScopeName
    resolved_count: int = Field(description="Reports in the scope after intersecting article_ids.")
    exportable_count: int = Field(description="Of those, the reports the mode would write.")
    omitted: list[ExportOmittedRead]
```

In `run.py`:

```python
@dataclass(frozen=True, slots=True)
class ExportPreview:
    resolved_count: int
    exportable_count: int
    omitted: tuple[tuple[UUID, str], ...]


async def preview_export(db: AsyncSession, req: ExportRequest, *, user_id: str) -> ExportPreview:
    """``authorize_export`` + the one eligibility step; writes nothing."""
    scoped = await authorize_export(db, req, user_id=user_id)
    kept, not_eligible = await ExtractionExportService(db=db, user_id=user_id).eligibility(
        project_id=req.project_id, template_id=req.template_id, mode=req.mode,
        candidate_ids=list(scoped.ids), reviewer_id=req.reviewer_id,
    )
    return ExportPreview(len(scoped.ids), len(kept), (*scoped.omitted, *not_eligible))
```

- [ ] **Step 5: Endpoint**

Add a helper `_failure(exc: Exception, trace_id: str) -> JSONResponse | None` mapping `AuthorizationError -> 403 FORBIDDEN`, `NotFoundError -> 404 NOT_FOUND`, `ValidationError -> 400 VALIDATION_ERROR` (the same three branches `start_extraction_export` has today; make `start_extraction_export` call it too). Add, above the `/reviewers` route:

```python
@router.post(
    "/{project_id}/extraction-export/preview",
    response_model=None,
    summary="Preview what an extraction export would include",
    responses={409: {"description": "The scope is not available yet (scope=external)"}},
)
@limiter.limit("60/minute")
async def preview_extraction_export(
    request: Request, project_id: UUID, payload: ExtractionExportPreviewRequest,
    db: DbSession, user: CurrentUser,
) -> JSONResponse | ApiResponse[ExtractionExportPreviewRead]:
    trace_id = request.headers.get("x-trace-id") or str(uuid.uuid4())
    req = ExportRequest(
        project_id=project_id, template_id=payload.template_id, mode=ExportMode(payload.mode.value),
        article_ids=tuple(payload.article_ids), reviewer_id=payload.reviewer_id,
        include_ai_metadata=False, anonymize_reviewer_names=False,
        shape=ExportShape.COMPLETE, scope=payload.scope,
    )
    try:
        preview = await preview_export(db, req, user_id=user.sub)
    except (AuthorizationError, NotFoundError, ValidationError) as exc:
        failure = _failure(exc, trace_id)
        assert failure is not None
        return failure
    return ApiResponse.success(
        ExtractionExportPreviewRead(
            scope=payload.scope, resolved_count=preview.resolved_count,
            exportable_count=preview.exportable_count,
            omitted=[ExportOmittedRead(article_id=a, reason=r) for a, r in preview.omitted],
        ),
        trace_id=trace_id,
    )
```

(replace the `assert` with an explicit `if failure is not None: return failure` plus a final `raise` if the repo's lint forbids `assert`.)

- [ ] **Step 6: Verify**

Run:
```bash
cd "$WT/backend" && uv run ruff check --fix . && uv run ruff format .
uv run pytest tests/integration/test_extraction_export_preview.py tests/integration/test_extraction_export_scope.py tests/integration/test_extraction_export_http.py tests/integration/test_extraction_export_run.py tests/integration/test_extraction_export_value_resolution.py tests/integration/test_extraction_export_reviewer_picker.py tests/unit/test_extraction_export_start_endpoint.py -q -p no:randomly
cd "$WT" && python3 scripts/fitness/check_layered_arch.py && python3 scripts/fitness/check_api_response_envelope.py
```
Expected: all pass (the layout/eligibility agreement test included); both scripts exit 0. If `run.stage = ...` in the test helper trips a DB check constraint, set the stage through `RunLifecycleService.advance_stage` as `test_extraction_export_ai_value_resolution.py` does and keep the assertions.

- [ ] **Step 7: Commit**

```bash
git -C "$WT" add backend
git -C "$WT" commit -m "feat(export): preview what a scoped export includes, with one eligibility rule"
```

---

### Task 3: Batch scope re-resolve, `BatchScopeError`, MCP mapping, API types, docs

seat: backend. Depends on: Tasks 1, 2.

**Files:**
- Modify: `backend/app/schemas/extraction_batch.py` (`scope` on `CreateExtractionBatchRequest`)
- Modify: `backend/app/services/extraction_batch_service.py` (`BatchScopeError.left_scope`; re-resolve in `create`)
- Modify: `backend/app/schemas/common.py` (`ApiErrorCode.BATCH_SCOPE_CHANGED`)
- Modify: `backend/app/api/v1/endpoints/extraction_batches.py` (409 mapping, `responses=`)
- Modify: `backend/app/api/mcp/tools/_ai_run_errors.py` (map the scope refusal)
- Modify: `backend/AGENTS.md` (one sentence), `docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-10-30-extraction-export-options-design.md` (amendment note, `last_reviewed: 2026-12-20`)
- Modify (generated): `frontend/types/api/openapi.json`, `frontend/types/api/schema.d.ts`
- Create: `backend/tests/integration/test_extraction_batch_scope.py`, `backend/tests/unit/test_ai_run_errors_scope.py`
- Modify: `backend/tests/unit/test_extraction_batches_endpoint_unit.py`

- [ ] **Step 1: Write the failing tests**

Create `backend/tests/integration/test_extraction_batch_scope.py`:

```python
"""Batch create re-resolves the scope: a report that left it is refused before anything is written."""

from __future__ import annotations

from uuid import UUID

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.schemas.extraction_batch import CreateExtractionBatchRequest
from app.services.article_scope_service import ScopeUnavailableError
from app.services.extraction_batch_service import BatchScopeError, ExtractionBatchService
from tests.integration.conftest import SEED, clone_charms
from tests.integration.fixtures.review_scope import ReviewScope, build_review_scope
from tests.integration.helpers.screening_fixtures import make_screening_article, remove_duplicate

pytestmark = [pytest.mark.asyncio, pytest.mark.integration]
OWNER = SEED.primary_profile


async def _world(db: AsyncSession) -> tuple[ReviewScope, UUID]:
    scope = await build_review_scope(db)
    return scope, (await clone_charms(db, scope.project_id, OWNER)).project_template_id


def _request(scope: ReviewScope, tpl: UUID, ids: list[UUID], **kw: object) -> CreateExtractionBatchRequest:
    return CreateExtractionBatchRequest(project_id=scope.project_id, template_id=tpl, article_ids=ids, **kw)


async def _batch_rows(db: AsyncSession, project_id: UUID) -> int:
    row = await db.execute(
        text("SELECT count(*) FROM public.extraction_batches WHERE project_id = :p"), {"p": str(project_id)}
    )
    return int(row.scalar_one())


async def test_in_scope_ids_start_a_batch(db_session: AsyncSession) -> None:
    scope, tpl = await _world(db_session)
    batch_id = await ExtractionBatchService(db_session).create(
        OWNER, _request(scope, tpl, [scope.inclusion_a, scope.inclusion_b], scope="included")
    )
    assert batch_id is not None and await _batch_rows(db_session, scope.project_id) == 1


async def test_an_id_that_left_the_scope_is_refused_and_named(db_session: AsyncSession) -> None:
    scope, tpl = await _world(db_session)
    await remove_duplicate(db_session, scope.project_id, scope.inclusion_b, scope.inclusion_a)
    with pytest.raises(BatchScopeError) as exc:
        await ExtractionBatchService(db_session).create(
            OWNER, _request(scope, tpl, [scope.inclusion_a, scope.inclusion_b], scope="included")
        )
    assert exc.value.left_scope == (scope.inclusion_b,)
    assert await _batch_rows(db_session, scope.project_id) == 0


async def test_without_scope_create_is_unchanged(db_session: AsyncSession) -> None:
    scope, tpl = await _world(db_session)
    await ExtractionBatchService(db_session).create(OWNER, _request(scope, tpl, [scope.never_enrolled]))
    assert await _batch_rows(db_session, scope.project_id) == 1


async def test_a_foreign_article_stays_the_oracle_free_error(db_session: AsyncSession) -> None:
    scope, tpl = await _world(db_session)
    foreign = await make_screening_article(db_session, SEED.secondary_project, title="FOREIGN")
    with pytest.raises(BatchScopeError) as exc:
        await ExtractionBatchService(db_session).create(OWNER, _request(scope, tpl, [foreign], scope="included"))
    assert exc.value.left_scope == () and "FOREIGN" not in str(exc.value)


async def test_external_scope_is_unavailable(db_session: AsyncSession) -> None:
    scope, tpl = await _world(db_session)
    with pytest.raises(ScopeUnavailableError):
        await ExtractionBatchService(db_session).create(
            OWNER, _request(scope, tpl, [scope.inclusion_a], scope="external")
        )


async def test_queued_items_survive_a_scope_change(db_session: AsyncSession) -> None:
    scope, tpl = await _world(db_session)
    service = ExtractionBatchService(db_session)
    batch_id = await service.create(
        OWNER, _request(scope, tpl, [scope.inclusion_a, scope.inclusion_b], scope="included")
    )
    await remove_duplicate(db_session, scope.project_id, scope.inclusion_b, scope.inclusion_a)
    rows = await db_session.execute(
        text("SELECT status FROM public.extraction_batch_items WHERE batch_id = :b"), {"b": str(batch_id)}
    )
    assert [r[0] for r in rows.all()] == ["queued", "queued"]
```

Create `backend/tests/unit/test_ai_run_errors_scope.py`:

```python
from uuid import uuid4

from app.api.mcp.errors import McpErrorCode
from app.api.mcp.tools._ai_run_errors import start_error
from app.services.extraction_batch_service import BatchScopeError


def test_a_scope_refusal_is_plan_stale_naming_the_articles_change() -> None:
    error = start_error(BatchScopeError("left", left_scope=(uuid4(),)), None)
    assert error is not None and error.code is McpErrorCode.PLAN_STALE
    assert error.extras["changes"] == ["articles"]


def test_an_ownership_refusal_stays_not_found() -> None:
    error = start_error(BatchScopeError("outside the project"), None)
    assert error is not None and error.code is McpErrorCode.NOT_FOUND
```

Append to `tests/unit/test_extraction_batches_endpoint_unit.py` (imports `AppError` from `app.core.error_handler`):

```python
@pytest.mark.asyncio
async def test_start_scope_changed_is_409_with_the_ids_and_no_commit_or_kick(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    left = uuid4()
    world = _World(monkeypatch, start_error=BatchScopeError("left", left_scope=(left,)))

    with pytest.raises(AppError) as exc:
        await _start(_request(), _payload(), world.db, OWNER)

    assert (exc.value.status_code, exc.value.code) == (409, "BATCH_SCOPE_CHANGED")
    assert exc.value.details == {"article_ids": [str(left)]}
    world.db.commit.assert_not_awaited()
    assert world.kicks == []
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd "$WT/backend" && uv run pytest tests/integration/test_extraction_batch_scope.py tests/unit/test_ai_run_errors_scope.py tests/unit/test_extraction_batches_endpoint_unit.py -q -p no:randomly`
Expected: failures (`left_scope`, `scope` unknown field, `BATCH_SCOPE_CHANGED`).

- [ ] **Step 3: Implement**

`schemas/extraction_batch.py`: `from app.schemas.article_scope import ArticleScopeName`; add `scope: ArticleScopeName | None = None` (docstring comment: "re-resolved at start; ids that left it refuse the whole batch").

`extraction_batch_service.py`:

```python
class BatchScopeError(Exception):
    """A template or article is missing or outside the project (``left_scope`` empty: one
    oracle-free error, G2/G3), or owned articles are no longer in the requested review scope
    (``left_scope`` names them; the caller owns them, so naming them leaks nothing)."""

    def __init__(self, message: str, *, left_scope: tuple[UUID, ...] = ()) -> None:
        super().__init__(message)
        self.left_scope = left_scope
```

In `create`, directly after the `try/except` that builds `article_ids` and BEFORE the advisory lock:

```python
        if request.scope is not None:
            in_scope = set((await resolve_scope(self.db, request.project_id, request.scope)).ids)
            left = tuple(a for a in article_ids if a not in in_scope)
            if left:
                raise BatchScopeError("articles left the review scope", left_scope=left)
```

with `from app.services.article_scope_service import resolve_scope`. Nothing cancels queued items already created (spec ruling; the test pins it).

`schemas/common.py`: add `BATCH_SCOPE_CHANGED = "BATCH_SCOPE_CHANGED"` after `AI_BATCH_ALREADY_ACTIVE`.

`extraction_batches.py`: add `responses={409: {"description": "An AI batch is already running for this tool, or reports left the review scope"}}` to the POST decorator and replace the `except BatchScopeError` body with:

```python
    except BatchScopeError as exc:
        if exc.left_scope:
            raise AppError(
                code=ApiErrorCode.BATCH_SCOPE_CHANGED.value,
                message="Some reports are no longer in the review scope. Nothing was started.",
                status_code=409,
                details={"article_ids": [str(a) for a in exc.left_scope]},
            ) from exc
        raise HTTPException(status_code=400, detail=str(exc)) from exc
```

`_ai_run_errors.start_error`: before the existing `BatchScopeError` branch add `if isinstance(exc, BatchScopeError) and exc.left_scope: return plan_stale("changed", changes=["articles"])`.

- [ ] **Step 4: Docs and generated types**

`backend/AGENTS.md`, in the "An article in the project's review scope" bullet, append: "Export (`exports/extraction/run.resolve_request_ids`) and batch start (`ExtractionBatchService.create`) re-resolve it; the export `scope` and batch `scope` fields are the only client inputs." In `docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-10-30-extraction-export-options-design.md` set `last_reviewed: 2026-12-20` and append `## Amendment 2026-12-20: article_scope replaced by scope`: `article_scope` (`current_list`/`selected_only`) was a logged-only UI flag and is deleted; `scope: included|all|external` is resolved by the server in `authorize_export` and again in `build_export`, intersected with `article_ids`; `POST …/extraction-export/preview` returns `resolved_count`, `exportable_count` and `omitted` (reasons `outside_scope`, `no_run`, a run stage, `no_decisions_from_reviewer`). Then run `cd "$WT" && npm run generate:api-types`.

- [ ] **Step 5: Verify**

Run:
```bash
cd "$WT/backend" && uv run ruff check --fix . && uv run ruff format .
uv run pytest tests/integration/test_extraction_batch_scope.py tests/integration/test_extraction_batch_start.py tests/integration/test_extraction_batch_guards.py tests/integration/test_extraction_batches_endpoints.py tests/unit/test_ai_run_errors_scope.py tests/unit/test_extraction_batches_endpoint_unit.py -q -p no:randomly
cd "$WT" && python3 scripts/fitness/check_scope_guards.py && python3 scripts/fitness/check_api_response_envelope.py && bash scripts/docs/check-frontmatter.sh
git -C "$WT" diff --stat -- frontend/types/api
```
Expected: all tests pass; fitness and frontmatter checks exit 0; the diff shows `ExtractionExportPreviewRead`, `ExportOmittedRead`, `ExtractionExportPreviewRequest`, `scope` on `ExtractionExportRequest` and `CreateExtractionBatchRequest`, and no `article_scope`.

- [ ] **Step 6: Commit**

```bash
git -C "$WT" add backend docs frontend/types/api
git -C "$WT" commit -m "feat(batch): re-resolve the review scope at start and refuse reports that left it"
```

---

### Task 4: Scope data layer: keys, service, hooks, `useProjectArticlesQuery(projectId, scope)`

seat: frontend. Depends on: Task 3 (generated `ArticleScopeRead` is already in the base from `scope_api`; nothing new is needed from Task 3 except a green tree). Overlaps: `useProjectArticlesQuery.ts` with Task 8.

**Files:**
- Create: `frontend/lib/copy/scope.ts`; modify `frontend/lib/copy/index.ts` (register `scope`)
- Create: `frontend/lib/query-keys/scope.ts`, `frontend/lib/query-keys/scope.test.ts`; modify `frontend/lib/query-keys/index.ts`
- Create: `frontend/services/articleScopeService.ts`
- Create: `frontend/lib/scope/scopeParam.ts`, `frontend/lib/scope/scopeParam.test.ts`
- Create: `frontend/hooks/shared/useArticleScopeQuery.ts`, `frontend/hooks/shared/useScopeSelection.ts`, `frontend/hooks/shared/useScopeSelection.test.tsx`
- Modify: `frontend/hooks/shared/useProjectArticlesQuery.ts` and its test (new signature)
- Create: `frontend/test/helpers/scopeMocks.ts`
- Modify (callers keep the old behaviour by passing `'all'`, replaced in Tasks 6 to 8): `frontend/components/extraction/ExtractionInterface.tsx`, `frontend/components/quality/QualityAssessmentInterface.tsx`, `frontend/hooks/runs/useRunLifecycleScreen.ts`
- Modify: every test that mocks `fetchProjectArticles` (find them with the command in Step 5)

- [ ] **Step 1: Write the failing tests**

`frontend/lib/scope/scopeParam.test.ts`:

```ts
import {describe, expect, it} from 'vitest';
import {parseScopeParam, withScopeParam} from '@/lib/scope/scopeParam';

describe('parseScopeParam', () => {
  it.each(['included', 'all'])('accepts %s', (v) => expect(parseScopeParam(v)).toBe(v));
  it.each([null, '', 'external', 'INCLUDED', '__proto__', 'all '])('rejects %j', (v) =>
    expect(parseScopeParam(v)).toBeNull());
});

describe('withScopeParam', () => {
  it('appends with ? or &', () => {
    expect(withScopeParam('/projects/p1/extraction/a1', 'all')).toBe('/projects/p1/extraction/a1?scope=all');
    expect(withScopeParam('/projects/p1?tab=extraction', 'included')).toBe('/projects/p1?tab=extraction&scope=included');
  });
});
```

`frontend/lib/query-keys/scope.test.ts`:

```ts
import {QueryClient} from '@tanstack/react-query';
import {describe, expect, it} from 'vitest';
import {scopeKeys} from '@/lib/query-keys/scope';
import {invalidateScreening, screeningKeys} from '@/lib/query-keys/screening';

describe('scopeKeys', () => {
  it('sits under the screening project key, so every screening invalidation refreshes it', async () => {
    const prefix = screeningKeys.project('p1');
    expect(scopeKeys.read('p1', 'included').slice(0, prefix.length)).toEqual(prefix);
    const client = new QueryClient();
    client.setQueryData(scopeKeys.read('p1', 'included'), {ids: []});
    client.setQueryData(scopeKeys.read('p2', 'included'), {ids: []});
    await invalidateScreening(client, 'p1');
    expect(client.getQueryState(scopeKeys.read('p1', 'included'))?.isInvalidated).toBe(true);
    expect(client.getQueryState(scopeKeys.read('p2', 'included'))?.isInvalidated).toBe(false);
  });
});
```

`frontend/hooks/shared/useScopeSelection.test.tsx`:

```tsx
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, renderHook, waitFor} from '@testing-library/react';
import type {ReactNode} from 'react';
import {MemoryRouter, useLocation} from 'react-router';
import {beforeEach, describe, expect, it, vi} from 'vitest';

const fetchArticleScope = vi.fn();
vi.mock('@/services/articleScopeService', () => ({
  fetchArticleScope: (...args: unknown[]) => fetchArticleScope(...args),
}));

import {useScopeSelection} from '@/hooks/shared/useScopeSelection';

const read = (scope: string, ids: string[], screening = 'configured', awaiting = 0) => ({
  ok: true, data: {scope, ids, count: ids.length, screening, awaiting_full_text: awaiting},
});

function setup(search = '') {
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  const wrapper = ({children}: {children: ReactNode}) => (
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/p${search}`]}>{children}</MemoryRouter>
    </QueryClientProvider>
  );
  return renderHook(() => ({sel: useScopeSelection('p1'), loc: useLocation()}), {wrapper});
}

beforeEach(() => {
  fetchArticleScope.mockReset();
  fetchArticleScope.mockImplementation(async (_p: string, scope: string) =>
    scope === 'included' ? read('included', ['a1', 'a2']) : read('all', ['a1', 'a2', 'a3']));
});

describe('useScopeSelection', () => {
  it('is loading until the included read resolves', async () => {
    const {result} = setup();
    expect(result.current.sel.status).toBe('loading');
    await waitFor(() => expect(result.current.sel.status).toBe('ready'));
  });

  it('defaults to included when the resolver returns at least one id', async () => {
    const {result} = setup();
    await waitFor(() => expect(result.current.sel).toMatchObject({status: 'ready', scope: 'included', count: 2}));
  });

  it('defaults to all when the included set is empty', async () => {
    fetchArticleScope.mockImplementation(async (_p: string, scope: string) =>
      scope === 'included' ? read('included', [], 'configured', 3) : read('all', ['a1', 'a2', 'a3']));
    const {result} = setup();
    await waitFor(() => expect(result.current.sel).toMatchObject({status: 'ready', scope: 'all', count: 3, awaitingFullText: 3}));
  });

  it('stays on an explicitly requested empty included set', async () => {
    fetchArticleScope.mockImplementation(async (_p: string, scope: string) =>
      read(scope, [], 'configured', 2));
    const {result} = setup('?scope=included');
    await waitFor(() => expect(result.current.sel).toMatchObject({status: 'ready', scope: 'included', count: 0, awaitingFullText: 2}));
  });

  it('resolves to all, flagged, when screening is unconfigured, even if included is requested', async () => {
    fetchArticleScope.mockImplementation(async (_p: string, scope: string) =>
      scope === 'included' ? read('included', [], 'unconfigured') : read('all', ['a1']));
    const {result} = setup('?scope=included');
    await waitFor(() => expect(result.current.sel).toMatchObject({status: 'ready', scope: 'all', unconfigured: true}));
  });

  it.each(['?scope=external', '?scope=bogus', '?scope='])('falls back to the default for %s with no error', async (search) => {
    const {result} = setup(search);
    await waitFor(() => expect(result.current.sel).toMatchObject({status: 'ready', scope: 'included'}));
  });

  it('setScope writes ?scope= with replace and keeps other params', async () => {
    const {result} = setup('?tab=extraction');
    await waitFor(() => expect(result.current.sel.status).toBe('ready'));
    act(() => { if (result.current.sel.status === 'ready') result.current.sel.setScope('all'); });
    await waitFor(() => expect(result.current.loc.search).toBe('?tab=extraction&scope=all'));
  });

  it('a failed included read is an error whose showAll selects all', async () => {
    fetchArticleScope.mockImplementation(async (_p: string, scope: string) =>
      scope === 'included' ? {ok: false, error: new Error('boom')} : read('all', ['a1']));
    const {result} = setup();
    await waitFor(() => expect(result.current.sel).toMatchObject({status: 'error', canShowAll: true, forbidden: false}));
    act(() => { if (result.current.sel.status === 'error') result.current.sel.showAll(); });
    await waitFor(() => expect(result.current.sel).toMatchObject({status: 'ready', scope: 'all'}));
  });

  it('a 403 is an error that offers no Show all', async () => {
    fetchArticleScope.mockResolvedValue({ok: false, error: Object.assign(new Error('no'), {status: 403})});
    const {result} = setup();
    await waitFor(() => expect(result.current.sel).toMatchObject({status: 'error', forbidden: true, canShowAll: false}));
  });

  it('?scope=all ignores a failed included read', async () => {
    fetchArticleScope.mockImplementation(async (_p: string, scope: string) =>
      scope === 'included' ? {ok: false, error: new Error('boom')} : read('all', ['a1', 'a2']));
    const {result} = setup('?scope=all');
    await waitFor(() => expect(result.current.sel).toMatchObject({status: 'ready', scope: 'all', count: 2}));
  });
});
```

Rewrite `frontend/hooks/shared/useProjectArticlesQuery.test.tsx` (keep its `setup()`/`APP_STALE_TIME_MS` header, mock BOTH `@/services/articlesService` (`fetchProjectArticles`) and `@/services/articleScopeService` (`fetchArticleScope`)) with these cases: (a) *refetches the rows when it remounts with fresh cached data* (existing case, now `useProjectArticlesQuery('p1', 'all')`); (b) *intersects rows with the scope ids, in row order* (rows `a1,a2,a3`, ids `a3,a1` -> `['a1','a3']`); (c) *excludes a removed duplicate under all* (rows include `dup`, `all` ids do not -> absent); (d) *scope null fetches nothing and stays pending* (neither service called); (e) *a failed rows read and a failed scope read are each an error* (`result.current.error` is the service error); (f) *refetch re-reads both*; (g) the existing `useProjectWorklist('p1', 'all')` cases (maps `{id,title}`, untitled placeholder `t('qa','untitledArticle')`, `[]` while loading, failure -> `error` set only when no data) and `useProjectWorklist(undefined, null)` fetches nothing.

- [ ] **Step 2: Run to verify it fails**

Run: `cd "$WT" && npx vitest run frontend/lib/scope frontend/lib/query-keys/scope.test.ts frontend/hooks/shared`
Expected: module-not-found failures for the new files.

- [ ] **Step 3: Implement the leaf modules**

`frontend/lib/copy/scope.ts` (register in `index.ts` next to `aiBatch`: `import {scope} from './scope'` and add `scope,` to the `copy` object):

```ts
/** Copy for the review scope shared by Extraction, Quality, export and AI batches (roadmap spec §5.4). */
export const scope = {
  groupAria: 'Articles in scope',
  included: 'Included reports',
  all: 'All articles',
  reportCount: '{{n}} reports',
  reportCountOne: '1 report',
  exportableCount: '{{m}} with exportable results',
  loading: 'Loading the review scope',
  errorTitle: 'Could not load the review scope',
  errorBody: 'Which reports are included could not be read.',
  forbiddenBody: 'You do not have access to this project.',
  showAll: 'Show all articles',
  unconfiguredNote: 'Screening is not set up, so every article is shown.',
  unconfiguredLink: 'Set up screening',
  emptyTitle: 'No reports are included yet',
  emptyBody: 'Reports appear here once screening includes them.',
  emptyAwaiting: '{{n}} awaiting full text.',
  openIncluded: 'Open included reports',
} as const;
```

(Tasks 9 and 10 append their own keys to this file.)

`frontend/lib/query-keys/scope.ts`:

```ts
/**
 * TanStack Query keys for the review scope. Nested under `screeningKeys.project`
 * on purpose: every decision, arbitration, enrolment and import already
 * invalidates that prefix, so the scope refreshes with them (spec §5.4).
 */
import {screeningKeys} from './screening';
import type {ListScope} from '@/services/articleScopeService';

export const scopeKeys = {
  project: (projectId: string) => [...screeningKeys.project(projectId), 'scope'] as const,
  read: (projectId: string, scope: ListScope) => [...scopeKeys.project(projectId), 'read', scope] as const,
} as const;
```

Export it from `lib/query-keys/index.ts` (`export {scopeKeys} from './scope';`).

`frontend/services/articleScopeService.ts`:

```ts
/** The review-scope read (spec §5.3). Typed client, `ErrorResult`, no toasts. */
import {apiClient} from '@/integrations/api/client';
import {toResult, type ErrorResult} from '@/lib/error-utils';
import type {components} from '@/types/api/schema';

export type ArticleScopeRead = components['schemas']['ArticleScopeRead'];
/** The scopes the UI offers. `external` arrives with its own slice and is never requested here. */
export type ListScope = Exclude<ArticleScopeRead['scope'], 'external'>;

export function fetchArticleScope(projectId: string, scope: ListScope): Promise<ErrorResult<ArticleScopeRead>> {
  return toResult(
    () => apiClient<ArticleScopeRead>(
      `/api/v1/projects/${encodeURIComponent(projectId)}/articles/scope?scope=${scope}`),
    'articleScopeService.fetchArticleScope',
  );
}
```

`frontend/lib/scope/scopeParam.ts`:

```ts
import type {ListScope} from '@/services/articleScopeService';

export const SCOPE_PARAM = 'scope';
const LIST_SCOPES: readonly ListScope[] = ['included', 'all'];

/** The scope a URL names, or null: an unknown value (including `external`) means "no choice made". */
export function parseScopeParam(raw: string | null): ListScope | null {
  return LIST_SCOPES.find((s) => s === raw) ?? null;
}

export function withScopeParam(path: string, scope: ListScope): string {
  return `${path}${path.includes('?') ? '&' : '?'}${SCOPE_PARAM}=${scope}`;
}
```

`frontend/hooks/shared/useArticleScopeQuery.ts`:

```ts
import {useQuery} from '@tanstack/react-query';

import {scopeKeys} from '@/lib/query-keys/scope';
import {fetchArticleScope, type ArticleScopeRead, type ListScope} from '@/services/articleScopeService';

/** One cached scope read. Always refetched on mount: another reviewer's decision changes it. */
export function useArticleScopeQuery(projectId: string, scope: ListScope, {enabled = true}: {enabled?: boolean} = {}) {
  return useQuery<ArticleScopeRead, Error>({
    queryKey: scopeKeys.read(projectId, scope),
    enabled: enabled && !!projectId,
    refetchOnMount: 'always',
    queryFn: async () => {
      const result = await fetchArticleScope(projectId, scope);
      if (!result.ok) throw result.error;
      return result.data;
    },
  });
}
```

`frontend/hooks/shared/useScopeSelection.ts`:

```ts
/**
 * What a list in Extraction or Quality shows: `?scope=` + the included read,
 * resolved to one effective scope, or a loading/error state. Default (no or an
 * invalid `?scope=`): `included` when the resolver returns at least one id,
 * else `all`; unconfigured screening is always `all`.
 */
import {useSearchParams} from 'react-router';

import {useArticleScopeQuery} from '@/hooks/shared/useArticleScopeQuery';
import {parseScopeParam, SCOPE_PARAM} from '@/lib/scope/scopeParam';
import type {ListScope} from '@/services/articleScopeService';

export type ScopeSelection =
  | {status: 'loading'}
  | {status: 'error'; error: Error; forbidden: boolean; canShowAll: boolean; retry: () => void; showAll: () => void}
  | {
      status: 'ready';
      scope: ListScope;
      /** The scope the URL asked for, null when it named none. */
      requested: ListScope | null;
      unconfigured: boolean;
      count: number;
      awaitingFullText: number;
      setScope: (scope: ListScope) => void;
    };

export function useScopeSelection(projectId: string): ScopeSelection {
  const [params, setParams] = useSearchParams();
  const requested = parseScopeParam(params.get(SCOPE_PARAM));
  const included = useArticleScopeQuery(projectId, 'included');
  const unconfigured = included.data?.screening === 'unconfigured';
  const effective: ListScope | null =
    requested === 'all' || unconfigured
      ? 'all'
      : included.data === undefined
        ? null
        : (requested ?? (included.data.count > 0 ? 'included' : 'all'));
  const all = useArticleScopeQuery(projectId, 'all', {enabled: effective === 'all'});

  const setScope = (next: ListScope) =>
    setParams(
      (prev) => {
        const nextParams = new URLSearchParams(prev);
        nextParams.set(SCOPE_PARAM, next);
        return nextParams;
      },
      {replace: true},
    );
  const failed = (error: Error, retry: () => unknown, canShowAll: boolean): ScopeSelection => {
    const status = (error as {status?: number}).status;
    const forbidden = status === 403 || status === 404;
    return {
      status: 'error', error, forbidden, canShowAll: canShowAll && !forbidden,
      retry: () => void retry(), showAll: () => setScope('all'),
    };
  };

  if (effective === null) {
    return included.isError ? failed(included.error, included.refetch, true) : {status: 'loading'};
  }
  const read = effective === 'all' ? all : included;
  if (read.data === undefined) {
    return read.isError ? failed(read.error, read.refetch, effective !== 'all') : {status: 'loading'};
  }
  return {
    status: 'ready', scope: effective, requested, unconfigured,
    count: read.data.count, awaitingFullText: included.data?.awaiting_full_text ?? 0, setScope,
  };
}
```

- [ ] **Step 4: Rewrite the one loader**

`frontend/hooks/shared/useProjectArticlesQuery.ts`: replace the hook (keep the `WorklistItem`, `TO_WORKLIST` placeholder logic and `EMPTY_WORKLIST`):

```ts
/**
 * The project's article list for Extraction, Quality, the run screens and
 * export: the ONE loader. Rows are one cache entry (`articleKeys.byProject`);
 * the review scope is a second (`scopeKeys.read`); the list is their
 * intersection, in row order (`created_at` desc). `scope: null` means "not
 * resolved yet": nothing is fetched and `data` stays undefined.
 */
export function useProjectArticlesQuery(
  projectId: string,
  scope: ListScope | null,
  {enabled = true}: {enabled?: boolean} = {},
) {
  const rows = useQuery<ArticleListItem[], Error>({
    queryKey: articleKeys.byProject(projectId),
    enabled: enabled && !!projectId,
    // No article writer invalidated this key before `entry`; keep the remount refetch.
    refetchOnMount: 'always',
    queryFn: async () => {
      const result = await fetchProjectArticles(projectId);
      if (!result.ok) throw result.error;
      return result.data;
    },
  });
  const ids = useArticleScopeQuery(projectId, scope ?? 'all', {enabled: enabled && scope !== null});
  const inScope = ids.data ? new Set(ids.data.ids) : null;
  const data = rows.data && inScope ? rows.data.filter((a) => inScope.has(a.id)) : undefined;
  const isError = rows.isError || ids.isError;
  const isPending = data === undefined && !isError;
  return {
    data,
    isPending,
    isLoading: isPending && (rows.isFetching || ids.isFetching),
    isError,
    error: rows.error ?? ids.error,
    refetch: () => Promise.all([rows.refetch(), ...(scope === null ? [] : [ids.refetch()])]),
  };
}

export function useProjectWorklist(projectId: string | undefined, scope: ListScope | null) {
  const query = useProjectArticlesQuery(projectId ?? '', scope);
  return {
    worklist: query.data ? query.data.map(toWorklistItem) : EMPTY_WORKLIST,
    isLoading: query.isLoading,
    error: query.data === undefined ? query.error : null,
  };
}
```

(`toWorklistItem` is the old `TO_WORKLIST` row mapper turned into a function; the doc comment on `useProjectWorklist` keeps its "failed read resolves to an empty list" paragraph.)

Migrate the three existing callers so the tree compiles and behaves as before (minus removed duplicates): `ExtractionInterface.tsx` `useProjectArticlesQuery(projectId, 'all')`; `QualityAssessmentInterface.tsx` `useProjectWorklist(projectId, 'all')` and `useProjectArticlesQuery(projectId, 'all', {enabled: onDashboard})`; `useRunLifecycleScreen.ts` `useProjectWorklist(p.projectId, 'all')`. Each carries `// scope_ui: replaced by the selection in Task N` only if you need a marker; the final tasks delete these literals.

`frontend/test/helpers/scopeMocks.ts`:

```ts
import {vi} from 'vitest';

import type {ListScope} from '@/services/articleScopeService';

/**
 * A `vi.mock('@/services/articleScopeService', ...)` factory answering every
 * scope with `ids`. Default `unconfigured` screening resolves to `all`, the
 * list the old loaders showed.
 */
export function scopeServiceMock(ids: string[], screening: 'configured' | 'unconfigured' = 'unconfigured') {
  return {
    fetchArticleScope: vi.fn(async (_projectId: string, scope: ListScope) => ({
      ok: true as const,
      data: {scope, ids, count: ids.length, screening, awaiting_full_text: 0},
    })),
  };
}
```

- [ ] **Step 5: Fix every test that now reaches the scope read**

Run: `cd "$WT" && grep -rln "fetchProjectArticles\|useProjectWorklist\|useProjectArticlesQuery\|WORKLIST_ARTICLES" frontend --include=*.ts --include=*.tsx | grep -v "^frontend/hooks/shared/useProjectArticlesQuery"`. For each test file add the `scopeServiceMock` line from Global Constraints with the ids its articles use (for `frontend/test/helpers/runScreenFixtures.ts` use `WORKLIST_ARTICLES.map((a) => a.id)` and export a `mockScopeForRunScreens()` helper there so the nine run-screen suites share one line). Component tests that mock `useProjectWorklist`/`useProjectArticlesQuery` directly need no change.

- [ ] **Step 6: Verify**

Run:
```bash
cd "$WT" && npx vitest run frontend/lib frontend/hooks frontend/test frontend/components/extraction frontend/components/hitl frontend/components/quality
npm run typecheck && npm run lint
npx knip --no-tag-hints && npx knip --production --no-tag-hints
python3 scripts/fitness/check_copy_keys.py && python3 scripts/fitness/check_react_query_keys.py
```
Expected: all pass, zero knip findings. `scopeKeys`/`useScopeSelection`/`withScopeParam` are test-only until Tasks 5 to 8 import them: if the production-mode knip flags them, defer the knip run to the end of Task 5 and note it in the commit body.

- [ ] **Step 7: Commit**

```bash
git -C "$WT" add frontend
git -C "$WT" commit -m "feat(scope): one scoped article loader, scope keys and the scope selection hook"
```

---

### Task 5: `ScopeSelector`, `ScopedView` and the export preview hook

seat: frontend. Depends on: Tasks 3, 4. Overlaps: `copy/scope.ts` (Task 4), `types/extraction-export.ts` and `extractionExportService.ts` (Task 9).

**Files:**
- Create: `frontend/components/scope/ScopeSelector.tsx`, `frontend/components/scope/ScopedView.tsx`
- Create: `frontend/components/scope/__tests__/ScopedView.test.tsx`, `frontend/components/scope/__tests__/ScopedView.reopen.test.tsx`
- Create: `frontend/hooks/extraction/useExportPreview.ts`
- Modify: `frontend/services/extractionExportService.ts` (`previewExport`), `frontend/types/extraction-export.ts` (preview types from the schema), `frontend/lib/query-keys/scope.ts` (`exportPreview`), `frontend/lib/copy/scope.ts`

- [ ] **Step 1: Write the failing tests**

`frontend/components/scope/__tests__/ScopedView.test.tsx`:

```tsx
import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {MemoryRouter} from 'react-router';
import {beforeEach, describe, expect, it, vi} from 'vitest';

const m = vi.hoisted(() => ({isManager: true, preview: vi.fn()}));
vi.mock('@/hooks/useProjectMemberRole', () => ({
  useProjectMemberRole: () => ({role: 'manager', isManager: m.isManager, loading: false}),
}));
vi.mock('@/hooks/extraction/useExportPreview', () => ({useExportPreview: (...a: unknown[]) => m.preview(...a)}));

import {ScopedView} from '@/components/scope/ScopedView';
import {t} from '@/lib/copy';
import type {ScopeSelection} from '@/hooks/shared/useScopeSelection';

const setScope = vi.fn();
const ready = (over: Partial<Extract<ScopeSelection, {status: 'ready'}>> = {}): ScopeSelection => ({
  status: 'ready', scope: 'included', requested: null, unconfigured: false, count: 2, awaitingFullText: 0, setScope, ...over,
});
const view = (selection: ScopeSelection, templateId?: string) =>
  render(
    <MemoryRouter>
      <ScopedView projectId="p1" selection={selection} templateId={templateId}>
        {(scope) => <div data-testid="child">{scope}</div>}
      </ScopedView>
    </MemoryRouter>,
  );

beforeEach(() => {
  vi.clearAllMocks();
  m.isManager = true;
  m.preview.mockReturnValue({data: undefined, isPending: true, isError: false});
});

describe('ScopedView states', () => {
  it('shows a skeleton, never the children, while the scope loads', () => {
    view({status: 'loading'});
    expect(screen.getByRole('status', {name: t('scope', 'loading')})).toBeInTheDocument();
    expect(screen.queryByTestId('child')).toBeNull();
  });

  it('shows an error with Retry and Show all articles', async () => {
    const retry = vi.fn(); const showAll = vi.fn();
    view({status: 'error', error: new Error('x'), forbidden: false, canShowAll: true, retry, showAll});
    await userEvent.click(screen.getByRole('button', {name: t('patterns', 'errorTryAgain')}));
    await userEvent.click(screen.getByRole('button', {name: t('scope', 'showAll')}));
    expect(retry).toHaveBeenCalledTimes(1);
    expect(showAll).toHaveBeenCalledTimes(1);
  });

  it('a 403 names no way around it', () => {
    view({status: 'error', error: new Error('x'), forbidden: true, canShowAll: false, retry: vi.fn(), showAll: vi.fn()});
    expect(screen.getByText(t('scope', 'forbiddenBody'))).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: t('scope', 'showAll')})).toBeNull();
  });

  it('unconfigured screening: note, a manager link, Included disabled', () => {
    view(ready({scope: 'all', unconfigured: true}));
    expect(screen.getByText(t('scope', 'unconfiguredNote'))).toBeInTheDocument();
    expect(screen.getByRole('link', {name: t('scope', 'unconfiguredLink')}))
      .toHaveAttribute('href', '/projects/p1?tab=screening&screeningTab=settings');
    expect(screen.getByRole('radio', {name: t('scope', 'included')})).toBeDisabled();
  });

  it('unconfigured screening: a non-manager sees the note without the link', () => {
    m.isManager = false;
    view(ready({scope: 'all', unconfigured: true}));
    expect(screen.getByText(t('scope', 'unconfiguredNote'))).toBeInTheDocument();
    expect(screen.queryByRole('link', {name: t('scope', 'unconfiguredLink')})).toBeNull();
  });

  it('an empty included set explains itself, counts reports awaiting full text and offers All articles', async () => {
    view(ready({count: 0, awaitingFullText: 3}));
    expect(screen.getByText(t('scope', 'emptyTitle'))).toBeInTheDocument();
    expect(screen.getByText(t('scope', 'emptyAwaiting').replace('{{n}}', '3'))).toBeInTheDocument();
    expect(screen.queryByTestId('child')).toBeNull();
    await userEvent.click(screen.getByRole('button', {name: t('scope', 'showAll')}));
    expect(setScope).toHaveBeenCalledWith('all');
  });

  it('an empty all set renders the child (its own empty state)', () => {
    view(ready({scope: 'all', count: 0}));
    expect(screen.getByTestId('child')).toHaveTextContent('all');
  });
});

describe('ScopedView ready', () => {
  it('shows the count and the exportable figure, and changes the scope', async () => {
    m.preview.mockReturnValue({data: {exportable_count: 1, resolved_count: 2, omitted: []}, isPending: false, isError: false});
    view(ready(), 'tpl-1');
    expect(screen.getByText(/2 reports/)).toHaveTextContent('1 with exportable results');
    expect(m.preview).toHaveBeenCalledWith('p1', {template_id: 'tpl-1', mode: 'consensus', scope: 'included', article_ids: []});
    await userEvent.click(screen.getByRole('radio', {name: t('scope', 'all')}));
    expect(setScope).toHaveBeenCalledWith('all');
  });

  it('a failed preview hides the figure and keeps the list', () => {
    m.preview.mockReturnValue({data: undefined, isPending: false, isError: true});
    view(ready(), 'tpl-1');
    expect(screen.getByText(/2 reports/)).not.toHaveTextContent('exportable');
    expect(screen.getByTestId('child')).toBeInTheDocument();
  });

  it('without a template there is no preview call', () => {
    view(ready());
    expect(m.preview).toHaveBeenCalledWith('p1', null);
  });
});
```

`frontend/components/scope/__tests__/ScopedView.reopen.test.tsx`: renders `ScopedView` driven by the REAL `useScopeSelection` and `useProjectArticlesQuery` with `@/services/articlesService.fetchProjectArticles` returning rows `a1,a2,a3` and `@/services/articleScopeService.fetchArticleScope` backed by a mutable `ids` object (`included: ['a1','a2']`, `all: ['a1','a2','a3']`), a child `function Names() { const {scope} = ...; const q = useProjectArticlesQuery('p1', scope); return <ul>{q.data?.map(a => <li key={a.id}>{a.id}</li>)}</ul> }`. Test *reopening an inclusion changes the list and All articles still reaches the report*: assert `a1,a2` listed; set `ids.included = ['a1']`, `await client.invalidateQueries({queryKey: scopeKeys.project('p1')})` -> list is `a1`; click the **All articles** radio -> `a1,a2,a3`.

- [ ] **Step 2: Run to verify it fails**

Run: `cd "$WT" && npx vitest run frontend/components/scope`
Expected: module-not-found for `ScopedView`.

- [ ] **Step 3: Implement**

`frontend/lib/query-keys/scope.ts` adds `exportPreview: (projectId: string, request: unknown) => [...scopeKeys.project(projectId), 'export-preview', request] as const`.

`frontend/types/extraction-export.ts` adds (leave the existing `article_scope` for Task 9):

```ts
import type {components} from '@/types/api/schema';
export type ExtractionExportPreviewRequest = components['schemas']['ExtractionExportPreviewRequest'];
export type ExtractionExportPreview = components['schemas']['ExtractionExportPreviewRead'];
export type ExportOmitReason = components['schemas']['ExportOmittedRead']['reason'];
```

`extractionExportService.ts` adds:

```ts
export function previewExport(
  projectId: string,
  request: ExtractionExportPreviewRequest,
): Promise<ErrorResult<ExtractionExportPreview>> {
  return toResult(
    () => apiClient<ExtractionExportPreview>(`${endpointBase(projectId)}/preview`, {method: 'POST', body: request}),
    'extractionExportService.previewExport',
  );
}
```

`frontend/hooks/extraction/useExportPreview.ts`:

```ts
import {useQuery} from '@tanstack/react-query';

import {scopeKeys} from '@/lib/query-keys/scope';
import {previewExport} from '@/services/extractionExportService';
import type {ExtractionExportPreview, ExtractionExportPreviewRequest} from '@/types/extraction-export';

/** What an export would include for `request`; null disables it. Always refetched: finalized runs change it. */
export function useExportPreview(projectId: string, request: ExtractionExportPreviewRequest | null) {
  return useQuery<ExtractionExportPreview, Error>({
    queryKey: scopeKeys.exportPreview(projectId, request),
    enabled: request !== null && !!projectId,
    staleTime: 0,
    refetchOnMount: 'always',
    queryFn: async () => {
      const result = await previewExport(projectId, request as ExtractionExportPreviewRequest);
      if (!result.ok) throw result.error;
      return result.data;
    },
  });
}
```

`ScopeSelector.tsx`:

```tsx
import {ToggleGroup, ToggleGroupItem} from '@/components/ui/toggle-group';
import {t} from '@/lib/copy';
import type {ListScope} from '@/services/articleScopeService';

interface ScopeSelectorProps {
  value: ListScope;
  onChange: (scope: ListScope) => void;
  /** Included needs screening to be set up; the reason is the note beside the control. */
  includedDisabled?: boolean;
  describedBy?: string;
}

/** Included reports · All articles. The third option, Externally selected, arrives with its own slice. */
export function ScopeSelector({value, onChange, includedDisabled = false, describedBy}: ScopeSelectorProps) {
  return (
    <ToggleGroup
      type="single"
      value={value}
      aria-label={t('scope', 'groupAria')}
      aria-describedby={describedBy}
      onValueChange={(next) => {
        if (next === 'included' || next === 'all') onChange(next);
      }}
    >
      <ToggleGroupItem value="included" disabled={includedDisabled}>{t('scope', 'included')}</ToggleGroupItem>
      <ToggleGroupItem value="all">{t('scope', 'all')}</ToggleGroupItem>
    </ToggleGroup>
  );
}
```

(Radix `ToggleGroup type="single"` exposes `role="radio"` items; if the installed version renders `button` with `aria-pressed`, adjust the two `getByRole('radio')` queries in the tests to match what the primitive renders.)

`ScopedView.tsx`:

```tsx
import {Link} from 'react-router';
import type {ReactNode} from 'react';

import {ScopeSelector} from '@/components/scope/ScopeSelector';
import {ErrorState} from '@/components/patterns/ErrorState';
import {Button} from '@/components/ui/button';
import {Skeleton} from '@/components/ui/skeleton';
import {useExportPreview} from '@/hooks/extraction/useExportPreview';
import type {ScopeSelection} from '@/hooks/shared/useScopeSelection';
import {useProjectMemberRole} from '@/hooks/useProjectMemberRole';
import {t} from '@/lib/copy';
import type {ListScope} from '@/services/articleScopeService';

type Ready = Extract<ScopeSelection, {status: 'ready'}>;

interface ScopedViewProps {
  projectId: string;
  selection: ScopeSelection;
  /** The tool whose exportable results the count line reports; omit to hide that figure. */
  templateId?: string;
  children: (scope: ListScope) => ReactNode;
}

function ScopeBar({projectId, selection, templateId, isManager}: {projectId: string; selection: Ready; templateId?: string; isManager: boolean}) {
  const preview = useExportPreview(
    projectId,
    templateId ? {template_id: templateId, mode: 'consensus', scope: selection.scope, article_ids: []} : null,
  );
  const count = selection.count === 1
    ? t('scope', 'reportCountOne')
    : t('scope', 'reportCount').replace('{{n}}', String(selection.count));
  const exportable = preview.data
    ? ` · ${t('scope', 'exportableCount').replace('{{m}}', String(preview.data.exportable_count))}`
    : '';
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-2 py-1">
      <ScopeSelector
        value={selection.scope}
        onChange={selection.setScope}
        includedDisabled={selection.unconfigured}
        describedBy={selection.unconfigured ? 'scope-note' : undefined}
      />
      <span className="text-[12px] tabular-nums text-muted-foreground">{`${count}${exportable}`}</span>
      {selection.unconfigured && (
        <span id="scope-note" className="text-[12px] text-muted-foreground">
          {t('scope', 'unconfiguredNote')}{' '}
          {isManager && (
            <Link className="underline" to={`/projects/${projectId}?tab=screening&screeningTab=settings`}>
              {t('scope', 'unconfiguredLink')}
            </Link>
          )}
        </span>
      )}
    </div>
  );
}

export function ScopedView({projectId, selection, templateId, children}: ScopedViewProps) {
  const {isManager} = useProjectMemberRole(projectId);
  if (selection.status === 'loading') {
    return (
      <div role="status" aria-busy="true" aria-label={t('scope', 'loading')} className="space-y-2 p-2">
        <Skeleton className="h-6 w-72" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }
  if (selection.status === 'error') {
    return (
      <div className="flex flex-col items-center">
        <ErrorState
          title={t('scope', 'errorTitle')}
          message={selection.forbidden ? t('scope', 'forbiddenBody') : t('scope', 'errorBody')}
          onRetry={selection.retry}
        />
        {selection.canShowAll && (
          <Button variant="link" onClick={selection.showAll}>{t('scope', 'showAll')}</Button>
        )}
      </div>
    );
  }
  const empty = selection.scope === 'included' && selection.count === 0;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <ScopeBar projectId={projectId} selection={selection} templateId={templateId} isManager={isManager} />
      {empty ? (
        <div className="flex flex-col items-center gap-2 px-4 py-16 text-center">
          <h3 className="text-[15px] font-medium">{t('scope', 'emptyTitle')}</h3>
          <p className="max-w-sm text-[13px] text-muted-foreground">{t('scope', 'emptyBody')}</p>
          {selection.awaitingFullText > 0 && (
            <p className="text-[13px] text-muted-foreground">
              {t('scope', 'emptyAwaiting').replace('{{n}}', String(selection.awaitingFullText))}
            </p>
          )}
          <Button variant="outline" onClick={() => selection.setScope('all')}>{t('scope', 'showAll')}</Button>
        </div>
      ) : (
        children(selection.scope)
      )}
    </div>
  );
}
```

- [ ] **Step 4: Verify**

Run:
```bash
cd "$WT" && npx vitest run frontend/components/scope frontend/hooks frontend/lib
npm run typecheck && npm run lint
npx knip --no-tag-hints && npx knip --production --no-tag-hints
python3 scripts/fitness/check_copy_keys.py && python3 scripts/fitness/check_ui_primitives.py
```
Expected: pass. `ScopedView` is production-unused until Task 6; if production knip flags it, run the production pass at the end of Task 6 and keep this commit's body honest about it.

- [ ] **Step 5: Commit**

```bash
git -C "$WT" add frontend
git -C "$WT" commit -m "feat(scope): scope selector and the loading, error, unconfigured and empty states"
```

---

### Task 6: Extraction: scoped worklist and dashboard; delete `loadExtractionTableArticles`

seat: frontend. Depends on: Tasks 4, 5. Overlaps: `ExtractionInterface.tsx` with Task 9; `ArticleExtractionTable.tsx` with Task 10.

**Files:**
- Modify: `frontend/components/extraction/ExtractionInterface.tsx`, `frontend/components/extraction/ArticleExtractionTable.tsx`
- Modify: `frontend/services/articlesService.ts` (DELETE `loadExtractionTableArticles` and `ArticleTableRow`), `frontend/test/services/articlesService.test.ts` (drop its row from the table of loaders)
- Modify: `frontend/components/extraction/ArticleExtractionTable.test.tsx`, `frontend/test/components/ExtractionInterface.progressStates.test.tsx`, `frontend/test/components/ExtractionInterface.gear.test.tsx`, `frontend/test/components/ExtractionInterface.templateSwitch.test.tsx`
- Modify: `frontend/lib/copy/extraction.ts` (delete `tableErrorLoadArticles` if unused after this and Task 7)

- [ ] **Step 1: Write the failing tests**

In `ArticleExtractionTable.test.tsx`: replace the `loadExtractionTableArticles` mock by

```ts
vi.mock('@/services/articlesService', () => ({
  fetchProjectArticles: (...args: unknown[]) => loadSpy(...args),
}));
vi.mock('@/services/articleScopeService', async () =>
  (await import('@/test/helpers/scopeMocks')).scopeServiceMock(['a1']));
```

(`renderTable` gains `scope="all"` on the component). Then add:

```tsx
describe('ArticleExtractionTable → scope', () => {
  const row = (id: string) => ({id, title: `Article ${id}`, authors: [], publication_year: 2020, created_at: '2020-01-01T00:00:00Z'});

  it('lists only the reports of the scope, so the eight-report project shows its two inclusions', async () => {
    structure.isLoading = false;
    loadSpy.mockResolvedValue({ok: true, data: ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8'].map(row)});
    scopeIds.current = ['a1', 'a2'];
    renderTable();
    expect(await screen.findByTestId('extraction-row-a1')).toBeInTheDocument();
    expect(screen.getByTestId('extraction-row-a2')).toBeInTheDocument();
    expect(screen.queryByTestId('extraction-row-a3')).toBeNull();
  });

  it('shows a skeleton, not an empty list, while the rows load', async () => {
    structure.isLoading = false;
    loadSpy.mockReturnValue(new Promise(() => {}));
    renderTable();
    expect(await screen.findByTestId('extraction-table-skeleton')).toBeInTheDocument();
  });

  it('a failed read shows the error with Retry, and Retry reads again', async () => {
    structure.isLoading = false;
    loadSpy.mockResolvedValueOnce({ok: false, error: new Error('down')});
    renderTable();
    await userEvent.click(await screen.findByRole('button', {name: 'errorTryAgain'}));
    expect(loadSpy).toHaveBeenCalledTimes(2);
  });

  it('row links carry the effective scope to the run screen', async () => {
    structure.isLoading = false;
    renderTable();
    await userEvent.click(await screen.findByRole('button', {name: 'tableOpenRowAria'}));
    expect(probePath()).toMatch(/\?scope=all$/);
  });
});
```

(`scopeIds` is a `vi.hoisted` `{current: string[]}` the mock factory reads: use `scopeServiceMock` only if you do not need per-test ids; here write the factory inline so it reads `scopeIds.current`. `extraction-table-skeleton` and `errorTryAgain` are whatever the table already renders/echoes through the mocked `t`: reuse its existing loading and error markup and test ids; add `data-testid="extraction-table-skeleton"` to the loading skeleton if absent. `probePath` mirrors the `LocationProbe` pattern in `HITLArticleTable.test.tsx`.)

In `ExtractionInterface.progressStates.test.tsx`: replace the `fetchProjectArticles` module mock's partner with an inline scope mock reading `m.scopeIds` (hoisted `vi.fn(() => ['a1', 'a2'])`) and add:

```tsx
it('counts only in-scope articles in the dashboard denominator and numerator', async () => {
  m.scopeIds.mockReturnValue(['a1']);                         // rows a1,a2; values for a1,a2
  const view = renderInterface();
  expect(await view.findByText(ARTICLES)).toBeInTheDocument();
  await waitFor(() => expect(stat(ARTICLES)).toBe('1'));
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd "$WT" && npx vitest run frontend/components/extraction/ArticleExtractionTable.test.tsx frontend/test/components/ExtractionInterface.progressStates.test.tsx`
Expected: failures (`scope` prop unknown, old loader imported, counts not scoped).

- [ ] **Step 3: Implement**

`ExtractionInterface.tsx`:
1. `const selection = useScopeSelection(projectId); const listScope = selection.status === 'ready' ? selection.scope : null; const articlesQuery = useProjectArticlesQuery(projectId, listScope);` (replaces the `'all'` literal from Task 4; `articles` stays `articlesQuery.data ?? []`).
2. `extractionStats` counts started on the scoped list: `extractionsStarted: articles.filter((a) => progress.valuesByArticle.has(a.id)).length` instead of `progress.valuesByArticle.size`.
3. In `renderTabContent`, wrap the worklist and dashboard cases: `case 'extraction': return activeTemplate ? <ScopedView projectId={projectId} selection={selection} templateId={activeTemplate.id}>{(scope) => <ArticleExtractionTable projectId={projectId} templateId={activeTemplate.id} scope={scope} toolbarActions={…unchanged…} />}</ScopedView> : …` and `case 'dashboard': return activeTemplate ? <ScopedView … templateId={activeTemplate.id}>{() => renderDashboard()}</ScopedView> : renderDashboard();` (the no-template branch keeps showing the configure card; `renderDashboard` already returns its own skeleton/error and now reads the scoped `articlesQuery`). `configuration` is NOT wrapped.

`ArticleExtractionTable.tsx`: add prop `scope: ListScope`; delete `loadExtractionTableArticles` import, the `articles`/`loading`/`error` `useState`s, `loadArticles`, `loadArticlesRef`, `lastPathRef` and BOTH effects that call them (initial load and "auto-refresh when returning"); add

```tsx
const articlesQuery = useProjectArticlesQuery(projectId, scope);
const articles: ArticleWithExtraction[] = (articlesQuery.data ?? []).map((a) => ({
  ...a, title: a.title ?? t('qa', 'untitledArticle'), isLoading: false,
}));
const loading = articlesQuery.isPending;
const error = articlesQuery.isError ? articlesQuery.error?.message ?? '' : null;
// Progress is re-read when the table mounts (returning from a run screen remounts it), as the old load did.
useEffect(() => {
  void queryClient.invalidateQueries({queryKey: articleExtractionValuesKeys.all});
}, [projectId, templateId, queryClient]);
```

wire the existing error block's retry to `articlesQuery.refetch()` and drop its `toast.error(...)`; row navigation uses `withScopeParam(<existing href>, scope)`. Pass `scope` into `BatchSelectionBar` in Task 10, not here.

`articlesService.ts`: delete `loadExtractionTableArticles`, `ArticleTableRow` and the section header comment above them; `selectAllProjectArticles` stays (used by `fetchProjectArticles`). Update `frontend/test/services/articlesService.test.ts` (its `['loadExtractionTableArticles', …]` row). Update the stale comment in `frontend/types/article.ts` that names `HITLArticleTable`'s consumption. Delete `tableErrorLoadArticles` from `lib/copy/extraction.ts` only if `grep -rn tableErrorLoadArticles frontend` shows no remaining use after Task 7; otherwise leave it for Task 7.

- [ ] **Step 4: Verify**

Run:
```bash
cd "$WT" && npx vitest run frontend/components/extraction frontend/test/components frontend/test/services frontend/components/scope
npm run typecheck && npm run lint
npx knip --no-tag-hints && npx knip --production --no-tag-hints
python3 scripts/fitness/check_copy_keys.py && python3 scripts/fitness/check_frontend_data_path.py
```
Expected: pass; knip zero (the `loadExtractionTableArticles` export is gone); the data-path baseline does not grow.

- [ ] **Step 5: Commit**

```bash
git -C "$WT" add frontend
git -C "$WT" commit -m "feat(extraction): scope the worklist and dashboard and drop the private article loader"
```

---

### Task 7: Quality: scoped assessment, dashboard and export ids; delete `HITLArticleTable`'s fetch

seat: frontend. Depends on: Tasks 5, 6. Overlaps: `HITLArticleTable.tsx` with Task 10; `QualityAssessmentInterface.tsx` with Tasks 8 and 9.

**Files:**
- Modify: `frontend/components/hitl/HITLArticleTable.tsx`, `frontend/components/quality/QualityAssessmentInterface.tsx`
- Modify: `frontend/components/hitl/HITLArticleTable.test.tsx`, `frontend/test/QualityAssessmentInterface.test.tsx`
- Modify: `frontend/lib/copy/extraction.ts` (delete `tableErrorLoadArticles` if now unused)

- [ ] **Step 1: Write the failing tests**

`HITLArticleTable.test.tsx`: add `vi.mock('@/services/articleScopeService', () => ({fetchArticleScope: async (_p: string, scope: string) => ({ok: true, data: {scope, ids: scopeIds.current, count: scopeIds.current.length, screening: 'unconfigured', awaiting_full_text: 0}})}))` with hoisted `scopeIds = {current: ['a-new', 'a-wip', 'a-done']}`; pass `scope="all"` in `renderTable`; add:

```tsx
describe('HITLArticleTable scope', () => {
  it('lists only the reports of the scope', async () => {
    scopeIds.current = ['a-wip', 'a-done'];
    renderTable();
    expect(await openControl('Half done')).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: 'Open assessment for Fresh article'})).toBeNull();
  });

  it('shows a skeleton while the rows load and an error with Retry when they fail', async () => {
    articleList.fail = true;                       // the fetchProjectArticles mock returns {ok: false, error}
    renderTable();
    await userEvent.click(await screen.findByRole('button', {name: t('patterns', 'errorTryAgain')}));
    articleList.fail = false;
    expect(await openControl('Half done')).toBeInTheDocument();
  });

  it('row links carry the effective scope', async () => {
    const user = userEvent.setup();
    renderTable();
    await user.click(await openControl('Half done'));
    await waitFor(() => expect(screen.getByTestId('probe-pathname')).toHaveTextContent('/qa/a-wip/t1'));
    // rowActionHref receives the plain path; the table appends ?scope=… before navigating
    expect(screen.getByTestId('probe-search')).toHaveTextContent('?scope=all');
  });
});
```

(add a `probe-search` `<div data-testid="probe-search">{useLocation().search}</div>` to `LocationProbe`, and `articleList.fail` to the hoisted state and the `fetchProjectArticles` mock.)

`QualityAssessmentInterface.test.tsx`: add *dashboard figures count only in-scope articles*: scope ids `['a1','a2']`, rows `a1,a2,a3`, `valuesByArticle` keys `a1,a9` -> total `2`, started `1`, progress `50%`. Follow that file's existing mock block for `useCallerArticleProgress`/templates; render with `?qaTab=dashboard`.

- [ ] **Step 2: Run to verify it fails**

Run: `cd "$WT" && npx vitest run frontend/components/hitl/HITLArticleTable.test.tsx frontend/test/QualityAssessmentInterface.test.tsx`
Expected: failures (`scope` prop unused, private fetch still in place).

- [ ] **Step 3: Implement**

`HITLArticleTable.tsx`: add prop `scope: ListScope`; delete the `fetchProjectArticles` import, `articles`/`loading`/`error` state, the render-phase `prevQueryKey` reset block and the fetch `useEffect`; add

```tsx
const articlesQuery = useProjectArticlesQuery(projectId, scope);
const articles: Article[] = articlesQuery.data ?? [];
const loading = articlesQuery.isPending;
const error = articlesQuery.isError ? articlesQuery.error?.message ?? '' : null;
```

(the existing skeleton/error/empty branches keep reading `loading`/`error`/`articles`; replace their retry with `articlesQuery.refetch()`; drop the `toast.error(...)` call). Both `navigate(rowActionHref(article.id, templateId))` calls (rows ~605 and ~715) become `navigate(withScopeParam(rowActionHref(article.id, templateId), scope))`. `type Article = ArticleListItem` stays.

`QualityAssessmentInterface.tsx`:
1. `const selection = useScopeSelection(projectId); const listScope = selection.status === 'ready' ? selection.scope : null;`
2. Replace `useProjectWorklist(projectId, 'all')` with `const scoped = useProjectArticlesQuery(projectId, listScope); const exportIds = (scoped.data ?? []).map((a) => a.id);` and use `exportIds` for `currentListIds` and the export button's `disabled={exportIds.length === 0}` (Task 9 adds the `scope` prop).
3. Dashboard: `const dashboardArticles = useProjectArticlesQuery(projectId, listScope, {enabled: onDashboard});`, `totalArticles = dashboardArticles.data?.length ?? 0`, and `assessmentsStarted = (dashboardArticles.data ?? []).filter((a) => progress.valuesByArticle.has(a.id)).length`.
4. Wrap: the `dashboard` branch body in `<ScopedView projectId={projectId} selection={selection} templateId={activeTemplate?.id}>{() => (…existing grid/skeleton/error…)}</ScopedView>` (the existing `progress`/`dashboardArticles` loading and error branches stay inside); the assessment table in `<ScopedView … templateId={activeTemplate.id}>{(scope) => <HITLArticleTable … scope={scope} …/>}</ScopedView>`. `configuration` is not wrapped.
5. Delete `useProjectWorklist` from this file's imports.

Delete `tableErrorLoadArticles` from `lib/copy/extraction.ts` if `grep -rn tableErrorLoadArticles frontend` is empty.

- [ ] **Step 4: Verify**

Run:
```bash
cd "$WT" && npx vitest run frontend/components/hitl frontend/components/quality frontend/test/QualityAssessmentInterface.test.tsx frontend/components/scope
npm run typecheck && npm run lint
npx knip --no-tag-hints && npx knip --production --no-tag-hints
python3 scripts/fitness/check_copy_keys.py
```
Expected: pass, zero knip findings.

- [ ] **Step 5: Commit**

```bash
git -C "$WT" add frontend
git -C "$WT" commit -m "feat(quality): scope the assessment list and dashboard and drop the private article fetch"
```

---

### Task 8: Run screens: scoped worklist and next-article; scope becomes required

seat: frontend. Depends on: Tasks 6, 7. Overlaps: `useProjectArticlesQuery.ts` with Task 4.

**Files:**
- Modify: `frontend/hooks/runs/useRunLifecycleScreen.ts` (`useRunWorklist`)
- Modify: `frontend/hooks/shared/useProjectArticlesQuery.ts` (drop nothing functionally; confirm no caller passes a literal)
- Modify: `frontend/test/useRunLifecycleScreen.test.tsx`, `frontend/test/ExtractionFullScreen.nextArticle.test.tsx`, `frontend/test/QualityAssessmentFullScreen.navigation.test.tsx`
- Create: `frontend/test/hooks/useRunWorklist.scope.test.tsx`

- [ ] **Step 1: Write the failing test**

`frontend/test/hooks/useRunWorklist.scope.test.tsx` (mock `@/services/articlesService.fetchProjectArticles` -> rows `a1,a2,a3`, and `@/services/articleScopeService` with a mutable `ids` and `screening: 'configured'`; wrap in `QueryClientProvider` + `MemoryRouter` with a `LocationProbe`):

```tsx
function setup(search: string, articleId = 'a1') {
  return renderHook(
    () => ({
      wl: useRunWorklist({kind: 'extraction', projectId: 'p1', articleId, articleRoute: (id) => `/projects/p1/extraction/${id}`}),
      loc: useLocation(),
    }),
    {wrapper: makeWrapper(`/projects/p1/extraction/${articleId}${search}`)},
  );
}

it('pages through the scoped list only', async () => {
  ids.included = ['a1', 'a3'];
  const {result} = setup('?scope=included');
  await waitFor(() => expect(result.current.wl.articles.map((a) => a.id)).toEqual(['a1', 'a3']));
});

it('next article skips a report outside the scope and keeps ?scope= in the URL', async () => {
  ids.included = ['a1', 'a3'];
  const {result} = setup('?scope=included');
  await waitFor(() => expect(result.current.wl.articles).toHaveLength(2));
  act(() => result.current.wl.goToNextArticle());
  expect(result.current.loc.pathname + result.current.loc.search).toBe('/projects/p1/extraction/a3?scope=included');
});

it('end of queue exits to the project tab and keeps an explicit scope', async () => {
  ids.included = ['a1'];
  const {result} = setup('?scope=included');
  await waitFor(() => expect(result.current.wl.articles).toHaveLength(1));
  expect(result.current.wl.exitRoute).toBe('/projects/p1?tab=extraction&scope=included');
});

it('without ?scope= the default rule applies and the URL gains no param', async () => {
  ids.included = [];                      // configured, empty -> all
  const {result} = setup('');
  await waitFor(() => expect(result.current.wl.articles).toHaveLength(3));
  expect(result.current.wl.exitRoute).toBe('/projects/p1?tab=extraction');
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd "$WT" && npx vitest run frontend/test/hooks/useRunWorklist.scope.test.tsx`
Expected: failures (worklist still unscoped, routes carry no scope).

- [ ] **Step 3: Implement**

In `useRunWorklist` (`useRunLifecycleScreen.ts`):

```ts
  const selection = useScopeSelection(p.projectId ?? '');
  const listScope = selection.status === 'ready' ? selection.scope : null;
  const requested = selection.status === 'ready' ? selection.requested : parseScopeParam(searchParams.get(SCOPE_PARAM));
  const { worklist, isLoading, error } = useProjectWorklist(p.projectId, listScope);
  const keep = (path: string) => (requested ? withScopeParam(path, requested) : path);
  const exitRoute = keep(`/projects/${p.projectId}?tab=${runScreenSpec(p.kind).projectTab}`);
  …
    goToArticle: (articleId: string) => navigate(keep(p.articleRoute(articleId))),
    goToNextArticle: () => {
      const nextId = nextArticleTarget(worklist, currentId);
      navigate(nextId ? keep(p.articleRoute(nextId)) : exitRoute);
    },
```

(`const [searchParams] = useSearchParams();` at the top; `isLoading` also folds `selection.status === 'loading'`.) The `'all'` literal added in Task 4 is gone. No other `useProjectArticlesQuery`/`useProjectWorklist` caller may pass a literal: `grep -rn "useProjectWorklist(\|useProjectArticlesQuery(" frontend --include=*.ts --include=*.tsx | grep -v test` shows only `listScope`/`scope` arguments.

Update the three existing suites' scope mocks (they already got `scopeServiceMock` in Task 4; add `MemoryRouter` search handling only where a test asserts a route string: those routes gain no param when the URL had none).

- [ ] **Step 4: Verify**

Run:
```bash
cd "$WT" && npx vitest run frontend/test frontend/hooks/runs frontend/hooks/shared
npm run typecheck && npm run lint
npx knip --no-tag-hints && npx knip --production --no-tag-hints
```
Expected: pass, zero knip findings.

- [ ] **Step 5: Commit**

```bash
git -C "$WT" add frontend
git -C "$WT" commit -m "feat(runs): page through the scoped worklist and keep the scope across run screens"
```

---

### Task 9: Export dialog: `scope`, preview line, `article_scope` removed from the client

seat: frontend. Depends on: Tasks 3, 5, 6, 7. Overlaps: `ExtractionInterface.tsx` (Task 6), `QualityAssessmentInterface.tsx` (Task 7), `types/extraction-export.ts` and `extractionExportService.ts` (Task 5), `copy/scope.ts`.

**Files:**
- Modify: `frontend/types/extraction-export.ts` (DELETE `ExtractionArticleScope` and `article_scope`; add `scope?: ListScope`)
- Modify: `frontend/components/hitl/HITLExportDialog.tsx`, `frontend/components/extraction/ExtractionInterface.tsx`, `frontend/components/quality/QualityAssessmentInterface.tsx`
- Modify: `frontend/components/hitl/HITLExportDialog.test.tsx`, `frontend/services/__tests__/extractionExportService.test.ts`, `frontend/test/components/ExtractionInterface.progressStates.test.tsx` (the `HITLExportDialog` is mocked there; no change expected)
- Modify: `frontend/lib/copy/scope.ts`

- [ ] **Step 1: Write the failing tests**

In `HITLExportDialog.test.tsx` add `useExportPreviewMock` to its hoisted mocks (`vi.mock('@/hooks/extraction/useExportPreview', () => ({useExportPreview: (...a: unknown[]) => useExportPreviewMock(...a)}))`, default `{data: undefined, isPending: false, isError: false}`), pass `scope="included"` in the render helper, change the existing assertion on the request from `article_scope: 'current_list'` to `scope: 'included'` (and assert `expect(request).not.toHaveProperty('article_scope')`), and add:

```tsx
it('previews "N of M reports" for the first selected tool and the current scope', async () => {
  useExportPreviewMock.mockReturnValue({
    data: {scope: 'included', resolved_count: 2, exportable_count: 1, omitted: [{article_id: 'a2', reason: 'extract'}]},
    isPending: false, isError: false,
  });
  renderDialog();
  expect(await screen.findByText(t('scope', 'previewLine').replace('{{m}}', '1').replace('{{n}}', '2'))).toBeInTheDocument();
  expect(screen.getByText(t('scope', 'reasonExtract'))).toBeInTheDocument();
  expect(useExportPreviewMock).toHaveBeenCalledWith('p1', expect.objectContaining({scope: 'included', template_id: 'tpl-1', article_ids: ['a1', 'a2']}));
});

it('shows a loading line while the preview loads and an error line when it fails, never blocking Export', async () => {
  useExportPreviewMock.mockReturnValue({data: undefined, isPending: true, isError: false});
  const {rerender} = renderDialog();
  expect(screen.getByText(t('scope', 'previewLoading'))).toBeInTheDocument();
  useExportPreviewMock.mockReturnValue({data: undefined, isPending: false, isError: true});
  rerender();
  expect(screen.getByText(t('scope', 'previewError'))).toBeInTheDocument();
  expect(screen.getByTestId('extraction-export-submit')).toBeEnabled();
});

it('has no preview for a Codebook-only export', () => {
  renderDialog({shape: 'dictionary'});
  expect(useExportPreviewMock).toHaveBeenCalledWith('p1', null);
});
```

`extractionExportService.test.ts`: change the `req` fixture from `article_scope: 'current_list'` to `scope: 'included'`; add a `previewExport` case: `apiClient` mocked resolving a preview, asserts `POST /api/v1/projects/proj-1/extraction-export/preview` with the body, and an `ok: false` result on rejection.

- [ ] **Step 2: Run to verify it fails**

Run: `cd "$WT" && npx vitest run frontend/components/hitl/HITLExportDialog.test.tsx frontend/services/__tests__/extractionExportService.test.ts`
Expected: failures.

- [ ] **Step 3: Implement**

`types/extraction-export.ts`: delete `ExtractionArticleScope` and the `article_scope` field; add `scope?: ListScope;` (import from `@/services/articleScopeService`; if that import creates a cycle, type it `'included' | 'all'`).

`lib/copy/scope.ts` appends:

```ts
  previewLine: '{{m}} of {{n}} reports have exportable results',
  previewLoading: 'Checking which reports can be exported',
  previewError: 'The export preview could not be loaded. You can still export.',
  previewOmittedTitle: 'Left out of this export',
  reasonOutsideScope: 'Outside the selected scope',
  reasonNoRun: 'No extraction yet',
  reasonPending: 'Not started',
  reasonExtract: 'Still being extracted',
  reasonConsensus: 'Consensus not finalized',
  reasonCancelled: 'Run cancelled',
  reasonNoDecisions: 'No answers from this reviewer',
```

`HITLExportDialog.tsx`: add prop `scope: ListScope` (documented: "the scope the list shows; the server re-resolves it"); delete the "`article_scope` is held at current_list" comment block and field; `buildRequest` returns `{template_id, mode, reviewer_id, scope, article_ids: articleIds, …}`. Add, above the existing `previewLine`:

```tsx
  const previewTemplateId = selectedTemplateIds[0] ?? null;
  const preview = useExportPreview(
    projectId,
    open && shape !== 'dictionary' && previewTemplateId
      ? {template_id: previewTemplateId, mode, reviewer_id: mode === 'single_user' ? reviewerId : null, scope, article_ids: articleIds}
      : null,
  );
```

(`useExportPreview` is called above every early return.) Render, directly under the existing preview line (`data-testid="extraction-export-scope-preview"`): `preview.isPending` -> `previewLoading`; `preview.isError` -> `previewError` (role `status`); data -> `previewLine` with `{m}`=`exportable_count`, `{n}`=`resolved_count`, and, when `omitted` is non-empty, a `<details>` titled `previewOmittedTitle` listing each reason through a `Record<ExportOmitReason, keyof typeof scope>` map to the `reason*` keys (`outside_scope` -> `reasonOutsideScope`, `no_run` -> `reasonNoRun`, `pending`, `extract`, `consensus`, `cancelled`, `no_decisions_from_reviewer` -> `reasonNoDecisions`) with the article title taken from `currentListTitles?: ReadonlyMap<string, string>` when the caller passes it (optional; fall back to nothing). The export button stays enabled whatever the preview says (the server still answers 422 `EMPTY_ELIGIBLE_ARTICLES`).

Callers: `ExtractionInterface.tsx` passes `scope={selection.status === 'ready' ? selection.scope : 'all'}` (the dialog is only reachable once the list rendered, so `ready` always holds; keep the fallback to satisfy types) and `currentListIds={articles.map((a) => a.id)}` (already the scoped list); `QualityAssessmentInterface.tsx` the same with `exportIds`.

- [ ] **Step 4: Verify**

Run:
```bash
cd "$WT" && grep -rn "article_scope\|ExtractionArticleScope" frontend --include=*.ts --include=*.tsx | grep -v "types/api/" ; echo "(only ArticlesExportDialog's unrelated ArticleScope may remain)"
npx vitest run frontend/components/hitl frontend/services frontend/test/components frontend/test/QualityAssessmentInterface.test.tsx
npm run typecheck && npm run lint
npx knip --no-tag-hints && npx knip --production --no-tag-hints
python3 scripts/fitness/check_copy_keys.py
```
Expected: the grep shows no `article_scope` in app code (e2e files are Task 11); tests pass; zero knip findings.

- [ ] **Step 5: Commit**

```bash
git -C "$WT" add frontend
git -C "$WT" commit -m "feat(export): send the review scope and preview what it would include"
```

---

### Task 10: AI batch dialog: `scope` and the `BATCH_SCOPE_CHANGED` message

seat: frontend. Depends on: Tasks 3, 6, 7. Overlaps: `ArticleExtractionTable.tsx` (Task 6), `HITLArticleTable.tsx` (Task 7), `copy/scope.ts`.

**Files:**
- Modify: `frontend/components/extraction/batch/RunAIBatchDialog.tsx`, `frontend/components/extraction/batch/BatchSelectionBar.tsx`
- Modify: `frontend/components/extraction/ArticleExtractionTable.tsx`, `frontend/components/hitl/HITLArticleTable.tsx` (pass `scope`, `titleById`)
- Modify: `frontend/components/extraction/batch/__tests__/RunAIBatchDialog.test.tsx`, `frontend/components/extraction/batch/__tests__/BatchSelectionBar.test.tsx`, `frontend/components/extraction/batch/__tests__/BatchDetailsSheet.test.tsx`
- Modify: `frontend/lib/copy/scope.ts`

- [ ] **Step 1: Write the failing tests**

In `RunAIBatchDialog.test.tsx` (reuse its existing mock block for `useStartBatch` capturing `mutate` and its `render` helper; add props `scope` and `titleById`):

```tsx
it('sends the scope with the selection', async () => {
  renderDialog({scope: 'included', articleIds: ['a1', 'a2']});
  await userEvent.click(screen.getByRole('button', {name: t('aiBatch', 'confirmRun')}));
  expect(mutate.mock.calls[0][0]).toEqual({
    project_id: 'p1', template_id: 't1', article_ids: ['a1', 'a2'], scope: 'included',
    skip_articles_with_ai_suggestions: true,
  });
});

it('omits scope when none is given (retry and run-remaining start from an earlier batch)', async () => {
  renderDialog({articleIds: ['a1']});
  await userEvent.click(screen.getByRole('button', {name: t('aiBatch', 'confirmRun')}));
  expect(mutate.mock.calls[0][0]).not.toHaveProperty('scope');
});

it('names the reports that left the scope, starts nothing and clears the selection', async () => {
  const onRefused = vi.fn();
  renderDialog({scope: 'included', articleIds: ['a1', 'a2'], titleById: new Map([['a2', 'Second trial']]), onRefused});
  await userEvent.click(screen.getByRole('button', {name: t('aiBatch', 'confirmRun')}));
  const [, options] = mutate.mock.calls[0];
  options.onError(Object.assign(new ApiError('BATCH_SCOPE_CHANGED', 'left', 409), {details: {article_ids: ['a2']}}));
  expect(toastError).toHaveBeenCalledWith(
    t('scope', 'batchRefusedTitle'),
    expect.objectContaining({description: t('scope', 'batchRefusedBody').replace('{{titles}}', 'Second trial')}),
  );
  expect(onRefused).toHaveBeenCalledTimes(1);
  expect(onStarted).not.toHaveBeenCalled();
});

it('refreshes the scope after a refusal', async () => {
  // the dialog invalidates scopeKeys.project(projectId) through its query client
  …assert `invalidateSpy` toHaveBeenCalledWith({queryKey: scopeKeys.project('p1')})
});
```

(`ApiError` is the test file's local stand-in as in `HITLExportDialog.test.tsx`; add `details?` to the mirrored class. The existing in-flight test, *disables the confirm button while pending*, stays and covers "in-flight writes disable their trigger".) `BatchSelectionBar.test.tsx`: *forwards scope and titleById to the dialog and clears the selection on a refusal*. `BatchDetailsSheet.test.tsx`: *Retry failed starts a batch without scope*.

- [ ] **Step 2: Run to verify it fails**

Run: `cd "$WT" && npx vitest run frontend/components/extraction/batch`
Expected: failures.

- [ ] **Step 3: Implement**

`lib/copy/scope.ts` appends:

```ts
  batchRefusedTitle: 'Some reports left the review scope',
  batchRefusedBody: 'Nothing was started. No longer in scope: {{titles}}.',
  batchRefusedMore: '{{titles}} and {{n}} more',
```

`RunAIBatchDialog.tsx`: new optional props `scope?: ListScope`, `titleById?: ReadonlyMap<string, string>`, `onRefused?: () => void`. The mutate payload spreads `...(scope ? {scope} : {})`. `startFailedToast(error, titleOf)` gains a branch before the generic one:

```ts
    if (error.code === 'BATCH_SCOPE_CHANGED') {
      const ids = (error.details?.article_ids as string[] | undefined) ?? [];
      const names = ids.map((id) => titleById?.get(id) ?? id);
      const shown = names.slice(0, 3).join(', ');
      const titles = names.length > 3
        ? t('scope', 'batchRefusedMore').replace('{{titles}}', shown).replace('{{n}}', String(names.length - 3))
        : shown;
      toast.error(t('scope', 'batchRefusedTitle'), {description: t('scope', 'batchRefusedBody').replace('{{titles}}', titles)});
      return;
    }
```

(hoist the helper into the component or pass `titleById` so the module-level function stays pure). In `onError`: call `startFailedToast`, then, when the error is `BATCH_SCOPE_CHANGED`, `void queryClient.invalidateQueries({queryKey: scopeKeys.project(projectId)})` (via `useQueryClient`) and `onRefused?.()`. Reports that left the scope disappear from the list on the refetch because the list is the intersection (Task 4).

`BatchSelectionBar.tsx`: new props `scope?: ListScope`, `titleById?: ReadonlyMap<string, string>`; pass `scope`, `titleById` and `onRefused={() => {setDialogOpen(false); onClear();}}` to the dialog. `ArticleExtractionTable.tsx` and `HITLArticleTable.tsx` pass `scope={scope}` and `titleById={new Map(articles.map((a) => [a.id, a.title]))}` to `BatchSelectionBar`. `BatchDetailsSheet.tsx` is unchanged (no `scope`), which the new test pins.

- [ ] **Step 4: Verify**

Run:
```bash
cd "$WT" && npx vitest run frontend/components/extraction frontend/components/hitl frontend/test/components
npm run typecheck && npm run lint
npx knip --no-tag-hints && npx knip --production --no-tag-hints
python3 scripts/fitness/check_copy_keys.py
```
Expected: pass, zero knip findings.

- [ ] **Step 5: Commit**

```bash
git -C "$WT" add frontend
git -C "$WT" commit -m "feat(batch): start AI batches under the review scope and name reports that left it"
```

---

### Task 11: Screening link, e2e flows, final gates

seat: frontend. Depends on: Tasks 4 to 10.

**Files:**
- Create: `frontend/components/screening/OpenIncludedReportsLink.tsx`, `frontend/components/screening/__tests__/OpenIncludedReportsLink.test.tsx`
- Modify: `frontend/components/screening/ScreeningWorkspace.tsx` (mount in `toolbarActions`, both phases)
- Modify: `frontend/lib/copy/scope.ts` (`openIncluded` already added in Task 4)
- Modify: `frontend/e2e/flows/extraction-export.e2e.ts`, `frontend/e2e/flows/qa-export.e2e.ts`, `frontend/e2e/flows/qa-consensus-ai-trace.e2e.ts`, `frontend/e2e/flows/extraction-article-pager.ui.e2e.ts`
- Modify: `frontend/components/navigation/SectionViewSwitcher.test.tsx` (scope survives a view change)

- [ ] **Step 1: Write the failing tests**

`OpenIncludedReportsLink.test.tsx`:

```tsx
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor} from '@testing-library/react';
import {MemoryRouter} from 'react-router';
import {describe, expect, it, vi} from 'vitest';

const fetchArticleScope = vi.fn();
vi.mock('@/services/articleScopeService', () => ({fetchArticleScope: (...a: unknown[]) => fetchArticleScope(...a)}));

import {OpenIncludedReportsLink} from '@/components/screening/OpenIncludedReportsLink';
import {t} from '@/lib/copy';

const ok = (ids: string[], screening = 'configured') => ({ok: true, data: {scope: 'included', ids, count: ids.length, screening, awaiting_full_text: 0}});
function renderLink() {
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  return render(
    <QueryClientProvider client={client}><MemoryRouter><OpenIncludedReportsLink projectId="p1" /></MemoryRouter></QueryClientProvider>,
  );
}

describe('OpenIncludedReportsLink', () => {
  it('links to Extraction with the included scope when at least one report is included', async () => {
    fetchArticleScope.mockResolvedValue(ok(['a1']));
    renderLink();
    expect(await screen.findByRole('link', {name: t('scope', 'openIncluded')}))
      .toHaveAttribute('href', '/projects/p1?tab=extraction&scope=included');
  });

  it.each([['none included', ok([])], ['screening unconfigured', ok([], 'unconfigured')], ['a failed read', {ok: false, error: new Error('x')}]])(
    'renders nothing for %s', async (_name, result) => {
      fetchArticleScope.mockResolvedValue(result);
      const {container} = renderLink();
      await waitFor(() => expect(fetchArticleScope).toHaveBeenCalled());
      expect(container).toBeEmptyDOMElement();
    });

  it('renders nothing while loading', () => {
    fetchArticleScope.mockReturnValue(new Promise(() => {}));
    expect(renderLink().container).toBeEmptyDOMElement();
  });
});
```

`SectionViewSwitcher.test.tsx`: add *switching the Extraction view keeps ?scope=* (render at `/projects/p1?tab=extraction&scope=all`, click **Dashboard**, assert the location search still contains `scope=all`).

- [ ] **Step 2: Run to verify it fails**

Run: `cd "$WT" && npx vitest run frontend/components/screening/__tests__/OpenIncludedReportsLink.test.tsx`
Expected: module-not-found.

- [ ] **Step 3: Implement**

```tsx
/** Screening's way into the work: Extraction on the included reports, shown only when there are some. */
import {Link} from 'react-router';

import {Button} from '@/components/ui/button';
import {useArticleScopeQuery} from '@/hooks/shared/useArticleScopeQuery';
import {t} from '@/lib/copy';

export function OpenIncludedReportsLink({projectId}: {projectId: string}) {
  const included = useArticleScopeQuery(projectId, 'included');
  if (!included.data || included.data.screening === 'unconfigured' || included.data.count === 0) return null;
  return (
    <Button asChild variant="outline" size="sm" className="shrink-0">
      <Link to={`/projects/${projectId}?tab=extraction&scope=included`}>{t('scope', 'openIncluded')}</Link>
    </Button>
  );
}
```

In `ScreeningWorkspace.tsx` add `<OpenIncludedReportsLink projectId={projectId} />` inside BOTH `toolbarActions` fragments (full-text and title/abstract), before the primary action; locate them by the `PubMedImportButton` / `SendToFullTextButton` usage (entry changed their props).

E2E (read each file first; change a line only where this slice changed the behaviour):
- `extraction-export.e2e.ts`: delete the four `article_scope: "current_list"` lines; in the OpenAPI test add `expect(Object.keys(spec.paths)).toContain("/api/v1/projects/{project_id}/extraction-export/preview")` and `expect(JSON.stringify(spec.components.schemas.ExtractionExportRequest)).not.toContain("article_scope")`; add API tests *scope=external is a 409 SCOPE_UNAVAILABLE envelope* and *scope=all with no article_ids and shape=dictionary is accepted* (both with `authHeaders(env.authToken!, traceId)` like the 403 test).
- `qa-export.e2e.ts`: the posted-body assertion `article_scope: "current_list"` becomes `scope: "all"` (the fixture project's screening is unconfigured or has no included report, so the default resolves to `all`); also assert the selector is present: `await expect(page.getByRole("group", {name: /articles in scope/i})).toBeVisible()` before opening the dialog; assert `extraction-export-scope-preview` is visible after the dialog opens.
- `qa-consensus-ai-trace.e2e.ts`: replace `article_scope: "selected_only"` by `scope: "all"` (explicit `article_ids` stay).
- `extraction-article-pager.ui.e2e.ts`: update the header comment (`useProjectWorklist` now reads the scoped list) and add a case *the pager also renders with ?scope=all*: `page.goto(`${articleUrl}?scope=all`)` then the same pager `waitFor`.

- [ ] **Step 4: Final gates**

Run:
```bash
cd "$WT" && npx vitest run
npm run typecheck && npm run lint
npx knip --no-tag-hints && npx knip --production --no-tag-hints
python3 scripts/fitness/check_copy_keys.py && python3 scripts/fitness/check_react_query_keys.py && python3 scripts/fitness/check_frontend_data_path.py && python3 scripts/fitness/check_ui_primitives.py
cd backend && uv run ruff check . && uv run ruff format --check . && uv run pytest tests/unit -q -p no:randomly -x && cd ..
bash scripts/docs/check-frontmatter.sh
grep -rn "article_scope\|loadExtractionTableArticles" frontend backend/app docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-10-30-extraction-export-options-design.md | grep -v "types/api/\|Amendment\|amendment"
npm run test:e2e:local -- frontend/e2e/flows/extraction-export.e2e.ts frontend/e2e/flows/qa-export.e2e.ts frontend/e2e/flows/extraction-article-pager.ui.e2e.ts
```
Expected: everything passes with zero knip findings; the final grep prints nothing (the unrelated `ArticlesExportDialog` `ArticleScope` type is spelled differently); the three e2e files pass (specs that need absent env keys skip, as before). Run `qa-consensus-ai-trace.e2e.ts` too when its fixture env is available.

- [ ] **Step 5: Commit**

```bash
git -C "$WT" add frontend
git -C "$WT" commit -m "feat(screening): open included reports from Screening and update the scope e2e flows"
```

---

## Acceptance map (spec §5.4 plus the inherited rules)

| Spec item | Test (file) |
|---|---|
| Eight-report fixture shows two rows in both worklists | `lists only the reports of the scope, so the eight-report project shows its two inclusions` (`frontend/components/extraction/ArticleExtractionTable.test.tsx`); `lists only the reports of the scope` (`frontend/components/hitl/HITLArticleTable.test.tsx`); resolver itself: `test_article_scope_resolver.py` (slice `scope_api`) |
| One published extraction -> export preview "1 of 2" | `test_one_finalized_extraction_of_two_reports_is_one_of_two` (`backend/tests/integration/test_extraction_export_preview.py`); `previews "N of M reports" for the first selected tool and the current scope` (`HITLExportDialog.test.tsx`); `shows the count and the exportable figure` (`ScopedView.test.tsx`) |
| Reopening an inclusion changes the list and keeps the earlier run reachable under All articles | `test_a_reopened_inclusion_leaves_the_export_scope` (`test_extraction_export_scope.py`); `ScopedView.reopen.test.tsx` (list shrinks after invalidation, All articles lists the report again) |
| Batch create with a stale id is refused before the paid start | `test_an_id_that_left_the_scope_is_refused_and_named` (`test_extraction_batch_scope.py`); `test_start_scope_changed_is_409_with_the_ids_and_no_commit_or_kick` (`test_extraction_batches_endpoint_unit.py`); `names the reports that left the scope, starts nothing and clears the selection` (`RunAIBatchDialog.test.tsx`) |
| knip stays at zero after the loader deletions | Verify steps of Tasks 6, 7, 8, 11 (`npx knip --no-tag-hints`, `npx knip --production --no-tag-hints`); deleted: `loadExtractionTableArticles`, `HITLArticleTable`'s fetch, the old `useProjectArticlesQuery` signature |
| Default rule (`included` when >= 1 id, else `all`) | `defaults to included when the resolver returns at least one id`, `defaults to all when the included set is empty` (`useScopeSelection.test.tsx`) |
| Invalid `?scope=` or `external` falls back with no error | `falls back to the default for %s with no error` (`useScopeSelection.test.tsx`), `rejects unknown, empty, cased and prototype keys` (`scopeParam.test.ts`) |
| Screening link **Open included reports** | `links to Extraction with the included scope when at least one report is included`, `renders nothing for none included / screening unconfigured / a failed read / while loading` (`OpenIncludedReportsLink.test.tsx`) |
| Each `omitted` reason | `test_reason_no_run`, `test_reason_cancelled_and_consensus`, `test_one_finalized_extraction_of_two_reports_is_one_of_two` (`extract`), `test_reason_outside_scope_for_a_client_id`, `test_reason_no_decisions_from_reviewer_in_single_user_mode` (`test_extraction_export_preview.py`); client rendering: `previews "N of M reports" …` (`HITLExportDialog.test.tsx`) |
| Preview and workbook never disagree | `test_preview_and_workbook_layout_agree_on_who_is_omitted` (`test_extraction_export_preview.py`) |
| Queued items survive a scope change | `test_queued_items_survive_a_scope_change` (`test_extraction_batch_scope.py`) |
| Export `scope` resolved in `authorize_export` and again in `build_export`, intersected with `article_ids` | `test_scope_alone_resolves_the_included_ids`, `test_client_ids_are_intersected_and_the_rest_reported`, `test_build_export_resolves_the_scope_again`, `test_without_scope_the_client_ids_are_used_as_given` (`test_extraction_export_scope.py`) |
| `article_scope` removal: types, `HITLExportDialog.tsx`, export service test, amendment note | `test_article_scope_is_gone_from_the_contract` (backend); `sends scope, never article_scope` (`HITLExportDialog.test.tsx`, Task 9 Step 1); `extractionExportService.test.ts` (`scope` fixture, `previewExport`); amendment in `docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-10-30-extraction-export-options-design.md` (Task 3 Step 4, checked by `check-frontmatter.sh` and the final grep) |
| `external` is unavailable and never offered | `test_external_scope_is_unavailable` (`test_extraction_export_scope.py`, `test_extraction_batch_scope.py`), `test_authorization_and_refusals` (409 envelope, preview); the selector renders no third option (`ScopedView.test.tsx`, `shows the count…`) |
| MCP keeps building the batch request; scope refusal mapped | `test_a_scope_refusal_is_plan_stale_naming_the_articles_change`, `test_an_ownership_refusal_stays_not_found` (`test_ai_run_errors_scope.py`); `tools/ai_runs.py` is unchanged and `test_extraction_batch_start.py` stays green |
| States: resolver loading | `shows a skeleton, never the children, while the scope loads` (`ScopedView.test.tsx`) |
| States: resolver error with **Show all articles** | `shows an error with Retry and Show all articles`, `a failed included read is an error whose showAll selects all` |
| States: unauthorized (403) | `a 403 names no way around it` (`ScopedView.test.tsx`); `a 403 is an error that offers no Show all` (`useScopeSelection.test.tsx`); API side `test_non_member_is_refused` (`test_article_scope_endpoint.py`, `scope_api`) and `test_authorization_and_refusals` (preview) |
| States: screening unconfigured (All articles, manager link) | `unconfigured screening: note, a manager link, Included disabled`, `…a non-manager sees the note without the link` (`ScopedView.test.tsx`); `resolves to all, flagged, when screening is unconfigured…` (`useScopeSelection.test.tsx`) |
| States: included set empty (text + awaiting full text) | `an empty included set explains itself, counts reports awaiting full text and offers All articles` (`ScopedView.test.tsx`) |
| States: export preview loading and error | `shows a loading line while the preview loads and an error line when it fails, never blocking Export` (`HITLExportDialog.test.tsx`); `a failed preview hides the figure and keeps the list` (`ScopedView.test.tsx`) |
| States: row read loading / error with retry | `shows a skeleton, not an empty list, while the rows load`, `a failed read shows the error with Retry…` (`ArticleExtractionTable.test.tsx`); `shows a skeleton while the rows load and an error with Retry when they fail` (`HITLArticleTable.test.tsx`) |
| States: batch refusal shown as a message naming the reports | `names the reports that left the scope…` (`RunAIBatchDialog.test.tsx`) |
| In-flight write disables its trigger | existing `RunAIBatchDialog.test.tsx` confirm-disabled-while-pending case (kept green in Task 10) |
| Dashboard denominator is scoped | `counts only in-scope articles in the dashboard denominator and numerator` (`ExtractionInterface.progressStates.test.tsx`); the Quality dashboard case (`QualityAssessmentInterface.test.tsx`) |
| Next-article follows the scope | `next article skips a report outside the scope and keeps ?scope= in the URL`, `end of queue exits…` (`useRunWorklist.scope.test.tsx`) |
| `?scope=` survives view changes, resets on section change | `switching the Extraction view keeps ?scope=` (`SectionViewSwitcher.test.tsx`); sidebar clicks write a fresh `?tab=` (documented, default rule re-applies) |
| Query keys: `scopeKeys`, decisions/arbitration/enrolment refresh the scope | `sits under the screening project key, so every screening invalidation refreshes it` (`frontend/lib/query-keys/scope.test.ts`) |
| Copy keys / API types / vulture / layering | Task 11 gate sweep; `check_copy_keys.py`; Task 3 regenerates `frontend/types/api/{openapi.json,schema.d.ts}`; `check_layered_arch.py` and `check_api_response_envelope.py` in Tasks 1 and 2 |
| E2E updated: `extraction-export.e2e.ts`, `qa-export.e2e.ts`, `qa-consensus-ai-trace.e2e.ts`, `extraction-article-pager.ui.e2e.ts` | Task 11 Step 3 and Step 4 |

## Assumptions about entry (and routing / scope_api) symbols not present in the tree this plan was written against

Entry (`roadmap-entry`, in flight when this plan was written):
- `articleKeys.library` and `invalidateProjectArticles(queryClient, projectId)` (`frontend/lib/query-keys/articles.ts`): this plan never imports them; it only relies on `invalidateProjectArticles` still invalidating `articleKeys.byProject(projectId)`, the key `useProjectArticlesQuery` keeps for rows (so an import refreshes the scoped lists).
- `useLibraryArticlesQuery` and `ProjectView` no longer holding `articles` state: no file of this plan touches `ProjectView.tsx`; if entry leaves `ProjectView`'s URL cleanup effects changed, `?scope=` must remain untouched by them (they only delete `articleEditor`, `articleId`, `articleView`).
- `ImportMenu`, `PubMedImportDialog` mounted by `ProjectView`, the `onOpenPubmedImport` prop threaded `ScreeningTab` -> `ScreeningWorkspace` -> `PubMedImportButton`, `SendBlockerNote`: Task 11 edits the `toolbarActions` fragments of `ScreeningWorkspace.tsx`, which entry also edits; the new link is inserted next to `PubMedImportButton`/`SendToFullTextButton` without depending on their props.
- `usePubmedImport`/RIS import invalidating `screeningKeys.project` (`frontend/hooks/screening/usePubmedImport.ts:95` today): relied on so an import refreshes the scope through the nested `scopeKeys`.

Routing: `frontend/lib/projectSection.ts` (`resolveProjectSection`, `ProjectContext.activeTab` derived from `searchParams`): relied on only in that `?scope=` is an owner-less param nothing rewrites and `SectionViewSwitcher` copies the existing params.

scope_api (exists in `roadmap-scope_api`, not yet in `roadmap-entry`): `resolve_scope`, `ScopeUnavailableError`, `ArticleScopeName`, `ApiErrorCode.SCOPE_UNAVAILABLE`, `backend/tests/integration/fixtures/review_scope.py` (`build_review_scope`, `ReviewScope.included/non_removed/viewer/...`), `GET /articles/scope`, and the generated `components['schemas']['ArticleScopeRead']` in `frontend/types/api/schema.d.ts`.

## Panel amendments (2026-12-20) — binding, they override the task text

Base facts: `scope_api` and `entry` are on dev. There is no
`ImportDialogsContext`; `onOpenPubmedImport` is a prop. `PubMedImportButton`,
`SendToFullTextButton` and `SendBlockerNote` live in
`frontend/components/screening/ScreeningToolbarActions.tsx`.
`invalidateProjectArticles` lives in `@/lib/query-keys/articles`.

1. **Task 2** — the preview route declares
   `response_model=ApiResponse[ExtractionExportPreviewRead]` and returns
   `JSONResponse | ApiResponse[ExtractionExportPreviewRead]` (4xx
   `JSONResponse` returns bypass validation, as in `start_extraction_batch`).
   Replace `assert failure is not None` with `if failure is not None: return
   failure`. **Task 3** Step 5 also checks that `openapi.json` contains
   `ApiResponse_ExtractionExportPreviewRead_`.
2. **Task 2** — the preview request takes `include_omitted: bool = False`; the
   scope bar asks for counts only, the export dialog asks for the list.
3. **Task 1** — the Celery task keeps
   `article_scope: str | None = None` (`# noqa: ARG001`, accepted for one
   release: messages queued before the rename) and adds
   `scope: str | None = None` after `user_id`. One eager-mode test sends the
   legacy kwarg. The HTTP request schema drops `article_scope` with no shim.
4. **Task 4** creates no copy file. **Task 5** creates
   `frontend/lib/copy/scope.ts` with only the keys it renders and registers
   it; **Task 11** adds `openIncluded`; Tasks 9 and 10 add their own keys. A
   copy key lands in the task that first reads it.
5. **Task 4** — with `scope === null` the scope read is not requested, the
   rows query still loads, and `data` stays `undefined`. Test (d) asserts
   exactly that. `useProjectWorklist(undefined, null)` fetches nothing.
6. **Task 4** shrinks to: scope keys, `articleScopeService`, the scoped
   `useProjectArticlesQuery` rewrite and the mock sweep. `useScopeSelection`
   and `scopeParam` move to **Task 6**, and `ScopedView` and
   `useExportPreview` are created in the task that first mounts them, so
   production knip stays at zero after every task.
7. **Task 4** mock sweep — MSW runs with `onUnhandledRequest: 'error'`. Find
   the suites with
   `grep -rlE "fetchProjectArticles|WORKLIST_ARTICLES|runScreenRender|runScreenFixtures|FullScreen|useRunLifecycleScreen|ExtractionInterface|QualityAssessmentInterface" frontend`
   and add to each an inline
   `vi.mock('@/services/articleScopeService', async () => (await import('@/test/helpers/scopeMocks')).scopeServiceMock(...))`
   (a `vi.mock` inside a shared helper does not hoist). **Task 11** adds the
   same mock to the `components/screening/__tests__` suites that mount
   `ScreeningWorkspace` and to the four `ProjectView.*` page tests.
8. Scope keys live on `screeningKeys` itself (`screeningKeys.scope(projectId,
   scope)`), not in a new factory, and are not re-exported from the barrel.
   The `ListScope` type lives in `frontend/lib/scope.ts`; `lib/query-keys`
   never imports from `services/`.
9. **Task 6** — `ExtractionInterface.renderTabContent` has a third
   `ArticleExtractionTable` in its `default:` branch: delete that dead branch
   in this task (required `scope` prop). Use the existing test id
   `extraction-table-loading` and the existing retry copy key `listTryAgain`.
10. **Tasks 6 and 7** — pass `BatchSelectionBar` only the selected ids still
    in the current list, with a test (a hidden id must not reach Run AI).
11. **Task 5** — when the included set is empty, `ScopedView` hides only the
    list; toolbar actions and the export button stay. **Task 9** — when the
    scope is unknown the export control is disabled, never a silent `all`.
12. **Task 2** — add a test for the `pending` omit reason. If setting
    `run.stage` directly trips a DB constraint, drive the run through its
    service transitions instead.
13. **Task 11** — `OpenIncludedReportsLink` is defined in
    `ScreeningToolbarActions.tsx` and mounted in both fragments of
    `ScreeningWorkspace`'s `toolbarActions`.
14. Deploy note for the PR body: the worker deploys before the API.
