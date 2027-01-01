---
status: shipped
last_reviewed: 2026-12-28
owner: '@raphaelfh'
shipped_on: 2026-12-24
---

# A file is imported whole (slice `ris`) Implementation Plan

> **Archived: historical record, not the current state.** Shipped in #1154.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An RIS file of up to 25,000 records goes in complete, or the user sees which records and lines did not, and a stopped import continues without a repeated article; a viewer cannot start an import; a Zotero collection is read past its first 100 items without false removals.

**Architecture:** The browser decodes and parses the file, then posts batches of at most 500 records, one after the other. The first batch opens one `article_sync_runs` row (`source = 'ris'`); every record writes one `article_sync_events` row that holds its position in the file, so a batch sent again skips what is already written; a key made at each press of *Import* finds the run again when the first answer is lost. Matching is one read per batch and writing is one bulk insert, with a row-by-row fallback. Zotero reads pages of 100 up to the limit and reconciles removals only after a complete, stable read.

**Tech Stack:** FastAPI, Pydantic 2, SQLAlchemy 2 async, Celery, Postgres; React 19, TanStack Query, Vitest, MSW.

**Spec:** `docs/superpowers/specs/2026-12-24-search-module-design.md`, §8.1 (R1 to R11), with §7 *Files*, §10 *Import from file*, §11 and §12. The state *Seen before* of §10 ("This file was imported on 12 Dec") ships with U4 in slice `runs`.

## Global Constraints

