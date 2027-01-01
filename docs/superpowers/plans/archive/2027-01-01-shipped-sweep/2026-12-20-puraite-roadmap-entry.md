---
status: shipped
last_reviewed: 2026-12-21
owner: '@raphaelfh'
shipped_on: 2026-12-20
---

# Slice `entry`: creation, Articles states, one import menu, next actions Implementation Plan

> **Archived: historical record, not the current state.** Shipped in #1108.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Spec:** [`docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-12-20-puraite-roadmap-design.md`](../../../specs/archive/2027-01-01-shipped-sweep/2026-12-20-puraite-roadmap-design.md) §5.2 (inherited rules in §5, delivery order in §6). Slice `routing` (PR #1106) and slice `scope_api` (PR #1107) are assumed merged or about to merge into `dev`; read the post-routing shell code from `.claude/worktrees/roadmap-routing` until they land.

**Goal:** a researcher who creates a project lands in it, sees an honest Articles page (loading, error with retry, or an empty project that offers Import references), imports from one menu (PubMed IDs, RIS, Zotero) whose RIS path is a typed endpoint with a visible result, and is pointed at Screening next. `sendBlocker` stops being a tooltip.

**Architecture:** one new backend endpoint `POST /api/v1/projects/{project_id}/articles/import/ris` (reviewer-capable role, `ApiResponse[RisImportResult]`) backed by `ArticleRisImportService`, which dedupes through `ArticleRepository.get_by_canonical_identity` (the lookup the PubMed import already uses) and inserts in chunks of 100, one transaction per chunk, one savepoint per row. The browser keeps parsing the file (`risParser.ts`) and sends the typed records. On the frontend, `ProjectView` stops holding article state: project read failures are classified (`not_found` / `forbidden` / `failed`), articles come from one TanStack query (`articleKeys.library`), and `ArticlesList` is rendered only after a successful read. A new `ImportMenu` is the only import entry (toolbar and empty state); `ProjectView` owns the three dialogs and exposes `openImport` through `ImportDialogsContext`, which Screening's `PubMedImportButton` uses. `SendToFullTextButton` renders the blocker as text with a manager link.

**Tech Stack:** FastAPI, Pydantic v2, SQLAlchemy 2 async, pytest against the local Supabase Postgres; React 19, TanStack Query, react-router, Vitest + Testing Library + MSW, Playwright.

## Global Constraints

- **Worktree.** `WT=/Users/agent/claude-remote/Apps/prumo/.claude/worktrees/roadmap-entry` (branch `claude/roadmap-entry`). Use `git -C "$WT"` and absolute paths; never touch the main checkout. Confirm with `git -C "$WT" status` that edits landed in `$WT`.
- **English only** in code, comments, commits, docs and copy keys.
- **Frontend tooling runs from the repo root** (`$WT`): `npx vitest run <file>`, `npm run typecheck`, `npm run lint`, `npx knip --no-tag-hints`, `npx knip --production --no-tag-hints`. Never `cd frontend && npm ...`.
- **Data path.** `component -> hook (TanStack Query) -> service -> apiClient`. Services return `ErrorResult<T>` (`toResult`), never throw, never toast. No new `supabase.from(...)`; the RIS `supabase.from('articles').insert` is DELETED, not moved (spec §2 anti-goal). Known exception carried, not extended: project create stays on `supabase.rpc`, manual article add/update and the project/article-list reads stay on their baselined PostgREST path.
- **Query keys** come from the factories in `frontend/lib/query-keys/`; every mutation names the key families it invalidates (Task 5: `articleKeys.byProject` + `articleKeys.library` through `invalidateProjectArticles`, and `screeningKeys.project`).
- **Copy.** Every string goes through `frontend/lib/copy/<namespace>.ts`; `python3 scripts/fitness/check_copy_keys.py` baseline only shrinks; deleted UI deletes its keys.
- **Icon-only controls** are `IconButton` (`components/patterns/IconButton.tsx`). A label that folds on a narrow bar folds to `sr-only`, never `hidden`.
- **React Compiler.** No `try/finally` or `throw` inside `try` in component/hook bodies (IO lives in services); bind computed keys to a const; destructure `*Ref` props.
- **States rule (spec §5).** Every new read renders loading (skeleton, never an empty list), error (message + retry), empty (explanatory text), not-found and unauthorized; a component test covers each state the slice adds; in-flight writes disable their trigger and show progress.
- **Dead code.** `npx knip --no-tag-hints` and `npx knip --production --no-tag-hints` stay at zero; `backend/.vulture_baseline` stays untouched or shrinks.
- **Backend.** Layering `api -> services -> repositories -> models` (`scripts/fitness/check_layered_arch.py`); the endpoint imports a service and schemas only. Envelope `ApiResponse[RisImportResult]` with a typed model (never `ApiResponse[dict[str, Any]]`). Errors raise `HTTPException`/`AppError`; the global handler wraps them. Every `responses=` entry has a literal `"description"`. Ownership in the WHERE clause (no `db.get`-then-compare); membership and role come from `public.is_project_*` through `api/deps/security.py` (never `FROM public.project_members`). No new ownership predicate: no `backend/AGENTS.md` guard enumeration change.
- **No migration**, no model change, no new table.
- **API types.** Task 2 changes a route and schemas: run `npm run generate:api-types` from `$WT` and commit `frontend/types/api/{openapi.json,schema.d.ts}`. Never hand-edit them.
- **Backend lint** before each backend commit: `cd "$WT/backend" && uv run ruff check --fix . && uv run ruff format .`.
- **Backend tests** run against the already-running local Supabase: `cd "$WT/backend" && uv run pytest <files> -q -p no:randomly` (`backend/.env` exists in the worktree). Never `make db-fresh`, `make reset-db` or `supabase db reset`; no `alembic upgrade` (this slice has no migration).
- **MCP.** No schema or error used by `backend/app/api/mcp/` changes; nothing to map.
- **Spelling.** A new prose word unknown to cspell goes into `.github/cspell-words.txt`.
- **Commits.** One conventional commit per task, never push. End each commit message with `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`.

## Rulings

1. **RIS parsing stays in the browser; the endpoint takes parsed records.** The spec says the endpoint "inserts the parsed batch" and the dialog's preview (record count and first ten titles) needs the parser client-side anyway, so a server-side parser would add code (a Python RIS parser plus a multipart upload path) without deleting the TypeScript one. The client mapper shrinks (no `project_id`, no always-null columns). Cost if wrong: a later "upload the file" API needs a Python parser; the request schema is versioned only by `extra="forbid"`.
2. **Role: reviewer-capable (manager / reviewer / consensus); viewer gets 403.** The spec says "member with write role" and tests "viewer refusal". The `articles_insert` RLS policy only needed membership, so this tightens what the old PostgREST path allowed a viewer to do. Helper: `is_project_member` (404 for non-member or missing project, one shape as `article_delete`) then `is_project_reviewer` (403). Cost if wrong: a viewer-import use case would need the guard relaxed to membership (one line plus tests).
3. **Dedupe = skip, not fill.** A record whose PMID, DOI or landing URL matches an article already in the project (or an earlier record of the same request, visible because rows are flushed) is `skipped` and nothing on the stored row changes. The PubMed import fills blank fields of the match; RIS records carry less authority, and the spec's result shape has no "updated" bucket. The match is `ArticleRepository.get_by_canonical_identity` (PMID, then DOI via `doi_match_key`, then URL), so both imports agree on what "same article" means. A record with none of the three identifiers is always created. Cost if wrong: RIS cannot enrich a PubMed-imported row.
4. **One lock for every identity-deduped writer.** The service takes `PUBMED_IMPORT_LOCK` (the per-project advisory lock) at the start of each chunk, so an RIS chunk and a PubMed batch cannot both pass the dedupe check for one PMID. The constant's name stays (renaming touches worker tests). Cost if wrong: a long PubMed batch delays an RIS chunk by seconds.
5. **Request cap 5,000 records; failures are per row.** Schema-level 422 only for shape errors and the cap (client checks the cap first and shows `risTooMany`). A blank title (`MISSING_TITLE`) or a database error on one row (`INSERT_FAILED`, isolated by a savepoint) never aborts the batch; its zero-based `index` comes back. Cost if wrong: a larger file must be split by the user.
6. **Empty-project state lives in `ArticlesList`; `ProjectView` gates it.** The toolbar must stay visible next to the empty state (the Import menu is "the same menu as the toolbar"), so the empty content stays inside `ArticlesList`; `ProjectView` simply never mounts `ArticlesList` until the read succeeded, so loading and error can never look empty.
7. **Articles load through TanStack Query with its own key** (`articleKeys.library`). `articleKeys.byProject` caches a 5-column projection for the extraction dashboards, so sharing the key would corrupt one of the two shapes. `invalidateProjectArticles` invalidates both. The query stays enabled on every tab, as the imperative load was (no behaviour change; a lazy-load optimisation is out of scope).
8. **Project read stays on PostgREST, classified by code.** There is no `GET /projects/{id}`. `loadProjectById` throws `ProjectReadError` with `kind`: `forbidden` for HTTP 403 or SQLSTATE `42501`, `not_found` for `PGRST116` (zero rows, which is what RLS returns to a non-member), `failed` otherwise. Cost if wrong: a non-member sees "Project not found", which is the existing, deliberate no-existence-oracle answer.
9. **Import menu policy.** One predicate: a `viewer` role sees all three items disabled with the reason "Viewers cannot import references."; an unknown role (still loading or a failed role read) leaves them enabled because the server decides. The PubMed and Zotero APIs still accept any member; only the UI aligns with Screening, which already hid PubMed import from read-only members. Zotero not configured keeps routing to `/settings?tab=integrations` (decided in `ArticlesList`, which already owns the Zotero hook). Cost if wrong: a viewer loses the Zotero UI path.
10. **`ImportDialogsContext`, not URL state, carries "open the PubMed dialog".** Screening's button needs to open a dialog owned by `ProjectView`; a context is two levels shallower than prop drilling through `ScreeningTab` and `ScreeningWorkspace` and keeps the dialog out of the address bar. The hook throws outside a provider so a missed wrapper fails loudly in tests.
11. **"Go to Screening" appears in the RIS result state only.** The PubMed dialog is opened from inside Screening and the Zotero dialog has its own result flow; the spec names "the result state" of the RIS dialog, which is the new one. Nothing is enrolled automatically.
12. **Blocker note for non-managers only on the full-text toolbar.** `SendBlockerNote` renders the text for everyone and the link for managers; the toolbar renders it for non-managers (who never see the button). Cost if wrong: a reviewer sees one extra sentence when no report is ready.

## Task map

| # | Task | Seat | Depends on | Parallel with |
|---|---|---|---|---|
| 1 | RIS import schemas and service | backend | none | 3, 4 |
| 2 | RIS import endpoint, authz tests, API types | backend | 1 | 3, 4 |
| 3 | `useCreateProject`: navigate on create, failed create stays | frontend | none | 1, 2, 4 |
| 4 | Project read classification and Articles read states | frontend | none | 1, 2, 3 |
| 5 | RIS write path: service, hook, parser, dialog result state | frontend | 2, 4 | 6 (see note) |
| 6 | `ImportMenu`, dialog lift, empty state | frontend | 4 | 5 |
| 7 | `sendBlocker` as visible text with a manager link | frontend | 6 | none |
| 8 | E2E flows and final gates | frontend | 3, 5, 6, 7 | none |

Task 3 touches `Dashboard.tsx`, `SidebarHeader.tsx`, `AddProjectDialog.tsx` and a new hook: disjoint from everything else. Tasks 1-2 are backend-only. Task 4 touches `ProjectView.tsx`; Tasks 5 and 6 are disjoint from each other in source files but both edit `frontend/lib/copy/articles.ts` (different keys): run them in parallel only if the second to finish rebases the copy file by hand; otherwise run 5 then 6. Task 6 edits `ProjectView.tsx` after Task 4. Task 7 edits `ScreeningToolbarActions.tsx` after Task 6 (same file).

---

### Task 1: RIS import schemas and service

seat: backend. Depends on: none. Parallel with: Tasks 3 and 4 (disjoint files).

**Files:**
- Create: `backend/app/schemas/article_import.py`
- Create: `backend/app/services/article_ris_import_service.py`
- Create: `backend/tests/integration/test_article_ris_import.py`

**Interfaces fixed by this task**

- `RisArticleRecord` (request item, `extra="forbid"`): `title: str` (max 5000), `abstract`, `language`, `publication_year`, `publication_month`, `publication_day`, `journal_title`, `journal_issn`, `journal_publisher`, `volume`, `issue`, `pages`, `article_type`, `doi`, `pmid`, `url_landing`, `url_pdf` (all `| None = None`), `keywords: list[str] | None`, `authors: list[str] | None`, `ris_fields: dict[str, list[str]]` (the raw tag map, stored as `source_payload = {"ris_fields": ...}`).
- `RisImportRequest`: `records: list[RisArticleRecord]`, `min_length=1`, `max_length=MAX_RIS_RECORDS` (5000).
- `RisImportFailure`: `index: int` (zero-based position in the request), `reason: Literal["MISSING_TITLE", "INSERT_FAILED"]`.
- `RisImportResult`: `created: int`, `skipped: int`, `failed: list[RisImportFailure]`.
- `ArticleRisImportService(db).import_records(project_id, records) -> RisImportResult`.

- [ ] **Step 1: Write the failing tests**

