---
status: shipped
last_reviewed: 2026-12-28
owner: '@raphaelfh'
shipped_on: 2026-12-28
---

# Search module, slice `report` Implementation Plan

> **Archived: historical record, not the current state.** Shipped in #1207.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A person opens Reporting > Search report, reads what was searched, where, when and how, and copies it as text or Markdown for the paper's supplement.

**Architecture:** One member read composes what exists: the counting rule of PRISMA (`identified_by_source`), the list of searches (`list_searches`), the protocol's query and a new total of the AI suggestions. In the browser one pure function turns the answer into a small document of sections; the page, the text and the Markdown are three drawings of it, so they cannot disagree. PRISMA and Methods get the two figures they lack.

**Tech Stack:** FastAPI, SQLAlchemy 2 async, Pydantic; React 19 + React Compiler, TanStack Query, Tailwind v4/shadcn; pytest, Vitest + MSW, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-24-search-module-design.md` 4.3, 5, 7, 8.7, 10, 11. Where they differ, `docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-12-26-search-planning-design.md` wins.

**Migration:** none. Everything is stored already.

## What is done and what is missing

Read in the code on 2026-12-28 at `778f92dc`.

| Id | Today | This plan |
|---|---|---|
| P1 | The diagram and Methods share one count per source. Nothing puts it beside the searches | Tasks 2, 4 |
| P2 | The facts are stored, on two pages. No report. The use of AI is stored and never told | Tasks 2, 4 |
| P3 | Done elsewhere: the peer review is recorded in Planning > Search; other methods are the protocol's fields *Other sources* and *Unpublished studies*, edited there under *More* | Read only, no editor |
| P4 | Missing | Task 4 |
| P5 | The server sends `kind`; the diagram draws one flat list | Task 3 |
| P6 | The dates of the searches are in Methods. Records with no search are not told apart | Tasks 1, 3 |
| P7 | The ROADMAP has both mentions. No ADR and no reference page | Task 5 |

## Rulings

Each with what it costs if it is wrong.

- **R1. A view of Reporting, "Search report", after Methods** (`?tab=prisma&reportingTab=search`): Counts, Diagram, Methods, Search report, Audit log. The text for the paper comes before its supplement. The old spec made it the third view of a Search section that no longer exists. *Cost:* one registry line and one map entry move.
- **R2. One new route,** `GET /projects/{project_id}/reporting/search`, beside Methods: any member, 403 to a stranger, 60 a minute. Four reads joined in the browser could stand minutes apart and break P1's "one read". The route is one request, but each of its statements has its own moment: a search withdrawn between two of them can leave its source without a search until the next read. One snapshot for the request would need an isolation level that no session of the app sets. *Cost:* a route to retire.
- **R3. The report reuses `list_searches` and drops the withdrawn.** A second query for the same figures could disagree with Sources. *Cost:* some statements whose result is not shown (names, not-found ids); the number is fixed whatever the number of searches.
- **R4. Withdrawn searches are left out and not mentioned.** Sources says "no longer reported as a source". *Cost:* one line to add.
- **R5. Found, imported and identified are three words and are never compared, subtracted or summed.** *Found* is what the source reported for one search. *Imported* is what came in, records already in the project included. *Identified* is PRISMA's, per source. *Cost:* readers ask why they differ; one note answers, on the page while a source is open and always in the copy.
- **R6. Limits are told per search, from what that search kept,** never from today's strategy. Two cases never meet: only a search run in prumo has a snapshot (`pubmed_run.py`, `register_run.py`), and only the others can get a `limits_note` (`correct_search` refuses `run_here`), so neither wins over the other. A query pasted and run in prumo, or a strategy written as text without a note, says `Limits: any limits are part of the query; none was recorded separately.` "Not recorded" is only for a search made outside prumo without a note. *Cost:* an old search says "not recorded" where a person remembers more; its creator or a manager can correct it in Sources. For a search run in prumo nobody can, so it never says "not recorded".
- **R7. A search run on ClinicalTrials.gov says that no limit was sent.** Its snapshot holds the strategy's limits, but the renderer sends none (`render/clinicaltrials.py`). Printing them would be false. Nor did it run the query of a protocol version: its snapshot names the version whose strategy it was made from, so it says `Its concepts were taken from the strategy of protocol version 3.` *Cost:* none known.
- **R8. The strategy's facts come from where the Search view takes them** (`ProtocolState.tsx`, `inPlaceOf`). Known articles and peer review: the working document, else the protocol's; a working document without a review does not hide the protocol's. Both are often added after the save to the protocol, and the frozen copy does not have them. Reused strategies and filters: the protocol's document, else the working one, and that line says which. The working document counts also when it has no query yet (`saved_document`). *Cost:* a known article removed after the save is not told.
- **R9. Known articles: never "not tested".** This departs from the spec (4.1, P2): prumo knows only that none is listed; the team may have tested elsewhere. None: `Known articles: none recorded in prumo.` Else `3 known articles were listed to test the search. Result: not recorded; add it to your copy.` The words must be true on the page too, where nothing is edited. The result is not stored, and asking PubMed again would report today's answer as the past's. *Cost:* the author adds one sentence by hand. Keeping it needs a migration.
- **R10. AI use is a total per model:** whether the review question went with it, and how many terms were *offered* (candidates left after the checks, not all that the model wrote), accepted, dismissed or not decided. A run counts when it has a generation snapshot, also when it failed or was killed. One still open before its deadline is left out: it has no result yet. A total of 0 reads `no term was offered`, never "suggested none", which nothing stored proves. No person, key, connection, token count, term or date is sent. *Cost:* a manager who wants who and when opens the audit log; a report copied during a run (3 minutes at most, once claimed) misses it.
- **R11. Methods tells those terms in its one `AI use:` line,** after the statement on pre-screening, only when there were some runs. "No AI pre-screening is recorded." then never stands alone in a project where AI offered terms. *Cost:* one sentence in a draft that the author edits.
- **R12. The diagram groups by Databases, Registers and Other only when a logged search names a source of the project.** PubMed, RIS files and Zotero without a search go under Databases (P5), ClinicalTrials.gov under Registers, by hand and the rest under Other. P5 asks for this in words, so an unnamed file stands under Databases until the owner says otherwise (open question); the report says of the same records `No search recorded`. Headings carry no figure. Counts stays flat: P5 names the diagram. What is a register is one rule, `isRegister` of `sourceGroups.ts`, for Sources, the diagram and the report. *Cost:* the figure can name an origin that prumo does not know; one line of `flow.ts` changes it.
- **R13. "No search recorded" is counted by the rule that counts everything else,** in its one statement, as two dates and a number per source. An article found first without a search and later by a logged search of the same source counts as searched. *Cost:* where those two gave different ids for one article, the number is one too low.
- **R14. Never "not searched".** A name of the protocol's Databases field with no live search stands in the section *Planned databases*, as `With no search recorded: Scopus; LILACS.` Names are matched by `sourceOfName` and `keyOf`, as in Sources, so the two pages agree. When the name holds that of a source with a live search (`Embase (Ovid)`), it is not listed as missing: `Embase (Ovid): a search of Embase is recorded. Check that it is this one.` *Cost:* a line to check where the search was in fact missing.
- **R15. Searches split by date stay separate.** Nothing stored says that two are parts of one, so nothing is merged. *Cost:* more entries.
- **R16. What prumo does not hold is said as "not recorded",** and only where a person can fill it: platform, number found, query and limits of a search made outside prumo. A search run in prumo names its platform from its source: `PubMed (NCBI), searched from prumo` or `ClinicalTrials.gov, searched through its API from prumo`. An empty field is never filled from a neighbour. *Cost:* a longer text for old projects.
- **R17. Duplicates have no section.** The copied text ends with one line for PRISMA-S item 16: `Deduplication: see the Methods text and the PRISMA flow diagram.` *Cost:* two pages to copy from.
- **R18. No colour but one:** the existing attention state, for a search whose import is not complete. *Cost:* none; the words say it too.
- **R19. A strategy saved by a newer prumo does not close the report.** That part says that it cannot be read now; the rest shows. *Cost:* a partial report during a deploy; it is said in the copied text too.
- **R20. `source_payload` is left out.** The browser loads that column for the whole library to show an 80-character preview. An approved spec (`2026-10-24-server-driven-article-list-design.md`, "every list column stays") replaces it by a preview made by the server, and the owner ruled on 2026-12-27 that the Articles table keeps its columns. Dropping it here breaks both; doing it right is that spec's work, not a report's. *Cost:* the library stays heavy until then.
- **R21. The peer review is compared with what was run,** not with the protocol: the reviewed query against each live PubMed search (`same_query`). It says which searches ran it, or that none did, and that it covers the PubMed query only. *Cost:* a review of a query that was later split by date reads "none", which is true to the letter.
- **R22. Dates of a source are those of its live searches,** also one with no result, a reason or a failed import. `identified` gives dates only for searches that found a record, so it gives the counts here and never the dates. Words: `Last searched Jun 1, 2026 (2 searches, first Mar 1, 2026).`, never "Mar 1 to Jun 1", which reads as one search or as coverage. *Cost:* Methods keeps its own rule, the searches that found a record, so its words say that: `first search with records Mar 1, 2026, last search with records Apr 1, 2026`, never "last searched". It names a search without records in its own sentence.
- **R23. The copy says what it is:** the review title (else the project's name) and `Generated from prumo on {date}; figures as of that date.` The date is that of the read. *Cost:* none.
- **R24. The page is short, the copy is whole.** On the page every source, and every section after them, is one closed row with a summary; what is missing stands once, in *To complete before you submit*. *Cost:* one more click to read a query.

## PRISMA-S, item by item

| Item | Where the report gets it | When it has nothing |
|---|---|---|
| 1 Database name | source of each search | |
| 2 Platform, several databases at once | `platform`; for a search run in prumo, its source (R16) | "Platform: not recorded", only for a search made outside prumo |
| 3 Study registries | sources of kind `register`: `This source is a study register.` under the source | that line is not drawn |
| 4 Online resources and browsing, 5 citation searching, 6 contacts, 7 other methods | the protocol's *Other sources* and *Unpublished studies*, as written, under "Written in the protocol" and each under the name of its field, then the line that prumo does not record whether it was done | "Nothing recorded in the protocol", and the same line |
| 8 Full strategies | query, how it was recorded, PubMed's reading, skipped parts | "The query was not kept" |
| 9 Limits | R6, R7 | "none"; "part of the query"; "not recorded", only for a search made outside prumo |
| 10 Search filters, 11 prior work | `reused` | "None recorded" |
| 12 Updates | each search of a source with its own date | |
| 13 Dates | `searched_on` of every live search, R22 | always there |
| 14 Peer review | name, date, and which searches ran the reviewed query (R21) | "None recorded" |
| 15 Total records | found per search, identified per source | "Found: not recorded" |
| 16 Deduplication | the closing line of the copy (R17) | |

The protocol tells what was planned, or that it was not: "Unpublished studies" is asked as a yes or no question. The report never says that it was done, and says that it cannot know.

## Global Constraints

- Worktree `/Users/agent/claude-remote/Apps/prumo/.claude/worktrees/search-report`, branch `feat/search-report`. Every shell command starts with `cd` to it. One PR to `dev`, squash.
- **Start gate:** `git fetch origin dev && git merge origin/dev`; `ls docs/adr | tail -2` (0031 is free on 2026-12-28; else the next number everywhere); `test -f backend/app/services/search/listing.py && test -f frontend/lib/search/sourceNames.ts || echo STOP`; `npm ci --prefer-offline` if `node_modules` is empty.
- English only. Text through `t(ns, key)`. No file above 800 lines. No baseline grows. Replaced code is deleted in the same task.
- The local database is shared: never `make db-fresh`, `make reset-db` or a migration on it. Backend tests run on a private database: the recipe "Private database" of `2026-12-26-search-planning-server.md`, with `~/.cache/prumo-report.env`, `REPORT_DB` and `prumo_report_private`. `pg` below is that function. Dropped in Task 5. *(Task 5 ran without it, on the shared database: no migration here.)*
- Never print `backend/.env`. Never bare `git stash`. No test calls PubMed, ClinicalTrials.gov or a model.
- Query text, terms, protocol text, names and known articles go in no log, span, error, URL, storage or cache key.
- Text of a person is drawn as text nodes, never HTML, and escaped in Markdown.
- Integration before mocks. Each route has an integration test and a direct test of its coroutine.
- After a change of a public schema: `npm run generate:api-types`, and commit both files.
- Commits end with `Co-Authored-By: Claude Code <noreply@anthropic.com>`, as those of the repository.

**Gates**, at the end of every task; expected exit 0 and no `FAIL`. Tasks 1 and 2: both halves. Tasks 3 and 4: the second. An export lands in the task of its first production use, so knip finds nothing.

```bash
make lint-backend
(cd backend && uv run python ../scripts/vulture_baseline.py --baseline .vulture_baseline --exec)
for c in scope_guards layered_arch api_response_envelope response_descriptions file_size protocol_boundary rls_coverage; do backend/.venv/bin/python scripts/fitness/check_$c.py || echo "FAIL $c"; done

