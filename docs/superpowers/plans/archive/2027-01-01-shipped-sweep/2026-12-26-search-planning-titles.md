---
status: shipped
last_reviewed: 2026-12-28
owner: '@raphaelfh'
shipped_on: 2026-12-27
---

# Search in Planning (slice `titles`) Implementation Plan

> **Archived: historical record, not the current state.** Shipped in #1186.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** While editing a strategy, a reviewer reads real records PubMed returns for it, ten at a time, by relevance or at random.

**Architecture:** One new route asks PubMed for one page of a query and returns parsed records; it writes nothing to the database. It uses the existing client, gate, quota and day cache. In the browser, one hook asks for a page of the **saved query, once it has a checked count**, and one component shows it in the results pane. Every list carries the text it was asked for, and that text alone says whether it is of the present query.

**Tech Stack:** FastAPI, Pydantic 2, SQLAlchemy 2 async, Redis, NCBI ESearch and EFetch; React 19 with React Compiler, TanStack Query, Radix, Vitest with MSW, Playwright. No new library, no migration.

**Spec:** `docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-12-26-search-planning-design.md`: R12, 4.1 (right pane), 4.6: the row "Total and records" and the paragraph on lists under the table, section 5 row `titles`, section 7. Layout: `/Users/agent/claude-remote/Apps/prumo/.claude/worktrees/search-query/.superpowers/search-redesign/src.html`, without its colours.

## Global Constraints

- **Rulings after `place` was built (they win over the text below).** 
  - Both links of an opened record take `QUIET_LINK relative inline-block` and `COARSE_HIT`.
  - `pubmedRoute`: add `**/api/v1/projects/*/searches/pubmed/**` to `OUTSIDE` (whichever of `workspace` and `titles` is built first); the specific routes are registered later and answer first.
  - End-to-end runs on this machine use the installed browser through `pw.local.config.ts`, `e2e-env.sh` and `e2e-up.sh` of the rollout ledger (`.superpowers/ledgers/2026-12-26-search-planning-rollout/e2e/`), copied into the slice's workspace; never a download.
- **Start gate.** Slices `server` and `place` are in `origin/dev`, and `dev` is merged into this branch. `test -f frontend/components/protocol/search/ProtocolSearchView.tsx && test -f frontend/e2e/_fixtures/pubmed-route.ts` exits 0. Else stop. Before Task 1 copy this plan and the spec from `/Users/agent/claude-remote/Apps/prumo/.claude/worktrees/search-query` over the same paths here.
- **Private database.** Tests run only on `prumo_titles_private` (recipe below), with `pg` in front. The local Supabase is shared: never `make db-fresh`, `make reset-db`, `alembic stamp`. This slice has no migration.
- Each shell is new: every command starts with `. ~/.cache/prumo-titles.env && cd "$WT"` (or `"$WT/backend"`); the tasks omit it. Never print `backend/.env`. `npm ci --prefer-offline` if `node_modules` is empty. Never a bare `git stash`.
- **No model call and no outside call in a test.** PubMed is a stub, Redis is `MemoryRedis`, the browser's route is MSW or `pubmedRoute`.
- **Privacy.** No text of a query, title or abstract, and no exception text that may hold one, in a log, span, exception, URL, toast or browser storage. The query travels in the body.
- **No transaction or connection is held during a PubMed call**, and no second path to NCBI: only `PubMedClient` through `pubmed_opener`.
- The list imports nothing and has no tick box. No colour of a concept (slice `colour`). Text on screen goes through `t(ns, key)`. A key or an export lands in the task that uses it.
- React Compiler: no `try/finally`, no `throw` inside `try` in hooks or components. Services return `ErrorResult<T>`.
- A schema change runs `npm run generate:api-types` in the same task and commits `frontend/types/api/{openapi.json,schema.d.ts}`; never merge them by hand. No file above 800 lines; no baseline grows.
- Commits end with `Co-Authored-By: Claude Code <noreply@anthropic.com>` and never name a model. One PR to `dev`. Never run `scripts/fitness/run_all.sh` by hand.
- **Shared with slice `workspace`, which runs beside this one:** `StrategyCheckPane.tsx`, its test, `StrategyView.tsx`, `searchHarness.tsx`, `lib/copy/strategy.ts`, `lib/query-keys/screening.ts`, the e2e flow, `pubmed-route.ts`. This slice adds one element to the pane and moves nothing. The second to merge takes `dev` in, runs all gates again and does the list "The second to merge" of the `workspace` plan: the 390 px check (Task 6), the words of the bar, and the two tests of Task 3 read inside the pane.

**Gates** (expected: exit 0, no line with `FAIL`):

```bash
make lint-backend
(cd backend && uv run python ../scripts/vulture_baseline.py --baseline .vulture_baseline --exec)
for c in scope_guards layered_arch api_response_envelope response_descriptions file_size protocol_boundary rls_coverage; do backend/.venv/bin/python scripts/fitness/check_$c.py || echo "FAIL $c"; done
# frontend
npm run typecheck && npm run lint && npx knip --no-tag-hints && npx knip --production --no-tag-hints
for c in copy_keys react_query_keys frontend_data_path ui_primitives button_scale file_size; do python3 scripts/fitness/check_$c.py || echo "FAIL $c"; done
```

**Private database** (once, before Task 1, from inside the worktree of this slice; dropped in Task 6):

```bash
mkdir -p ~/.cache && cat > ~/.cache/prumo-titles.env <<EOF
export WT="$(git rev-parse --show-toplevel)"
export TITLES_DB=postgresql://postgres:postgres@127.0.0.1:54322/prumo_titles_private
# Both variables, or alembic writes to the shared database.
pg() { DATABASE_URL="\$TITLES_DB" DIRECT_DATABASE_URL="\$TITLES_DB" "\$@"; }
EOF
. ~/.cache/prumo-titles.env && echo "$WT"   # Expected: the worktree of this slice. Else it was run elsewhere: do it again.
cd "$WT/backend" && uv run python - <<'PY'
import asyncio, asyncpg, os, pathlib
async def main():
    admin = await asyncpg.connect(os.environ["TITLES_DB"].rsplit("/", 1)[0] + "/postgres")
    for sql in ("DROP DATABASE IF EXISTS prumo_titles_private WITH (FORCE)", "CREATE DATABASE prumo_titles_private"):
        await admin.execute(sql)
    own = await asyncpg.connect(os.environ["TITLES_DB"])
    await own.execute(pathlib.Path("tests/integration/supabase_stub.sql").read_text())
asyncio.run(main())
PY
pg uv run alembic upgrade head && pg uv run alembic check   # Expected: "No new upgrade operations detected."
pg uv run python -m app.seed
```

