---
status: shipped
last_reviewed: 2026-12-28
owner: '@raphaelfh'
shipped_on: 2026-12-26
---

# The ClinicalTrials.gov search (slice `registers`) Implementation Plan

> **Archived: historical record, not the current state.** Shipped in #1168.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A reviewer picks concepts of the saved strategy, checks their words on ClinicalTrials.gov, runs one search there, and gets the studies as articles of the project, counted under registers.

**Architecture:** One pure renderer turns the picked concepts into one expression; the browser never makes one. A small client reads one fixed host behind a gate of its own. A run stores the expression, the found ids and the data version, then queues a job on a new import channel, `clinicaltrials`. That job is the PubMed import loop: the loop moves to a base class, and each channel supplies only how it fetches and writes one record. The register sits in the Sources view, in the group Registers.

**Tech Stack:** FastAPI, Pydantic 2, SQLAlchemy 2 async, Celery, Redis, httpx; React 19 (React Compiler), TanStack Query, Vitest, MSW.

**Spec:** `docs/superpowers/specs/2026-12-24-search-module-design.md`, §8.5 (G1 to G4), with §4.2, §5, §7, §10, §11.

## Global Constraints

- `$WT` is the worktree root (branch `feat/search-registers`). Every command starts with `cd "$WT"` or `cd "$WT/backend"`. Never print `backend/.env`. If `node_modules` is empty, `npm ci --prefer-offline` once. Never a bare `git stash`.
- **No migration.** `search_runs` accepts `clinicaltrials` with `register` (`backend/app/models/search_run.py:67-73`); `article_sync_runs.source` is plain text with no CHECK (`baseline_v1.sql:638`). A task that finds it needs one stops and asks.
- **The local Supabase database is shared.** Backend tests run only on `prumo_registers_private` (recipe below). Never `make db-fresh`, `make reset-db`, `alembic stamp`, nor a migration on the shared one.
- **No test calls ClinicalTrials.gov or NCBI.** Use `httpx.MockTransport` or a stub client, with the answers under "Recorded answers".
- **No network call under a lock or in an open transaction.** Role first, then the strategy, in one short session closed before the quota and the call.
- **No text of a query, term, concept or known article in a log, span, trace, exception, URL of ours, `localStorage`, `sessionStorage` or `history.state`.** Our routes take it by POST body. A 400 of the service repeats the query: read its status only. Errors point to a term by `concept_id` and `term_index`, never by its text. Import logs of the register hold counts and the exception type only.
- Order of answers: not a member 404, no reviewer role 403, then the rest (`ensure_can_search`). Members read; reviewers and managers write.
- **The counting rule of the old channels does not move.** Every existing test of `test_identified_by_source.py`, `test_prisma_counts.py` and `test_reporting_methods.py` passes unedited.
- Every route has `@limiter.limit`, a typed `ApiResponse` and `responses=` descriptions; request bodies extend `KnownKeysOnly`. Each new handler also gets a direct coroutine unit test through `__wrapped__`: lines driven through ASGITransport register no coverage.
- A schema change runs `npm run generate:api-types` and commits `frontend/types/api/openapi.json` and `schema.d.ts`.
- Replaced code is deleted in the same task. No file above 800 lines; no baseline grows.
- Frontend: copy by `t(ns, key)`; writes by `useSingleFlightMutation`; no `try/finally` nor `throw` inside `try` in a hook or component; after a write invalidate `screeningKeys.searches`; a dialog returns the focus through `lib/dialogOpener.ts`. A test that reads a text of a view that is still hidden waits for the switch first.
- **Named nowhere in the UI:** AI, translation to other databases, a report view. Never "optimised", "validated" or "Cochrane compliant".
- **Shared shell files: none changes** (`AppShell.tsx`, `Topbar.tsx`, sidebar, `sectionViews.ts`). Tell the two other sessions only that `frontend/lib/copy/index.ts` gains one line.
- `grep -rn` in `frontend/e2e` finds no label of the Search section; the import menu ("PubMed IDs", "RIS file", "Zotero") does not change. Repeat the grep in Task 8.
- Commits end with `Co-Authored-By: Claude Code <noreply@anthropic.com>` and never name a model. One PR to `dev`. Never run `scripts/fitness/run_all.sh` by hand.

**Backend gates** (expected: exit 0, no `FAIL`):

```bash
cd "$WT" && make lint-backend
cd "$WT/backend" && uv run python ../scripts/vulture_baseline.py --baseline .vulture_baseline --exec
cd "$WT" && for c in scope_guards layered_arch api_response_envelope response_descriptions file_size protocol_boundary rls_coverage; do backend/.venv/bin/python scripts/fitness/check_$c.py || echo "FAIL $c"; done
```

**Frontend gates** (expected: exit 0, no `FAIL`):

```bash
cd "$WT" && npm run typecheck && npm run lint && npx knip --no-tag-hints && npx knip --production --no-tag-hints
cd "$WT" && for c in copy_keys react_query_keys frontend_data_path ui_primitives button_scale file_size; do python3 scripts/fitness/check_$c.py || echo "FAIL $c"; done
```

**Private database** (once; dropped in Task 8). `pg` goes before every `pytest` below:

```bash
export REGISTERS_DB=postgresql://postgres:postgres@127.0.0.1:54322/prumo_registers_private
pg() { DATABASE_URL="$REGISTERS_DB" DIRECT_DATABASE_URL="$REGISTERS_DB" "$@"; }   # both, or alembic writes to the shared one
cd "$WT/backend" && uv run python - <<'PY'
import asyncio, asyncpg, os, pathlib
async def main():
    admin = await asyncpg.connect(os.environ["REGISTERS_DB"].rsplit("/", 1)[0] + "/postgres")
    for sql in ("DROP DATABASE IF EXISTS prumo_registers_private WITH (FORCE)", "CREATE DATABASE prumo_registers_private"):
        await admin.execute(sql)
    own = await asyncpg.connect(os.environ["REGISTERS_DB"])
    await own.execute(pathlib.Path("tests/integration/supabase_stub.sql").read_text())
asyncio.run(main())
PY
pg uv run alembic upgrade head && pg uv run alembic check   # Expected: "No new upgrade operations detected."
pg uv run python -m app.seed
```

Tests that commit use `session_factory` with `throwaway_project`.

## Review Focus

1. **An expression that is empty or executes text** returns every study or a wrong set, with status 200. Pinned by `test_golden_expressions` and `test_a_picked_concept_with_nothing_to_send_is_refused` (Task 1).
2. **A search saved with only part of its ids**, because paging trusted a missing token or the data changed midway. Pinned by `test_paging_stops_at_the_total` (Task 1) and `test_data_that_changed_twice_saves_nothing` (Task 4).
3. **The default page of 10 studies** makes 90 of each 100 look "not returned". Pinned by `test_a_batch_asks_for_as_many_studies_as_ids` (Task 1).
4. **The new channel moves an old figure, or counts a study twice.** Pinned by the unedited counting tests, by `test_register_withdrawn_run_then_another_source_then_register` (it alone fails without the new channel) and by the other cases of Task 3.
5. **Query text escapes** through a 400 body, an httpx error or an import log. Pinned by `test_no_error_carries_the_query` (Task 1) and `test_the_expression_is_in_no_log` (Task 4).
6. **A retry asks again for what was answered**, and brings back articles that people deleted, because one reader still looks for a `pmid`. Pinned by `test_a_retry_asks_only_for_the_unanswered_ids` (Task 4). `asked_id()` is the one definition.
7. **A gate that is not the register's**, since `RedisIntervalGate` keeps PubMed's defaults. Pinned by `test_the_register_task_uses_the_register_gate` (Task 2) and `test_the_web_client_of_the_register_uses_its_gate` (Task 4).

## How the service behaves, and what we decide