npm run typecheck && npm run lint && npx knip --no-tag-hints && npx knip --production --no-tag-hints
for c in copy_keys react_query_keys frontend_data_path ui_primitives button_scale file_size; do python3 scripts/fitness/check_$c.py || echo "FAIL $c"; done
```

## Review Focus

| # | What goes wrong | Pinned in |
|---|---|---|
| 1 | The report and the diagram count differently | Task 2, `test_identified_is_the_diagrams` |
| 2 | The limits of a strategy are printed for a search that did not send them | Task 2, register case |
| 3 | A viewer learns whose key or who asked | Task 2, `test_ai_use_names_no_person` |
| 4 | A backtick, a `|` or a heading in a query or name breaks the Markdown | Task 4, golden |
| 5 | A project without searches changes its diagram or its Methods | Task 3, old tests unedited |
| 6 | The counting statement joins two large sets and does not finish | Task 1, `test_a_large_project_is_read_in_one_statement` |
| 7 | "None", "not recorded" and "part of the query" are mixed up | Tasks 2, 4 |
| 8 | "No search recorded" for a source whose logged search found nothing or failed | Task 4, three cases of `searchReport` |
| 9 | A peer review added after the save to the protocol is told as none, or seems to cover a query it did not read | Task 2, `test_peer_review` |
| 10 | One unreadable record warns for ever | Task 2, `test_unfinished` |
| 11 | An old answer from the cache is read or copied | Task 4, seeded cache |

---

### Task 1: Records with no search recorded (server half of P6)

**Files:**
- Modify: `backend/app/schemas/prisma.py`, `backend/app/services/search/identified.py`, `frontend/types/api/{openapi.json,schema.d.ts}`
- Test: `backend/tests/integration/test_identified_by_source.py`; `backend/tests/integration/test_screening_production_fixture.py` (its literal PRISMA row gains the three fields)

**Interfaces, produces:** three fields of `PrismaSourceCount`, optional in the generated type, so that an answer of an older server and the old fixtures still fit. `default=0` would make the number required there (`arbitrators`, `screening_began`); a factory does not (`SearchListRead.compared_with`). A default of null is optional already.

```python
    # Always sent; the factory only makes it optional in the generated type, for an older API.
    unsearched_count: int = Field(
        default_factory=lambda: 0,
        description="Of `count`, the records that no logged search of this source found.",
    )
    first_unsearched_import: datetime | None = Field(
        default=None,
        description="Earliest import of an article of this source with no search recorded. Null "
        "when there is none, also with `unsearched_count` above 0: the record is then one more "
        "of an article that counts under another source or that a search of this one found.",
    )
    last_unsearched_import: datetime | None = Field(
        default=None, description="Latest import of such an article; null as above."
    )