**Checked against the code of `place`** (`23b5c7bd`, 2026-12-27, not merged yet). Look again only at what changed after that commit; a difference in names changes the names here, nothing else.

1. `StrategyCheckPane` gets `draft`, `check: StrategyCheck`, `queryText`, `canReview`, and also `projectId`, `counts`, `run`, `onUnfinished`, `protocolSlot`, `primaryInSlot`. `check.askedText` is the text `check.result` is about.
2. `StrategyView` has the prop `visible` and does not pass it to the pane: Task 4 does, for the records only. `ProtocolPage` flushes the draft when Search is left, and the check of the total also runs while hidden, so the hidden-view test of Task 4 waits for the check.
3. The sentence for a viewer (`protocolSearch.onlyReviewers`) stands in the pane; this slice adds none.
4. The harness opens the strategy with `STRATEGY_PATH`; its buttons "Document view" and "Strategy view" leave and come back. Its query client has `gcTime: 0` unless `renderSearch(path, {queries: {gcTime}})` says otherwise. The e2e fixture is `pubmedRoute(page, {count?})` and returns `{runs, checks}`. It fails a test only on the routes in its list `OUTSIDE`; `/searches/pubmed/records` is not there and would reach the local backend until Task 6 answers it.
5. The pane scrolls by `@[56.25rem]/strategy:overflow-y-auto` (`workspace` makes it 56rem). `strategy.nothingToCheck` exists. Run is drawn when `canReview && queryText !== null && result`; Task 3 adds `!failed`.

## Review Focus

1. **A list that looks like the present query and is not.** Late answer, edit not saved, check that failed, new query with 0 records, records of the new query still on their way or failed. Pinned by the six tests under "of which query" (Task 4) and "a check that fails keeps the last total" (Task 3).
2. **PubMed silently answers newest first.** An unknown `sort` is ignored. Pinned by `test_esearch_sends_the_page_and_the_order` (Task 1) and `test_best_asks_one_page_by_relevance` (Task 2).
3. **Text leaves by a side door**: a parse error, a span, the cache's log, a URL. Pinned by `test_records_leak_no_query_title_or_abstract` (Task 2) and "the query is in the body only" (Task 4).
4. **A request that never ends or holds a connection.** Two PubMed calls each have 30 s. Pinned by `test_one_deadline_covers_both_calls` and `test_no_transaction_is_open_while_pubmed_answers` (Task 2).
5. **Random that repeats, or changes between two reads.** Pinned by `test_random_pages_never_repeat_a_record_and_are_the_same_again` (Task 2).
6. **A hidden view that spends quota.** Pinned by "hidden, the view asks for no records, and asks once on return" (Task 4).
7. **A failure told as a fact about the records.** EFetch can answer 200 with an error in XML. Pinned by `test_efetch_refuses_an_answer_that_is_not_a_set_of_articles` (Task 1).

## How it behaves, and what we decide

- **What stands today.** No screen shows a title of a check: the pane has the total only. So nothing is replaced but two sentences: `strategy.nothingToCheck` gets new text, and the pane's privacy line becomes its own (both Task 4). `search.sentToPubmed` stays for the paste box, which shows no records.
- **When PubMed is asked.** The check of the total starts by itself, as today. Records are asked only after the person presses **Best match** or **Random 10**; from then on, in this visit, page 0 of the same order follows each new checked query. Pressing the order already on goes back to its first ten. Nothing about this is stored.
- **Hidden view.** While the Search view is hidden no records are asked, also not those of a new query whose save and check land meanwhile. On return the page then due is asked once; one that had failed is asked once more.
- **Which query.** Records are asked for the saved query (`queryText`), and only once it has a checked count above 0. A list on screen is **of an earlier query** when the text it was asked for differs from the saved query, when an edit is not saved, or when the saved query has no checked count (check on its way, or failed). Then it is dimmed under "This result is about an earlier query." and the three buttons are `aria-disabled` with that sentence as their reason.
- **0 records.** "No records."; no buttons and no list, also not the one of the query before.
- **While a request runs** (new query, order or page) the list on screen is dimmed and the status line says "Checking PubMed".
- **Another 10** replaces the ten by the next ten. It is off after the last record and at page 99, and a line says which.
- **Random** is one fixed order per query: ids sorted by `sha256(query + NUL + pmid)`, cut in tens by `page`. Same query and page, same ten; no repeats; a definite end.
- **Failure.** Of the check: the last total stays, dimmed, with **Check again** (Task 3), and the list is of an earlier query. Of the records: the last list stays, dimmed; "PubMed did not answer." with **Check again**, which asks the same page.
- **Reader.** What changes is said in ONE `role="status"` container that is always mounted: checking, range, none, failure, refusal, earlier query, and why the list ended.
- **Mixed versions.** Old browser: does not know the route. New browser with an old server: 404 or 405 → `search.errUnavailable` in the place of the list; the rest of the pane works.

### Contract

`POST /api/v1/projects/{project_id}/searches/pubmed/records`, limiter `60/minute`, quota `RECORDS = 20/minute` per person.

```python
class PubmedRecordsQuery(PubmedQuery):            # query_text; unknown keys refused
    order: Literal["best", "random"]
    page: int = Field(ge=0, le=99)
class PubmedRecord(BaseModel):
    pmid: str; title: str; journal: str | None; year: int | None
    abstract: str | None; mesh: list[str]; doi: str | None
class PubmedRecordsRead(BaseModel):
    count: int; records: list[PubmedRecord]; not_shown: int   # at most 10 records
```