Measured 2026-12-26; raw answers in the facts folder `ctgov-live/`.

- **Request:** `GET https://clinicaltrials.gov/api/v2/studies`, parameters `query.term`, `countTotal`, `pageSize`, `pageToken`, `fields`, `filter.ids`; and `/api/v2/version`. No key.
- **Address:** accepted at 7,993 characters, refused at 8,213. We refuse an expression whose percent-encoded form is above **6,500**, and the client refuses any encoded query string above **7,000**.
- **Gate:** Redis key `clinicaltrials:request`, one request start per **1.5 s** for the deployment (40 a minute). The official rate is unknown; third parties say about 50.
- **Terms:** a word, a nearby-words term and a MeSH heading's name each become one quoted phrase. The service adds synonyms itself, also to inverted headings ("diabetes mellitus, type 2" equals "type 2 diabetes"). No field tag, descriptor or `narrower` flag is sent. Nearby words are searched as a phrase, and the user is told. A word with `*` is not sent, and the user is told.
- **Limits** of the strategy (dates, language, publication type, humans) are not sent; the panel says so.
- **Version:** read just before the first page and again after the last. If they differ, the whole search is done once more; if they differ again, 502 and nothing is saved.
- **Paging:** 1,000 ids a page, at most 10 pages. It stops when `totalCount` ids are held, since a full last page still has a token. Distinct ids must equal `totalCount`, else the search failed.
- **Import:** `filter.ids` with 100 ids, `pageSize=100`, fields `NCTId,BriefTitle,OfficialTitle,BriefSummary,StudyFirstPostDate`.
- **Bounds of one call:** redirects off, 5 MB read at most, 10 s per attempt. Total deadline: check 20 s, words 25 s, run 45 s (the browser waits 60 s). The longest run has 12 requests, so 18 s of gate.

**Recorded answers.** Task 1 copies into `backend/tests/fixtures/ctgov/`, trimmed to the fields used: `version`, `page1` (221 studies, 5 ids, token), `record` (total 1 with a token), `empty`-like zero from `unknown`, `or_unknown`, `phrase_heart`, `ids` (3 asked, 2 returned; one without an official title), `unbalanced` and `badtoken` (400 bodies). A `README.md` there gives date and request of each.
**With no recording, built by hand and marked so in the README:** 429, 5xx, a redirect, a body above the cap, a last page after several full ones, a changed `/version`, a study with no title at all, a first-posted date with only month and year, an old number answered under a new one, curly double quotes.

## Requests, answers, codes

All under `/api/v1/projects/{project_id}/searches/clinicaltrials`; schemas in `backend/app/schemas/register_search.py`.

```python
ConceptId = Annotated[str, Field(pattern=r"^[a-z0-9-]{1,36}$")]   # new alias in search_strategy.py, used by Concept.id too
class RegisterPick(KnownKeysOnly):
    strategy_version: int          # ge 1: the saved strategy the concepts are of
    concept_ids: list[ConceptId]   # 1 to 10, no repeats; order does not matter
class RegisterRunQuery(RegisterPick):
    searched_on: SearchedOn | None = None        # as PubmedRunQuery: the person's day
class RegisterWord(BaseModel):     concept_id: str; text: str
class RegisterCheck(BaseModel):                  # POST /check -> 200
    expression: str; count: int
    words: list[RegisterWord]      # sent, in the order of the expression, without repeats
    left_out: list[RegisterWord]   # terms with *
    as_phrase: list[RegisterWord]  # nearby-words terms
class RegisterWordsRequest(KnownKeysOnly):  words: list[TermText]   # 1 to 5
class RegisterWordCount(BaseModel): status: Literal["counted","failed","not_counted"]; count: int | None
class RegisterWordsRead(BaseModel): counts: list[RegisterWordCount]  # POST /words -> 200, order asked
# POST "" -> 202, SearchStarted: PubmedSearchStarted renamed, same fields and JSON
```

`SearchRow` gains `register_run: RegisterRunRead | None` with `concepts: list[str]`, `left_out: list[str]`, `api_version: str`, `data_timestamp: str`. `ImportRunRead.source` gains `"clinicaltrials"`. `ImportRunErrorCode` gains `"REGISTER_UNAVAILABLE"`. The bodies of the old routes do not change.

`search_runs.source_detail` of a run:

```json
{"api_version": "2.0.5", "data_timestamp": "2026-12-22T10:00:05", "synonyms_added": true,
 "concepts": [{"id": "c1", "name": "Heart failure"}], "left_out": ["readmi*"], "as_phrase": []}
```

`query_text` is the expression, `query_origin` `run_here`, `strategy_snapshot` as a PubMed run, `found_ids` the NCT numbers.

**An event of a register import** (spec §5):

| Column | Value |
|---|---|
| `event_payload` | `{"nct": <the number asked for>, "title_key": title_key(<the title the register gave>)}` in every event that has an article; `{"nct": ...}` in `not_found` and `failed` |
| `source_record_id` | the id the matched article already holds in the source (`NCT...#2` stays so); else the number asked for |

`asked_id()` reads `nct`, never `source_record_id`.