```

`unsearched_count` can be above 0 with both dates null: an article of a logged Embase search that a PubMed run without a search also matched gives PubMed `count` 1, `unsearched_count` 1, no dates. So does a further PMID that only a run without a search gave to an article a PubMed search found. Tasks 3 and 4 then write the count and no date.

The statement stays one and joins no two sets of the project's size:

1. After `owned`, a CTE `sourced`: `owned.*` with `max(src) FILTER (WHERE n = own_n) OVER article AS own_src` and the same for `own_lbl`.
2. `origin` reads `sourced`, still one group per article, and adds `coalesce(bool_or(live AND logged AND src = coalesce(own_src, art_chan) AND lbl = coalesce(own_lbl, '')), false) AS searched`.
3. `held` adds `bool_or(logged) AS logged`. In the second part of `parts`, a group `HAVING` nothing logged counts as unsearched: carry `bool_or(logged)` out of `further` and count with `FILTER (WHERE NOT logged)`.
4. `parts` gains the three columns: from `origin`, `count(*) FILTER (WHERE NOT searched)` and the min and max of `created_at` under the same filter; from the other parts 0 or the count of point 3, and null dates.
5. The outer query sums the count and takes min and max.

- [x] **Step 1: Failing tests.**
  - `test_the_read_returns_every_field` gains the three fields: PubMed without a search → 1 and its dates; Embase → 0, null, null; manual → 1.
  - `test_a_source_with_searched_and_unsearched_records`: PubMed, two articles of a run without a search and three of a logged run → `count` 5, `unsearched_count` 2, dates of those two only.
  - `test_a_later_search_of_the_same_source_covers_the_record`: one article by a run without a search, then found by a logged PubMed search → 0.
  - `test_a_search_of_another_source_does_not_cover_it`: the later search is Embase → PubMed 1, Embase 0.
  - `test_a_withdrawn_search_covers_nothing`: → its article is unsearched.
  - `test_a_further_id_of_a_run_without_a_search_is_unsearched`: one article, two PMIDs, no search → `count` 2, `unsearched_count` 2.
  - After the review: `test_a_match_by_a_run_without_a_search_is_unsearched_and_has_no_dates` and `test_a_further_id_of_a_searched_article_is_unsearched_and_has_no_dates` (the null cases above), `test_a_search_that_did_not_find_the_record_does_not_cover_it` (`failed`, `not_found`) and `test_a_withdrawn_file_import_covers_nothing` (its article falls back to `ris`).
  - `unsearched_count` is never negative nor above `count`: an assertion of `_rows`, so every case of the file checks it.
- [x] **Step 2: Run red.** `pg uv run pytest -q tests/integration/test_identified_by_source.py` in `backend`. Expected: FAIL, `PrismaSourceCount` has no `unsearched_count`.
- [x] **Step 3: Implement. Run green.** All old cases pass unedited, but for the one that lists every field. `PRISMA_STATEMENTS` stays 14 and `BUDGET_MS` 1,500: if the large project is over it, the shape is wrong, not the budget.
- [x] **Step 4:** `npm run generate:api-types`; `grep -c 'unsearched_count?: number' frontend/types/api/schema.d.ts` prints 1 or more. `pg uv run pytest -q tests/integration/test_reporting_methods.py tests/unit/test_prisma_endpoint_unit.py tests/unit/test_prisma_invariants.py`. Expected: pass. Gates, `flow.test.ts` unedited. Commit `feat(search): PRISMA tells the records that no search found`.

---

### Task 2: The report's read

**Files:**
- Create: `backend/app/schemas/search_report.py`, `backend/app/services/search/report.py`
- Modify: `backend/app/api/v1/endpoints/reporting_methods.py`, `backend/app/repositories/search_suggestion_repository.py`, `backend/app/services/search/{suggestions,protocol_query,listing}.py`, `backend/app/schemas/reporting_methods.py`, `backend/app/services/reporting_methods_service.py`, `backend/AGENTS.md` (which protocol fields `protocol_query` reads), API types
- Test: create `backend/tests/integration/test_search_report.py`, `backend/tests/unit/test_search_report_endpoint_unit.py`; modify `backend/tests/integration/{test_reporting_methods,test_search_suggestion_repository}.py`

**Interfaces, produces:**

```python
# schemas/search_report.py
LimitsState = Literal[
    "listed", "none", "note", "not_sent", "in_query", "not_recorded", "unreadable"
]