| Status | Code | When |
|---|---|---|
| 200 | | also past the end: `records: []`, `not_shown: 0` |
| 403 / 404 | as `/check` | not a reviewer / not a member or no such project |
| 422 | `RANDOM_TOO_LARGE` | `random` above 9,999; `details {count, limit: 9999}`; message "PubMed lists only the first 9,999 records of a search." |
| 422 | validation | blank, over 50,000 characters, NUL, `page` outside 0..99, unknown `order` or key |
| 429 | `RATE_LIMIT_EXCEEDED` | "Too many record lists. Try again in a minute." |
| 502 | `EXTERNAL_SERVICE_ERROR` | PubMed did not answer, 40 s passed, or EFetch answered with XML that is not a set of articles |
| 503 | `NCBI_EMAIL_NOT_CONFIGURED` | `NCBI_EMAIL` unset; nothing asked, no unit spent |

### Copy (namespace `strategy`, exact)

| Key | Text | Task |
|---|---|---|
| `checkingPubmed` | Checking PubMed | 3 |
| `nothingToCheck` (changed) | Add a term to see records. | 4 |
| `sentToPubmed` | Checking, showing records or running sends this text to PubMed, at the U.S. National Library of Medicine. Your name and e-mail are not sent. | 4 |
| `records` · `recordsOrder` · `bestMatch` | Records · Which records · Best match | 4 |
| `recordsNone` · `recordsFailed` | No records. · PubMed did not answer. | 4 |
| `openInPubmed` | Open in PubMed | 4 |
| `recordsRange` | Records {{from}} to {{to}} of {{total}} | 4 |
| `recordsNotShown` | {{n}} of these records cannot be shown here: a book, or a record without details. | 4 |
| `random10` · `another10` | Random 10 · Another 10 | 5 |
| `randomExpected` | Most records in a broad search are not relevant. That is expected. | 5 |
| `randomRange` | Random records {{from}} to {{to}} of {{total}} | 5 |
| `randomTooLarge` | PubMed lists only the first {{limit}} records of a search, so ten cannot be drawn at random from {{count}}. Use Best match, or narrow the search. | 5 |
| `recordsEnd` · `recordsLastPage` | Those are all the records. · Only the first 1,000 records can be shown here. | 5 |

Numbers use `toLocaleString('en-US')`. `from = page*10+1`, `to = min(page*10+10, count)`. Reused: `strategy.resultOutdated`, `strategy.checkAgain`, `screening.{meshLabel,noAbstract,doiLabel}`, `search.{errTryLater,errUnavailable}`.

### Requirement map

| Must be proved | Test | Task |
|---|---|---|
| order | `test_esearch_sends_the_page_and_the_order`; `test_best_asks_one_page_by_relevance`; `test_records_keep_the_order_of_the_search` | 1, 2 |
| the seven fields | `test_a_record_has_its_seven_fields` | 2 |
| seed | `test_random_pages_never_repeat_a_record_and_are_the_same_again` | 2 |
| books | `test_a_book_is_counted_as_not_shown`; `test_a_page_of_books_only_is_an_answer`; "says how many cannot be shown" | 2, 4 |
| an error in XML is a failure | `test_efetch_refuses_an_answer_that_is_not_a_set_of_articles`; `test_records_leak_no_query_title_or_abstract` (its 502) | 1, 2 |
| above 9,999 | `test_random_above_the_limit_is_refused_and_not_asked_twice`; "Random above 9,999 says why and asks nothing" | 2, 5 |
| time out | `test_one_deadline_covers_both_calls`; "a page that takes 45 seconds still arrives" | 2, 4 |
| no contact address | `test_without_a_contact_address_it_is_a_503` | 2 |
| query never in a log | `test_records_leak_no_query_title_or_abstract` | 2 |
| kept 1 hour, compressed; `best` stores nothing | `test_put_takes_a_lifetime`; `test_the_random_list_is_kept_one_hour`; `test_best_keeps_nothing` | 1, 2 |
| role, quota, limiter | `test_only_a_reviewer_reads_records`; `test_records_have_a_quota_of_their_own`; `test_the_records_limit_is_above_the_quota` | 2 |
| 4.6 total: error keeps it | "a check that fails keeps the last total" | 3 |
| 4.6 records: loading | "the records of a new query are on their way"; "Another 10 on its way…"; "a change of order on its way…" | 4, 5 |
| 4.6 records: empty | "a query with no records says so and asks nothing"; "a new query with no records shows no old list" | 4 |
| 4.6 records: error | "the check of a new query fails"; "the records of a new query fail"; "PubMed that does not answer says so, with Check again"; "a failed Another 10 leaves the ten before it" | 4, 5 |
| 4.6 no right | "a viewer has no records and asks for none"; the viewer case of the flow | 4, 6 |
| hidden view asks nothing | "hidden, the view asks for no records, and asks once on return" | 4 |
| a press acts, an arrow key does not | "Best match is a button that is pressed, and an arrow key asks nothing" | 5 |
| Another 10 off and which | "after the last record…"; "at page 100 Another 10 is off…" (component); "page 99 is the last the hook asks for" | 5 |
| said to a reader | the status container in the failure, refusal and two end tests | 4, 5 |
| credit, privacy line | "the PubMed notice names showing records" | 4 |

### Task 1: The client asks for a page in an order and refuses an answer that is no set of articles; the cache keeps for an hour

**Files:** Modify `backend/app/services/pubmed_client.py`, `backend/app/services/search/day_cache.py`. Test `backend/tests/unit/test_pubmed_client.py`, `backend/tests/unit/test_day_cache.py`, `backend/tests/integration/test_pubmed_import.py`.

**Interfaces.** Produces:

```python
async def esearch(self, query: str, *, limit: int, start: int = 0, sort: Literal["relevance"] | None = None) -> PubMedSearch
async def put(self, kind: str, text: str, value: str, *, lifetime_s: int = _LIFETIME_S) -> None   # DayCache
```