- `$WT` is the worktree root (branch `feat/search-ris`). Every command starts with `cd "$WT"` or `cd "$WT/backend"`. `backend/.env` must exist in the worktree (link the main checkout's); never print it. Never a bare `git stash`.
- **No migration** in this slice, no file under `backend/alembic/versions/`. The file's name and hash go in the run's JSONB `failure_summary` as `{"file": {"name", "sha256", "import_id"}}`, its size in `total_received`; slice `runs` gives them columns.
- **The local Supabase database is shared.** Run only the test files of the task. Never `make db-fresh`, `reset-db` or `alembic stamp`. Tests that really commit use the `session_factory` fixture with `throwaway_project`, which deletes what it made. A `db_session` cannot open a savepoint after a commit: one service call per `db_session` test.
- Limits, exact: 500 records per batch; 25,000 records and 150 MB per file; 100,000 characters for the abstract and for one raw value; 5,000 authors; 5,000 keywords; 200 tags; 120 s per batch; 60 calls a minute. Other field bounds stay.
- Endpoints hold auth, order of checks and envelope only; services commit; repositories flush, never commit. A client-sent id is bound to its scope in the WHERE clause, and `ArticleSyncRunRepository.run_in_project` is the one run-in-project guard. Lock order everywhere: the per-project advisory lock (`PUBMED_IMPORT_LOCK`), then the run row.
- Every request schema has `extra="forbid"`. Every `responses=` entry has a `description`.
- A task that edits a public schema, its docstring included, runs `npm run generate:api-types` from `$WT` and commits `frontend/types/api/openapi.json` and `schema.d.ts`.
- Frontend: IO lives in `frontend/services/` and returns `ErrorResult` through `toResult`. No `try/finally` and no `throw` inside `try` in a hook or component (React Compiler fails the build). User text is English, in `frontend/lib/copy/`, read with `t(ns, key)`.
- PRISMA figures do not change in this slice: `prisma_service` reads only `source == "pubmed"` runs and `articles.ingestion_source`. Do not edit `prisma_service.py`. Task 6 pins it.
- Test-first: red, implement, green, gates, commit. Replaced code goes in the same task. No dead code, no unused export, no baseline that grows.
- **Backend gates:** `cd "$WT" && make lint-backend`; `cd "$WT/backend" && uv run python ../scripts/vulture_baseline.py --baseline .vulture_baseline --exec`; `cd "$WT" && for c in scope_guards layered_arch api_response_envelope response_descriptions file_size; do backend/.venv/bin/python scripts/fitness/check_$c.py || echo "FAIL $c"; done`. Expected: exit 0 and no `FAIL`.
- **Frontend gates:** `cd "$WT" && npm run typecheck && npm run lint && npx knip --no-tag-hints && npx knip --production --no-tag-hints && for c in copy_keys react_query_keys frontend_data_path ui_primitives file_size; do python3 scripts/fitness/check_$c.py || echo "FAIL $c"; done`. Expected: exit 0 and no `FAIL`.
- Commits are conventional and end with `Co-Authored-By: Claude Code <noreply@anthropic.com>`; never name a model. The slice ships as one PR to `dev`.

## Review Focus

1. **The dialog is closed halfway and the same file is picked again:** the import goes on in the same run, with no second copy of a record that has no identifier (Task 6, `test_the_same_file_picked_again_goes_on_in_its_unfinished_run`).
2. **Continue is pressed while the server still works on the batch that timed out:** both requests end, each record is written once (Task 6, `test_the_same_batch_twice_at_once_writes_once`).
3. **A wrapped abstract line that looks like a tag** ("CT - scan of the chest"): it stays text of the abstract (Task 4, `a wrapped line that looks like a tag stays text`).
4. **Somebody edits the Zotero collection while it is read:** nothing is marked as removed (Task 2, `test_a_collection_edited_while_read_removes_nothing`).
5. **The file is changed after a failed batch:** *Continue* is offered only for the file it belongs to, never sends another file into that run (Task 7, `a progress of another file is ignored`; Task 8, `another file never continues the first one`).
6. **A NUL character in a title or a DOI:** that record is refused and listed; its batch does not fail for ever (Task 6, `test_a_nul_refuses_that_record_only`).

## Requirement map

| R1 | R2 | R3 | R4 | R5 | R6 | R7 | R8 | R9 | R10 | R11 |
|---|---|---|---|---|---|---|---|---|---|---|
| 4 | 4 | 4 | 4 | 4 (placeholder), 5 | 6, 7, 8 | 5 (one read), 6 (60/min) | 4 (lines), 7 (sums), 8 (shown) | 1 | 2, 3 | 5 |

Order: 1; 2 then 3; 4; 5 then 6 then 7 then 8 (7 also needs 4).

---

### Task 1: A viewer cannot start an import (R9, backend)

**Files:**
- Modify: `backend/app/api/v1/endpoints/pubmed_import.py` (POST only), `backend/app/api/v1/endpoints/zotero_import.py` (`SYNC_COLLECTION`, `SYNC_RETRY_FAILED`)
- Test: create `backend/tests/integration/test_import_role_gates.py`; modify `backend/tests/unit/test_pubmed_import_unit.py` (`_Harness` patches `pubmed_import.ensure_project_reviewer` with an `AsyncMock`)

**Interfaces:**
- Consumes: `ensure_project_reviewer(db, project_id, user_sub)` and `is_project_reviewer(db, project_id, user_sub) -> bool` in `app/api/deps/security.py`; test helpers `client_as` (`helpers/engine_setup.py`), `add_member` (`helpers/screening_fixtures.py`), `SEED`.
- Produces: `async def _assert_project_reviewer(db: AsyncSession, project_id: UUID, user_sub: str) -> None` in `zotero_import.py`.

- [ ] **Step 1: Write the failing tests.** Patch both Celery tasks' `.delay` with a `MagicMock`, set `settings.NCBI_EMAIL`, patch `queue_health.is_queue_available` to `True`. The four calls: PubMed check (`dry_run: true`), PubMed import, `sync-collection`, `sync-retry-failed` (on a Zotero run the caller requested, inserted with `failed = 1`).

```python
@pytest.mark.parametrize("call", ["pubmed_check", "pubmed_import", "zotero_sync", "zotero_retry"])
@pytest.mark.parametrize("role", ["manager", "reviewer"])
async def test_a_reviewer_capable_member_starts_it(...):  # 200 for the check, 202 for the others

@pytest.mark.parametrize("call", [...same four...])
async def test_a_viewer_is_refused_and_nothing_starts(...):
    assert response.status_code == 403
    assert response.json()["error"]["message"] == "Reviewer role required"
    assert runs_after == runs_before and delay.call_count == 0

@pytest.mark.parametrize("call", [...same four...])
async def test_a_non_member_keeps_todays_answer(...):
    # 403 with "Project access denied" (PubMed) or "User is not authorized for this project" (Zotero)

async def test_a_viewer_still_reads_the_status_of_their_run(...):
    # sync-status, sync-item-result and GET /projects/{id}/imports/{run}: 200
```

  Handler lines register no coverage through the ASGI test client, so add one direct unit test of the Zotero endpoint coroutine (its `__wrapped__`, as the other endpoint unit tests do) for the two actions: a viewer raises `AuthorizationError`, a reviewer reaches `.delay`. File: `backend/tests/unit/test_zotero_import_endpoint_unit.py`.

- [ ] **Step 2: Run red.** `cd "$WT/backend" && uv run pytest tests/integration/test_import_role_gates.py -q` → the four viewer cases FAIL (200 or 202 instead of 403).
- [ ] **Step 3: Implement.** PubMed POST: keep `Depends(require_project_scope)`, then `await ensure_project_reviewer(db, project_id, user_sub)` as the first line, before the `dry_run` branch. Zotero: `_assert_project_reviewer` calls `_assert_project_member` first, then raises `AuthorizationError("Reviewer role required")` when `is_project_reviewer` is false. Not an `HTTPException`: the route's catch-all turns that into a 500. Call it in the two actions in place of `_assert_project_member`, before `create_sync_run`. Reads keep `_assert_project_member`.
- [ ] **Step 4: Run green.** `uv run pytest tests/integration/test_import_role_gates.py tests/unit/test_pubmed_import_unit.py tests/integration/test_zotero_import_api.py tests/integration/test_pubmed_import.py -q` → all pass.
- [ ] **Step 5: Backend gates. Commit** `fix(imports): a viewer cannot start an import`.

### Task 2: A Zotero collection is read page by page (R10, backend)

**Files:**
- Modify: `backend/app/services/zotero_service.py` (`fetch_items`), `backend/app/services/zotero_import_service.py` (`import_collection`), `backend/app/worker/tasks/import_tasks.py` (`import_zotero_collection_task`), `backend/app/schemas/zotero.py` (`SyncStatusResponse`), `backend/app/api/v1/endpoints/zotero_import.py` (`SYNC_STATUS`), generated API types
- Test: `backend/tests/unit/test_zotero_import_service.py`, `test_zotero_service.py`, `test_celery_parse_task_limits.py`; `backend/tests/integration/test_zotero_import_api.py`, `test_worker_eager_mode.py`

**Interfaces:**
- Consumes: `ZoteroService.fetch_items(collection_key, limit, start) -> {"items", "total_results", "has_more"}` (Zotero gives at most 100 raw entries a page; notes are dropped here, so a page can hold fewer items than entries); `PubmedImportService.mark_failed(*, project_id, sync_run_id, error_code)`, which fails any live run of the project whatever its channel.
- Produces: `ZOTERO_PAGE_SIZE = 100` in `zotero_service.py`; `ZoteroSyncErrorCode = Literal["ZOTERO_PAGE_FAILED", "IMPORT_TIME_LIMIT"]` in `schemas/zotero.py`; two fields of `SyncStatusResponse`: `truncated_at: int | None` (alias `truncatedAt`) and `error_code: ZoteroSyncErrorCode | None` (alias `errorCode`), both default `None`. On the run: `failure_summary = {"truncated_at": n}` or `{"error_code": code}`.

```python
@dataclass(slots=True)
class CollectionFetch:
    items: list[dict[str, Any]]   # one per key, in page order, at most max_items
    truncated: bool               # the limit cut the collection
    failed: bool                  # a page could not be read; items holds the pages before it
    changed: bool                 # total_results differed between two pages

async def _fetch_collection(self, collection_key: str, max_items: int) -> CollectionFetch
```

- [ ] **Step 1: Write the failing tests** (unit, on `stubbed_service`; `pages(...)` is a local helper that builds the `fetch_items` side effect; `_mark_removed_items` is a fake that returns how many of the 250 stored keys are not in `seen_item_keys`; `last_update` is `service._sync_runs.update_counts.await_args`, whose third positional argument is the status). Delete `test_import_collection_skips_removal_on_truncated_fetch`, which the first four replace.

```python
async def test_three_pages_with_one_failing_item_remove_nothing(...):   # 250 items, "K120" raises
    assert [c.kwargs["start"] for c in fetch.await_args_list] == [0, 100, 200]
    assert (result.total_items, result.failed, result.removed_at_source) == (250, 1, 0)
async def test_a_failed_second_page_keeps_the_first_and_removes_nothing(...):
    assert result.imported == 100; service._mark_removed_items.assert_not_awaited()
    assert last_update.args[2] == "failed"
    assert last_update.kwargs["failure_summary"] == {"error_code": "ZOTERO_PAGE_FAILED"}
async def test_the_limit_cuts_is_stored_and_removes_nothing(...):        # max_items=250, 300 in Zotero
    assert result.total_items == 250; service._mark_removed_items.assert_not_awaited()
    assert last_update.args[2] == "completed"
    assert last_update.kwargs["failure_summary"] == {"truncated_at": 250}
async def test_a_collection_edited_while_read_removes_nothing(...):      # total_results 150, then 149
    service._mark_removed_items.assert_not_awaited()
async def test_a_page_of_notes_does_not_shift_the_next_page(...):        # page 1 returns 40 items
    assert [c.kwargs["start"] for c in fetch.await_args_list] == [0, 100]
async def test_a_key_seen_on_two_pages_is_processed_once(...):
async def test_the_time_budget_stops_between_items(...):                 # the clock passes 2,700 s after item 3 of 5
    assert result.imported == 3; service._mark_removed_items.assert_not_awaited()
    assert last_update.args[2] == "failed"
    assert last_update.kwargs["failure_summary"] == {"error_code": "IMPORT_TIME_LIMIT"}
async def test_a_pdf_the_article_already_has_is_not_downloaded_again(...):
    download.assert_not_awaited()
```

  `test_zotero_service.py::test_fetch_items_reads_in_a_stable_order`: `params["sort"] == "dateAdded"`, `params["direction"] == "asc"`. `test_zotero_import_api.py::test_sync_status_returns_the_cut_and_the_error`: a run with `failure_summary={"truncated_at": 1000}` answers `truncatedAt == 1000`, `errorCode is None`; one with `None` answers both `None`; the same through the direct endpoint unit test of Task 1. `test_celery_parse_task_limits.py::test_zotero_import_ends_before_redelivery`: `soft_time_limit < time_limit < visibility_timeout`. `test_worker_eager_mode.py::test_zotero_task_at_its_time_limit_fails_the_run`: `import_collection` raises `SoftTimeLimitExceeded`; it is awaited once (no retry), `mark_failed` is awaited with `error_code="IMPORT_TIME_LIMIT"`, the task returns `{"sync_run_id": ..., "status": "failed"}`.

- [ ] **Step 2: Run red.** `cd "$WT/backend" && uv run pytest tests/unit/test_zotero_import_service.py tests/unit/test_zotero_service.py tests/unit/test_celery_parse_task_limits.py tests/integration/test_zotero_import_api.py tests/integration/test_worker_eager_mode.py -q` → the new tests FAIL.
- [ ] **Step 3: Implement `_fetch_collection` and use it.** All pages are read before the first item is processed. `start` grows by `ZOTERO_PAGE_SIZE` (raw entries), not by the items returned; stop when `has_more` is false or `max_items` items are held; `truncated` is true when more remained. An exception on any page, the first included, is logged and sets `failed`. `seen_keys` is every fetched key, taken before the loop over items. Removals run only when the read is not truncated, not failed and not changed. Final status is `failed` when an item or a page failed. Replayed items (`predefined_items`) skip all of this, as today.
- [ ] **Step 4: Implement the time limit.** `soft_time_limit=3000, time_limit=3300` on `import_zotero_collection_task` (Redis redelivers after 3,600 s). Catch `SoftTimeLimitExceeded` before `except Exception` in the task and mark the run failed in a second `run_task`, as `import_pubmed_task` does. The signal is the last resort: a synchronous call (the storage upload) or a broad `except` can swallow it. So `import_collection` also keeps a time budget, `IMPORT_TIME_BUDGET_S = 2_700`: before each item it compares `time.monotonic()` with its start and, past the budget, stops, keeps the counts and ends the run `failed` with `IMPORT_TIME_LIMIT`, with no removals. In `_import_pdf`, compare the attachment's own `data.filename` with the article's files BEFORE the download (the check after it stays, for attachments with no name), so starting again reaches the rest of the collection.
- [ ] **Step 5: Return the two fields** from `SYNC_STATUS`, read with `(run.failure_summary or {}).get(...)`; an error code outside the `Literal` answers `None`. `cd "$WT" && npm run generate:api-types`.
- [ ] **Step 6: Run green** (command of Step 2), then **backend gates** and `npm run typecheck`. **Commit** `fix(zotero): read the whole collection and never remove after a partial read`.

### Task 3: The Zotero dialog says when the collection was cut (R10, frontend)

**Files:**
- Modify: `frontend/types/zotero.ts`, `frontend/services/zoteroImportService.ts` (`importFromCollection`; the result of a failed run keeps its counts), `frontend/hooks/useZoteroImport.ts` (toast), `frontend/components/articles/ZoteroImportDialog.tsx` (step 3), `frontend/lib/copy/extraction.ts`
- Test: `frontend/test/services/zoteroImportService.test.ts`; create `frontend/test/components/ZoteroImportDialog.notice.test.tsx` (mocks as in `ZoteroImportDialog.collectionRow.test.tsx`)

**Interfaces:**
- Consumes: `components['schemas']['SyncStatusResponse']` with `truncatedAt?: number | null` and `errorCode?: 'ZOTERO_PAGE_FAILED' | 'IMPORT_TIME_LIMIT' | null`.
- Produces: `ZoteroSyncStatus` gains those two fields, typed from the generated schema; `ImportProgress` and `ImportResult` gain `truncatedAt?: number`.

- [ ] **Step 1: Write the failing tests.**
  - Service, `passes the cut on with the result`: status `completed`, `truncatedAt: 1000` → last progress and result have `truncatedAt === 1000`, `success === true`.
  - Service, `names a page that could not be read`: status `failed`, `errorCode: 'ZOTERO_PAGE_FAILED'` → the last progress has `phase: 'error'` and `message` equal to `t('extraction', 'zoteroPageFailed')`; the same with `IMPORT_TIME_LIMIT` and `zoteroTimeLimit`.
  - Dialog, `shows the cut next to the success message`: `progress.phase = 'complete'`, `truncatedAt: 1000` → text "Only the first 1,000 items were read." is in the document; without `truncatedAt` it is not. `shows the cut of a run that also failed`: `phase: 'error'` with `truncatedAt: 1000` → the same text.
  - Dialog, `a partial import refreshes the lists`: a result with `success: false` and `stats.imported: 100` calls `onImportComplete` once; with all counts 0 it does not.
- [ ] **Step 2: Run red.** `cd "$WT" && npx vitest run frontend/test/services/zoteroImportService.test.ts frontend/test/components/ZoteroImportDialog.notice.test.tsx` → FAIL.
- [ ] **Step 3: Implement.** Copy keys in `extraction.ts`:
  - `zoteroTruncated: 'Only the first {{n}} items were read. The rest of the collection was not imported, and nothing was marked as removed.'`
  - `zoteroPageFailed: 'Zotero stopped answering before the end of the collection. What was read is imported. Start the import again to get the rest.'`
  - `zoteroTimeLimit: 'The import reached its time limit. What was read is imported. Start the import again to get the rest.'`

  In the dialog, an `Alert` shows `zoteroTruncated` with `n.toLocaleString('en-US')` whenever `truncatedAt` is set, whatever the phase. `onImportComplete` runs when `imported + updated + reactivated + removedAtSource > 0`, whatever `success` says: it is the only refresh of the article and screening lists. In the hook, a cut result calls `toast.warning` with the same text in place of `toast.success`, so a minimized import tells it too.
- [ ] **Step 4: Run green, frontend gates. Commit** `feat(zotero): tell the user when a collection was cut`.

### Task 4: The RIS parser reads every layout (R1, R2, R3, R4, placeholder of R5, lines of R8, frontend)

**Files:**
- Modify: `frontend/lib/risParser.ts` (rewrite of parsing and field mapping), `frontend/services/articleImportService.ts` (new `readRisFile`), `frontend/components/articles/RISImportDialog.tsx` (calls `readRisFile`; the `FileReader` block and the `ParsedRisRecord[]` state shape go; the preview takes its title from `mapRisRecordToArticle(record).title || t('articles', 'risNoTitle')` and its own title rule goes), `frontend/lib/copy/articles.ts` (of the two read-error keys, `readRisFile` uses one and the other is deleted)
- Test: `frontend/lib/risParser.test.ts`, `frontend/test/services/articleImportService.test.ts`, `frontend/test/components/RISImportDialog.test.tsx` (still green)

**Interfaces:**
- Produces:

```ts
export interface ParsedRisRecord {line: number /* of its TY, from 1 */; fields: Record<string, string[]>}
export interface UnreadRisLine {line: number; text: string /* cut to 200 characters */}
export interface ParsedRisFile {records: ParsedRisRecord[]; unreadLines: UnreadRisLine[]}
export type RisEncoding = 'utf-8' | 'utf-16' | 'windows-1252';
export function decodeRisFile(bytes: ArrayBuffer): {text: string; encoding: RisEncoding};
export function parseRisFile(text: string): ParsedRisFile;
export function mapRisRecordToArticle(record: ParsedRisRecord): RisArticleRecord;   // title '' when there is none
// articleImportService.ts
export interface RisFile extends ParsedRisFile {name: string; encoding: RisEncoding}
export function readRisFile(file: File): Promise<ErrorResult<RisFile>>;
```

- [ ] **Step 1: Write the failing tests** in `risParser.test.ts`. Fixtures are written by hand in the layouts of the spec's §12, with made-up content. One `it` per line:
  - Title: first `TI`, else `T1`, else `ST`; a record with only `T2` and `T3` maps to `title: ''`.
  - Abstract: two `AB` give `'One.\n\nTwo.'`; `N2` is used only when there is no `AB`.
  - Authors: `A1` and `AU` both count, the tag that comes first in the record goes first, `Doe, J` once when repeated.
  - Year: `PY  - 2021///` → 2021; without `PY`, `Y1  - 2019/05/01`; then `DA`. Journal: `T2`, else `JF`, `JO`, `JA`, `J2`.
  - DOI: `DO  - https://doi.org/10.1/x`, `http://dx.doi.org/10.1/x` and `doi:10.1/x` → `10.1/x`; without `DO`, the first doi.org link in `L2`, else in `UR`; a link that is not doi.org gives `null`.
  - PubMed id: Embase (`UR` host embase.com) from `C5`; Scopus (`UR` host scopus.com) from `C2`, digits only; BVS (`DP` with bvsalud.org and `DB  - MEDLINE`) from `ID`, `mdl-31234567` or `31234567`; `null` for BVS with `DB  - LILACS`, for ClinicalTrials.gov (`SF`) with `C2` and `C5`, and for an unknown site with `C2`. `PM` still counts.
  - `M1  - 4` in an Embase record: `issue: null`.
  - Wrapped `TI` and an indented wrapped `AB` (Web of Science) come out whole, joined with one space.
  - Untagged lines after `KW`, `AU`, `A1` and `UR` are new values: two keywords stay two.
  - One space before the dash, CR-only line ends, a leading byte-order mark: each parses to the same record as the plain file.
  - Ovid shape: `<1>` before `TY`, a journal line and a link line after `ER`: two records, no value holds those lines, `unreadLines` is empty.
  - A `TY` without an `ER` before it starts a new record; the last record needs no `ER`.
  - `Diabetes Mellitus, Type 2` is one keyword; `a; b` is two.
  - `a wrapped line that looks like a tag stays text` (Review Focus 3): `AB  - Patients had a` then `CT - scan of the chest` → the abstract is `Patients had a CT - scan of the chest`.
  - Unread lines: `TI- Broken`, `AB – Broken` (en dash), an untagged line right after `TY`, and a tag line outside any record are listed with their file line and joined to nothing.
  - `line` of the second record is the file line of its `TY`, also with CRLF.
  - `decodeRisFile`: UTF-8 with and without the mark; bytes `ff fe` → `utf-16`; byte `e9` alone → `é`, `windows-1252`; NUL characters are removed.

  In `articleImportService.test.ts`: `readRisFile returns the records, the unread lines and the encoding`.
- [ ] **Step 2: Run red.** `cd "$WT" && npx vitest run frontend/lib/risParser.test.ts frontend/test/services/articleImportService.test.ts` → FAIL.
- [ ] **Step 3: Implement.** One pass over `text.split(/\r\n|\n|\r/)` with a "current record" and a "current tag". The rules that the tests do not fix alone:
  - A tag line starts at column 1: two characters `[A-Z][A-Z0-9]`, spaces, `-`, then a space or the end. Two spaces: any tag. One space: only a tag of the RIS standard (a `RIS_TAGS` set written out in the file: `TY ER TI T1 T2 T3 ST AU A1 A2 A3 A4 AB N1 N2 KW PY Y1 Y2 DA JF JO JA J2 VL IS SP EP SN DO UR AN ID DB DP LA AD CY PB ET RN PM SF`, plus `C1` to `C8`, `M1` to `M3`, `L1` to `L4`, `U1` to `U5`). `CT` is left out on purpose: it is a word in medical abstracts.
  - A malformed tag line starts with a `RIS_TAGS` tag, then any number of spaces, then `-`, `–` or `—` and a space, and is not a tag line.
  - Lines outside a record are ignored, except tag lines, which are listed: they are what is left of a record that lost its `TY`.
  - Site rules compare the host of `UR` (`embase.com`, `scopus.com` or a subdomain), never a substring of the whole link. A PubMed id is 1 to 8 digits.
  - `decodeRisFile`: `TextDecoder('utf-8', {fatal: true})`; when it throws, UTF-16 by its mark, else `windows-1252`.
- [ ] **Step 4: Run green** (Step 2 plus `frontend/test/components/RISImportDialog.test.tsx`), **frontend gates. Commit** `feat(ris): read every line of an export`.

### Task 5: Bounds, links and one read per batch (R5, R7 matching, R11, backend)

**Files:**
- Modify: `backend/app/schemas/article_import.py` (bounds), `backend/app/services/article_source_normalization.py` (links), `backend/app/repositories/article_repository.py` (`identity_index`), `backend/app/services/article_ris_import_service.py`, `backend/app/api/v1/endpoints/article_ris_import.py` (422 text), generated API types
- Test: `backend/tests/integration/test_article_ris_import.py`, `test_article_ris_import_api.py`; `backend/tests/unit/test_article_source_normalization.py`

**Interfaces:**
- Produces:

```python
# article_source_normalization.py: the one rule for a stored link, RIS and Zotero
def http_url(value: str | None) -> str | None      # trimmed; None unless http or https with a host
def normalize_url(url: str | None) -> str | None   # http_url without the trailing "/"

# article_repository.py
@dataclass(slots=True)
class IdentityIndex:
    by_pmid: dict[str, UUID]; by_doi: dict[str, UUID]; by_url: dict[str, UUID]
    def find(self, *, pmid: str | None, doi: str | None, url_landing: str | None) -> UUID | None
    def add(self, article_id: UUID, *, pmid: str | None, doi: str | None, url_landing: str | None) -> None
async def identity_index(self, project_id: UUID, *, pmids: Collection[str], dois: Collection[str],
                         urls: Collection[str]) -> IdentityIndex        # method of ArticleRepository

# article_ris_import_service.py
@dataclass(slots=True)
class RowOutcome:
    status: Literal["inserted", "skipped", "failed"]
    article_id: UUID | None                 # the new or the matched article
    reason: RisImportFailureReason | None   # only when failed
async def _write(self, project_id: UUID, records: Sequence[RisArticleRecord]) -> list[RowOutcome]
```

- [ ] **Step 1: Write the failing tests.**
  - API, `test_a_large_record_is_stored_whole`: a 5,200-character abstract (also as a raw `AB` value), 3,000 authors, 1,000 keywords → `created == 1` and the stored columns are equal to what was sent.
  - API, `test_a_batch_with_every_record_refused_is_a_result` (replaces `test_a_file_with_no_importable_row_is_an_error_naming_the_rows`): 200, `created == 0`, the two rows with `FIELD_TOO_LONG` / `["abstract"]` and `MISSING_TITLE`.
  - Service, `test_free_field_caps_are_enforced` with the new edges: 5,001 authors, 5,001 keywords, 201 tags, a raw value of 100,001 characters; an author of 501 characters stays refused.
  - Service, `test_the_batch_match_agrees_with_the_canonical_lookup`: articles with a repeated PMID, a DOI stored as `HTTPS://doi.org/10.1/X`, a URL, and one key that points to different articles by PMID and by DOI; for each key `index.find(...)` equals `get_by_canonical_identity(...).id`.
  - Service, `test_statement_count_does_not_grow_with_the_batch`: count `before_cursor_execute` on the engine for 10 and for 500 new records, each with PMID, DOI and URL, each in its own session and throwaway project → equal counts.
  - Service, `test_a_database_error_on_one_row_is_isolated` stays; add `test_a_repeat_of_a_refused_row_is_not_already_there`: two records with one DOI, the first with `publication_year=2**40` → `created == 1`, `skipped == 0`, one `INSERT_FAILED`.
  - Unit, `test_only_http_links_are_kept`: `javascript:alert(1)`, `data:text/html,x`, `ftp://x.org/a`, `www.x.org`, `http://[` → `None`; `HTTPS://x.org/a/` is kept. API, `test_a_link_that_is_not_http_is_not_stored`: `url_landing` and `url_pdf` are `NULL`, `source_payload["ris_fields"]["UR"]` still has the value.
  - Delete `test_chunks_commit_independently`: a request is one transaction now.
- [ ] **Step 2: Run red.** `cd "$WT/backend" && uv run pytest tests/integration/test_article_ris_import.py tests/integration/test_article_ris_import_api.py tests/unit/test_article_source_normalization.py -q` → the new tests FAIL.
- [ ] **Step 3: Implement the schema bounds and links.** `MAX_LIST_ITEMS = 5_000`, `MAX_RIS_TAGS = 200`, `MAX_RIS_VALUE_LENGTH = 100_000`; `MAX_ITEM_LENGTH` stays 500. The service passes `url_pdf` through `http_url`.
- [ ] **Step 4: Implement `identity_index` and `_write`.** `identity_index` is one `SELECT` of id, PMID, `doi_match_key(doi)` and URL with the three `IN` lists joined by `OR`, ordered by `created_at, id`; `add` keeps the first article of a key; `find` tries PMID, then DOI, then URL. `_write` gives each new `Article` its `uuid4` in Python and adds it to the index, so a repeat inside the batch is `skipped`; then one savepoint with `add_all` and one `flush`. If the flush raises `SQLAlchemyError`, read the index again and decide and insert row by row, one savepoint each, so that a repeat of a refused row is not matched to an article that does not exist. `import_records` commits once; `CHUNK_SIZE`, `_write_one` and the 422 for an all-refused file go, with their docstrings and the sentence in the endpoint's 422 description.
- [ ] **Step 5: `npm run generate:api-types`; run green** (Step 2 plus `tests/unit/test_article_ris_import_endpoint_unit.py`), **backend gates**, `npm run typecheck`. **Commit** `feat(ris): higher bounds, http links only, one read per batch`.

### Task 6: A file goes in batches that are safe to send again (R6, R7 rate, backend)

**Files:**
- Create: `backend/app/utils/request_body.py`
- Modify: `backend/app/api/mcp/oauth/asgi.py` (imports `read_body` and `replay` from the new file; both move there unchanged), `backend/app/schemas/article_import.py`, `backend/app/schemas/common.py` (`ApiErrorCode.PAYLOAD_TOO_LARGE`), `backend/app/schemas/pubmed_import.py` (`ImportRunRead.source` gains `"ris"`: the poll route would answer 500 on such a run), `backend/app/repositories/article_repository.py`, `backend/app/services/article_ris_import_service.py`, `backend/app/api/v1/endpoints/article_ris_import.py`, generated API types
- Test: the two integration files and the endpoint unit file of Task 5; `backend/tests/integration/test_prisma_counts.py`; create `backend/tests/unit/test_request_body.py`

**Interfaces:**
- Consumes: `_write(project_id, records) -> list[RowOutcome]` with `RowOutcome(status: "inserted"|"skipped"|"failed", article_id, reason)`; `ArticleSyncRunRepository.create_run`, `run_in_project`, `update_counts(run, counts, status, failure_summary=)`; `ArticleSyncEventRepository.status_counts(run_id)`; `take_advisory_xact_lock(db, project_id, PUBMED_IMPORT_LOCK)`.
- Produces: `POST /api/v1/projects/{project_id}/articles/import/ris`, 60 calls a minute.

```python
MAX_RIS_RECORDS = 500            # per request
MAX_RIS_FILE_RECORDS = 25_000
MAX_RIS_BODY_BYTES = 16_000_000  # checked before the body is parsed

class RisImportFile(BaseModel):              # extra="forbid"
    name: str                                # 1 to 255 characters, no NUL
    sha256: str                              # ^[0-9a-f]{64}$, of the file's bytes
    total_records: int                       # 1 to 25_000: the records the client will send
    import_id: UUID                          # made by the browser at each press of Import; Continue sends the same one

class RisImportRequest(BaseModel):           # extra="forbid"
    records: list[RisArticleRecord]          # 1 to 500
    first_index: int                         # required, 0 to 24_999: position in the file of records[0]
    sync_run_id: UUID | None = None          # every batch after the first
    file: RisImportFile | None = None        # the first batch only

class RisImportFailure(BaseModel):
    index: int                               # position of the record in the FILE, from 0
    title: str                               # cut to 200 characters, "" when there is none
    reason: Literal["MISSING_TITLE", "FIELD_TOO_LONG", "INSERT_FAILED"]
    fields: list[str]                        # with FIELD_TOO_LONG, the fields over their bound

class RisImportResult(BaseModel):            # about the records of THIS request
    sync_run_id: UUID
    created: int
    skipped: int
    failed: list[RisImportFailure]
```

  Exactly one of `sync_run_id` and `file` is sent; with `file`, `first_index` is 0 and `len(records) <= total_records`; anything else is 422. Answers: 200; 403 viewer; 404 non-member, or a run that is not the caller's `ris` run in this project; 413 `PAYLOAD_TOO_LARGE`; 422; 429.

```python
async def import_batch(self, project_id: UUID, requester_id: UUID, body: RisImportRequest) -> RisImportResult  # replaces import_records
# ArticleSyncRunRepository
async def run_in_project(self, sync_run_id, *, project_id, requested_by=None, source: str | None = None, for_update=False)
async def resumable_file_run(self, *, project_id: UUID, requested_by: UUID, source: str, import_id: UUID,
                             sha256: str, total: int) -> UUID | None
# ArticleSyncEventRepository
async def events_by_position(self, sync_run_id: UUID, *, first: int, last: int) -> dict[int, ArticleSyncEvent]
async def add_events(self, events: Sequence[ArticleSyncEvent]) -> None   # add_all, one flush
# app/utils/request_body.py
def capped_route(max_bytes: int) -> type[APIRoute]
```

- [ ] **Step 1: Write the failing tests.** Service tests use `session_factory` and `throwaway_project`, a new session per call, and records with a title only (no PMID, DOI or URL) unless said; every `count(X)` counts the rows of the test's own project. The tests of Task 5 that call `import_records` now call `import_batch` with a `file`, and `test_statement_count_does_not_grow_with_the_batch` then covers the run and the events too.

```python
async def test_a_lost_answer_then_continue_writes_every_record_once(...):
    # 2,500 records. Batch 1 answered. Of batch 2 the server wrote 500..699 and the answer is lost
    # (send first_index=500 with 200 records, drop the result). Then 500..999 again, and the rest.
    assert await count(Article) == 2_500 and len(distinct_titles) == 2_500
    assert sorted(e.event_payload["position"] for e in events) == list(range(2_500))
    assert sum(r.created for r in kept_answers) == 2_500      # the resent batch reports all its 500
    assert (run.source, run.status, run.total_received, run.persisted) == ("ris", "completed", 2_500, 2_500)
async def test_a_one_batch_file_whose_answer_was_lost_is_not_imported_twice(...):
    # 300 of 300 records, so the run is already completed; the same body again, same import_id
    assert second == first and first.created == 300 and await count(Article) == 300
async def test_the_same_file_picked_again_goes_on_in_its_unfinished_run(...):   # 500 of 1,000, twice, new import_id
    assert second.sync_run_id == first.sync_run_id and await count(Article) == 500
async def test_a_finished_file_imported_again_opens_a_new_run(...):             # records with DOIs, new import_id
    assert second.sync_run_id != first.sync_run_id and second.skipped == n
async def test_the_same_batch_twice_at_once_writes_once(...):                   # asyncio.gather, one body, 500 of 500 records
    assert a == b and await count(Article) == 500 and await count(ArticleSyncRun) == 1
async def test_a_refusal_is_reported_again_after_a_resend(...):                 # same failed rows, file positions
@pytest.mark.parametrize("foreign", ["requester", "project", "pubmed_run", "missing"])
async def test_a_batch_joins_only_its_own_ris_run(...):                         # NotFoundError, nothing written
async def test_a_batch_past_the_end_of_the_file_is_refused(...):                # ValidationError, nothing written
@pytest.mark.parametrize("field", ["title", "doi", "pmid", "url_landing"])
async def test_a_nul_refuses_that_record_only(...):                              # created 1, one INSERT_FAILED
async def test_a_record_whose_article_was_deleted_comes_back(...):
    # 500 of 1,000 in; 2 of its articles deleted; the same file again, new import_id
    assert await count(Article) == 500 and len(events) == 500      # the two events now hold the new articles
```

  API: `test_the_first_batch_answers_its_run` (data has exactly the four keys), `test_shape_errors_are_422` (501 records, both or none of `sync_run_id` and `file`, `file` with `first_index` 1, an unknown field, a bad hash), `test_sixty_calls_a_minute` (as a non-member: 60 answers 404, then 429), `test_a_body_over_the_cap_is_413`, `test_the_poll_route_reads_a_ris_run` (200, `source == "ris"`). Unit, `test_request_body.py`, on a small app with `capped_route(30)`: a declared length over the cap, and a streamed body with no length, both answer 413 with code `PAYLOAD_TOO_LARGE`; a small body reaches the handler whole. Endpoint unit test: the handler passes `project_id`, `user_sub` and `body` on.

  PRISMA, in `test_prisma_counts.py`, one new test that pins this slice's statement; the existing ones stay untouched:

```python
async def test_ris_events_change_no_figure(session_factory):   # throwaway_project as pid, one session per import
    # _import(s, pid, ["42908551"]), then one RIS batch: a new record, one with pmid 42908551, one untitled
    async with session_factory() as s:
        counts = await prisma_counts(s, pid)
        assert _identified(counts) == [{"source": "pubmed", "count": 1}, {"source": "ris", "count": 1}]
        assert (counts.duplicates_removed, counts.records_not_found) == (0, 0)
        # the scope in this WHERE is not optional: the database is shared
        await s.execute(delete(ArticleSyncRun).where(ArticleSyncRun.project_id == pid, ArticleSyncRun.source == "ris"))
        assert await prisma_counts(s, pid) == counts    # its events went with it
```

- [ ] **Step 2: Run red.** `cd "$WT/backend" && uv run pytest tests/integration/test_article_ris_import.py tests/integration/test_article_ris_import_api.py tests/unit/test_article_ris_import_endpoint_unit.py tests/unit/test_request_body.py tests/integration/test_prisma_counts.py -q` → the new tests FAIL.
- [ ] **Step 3: Implement `capped_route`.** It overrides `get_route_handler`: refuse on `Content-Length`, then `read_body(request.receive, max_bytes)`, then call the original handler with `Request(request.scope, replay(body, request.receive))`. A dependency is too late (FastAPI reads the body first), and an error raised inside `receive` comes out as a 400. The router becomes `APIRouter(route_class=capped_route(MAX_RIS_BODY_BYTES))`.
- [ ] **Step 4: Implement `import_batch`** as one transaction, in this order: advisory lock; the run (`run_in_project(..., requested_by=requester_id, source="ris", for_update=True)`, or `resumable_file_run`, or a new `running` run with `total_received` and the file in `failure_summary`); `events_by_position` for the range; `_write` for the positions not yet written; one event per new record; a position whose event is `inserted` or `skipped` with `article_id` NULL (the article was deleted since) counts as not written, and its event is updated in place, so there is still one event per position; a record with a NUL in any text it matches by is refused with `INSERT_FAILED` before `identity_index`, whose SELECT would fail the whole batch; `update_counts` from `status_counts` (`inserted` → `persisted`, `skipped`, `failed`), `completed` when the events reach `total_received`; commit. The result is built from all events of the range, old and new. An event has `status`, `article_id`, `error_code` = the reason, and `event_payload` = `{"position": n}`, plus `title` (200 characters, NUL removed) and `fields` when failed. `resumable_file_run` only finds a candidate id (one `SELECT` on project, requester and source: the run with this `import_id` whatever its status, else the newest `pending` or `running` run with this hash and total); the run is then joined through `run_in_project(..., for_update=True)` like any other batch.
- [ ] **Step 5: `npm run generate:api-types`. Run green** (Step 2 plus `tests/unit/test_mcp_oauth_asgi.py`), **backend gates**. `npm run typecheck` gives one error, in `articleImportService.ts` (`first_index` is missing): the browser still sends the old body until Task 7, so this commit is not deployed alone.
- [ ] **Step 6: Commit** `feat(ris): import a file in batches that can be sent again`.

### Task 7: The browser sends batches and can go on (R6, sums of R8, frontend)

**Files:**
- Create: `frontend/lib/risBatches.ts`, `frontend/lib/risBatches.test.ts`
- Modify: `frontend/services/articleImportService.ts` (`importRisRecords` and `rejectedRows` go), `frontend/hooks/articles/useImportRis.ts`, `frontend/components/articles/RISImportDialog.tsx` (wiring only; the `rejected` state goes), `frontend/lib/copy/articles.ts`
- Test: `frontend/test/services/articleImportService.test.ts`, `frontend/test/components/RISImportDialog.test.tsx`

**Interfaces:**
- Consumes: from Task 4 `ParsedRisRecord {line, fields}`, `mapRisRecordToArticle`, `RisFile`, `readRisFile`; from Task 6 the generated `RisImportRequest {records, first_index, sync_run_id?, file?: {name, sha256, total_records, import_id}}` and `RisImportResult {sync_run_id, created, skipped, failed: {index, title, reason, fields}[]}`, where `index` is the position in the file. Exactly one of `sync_run_id` and `file` is sent; `file` goes with the first batch. `import_id` lets the server find the run again when the first answer is lost.
- Produces:

```ts
// risBatches.ts: at most 500 records and about 8,000,000 bytes of JSON a batch, at least one record
export interface RisBatch {firstIndex: number; records: RisArticleRecord[]}
export interface RisBatchPlan {batches: RisBatch[]; sent: ParsedRisRecord[] /* sent[i] has position i */; tooLarge: ParsedRisRecord[]}
export function planRisBatches(records: ParsedRisRecord[]): RisBatchPlan;
// articleImportService.ts; RisFile gains sha256: string (hex, crypto.subtle over the file's bytes)
export interface RisRefusedRow {line: number; title: string; reason: RisImportFailure['reason'] | 'RECORD_TOO_LARGE'; fields: string[]}
export interface RisImportProgress {
  sha256: string /* of the file it belongs to */;
  importId: string /* crypto.randomUUID(), one per press of Import */; syncRunId: string | null; batchesDone: number; batches: number;
  done: number; total: number; created: number; skipped: number; refused: RisRefusedRow[];
}
export interface RisImportOutcome {progress: RisImportProgress; error: Error | null}
export function importRisFile(projectId: string, file: RisFile, from: RisImportProgress | null,
  onProgress: (progress: RisImportProgress) => void): Promise<RisImportOutcome>;   // never rejects
// useImportRis.ts
export function useImportRis(projectId: string): {
  importFile: UseMutationResult<RisImportOutcome, Error, {file: RisFile; from: RisImportProgress | null}>;
  progress: RisImportProgress | null;
};
```

- [ ] **Step 1: Write the failing tests.**
  - `risBatches.test.ts`: 1,200 small records → `firstIndex` 0, 500, 1000 and sizes 500, 500, 200; records of 1 MB each → batches of at most 8,000,000 bytes, in order, none lost; one record of 9 MB goes alone; one above 15,000,000 bytes is in `tooLarge`, not in `sent`, and the next record takes its position.
  - Service, `sends the batches one after the other`: 1,200 records → three calls to `/api/v1/projects/p1/articles/import/ris` with `method: 'POST'` and `timeout: 120_000`; the first has `first_index: 0` and `file: {name, sha256, total_records: 1200, import_id}` and no run id; the others have `sync_run_id: 'r1'`, no `file`, and `first_index` 500 and 1000; the second call starts only after the first answered; `onProgress` saw `done` 500, 1000, 1200.
  - Service, `stops at a failed batch and goes on from it`: the second call rejects → `error` is that error, `batchesDone === 1`, `created === 500`; called again with that progress, the next call has `first_index: 500` and `sync_run_id: 'r1'`, and the final sums cover 1,200 records with nothing counted twice.
  - Service, `a failed first batch is sent again with the file and the same key`: `from` has `syncRunId: null` → the next call has the same `import_id`; a call with `from: null` has a new one.
  - Service, `a progress of another file is ignored`: `from.sha256` differs from `file.sha256` → the first call has `file`, `first_index: 0`, no run id and a new `import_id`.
  - Service, `a refused record carries its file line`: server `index: 501` → the `line` of `sent[501]`; a `tooLarge` record is in `refused` with `RECORD_TOO_LARGE` and is not in `total`.
  - Dialog: the seven existing tests answer with `sync_run_id`; `a file with nothing importable…` becomes `shows every row when nothing could be imported` with a 200 answer. Hook, seen in the dialog test: a run that created an article invalidates `articleKeys.byProject` and `screeningKeys.project` also when a later batch failed, and when the FIRST batch failed with nothing reported: its answer may be lost after the server wrote it.
- [ ] **Step 2: Run red.** `cd "$WT" && npx vitest run frontend/lib/risBatches.test.ts frontend/test/services/articleImportService.test.ts frontend/test/components/RISImportDialog.test.tsx` → FAIL.
- [ ] **Step 3: Implement.** Size is `new TextEncoder().encode(JSON.stringify(record)).length`. The plan depends only on the file, so *Continue* cuts it at the same places. `file.name` is cut to 255 code points. Each post is one `toResult(() => apiClient<RisImportResult>(...))`; the loop stops at the first `ok: false`. The hook keeps `progress` in state, clears it when `from` is null, and invalidates in `onSuccess` when `progress.created > 0` or `outcome.error` is set. A failed progress stays in the hook until a new import starts, so the same file picked again in this page can still continue; the hash decides whose it is. Copy: `risFailedRow` becomes `'Line {{line}}: {{title}} ({{reason}})'`, and `risReasonRecordTooLarge: 'too large to send'` joins `FAILURE_REASON_KEY`.
- [ ] **Step 4: Run green, frontend gates** (the error left by Task 6 is gone). **Commit** `feat(ris): send a file in batches and go on after a failure`.

### Task 8: The dialog tells what went in and what did not (R6, R8, §10, frontend)

**Files:**
- Modify: `frontend/components/articles/RISImportDialog.tsx`, `frontend/services/articleImportService.ts` (`readRisFile` limits), `frontend/lib/copy/articles.ts`
- Test: `frontend/test/components/RISImportDialog.test.tsx`, `frontend/test/services/articleImportService.test.ts`

**Interfaces:**
- Consumes: `useImportRis(projectId): {importFile, progress}` with `importFile.mutate({file, from})` and `importFile.data: {progress, error} | undefined`; `RisImportProgress {syncRunId, batchesDone, batches, done, total, created, skipped, refused: {line, title, reason, fields}[]}`; `RisFile {name, sha256, records, unreadLines: {line, text}[], encoding: 'utf-8' | 'utf-16' | 'windows-1252'}`; `Progress` from `@/components/ui/progress`.
- Produces: nothing for a later task.

- [ ] **Step 1: Write the failing tests** (dialog, `userEvent` and MSW; numbers with `toLocaleString('en-US')`):
  - `shows the progress`: 1,200 records, the second answer held → "500 of 1,200 records" and a `progressbar`; *Cancel* is disabled.
  - `a failed batch says which one and how many are in, and Continue goes on`: 1,200 records, the second call answers 500, then 200 → the alert has "Stopped at batch 2 of 3" and "At least 500 are in"; after *Continue* the text is "1,200 imported" and the server saw `first_index` 0, 500, 500, 1000.
  - `another file never continues the first one`: after the failure, a second file is picked → no *Continue* and no result of the first file on screen; *Import* sends `file` with `first_index: 0` and a new `import_id`. Picking the first file again shows its result and *Continue*, also after closing and opening the dialog.
  - `takes a dropped file`: with no file chosen, the drop area shows "Drop a .ris file here, or select one"; dropping a file goes through the same reading as the button.
  - `adds the results of all batches`: created 400 + 300, already there 90 + 100, refused 10 + 0 → "700 imported", "190 already in the project", "10 could not be imported".
  - `lists a refused record with its file line and reason`: "Line 7: Study 2 (too long, not imported: abstract)" and "Line 12: No title (no title)".
  - `lists the lines it could not read`, before the import and after it: "1 line(s) could not be read", "Line 3: TI- Broken".
  - `says when a file is not UTF-8`: a `windows-1252` file → "This file is not UTF-8. It was read as windows-1252."; a UTF-8 file shows nothing.
  - `a long list is cut`: 300 unread lines → 200 rows and "and 100 more".
  - Service, `refuses a file above 150 MB without reading it`: a `File` whose `size` is 150,000,001 → `ok: false`, `arrayBuffer` not called. `refuses more than 25,000 records`: 25,001 → `ok: false`; 25,000 → `ok: true`.
  - The permission state needs no new code: `ImportMenu.test.tsx` already pins the disabled entry with its reason.
- [ ] **Step 2: Run red.** `cd "$WT" && npx vitest run frontend/test/components/RISImportDialog.test.tsx frontend/test/services/articleImportService.test.ts` → FAIL.
- [ ] **Step 3: Implement.** `MAX_RIS_FILE_BYTES = 150_000_000` and `MAX_RIS_FILE_RECORDS = 25_000` live in the service, whose error message is the copy below; the dialog's `MAX_RIS_RECORDS` goes. "At least N are in" is `created + skipped`. The result, both lists and *Continue* are shown only when `data.progress.sha256 === file.sha256`; *Continue* calls `mutate({file, from: data.progress})`. The drop area is the empty state: one bordered region with `onDragOver` and `onDrop`, holding the existing *Select file* button, so the keyboard path stays. After a failed batch the partial result and both lists stay visible. The dialog cannot be closed while a batch is in flight, as today. Copy keys in `articles.ts` (`risTooMany` changes, the others are new):

```ts
risReading: 'Reading the file…',
risDropHere: 'Drop a .ris file here, or select one',
risProgress: '{{done}} of {{total}} records',
risStopped: 'Stopped at batch {{batch}} of {{batches}}: {{message}} At least {{n}} are in.',
risContinue: 'Continue',
risUnreadLines: '{{n}} line(s) could not be read',
risUnreadLine: 'Line {{line}}: {{text}}',
risMoreRows: 'and {{n}} more',
risNotUtf8: 'This file is not UTF-8. It was read as {{encoding}}. Check the accents before you import.',
risTooMany: 'This file has {{n}} records and the limit is {{max}}. Split the export and import the parts.',
risTooLarge: 'This file is larger than 150 MB. Split the export and import the parts.',
```

- [ ] **Step 4: Run green, frontend gates, then the slice once:** `cd "$WT" && npx vitest run frontend/lib/risParser.test.ts frontend/lib/risBatches.test.ts frontend/test/services frontend/test/components` and `cd "$WT/backend" && uv run pytest tests/integration/test_article_ris_import.py tests/integration/test_article_ris_import_api.py tests/integration/test_import_role_gates.py tests/integration/test_prisma_counts.py -q` → all pass. `npm run generate:api-types` leaves no diff.
- [ ] **Step 5: Commit** `feat(ris): show progress, refusals and unread lines`.

---

*Tasks 9 and 10 were added after the check in a real browser (2026-12-24): R6 raises a file from 5,000 to 25,000 records, and the Articles list could not open such a project.*

### Task 9: The Articles list opens with 25,000 articles (frontend)

**Files:**
- Modify: `frontend/services/articlesService.ts` (`fetchArticleIdsWithMainFile`), `frontend/components/articles/ArticlesList.tsx` (it is at its size ceiling: move the table rows and the card list to `frontend/components/articles/ArticlesTableRow.tsx` and `ArticlesCardList.tsx`, and tighten the baseline with `--update-baseline`)
- Reuse: `frontend/hooks/screening/useRecordWindow.ts`. When it moves, move it to `frontend/hooks/` and update its importers; never copy it. Its cursor options become optional if the Articles list has no cursor
- Test: `frontend/test/services/articlesService.test.ts` (or the file that covers it today), the ArticlesList tests

**Interfaces:**
- Produces: `fetchArticleIdsWithMainFile(projectId: string): Promise<ErrorResult<string[]>>`: reads `article_files` by `project_id` and `file_role = 'MAIN'`, in pages of 1,000 ordered by a unique key, until a short page. No list of ids goes in a URL.

- [ ] **Step 1: Write the failing tests.** Service: 2,300 files give three requests, none with an `in.(` filter, and all ids. List: with 5,000 articles fewer than 200 rows are in the DOM, in the table and in the cards; scrolling mounts later rows; "select all" selects all 5,000 and the bulk delete gets them; search and sort act on all articles; with 50 articles every row mounts, as today; a failed PDF read shows "PDF status could not be loaded" and the has-PDF filter is disabled, in place of a wrong answer.
- [ ] **Step 2: Run red. Step 3: Implement.** Row heights may vary: use `measureElement`. The sticky header, column widths, column visibility, row menu, keyboard focus and the selection stay as they are. Typing in the search stays responsive: derive the lower-case search text of an article once per list, not once per key press.
- [ ] **Step 4: Run green, frontend gates. Commit** `perf(articles): mount only the visible rows and read PDF status by project`.

### Task 10: What the browser check found in the dialogs (frontend, one backend text)

**Files:** `frontend/components/articles/RISImportDialog.tsx`, `frontend/components/articles/ZoteroImportDialog.tsx`, `frontend/lib/copy/articles.ts`, `frontend/lib/copy/extraction.ts`, and their tests. Screenshots: `/private/tmp/claude-502/s/569501343239/scratchpad/ris-visual/shots/`, report `report.md` beside it.

- [ ] **Step 1: Failing tests, then fixes, one by one:**
  - A refusal names the field for a person: a copy map from the server's field names (`abstract` → "abstract", `ris_fields` → "raw RIS fields", `url_landing` → "link", ... every bounded field of `RisArticleRecord`), each once; `ris_fields` is left out when another field of the same record is named.
  - The Zotero failure text shows once, in the alert, not also in the progress line. The dialog's subtitle no longer says "Importing articles…" after the end.
  - A long unread line without spaces wraps (`break-words` with `min-w-0`).
  - The two lists show that they scroll: a taller cap (`max-h-60`) and the count in the heading, "5 could not be imported".
  - The whole dialog takes a dropped file, and the zone is highlighted while a file is over it. A file dropped beside the zone never makes the browser leave the page.
  - After a failed batch whose answer is unknown the text is "{{n}} confirmed so far. The last batch may be in too; Continue checks it." in place of "At least N are in".
  - "Go to Screening" uses the outline button style.
  - The reason a viewer sees on the disabled import entry has the contrast of normal secondary text.
- [ ] **Step 2: Green, frontend gates. Commit** `fix(imports): clearer refusals and states in the import dialogs`.