class SearchReportRun(BaseModel):
    id: UUID
    source: SearchSource
    source_label: str | None
    kind: SearchKind
    platform: str | None
    searched_on: date
    query_text: str | None
    query_origin: QueryOrigin
    reading: str | None
    skipped: list[str]
    register_run: RegisterRunRead | None
    found: int | None            # reported_count; null: not recorded
    imported: int
    refused: int
    not_found: int
    unreadable: int              # came back, could not be read; never comes in by a retry
    not_imported_reason: str | None
    unfinished: bool
    limits_state: LimitsState
    limits: Limits | None        # only with "listed"
    limits_note: str | None      # only with "note"
    protocol_version: int | None

class SearchReportPeerReview(BaseModel):
    name: str
    reviewed_on: date
    ran_in: list[UUID]           # live PubMed searches with exactly the reviewed query

class SearchReportStrategy(BaseModel):
    known_articles: int
    reused: list[ReusedSource]
    reused_from: Literal["protocol", "working"]
    peer_review: SearchReportPeerReview | None

class SearchAiUse(BaseModel):
    model: str
    question_sent: bool
    offered: int                 # candidates left after the checks
    accepted: int
    dismissed: int
    undecided: int

class SearchReportRead(BaseModel):
    title: str                           # the review title, else the project's name
    identified: list[PrismaSourceCount]
    identified_total: int
    searches: list[SearchReportRun]      # live only, oldest first
    strategy: SearchReportStrategy | None
    strategy_unreadable: bool
    databases: list[str]                 # the protocol's names, as written
    other_methods: str | None
    unpublished_studies: str | None
    ai_use: list[SearchAiUse]