- [ ] **Step 1: Failing tests.** `test_esearch_posts_the_query` stays as it is: it proves that other callers send the same form as before.
  - `test_esearch_sends_the_page_and_the_order`: `esearch("asthma", limit=10, start=30, sort="relevance")` posts exactly `db=pubmed, retmode=json, term=asthma, retmax=10, retstart=30, sort=relevance` plus tool and email; the URL has no query string.
  - `test_the_first_page_by_relevance_sends_no_start`: `start=0` → no `retstart` key, `sort` present.
  - `test_put_takes_a_lifetime`: `put("k", "t", "v", lifetime_s=3600)` → `MemoryRedis.lifetimes == {3600}`; without it `{86400}`.
  - `test_efetch_refuses_an_answer_that_is_not_a_set_of_articles`: HTTP 200 with `<eFetchResult><ERROR>zz-marker</ERROR></eFetchResult>`, and with `<html><body>zz-marker</body></html>` → `PubMedFetchError` after one request, and `zz-marker` is not in its text. Today `_parse` answers `{}`, which reads as "no such records".
  - `test_a_set_without_articles_is_an_answer`: an empty `PubmedArticleSet`, one with only a `PubmedBookArticle`, and a `PubmedBookArticleSet` → `{}`, no error. Passes from the start for all three: it holds the new check back from books.
  - In `test_pubmed_import.py`, `test_an_error_in_xml_is_a_failed_batch_not_missing_records`: the worker shares `efetch`, so its records end `failed` with `NCBI_UNAVAILABLE`, as after any `PubMedFetchError`, not `not_found`.
- [ ] **Step 2: Run red.** `cd backend && pg uv run pytest tests/unit/test_pubmed_client.py tests/unit/test_day_cache.py tests/integration/test_pubmed_import.py -q`. Expected: `TypeError: ... unexpected keyword argument` for the first three, "DID NOT RAISE" for the refused answers, `not_found` for the import.
- [ ] **Step 3: Implement.** The keys `retstart` and `sort` enter the form only when given. A comment by `sort` says that PubMed ignores an unknown value and answers newest first. `_parse` raises `PubMedFetchError("efetch did not return a set of articles")` when the root is neither `PubmedArticleSet` nor `PubmedBookArticleSet`: fixed words, never the root's name or text.
- [ ] **Step 4: Run green**, the same command: all pass. Backend gates. **Commit** `feat(search): ask PubMed for a page of a search by relevance`.

### Task 2: The route that reads ten records

**Files:**
- Create `backend/app/services/search/records.py`, `backend/tests/integration/test_pubmed_records.py`, `backend/tests/fixtures/pubmed/efetch_book.xml` (written by hand, not downloaded: one `PubmedArticle` 41000001 and one `PubmedBookArticle` 20301295).
- Modify `backend/app/services/search/quotas.py`, `app/schemas/{common,pubmed_search}.py`, `app/api/v1/endpoints/pubmed_searches.py`, `backend/AGENTS.md`, `docs/reference/search-preview.md`, `frontend/types/api/*` (generated).
- Test, modify: `tests/integration/helpers/search_terms.py`, `tests/integration/test_strategy_privacy.py`, `tests/unit/{test_search_route_limits,test_search_quotas,test_pubmed_searches_endpoint_unit}.py`.

**Interfaces.** Consumes Task 1, `ensure_can_search`, `OpenPubMed`, `DayCache`, `spend`, `normalize_pubmed_record(record=)`, `MAX_SEARCH_RECORDS`. Produces the contract above and:

```python
# records.py
PAGE_SIZE = 10
_DEADLINE_S = 40.0
_LIST_LIFETIME_S = 3600
class RandomTooLargeError(AppError): ...      # as SearchTooLargeError: 422, details {count, limit}
async def read_records(db: AsyncSession, query: str, order: Literal["best", "random"], page: int, *,
    project_id: UUID, user_id: UUID, open_client: OpenPubMed, cache: DayCache) -> PubmedRecordsRead
```

New: `quotas.RECORDS = parse("20/minute")`, `_COUNTED["records"] = "record lists"`, `ApiErrorCode.RANDOM_TOO_LARGE`, handler `read_pubmed_records`.

**Order of work in `read_records`:** role in its own `AsyncSession(bind=db.bind)`, closed → enter `open_client()`, which sends nothing and is the 503 without `NCBI_EMAIL` → `spend(RECORDS, "records", user_id)`, one unit per request → inside one `asyncio.timeout(_DEADLINE_S)`: ids of the page, then EFetch when there are ids → parse. `PubMedFetchError` and `TimeoutError` become `ExternalServiceError("PubMed", "did not answer.")` `from None`.
- `best`: `esearch(query, limit=10, start=page*10, sort="relevance")`; the cache is not touched.
- `random`: cache kind `random_ids`, value base64 of zlib of JSON `{"count", "ids"}`. Unreadable or of another shape = a miss. On a miss `esearch(query, limit=9_999)`; above the limit keep the count with `ids: []`, then refuse; fewer distinct ids than `count` is an unanswered search (502), not kept.
- A record that is absent, or that `normalize_pubmed_record` cannot read, adds one to `not_shown`. The log line of the second is `pubmed_record_unreadable` with `error_type` only: no `exc_info`, which would hold text. `source_payload` is never returned.
- `mesh` is `mesh_terms or []`: the normalizer gives `None` for a record without headings.
- The route's `responses=` names 403, 404, 422, 429, 502 and 503, with the texts of the contract table.