| Case | Status, code | Details |
|---|---|---|
| Text strategy; concept missing; nothing left in a concept; `"` or `\` in a term; too long; a character that cannot be sent | 422 `REGISTER_EXPRESSION_REFUSED` (new in `ApiErrorCode`) | `{reason, concept_id, term_index}`; `reason` is `text_strategy`, `unknown_concept`, `empty_concept`, `double_quote`, `backslash`, `too_long`, `unsendable` |
| No saved strategy, or another version | 409 `STRATEGY_CHANGED` | as PubMed |
| Above 9,999 | 422 `SEARCH_TOO_LARGE` | `{count, limit}` |
| Service down, slow or malformed | 502 `EXTERNAL_SERVICE_ERROR` | none of its own (`{service}`) |
| Its data changed twice during the run | 502 `EXTERNAL_SERVICE_ERROR` | `{service, reason}`; `reason` is `data_changed` |
| Queue down (run and retry) | 503 `SERVICE_UNAVAILABLE` | none |
| A field only the server sets (`KnownKeysOnly`) | 422 `VALIDATION_ERROR` | no call, no quota, no row |
| Every record of the search already asked for (retry) | 409 `CONFLICT`, as PubMed | none |
| Quota | 429 | `retry_after` |

Quotas per person: `REGISTER_CHECKS` 10/minute, `REGISTER_WORDS` 30/minute (one per word asked, none for a word counted today), and `RUNS` 5/minute, shared with PubMed runs and all retries. Route limits: 30, 60 and 30 a minute.

## Deploy order and mixed versions

**Worker and web are updated together, in one deploy; then the frontend. After this slice we roll forward, not back.** Within the deploy the worker comes first where the order can be chosen. Old code cannot be guarded, and no false key is written into a payload for its sake: it would lie to every later reader.

- **Old web with stored register rows (marked).** This is a swap, or a rollback of the web to a slice before this one. The old list looks for answers under `pmid`, so *Try again* shows on **every** live register search with studies whose import is over, **completed imports included**, not only failed ones.
  - *What pressing it does:* the old web opens a run of channel `pubmed` and queues the NCT numbers as PMIDs, all of them.
  - *What the old worker writes:* for each number PubMed does not return, a `not_found` event with `{"pmid": "NCT..."}`; when PubMed refuses the calls, `failed` events or a failed import. No article is made or changed.
  - *What stays wrong, also on the new code:* the PRISMA figure "records not found" grows by those numbers, and studies whose register import had really failed now count as answered, so *Try again* no longer asks for them.
  - *Way out:* *Withdraw* that search (its articles stay, its runs leave every figure) and, on the new code, run it again: the articles are matched by number and counted once.
- **Old web, a register import under way.** Polling it answers 500 until a new container answers. The old `is_stale` knows only `pubmed`, so an import that stopped stays "queued" or "importing" for as long as the old web serves, and a retry answers 409. The new web shows it as stale after one hour and offers *Try again*. *Withdraw* works on both.
- **New web, old worker.** Celery on the old worker does not know `import_register_task`: it logs and discards the message. The search is saved, its import stays `pending`, reads as `IMPORT_STALE` after one hour, and the row then offers *Try again*, which queues the unanswered ids. Sooner: *Withdraw* and run again.
- **Old worker, PubMed jobs of a new web; new worker, jobs of an old web.** `import_pubmed_task` keeps its name and arguments, and the advisory lock keeps its value.
- **Old browser, new server.** Rows show; their text says "PubMed did not return". No old request body changes.
- **New browser, old server.** The new routes answer 404 without our envelope: the panel says "Searching is not available now".
- **Rollback.** Not a way out for web or worker once a register search is stored: the two old-web cases above would last as long as the rollback. A fault is fixed by a new version. The frontend alone may go back: it hides the panel and changes no data. Rows and articles stay valid in every case, since both sources are allowed values.

## Requirement map

| Req | Tasks | Pinned by |
|---|---|---|
| G1 whole words, `*` not sent, user told and offered full words | 1, 4, 6 | `test_golden_expressions`; `a word with * is listed as not sent, with the way to write the full words` |
| G2 picked concepts; each word checked alone; unknown marked | 1, 5, 6 | `test_each_word_is_counted_alone`; `an unknown word is marked` |
| G3 one expression, limit, what is stored, the job, counting | 1 to 4, 7 | `test_a_run_stores_the_search_and_queues_its_ids`; `test_a_retry_asks_only_for_the_unanswered_ids`; `test_an_article_deleted_during_the_fetch_is_not_a_study_not_found`; `test_prisma_shows_the_register_apart_from_databases` |
| G4 one register is not enough, WHO ICTRP | 6, 7 | `says that one register is not enough and opens the ICTRP log` |
| §5 `own(a)`, `chan(a)` | 3 | `test_register_withdrawn_run_then_another_source_then_register` (the pin), the other `test_register_<case>` |
| §5 what a register event stores; the id an event answers | 2, 3, 4 | `test_an_event_keeps_the_number_asked_for_and_the_title_given`; `test_register_title_edited_then_a_file`; `test_register_article_held_with_a_suffix` |
| §7 what a client may say | 4 | `test_the_server_alone_says_what_was_searched` |
| §7 budget: own gate, quotas per person | 1, 2, 4, 5 | the two gate tests of Review Focus 7; `test_the_eleventh_check_in_a_minute_is_refused`; `test_pubmed_runs_register_runs_and_retries_share_five` |
| §7 role, privacy, fixed host | 1, 4, 5 | order, privacy and client tests |
| §10 states | 6, 7 | one test per state, loading included |

---

### Task 1: The client, its gate and the renderer (G1, G3)

**Files:**
- Create: `backend/app/services/clinicaltrials_client.py`, `backend/app/services/search/render/clinicaltrials.py`, `backend/tests/fixtures/ctgov/*`, `backend/tests/unit/test_clinicaltrials_client.py`, `backend/tests/unit/test_clinicaltrials_renderer.py`
- Modify: `backend/app/services/pubmed_client.py` (`RedisIntervalGate` takes `key` and `interval_s`, defaults as today), `backend/app/schemas/common.py` (`REGISTER_EXPRESSION_REFUSED`)
- Test: `backend/tests/integration/test_pubmed_gate_redis.py`

**Interfaces:**
- Consumes: `BlocksStrategy`, `TextStrategy`, `Concept` of `schemas/search_strategy.py`; the bounded read of `mesh_client.py` as the pattern.
- Produces:
  - `render_expression(document, concept_ids: Collection[str]) -> RegisterExpression` with `text`, `words`, `left_out`, `as_phrase` (tuples of `(concept_id, text)`) and `concepts` (tuples of `(id, name)`); `phrase(text: str) -> str`; `RegisterExpressionError(reason, concept_id=None, term_index=None)`, an `AppError`, 422.
  - `ClinicalTrialsClient(gate, transport=None, sleep=asyncio.sleep, max_attempts=2, deadline_s=None)` with `count(expression) -> int`, `first_page(expression) -> IdPage`, `all_ids(expression, first) -> tuple[str, ...]`, `version() -> DataVersion(api_version, data_timestamp)`, `studies(ids) -> dict[str, Study]`; `Study(nct, title | None, summary | None, first_posted | None)`; `RegisterFetchError`; `GATE_KEY`, `GATE_INTERVAL_S = 1.5`, `IDS_PER_FETCH = 100`.

Rules for this task: the renderer is pure and reads no setting. Concepts follow the order of the strategy, not of the request. Repeats inside a concept are dropped ignoring case, the first kept. Spaces are collapsed. `’`, `‘` and `ʼ` become `'`; `“` and `”` are refused as double quotes. A term with no letter or digit counts as nothing to send. No exception holds the expression, the address or a body, and `raise ... from None` cuts the httpx error, whose text has the URL. Retry 429, 5xx, timeouts, network errors and a busy gate; no other status.

- [ ] **Step 1: Write the failing renderer tests.** `test_golden_expressions`, parametrized with full strings:

| Concepts | Expression |
|---|---|
| MeSH "Heart Failure", "cardiac failure"; "readmission", "rehospitalization" | `("Heart Failure" OR "cardiac failure") AND ("readmission" OR "rehospitalization")` |
| the first row again, with `concept_ids` in reverse order | the same string as the first row |
| "asthma" | `("asthma")` |
| "crohn’s disease", "crohn‘s disease", "crohnʼs disease", one case each | `("crohn's disease")` |
| MeSH "Diabetes Mellitus, Type 2", `narrower` false | `("Diabetes Mellitus, Type 2")` |
| nearby "exercise training" | `("exercise training")`, and in `as_phrase` |
| "heart OR attack", "not asthma" | `("heart OR attack" OR "not asthma")` |
| "Asthma", "asthma", "readmi*" | `("Asthma")`, `readmi*` in `left_out` |

  Also `test_a_picked_concept_with_nothing_to_send_is_refused` (no terms; only `*` terms; only "-"), `test_no_concept_is_never_an_empty_expression`, `test_a_double_quote_or_a_backslash_is_refused_with_its_place` (parametrized: `"`, `“`, `”`, `\`; the curly ones with reason `double_quote`), `test_a_text_strategy_is_refused`, `test_an_unknown_concept_is_refused`, `test_above_6500_encoded_characters_is_refused` (one accented letter counts 6), `test_a_lone_surrogate_is_refused`, `test_the_error_does_not_hold_the_term`.
- [ ] **Step 2: Write the failing client tests.** `test_the_request_is_a_get_to_the_fixed_host` (path, parameters, `countTotal=true`); `test_paging_stops_at_the_total` (`record`: one request although a token came); `test_two_pages_are_joined`; `test_ids_that_do_not_add_up_are_refused` (repeated id; short last page); `test_a_batch_asks_for_as_many_studies_as_ids` (`pageSize=100` with 100 ids; 101 raises `ValueError`); `test_an_id_that_did_not_come_back_is_absent` (`ids`); `test_official_title_else_brief`; `test_zero_is_an_answer`; `test_a_redirect_is_not_followed`; `test_a_large_body_is_cut`; `test_the_total_deadline_holds`; `test_429_and_5xx_are_retried_and_400_is_not`; `test_an_address_above_7000_is_never_sent`; `test_no_error_carries_the_query` (400 body, network error: marker absent from `str`, `repr`, `__cause__`, the formatted traceback, spans and logs, with `helpers/log_privacy.py`). In the Redis test: `test_two_gates_with_two_keys_do_not_wait_for_each_other`.
- [ ] **Step 3: Run red.** `cd "$WT/backend" && pg uv run pytest tests/unit/test_clinicaltrials_client.py tests/unit/test_clinicaltrials_renderer.py tests/integration/test_pubmed_gate_redis.py -q`. Expected: `ModuleNotFoundError`; `RedisIntervalGate` refuses `key`.
- [ ] **Step 4: Implement** the two modules and the gate parameters.
- [ ] **Step 5: Run green** (same command, with `tests/unit/test_pubmed_client.py`), backend gates. The vulture gate may name only what this task produces and Tasks 2, 4 and 5 use: say so in the report, never add it to the baseline; from Task 5 on it passes clean. Commit `feat(search): render and send a ClinicalTrials.gov expression`.

### Task 2: One import loop for two channels (G3)

**Files:**
- Create: `backend/app/services/queued_import_service.py`, `backend/app/services/register_import_service.py`, `backend/tests/integration/test_register_import.py`
- Modify: `backend/app/services/pubmed_import_service.py`, `backend/app/worker/tasks/import_tasks.py`, `backend/app/repositories/article_repository.py`, `backend/app/schemas/{pubmed_import,search_run}.py`, the importers of the moved names (`article_ris_import_service.py`, `search/{log,corrections,listing,pubmed_run}.py`, the docstring of `search/runs.py`), `frontend/components/articles/PubMedImportDialog.tsx`, generated API types
- Test: `backend/tests/integration/{test_pubmed_import,test_worker_eager_mode,test_pubmed_search_run}.py`, `backend/tests/unit/test_celery_app_task_registry.py`

**Interfaces:**
- Consumes: `ClinicalTrialsClient.studies`, `GATE_KEY`, `GATE_INTERVAL_S`, `RecordIdRepository.held(project_id=, source=, label=, bases=)` (returns the suffixed holders too, with `event_title_key`), `title_key` of `search/record_ids.py`, `request_check_after_import`.
- Produces:
  - `QueuedImportService` (abstract): `start`, `mark_failed`, `get_run`, and the loop `_import(*, project_id, sync_run_id, ids, client, batch_size)`. Hooks: `source`, `unavailable_code`, `fetch`, `already_complete`, `write_one`. With it move `LIVE_RUN_STATUSES`, `IMPORT_RUN_STALE_AFTER`, `is_stale`, `run_error_code`, `run_counts`, `MAX_CONSECUTIVE_FAILED_BATCHES`, and `PUBMED_IMPORT_LOCK` renamed `IMPORT_LOCK` **with the same value**.
  - `PubmedImportService(QueuedImportService)` keeps its module, name, `dry_run` and `run_import(*, project_id, sync_run_id, pmids, client, batch_size=EFETCH_BATCH_SIZE)`, a thin call of `_import`: the existing tests pass `pmids=` and `batch_size=`. `RegisterImportService(QueuedImportService)`: source `clinicaltrials`, `REGISTER_UNAVAILABLE`, `run_import(*, project_id, sync_run_id, ids, client, batch_size=IDS_PER_FETCH)`.
  - `ArticleRepository.fill_or_create(existing: Article | None, *, project_id, payload, fill_fields)`, the second half of `fill_only_upsert`, which now calls it. `QUEUED_CHANNELS = {"pubmed": "pmid", "clinicaltrials": "nct"}` (channel to payload key) and `asked_id()`, the **one** SQL expression for the id an event answers: a CASE built from that map over `ArticleSyncRun.source`, giving `event_payload ->> 'pmid'` or `event_payload ->> 'nct'`, null on every other channel. Its query joins the run. All in `article_repository.py`, which services may import. `pmids_with_events` becomes `ids_with_events(sync_run_id, ids)` and reads it.
  - `import_register_task(project_id, sync_run_id, nct_ids, trace_id)`, queue `imports`, same time limits as `import_pubmed_task`; both call one shared body.
  - `ensure_queue_ready()`; `ensure_import_can_start()` stays NCBI email plus that.

Rules for this task: PubMed behaviour does not change; only import paths and the lock's name may be edited in its tests. `is_stale` and `fetch_failed` in `get_run` ask whether the run's source is in `QUEUED_CHANNELS`, not whether it is this class's own: the status route reads every run through `PubmedImportService`. That map is the one `asked_id()` is built from; `fetch_failed` counts `failed` events and reads no id of its own. The docstring of `ImportRunRead` says so. In `PubMedImportDialog.tsx` the exhaustive `FAILED_KEY` gets `REGISTER_UNAVAILABLE: 'importFailed'`, a text that names no service (this dialog never follows a register run). No network call under the lock: fetch, then lock, then compute the matches again and write. Lock order stays as it is; the loop takes no new row lock, and duplicate marks stay with `request_check_after_import`, called on every way out, which holds the rules of ADR 0029.

A study is matched **only** by its NCT number, held by an article of the project under source `clinicaltrials` through any channel, a withdrawn search included; oldest article first. Never by title or link: a paper with the same link is another record. On a match only blank `abstract`, `publication_year`, `publication_month`, `publication_day` and `url_landing` are filled. A new article has: official title, else brief; summary as `abstract`; the first-posted date; `url_landing` `https://clinicaltrials.gov/study/<NCT>`; `ingestion_source` `clinicaltrials`; no authors, journal, DOI or PMID. The event is as in "Requests, answers, codes": `nct` is the number asked for, `title_key` is of the title the register gave (official, else brief), and `source_record_id` is the id the matched article holds. An id that was asked for and not returned is `not_found`; a study with no title is `failed`, `PARSE_ERROR`. A returned id nobody asked for is ignored.

**An article that is already complete** has all the fill fields and a stored title key for its number. Its study is not asked for; its event is `unchanged` and copies that title key (the title the source gave before). Without a stored key the study is asked for. Under the lock the matches are read again: an id that was left out of the request and is no longer complete (article deleted or moved, field emptied) gets **no event**. It stays unanswered, so the row offers *Try again*; it is never `not_found`. An id that was asked for and lost its article meanwhile is inserted as new.

- [ ] **Step 1: Write the failing tests** in `test_register_import.py`: `test_studies_become_articles` (every field; brief title for the study without an official one); `test_an_id_not_returned_is_not_found`; `test_the_same_number_is_the_same_record` (a second search: `unchanged`, no new article); `test_a_study_of_a_ris_file_is_found_by_its_number` (blank abstract filled, title kept); `test_a_paper_with_the_same_link_or_title_is_not_merged`; `test_a_deleted_article_comes_back_with_a_new_search`; `test_a_second_delivery_asks_only_for_what_is_missing`; `test_an_event_keeps_the_number_asked_for_and_the_title_given` (inserted, updated, unchanged after a fetch, unchanged without one); `test_a_match_keeps_the_suffixed_id_of_its_article` (`source_record_id` `NCT...#2`, `nct` the bare number); `test_a_complete_article_is_not_asked_for`, and is asked for when no title key is stored; `test_an_article_deleted_during_the_fetch_is_not_a_study_not_found` (one complete article and one new number; the stub's `studies` call deletes the complete one; that number has no event and `asked_id()` does not list it; the other is imported); `test_the_status_counts_what_failed_and_what_did_not_come` (`get_run` through `PubmedImportService`: `fetch_failed` and `not_found` of a register run); `test_three_failures_in_a_row_stop_the_import` (`REGISTER_UNAVAILABLE`); `test_a_stalled_import_is_stale`; `test_no_call_waits_under_the_lock`; `test_the_duplicate_check_is_asked_for_on_every_way_out` (end, failure, time limit); `test_two_channels_share_one_lock` (`IMPORT_LOCK` equals its literal value of today); `test_the_log_holds_counts_only`. Registry: `import_register_task` is registered and routed to `imports`; `import_pubmed_task` keeps its argument names. In `test_worker_eager_mode.py`: `test_the_register_task_uses_the_register_gate` runs `import_register_task.apply` with a fake service, takes the client it was given, swaps its transport, and asserts a `ClinicalTrialsClient` whose `RedisIntervalGate` has `GATE_KEY` and `GATE_INTERVAL_S`; the PubMed task's gate still has PubMed's key and interval.
- [ ] **Step 2: Run red.** `cd "$WT/backend" && pg uv run pytest tests/integration/test_register_import.py tests/integration/test_worker_eager_mode.py tests/unit/test_celery_app_task_registry.py -q`. Expected: `ModuleNotFoundError: app.services.register_import_service`; the task is not registered; the old cases pass.
- [ ] **Step 3: Move the loop**, no register yet. `pg uv run pytest tests/integration/test_pubmed_import.py tests/integration/test_worker_eager_mode.py tests/integration/test_pubmed_search_run.py tests/integration/test_import_search_channels.py tests/integration/test_prisma_counts.py tests/unit/test_pubmed_import_unit.py -q`. Expected: all pass, with only import paths and the lock's name changed: every `pmids=` and `batch_size=` call stays as it is (the register cases of the eager test stay red).
- [ ] **Step 4: Add the register** service and task.
- [ ] **Step 5: Run green** (both commands), API types, backend gates, `cd "$WT" && npm run typecheck` (red without the `PubMedImportDialog.tsx` entry) and `npm run test:run -- frontend/components/articles frontend/test`. Commit `feat(search): import studies with the import loop of PubMed`.

### Task 3: Counting, PRISMA, Methods and the list (G3)

**Files:**
- Modify: `backend/app/services/search/identified.py`, `backend/app/services/search/listing.py`, `backend/app/services/prisma_service.py` (`_records_not_found`), `backend/app/schemas/search_run.py`, `frontend/test/helpers/searchHarness.tsx` and `frontend/lib/search/rowStatus.test.ts` (`register_run: null` in each full `SearchRow`), generated API types
- Test: `backend/tests/integration/{test_identified_by_source,test_prisma_counts,test_reporting_methods,test_search_listing}.py`, `helpers/search_events.py`

**Interfaces:**
- Consumes: `asked_id()` (Task 2), `render_expression` (Task 1).
- Produces: `SearchRow.register_run`; `strategy` of a register row.

What the new channel does (spec §5). `chan(a)` stays the channel that created the article, now also `clinicaltrials`. In `own_n` the first branch becomes `art_chan IN ('pubmed','zotero','clinicaltrials') AND run_chan = art_chan`; nothing else in the rule changes, and the comment that says only `pubmed` is both a channel and a source is corrected. `identified.py` goes on reading the **record id** (`source_record_id`, else the old `pmid`), which is not `asked_id()`. The NCT number is a strong id. A register import always has its search, so no "unlogged" source appears.

| History | Result |
|---|---|
| Register run only | 1 under `clinicaltrials`, kind `register` |
| A paper from PubMed and its study | 2 articles, 1 in each source |
| RIS file of `clinicaltrials`, then the run finds the same number | 1; the channel stays `ris` |
| The run, then a RIS file with the same number | 1; the channel stays `clinicaltrials` |
| Run withdrawn, a RIS search of `clinicaltrials` holds it | 1 under `clinicaltrials` |
| Two runs, first withdrawn | 1 |
| Article moved to another project, or deleted | not counted here |
| **The pin.** R1 creates the article and is withdrawn; a logged Embase RIS search matches it with an event without a record id; R2 finds it | `clinicaltrials` 1, total 1 (without the new channel: `embase` 1 and `clinicaltrials` 1) |
| The run; the title edited in prumo; a RIS file of `clinicaltrials` with the register's title and no link | 1 article, 1 identified |
| The run (official title); a RIS file with the same number, the brief title and no link | 2 articles, 2 identified: spec §5 "Same record" finds neither title equal, so the file's row is `NCT...#2`. The duplicate check may show the pair |
| The same, with the link `https://clinicaltrials.gov/study/<NCT>` in the file | 1 article, 1 identified (matched by URL) |
| A RIS file with two rows of one number and two titles (`NCT...`, `NCT...#2`); the first article deleted; a run matches the second | 1 article, 1 identified |

- [ ] **Step 1: Write the failing tests.** One test per row above, named `test_register_<case>`; none of the existing ones edited. Among them `test_register_withdrawn_run_then_another_source_then_register` (the pin, written with `helpers/search_events.py`, `rid=None` for Embase), `test_register_title_edited_then_a_file`, `test_register_then_a_file_with_the_brief_title` (with and without the link) and `test_register_article_held_with_a_suffix`; these last three drive the real importers, since what the events store is what they test. `test_prisma_shows_the_register_apart_from_databases`: a line `clinicaltrials` with `kind: "register"`, a line `pubmed` with `kind: "database"`, their sum is the total. `test_methods_counts_the_register_as_a_source`. `test_a_study_not_returned_does_not_change_records_not_found` (that figure counts PMIDs). Listing: `test_a_register_row_shows_progress_and_what_did_not_come` (done and total; the missing number listed; a completed import has nothing outstanding and `can_retry` false; one matched as `NCT...#2` counts as answered), `test_a_register_row_tells_its_concepts_and_version`, `test_a_ris_row_without_a_pmid_is_still_not_listed_as_not_found`, `test_a_register_row_says_when_the_strategy_changed` (`current`; `earlier` after a word of a picked concept changed, after a picked concept was removed, and with a text strategy now; still `current` after a change in a concept not picked). The fixed number of statements stays.
- [ ] **Step 2: Run red.** `cd "$WT/backend" && pg uv run pytest tests/integration/test_identified_by_source.py tests/integration/test_prisma_counts.py tests/integration/test_reporting_methods.py tests/integration/test_search_listing.py -q`. Expected: the list tests fail (`register_run` missing, progress 0) and the pin fails with `embase` 1 and `clinicaltrials` 1. The other counting cases may pass already: a register search has the same name as its channel, so the later branches give the same result; they guard the result, not the new branch. Every old case passes.
- [ ] **Step 3: Implement.** `_OUTSTANDING`, `_not_found`, `_records_without_a_file` (first choice of its `coalesce`) and `_records_not_found` of `prisma_service.py` (which keeps its filter on PubMed runs) read `asked_id()`. `_OUTSTANDING` is raw SQL today: write it in SQLAlchemy Core with the same shape (two sets stacked by `UNION ALL` and grouped, never joined) so that it holds the expression itself and no copy. It keeps its name, the parameter `project_id` and its three columns, which a test runs directly, and names the search table through `aliased(SearchRun, name="s")`, because `test_the_list_makes_a_fixed_number_of_statements` refuses the text `search_runs.found_ids`. After this step `grep -rnE "event_payload.*pmid" backend/app` finds nothing but the writer of the PubMed event, `identified.py`, `_answered` (Task 4 changes it) and, if it is written there, `asked_id()`. The list renders the expression for the row's concept ids from the current strategy, read once; it never loads a snapshot. A refused expression is `earlier`.
- [ ] **Step 4: Run green**, API types, backend gates, `cd "$WT" && npm run typecheck && npm run test:run -- frontend/lib/search/rowStatus.test.ts`. Commit `feat(search): count register studies under registers`.

### Task 4: Check, run and retry (G1, G3)

**Files:**
- Create: `backend/app/services/search/queued_run.py`, `backend/app/services/search/register_run.py`, `backend/app/schemas/register_search.py`, `backend/app/api/v1/endpoints/register_searches.py`, `backend/app/api/deps/clinicaltrials.py`, `backend/tests/integration/test_register_search_run.py`, `backend/tests/unit/test_register_searches_endpoint_unit.py`
- Modify: `backend/app/services/search/{pubmed_run,quotas}.py`, `backend/app/api/v1/endpoints/{pubmed_searches,pubmed_import}.py`, `backend/app/api/v1/router.py`, `backend/app/schemas/pubmed_search.py` (`SearchStarted`), `backend/app/schemas/search_strategy.py` (`ConceptId`), generated API types, `frontend/**` uses of `PubmedSearchStarted`
- Test: `backend/tests/unit/{test_pubmed_searches_endpoint_unit,test_search_route_limits,test_search_quotas}.py`, `backend/tests/integration/{test_pubmed_search_run,test_pubmed_gate_redis}.py`

**Interfaces:**
- Consumes: Tasks 1 to 3, above all `asked_id()` and `QUEUED_CHANNELS`; `strategy_at(db, project_id, version)`.
- Produces: `queued_run.py`: `QueuedImport(search_id, sync_run_id, count, source, ids)`, `spend_a_run`, `new_run`, `outstanding_ids`, `retry_search` (was `retry_pubmed_search`; the source of the search decides channel, readiness check and job). `register_run.py`: `check_register(db, *, project_id, user_id, pick, open_client) -> RegisterCheck`, `run_register_search(db, *, project_id, user_id, query, open_client) -> QueuedImport`. `enqueue_import(db, *, project_id, sync_run_id, source, ids, trace_id)` picks the task. `web_clinicaltrials_client()`: the one place that builds the web process's client, with the register's `GATE_KEY` and `GATE_INTERVAL_S`, as `web_pubmed_client` does for PubMed; the dependency `clinicaltrials_opener` returns it.

Rules for this task: the order is role, strategy, expression, close the session, quota, network, then lock, role again, write. The run asks the queue before the quota, as PubMed. Nothing is written before every id is held. Zero studies are saved with no import, as PubMed. The browser sends no expression. The retry route and its body do not change. `_answered`, moved to `queued_run.py`, reads `asked_id()`; an answer is any status but `failed`, as today, also when the article was deleted since. PubMed runs, register runs and all retries spend the one quota `RUNS` under the one name `run`; checks spend `REGISTER_CHECKS` under `register_check`.

- [ ] **Step 1: Write the failing tests.** `test_register_search_run.py`:
  - `test_a_run_stores_the_search_and_queues_its_ids` (`source_detail` as above, expression, `found_ids`, snapshot, day).
  - `test_the_check_tells_what_is_sent_and_what_is_not`.
  - `test_ten_thousand_is_refused_and_writes_nothing` (one page asked; `{count, limit}`; the message names ClinicalTrials.gov).
  - `test_data_that_changed_once_is_searched_again`, `test_data_that_changed_twice_saves_nothing` (502).
  - `test_nothing_is_written_when_the_register_is_down`, `test_nothing_is_written_when_the_queue_is_down`, `test_it_runs_without_an_ncbi_email`.
  - `test_zero_studies_are_logged_without_an_import`.
  - `test_a_text_strategy_is_refused_before_any_call`, `test_no_strategy_or_another_version_is_409_before_any_call`, `test_a_refused_expression_spends_nothing`.
  - `test_a_viewer_and_a_stranger_cost_nothing` (403, 404; no call, no quota).
  - `test_who_lost_the_role_while_the_register_answered_saves_nothing`, `test_no_connection_waits_on_the_register`.
  - `test_a_retry_asks_only_for_the_unanswered_ids`: five numbers found; three answered (two studies, one not returned), two failed; one of the two articles deleted. The retry queues exactly the two failed numbers, on the register channel; after its import the deleted article is not back and nothing is created twice. `test_a_retry_of_a_fully_answered_register_search_is_409`, one article deleted.
  - `test_the_server_alone_says_what_was_searched`, parametrized over `expression`, `query_text`, `source_detail`, `found_ids`, `strategy_snapshot`, `query_origin`, `created_by`, for the run and for the check: 422 `VALIDATION_ERROR`, no call, no quota, no row.
  - `test_the_eleventh_check_in_a_minute_is_refused` (429 with `retry_after`; the register is not called) and `test_pubmed_runs_register_runs_and_retries_share_five` (two, two and one of one person; the sixth, of either kind, is 429; another person still runs).
  - `test_a_retry_queues_the_stored_ids_on_the_register_channel` (nothing answered yet), `test_a_stalled_register_import_is_failed_and_retried` (the job an old worker discarded), `test_a_pubmed_retry_still_goes_to_pubmed`.
  - `test_the_expression_is_in_no_log` (marker as a term; logs, spans, errors, answers of failures).

  In `test_pubmed_gate_redis.py`: `test_the_web_client_of_the_register_uses_its_gate` opens the real `web_clinicaltrials_client` with its transport swapped, sends a count, and asserts key and interval, and that a worker gate with the same key starts at least 1.5 s apart while a PubMed gate does not wait.

  Unit: each handler; `test_the_source_picks_the_task`; a failed enqueue answers 202 with `import_status: "failed"`; the route limits are above the quotas; the unlimited-route test includes the new router.
- [ ] **Step 2: Run red.** `cd "$WT/backend" && pg uv run pytest tests/integration/test_register_search_run.py tests/unit/test_register_searches_endpoint_unit.py tests/unit/test_search_route_limits.py tests/unit/test_search_quotas.py tests/integration/test_pubmed_gate_redis.py -q`. Expected: modules not found.
- [ ] **Step 3: Implement.** Move the shared parts out of `pubmed_run.py`, then add the register. No alias stays behind. The grep of Task 3 Step 3 no longer finds `_answered`.
- [ ] **Step 4: Run green** (same command, with `tests/integration/test_pubmed_search_run.py tests/integration/test_strategy_run.py tests/unit/test_pubmed_searches_endpoint_unit.py`), API types, backend gates, `npm run typecheck`. Commit `feat(search): run a search on ClinicalTrials.gov`.

### Task 5: Each word alone (G2)

**Files:**
- Create: `backend/app/services/search/register_words.py`, `backend/tests/integration/test_register_words.py`
- Modify: `backend/app/services/search/quotas.py`, `backend/app/api/v1/endpoints/register_searches.py`, generated API types
- Test: `backend/tests/unit/{test_register_searches_endpoint_unit,test_search_route_limits,test_search_quotas}.py`

**Interfaces:**
- Consumes: `phrase`, `ClinicalTrialsClient.count`, `DayCache`, `ensure_can_search`.
- Produces: `count_words(db, *, project_id, user_id, words, open_client, cache) -> list[RegisterWordCount]`; cache kind `ctgov`.

Rules for this task: follow `term_counts.py`: role in a session of its own, cache before quota, one unit per word asked, 25 s for a batch; after the first failure or a spent quota nothing more is asked. Share its loop only if both callers stay readable; two short loops are fine. `count` 0 means the service does not know the word. A body with a `"`, a `\` or a `*` is refused with 422 before any call.

- [ ] **Step 1: Write the failing tests.** `test_each_word_is_counted_alone` (from `phrase_heart` and `unknown`: 0 for the unknown one; one request per word, each `"word"` in quotes); `test_a_word_counted_today_costs_nothing`; `test_a_pubmed_count_is_not_taken_for_a_register_count`; `test_a_spent_quota_leaves_the_rest_not_counted`; `test_after_a_failure_nothing_more_is_asked`; `test_the_deadline_of_a_batch_holds`; `test_six_words_are_refused`; `test_a_star_is_refused`; `test_a_viewer_and_a_stranger_cost_nothing`; `test_no_word_is_in_a_log_or_an_error`.
- [ ] **Step 2: Run red.** `cd "$WT/backend" && pg uv run pytest tests/integration/test_register_words.py tests/unit/test_register_searches_endpoint_unit.py -q`. Expected: module not found; 404 on the route.
- [ ] **Step 3: Implement, run green**, API types, gates. Commit `feat(search): count each word on ClinicalTrials.gov`.

### Task 6: The panel (G1, G2, G4)

**Files:**
- Create: `frontend/components/search/RegisterPanel.tsx`, `frontend/hooks/search/useRegisterSearch.ts`, `frontend/services/registerSearchService.ts`, `frontend/lib/copy/register.ts`, `frontend/test/components/RegisterPanel.test.tsx`, `frontend/test/useRegisterSearch.test.tsx`
- Modify: `frontend/hooks/search/usePubmedSearch.ts` (export `useSearchWrite` and `unwrap`, private today; nothing else changes), `frontend/components/search/{SearchTab,SearchSection}.tsx`, `frontend/lib/search/searchErrors.ts`, `frontend/lib/copy/index.ts`, `frontend/test/helpers/searchHarness.tsx` (`serveRegister`)
- Test: `frontend/lib/search/searchErrors.test.ts`

**Interfaces:**
- Consumes: the three routes; `StrategyDraft`; `useSearchWrite` (for `useRunRegister`) and `unwrap` (for the check and the words) of `usePubmedSearch.ts`, exported by this task.
- Produces: `RegisterPanel({projectId, draft, onBuild, onLogIctrp, onStarted, onClose})`; `useRegisterCheck`, `useRegisterWords`, `useRunRegister`; `registerErrorMessage(error, draft, asked: 'check' | 'words' | 'run')`; the value `register` of the URL parameter `searchPanel`.

Rules for this task: opening the panel reads the strategy (`SearchTab` enables the draft also when `searchPanel=register`) and sends nothing to the register. Only *Check* and *Run* send. *Check* asks for the count, then for the words, five a call, one call at a time; it stops at a spent quota and offers the rest. Closing the panel or changing the picks stops what is still to ask. *Run* opens after a check of the same picks and version, with 9,999 studies at most, and not while a check runs; unknown or unchecked words do not close it. No concept is ticked at first. The picks are not unsaved text: closing asks nothing. One filled button, *Run*; prose `max-w-[36em]`; one column at 390 px.

Strategy states: **being read** (`draft.page` undefined and no `draft.loadError`; `draft.document` is null then too, as when there is none), a skeleton, with *Check* and *Run* absent and never `noStrategy`; none (read, and no document), a link to *Build a search*; text, `needsConcepts`; unsaved, both buttons closed with `saveFirst`; changed meanwhile (409), `draft.reload()`, result outdated, ticks of concepts that still exist kept; unreadable, the message of the Strategy view.

Messages: a *Check* or a word count saves nothing, so an answer lost there says `notChecked`, never `errLost`; only a lost *Run* says that the search may have been saved. A count above the limit says `tooMany` with `tooManySplit`, after a check and also when *Run* itself is refused with `SEARCH_TOO_LARGE`; PubMed's `tooMany` is never used here. The result block (count, word progress, `outdated`) is `role="status"`; an error is `role="alert"`. Opening the panel puts the focus on its heading (`tabIndex={-1}`, visible focus), in the loading state too.

Copy (namespace `register`): `title: 'Search ClinicalTrials.gov'`, `receiver: 'Check and Run send the words of the concepts you pick to ClinicalTrials.gov, a service of the US National Library of Medicine.'`, `pick: 'Concepts to search'`, `pickHelp: 'Fewer concepts find more studies.'`, `synonyms: 'ClinicalTrials.gov adds synonyms by itself, so its numbers differ from PubMed.'`, `limitsNotSent: 'The limits of your strategy are not used here.'`, `leftOut: 'Not sent: ClinicalTrials.gov reads whole words only and ignores *.'`, `writeWords: 'Write the full words in Strategy'`, `asPhrase: 'Searched as a phrase, not as nearby words:'`, `check: 'Check'`, `checking: 'Checking'`, `found: '{{n}} studies'`, `foundOne: '1 study'`, `showExpression: 'Show the expression'`, `unknownWord: 'Not known there'`, `wordNotChecked: 'Not checked'`, `checkRest: 'Check the other words'`, `outdated: 'Outdated. Check again.'`, `run: 'Run'`, `running: 'Running'`, `tooMany: 'ClinicalTrials.gov found {{count}} studies. One search can bring in {{limit}}.'`, `tooManySplit: 'Pick one more concept, or use narrower words.'`, `needsConcepts: 'Your strategy is a pasted query. This search needs concepts: build the strategy from concepts first.'`, `noStrategy: 'Build a search first. Its concepts are used here.'`, `saveFirst: 'Save your changes first.'`, `changed: 'The strategy was changed. Look at the concepts and check again.'`, `errDown: 'ClinicalTrials.gov did not answer. Nothing was saved. Try again.'`, `notChecked: 'Not checked: no answer came back. Try again.'`, `emptyConcept: 'Nothing can be sent for "{{concept}}". Add a full word, or do not pick it.'`, `badCharacter: '"{{term}}" has a character that cannot be sent. Change it in Strategy.'`, `tooLong: 'These concepts have too many words for one search. Pick fewer concepts or remove words.'`, `oneRegister: 'One register is not enough. Search WHO ICTRP on its own site too, then log it here.'`, `logIctrp: 'Log a WHO ICTRP search'`, `credit: 'Data from ClinicalTrials.gov.'`

- [ ] **Step 1: Write the failing tests.** Panel: `opening sends nothing to the register`; `names the receiver, the synonyms and the limits not used`; `no concept is picked at first, and Check waits for one`; `the count, then five words a call`; `an unknown word is marked`; `a word with * is listed as not sent, with the way to write the full words` (opens Strategy); `nearby words are told as a phrase`; `another pick makes the result outdated and stops the words still to ask`; `a spent quota leaves words not checked and offers the rest`; `above 9,999 shows the count, closes Run and says how to narrow`; `a Run refused as too large names ClinicalTrials.gov, the count and the limit` (never "PubMed"); `Run pressed twice sends one request` (`clickTwice`); `after a run the panel closes and the new row has the focus`; `a run whose import did not start says that the search is saved`; `a lost answer to Run says it may have been saved, and reads the list again`; `a lost answer to Check says not checked, and never that something was saved`; `while the strategy is read it shows a skeleton, not "Build a search first"` (the read held back, then a strategy with concepts); `the result is a status and an error is an alert`; `opening puts the focus on the heading`; `the register is down: nothing was saved`; `a route the server does not have says not available`; one test per strategy state; `a refused word is named from the draft`; `a viewer who opens the address gets no panel`; `says that one register is not enough and opens the ICTRP log` (source `ictrp` chosen, its guide shown); `at 390 px it is one column`; `nothing typed or picked goes to the URL or to storage`.
- [ ] **Step 2: Run red.** `cd "$WT" && npm run test:run -- frontend/test/components/RegisterPanel.test.tsx frontend/test/useRegisterSearch.test.tsx frontend/lib/search/searchErrors.test.ts`. Expected: modules not found.
- [ ] **Step 3: Implement.** `PastePubmedPanel.tsx` is the pattern: heading, Close, `aria-disabled` while busy. `onLogIctrp` opens the log panel as *Log it again* does, with `{...emptyLogValues(), source: 'ictrp', kind: 'register'}`. `registerErrorMessage` finds the term by `concept_id` and `term_index` in the draft.
- [ ] **Step 4: Run green**, with `frontend/test/components/SearchSection.test.tsx`; frontend gates; commit `feat(search): pick, check and run concepts on ClinicalTrials.gov`.

### Task 7: The register in Sources, and its name elsewhere (G3, G4)

**Files:**
- Create: `frontend/components/search/RegisterOffers.tsx`
- Modify: `frontend/components/search/{SearchSection,SearchList,SearchListRow,SourceGuide,LogSearchPanel}.tsx`, `frontend/hooks/search/usePanelGuard.ts`, `frontend/lib/search/rowStatus.ts`, `frontend/lib/copy/{search,register,articles,screening}.ts`, `frontend/lib/duplicates/groups.ts`, `frontend/components/articles/{ArticlesList,ArticlesTableRow,ArticlesCardList}.tsx`, `frontend/components/screening/ScreeningRecordList.tsx`
- Test: `frontend/test/components/{SearchSection,LogSearchPanel,SearchKindFocus}.test.tsx` (the last renders the panel with every prop: it takes the new one), `frontend/lib/search/rowStatus.test.ts`, `frontend/test/lib/articlesSourceFilter.test.ts`, `frontend/lib/duplicates/groups.test.ts`, `frontend/test/ArticlesList.toolbar.test.tsx`, `frontend/components/screening/__tests__/ScreeningRecordList.test.tsx`

**Interfaces:**
- Consumes: `SearchRow.register_run`, the panel of Task 6.
- Produces: `RegisterOffers({showIctrp, onSearch, onLogIctrp})`; `notReturned(source: string, count: number)`; `SourceGuide` and `LogSearchPanel` gain `onSearchRegister`; `usePanelGuard` gains `fallbackFocus: () => HTMLElement | null`.

Rules for this task: the place is the prototype's: group **Registers** of Sources. A person who may write always sees there "ClinicalTrials.gov" with *Search ClinicalTrials.gov*, and "WHO ICTRP" with *Log a search* until the project has a live search of ICTRP. The group shows them also when the project has no search, under the empty state. A viewer sees rows only. The header does not change. Row texts take the name of the source.

Focus: `usePanelGuard` keeps the button that opened a panel. When one panel opened another (the guide's *Search ClinicalTrials.gov* in the log panel, *Log a WHO ICTRP search* in the register panel), that button is gone at *Close*: if it is no longer in the document, the focus goes to `fallbackFocus()`, the section's offer *Search ClinicalTrials.gov*, which is always there for a person who may write.

Copy: `offerRegister: 'Search it here, with whole words only.'`, `offerIctrp: 'Search on their site, then log it here.'`, `usedConcepts: 'Concepts: {{names}}'`, `notSent: 'Not sent: {{words}}'`, `dataOf: 'Data of {{date}}, API {{version}}. The register added synonyms.'`; `statusNotReturned` becomes `'{{source}} did not return {{n}} records'` and `statusNotReturnedOne` `'{{source}} did not return 1 record'`; articles: `listSourceClinicaltrials: 'ClinicalTrials.gov'`; screening (the maps of `groups.ts` and `ScreeningRecordList.tsx` read that namespace): `prismaSourceClinicaltrials: 'ClinicalTrials.gov'`.

- [ ] **Step 1: Write the failing tests.** Sources: `offers ClinicalTrials.gov and WHO ICTRP under Registers` (with rows, and with none); `the ICTRP offer goes once a live ICTRP search exists, and comes back when it is withdrawn`; `a viewer gets no offer`; `a register row tells its concepts, what was not sent and the date of the data`; `a register row says that ClinicalTrials.gov, not PubMed, did not return records` (with 2, and with exactly 1, in the row's note and in its details); `Try again on a register row sends one request`; `a register row has no Run again on PubMed`; `Close gives the focus back to the button that opened the panel`; `Close after one panel opened another gives the focus to the offer`, both ways (guide to register panel, register panel to log panel); `the guide of ClinicalTrials.gov offers to search it here` (in `LogSearchPanel.test.tsx`). Labels: a study is "ClinicalTrials.gov", never "Manual", in a duplicate pair, in the article list, its cards and filter (`ArticlesList.toolbar.test.tsx`: the filter offers it and the row and the card show the label, not the raw `clinicaltrials`), and in the screening filter (`ScreeningRecordList.test.tsx`). `matchesSourceFilter` accepts any source already, so its case in `articlesSourceFilter.test.ts` is a guard and passes from the start. The existing row tests for PubMed keep their text.
- [ ] **Step 2: Run red.** `cd "$WT" && npm run test:run -- frontend/test/components/SearchSection.test.tsx frontend/test/components/LogSearchPanel.test.tsx frontend/lib/search/rowStatus.test.ts frontend/test/lib/articlesSourceFilter.test.ts frontend/lib/duplicates frontend/test/ArticlesList.toolbar.test.tsx frontend/components/screening/__tests__/ScreeningRecordList.test.tsx`. Expected: offers not found; "Manual" for a study in a duplicate pair; the raw `clinicaltrials` in the list, the card and the screening filter, and no such option in the article filter.
- [ ] **Step 3: Implement, run green**, frontend gates. Commit `feat(search): show the register in Sources and name its studies`.

### Task 8: The whole slice

**Files:** none planned; fixes only, each with its test.

- [ ] **Step 1: Full tests.** `cd "$WT/backend" && pg uv run pytest -q`; `cd "$WT" && npm run test:run`; all gates; `npm run generate:api-types && git diff --exit-code frontend/types/api`; `bash scripts/docs/check-frontmatter.sh`. Expected: exit 0, no diff.
- [ ] **Step 2: No migration slipped in.** `cd "$WT" && git diff --stat origin/dev -- backend/alembic supabase`. Expected: nothing.
- [ ] **Step 3: Look at it.** `/design-review /projects/<id>?tab=search&searchTab=sources&searchPanel=register` at 1280 and 390, light and dark, API stubbed, no real call: picks, checked with an unknown and a left-out word, above 9,999, register down, text strategy, no strategy, strategy being read; and Sources with a register row, both offers, a viewer. Expected: no horizontal scroll at 390, one filled button.
- [ ] **Step 4: Search for what must not be there.** `cd "$WT" && grep -rniE "optimi[sz]ed|validated|cochrane compliant|translate|suggest" frontend/lib/copy/register.ts frontend/components/search/Register*.tsx`; `grep -rnE "localStorage|sessionStorage" frontend/components/search frontend/hooks/search`; `grep -rn "retry_pubmed_search\|PubmedSearchStarted\|PUBMED_IMPORT_LOCK" backend frontend --include='*.py' --include='*.ts' --include='*.tsx'`. Expected: nothing. `grep -rnE "event_payload.*pmid" backend/app`: nothing but the writer of the PubMed event, `identified.py` and `asked_id()` itself. `grep -rnE "Search ClinicalTrials|Log a search|Registers" frontend/e2e`: nothing to update.
- [ ] **Step 5: Drop the private database** with the `DROP` of the recipe, and nothing else.
- [ ] **Step 6: PR text.** "Deploy order and mixed versions", with the marked case in full (completed imports too, what the old worker writes, the way out), "update worker and web together" and "roll forward, not back"; the answers with no recording; the gate number and that the official rate is unknown; no shell file changed; for slice `report`: `source_detail` and the `register` kind are ready, the diagram does not group by kind yet.

## Self-review

- **Spec coverage:** G1 to G4 are in the map, each with a named test. States of §10: loading, down, unavailable, answer lost, too many, try later, working, partial, strategy states and no permission in Task 6; saved without an import, seen before and not returned in Task 7.
- **Types:** `RegisterExpression`, `RegisterCheck`, `RegisterWordCount`, `QueuedImport`, `QueuedImportService`, `QUEUED_CHANNELS`, `asked_id`, `SearchStarted` and `StrategyDraft` are defined once, before their first use. The renderer's `words` are what the words route takes.
- **Steps:** each task has its red command with the expected failure, its green run, its gates and its commit.
- **Proportion:** two subclasses of one loop, one renderer, one client. Left out on purpose: a registry of registers, a preview route for the register, grouping in the PRISMA diagram (slice `report`, P5).