# services/search/report.py
async def search_report(db: AsyncSession, *, project_id: UUID, user_id: UUID) -> SearchReportRead
# services/search/protocol_query.py
async def report_strategy(db: AsyncSession, project_id: UUID) -> ReportStrategy   # frozen dataclass
# services/search/suggestions.py: no role check; the caller has passed the project's gate
async def ai_use(db: AsyncSession, project_id: UUID) -> list[SearchAiUse]
# repositories/search_suggestion_repository.py
async def use_by_model(self, project_id: UUID) -> list[ModelUse]   # provider, model, question_sent, offered, accepted, dismissed
```

Rules:

- `identified` is `identified_by_source(db, project_id)`, called once. `identified_total` is its sum.
- `searches`: `list_searches(..., can_review=False, is_manager=False)`, without the withdrawn, by `searched_on`, `created_at`, `id`.
- `unfinished`: a file that is not `complete`; or an `import_run` whose `total - done` is above `unreadable_count`, whatever its status, since a worker can die after its last record; or, for a search made elsewhere, what its runs without a file left (Zotero, a list of PMIDs), from `unfiled_imports`: a record that failed and that no run of the search found, or a run that did not reach all its records (pending, stopped, cut by the limit, a page that failed, a collection edited between two of its pages). What a run answered is its events for a list of PMIDs, which goes on after a lost worker, and its counters for Zotero, which begins again on the same run and writes its events again: two partial deliveries must not add up to a whole one. `IMPORT_TIME_LIMIT` is a run cut short, like a page that failed. What a Zotero run did not read is stored on it (`failure_summary`) before its first item, so a worker that dies later leaves it told, and a task given up (`IMPORT_STALE`) does not write over it. *Cost:* the edit is seen by the collection's total: one item deleted and one added between two pages is not seen. Of several events of one record the best stands; an event that names no record answers for no other. *Cost:* a Zotero run whose first delivery died after its last item and whose second died earlier still warns. A later whole run of the same channel and collection clears it, a list of PMIDs only with no fewer records (a Zotero collection may have become smaller); records are counted without the repeats of a list (`repeated`), and a list's length is stored before its first answer. A retry of failed Zotero items (`retry_of`) is no read of the collection: it clears no other run and is not itself a run that stopped, since the failed items tell what is left. *Cost:* another list of PMIDs, longer, logged under the same search would clear it too, and so would any list when the stopped run was never started, whose length is not known. *Cost:* a run from before these facts were stored says what it said: its edited collection or its retry is not known, and a list with repeats that stopped can still warn. A record of such a run that could not be read is in `unreadable`. `done` counts an unreadable record as outstanding (`_outstanding_statement`), and no retry can bring it, so it is told apart in `unreadable` and does not make the import unfinished. It is not `can_retry`, which depends on who asks.
- Limits are one more statement over the project's searches with a snapshot, the withdrawn too: one withdrawn between the two statements still stands in the report, with its own limits. It selects by JSON path `document.version`, `document.mode`, `document.limits`, `document.limits_note` and `protocol_version`, never the document, which can be 1.1 MB. In order: `register_run` present → `not_sent`. With a snapshot: version other than 1 or 2, or an unknown mode → `unreadable`; mode `blocks`: limits that `Limits` refuses → `unreadable` (the schema error is not chained or logged), any limit → `listed`, else `none`; mode `text`: its note → `note`, else `in_query`. Without a snapshot: `run_here` → `in_query`; the search's `limits_note` → `note`; else `not_recorded`. No branch weighs a note of the search against a snapshot: no search can have both (R6).
- `report_strategy` stands in `protocol_query.py`, "the one place" that says what the protocol holds. It reads `live_state`, `current_strategy`, `find_query`, `document_of_source`, and the protocol's fields through `field_values(state.snapshot)`. The working document is `saved_document`, not `current_strategy`, which is `None` for a document with nothing to search yet; `current_strategy` serves only `find_query`. Reused: the document of origin `saved` → `protocol`, else the working one → `working`. Known articles: the working document's, else the protocol's (R8). Peer review: the working document's, else the protocol's, also when a working document without one stands beside it, as `inPlaceOf` does. No document at all → `strategy` null. `StrategyUnreadableError` from any → `strategy_unreadable`, and the protocol's fields are still returned. A blank text is null. `title` is `review_title`, else `state.project.name`.
- `ran_in`: `same_query` of the reviewed text with `query_text` of each live search of source `pubmed` that has one.
- `use_by_model` counts runs with a `generation_snapshot`, but not one that is `_open()` and `_in_time()`: provider and model from `generation_snapshot.engine`, `question_sent` from the snapshot, `jsonb_array_length(candidates)`, decisions grouped per run and candidate as `verdicts` does (accepted wins). `undecided = offered - accepted - dismissed`. The label is `_label`, as on the page. Rows are merged by label and question, in a fixed order.
- `MethodsFactsRead` gains `search_term_suggestions: list[SearchAiUse]`, `default_factory=list`, filled by the same `ai_use`, and `every_search_has_query: bool`, `default_factory=lambda: False`: the project has live searches and each holds its query.
- The route is a copy of its neighbour's form: `Depends(require_project_scope)`, `@limiter.limit("60/minute")`, `responses={403: ...}`. A docstring at the top of the file names both reads.

- [x] **Step 1: Failing tests** in `test_search_report.py`, with `client_as`, `SEED`, `make_project` and `helpers/search_events`:
  - `test_identified_is_the_diagrams`: two sources, one also with records without a search → `identified` equals `GET /prisma`'s, field by field, and the total too.
  - `test_found_and_imported_stand_per_search`: Embase found 812, two files → `found` 812 and `imported` of that search; another with `found` null.
  - `test_withdrawn_searches_are_left_out`; `test_searches_are_oldest_first`; `test_a_split_search_is_two_searches`.
  - `test_unfinished`, parametrized: completed with one `PARSE_ERROR` → false and `unreadable` 1; completed with one other failure → true; failed or running with a record left → true; failed with every record answered → false; a file not complete → true; completed whole → false.
  - `test_limits_are_those_the_search_kept`, parametrized over the states: listed with reasons; none; a text strategy with a note → `note`, without → `in_query`; a pasted query run in prumo → `in_query`; a search made outside prumo with a note → `note`, without → `not_recorded`; version 3 → `unreadable`; ClinicalTrials.gov with a snapshot that has dates → `not_sent` and `limits` null.
  - `test_changing_the_strategy_does_not_change_a_past_search`.
  - `test_strategy_facts`: reused from the protocol; from the working strategy when the protocol's text is typed, and when the query stands twice in it; no concept yet, one known article and one reused filter → both told; a known article added after the save to the protocol → counted; none → null.
  - `test_peer_review`: recorded after the save to the protocol → told; `ran_in` holds the PubMed search that ran the reviewed query, not one of an earlier query, not a withdrawn one, not an Embase search with the same text; only the protocol's strategy has it → told; the protocol's query is the reviewed one but another was run → `ran_in` empty.
  - `test_the_title`: the review title; blank → the project's name.
  - `test_an_unreadable_strategy_does_not_close_the_report`: 200, `strategy_unreadable`, searches and databases present.
  - `test_ai_use_counts_runs_with_a_snapshot`: a done run with 5 candidates (2 accepted, 1 dismissed, one of these by two people), a failed run with a snapshot, a run without one → one row 5, 2, 1, 2; the failed run alone → a row of zeros; a run with outcome `nothing` and `unknown_headings` 3 → a row of zeros; an open run in time → no row; the same run past its deadline → a row of zeros.
  - `test_ai_use_names_no_person`: the JSON of a viewer's answer holds none of `created_by`, `decided_by`, `connection_id`, `key_scope`, `prompt_tokens`, `request_id`, nor a term.
  - `test_a_viewer_reads_what_a_manager_reads`: equal answers. `test_a_stranger_is_refused`: 403. `test_another_project_never_leaks`.
  - `test_an_empty_project`: empty lists, nulls, zero.
  - `test_the_number_of_statements_is_fixed`: 1 and 12 searches, as `test_the_list_makes_a_fixed_number_of_statements`.
  - `test_no_text_is_logged`: the captured logs of a read hold neither query, protocol text nor reviewer name.
  - In `test_reporting_methods.py`: `search_term_suggestions` empty, and with one run; `every_search_has_query` false without a live search and when one of them lacks its query, else true.
  - After the review: `test_search_report_imports.py`, the imports of a search made elsewhere that came without a file.
- [x] **Step 2: Run red.** `pg uv run pytest -q tests/integration/test_search_report.py tests/unit/test_search_report_endpoint_unit.py`. Expected: FAIL, `ModuleNotFoundError: app.schemas.search_report`.
- [x] **Step 3: Implement. Run green**, plus `test_search_listing.py test_search_listing_register.py test_reporting_methods.py test_search_suggestion_repository.py test_suggestion_read.py`, unedited but for what is named above.
- [x] **Step 4:** `npm run generate:api-types`. Gates. Commit `feat(search): one read of what was searched, for the report`.

---

### Task 3: PRISMA by kind of source, and Methods (P5, P6, R11)

**Files:**
- Modify: `frontend/lib/reporting/{flow,methodsText}.ts`, `frontend/lib/copy/reporting.ts`
- Test: `frontend/lib/reporting/__tests__/{flow,methodsText}.test.ts`

**Interfaces, consumes:** `kind`, `unsearched_count`, `first_unsearched_import`, `last_unsearched_import`, `search_term_suggestions`, `every_search_has_query`. All are read as optional: an older server sends none.

`flow.ts`, private: `identifiedLines(identified): Line[]`. No row with a `kind` → today's lines. Else the headings in the order Databases, Registers, Other, each only with rows, and under each the rows in the server's order. The total stays last. Headings are lines like the others, so the box grows and the text alternative has them, there without the colon, because it ends each line with a full stop.

Copy: `groupDatabases: 'Databases:'`, `groupRegisters: 'Registers:'`, `groupOther: 'Other sources:'`, `mUnsearched: '; {{n}} of them with no search recorded, imported {{dates}}'`, `mUnsearchedUndated: '; {{n}} of them with no search recorded'`, `mDateRange: '{{from}} to {{to}}'`, `mSearchTerms: 'For the search, AI offered terms ({{model}}): {{accepted}} of {{offered}} were accepted.'`, `mSearchTermsNone: 'AI was asked for search terms ({{model}}); no term was offered.'`, `mSearchReport: 'The search strategies are in the search report (supplement).'`. `mSearchedRange` becomes `'first search with records {{from}}, last search with records {{to}}'` (R22). The sentences on terms follow the pre-screening statement inside the one `mAi` line (R11), one per model: the server sends a model twice when it was asked both with and without the review question, and Methods adds the two. `mSearchReport` stands after the sources and the searches without records, only with `every_search_has_query`: it speaks of all the strategies. The three `mSourceItem*` get `{{unsearched}}` before the closing bracket. It is filled only when the source has a searched date **and** `unsearched_count` is above 0. Dates follow the rule of `sourceItem`: one day or a range; without dates the clause ends after "recorded".

- [x] **Step 1: Failing tests.**
  - `flow`: `groups the sources by kind once a search is logged` (Embase, RIS, ClinicalTrials.gov, ICTRP, manual, an `other` register → exact lines); `a project with no search reads as today` (PubMed, RIS, Zotero, manual without `kind` → the exact lines of today); `has no heading without rows`; `the alternative text has the headings`.
  - `methodsText`: `a source with both says how many records have no search` → `PubMed (n = 10, searched Nov 1, 2026, imported Nov 1, 2026 to Nov 3, 2026; 3 of them with no search recorded, imported Nov 3, 2026)`; `a count without dates ends the clause after "recorded"`; `a source with no search at all reads as before`; `an older server sends no such figure`; `has one AI line with the pre-screening and the terms`; `names a model once, asked with the question and without it`; `says that no term was offered`; `says nothing of terms when there was no run`; `points to the search report only when every search holds its query`. The two old cases that pin a range of search dates (`PsycINFO`, `Embase` without import dates) take the new words; no other old case changes.
- [x] **Step 2: Run red.** `npm run test:run -- flow.test methodsText.test`. Expected: FAIL, no line `Databases:`; no clause; no sentence.
- [x] **Step 3: Implement. Run green**, plus `PrismaDiagramView MethodsView PrismaCountsPanel`: unedited, unless one pins the range.
- [x] **Step 4:** Frontend gates. Commit `feat(reporting): the diagram groups sources, and Methods tells what no search found`.

---

### Task 4: The report, on the page and copied (P1, P2, P4)

**Files:**
- Create: `frontend/lib/reporting/searchReport.ts`, `frontend/lib/reporting/reportText.ts`, `frontend/lib/copy/searchReport.ts`, `frontend/hooks/reporting/useSearchReport.ts`, `frontend/components/reporting/{SearchReportView,CopyReportMenu}.tsx`
- Modify: `frontend/lib/copy/{index,reporting}.ts` (`tabSearch: 'Search report'`), `frontend/components/layout/sectionViews.ts`, `frontend/components/reporting/ReportingTab.tsx`, `frontend/services/reportingService.ts`, `frontend/lib/query-keys/screening.ts`, `frontend/lib/search/reviewText.ts` (`limitLines` exported), `frontend/lib/search/sourceGroups.ts` (`keyOf` exported, its `source` a string), `frontend/lib/search/sourceNames.ts` (`namesHeldIn`)
- Test: create `frontend/lib/reporting/__tests__/{searchReport,reportText}.test.ts` and `searchReport.golden.txt`, `frontend/components/reporting/__tests__/SearchReportView.test.tsx`; modify `ReportingTab.test.tsx`, `sectionViews.reporting.test.ts`, `frontend/lib/search/sourceNames.test.ts`; the answers of the read stand once, in `frontend/test/helpers/searchReport.ts`

**Interfaces, produces:**

```ts
// lib/reporting/searchReport.ts: the only place that decides what the report says
export type ReportItem =
  | {kind: 'line'; text: string; attention?: boolean}
  | {kind: 'query'; label: string; text: string}
  | {kind: 'entry'; title: string; summary: string; items: ReportItem[]};