- [ ] **Step 1: Helper.** `RecordsStub(count, ids, xml, *, during=None, fails=None)` in `helpers/search_terms.py`: `esearch` with the signature of Task 1, records `.searches` as `(limit, start, sort)` and answers `ids[start:start+limit]`; `efetch` records `.fetched` and parses the fixture named by `xml` as the client does; `during(step)` is awaited in both; `.open` as `PubMedStub`.
- [ ] **Step 2: Failing tests** in `test_pubmed_records.py`, through `member_client`:
  - `test_best_asks_one_page_by_relevance`: page 3 → `.searches == [(10, 30, "relevance")]`.
  - `test_records_keep_the_order_of_the_search`: ids `42706533, 42908551, 42875467` with `efetch_batch.xml` → `pmid`s in that order, which is not the order of the file.
  - `test_a_record_has_its_seven_fields`: 42908551, the one record of that fixture with an abstract in labelled parts (four) and with headings (14), equals a literal written out in the test: `pmid`, `title`, `journal`, `year`, `abstract`, `mesh`, `doi`, and no other key. In the same answer 42706533, which has neither, has `abstract is None` and `mesh == []`.
  - `test_a_book_is_counted_as_not_shown`: `efetch_book.xml` → one record, `not_shown == 1`, `count` unchanged. `test_a_page_of_books_only_is_an_answer`: only id 20301295 → 200, `records == []`, `not_shown == 1`.
  - `test_a_record_that_cannot_be_read_does_not_fail_the_page`: `normalize_pubmed_record` raises `ValueError("SECRET")` for one → the others, `not_shown == 1`, `SECRET` in no log.
  - `test_nothing_found_asks_for_no_record` and `test_a_page_past_the_end_is_empty`: `.fetched == []`, `records == []`, `not_shown == 0`.
  - `test_random_pages_never_repeat_a_record_and_are_the_same_again`: 25 ids; pages 0, 1, 2 give 10, 10, 5 and together the 25; a second run with an empty cache gives the same three; another query gives another order; `.fetched` of page 0 is not `ids[:10]`.
  - `test_the_random_list_is_kept_one_hour`: two pages → one `esearch`; lifetime 3600; neither the query nor an id is readable in the stored key or value. `test_a_list_that_cannot_be_read_is_asked_again`: value `"x"` → 200, one `esearch`.
  - `test_best_keeps_nothing`: `MemoryRedis.values == {}`.
  - `test_random_above_the_limit_is_refused_and_not_asked_twice`: count 10,000 → 422 `RANDOM_TOO_LARGE`, details `{count: 10000, limit: 9999}`; again → same, one `esearch`, `.fetched == []`. At 9,999 → 200.
  - `test_one_deadline_covers_both_calls`: `_DEADLINE_S` patched to 0.05; `during` waits 0.03 in each call → 502. `test_pubmed_that_does_not_answer_is_a_502`: for `esearch` and for `efetch`; nothing kept.
  - `test_without_a_contact_address_it_is_a_503`: `pubmed_opener` not overridden, `settings.NCBI_EMAIL` `None` → 503 `NCBI_EMAIL_NOT_CONFIGURED`, and all 20 units are left.
  - `test_no_transaction_is_open_while_pubmed_answers`: `during` sees `pool.checkedout() == 0` at both steps (as in `test_concept_counts.py`).
  - `test_only_a_reviewer_reads_records`: viewer 403, stranger 404, no PubMed call, no unit spent. `test_records_have_a_quota_of_their_own`: the 21st is 429 with the message of the contract, and `units_left(CHECKS, "check", user)` is untouched.
  - `test_a_bad_body_is_refused`: `page` -1 and 100, `order` "newest", blank query, an unknown key → 422.
  - In `test_strategy_privacy.py`, `test_records_leak_no_query_title_or_abstract`, with the real client over a `MockTransport`: success, 502 (a time out, and an EFetch 200 with `<eFetchResult><ERROR>` that holds a marker) and 422 `RANDOM_TOO_LARGE`; `assert_sent_nowhere` for the marker and for a word of the query, of a title and of an abstract; the errors hold none.
  - Unit: `test_the_records_limit_is_above_the_quota`; `test_record_lists_have_a_quota_of_their_own`; the handler called through `__wrapped__` returns the envelope with `trace_id`.
- [ ] **Step 3: Run red.** `cd backend && pg uv run pytest tests/integration/test_pubmed_records.py tests/integration/test_strategy_privacy.py tests/unit/test_search_route_limits.py tests/unit/test_search_quotas.py tests/unit/test_pubmed_searches_endpoint_unit.py -q`. Expected: import errors for the units, 404 for the route.
- [ ] **Step 4: Implement**, then `npm run generate:api-types`. Expected: `git diff --stat` shows only the new path, the three schemas and what names them.
- [ ] **Step 5: Docs.** `backend/AGENTS.md`, after "Counting a query in a source": "**Reading records of a query** → `search.records.read_records`; never EFetch from a route." `search-preview.md`: a section "Records" with the contract table (503 included), the order rule and "`best` stores nothing". `last_reviewed` = the day.
- [ ] **Step 6: Run green**, the same command plus `tests/unit/test_pubmed_client.py`: all pass. Both gates. **Commit** `feat(search): read ten records of a query, by relevance or at random`.

### Task 3: A check that fails keeps the last total

Spec 4.6: on an error the last result stays, dimmed, with **Check again**. Today it vanishes: `useStrategyCheck` leans on `keepPreviousData`, which holds only while the new check is pending, so after a failed check `result` and `askedText` are `undefined` and nothing knows that what stood there was of an earlier query. Task 4 builds on this.

**Files:** Modify under `frontend/`: `hooks/search/useStrategyCheck.ts`, `components/search/strategy/StrategyCheckPane.tsx`, `lib/copy/strategy.ts`. Test: `test/components/StrategyCheckPane.test.tsx`.

**Interfaces.** `StrategyCheck` keeps its shape. What changes: `result`, `askedAt` and `askedText` are the last answer of this project, also after a failure, and `failed` stands beside them. So "the saved query has a checked count" is exactly `result !== undefined && askedText === queryText`.

- [ ] **Step 1: Failing tests:**
  - "a check that fails keeps the last total": 812 on screen; `pubmed.answer` becomes a 502; type " more". After the second check: "812 records on…" still there inside `opacity-60`, "This result is about an earlier query.", "Not checked: PubMed did not answer", **Check again**, and no Run button. Then `answer` gives 5 and Check again → "5 records on…", the sentence gone.
  - "while the total is asked it says Checking PubMed": `hold('check')`, type " more" → after the second check left, "Checking PubMed" and the dimmed 812.
- [ ] **Step 2: Run red.** `npm run test:run -- StrategyCheckPane useStrategyCheck`. Expected: "812 records on" not found after the failure; "Checking PubMed" not found.
- [ ] **Step 3: Implement.** In the hook, `placeholderData` goes. The last answer is kept in state set during render, with its `projectId`, and read when `check.data` is undefined: one way to keep it, for pending and failed alike.

  ```ts
  const [kept, setKept] = useState<{projectId: string; answer: Answer} | null>(null);
  if (check.data && check.data !== kept?.answer) setKept({projectId, answer: check.data});
  const last = check.data ?? (kept?.projectId === projectId ? kept.answer : undefined);
  const data = queryText === null ? undefined : last;
  ```

  In the pane, `outdated` stays as written and is now true after a failure too. Run is drawn only when `!failed`, as it is in effect today. The pane's `t('search', 'checking')` becomes `t('strategy', 'checkingPubmed')`; the paste box and the known articles keep theirs.
