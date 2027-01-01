---
status: shipped
last_reviewed: 2026-12-28
owner: '@raphaelfh'
shipped_on: 2026-12-26
---

# The Strategy view (slice `builder`) Implementation Plan

> **Archived: historical record, not the current state.** Shipped in #1167.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A project keeps one search strategy, built from concepts and terms or pasted as text, checked on PubMed while it is edited, tested against known articles, and run with a snapshot of what was run.

**Architecture:** One table, `search_strategies`, holds a typed, versioned document. One pure renderer on the server turns it into the PubMed query; the browser never renders a query. The browser saves an edit after 800 ms, gets the query text back and sends it to the check route that exists. Term counts and known articles use the same PubMed client and gate; MeSH has its own small client on one fixed host. A run is the existing run route plus the version of the saved strategy, from which the server makes the snapshot.

**Tech Stack:** FastAPI, Pydantic 2, SQLAlchemy 2 async, Alembic, Postgres, Redis, httpx; React 19 (React Compiler), TanStack Query, Vitest, MSW.

**Spec:** `docs/superpowers/specs/2026-12-24-search-module-design.md`, §8.4 (B1 to B13), with §4.1, §5, §7, §10, §11.

## Global Constraints

- **Two late rulings.** (Task 5) The known-articles check refuses a query with an unclosed quotation mark or bracket: 422 before any quota or call, since it could swallow the added ids; test it. (Task 7) Leaving the Strategy view or the page section with a valid unsaved draft sends the save at once, Back included; test it. An unfinished or conflicting draft follows the leave question where the guard covers it.
- `$WT` is the worktree root (branch `feat/search-builder`). Every command starts with `cd "$WT"` or `cd "$WT/backend"`. Never print `backend/.env`. If `node_modules` is empty, `npm ci --prefer-offline` once. Never a bare `git stash`.
- **Migration `search_strategies`: the name is fixed, the number is the next free one when this merges.** Today that is `0112_search_strategies`, on `0111_screening_policies`; this plan writes 0112 for it. Before the PR and again before the merge: `git fetch origin && git ls-tree --name-only origin/dev backend/alembic/versions/ | grep -E '/[0-9]{4}_' | tail -3`. If 0112 is taken, renumber file, `revision`, `down_revision`, head pin, test names and every mention. Only Task 1 edits `backend/alembic/`.
- **The local Supabase database is shared.** Backend tests run only on `prumo_builder_private` (recipe below). Never `make db-fresh`, `make reset-db`, `alembic stamp`, nor a migration on the shared one.
- **No test calls NCBI or NLM.** Use `httpx.MockTransport` or a stub client, with the answers under "Recorded answers".
- **One path to PubMed:** the client, gate (`RedisIntervalGate`), opener (`pubmed_opener`) and quotas of slice `sources`. No second client, no second check route, no second run route.
- **No network call under a lock or in an open transaction.** The role is checked first, then the strategy is read, both in one short session of their own, closed before the quota is spent and before the call, as in `preview_search`.
- **No text of a query, term, heading, concept or known article in a log, span, trace, error message, URL of ours, `localStorage`, `sessionStorage` or `history.state`.** Our routes take such text by POST or PUT body. The one GET with a word in its URL is server to NLM, which accepts only GET.
- Answers, in this order: not a member 404, no reviewer role 403, then the rest. Members read; reviewers and managers write and spend quotas (`ensure_can_search`).
- **Every new handler also gets a direct coroutine unit test** in `backend/tests/unit/test_search_strategies_endpoint_unit.py` (through `__wrapped__`, the service mocked, as `test_search_runs_endpoint_unit.py`): lines driven through ASGITransport register no coverage.
- Every new route has `@limiter.limit` above the person's quota, a typed `ApiResponse[...]` and a `description` for each `responses=` entry. Request schemas extend `KnownKeysOnly`. Old request bodies stay valid; new response fields are additive.
- A task that edits a public schema or route runs `cd "$WT" && npm run generate:api-types` and commits `frontend/types/api/openapi.json` and `schema.d.ts`.
- The protocol is read only through `protocol_facts`; no protocol column is written. A read that lists many records with their articles uses `in_project` / `article_of` of `repositories/duplicate_predicates.py`; no task here is planned to need one.
- **Do not edit `AppShell.tsx` or `Topbar.tsx`.** Shared shell files this slice changes, of which two other sessions must be told: `frontend/components/layout/sectionViews.ts` (views of `search`), `frontend/components/navigation/SectionViewSwitcher.tsx` (one aria label), `frontend/lib/copy/navigation.ts` (that label), `frontend/pages/ProjectView.tsx` (one import, one `case`), `frontend/test/components/Topbar.headerActions.test.tsx` (`search` in the list). All in Task 7.
- The screen names no AI and no translation to other databases; both are later slices. It never says "optimised", "validated" or "Cochrane compliant".
- Frontend: component, hook, service (`ErrorResult` through `toResult`), `apiClient`. Every button that writes uses `useSingleFlightMutation`; a dialog gives the focus back through `lib/dialogOpener.ts`. No `try/finally`, no `throw` inside `try` in a hook or component. Copy in `frontend/lib/copy/`, read with `t(ns, key)`. Icon-only controls are `IconButton`. Reuse `Button size="sm"|"xs"`, 13px text, `max-w-[36em]` for prose, no nested cards.
- Before changing a label or a count: `cd "$WT" && grep -rnE "<label>" frontend/e2e`, and update the hits in the same task. Known on 2026-12-25: no e2e file names a label of the Search section.
- `SearchRow.strategy` is computed from the saved strategy, and both views stay mounted, so the list never refreshes by itself. A write or a conflict that changes the saved query invalidates `screeningKeys.searches(projectId)`, never the whole `project` prefix, which would read the strategy again during editing.
- Test-first; replaced code is deleted in the same task; no baseline grows; no file above 800 lines. Conventional commits that end with `Co-Authored-By: Claude Code <noreply@anthropic.com>`; never name a model. One PR to `dev`.
- **Backend gates:** `cd "$WT" && make lint-backend`; `cd "$WT/backend" && uv run python ../scripts/vulture_baseline.py --baseline .vulture_baseline --exec`; `cd "$WT" && for c in scope_guards layered_arch api_response_envelope response_descriptions file_size protocol_boundary rls_coverage; do backend/.venv/bin/python scripts/fitness/check_$c.py || echo "FAIL $c"; done`. Expected: exit 0, no `FAIL`.
- **Frontend gates:** `cd "$WT" && npm run typecheck && npm run lint && npx knip --no-tag-hints && npx knip --production --no-tag-hints && for c in copy_keys react_query_keys frontend_data_path ui_primitives button_scale file_size; do python3 scripts/fitness/check_$c.py || echo "FAIL $c"; done`. Expected: exit 0, no `FAIL`. Agents never run `scripts/fitness/run_all.sh`.

**Private database** (Tasks 1 to 6, 11; dropped at the end of Task 11). Define `pg` in every shell that runs a backend test:

```bash
export BUILDER_DB=postgresql://postgres:postgres@127.0.0.1:54322/prumo_builder_private
pg() { DATABASE_URL="$BUILDER_DB" DIRECT_DATABASE_URL="$BUILDER_DB" "$@"; }   # both, or alembic writes to the shared one
cd "$WT/backend" && uv run python - <<'PY'
import asyncio, asyncpg, os, pathlib
async def main():
    admin = await asyncpg.connect(os.environ["BUILDER_DB"].rsplit("/", 1)[0] + "/postgres")
    for sql in ("DROP DATABASE IF EXISTS prumo_builder_private WITH (FORCE)", "CREATE DATABASE prumo_builder_private"):
        await admin.execute(sql)
    own = await asyncpg.connect(os.environ["BUILDER_DB"])
    await own.execute(pathlib.Path("tests/integration/supabase_stub.sql").read_text())
asyncio.run(main())
PY
pg uv run alembic upgrade head && pg uv run alembic check   # Expected: "No new upgrade operations detected."
pg uv run python -m app.seed
```

Tests that commit use `session_factory` with `throwaway_project`; one service call per `db_session` test.

## Review Focus

1. **The answer of a save is lost, and the browser sends it again:** the stored document equals the one sent, so the answer is 200 with the current version, not a conflict with oneself (Task 3, `test_the_same_document_sent_again_is_not_a_conflict`). When the person went on editing, the 409 brings back a document this browser sent: it takes that version and saves the newer draft, with no question (Task 7, `a lost answer and a further edit show no conflict`).
2. **A late answer of an older check arrives after a newer one:** it is dropped, so the count on screen always belongs to the text on screen (Task 9, `an answer for an older query is dropped`).
3. **Somebody edits the strategy between the check and *Run*:** the run is refused with 409 before PubMed is asked or a run is spent (Task 6, `test_a_run_of_a_changed_strategy_is_refused_before_pubmed`).
4. **A background refetch arrives while a person types:** the draft stays (Task 7, `a refetch does not replace an unsaved edit`).
5. **The quota ends in the middle of a batch of terms:** what was counted is answered, the rest is `not_counted`, and nothing reads as zero (Task 5, `test_the_quota_ends_in_the_middle_of_a_batch`).
6. **A person runs, edits, and looks at Sources:** the row says "Run with an earlier strategy" without a reload (Task 9, `a run, an edit and a save: Sources says it ran an earlier strategy`).

## Recorded answers, and what has none

Recorded in `backend/tests/fixtures/pubmed/`: `esearch_ok`, `esearch_skipped`, `esearch_nothing`, `esearch_short_wildcard`, `esearch_error`, `rate_limited`. Files in `backend/tests/fixtures/mesh/`, real answers for the public heading "Heart Failure" (`exact` from 2026-12-24; `contains`, `details` and `details_unknown` from 2026-12-25):

- `exact.json`: `[{"resource":"http://id.nlm.nih.gov/mesh/D006333","label":"Heart Failure"}]`
- `exact_none.json`: `[]` (asked for "Heart Failurez")
- `contains.json`: the `match=contains` answer for "heart failure", three headings with their literal labels (D006333, D054144, D054143).
- `details.json`: the full `details` answer for D006333: 10 terms, one preferred, three inverted; its qualifiers.
- `details_unknown.json`: `details` of D999999999, which answers 200 with empty `terms`.

Also seen on 2026-12-25, through a PubMed connector (ids and translation, not a raw answer): ESearch with `[uid]` and with `[aid]`.