export interface ReportSection {
  id: 'sources' | 'planned' | 'strategy' | 'other' | 'ai';
  title: string;
  summary: string; // the closed row on the page; never a fact that `items` lacks
  items: ReportItem[];
}
export interface SearchReport {
  sections: ReportSection[];
  note: string; // why found, imported and identified differ
  gaps: {text: string; to: 'sources' | 'search'}[]; // page only
  closing: string; // copy only
}
export function buildSearchReport(read: SearchReportRead): SearchReport;

// lib/reporting/reportText.ts: two drawings, no fact of their own
export interface ReportHead {title: string; date: string}
export function reportAsText(head: ReportHead, report: SearchReport): string;
export function reportAsMarkdown(head: ReportHead, report: SearchReport): string;

// lib/search/sourceNames.ts: the known sources whose name stands inside a longer one
export function namesHeldIn(name: string): SearchSource[];
```

`screeningKeys.searchReport(projectId)` is `[...project(projectId), 'search-report']`, so every import, correction and withdrawal reads it again. A save to the protocol does not touch that family, so the hook reads on mount and on focus, `'always'`, as `useMethodsFacts`. A cached answer is still `isSuccess` with the old text while it is read again, so the view shows the skeleton until `isFetchedAfterMount`. A later read, on focus, keeps the page and what is open, and closes Copy while `isFetching`. The service is `fetchSearchReport`.

**What it says.** The head: title and `Generated from prumo on {date}; figures as of that date.` (R23), the date from `dataUpdatedAt`, passed in, so the golden file does not depend on the day. Then the sections:

1. **Sources.** One entry per source: the identified ones in the server's order, then those with a live search only. Rows and searches meet by `keyOf`. Its first line is the count: `812 records identified.` Its dates come from the live searches of that key (R22): `Searched Mar 1, 2026.`; `Last searched Jun 1, 2026 (2 searches, first Mar 1, 2026).`; both on one day: `Searched Mar 1, 2026 (2 searches).` `No search recorded.` stands only without a live search. With one and `unsearched_count` above 0: `3 of these records have no search recorded, imported Nov 3, 2026.` Without dates (Task 1): `3 of these records have no search recorded.` A source without identified records: `0 records identified.` The summary is count and last date.
   Under it one entry per search, by date. Lines: Platform (R16); Found; Imported, or `Not imported: {reason}`; refused, not returned and could not be read, each only when above 0; `The import is not complete.` (`attention`); how the query was recorded (`Run in prumo`, `As copied from prumo`, `Changed from prumo's text`, `Pasted by the team`); the query, or `The query was not kept`; PubMed's reading and the skipped parts; for the register, concepts, terms left out, API version and data date; Limits (R6, R7); the protocol version when there is one. No line says how the query was recorded when none was kept: the server has no origin for it.
   Last the total, `Records identified: {n}.`, and in the copy the note: `Records identified are counted per source, as in the PRISMA diagram. Found and imported are counted per search and include records the project already had, so the figures are not the same.`