- [ ] **Step 4: Run green**, the same command: all pass, "an answer for an older query is dropped" and "counts wait for the check, five terms a call" unchanged.
- [ ] **Step 5: Frontend gates. Commit** `fix(search): keep the last total when a check fails`.

### Task 4: Best match in the results pane

**Files:** Create under `frontend/`: `hooks/search/usePubmedRecords.ts`, `components/search/strategy/PubmedRecords.tsx`, `test/components/PubmedRecords.test.tsx`, `test/pubmedRecordsService.test.ts`. Modify `services/searchService.ts`, `lib/query-keys/screening.ts`, `components/search/PubmedCheckResult.tsx` (optional `outdatedId`), `components/search/strategy/{StrategyCheckPane,StrategyView}.tsx`, `lib/copy/strategy.ts`, `test/helpers/searchHarness.tsx`, `test/components/StrategyCheckPane.test.tsx`.

**Interfaces.** Consumes Task 2 types, `StrategyCheck` of Task 3, `ArticleViewButton`, `StructuredAbstract`, `RecordTerms` (pass `{mesh_terms: record.mesh, keywords: null}`), `pubmedUrl`, `doiUrl`, `isRouteMissing`, `isAnswerLost`, `focusableUntilBlur`. Produces:

```ts
export type RecordsOrder = PubmedRecordsQuery['order'];
export function readPubmedRecords(projectId: string, query: string, order: RecordsOrder, page: number): Promise<ErrorResult<PubmedRecordsRead>>;
pubmedRecords: (projectId, queryText: string | null, order: RecordsOrder | null, page: number)  // beside pubmedCheck, outside `project`
export interface PubmedRecordsState {
  order: RecordsOrder | null; page: number;
  shown: {read: PubmedRecordsRead; askedText: string; order: RecordsOrder; page: number} | null;  // the last answer
  loading: boolean; failed: Error | null;                  // of the page now due; none while `askedText` is null
  show(order: RecordsOrder): void; again(): void;          // `another()` comes in Task 5
}
/** `askedText`: the saved query, or `null` while it has no checked count above 0. Nothing is asked while not `visible`. */
export function usePubmedRecords(projectId: string, askedText: string | null, visible: boolean): PubmedRecordsState;
export function PubmedRecords(props: {
  projectId: string; check: StrategyCheck;
  queryText: string | null;  // the saved query
  outdated: boolean;         // the pane's own: an edit not saved, or no checked count for the saved query
  outdatedId: string;        // of the sentence that says so beside the total
  visible: boolean;
}): ReactNode;
```

`StrategyView` passes its `visible` to `StrategyCheckPane` (new prop), which passes it on.

**The hook.** State is `{order, page, text}`; a page counts only while `text === askedText`, else it is 0, so no effect resets it. `enabled` = `visible`, an order was pressed, and `askedText !== null`. Other options as `useStrategyCheck` (`staleTime: Infinity`, no refetch on focus or reconnect, `retry: false`). The answer carries its own text, order and page. The last answer is kept in state set during render, as in Task 3; it belongs to one `projectId`.

**What is drawn**, in this order of decisions. `PubmedRecords` is mounted for every `canReview`, so its status container is always there; the rest is drawn once `check.result` exists.

```ts
const count = check.result?.count ?? 0;
const records = usePubmedRecords(projectId, !outdated && count > 0 ? queryText : null, visible);
const list = count > 0 ? records.shown : null;                       // 0 records: no old list
const earlier = list !== null && (outdated || list.askedText !== queryText);
const dimmed = earlier || records.loading || records.failed !== null;
const off = outdated || earlier;                                     // all three buttons
// Why they are off: the sentence over the list, else the one beside the total.
const offReason = earlier ? earlierId : outdated ? outdatedId : undefined;
```

`askedText` is `null` while `outdated`, so a failed check asks for no records and only one Check again stands in the pane.

**The list.** Place: a `section` after `KnownArticles`, before the privacy line. Heading `records`; a `div role="group"` labelled `recordsOrder` with the order buttons. They are plain buttons with `aria-pressed`, never radios or a `ToggleGroup`: a press asks PubMed and a second press goes back to the first ten, and with radios an arrow key would ask too. Their look is the pill (`ui/pill.ts`) through the existing `ArticleViewButton` (`active`, `disabled`, `describedById`); it still calls `onClick` when `aria-disabled`, so the handler returns at once while `off`. With a count of 0 the buttons are not drawn.

The one `role="status"` container, always mounted and empty until there is something to say, holds: the earlier sentence (`strategy.resultOutdated`, `earlierId`) when `earlier`; then one of `checkingPubmed`, the failure, `recordsNone` (count 0 and not `outdated`), or the range of `list`; then `recordsNotShown`. **Check again** stands beside it, not in it. Failure text: `isRouteMissing` → `search.errUnavailable`; no answer or `EXTERNAL_SERVICE_ERROR` → `recordsFailed`; else `searchErrorMessage`. Pressing Check again gives the focus to the `section` first (`focusableUntilBlur`), because the button goes.

Rows are a `ul` (`opacity-60` when `dimmed`) with hairlines, no card: a button over the whole row with `aria-expanded` and `aria-controls`, `min-h-11` on touch, title 14px medium, below it journal · year muted (a missing one leaves no dot). Opened: abstract or `screening.noAbstract`, MeSH line, `openInPubmed`, DOI link; both links `target="_blank" rel="noopener noreferrer"`. Several may be open; a new page starts closed (key = pmid within the answer). Text wraps with `break-words`. Title and abstract are text nodes, never HTML.

