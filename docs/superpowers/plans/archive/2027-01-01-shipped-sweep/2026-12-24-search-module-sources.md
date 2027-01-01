---
status: shipped
last_reviewed: 2026-12-28
owner: '@raphaelfh'
shipped_on: 2026-12-25
---

# The Search section (slice `sources`) Implementation Plan

> **Archived: historical record, not the current state.** Shipped in #1163.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A project has a Search section where a person pastes a PubMed query, checks it, runs it and gets the records, or logs a search made on another site, and sees for every search how many of its records are in.

**Architecture:** The PubMed client gains one POST path and a gate that spaces only the start of requests. The package `app/services/search/` gains the check (`preview.py`), the run (`pubmed_run.py`) and the log with its list (`log.py`, `listing.py`); records still arrive through the existing PubMed job and RIS route. The frontend gains one section with one list and two panels; the RIS dialog is reused for files.

**Tech Stack:** FastAPI, Pydantic 2, SQLAlchemy 2 async, Postgres, Celery/Redis, httpx; React 19 (React Compiler), TanStack Query, Vitest, MSW.

**Spec:** `docs/superpowers/specs/2026-12-24-search-module-design.md`, §8.3 (S1 to S13), with §3, §4.2, §5, §7, §10, §11.

## Global Constraints

- `$WT` is the worktree root (branch `feat/search-sources`). Every command starts with `cd "$WT"` or `cd "$WT/backend"`. `backend/.env` must exist (it is linked); never print it. If `node_modules` is empty, `npm ci --prefer-offline` once. Never a bare `git stash`.
- **No migration.** The columns of `0109_search_runs` are enough: `reported_count = 0` is a search with zero results, `not_imported_reason` one whose records stay out, `found_ids` and `source_detail` serve the run. No task edits `backend/alembic/`.
- **The local Supabase database is shared.** Backend tests run only on the private database below. Never `make db-fresh`, `make reset-db` or `alembic stamp`.
- **No test calls NCBI.** Tests use `httpx.MockTransport` or a stub client, with the answers of Task 1.
- Endpoints hold auth, order of checks and envelope only; services commit; repositories flush. Lock order, the one of slice `runs` (docstring of `services/search/runs.py`): the project's advisory lock (`PUBMED_IMPORT_LOCK`), then the sync run row, then the search row; the retry follows it. No network call under a lock or inside an open transaction. `preview_search` never commits, flushes or rolls back the caller's session.
- **Every new route has `@limiter.limit("N/minute")`** and the `request: Request` it needs, with N above the per-person quota: check 60, run 30, retry 30, list 120, log 60. `test_every_search_route_has_a_limit` (Task 2) reads the routes and fails when one has none.
- **After a commit no answer says "nothing was saved".** When the import of a saved search cannot be queued, its run ends `failed`, retryable, and the route answers 202 with that state. One rule for run and retry.
- Answers, in this order: not a member 404, no reviewer role 403, no such search in the project 404, neither creator nor manager 403. A search by id is read only through `search.runs.owned_search_run`.
- The server says what THIS person may do: `can_review` on the list, `can_retry` and `can_change` on a row, all false for a viewer. The screen derives no role of its own.
- Request schemas extend `KnownKeysOnly`. The server alone sets `run_here`, `source_detail`, `strategy_snapshot`, `found_ids`, `created_by`, `withdrawn_*`, `corrections` and record ids. Every `responses=` entry has a `description`.
- **Query text never goes to a log, a span, an error message or a URL**, the browser's included, nor to `localStorage`, `sessionStorage` or `history.state`. `app_error_handler` logs `exc.message`. The only contact address is the setting `NCBI_EMAIL`, never a person's.
- Old request bodies stay valid: new request fields are optional, new response fields additive. A task that edits a public schema or route runs `npm run generate:api-types` from `$WT` and commits `frontend/types/api/openapi.json` and `schema.d.ts`.
- `prisma_service.py` belongs to the screening session: no task edits it. No Strategy view, *Build a search*, term counts, ClinicalTrials.gov run or *As copied* here: they belong to later slices.
- **Do not edit `AppShell.tsx` or `Topbar.tsx`.** The changes to shared sidebar files are listed in Task 7; two other sessions must be told of them.
- Frontend: component, hook, service (`ErrorResult` through `toResult`), `apiClient`. Every mutation of this slice (run, retry, run again, log, correct, withdraw) has `onSettled: () => invalidateScreening(queryClient, projectId)`, as `hooks/screening/useDuplicates.ts:58`: that one helper refreshes the searches list, Methods, PRISMA and the Overview, errors included, and the returned promise keeps the mutation pending until the list is read again. No `try/finally` and no `throw` inside `try` in a hook or component. User text is English, in `frontend/lib/copy/`, read with `t(ns, key)`. The UI never says "optimised", "validated" or "Cochrane compliant".
- Test-first: red, implement, green, gates, commit. Replaced code goes in the same task. No dead code, no unused export, no baseline that grows, no file above 800 lines. Commits are conventional and end with `Co-Authored-By: Claude Code <noreply@anthropic.com>`; never name a model. The slice ships as one PR to `dev`.
- **Backend gates:** `cd "$WT" && make lint-backend`; `cd "$WT/backend" && uv run python ../scripts/vulture_baseline.py --baseline .vulture_baseline --exec`; `cd "$WT" && for c in scope_guards layered_arch api_response_envelope response_descriptions file_size; do backend/.venv/bin/python scripts/fitness/check_$c.py || echo "FAIL $c"; done`. Expected: exit 0 and no `FAIL`.
- **Frontend gates:** `cd "$WT" && npm run typecheck && npm run lint && npx knip --no-tag-hints && npx knip --production --no-tag-hints && for c in copy_keys react_query_keys frontend_data_path ui_primitives button_scale file_size; do python3 scripts/fitness/check_$c.py || echo "FAIL $c"; done`. Expected: exit 0 and no `FAIL`. Agents never run `scripts/fitness/run_all.sh`.

**Private database** (Tasks 1 to 5; drop it after Task 5 with the same `DROP`). `pg` must be defined in every shell that runs a backend test:

```bash
export SOURCES_DB=postgresql://postgres:postgres@127.0.0.1:54322/prumo_sources_private
pg() { DATABASE_URL="$SOURCES_DB" DIRECT_DATABASE_URL="$SOURCES_DB" "$@"; }   # both, or alembic writes to the shared one
cd "$WT/backend" && uv run python - <<'PY'
import asyncio, asyncpg, os, pathlib
async def main():
    admin = await asyncpg.connect(os.environ["SOURCES_DB"].rsplit("/", 1)[0] + "/postgres")
    for sql in ("DROP DATABASE IF EXISTS prumo_sources_private WITH (FORCE)", "CREATE DATABASE prumo_sources_private"):
        await admin.execute(sql)
    own = await asyncpg.connect(os.environ["SOURCES_DB"])
    await own.execute(pathlib.Path("tests/integration/supabase_stub.sql").read_text())
asyncio.run(main())
PY
pg uv run alembic upgrade head && pg uv run alembic check   # Expected: "No new upgrade operations detected."
pg uv run python -m app.seed
```

Tests that commit use `session_factory` with `throwaway_project`; one service call per `db_session` test.

## Review Focus

1. **A deploy in the middle of an import:** an old worker holds the gate's Redis lock through its request while a new one only sets it. Both use the same key, so starts stay spaced (Task 1, `test_the_gate_waits_for_a_lock_the_old_code_holds`).
2. **PubMed's count and its list of ids disagree** (a cut answer): the run is refused and nothing is written, or a retry would call an incomplete list whole (Task 3, `test_a_short_id_list_is_refused_and_writes_nothing`).
3. **Two people press *Try again* on the same search:** one new import, the other gets 409 (Task 3, `test_two_retries_at_once_make_one_import`).
4. **An article is deleted between a failed run and its retry:** the retry asks only for the ids that never got an answer, so the deleted record does not come back (Task 3, `test_a_retry_does_not_bring_back_a_deleted_article`).
5. **The queue dies between the commit and the enqueue:** the search stays with a failed import and *Try again*, the answer is a success that says so (Task 3, `test_a_failed_enqueue_is_a_success_that_says_so`; Task 8, `a search saved without its import closes the panel and says so`).
6. **Two imports run at once and the second ends first:** both refresh the project (Task 6, `two search imports, the second ends first: both refresh the project`).
7. **The file picked for a logged search already belongs to another search:** the server keeps it there; the dialog says so and the panel makes no claim that the new search exists (Task 9, `a file of another search leaves the panel open and says where it is`).

## What a search without records shows

| Place | Zero results | Records not imported |
|---|---|---|
| Sources list | "0 results" | "37 results, not imported: <reason>" |
| PRISMA figures (`identified`, total, duplicates) | nothing; figures as before | nothing: §5, `reported_count` never enters |
| Dates and labels of a source in PRISMA and Methods | not used (U7) | not used (U7) |
| Methods text | a separate sentence names the search, its date and "0 results" | the same sentence, with the count and the reason |

A withdrawn one appears only in the Sources list.

## Recorded answers

The answers PubMed gave on 2026-12-24 are noted in `/private/tmp/claude-502/s/569501343239/scratchpad/facts/api-pubmed.md` (§1 the rate limit, §3 the 9,999 error, §5 the cases a, b, c and e). That folder can be cleared, so Task 1 copies what it needs into `backend/tests/fixtures/pubmed/` and quotes the exact shapes; later tasks read only the repo.
**No recording exists of:** a full id list, the reading of case a, the count of case e, the HTTP status and headers of a 429, a timeout, an answer to a stray quote, and `efetch` by POST. Those parts are written by hand and the test module's docstring says so.

## Requirement map

| S1 | S2 | S3 | S4 | S5 | S6 | S7 | S8 | S9 | S10 | S11 | S12 | S13 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 7, 8 and 9 (one button each) | 1, 2 (web gate) | 2, 8 | 3, 6 (tracking), 8 | 4, 5, 9 | 4, 7, 9 | 4 (`can_change`, refused counts), 10 | 9 | 2 | 1 (loggers), 2 (quota, route limits), 3 (quota, marker), 4 (marker), 8, 9 (URL and storage) | 3, 7, 8, 9 | 8 | 6 |

Order: 1, 2, 3, 4, 5; 6 needs none; 7 needs 4; 8 needs 3, 6 and 7; 9 needs 4, 7 and 8; 10 needs 5, 7, 8 and 9. Tasks 1 to 5 are backend, 6 to 10 frontend.