2. **Planned databases**, only when a name of the protocol is not covered (R14). A name whose key has a live search is covered. Else, when `namesHeldIn` gives a source with a live search, or the name and the label of a live `other` search hold one another (letters and digits only, 4 or more), the line to check. Else it joins `With no search recorded: ...`. One name twice is told once.
3. **Strategy.** Known articles (R9). Published strategies and filters, with `From the strategy saved in the protocol.` or `From the working strategy.`: neutral, since a query can stand twice in the protocol's text and not be picked; `None recorded` without any. Peer review (R21): `Peer reviewed by {name} on {date}. The review covers the PubMed query only.`, then `The reviewed query was run on Mar 1, 2026.` or `No PubMed search in this report ran exactly the reviewed query.` Without one, `Peer review: none recorded.` Unreadable: one line.
4. **Other methods**, under `Written in the protocol:`: the two texts, as written, each under the name of its field (`Other sources:`, `Unpublished studies:`), since a "No" alone reads as another answer; or `Nothing recorded in the protocol.`, then always `prumo does not record whether this was done. Add what was done, and when.`
5. **AI use in building the search.** Per model: `{model}: {n} terms were offered, {a} accepted, {d} dismissed, {u} not decided.`, or for 0 `AI was asked for search terms ({model}); no term was offered.` Then `The review question was sent.` / `was not sent.` Once, when a term was accepted: `Accepted terms may have been edited or removed later; the queries above are what was searched.` Without a run: `No AI-suggested search terms are recorded.`

The copy ends with the closing line (R17).

**To complete before you submit** (`gaps`): one line for each kind of gap, with its number and never one per search (the fields of a search made outside prumo share one line, each with its own number): imports not complete; records with no search recorded, but not those added by hand, which no search found; platform, number found, query or limits not recorded (searches made outside prumo only); planned databases without a search, or to check; the result of the known-article check, when some are listed; what was done of the other methods, always, since prumo cannot know. Each has one link, to Sources or to Search.

**The page.** Width and headings of `MethodsView`: `mx-auto max-w-3xl`, `text-sm font-semibold` title, `text-[13px]` body. Beside the title, one outline `sm` button **Copy** that opens *Copy as text* and *Copy as Markdown* (menu form of `ExportMenu`, feedback by `useCopyToClipboard`). Then the gaps, the sources and the other sections. Each source and each section is one closed row with its title and summary, opened by a real button with `DISCLOSURE_TRIGGER`. An open source with one search shows it at once; with more, each is a closed row with its date and number found. The note stands once under the sources while one is open. A closed row with an unfinished import inside keeps its attention sign. The query is `whitespace-pre-wrap wrap-anywhere`. `attention` draws `StateIcon tone="attention"` beside the words. The links (`sourcesLink`, `searchViewLink`) are where a person corrects a fact; no control edits here, and the page is the same for a viewer. The copied text always has everything, closed rows included.

States: a skeleton with `role="status"`; `ErrorState` with *Try again*, also after a failed read on focus, in place of the old report, as in Methods; no search and nothing identified → `No search yet` with the link to Sources and no Copy; ready.

**Markdown.** `#` title, `##` sections, `###` sources, `####` searches, `- ` lines. In every text of a person: `\`, `` ` ``, `*`, `_`, `{`, `}`, `[`, `]`, `<`, `>`, `|`, `#`, `~` and `&` are escaped, and a line break becomes a space, but in the two protocol texts, where each line is a line of its own, with a leading `-`, `+` or `1.` escaped too. A query stands in a fence one backtick longer than the longest run in it, three at least, and is not escaped. So does PubMed's reading. A leading `-`, `+` or `1.` is escaped in every line, not only in the protocol's. A web address stands in `<>` with nothing escaped in it, since an escape breaks the link; it ends before a bracket (round, square or curly) that it did not open, and without the marks and quotes at its end; one that begins with `www.` stays text, also after `_`. A rule (`---`) stands before the total and before the closing line, which would else read as parts of the last search and of the last section. Plain text: the same order, titles on their own line, the same two rules, the query as it is.

- [x] **Step 1: Failing tests.**
  - `searchReport`: one case for each row of the PRISMA-S table, with and without the fact; a register run says that no limit was sent; a PubMed and a register run name their platform and never say "not recorded"; a pasted query run in prumo has its limits "part of the query"; `found` null, 0 and 1; one unreadable record has its line and no "not complete"; known articles 0, 1 and 3; peer review with `ran_in` of one, two and none; offered 0 and 5.
    Dates: 40 PubMed records without a search and one logged PubMed search with 0 results, then with a reason, then with a failed import → each time its date, never "No search recorded"; a later update with 0 results is the last date; an `other` label in another case is the same source.
    Planned: "Cochrane Library" covered by a CENTRAL search; "Embase (Ovid)" with an Embase search → to check, not missing; without one → missing; an `other` name covered in another case; every name covered → no section; withdrawn only → missing.
    Gaps: one line per kind; none for a search run in prumo. No line holds a sum or difference of found, imported and identified; answers of an older server without optional fields. `unsearched_count` above 0 with null dates: the sentence without "imported".
  - `reportText`: the golden Markdown of one full project, compared byte for byte, with a fixed date. It has a pasted PubMed query run in prumo, a register run, and a source with a zero-result update. Its data holds a query with four backticks and a line break, a reviewer named `A*B_[x](y)`, an `other` source `Base | #1`, a reason with `<b>`, and a protocol text that begins with `- `. The plain text has the same facts: every `line` and `query` of the sections stands in both, with the head, the note and the closing line; a gap stands in neither.
  - `SearchReportView`: loading, error and retry, empty, ready; a seeded cache and a delayed second answer → skeleton and no Copy until it comes, then the new text; a read on focus keeps the open row; everything starts closed; a source opens by keyboard and says `aria-expanded`; the note shows once with two sources open; *Copy as text* and *Copy as Markdown* write what the two functions return, closed rows included; a refused clipboard shows the error and no "Copied"; `<img onerror>` in a query is text; no button changes data; links go to Sources and Search.
  - `ReportingTab`: `?reportingTab=search` shows it. The registry: the order is Counts, Diagram, Methods, Search report, Audit log.
- [x] **Step 2: Run red.** `npm run test:run -- searchReport reportText SearchReportView ReportingTab sectionViews.reporting`. Expected: FAIL, modules not found; the view falls back to Counts.
- [x] **Step 3: Implement. Run green**, plus `reviewText.test`, unedited. Read the golden file as a person would before it is accepted.
- [x] **Step 4:** Frontend gates. Commit `feat(reporting): a search report to read and copy`.

---

### Task 5: End to end, docs and the release list (P7)

**Files:**
- Create: `frontend/e2e/flows/search-report.ui.e2e.ts`, `docs/adr/0031-one-search-log.md`, `docs/reference/search-log.md`
- Modify: `frontend/e2e/flows/screening.ui.e2e.ts` (only if a test names every Reporting tab), `frontend/components/layout/sectionViews.ts` and its wide test (only if Step 4 needs it: it did not), `frontend/components/reporting/SearchReportView.tsx` (Step 5: a wrapped link starts where its line does), `frontend/e2e/_fixtures/search-planning.ts` (`logTwoEmbase`, moved from the Sources flow), `docs/README.md`, `docs/ROADMAP.md`, `docs/reference/current-strategy.md`, both specs, this plan