- [ ] **Step 1: Harness.** `servePubmed()` also answers `RECORDS_URL`: `records: [] as PubmedRecordsQuery[]` (bodies), `recordsAnswer(body) → PubmedRecordsRead | Response`, `hold('records')`. Helper `recordsRead({count, page, n, not_shown})` with titles "Record 1" and so on. In the tests "the list" is the `section` of the heading "Records"; the sentence on the earlier query also stands beside the total, so it is looked for inside that section.
- [ ] **Step 2: Failing tests** in `PubmedRecords.test.tsx`, through `renderSearch(STRATEGY_PATH)`:
  - "nothing is asked for before Best match is pressed": the check has answered, `records` is `[]`; the button has `aria-pressed="false"`; after the press `"true"`, one body `{query_text, order: 'best', page: 0}` and "Records 1 to 10 of 1,234".
  - "an abstract opens on press, two at once, with its MeSH headings": `aria-expanded` changes; the first stays open.
  - "links open PubMed and the DOI in a new tab": exact `href`, `target`, `rel`.
  - "a title with markup is shown as text": `<img src=x>` is read as text, no `img` in the list.
  - "says how many cannot be shown": `not_shown: 2` → "2 of these records cannot be shown here: a book, or a record without details."
  - "a query with no records says so and asks nothing": count 0 → "No records.", no Best match, no request.
  - `describe('of which query')`, each after Best match has shown the ten of "asthma":
    - "after an edit the list is dimmed and said to be of an earlier query": old titles stay, `opacity-60`, the sentence, the button `aria-disabled` with it as accessible description, and a press sends nothing; after save and check, one request with the new text and page 0.
    - "the check of a new query fails": edit, the check is a 502 → the same four things, one **Check again** in the pane, no records request; it answers → the new titles, not dimmed.
    - "a new query with no records shows no old list": the new count is 0 → "No records.", no old title, no sentence, no records request.
    - "the records of a new query are on their way": `hold('records')`, the new check has answered → old titles dimmed, the sentence, "Checking PubMed", Best match off with the sentence as its description; released → only the new titles, not dimmed, no sentence.
    - "the records of a new query fail": 502 → old titles dimmed, the sentence, "PubMed did not answer."; Check again sends the new text.
    - "a late page of an earlier query never shows": hold the records of the first query, edit and let the new query answer, release → only the new titles.
  - "PubMed that does not answer says so, with Check again": the first press of Best match gets a 502 → "PubMed did not answer." inside the status container, which is the same element as before the press; Check again sends the same body; focus is in the pane.
  - "hidden, the view asks for no records, and asks once on return": Best match, then an edit, and leave for the document before the save and the check land ("Document view", as "hidden, the Search view opens no dialog and asks for no suggestion" in `protocolSearchView.test.tsx` leaves); wait until the check of the new text has been answered → no new body in `records`; "Strategy view" → exactly one, with the new text and page 0.
  - "an older server says it is not available": `it.each` of 404 without the envelope, 405, and 503 `NCBI_EMAIL_NOT_CONFIGURED` → `search.errUnavailable`; the total still stands. "too many lists in a minute": 429 → `search.errTryLater`.
  - "a viewer has no records and asks for none": `queryByRole('button', {name: 'Best match'})` is null, no heading "Records"; "the list has no checkbox and no import".
  - Service: "the query is in the body only" (URL has no query text; `localStorage` and `sessionStorage` unchanged); "a page that takes 45 seconds still arrives" (fake timers: not refused at 45 s, refused at 60 s).
  - Changed in `StrategyCheckPane.test.tsx`: "the PubMed notice and credit are shown" is renamed "the PubMed notice names showing records" and expects `/Checking, showing records or running sends this text to PubMed/`; tests that read "Add a term to see how many records PubMed has." read "Add a term to see records.". `PastePubmedPanel.test.tsx` does not change.
- [ ] **Step 3: Run red.** `npm run test:run -- PubmedRecords pubmedRecordsService StrategyCheckPane`. Expected: no button "Best match"; the two changed sentences not found.
- [ ] **Step 4: Implement** with one order button, Best match. `grep -rn "how many records PubMed has" frontend` must be empty after. **Run green**, the same command plus `PastePubmedPanel useStrategyCheck`.
- [ ] **Step 5: Frontend gates. Commit** `feat(search): show the best matches of a strategy beside it`.

### Task 5: Random 10 and Another 10

**Files:** Modify under `frontend/`: `hooks/search/usePubmedRecords.ts`, `components/search/strategy/PubmedRecords.tsx`, `lib/search/searchErrors.ts` + `searchErrors.test.ts`, `lib/copy/strategy.ts`, `test/components/PubmedRecords.test.tsx`. Create `test/components/PubmedRecords.lastPage.test.tsx` (it mocks the hook, which the other file must not).

**Interfaces.** Consumes the hook, the component and the harness of Task 4. Produces `another(): void` on `PubmedRecordsState`; `isRandomTooLarge(error: unknown): boolean`. The hook takes a fourth argument: `usePubmedRecords(projectId, askedText, visible, randomClosed: boolean)`. Constant `LAST_PAGE = 99` in the hook.

**Behaviour.**
- The order buttons stand left (Random 10 is a second plain button with `aria-pressed`, like Best match), **Another 10** (ghost, `size="xs"`) right; the row wraps when narrow. Another 10 shows once a list is shown.
- Another 10 is always switched off by `aria-disabled`, so it keeps the focus, and its handler then does nothing. Off, with `aria-describedby` on the line that says why: list of an earlier query (the reason of Task 4); a page that failed (the failure line; Check again asks for it); the end. While a page loads it is off too, and "Checking PubMed" says why.
- The end: `recordsEnd` when `(shown.page + 1) * 10 >= shown.read.count`, else `recordsLastPage` when `shown.page` is 99. The line stands in the status container of Task 4, after the range.
- `randomExpected` stands above a random list (`shown.order`), outside the status container.
- Random with `check.result.count > check.result.limit` asks nothing: the component passes that comparison to the hook as `randomClosed`, and the hook, which holds the order, is not enabled while the order is `random` and `randomClosed` is true. `randomTooLarge` is said in the status container, with no list and no Check again. A 422 `RANDOM_TOO_LARGE` shows the same with the numbers of its `details`. In both cases `list` of Task 4 is `null`, so the order buttons stay on and Best match works.

