---
status: shipped
last_reviewed: 2026-12-21
owner: '@raphaelfh'
shipped_on: 2026-12-20
---

# Slice `fulltext`: missing PDFs and confirmed batch attachment Implementation Plan

> **Archived: historical record, not the current state.** Shipped in #1111.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Spec:** [`docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-12-20-puraite-roadmap-design.md`](../../../specs/archive/2027-01-01-shipped-sweep/2026-12-20-puraite-roadmap-design.md) §5.5 (inherited rules in §5, decision D3 in §7, delivery order in §6). Built on `dev` AFTER slices `routing`, `scope_api`, `entry` and `scope_ui` have merged. Nothing here retrieves a PDF from the internet: no Open Access source, no DOI resolver, no fetch of a third-party URL (spec §2 non-goal, D3). The user's own files are the only input.

**Goal:** a reviewer at full text can (1) deep-link to the reports that still lack a PDF (`?pdf=missing`) and see their count in a **Missing PDFs (n)** shortcut, (2) attach a PDF straight from the Abstract view of a report, (3) tell apart "no PDF attached", "PDF attached but its text failed to parse" (with **Retry parse**) and the human outcome "Not retrieved" (attaching later never changes it), and (4) attach many PDFs at once: pick files, see a proposed full-text report for each (exact DOI or PMID), fix ties and misses by hand, confirm, and watch a per-file result with retry of the failed files only.

**Architecture:** Backend first, one read endpoint. `POST /api/v1/projects/{project_id}/articles/match-files` (reviewer-capable role, `ApiResponse[MatchFilesResult]`) is backed by `ArticleFileMatchService`, which normalises each request DOI with `normalize_doi` and compares it to the stored DOI through `doi_match_key` (the one DOI rule), and PMIDs by equality, inside one `ScreeningRepository.full_text_identity_rows` query whose WHERE carries `project_id`, a live full-text assignment and "not a removed duplicate" (the exact row set `record_rows(project_id, FULL_TEXT)` lists to every member). The response is `{index, filename, status: matched | ambiguous | unmatched, candidates: [{article_id, title, has_main}]}` and nothing about screening state. No migration, no write, no new guard. Frontend: the `pdf` filter moves from component state into `?pdf=` (`lib/screening/pdfFilter.ts`), a `MissingPdfsShortcut` joins the full-text toolbar; `FullTextFileNotice` (inside `FullTextRecordView`) classifies the MAIN file from the shared files query (`useArticleFilesQuery`) into missing / parse failed and renders **Attach PDF** and **Retry parse** (existing `POST /article-files/{id}/reparse` through `useReparseArticleFile`); `BatchPdfAttachDialog` pairs files with full-text reports (hand-picked first, then proposals from the match endpoint and identifiers read from PDF metadata), flags a target that already has a MAIN or that another file also targets, and uploads three at a time through the existing per-article path (`uploadArticleFile` + `generateStorageKey`).

**Tech Stack:** FastAPI, Pydantic v2, SQLAlchemy 2 async, pytest against the local Supabase Postgres; React 19, TanStack Query, react-router, Vitest + Testing Library + MSW, Playwright, pdfjs-dist (metadata only).

## Global Constraints