### Task 1: The PubMed client searches, and the gate spaces starts only (S2, S10, backend)
**Files:**
- Modify: `backend/app/services/pubmed_client.py`, `backend/app/services/pubmed_import_service.py` (two log calls), `backend/app/core/logging.py`
- Create in `backend/tests/fixtures/pubmed/`: `esearch_ok.json`, `esearch_skipped.json`, `esearch_nothing.json`, `esearch_short_wildcard.json`, `esearch_error.json`, `rate_limited.json`
- Test: `backend/tests/unit/test_pubmed_client.py`, `backend/tests/integration/test_pubmed_gate_redis.py`, `backend/tests/integration/test_pubmed_import.py`, create `backend/tests/unit/test_pubmed_log_privacy.py`

**Interfaces:**
- Consumes: `redis.asyncio.Redis.lock`, `configure_logging()`, the marker precedent `tests/unit/test_request_trace_privacy.py`.
- Produces:
```python
ESEARCH_URL = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi"
MAX_SEARCH_RECORDS = 9_999                       # what PubMed's ESearch can list

@dataclass(frozen=True)
class PubMedSearch:
    count: int
    ids: tuple[str, ...]
    reading: str                                 # querytranslation
    skipped: tuple[str, ...]                     # distinct, in PubMed's order

class RequestGate(Protocol):
    async def wait(self) -> None: ...            # returns when a request may start; replaces slot()

class PubMedClient:                              # new keyword: max_attempts: int = MAX_ATTEMPTS
    async def esearch(self, query: str, *, limit: int) -> PubMedSearch: ...   # raises PubMedFetchError
```

**Existing code that reads the ids from the URL** and must change with the move of `efetch` to POST: the handlers at `backend/tests/integration/test_pubmed_import.py:289`, `:380` and `:526` (`request.url.params["id"]`), and `backend/tests/unit/test_pubmed_client.py:37-46` (`method == "GET"`, `dict(request.url.params)`). In the app only `PubMedClient._get` builds that URL.