**Confirmed on PubMed on 2026-12-25** with a public example, through a PubMed connector: the count and PubMed's reading were seen, not the raw ESearch JSON.

| Query sent | Count | PubMed's reading |
|---|---|---|
| `("Heart Failure"[mh]) AND 2010/01/01:3000[dp] AND (english[la] OR portuguese[la]) AND ("Randomized Controlled Trial"[pt] OR "Review"[pt]) NOT (Animals[mh] NOT Humans[mh])` | 23,713 | `("Heart Failure"[MeSH Terms] AND 2010/01/01:3000/12/31[Date - Publication] AND ("english"[Language] OR "portuguese"[Language]) AND ("Randomized Controlled Trial"[Publication Type] OR "Review"[Publication Type])) NOT ("animals"[MeSH Terms] NOT "humans"[MeSH Terms])` |
| `("Heart Failure"[mh]) AND 1800:2020/12/31[dp]` | 129,771 | `1800/01/01:2020/12/31[Date - Publication]` (the date part) |
| `"heart failure machine learning"[tiab:~0]` | 10 | `"heart failure machine learning"[Title/Abstract:~0]` |

So both open-ended dates, languages, types, the humans clause and `[tiab:~0]` are accepted as the renderer writes them. The counts change every day: no test pins them.

**No recording exists of:** a MeSH error, redirect or 429. Tests for these pin what prumo SENDS and how it reads the known shape; the PR body says that they were not seen live. No agent makes the call to fill the gap.

## The document, version 1

`backend/app/schemas/search_strategy.py`. Every class extends `KnownKeysOnly`; `StrategyDocument = Annotated[BlocksStrategy | TextStrategy, Field(discriminator="mode")]`.

| Type | Fields |
|---|---|
| `MeshTerm` | `kind: "mesh"`, `heading: Heading`, `descriptor: ^D\d{6,9}$`, `narrower: bool = True` |
| `WordTerm` | `kind: "word"`, `text: TermText` |
| `NearbyTerm` | `kind: "nearby"`, `text: TermText` (no `*`; two words or more, a word being a part between spaces with a letter or digit) |
| `Concept` | `id: ^[a-z0-9-]{1,36}$`, `name: Label`, `element: PicotsSlotKey \| None = None`, `terms: list[Term]` (0 to 100) |
| `DateLimit` | `from_date: date \| None`, `to_date: date \| None` (one at least, in order, years 1800 to 3000), `reason` |
| `LanguageLimit` | `languages`: 1 to 12 distinct of `english, portuguese, spanish, french, german, italian, chinese, japanese, korean, russian, polish, turkish`; `reason` |
| `TypeLimit` | `types`: 1 to 12 distinct of `Randomized Controlled Trial, Controlled Clinical Trial, Clinical Trial, Multicenter Study, Comparative Study, Observational Study, Validation Study, Systematic Review, Meta-Analysis, Review, Case Reports, Guideline`; `reason` |
| `HumansLimit` | `reason` |
| `Limits` | `dates`, `languages`, `types`, `humans`, each `... \| None = None` |
| `KnownArticle` | `kind: "pmid" \| "doi"`, `value` (PMID `^[1-9]\d{0,8}$`; DOI `^10\.\d{4,9}/\S{1,200}$`, no `"`, `[`, `]` or control character, stored lower case) |
| `ReusedSource` | `kind: "strategy" \| "filter"`, `note: Note`, `reference: Note` |
| `BlocksStrategy` | `version: 1`, `mode: "blocks"`, `concepts` (0 to 10, unique ids), `limits: Limits = Limits()`, `known_articles` (0 to 20, unique), `reused` (0 to 10) |
| `TextStrategy` | `version: 1`, `mode: "text"`, `query_text: QueryText`, `limits_note: Note \| None = None`, `known_articles`, `reused` |

`TermText` and `Heading`: spaces collapsed, 1 to 200 characters, one letter or digit at least, no control character, no `"`, `[` or `]`. `reason`: one line, 1 to 300 characters, not blank, no control character. `Label`, `Note`, `QueryText` are those of `schemas/search_run.py`. A limit without its reason cannot be stored. **Every text of the document refuses U+0000 with 422**: `jsonb` cannot hold it, and the save would answer 500. `MAX_STRATEGY_BODY_BYTES = 2_000_000` is in the same file: above the largest document the bounds allow (1,000 terms of 200 characters of 4 bytes, and the notes, are about 1.1 MB).

A slice that adds a field raises `version`: the code before it forbids unknown keys, and answers such a document as Task 3 says instead of failing.

## Requirement map

| Req | Server | Screen |
|---|---|---|
| B1 | 3 | 8 |
| B2 | 2 | 8 (words, headings, nearby words) |
| B3 | 4 | 8 |
| B4 | 5 (counts, cache) | 7 (one save), 9 (one check) |
| B5 | 5 | 9 |
| B6 | 5 | 10 |
| B7 | 3 (409 over HTTP) | 7 |
| B8 | 2, 3 | 10 |
| B9 | 6 | 7 (list read again), 9 (run, row) |
| B10 | 3 | 10 |
| B11 | 3 | - |
| B12 | 1 (RLS), 3 (roles) | 7 |
| B13 | 1 | - |

Order: 1, 2, 3, then 4, 5, 6 in any order, then 7, 8, 9, 10, 11. One worker at a time: they share the branch. "Printed in the report" (B8) is done here by keeping the reasons in the document and the snapshot; the screen of the report is slice `report`. What that slice needs of the known-article check is decided there: nothing of the result is stored now.

## Deploy order and mixed versions

The PR body repeats this section.

- The web container runs `alembic upgrade head` at its start while the old web container serves. Web of `dev` at `dda58d1c` or later writes only the columns and reads `coalesce(column, JSON)`: it is right before and after 0112. The worker neither reads nor writes the file keys, and this slice changes no job.
- Unsafe is only a web of slice `ris` WITHOUT slice `runs` (it writes the hash to JSON alone): a file it opens after 0112 would not be recognised later. So `runs` must be live before this slice. `main` was at 0106 on 2026-12-25, with no file key at all, so a promotion that takes `ris` to `builder` in one step is safe. Check after the deploy (expected 0): `SELECT count(*) FROM article_sync_runs WHERE failure_summary #>> '{file,sha256}' IS NOT NULL`.
- New browser, old web: the strategy read answers 404, the Strategy view shows "Could not load", Sources works. Old browser, new web: its request bodies are unchanged. A run with `strategy_version` sent to an old web is a 422: nothing is written.
- Rollback: an old image does not start on a newer database. Roll forward, or `alembic downgrade 0111_screening_policies` first, which drops the strategies.

---

### Task 1: The table, and the file keys out of the JSON (B12, B13)

**Files:**
- Create: `backend/alembic/versions/0112_search_strategies.py`, `backend/app/models/search_strategy.py`, `backend/tests/integration/test_search_strategy_schema.py`
- Modify: `backend/app/models/__init__.py`, `backend/app/repositories/article_repository.py` (delete `RUN_FILE_SHA256`, `RUN_FILE_NAME`), `backend/app/repositories/record_id_repository.py`, `backend/app/services/search/listing.py`, `backend/app/services/search/runs.py`, `backend/app/services/article_ris_import_service.py` (delete `_fill_file_columns`), `backend/app/infrastructure/privileges/manifest.json`
- Test: `backend/tests/integration/test_migration_roundtrip.py`, `test_ris_search.py`, `test_ris_record_ids.py`, `test_ris_search_existed.py`, `test_article_ris_import.py`

**Interfaces:**
- Consumes: `ArticleSyncRun.file_name`, `ArticleSyncRun.file_sha256` (0109).
- Produces: `SearchStrategy(BaseModel)` with `project_id`, `document: dict`, `row_version: int`, `created_by`, `updated_by`.

Rules for this task: run tests on the private database only; never the shared one. Pass SHORT check names to alembic. `failure_summary.file.import_id` and `search_made_by` stay.