- **Worktree.** `WT=/Users/agent/claude-remote/Apps/prumo/.claude/worktrees/roadmap-fulltext` (branch `claude/roadmap-fulltext`, cut from `dev` after `scope_ui` merged). Use `git -C "$WT"` and absolute paths; never touch the main checkout. Confirm with `git -C "$WT" status` that edits landed in `$WT`. `backend/.env` exists in the worktree.
- **English only** in code, comments, commits, docs and copy keys.
- **Frontend tooling runs from the repo root** (`$WT`): `npx vitest run <file>`, `npm run typecheck`, `npm run lint`, `npx knip --no-tag-hints`, `npx knip --production --no-tag-hints`. Never `cd frontend && npm ...`.
- **Data path.** `component -> hook (TanStack Query) -> service -> apiClient`. Services return `ErrorResult<T>` (`toResult`), never throw, never toast. No new `supabase.from(...)`. Known exceptions carried, not extended: `fetchMainFileInfo`/`fetchArticleIdsWithMainFile` (PostgREST, baselined) stay where they are; this slice adds no call to them. The upload itself reuses `uploadArticleFile` (Storage under the user's JWT, then `POST /articles/{id}/files`).
- **Backend.** Layering `api -> services -> repositories -> models` (`scripts/fitness/check_layered_arch.py`). Envelope `ApiResponse[T]` with a typed model (never `ApiResponse[dict[str, Any]]`); errors raise `HTTPException`/`AppError`; every `responses=` entry has a literal `"description"`; request schemas `extra="forbid"`. Ownership in the WHERE clause (no `db.get`-then-compare); membership and role through `api/deps/security.py` (`is_project_member`, `is_project_reviewer`), never `FROM public.project_members`. Reuse `article_read_service.owned_articles` / `owned_article_file` wherever a client article or file id is bound (this slice's only client-supplied ids are identifiers, not ids: the new endpoint binds nothing by id and needs neither). No new ownership predicate: no `backend/AGENTS.md` guard enumeration change.
- **No migration**, no model change, no new table. (Ruling 1.)
- **API types.** Task 2 changes a route and schemas: run `npm run generate:api-types` from `$WT` and commit `frontend/types/api/{openapi.json,schema.d.ts}`. Never hand-edit them. Frontend tasks 5 and 6 import the new shapes from `@/types/api/schema`.
- **Backend lint** before each backend commit: `cd "$WT/backend" && uv run ruff check --fix . && uv run ruff format .`, and `make lint-backend` (from `$WT`) after that.
- **Backend tests** run against the already-running local Supabase: `cd "$WT/backend" && uv run pytest <files> -q -p no:randomly`. Never `make db-fresh`, `make reset-db` or `supabase db reset`; no `alembic upgrade` (no migration). Fixtures: `tests/integration/fixtures/review_scope.py` (`build_review_scope`, `ReviewScope`, `MANAGER`), `helpers/screening_fixtures.py` (`add_member`, `enroll_articles`, `make_screening_article`, `remove_duplicate`), `helpers/shared_fixtures.make_project`, `helpers/engine_setup.client_as`.
- **Fitness** from `$WT`: `PATH="$PWD/backend/.venv/bin:$PATH" bash scripts/fitness/run_all.sh`.
- **Query keys** come from the factories in `frontend/lib/query-keys/`; every mutation names the key families it invalidates. This slice's write (an uploaded file) invalidates `articleKeys.files(articleId)`, `screeningKeys.project(projectId)` (through `invalidateScreening`: records, config, scope) and `articleKeys.byProject`/`articleKeys.library` (through `invalidateProjectArticles`, so the Articles PDF badge re-reads). The match request is a POST that reads: it is a `useMutation` and caches nothing.
- **Copy.** Every string goes through `frontend/lib/copy/screening.ts` (namespace `screening`); `python3 scripts/fitness/check_copy_keys.py` baseline only shrinks. **A copy key lands in the task that first reads it**, and the key is used by production code in that task (Tasks 3, 4, 5 and 6 each add only their own keys).
- **Production knip is zero after every task.** A hook, lib file, service or component is created in the task that first mounts it. Run both `npx knip --no-tag-hints` and `npx knip --production --no-tag-hints` at the end of every frontend task.
- **Icon-only controls** are `IconButton`. A label that folds on a narrow bar folds to `sr-only`, never `hidden`. Buttons never carry a height in `className` (`check_button_scale.py`); no `cursor-*` classes (`check_ui_primitives.py`).
- **React Compiler.** No `try/finally` or `throw` inside `try` in component/hook bodies (IO lives in services and `lib/`); bind computed keys to a const; destructure `*Ref` props; **every hook call sits above every early return**.
- **States rule (spec §5).** Every new read renders loading (skeleton, never an empty list), error (message + retry), empty (explanatory text); a component test covers each state the slice adds; in-flight writes disable their trigger and show progress. This slice's states: the match request (Task 6: loading, error with retry and "pick by hand", zero results), the files read feeding the notice (Task 4: loading and error render nothing and never read as "no PDF"), the per-file upload (Task 5), "Missing PDFs (0)" (Task 3).
- **Test mocks.** MSW runs with `onUnhandledRequest: 'error'`: every suite that mounts a component with a new request needs its handler. `FullTextRecordView` now always reads `*/api/v1/articles/:articleId/files` (already served by `FullTextRecordView.test.tsx`; the suites that mount `ScreeningRecordPanel` or `AssignmentView` at `full_text` must serve it too, Task 4 lists them). Any suite that mounts `ScreeningWorkspace` also reaches scope_ui's scope read: add `vi.mock('@/services/articleScopeService', async () => (await import('@/test/helpers/scopeMocks')).scopeServiceMock([...ids]))` to new suites (inline, `vi.mock` inside a helper does not hoist).
- **E2E.** A Playwright role query cannot see the page behind an open Radix menu or dialog: close the attach dialog before asserting on the list.
- **Dead code.** `backend/.vulture_baseline` stays untouched or shrinks (schema field declarations are excluded by design; the service, repository method and endpoint all have an `app/` caller).
- **MCP.** No schema or error used by `backend/app/api/mcp/` changes; nothing to map.
- **Spelling.** A new prose word unknown to cspell goes into `.github/cspell-words.txt`.
- **Commits.** One conventional commit per task, never push. End each commit message with the `Co-Authored-By:` line the implementing session is told to use (sibling plans use `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`).

## Rulings

1. **Ruling: no migration, no new table, no new column — the spec needs none.** The match is a read over `articles`, `screening_assignments` and `article_files`; the upload path and the parse status already exist. Cost if wrong: none identified; a "last matched at" audit would need a table and is not asked for.
2. **No new retry endpoint.** `POST /article-files/{id}/reparse` exists (`article_files.py`, resolves the file's own project, `ensure_project_member`, resets to `pending` and enqueues; 503 `ParseEnqueueError`). The UI reuses `useReparseArticleFile`. It is member-only on the server; the UI shows **Retry parse** to the `canAttach` roles only (same rule as Attach). Cost if wrong: a viewer can still call the API directly (pre-existing, outside this slice); tightening it to `ensure_project_reviewer` is a one-line change plus a test.
3. **`match-files` role: reviewer-capable (manager / reviewer / consensus); viewer 403; non-member and unknown project one 404.** It mirrors the UI's `canAttach` (`!isReadOnly(config)`) and the RIS import gate order (`is_project_member` then `is_project_reviewer`). The endpoint is a pure read (a POST only because the body is a list). Cost if wrong: a viewer-readable match would relax one line.
4. **Candidates are exactly the project's live full-text rows.** "Rows the caller may see" and "a row hidden by a conflict the caller may not see" read as: the response may not reveal screening state. The records list shows every live full-text row to every member (a conflict is masked in `status`, never hidden), so the match set equals that list, and the response carries only `article_id`, `title` and `has_main`: no status, outcome, phase, assignment id, reviewer or decision (a test pins the exact key set on a conflict report). A removed duplicate, a moved article, a report not (yet) in full text and a foreign-project article never match. Cost if wrong: if the owner meant to hide conflict rows from matching, one extra WHERE in `full_text_identity_rows`.
5. **The matching rule is identifier equality only.** DOI: `normalize_doi(request)` against `doi_match_key(Article.doi)` (case, whitespace, `doi:` and `https://doi.org/` prefixes); PMID: digits-only equality. A file's candidates are the union of both hits. Exactly one candidate is `matched`; two or more is `ambiguous` (two reports share a DOI, or the DOI and the PMID name different reports); none is `unmatched`. The file name is echoed and never parsed (no title or filename fuzzing: fuzzy matching is a spec non-goal). Cost if wrong: a PDF named `12345678.pdf` is hand-picked.
6. **Caps.** 200 files per request (422 beyond), `filename` 1 to 500 characters, `doi` at most 500, `pmid` at most 50, unknown fields refused. The dialog caps a selection at 100 files and says so. Cost if wrong: a larger batch is split by the user.
7. **"Same article twice" and "target already has a MAIN" are dialog rules, not server rules.** Only the dialog knows the selection. A flagged entry starts unselected; if the user selects it anyway it uploads as `SUPPLEMENT`, never as a second MAIN (the first selected file for a target without a MAIN gets `MAIN`). Cost if wrong: a "replace MAIN" action needs a delete path (`article-file delete` is the baselined PostgREST exception and is not extended here).
8. **Parse failure is read from the files list, not from a new field.** `ArticleFileListItem.extractionStatus === 'parse_failed'` (+ `extractionError`) on the MAIN file. A failed *files read* renders nothing in the notice (the document body already shows its own error): it must never read as "no PDF". Cost if wrong: none visible.
9. **Identifiers come from PDF metadata only.** `readPdfIdentifiers(file)` opens the file with pdfjs, reads the info dictionary and XMP (`prism:doi`, `dc:identifier`), and matches a DOI/PMID pattern; any failure yields `{}`. Page text is never scanned (spec: "from PDF metadata when present"). Cost if wrong: scanned PDFs without metadata are hand-picked.
10. **The target picker is the existing shadcn `Select`.** A full-text list of hundreds is typeahead-navigable but not searchable; a combobox is a follow-up, not a spec item. Cost if wrong: one component swap inside the dialog.
11. **Missing PDFs counts every full-text row without a MAIN, Not retrieved ones included.** The count, the filter and the PDF column all read `row.has_pdf`; a second definition would let them disagree. Cost if wrong: one `status` predicate.
12. **No Extraction/Quality missing-PDF hint in this slice.** Spec §5.5 lists none and those lists have no per-article PDF read; adding one would add a read to every scoped list. Cost if wrong: a follow-up slice adds `has_pdf` to the scope read.
13. **`?pdf=` is not stripped on a phase change.** It only filters at full text; at title/abstract it is ignored (the filter field does not exist there). Cost if wrong: none.

## Task map

| # | Task | Seat | Depends on | Parallel with |
|---|---|---|---|---|
| 1 | Match schemas, repository query and `ArticleFileMatchService` | backend | none | 3, 4 |
| 2 | `POST …/articles/match-files`, authorization tests, API types | backend | 1 | 3, 4 |
| 3 | `?pdf=` URL filter, **Missing PDFs (n)** shortcut, zero state | frontend | none | 1, 2 |
| 4 | Inline **Attach PDF**, **Retry parse** and the three states in `FullTextRecordView` | frontend | 3 (copy file) | 1, 2 |
| 5 | `BatchPdfAttachDialog`: hand-picked pairs, three-at-a-time upload, retry failed | frontend | 3 | none |
| 6 | Proposals: PDF identifiers, match request, loading and error states | frontend | 2, 5 | none |
| 7 | E2E flow and final gates | frontend | 1 to 6 | none |

**File overlaps (run strictly in order, never in parallel):** `frontend/lib/copy/screening.ts` (Tasks 3, 4, 5, 6); `frontend/components/screening/ScreeningWorkspace.tsx` (3, 5; scope_ui's Task 11 already added `OpenIncludedReportsLink` to both `toolbarActions` fragments, anchor on `ExportExcludedReportsButton`, not on exact text); `frontend/components/screening/ScreeningToolbarActions.tsx` (3; Task 5 mounts the batch button from the workspace and does not touch this file); `frontend/components/screening/BatchPdfAttachDialog.tsx` (5, 6); `frontend/lib/screening/batchAttach.ts` (5, 6); `backend/app/schemas/article_file_match.py` and `backend/app/services/article_file_match_service.py` (1 only; Task 2 only imports them); `frontend/types/api/*` (2 only). Backend Tasks 1-2 and frontend Tasks 3-4 share no file and may run in parallel; Task 6 is the first frontend task that needs the regenerated API types.

---

### Task 1: Match schemas, repository query and `ArticleFileMatchService`

seat: backend. Depends on: none. Parallel with: Tasks 3 and 4.

**Files:**
- Create: `backend/app/schemas/article_file_match.py`
- Modify: `backend/app/repositories/screening_repository.py` (add `IdentityRow` and `ScreeningRepository.full_text_identity_rows`)
- Create: `backend/app/services/article_file_match_service.py`
- Create: `backend/tests/integration/test_article_file_match_service.py`

- [ ] **Step 1: Write the failing tests**

Create `backend/tests/integration/test_article_file_match_service.py`:

```python
"""ArticleFileMatchService: exact DOI or PMID among the live full-text rows (spec 5.5)."""

from __future__ import annotations

from uuid import UUID

from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.article import Article, ArticleFile
from app.models.screening import FULL_TEXT
from app.schemas.article_file_match import FileMatchItem, FileMatchResult
from app.services.article_file_match_service import ArticleFileMatchService
from tests.integration.fixtures.review_scope import MANAGER, ReviewScope, build_review_scope
from tests.integration.helpers.screening_fixtures import enroll_articles, make_screening_article
from tests.integration.helpers.shared_fixtures import make_project


async def _identify(db: AsyncSession, article_id: UUID, **fields: str) -> None:
    await db.execute(update(Article).where(Article.id == article_id).values(**fields))
    await db.flush()


def _item(filename: str = "a.pdf", **fields: str) -> FileMatchItem:
    return FileMatchItem(filename=filename, **fields)


async def _match(db: AsyncSession, scope: ReviewScope, *items: FileMatchItem) -> list[FileMatchResult]:
    return (await ArticleFileMatchService(db).match(scope.project_id, list(items))).results


async def test_doi_matches_case_and_prefix_insensitively(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    await _identify(db_session, scope.inclusion_a, doi="https://doi.org/10.1000/ABC.1")

    [result] = await _match(db_session, scope, _item(doi="DOI:10.1000/abc.1"))

    assert (result.index, result.filename, result.status) == (0, "a.pdf", "matched")
    assert [c.article_id for c in result.candidates] == [scope.inclusion_a]
    assert result.candidates[0].title == "Inclusion A"
    assert result.candidates[0].has_main is False


async def test_pmid_matches_and_blank_or_non_numeric_ids_do_not(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    await _identify(db_session, scope.inclusion_b, pmid="424242")

    hit, blank, junk = await _match(
        db_session,
        scope,
        _item("hit.pdf", pmid=" 424242 "),
        _item("blank.pdf", pmid=" "),
        _item("junk.pdf", pmid="PMID-424242"),
    )

    assert [c.article_id for c in hit.candidates] == [scope.inclusion_b]
    assert (blank.status, junk.status) == ("unmatched", "unmatched")


async def test_a_tie_is_ambiguous_and_lists_both(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    await _identify(db_session, scope.inclusion_a, doi="10.1/x")
    await _identify(db_session, scope.inclusion_b, pmid="777")
    shared = await make_screening_article(db_session, scope.project_id, title="Twin", doi="10.9/twin")
    twin = await make_screening_article(db_session, scope.project_id, title="Twin 2", doi="10.9/TWIN")
    await enroll_articles(db_session, scope.project_id, [shared, twin], by=MANAGER, phase=FULL_TEXT)

    cross, same_doi = await _match(
        db_session, scope, _item(doi="10.1/x", pmid="777"), _item("twin.pdf", doi="10.9/twin")
    )

    assert cross.status == "ambiguous"
    assert {c.article_id for c in cross.candidates} == {scope.inclusion_a, scope.inclusion_b}
    assert same_doi.status == "ambiguous"
    assert {c.article_id for c in same_doi.candidates} == {shared, twin}


async def test_only_live_full_text_rows_match(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    other = await make_project(db_session)
    foreign = await make_screening_article(db_session, other, title="Foreign", doi="10.5/foreign")
    await enroll_articles(db_session, other, [foreign], by=MANAGER, phase=FULL_TEXT)
    await _identify(db_session, scope.awaiting_full_text, doi="10.5/awaiting")  # title/abstract only
    await _identify(db_session, scope.never_enrolled, doi="10.5/never")
    await _identify(db_session, scope.removed_duplicate, doi="10.5/removed")
    await enroll_articles(db_session, scope.project_id, [scope.removed_duplicate], by=MANAGER, phase=FULL_TEXT)
    await _identify(db_session, scope.inclusion_a, doi="10.5/foreign")  # same DOI as the foreign report

    results = await _match(
        db_session,
        scope,
        _item("awaiting.pdf", doi="10.5/awaiting"),
        _item("never.pdf", doi="10.5/never"),
        _item("removed.pdf", doi="10.5/removed"),
        _item("foreign.pdf", doi="10.5/foreign"),
    )

    assert [r.status for r in results] == ["unmatched", "unmatched", "unmatched", "matched"]
    assert [c.article_id for c in results[3].candidates] == [scope.inclusion_a]  # never the foreign one


async def test_a_conflict_report_matches_and_leaks_no_screening_state(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    await _identify(db_session, scope.unresolved, doi="10.7/conflict")

    [result] = await _match(db_session, scope, _item(doi="10.7/conflict"))

    assert result.status == "matched"
    assert set(result.model_dump()) == {"index", "filename", "status", "candidates"}
    assert set(result.candidates[0].model_dump()) == {"article_id", "title", "has_main"}


async def test_has_main_reads_the_main_file_only(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    await _identify(db_session, scope.inclusion_a, doi="10.2/a")
    await _identify(db_session, scope.inclusion_b, doi="10.2/b")
    for article_id, role in ((scope.inclusion_a, "MAIN"), (scope.inclusion_b, "SUPPLEMENT")):
        db_session.add(
            ArticleFile(
                project_id=scope.project_id,
                article_id=article_id,
                file_type="PDF",
                storage_key=f"{scope.project_id}/{article_id}/f.pdf",
                file_role=role,
            )
        )
    await db_session.flush()

    a, b = await _match(db_session, scope, _item(doi="10.2/a"), _item(doi="10.2/b"))

    assert (a.candidates[0].has_main, b.candidates[0].has_main) == (True, False)


async def test_results_keep_request_order_and_two_files_may_share_a_report(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    await _identify(db_session, scope.inclusion_a, doi="10.3/a")

    results = await _match(
        db_session, scope, _item("one.pdf", doi="10.3/a"), _item("two.pdf"), _item("three.pdf", doi="10.3/a")
    )

    assert [(r.index, r.filename, r.status) for r in results] == [
        (0, "one.pdf", "matched"),
        (1, "two.pdf", "unmatched"),
        (2, "three.pdf", "matched"),
    ]
    assert results[0].candidates == results[2].candidates
```

- [ ] **Step 2: Run the tests; expect FAIL**

`cd "$WT/backend" && uv run pytest tests/integration/test_article_file_match_service.py -q -p no:randomly`
Expected: collection error `ModuleNotFoundError: app.schemas.article_file_match`.

- [ ] **Step 3: Implement the schemas**

Create `backend/app/schemas/article_file_match.py` (snake_case on the wire, like `article_import.py`):

```python
"""Batch PDF attach: which full-text report does each picked file belong to. Reads only."""

from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field

MAX_MATCH_FILES = 200

FileMatchStatus = Literal["matched", "ambiguous", "unmatched"]


class FileMatchItem(BaseModel):
    """One picked file: its name (echoed back) and the identifiers read from its metadata."""

    model_config = ConfigDict(extra="forbid")

    filename: str = Field(min_length=1, max_length=500)
    doi: str | None = Field(default=None, max_length=500)
    pmid: str | None = Field(default=None, max_length=50)


class MatchFilesRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    files: list[FileMatchItem] = Field(min_length=1, max_length=MAX_MATCH_FILES)


class FileMatchCandidate(BaseModel):
    """A full-text report a file may belong to. Nothing about its screening state."""

    article_id: UUID
    title: str
    has_main: bool = Field(description="The report already has a MAIN file.")


class FileMatchResult(BaseModel):
    """``candidates`` holds one report when ``matched``, two or more when ``ambiguous``, none when ``unmatched``."""

    index: int = Field(ge=0, description="Zero-based position of the file in the request.")
    filename: str
    status: FileMatchStatus
    candidates: list[FileMatchCandidate]


class MatchFilesResult(BaseModel):
    results: list[FileMatchResult] = Field(description="One entry per requested file, in request order.")
```

- [ ] **Step 4: Implement the repository query**

In `backend/app/repositories/screening_repository.py` add `or_` to the `sqlalchemy` import, `from app.repositories.article_repository import doi_match_key`, and next to `RecordSource`:

```python
@dataclass(frozen=True, slots=True)
class IdentityRow:
    """A live full-text report and the identifiers it can be matched on; nothing of its screening state."""

    article_id: UUID
    title: str
    doi_key: str | None
    pmid: str | None
    has_main: bool
```

and a method on `ScreeningRepository` (after `record_rows`):

```python
    async def full_text_identity_rows(
        self, *, project_id: UUID, doi_keys: Sequence[str], pmids: Sequence[str]
    ) -> list[IdentityRow]:
        """The project's live full-text reports whose DOI (``doi_match_key``) or PMID is listed.

        Same row set as ``record_rows(project_id, FULL_TEXT)``: a live full-text assignment,
        the article still in the project, not a removed duplicate. Oldest first, then id.
        """
        if not doi_keys and not pmids:
            return []
        doi_key = doi_match_key(Article.doi)
        stmt = (
            select(Article.id, Article.title, doi_key, Article.pmid, has_main_pdf(Article))
            .select_from(Article)
            .join(
                ScreeningAssignment,
                and_(
                    ARTICLE_STILL_IN_PROJECT,
                    ScreeningAssignment.project_id == project_id,
                    ScreeningAssignment.phase == FULL_TEXT,
                ),
            )
            .where(
                Article.project_id == project_id,
                ~removed_duplicate(Article),
                or_(doi_key.in_(list(doi_keys)), Article.pmid.in_(list(pmids))),
            )
            .order_by(Article.created_at, Article.id)
        )
        return [IdentityRow(*row) for row in (await self.db.execute(stmt)).all()]
```

If `check_layered_arch.py` objects to a repository importing `article_repository`, move `doi_match_key` into `app/repositories/duplicate_predicates.py`'s sibling module `app/repositories/identity_predicates.py` and import it from both; do not copy the regexp.

- [ ] **Step 5: Implement the service**

Create `backend/app/services/article_file_match_service.py`:

```python
"""Match picked PDFs to full-text reports by exact DOI or PMID (spec 5.5). Reads only, no commit."""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Sequence
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.repositories.screening_repository import IdentityRow, ScreeningRepository
from app.schemas.article_file_match import (
    FileMatchCandidate,
    FileMatchItem,
    FileMatchResult,
    MatchFilesResult,
)
from app.services.article_source_normalization import normalize_doi


def _pmid(value: str | None) -> str | None:
    cleaned = (value or "").strip()
    return cleaned if cleaned.isdigit() else None


class ArticleFileMatchService:
    def __init__(self, db: AsyncSession) -> None:
        self._screening = ScreeningRepository(db)

    async def match(self, project_id: UUID, files: Sequence[FileMatchItem]) -> MatchFilesResult:
        wanted = [(normalize_doi(f.doi), _pmid(f.pmid)) for f in files]
        rows = await self._screening.full_text_identity_rows(
            project_id=project_id,
            doi_keys=sorted({doi for doi, _ in wanted if doi}),
            pmids=sorted({pmid for _, pmid in wanted if pmid}),
        )
        by_doi: dict[str, list[IdentityRow]] = defaultdict(list)
        by_pmid: dict[str, list[IdentityRow]] = defaultdict(list)
        for row in rows:
            if row.doi_key:
                by_doi[row.doi_key].append(row)
            if row.pmid:
                by_pmid[row.pmid].append(row)
        results = []
        for index, (item, (doi, pmid)) in enumerate(zip(files, wanted, strict=True)):
            hits = {r.article_id: r for r in (by_doi.get(doi or "", []) + by_pmid.get(pmid or "", []))}
            candidates = [
                FileMatchCandidate(article_id=r.article_id, title=r.title, has_main=r.has_main)
                for r in sorted(hits.values(), key=lambda r: rows.index(r))
            ]
            status = "unmatched" if not candidates else "matched" if len(candidates) == 1 else "ambiguous"
            results.append(
                FileMatchResult(index=index, filename=item.filename, status=status, candidates=candidates)
            )
        return MatchFilesResult(results=results)
```

(`rows.index(r)` keeps the repository's oldest-first order; with at most `2 * 200` rows it is cheap. If ruff flags `PLR`/mypy complains about `status`'s literal, annotate `status: FileMatchStatus`.)

- [ ] **Step 6: Lint and run the tests**

```bash
cd "$WT/backend" && uv run ruff check --fix . && uv run ruff format .
uv run pytest tests/integration/test_article_file_match_service.py -q -p no:randomly
cd "$WT" && python3 scripts/fitness/check_layered_arch.py && python3 scripts/fitness/check_scope_guards.py
```
Expected: `7 passed`; both fitness scripts exit 0 (the query has no `Article.id.in_` pair predicate; if `check_scope_guards.py` flags the WHERE shape, restructure it, never baseline it).

- [ ] **Step 7: Commit**

```bash
git -C "$WT" add backend/app/schemas/article_file_match.py backend/app/repositories/screening_repository.py backend/app/services/article_file_match_service.py backend/tests/integration/test_article_file_match_service.py
git -C "$WT" commit -m "feat(articles): match picked PDFs to full-text reports by exact DOI or PMID

Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>"
```

---

### Task 2: `POST …/articles/match-files`, authorization tests, API types

seat: backend. Depends on: Task 1. Parallel with: Tasks 3 and 4.

**Files:**
- Create: `backend/app/api/v1/endpoints/article_file_match.py`
- Modify: `backend/app/api/v1/router.py` (import the module; `api_router.include_router(article_file_match.router, prefix="/projects", tags=["articles"])` next to the `article_ris_import` registration)
- Create: `backend/tests/integration/test_article_file_match_api.py`
- Regenerate: `frontend/types/api/openapi.json`, `frontend/types/api/schema.d.ts`

- [ ] **Step 1: Write the failing tests**

Create `backend/tests/integration/test_article_file_match_api.py`:

```python
"""POST /api/v1/projects/{id}/articles/match-files: gate order, envelope, isolation, caps.

Non-member and missing project answer one 404; a viewer gets 403; the response never
names a report outside the project and never carries screening state.
"""

from __future__ import annotations

from unittest.mock import patch
from uuid import UUID, uuid4

from httpx import Response
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from app.main import app
from app.models.article import Article
from app.models.screening import FULL_TEXT
from app.services.screening_review_service import ScreeningReviewService
from tests.integration.conftest import SEED
from tests.integration.fixtures.review_scope import MANAGER, ReviewScope, build_review_scope
from tests.integration.helpers.engine_setup import client_as
from tests.integration.helpers.screening_fixtures import enroll_articles, make_screening_article
from tests.integration.helpers.shared_fixtures import make_project

_URL = "/api/v1/projects/{pid}/articles/match-files"


async def _post(db: AsyncSession, user: UUID, project_id: UUID, body: dict[str, object]) -> Response:
    try:
        async with client_as(str(user), db) as client:
            return await client.post(_URL.format(pid=project_id), json=body)
    finally:
        app.dependency_overrides.clear()


def _files(*items: dict[str, str]) -> dict[str, object]:
    return {"files": list(items)}


async def _tag(db: AsyncSession, article_id: UUID, **fields: str) -> None:
    await db.execute(update(Article).where(Article.id == article_id).values(**fields))
    await db.flush()


async def test_gate_order(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    body = _files({"filename": "a.pdf"})

    viewer = await _post(db_session, scope.viewer, scope.project_id, body)
    outsider = await _post(db_session, SEED.outsider_profile, scope.project_id, body)
    missing = await _post(db_session, MANAGER, uuid4(), body)

    assert viewer.status_code == 403, viewer.text
    assert outsider.status_code == 404, outsider.text
    assert missing.status_code == 404, missing.text
    assert missing.json()["error"] == outsider.json()["error"]


async def test_manager_and_reviewer_match_with_a_typed_envelope(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    await _tag(db_session, scope.inclusion_a, doi="10.1/a")

    for user in (MANAGER, scope.reviewer_1):
        response = await _post(db_session, user, scope.project_id, _files({"filename": "a.pdf", "doi": "10.1/A"}))
        assert response.status_code == 200, response.text
        body = response.json()
        assert body["ok"] is True
        assert body["data"] == {
            "results": [
                {
                    "index": 0,
                    "filename": "a.pdf",
                    "status": "matched",
                    "candidates": [
                        {"article_id": str(scope.inclusion_a), "title": "Inclusion A", "has_main": False}
                    ],
                }
            ]
        }


async def test_a_conflict_report_is_matched_without_its_state(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    await _tag(db_session, scope.unresolved, pmid="9090")

    response = await _post(db_session, scope.reviewer_2, scope.project_id, _files({"filename": "c.pdf", "pmid": "9090"}))

    [result] = response.json()["data"]["results"]
    assert result["status"] == "matched"
    assert set(result["candidates"][0]) == {"article_id", "title", "has_main"}


async def test_another_projects_report_is_never_returned(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    other = await make_project(db_session)
    foreign = await make_screening_article(db_session, other, title="Foreign", doi="10.8/foreign")
    await enroll_articles(db_session, other, [foreign], by=MANAGER, phase=FULL_TEXT)

    mine = await _post(db_session, MANAGER, scope.project_id, _files({"filename": "f.pdf", "doi": "10.8/foreign"}))
    theirs = await _post(db_session, scope.reviewer_1, other, _files({"filename": "f.pdf", "doi": "10.8/foreign"}))

    assert mine.json()["data"]["results"][0]["status"] == "unmatched"
    assert theirs.status_code == 404  # reviewer_1 is not a member of the other project


async def test_shape_errors_and_caps_are_422(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)

    async def post(body: dict[str, object]) -> int:
        return (await _post(db_session, MANAGER, scope.project_id, body)).status_code

    assert await post({"files": []}) == 422
    assert await post(_files(*[{"filename": f"f{n}.pdf"} for n in range(201)])) == 422
    assert await post(_files(*[{"filename": f"f{n}.pdf"} for n in range(200)])) == 200
    assert await post(_files({"filename": "a.pdf", "project_id": str(SEED.primary_project)})) == 422
    assert await post({"files": [{"filename": ""}]}) == 422
    assert await post({"files": [{"filename": "a.pdf", "pmid": "1" * 51}]}) == 422


async def test_attaching_a_pdf_after_not_retrieved_leaves_the_outcome(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    article_id = scope.not_retrieved
    body = {
        "articleId": str(article_id),
        "storageKey": f"{scope.project_id}/{article_id}/late.pdf",
        "originalFilename": "late.pdf",
        "contentType": "PDF",
        "bytes": 10,
        "fileRole": "MAIN",
    }
    try:
        async with client_as(str(scope.reviewer_1), db_session) as client:
            with patch(
                "app.services.article_file_service.ArticleFileIngestService.enqueue_parse_at_ingest",
                return_value="task-1",
            ):
                response = await client.post(f"/api/v1/articles/{article_id}/files", json=body)
    finally:
        app.dependency_overrides.clear()
    assert response.status_code == 201, response.text

    read = await ScreeningReviewService(db_session).records(scope.project_id, scope.reviewer_1, FULL_TEXT)
    row = next(r for r in read.rows if r.article_id == article_id)
    assert (row.has_pdf, row.status, row.outcome) == (True, "not_retrieved", "not_retrieved")
```

- [ ] **Step 2: Run the tests; expect FAIL**

`cd "$WT/backend" && uv run pytest tests/integration/test_article_file_match_api.py -q -p no:randomly`
Expected: five failures with 404/405 on the new route; `test_attaching_a_pdf_after_not_retrieved_leaves_the_outcome` already passes (it pins existing behaviour, keep it green).

- [ ] **Step 3: Implement the endpoint and register it**

Create `backend/app/api/v1/endpoints/article_file_match.py`:

```python
"""Propose the full-text report each picked PDF belongs to.

Auth, gate order and envelope only; the match lives in
``app.services.article_file_match_service``. A non-member and a missing project both
get 404 (``public.is_project_member`` is false for both, so the route is no existence
oracle); a member without a reviewer-capable role (a viewer, who cannot attach) gets
403. Nothing is written and nothing about a report's screening state is returned.
"""

from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, status

from app.api.deps.security import get_current_user_sub, is_project_member, is_project_reviewer
from app.core.deps import DbSession
from app.schemas.article_file_match import MatchFilesRequest, MatchFilesResult
from app.schemas.common import ApiResponse
from app.services.article_file_match_service import ArticleFileMatchService
from app.utils.rate_limiter import limiter

router = APIRouter()


@router.post(
    "/{project_id}/articles/match-files",
    response_model=ApiResponse[MatchFilesResult],
    responses={
        status.HTTP_403_FORBIDDEN: {"description": "A member without a reviewer-capable role (a viewer)"},
        status.HTTP_404_NOT_FOUND: {"description": "Not a member of the project, or no such project"},
        status.HTTP_422_UNPROCESSABLE_CONTENT: {
            "description": "No files, more than 200, a blank file name, or an unknown or oversized field"
        },
    },
)
@limiter.limit("30/minute")
async def match_article_files(
    project_id: UUID,
    body: MatchFilesRequest,
    request: Request,
    db: DbSession,
    user_sub: UUID = Depends(get_current_user_sub),
) -> ApiResponse[MatchFilesResult]:
    """One proposal per file: the full-text report with the same DOI or PMID, a tie, or none."""
    if not await is_project_member(db, project_id, user_sub):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Project not found")
    if not await is_project_reviewer(db, project_id, user_sub):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Reviewer role required")
    result = await ArticleFileMatchService(db).match(project_id, body.files)
    return ApiResponse.success(result, trace_id=getattr(request.state, "trace_id", None))
```

In `backend/app/api/v1/router.py` add `article_file_match` to the endpoints import block (alphabetical) and register it with `prefix="/projects"`, `tags=["articles"]` directly after the `article_ris_import` block. The literal `match-files` segment collides with no `{article_id}` route under `/projects/{project_id}/articles/`.

- [ ] **Step 4: Lint, run the tests and the gates**

```bash
cd "$WT/backend" && uv run ruff check --fix . && uv run ruff format .
uv run pytest tests/integration/test_article_file_match_service.py tests/integration/test_article_file_match_api.py tests/integration/test_article_files_endpoints.py -q -p no:randomly
cd "$WT" && make lint-backend && PATH="$PWD/backend/.venv/bin:$PATH" bash scripts/fitness/run_all.sh
```
Expected: all pass; fitness exits 0 (layered arch, envelope, response descriptions, scope guards, vulture ratchet with no new finding). Task 1's `rows.index(...)` ordering and Task 2's test count are the only things that can move; fix, never baseline.

- [ ] **Step 5: Regenerate the API types**

```bash
cd "$WT" && npm run generate:api-types
git -C "$WT" diff --stat frontend/types/api
```
Expected: both generated files change; the diff adds `FileMatchItem`, `FileMatchCandidate`, `FileMatchResult`, `MatchFilesRequest`, `MatchFilesResult`, `ApiResponse_MatchFilesResult_` and the path `/api/v1/projects/{project_id}/articles/match-files`, and nothing unrelated (`grep -c match-files frontend/types/api/openapi.json` is at least 1).

- [ ] **Step 6: Commit**

```bash
git -C "$WT" add backend/app/api/v1/endpoints/article_file_match.py backend/app/api/v1/router.py backend/tests/integration/test_article_file_match_api.py frontend/types/api/openapi.json frontend/types/api/schema.d.ts
git -C "$WT" commit -m "feat(articles): add POST /projects/{id}/articles/match-files

Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>"
```

---

### Task 3: `?pdf=` URL filter, **Missing PDFs (n)** shortcut, zero state

seat: frontend. Depends on: none (scope_ui merged). Parallel with: Tasks 1 and 2.

**Files:**
- Create: `frontend/lib/screening/pdfFilter.ts`, `frontend/lib/screening/pdfFilter.test.ts`
- Modify: `frontend/components/screening/ScreeningRecordList.tsx` (controlled `pdf` filter, zero state)
- Modify: `frontend/components/screening/ScreeningWorkspace.tsx` (read/write `?pdf=`, mount the shortcut in the full-text fragment)
- Modify: `frontend/components/screening/ScreeningToolbarActions.tsx` (add `MissingPdfsShortcut`)
- Modify: `frontend/lib/copy/screening.ts` (keys below)
- Modify (props only): `components/screening/__tests__/ScreeningRecordList.test.tsx`, `ScreeningRecordList.scale.test.tsx`, `ScreeningRecordList.window.test.tsx` (pass `pdfFilter={null}` and `onPdfFilterChange={vi.fn()}`)
- Create: `frontend/components/screening/__tests__/FullTextWorkspace.pdfFilter.test.tsx`

- [ ] **Step 1: Write the failing tests**

`frontend/lib/screening/pdfFilter.test.ts`:

```ts
import {describe, expect, it} from 'vitest';

import {missingPdfCount, readPdfFilter, writePdfFilter} from './pdfFilter';

describe('pdf filter param', () => {
  it('reads missing and attached, and nothing else', () => {
    expect(readPdfFilter(new URLSearchParams('pdf=missing'))).toBe('missing');
    expect(readPdfFilter(new URLSearchParams('pdf=attached'))).toBe('attached');
    expect(readPdfFilter(new URLSearchParams('pdf=foo'))).toBeNull();
    expect(readPdfFilter(new URLSearchParams(''))).toBeNull();
  });

  it('writes and clears the param, keeping the others', () => {
    const params = new URLSearchParams('tab=screening&scope=all');
    writePdfFilter(params, 'missing');
    expect(params.toString()).toBe('tab=screening&scope=all&pdf=missing');
    writePdfFilter(params, null);
    expect(params.toString()).toBe('tab=screening&scope=all');
  });

  it('counts every row without a PDF', () => {
    expect(missingPdfCount([{has_pdf: true}, {has_pdf: false}, {has_pdf: false}])).toBe(2);
  });
});
```

`frontend/components/screening/__tests__/FullTextWorkspace.pdfFilter.test.tsx` (same `vi.mock` header as `FullTextWorkspace.test.tsx`, plus the scope mock):

```tsx
import {screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('sonner', () => ({toast: Object.assign(vi.fn(), {success: vi.fn(), error: vi.fn(), warning: vi.fn()})}));
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({user: {id: 'u1'}, session: null, loading: false, signOut: vi.fn()}),
}));
vi.mock('@/services/articlesService', () => ({uploadArticleFile: vi.fn(), fetchMainFileInfo: vi.fn()}));
vi.mock('@/components/runs/RunPdfContent', () => ({RunPdfContent: () => <div data-testid="pdf" />}));
vi.mock('@/services/articleScopeService', async () =>
  (await import('@/test/helpers/scopeMocks')).scopeServiceMock(['art1', 'art2', 'art3']),
);

import {config, renderWorkspace, row, search, serveAssignments, serveRecords} from './screeningWorkspace.fixtures';

const FT = {phase: 'full_text', ta_outcome: 'include', ta_outcome_kind: 'consensus', ta_reviewer_count: 2} as const;
const WITH_PDF = row({...FT, title: 'Sepsis bundles', has_pdf: true});
const NO_PDF_A = row({...FT, article_id: 'art2', assignment_id: 'a2', queue_rank: 2, title: 'Asthma cohort'});
const NO_PDF_B = row({...FT, article_id: 'art3', assignment_id: 'a3', queue_rank: 3, title: 'Gout registry'});
const FT_CONFIG = config({full_text_reviewer_count: 1, full_text_enrolled: 3});
const FT_PATH = '/projects/p1?tab=screening&screeningTab=full_text';

function open(rows = [WITH_PDF, NO_PDF_A, NO_PDF_B], query = '') {
  serveRecords(rows, 'full_text');
  serveAssignments(rows);
  return renderWorkspace({cfg: FT_CONFIG, path: `${FT_PATH}${query}`, phase: 'full_text'});
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

describe('?pdf= at full text', () => {
  it('filters to the reports without a PDF on a deep link and counts them', async () => {
    open(undefined, '&pdf=missing');

    expect(await screen.findByText('Asthma cohort')).toBeInTheDocument();
    expect(screen.getByText('Gout registry')).toBeInTheDocument();
    expect(screen.queryByText('Sepsis bundles')).toBeNull();
    expect(screen.getByRole('button', {name: 'Missing PDFs (2)'})).toHaveAttribute('aria-pressed', 'true');
  });

  it('the shortcut toggles the param and keeps the other params', async () => {
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole('button', {name: 'Missing PDFs (2)'}));

    await waitFor(() => expect(search().get('pdf')).toBe('missing'));
    expect(search().get('screeningTab')).toBe('full_text');
    expect(screen.queryByText('Sepsis bundles')).toBeNull();

    await user.click(screen.getByRole('button', {name: 'Missing PDFs (2)'}));
    await waitFor(() => expect(search().has('pdf')).toBe(false));
    expect(await screen.findByText('Sepsis bundles')).toBeInTheDocument();
  });

  it('ignores an unknown value', async () => {
    open(undefined, '&pdf=foo');
    expect(await screen.findByText('Sepsis bundles')).toBeInTheDocument();
    expect(screen.getByRole('button', {name: 'Missing PDFs (2)'})).toHaveAttribute('aria-pressed', 'false');
  });

  it('Missing PDFs (0) explains itself and offers every report back', async () => {
    const user = userEvent.setup();
    open([WITH_PDF], '&pdf=missing');

    expect(await screen.findByText('Every full-text report has a PDF attached.')).toBeInTheDocument();
    expect(screen.getByRole('button', {name: 'Missing PDFs (0)'})).toBeInTheDocument();
    await user.click(screen.getByRole('button', {name: 'Show all reports'}));
    expect(await screen.findByText('Sepsis bundles')).toBeInTheDocument();
    expect(search().has('pdf')).toBe(false);
  });

  it('the filter panel writes the same param', async () => {
    // Open the filter popover, pick PDF = Missing, assert search().get('pdf') === 'missing'
    // and that the Missing PDFs shortcut turns pressed (one state, two controls).
  });

  it('title/abstract ignores ?pdf=missing and has no shortcut', async () => {
    serveRecords([row({title: 'Alpha trial', has_pdf: true})]);
    serveAssignments([row()]);
    renderWorkspace({path: '/projects/p1?tab=screening&pdf=missing'});
    expect(await screen.findByText('Alpha trial')).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: /Missing PDFs/})).toBeNull();
  });
});
```

Flesh out the filter-panel test by mirroring how `FullTextWorkspace.test.tsx` already drives the PDF filter (open `Filter`, choose `PDF`, tick `Missing`); the assertion changes from "rows filtered" to "rows filtered and `search().get('pdf') === 'missing'`".

- [ ] **Step 2: Run the tests; expect FAIL**

`cd "$WT" && npx vitest run frontend/lib/screening/pdfFilter.test.ts frontend/components/screening/__tests__/FullTextWorkspace.pdfFilter.test.tsx`
Expected: `pdfFilter` module missing; component tests fail (no shortcut, filter not URL-backed).

- [ ] **Step 3: Implement**

`frontend/lib/screening/pdfFilter.ts`:

```ts
/** The full-text PDF filter lives in the URL (`?pdf=`) so a deep link reproduces it. */
export type PdfFilter = 'missing' | 'attached';

const PDF_PARAM = 'pdf';

export function readPdfFilter(params: URLSearchParams): PdfFilter | null {
  const value = params.get(PDF_PARAM);
  return value === 'missing' || value === 'attached' ? value : null;
}

export function writePdfFilter(params: URLSearchParams, value: PdfFilter | null): void {
  if (value === null) params.delete(PDF_PARAM);
  else params.set(PDF_PARAM, value);
}

/** Every row without a MAIN file; the filter, the PDF column and this count share `has_pdf`. */
export function missingPdfCount(rows: ReadonlyArray<{has_pdf: boolean}>): number {
  return rows.filter((row) => !row.has_pdf).length;
}
```

Copy keys (`frontend/lib/copy/screening.ts`, under "Full-text record panel" or a new `// Missing PDFs` block): `missingPdfsShortcut: 'Missing PDFs ({{n}})'`, `missingPdfsNone: 'Every full-text report has a PDF attached.'`, `showAllReports: 'Show all reports'`.

`ScreeningToolbarActions.tsx`, add:

```tsx
/** Filters the full-text list to the reports without a PDF; the count is over every row. */
export function MissingPdfsShortcut({count, active, onToggle}: {count: number; active: boolean; onToggle: () => void}) {
  return (
    <Button variant="outline" size="sm" className={cn('shrink-0', active && 'bg-accent')} aria-pressed={active} onClick={onToggle}>
      {t('screening', 'missingPdfsShortcut').replace('{{n}}', String(count))}
    </Button>
  );
}
```
(import `cn` from `@/lib/utils`; update the file's header comment.)

`ScreeningRecordList.tsx`: new required props `pdfFilter: PdfFilter | null` and `onPdfFilterChange: (next: PdfFilter | null) => void`. Rename the `filters` state to `localFilters` and derive

```tsx
const filters: FilterValues = fullText && pdfFilter ? {...localFilters, pdf: [pdfFilter]} : localFilters;
const changeFilters = (values: FilterValues) => {
  const {pdf, ...rest} = values;
  setLocalFilters(rest);
  if (fullText) onPdfFilterChange(Array.isArray(pdf) && pdf.length === 1 ? (pdf[0] as PdfFilter) : null);
  onFiltersChange();
};
```
`clearFilters` also calls `onPdfFilterChange(null)` (before `onFiltersChange()`); `clearField` keeps going through `changeFilters`. In the empty branch (`visible.length === 0`), before the `hasActiveFilters` branch, add:

```tsx
) : pdfFilter === 'missing' && missingPdfCount(read.rows) === 0 ? (
  <EmptyListState
    icon={FileText}
    title={t('screening', 'missingPdfsNone')}
    actionLabel={t('screening', 'showAllReports')}
    onAction={() => onPdfFilterChange(null)}
    className="flex flex-col items-center justify-center px-4 py-16"
  />
) : hasActiveFilters ? (
```
(`FileText` from `lucide-react`.) `ScreeningWorkspace.tsx`: derive `const pdfFilter = fullText ? readPdfFilter(searchParams) : null;`, add `changePdfFilter` (below `updateParams`: `updateParams((params) => writePdfFilter(params, next)); setKeepArticleIds(new Set());`), pass both props to `ScreeningRecordList`, and in the full-text fragment of `toolbarActions` insert, before `ExportExcludedReportsButton`:

```tsx
{rows && (
  <MissingPdfsShortcut
    count={missingPdfCount(rows)}
    active={pdfFilter === 'missing'}
    onToggle={() => changePdfFilter(pdfFilter === 'missing' ? null : 'missing')}
  />
)}
```
Update the workspace header comment (URL: `?pdf=` at full text).

- [ ] **Step 4: Verify**

```bash
cd "$WT" && npx vitest run frontend/lib/screening frontend/components/screening
npm run typecheck && npm run lint
npx knip --no-tag-hints && npx knip --production --no-tag-hints
python3 scripts/fitness/check_copy_keys.py && python3 scripts/fitness/check_react_query_keys.py && python3 scripts/fitness/check_ui_primitives.py
```
Expected: every suite green (the existing `FullTextWorkspace.test.tsx` PDF-filter tests must still pass unchanged: the panel and the URL are one state); typecheck, lint, both knip runs and the fitness scripts exit 0.

- [ ] **Step 5: Commit**

```bash
git -C "$WT" add frontend/lib/screening frontend/components/screening frontend/lib/copy/screening.ts
git -C "$WT" commit -m "feat(screening): URL-backed missing-PDF filter and a Missing PDFs shortcut at full text

Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>"
```

---

### Task 4: Inline **Attach PDF**, **Retry parse** and the three states in `FullTextRecordView`

seat: frontend. Depends on: Task 3 (copy file). Parallel with: Tasks 1 and 2.

**Files:**
- Create: `frontend/hooks/extraction/useArticleFilesQuery.ts` (the files query moved out of `useArticleDocuments`; exports `useArticleFilesQuery` and `PENDING_POLL_MS`)
- Modify: `frontend/hooks/extraction/useArticleDocuments.ts` (consume it; behaviour unchanged)
- Create: `frontend/components/screening/FullTextFileNotice.tsx`
- Modify: `frontend/components/screening/FullTextRecordView.tsx` (mount the notice in `header`)
- Modify: `frontend/lib/copy/screening.ts`
- Modify: `frontend/components/screening/__tests__/FullTextRecordView.test.tsx` (new `describe`)
- Check (serve `*/api/v1/articles/:articleId/files` or they fail on an unhandled request): `ScreeningRecordPanel.test.tsx`, `FullTextWorkspace.test.tsx`, `FullTextWorkspace.pdfFilter.test.tsx` (the docked record panel is only mounted after a row is opened; fix a suite only if it fails)

- [ ] **Step 1: Write the failing tests**

Append to `FullTextRecordView.test.tsx` (it already has `serve`, `renderPanel`, `row`, `config`, `assignment`, `attachAPdf`, `MAIN_FILE`):

```tsx
const REPARSE_URL = '*/api/v1/article-files/:fileId/reparse';
const FAILED_FILE = {...MAIN_FILE, extractionStatus: 'parse_failed', extractionError: 'bad xref table'};

describe('FullTextRecordView file states', () => {
  it('offers Attach PDF in the Abstract view when no PDF is attached', async () => {
    const files = {current: [] as unknown[]};
    serve(assignment(), files);
    const user = userEvent.setup();
    const {rerender} = renderPanel();

    expect(await screen.findByText('An abstract about sepsis.')).toBeInTheDocument();
    await user.click(await screen.findByRole('button', {name: 'Attach PDF'}));
    await user.upload(await screen.findByLabelText(/Select Files/), new File(['%PDF'], 'a.pdf', {type: 'application/pdf'}));
    vi.mocked(uploadArticleFile).mockImplementation(async () => {
      files.current = [MAIN_FILE];
      return {ok: true, data: undefined} as never;
    });
    await user.click(screen.getByRole('button', {name: /Upload 1 file/}));
    await waitFor(() => expect(uploadArticleFile).toHaveBeenCalledTimes(1));
    rerender(row({has_pdf: true}));

    expect(await screen.findByTestId('pdf')).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: 'Attach PDF'})).toBeNull();
  });

  it('shows no attach action to a read-only member', async () => {
    serve(assignment({status: 'awaiting_others'}), {current: []});
    renderPanel({config: config({can_review: false, can_manage: false, can_arbitrate: false})});

    expect(await screen.findByText(/No PDF yet/)).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: 'Attach PDF'})).toBeNull();
  });

  it('a failed parse is its own state with Retry parse, not "no PDF"', async () => {
    serve(assignment(), {current: [FAILED_FILE]});
    let reparsed: string | null = null;
    server.use(
      http.post(REPARSE_URL, ({params}) => {
        reparsed = params.fileId as string;
        return ok({...FAILED_FILE, extractionStatus: 'pending'});
      }),
    );
    const user = userEvent.setup();
    renderPanel({row: row({has_pdf: true})});

    expect(await screen.findByText(/text could not be parsed/)).toBeInTheDocument();
    expect(screen.getByText(/bad xref table/)).toBeInTheDocument();
    expect(screen.queryByText(/No PDF yet/)).toBeNull();
    expect(screen.queryByRole('button', {name: 'Attach PDF'})).toBeNull();
    await user.click(screen.getByRole('button', {name: 'Retry parse'}));
    await waitFor(() => expect(reparsed).toBe('f1'));
  });

  it('hides Retry parse from a read-only member but still says the parse failed', async () => {
    serve(assignment({status: 'awaiting_others'}), {current: [FAILED_FILE]});
    renderPanel({row: row({has_pdf: true}), config: config({can_review: false, can_manage: false, can_arbitrate: false})});
    expect(await screen.findByText(/text could not be parsed/)).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: 'Retry parse'})).toBeNull();
  });

  it('a failed files read renders neither "no PDF" nor Retry parse', async () => {
    server.use(
      http.get(ASSIGNMENT_URL, () => ok(assignment())),
      http.get(FILES_URL, () => HttpResponse.json({ok: false, error: {code: 'X', message: 'x'}}, {status: 500})),
      http.get(TEXT_BLOCKS_URL, () => ok([])),
    );
    renderPanel();
    expect(await screen.findByText('An abstract about sepsis.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText(/No PDF yet/)).toBeNull());
    expect(screen.queryByRole('button', {name: 'Retry parse'})).toBeNull();
  });

  it('attaching after Not retrieved leaves the outcome and says so', async () => {
    const files = {current: [] as unknown[]};
    serve(assignment({status: 'decided'}), files);
    let decided = 0;
    server.use(http.post(DECIDE_URL, () => { decided += 1; return ok(assignment()); }));
    const notRetrieved = row({status: 'not_retrieved', outcome: 'not_retrieved', outcome_kind: 'consensus'});
    const user = userEvent.setup();
    const {rerender} = renderPanel({row: notRetrieved});

    await user.click(await screen.findByRole('button', {name: 'Attach PDF'})); // still offered
    vi.mocked(uploadArticleFile).mockImplementation(async () => {
      files.current = [MAIN_FILE];
      return {ok: true, data: undefined} as never;
    });
    await user.upload(await screen.findByLabelText(/Select Files/), new File(['%PDF'], 'late.pdf', {type: 'application/pdf'}));
    await user.click(screen.getByRole('button', {name: /Upload 1 file/}));
    await waitFor(() => expect(uploadArticleFile).toHaveBeenCalledTimes(1));
    rerender({...notRetrieved, has_pdf: true});

    expect(await screen.findByText(/outcome stays Not retrieved/)).toBeInTheDocument();
    expect(screen.getAllByText('Not retrieved').length).toBeGreaterThan(0); // the chip is unchanged
    expect(decided).toBe(0);
  });
});
```
(import `HttpResponse` from `msw` if not already; `ASSIGNMENT_URL`, `DECIDE_URL`, `FILES_URL`, `TEXT_BLOCKS_URL` are already constants in that file; in the Abstract-view test, call `vi.mocked(uploadArticleFile).mockImplementation` before the click as `attachAPdf` does, and reuse `attachAPdf` when it fits.)

- [ ] **Step 2: Run the tests; expect FAIL**

`cd "$WT" && npx vitest run frontend/components/screening/__tests__/FullTextRecordView.test.tsx`
Expected: the six new tests fail (no `Attach PDF`, no `Retry parse`); the existing ones still pass.

- [ ] **Step 3: Implement**

`hooks/extraction/useArticleFilesQuery.ts`: move the `useQuery` block (key `articleKeys.files(articleId ?? '')`, `enabled: Boolean(articleId)`, `staleTime: FILES_STALE_MS`, `queryFn: listArticleFiles`, the `refetchInterval` that polls while any file is `pending`) and the `FILES_STALE_MS`/`PENDING_POLL_MS` constants out of `useArticleDocuments.ts` verbatim; `useArticleDocuments` calls `useArticleFilesQuery(articleId)` and keeps `filesQuery.data` / `isPending` / `isError` / `refetch` exactly as before (`PENDING_POLL_MS` is imported for the blocks poll). Run `useArticleDocuments`' existing tests unchanged.

`components/screening/FullTextFileNotice.tsx`:

```tsx
/**
 * What the full-text record header says about the report's MAIN file: nothing while the
 * files read loads or fails (the document body owns those states, and a failed read must
 * never read as "no PDF"), "no PDF yet" with Attach, "attached but its text could not be
 * parsed" with Retry parse, and, for a report whose outcome is Not retrieved, a note that a
 * PDF attached later does not change that outcome. Attach and Retry follow `canAttach`.
 */
export interface FullTextFileNoticeProps {
  projectId: string;
  articleId: string;
  canAttach: boolean;
  /** Render the missing-PDF block (false when the PDF pane already shows its own empty state). */
  showMissing: boolean;
  notRetrieved: boolean;
}

export function FullTextFileNotice({projectId, articleId, canAttach, showMissing, notRetrieved}: FullTextFileNoticeProps) {
  const files = useArticleFilesQuery(articleId);
  const reparse = useReparseArticleFile(articleId);
  const [uploadOpen, setUploadOpen] = useState(false);
  const main = files.data?.find((file) => file.fileRole === 'MAIN') ?? null;
  const missing = files.data !== undefined && main === null;
  const parseFailed = main?.extractionStatus === 'parse_failed';
  return (
    <>
      {missing && showMissing && (
        <div role="status" className="flex flex-wrap items-center gap-2 rounded-md border border-border/40 bg-muted/30 px-3 py-2 text-[12px] text-muted-foreground">
          <span>{t('screening', 'pdfMissingNotice')}</span>
          {canAttach && <Button size="sm" variant="outline" onClick={() => setUploadOpen(true)}>{t('screening', 'attachPdf')}</Button>}
        </div>
      )}
      {parseFailed && (
        <div role="status" className="flex flex-wrap items-center gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-[12px]">
          <span>{t('screening', 'parseFailedNotice')}{main?.extractionError ? ` ${t('screening', 'parseFailedReason').replace('{{reason}}', main.extractionError)}` : ''}</span>
          {canAttach && main && (
            <Button size="sm" variant="outline" disabled={reparse.isPending} aria-busy={reparse.isPending || undefined} onClick={() => reparse.mutate(main.id)}>
              {t('screening', 'retryParse')}
            </Button>
          )}
        </div>
      )}
      {notRetrieved && main !== null && <p role="status" className="text-[12px] text-muted-foreground">{t('screening', 'notRetrievedAttached')}</p>}
      {canAttach && (
        <ArticleFileUploadDialogNew open={uploadOpen} onOpenChange={setUploadOpen} articleId={articleId} projectId={projectId} onFileUploaded={() => setUploadOpen(false)} />
      )}
    </>
  );
}
```
Copy keys: `attachPdf: 'Attach PDF'`, `pdfMissingNotice: 'No PDF yet. Attach one to read the full text beside the decision.'`, `parseFailedNotice: 'The PDF is attached, but its text could not be parsed.'`, `parseFailedReason: 'Reason: {{reason}}'`, `retryParse: 'Retry parse'`, `notRetrievedAttached: 'A PDF is attached now. The outcome stays Not retrieved until a reviewer changes it.'`. (`useReparseArticleFile` already toasts `pdf.docReparseQueued` and invalidates files, text blocks and content markdown.) Do not reuse the exact text `No PDF attached`: `FullTextDecisionPane` and the screening E2E assert it.

`FullTextRecordView.tsx`: inside `header` (after `CriteriaPanel`) add

```tsx
<FullTextFileNotice
  projectId={projectId}
  articleId={row.article_id}
  canAttach={!readOnly}
  showMissing={!(maximized && !belowDesktop) && view === 'abstract'}
  notRetrieved={row.outcome === 'not_retrieved' || row.my_decision === 'not_retrieved'}
/>
```
`showMissing` is false while the PDF pane is showing (maximized split, or the docked PDF view), where `ArticleDocumentsBody` already renders the missing state with its own **Add file**: one attach action per surface. Update the file's header comment (the missing-PDF state in the Abstract view now offers Attach too).

- [ ] **Step 4: Verify**

```bash
cd "$WT" && npx vitest run frontend/components/screening frontend/hooks/extraction frontend/test/components/ArticleDocumentsBody.test.tsx
npm run typecheck && npm run lint
npx knip --no-tag-hints && npx knip --production --no-tag-hints
python3 scripts/fitness/check_copy_keys.py && python3 scripts/fitness/check_react_query_keys.py
```
Expected: green, including the unchanged "attaching a PDF refreshes the row and the panel" and the maximized attach test; knip zero in both modes.

- [ ] **Step 5: Commit**

```bash
git -C "$WT" add frontend/hooks/extraction frontend/components/screening frontend/lib/copy/screening.ts
git -C "$WT" commit -m "feat(screening): attach and retry the parse from the full-text record header

Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>"
```

---

### Task 5: `BatchPdfAttachDialog`: hand-picked pairs, three-at-a-time upload, retry failed

seat: frontend. Depends on: Task 3. Parallel with: none.

**Files:**
- Create: `frontend/lib/screening/batchAttach.ts`, `frontend/lib/screening/batchAttach.test.ts`
- Create: `frontend/hooks/screening/useBatchAttach.ts`
- Create: `frontend/components/screening/BatchPdfAttachDialog.tsx` (exports `BatchPdfAttachButton`; the dialog stays internal)
- Modify: `frontend/components/screening/ScreeningWorkspace.tsx` (mount `BatchPdfAttachButton` in the full-text fragment for `!readOnly`)
- Modify: `frontend/lib/copy/screening.ts`
- Create: `frontend/components/screening/__tests__/BatchPdfAttachDialog.test.tsx`

Rules this task implements (Rulings 7 and 10): the review table pairs each picked file with a full-text report chosen by hand; an entry whose target already has a MAIN, or whose target another entry also names, is flagged and starts unselected; a selected entry uploads as `MAIN` only when it is the first selected one for a target without a MAIN, otherwise `SUPPLEMENT`; uploads run three at a time through `uploadArticleFile`; each file has its own result; **Retry failed (n)** re-runs only the failed ones.

- [ ] **Step 1: Write the failing tests**

`frontend/lib/screening/batchAttach.test.ts`:

```ts
import {describe, expect, it} from 'vitest';

import {
  assignTarget,
  planBatch,
  runPool,
  setSelected,
  toUploadItems,
  type AttachTarget,
  type BatchEntry,
} from './batchAttach';

const target = (id: string, hasMain = false): AttachTarget => ({articleId: id, title: `Report ${id}`, hasMain});
const entry = (id: string, picked: AttachTarget | null = null): BatchEntry => ({
  id,
  file: new File(['x'], `${id}.pdf`, {type: 'application/pdf'}),
  target: picked,
  selected: picked !== null && !picked.hasMain,
  match: {kind: 'none'},
});

describe('planBatch', () => {
  it('gives the first selected file for a target without a MAIN the MAIN role and the rest SUPPLEMENT', () => {
    const plan = planBatch([
      setSelected([entry('a', target('A'))], 'a', true)[0],
      {...entry('b', target('A')), selected: true},
    ]);
    expect(plan.map((e) => e.role)).toEqual(['MAIN', 'SUPPLEMENT']);
    expect(plan.every((e) => e.flags.includes('shared-target'))).toBe(true);
  });

  it('flags a target that already has a MAIN, never offers it a second MAIN, and starts it unselected', () => {
    const entries = assignTarget([entry('a')], 'a', target('A', true));
    expect(entries[0].selected).toBe(false);
    const plan = planBatch(setSelected(entries, 'a', true));
    expect(plan[0]).toMatchObject({role: 'SUPPLEMENT', flags: ['existing-main']});
  });

  it('assigning a second file to a taken target leaves it unselected and flagged', () => {
    const first = assignTarget([entry('a'), entry('b')], 'a', target('A'));
    const both = assignTarget(first, 'b', target('A'));
    expect(both.map((e) => e.selected)).toEqual([true, false]);
    expect(planBatch(both)[1].flags).toContain('shared-target');
  });

  it('uploads only selected entries that have a target', () => {
    const plan = planBatch([entry('a', target('A')), entry('b', null), {...entry('c', target('C')), selected: false}]);
    expect(toUploadItems(plan).map((i) => i.id)).toEqual(['a']);
  });
});

describe('runPool', () => {
  it('never runs more than the limit at once and runs everything', async () => {
    let active = 0;
    let peak = 0;
    const seen: number[] = [];
    await runPool([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      seen.push(n);
      active -= 1;
    });
    expect(peak).toBe(3);
    expect(seen.sort()).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });
});
```

`frontend/components/screening/__tests__/BatchPdfAttachDialog.test.tsx` (mocks as in `FullTextRecordView.test.tsx`: supabase client, `sonner`, `AuthContext`, `@/services/articlesService` with `uploadArticleFile`):

```tsx
function rowsFor(...titles: string[]): ScreeningRecordRow[] {
  return titles.map((title, i) =>
    row({phase: 'full_text', article_id: `art${i + 1}`, assignment_id: `a${i + 1}`, title, has_pdf: title.startsWith('Has PDF')}),
  );
}
const pdf = (name: string) => new File(['%PDF'], name, {type: 'application/pdf'});
async function pick(user: ReturnType<typeof userEvent.setup>, trigger: string, option: string) {
  await user.click(screen.getByRole('combobox', {name: trigger}));
  await user.click(await screen.findByRole('option', {name: option}));
}

describe('BatchPdfAttachDialog', () => {
  it('pairs picked files by hand, uploads three at a time and retries only the failed one', async () => {
    let active = 0;
    let peak = 0;
    const failOnce = new Set(['d.pdf']);
    vi.mocked(uploadArticleFile).mockImplementation(async ({file}) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      if (failOnce.delete((file as File).name)) return {ok: false, error: {message: 'Upload failed'}} as never;
      return {ok: true, data: undefined} as never;
    });
    const user = userEvent.setup();
    renderButton(rowsFor('Alpha', 'Beta', 'Gamma', 'Delta', 'Has PDF Epsilon'));
    await user.click(screen.getByRole('button', {name: 'Attach PDFs'}));
    await user.upload(screen.getByLabelText('Select PDFs'), ['a.pdf', 'b.pdf', 'c.pdf', 'd.pdf', 'e.pdf', 'f.pdf'].map(pdf));

    // Hand-pick the pairs.
    await pick(user, 'Report for a.pdf', 'Alpha');
    await pick(user, 'Report for b.pdf', 'Beta');
    await pick(user, 'Report for c.pdf', 'Gamma');
    await pick(user, 'Report for d.pdf', 'Delta');
    await pick(user, 'Report for e.pdf', 'Has PDF Epsilon');   // existing MAIN: flagged, unselected
    await pick(user, 'Report for f.pdf', 'Alpha');              // same target as a.pdf: flagged, unselected

    expect(screen.getAllByText('Already has a main PDF')).toHaveLength(1);
    expect(screen.getAllByText('Another file is attached to this report')).toHaveLength(2);
    await user.click(screen.getByRole('button', {name: 'Attach 4 PDFs'}));

    expect(await screen.findByRole('button', {name: 'Retry failed (1)'})).toBeInTheDocument();
    expect(uploadArticleFile).toHaveBeenCalledTimes(4);
    expect(peak).toBeLessThanOrEqual(3);
    expect(vi.mocked(uploadArticleFile).mock.calls.every(([p]) => p.role === 'MAIN')).toBe(true);

    await user.click(screen.getByRole('button', {name: 'Retry failed (1)'}));
    await waitFor(() => expect(uploadArticleFile).toHaveBeenCalledTimes(5));
    expect(vi.mocked(uploadArticleFile).mock.calls[4][0].file.name).toBe('d.pdf');
    expect(screen.queryByRole('button', {name: /Retry failed/})).toBeNull();
  });

  it('refuses more than 100 files and non-PDF files with a message', async () => { /* upload 101 files: the message "Pick at most 100 PDFs" shows and no table */ });
  it('disables the trigger and the close button while uploading', async () => { /* a never-resolving upload: Attach N PDFs is disabled and aria-busy */ });
  it('invalidates files, the screening family and the article lists after the run', async () => { /* spy on queryClient.invalidateQueries keys */ });
});
```
Write the three stubbed tests out in full (they are one assertion each; mirror the first test's setup). `renderButton(rows)` renders `<BatchPdfAttachButton projectId="p1" rows={rows} />` in a `QueryClientProvider`; stub `Element.prototype.scrollIntoView` and `hasPointerCapture` as `FullTextRecordView.test.tsx`/other Radix Select suites do.

- [ ] **Step 2: Run the tests; expect FAIL**

`cd "$WT" && npx vitest run frontend/lib/screening/batchAttach.test.ts frontend/components/screening/__tests__/BatchPdfAttachDialog.test.tsx`
Expected: module not found errors.

- [ ] **Step 3: Implement `lib/screening/batchAttach.ts`**

Exports (pure, no React):

```ts
export const BATCH_CONCURRENCY = 3;
export const MAX_BATCH_FILES = 100;

export interface AttachTarget {articleId: string; title: string; hasMain: boolean}
/** What the match endpoint said about an entry; `none` until Task 6 fills it. */
export type MatchState =
  | {kind: 'none'}
  | {kind: 'matched'}
  | {kind: 'ambiguous'; candidates: AttachTarget[]}
  | {kind: 'unmatched'};
export interface BatchEntry {id: string; file: File; target: AttachTarget | null; selected: boolean; match: MatchState}
export type EntryFlag = 'existing-main' | 'shared-target';
export interface PlannedEntry extends BatchEntry {role: FileRole; flags: EntryFlag[]}
export interface UploadItem {id: string; file: File; articleId: string; role: FileRole}
```

- `assignTarget(entries, id, target)`: sets the entry's `target`; `selected = target !== null && !target.hasMain && !entries.some((o) => o.id !== id && o.selected && o.target?.articleId === target.articleId)`.
- `setSelected(entries, id, selected)`: toggles one entry.
- `planBatch(entries)`: per entry `flags` (`existing-main` when `target.hasMain`; `shared-target` when another entry names the same article) and `role` (`MAIN` for the first selected entry per target whose `hasMain` is false, else `SUPPLEMENT`; unselected entries read `SUPPLEMENT`).
- `toUploadItems(plan)`: selected entries with a target, mapped to `UploadItem`.
- `runPool(items, limit, worker)`: `limit` lanes pulling from one index (`let next = 0; const lane = async () => { while (next < items.length) await worker(items[next++]); }`); the worker must not throw.

- [ ] **Step 4: Implement `hooks/screening/useBatchAttach.ts`**

```ts
export type FileOutcome = {state: 'uploading'} | {state: 'done'} | {state: 'failed'; message: string};

export function useBatchAttach(projectId: string) {
  const queryClient = useQueryClient();
  const [outcomes, setOutcomes] = useState<Record<string, FileOutcome>>({});
  const [running, setRunning] = useState(false);

  const run = async (items: UploadItem[]) => {
    setRunning(true);
    await runPool(items, BATCH_CONCURRENCY, async (item) => {
      const id = item.id;
      setOutcomes((prev) => ({...prev, [id]: {state: 'uploading'}}));
      const result = await uploadArticleFile({
        projectId,
        articleId: item.articleId,
        storageKey: generateStorageKey(projectId, item.articleId, item.file.name),
        file: item.file,
        role: item.role,
      });
      setOutcomes((prev) => ({
        ...prev,
        [id]: result.ok ? {state: 'done'} : {state: 'failed', message: result.error.message || t('articles', 'errorUnknown')},
      }));
    });
    await Promise.all([
      invalidateScreening(queryClient, projectId),
      invalidateProjectArticles(queryClient, projectId),
      ...[...new Set(items.map((item) => item.articleId))].map((articleId) =>
        queryClient.invalidateQueries({queryKey: articleKeys.files(articleId)}),
      ),
    ]);
    setRunning(false);
  };
  return {outcomes, running, run};
}
```
No `try/finally`: `uploadArticleFile` returns an `ErrorResult` and never rejects. `invalidateScreening` is imported from `@/lib/query-keys/screening`, `invalidateProjectArticles` and `articleKeys` from `@/lib/query-keys`/`@/lib/query-keys/articles`.

- [ ] **Step 5: Implement the dialog and mount it**

`BatchPdfAttachDialog.tsx` exports `BatchPdfAttachButton({projectId, rows})` (the trigger `Button size="sm" variant="outline"` labelled **Attach PDFs**, owning `open`) and renders an internal `BatchPdfAttachDialog`. Dialog content, top to bottom:

1. A `Label`-wrapped visually-hidden `<input type="file" multiple accept="application/pdf,.pdf">` named **Select PDFs** (a visible `Button` forwards the click). Each file goes through `validateFile` (`@/lib/file-validation`); invalid ones are listed in an `Alert` ("n files skipped: ..."). More than `MAX_BATCH_FILES` shows `Pick at most 100 PDFs` and builds no table. Entries get `{id: crypto.randomUUID(), target: null, selected: false, match: {kind: 'none'}}`.
2. Once entries exist, a `Table` (one row per file): file name + size; a `Select` with `aria-label` `Report for {file.name}` whose items are the full-text `rows` (`title`, suffixed by `t('screening','batchHasPdf')` when `row.has_pdf`) plus a clear option; a `Checkbox` (`aria-label` `Attach {file.name}`); the flag text (`Already has a main PDF`, `Another file is attached to this report`) from `planBatch`; and, after a run, the outcome (Uploading spinner / Attached / the failure message). Choosing a report calls `assignTarget(entries, id, {articleId: row.article_id, title: row.title, hasMain: row.has_pdf})`.
3. Footer: **Cancel**/**Done** (disabled while `running`, and `onOpenChange` ignores a close while `running`), **Attach N PDFs** (N = `toUploadItems(plan).length`, disabled at 0 or while running, `aria-busy` while running, `Loader2` icon) and, once some outcome is `failed` and nothing runs, **Retry failed (n)** which calls `run` with only the failed upload items. A `done` entry's checkbox and Select are disabled.

Reset entries and outcomes when the dialog closes. Pass `rows` from the workspace: `{!readOnly && rows && <BatchPdfAttachButton projectId={projectId} rows={rows} />}` in the full-text fragment of `toolbarActions` (after the Missing PDFs shortcut). Copy keys (screening namespace): `batchAttachOpen: 'Attach PDFs'`, `batchAttachTitle: 'Attach PDFs to full-text reports'`, `batchAttachDescription: 'Pick PDFs, choose the report each belongs to, then confirm. Files upload three at a time.'`, `batchSelectPdfs: 'Select PDFs'`, `batchTooMany: 'Pick at most 100 PDFs'`, `batchSkipped: '{{n}} files skipped'`, `batchReportFor: 'Report for {{file}}'`, `batchAttachFile: 'Attach {{file}}'`, `batchHasPdf: 'has PDF'`, `batchFlagExistingMain: 'Already has a main PDF'`, `batchFlagShared: 'Another file is attached to this report'`, `batchAttachN: 'Attach {{n}} PDFs'`, `batchRetryFailed: 'Retry failed ({{n}})'`, `batchStatusUploading: 'Uploading…'`, `batchStatusDone: 'Attached'`, `batchDone: 'Done'`. Use `Attach 1 PDF` (singular) via a second key `batchAttachOne`.

- [ ] **Step 6: Verify**

```bash
cd "$WT" && npx vitest run frontend/lib/screening frontend/components/screening
npm run typecheck && npm run lint
npx knip --no-tag-hints && npx knip --production --no-tag-hints
python3 scripts/fitness/check_copy_keys.py && python3 scripts/fitness/check_react_query_keys.py && python3 scripts/fitness/check_frontend_data_path.py && python3 scripts/fitness/check_ui_primitives.py
```
Expected: green; `check_frontend_data_path.py` baseline unchanged (the dialog adds no `supabase.from`); knip zero in both modes (every export of `batchAttach.ts` is used by the hook or the dialog; `MatchState` is read by the dialog's ambiguous hint in Task 6, so declare it in Task 6 if production knip flags the unused `ambiguous`/`unmatched` members now: types are not flagged, but `match` field reads must exist, so render `entry.match.kind === 'unmatched'` hint text only in Task 6).

- [ ] **Step 7: Commit**

```bash
git -C "$WT" add frontend/lib/screening frontend/hooks/screening/useBatchAttach.ts frontend/components/screening frontend/lib/copy/screening.ts
git -C "$WT" commit -m "feat(screening): attach several PDFs to full-text reports in one confirmed batch

Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>"
```

---

### Task 6: Proposals: PDF identifiers, match request, loading and error states

seat: frontend. Depends on: Tasks 2 and 5. Parallel with: none.

**Files:**
- Create: `frontend/lib/pdfIdentifiers.ts`, `frontend/lib/pdfIdentifiers.test.ts`
- Create: `frontend/services/articleFileMatchService.ts`
- Create: `frontend/hooks/screening/useMatchArticleFiles.ts`
- Modify: `frontend/lib/screening/batchAttach.ts` (add `applyMatches`), `frontend/lib/screening/batchAttach.test.ts`
- Modify: `frontend/components/screening/BatchPdfAttachDialog.tsx` (match step and its states)
- Modify: `frontend/components/screening/__tests__/BatchPdfAttachDialog.test.tsx`
- Modify: `frontend/lib/copy/screening.ts`

- [ ] **Step 1: Write the failing tests**

`frontend/lib/pdfIdentifiers.test.ts`:

```ts
import {beforeEach, describe, expect, it, vi} from 'vitest';

const getDocument = vi.fn();
vi.mock('pdfjs-dist', () => ({GlobalWorkerOptions: {}, getDocument: (...args: unknown[]) => getDocument(...args)}));
vi.mock('@/lib/pdf-worker', () => ({PDF_WORKER_SRC: 'worker.js'}));

import {readPdfIdentifiers} from './pdfIdentifiers';

const file = () => new File([new Uint8Array([37, 80, 68, 70])], 'x.pdf', {type: 'application/pdf'});
function document_(info: Record<string, unknown>, xmp: Record<string, string> = {}) {
  getDocument.mockReturnValue({
    promise: Promise.resolve({getMetadata: async () => ({info, metadata: {get: (key: string) => xmp[key] ?? null}})}),
    destroy: vi.fn(),
  });
}

describe('readPdfIdentifiers', () => {
  beforeEach(() => getDocument.mockReset());

  it('reads a DOI from the info dictionary and trims trailing punctuation', async () => {
    document_({Subject: 'J Crit Care. doi:10.1016/j.jcrc.2020.01.002.'});
    expect(await readPdfIdentifiers(file())).toEqual({doi: '10.1016/j.jcrc.2020.01.002'});
  });

  it('reads the DOI and PMID from XMP', async () => {
    document_({}, {'prism:doi': '10.1/abc', 'dc:identifier': 'PMID: 31415926'});
    expect(await readPdfIdentifiers(file())).toEqual({doi: '10.1/abc', pmid: '31415926'});
  });

  it('answers nothing, never throws, when the file cannot be read', async () => {
    getDocument.mockImplementation(() => {
      throw new Error('bad pdf');
    });
    expect(await readPdfIdentifiers(file())).toEqual({});
  });
});
```

Additions to `batchAttach.test.ts`:

```ts
describe('applyMatches', () => {
  const entries = [entry('a'), entry('b'), entry('c'), entry('d')];
  const results = [
    {index: 0, filename: 'a.pdf', status: 'matched', candidates: [{article_id: 'A', title: 'Report A', has_main: false}]},
    {index: 1, filename: 'b.pdf', status: 'matched', candidates: [{article_id: 'A', title: 'Report A', has_main: false}]},
    {index: 2, filename: 'c.pdf', status: 'ambiguous', candidates: [
      {article_id: 'E', title: 'Report E', has_main: false},
      {article_id: 'F', title: 'Report F', has_main: true},
    ]},
    {index: 3, filename: 'd.pdf', status: 'unmatched', candidates: []},
  ] as const;

  it('proposes matched reports, leaves ties and misses for the user, and flags a shared target', () => {
    const next = applyMatches(entries, results);
    expect(next.map((e) => e.target?.articleId ?? null)).toEqual(['A', 'A', null, null]);
    expect(next.map((e) => e.selected)).toEqual([true, false, false, false]); // second file for A starts unselected
    expect(next[2].match).toMatchObject({kind: 'ambiguous'});
    expect(next[3].match).toEqual({kind: 'unmatched'});
    expect(planBatch(next)[1].flags).toContain('shared-target');
  });

  it('starts a matched report that already has a MAIN unselected', () => {
    const [only] = applyMatches([entry('a')], [{index: 0, filename: 'a.pdf', status: 'matched', candidates: [{article_id: 'A', title: 'T', has_main: true}]}]);
    expect(only.selected).toBe(false);
    expect(planBatch([only])[0].flags).toContain('existing-main');
  });
});
```
(import `applyMatches`.)

Dialog tests (add to `BatchPdfAttachDialog.test.tsx`; mock `@/lib/pdfIdentifiers` with `readPdfIdentifiers: vi.fn(async (file: File) => IDS[file.name] ?? {})`; MSW handler `*/api/v1/projects/:projectId/articles/match-files`):

```tsx
it('proposes reports for ten files, flags the awkward ones and uploads only what the user confirms', async () => {
  // 10 files: f1,f2,f4,f8,f9,f10 match distinct reports; f3 matches a report that has a MAIN;
  // f5 matches the same report as f4; f6 is ambiguous (2 candidates); f7 is unmatched ("scan001.pdf").
  // The handler records the request body: assert it carries {filename, doi?, pmid?} per file, in order,
  // with the identifiers returned by the mocked readPdfIdentifiers, and no other key.
  // Expect: 'Already has a main PDF' x1, 'Another file is attached to this report' x2,
  // 'Pick one of 2 matching reports' on f6, 'No report matched' on f7.
  // Pick f6 -> a candidate and f7 -> a report by hand, click 'Attach 8 PDFs'.
  // uploadArticleFile fails for f8 once: 'Retry failed (1)' re-runs only f8; peak concurrency <= 3.
});

it('shows a loading state while matching and disables confirmation', async () => { /* handler delays; 'Matching 10 files…' visible; 'Attach' disabled */ });

it('a failed match request shows the error with Retry and Pick by hand', async () => {
  // 500 -> alert with the message; 'Retry' re-posts and succeeds; 'Pick by hand' shows the table with no proposals.
});

it('reads no identifier twice and sends no more than the files picked', async () => { /* readPdfIdentifiers called once per file */ });
```
Write all four out in full; the first is the spec's acceptance scenario (ten files, two ambiguous names, two files proposing the same report, one existing MAIN, one failure).

- [ ] **Step 2: Run the tests; expect FAIL**

`cd "$WT" && npx vitest run frontend/lib/pdfIdentifiers.test.ts frontend/lib/screening/batchAttach.test.ts frontend/components/screening/__tests__/BatchPdfAttachDialog.test.tsx`
Expected: missing modules and the new dialog tests failing.

- [ ] **Step 3: Implement the identifier reader**

`frontend/lib/pdfIdentifiers.ts` (module-level, try/catch is free here; never used from a component body directly):

```ts
import {PDF_WORKER_SRC} from '@/lib/pdf-worker';

export interface PdfIdentifiers {doi?: string; pmid?: string}

const DOI = /\b(10\.\d{4,9}\/[^\s"<>]+)/i;
const PMID = /\bPMID\s*[:#]?\s*(\d{1,9})\b/i;

/** The DOI and PMID a PDF declares in its metadata (info dictionary, XMP). Page text is never read; any failure is `{}`. */
export async function readPdfIdentifiers(file: File): Promise<PdfIdentifiers> {
  try {
    const pdfjs = await import('pdfjs-dist');
    pdfjs.GlobalWorkerOptions.workerSrc = PDF_WORKER_SRC;
    const task = pdfjs.getDocument({data: new Uint8Array(await file.arrayBuffer())});
    const doc = await task.promise;
    const {info, metadata} = await doc.getMetadata();
    const fields = [
      ...Object.values((info ?? {}) as Record<string, unknown>).filter((v): v is string => typeof v === 'string'),
      ...['prism:doi', 'dc:identifier', 'prism:url'].map((key) => metadata?.get(key)).filter((v): v is string => typeof v === 'string'),
    ].join('\n');
    void task.destroy();
    const doi = DOI.exec(fields)?.[1]?.replace(/[.,;)\]]+$/, '');
    const pmid = PMID.exec(fields)?.[1];
    return {...(doi ? {doi} : {}), ...(pmid ? {pmid} : {})};
  } catch {
    return {};
  }
}
```

- [ ] **Step 4: Service, hook, `applyMatches`**

`services/articleFileMatchService.ts`:

```ts
import {apiClient} from '@/integrations/api';
import {toResult, type ErrorResult} from '@/lib/error-utils';
import type {components} from '@/types/api/schema';

export type MatchFilesRequest = components['schemas']['MatchFilesRequest'];
export type MatchFilesResult = components['schemas']['MatchFilesResult'];
export type FileMatchResult = components['schemas']['FileMatchResult'];

/** One proposal per file. 404 not a member, 403 viewer, 422 more than 200 files. Reads only. */
export function matchArticleFiles(projectId: string, request: MatchFilesRequest): Promise<ErrorResult<MatchFilesResult>> {
  return toResult(
    () => apiClient<MatchFilesResult>(`/api/v1/projects/${projectId}/articles/match-files`, {method: 'POST', body: request}),
    'articleFileMatchService.matchArticleFiles',
  );
}
```

`hooks/screening/useMatchArticleFiles.ts`: `useMutation<MatchFilesResult, Error, MatchFilesRequest>` whose `mutationFn` calls the service and rethrows `result.error` on `!ok`; no cache, no invalidation (a POST that reads).

`applyMatches(entries, results)` in `batchAttach.ts`: for each result by `index`, `matched` -> `assignTarget(...)` with the single candidate (`hasMain: has_main`) and `match: {kind: 'matched'}`; `ambiguous` -> `match: {kind: 'ambiguous', candidates}` and no target; `unmatched` -> `match: {kind: 'unmatched'}`. Entries are processed in order so `assignTarget`'s "target already taken" rule applies.

- [ ] **Step 5: Wire the dialog**

After files are accepted the dialog enters a `matching` phase: it reads identifiers for every file (`readPdfIdentifiers`, sequentially; show `Matching {{n}} files…` with a `Loader2`), builds `{files: [{filename, doi?, pmid?}]}` (omit empty keys) and calls the mutation. States:

- **Loading** (identifier read or request in flight): the table is not shown; the footer confirm is disabled.
- **Error**: `Alert` with the error message and two buttons, **Retry** (re-posts the same request; the identifiers are kept in state, not re-read) and **Pick by hand** (shows the table with every entry unmatched). Never an empty table.
- **Success**: `applyMatches`; the table shows each entry's hint: ambiguous -> `Pick one of {{n}} matching reports` (the entry's Select lists only its candidates), unmatched -> `No report matched`, matched -> nothing. The flags from Task 5 apply unchanged, so "two files proposing the same report" and "a proposal that already has a MAIN" are flagged before upload.
- The footer confirm is the one from Task 5.

Copy keys: `batchMatching: 'Matching {{n}} files…'`, `batchMatchError: 'Could not match the files'`, `batchRetryMatch: 'Retry'`, `batchPickByHand: 'Pick by hand'`, `batchAmbiguous: 'Pick one of {{n}} matching reports'`, `batchUnmatched: 'No report matched'`.

- [ ] **Step 6: Verify**

```bash
cd "$WT" && npx vitest run frontend/lib frontend/components/screening frontend/hooks
npm run typecheck && npm run lint
npx knip --no-tag-hints && npx knip --production --no-tag-hints
python3 scripts/fitness/check_copy_keys.py && python3 scripts/fitness/check_frontend_data_path.py && python3 scripts/fitness/check_react_query_keys.py
```
Expected: green; `schema.d.ts` already carries `MatchFilesRequest`/`MatchFilesResult` from Task 2 (typecheck proves it); knip zero in both modes.

- [ ] **Step 7: Commit**

```bash
git -C "$WT" add frontend/lib frontend/services/articleFileMatchService.ts frontend/hooks/screening/useMatchArticleFiles.ts frontend/components/screening frontend/lib/copy/screening.ts
git -C "$WT" commit -m "feat(screening): propose a report for each picked PDF from its DOI or PMID

Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>"
```

---

### Task 7: E2E flow and final gates

seat: frontend. Depends on: Tasks 1 to 6. Parallel with: none.

**Files:**
- Modify: `frontend/e2e/flows/screening.ui.e2e.ts` (extend step 6 with a "6b" block; update the file header comment)
- Check: docs that name the PDF flow (`grep -rn "Attach PDF\|Add file" docs --include=*.md`); update only a doc that describes the changed behaviour.

- [ ] **Step 1: Add the failing E2E expectations**

Read lines 185-255 of `screening.ui.e2e.ts` first. In step 6, after the `for (let report ...)` loop and before `await ftContext.close()`, add (selectors adjusted to the real page state; change nothing else in the file):

```ts
  // 6b. Missing PDFs: Gamma has no PDF and was ruled "not retrieved". The deep link filters to it;
  //     a PDF attached from the Abstract view leaves the outcome alone.
  await ftReviewer.goto(`${FULL_TEXT_URL}&pdf=missing`);
  await expect(ftReviewer.getByRole("button", { name: "Missing PDFs (1)" })).toHaveAttribute("aria-pressed", "true");
  await expect(ftReviewer.getByRole("button", { name: ALPHA.title, exact: true })).toHaveCount(0);
  await ftReviewer.getByRole("button", { name: GAMMA.title, exact: true }).click();
  await ftReviewer.getByRole("button", { name: "Attach PDF" }).click();
  await ftReviewer.getByLabel(/Select Files/).setInputFiles({
    name: "gamma.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(pdfBytes()),
  });
  await ftReviewer.getByRole("button", { name: /Upload 1 file/ }).click();
  await expect(ftReviewer.getByText(/Uploaded 1 file|1 file/).first()).toBeVisible();
  // The dialog hides the page from role queries: close it before asserting on the list.
  await ftReviewer.keyboard.press("Escape");
  await expect(ftReviewer.getByRole("button", { name: "Missing PDFs (0)" })).toBeVisible();
  await expect(ftReviewer.getByText("Not retrieved").first()).toBeVisible();
```
(import `pdfBytes` from `../_fixtures/article-pdf`.) The project is wiped by `resetScreeningProject` (articles delete cascades `article_files`), so the attached file does not leak into the next run; the storage object stays under its `project/article/` prefix like other fixtures. If the Celery worker is not part of the ephemeral stack, the file stays `pending` and the flow still holds: assert nothing about parsing.

- [ ] **Step 2: Run what the environment allows**

```bash
cd "$WT" && npx playwright test --list frontend/e2e/flows/screening.ui.e2e.ts
npm run typecheck && npm run lint
```
Expected: the file lists its tests; typecheck and lint exit 0. When the E2E env is available (`npm run test:e2e:local -- frontend/e2e/flows/screening.ui.e2e.ts`), run it and report; if it is not, say so in the commit body. Do not run `make db-fresh` or `reset-db`.

- [ ] **Step 3: Final gate sweep for the slice**

```bash
cd "$WT" && npm run test:run
npx knip --no-tag-hints && npx knip --production --no-tag-hints
python3 scripts/fitness/check_copy_keys.py && python3 scripts/fitness/check_frontend_data_path.py && python3 scripts/fitness/check_react_query_keys.py && python3 scripts/fitness/check_ui_primitives.py && python3 scripts/fitness/check_button_scale.py
PATH="$PWD/backend/.venv/bin:$PATH" bash scripts/fitness/run_all.sh
cd backend && uv run pytest tests/integration/test_article_file_match_service.py tests/integration/test_article_file_match_api.py tests/integration/test_article_files_endpoints.py tests/integration/test_article_scope_endpoint.py -q -p no:randomly
git -C "$WT" diff origin/dev --stat -- frontend/types/api
```
Expected: every command exits 0; the API-types diff against `origin/dev` contains only the match-files schemas and route.

- [ ] **Step 4: Commit**

```bash
git -C "$WT" add frontend/e2e
git -C "$WT" commit -m "test(e2e): cover the missing-PDF deep link and attaching after not retrieved

Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>"
```

---

## Acceptance map (spec §5.5 plus the inherited rules)

| Spec item | Test (file) |
|---|---|
| `?pdf=missing` deep link filters the full-text list | `filters to the reports without a PDF on a deep link and counts them` (`components/screening/__tests__/FullTextWorkspace.pdfFilter.test.tsx`), `pdf filter param` (`lib/screening/pdfFilter.test.ts`), E2E step 6b (`screening.ui.e2e.ts`) |
| The filter panel and the URL are one state; unknown value ignored | `the filter panel writes the same param`, `ignores an unknown value` (`FullTextWorkspace.pdfFilter.test.tsx`) |
| **Missing PDFs (n)** shortcut in the full-text toolbar | `the shortcut toggles the param and keeps the other params`, `title/abstract ignores ?pdf=missing and has no shortcut` (same file) |
| "Missing PDFs (0)" is an explanatory empty state | `Missing PDFs (0) explains itself and offers every report back` (same file) |
| Inline **Attach PDF** in the abstract view (same `canAttach` rule) | `offers Attach PDF in the Abstract view when no PDF is attached` (`FullTextRecordView.test.tsx`) |
| Read-only member sees no attach action | `shows no attach action to a read-only member`, `hides Retry parse from a read-only member...` (`FullTextRecordView.test.tsx`); existing `hides Attach for a viewer`; batch button hidden for `readOnly` (`FullTextWorkspace.pdfFilter.test.tsx` or `FullTextWorkspace.test.tsx`: add `shows no Attach PDFs to a viewer`) |
| Missing attachment, failed parse and Not retrieved are three distinct states | `offers Attach PDF...`, `a failed parse is its own state with Retry parse, not "no PDF"`, `attaching after Not retrieved leaves the outcome and says so` (`FullTextRecordView.test.tsx`) |
| **Retry parse** calls the existing reparse | `a failed parse is its own state with Retry parse, not "no PDF"` (asserts `POST /article-files/f1/reparse`); backend `test_reparse_resets_status_and_enqueues` (`test_article_files_endpoints.py`, existing) |
| A failed files read never reads as "no PDF" | `a failed files read renders neither "no PDF" nor Retry parse` (`FullTextRecordView.test.tsx`) |
| Attaching after Not retrieved never changes the outcome | frontend `attaching after Not retrieved leaves the outcome and says so` (no decision request); backend `test_attaching_a_pdf_after_not_retrieved_leaves_the_outcome` (`test_article_file_match_api.py`); E2E step 6b |
| Batch: ten files incl. two ambiguous names, two files proposing the same article, one existing MAIN, one failure | `proposes reports for ten files, flags the awkward ones and uploads only what the user confirms` (`BatchPdfAttachDialog.test.tsx`), `applyMatches` cases (`batchAttach.test.ts`) |
| Ties and misses are picked by hand | same test (ambiguous and unmatched entries picked by hand); `applyMatches proposes matched reports, leaves ties and misses...` |
| Upload through the existing per-article path, three at a time, per-file result, retry of failed files only | `pairs picked files by hand, uploads three at a time and retries only the failed one` (`BatchPdfAttachDialog.test.tsx`), `runPool never runs more than the limit...` (`batchAttach.test.ts`) |
| A file whose target already has a MAIN is flagged before upload | `flags a target that already has a MAIN, never offers it a second MAIN...` (`batchAttach.test.ts`) and the flag assertions in the two dialog tests |
| Match request loading / error states | `shows a loading state while matching and disables confirmation`, `a failed match request shows the error with Retry and Pick by hand` (`BatchPdfAttachDialog.test.tsx`) |
| Identifiers read client-side from PDF metadata when present | `readPdfIdentifiers` suite (`lib/pdfIdentifiers.test.ts`) |
| Match endpoint: never an article outside the project | `test_only_live_full_text_rows_match` (service), `test_another_projects_report_is_never_returned` (API) |
| Match endpoint: no row hidden by a conflict, no screening state in the response | `test_a_conflict_report_matches_and_leaks_no_screening_state` (service), `test_a_conflict_report_is_matched_without_its_state` (API) |
| Match endpoint: non-member 404, unknown project 404 (no oracle), viewer 403 | `test_gate_order` (`test_article_file_match_api.py`) |
| Match endpoint: manager and reviewer match; typed envelope | `test_manager_and_reviewer_match_with_a_typed_envelope` (API) |
| Match rule: exact DOI (case/prefix) or PMID, ties ambiguous | `test_doi_matches_case_and_prefix_insensitively`, `test_pmid_matches_and_blank_or_non_numeric_ids_do_not`, `test_a_tie_is_ambiguous_and_lists_both` (service) |
| Match endpoint caps and shape errors | `test_shape_errors_and_caps_are_422` (API); the dialog's 100-file cap: `refuses more than 100 files and non-PDF files with a message` |
| In-flight writes disable their trigger and show progress | `disables the trigger and the close button while uploading` (`BatchPdfAttachDialog.test.tsx`); Retry parse `disabled`/`aria-busy` while pending (`FullTextFileNotice`) |
| Query keys: the upload invalidates files, screening and article lists | `invalidates files, the screening family and the article lists after the run` (`BatchPdfAttachDialog.test.tsx`) |
| No Open Access retrieval (anti-goal) | No task adds a network fetch of a third-party URL or a DOI resolver; `check_frontend_data_path.py` baseline unchanged; code review of `readPdfIdentifiers` (reads a local `File` only) |
| API types regenerated | `git diff` of `frontend/types/api/{openapi.json,schema.d.ts}` in the Task 2 commit; `API Contract` CI job |
| Copy keys / knip / vulture | Verify step of Tasks 3 to 6 and the gate sweep in Task 7 |
| E2E updated | Task 7 (`screening.ui.e2e.ts` step 6b) |

## Assumptions about scope_ui

Symbols this plan relies on that exist only after slice `scope_ui` merges (read from `.claude/worktrees/roadmap-scope_ui/docs/superpowers/plans/archive/2027-01-01-shipped-sweep/2026-12-20-puraite-roadmap-scope_ui.md`, header, Task map and Panel amendments):

- `ScreeningWorkspace.tsx` carries scope_ui Task 11's `OpenIncludedReportsLink` in both `toolbarActions` fragments; Tasks 3 and 5 insert the Missing PDFs shortcut and the batch button next to `ExportExcludedReportsButton` and do not depend on the link's props or position.
- `screeningKeys.scope(projectId, scope)` is nested under `screeningKeys.project(projectId)`, so `invalidateScreening` (used by the batch upload and by the existing per-article upload) also refreshes the scope read; this plan never imports the scope key.
- `articleScopeService` (`fetchArticleScope`) and `frontend/test/helpers/scopeMocks.ts` (`scopeServiceMock([...ids])`) exist: new suites that mount `ScreeningWorkspace` (Task 3's `FullTextWorkspace.pdfFilter.test.tsx`) add the inline `vi.mock('@/services/articleScopeService', ...)` because `OpenIncludedReportsLink` reads the scope. If scope_ui's Task 11 changed the existing `ScreeningWorkspace` suites to mock it, the shared fixture (`screeningWorkspace.fixtures.tsx`) is unchanged by this plan.
- `?scope=` is an owner-less URL parameter that nothing in `ProjectView`/the routing resolver rewrites (scope_ui and `routing` assumptions); `?pdf=` is assumed to behave the same, and the workspace's `updateParams` copies the existing params so `scope`, `status`, `article` and `screeningTab` survive a `pdf` write (Task 3 asserts it for `screeningTab`; E2E step 6b exercises it through the full app).
- `useProjectArticlesQuery(projectId, scope)`, `ScopeSelector`, `ScopedView`, `useScopeSelection`, `frontend/lib/scope.ts` (`ListScope`, `scopeParam`) and `articleScopeService` are NOT used by this slice: the full-text list is the screening records read, which has its own phase scoping, and Extraction/Quality gain no hint (Ruling 12).
- `invalidateProjectArticles` (`@/lib/query-keys/articles`, from `entry`) still invalidates `articleKeys.byProject` and `articleKeys.library`; the batch upload relies on it to refresh the Articles PDF badge.
- No scope_ui backend symbol is used (`resolve_scope`, `BatchScopeError`, export preview): `match-files` reads `screening_repository` rows directly, because "full-text rows" is a phase fact, not a scope fact.

## Panel amendments (2026-12-20) — binding, they override the task text

1. **Task 3** — in `ScreeningWorkspace`, when `pdfFilter === 'missing'` and the
   URL carries no `?status=`, the effective status view is `all` (the "Missing
   PDFs (n)" count covers every row, so the list must too). Unit test: a
   `not_retrieved` row without a PDF is listed under `?pdf=missing` for a
   reviewer. **Task 7** — the E2E opens `...&pdf=missing&status=all`.
2. **Task 7** — every short Playwright role name uses `exact: true`
   (`{name: 'Attach PDF', exact: true}` — the toolbar also has "Attach PDFs").
   No assertion is made on the page behind an open Radix dialog or menu.
3. Every test in the plan is written with a full body. A comment-only test
   body is not a test: the Task 3 filter-panel test, the three Task 5 tests and
   the four Task 6 tests (including the ten-file acceptance scenario) are
   written out in full by the implementer before the implementation.
4. **Task 5** — an option's "has PDF" suffix sits in an `aria-hidden` span so
   the option's accessible name is the article title.
5. **Task 6** splits in two commits: 6a = identifiers, service, hook,
   `applyMatches`, loading and success states; 6b = error, Retry and
   Pick-by-hand states and the remaining tests. Task 6a also adds the
   `match-files` MSW handler and a `@/lib/pdfIdentifiers` mock to Task 5's
   tests (MSW runs with `onUnhandledRequest: 'error'`), which wait for the
   matching phase before picking.
6. **Task 4** — `ArticleFileUploadDialogNew` also calls
   `invalidateProjectArticles` after a successful upload (today it invalidates
   only screening and `articleKeys.files`), with a test. `FullTextFileNotice`
   never prints `extractionError` raw: generic copy only.
7. **Task 1** — `full_text_identity_rows` is built from
   `live_assignments(project_id, FULL_TEXT).with_only_columns(...)`, not a
   repeated join. The service strips whitespace and the `doi:`,
   `https://doi.org/`, `http://dx.doi.org/` prefixes before comparing DOIs.
8. **Task 2** — `test_gate_order` also covers the consensus role. The "attach
   after Not retrieved" test lives in `test_article_files_endpoints.py`. The
   request body is `{files: [...]}`: a deliberate deviation from the spec's
   bare array (a top-level object can grow), noted in the PR body.
9. Copy keys land in the task that first reads them; a component or hook is
   created in the task that first mounts it (production knip at zero after
   every commit).
10. After `scope_ui` merges, re-read `ScreeningToolbarActions.tsx` and
    `ScreeningWorkspace.tsx` before Task 3: `OpenIncludedReportsLink` will be
    there.