- [x] **Step 1: The flow**, in `local-ui`, with the fixtures of `search-planning-sources.ui.e2e.ts`. The API is real; only what would ask PubMed is stubbed (`pubmedRoute`).
  - "the report says what was searched": a project whose protocol names PubMed, Embase and Scopus, a saved strategy with a date limit, a PubMed run and two logged Embase searches → Reporting > Search report. The count of each source equals the row in Counts; the logged Embase searches brought no record, so Embase has no row there and reads 0 identified. The PubMed source opens and shows its search, the query and the limit with its reason. Scopus stands under Planned databases, with no search recorded. *Copy as Markdown*: the clipboard starts with `# ` and holds `query_text` of `GET /search-strategy/protocol`. Withdraw one Embase search in Sources: it is gone from the report.
  - "a viewer reads the same report": same text, no control that changes data.
  - Each ends with `expectAccessible` and `expectNothingLeaked`, and a clean console.
- [x] **Step 2: Run.** This machine uses the installed browser, never a download: copy `pw.local.config.ts`, `e2e-env.sh` and `e2e-up.sh` from `.superpowers/ledgers/2026-12-26-search-planning-rollout/e2e/` of the `search-query` worktree. `npm run test:e2e:local -- flows/search-report flows/search-planning flows/screening`. Expected: all pass.
- [x] **Step 3: Docs.** Read each line before it is changed.
  - ADR 0031, form of 0029, `status: accepted`: one log of searches on the sync tables, not a second import path; the counting rule (one origin per article, one more record per further id, strong and weak ids, withdrawn searches out), in one statement; searching PubMed and ClinicalTrials.gov in prumo is a goal, which reverses the old non-goal. Options left out: a count per import; a count typed by the team.
  - `docs/reference/search-log.md`: the tables, what a search keeps, who counts (`identified_by_source`) and who reads it (Counts, diagram, Methods, report), the words found, imported and identified, `unsearched_count`, the route and what it does not send. One row in the Reference table of `docs/README.md`.
  - `current-strategy.md`: "Five places read it" becomes six, with the report and `report_strategy` in the table.
  - ROADMAP: the shipped entry "Database search and query builder" and the Outputs text gain the search report.
  - The 2026-12-24 spec, 8.7: one line on top, that the report is a view of Reporting, that P3 is met in Planning > Search, and that "not tested" and "not searched" became R9 and R14. Plans of the slices already live keep or get `status: shipped`; this one stays `in_progress` until production is checked.
  - `bash scripts/docs/check-frontmatter.sh`, after `git add` of the new files, since it reads tracked ones. Expected: "Frontmatter check passed for all tracked docs."
- [x] **Step 4: The bar, a condition of done.** Five tabs now. In the browser of Step 2, at 600 to 760 px of bar width with the sidebar open and closed, no tab is cut. If one is, `hasWideViews` also answers true for `prisma`, and `frontend/components/layout/__tests__/sectionViews.wide.test.ts`, which pins false for it, changes with it.
- [x] **Step 5: Browser check** with the `design-review` skill, a screenshot of each: 1440, 1024 with the sidebar open, 390 (no sideways scroll, targets of 44 px); light and dark; empty, error, everything closed, one search, 30 searches of one source, a query of 50,000 characters, an `other` name of 200; the diagram with groups, on screen and as exported SVG and PNG; a reader hears the state of a row and of the Copy menu. The Markdown pasted in a viewer shows no broken block.
- [x] **Step 6: Whole slice.** `pg uv run pytest -q` in `backend`; `npm run test:run`; both gates; `npm run generate:api-types && git diff --exit-code frontend/types/api`; `git diff --stat origin/dev -- backend/alembic` prints nothing. No private database was made: the shared one is at the head of `dev` and this slice has no migration, so `pytest` ran on it. Commit `docs(search): the search log, its counting rule and the report`.
- [x] **Step 7: PR text.** No migration. Either order of deploy: a new page on an old server shows the error state with *Try again* in this one view and leaves the other views as they are; an old page ignores the new fields. Roll back by the usual way; nothing is stored. It names R7, R9, R11, R12, R20 and R22, and that no real source or model was called.
- [ ] **Step 8: Production list**, for whoever promotes with the `deploy-release` skill. **Read only:** no run, save, edit, account or project is made there. It is checked in a project that the owner names, opened as it is. What that project does not hold is written down as not seen.
  1. `/health` answers; web and worker run the promoted commit; the Vercel build is that commit.
  2. Reporting > Search report opens. Its count of each source equals Counts and the diagram.
  3. One search opened: date, query and limits equal its row in Sources.
  4. *Copy as text* and *Copy as Markdown* paste whole.
  5. The diagram has its groups. A project with no logged search looks as before.
  6. Methods reads well for a source with and without a search.
  7. Only with accounts that exist: a viewer reads the same report; a stranger gets 403.
  8. After an hour: no new error or slow request for `/reporting/search`, `/reporting/methods` and `/prisma`, and no query text in the logs.

  A failure of 1, 2, 5 or 6 → the skill's rollback, then a fix through `dev`.

  **Record, 2026-12-28** (main 171bd5fc). `shipped` says that the code is in production; this step stays open for what was not seen.
  - 1: done. Web on the promoted commit, worker ready, Vercel deployment of that commit complete, published API equal to the repository's.
  - 2 to 6: not seen. They need the owner's sign-in and a project that the owner names.
  - 7: only that a request with no sign-in gets 401. Viewer and stranger were not tried there; the tests cover both.
  - 8: an hour later, no error in Vercel or in the database logs, and no query text in the database logs. Nobody had used the page yet, and the server's own logs were not read, so speed and errors in real use are not proven.

## Self-review

- **Coverage:** P1 Tasks 2 and 4; P2 and P4 Task 4; P3 met before, read here; P5 and P6 Tasks 1 and 3; P7 Task 5. The report half of A3 is R10.
- **Verified while planning:** the files and shapes named here were read. No test, gate, server or database was run, so the SQL of Task 1 is a design, and its time on a large project is not measured.
- **Left out on purpose:** an editor on this page, a file download, a stored result of the known-article check, headings in Counts, a merge of split searches, `source_payload`.
- **Known and not changed:** Methods does not name a logged search whose import failed whole (`searches_without_records` takes only zero results or a reason). The report does.
- **PRISMA-S items** are from professional knowledge, not checked against the published list: no network was used.