- [ ] **Step 1: Write the failing tests.** `test_search_strategy_schema.py`, in the style of `test_search_run_schema.py`:
  - `test_each_check_refuses_a_bad_row_and_accepts_a_good_one`: `row_version` 0 fails `ck_search_strategies_row_version`, 1 passes; `document` `[]` fails `ck_search_strategies_document`, `{}` passes.
  - `test_a_project_has_one_strategy`: a second insert raises on `search_strategies_project_id_key`.
  - `test_deleting_the_project_deletes_its_strategy`.
  - `test_a_member_reads_and_a_stranger_does_not`, `test_no_client_role_writes` (INSERT, UPDATE and DELETE as `authenticated` raise "permission denied"; SELECT as `anon` too), `test_there_is_one_select_policy`: copy the role helpers of the RLS tests of `search_runs`.

  In `test_migration_roundtrip.py`: `expected_head = "0112_search_strategies"`; `test_0109_search_runs_roundtrip` upgrades to `"0109_search_runs"` for its JSON assertions, its `finally` still to head; new `test_0112_search_strategies_roundtrip`: at 0111 insert four `ris` runs: (a) only JSON keys, (b) JSON and columns, (c) only columns, (d) no file; upgrade; a, b, c have both columns, b keeps the values of its COLUMNS, `failure_summary->'file'` of a and b is exactly `{"import_id": ...}`, d is unchanged; downgrade to 0111: the table is gone and the columns are intact; downgrade to 0108: the JSON of a, b, c holds name and hash again (0109's downgrade writes them); upgrade to head.

  In the RIS tests: delete the helper `_as_the_old_code_left_it` and the tests that simulate JSON-only runs (`test_a_run_of_the_old_code_resumed_with_a_search`, `test_a_run_opened_by_the_old_code_is_still_found`, and the case in `test_ris_record_ids.py`). Add `test_a_file_known_before_the_migration_is_still_announced` in `test_ris_search.py`: a run in the state of (a) after 0112 (columns set, only `import_id` in JSON) is returned by the seen-file read with its name and date.

- [ ] **Step 2: Run red.** `cd "$WT/backend" && pg uv run pytest tests/integration/test_search_strategy_schema.py tests/integration/test_migration_roundtrip.py -q -k "strateg or 0112 or head"`. Expected: import error for `app.models.search_strategy`, and the head pin fails with `0111_screening_policies`.

- [ ] **Step 3: Write model and migration.** Template: 0109. In one transaction, first `SET LOCAL lock_timeout = '10s'`.
  - Table: `id` uuid PK; `project_id` FK `projects` CASCADE, `UNIQUE` named `search_strategies_project_id_key`; `document` jsonb NOT NULL; `row_version` bigint NOT NULL default 1; `created_by`, `updated_by` FK `profiles` RESTRICT NOT NULL, each with an index; `created_at`, `updated_at`. Checks `row_version` (`row_version >= 1`) and `document` (`jsonb_typeof(document) = 'object'`).
  - RLS on; policy `search_strategies_select` FOR SELECT TO authenticated USING `public.is_project_member(project_id, (SELECT auth.uid()))`; `REVOKE ALL ... FROM anon, authenticated`; `GRANT SELECT ... TO authenticated`.
  - The file keys:

```sql
UPDATE public.article_sync_runs
SET file_name = coalesce(file_name, failure_summary #>> '{file,name}'),
    file_sha256 = coalesce(file_sha256, failure_summary #>> '{file,sha256}'),
    failure_summary = failure_summary #- '{file,name}' #- '{file,sha256}'
WHERE source = 'ris'
  AND (failure_summary #> '{file,name}' IS NOT NULL OR failure_summary #> '{file,sha256}' IS NOT NULL);
```

  - Downgrade: drop the table. The keys are not put back: code at 0111 reads the columns first, and 0109's downgrade restores the JSON for older code. Say so in the docstring, with the unsafe old web of "Deploy order".

- [ ] **Step 4: Take the fallback out.** Replace every `RUN_FILE_SHA256` with `ArticleSyncRun.file_sha256` and `RUN_FILE_NAME` with `ArticleSyncRun.file_name`; delete both expressions, `_fill_file_columns` with its call, and in `runs.py` the `.values(file_name=..., file_sha256=...)` that only copied JSON into the columns. `cd "$WT" && grep -rnE "RUN_FILE_|_fill_file_columns|\"file\"\]\[\"(name|sha256)" backend/app backend/tests` returns nothing.

- [ ] **Step 5: Regenerate the manifest and run green.** `cd "$WT/backend" && pg uv run alembic upgrade head && pg uv run alembic check && pg uv run python -m app.infrastructure.privileges regenerate && pg uv run pytest tests/integration -q -k "strateg or roundtrip or ris or privilege or search"`. Expected: "No new upgrade operations detected.", all pass. Then the backend gates.

- [ ] **Step 6: Commit** `feat(search): add the strategy table and keep file names only in columns`.

### Task 2: The document and its PubMed text (B2, B8)

**Files:**
- Create: `backend/app/schemas/search_strategy.py`, `backend/app/services/search/render/__init__.py`, `backend/app/services/search/render/pubmed.py`
- Test: `backend/tests/unit/test_strategy_document.py`, `backend/tests/unit/test_pubmed_renderer.py`

**Interfaces:**
- Consumes: `Label`, `Note`, `QueryText` (`schemas/search_run.py`), `KnownKeysOnly`, `PicotsSlotKey`, `query_warnings`.
- Produces: the types of "The document, version 1"; `render_term(term: Term) -> str`; `render_concept(concept: Concept) -> str`; `render_concepts(document: BlocksStrategy) -> str` (without limits); `render_query(document: StrategyDocument) -> str` (`""` when no concept has a term).

Rules for this task: pure code, no database, no network. A validation message never repeats the text it refuses.

- [ ] **Step 1: Write the failing tests.** `test_strategy_document.py`: each bound of the document table, refused and accepted, parametrised; a limit without `reason` or with a blank one is refused (dates, languages, types, humans); an unknown key and `version: 2` are refused; `test_no_text_takes_a_nul`, parametrised over EVERY text of the document (term text of the three kinds, heading, concept name, the four reasons, DOI, note and reference of a reused source, `query_text`, `limits_note`): the text with `\x00` in the middle is refused; a line break in a `reason` and a control character in a DOI are refused; a nearby term of one word, of a word and a sign (`heart -`), or with `*` is refused; repeated concept ids and repeated known articles are refused; `"10.1000/ABC"` is stored lower case; `test_no_message_repeats_the_text`: a term with the marker `zz-marker"` fails and the marker is in no `msg`.

  `test_pubmed_renderer.py`, golden strings:

| Input | Output |
|---|---|
| mesh Heart Failure, narrower | `"Heart Failure"[mh]` |
| the same, not narrower | `"Heart Failure"[mh:noexp]` |
| word `heart failure` | `"heart failure"[tiab]` |
| word `sepsis` | `"sepsis"[tiab]` |
| word `cardi*` | `cardi*[tiab]` |
| word `heart fail*` | `"heart fail*"[tiab]` |
| word `OR` | `"OR"[tiab]` |
| nearby `heart failure` | `"heart failure"[tiab:~0]` |
| concept of one term | `("sepsis"[tiab])` |
| two concepts | `("Heart Failure"[mh] OR "heart failure"[tiab]) AND ("sepsis"[tiab])` |
| text mode | the text, unchanged |

  Goldens with limits, each a full literal string in the test, never built from parts or shortened. "Sepsis" is one concept with the word `sepsis`; "both" is the two concepts above:

```text
sepsis, dates from 2010-01-01
(("sepsis"[tiab])) AND 2010/01/01:3000[dp]
sepsis, dates to 2020-12-31
(("sepsis"[tiab])) AND 1800:2020/12/31[dp]
sepsis, languages
(("sepsis"[tiab])) AND (english[la] OR portuguese[la])
sepsis, types
(("sepsis"[tiab])) AND ("Randomized Controlled Trial"[pt] OR "Review"[pt])
sepsis, humans alone
(("sepsis"[tiab])) NOT ("Animals"[mh] NOT "Humans"[mh])
both, dates 2010-01-01 to 2020-12-31, languages, types, humans
((("Heart Failure"[mh] OR "heart failure"[tiab]) AND ("sepsis"[tiab])) AND 2010/01/01:2020/12/31[dp] AND (english[la] OR portuguese[la]) AND ("Randomized Controlled Trial"[pt] OR "Review"[pt])) NOT ("Animals"[mh] NOT "Humans"[mh])
```

  Also: a concept without terms is left out; a term repeated in a concept is printed once; when a limit follows, the whole AND of concepts is in one more pair of brackets, also with one concept; when humans follows another limit, everything before NOT is in one more pair; `test_a_rendered_document_has_balanced_brackets` (every golden output gives no `UNBALANCED_*` from `query_warnings`); `test_the_local_rules_see_a_rendered_term`: `car*` gives `SHORT_WILDCARD`, `heart AND lung` gives `OPERATOR_IN_PHRASE`.

- [ ] **Step 2: Run red.** `cd "$WT/backend" && uv run pytest tests/unit/test_strategy_document.py tests/unit/test_pubmed_renderer.py -q`. Expected: `ModuleNotFoundError: app.schemas.search_strategy`.
- [ ] **Step 3: Implement.** One token of letters, digits, `-` and `*` that has a `*` goes bare; everything else goes in quotes. The module docstring says why the humans clause is a NOT: `"Humans"[mh]` alone would lose records not indexed yet.
- [ ] **Step 4: Run green, gates, commit.** The same command, all pass; the backend gates. Vulture may list the four `render_*` functions, which Task 3 and Task 5 use: do not add them to the baseline, name them in the task report. Commit `feat(search): define the strategy document and print it for PubMed`.

### Task 3: Reading and saving the strategy (B1, B7, B8, B10, B11, B12)

**Files:**
- Create: `backend/app/services/search/strategy.py`, `backend/app/api/v1/endpoints/search_strategies.py`, `docs/reference/current-strategy.md`
- Modify: `backend/app/schemas/search_strategy.py`, `backend/app/schemas/common.py`, `backend/app/api/v1/router.py`, `docs/README.md` (row beside Search preview), `backend/AGENTS.md` (one bullet), generated API types
- Test: `backend/tests/integration/test_search_strategy_service.py`, `backend/tests/integration/test_search_strategy_api.py`, `backend/tests/unit/test_search_strategies_endpoint_unit.py` (new), `backend/tests/unit/test_search_route_limits.py`

**Interfaces:**
- Consumes: Task 1 model, Task 2 types, `MAX_STRATEGY_BODY_BYTES` and `render_query`; `capped_route(max_bytes)` (`app/utils/request_body.py`, as in `article_ris_import.py`); `protocol_facts(db, project_id)`; `labels_for(review_type)`; `ensure_can_search`; `profile_names`.
- Produces, in `strategy.py`:
  - `async def read_page(db, *, project_id: UUID, user_id: UUID) -> StrategyPageRead`
  - `async def save_strategy(db, *, project_id: UUID, user_id: UUID, row_version: int | None, document: StrategyDocument) -> StrategyRead`
  - `async def current_strategy(db, project_id: UUID) -> CurrentStrategy | None`, a frozen dataclass `(query_text: str, version: int, mode: Literal["blocks","text"])`
  - `async def strategy_at(db, project_id: UUID, version: int) -> StrategyDocument`: the stored document when its `row_version` is `version`, else `StrategyChangedError` with no details. It checks no role: its callers run `ensure_can_search` first, in the same session
  - `StrategyChangedError(AppError)`: 409 `STRATEGY_CHANGED`; `StrategyUnreadableError(AppError)`: 503 `SERVICE_UNAVAILABLE`

| Route | Limit | Body | Answer |
|---|---|---|---|
| `GET /projects/{project_id}/search-strategy` | 120/min | - | `StrategyPageRead` |
| `PUT /projects/{project_id}/search-strategy` | 120/min | `StrategySave` | `StrategyRead` |

```python
class StrategySave(KnownKeysOnly):
    row_version: int | None = Field(ge=1, description="The version this edit started from; null for the first save.")
    document: StrategyDocument
class StrategyRead(BaseModel):
    row_version: int; document: StrategyDocument; query_text: str   # "" when there is nothing to search
    updated_at: datetime; updated_by_name: str | None
class ConceptProposal(BaseModel):
    element: PicotsSlotKey; name: str; description: str; suggested: bool
class StrategyPageRead(BaseModel):
    strategy: StrategyRead | None; concepts: list[ConceptProposal]; keywords: list[str]; can_review: bool
```

| Case | Status, code | Message |
|---|---|---|
| not a member | 404 `NOT_FOUND` | Project not found |
| viewer saves | 403 `AUTHORIZATION_ERROR` | Reviewer role required |
| other version stored | 409 `STRATEGY_CHANGED` | Someone else changed this strategy. |
| a body over 2,000,000 bytes | 413 `PAYLOAD_TOO_LARGE` | that of `capped_route` |
| a text with U+0000, or any bound of the document | 422 `VALIDATION_ERROR` | that of the request handler, without the text |
| rendered text above 50,000 | 422 `VALIDATION_ERROR` | The query is longer than 50,000 characters. |
| document of a newer prumo | 503 `SERVICE_UNAVAILABLE` | This strategy was saved by a newer version of prumo. Reload the page in a few minutes. |

The 409 of a save has `details = {"current": StrategyRead as JSON, "your_query_text": str}`. `app_error_handler` logs code and message only, so details may hold the text.

The router is `APIRouter(route_class=capped_route(MAX_STRATEGY_BODY_BYTES))`: the cap is applied before anything parses the body, and covers the routes that Tasks 4 and 5 add to the same router. Each route with a body declares the 413 in `responses=`.

Rules for this task: no text of a term, query or article in a message or a log. No protocol column is written, and the protocol is read only through `protocol_facts`. The service commits; the endpoint holds auth, order and envelope.

- [ ] **Step 1: Write the failing tests.** Service:
  - `test_proposals_with_full_partial_and_empty_facts`: full: one proposal per filled element, in protocol order, `suggested` only for `population` and `index_models`, `name` is the label of the review type, `description` the protocol's own; partial (population only): one proposal; empty: `[]` and keywords `[]`.
  - `test_no_protocol_text_becomes_a_term`: full facts and no strategy: `strategy is None`; the sentences are only in `description`.
  - `test_the_first_save_makes_version_1`, `test_a_save_makes_the_next_version`.
  - `test_two_first_saves_at_once_make_one_strategy` (two sessions, `asyncio.gather`): one 200, one 409.
  - `test_the_second_save_of_two_people_is_a_conflict`: details carry the first person's document, name and the second person's query text; the stored row is the first person's.
  - `test_the_same_document_sent_again_is_not_a_conflict`: `row_version` 1 sent again after it became 2 with the same document: 200, version 2, one write.
  - `test_reused_and_limits_come_back_as_saved` (both kinds of `reused`; the four limits with their reasons).
  - `test_current_strategy_in_both_modes`: blocks, text, no row (`None`), only empty concepts (`None`).
  - `test_a_document_of_a_newer_version_is_told`: raw `{"version": 2}` in the row: `StrategyUnreadableError`.

  API: `test_who_reads_and_who_saves` (manager, reviewer 200 on both; viewer 200 with `can_review: false`, then 403; stranger 404 on both); `test_an_unknown_field_is_refused`; `test_a_text_with_a_nul_is_a_422` (the raw JSON body has the six characters `\u0000` in a reason, and in a DOI: 422, nothing stored); `test_an_oversized_body_is_a_413` (over the cap, not valid JSON: 413, so it was not parsed);
  `test_the_second_save_is_a_409_with_their_version`, over HTTP: two people PUT with the same `row_version`; the second answer has status 409, `error.code == "STRATEGY_CHANGED"`, `error.details.current` with `row_version`, `document`, `query_text` and `updated_by_name` of the first person, and `error.details.your_query_text` of the second; `test_a_conflict_is_not_logged` (`capture_logs` and `caplog`: the marker term is in neither). Route limits: add `search_strategies.router.routes` to `test_every_search_route_has_a_limit`.

  Handlers, called directly (`test_search_strategies_endpoint_unit.py`): `test_the_page_is_returned` and `test_a_save_is_forwarded` (project, person, `row_version` and document reach the mocked service; the answer has its data and `trace_id`).

- [ ] **Step 2: Run red.** `cd "$WT/backend" && pg uv run pytest tests/integration/test_search_strategy_service.py tests/integration/test_search_strategy_api.py tests/unit/test_search_strategies_endpoint_unit.py tests/unit/test_search_route_limits.py -q`. Expected: import error for `app.services.search.strategy`.
- [ ] **Step 3: Implement.** First save: `INSERT ... ON CONFLICT (project_id) DO NOTHING RETURNING`. Later: `UPDATE ... WHERE project_id = :p AND row_version = :expected` setting `row_version = :expected + 1`, `updated_by`. No row: read the stored one; equal document means answer it, else raise. Equality is compared on `model_dump(mode="json")`.
- [ ] **Step 4: Write the contract.** `docs/reference/current-strategy.md`, frontmatter and shape as `search-preview.md`: the call, that it checks no membership (the caller does), that it reads only and never commits, `None` in the two cases, that `version` grows with every save including one that leaves the query unchanged, that the text must not be logged. The bullet in `backend/AGENTS.md` under Ownership guards: the strategy is read and written only through `search.strategy`; its text is made only by `render/pubmed.py`.
- [ ] **Step 5: Run green, types, gates, commit.** Same command, all pass; `npm run generate:api-types`; backend gates; `cd "$WT" && bash scripts/docs/check-frontmatter.sh` (it reads tracked files only: `git add` the new document first). Vulture may list `current_strategy` and `strategy_at` until Tasks 5 and 6 use them: name them in the task report, do not add them to the baseline. Commit `feat(search): read and save the search strategy`.

### Task 4: MeSH lookups (B3)

**Files:**
- Create: `backend/app/services/mesh_client.py`, `backend/app/services/search/mesh.py`, `backend/app/api/deps/mesh.py`, `backend/tests/fixtures/mesh/{exact,exact_none,contains,details,details_unknown}.json`
- Modify: `backend/app/services/search/quotas.py`, `backend/app/api/v1/endpoints/search_strategies.py`, `backend/app/schemas/search_strategy.py`, `backend/app/schemas/common.py` (`MESH_HEADING_UNKNOWN`), generated API types
- Test: `backend/tests/unit/test_mesh_client.py`, `backend/tests/integration/test_mesh_api.py`, `backend/tests/unit/test_search_strategies_endpoint_unit.py`, `backend/tests/conftest.py` and `backend/tests/unit/test_pubmed_log_privacy.py` (the fixture `logging_set_up` moves from the second to the first)

**Interfaces:**
- Produces: `MeshClient(*, transport=None, timeout_s: float = 8.0)` with `search(text: str) -> list[MeshHeading]`, `exact(heading: str) -> MeshHeading | None`, `entry_terms(descriptor: str) -> list[str]`; `MeshHeading(descriptor: str, heading: str)`; `MeshFetchError`; `mesh_client() -> MeshClient` in `api/deps/mesh.py`, which tests override; quota `LOOKUPS = parse("30/minute")`, name `"mesh"`.
- Services: `find_headings(db, *, project_id, user_id, text, client) -> list[MeshHeading]`; `known_heading(db, *, project_id, user_id, heading, client) -> MeshHeadingRead`.

| Route | Limit | Body | Answer |
|---|---|---|---|
| `POST /projects/{project_id}/search-strategy/mesh/search` | 60/min | `{text}` (`TermText`, 3 characters or more) | `{headings: [{descriptor, heading}]}`, at most 10 |
| `POST /projects/{project_id}/search-strategy/mesh/heading` | 60/min | `{heading}` | `{descriptor, heading, synonyms: [str]}` |

Errors: 404, 403 as everywhere; 422 `MESH_HEADING_UNKNOWN` "MeSH has no heading with this name."; 429 "Too many MeSH lookups. Try again in a minute."; 502 "MeSH: did not answer."

Requests to NLM, GET, host fixed to `https://id.nlm.nih.gov`, `follow_redirects=False`: `/mesh/lookup/descriptor?label=..&match=contains&limit=10`, `/mesh/lookup/descriptor?label=..&match=exact`, `/mesh/lookup/details?descriptor=D006333`.

Rules for this task: tests never call NLM. `MeshFetchError` has fixed words, a status or an exception's type, never what was sent. Role read in its own closed session, then quota, then network. The word is in the URL sent to NLM and nowhere else.

- [ ] **Step 1: Write the failing tests.** Client: `test_an_exact_heading` (D006333, "Heart Failure"; path and params asserted); `test_a_made_up_heading_is_none` (`exact_none.json`); `test_the_entry_terms_without_the_preferred_and_the_inverted_ones` (`details.json`: ten terms, one preferred and three inverted; the other six are answered); `test_an_unknown_descriptor_has_no_entry_terms` (`details_unknown.json`); `test_contains_keeps_the_order_of_the_answer`; `test_a_redirect_is_a_failure` (302 to another host: one request, `MeshFetchError`); parametrised 429, 500, timeout, not JSON, wrong shape, a `resource` of another host: `MeshFetchError`; `test_nothing_sent_is_in_a_log_or_a_span`: the fixture `logging_set_up` and the assertions of `test_pubmed_log_privacy.py`, INFO and DEBUG, for 200, 500 and timeout.

  API: `test_a_made_up_heading_is_refused` (422, code); `test_a_heading_with_its_synonyms`; `test_who_may_look_up` (stranger 404, viewer 403, and the stub got no call); `test_the_31st_lookup_is_refused` (429, `retry_after`); `test_nlm_is_down` (502); `test_no_transaction_is_open_while_nlm_answers` (as `test_no_connection_waits_on_pubmed` of `test_preview_search.py`).

  Handlers, called directly: `test_the_headings_are_returned`, `test_a_heading_is_returned_with_its_synonyms`.
- [ ] **Step 2: Run red.** `cd "$WT/backend" && pg uv run pytest tests/unit/test_mesh_client.py tests/integration/test_mesh_api.py tests/unit/test_search_strategies_endpoint_unit.py -q`. Expected: `ModuleNotFoundError: app.services.mesh_client`.
- [ ] **Step 3: Implement.** `known_heading`: `exact`, compared with `casefold`, answering NLM's own spelling; then `entry_terms`. One press costs one unit. No retry. In `quotas.py` make `_COUNTED` hold whole names (`"PubMed checks"`, `"PubMed searches"`, `"MeSH lookups"`) and the message `Too many {...}. Try again in a minute.`: today's two messages stay word for word.
- [ ] **Step 4: Run green, types, gates, commit.** All pass, `test_search_route_limits.py` and `test_pubmed_log_privacy.py` included. Commit `feat(search): look up MeSH headings and their synonyms`.

### Task 5: Counts per term and known articles (B4, B5, B6)

**Files:**
- Create: `backend/app/services/search/day_cache.py`, `backend/app/services/search/term_counts.py`, `backend/app/services/search/known_articles.py`
- Modify: `backend/app/services/search/quotas.py`, `backend/app/api/deps/pubmed.py`, `backend/app/api/v1/endpoints/search_strategies.py`, `backend/app/schemas/search_strategy.py`, generated API types
- Test: `backend/tests/integration/test_term_counts.py`, `backend/tests/integration/test_known_articles.py`, `backend/tests/integration/test_strategy_privacy.py`, `backend/tests/unit/test_search_strategies_endpoint_unit.py`

**Interfaces:**
- Consumes: `render_term`, `render_concept`, `render_concepts`, `render_query`, `ensure_can_search`, `strategy_at`, `OpenPubMed`, `PubMedClient.esearch`.
- Produces: `TERM_COUNTS = parse("60/minute")`, name `"term"`, "PubMed term counts"; `DayCache` with `get(kind: str, text: str) -> str | None` and `put(kind: str, text: str, value: str) -> None`; `day_cache()` dependency; `count_terms(db, *, project_id, user_id, terms, open_client, cache) -> list[TermCount]`; `check_known_articles(db, *, project_id, user_id, version, open_client, cache) -> KnownArticlesRead`.

| Route | Limit | Body | Answer |
|---|---|---|---|
| `POST /projects/{project_id}/search-strategy/term-counts` | 120/min | `{terms: [Term]}`, 1 to 5 | `{counts: [TermCount]}`, in the order asked |
| `POST /projects/{project_id}/search-strategy/known-articles` | 30/min | `{strategy_version}` | `KnownArticlesRead` |

```python
class TermCount(BaseModel):
    status: Literal["counted", "failed", "not_counted"]   # not_counted: the quota or the time ended first
    count: int | None
    skipped: bool   # PubMed does not have this phrase or heading, and leaves it out of a query
class KnownArticleRead(BaseModel):
    kind: Literal["pmid", "doi"]; value: str; pmid: str | None
    status: Literal["found", "missed", "not_in_pubmed", "not_tested"]
    missed_by: list[str]      # concept ids; empty in text mode
    missed_by_limits: bool
class KnownArticlesRead(BaseModel):
    articles: list[KnownArticleRead]; checked_at: datetime
```

Order of `check_known_articles`: (1) in one short session of its own, `ensure_can_search`, then `strategy_at`; (2) that session is closed; (3) cache, quota and network. So a stranger gets 404 and a viewer 403 also with a wrong version, and neither learns whether the strategy changed. `count_terms` does the same without the strategy.

Rules for this task: the client, gate and opener of slice `sources`, no second path. Nothing of a term in a log, an error or a cache KEY: the key is `search:{kind}:{UTC date}:{sha256 of the rendered text}`, with no project and no person. Tests never call NCBI and use an in-memory `DayCache`.

- [ ] **Step 1: Write the failing tests.** `test_term_counts.py`:
  - `test_each_term_is_counted_alone`: two terms, two ESearch calls with `retmax` 0 and the texts of the renderer.
  - `test_a_phrase_outside_the_index_is_skipped`: `esearch_skipped.json` gives `skipped: true`.
  - `test_a_term_counted_today_costs_nothing`: second call: no request, no quota unit; the next UTC day: one request.
  - `test_the_cache_key_holds_no_term`; `test_without_redis_it_still_counts` (`RedisError` on get and put).
  - `test_the_quota_ends_in_the_middle_of_a_batch`: 58 units spent, 5 terms: 2 `counted`, 3 `not_counted` with `count: null`; status 200.
  - `test_when_pubmed_stops_the_rest_is_not_asked`: the second of four fails: `counted, failed, not_counted, not_counted`, two requests.
  - `test_six_terms_are_refused` (422).
  - `test_who_may_count_terms`: stranger 404, viewer 403; the stub got no call and no quota unit is spent (`_left` as in `test_preview_search.py`).
  - `test_no_transaction_is_open_while_pubmed_answers` (as `test_no_connection_waits_on_pubmed` there: the caller's session and the pool, seen from inside the stub).

  `test_known_articles.py`, with a stub that answers by the text it gets:
  - `test_who_may_test_known_articles`: stranger 404, viewer 403, each with the right and with a wrong `strategy_version`; the stub got no call and no quota unit is spent.
  - `test_no_transaction_is_open_while_pubmed_answers`: seen from inside every stubbed ESearch.
  - `test_the_whole_query_stands_in_its_own_brackets`, on the exact text sent: a pasted `heart failure OR sepsis` gives `(heart failure OR sepsis) AND (1[uid] OR 2[uid])`; one concept `sepsis` with humans gives `((("sepsis"[tiab])) NOT ("Animals"[mh] NOT "Humans"[mh])) AND (1[uid] OR 2[uid])`; the call of one concept gives `("sepsis"[tiab]) AND (2[uid])`.
  - `test_found_missed_by_one_concept_and_not_in_pubmed`: three PMIDs, two concepts: `found`; `missed` with `missed_by == [second id]`; `not_in_pubmed`.
  - `test_missed_by_the_limits`: both concepts have it, the query with limits does not: `missed_by == []`, `missed_by_limits`.
  - `test_only_a_resolved_doi_is_cached` (`"10.1000/x"[aid]`; exactly one id counts, and is looked up once a day; none or several is `not_in_pubmed`, is not cached and is asked again).
  - `test_an_empty_strategy_tests_nothing`: all `not_tested`, no request.
  - `test_text_mode_has_no_concepts`: found or missed, `missed_by == []`, `missed_by_limits` false.
  - `test_a_changed_strategy_is_refused` (409 `STRATEGY_CHANGED`, no request); `test_pubmed_is_down` (502, nothing partial); `test_the_quota_is_over` (429).

  `test_strategy_privacy.py`, with the fixture `logging_set_up` and the exporter of `test_pubmed_log_privacy.py`: `test_no_term_and_no_known_article_is_in_a_log_a_span_or_an_error`, parametrised over the two services, INFO and DEBUG. A marker term, a marker heading, a marker concept name and a marker DOI go through: success, PubMed failure, timeout, quota over, and `RedisError` on `get` and on `put` of the REAL `DayCache` (its Redis client is a stub that raises with the key and the value in its text). The marker is in no structured log, stdlib record, span or error answer, and in no cache key.

  Handlers, called directly: `test_the_counts_are_returned`, `test_the_known_articles_are_returned` (the version is forwarded).
- [ ] **Step 2: Run red.** `cd "$WT/backend" && pg uv run pytest tests/integration/test_term_counts.py tests/integration/test_known_articles.py tests/integration/test_strategy_privacy.py tests/unit/test_search_strategies_endpoint_unit.py -q`. Expected: import errors.
- [ ] **Step 3: Implement.** Term counts: cache first, then `spend(TERM_COUNTS, ...)` and one ESearch per term; stop asking after the first failure, a `RateLimitError`, or 25 s. Only `counted` is cached, for 24 hours; of the DOIs only a resolved one is. `DayCache` catches `RedisError` and logs the exception's type only. Known articles, in the order given above: PMIDs of the DOIs; which exist: `(1[uid] OR 2[uid])`; then `(<whole query>) AND (<ids>)`, the query ALWAYS in a pair of brackets of its own, because PubMed reads AND, OR and NOT from left to right; only when one is missed, in blocks mode, one call per concept with terms, `render_concept(...) AND (<missed ids>)`. At most 32 calls, each one unit of `TERM_COUNTS`, all within `asyncio.timeout(60)`, which becomes the 502.
- [ ] **Step 4: Run green, types, gates, commit.** Commit `feat(search): count terms and test known articles on PubMed`.

### Task 6: A run keeps its strategy (B9)

**Files:**
- Modify: `backend/app/schemas/pubmed_search.py`, `backend/app/schemas/search_run.py`, `backend/app/services/search/pubmed_run.py`, `backend/app/services/search/listing.py`, `backend/app/api/v1/endpoints/pubmed_searches.py`, `frontend/test/helpers/searchHarness.tsx` (`strategy: null` in `searchRow`), generated API types
- Test: `backend/tests/integration/test_strategy_run.py`, `backend/tests/integration/test_search_listing.py`, `backend/tests/unit/test_pubmed_searches_endpoint_unit.py`

**Interfaces:**
- Consumes: `strategy_at`, `render_query`, `current_strategy`.
- Produces: `PubmedRunQuery.strategy_version: int | None = None` (ge 1, "The version of the saved strategy this query is the text of."); `run_pubmed_search(..., strategy_version: int | None = None)`; `SearchRow.strategy: Literal["current", "earlier"] | None`, "Whether the strategy it ran still gives the same query; null for a search made without one."; `strategy_snapshot = {"row_version": int, "document": {...}}`.

Rules for this task: the browser never sends a snapshot. The list never loads a snapshot's document. The strategy is read after the role check, before the quota is spent and before PubMed is asked, in a transaction closed before the call. Lock order and the second role check of `run_pubmed_search` stay as they are.

- [ ] **Step 1: Write the failing tests.** `test_strategy_run.py`:
  - `test_a_run_keeps_the_strategy_it_ran` (version and document, limits with reasons and known articles included).
  - `test_a_run_of_a_changed_strategy_is_refused_before_pubmed`: 409 `STRATEGY_CHANGED`, no request, no run unit, no row.
  - `test_a_query_that_is_not_the_strategys_text_is_refused` (same 409).
  - `test_a_strategy_changed_while_pubmed_answers_keeps_the_old_snapshot`: saved again inside the stub's ESearch: the snapshot is what was run.
  - `test_the_old_body_still_runs` (`{"query_text"}` and with `searched_on`): `strategy_snapshot` is SQL NULL.
  - `test_a_client_cannot_send_a_snapshot` (422).

  Listing: `test_a_run_of_an_earlier_strategy_is_told`: `current` after the run; `current` after only a known article was added; `earlier` after a term was added; `earlier` when the saved strategy has nothing left to search; `null` for a pasted search; `test_an_unreadable_strategy_does_not_close_the_list`: the row of `{"version": 2}` gives `strategy: null`, status 200. In `test_the_list_makes_a_fixed_number_of_statements` the pattern becomes `search_runs\.(?:found_ids|strategy_snapshot(?! IS NOT NULL)|corrections(?!\[))`: the flag passes, loading the document still fails. Its count assertion stays (one search and thirty make the same number of statements).

  Handler: in `test_a_saved_import_is_queued_or_said_to_have_failed` the `run` branch sends `PubmedRunQuery(query_text="asthma", searched_on=today, strategy_version=3)` and `assert_awaited_once_with` gains `strategy_version=3`. Without the change this existing test fails.
- [ ] **Step 2: Run red.** `cd "$WT/backend" && pg uv run pytest tests/integration/test_strategy_run.py tests/integration/test_search_listing.py tests/unit/test_pubmed_searches_endpoint_unit.py -q`. Expected: `strategy_version` refused as unknown (422), `strategy` missing on the row.
- [ ] **Step 3: Implement.** In the list, select `SearchRun.strategy_snapshot.is_not(None)` as a flag, never the snapshot, and compare the row's `query_text` with that of `current_strategy`, read once for the list. The select has three columns then, so `corrected_at = dict(...)` is rewritten. The columns in `unread` keep `raiseload`.
- [ ] **Step 4: Run green**: the three files of Step 2 with `tests/integration/test_pubmed_search_run.py`, types, gates; `cd "$WT" && npm run test:run -- frontend/test/components/SearchSection.test.tsx`. Commit `feat(search): keep the strategy a PubMed run used`.

### Task 7: The Strategy view: ways in, saving, conflict (B4, B7, B12)

**Files:**
- Create: `frontend/components/search/SearchTab.tsx`, `frontend/components/search/strategy/{StrategyView,StrategyStart,StrategySkeleton,TextStrategyEditor,StrategyConflictDialog,StartOverDialog}.tsx`, `frontend/hooks/search/useStrategyDraft.ts`, `frontend/services/strategyService.ts`, `frontend/lib/search/strategyDocument.ts`, `frontend/lib/copy/strategy.ts`
- Modify: `frontend/components/layout/sectionViews.ts`, `frontend/components/navigation/SectionViewSwitcher.tsx`, `frontend/lib/copy/{navigation,index}.ts`, `frontend/pages/ProjectView.tsx`, `frontend/components/search/SearchSection.tsx`, `frontend/hooks/search/usePanelGuard.ts`, `frontend/lib/query-keys/screening.ts` (`strategy(projectId)`, under `project`)
- Test: `frontend/test/components/StrategyView.test.tsx`, `frontend/test/useStrategyDraft.test.tsx`, `frontend/test/strategyDocument.test.ts`, `frontend/test/helpers/searchHarness.tsx`, `frontend/test/components/{SearchSection,Topbar.headerActions}.test.tsx`

**Interfaces:**
- `sectionViews.search`: `{value: 'strategy', label: 'Strategy', urlParam: 'searchTab'}`, `{value: 'sources', label: 'Sources', urlParam: 'searchTab', isDefault: true}`.
- `SearchTab({projectId})`: owns `useStrategyDraft`; mounts the Strategy view at its first visit; keeps both views mounted and hides one with `hidden`, so a switch loses no typed text.
- `SearchSection` gains `visible: boolean`, `unsavedStrategy: boolean`, `onBuild: () => void`; hidden, it sets the header actions to `null`. `onBuild` ONLY switches to the Strategy view (`searchTab=strategy`): it starts no document. `usePanelGuard` gains `alsoUnsaved: boolean`, which arms the leave guard and nothing else: a move inside the Search section never asks because of it, and it never discards a panel's text.
- `strategyDocument.ts`: `documentToSave(document): StrategyDocument`, the form the server stores (spaces of names, notes and terms trimmed and collapsed as in "The document, version 1", DOI in lower case, a blank `limits_note` as `null`, every optional field present); `sameDocument(a, b): boolean` on that form, whatever the order of the keys (`hashKey` of TanStack Query sorts them).
- `useStrategyDraft(projectId: string, enabled: boolean)` returns:

```ts
interface StrategyDraft {
  page: StrategyPageRead | undefined; loadFailed: boolean;
  reload(): void;                          // reads the strategy and the searches list again
  document: StrategyDocument | null;       // null: nothing saved, or after startOver
  edit(next: StrategyDocument): void;      // does nothing before the read answered, or during a conflict
  startOver(): void;                       // document is null, `saved` stays; nothing is sent until the next edit
  holdText(refused: boolean): void;        // the query box has a text the server refuses
  saved: StrategyRead | null;              // the version this draft started from, with its query text
  state: 'saved' | 'waiting' | 'saving' | 'failed' | 'conflict';
  conflict: {current: StrategyRead; yourQueryText: string} | null;
  useTheirs(): void; retry(): void;
  unsaved: boolean;                        // an edit not saved, a refused text, or a conflict not answered
}
```

Rules for this task: what is not saved (the draft, the documents sent without an answer, a waiting conflict) lives per project in memory, in `frontend/stores/strategyDrafts.ts`, never in the URL or a browser store; it outlives the view and goes at sign-out. One save at a time; an edit made during a save is saved after it, with the version it answered. `AppShell.tsx` and `Topbar.tsx` are not edited; the five shared files of the Global Constraints are, and the PR names them. Two `useLeaveGuard` calls would overwrite each other: there is one, in `usePanelGuard`.

How a save behaves (all in `useStrategyDraft`):
- **What is sent** is `documentToSave(draft)`, and the draft holds only what the server accepts: an unfinished item stays in its editor's own state, never in the draft, so it does not stop the saving of the rest. In this task that is the query box: blank, or above 50,000 characters, it keeps its text, says why, calls `holdText(true)`, and the last good text stays the document.
- **What comes back** never replaces a text being typed: an answer is shown only where nothing was edited since, and a focused field keeps its own text.
- **The searches list.** `invalidateQueries({queryKey: screeningKeys.searches(projectId)})` after: a save whose `query_text` differs from that of `saved` (no strategy counts as `""`), `useTheirs`, and every 409 that brings another version. Never the `project` prefix.
- **An older read never wins.** `cancelQueries` on the strategy key before each save. Both the `queryFn` and the `setQueryData` of a save go through one function that keeps the cached strategy when the other has a lower `row_version`, or is `null` while one is cached.
- **A lost answer.** When a save ends without an answer (`isAnswerLost` of `searchErrors.ts`), the document sent is kept in the project's store (`lost` in `stores/strategyDrafts.ts`), so it outlives the view. A 409 whose `details.current.document` is the `sameDocument` as one of them is this browser's own save: take its `row_version` and save the newer draft at once, with no question. Only a save that succeeds empties `lost` (a 429 does not). Any other 409 is a conflict.
- **A 409 without `details.current`** (no strategy is stored) is accepted: the strategy is read again, and nothing crashes.
- **A conflict** stops saving, and the view is read-only until the choice, so *Copy mine* copies the text of all that was sent. The dialog can be closed (Escape, outside, Close) without a choice: nothing is saved, and a bar stays over the document in the Strategy view with a button that opens the dialog again. `unsaved` stays true, so leaving the section asks. The browser's Back is outside the leave guard, as everywhere in prumo.

Ways in: `StrategyStart` is shown only when the read has ANSWERED `strategy: null` and there is no draft, or after *Start over*. Its *Build a search* and *Paste a PubMed query* are the only buttons that start a document. While the read is loading or failed there is no way to start one. A saved strategy is replaced only through *Start over*.

Copy (`strategy.ts`, namespace `strategy`):

```ts
startTitle: 'Start a search strategy', startBody: 'A strategy joins your concepts into one PubMed query and keeps every version you run.',
build: 'Build a search', readOnly: 'You can read the strategy. Only reviewers and managers can change it.',
loadErrorTitle: 'Could not load the strategy', saving: 'Saving...', savedNow: 'Saved', notSaved: 'Not saved', retry: 'Try again',
textLabel: 'PubMed query', textLimits: 'Limits in this query, and why (optional)', noStrategy: 'No strategy yet',
startOver: 'Start over', startOverTitle: 'Start over?', startOverBody: 'What you build next replaces this strategy. Searches already run keep theirs.',
conflictTitle: 'Someone else changed this strategy', conflictBody: '{{name}} saved it on {{date}}. Your last changes are not saved.',
conflictBar: 'Not saved: someone else changed this strategy.', conflictOpen: 'See their version',
queryEmpty: 'Write or paste a query. The last one saved is kept until then.',
theirQuery: 'Their query', useTheirs: 'Use theirs', copyMine: 'Copy mine', copied: 'Copied', copyFailed: 'Could not copy. Select the text and copy it.', yourQuery: 'Your query',
```

- [ ] **Step 1: Write the failing tests.** Hook, fake timers: `ten quick edits make one save, 800 ms after the last`; `an edit during a save is saved next, with the new version`; `a refetch does not replace an unsaved edit`; `a newer version arrives while nothing is unsaved: it is shown`; `a failed save keeps the edit and offers a retry`; `after a conflict nothing is saved until the person chooses`; `useTheirs shows the other version and saves on top of it`; `a save that changes the query text reads the searches list again`; `a save that leaves the query text as it was does not` (only a known article added); `useTheirs reads the searches list again`; `a conflict reads the searches list again`; `a save never reads the strategy again` (one GET in the MSW log); `a lost answer and a further edit show no conflict` (D1 stored as version 2, its answer lost; edit to D2; the 409 brings D1; D2 is sent with version 2; state `saved`, no dialog); `the server's order of keys and trimmed spaces do not hide our own document`; `after a lost answer another person's version is still a conflict`; `a 409 without details.current reads the strategy again and does not crash`; `an older read that lands after a save is dropped` (a GET held back, a save, then the GET answers the version before); `a read that started before a save is cancelled`; `a text the server refuses is not sent, and the known articles changed beside it are`; `an answer does not take the space just typed`; `an edit before the read answered does nothing`.

  `strategyDocument.test.ts`: `documentToSave` for each rule; `sameDocument` with other key order, a real difference, and the order of terms (which counts).

  View: `loading shows the skeleton`; `nothing yet: the three ways in` (*Build a search* starts blocks; *Paste a PubMed query* the text editor; *Log a search I already ran* goes to Sources with the log panel open); `with a saved strategy and no search, Build a search on Sources shows that strategy and sends no PUT`; `Build a search on Sources before the read answered starts nothing`; `Build a search on Sources with nothing saved shows the three ways in`; `a failed read offers a retry, and Sources still works`; `a viewer reads and sees no write control` (one line says why; no PUT in the MSW log); `the conflict shows their query, and Copy mine copies mine`; `the conflict dialog gives the focus back`; `closing the conflict without a choice saves nothing, and the bar opens it again` (the focus goes to the button of the bar); `leaving with an unanswered conflict asks first`; `an empty or too long query says why and keeps the last one`; `start over asks first, and stores nothing until the next edit`; `switching views keeps a pasted query and an unsaved strategy`; `leaving with an unsaved strategy asks first`; `nothing typed is in the URL or in a browser store`.

  Sources: `an empty project offers Build a search`; `?tab=search` still opens Sources. Topbar: add `'search'` to the `it.each` of sections.
- [ ] **Step 2: Run red.** `cd "$WT" && npm run test:run -- frontend/test/strategyDocument.test.ts frontend/test/useStrategyDraft.test.tsx frontend/test/components/StrategyView.test.tsx frontend/test/components/SearchSection.test.tsx frontend/test/components/Topbar.headerActions.test.tsx`. Expected: modules not found, `search` has no views.
- [ ] **Step 3: Implement.** The save is a `useSingleFlightMutation`; its answer goes to the cache with `setQueryData` as said above. `renderSearch` of the harness mounts `SearchTab` from now on. A 409 is read from `ApiError.details`. The conflict dialog has both texts in read-only boxes, so *Copy mine* works by hand when the clipboard refuses. *Build a search* of the start screen starts `{version: 1, mode: 'blocks', concepts: [...suggested proposals, no terms], ...}`, or one unnamed-by-the-protocol concept "Concept 1" with an empty protocol; ids from `crypto.randomUUID()`. Until Task 8 the blocks show names only.
- [ ] **Step 4: Run green, gates, commit.** The whole `npm run test:run`, the frontend gates. Commit `feat(search): add the Strategy view with saving and conflicts`.

### Task 8: Concepts and terms (B1, B2, B3)

**Files:**
- Create: `frontend/components/search/strategy/{ConceptList,ConceptBlock,TermRow,AddTerm,MeshPicker,SynonymList}.tsx`, `frontend/hooks/search/useMesh.ts`
- Modify: `frontend/lib/search/strategyDocument.ts`, `frontend/components/search/strategy/StrategyView.tsx`, `frontend/services/strategyService.ts`, `frontend/lib/copy/strategy.ts`
- Test: `frontend/test/components/ConceptList.test.tsx`, `frontend/test/strategyDocument.test.ts`

**Interfaces:**
- Consumes: `StrategyDraft.document`, `edit`, `page.concepts`, `page.keywords`.
- Produces, beside `documentToSave` and `sameDocument` of Task 7: pure edits in `strategyDocument.ts`, each `(document: BlocksStrategy, ...) => BlocksStrategy`: `addConcept(proposal | null)`, `renameConcept(id, name)`, `removeConcept(id)`, `addTerm(conceptId, term)` (a term already there changes nothing), `replaceTerm(conceptId, index, term)` (when the concept already has that term, one stays), `removeTerm(conceptId, index)`; `canBeNearby(text): boolean`: two words or more, a word being a part between spaces with a letter or digit, and no `*`, the rule of `NearbyTerm`; `termProblem(text, kind: 'word' | 'nearby'): 'empty' | 'long' | 'characters' | 'nearby' | null`, the bounds of `TermText`, and `'nearby'` when `canBeNearby` is false.
- `addConcept(null)` names it "Concept 1", or the next number free: a name is never blank.
- `useFindHeadings(projectId)`, `useMeshHeading(projectId)`: `useSingleFlightMutation`, sent on a press or Enter, never per keystroke.

Rules for this task: text goes to NLM only through our two POST routes. No protocol text is ever put in a term or a term box by itself; a keyword enters a concept by a press, as a title/abstract word. A dialog or list that closes gives the focus back (`lib/dialogOpener.ts`). No AI wording.

**Nearby words are a choice, not only a repair.** `AddTerm` has *Match as*: *Exact phrase* (default) or *Nearby words*, for any text; *Add* with *Nearby words* on a text that cannot be one says why and adds nothing. The row of a word or nearby term has the same choice only when `canBeNearby(text)`: switching it goes through `replaceTerm`. A row of one word, with `*`, or a heading has none.

**Unfinished items stay in their editor:** a term being typed, and a concept name while it is blank or above 200 characters, are component state and never reach `edit`. The document keeps the last good name; on blur an empty name box shows it again. Nothing the person adds meanwhile waits for them.

Copy: `addConcept: 'Add a concept'`, `conceptName: 'Concept name'`, `removeConcept: 'Remove concept'`, `and: 'AND'`, `notUsed: 'Not used in the query'`, `use: 'Use {{name}}'`, `fromProtocol: 'From the protocol'`, `keywords: 'Keywords of the protocol'`, `addKeywordTo: 'Add {{keyword}} to a concept'`, `addWord: 'Add a word or a phrase'`, `add: 'Add'`, `findHeading: 'Find a MeSH heading'`, `noHeading: 'MeSH has no heading with this name.'`, `meshDown: 'MeSH did not answer. You can go on with words and try again later.'`, `tagMesh: 'Subject heading (MeSH)'`, `tagWord: 'Title or abstract'`, `tagNearby: 'Nearby words'`, `narrower: 'With narrower headings'`, `synonyms: 'Synonyms from MeSH'`, `addSynonym: 'Add {{term}}'`, `dismiss: 'Dismiss'`, `removeTerm: 'Remove {{term}}'`, `termEmpty: 'Write a word.'`, `termLong: 'Use 200 characters or fewer.'`, `termCharacters: 'Leave out quotation marks and square brackets.'`, `matchAs: 'Match as'`, `exactPhrase: 'Exact phrase'`, `nearbyHelp: 'Finds the words next to each other, in any order.'`, `nearbyRefused: 'Nearby words need a phrase of two words or more, without *.'`, `nameEmpty: 'Write a name. Until then the last one is kept.'`, `nameLong: 'Use 200 characters or fewer.'`, `sentTo: 'A heading you look up goes to the U.S. National Library of Medicine (MeSH). A word you add goes to PubMed, to be checked and counted. Your name and e-mail are not sent.'`, `meshCredit: 'Subject headings from MeSH, U.S. National Library of Medicine.'`

- [ ] **Step 1: Write the failing tests.** `strategyDocument.test.ts`: each function, input unchanged; the same term twice stays once; `replaceTerm` with a term already there leaves one; `termProblem` and `canBeNearby` cases: `heart failure` yes; `sepsis`, `heart fail*`, `heart -` no. `ConceptList.test.tsx`: `the suggested concepts are blocks, the others are one press away`; `an empty protocol lets the person name the concepts`; `a keyword goes in only when it is pressed`; `a heading is added with its narrower headings, and can be used without them`; `a made-up heading is refused and adds nothing`; `synonyms are offered after a heading and added one by one`; `typing sends nothing to MeSH`; `with MeSH down a word can still be added`; `a word with a quotation mark is refused with the reason`; `removing a term moves the focus to the next one`; `a viewer sees names and terms with no control`; `the MeSH credit is shown`; `it says that a heading goes to the National Library of Medicine and a word to PubMed` (on screen before anything is sent); `a phrase is added as nearby words` (the PUT has `kind: "nearby"`); `a phrase already added is switched to nearby words and back`; `one word or a wildcard cannot be added as nearby words, with the reason` (nothing added); `the row of one word, of a wildcard and of a heading offers no nearby words`; `a name cleared and a term half typed stay in their boxes while another term is saved` (the PUT has the last good name and no half term); `a space at the end of a name stays while it is typed`.
- [ ] **Step 2: Run red.** `cd "$WT" && npm run test:run -- frontend/test/strategyDocument.test.ts frontend/test/components/ConceptList.test.tsx`. Expected: modules not found.
- [ ] **Step 3: Implement.** One hairline between concepts, "AND" on it, no card in a card. A term is a row: text, tag (for a phrase that can be both, the choice of *Match as*), place for the count, remove. `sentTo` is a line under the add controls, always visible to who can edit. Under `sm` the tag goes below the text. Synonyms live in component state: *Dismiss* hides, nothing is stored.
- [ ] **Step 4: Run green, gates, commit.** Commit `feat(search): build a strategy from concepts, words and MeSH headings`.

### Task 9: The check, the counts and the run (B4, B5, B9)

**Files:**
- Create: `frontend/components/search/strategy/{StrategyCheckPane,TermCount}.tsx`, `frontend/hooks/search/{useStrategyCheck,useTermCounts}.ts`
- Modify: `frontend/components/search/strategy/{StrategyView,ConceptBlock,TermRow}.tsx`, `frontend/components/search/{SearchTab,SearchSection,SearchListRow}.tsx`, `frontend/hooks/search/usePubmedSearch.ts`, `frontend/services/{searchService,strategyService}.ts`, `frontend/lib/search/searchErrors.ts`, `frontend/lib/copy/{strategy,search}.ts`
- Test: `frontend/test/useStrategyCheck.test.tsx`, `frontend/test/components/StrategyCheckPane.test.tsx`, `frontend/test/searchMutations.test.tsx`, `frontend/test/components/SearchSection.test.tsx`

**Interfaces:**
- Consumes: `StrategyDraft` (`saved`, `state`, `unsaved`, `reload`), `checkPubmedQuery`, `PubmedCheckResult`, `replaceTerm`, `removeTerm`, `canBeNearby`.
- `SearchTab` now owns what `SearchSection` kept to itself about a started search: `saved: PubmedSearchStarted | null` and `toFocus: string | null`. `SearchSection` takes them as props with `onStarted(started | null)` and `onFocus(id | null)`. The paste panel and the Strategy pane both call the one `onStarted`, which sets the two; the pane then goes to `searchTab=sources`. The focus effect also waits for `visible`: a hidden row cannot take the focus. Clearing `saved` once the import is under way becomes an effect: a component cannot set its parent's state while it renders.
- Produces: `useStrategyCheck(projectId, queryText: string | null)` returns `{result, askedAt, askedText, checking, failed, checkAgain}`; `useTermCounts(projectId, terms: Term[], ready: boolean)` returns `{countOf(term): TermCount | undefined, countAgain}`; `runPubmedQuery(projectId, {query, strategyVersion?})`, both callers moved.

Rules for this task: the text checked is the server's `saved.query_text`; the browser renders none. The existing check route, no other. A check starts when that text changes, with no second delay: the 800 ms are in the save. Counts start after the check settles, five terms a call, one call after the other, and stop when the text changes. The run is a `useSingleFlightMutation` and keeps `onSettled: invalidateScreening`. *Run* is closed while `unsaved` is true. *Match nearby words* is offered only for a word term with `canBeNearby(text)`: anything else would be a term the server refuses. A 409 `STRATEGY_CHANGED` calls `reload()`.

Copy: `paneTitle: 'PubMed, all concepts together'`, `notChecked: 'Not checked: PubMed did not answer'`, `checkAgain: 'Check again'`, `nothingToCheck: 'Add a term to see how many records PubMed has.'`, `outsideIndex: "Not in PubMed's phrase index"`, `outsideIndexWhy: 'PubMed leaves this phrase out of the query without a word.'`, `unknownHeading: 'PubMed does not know this heading'`, `matchNearby: 'Match nearby words'`, `remove: 'Remove'`, `counting: 'Counting...'`, `notCounted: 'Not counted'`, `countAgain: 'Count again'`, `runClosedTooMany: 'Too many records for one run. Narrow the query or split it by date.'`, `runClosedUnsaved: 'Save your changes first.'`, `runClosedUnchecked: 'Wait for the check of this query.'`, `changedBeforeRun: 'Someone else changed this strategy. Nothing was run.'`; in `search.ts`: `earlierStrategy: 'Run with an earlier strategy'`.

- [ ] **Step 1: Write the failing tests.** Hooks: `ten quick edits make one check` (through `StrategyView`, fake timers: one PUT, one POST to `searches/pubmed/check`); `an edit that leaves the query as it was makes no check`; `an answer for an older query is dropped`; `counts wait for the check, five terms a call`; `an edit stops the counts still to ask`; `a term counted before is not asked again`; `a viewer asks nothing`.

  Pane: `the count with its date`; `after an edit the result is marked outdated until the new one`; `PubMed is down: it says so, and editing goes on`; `too many checks: try again in a minute`; `a phrase outside the index is labelled, and Match nearby words replaces it`; `Remove takes the phrase out`; `a one-word term outside the index offers only Remove`; `a phrase with a wildcard outside the index offers only Remove`; `a term not counted is marked, never zero`; `above 9,999 the count is shown and Run is closed with the reason`; `Run is closed while an edit is not saved or not checked`; `Run sends the version, then the new row in Sources has the focus`; `a run whose import did not start says in Sources that the search is saved` (`import_status: 'failed'`: `savedNotStarted` is on screen and the row has the focus); `Run is closed while the query box has a text that was not saved`; `two presses make one run`; `a lost answer says the search may have been saved`; `a strategy changed by someone else: nothing was run, and theirs is loaded`; `the PubMed notice and credit are shown`. Row: `a run with an earlier strategy says so`, and nothing for `current` or `null`. Both views, in `SearchSection.test.tsx` through `SearchTab`, with MSW handlers that keep the saved text and the runs and compute `strategy` as the server does: `a run, an edit and a save: Sources says it ran an earlier strategy` (switch by the tab, no reload); `after Use theirs with another query, Sources says so too`. The paste panel's own focus and `savedNotStarted` tests stay green.
- [ ] **Step 2: Run red.** `cd "$WT" && npm run test:run -- frontend/test/useStrategyCheck.test.tsx frontend/test/components/StrategyCheckPane.test.tsx frontend/test/searchMutations.test.tsx frontend/test/components/SearchSection.test.tsx`. Expected: modules not found; Sources without the new line.
- [ ] **Step 3: Implement.** Two columns from 900 px of the view's own width, the pane second and sticky; one column below, the pane first. *Run* is the one filled button. Reuse `PubmedCheckResult` for count, warnings, skipped parts and reading. The query is behind the existing "Show the query". After a run: `onStarted`, as after a paste.
- [ ] **Step 4: Run green, gates, commit.** Commit `feat(search): check, count and run the strategy on PubMed`.

### Task 10: Limits, known articles, reused strategies (B6, B8, B10)

**Files:**
- Create: `frontend/components/search/strategy/{LimitsSection,LimitDialog,KnownArticles,ReusedSources}.tsx`, `frontend/hooks/search/useKnownArticles.ts`, `frontend/lib/search/knownArticle.ts`
- Modify: `frontend/components/search/strategy/{StrategyView,TextStrategyEditor}.tsx`, `frontend/services/strategyService.ts`, `frontend/lib/copy/strategy.ts`
- Test: `frontend/test/components/{LimitsSection,KnownArticles,ReusedSources}.test.tsx`, `frontend/test/knownArticle.test.ts`

**Interfaces:**
- Consumes: `StrategyDraft`, the route `known-articles`, the types of Task 5.
- Produces: `parseKnownArticle(text: string): KnownArticle | null` (a PMID, a DOI, `https://doi.org/...`, `https://pubmed.ncbi.nlm.nih.gov/<pmid>/`); `useCheckKnownArticles(projectId)` (`useSingleFlightMutation`, sends the saved version).

Rules for this task: the draft gets only what the server accepts. An unfinished limit (half a date, no reason, nothing chosen) stays in its dialog, a source without its note or reference stays in its form, and a PMID or DOI being typed stays in its box; each enters the draft by *Add*, and none stops the saving of the rest. A blank `limits_note` is sent as `null`. A limit is off until added. Text mode shows known articles and reused sources, and the `limits_note` instead of limits. The dialog gives the focus back.

Copy: `limits: 'Limits'`, `noLimits: 'None. A limit can lose studies, so each one needs a reason.'`, `addLimit: 'Add a limit'`, `limitDates: 'Publication dates'`, `limitLanguage: 'Language'`, `limitType: 'Publication type'`, `limitHumans: 'Humans'`, `limitHumansHelp: 'Leaves out records indexed for animals and not for humans. Records not indexed yet stay.'`, `from: 'From'`, `to: 'To'`, `reason: 'Reason'`, `needReason: 'Write the reason in one line. It goes with the limit into the report.'`, `needChoice: 'Choose at least one.'`, `needDate: 'Write one date at least, the first before the second.'`, `known: 'Articles you already know'`, `knownHelp: 'Add a few articles this search must find.'`, `knownNone: 'Not tested'`, `addKnown: 'Add a PMID or DOI'`, `badKnown: 'Write a PMID or a DOI.'`, `checkKnown: 'Check these articles'`, `knownResult: '{{found}} of {{total}} found'`, `found: 'Found'`, `missed: 'Missed'`, `missedBy: 'Missed by {{concepts}}'`, `missedByLimits: 'Missed because of the limits'`, `notInPubmed: 'Not found in PubMed'`, `knownOutdated: 'You changed the strategy after this check.'`, `reused: 'Reused strategy or published filter'`, `reusedStrategy: 'Strategy'`, `reusedFilter: 'Filter'`, `reusedNote: 'What you took from it'`, `reusedReference: 'Reference'`, `addReused: 'Add a source'`

- [ ] **Step 1: Write the failing tests.** `each limit needs a reason before it can be added` (four cases; no PUT without it); `a limit shows its reason, and removing it takes it off`; `dates in the wrong order are refused`; `parseKnownArticle` cases, `null` for words; `a known article is added once`; `found, missed by one concept, missed by the limits, not in PubMed` (the concept is named, not its id); `without known articles it says not tested`; `after an edit the result is marked outdated`; `the check waits for the save`; `half a date in the open dialog and half a source in its form are not sent, and a known article added meanwhile is`; `an emptied limits note is sent as null`; `PubMed is down: the articles stay and it can be tried again`; `a strategy changed by someone else is told, and theirs is loaded` (409, `reload()`); `in text mode a missed article names no concept`; `a reused filter is saved with its reference and shown again`; `a viewer sees limits, articles and sources with no control`; `closing the limit dialog returns the focus`.
- [ ] **Step 2: Run red.** `cd "$WT" && npm run test:run -- frontend/test/knownArticle.test.ts frontend/test/components/LimitsSection.test.tsx frontend/test/components/KnownArticles.test.tsx frontend/test/components/ReusedSources.test.tsx`. Expected: modules not found.
- [ ] **Step 3: Implement.** Known articles sit in the pane under the count; limits and reused sources under the concepts.
- [ ] **Step 4: Run green, gates, commit.** Commit `feat(search): add limits with reasons, known articles and reused sources`.

### Task 11: The whole slice

**Files:** none planned; fixes only, each with its test.

- [ ] **Step 1: Check the head again.** The command of the Global Constraints, now and again just before the merge. Expected: the last file on `origin/dev` is `0111_screening_policies.py`; otherwise take the next free number (the name stays `search_strategies`) and repeat Task 1, Step 5.
- [ ] **Step 2: Full tests.** `cd "$WT/backend" && pg uv run pytest -q`; `cd "$WT" && npm run test:run`; all backend and frontend gates; `npm run generate:api-types && git diff --exit-code frontend/types/api`; `bash scripts/docs/check-frontmatter.sh`. Expected: exit 0 everywhere, no diff.
- [ ] **Step 3: Look at it.** `/design-review /projects/<id>?tab=search&searchTab=strategy` at 1280 and 390, light and dark, API stubbed, no real call to NCBI or NLM: start screen, blocks with a phrase outside the index, text mode, conflict, the bar after closing it, a phrase as nearby words, viewer, PubMed down, above 9,999, limits and known articles; and Sources with "Run with an earlier strategy". Expected: no horizontal scroll at 390, one filled button per view, the pane first at 390.
- [ ] **Step 4: Search for what must not be there.** `cd "$WT" && grep -rniE "optimi[sz]ed|validated|cochrane compliant|suggest terms|translate" frontend/lib/copy/strategy.ts frontend/components/search`; `grep -rnE "localStorage|sessionStorage" frontend/components/search frontend/hooks/search`. Expected: nothing.
- [ ] **Step 5: Drop the private database** with the `DROP` of the recipe, and nothing else.
- [ ] **Step 6: PR text.** The section "Deploy order and mixed versions"; the shared shell files; the forms confirmed on 2026-12-25 and the answers with no recording; the contract `current_strategy` for the protocol session.

## Self-review

- **Spec coverage:** B1 to B13 are in the map, each with a named test. The states of §10, Strategy column: loading, empty, error, answer lost, leaving, no permission and conflict in Task 7; service down, too many, working, partial, seen before and saved with no import in Task 9.
- **Types:** `StrategyDocument`, `StrategyRead`, `TermCount`, `KnownArticlesRead`, `strategy_at`, `current_strategy`, `StrategyDraft`, `documentToSave` and `canBeNearby` are defined once, before their first use; `strategy_version` is the request field in Tasks 5 and 6, `row_version` the field of a save.
- **Steps:** each task has its red command with the expected failure, its green run, its gates and its commit.
- **Proportion:** no job, no store, no second renderer, no second check route. Left out on purpose: history of strategies (each run keeps its own), storing the result of the known-article check (slice `report` decides what it needs), a cache for MeSH.