**Fixtures**, copied from `/private/tmp/claude-502/s/569501343239/scratchpad/facts/api-pubmed.md`; when that file is gone, these shapes are enough. `count` is a string in PubMed's JSON. `errorlist` and `warninglist` exist only when something is wrong.
```text
esearch_ok              {"esearchresult":{"count":"3267","idlist":["41000001","41000002","41000003"],"translationset":[],"querytranslation":"\"heart failure\"[MeSH Terms] AND \"machine learning\"[MeSH Terms]"}}
                        # count recorded (case a); ids and reading by hand
esearch_skipped         {"esearchresult":{"count":"154074","idlist":[],"translationset":[],"querytranslation":"\"asthma\"[MeSH Terms]",
                         "warninglist":{"phrasesignored":[],"quotedphrasesnotfound":["\"zqxv flurbonic cardiopathy\"[tiab]","\"Heart Failurez\"[mh]"],"outputmessages":[]}}}      # case b
esearch_nothing         {"esearchresult":{"count":"0","idlist":[],"translationset":[],"querytranslation":"zzqqxxnotaword AND \"purple zebra telemetry syndrome\" AND diabetes[badtag] AND (asthma",
                         "errorlist":{"phrasesnotfound":["zzqqxxnotaword"],"fieldsnotfound":[]},
                         "warninglist":{"quotedphrasesnotfound":["\"purple zebra telemetry syndrome\""],"outputmessages":["(","No items found."]}}}                 # case c
esearch_short_wildcard  {"esearchresult":{"count":"1","idlist":[],"translationset":[],"querytranslation":"\"hea\"[Title/Abstract] OR \"heart fail*\"[Title/Abstract] OR \"heart attack\"[Title/Abstract:~2]"}}
                        # case e, no warning at all; count by hand
esearch_error           {"esearchresult":{"ERROR":"Search Backend failed: Exception:\n'retstart' cannot be larger than 9998. For PubMed, ESearch can only retrieve the first 9,999 records matching the query."}}
rate_limited            {"error":"API rate limit exceeded","count":"11"}                                  # from NCBI's page, not reproduced
```
- [ ] **Step 1: Write the failing tests.**
  - Client: `test_esearch_posts_the_query` (method POST; no query string in the URL; form body has `db`, `retmode=json`, `term`, `retmax`, `tool`, `email`); `test_esearch_reads_count_ids_and_reading` (`esearch_ok`: 3267 and the three ids; `esearch_skipped` and `esearch_short_wildcard`: the reading as quoted above, and nothing skipped in the second); `test_esearch_lists_what_was_skipped` (`esearch_skipped`: both dropped clauses; `esearch_nothing`: `zzqqxxnotaword` and the quoted phrase, count 0); `test_esearch_error_body_fails_without_its_text` (`esearch_error`: `PubMedFetchError` whose text and `repr` do not have the body's words); `test_esearch_retries_the_rate_limit_body` (HTTP 200 or 429 with `rate_limited`, then `esearch_ok`: 2 requests); `test_esearch_gives_up_after_max_attempts` (timeout, `max_attempts=2`: 2 requests, one sleep of 1 s); `test_esearch_refuses_a_malformed_answer` (HTML, `{}`, a count that is no number); `test_redirects_are_not_followed` (302: `PubMedFetchError`, 1 request).
  - `test_efetch_sends_etiquette_and_ids`: now a POST with ids and email in the body and none in the URL. The other `efetch` tests stay. The three handlers of `test_pubmed_import.py` named above read `parse_qs(request.content.decode())["id"][0].split(",")`; their tests keep their assertions.
  - Log of a failed fetch: `test_ncbi_failure_fails_its_batch_and_continues` (`test_pubmed_import.py:238`) and `test_three_consecutive_failed_batches_fail_the_run` (`:409`) assert `error_type == "PubMedFetchError"` and no `exc_info`, in place of `exc_info is True`. The parse failure at `:267` keeps its assertion.
  - Gate: replace the four Redis-gate unit tests by `test_redis_gate_sets_the_lock_and_never_releases_it` (key `pubmed:efetch`, timeout 0.34), `test_busy_redis_gate_is_retried_then_fails_the_fetch`, `test_an_unreachable_redis_counts_as_a_busy_gate`.
  - Real Redis: the present test on `wait()`; `test_a_slow_request_does_not_delay_the_next_start` (the first request sleeps 2 s; the second starts 0.33 to 1.0 s after it); `test_the_gate_waits_for_a_lock_the_old_code_holds` (another lock on the key, released after 0.5 s: `wait()` returns after that).
  - Privacy: with `configure_logging()` at INFO and at DEBUG and the marker `zz-marker-query`, run `esearch` over 200, 429, timeout and `esearch_error`: the marker is in no stdlib record, no structlog line, no exported span; `httpx` and `httpcore` write nothing below WARNING. The same for `efetch` with the marker as email.
- [ ] **Step 2: Run red.** `cd "$WT/backend" && uv run pytest tests/unit/test_pubmed_client.py tests/unit/test_pubmed_log_privacy.py -q; pg uv run pytest tests/integration/test_pubmed_import.py -q` → FAIL (`esearch` does not exist; no `id` in the body; `exc_info` in the logs).
- [ ] **Step 3: Implement.** One private `_post(url, data) -> httpx.Response` holds gate, client (`follow_redirects=False`), retries and backoff; `esearch` and `efetch` parse its answer. A body with a top-level `error` is retried like a 429; a body with `esearchresult.ERROR` is not. `skipped` joins `errorlist.phrasesnotfound`, `errorlist.fieldsnotfound`, `warninglist.quotedphrasesnotfound` and `warninglist.phrasesignored`; both lists may be absent.
  `RedisIntervalGate.wait` takes `redis.lock(GATE_LOCK_KEY, timeout=MIN_REQUEST_INTERVAL_S, blocking_timeout=...)` and lets it expire: nothing is released and a crash holds nothing. The key keeps its name, so an old container and a new one share it during a deploy. `RedisError` becomes `GateBusyError`. `slot`, `lock_timeout_s` and the gate's `clock` and `sleep` go. The worker's call, `RedisIntervalGate(redis)` in `import_tasks.py`, stays as it is.
  In `configure_logging`, after the SDK loop: `for noisy in ("httpx", "httpcore"): logging.getLogger(noisy).setLevel(logging.WARNING)`, in every mode. In `run_import` the two warnings of a failed fetch log `error_type=type(exc).__name__` in place of `exc_info=True`.
- [ ] **Step 4: Run green, gates, commit.** `cd "$WT/backend" && uv run pytest tests/unit/test_pubmed_client.py tests/unit/test_pubmed_log_privacy.py tests/unit/test_pubmed_import_unit.py -q && pg uv run pytest tests/integration/test_pubmed_gate_redis.py tests/integration/test_pubmed_import.py -q` → all pass. Backend gates; vulture will name `esearch`, `MAX_SEARCH_RECORDS` and perhaps fields of `PubMedSearch`, because their first caller in `app/` arrives in Task 2. That is the only finding allowed here: do not baseline it, and Task 2 ends with none. **Commit** `feat(search): PubMed client searches by POST and the gate spaces starts only`.

### Task 2: Check a query, quotas per person, and `preview_search` (S3, S9, S10, backend)
**Files:**
- Create: `backend/app/services/search/query_warnings.py`, `backend/app/services/search/quotas.py`, `backend/app/services/search/preview.py`, `backend/app/schemas/pubmed_search.py`, `backend/app/api/v1/endpoints/pubmed_searches.py`, `backend/app/api/deps/pubmed.py`, `docs/reference/search-preview.md`
- Modify: `backend/app/api/v1/router.py`, `backend/app/services/pubmed_import_service.py` (message of `NcbiEmailMissingError`), `backend/AGENTS.md`, `docs/README.md`, the generated API types
- Test: create `backend/tests/unit/test_query_warnings.py`, `backend/tests/unit/test_search_quotas.py`, `backend/tests/integration/test_preview_search.py`, `backend/tests/unit/test_search_route_limits.py`, `backend/tests/unit/test_pubmed_searches_endpoint_unit.py`; modify `backend/tests/unit/test_pubmed_import_unit.py`, `backend/tests/integration/test_pubmed_gate_redis.py`

**Interfaces:**
- Consumes: `PubMedClient(max_attempts=)`, `.esearch(query, limit=)`, `PubMedSearch`, `RedisIntervalGate`, `MAX_SEARCH_RECORDS` (Task 1); `hit_shared(limit, *keys) -> bool`, `retry_after(limit, *keys) -> int`; `RateLimitError(message, retry_after)`, `ExternalServiceError(service, message)`; SQL `public.is_project_member`, `public.is_project_reviewer`.
- Produces:
```python
# query_warnings.py (pure)
def query_warnings(query: str) -> list[QueryWarning]: ...
# quotas.py
CHECKS = parse("30/minute")                                                   # RUNS arrives with its caller, Task 3
def spend(quota: RateLimitItem, name: str, user_id: UUID) -> None: ...        # 429 with retry_after
# preview.py
async def ensure_can_search(db: AsyncSession, project_id: UUID, user_id: UUID) -> None: ...   # 404, then 403
OpenPubMed = Callable[[], AbstractAsyncContextManager[PubMedClient]]
@asynccontextmanager
async def web_pubmed_client() -> AsyncIterator[PubMedClient]: ...             # the only builder in the web process; 503 without NCBI_EMAIL
async def preview_search(
    db: AsyncSession, query: str, sources: Sequence[SearchSource], limit: int,
    *, project_id: UUID, user_id: UUID, open_client: OpenPubMed = web_pubmed_client,
) -> list[SourcePreview]: ...
# api/deps/pubmed.py: the one dependency of every route that calls PubMed
def pubmed_opener() -> OpenPubMed: ...                                        # returns web_pubmed_client
# schemas/pubmed_search.py
class PubmedQuery(KnownKeysOnly):     query_text: QueryText        # the present _Query of search_run.py, made public
class QueryWarning(BaseModel):
    code: Literal["SHORT_WILDCARD", "UNBALANCED_QUOTES", "UNBALANCED_BRACKETS", "OPERATOR_IN_PHRASE"]
    text: str | None                  # the term; null for quotes and brackets
class SourcePreview(BaseModel):
    source: SearchSource
    status: Literal["ok", "failed", "not_available"]
    count: int | None; record_ids: list[str]; reading: str | None; skipped: list[str]; warnings: list[QueryWarning]
class PubmedCheckRead(BaseModel):
    count: int; reading: str; skipped: list[str]; warnings: list[QueryWarning]; limit: int   # limit: 9,999
```

`POST /api/v1/projects/{project_id}/searches/pubmed/check`, body `PubmedQuery` → 200 `ApiResponse[PubmedCheckRead]`:

| Status, code | When | Message |
|---|---|---|
| 404, 403 | not a member; no reviewer role | "Project not found"; "Reviewer role required" |
| 422 `VALIDATION_ERROR` | blank, over 50,000 characters, NUL, extra field | the framework's |
| 429 `RATE_LIMIT_EXCEEDED` | over 30 checks a minute | "Too many PubMed checks. Try again in a minute." |
| 502 `EXTERNAL_SERVICE_ERROR` | PubMed did not answer, or answered with an error | "PubMed: did not answer. Nothing was saved." |
| 503 `NCBI_EMAIL_NOT_CONFIGURED` | no `NCBI_EMAIL` | "PubMed is not configured on this server." |

- [ ] **Step 1: Write the failing tests.**
  - `test_query_warnings`, one table: `hea*[tiab]` → `SHORT_WILDCARD` "hea*"; `hear*`, `"heart fa*"[tiab]`, `organi*ation*` → none (PubMed counts the characters of the term before the first `*`); `"heart failure[tiab] AND asthma` → `UNBALANCED_QUOTES` only; `(asthma[mh] AND x` , `asthma)` and `asthma[mh` → `UNBALANCED_BRACKETS`; a bracket inside quotes → none; `"asthma AND children"[tiab]` → `OPERATOR_IN_PHRASE`; `"sand and gravel"`, `"supply and demand"` in lower case → none; the prototype's readmission query → none; 50,000 characters of `(` finish in under 1 s.
  - Quotas: `test_two_tokens_of_one_person_share_the_quota` (30 requests, half with each token, then the 31st → 429 with `details.retry_after` at least 1); another person still passes.
  - `test_preview_search.py` (stub client through `open_client`): `test_each_source_answers_alone` (`["pubmed", "embase"]` → two entries in that order, `embase` `not_available`, no total anywhere); `test_limit_bounds_the_ids_not_the_count` (`limit=5` of 3267 → 5 ids; 0 → none; 101 and -1 → `ValueError`); `test_it_leaves_the_callers_session_alone` (the caller holds an uncommitted row: after the call another session does not see it, the caller's transaction is the same one, and its rollback removes the row; row counts of `search_runs` and `article_sync_runs` do not move); `test_no_connection_waits_on_pubmed` (inside the stubbed call the caller's session, unused before, is not in a transaction and the role's session is closed); `test_a_viewer_is_refused` (403, no client call, no quota spent) and a non-member 404; `test_pubmed_down_is_said_for_its_source` (`failed`, the list still returns); `test_a_repeated_source_costs_one_check`; `test_without_ncbi_email_it_is_503`.
  - Endpoint: every row of the table; a query with the skipped phrase of `esearch_skipped` returns it; the marker query is in no log for 200, 422, 429, 502 and 503. Route tests set `app.dependency_overrides[pubmed_opener]` to an opener whose client has an `httpx.MockTransport`; none patches a module.
  - The web process: `test_the_web_client_is_bounded_and_shares_the_gate` (enter `web_pubmed_client()`: its gate is a `RedisIntervalGate`, `max_attempts` 2, timeout 10 s; after the exit its Redis is closed) and, on a real Redis in `test_pubmed_gate_redis.py`, `test_the_web_process_and_the_worker_share_one_gate` (a request of `web_pubmed_client()` with a mocked transport and one of a worker's `RedisIntervalGate` start at least 0.33 s apart).
  - `test_every_search_route_has_a_limit`: for every route of `search_runs.router` and `pubmed_searches.router`, `limiter._route_limits[f"{endpoint.__module__}.{endpoint.__name__}"]` is not empty, and the test fails with the name of the route that has none. `test_the_check_limit_is_above_the_quota`: 60 against `CHECKS`.
  - Handler: `test_pubmed_searches_endpoint_unit.py` calls the coroutine through `__wrapped__`, as `test_search_runs_endpoint_unit.py` does, because lines driven through ASGITransport register no coverage: the answer, and `failed` turned into the 502.
- [ ] **Step 2: Run red.** `cd "$WT/backend" && uv run pytest tests/unit/test_query_warnings.py tests/unit/test_search_quotas.py tests/unit/test_search_route_limits.py tests/unit/test_pubmed_searches_endpoint_unit.py -q; pg uv run pytest tests/integration/test_preview_search.py tests/integration/test_pubmed_gate_redis.py -q` → FAIL (modules not found).
- [ ] **Step 3: Implement.** Order inside `preview_search`: role, `NCBI_EMAIL` (entering `open_client()` builds the client and sends nothing), quota, then the calls. The role is read in a short session of its own, `async with AsyncSession(bind=db.bind) as own: await ensure_can_search(own, ...)`, closed before PubMed is called; the quota lives in the limiter's storage; so the caller's session is never used, committed or rolled back. `web_pubmed_client` uses `Redis.from_url(settings.REDIS_URL)`, `RedisIntervalGate(redis, blocking_timeout_s=5)`, `timeout_s=10`, `max_attempts=2`, and closes Redis. The quota key is `("search", name, str(user_id))`. The endpoint takes `open_client: OpenPubMed = Depends(pubmed_opener)`, an opener and not a client, so that a missing `NCBI_EMAIL` is told only after 404 and 403. It calls `preview_search(db, query, ["pubmed"], 0, ..., open_client=open_client)` and turns `failed` into the 502; the route also has `@limiter.limit("60/minute")`. The quota of 60 term counts a minute arrives with its first caller, slice `builder`. One quoted phrase counts as an operator phrase only with `AND`, `OR` or `NOT` in capitals.
  `docs/reference/search-preview.md` (frontmatter `status: stable`) says: the signature; that it takes the person and checks the role itself; read-only; that it **never commits, flushes or rolls back the caller's session**: the role is read in a session of its own, so a membership the caller has not committed is not seen, and the quota is not in the database; that a transaction the caller has open stays open while PubMed answers (up to about 30 s), so call it with none open; one entry per source in the order asked, never a sum, because one record can be in several sources; `limit` 0 to 100 bounds `record_ids` only; which sources answer today; the errors raised (404, 403, 429, 503) against those told per source; that the text is sent to PubMed and must not be logged. Add its row to `docs/README.md` beside "Protocol facts", and to `backend/AGENTS.md`, below "Reading the protocol from another module", one bullet: **Counting a query in a source** → `search.preview.preview_search` (`docs/reference/search-preview.md`); it checks the reviewer role and the person's quota itself, and never commits the caller's session.
- [ ] **Step 4: Run green, gates, commit.** (the commands of Step 2, plus `uv run pytest tests/unit/test_pubmed_import_unit.py -q`) → all pass. `cd "$WT" && npm run generate:api-types && bash scripts/docs/check-frontmatter.sh`. Backend gates, vulture with no finding. **Commit** `feat(search): check a PubMed query and expose preview_search`.

### Task 3: Run a PubMed search, and retry it (S4, S10, S11, backend)
**Files:**
- Create: `backend/app/services/search/pubmed_run.py`
- Modify: `backend/app/services/search/quotas.py` (`RUNS`), `backend/app/schemas/pubmed_search.py`, `backend/app/schemas/common.py` (one code), `backend/app/api/v1/endpoints/pubmed_searches.py`, `backend/app/api/v1/endpoints/pubmed_import.py` (`enqueue_import`), `backend/app/services/pubmed_import_service.py` (`ensure_import_can_start`, public `is_stale`), the generated API types
- Test: create `backend/tests/integration/test_pubmed_search_run.py`; modify `backend/tests/unit/test_pubmed_searches_endpoint_unit.py`, `backend/tests/unit/test_search_quotas.py`, `backend/tests/unit/test_search_route_limits.py`. `test_pubmed_import.py` and `test_pubmed_import_unit.py` patch `pubmed_import.import_pubmed_task`, where the enqueue helper stays: they pass unchanged, `test_failed_enqueue_marks_the_run_failed` (503 for an import by PMID) included

**Interfaces:**
- Consumes: `ensure_can_search`, `OpenPubMed`, `web_pubmed_client`, `pubmed_opener`, `spend`, `query_warnings`, `PubmedQuery` (Task 2); `PubMedClient.esearch`; `owned_search_run(db, project_id, search_run_id, for_update=True)`; `take_advisory_xact_lock(db, project_id, PUBMED_IMPORT_LOCK)`; `ArticleSyncRunRepository.create_run(..., search_run_id=)`; `PubmedImportService.mark_failed`; `import_pubmed_task`.
- Produces:
```python
ApiErrorCode.SEARCH_TOO_LARGE = "SEARCH_TOO_LARGE"
RUNS = parse("5/minute")                                                      # quotas.py; runs and retries together
class PubmedSearchStarted(BaseModel):
    search_id: UUID; sync_run_id: UUID | None; count: int                     # null: zero results, nothing to import
    import_status: Literal["pending", "failed"] | None                        # failed: saved, but not queued; null with sync_run_id
@dataclass(frozen=True)
class QueuedImport:  search_id: UUID; sync_run_id: UUID | None; count: int; pmids: list[str]
async def run_pubmed_search(db, *, project_id: UUID, user_id: UUID, query: str, open_client: OpenPubMed = web_pubmed_client) -> QueuedImport
async def retry_pubmed_search(db, *, project_id: UUID, user_id: UUID, search_run_id: UUID) -> QueuedImport
def outstanding_ids(found_ids: Sequence[str], answered: Set[str]) -> list[str]
# pubmed_import.py (endpoint module), used by both routers
async def enqueue_import(db, *, project_id: UUID, sync_run_id: UUID, pmids: list[str], trace_id: str | None) -> bool   # False: the run is now failed, committed
```

| Route | Answers |
|---|---|
| `POST /projects/{project_id}/searches/pubmed`, body `PubmedQuery` | 202 `PubmedSearchStarted`; 404, 403, 422, 429 ("Too many PubMed searches. Try again in a minute."), 502, 503 as in the check, 503 `SERVICE_UNAVAILABLE` when the queue probe fails, before anything is written; 422 `SEARCH_TOO_LARGE`. 30/minute |
| `POST /projects/{project_id}/searches/{search_run_id}/import`, no body | 202 `PubmedSearchStarted`; 404; 403; 429; 503; 422 "This search was withdrawn", "This search was not run in prumo"; 409 `CONFLICT` "This search is still importing", "Every record of this search has been asked for". 30/minute |

**After the commit both routes answer 202.** When the job cannot be queued, `import_status` is `failed`: the search stays, its run is failed, and *Try again* is offered on its row. A 503 therefore always means that nothing was written.

`SEARCH_TOO_LARGE`: message "PubMed found 12,345 records and prumo can bring in 9,999 per search. Split it by publication date and run each part.", `details = {"count": 12345, "limit": 9999}`.

- [ ] **Step 1: Write the failing tests** (`session_factory`, stub client, `import_pubmed_task.delay` patched; the import itself is run with `PubmedImportService.run_import`).
  - `test_a_run_stores_the_search_and_queues_its_ids`: one row with `source='pubmed'`, `query_origin='run_here'`, `query_text` byte for byte, `reported_count`, `found_ids`, `source_detail == {"reading", "skipped", "warnings"}`, `searched_on` the day the client sends, else the UTC date; one `pending` run linked to it; `delay` gets the ids after the commit.
  - `test_ten_thousand_is_refused_and_writes_nothing` (10,000 → 422 with the count, no row in either table, no `delay`); 9,999 passes.
  - `test_a_short_id_list_is_refused_and_writes_nothing` (count 300, 200 ids → 502).
  - `test_zero_results_are_logged_without_an_import`: `reported_count` 0, no sync run, `sync_run_id` null, no `delay`.
  - `test_nothing_is_written_when_pubmed_is_down`, `..._when_the_queue_is_down` (no esearch either), `..._without_ncbi_email`.
  - `test_ncbi_fails_in_the_middle_then_retry_brings_all`: 1,000 ids; batches 3 to 5 fail → run `failed`, `NCBI_UNAVAILABLE`; retry → a second run on the same search with 600 ids; after it 1,000 articles, `reported_count` 1,000, `identified_by_source` gives PubMed 1,000 and `records_not_found` 0.
  - `test_a_retry_does_not_bring_back_a_deleted_article`; `test_an_id_pubmed_never_returned_is_not_asked_again` (`not_found` counts as answered, `failed` does not); `test_two_retries_at_once_make_one_import` (two sessions: one 202, one 409, one new run); a stalled run (older than one hour) is marked `IMPORT_STALE` and the retry goes on; a live one → 409.
  - `test_running_again_is_a_new_search_and_adds_only_new_records`: the same query twice, the second with 2 more ids → two searches, 2 more articles, identified equals the distinct ids.
  - `test_a_failed_enqueue_is_a_success_that_says_so`, once for the run route and once for the retry route (`delay` raises): 202, `import_status` `failed`, one search, its new run `failed` in the database, and a retry after it brings the records in; a queue that works gives `pending`.
  - `test_runs_and_retries_share_one_quota`: five by one person, mixed and with two tokens, then the sixth of each route → 429 with `details.retry_after`, no esearch, no row, no `delay`; another person still passes; checks have their own budget. `test_a_refused_person_costs_nothing`: viewer and non-member on both routes → no client call, no quota spent. `test_the_run_limits_are_above_the_quota`: 30 against `RUNS`.
  - `test_the_retry_locks_the_run_before_the_search`: among the statements with `FOR UPDATE`, the one on `article_sync_runs` comes before the one on `search_runs`.
  - Handlers, called directly in `test_pubmed_searches_endpoint_unit.py`: run and retry, each with a queued import, a failed enqueue and, for the run, zero results.
  - `test_a_search_run_here_cannot_be_corrected` through the PATCH route (422); role table: viewer 403, non-member 404, foreign search 404, another reviewer may retry; forged `source_detail`, `found_ids`, `query_origin` in the body → 422; no marker in the logs for any answer.
- [ ] **Step 2: Run red.** `cd "$WT/backend" && uv run pytest tests/unit/test_pubmed_searches_endpoint_unit.py tests/unit/test_search_quotas.py tests/unit/test_search_route_limits.py -q; pg uv run pytest tests/integration/test_pubmed_search_run.py -q` → FAIL.
- [ ] **Step 3: Implement.** `run_pubmed_search`: role; `ensure_import_can_start()` (email, then queue: the two checks `PubmedImportService.start` has now, moved out and shared); `spend(RUNS, "run", user_id)`; `await db.commit()`; `esearch(query, limit=MAX_SEARCH_RECORDS)`; count above the limit → `SEARCH_TOO_LARGE`; `len(set(ids)) != count` → 502; then advisory lock, `SearchRun`, `create_run`, commit. `retry_pubmed_search`: role, email and queue, quota, advisory lock, `owned_search_run` **without** `for_update` for the 404 and the two 422 (every writer of a search row holds the advisory lock, so what it reads stays true), then the search's latest run locked with `run_in_project(..., for_update=True)` (`is_stale` → `mark_failed(..., "IMPORT_STALE")`; live → 409), then `owned_search_run(for_update=True)`, outstanding ids, new run, commit. "Answered" is a PMID with an event of any status but `failed` in a run of the search. Neither returns or logs the text. `enqueue_import` holds the present `delay` / `mark_failed` / commit block of `import_pubmed` and returns False in place of raising; `import_pubmed` calls it and raises its 503 on False, as today; run and retry put the answer in `import_status`. Both routes have `@limiter.limit("30/minute")` and take `request: Request`; the run takes `Depends(pubmed_opener)`. `pubmed_run.py` imports `pubmed_import_service`, as `corrections.py` does; the reverse import does not exist.
- [ ] **Step 4: Run green, gates, commit.** The unit command of Step 2, then `cd "$WT/backend" && uv run pytest tests/unit/test_pubmed_import_unit.py -q && pg uv run pytest tests/integration/test_pubmed_search_run.py tests/integration/test_pubmed_import.py tests/integration/test_search_corrections.py tests/integration/test_import_role_gates.py -q` → all pass. `cd "$WT" && npm run generate:api-types`. Backend gates. **Commit** `feat(search): run a pasted PubMed query and retry its import`.

### Task 4: Log a search, and list them with what is imported (S5, S6, S7, S10, backend)
**Files:**
- Create: `backend/app/services/search/log.py`, `backend/app/services/search/listing.py`
- Modify: `backend/app/schemas/search_run.py`, `backend/app/services/search/runs.py` (`search_for_import`, `_joined`), `backend/app/services/search/identified.py` (`FOUND_STATUSES`), `backend/app/services/search/corrections.py` (refused counts), `backend/app/api/v1/endpoints/search_runs.py`, the generated API types
- Test: create `backend/tests/integration/test_search_log.py`, `backend/tests/integration/test_search_listing.py`; modify `backend/tests/unit/test_import_search_schema.py`, `backend/tests/unit/test_search_runs_endpoint_unit.py`, `backend/tests/integration/test_search_corrections.py`

**Interfaces:**
- Consumes: `kind_of`, `owned_search_run`, `RUN_FILE_SHA256`, `RUN_FILE_NAME`, `profile_names(db, ids)`, `is_stale`, `outstanding_ids` (Task 3), `is_project_manager`, `is_project_reviewer`, `tests/integration/helpers/search_events.py`.
- Produces:
```python
class ImportSearch: + reported_count: int | None = None     # 1 to 2,147,483,647; refused with id, as every field but source
class SearchLog(KnownKeysOnly):                             # a search that brings no records
    source: SearchSource; source_label: Label | None = None; kind: SearchKind | None = None
    searched_on: SearchedOn; query_text: QueryText | None = None
    reported_count: int | None = None; not_imported_reason: Note | None = None
    # exactly one: reported_count == 0, or not_imported_reason (then reported_count is null or at least 1)
class SearchFileRead(BaseModel):
    file_name: str | None; imported: int; refused: int; complete: bool; last_import: datetime
class SearchImportRead(BaseModel):                          # only for a search run here
    sync_run_id: UUID; status: ImportRunStatus; error_code: ImportRunErrorCode | None; done: int; total: int
    can_retry: bool                                         # THIS person may press Try again: false for a viewer
class SearchRow(SearchRunRef):
    kind: SearchKind; platform: str | None; query_text: str | None; query_origin: QueryOrigin; limits_note: str | None
    reported_count: int | None; not_imported_reason: str | None
    reading: str | None; skipped: list[str]
    imported: int; refused: int; files: list[SearchFileRead]; import_run: SearchImportRead | None
    not_found_count: int; not_found: list[str]              # PMIDs PubMed did not return; the first 200
    created_at: datetime; created_by_name: str | None; corrected_at: datetime | None
    withdrawn_at: datetime | None; withdrawn_by_name: str | None
    can_change: bool                                        # creator or manager, still a reviewer, not withdrawn
class SearchListRead(BaseModel):
    searches: list[SearchRow]                               # newest first
    can_review: bool                                        # THIS person may paste, log, run again and add files
async def log_search(db, *, project_id: UUID, user_id: UUID, body: SearchLog) -> SearchRunRead
async def list_searches(db, *, project_id: UUID, user_id: UUID, can_review: bool, is_manager: bool) -> SearchListRead
```

`GET /projects/{project_id}/searches` → 200 for every member, 404 for others, 120/minute. `POST /projects/{project_id}/searches`, body `SearchLog` → 201 `SearchRunRead`; 404, 403, 422; 60/minute.

**A corrected count keeps the rule of the log.** `PATCH .../searches/{id}` answers 422 with `field` `reported_count` when the new count would leave a search with neither records, zero results nor a reason ("This search has no records. Its count must be 0, or withdraw it and log it again with a reason."), and when it would put 0 beside a reason ("This search says why its records are not imported, so its count cannot be 0."). The reason is not correctable, so only a new `reported_count` can break the rule: other fields are not checked. "Records" means an event with a status of `FOUND_STATUSES`, so a deleted article still counts.

- [ ] **Step 1: Write the failing tests.**
  - `test_a_logged_search_needs_zero_results_or_a_reason`: neither, both, a reason with count 0, count 5 without a reason → 422; `reported_count: 0` → 201; a reason with 37 or without a count → 201. `pasted` with text, `not_recorded` without. `other` needs name and kind; a known source refuses them. `run_here`, `created_by`, `found_ids`, `withdrawn_at` → 422.
  - `test_the_first_batch_carries_the_count` (RIS route with `search.reported_count: 812` → stored); an old body without it works; `id` with `reported_count` → 422.
  - `test_a_search_logged_without_records_takes_no_file`: joining one with a reason → 422 "This search was logged without its records. Withdraw it and log it again with its file.", field `search.id`; one with zero results accepts the file.
  - Listing: `test_imported_is_received_minus_refused_over_distinct_files`: files of 500 (2 refused) and 312 → imported 810, refused 2, two files; the 500 file imported again → the same; a file stopped at 300 of 500 → 300 and `complete` false; `test_a_deleted_article_still_counts_as_imported`; `test_a_repeated_record_of_a_file_counts_as_received`; `test_more_than_the_site_showed` (count 800, 812 in → 812).
  - A search run here: `done` and `total` during the import, `can_retry` after a failure, after a failed enqueue and when ids failed in a completed run; false while live, when withdrawn, when every id was answered, and always for a viewer; `not_found` lists the ids; a run older than one hour reads `failed`, `IMPORT_STALE`. A PMID import and a Zotero one count distinct records with a found status, over all runs of the search.
  - `test_the_list_reads_the_same_for_every_role` but `can_review`, `can_retry` and `can_change`. `test_a_viewer_may_do_nothing`: over a failed run made here, a logged search and one the viewer created as a reviewer, the three flags are false, and POST log, POST run, POST retry, PATCH and withdraw answer 403. `can_change`: creator true, manager true, another reviewer false, a creator who is a viewer now false; withdrawn false, with who and when. A non-member gets 404; another project's searches never appear. `test_the_list_makes_a_fixed_number_of_statements` (1 and 30 searches: the same number). `found_ids` is not loaded.
  - `test_prisma_does_not_move_for_a_search_without_records`: `prisma_counts` is equal before and after logging one of each kind.
  - `test_a_count_that_breaks_the_rule_is_refused`, in `test_search_corrections.py`: 0 results → 37, → null; a reason with 37 → 0; each 422 on `reported_count`, no history entry. Allowed: a reason with 37 → 40 or null; 0 → 37 once a file brought records, also after their articles were deleted; any other field of a search without records. The present `test_every_field_keeps_its_old_value` (`:502`, 7 → null on a search with no record) gets one record first, with `add_run` and `add_event`.
  - Handlers, called directly in `test_search_runs_endpoint_unit.py`: the list for a member (who may review and manage reaches the service) and a non-member (404); the log for a reviewer (201 body), a viewer (403) and a non-member (404).
  - No marker in the logs for 201 and 422.
- [ ] **Step 2: Run red.** `cd "$WT/backend" && pg uv run pytest tests/integration/test_search_log.py tests/integration/test_search_listing.py tests/integration/test_search_corrections.py -q; uv run pytest tests/unit/test_search_runs_endpoint_unit.py -q` → FAIL.
- [ ] **Step 3: Implement.** `log_search` takes the advisory lock, inserts, commits. `listing.py` reads searches (with `defer(SearchRun.found_ids)`), then one grouped statement for files, one for record-based channels, one for not-found ids, one for latest runs, one for names. For a file: rows of one `RUN_FILE_SHA256` are one file, by its run with the most rows read (`persisted + updated + skipped + failed`), the newest on a tie; imported = `persisted + updated + skipped`. For a run without a file: distinct `coalesce(event_payload->>'pmid', source_record_id, zotero_item_key)` with a found status. `can_retry` needs the number of outstanding ids: count in SQL over `jsonb_array_elements_text(found_ids)`, only for `run_here` rows; it is `can_review and ...`, as `can_change`. In `correct_search` the count is checked after `_merged` and before anything is set.
  `FOUND_STATUSES` is a tuple in `identified.py`, printed into its SQL text, so the statement and its plan do not change; `listing.py` imports it. `_Label`, `_Query`, `_Note` and `_SearchedOn` lose the underscore because a second module uses them.
- [ ] **Step 4: Run green, gates, commit.** `cd "$WT/backend" && pg uv run pytest tests/integration/test_search_log.py tests/integration/test_search_listing.py tests/integration/test_search_corrections.py tests/integration/test_identified_by_source.py tests/integration/test_ris_search.py tests/integration/test_import_search_channels.py tests/integration/test_prisma_counts.py tests/unit/test_import_search_schema.py tests/unit/test_search_runs_endpoint_unit.py tests/unit/test_search_route_limits.py -q` → all pass. `cd "$WT" && npm run generate:api-types`. Backend gates. **Commit** `feat(search): log a search and list what each one brought in`.

### Task 5: Methods facts name the searches without records (S5, backend)
**Files:**
- Modify: `backend/app/schemas/reporting_methods.py`, `backend/app/services/reporting_methods_service.py`, `backend/app/services/search/listing.py`, the generated API types
- Test: `backend/tests/integration/test_reporting_methods.py`

**Interfaces:**
- Consumes: `FOUND_STATUSES`, `SearchRunRef` (Task 4), `add_search`, `add_run`, `add_event`, `withdraw_search` of the test helpers.
- Produces:
```python
class MethodsSearchWithoutRecords(BaseModel):
    source: SearchSource; label: str | None; searched_on: date; reported_count: int | None; reason: str | None
MethodsFactsRead: + searches_without_records: list[MethodsSearchWithoutRecords]   # by date, then id
async def searches_without_records(db: AsyncSession, project_id: UUID) -> list[MethodsSearchWithoutRecords]
```

A search is listed when it is live, no event of its runs has a found status, and it has `reported_count = 0` or a reason.

- [ ] **Step 1: Write the failing tests.** `test_searches_without_records_are_named_not_counted`: Embase with 3 records, ICTRP with a reason and 37, LILACS with 0, a PubMed run here with 0 → three entries, `sources` has Embase only, and `counts` equals the counts before the three were logged. `test_their_dates_do_not_reach_a_source_with_records`: Embase searched in March with records and in May with 0 → `last_searched_on` of Embase stays in March. Withdrawn, failed before its first record, and zero results with a file that came later → not listed. Another project's → not listed. `test_empty_project_has_empty_facts` gains the empty list.
- [ ] **Step 2: Run red.** `cd "$WT/backend" && pg uv run pytest tests/integration/test_reporting_methods.py -q` → FAIL (`searches_without_records`).
- [ ] **Step 3: Implement.** One statement with `NOT EXISTS`; `methods_facts` calls it once. The schema's docstring says these searches never enter a figure.
- [ ] **Step 4: Run green, gates, commit.** The command of Step 2 → all pass, `cd "$WT" && npm run generate:api-types`, backend gates. Then the backend once: `cd "$WT/backend" && pg uv run pytest tests -q` → all pass. Drop the private database. **Commit** `feat(reporting): methods facts name searches that brought no records`.

### Task 6: The PubMed dialog leaves the screening folder (S13, frontend)
**Files:**
- Move with `git mv`: `components/screening/PubMedImportDialog.tsx` → `components/articles/PubMedImportDialog.tsx`; its test → `components/articles/__tests__/`; `hooks/screening/usePubmedImport.ts` → `hooks/articles/usePubmedImport.ts` and its test; `lib/screening/pmidInput.ts` → `lib/search/pmidInput.ts` and its test (all under `frontend/`)
- Create: `frontend/services/pubmedImportService.ts`, `frontend/lib/copy/pubmedImport.ts`
- Modify: `frontend/services/screeningService.ts`, `frontend/lib/copy/screening.ts`, `frontend/lib/copy/index.ts`, `frontend/lib/screening/errors.ts`, `frontend/stores/pubmedImportRuns.ts`, `frontend/pages/ProjectView.tsx`, `frontend/test/pages/ProjectView.importDialogs.test.tsx`, `frontend/test/AuthContext.identityJobsReset.test.tsx`, `frontend/hooks/screening/__tests__/screeningQueries.remount.test.tsx`, `docs/reference/puraite-ux-review.md` (lines 97 and 103: the new paths of the moved hook and dialog)

**Interfaces:**
- Consumes: the present exports of these files.
- Produces: `pubmedImportService` with `dryRunPubmedImport`, `startPubmedImport`, `fetchImportRun` and the types `ImportRunRead`, `PubmedDryRunRead`, `PubmedImportStarted`, signatures as today; the copy namespace `pubmedImport`; and, beside the dialog's one tracked run, a SET of live search imports per project, so a second run or a retry never drops the first, and a search's import never shows up in the dialog:
```ts
// stores/pubmedImportRuns.ts: runs, track, settle and clear stay as they are, for the dialog
searchRuns: Record<string, readonly string[]>;                  // the live search imports of each project
trackSearch(projectId: string, runId: string): void;            // adds; the same id twice is one
settleSearch(projectId: string, runId: string): void;           // removes that id only
// hooks/articles/usePubmedImport.ts
export function useSearchImportTracker(projectId: string, onFinished: () => void): void;
```
- [ ] **Step 1: Write the failing tests.** Store and hook: `two search imports, the second ends first: both refresh the project` (track s1 and s2; s2 completes → `invalidateScreening` and `onFinished` once, s1 still polled; s1 ends → once more, and the set is empty); `a retried import is tracked like a run` (track s1, it fails and settles; track s2 → its end refreshes too); `a failed import refreshes too`; `a run that answers 404 leaves the set`; `a search's import does not appear in the dialog` (`useTrackedImportRunId(projectId)` is null); `a dialog run and a search run refresh the project once each`; another account drops both (`AuthContext.identityJobsReset.test.tsx`). The moved tests change their imports and mocks, not their assertions, with one exception: `explains a missing NCBI email` (`PubMedImportDialog.test.tsx:347`) expects the new text of Step 3, "PubMed is not configured on this server. Ask an administrator."
- [ ] **Step 2: Run red.** `cd "$WT" && npx vitest run frontend/components/articles frontend/hooks/articles frontend/lib/search frontend/test/AuthContext.identityJobsReset.test.tsx` → FAIL.
- [ ] **Step 3: Implement.** Copy keys that only the dialog and its hook read (`importTitle` to `importRunNotFound`, `err*` of the input and `dryRun*`; not `importOpen`, which the screening toolbar reads) move to `pubmedImport` with the same names and texts and leave `screening.ts`. `errNcbiEmailMissing` stays in `screening.ts`, where `screeningErrorMessage` reads it, and its text becomes "PubMed is not configured on this server. Ask an administrator."; the other texts of that function do not change. The query options of `useImportRun` become a function that `useSearchImportTracker` gives to `useQueries`, one entry per id of the set; when an entry ends, the hook settles that id, calls `invalidateScreening` and `onFinished`. `adoptOwner` empties `searchRuns` too. `ProjectView` mounts `useSearchImportTracker(projectId, refreshArticles)` beside `useImportRunTracker`. The query key `screeningKeys.importRun` stays: under that prefix every import refreshes it. Nothing is re-exported from the old paths.
- [ ] **Step 4: Run green, gates, commit.** `cd "$WT" && npx vitest run frontend/components frontend/hooks frontend/lib frontend/test` → all pass; `git grep -n "screening/PubMedImportDialog\|screening/usePubmedImport\|screening/pmidInput" -- frontend docs/reference` → no line. Frontend gates. **Commit** `refactor(imports): move the PubMed dialog out of screening`.

### Task 7: The Search section and its list (S1, S6, S11, frontend)
**Files:**
- Create: `frontend/components/search/SearchSection.tsx`, `SearchList.tsx`, `SearchListRow.tsx`, `SearchListSkeleton.tsx` (same folder), `frontend/lib/search/rowStatus.ts`, `frontend/hooks/search/useSearches.ts`, `frontend/services/searchService.ts`
- Modify: `frontend/lib/query-keys/screening.ts` (`searches`), `frontend/lib/copy/search.ts`, `frontend/lib/copy/layout.ts`, `frontend/pages/ProjectView.tsx` (one `case`), and **the shared sidebar file** `frontend/components/layout/sidebarConfig.ts`
- Test: `frontend/components/layout/sidebarConfig.test.ts`, `ProjectSidebar.test.tsx`, `MobileSidebar.test.tsx`, `frontend/lib/projectSection.test.ts`, `frontend/test/projectSectionNav.test.tsx`; create `frontend/lib/search/rowStatus.test.ts`, `frontend/test/components/SearchSection.test.tsx`

**Changes to the sidebar, all in `sidebarConfig.ts`** (tell the other two sessions; `AppShell.tsx`, `Topbar.tsx`, `sectionViews.ts`, `ProjectSidebar.tsx`, `MobileSidebar.tsx` and `useNavigationShortcuts.ts` do not change):
1. `SidebarTabId` gains `'search'`.
2. `sidebarSections`, group Review, first item: `{id: 'search', label: t('layout', 'navSearch'), icon: Search, shortcut: 'F'}` (`Search` of `lucide-react`; `F` is free, `S` opens the project switcher).
3. `tabIdToLabel.search`.
4. The comment that lists the taken letters gains `F`.

**Interfaces:**
- Consumes: `GET /projects/{id}/searches` → `SearchListRead` with `can_review` (Task 4); `ErrorState`; `searchSourceLabel(source, label?)`; `localToday()`; `formatCalendarDate`.
- Produces: `screeningKeys.searches(projectId)`, under `project(projectId)`, so every import, correction and withdrawal that refreshes screening, PRISMA and Methods refreshes the list; `fetchSearches(projectId): Promise<ErrorResult<SearchListRead>>`; `useSearches(projectId)`; `rowStatus(row: SearchRow): RowStatus`; `lastSearched(searchedOn: string, today: string): string`; `<SearchSection projectId />`, the place where Tasks 8 to 10 add their parts. Write controls depend on `can_review`, `can_retry` and `can_change` of the answer, never on `useProjectMemberRole`: until the list has loaded there is none.

- [ ] **Step 1: Write the failing tests.**
  - Navigation: Review is `search, articles, screening, ...`; the path is `?tab=search`; `G F` goes there and `G S` still opens the switcher; the phone drawer lists it and closes after it; `?tab=search` resolves to `search`; a bare project URL still resolves to `articles`; the breadcrumb says "Search".
  - `rowStatus`, one table: withdrawn; not imported with reason; zero results; queued; importing 1,200 of 4,310; stalled (`IMPORT_STALE`); failed; 500 of 812; 812 of 812; 830 when the site showed 812 (adds the note); no count given ("500 imported"); a file still incomplete; some records not returned.
  - `lastSearched`: the same day, 29 days, 1 month, 11 months, 14 months; a date after today → the plain date.
  - Section: skeleton rows while loading, then the rows in two groups, Databases and Registers, newest first, with source, date, count, status and "Show the query"; empty → "No search yet" (Tasks 8 and 9 add and test its two buttons); error → `ErrorState` whose retry refetches; `can_review` false → the rows, no write control and the line of copy; a withdrawn row is struck and says who and when; the "last searched" line is only on the newest live row of a source; the list refetches every 3 s while an import is pending or running and stops after; skipped phrases and unreturned PMIDs are inside the row's details.
- [ ] **Step 2: Run red.** `cd "$WT" && npx vitest run frontend/components/layout frontend/lib/projectSection.test.ts frontend/test/projectSectionNav.test.tsx frontend/lib/search frontend/test/components/SearchSection.test.tsx` → FAIL.
- [ ] **Step 3: Implement.** Follow `.claude/skills/frontend-ux/SKILL.md`: the header is the shell's (48 px, breadcrumb "Search"); no page title, no second bar, no view switcher while there is one view; page gutter `p-2`; rows 13px with one hairline between them; running text at most 36em; full page width. Under `sm` (`useIsNarrow`) a row is a card and its menu is always visible. Details are a disclosure in the row, not a side panel. Copy, in `search`:
```ts
groupDatabases: 'Databases', groupRegisters: 'Registers', emptyTitle: 'No search yet',
emptyBody: 'Every search is kept here with its date, its text and how many records came in.',
loadErrorTitle: 'Could not load the searches', loadErrorMessage: 'Check your connection and try again.',
readOnly: 'You can read the searches. Only reviewers and managers can add or change one.',
statusQueued: 'Waiting to import', statusImporting: 'Importing {{done}} of {{total}}',
statusStalled: 'The import stopped answering', statusFailed: 'The import stopped at {{done}} of {{total}}',
statusPart: '{{imported}} of {{count}} imported', statusAll: '{{imported}} imported',
statusMore: '{{imported}} imported, more than the {{count}} the site showed', statusZero: '0 results',
statusNotImported: 'Not imported: {{reason}}', statusRefused: '{{n}} records were refused', statusFileOpen: '{{file}} is not complete',
statusNotReturned: 'PubMed did not return {{n}} records', withdrawnBy: 'Withdrawn by {{name}} on {{date}}', someone: 'someone',
lastSearchedOn: 'Last searched on {{date}}', lastSearchedOne: 'Last searched 1 month ago', lastSearchedMonths: 'Last searched {{n}} months ago',
showQuery: 'Show the query', asRun: 'As run', readAs: 'PubMed read it as', skipped: 'PubMed skipped', noQuery: 'The query was not kept',
foundCount: '{{n}} found',
```
- [ ] **Step 4: Run green, gates, commit.** (the command of Step 2 → all pass), frontend gates. **Commit** `feat(search): Search section with the list of searches`.

### Task 8: Paste a PubMed query, check it, run it (S1, S3, S4, S11, S12, frontend)
**Files:**
- Create: `frontend/components/search/PastePubmedPanel.tsx`, `frontend/components/search/PubmedCheckResult.tsx`, `frontend/hooks/search/usePubmedSearch.ts`, `frontend/hooks/search/usePanelGuard.ts`, `frontend/lib/search/searchErrors.ts`
- Modify: `frontend/components/search/SearchSection.tsx`, `SearchListRow.tsx`, `frontend/services/searchService.ts`, `frontend/lib/copy/search.ts`
- Test: create `frontend/test/components/PastePubmedPanel.test.tsx`, `frontend/test/searchMutations.test.tsx`, `frontend/lib/search/searchErrors.test.ts`; modify `frontend/test/components/SearchSection.test.tsx`

**Interfaces:**
- Consumes: `POST .../searches/pubmed/check`, `POST .../searches/pubmed`, `POST .../searches/{id}/import` (Tasks 2 and 3); `PubmedSearchStarted.import_status` (Task 3); `can_review`, `can_retry` (Task 4); `usePubmedImportRuns.trackSearch(projectId, runId)` (Task 6); `invalidateScreening(queryClient, projectId)`; `useSetHeaderActions`; `useLeaveGuard(active, stays)`, `useGuardedNavigate()` and the global `LeaveGuardDialog`.
- Produces: `checkPubmedQuery`, `runPubmedQuery`, `retrySearchImport` in `searchService`; `useCheckPubmedQuery`, `useRunPubmedQuery`, `useRetrySearchImport`; `searchErrorMessage(error: unknown): string`; `isAnswerLost(error: unknown): boolean` (status 0 or 408, or a 5xx whose code is none of `EXTERNAL_SERVICE_ERROR`, `SERVICE_UNAVAILABLE`, `NCBI_EMAIL_NOT_CONFIGURED`); `usePanelGuard({panel, unsaved, discard}): {open(panel), close()}`, which Task 9 uses too. The section's URL parameter `searchPanel=paste` (Task 9 adds `log`) opens a panel; the query itself stays in component state, never in the URL.

- [ ] **Step 1: Write the failing tests.**
  - `the empty state and the header offer to paste a query`; opening it sets `searchPanel=paste`; Back closes it; a viewer with that URL sees the list and the read-only line, no form.
  - `a viewer gets no write button`: `can_review` false, a failed row with `can_retry` false and a PubMed row with text → no *Paste a PubMed query* in the header or the empty state, no *Try again*, no *Run again*; none either while the list loads.
  - `check shows the count, the reading and what was skipped`: 154,074 and the two skipped clauses; the four local warnings in words; a count above 9,999 closes *Run* and shows how to split; 0 results can still be run ("log it as zero results").
  - `an edit marks the result as outdated`: the result stays, dimmed, with the line; *Run* needs a new check; an answer that arrives after an edit is outdated at once.
  - `nothing is sent before a button is pressed`; a double click on *Run* sends one request; after 202 the panel closes, the row appears, the run is tracked with `trackSearch`; `sync_run_id` null tracks nothing.
  - `a search saved without its import closes the panel and says so`: 202 with `import_status` `failed` → `savedNotStarted` in a `role="status"`, the row shows the failed import with *Try again*, nothing is tracked, and "Nothing was saved" is nowhere. The same answer to a retry keeps the row with *Try again*.
  - `a lost answer reads the list again before another try`: a timeout and a network error → `errLost`, the list is refetched, *Run* stays disabled until it has answered, and the text stays.
  - `searchMutations.test.tsx`, one row per mutation: `run`, `retry` and `run again` each mark `screeningKeys.searches`, `methods`, `prisma` and `overview` of the project as invalidated, after a success and after an error. Tasks 9 and 10 add their rows.
  - Errors, by code: `NCBI_EMAIL_NOT_CONFIGURED` and `SERVICE_UNAVAILABLE` → "Searching is not available now. Nothing was saved."; `RATE_LIMIT_EXCEEDED` → "Try again in a minute."; `EXTERNAL_SERVICE_ERROR` → "PubMed did not answer. Nothing was saved."; `SEARCH_TOO_LARGE` with both numbers and the split; the text stays in the box after each.
  - Retry: only with `can_retry`; a double click sends one request; its `sync_run_id` goes through `trackSearch`; 409 shows the server's sentence and refetches. *Run again* on a PubMed row with text opens the panel with that text, unchecked.
  - `leaving with unsaved text asks first`: the browser's Back, *Close*, another section and another `searchPanel` each open the question; *Keep editing* leaves the panel, its text and `searchPanel=paste`; *Leave without saving* closes it and drops the text. The same after opening the page at `?tab=search&searchPanel=paste`. No question with an empty box, with a text of *Run again* that was not edited, or after a run.
  - `the query never enters the URL or browser storage`: with a marker query, after typing, checking, running, *Run again* and Back, the marker is not in the location (path, search, hash, state), `window.history.state`, `localStorage` or `sessionStorage`.
  - Focus: opening the panel focuses the box; closing it returns the focus to the button that opened it; after a run it goes to the new row.
  - `the notices are on the panel`: the "sent to PubMed" line, the credit and the link to https://www.ncbi.nlm.nih.gov/home/about/policies/. The box has a label and a placeholder; the result is a `role="status"` region; an error a `role="alert"`.
- [ ] **Step 2: Run red.** `cd "$WT" && npx vitest run frontend/test/components/PastePubmedPanel.test.tsx frontend/test/components/SearchSection.test.tsx frontend/test/searchMutations.test.tsx frontend/lib/search` → FAIL.
- [ ] **Step 3: Implement.** The panel sits above the list, one column, one filled button at a time (*Check on PubMed*, then *Run and import*). Header action: an outline `Button size="sm"` whose word folds with `sr-only @[46.25rem]/headerbar:not-sr-only`. The checked text is compared with the box to decide "outdated". The run and retry mutations return `invalidateScreening` from `onSettled`, so *Run* and *Try again* stay disabled (`isPending`) until the list has been read again.
  The box is one text held in `useState` of `SearchSection`, the pattern the import dialogs use for what is pasted (`PubMedImportDialog.tsx`, `text`; `RISImportDialog.tsx`, `draft`): there is no form to validate, the check is the server's.
  `usePanelGuard`: `BrowserRouter` has no `useBlocker`, and `useLeaveGuard` does not cover Back. So the section, not the panel, holds the text and calls `useLeaveGuard(unsaved, (to) => to keeps this section and this searchPanel)`; *Close* and a change of panel go through `useGuardedNavigate`. The panel stays mounted while `unsaved`, whatever the URL says. When Back takes `searchPanel` away, the hook puts it back and then asks through `useGuardedNavigate`; `discard` runs in its `onNavigate`. A page opened with `searchPanel` in its URL first replaces that entry by the list and then pushes the panel, so Back always lands in the section. Copy:
```ts
pasteOpen: 'Paste a PubMed query', pasteLabel: 'PubMed query', pastePlaceholder: 'Paste the whole query, as you would run it in PubMed',
check: 'Check on PubMed', checking: 'Checking...', run: 'Run and import {{n}} records', runZero: 'Log it as zero results', running: 'Running...',
resultCount: '{{n}} records on {{date}}', resultOutdated: 'You changed the query after this check. Check it again.',
resultSkipped: 'PubMed skipped {{n}} parts of the query. They find nothing until you change them.',
warnShortWildcard: '{{text}} has fewer than 4 letters before the *, so PubMed drops the *.',
warnQuotes: 'A quotation mark is not closed.', warnBrackets: 'A bracket is not closed, or closes nothing.',
warnOperator: 'AND, OR or NOT inside quotation marks is read as a word: {{text}}',
tooMany: 'PubMed found {{count}} records. One search can bring in {{limit}}.',
tooManySplit: 'Split it by publication date: add AND 1800:2015[dp] to one part and AND 2016:3000[dp] to the next, and run them one by one.',
errUnavailable: 'Searching is not available now. Nothing was saved.', errTryLater: 'Too many requests. Try again in a minute.',
errPubmed: 'PubMed did not answer. Nothing was saved.', errGeneric: 'That did not work. Try again.',
errLost: 'No answer came back. The search may have been saved: look at the list before you try again.',
savedNotStarted: 'The search is saved, but its import did not start. Press Try again on its row.',
sentToPubmed: 'Checking or running sends this text to PubMed, at the U.S. National Library of Medicine. Your name and e-mail are not sent.',
credit: 'Data from PubMed, U.S. National Library of Medicine.', creditLink: 'NCBI disclaimer and copyright notice',
retry: 'Try again', runAgain: 'Run again',
```
- [ ] **Step 4: Run green, gates, commit.** (Step 2 → all pass), frontend gates. **Commit** `feat(search): paste, check and run a PubMed query`.

### Task 9: Log a search and bring its files (S1, S5, S6, S8, S11, frontend)
**Files:**
- Create: `frontend/components/search/LogSearchPanel.tsx`, `frontend/components/search/SourceGuide.tsx`, `frontend/lib/search/sourceGuide.ts`, `frontend/lib/search/searchForm.ts`, `frontend/lib/copy/searchGuide.ts`
- Modify: `frontend/components/search/SearchSection.tsx`, `SearchListRow.tsx`, `frontend/components/articles/RISImportDialog.tsx`, `frontend/services/searchService.ts`, `frontend/hooks/search/useSearches.ts` (`useLogSearch`), `frontend/lib/copy/search.ts`, `frontend/lib/copy/index.ts`
- Test: create `frontend/test/components/LogSearchPanel.test.tsx`, `frontend/lib/search/sourceGuide.test.ts`, `frontend/lib/search/searchForm.test.ts`; modify `frontend/test/components/RISImportDialog.search.test.tsx`, `frontend/test/components/SearchSection.test.tsx`, `frontend/test/searchMutations.test.tsx`

**Interfaces:**
- Consumes: `POST .../searches` (`SearchLog`), `ImportSearch.reported_count`, `can_review` (Task 4); `usePanelGuard`, `isAnswerLost` (Task 8); `SEARCH_SOURCES`, `searchSourceLabel`, `localToday`; `components/ui/form.tsx`. `ImportSearchFields` is not used: it offers "Several databases / not recorded" and an optional text, and this form needs a source and an answer about the text.
- Produces:
```ts
// RISImportDialog, new optional props; without them the dialog is as today
forSearch?: {search: ImportSearch; name: string};      // the search is given: no fields, a line names it
onSearch?: (search: SearchRunRef) => void;             // as soon as an answer names the search, also when the file stopped after it
onAnswerLost?: () => void;                             // the import stopped and no answer has named a search
// lib/search/searchForm.ts: Zod, messages from t() as in components/protocol/startQuestion.ts
export const searchFields: {...};                      // source, name, kind, date: shared with Task 10
export const logSearchSchema; export type LogSearchForm = z.infer<typeof logSearchSchema>;
// lib/search/sourceGuide.ts
interface SourceGuide {steps: readonly GuideKey[]; limit: GuideKey | null; pages: readonly {label: GuideKey; url: string}[]}
export const SOURCE_GUIDE: Record<SearchSource, SourceGuide>;
```

| Source | Steps (copy, in order) | Limit | Pages |
|---|---|---|---|
| `embase` | Tick the results and choose Export; choose RIS with "Citations and Abstracts" or "Full Record"; export and download | 10,000 records per export for registered users | https://www.elsevier.support/embase/answer/how-do-i-export-my-search-results |
| `scopus` | Select the documents and choose Export; sign in when Scopus asks; choose RIS and tick "Abstract and Keywords"; select Export | 20,000 records per export | https://www.elsevier.support/scopus/answer/how-do-i-export-documents-from-scopus |
| `wos` | Choose Export, then RIS; give the record range; include the abstracts; repeat for the next range | 1,000 records per file | https://library.bath.ac.uk/web-of-science-all-databases/saving and https://library-guides.ucl.ac.uk/web-of-science/exporting (university guides) |
| `central` | Choose "Accept All" cookies, or nothing exports; under Trials, tick "Select all" above the results; choose "Export selected citation(s)"; choose RIS | 20,000 records per search | https://library-guides.ucl.ac.uk/cochrane/export-results (a university guide) |
| `lilacs` | Choose "Enviar resultado", then "Exportar seleção"; choose RIS | not confirmed | https://wiki.bireme.org/pt/index.php/Tutorial_de_pesquisa_LILACS |
| `ictrp` | Export is CSV or XML, which prumo does not read: log the search with "records not imported" | not confirmed | https://www.who.int/tools/clinical-trials-registry-platform/network/who-data-set/downloading-records-from-the-ictrp-database |
| `clinicaltrials`, `other` | none | not confirmed | none |
| `pubmed` | Paste the query here and prumo runs it | 9,999 records per search | https://www.ncbi.nlm.nih.gov/books/NBK25499/ |

- [ ] **Step 1: Write the failing tests.**
  - `the empty state and the header offer to log a search`: both buttons of the empty state are there, *Paste a PubMed query* and *Log a search I already ran*, and each opens its own panel (`searchPanel=paste`, `searchPanel=log`); with `can_review` false there is neither, nor in the header, and the URL `searchPanel=log` shows no form.
  - Guide, over `SEARCH_SOURCES`: `every source has a label and a guide`; a limit or a step never comes without a page; every URL is `https`; a source without a limit renders "Export limit not confirmed"; no text has "optimised", "validated" or "Cochrane compliant".
  - Panel: date starts at today and a later one is refused; the query is either pasted or "I did not keep it" is ticked, and one of the two is needed; the outcome is *I have files*, *It found nothing* or *The records are not imported*, none chosen at first; *found nothing* sends `reported_count: 0`; *not imported* needs a reason and sends the count when given; no body has `query_origin`; choosing PubMed offers the paste panel; ICTRP starts at *not imported*. A failed save keeps the form.
  - `a double click logs one search`; `the button is disabled while the request runs`; `a lost answer reads the list again before a new try`: a timeout → `errLost`, the form is kept, and *Log the search* stays disabled until the list has answered. `searchMutations.test.tsx` gains the row `log`; after a save the new row is in the list.
  - `leaving with an unsaved form asks first` (Back and *Close*), and the marker text of the query is in no URL and no browser storage, *Log it again* included. Opening focuses the first field; closing returns the focus to the opener; after a save it goes to the new row.
  - Files: *Add file* opens the RIS dialog with `forSearch`; the first batch has the draft with `reported_count`; nothing is logged when the dialog closes without an import; after the first file the next one sends `{id, source}`; `a first file that stopped has already made the search`: file A stops after batch 1, file B is sent with the id and no second search appears; `a lost first answer closes the way to a second search`: the panel shows `errLost` and *Add file* stays disabled until the list has been read again; then the text is `errLostCheck` and the row's *Add file* is the way on; `500 of 812 imported` and *Add another file* stay on screen until equal; `a file of another search leaves the panel open and says where it is`; a file stopped half-way goes on from the row with the same file.
  - Row, only with `can_review`: *Add file* on a live, logged search without a reason; not on one run here, withdrawn or not imported. *Log it again* opens the panel with source, name, kind and text, and today's date.
  - A viewer gets neither *Add file* nor *Log it again* on any row.
  - Dialog: without the new props every present test passes unchanged.
- [ ] **Step 2: Run red.** `cd "$WT" && npx vitest run frontend/test/components/LogSearchPanel.test.tsx frontend/lib/search frontend/test/components/RISImportDialog.search.test.tsx frontend/test/components/SearchSection.test.tsx frontend/test/searchMutations.test.tsx` → FAIL.
- [ ] **Step 3: Implement.** `searchPanel=log` opens it; the header gets a second outline action and the empty state its second button. The form uses `react-hook-form` with `zodResolver(logSearchSchema)` and the `Form` primitives, as `components/project/AddProjectDialog.tsx`; subscriptions are read where they are used (`useWatch`, `useFormState({name})`). `useLogSearch` returns `invalidateScreening` from `onSettled`, so the button is disabled until the list has been read again; there is no idempotency key. `usePanelGuard` gets the form's `isDirty`. The dialog calls `onSearch` with `progress.search` of an outcome, stopped or not, and `onAnswerLost` when a stopped one has none and the server did not refuse the batch. The panel has two columns from `@[42rem]` of its container (form, guide), one below. The server derives the kind of a known source; the client sends it only for `other`. With `forSearch`, `asksSearch` is false and the search sent is the given one; `useRisFileSeen` still runs, and its notice shows when the file's search is another. Copy:
```ts
logOpen: 'Log a search I already ran', logCount: 'Records the site showed (optional)', logQueryKept: 'The query, as you ran it',
logNotKept: 'I did not keep it', logOutcome: 'What came of it', logHasFiles: 'I have files', logZero: 'It found nothing',
logNotImported: 'The records are not imported', logReason: 'Why not', logReasonPlaceholder: 'For example: the site exports no format prumo reads',
logSave: 'Log the search', logNeedOutcome: 'Choose what came of the search.', logNeedQuery: 'Paste the query, or say that you did not keep it.',
logNeedReason: 'Write why the records are not imported.', addFile: 'Add file', addAnotherFile: 'Add another file', logAgain: 'Log it again',
forSearch: 'These records go to your search in {{source}} of {{date}}.', pubmedRunsHere: 'prumo can run PubMed for you. Paste the query instead.',
limitUnknown: 'Export limit not confirmed', guidePage: 'From: {{page}}', guideTitle: 'How to export from {{source}}',
```
- [ ] **Step 4: Run green, gates, commit.** (Step 2 → all pass; also `frontend/test/components/RISImportDialog.test.tsx`), frontend gates. **Commit** `feat(search): log a search made elsewhere and bring its files`.

### Task 10: Correct, withdraw, and the Methods sentence (S5, S7, frontend)
**Files:**
- Create: `frontend/components/search/CorrectSearchDialog.tsx`, `frontend/components/search/WithdrawSearchDialog.tsx`, `frontend/hooks/search/useChangeSearch.ts`
- Modify: `frontend/components/search/SearchListRow.tsx`, `frontend/services/searchService.ts`, `frontend/lib/search/searchForm.ts` (`correctSearchSchema`), `frontend/lib/copy/search.ts`, `frontend/lib/reporting/methodsText.ts`, `frontend/lib/copy/reporting.ts`
- Test: create `frontend/test/components/ChangeSearch.test.tsx`; modify `frontend/lib/search/searchForm.test.ts`, `frontend/test/searchMutations.test.tsx`, `frontend/lib/reporting/__tests__/methodsText.test.ts`

**Interfaces:**
- Consumes: `PATCH /projects/{id}/searches/{search_run_id}` (`SearchCorrection`), `POST .../withdraw`, both of slice `runs`; the 422 of a refused count and `SearchRow.can_change` (Task 4); `searchFields` (Task 9); `MethodsFactsRead.searches_without_records` (Task 5).
- Produces: `correctSearch(projectId, id, body)`, `withdrawSearch(projectId, id)`; `useCorrectSearch`, `useWithdrawSearch`, both returning `invalidateScreening` from `onSettled`.

- [ ] **Step 1: Write the failing tests.**
  - `only the changed fields are sent`; nothing changed → *Save* is disabled; an emptied optional field sends null; leaving `other` sends no name or kind; entering it needs both.
  - `changing from or to PubMed with records says what to do`: a 422 with `details.field` = `source` shows the copy below beside the field and offers *Withdraw*; other 422 and 403 show the server's sentence; the form keeps its values. `a refused count is said beside its field`: a 422 with `details.field` = `reported_count` shows the server's sentence there.
  - The menu: `can_change` false, as for every viewer → no menu at all; a search run here → only *Withdraw*; withdrawn → neither.
  - Withdraw is an `AlertDialog`, focus on Cancel; it says that the articles stay and the PRISMA figures change; after it the row is struck.
  - `searchMutations.test.tsx` gains the rows `correct` and `withdraw`. *Save* and *Withdraw* are disabled while their request runs.
  - Focus: closing the dialog returns it to the row's menu; after a withdrawal, which removes the menu, it goes to the row.
  - Methods: `searches without records get their own sentence`: "Also searched, with no record imported: ICTRP (37 results, searched Dec 24, 2026; not imported: no format prumo reads); LILACS (0 results, searched Dec 20, 2026)."; without a count → "number of results not recorded"; an empty list → today's text, character for character; a payload without the field (an older server) → the same.
- [ ] **Step 2: Run red.** `cd "$WT" && npx vitest run frontend/test/components/ChangeSearch.test.tsx frontend/test/searchMutations.test.tsx frontend/lib/search frontend/lib/reporting` → FAIL.
- [ ] **Step 3: Implement.** Correct is a `Dialog size="md"` with the eight fields the server accepts, on `react-hook-form` and `zodResolver(correctSearchSchema)`; the values that differ from the row's, compared trimmed and parsed, are sent; the row's menu is an always-visible kebab (`IconButton`). Copy:
```ts
// search
rowMenu: 'More actions', correct: 'Correct', correctTitle: 'Correct this search', correctBody: 'The old values are kept with the search.',
platform: 'Platform (optional)', platformPlaceholder: 'For example: Ovid', limits: 'Limits used (optional)', limitsPlaceholder: 'For example: English only, from 2010',
save: 'Save', correctPubmed: 'This search already has records, and PubMed numbers them differently. Withdraw it and import the file again under the right source.',
withdraw: 'Withdraw', withdrawTitle: 'Withdraw this search?',
withdrawBody: 'Its articles stay in the project, but the search leaves the PRISMA figures and the Methods text. This cannot be undone.', correctedOn: 'Corrected on {{date}}',
// reporting
mNoRecords: 'Also searched, with no record imported: {{list}}.', mNoRecordsItem: '{{source}} ({{found}}, searched {{date}}{{reason}})',
mNoRecordsCount: '{{n}} results', mNoRecordsUnknown: 'number of results not recorded', mNoRecordsReason: '; not imported: {{reason}}',
```
- [ ] **Step 4: Run green, frontend gates, then the slice once:** `cd "$WT" && npm run test:run` → all pass; `npm run generate:api-types` leaves no diff; `bash scripts/docs/check-frontmatter.sh` → exit 0.
- [ ] **Step 5: Look at it.** `/design-review` of `/projects/<id>?tab=search` at 1280 and 390 wide, light and dark: empty, checked with a skipped phrase, above 9,999, importing, 500 of 812, withdrawn, viewer, log panel, correct dialog. The API answers are stubbed in the browser, so no NCBI call is made and nothing is written to the shared database. Expected: no horizontal scroll at 390, touch targets of 44 px, one filled button per panel.
- [ ] **Step 6: Commit** `feat(search): correct and withdraw a search, and name empty searches in Methods`. The PR body says: "Backend and worker healthy first, then the frontend; roll back in the opposite order. `NCBI_EMAIL` must be set in the API and the worker, or a run answers 503." It also lists the four sidebar changes of Task 7.

## Self-review

- **Spec coverage:** S1 to S13 are in the map; each state of §10 for Sources has a test in Task 7, 8 or 9. "Not found, not a member" stays the project page's own.
- **Types:** `SearchRow`, `ImportSearch.reported_count` and `PubmedSearchStarted` are read by the frontend only from `schema.d.ts`; `trackSearch(projectId, runId)` is defined in Task 6 and used in Task 8; `usePanelGuard` in Task 8 and used in Task 9; `searchFields` in Task 9 and used in Task 10; `pubmed_opener` in Task 2 and used in Task 3.
- **Viewer:** the server refuses each write (Tasks 2, 3, 4), and the screen hides each button (paste, retry and run again in Task 8; log, add file and log it again in Task 9; correct and withdraw in Task 10).