Create `backend/tests/integration/test_article_ris_import.py`:

```python
"""RIS import service on real Postgres: dedupe, per-row failure isolation, chunked commits."""

from __future__ import annotations

from typing import Any
from uuid import UUID

import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.article import Article
from app.schemas.article_import import RisArticleRecord
from app.services import article_ris_import_service as service_module
from app.services.article_ris_import_service import ArticleRisImportService
from tests.integration.conftest import SEED

P = SEED.primary_project


def _record(title: str = "A RIS study", **fields: Any) -> RisArticleRecord:
    return RisArticleRecord(title=title, ris_fields={"TI": [title]}, **fields)


async def _existing(db: AsyncSession, project_id: UUID = P, **fields: Any) -> Article:
    fields.setdefault("title", "Already here")
    article = Article(project_id=project_id, **fields)
    db.add(article)
    await db.flush()
    return article


async def _ris_count(db: AsyncSession, project_id: UUID = P) -> int:
    return (
        await db.execute(
            select(func.count())
            .select_from(Article)
            .where(Article.project_id == project_id, Article.ingestion_source == "RIS")
        )
    ).scalar_one()


async def test_new_records_are_created_with_provenance(db_session: AsyncSession) -> None:
    result = await ArticleRisImportService(db_session).import_records(
        P,
        [_record("One", doi="10.1/ONE", authors=["Doe, J"]), _record("Two", pmid="999")],
    )

    assert (result.created, result.skipped, result.failed) == (2, 0, [])
    row = (
        await db_session.execute(select(Article).where(Article.project_id == P, Article.title == "One"))
    ).scalar_one()
    assert row.ingestion_source == "RIS"
    assert row.doi == "10.1/one"  # normalised like every other source
    assert row.authors == ["Doe, J"]
    assert row.source_payload == {"ris_fields": {"TI": ["One"]}}


async def test_match_on_pmid_doi_or_url_is_skipped_and_untouched(db_session: AsyncSession) -> None:
    by_pmid = await _existing(db_session, pmid="111", title="Keep me")
    await _existing(db_session, doi="10.1/x")
    await _existing(db_session, url_landing="https://example.org/p")

    result = await ArticleRisImportService(db_session).import_records(
        P,
        [
            _record("new title", pmid="111"),
            _record("other", doi="https://doi.org/10.1/X"),  # prefix and case differ
            _record("third", url_landing="https://example.org/p/"),  # trailing slash differs
            _record("fresh", doi="10.1/fresh"),
        ],
    )

    assert (result.created, result.skipped, result.failed) == (1, 3, [])
    await db_session.refresh(by_pmid)
    assert by_pmid.title == "Keep me"


async def test_duplicate_inside_one_request_is_skipped(db_session: AsyncSession) -> None:
    result = await ArticleRisImportService(db_session).import_records(
        P, [_record("a", doi="10.1/same"), _record("b", doi="10.1/SAME")]
    )

    assert (result.created, result.skipped) == (1, 1)
    assert await _ris_count(db_session) == 1


async def test_the_same_identifier_in_another_project_is_not_a_duplicate(
    db_session: AsyncSession,
) -> None:
    await _existing(db_session, SEED.secondary_project, doi="10.1/shared")

    result = await ArticleRisImportService(db_session).import_records(P, [_record(doi="10.1/shared")])

    assert (result.created, result.skipped) == (1, 0)


async def test_blank_title_fails_with_its_index_and_the_rest_persist(db_session: AsyncSession) -> None:
    result = await ArticleRisImportService(db_session).import_records(
        P, [_record("ok one"), _record("   "), _record("ok two")]
    )

    assert result.created == 2
    assert [(f.index, f.reason) for f in result.failed] == [(1, "MISSING_TITLE")]
    assert await _ris_count(db_session) == 2


async def test_a_database_error_on_one_row_is_isolated(db_session: AsyncSession) -> None:
    # 2**40 overflows the INTEGER column: the INSERT itself fails.
    result = await ArticleRisImportService(db_session).import_records(
        P, [_record("ok one"), _record("overflow", publication_year=2**40), _record("ok two")]
    )

    assert result.created == 2
    assert [(f.index, f.reason) for f in result.failed] == [(1, "INSERT_FAILED")]
    # The session survived the savepoint rollback.
    assert await _ris_count(db_session) == 2


async def test_chunks_commit_independently(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(service_module, "CHUNK_SIZE", 2)
    commits: list[int] = []
    real_commit = db_session.commit

    async def spy() -> None:
        commits.append(1)
        await real_commit()

    monkeypatch.setattr(db_session, "commit", spy)

    result = await ArticleRisImportService(db_session).import_records(
        P, [_record(f"chunked {n}") for n in range(5)]
    )

    assert result.created == 5
    assert len(commits) == 3  # 2 + 2 + 1
```

- [ ] **Step 2: Run the tests; expect FAIL**

`cd "$WT/backend" && uv run pytest tests/integration/test_article_ris_import.py -q -p no:randomly`
Expected: collection error `ModuleNotFoundError: No module named 'app.schemas.article_import'`.

- [ ] **Step 3: Implement the schemas**

Create `backend/app/schemas/article_import.py`:

```python
"""RIS import: the parsed records the browser sends and what became of them. snake_case on the wire."""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

MAX_RIS_RECORDS = 5_000

RisImportFailureReason = Literal["MISSING_TITLE", "INSERT_FAILED"]


class RisArticleRecord(BaseModel):
    """One parsed RIS reference. The server adds the project, the provenance and the identity key."""

    model_config = ConfigDict(extra="forbid")

    title: str = Field(max_length=5_000)
    abstract: str | None = Field(default=None, max_length=100_000)
    language: str | None = Field(default=None, max_length=100)
    publication_year: int | None = None
    publication_month: int | None = None
    publication_day: int | None = None
    journal_title: str | None = Field(default=None, max_length=2_000)
    journal_issn: str | None = Field(default=None, max_length=100)
    journal_publisher: str | None = Field(default=None, max_length=2_000)
    volume: str | None = Field(default=None, max_length=100)
    issue: str | None = Field(default=None, max_length=100)
    pages: str | None = Field(default=None, max_length=100)
    article_type: str | None = Field(default=None, max_length=100)
    doi: str | None = Field(default=None, max_length=500)
    pmid: str | None = Field(default=None, max_length=50)
    url_landing: str | None = Field(default=None, max_length=2_000)
    url_pdf: str | None = Field(default=None, max_length=2_000)
    keywords: list[str] | None = None
    authors: list[str] | None = None
    ris_fields: dict[str, list[str]] = Field(
        description="The record's RIS tags as parsed, kept as the article's source payload."
    )


class RisImportRequest(BaseModel):
    """The parsed records of one RIS file; at most ``MAX_RIS_RECORDS`` per request."""

    model_config = ConfigDict(extra="forbid")

    records: list[RisArticleRecord] = Field(min_length=1, max_length=MAX_RIS_RECORDS)


class RisImportFailure(BaseModel):
    """A record that was not imported."""

    index: int = Field(ge=0, description="Zero-based position of the record in the request.")
    reason: RisImportFailureReason


class RisImportResult(BaseModel):
    """What an RIS import did: ``skipped`` records already match an article of the project."""

    created: int
    skipped: int
    failed: list[RisImportFailure]
```

- [ ] **Step 4: Implement the service**

Create `backend/app/services/article_ris_import_service.py`:

```python
"""RIS import through the canonical article path.

The browser parses the file; this service writes the records. Per project it
serializes with the PubMed import's advisory lock (so neither writer can pass
the dedupe check for the same identity while the other is inserting), then
walks the records in chunks of ``CHUNK_SIZE``: one transaction per chunk, one
savepoint per row so a row the database refuses never takes its neighbours
down. A record matching an article of the project by PMID, DOI or landing URL
(``ArticleRepository.get_by_canonical_identity``, the PubMed lookup) is
skipped and the stored row is left as it is.
"""

from __future__ import annotations

from collections.abc import Sequence
from uuid import UUID

from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.logging import get_logger
from app.models.article import Article
from app.repositories.article_repository import ArticleRepository
from app.schemas.article_import import RisArticleRecord, RisImportFailure, RisImportResult
from app.services.advisory_locks import take_advisory_xact_lock
from app.services.article_source_normalization import normalize_doi, normalize_url
from app.services.pubmed_import_service import PUBMED_IMPORT_LOCK

logger = get_logger(__name__)

CHUNK_SIZE = 100

_IDENTITY_FIELDS = {"title", "pmid", "doi", "url_landing", "ris_fields"}


def _clean(value: str | None) -> str | None:
    return (value or "").strip() or None


class ArticleRisImportService:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db
        self._articles = ArticleRepository(db)

    async def import_records(
        self, project_id: UUID, records: Sequence[RisArticleRecord]
    ) -> RisImportResult:
        created = skipped = 0
        failed: list[RisImportFailure] = []
        for start in range(0, len(records), CHUNK_SIZE):
            await take_advisory_xact_lock(self.db, project_id, PUBMED_IMPORT_LOCK)
            for offset, record in enumerate(records[start : start + CHUNK_SIZE]):
                outcome = await self._write_one(project_id, record)
                if outcome == "created":
                    created += 1
                elif outcome == "skipped":
                    skipped += 1
                else:
                    failed.append(RisImportFailure(index=start + offset, reason=outcome))
            await self.db.commit()
        return RisImportResult(created=created, skipped=skipped, failed=failed)

    async def _write_one(self, project_id: UUID, record: RisArticleRecord) -> str:
        title = record.title.strip()
        if not title:
            return "MISSING_TITLE"
        pmid, doi, url = _clean(record.pmid), normalize_doi(record.doi), normalize_url(record.url_landing)
        existing = await self._articles.get_by_canonical_identity(
            project_id, pmid=pmid, doi=doi, url_landing=url
        )
        if existing is not None:
            return "skipped"
        fields = record.model_dump(exclude=_IDENTITY_FIELDS)
        article = Article(
            project_id=project_id,
            title=title,
            pmid=pmid,
            doi=doi,
            url_landing=url,
            ingestion_source="RIS",
            source_payload={"ris_fields": record.ris_fields},
            **fields,
        )
        try:
            async with self.db.begin_nested():
                await self._articles.create(article)
        except SQLAlchemyError:
            logger.warning("ris_import_row_failed", project_id=str(project_id), exc_info=True)
            return "INSERT_FAILED"
        return "created"
```

- [ ] **Step 5: Lint and verify green**