- [ ] **Step 1: Failing tests:**
  - "Random 10 asks for a random page and says most are not relevant": body `{…, order: 'random', page: 0}`, "Random records 1 to 10 of 1,234"; Random 10 has `aria-pressed="true"`, Best match `"false"`.
  - "Best match is a button that is pressed, and an arrow key asks nothing": both found by role `button`; focus on Best match, ArrowRight and ArrowLeft → no request; Tab, then Enter → one with `random`.
  - "Another 10 asks for the next page of the same order": page 1, titles replaced, "11 to 20", button still focused, opened abstracts closed.
  - "Another 10 on its way dims the ten before it": `hold('records')`, press → the old ten stay with `opacity-60`, the status container reads "Checking PubMed", Another 10 is `aria-disabled` and a second press sends nothing; no sentence on an earlier query; released → "11 to 20", not dimmed.
  - "a change of order on its way dims the last list": the same with Random 10 after Best match; released → the random ten.
  - "a change of order, a press on the same order, and a new query start at page 0": three cases (`it.each`).
  - "a page seen before is not asked for again": Best match, Another 10, Best match → two requests. With `renderSearch(STRATEGY_PATH, {queries: {gcTime: Infinity}})`: by default the harness forgets a page as soon as it is left.
  - "after the last record Another 10 is off and says so": count 25, page 2 → "Records 21 to 25 of 25"; Another 10 is `aria-disabled` with the description "Those are all the records.", which stands in the status container; a press sends nothing.
  - In `PubmedRecords.lastPage.test.tsx`, "at page 100 Another 10 is off and says only the first 1,000 are shown": `PubmedRecords` with `usePubmedRecords` mocked to `page: 99`, `shown.page: 99`, count 1,234 → `aria-disabled`, accessible description exactly "Only the first 1,000 records can be shown here.", in the status container; "Those are all the records." absent; a press does not call `another`. With count 1,000 it is "Those are all the records.".
  - In `PubmedRecords.test.tsx`, "page 99 is the last the hook asks for": `renderHook` of `usePubmedRecords` brought to page 99; `another()` sends nothing.
  - "Random above 9,999 says why and asks nothing": the sentence is in the status container, no list, no Check again. "a refusal of the server says the same": count grown since the check, `details {count: 10400, limit: 9999}`; Best match then works.
  - "a failed Another 10 leaves the ten before it": the old ten dimmed, the failure in the status container, Another 10 off with it as description; Check again sends page 1; then "11 to 20".
- [ ] **Step 2: Run red.** `npm run test:run -- PubmedRecords searchErrors`. Expected: no button "Random 10"; `isRandomTooLarge` not found.
- [ ] **Step 3: Implement. Run green**, the same command plus `StrategyCheckPane`.
- [ ] **Step 4: Frontend gates. Commit** `feat(search): read ten records at random, and the next ten`.

### Task 6: The flow, the browser, clean up

**Files:** Modify `frontend/e2e/flows/search-planning.ui.e2e.ts`, `frontend/e2e/_fixtures/pubmed-route.ts`.

- [ ] **Step 1: Fixture.** `pubmedRoute` also answers `**/searches/pubmed/records` from a new option `records?: (body) => PubmedRecordsRead` beside `count`, default ten records, one with an abstract in sections, one without abstract, one with a title of 300 characters and a word of 180; it returns the bodies as `records`, beside `runs` and `checks`. The routes in `OUTSIDE` still fail the test.
- [ ] **Step 2: Flow**, one new case "reads records of the strategy": open the strategy → total → no records request yet → Best match → ten titles → open two abstracts → Another 10 → Random 10 → edit a term: the list is dimmed and says so → after the check, page 0 of the new query. Then by keyboard alone: Tab between the order buttons (an arrow key sends no request), Enter on one, Enter on a row, Tab to its links. At 390 px `scrollWidth <= clientWidth`. Axe: no violation in the pane, light and dark. No console error. The case "a viewer reads" also asserts 0 records requests and that no button "Best match" exists.
- [ ] **Step 3: Run.** `npm run test:e2e:local -- flows/search-planning` (with `flows/`: a bare `search-planning` also matches the path of a worktree of that name and selects every test). Expected: all pass. Then the whole suites: `cd backend && pg uv run pytest -q` and `npm run test:run`: no failure.
- [ ] **Step 4: Browser check** (PubMed answered by the fixture; use the `design-review` skill). Write each line's result in the report, with a picture of 1, 2 and 4, and of 3 when it is done here:
  1. Desktop 1440: total, known articles, records, privacy line, credit; the pane scrolls by itself; one filled primary button.
  2. 1024: order buttons and Another 10 do not collide; long titles wrap.
  3. 390, touch: done by the **second** of slices `titles` and `workspace` to merge, with both in the tree, because `workspace` moves the results under the concepts. The records are under the concepts, not above them; rows at least 44px high; no sideways scroll, also with abstracts open; the row of buttons wraps. If this slice merges first, the PR text says that `workspace` owes this check; if second, it gives the result.
  4. Dark: dimmed list still readable; focus ring seen on order buttons, rows and links.
  5. Keyboard: order buttons → Another 10 → rows → links; focus never lost after Another 10, Check again, or a change of order.
  6. Reader (VoiceOver): the order buttons have a name and say pressed or not, a row says expanded or collapsed, the range is said once per page, a failure, the refusal above 9,999 and the end are said when they come, the reason of a button that is off is read.
  7. Viewer: "Only reviewers and managers can check PubMed.", no records part. Network: no request for records.
  8. No PICO colour anywhere in the list; nothing in local or session storage; the query in no URL.
- [ ] **Step 5: Merge `dev`** in; if API types changed there, regenerate. Both gates and both suites again. `bash scripts/docs/check-frontmatter.sh` passes.
- [ ] **Step 6: Clean up.** Run the Python block of the recipe with only the `DROP DATABASE` statement and without the lines of `own`, then `rm ~/.cache/prumo-titles.env`. The PR text says: no migration, one new route, safe in either order of deploy, that real PubMed was not asked in any test, that an import whose EFetch answers with an error in XML now fails instead of listing its records as not found, and who does the 390 px check.
- [ ] **Step 7: Commit** `test(search): the records of a strategy, end to end`.