```bash
cd "$WT/backend" && uv run ruff check --fix . && uv run ruff format .
uv run pytest tests/integration/test_article_ris_import.py -q -p no:randomly
uv run python ../scripts/fitness/check_layered_arch.py && uv run python ../scripts/fitness/check_scope_guards.py
```
Expected: `7 passed`; both fitness scripts exit 0. (The vulture gate runs in Task 2, once the endpoint is the service's caller.)

- [ ] **Step 6: Commit**

```bash
git -C "$WT" add backend/app/schemas/article_import.py backend/app/services/article_ris_import_service.py backend/tests/integration/test_article_ris_import.py
git -C "$WT" commit -m "feat(articles): add RIS import service with chunked, deduped writes

Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>"
```

---

### Task 2: RIS import endpoint, authorization tests, API types

seat: backend. Depends on: Task 1. Parallel with: Tasks 3 and 4.

**Files:**
- Create: `backend/app/api/v1/endpoints/article_ris_import.py`
- Modify: `backend/app/api/v1/router.py` (import the module in the `endpoints` import block and `api_router.include_router(article_ris_import.router, prefix="/projects", tags=["articles"])` next to the `article_delete` registration)
- Create: `backend/tests/integration/test_article_ris_import_api.py`
- Regenerate: `frontend/types/api/openapi.json`, `frontend/types/api/schema.d.ts`

- [ ] **Step 1: Write the failing tests**

Create `backend/tests/integration/test_article_ris_import_api.py`:

```python
"""POST /api/v1/projects/{id}/articles/import/ris — gate order, envelope, dedupe, isolation.

Non-member and missing project answer one 404 (no existence oracle); a member
who is not reviewer-capable (a viewer) gets 403; nothing is written by a
refused call.
"""

from __future__ import annotations

from collections.abc import AsyncGenerator
from uuid import UUID, uuid4

import pytest
import pytest_asyncio
from httpx import AsyncClient
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.main import app
from app.models.article import Article
from tests.integration.conftest import SEED
from tests.integration.helpers import engine_setup
from tests.integration.helpers.screening_fixtures import add_member

client_as_manager = engine_setup.client_as_manager
client_as_reviewer = engine_setup.client_as_reviewer
client_as_outsider = engine_setup.client_as_outsider

_URL = "/api/v1/projects/{pid}/articles/import/ris"


@pytest_asyncio.fixture
async def client_as_viewer(db_session: AsyncSession) -> AsyncGenerator[AsyncClient, None]:
    viewer = await add_member(db_session, SEED.primary_project, "viewer")
    try:
        async with engine_setup.client_as(str(viewer), db_session) as ac:
            yield ac
    finally:
        app.dependency_overrides.clear()


def _record(title: str, **fields: object) -> dict[str, object]:
    return {"title": title, "ris_fields": {"TI": [title]}, **fields}


def _body(*records: dict[str, object]) -> dict[str, object]:
    return {"records": list(records)}


async def _ris_count(db: AsyncSession, project_id: UUID = SEED.primary_project) -> int:
    return (
        await db.execute(
            select(func.count())
            .select_from(Article)
            .where(Article.project_id == project_id, Article.ingestion_source == "RIS")
        )
    ).scalar_one()


async def test_gate_order_and_nothing_written_when_refused(
    db_session: AsyncSession,
    client_as_viewer: AsyncClient,
    client_as_outsider: AsyncClient,
    client_as_manager: AsyncClient,
) -> None:
    url = _URL.format(pid=SEED.primary_project)

    viewer = await client_as_viewer.post(url, json=_body(_record("x")))
    outsider = await client_as_outsider.post(url, json=_body(_record("x")))
    missing = await client_as_manager.post(_URL.format(pid=uuid4()), json=_body(_record("x")))

    assert viewer.status_code == 403, viewer.text
    assert outsider.status_code == 404, outsider.text
    assert missing.status_code == 404, missing.text
    assert missing.json()["error"] == outsider.json()["error"]
    assert await _ris_count(db_session) == 0


@pytest.mark.parametrize("client_name", ["client_as_manager", "client_as_reviewer"])
async def test_reviewer_capable_roles_import(
    request: pytest.FixtureRequest, db_session: AsyncSession, client_name: str
) -> None:
    client: AsyncClient = request.getfixturevalue(client_name)

    response = await client.post(
        _URL.format(pid=SEED.primary_project),
        json=_body(_record("One", doi="10.1/one"), _record("Two", pmid="4242")),
    )

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["ok"] is True
    assert body["data"] == {"created": 2, "skipped": 0, "failed": []}
    assert await _ris_count(db_session) == 2


async def test_duplicates_and_partial_failure_are_reported(
    db_session: AsyncSession, client_as_manager: AsyncClient
) -> None:
    db_session.add(Article(project_id=SEED.primary_project, title="Existing", doi="10.1/dup"))
    await db_session.flush()

    response = await client_as_manager.post(
        _URL.format(pid=SEED.primary_project),
        json=_body(
            _record("dup of stored", doi="10.1/DUP"),
            _record("  "),
            _record("fresh", doi="10.1/fresh"),
            _record("fresh again", doi="10.1/fresh"),
        ),
    )

    assert response.status_code == 200, response.text
    assert response.json()["data"] == {
        "created": 1,
        "skipped": 2,
        "failed": [{"index": 1, "reason": "MISSING_TITLE"}],
    }
    assert await _ris_count(db_session) == 1


async def test_the_body_cannot_name_another_project(
    db_session: AsyncSession, client_as_manager: AsyncClient
) -> None:
    response = await client_as_manager.post(
        _URL.format(pid=SEED.primary_project),
        json=_body(_record("smuggled", project_id=str(SEED.secondary_project))),
    )

    assert response.status_code == 422, response.text
    assert await _ris_count(db_session, SEED.secondary_project) == 0
    assert await _ris_count(db_session) == 0


async def test_every_row_lands_in_the_path_project(
    db_session: AsyncSession, client_as_manager: AsyncClient
) -> None:
    await client_as_manager.post(
        _URL.format(pid=SEED.secondary_project), json=_body(_record("belongs to secondary"))
    )

    assert await _ris_count(db_session, SEED.secondary_project) == 1
    assert await _ris_count(db_session, SEED.primary_project) == 0


async def test_shape_errors_are_422(client_as_manager: AsyncClient) -> None:
    url = _URL.format(pid=SEED.primary_project)

    empty = await client_as_manager.post(url, json={"records": []})
    too_many = await client_as_manager.post(
        url, json=_body(*[_record(f"r{n}") for n in range(5_001)])
    )

    assert empty.status_code == 422
    assert too_many.status_code == 422
```

- [ ] **Step 2: Run the tests; expect FAIL**

`cd "$WT/backend" && uv run pytest tests/integration/test_article_ris_import_api.py -q -p no:randomly`
Expected: failures with 404 on the new route (`Not Found`) in the gate and import tests.

- [ ] **Step 3: Implement the endpoint**

Create `backend/app/api/v1/endpoints/article_ris_import.py`:

```python
"""Import parsed RIS records into a project's article list.

Auth, gate order and envelope only; the writes live in
``app.services.article_ris_import_service``. A non-member and a missing project
both get 404 (``public.is_project_member`` is false for both, so the route is
no existence oracle); a member without a reviewer-capable role (a viewer) gets
403. The browser used to insert these rows one by one through PostgREST, which
let any member write and reported nothing per row.
"""

from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, status

from app.api.deps.security import get_current_user_sub, is_project_member, is_project_reviewer
from app.core.deps import DbSession
from app.schemas.article_import import RisImportRequest, RisImportResult
from app.schemas.common import ApiResponse
from app.services.article_ris_import_service import ArticleRisImportService
from app.utils.rate_limiter import limiter

router = APIRouter()


@router.post(
    "/{project_id}/articles/import/ris",
    response_model=ApiResponse[RisImportResult],
    responses={
        status.HTTP_403_FORBIDDEN: {
            "description": "A member without a reviewer-capable role (a viewer)"
        },
        status.HTTP_404_NOT_FOUND: {"description": "Not a member of the project, or no such project"},
        status.HTTP_422_UNPROCESSABLE_CONTENT: {
            "description": "Empty batch, more than 5000 records, or an unknown or invalid field"
        },
    },
)
@limiter.limit("10/minute")
async def import_ris_articles(
    project_id: UUID,
    body: RisImportRequest,
    request: Request,
    db: DbSession,
    user_sub: UUID = Depends(get_current_user_sub),
) -> ApiResponse[RisImportResult]:
    """Create the new records; skip those already in the project; list the rows that failed."""
    if not await is_project_member(db, project_id, user_sub):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Project not found")
    if not await is_project_reviewer(db, project_id, user_sub):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Reviewer role required")
    result = await ArticleRisImportService(db).import_records(project_id, body.records)
    return ApiResponse.success(result, trace_id=getattr(request.state, "trace_id", None))
```

Register it in `backend/app/api/v1/router.py`: add `article_ris_import` to the import list (alphabetical, next to `article_delete`) and

```python
api_router.include_router(
    article_ris_import.router,
    prefix="/projects",
    tags=["articles"],
)
```

directly after the `article_delete` registration.

- [ ] **Step 4: Lint, run the tests, and the gates**

```bash
cd "$WT/backend" && uv run ruff check --fix . && uv run ruff format .
uv run pytest tests/integration/test_article_ris_import.py tests/integration/test_article_ris_import_api.py -q -p no:randomly
cd "$WT" && for s in check_layered_arch check_api_response_envelope check_response_descriptions check_scope_guards; do python3 scripts/fitness/$s.py || echo "FAIL $s"; done
cd "$WT/backend" && uv run python ../scripts/vulture_baseline.py --help >/dev/null 2>&1; cd "$WT" && python3 scripts/vulture_baseline.py 2>&1 | tail -3
```
Expected: `13 passed`; no `FAIL` lines; the vulture ratchet reports no new finding (check the script's exact invocation in `backend/AGENTS.md` § Dead code if it needs `--exec`). Run `ls scripts/fitness | grep -i "mcp\|response\|envelope"` if a script name above differs and use the real names.

- [ ] **Step 5: Regenerate the API types**

```bash
cd "$WT" && npm run generate:api-types
git -C "$WT" diff --stat frontend/types/api
```
Expected: both generated files change; the diff adds `RisArticleRecord`, `RisImportRequest`, `RisImportFailure`, `RisImportResult` and the `/api/v1/projects/{project_id}/articles/import/ris` path, and nothing unrelated.

- [ ] **Step 6: Commit**

```bash
git -C "$WT" add backend/app/api/v1/endpoints/article_ris_import.py backend/app/api/v1/router.py backend/tests/integration/test_article_ris_import_api.py frontend/types/api/openapi.json frontend/types/api/schema.d.ts
git -C "$WT" commit -m "feat(articles): add POST /projects/{id}/articles/import/ris

Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>"
```

---

### Task 3: `useCreateProject`: navigate on create, a failed create stays

seat: frontend. Depends on: none. Parallel with: Tasks 1, 2 and 4 (disjoint files).

**Files:**
- Create: `frontend/hooks/useCreateProject.ts`
- Modify: `frontend/pages/Dashboard.tsx` (delete `handleCreateProject`, `creating`, `createProject`/`queryClient`/`projectsListKey` imports if now unused; use the hook)
- Modify: `frontend/components/layout/SidebarHeader.tsx` (same)
- Modify: `frontend/components/project/AddProjectDialog.tsx` (`onProjectCreate` returns `Promise<boolean | void>`; reset the form only when the result is not `false`)
- Create: `frontend/test/Dashboard.create.test.tsx`
- Modify: `frontend/test/AddProjectDialog.validation.test.tsx` (add one case)

Behaviour: success invalidates the project list, closes the dialog, then navigates to `/projects/<id>` exactly once (bare project URL = Articles after slice `routing`); failure toasts, returns `false`, keeps the dialog open with the typed values.

- [ ] **Step 1: Write the failing tests**

Create `frontend/test/Dashboard.create.test.tsx`:

```tsx
/**
 * Creating a project from the hub opens it; a failed create keeps the dialog
 * and the typed name. Same hook backs the sidebar switcher's "New project".
 */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {MemoryRouter, Route, Routes, useLocation} from 'react-router';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({user: {id: 'u1'}, session: null, loading: false, signOut: vi.fn()}),
}));
vi.mock('@/hooks/useArchiveProject', () => ({useArchiveProject: () => ({mutate: vi.fn()})}));
vi.mock('@/hooks/useProjectsQuery', () => ({
  useProjectsQuery: () => ({data: [], isLoading: false, isError: false, refetch: vi.fn()}),
  projectsListKey: (userId: string) => ['projects', 'list', {userId}],
}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn()}}));
vi.mock('@/services/projectsService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/projectsService')>()),
  createProject: vi.fn(),
}));

import {toast} from 'sonner';

import {project as copy} from '@/lib/copy/project';
import Dashboard from '@/pages/Dashboard';
import {createProject} from '@/services/projectsService';

function Where() {
  const location = useLocation();
  return <div data-testid="where">{location.pathname}</div>;
}

function renderHub() {
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/']}>
        <Routes>
          <Route path="/" element={<><Dashboard/><Where/></>}/>
          <Route path="/projects/:projectId" element={<Where/>}/>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function fillAndSubmit(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(screen.getAllByRole('button', {name: /new project|create project/i})[0]);
  await user.type(await screen.findByPlaceholderText(copy.addDialogNamePlaceholder), name);
  await user.click(screen.getByRole('button', {name: copy.addDialogCreateProject}));
}

beforeEach(() => vi.clearAllMocks());

describe('creating a project from the hub', () => {
  it('opens the returned project once', async () => {
    vi.mocked(createProject).mockResolvedValue({ok: true, data: {projectId: 'new-1'}});
    const user = userEvent.setup();
    renderHub();

    await fillAndSubmit(user, 'Fresh review');

    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/projects/new-1'));
    expect(createProject).toHaveBeenCalledTimes(1);
  });

  it('stays in the dialog with the typed name when the create fails', async () => {
    vi.mocked(createProject).mockResolvedValue({ok: false, error: new Error('rpc failed')});
    const user = userEvent.setup();
    renderHub();

    await fillAndSubmit(user, 'Fresh review');

    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(screen.getByTestId('where')).toHaveTextContent('/');
    expect(screen.getByPlaceholderText(copy.addDialogNamePlaceholder)).toHaveValue('Fresh review');
  });
});
```

Append to `frontend/test/AddProjectDialog.validation.test.tsx` (inside a new `describe`):

```tsx
describe('AddProjectDialog after a failed create', () => {
    it('keeps the typed values when onProjectCreate resolves false', async () => {
        onProjectCreate.mockResolvedValue(false);
        renderDialog();

        await userEvent.type(nameInput(), 'Keep this name');
        await submit();

        expect(onProjectCreate).toHaveBeenCalledTimes(1);
        expect(nameInput()).toHaveValue('Keep this name');
    });
});
```

- [ ] **Step 2: Run; expect FAIL**

`npx vitest run frontend/test/Dashboard.create.test.tsx frontend/test/AddProjectDialog.validation.test.tsx`
Expected: Dashboard test 1 fails (location stays `/`); the dialog test fails (value reset to empty).

- [ ] **Step 3: Implement**

`frontend/hooks/useCreateProject.ts`:

```ts
/**
 * Creating a project from either entry point (the hub and the sidebar
 * switcher): one rule for the success path. A created project is opened once,
 * on its bare URL (the Articles section); a failed create toasts and reports
 * `false` so the dialog stays open with what the user typed.
 */
import {useQueryClient} from '@tanstack/react-query';
import {useState} from 'react';
import {useNavigate} from 'react-router';
import {toast} from 'sonner';

import {useAuth} from '@/contexts/AuthContext';
import {projectsListKey} from '@/hooks/useProjectsQuery';
import {t} from '@/lib/copy';
import {createProject} from '@/services/projectsService';

export function useCreateProject(onCreated?: () => void) {
  const {user} = useAuth();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [isCreating, setIsCreating] = useState(false);

  const create = async (data: {name: string; description?: string}): Promise<boolean> => {
    if (!user?.id) {
      toast.error(t('pages', 'dashboardAuthRequired'));
      return false;
    }
    setIsCreating(true);
    const result = await createProject(data.name, data.description);
    setIsCreating(false);
    if (!result.ok) {
      toast.error(`${t('pages', 'dashboardErrorCreating')}: ${result.error.message}`);
      return false;
    }
    toast.success(t('pages', 'dashboardProjectCreated'));
    await queryClient.invalidateQueries({queryKey: projectsListKey(user.id)});
    onCreated?.();
    navigate(`/projects/${result.data.projectId}`);
    return true;
  };

  return {create, isCreating};
}
```

`AddProjectDialog.tsx`: change the prop type to `onProjectCreate: (data: { name: string; description?: string }) => Promise<boolean | void>;` and `onSubmit` to

```tsx
    const onSubmit = async (values: FormValues) => {
        const created = await onProjectCreate({
            name: values.name.trim(),
            description: values.description?.trim() || undefined,
        });
        if (created !== false) form.reset();
    };
```

`Dashboard.tsx`: delete `creating` state, `handleCreateProject`, and the now-unused imports (`createProject`, `projectsListKey`, `useQueryClient`, `useAuth` only if nothing else uses it; `user` is still used for `ProjectRow userId`, keep `useAuth`). Add `const {create: handleCreateProject, isCreating: creating} = useCreateProject(() => setAddDialogOpen(false));` and keep `onProjectCreate={handleCreateProject}` / `isCreating={creating}`; the New Project button's `disabled={creating}` stays. `SidebarHeader.tsx`: same, `useCreateProject(() => setShowAddDialog(false))`; delete `handleCreateProject`, `isCreating` state, and the `switchProject(result.data.projectId)` call (menu items keep `switchProject`).

- [ ] **Step 4: Verify**

```bash
npx vitest run frontend/test/Dashboard.create.test.tsx frontend/test/AddProjectDialog.validation.test.tsx frontend/test/Dashboard.hub.test.tsx frontend/components/layout/SidebarHeader.test.tsx
npm run typecheck && npm run lint
npx knip --no-tag-hints && npx knip --production --no-tag-hints
```
Expected: all green; typecheck, lint and both knip modes exit 0 with no findings. Fix a test that still expects `switchProject` after create (none known).

- [ ] **Step 5: Commit**

```bash
git -C "$WT" add frontend/hooks/useCreateProject.ts frontend/pages/Dashboard.tsx frontend/components/layout/SidebarHeader.tsx frontend/components/project/AddProjectDialog.tsx frontend/test/Dashboard.create.test.tsx frontend/test/AddProjectDialog.validation.test.tsx
git -C "$WT" commit -m "feat(projects): open the new project after create from the hub and the switcher

Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>"
```

---

### Task 4: Project read classification and Articles read states

seat: frontend. Depends on: none (reads the post-routing `ProjectContext`). Parallel with: Tasks 1, 2 and 3.

**Files:**
- Modify: `frontend/services/projectsService.ts` (`ProjectReadError`, classified `loadProjectById`)
- Modify: `frontend/lib/query-keys/articles.ts` (`library` key, `invalidateProjectArticles`)
- Create: `frontend/hooks/shared/useLibraryArticlesQuery.ts`
- Create: `frontend/components/articles/ArticlesListSkeleton.tsx`
- Modify: `frontend/pages/ProjectView.tsx`
- Modify: `frontend/lib/copy/project.ts`, `frontend/lib/copy/articles.ts` (new keys)
- Create: `frontend/test/services/projectsService.loadProjectById.test.ts`
- Create: `frontend/test/pages/ProjectView.states.test.tsx`
- Modify: `frontend/test/pages/ProjectView.screeningTabs.test.tsx` (the load-count assertions keep working through the query; adjust only if they break)

Copy keys to add: `project.viewLoading` "Loading project…", `project.viewNotFound` "Project not found", `project.viewForbiddenTitle` "You do not have access to this project", `project.viewForbiddenBody` "Ask a project manager to add you.", `project.viewBackToProjects` "Back to projects", `project.viewErrorTitle` "Could not load the project", `project.viewErrorMessage` "Something went wrong while loading this project. Try again.", `articles.listLoading` "Loading articles", `articles.loadErrorTitle` "Could not load articles", `articles.loadErrorMessage` "The article list failed to load. Try again."

- [ ] **Step 1: Write the failing tests**

`frontend/test/services/projectsService.loadProjectById.test.ts`:

```ts
import {beforeEach, describe, expect, it, vi} from 'vitest';

const single = vi.hoisted(() => vi.fn());
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {from: () => ({select: () => ({eq: () => ({single})})})},
}));

import {loadProjectById, ProjectReadError} from '@/services/projectsService';

beforeEach(() => single.mockReset());

describe('loadProjectById failure kinds', () => {
  it.each([
    ['zero rows (RLS or missing)', {error: {code: 'PGRST116', message: 'no rows'}, status: 406}, 'not_found'],
    ['HTTP 403', {error: {code: 'PGRST301', message: 'denied'}, status: 403}, 'forbidden'],
    ['insufficient privilege', {error: {code: '42501', message: 'denied'}, status: 401}, 'forbidden'],
    ['anything else', {error: {code: '57014', message: 'timeout'}, status: 500}, 'failed'],
  ])('%s -> %s', async (_label, response, kind) => {
    single.mockResolvedValue({data: null, ...response});

    const result = await loadProjectById('p1');

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toBeInstanceOf(ProjectReadError);
      expect((result.error as ProjectReadError).kind).toBe(kind);
    }
  });

  it('returns the row on success', async () => {
    single.mockResolvedValue({data: {id: 'p1', name: 'P'}, error: null, status: 200});
    expect(await loadProjectById('p1')).toEqual({ok: true, data: {id: 'p1', name: 'P'}});
  });
});
```

`frontend/test/pages/ProjectView.states.test.tsx`:

```tsx
/**
 * ProjectView's read states (spec §5.2): a slow or failed article read never
 * renders the list (so never the empty-project state); a failed project read
 * offers retry; a 403-class read is "no access", not "not found".
 */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {MemoryRouter, Route, Routes} from 'react-router';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn(), warning: vi.fn()}}));
vi.mock('@/services/projectsService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/projectsService')>()),
  loadProjectById: vi.fn(),
  loadProjectArticles: vi.fn(),
}));
vi.mock('@/components/articles/ArticlesSplitShell', () => ({
  ArticlesSplitShell: ({list}: {list: (p: {onArticleClick: () => void}) => React.ReactNode}) => (
    <div>{list({onArticleClick: vi.fn()})}</div>
  ),
}));
vi.mock('@/components/articles/ArticlesList', () => ({
  ArticlesList: ({articles}: {articles: unknown[]}) => <div data-testid="articles-list">{articles.length} rows</div>,
}));
vi.mock('@/components/articles/ZoteroImportDialog', () => ({ZoteroImportDialog: () => null}));
vi.mock('@/components/articles/RISImportDialog', () => ({RISImportDialog: () => null}));

import ProjectView from '@/pages/ProjectView';
import {ProjectProvider} from '@/contexts/ProjectContext';
import {articles as copy} from '@/lib/copy/articles';
import {project as projectCopy} from '@/lib/copy/project';
import {loadProjectArticles, loadProjectById, ProjectReadError} from '@/services/projectsService';

const PROJECT = {id: 'p1', name: 'Project', description: null, review_title: null, condition_studied: null};

function renderView() {
  const client = new QueryClient({defaultOptions: {queries: {retry: false, gcTime: 0}}});
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/projects/p1']}>
        <ProjectProvider>
          <Routes>
            <Route path="/projects/:projectId" element={<ProjectView/>}/>
          </Routes>
        </ProjectProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(loadProjectById).mockResolvedValue({ok: true, data: PROJECT} as never);
});

describe('Articles read states', () => {
  it('shows a loading skeleton, not the list, while the read is pending', async () => {
    vi.mocked(loadProjectArticles).mockReturnValue(new Promise(() => {}));
    renderView();

    expect(await screen.findByRole('status', {name: copy.listLoading})).toBeInTheDocument();
    expect(screen.queryByTestId('articles-list')).toBeNull();
  });

  it('shows an error with retry on a failed read, then the list after retry', async () => {
    vi.mocked(loadProjectArticles)
      .mockResolvedValueOnce({ok: false, error: new Error('boom')} as never)
      .mockResolvedValueOnce({ok: true, data: [{id: 'a1'}, {id: 'a2'}]} as never);
    const user = userEvent.setup();
    renderView();

    expect(await screen.findByText(copy.loadErrorTitle)).toBeInTheDocument();
    expect(screen.queryByTestId('articles-list')).toBeNull();

    await user.click(screen.getByRole('button', {name: /try again/i}));

    expect(await screen.findByTestId('articles-list')).toHaveTextContent('2 rows');
  });

  it('mounts the list with zero rows only after a successful empty read', async () => {
    vi.mocked(loadProjectArticles).mockResolvedValue({ok: true, data: []} as never);
    renderView();

    expect(await screen.findByTestId('articles-list')).toHaveTextContent('0 rows');
  });
});

describe('Project read states', () => {
  beforeEach(() => {
    vi.mocked(loadProjectArticles).mockResolvedValue({ok: true, data: []} as never);
  });

  it('not found', async () => {
    vi.mocked(loadProjectById).mockResolvedValue({ok: false, error: new ProjectReadError('x', 'not_found')});
    renderView();
    expect(await screen.findByText(projectCopy.viewNotFound)).toBeInTheDocument();
  });

  it('forbidden is no-access, not not-found', async () => {
    vi.mocked(loadProjectById).mockResolvedValue({ok: false, error: new ProjectReadError('x', 'forbidden')});
    renderView();
    expect(await screen.findByText(projectCopy.viewForbiddenTitle)).toBeInTheDocument();
    expect(screen.queryByText(projectCopy.viewNotFound)).toBeNull();
  });

  it('a failed read offers retry', async () => {
    vi.mocked(loadProjectById)
      .mockResolvedValueOnce({ok: false, error: new ProjectReadError('x', 'failed')})
      .mockResolvedValueOnce({ok: true, data: PROJECT} as never);
    const user = userEvent.setup();
    renderView();

    expect(await screen.findByText(projectCopy.viewErrorTitle)).toBeInTheDocument();
    await user.click(screen.getByRole('button', {name: /try again/i}));

    await waitFor(() => expect(screen.getByTestId('articles-list')).toBeInTheDocument());
  });
});
```

- [ ] **Step 2: Run; expect FAIL**

`npx vitest run frontend/test/services/projectsService.loadProjectById.test.ts frontend/test/pages/ProjectView.states.test.tsx`
Expected: import error for `ProjectReadError`; states tests fail.

- [ ] **Step 3: Implement**

`projectsService.ts`: add and use

```ts
export type ProjectReadFailure = 'not_found' | 'forbidden' | 'failed';

/** A failed project read, tagged so the view can tell "no such project" from "not yours" from "try again". */
export class ProjectReadError extends Error {
  constructor(message: string, readonly kind: ProjectReadFailure) {
    super(message);
    this.name = 'ProjectReadError';
  }
}

function classifyProjectRead(error: {code?: string}, status: number): ProjectReadFailure {
  if (status === 403 || error.code === '42501') return 'forbidden';
  // Zero rows: what RLS returns to a non-member, on purpose the same as a missing project.
  if (error.code === 'PGRST116') return 'not_found';
  return 'failed';
}
```

and in `loadProjectById`: `const {data, error, status} = await supabase...single(); if (error) throw new ProjectReadError(error.message, classifyProjectRead(error, status));`.

`articles.ts` key factory: add `library: (projectId: string) => [...articleKeys.all, 'library', projectId] as const,` and

```ts
import type {QueryClient} from '@tanstack/react-query';

/** An article was created, imported, edited or deleted: refetch every list of the project's articles. */
export function invalidateProjectArticles(queryClient: QueryClient, projectId: string): Promise<void> {
  return Promise.all([
    queryClient.invalidateQueries({queryKey: articleKeys.byProject(projectId)}),
    queryClient.invalidateQueries({queryKey: articleKeys.library(projectId)}),
  ]).then(() => undefined);
}
```

Export it from `frontend/lib/query-keys/index.ts` the same way `articleKeys` is (read the file; add the export).

`useLibraryArticlesQuery.ts`:

```ts
/**
 * The Articles page's list: the full list projection, one cache entry
 * (`articleKeys.library`). Not `articleKeys.byProject`, which caches the
 * 5-column projection the extraction dashboards read.
 */
import {useQuery} from '@tanstack/react-query';

import {articleKeys} from '@/lib/query-keys';
import {loadProjectArticles} from '@/services/projectsService';
import type {Article} from '@/types/article';

export function useLibraryArticlesQuery(projectId: string) {
  return useQuery<Article[], Error>({
    queryKey: articleKeys.library(projectId),
    enabled: !!projectId,
    refetchOnMount: 'always',
    queryFn: async () => {
      const result = await loadProjectArticles(projectId);
      if (!result.ok) throw result.error;
      return result.data;
    },
  });
}
```

`ArticlesListSkeleton.tsx`: a `div role="status" aria-label={t('articles','listLoading')}` with a toolbar-height bar (`h-10`) and 8 rows of `<Skeleton className="h-9 w-full"/>` (`@/components/ui/skeleton`), edge budget per `frontend-ux` §6 (no extra gutters beyond the table's own).

`ProjectView.tsx` edits:
1. Delete `articles`/`loading` state, `loadArticles`, and the `toast`/`console.error` project-failure code. Add `type ProjectLoad = {status: 'loading'} | {status: 'ready'} | {status: 'failed'; kind: ProjectReadFailure}` state, `useLibraryArticlesQuery(projectId || '')`, and `const refreshArticles = () => void invalidateProjectArticles(queryClient, projectId || '')`.
2. `loadProject` sets `{status: 'ready'}` after `setContextProject`, or `{status: 'failed', kind: result.error instanceof ProjectReadError ? result.error.kind : 'failed'}`. `retryProject` bumps `projectLoadRef`, sets loading, and runs `loadProject` from a microtask (same pattern as the mount effect). The "new project selected" render-time adjustment sets `{status: 'loading'}`.
3. `useImportRunTracker(projectId || '', refreshArticles)`; `onArticlesChange={refreshArticles}`; `onComplete` of the shell calls `refreshArticles()`; `onImportComplete` calls `refreshArticles()` and `invalidateScreening`.
4. Early returns, all copy via `t('project', ...)`: loading spinner (`viewLoading`); `forbidden` -> centered title/body with a `<Link to="/">` `viewBackToProjects`; `failed` -> `<ErrorState title={viewErrorTitle} message={viewErrorMessage} onRetry={retryProject}/>`; `not_found` -> `viewNotFound`.
5. In the Articles list slot:

```tsx
list={({onArticleClick}) => {
    if (articlesQuery.data === undefined) {
        return articlesQuery.isError ? (
            <ErrorState
                title={t('articles', 'loadErrorTitle')}
                message={t('articles', 'loadErrorMessage')}
                onRetry={() => void articlesQuery.refetch()}
            />
        ) : (
            <ArticlesListSkeleton/>
        );
    }
    return <ArticlesList articles={articlesQuery.data} ... />;
}}
```

(A failed background refetch keeps the rows already loaded: `data` stays defined.)

- [ ] **Step 4: Verify**

```bash
npx vitest run frontend/test/services/projectsService.loadProjectById.test.ts frontend/test/pages/ProjectView.states.test.tsx frontend/test/pages/ProjectView.screeningTabs.test.tsx frontend/test/projectsService.loadProjectArticles.test.ts
npm run typecheck && npm run lint
npx knip --no-tag-hints && npx knip --production --no-tag-hints
python3 scripts/fitness/check_copy_keys.py && python3 scripts/fitness/check_react_query_keys.py
```
Expected: green. `ProjectView.screeningTabs.test.tsx` still asserts `loadProjectArticles` is called twice after an import: it must pass unchanged (invalidation refetches the active query). If `projectsService` partial mocking elsewhere omits `ProjectReadError`, add it via `importOriginal` as in the new test.

- [ ] **Step 5: Commit**

```bash
git -C "$WT" add -A frontend
git -C "$WT" commit -m "feat(projects): distinguish project and article read states in ProjectView

Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>"
```

---

### Task 5: RIS write path: service, hook, parser, dialog result state

seat: frontend. Depends on: Task 2 (generated types) and Task 4 (`invalidateProjectArticles`). Parallel with Task 6, see the task map note on `frontend/lib/copy/articles.ts`.

**Files:**
- Create: `frontend/services/articleImportService.ts`
- Create: `frontend/hooks/articles/useImportRis.ts` (create the directory if absent)
- Modify: `frontend/lib/risParser.ts` (`mapRisRecordToArticle(record)` returns the API record type; delete `ArticleInsertPayload`, the `Json` import and the always-null fields)
- Modify: `frontend/components/articles/RISImportDialog.tsx` (mutation, in-flight disable, result state, Go to Screening)
- Modify: `frontend/lib/copy/articles.ts`
- Modify: `scripts/fitness/check_frontend_data_path.baseline` (via `--update-baseline`)
- Create: `frontend/test/services/articleImportService.test.ts`
- Create: `frontend/lib/risParser.test.ts`
- Create: `frontend/test/components/RISImportDialog.test.tsx`

Copy: add `risResultCreated` "{{n}} imported", `risResultSkipped` "{{n}} already in the project", `risResultFailed` "{{n}} could not be imported", `risFailedRow` "Record {{n}}: {{title}} ({{reason}})", `risReasonMissingTitle` "no title", `risReasonInsertFailed` "could not be saved", `risGoToScreening` "Go to Screening", `risDone` "Done", `risTooMany` "This file has more than {{max}} records. Split it and import the parts." Delete `risSuccessCount`, `risFailCount`, `risNoImported` (unused after the rewrite; confirm with `check_copy_keys.py`).

- [ ] **Step 1: Write the failing tests**

`frontend/test/services/articleImportService.test.ts`:

```ts
import {beforeEach, describe, expect, it, vi} from 'vitest';

const apiClientMock = vi.hoisted(() => vi.fn());
vi.mock('@/integrations/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/integrations/api/client')>()),
  apiClient: apiClientMock,
}));

import {ApiError} from '@/integrations/api/client';
import {importRisRecords} from '@/services/articleImportService';

beforeEach(() => apiClientMock.mockReset());

describe('importRisRecords', () => {
  it('POSTs the records to the RIS route and returns the result', async () => {
    apiClientMock.mockResolvedValueOnce({created: 1, skipped: 0, failed: []});
    const records = [{title: 'T', ris_fields: {TI: ['T']}}];

    const result = await importRisRecords('p1', records);

    expect(apiClientMock).toHaveBeenCalledWith('/api/v1/projects/p1/articles/import/ris', {
      method: 'POST',
      body: {records},
    });
    expect(result).toEqual({ok: true, data: {created: 1, skipped: 0, failed: []}});
  });

  it('keeps the server message on a 403', async () => {
    apiClientMock.mockRejectedValueOnce(new ApiError('FORBIDDEN', 'Reviewer role required', 403));
    const result = await importRisRecords('p1', [{title: 'T', ris_fields: {}}]);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toBe('Reviewer role required');
  });
});
```

`frontend/lib/risParser.test.ts`:

```ts
import {describe, expect, it} from 'vitest';

import {mapRisRecordToArticle, parseRisFile} from '@/lib/risParser';

const FILE = [
  'TY  - JOUR', 'TI  - A trial', 'AU  - Doe, J', 'AU  - Roe, R', 'PY  - 2021', 'DO  - 10.1/abc',
  'KW  - a; b', 'UR  - https://x.org/a', 'UR  - https://x.org/a.pdf', 'ER  - ', '',
].join('\n');

describe('mapRisRecordToArticle', () => {
  it('maps a record to the import payload with no project id and no null-only columns', () => {
    const [record] = parseRisFile(FILE);
    const mapped = mapRisRecordToArticle(record);

    expect(mapped).toMatchObject({
      title: 'A trial',
      authors: ['Doe, J', 'Roe, R'],
      publication_year: 2021,
      doi: '10.1/abc',
      keywords: ['a', 'b'],
      url_landing: 'https://x.org/a',
      url_pdf: 'https://x.org/a.pdf',
      ris_fields: record.fields,
    });
    expect(mapped).not.toHaveProperty('project_id');
    expect(mapped).not.toHaveProperty('ingestion_source');
    expect(mapped).not.toHaveProperty('journal_eissn');
  });
});
```

`frontend/test/components/RISImportDialog.test.tsx` (MSW, real hook; copy the `vi.mock('@/integrations/supabase/client', ...)` and `ok`/`fail` shapes from `frontend/components/screening/__tests__/FullTextWorkspace.test.tsx` / `screeningWorkspace.fixtures.tsx`):

```tsx
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {MemoryRouter} from 'react-router';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn()}}));

import {RISImportDialog} from '@/components/articles/RISImportDialog';
import {articleKeys} from '@/lib/query-keys';
import {screeningKeys} from '@/lib/query-keys/screening';
import {server} from '@/test/mocks/server';

const URL = '*/api/v1/projects/:projectId/articles/import/ris';
const ok = (data: unknown) => HttpResponse.json({ok: true, data});
const RIS = (n: number) =>
  Array.from({length: n}, (_, i) => `TY  - JOUR\nTI  - Study ${i + 1}\nDO  - 10.1/${i}\nER  - \n`).join('\n');

function setup(onImportComplete = vi.fn()) {
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  const view = render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/projects/p1']}>
        <RISImportDialog open onOpenChange={vi.fn()} projectId="p1" onImportComplete={onImportComplete}/>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return {invalidate, onImportComplete, view};
}

async function pick(n: number) {
  const input = document.getElementById('ris-file-input') as HTMLInputElement;
  await userEvent.upload(input, new File([RIS(n)], 'refs.ris', {type: 'text/plain'}));
  await screen.findByText(/record\(s\) found/);
}

beforeEach(() => vi.clearAllMocks());

describe('RISImportDialog write path', () => {
  it('sends the parsed records, shows created/skipped, offers Go to Screening and invalidates', async () => {
    let body: {records: Array<{title: string}>} | null = null;
    server.use(
      http.post(URL, async ({request}) => {
        body = (await request.json()) as typeof body;
        return ok({created: 2, skipped: 1, failed: []});
      }),
    );
    const {invalidate, onImportComplete} = setup();
    await pick(3);

    await userEvent.click(screen.getByRole('button', {name: /^Import 3/}));

    expect(await screen.findByText('2 imported')).toBeInTheDocument();
    expect(screen.getByText('1 already in the project')).toBeInTheDocument();
    expect(body!.records.map((r) => r.title)).toEqual(['Study 1', 'Study 2', 'Study 3']);
    expect(screen.getByRole('link', {name: 'Go to Screening'})).toHaveAttribute('href', expect.stringContaining('tab=screening'));
    expect(onImportComplete).toHaveBeenCalledTimes(1);
    expect(invalidate).toHaveBeenCalledWith({queryKey: articleKeys.byProject('p1')});
    expect(invalidate).toHaveBeenCalledWith({queryKey: screeningKeys.project('p1')});
  });

  it('a partial failure lists the failed rows and keeps the created ones', async () => {
    server.use(http.post(URL, () => ok({created: 2, skipped: 0, failed: [{index: 1, reason: 'MISSING_TITLE'}]})));
    setup();
    await pick(3);

    await userEvent.click(screen.getByRole('button', {name: /^Import 3/}));

    expect(await screen.findByText('2 imported')).toBeInTheDocument();
    expect(screen.getByText('1 could not be imported')).toBeInTheDocument();
    expect(screen.getByText(/Record 2: Study 2/)).toBeInTheDocument();
    expect(screen.getByRole('link', {name: 'Go to Screening'})).toBeInTheDocument();
  });

  it('offers no Go to Screening when nothing was created', async () => {
    server.use(http.post(URL, () => ok({created: 0, skipped: 3, failed: []})));
    const {onImportComplete} = setup();
    await pick(3);
    await userEvent.click(screen.getByRole('button', {name: /^Import 3/}));

    expect(await screen.findByText('3 already in the project')).toBeInTheDocument();
    expect(screen.queryByRole('link', {name: 'Go to Screening'})).toBeNull();
    expect(onImportComplete).not.toHaveBeenCalled();
  });

  it('disables the trigger and Cancel while the request is in flight', async () => {
    server.use(http.post(URL, () => new Promise<never>(() => {})));
    setup();
    await pick(2);

    await userEvent.click(screen.getByRole('button', {name: /^Import 2/}));

    await waitFor(() => expect(screen.getByRole('button', {name: /Importing/})).toBeDisabled());
    expect(screen.getByRole('button', {name: 'Cancel'})).toBeDisabled();
  });

  it('shows the server error and keeps the file so the user can retry', async () => {
    server.use(http.post(URL, () => HttpResponse.json({ok: false, error: {code: 'FORBIDDEN', message: 'Reviewer role required'}}, {status: 403})));
    setup();
    await pick(2);

    await userEvent.click(screen.getByRole('button', {name: /^Import 2/}));

    expect(await screen.findByRole('alert')).toHaveTextContent('Reviewer role required');
    expect(screen.getByRole('button', {name: /^Import 2/})).toBeEnabled();
  });
});
```

- [ ] **Step 2: Run; expect FAIL**

`npx vitest run frontend/test/services/articleImportService.test.ts frontend/lib/risParser.test.ts frontend/test/components/RISImportDialog.test.tsx`
Expected: module-not-found for `articleImportService`; mapping test fails on `project_id`; dialog tests fail (no result state).

- [ ] **Step 3: Implement**

`articleImportService.ts`:

```ts
/**
 * Reference import service. RIS records are parsed in the browser and written
 * by the API (`POST /api/v1/projects/{id}/articles/import/ris`); the server
 * dedupes, chunks and reports per row. The route needs a reviewer-capable
 * role: a viewer's attempt comes back as an ApiError 403, a non-member's as 404.
 *
 * NOTE: toast and message presentation belong to the caller.
 */
import {apiClient} from '@/integrations/api/client';
import type {components} from '@/types/api/schema';
import {toResult, type ErrorResult} from '@/lib/error-utils';

export type RisArticleRecord = components['schemas']['RisArticleRecord'];
export type RisImportResult = components['schemas']['RisImportResult'];
type RisImportRequest = components['schemas']['RisImportRequest'];

export function importRisRecords(
  projectId: string,
  records: RisArticleRecord[],
): Promise<ErrorResult<RisImportResult>> {
  const body: RisImportRequest = {records};
  return toResult(
    () => apiClient<RisImportResult>(`/api/v1/projects/${projectId}/articles/import/ris`, {method: 'POST', body}),
    'articleImportService.importRisRecords',
  );
}
```

`useImportRis.ts`:

```ts
/**
 * The RIS import mutation. A batch that created at least one article
 * refreshes every article list of the project (`articleKeys.byProject` and
 * `articleKeys.library`) and every screening read (`screeningKeys.project`:
 * config, queue and PRISMA counts all change with the article set).
 */
import {useMutation, useQueryClient} from '@tanstack/react-query';

import {invalidateProjectArticles} from '@/lib/query-keys/articles';
import {invalidateScreening} from '@/lib/query-keys/screening';
import {importRisRecords, type RisArticleRecord, type RisImportResult} from '@/services/articleImportService';

export function useImportRis(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation<RisImportResult, Error, RisArticleRecord[]>({
    mutationFn: async (records) => {
      const result = await importRisRecords(projectId, records);
      if (!result.ok) throw result.error;
      return result.data;
    },
    onSuccess: (result) => {
      if (result.created === 0) return;
      void invalidateProjectArticles(queryClient, projectId);
      void invalidateScreening(queryClient, projectId);
    },
  });
}
```

`risParser.ts`: change the signature to `mapRisRecordToArticle(record: ParsedRisRecord): RisArticleRecord` where `type RisArticleRecord = components['schemas']['RisArticleRecord']` is imported from `@/types/api/schema`; return `{title, abstract, language, publication_year, publication_month, publication_day, journal_title, journal_issn: first(record,'SN'), journal_publisher: first(record,'PB'), volume, issue, pages: buildPages(record), article_type: first(record,'TY'), doi, pmid, keywords, authors: authors.length > 0 ? authors : null, url_landing, url_pdf, ris_fields: record.fields}`; delete `ArticleInsertPayload` and the `Json` import. Keep `parseRisFile`, `ParsedRisRecord` and helpers.

`RISImportDialog.tsx` rewrite of the write half (keep the file-pick and preview code):
- Remove the `supabase` and `toast` imports and the insert loop. `const importRis = useImportRis(projectId)`; `importing = importRis.isPending`; state `result: RisImportResult | null`.
- `handleImport`: if `records.length > MAX_RIS_RECORDS (5000)` set `error = t('articles','risTooMany').replace('{{max}}','5000')` and return; else `importRis.mutate(records.map(mapRisRecordToArticle), {onSuccess: (r) => {setResult(r); if (r.created > 0) onImportComplete?.();}, onError: (e) => setError(e.message)})`. The file and preview stay on error so the user can retry; the dialog no longer closes on success.
- Result view (replaces the preview when `result` is set): three text lines (`risResultCreated`, `risResultSkipped`, `risResultFailed`, each shown only when its count is above zero), the failed rows in a `ScrollArea` list using `risFailedRow` (`n = index + 1`, `title` from `records[index]`, `reason` mapped through `risReasonMissingTitle`/`risReasonInsertFailed`), and, when `result.created > 0`, `<Link to={{search: '?tab=screening'}} onClick={() => handleOpenChange(false)}>{t('articles','risGoToScreening')}</Link>` as a plain text link (`text-[13px] underline-offset-4 hover:underline`). Footer: while `result` is set a single `Done` button (`risDone`); otherwise Cancel and Import as today (Import shows the existing `risImporting` spinner label while `importing`; both disabled while `importing`).
- `handleOpenChange`: the unsaved-file confirm applies only while `records.length > 0 && !result`; while `importing` it ignores the close request.

- [ ] **Step 4: Shrink the data-path baseline and verify**

```bash
python3 scripts/fitness/check_frontend_data_path.py --update-baseline
git -C "$WT" diff scripts/fitness/check_frontend_data_path.baseline
npx vitest run frontend/test/services/articleImportService.test.ts frontend/lib/risParser.test.ts frontend/test/components/RISImportDialog.test.tsx
npm run typecheck && npm run lint
npx knip --no-tag-hints && npx knip --production --no-tag-hints
python3 scripts/fitness/check_copy_keys.py && python3 scripts/fitness/check_frontend_data_path.py
```
Expected: the baseline diff deletes exactly `frontend/components/articles/RISImportDialog.tsx|articles:1`; every command exits 0. Confirm no `supabase.from(` remains in `RISImportDialog.tsx` (`grep -n "supabase" frontend/components/articles/RISImportDialog.tsx` prints nothing).

- [ ] **Step 5: Commit**

```bash
git -C "$WT" add -A frontend scripts/fitness/check_frontend_data_path.baseline
git -C "$WT" commit -m "feat(articles): import RIS through the typed endpoint with a result state

Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>"
```

---

### Task 6: `ImportMenu`, PubMed dialog lift, empty state

seat: frontend. Depends on: Task 4 (`ProjectView` and the Articles read gate). Parallel with Task 5 (copy file note in the task map).

**Files:**
- Create: `frontend/contexts/ImportDialogsContext.tsx`
- Create: `frontend/components/articles/ImportMenu.tsx`
- Modify: `frontend/components/articles/ArticlesList.tsx` (props `onOpenZoteroDialog`/`onOpenRisDialog` become `onOpenImport`; toolbar menu and empty state use `ImportMenu`)
- Modify: `frontend/pages/ProjectView.tsx` (mount `PubMedImportDialog`, own `importDialog` state, provide the context)
- Modify: `frontend/components/screening/ScreeningToolbarActions.tsx` (`PubMedImportButton` calls `openImport('pubmed')`; drop its `projectId`/`canManage` props and the dialog)
- Modify: `frontend/components/screening/ScreeningTab.tsx`, `frontend/components/screening/ScreeningWorkspace.tsx` (callers of `PubMedImportButton`)
- Modify: `frontend/components/screening/__tests__/screeningWorkspace.fixtures.tsx` and any test that renders Screening without a provider (find them with `grep -rln "PubMedImportButton\|Import from PubMed\|renderWorkspace\|ScreeningTab" frontend --include='*.test.tsx'`): wrap in `ImportDialogsProvider`
- Modify: `frontend/lib/copy/articles.ts`, `frontend/lib/copy/common.ts` (one error key)
- Create: `frontend/components/articles/__tests__/ImportMenu.test.tsx`
- Create: `frontend/test/ArticlesList.emptyState.test.tsx`
- Create: `frontend/test/pages/ProjectView.importDialogs.test.tsx`

Copy to add (`articles`): `importReferences` "Import references", `importPubmed` "PubMed IDs", `importRis` "RIS file", `importZotero` "Zotero", `importViewerReason` "Viewers cannot import references.", `emptyAddManually` "Add manually", `emptyPlanEligibility` "Plan eligibility first". Add `common.errors_useImportDialogs` "useImportDialogs must be used within an ImportDialogsProvider" (mirror `errors_useProject`). Delete now-unused `listImportFromRis`, `listFromRisFile`, `listFromZotero`, `listAddFirstArticle` (confirm each with the copy-key gate; keep `listNoArticlesYet`, `listStartByImporting`, `listImportArticles`).

- [ ] **Step 1: Write the failing tests**

`frontend/components/articles/__tests__/ImportMenu.test.tsx`:

```tsx
import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {describe, expect, it, vi} from 'vitest';

import {ImportMenu} from '@/components/articles/ImportMenu';

function setup(role: 'manager' | 'reviewer' | 'viewer' | null) {
  const onSelect = vi.fn();
  render(
    <ImportMenu role={role} onSelect={onSelect}>
      <button type="button">Open import</button>
    </ImportMenu>,
  );
  return onSelect;
}

describe('ImportMenu', () => {
  it('lists PubMed IDs, RIS file and Zotero, reachable by keyboard', async () => {
    const onSelect = setup('reviewer');
    const user = userEvent.setup();

    await user.tab();
    expect(screen.getByRole('button', {name: 'Open import'})).toHaveFocus();
    await user.keyboard('{Enter}');

    const items = await screen.findAllByRole('menuitem');
    expect(items.map((i) => i.textContent)).toEqual(['PubMed IDs', 'RIS file', 'Zotero']);

    await user.keyboard('{ArrowDown}{Enter}');
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it('selects the method the user picks', async () => {
    const onSelect = setup('manager');
    await userEvent.click(screen.getByRole('button', {name: 'Open import'}));
    await userEvent.click(await screen.findByRole('menuitem', {name: 'RIS file'}));
    expect(onSelect).toHaveBeenCalledWith('ris');
  });

  it('disables every item with the reason for a viewer', async () => {
    const onSelect = setup('viewer');
    await userEvent.click(screen.getByRole('button', {name: 'Open import'}));

    const items = await screen.findAllByRole('menuitem');
    items.forEach((item) => {
      expect(item).toHaveAttribute('aria-disabled', 'true');
      expect(item).toHaveTextContent('Viewers cannot import references.');
    });
    await userEvent.click(items[0]);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('leaves the items enabled while the role is unknown (the server decides)', async () => {
    setup(null);
    await userEvent.click(screen.getByRole('button', {name: 'Open import'}));
    expect((await screen.findAllByRole('menuitem'))[0]).not.toHaveAttribute('aria-disabled', 'true');
  });
});
```

`frontend/test/ArticlesList.emptyState.test.tsx` — start from the harness in `frontend/test/ArticlesList.toolbar.test.tsx` (copy its `vi.mock` block and `renderList` helper; keep their `useProjectMemberRole` / `useZoteroIntegration` mocks so the role and the Zotero flag are controllable) and add:

```tsx
describe('ArticlesList empty project', () => {
  it('offers Import references, Add manually and Plan eligibility first', () => {
    renderList({articles: []});

    expect(screen.getByRole('button', {name: 'Import references'})).toBeInTheDocument();
    expect(screen.getByRole('button', {name: 'Add manually'})).toBeInTheDocument();
    expect(screen.getByRole('link', {name: 'Plan eligibility first'})).toHaveAttribute(
      'href',
      expect.stringContaining('tab=protocol&section=eligibility'),
    );
  });

  it('the empty state and the toolbar open the same three import methods', async () => {
    const user = userEvent.setup();
    const {unmount} = renderList({articles: []});
    await user.click(screen.getByRole('button', {name: 'Import references'}));
    const fromEmpty = (await screen.findAllByRole('menuitem')).map((i) => i.textContent);
    unmount();

    renderList({articles: [ARTICLE]});
    await user.click(screen.getByRole('button', {name: 'Import'}));
    const fromToolbar = (await screen.findAllByRole('menuitem')).map((i) => i.textContent);

    expect(fromEmpty).toEqual(['PubMed IDs', 'RIS file', 'Zotero']);
    expect(fromToolbar).toEqual(fromEmpty);
  });

  it('routes Zotero to settings when it is not configured', async () => {
    renderList({articles: [], zoteroConfigured: false});
    await userEvent.click(screen.getByRole('button', {name: 'Import references'}));
    await userEvent.click(await screen.findByRole('menuitem', {name: 'Zotero'}));
    expect(onOpenImport).not.toHaveBeenCalled();
    expect(screen.getByTestId('where')).toHaveTextContent('/settings');
  });
});
```

(Define `ARTICLE`, `onOpenImport`, the `where` probe and the `zoteroConfigured` option in the harness; the toolbar's trigger button is the `IconButton` labelled `listImportArticles` = "Import".)

`frontend/test/pages/ProjectView.importDialogs.test.tsx`:

```tsx
/** The PubMed dialog is mounted in ProjectView; Screening's button opens that one. */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {MemoryRouter, Route, Routes} from 'react-router';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn(), warning: vi.fn()}}));
vi.mock('@/services/projectsService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/projectsService')>()),
  loadProjectById: vi.fn(),
  loadProjectArticles: vi.fn(),
}));
vi.mock('@/hooks/useProjectMemberRole', () => ({
  useProjectMemberRole: () => ({role: 'manager', isManager: true, loading: false}),
}));
vi.mock('@/components/screening/ScreeningTab', async () => {
  const {PubMedImportButton} = await import('@/components/screening/ScreeningToolbarActions');
  return {ScreeningTab: () => <PubMedImportButton/>};
});
vi.mock('@/components/screening/PubMedImportDialog', () => ({
  PubMedImportDialog: ({open}: {open: boolean}) => (open ? <div role="dialog" aria-label="pubmed dialog"/> : null),
}));
vi.mock('@/components/articles/ZoteroImportDialog', () => ({ZoteroImportDialog: () => null}));
vi.mock('@/components/articles/RISImportDialog', () => ({RISImportDialog: () => null}));

import ProjectView from '@/pages/ProjectView';
import {ProjectProvider} from '@/contexts/ProjectContext';
import {loadProjectArticles, loadProjectById} from '@/services/projectsService';

beforeEach(() => {
  vi.mocked(loadProjectById).mockResolvedValue({ok: true, data: {id: 'p1', name: 'P'}} as never);
  vi.mocked(loadProjectArticles).mockResolvedValue({ok: true, data: []} as never);
});

describe('PubMedImportButton', () => {
  it('opens the PubMed dialog mounted in ProjectView', async () => {
    const client = new QueryClient({defaultOptions: {queries: {retry: false, gcTime: 0}}});
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/projects/p1?tab=screening']}>
          <ProjectProvider>
            <Routes>
              <Route path="/projects/:projectId" element={<ProjectView/>}/>
            </Routes>
          </ProjectProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(screen.queryByRole('dialog', {name: 'pubmed dialog'})).toBeNull();
    await userEvent.click(await screen.findByRole('button', {name: 'Import from PubMed'}));
    expect(screen.getByRole('dialog', {name: 'pubmed dialog'})).toBeInTheDocument();
  });
});
```

- [ ] **Step 2: Run; expect FAIL**

`npx vitest run frontend/components/articles/__tests__/ImportMenu.test.tsx frontend/test/ArticlesList.emptyState.test.tsx frontend/test/pages/ProjectView.importDialogs.test.tsx`
Expected: module-not-found `ImportMenu` / failing role queries.

- [ ] **Step 3: Implement**

`ImportDialogsContext.tsx`:

```tsx
/**
 * Lets a deep control (Screening's "Import from PubMed") open a dialog that
 * ProjectView owns. ProjectView holds the one `importDialog` state and mounts
 * the PubMed, RIS and Zotero dialogs; consumers only say which one to open.
 */
import {createContext, useContext, type ReactNode} from 'react';

import {t} from '@/lib/copy';

export type ImportMethod = 'pubmed' | 'ris' | 'zotero';

interface ImportDialogsValue {
  openImport: (method: ImportMethod) => void;
}

const ImportDialogsContext = createContext<ImportDialogsValue | undefined>(undefined);

export function ImportDialogsProvider({value, children}: {value: ImportDialogsValue; children: ReactNode}) {
  return <ImportDialogsContext.Provider value={value}>{children}</ImportDialogsContext.Provider>;
}

export function useImportDialogs(): ImportDialogsValue {
  const context = useContext(ImportDialogsContext);
  if (context === undefined) throw new Error(t('common', 'errors_useImportDialogs'));
  return context;
}
```

`ImportMenu.tsx`:

```tsx
/**
 * The one reference-import menu: PubMed IDs, RIS file, Zotero. The toolbar
 * and the empty project both render it, so the three methods can never drift
 * apart. A viewer sees every item disabled with the reason; an unknown role
 * (still loading, or the role read failed) leaves them enabled because the
 * server decides. Not-configured Zotero is the caller's routing decision.
 */
import {FileText, Import, Search} from 'lucide-react';
import type {ReactElement} from 'react';

import {DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger} from '@/components/ui/dropdown-menu';
import type {ImportMethod} from '@/contexts/ImportDialogsContext';
import {t} from '@/lib/copy';
import type {ProjectMemberRole} from '@/types/extraction';

interface ImportMenuProps {
  role: ProjectMemberRole | null;
  onSelect: (method: ImportMethod) => void;
  /** The trigger: one element that accepts a ref and `onClick` (a Button or an IconButton). */
  children: ReactElement;
}

const ITEMS = [
  {method: 'pubmed', label: 'importPubmed', icon: Search},
  {method: 'ris', label: 'importRis', icon: FileText},
  {method: 'zotero', label: 'importZotero', icon: Import},
] as const;

export function ImportMenu({role, onSelect, children}: ImportMenuProps) {
  const blocked = role === 'viewer';
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>{children}</DropdownMenuTrigger>
      <DropdownMenuContent align="end" sideOffset={6} className="min-w-[200px]">
        {ITEMS.map(({method, label, icon: Icon}) => (
          <DropdownMenuItem key={method} disabled={blocked} onSelect={() => onSelect(method)} className="text-xs">
            <Icon className="mr-2 h-3.5 w-3.5" aria-hidden="true"/>
            <span className="flex flex-col">
              {t('articles', label)}
              {blocked && <span className="text-[11px] text-muted-foreground">{t('articles', 'importViewerReason')}</span>}
            </span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
```

(The keyboard test expects each item's `textContent` to equal its label when not blocked: keep the reason span out of the DOM unless blocked, as above.)

`ArticlesList.tsx`: replace the two prop declarations with `onOpenImport: (method: ImportMethod) => void;` (doc: "Opens the dialog of the chosen import method (owned by ProjectView)"). Read `role` from `useProjectMemberRole(projectId)` next to `isManager`. Add

```tsx
const selectImport = (method: ImportMethod) =>
    method === 'zotero' && !hasZoteroConfigured ? navigate('/settings?tab=integrations') : onOpenImport(method);
```

and delete `openZoteroImport`. Toolbar: replace the whole `<DropdownMenu>...</DropdownMenu>` block with

```tsx
<ToolbarAction label={t('articles', 'listImportArticles')} icon={Import}>
    {(button) => <ImportMenu role={role} onSelect={selectImport}>{button}</ImportMenu>}
</ToolbarAction>
```

Empty state (`emptyContent`): keep the icon, `listNoArticlesYet` heading and `listStartByImporting` text; replace the three buttons with

```tsx
<div className="flex flex-col items-center gap-3">
    <div className="flex flex-wrap items-center justify-center gap-3">
        <ImportMenu role={role} onSelect={selectImport}>
            <Button className="h-10 px-6 text-[13px] font-medium rounded-lg bg-foreground text-background hover:bg-foreground/90 transition-colors shadow-xs">
                <Import className="mr-2 h-4 w-4"/>
                {t('articles', 'importReferences')}
            </Button>
        </ImportMenu>
        <Button variant="outline" onClick={onOpenAddArticle}
                className="h-10 px-6 text-[13px] font-medium rounded-lg border-border/50 hover:bg-muted/50 transition-colors">
            {t('articles', 'emptyAddManually')}
        </Button>
    </div>
    <Link to={{search: '?tab=protocol&section=eligibility'}}
          className="text-[13px] text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
        {t('articles', 'emptyPlanEligibility')}
    </Link>
</div>
```

(import `Link` from `react-router`; drop unused icons/imports). Remove the now-unused `DropdownMenu*` imports only if nothing else in the file uses them (the row menus do; check).

`ProjectView.tsx`: replace the two booleans with `const [importDialog, setImportDialog] = useState<ImportMethod | null>(null);`; `const {isManager} = useProjectMemberRole(projectId || '');` pass `onOpenImport={setImportDialog}` to `ArticlesList`; wrap the returned tree in `<ImportDialogsProvider value={{openImport: setImportDialog}}>`; mount

```tsx
<PubMedImportDialog open={importDialog === 'pubmed'} onOpenChange={(open) => setImportDialog(open ? 'pubmed' : null)}
                    projectId={projectId || ''} canManage={isManager}/>
```

and drive the Zotero/RIS dialogs the same way (`open={importDialog === 'zotero'}` ...).

`ScreeningToolbarActions.tsx`: `PubMedImportButton({className}: {className?: string})` calls `useImportDialogs().openImport('pubmed')` from its `onClick`; delete its dialog, `useState` import if unused, the `PubMedImportDialog` import and the `canManage`/`projectId` props. Update the three call sites (`ScreeningTab.tsx` `NotSetUp`, `ScreeningWorkspace.tsx` toolbar): `<PubMedImportButton className="shrink-0"/>`. In every Screening test harness that renders these (fixtures `renderWorkspace`, ScreeningTab tests), wrap with `<ImportDialogsProvider value={{openImport: vi.fn()}}>`.

- [ ] **Step 4: Verify**

```bash
npx vitest run frontend/components/articles/__tests__/ImportMenu.test.tsx frontend/test/ArticlesList.emptyState.test.tsx frontend/test/pages/ProjectView.importDialogs.test.tsx frontend/test/ArticlesList.toolbar.test.tsx frontend/test/ArticlesList.deleteGate.test.tsx frontend/components/screening frontend/test/pages
npm run typecheck && npm run lint
npx knip --no-tag-hints && npx knip --production --no-tag-hints
python3 scripts/fitness/check_copy_keys.py
```
Expected: green. A Screening test that still renders without the provider fails with the `errors_useImportDialogs` message: wrap it.

- [ ] **Step 5: Commit**

```bash
git -C "$WT" add -A frontend
git -C "$WT" commit -m "feat(articles): one ImportMenu for the toolbar and the empty project, PubMed dialog in ProjectView

Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>"
```

---

### Task 7: `sendBlocker` as visible text with a manager link

seat: frontend. Depends on: Task 6 (same file, `ScreeningToolbarActions.tsx`). Parallel with: none.

**Files:**
- Modify: `frontend/components/screening/ScreeningToolbarActions.tsx` (`SendBlockerNote`; `SendToFullTextButton` drops the tooltip)
- Modify: `frontend/components/screening/ScreeningWorkspace.tsx` (non-manager text on the full-text toolbar)
- Modify: `frontend/lib/copy/screening.ts` (`sendBlockerOpenSettings` "Open Screening settings", `sendBlockerOpenEligibility` "Open eligibility")
- Modify: `frontend/components/screening/__tests__/FullTextWorkspace.test.tsx` (the three "disabled with its tooltip" cases become "visible text"; `renderSend` wraps `MemoryRouter`)
- Create: `frontend/components/screening/__tests__/SendBlockerNote.test.tsx`
- Check/Modify: the ScreeningTab test that covers `NotSetUp` (grep `Open settings` under `frontend/components/screening/__tests__`); add the regression below if absent

Rules from spec §5.2: full text off -> link to Screening settings (`?tab=screening&screeningTab=settings`); no exclusion reasons -> link to `?tab=protocol&section=eligibility`; none ready -> text only; a non-manager sees text only; `NotSetUp` with an explicit `screeningTab` keeps its `Open settings` button.

- [ ] **Step 1: Write the failing tests**

`frontend/components/screening/__tests__/SendBlockerNote.test.tsx`:

```tsx
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen} from '@testing-library/react';
import {MemoryRouter} from 'react-router';
import {describe, expect, it} from 'vitest';

import {SendBlockerNote, SendToFullTextButton} from '@/components/screening/ScreeningToolbarActions';
import {TooltipProvider} from '@/components/ui/tooltip';

import {config, MANAGER, REVIEWER} from './screeningWorkspace.fixtures';

const BASE = {full_text_reviewer_count: 1, exclusion_reasons: ['r'], full_text_ready: 3};

function renderNote(overrides: Parameters<typeof config>[0]) {
  return render(
    <MemoryRouter initialEntries={['/projects/p1?tab=screening']}>
      <SendBlockerNote config={config(overrides)}/>
    </MemoryRouter>,
  );
}

describe('SendBlockerNote', () => {
  it('manager, full text off: text and a link to Screening settings', () => {
    renderNote({...MANAGER, ...BASE, full_text_reviewer_count: null});
    expect(screen.getByText('Full-text screening is off')).toBeVisible();
    expect(screen.getByRole('link', {name: 'Open Screening settings'})).toHaveAttribute(
      'href',
      expect.stringContaining('screeningTab=settings'),
    );
  });

  it('manager, no exclusion reasons: text and a link to eligibility', () => {
    renderNote({...MANAGER, ...BASE, exclusion_reasons: []});
    expect(screen.getByText('Add exclusion reasons to the protocol first')).toBeVisible();
    expect(screen.getByRole('link', {name: 'Open eligibility'})).toHaveAttribute(
      'href',
      expect.stringContaining('section=eligibility'),
    );
  });

  it('manager, nothing ready: text only', () => {
    renderNote({...MANAGER, ...BASE, full_text_ready: 0});
    expect(screen.getByText('No records are ready for full text')).toBeVisible();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it.each([
    ['off', {full_text_reviewer_count: null}],
    ['no reasons', {exclusion_reasons: []}],
  ])('a non-manager sees the text and no link (%s)', (_name, overrides) => {
    renderNote({...REVIEWER, ...BASE, ...overrides});
    expect(screen.getByText(/Full-text screening is off|Add exclusion reasons/)).toBeVisible();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('renders nothing when nothing blocks the send', () => {
    const {container} = renderNote({...MANAGER, ...BASE});
    expect(container).toBeEmptyDOMElement();
  });

  it('the disabled send button points at the visible reason', () => {
    const client = new QueryClient();
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <TooltipProvider>
            <SendToFullTextButton projectId="p1" config={config({...MANAGER, ...BASE, full_text_ready: 0})}/>
          </TooltipProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const button = screen.getByRole('button', {name: /to full text/});
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription('No records are ready for full text');
  });
});
```

In `FullTextWorkspace.test.tsx` change the `it.each` "disabled with its tooltip" case to assert `await screen.findByText(tooltip)` visible without hovering, rename it "disabled with its reason shown as text", and wrap `renderSend`'s tree in `<MemoryRouter>`. If a ScreeningTab test for `NotSetUp` exists, extend it; otherwise add to `SendBlockerNote.test.tsx` nothing and create the regression in `ScreeningTab`'s test file:

```tsx
it('NotSetUp keeps its Open settings button for a manager with an explicit screeningTab', async () => {
  // Render ScreeningTab at ?tab=screening&screeningTab=title_abstract with config({...MANAGER, reviewer_count: null})
  expect(await screen.findByRole('button', {name: 'Open settings'})).toBeInTheDocument();
});
```

(use the harness already in that test file; `requiredTab` redirects only when `screeningTab` is absent.)

- [ ] **Step 2: Run; expect FAIL**

`npx vitest run frontend/components/screening/__tests__/SendBlockerNote.test.tsx frontend/components/screening/__tests__/FullTextWorkspace.test.tsx`
Expected: `SendBlockerNote` is not exported; the updated FullTextWorkspace case cannot find the text.

- [ ] **Step 3: Implement**

In `ScreeningToolbarActions.tsx` export `sendBlocker` stays private; add

```tsx
const BLOCKER_LINK: Partial<Record<keyof typeof screening, {search: string; label: keyof typeof screening}>> = {
  sendDisabledOff: {search: '?tab=screening&screeningTab=settings', label: 'sendBlockerOpenSettings'},
  sendDisabledReasons: {search: '?tab=protocol&section=eligibility', label: 'sendBlockerOpenEligibility'},
};

/** Why "Send to full text" cannot run, as visible text; a manager also gets the one link that fixes it. */
export function SendBlockerNote({config, id}: {config: ScreeningConfigRead; id?: string}) {
  const blocker = sendBlocker(config);
  if (blocker === null) return null;
  const link = config.can_manage ? BLOCKER_LINK[blocker] : undefined;
  return (
    <span id={id} className="text-[12px] text-muted-foreground">
      {t('screening', blocker)}
      {link && (
        <>
          {' '}
          <Link to={{search: link.search}} className="underline-offset-4 hover:text-foreground hover:underline">
            {t('screening', link.label)}
          </Link>
        </>
      )}
    </span>
  );
}
```

(`Link` from `react-router`.) `SendToFullTextButton` returns, when blocked, `<span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">{button}<SendBlockerNote config={config} id={hintId}/></span>`, with `const hintId = useId()` and `aria-describedby={blocker ? hintId : undefined}` on the button; remove the `Tooltip` wrapper and its imports if unused. When not blocked it returns the bare button as today. In `ScreeningWorkspace.tsx`, in the `fullText` toolbar branch add `{!config.can_manage && <SendBlockerNote config={config}/>}` before the export button (import it). Add the two copy keys.

- [ ] **Step 4: Verify**

```bash
npx vitest run frontend/components/screening
npm run typecheck && npm run lint
npx knip --no-tag-hints && npx knip --production --no-tag-hints
python3 scripts/fitness/check_copy_keys.py
```
Expected: green; the knip run reports `SendBlockerNote` consumed by production code.

- [ ] **Step 5: Commit**

```bash
git -C "$WT" add -A frontend
git -C "$WT" commit -m "feat(screening): show the send-to-full-text blocker as text with a manager link

Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>"
```

---

### Task 8: E2E flows and final gates

seat: frontend. Depends on: Tasks 3, 5, 6, 7. Parallel with: none.

**Files:**
- Modify: `frontend/e2e/flows/projects.e2e.ts`
- Modify: `frontend/e2e/flows/screening.ui.e2e.ts`

- [ ] **Step 1: Add the failing E2E expectations**

`projects.e2e.ts` — add a test inside `Projects navigation flows` (same env guard and `loginViaUi` as its siblings):

```ts
  test("creating a project opens it on an empty Articles page with Import references", async ({ page }) => {
    const required = missingEnvKeys(["E2E_USER_EMAIL", "E2E_USER_PASSWORD"]);
    test.skip(required.length > 0, `Missing required env: ${required.join(", ")}`);

    await loginViaUi(page);
    await page.getByRole("button", { name: "New Project" }).first().click();
    await page.getByPlaceholder(/Systematic Review on Type 2 Diabetes/).fill(`E2E entry ${Date.now()}`);
    await page.getByRole("button", { name: "Create Project" }).click();

    await expect(page).toHaveURL(/\/projects\/[0-9a-f-]{36}$/);
    await expect(page.getByText("No articles yet")).toBeVisible();
    await page.getByRole("button", { name: "Import references" }).click();
    for (const name of ["PubMed IDs", "RIS file", "Zotero"]) {
      await expect(page.getByRole("menuitem", { name })).toBeVisible();
    }
    await expect(page.getByRole("link", { name: "Plan eligibility first" })).toBeVisible();
  });
```

If the file already provisions per-test projects or cleans them (see `frontend/e2e/_fixtures`), follow that helper for cleanup; the created project is otherwise archived by the e2e user's cleanup routine (check `ensure-fixtures.ts`; if none exists, leave the project and say so in the commit body).

`screening.ui.e2e.ts` — in step 5 (owner turns full text on), before the radio is checked, open `screeningTab=full_text` for the owner and assert the blocker is visible text (`await expect(owner.getByText("Full-text screening is off")).toBeVisible()` and the link `Open Screening settings`), then continue with the existing flow. Adjust the selector to the actual page state the file reaches at that point (read lines 185-210 first); the existing `Send 2 to full text` click is unchanged.

- [ ] **Step 2: Run what the environment allows**

```bash
cd "$WT" && npx playwright test --list frontend/e2e/flows/projects.e2e.ts frontend/e2e/flows/screening.ui.e2e.ts
npm run typecheck && npm run lint
```
Expected: both files list their tests, typecheck and lint exit 0. When the E2E env is available (`E2E_USER_EMAIL` etc.), also `npm run test:e2e:local -- frontend/e2e/flows/projects.e2e.ts`; do not run `make db-fresh`/`reset-db`.

- [ ] **Step 3: Final gate sweep for the slice**

```bash
cd "$WT" && npm run test:run
npx knip --no-tag-hints && npx knip --production --no-tag-hints
python3 scripts/fitness/check_copy_keys.py && python3 scripts/fitness/check_frontend_data_path.py && python3 scripts/fitness/check_react_query_keys.py && python3 scripts/fitness/check_ui_primitives.py
bash scripts/fitness/run_all.sh
cd backend && uv run pytest tests/integration/test_article_ris_import.py tests/integration/test_article_ris_import_api.py -q -p no:randomly
git -C "$WT" diff origin/dev --stat -- frontend/types/api
```
Expected: every command exits 0; the API-types diff against `origin/dev` contains only the RIS import schemas and route (nothing from `scope_api` unless it has already merged).

- [ ] **Step 4: Commit**

```bash
git -C "$WT" add frontend/e2e
git -C "$WT" commit -m "test(e2e): cover project creation landing and the send blocker text

Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>"
```

---

## Acceptance map (spec §5.2 plus the inherited rules)

| Spec item | Test (file) |
|---|---|
| Both create paths open the returned id once | `opens the returned project once` (`frontend/test/Dashboard.create.test.tsx`); the sidebar switcher shares `useCreateProject` (same hook, covered there) |
| A failed create stays in the dialog | `stays in the dialog with the typed name when the create fails` (`Dashboard.create.test.tsx`), `keeps the typed values when onProjectCreate resolves false` (`AddProjectDialog.validation.test.tsx`) |
| Landing section is Articles | `creating a project opens it on an empty Articles page with Import references` (`frontend/e2e/flows/projects.e2e.ts`) |
| Slow article read never renders the empty-project state | `shows a loading skeleton, not the list, while the read is pending` (`frontend/test/pages/ProjectView.states.test.tsx`) |
| Failed article read never renders the empty-project state; error has retry | `shows an error with retry on a failed read, then the list after retry` (`ProjectView.states.test.tsx`) |
| Empty state only after a successful read | `mounts the list with zero rows only after a successful empty read` (`ProjectView.states.test.tsx`), `offers Import references, Add manually and Plan eligibility first` (`frontend/test/ArticlesList.emptyState.test.tsx`) |
| Project read: not found / error with retry | `not found`, `a failed read offers retry` (`ProjectView.states.test.tsx`), `projectsService.loadProjectById.test.ts` (kind classification) |
| A project read answering 403 renders unauthorized, not not-found | `forbidden is no-access, not not-found` (`ProjectView.states.test.tsx`) |
| The same three import methods are keyboard-reachable from empty state and toolbar | `lists PubMed IDs, RIS file and Zotero, reachable by keyboard` (`frontend/components/articles/__tests__/ImportMenu.test.tsx`), `the empty state and the toolbar open the same three import methods` (`ArticlesList.emptyState.test.tsx`) |
| Disabled-with-reason import items | `disables every item with the reason for a viewer` (`ImportMenu.test.tsx`) |
| Zotero not configured routes to settings | `routes Zotero to settings when it is not configured` (`ArticlesList.emptyState.test.tsx`) |
| `PubMedImportButton` opens the shared dialog | `opens the PubMed dialog mounted in ProjectView` (`frontend/test/pages/ProjectView.importDialogs.test.tsx`) |
| RIS endpoint: non-member 404, unknown project 404 (no oracle) | `test_gate_order_and_nothing_written_when_refused` (`backend/tests/integration/test_article_ris_import_api.py`) |
| RIS endpoint: viewer refusal | same test (403, nothing written) |
| RIS endpoint: cross-project id | `test_the_body_cannot_name_another_project`, `test_every_row_lands_in_the_path_project` (API), `test_the_same_identifier_in_another_project_is_not_a_duplicate` (service) |
| RIS endpoint: duplicate rows, consistent with PubMed identity | `test_duplicates_and_partial_failure_are_reported` (API), `test_match_on_pmid_doi_or_url_is_skipped_and_untouched`, `test_duplicate_inside_one_request_is_skipped` (`test_article_ris_import.py`) |
| RIS endpoint: reviewer-capable roles import; typed envelope | `test_reviewer_capable_roles_import[manager|reviewer]` (API) |
| RIS endpoint: one transaction per chunk, per-row isolation | `test_chunks_commit_independently`, `test_a_database_error_on_one_row_is_isolated`, `test_blank_title_fails_with_its_index_and_the_rest_persist` (service) |
| RIS endpoint: shape errors | `test_shape_errors_are_422` (API) |
| RIS partial failure lists failed rows and keeps created ones | `a partial failure lists the failed rows and keeps the created ones` (`frontend/test/components/RISImportDialog.test.tsx`) |
| RIS in-flight state disables the trigger | `disables the trigger and Cancel while the request is in flight` (`RISImportDialog.test.tsx`) |
| RIS import invalidates `articleKeys.byProject` and the screening family | `sends the parsed records, shows created/skipped, offers Go to Screening and invalidates` (`RISImportDialog.test.tsx`) |
| **Go to Screening** after at least one created reference; nothing auto-enrolled | same test; `offers no Go to Screening when nothing was created` (`RISImportDialog.test.tsx`) |
| `sendBlocker` link per role | `SendBlockerNote` cases (`frontend/components/screening/__tests__/SendBlockerNote.test.tsx`): manager off, manager reasons, manager none, non-manager text only |
| `NotSetUp` keeps `Open settings` | `NotSetUp keeps its Open settings button...` (ScreeningTab test, Task 7) |
| `sendBlocker` is visible text (not a tooltip) | `disabled with its reason shown as text` (`FullTextWorkspace.test.tsx`), `the disabled send button points at the visible reason` (`SendBlockerNote.test.tsx`) |
| RIS `supabase.from('articles').insert` removed; baseline shrinks | `check_frontend_data_path.py` baseline loses `RISImportDialog.tsx\|articles:1` (Task 5, Step 4) |
| API types regenerated | `git diff` of `frontend/types/api/{openapi.json,schema.d.ts}` in Task 2 commit; `API Contract` CI job |
| Copy keys / knip / vulture | Step "Verify" of Tasks 3 to 7 and the gate sweep in Task 8 |
| E2E updated: `projects.e2e.ts`, `screening.ui.e2e.ts` | Task 8 |

## Panel amendments (2026-12-20) — binding, they override the task text

1. **Task 1** — `_write_one` is typed
   `-> Literal["created", "skipped", "MISSING_TITLE", "INSERT_FAILED"]`
   (mypy ratchet: a plain `str` cannot feed the `reason` Literal field).
2. **Task 1** — `RisArticleRecord` caps every free field, not only `title` and
   `abstract`: `authors` and `keywords` at most 200 items of at most 500
   characters, `ris_fields` at most 100 keys with values of at most 5000
   characters. Add one test per cap (422).
3. **Task 4** — `useLibraryArticlesQuery` sets `structuralSharing: false`:
   `ArticlesList` recomputes the PDF badge in an effect keyed on the `articles`
   reference, so an equal refetch must still yield a new array. Add the test
   "an equal refetch re-reads the main-file ids".
4. **Task 4 and Task 6** — every new hook call in `ProjectView` goes above its
   early returns (rules of hooks).
5. **Task 6** — `ImportMenu` declares `children: ReactNode`, not `ReactElement`
   (`ToolbarAction` hands its render prop a `ReactNode`).
6. **Task 6** — no `ImportDialogsContext`. `ProjectView` owns the PubMed dialog
   state and passes `onOpenPubmedImport` to `ScreeningTab` as a prop, which
   passes it to `PubMedImportButton`. Delete the context, its provider and its
   test from the task. Screening tests pass the prop instead of a wrapper.
7. **Task 6** — `ProjectView` does not call `useProjectMemberRole`; the
   component that needs the role (`ImportMenu`, `PubMedImportDialog`) reads it
   itself. Tests that mount those components mock
   `@/hooks/useProjectMemberRole`.
8. **Task 6** — its Files list also includes
   `frontend/test/ArticlesList.toolbar.test.tsx`,
   `ArticlesList.rowControls.test.tsx`, `ArticlesList.deleteGate.test.tsx` and
   `ArticlesList.screeningColumn.test.tsx`: rename the props they pass to the
   new ones and move the menu assertions to the `ImportMenu` item labels.
9. **Task 3** — add a `SidebarHeader` test: creating a project navigates to
   the returned id exactly once.
10. **Task 5** — do not re-export `invalidateProjectArticles` from
    `query-keys/index.ts` unless a production consumer imports it from there.
11. **Task 5 then Task 6 run in that order**, never in parallel (both edit
    `frontend/lib/copy/articles.ts`).
12. **Task 7** — write the `NotSetUp` regression as real test code before the
    change. **Task 8** — read `frontend/e2e/screening.ui.e2e.ts` first and
    change a selector only where this slice changed the rendered text.
