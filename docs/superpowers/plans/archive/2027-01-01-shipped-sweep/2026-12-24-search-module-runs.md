---
status: shipped
last_reviewed: 2026-12-28
owner: '@raphaelfh'
shipped_on: 2026-12-24
---

# Every import knows its search (slice `runs`) Implementation Plan

> **Archived: historical record, not the current state.** Shipped in #1159.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A PubMed, RIS or Zotero import can say which search it came from; every record keeps the id its site gave it; PRISMA and Methods then count "identified" per real source, and an import without a search works and counts as today.

**Architecture:** A new table `search_runs` holds one search in one source; `article_sync_runs` points to it and `article_sync_events` gains the record id, so there is no second ledger. A new package `app/services/search/` holds the record ids (pure), the searches (guard, name, join, correct, withdraw) and the counting read. `prisma_service.py` loses its identification code and calls that read once; Methods reuses the same rows.

**Tech Stack:** FastAPI, Pydantic 2, SQLAlchemy 2 async, Alembic, Postgres (RLS); React 19, TanStack Query, Vitest, MSW.

**Spec:** `docs/superpowers/specs/2026-12-24-search-module-design.md`, §8.2 (U1 to U9), with §5, §7, §10 *Seen before*, §11 and §12, as amended on 2026-12-24.

## Changes to the spec

Made in the spec already, before the first task; no task edits it. The first version of the counting rule broke in eight states when it was run as a model. Read §5 (record ids, seen before, one file has one source, the counting rule, naming a source later), the table D1 to D8 under §8.2, and §11 (what the rule cannot know). D1 to D8 below are the rows of that table. Section 8.4 says when the JSON copy of the file hash goes.

## Global Constraints

- `$WT` is the worktree root (branch `feat/search-runs`). Every command starts with `cd "$WT"` or `cd "$WT/backend"`. `backend/.env` must exist (link the main checkout's); never print it. Never a bare `git stash`.
- **One migration, Task 1;** no other task edits `backend/alembic/versions/`. **The local Supabase database is shared.** Only Task 1 touches it, and leaves it at the head it found. Never `make db-fresh`, `reset-db` or `alembic stamp`. Tasks 2 to 6 use a private database (next block). Tests that commit use `session_factory` with `throwaway_project`; one service call per `db_session` test.
- **Safe in production alone.** Visible in this slice: the optional search in the three dialogs, the "imported on" notice, and the source names in PRISMA and Methods. No Search section and no other screen.
- Old request bodies stay valid and give today's result and figures. Every new request field is optional; every new response field is additive. A task that edits a public schema runs `npm run generate:api-types` from `$WT` and commits `frontend/types/api/openapi.json` and `schema.d.ts`.
- Endpoints hold auth, order of checks and envelope only; services commit; repositories flush, never commit. Lock order everywhere: the per-project advisory lock (`PUBMED_IMPORT_LOCK`), then the sync run row, then the search row.
- Request schemas have `extra="forbid"`. The server alone sets `run_here`, `source_detail`, `strategy_snapshot`, `found_ids`, `created_by`, `withdrawn_*`, `corrections` and record ids. Every `responses=` entry has a `description`. Query text never goes to a log, a span or an error message.
- The screening session edits `prisma_service.py` outside identification and adds its own migration. In that file touch only the identification code, `_records_not_found` and the lines that call them. That session also adds its duplicate-check request after the commit in `endpoints/article_ris_import.py` and `worker/tasks/import_tasks.py`: a merge keeps both sides. This slice does not call `DuplicateCheckService`.
- Frontend: IO lives in `frontend/services/` and returns `ErrorResult` through `toResult`. No `try/finally` and no `throw` inside `try` in a hook or component. User text is English, in `frontend/lib/copy/`, read with `t(ns, key)`.
- Test-first: red, implement, green, gates, commit. Replaced code goes in the same task. No dead code, no unused export, no baseline that grows, no file above 800 lines. Commits are conventional and end with `Co-Authored-By: Claude Code <noreply@anthropic.com>`; never name a model. The slice ships as one PR to `dev`.
- **Backend gates:** `cd "$WT" && make lint-backend`; `cd "$WT/backend" && uv run python ../scripts/vulture_baseline.py --baseline .vulture_baseline --exec`; `cd "$WT" && for c in scope_guards layered_arch api_response_envelope response_descriptions file_size; do backend/.venv/bin/python scripts/fitness/check_$c.py || echo "FAIL $c"; done`. Expected: exit 0 and no `FAIL`.
- **Frontend gates:** `cd "$WT" && npm run typecheck && npm run lint && npx knip --no-tag-hints && npx knip --production --no-tag-hints && for c in copy_keys react_query_keys frontend_data_path ui_primitives file_size; do python3 scripts/fitness/check_$c.py || echo "FAIL $c"; done`. Expected: exit 0 and no `FAIL`.

**Private database** (Tasks 2 to 6; built as CI builds its own; drop it after Task 6 with the same `DROP`). `pg` must be defined in every shell that runs a backend test:

```bash
export RUNS_DB=postgresql://postgres:postgres@127.0.0.1:54322/prumo_runs_private
pg() { DATABASE_URL="$RUNS_DB" DIRECT_DATABASE_URL="$RUNS_DB" "$@"; }   # both, or alembic writes to the shared one
cd "$WT/backend" && uv run python - <<'PY'
import asyncio, asyncpg, os, pathlib
async def main():
    admin = await asyncpg.connect(os.environ["RUNS_DB"].rsplit("/", 1)[0] + "/postgres")
    for sql in ("DROP DATABASE IF EXISTS prumo_runs_private WITH (FORCE)", "CREATE DATABASE prumo_runs_private"):
        await admin.execute(sql)
    own = await asyncpg.connect(os.environ["RUNS_DB"])
    await own.execute(pathlib.Path("tests/integration/supabase_stub.sql").read_text())
asyncio.run(main())
PY
pg uv run alembic upgrade head && pg uv run alembic check   # Expected: "No new upgrade operations detected."
```

## Review Focus

1. **A deploy in the middle of an import:** the old code still finds a migrated run, because the JSON keys stay (Task 1, round trip); a run that the old code opened after the migration has its hash only in `failure_summary`, and the new code still continues it, matches by it, announces it and gives it its search (Task 1, `test_a_run_opened_by_the_old_code_is_still_found`; Task 4, `test_a_finished_run_of_the_old_code_is_a_known_file`).
2. **The first batch's answer is lost and the browser sends it again with the search:** one search, not two (Task 4, `test_a_resent_first_batch_makes_one_search`).
3. **The page is newer than the server.** A failed hash check never blocks the import (Task 7, `a failed check never blocks the import`). The import itself needs the new backend: an older server refuses a RIS or PubMed body that has `search` with 422 (PubMed sends it by default), and drops a Zotero search without a word. So the PR body gives the order: backend healthy first, then the frontend; on a rollback, both (Task 9, step 4).
4. **A search is withdrawn while its file is still being sent:** the batches go on, the articles stay, the figures leave the search out (Task 6, `test_a_withdrawn_search_does_not_stop_its_import`). Picking the file again is a new import with its own search (Task 4, `test_an_unfinished_file_of_a_withdrawn_search_starts_again`).
5. **The same file is read as another number of records** (a later parser): positions are not trusted (Task 3, `test_positions_are_not_trusted_when_the_record_count_differs`).

## Requirement map

| U1 | U2 | U3 | U4 | U5 | U6 | U7 | U8 | U9 |
|---|---|---|---|---|---|---|---|---|
| 4 (RIS), 5 (PubMed, Zotero), 7, 8 (dialogs) | 3 | 3, 4 (`other`) | 3 (positions), 4 (check, `prisma` equal, three directions), 7 (notice) | 2 (rule), 3 (D5), 4 (D1, D3, D6 through the importer), 5 (D8) | 3 (deleted article), 4 | 2 (read, dates), 9 (names) | 1 (RLS), 4 (guard, forged fields), 6 (forged fields) | 6 |

Order: 1; then 2 and 3 (independent); 4 needs 2 and 3; 5 and 6 need 4; 7 needs 4; 8 needs 5 and 7; 9 needs 2 and 7.

---

### Task 1: The migration, the model and the row security (U8, backend)

**Files:**
- Create: `backend/alembic/versions/0109_search_runs.py`, `backend/app/models/search_run.py`, `backend/tests/integration/test_search_run_schema.py`
- Modify: `backend/app/models/__init__.py`, `backend/app/models/article_author.py`, `backend/app/repositories/article_repository.py` (`create_run`, `resumable_file_run`, `RUN_FILE_SHA256`), `backend/app/services/article_ris_import_service.py` (`_run_of`), `backend/app/infrastructure/privileges/manifest.json` (regenerated), `backend/tests/integration/test_migration_roundtrip.py`, `backend/tests/integration/test_article_ris_import.py` (its two assertions on `failure_summary["file"]` name and hash read the columns)

**Interfaces:**
- Consumes: precedents `0098_external_selections.py`, `models/external_selection.py`, `test_external_selection_schema.py` (constraints, `_attempt` probe with `regrant`), `0106_protocol_drafts.py` (`SET LOCAL lock_timeout = '10s'`), `test_0106_protocol_drafts_roundtrip`.
- Produces: `class SearchRun(BaseModel)`; `ArticleSyncRun.search_run_id | file_name | file_sha256`; `ArticleSyncEvent.source_record_id`; `create_run(..., file_name: str | None = None, file_sha256: str | None = None)`; `RUN_FILE_SHA256` in `article_repository.py`, the ONE expression for a run's file hash: `func.coalesce(ArticleSyncRun.file_sha256, ArticleSyncRun.failure_summary["file"]["sha256"].astext)`. Tasks 3 and 4 import it; nothing compares `file_sha256` alone.

- [ ] **Step 1: Take the revision number.** `cd "$WT" && git fetch origin dev && git ls-tree --name-only origin/dev backend/alembic/versions/ | sort | tail -3`. The new number is the last one plus 1 and `down_revision` is the last one. This slice writes `0109_search_runs` after `0108_review_type_scoping`.
  **Renumbering (the one named step, repeated just before the merge if `dev` moved):** merge `origin/dev`; rename the file; change `revision`, `down_revision` and the docstring; change `expected_head`, the name of the round-trip test and the revision it downgrades to; change the revision that the guard of Step 5 compares with (always the new `down_revision`); `uv run alembic heads` prints one head; run Step 5 again. Nothing else holds the number.
- [ ] **Step 2: Write the failing tests.**
  - `test_migration_roundtrip.py` (its own scratch database, never the shared one): `expected_head = "0109_search_runs"`; `test_0109_search_runs_roundtrip`: downgrade to 0108, insert every row below but the last, upgrade, assert, insert the last one, downgrade, assert, upgrade.

| Row at 0108 | After the upgrade | After the downgrade |
|---|---|---|
| `ris`, `completed`, `{"file": {"name": "a.ris", "sha256": S, "import_id": I}}` | `file_name = 'a.ris'`, `file_sha256 = S`, `failure_summary` unchanged, so the old code still finds the run | equal to the first shape |
| `ris`, `running`, same shape, 500 of 1,000 events | the same; `import_id` still readable | equal |
| `pubmed`, `failed`, `{"error_code": "NCBI_UNAVAILABLE"}` | unchanged, columns null | unchanged |
| `zotero`, `{"truncated_at": 1000}`; `ris` with `failure_summary` null (before slice `ris`) | unchanged, columns null | unchanged |
| written at 0109 by the new code: columns set, `{"file": {"import_id": I}}` | not applicable | `name` and `sha256` are back in the JSON |

  - `test_search_run_schema.py`: each CHECK below refuses one bad row and accepts one good row (`other` without a label, `embase` with a label, `embase` as `register`, `ictrp` as `database`, `other` with either kind, `pasted` without text, `withdrawn_at` alone, `corrections` as an object); a sync run that points to a search of ANOTHER project fails at commit, not at insert (deferred); deleting the project deletes both; a viewer SELECTs the row, a non-member reads 0 rows, `anon` is refused; for viewer, reviewer and manager INSERT, UPDATE and DELETE are refused, and still write nothing with `regrant=True`.
  - `test_article_ris_import.py`: `test_a_run_opened_by_the_old_code_is_still_found`: an unfinished run whose hash is only in `failure_summary["file"]["sha256"]` is continued by the same `import_id`, and by the same file with a new one, and its two columns are filled after that.
- [ ] **Step 3: Run red.** `cd "$WT/backend" && uv run pytest tests/integration/test_migration_roundtrip.py -k "0109 or head" -q` → FAIL (`expected_head` not found).
- [ ] **Step 4: Implement.** `upgrade()` starts with `SET LOCAL lock_timeout = '10s'`. Table `public.search_runs`:

| Column | Type | Null, default |
|---|---|---|
| `id` | uuid PK | `gen_random_uuid()` |
| `project_id` / `created_by` | uuid → `projects.id` CASCADE / uuid → `profiles.id` RESTRICT | not null |
| `source`, `kind` | text | not null |
| `source_label`, `platform`, `limits_note`, `not_imported_reason`, `query_text` | text | null |
| `searched_on` / `query_origin` / `reported_count` | date / text / integer | not null / not null / null |
| `source_detail`, `strategy_snapshot`, `found_ids` | jsonb | null |
| `corrections` | jsonb | not null, `'[]'::jsonb` |
| `withdrawn_at` / `withdrawn_by` | timestamptz / uuid → `profiles.id` RESTRICT | null |
| `created_at`, `updated_at` | timestamptz | not null, `now()` |

```python
# SHORT names: the "ck" convention expands them to ck_search_runs_<name>. Foreign keys: search_runs_<column>_fkey.
CheckConstraint("source IN ('pubmed','embase','central','scopus','wos','lilacs','ictrp','clinicaltrials','other')", name="source")
CheckConstraint("(source = 'other' AND kind IN ('database','register')) OR (source IN ('ictrp','clinicaltrials') "
                "AND kind = 'register') OR (source NOT IN ('other','ictrp','clinicaltrials') AND kind = 'database')", name="kind")
CheckConstraint("(source = 'other') = (source_label IS NOT NULL)", name="label_with_other")
CheckConstraint("source_label IS NULL OR char_length(btrim(source_label)) BETWEEN 1 AND 200", name="label_len")
CheckConstraint("query_origin IN ('run_here','as_copied','changed','pasted','not_recorded')", name="query_origin")
CheckConstraint("query_origin NOT IN ('changed','pasted','run_here') OR char_length(btrim(coalesce(query_text, ''))) > 0", name="query_text")
CheckConstraint("reported_count IS NULL OR reported_count >= 0", name="reported_count")
CheckConstraint("jsonb_typeof(corrections) = 'array'", name="corrections")
CheckConstraint("(withdrawn_at IS NULL) = (withdrawn_by IS NULL)", name="withdrawn_pair")
UniqueConstraint("project_id", "id", name="uq_search_runs_project_id_id")   # serves project_id too
Index("ix_search_runs_created_by", "created_by")
Index("ix_search_runs_withdrawn_by", "withdrawn_by", postgresql_where=text("withdrawn_by IS NOT NULL"))

# article_sync_runs: search_run_id uuid null, file_name text null, file_sha256 text null
ForeignKeyConstraint(["project_id", "search_run_id"], ["public.search_runs.project_id", "public.search_runs.id"],
                     name="article_sync_runs_search_run_fkey", deferrable=True, initially="DEFERRED")   # NO ACTION
Index("ix_article_sync_runs_project_search", "project_id", "search_run_id")
# article_sync_events: source_record_id text null
Index("ix_article_sync_events_article_id", "article_id")
Index("ix_article_sync_events_project_record", "project_id", "source_record_id", postgresql_where=text("source_record_id IS NOT NULL"))
```

```sql
ALTER TABLE public.search_runs ENABLE ROW LEVEL SECURITY;
CREATE POLICY search_runs_select ON public.search_runs FOR SELECT
  USING (public.is_project_member(project_id, (SELECT auth.uid())));
REVOKE ALL ON public.search_runs FROM anon, authenticated;
GRANT SELECT ON public.search_runs TO authenticated;
-- data COPY: the JSON keys stay, because the old container still reads them until the new one is healthy
UPDATE public.article_sync_runs
SET file_name = failure_summary #>> '{file,name}', file_sha256 = failure_summary #>> '{file,sha256}'
WHERE source = 'ris' AND failure_summary #>> '{file,sha256}' IS NOT NULL;
-- downgrade, first statement: only the runs the new code wrote; then drop indexes, foreign key, columns, table
UPDATE public.article_sync_runs
SET failure_summary = jsonb_set(coalesce(failure_summary, '{}'), '{file}', coalesce(failure_summary -> 'file', '{}')
    || jsonb_build_object('name', file_name, 'sha256', file_sha256))
WHERE source = 'ris' AND file_sha256 IS NOT NULL AND failure_summary #>> '{file,sha256}' IS NULL;
```

  The migration docstring says: the downgrade loses searches and record ids; the sync tables are closed to writes while the indexes build; the JSON keys go in a later migration (spec §8.4). For a new run `_run_of` writes `file_name` and `file_sha256` through `create_run` and keeps only `{"file": {"import_id"}}` in the JSON. When it returns a run whose columns are null and whose JSON has the keys, it fills the columns from them. `resumable_file_run` compares `RUN_FILE_SHA256`; the rest of its rule stays in this task (Task 4 adds the withdrawn search).
- [ ] **Step 5: Run green on the scratch database, then once on the shared one.** First the command of Step 3 → PASS. Then, in ONE shell, with no other work between the lines:

```bash
cd "$WT/backend" && HEAD0=$(uv run alembic current 2>/dev/null | awk '{print $1}')
# Not dev's head: a peer is using the database. Stop, do these steps on the private one, and say so.
[ "$HEAD0" = "0108_review_type_scoping" ] || { echo "shared database is at $HEAD0"; exit 1; }
trap 'uv run alembic downgrade "$HEAD0"' EXIT
uv run alembic upgrade head && uv run alembic check
uv run python -m app.infrastructure.privileges regenerate
uv run pytest tests/integration/test_search_run_schema.py tests/integration/test_privilege_manifest.py -q
uv run alembic downgrade "$HEAD0"; trap - EXIT; uv run alembic current   # Expected: dev's head again
```

  Expected: `git diff` of the manifest adds only `search_runs: {"anon": [], "authenticated": ["SELECT"], "public": []}`. Then build the private database and run `pg uv run pytest tests/integration/test_article_ris_import.py tests/integration/test_search_run_schema.py tests/integration/test_screening_schema.py -q` → all pass.
- [ ] **Step 6: Backend gates, commit** `feat(search): add search runs and record ids to the import tables`.

### Task 2: Identified counts by search, in one read (U5, U7, backend)

**Files:**
- Create: `backend/app/services/search/__init__.py` (empty), `backend/app/services/search/identified.py`, `backend/tests/integration/helpers/search_events.py`, `backend/tests/integration/test_identified_by_source.py`
- Modify: `backend/app/services/prisma_service.py` (delete `_pubmed_identified`, `_other_sources`, `_IDENTIFIED_STATUSES`, `_MANUAL`; keep `PUBMED` and `_FOUND_STATUSES`, which `_records_not_found` uses; that read leaves out withdrawn searches), `backend/app/schemas/prisma.py`, `backend/app/services/reporting_methods_service.py` (delete `_import_dates`, `sources_with_dates`, `_MANUAL`), `backend/app/schemas/reporting_methods.py` (delete `MethodsSource`), `frontend/lib/reporting/methodsText.ts` (one guard), API types
- Test: `test_prisma_counts.py` (its `_identified` helper reads only `source` and `count`; one new test), `test_reporting_methods.py`, `tests/unit/test_reporting_methods_pure.py` (the `sources_with_dates` tests go)

**Interfaces:**
- Consumes: Task 1's columns and `SearchRun`.
- Produces: `async def identified_by_source(db: AsyncSession, project_id: UUID) -> list[PrismaSourceCount]`, the read the screening session also uses, and

```python
class PrismaSourceCount(BaseModel):
    source: str
    count: int
    label: str | None = None                              # only with source "other"
    kind: Literal["database", "register"] | None = None   # null for a group without a search
    first_searched_on, last_searched_on: date | None = None
    first_imported, last_imported: datetime | None = None
# MethodsFactsRead.sources: list[PrismaSourceCount], the same rows as counts.identified
```

- [ ] **Step 1: Write the failing tests.** `search_events.py` inserts rows directly: `add_search(db, project_id, source, *, label=None, withdrawn=False, searched_on=...) -> UUID`, `add_run(db, project_id, channel, *, search=None) -> UUID`, `add_event(db, run, article, status, rid=None, pmid=None)`. Every test also asserts `sum(counts) >= number of articles` and no negative count. Names are `test_<state>`:

| State (U5 unless named) | Identified | Articles |
|---|---|---|
| `pubmed_event_only_on_a_ris_article`: two RIS articles without a search, a logged PubMed run finds one | ris 2, pubmed 1 | 2 |
| `two_articles_with_one_record_id`: embase `L1`, `L3`, and `L1#2` on a third article | embase 3 | 3 |
| `zotero_resync_under_a_database`: Zotero without a search, then under Embase | embase 1 | 1 |
| `zotero_then_ris`: `zotero:K1` and `L1` on one article, `L3` on another, all Embase | embase 2 | 2 |
| `article_moved_to_another_project`: two Embase articles, one moved | embase 1 | 1 |
| `withdrawn_search_whose_record_pubmed_holds`: CENTRAL creates, logged PubMed matches, CENTRAL withdrawn | pubmed 1 | 1 |
| `deleted_article`: event left with a null article, record imported again | central 1 | 1 |
| `unlogged_ris_then_logged_ris`: `L1` matches an article of a file without a search, `L3` is new | ris 1, embase 2 | 2 |
| `two_rows_of_one_central_file_with_one_doi`: two weak ids in one run | central 2 | 1 |
| D2 `strong_and_weak_rows_of_one_article`: `L1` and `fp:x` in one run | embase 2 | 1 |
| D3 `one_id_on_two_records_one_only_matched`: PubMed creates P; embase `L1` on P, `L3`; `L1#2` new | pubmed 1, embase 3 | 3 |
| D4 `withdrawn_search_that_only_resynced`: Zotero without a search creates, CENTRAL matches, Zotero under Embase, Embase withdrawn | zotero 1, central 1 | 1 |
| D7 `weak_article_moved_out_and_back`: CENTRAL file, article moved, same file again, article back | central 2 | 2 |
| D7 `matched_article_moved_out_and_back`: PubMed creates P, `fp:x` of a CENTRAL file on P, P moved, `fp:x` in a second CENTRAL run on a new article, P back | pubmed 1, central 1 | 2 |
| `one_pmid_on_two_pubmed_articles` (the accepted correction) | pubmed 2 | 2 |
| `two_other_labels`: labels "PsycINFO" and "CINAHL", same record id | one row each, with its label | 2 |

  Contract test `test_the_read_returns_every_field`: Embase searched on 2026-03-01 and 2026-06-01, beside a manual article → `kind == "database"`, the two search dates, import dates set; the manual row has `kind`, `label` and search dates null. `pubmed` comes first, the others by source, then label. `test_methods_sources_are_the_prisma_rows`: `facts.sources == facts.counts.identified`. Every existing PRISMA and Methods test stays with its figures.
  `test_prisma_counts.py`: `test_a_withdrawn_search_takes_its_not_found_records_with_it`: PMID 9 not found by a logged PubMed run → `records_not_found` 1; the search withdrawn → 0; also not found by a run without a search → 1 again.
  `test_reporting_methods.py`: `test_a_match_in_an_old_project_has_no_import_date`: two RIS articles, a PubMed run without a search that matched one → the `pubmed` row has both import dates null, as today. `test_a_match_of_a_logged_run_has_its_dates`: the same with a search → the dates of its events.
  Budget, in one rolled-back `db_session`: `test_a_large_project_is_read_in_one_statement`: 25,000 articles and 100,000 events by `INSERT ... SELECT generate_series` (4 runs: PubMed, Embase, CENTRAL, RIS without a search; 25,000 events each), 200,000 events in a second project, `ANALYZE`. `identified_by_source` issues exactly 1 statement (listener on `before_cursor_execute`), `prisma_counts` issues 2 fewer than before (count it on the base commit first and pin the new number), and `EXPLAIN (ANALYZE, FORMAT JSON)` gives `Execution Time` below 1,500 ms and no SubPlan with more than one loop. Write the measured time in the commit body. A sequential scan of the events is allowed: the project owns a third of them.
- [ ] **Step 2: Run red.** `cd "$WT/backend" && pg uv run pytest tests/integration/test_identified_by_source.py -q` → FAIL (no module `app.services.search`).
- [ ] **Step 3: Implement** as one `text()` statement with CTEs and `:project_id`, no loop per article. The rule, whole:

```text
ev(a)     = events of runs of this project whose article is in this project, status in (inserted, updated, unchanged,
            duplicate_in_request, success, reactivated, skipped), from channel pubmed or a run linked to a search
live      = the run has no search, or its search is not withdrawn
src(e)    = the search's source, with lower(label) when `other`; else the run's channel
rid(e)    = source_record_id, else event_payload->>'pmid';  weak = null, `zotero:...` or `fp:...`;  order = processed_at, id
chan(a)   = lower(coalesce(ingestion_source, 'manual'))
own(a)    = chan pubmed or zotero: the first live ev of a on that channel
            chan ris: the live `inserted` ev of a on channel ris, in a run linked to a search
            none of these, and a run whose search is withdrawn created a (`inserted` or `success`): the first live ev of a, any channel
origin(a) = (chan(a), none) when own(a) is empty, else (src(own), first live strong rid of a in src(own), or none)
identified(s) = articles whose origin source is s
  + distinct live strong (s, rid) that are no article's origin
  + for each article with a strong live id in s: max(0, M - its number of distinct live strong ids in s),
    M = the largest number of distinct ids, strong or weak, that one run holds for it in s
  + for articles with only weak live ids in s: take the ids of the fullest run of each (first run on a tie);
    count the distinct ones over s that are not an origin id (the first of them, when s is the article's origin source)
```

  Dates: `first/last_searched_on` over the live searches of the group. `first/last_imported` over `created_at` of the articles with that origin, together with `processed_at` of the group's live events whose run has a search. A group with neither has null dates: a run without a search never lends its event dates, so a project without searches keeps its Methods sentence. The label shown is the one of the latest search.
  - `_records_not_found`: outer join `search_runs` on the run's `search_run_id` and keep the rows where `withdrawn_at` is null.
  - Two docstrings become false: rewrite them. `prisma_counts` states the invariant "while no PMID is linked by PubMed sync events to two project articles"; the new rule counts both and holds `identified >= articles` always. The module docstring of `reporting_methods_service.py` says it "only adds the import date range"; counts and dates now both come from `identified_by_source`.
  - The generated date fields become optional (`?: string | null`), so `sourceItem` in `methodsText.ts` tests `!s.first_imported || !s.last_imported` instead of `=== null`; without this `tsc` fails.
- [ ] **Step 4: Run green.** `pg uv run pytest tests/integration/test_identified_by_source.py tests/integration/test_prisma_counts.py tests/integration/test_prisma_external.py tests/integration/test_prisma_invariants_modes.py tests/integration/test_prisma_studies.py tests/integration/test_screening_removal.py tests/integration/test_article_scope_resolver.py tests/integration/test_pubmed_import.py tests/integration/test_reporting_methods.py tests/unit/test_reporting_methods_pure.py -q` → all pass. `npm run generate:api-types`, then `npm run typecheck && npx vitest run frontend/lib/reporting frontend/components/reporting` → no error, all pass.
- [ ] **Step 5: Backend gates, commit** `feat(prisma): count identified records by the search that found them`.

### Task 3: A RIS record keeps its id and is recognised by it (U2, U3, D1 positions, D3, D5, backend)

**Files:**
- Create: `backend/app/services/search/record_ids.py`, `backend/app/repositories/record_id_repository.py`, `backend/tests/unit/test_record_ids.py`, `backend/tests/integration/test_ris_record_ids.py`
- Modify: `backend/app/services/article_ris_import_service.py`

**Interfaces:**
- Consumes: `RisArticleRecord.ris_fields: dict[str, list[str]]`, `normalize_doi`, `doi_match_key`, `IdentityIndex`; `normalize_title` in `app/services/duplicate_candidates.py` (the repo's one title rule: case-folded letters and digits only); the columns and `RUN_FILE_SHA256` of Task 1.
- Produces:

```python
# record_ids.py: pure, no query; it imports HeldId from the repository module, never the other way (layered_arch)
def title_key(title: str) -> str          # first 16 hex of sha256 over normalize_title(NFKC of the title); over the stripped title itself when that is empty
def record_id(record: RisArticleRecord, source: str) -> str     # strong id, or "fp:" + 32 hex; at most 200 characters
class SeenRecords:   # built once per batch from by_position, held, in_run and the run's fingerprint counts
    def find(self, position: int, record: RisArticleRecord, base: str) -> UUID | None
    def store(self, base: str, article_id: UUID) -> tuple[str, bool]   # the id to write, and whether this run already holds it for that article
# record_id_repository.py
@dataclass(frozen=True, slots=True)
class HeldId: record_id: str; article_id: UUID; event_title_key: str | None; article_title: str; pmid: str | None; doi: str | None
class RecordIdRepository:
    async def articles_by_position(self, *, project_id, sha256, total, except_run, first, last) -> dict[int, UUID]
    async def held(self, *, project_id, source, label, bases: Collection[str]) -> list[HeldId]
    async def in_run(self, sync_run_id, bases: Collection[str]) -> list[tuple[str, UUID | None]]
```

- [ ] **Step 1: Write the failing unit tests.** `test_record_id_by_layout`, one made-up record per line of §12:

| Layout, recognised by | Id |
|---|---|
| Embase.com: `UR` with embase.com | `U2` |
| Scopus: `UR` with scopus.com | the `eid=` value in `UR` |
| Web of Science: `AN` starts `WOS:` | `AN` |
| EBSCO: `DP` = EBSCOhost | `<DB>:<AN>` |
| Ovid: `DB` starts "Ovid", or `L2` with ovidsp | `AN`, else `ID`, else `AN=` in `L2` |
| LILACS/BVS: `DP` with bvsalud.org | `ID` |
| ClinicalTrials.gov: `SF` = ClinicalTrials.gov | `AN` |
| any other, or the tag is missing | the PMID, else the fingerprint of title, year, first author, journal, pages |

  Also: with `source == "pubmed"` the PMID wins over the site's number, in every other source the site's number wins; `#` in a raw id becomes `%23`; an id above 200 characters falls to the next choice; a missing year does not fail. `test_same_record`: same id and equal PMID → the article; same id, another title, nothing in common → none; same title but another DOI → none; the article's title was edited but the event's `title_key` is equal → the article (D5); a title without letters or digits equals only itself.
- [ ] **Step 2: Write the failing integration tests** (`session_factory`, `throwaway_project`, no search named; source is the channel `ris`):
  - U2 `test_exact_events_of_a_file`: 10 records in two batches of 5, 3 already in the project by DOI, one Embase row repeated in the SECOND batch, one without a title → statuses `inserted` 5, `skipped` 3, `duplicate_in_request` 1, `failed` 1; the answers sum to created 5, skipped 4, failed 1; `run.skipped == 4`; each event but the failed one has its record id.
  - U3 `test_the_same_id_with_another_title_is_another_article`: two LILACS files, `ID` 7, two titles → 2 articles, ids `7` and `7#2`. `test_two_editorials_in_one_file_are_two_articles`: ids `fp:x`, `fp:x#2`, also when they are in different batches.
  - D1 `test_the_same_file_again_creates_nothing`: rows without PMID, DOI or URL; the file twice, and once more after setting `source_record_id` to null and removing `title_key` (rows as slice `ris` wrote them), and once more with the run's hash only in `failure_summary` → no new article each time.
  - `test_positions_are_not_trusted_when_the_record_count_differs`: same hash, another `total_records` → matched by the other keys only.
  - D5 `test_an_edited_title_is_still_the_same_record`: another file, same `U2`, title edited in prumo → 1 article. `test_a_deleted_article_is_imported_again`.
  - `test_a_moved_article_is_not_seen_here`: import a file, move its article to another project, import another file with the same id (no PMID, DOI or URL), and the first file again → one new article here; no new event points to the moved one.
  - `test_a_row_that_the_database_refuses_leaves_no_id`: after the row-by-row fallback the refused row has no id, and the next equal row is inserted with the plain one.
  - `test_the_id_lookup_uses_its_index`: 100,000 events, 500 ids → the plan of `held` has `ix_article_sync_events_project_record`.
  - The existing `test_statement_count_does_not_grow_with_the_batch` stays, and a batch issues at most 3 statements more than on the base commit.
- [ ] **Step 3: Run red.** `cd "$WT/backend" && pg uv run pytest tests/unit/test_record_ids.py tests/integration/test_ris_record_ids.py -q` → FAIL.
- [ ] **Step 4: Implement.** Order in `_decide`, after the refusals: (1) position, from another run of the project with the same `RUN_FILE_SHA256` and the same `total_received`; (2) an id held in the same source, accepted when PMID or DOI agrees, or when no PMID or DOI contradicts and the normalised title equals the article's or the event's `title_key`; (3) PMID, DOI, URL as today; else insert. Both (1) and (2) join `articles` with `articles.project_id = :project_id`, because an event keeps its project when its article moves; both read the runs of withdrawn searches too. Then `store`: the article's own id of that family when it has one; else the plain id when no article holds it; else the next free suffix. `held` reads `bases` and `base#2` to `base#9` with `source_record_id = ANY(...)`; a tenth holder gets the fingerprint. A fingerprint matches exactly, never by family; its suffix is one more than the equal fingerprints at lower positions of this run (`split_part(source_record_id, '#', 1)`, filtered by `sync_run_id`). An id already in this run on the same article is `duplicate_in_request`. The event payload gains `title_key`. The source of a run is its search's source and lowercased label, else its channel; `held` already joins `search_runs` for it. `_result` and the counts add `duplicate_in_request` to `skipped`.
- [ ] **Step 5: Run green**, with `tests/integration/test_article_ris_import.py tests/integration/test_article_ris_import_api.py tests/integration/test_prisma_counts.py` → all pass. **Backend gates, commit** `feat(ris): keep the record id of the site and match by it`.

### Task 4: A RIS file names its search (U1, U3, U4, U5, U6, U8, backend)

**Files:**
- Create: `backend/app/schemas/search_run.py`, `backend/app/services/search/runs.py`, `backend/tests/integration/test_ris_search.py`, `backend/tests/unit/test_import_search_schema.py`
- Modify: `backend/app/schemas/article_import.py`, `backend/app/services/article_ris_import_service.py` (`_run_of`), `backend/app/repositories/record_id_repository.py`, `backend/app/repositories/article_repository.py` (`RUN_FILE_NAME`, `resumable_file_run`), `backend/app/api/v1/endpoints/article_ris_import.py`, `backend/tests/unit/test_article_ris_import_endpoint_unit.py`, `backend/AGENTS.md`, API types

**Interfaces:**
- Consumes: Task 3's `SeenRecords` and `RecordIdRepository`; Task 2's read; `RUN_FILE_SHA256` of Task 1 (the one expression for a run's file hash: the column, else `failure_summary`); `NotFoundError`, `ValidationError(message, field=)`.
- Produces:

```python
# schemas/search_run.py
SearchSource = Literal["pubmed", "embase", "central", "scopus", "wos", "lilacs", "ictrp", "clinicaltrials", "other"]
class ImportSearch(BaseModel):            # extra="forbid"; one shape for the three imports
    id: UUID | None = None                # join this search; then only `source` may come with it, as a check
    source: SearchSource | None = None    # required without id
    source_label: str | None; kind: Literal["database", "register"] | None   # only and always with "other"; label 1 to 200, trimmed
    searched_on: date | None              # required without id; at most tomorrow in UTC
    query_text: str | None                # 1 to 50,000, no NUL; text -> origin `pasted`, none -> `not_recorded`
class SearchRunRef(BaseModel): id: UUID; source: SearchSource; source_label: str | None; searched_on: date
class RisFileSeen(BaseModel): imported_at: datetime | None; file_name: str | None; search: SearchRunRef | None   # only a live search
# article_import.py: RisImportRequest.search: ImportSearch | None = None (only with `file`, else 422)
#                            RisImportResult.search: SearchRunRef | None = None (the search the run ended up in)
# services/search/runs.py
async def owned_search_run(db, project_id: UUID, search_run_id: UUID, *, for_update: bool = False) -> SearchRun   # NotFoundError
async def search_for_import(db, *, project_id, user_id, requested: ImportSearch | None) -> SearchRun | None
async def search_for_file(db, *, project_id, user_id, run: ArticleSyncRun, requested: ImportSearch | None) -> SearchRun | None
async def relabel_runs(db, *, project_id, run_ids: Sequence[UUID], source: str, label: str | None) -> None
async def seen_file(db, *, project_id, sha256: str) -> RisFileSeen
```

- [ ] **Step 1: Write the failing tests.** Schema: each rule in the comments above, and `test_forged_fields_are_refused` for `query_origin`, `created_by`, `withdrawn_at`, `corrections`, `source_detail`, `strategy_snapshot`, `found_ids`, `project_id` → 422. Integration, figures read with `identified_by_source`:

| Test | Expected |
|---|---|
| `test_an_old_body_counts_as_today` | no `search_runs` row; ris N |
| `test_a_new_search_is_stored`: Embase, 2026-03-01, a query | one row, kind `database`, origin `pasted`, `created_by` = caller; embase N |
| `test_a_resent_first_batch_makes_one_search`; also the same unfinished file picked again | one `search_runs` row |
| `test_file_logged_after`: two Editorials without a search, then as CENTRAL (D6 same) | 2 articles; ris 2 → central 2; both runs have the search |
| `test_a_slice_ris_run_is_logged_after`: ids and `title_key` cleared, then as CENTRAL | 2 articles, central 2 |
| `test_import_twice_changes_nothing`, once without a search and once with one (U4): rows without PMID, DOI or URL, the file again with a new `import_id` and the same `search` | `prisma_counts` and the article rows are equal before and after; one `search_runs` row at most |
| `test_file_logged_then_not`, and `test_file_under_a_second_source_joins_the_first` | figures and articles unchanged; `result.search` is the first search; no second row |
| `test_a_second_file_joins_a_search_by_id`: another file with `search: {id}`, and one with `id` and the matching `source` | one `search_runs` row; every run points to it; `result.search` is that search; the counts are under its source |
| `test_records_of_a_withdrawn_search_are_still_seen`: a file as Embase, `withdrawn_at` set directly; then the same file, and another file with the same record ids and no PMID or DOI, under a new Embase search | no new article; the new runs have the new search, the old run keeps the withdrawn one; embase counts them again |
| `test_an_unfinished_file_of_a_withdrawn_search_starts_again`: 4 records without PMID, DOI or URL in batches of 2; the first batch as Embase, `withdrawn_at` set directly; then the first batch again with its own `import_id`; then the whole file with a new `import_id` as Scopus | the resend answers from the old run and writes nothing; the new `import_id` opens a second run with a new Scopus search, and `result.search` is that one; the old run keeps the withdrawn search; 4 articles, scopus 4 |
| `test_a_finished_run_of_the_old_code_is_a_known_file`: a completed run with its hash only in `failure_summary`, events without ids; the file again, without and with a search | `seen` gives its date and name; no new article; once logged, the old run has the search and its two columns are filled |
| D6 up: PubMed creates P, a CENTRAL file without a search matches it, then logged | total 1 → 2 |
| D6 down: Embase files `{E5}`, `{E1, E3}` without a search, `{E1, E2}` logged (`E2` is another record with the DOI of `E1`), then `{E1, E3}` logged | total 5 → 4 |
| D3 `test_naming_an_old_run_renames_its_taken_ids`: `L1` on another article in a run without a search, `L1` taken in Embase, then logged | the old event has `L1#2`; when the article that holds `L1` was moved to another project, the id is free and stays `L1` |
| U3 `test_two_other_sources_do_not_collide`: labels A and B, EBSCO layout, one id, two titles | 2 articles, plain ids, one group each |
| U6 `test_a_deleted_article_comes_back_once`: logged, article deleted, same file | central 1; and PMIDs imported before the log, then the same records in a logged file, create no second article |
| `test_join_refusals`: withdrawn, `run_here`, another `source` than the one sent → 422; a foreign or missing id → 404, same body | nothing written |
| `test_seen`: never imported → all null; after a finished import → its date, name and search; its search withdrawn → date and name, `search` null; an unfinished one → null; the same hash in another project → null; viewer 403, non-member 404; bad hash 422 | |

  Handler, called directly in `test_article_ris_import_endpoint_unit.py` (httpx registers no coverage for handler lines): the `seen` route gives 404 to a non-member, 403 to a viewer, and the service's answer to a reviewer.

  Statement count: a batch issues at most 6 more than on the base commit, the same for 10 and 500 records.
- [ ] **Step 2: Run red.** `cd "$WT/backend" && pg uv run pytest tests/unit/test_import_search_schema.py tests/unit/test_article_ris_import_endpoint_unit.py tests/integration/test_ris_search.py -q` → FAIL.
- [ ] **Step 3: Implement.**
  - `resumable_file_run`: outer join `search_runs` on the run's search. The same `import_id` finds its run as today, also when the search was withdrawn; the other branch, the newest unfinished run, takes only a run with no search or a live one. So a new `import_id` never continues a run of a withdrawn search: it opens a new run. Later batches come with `sync_run_id` and do not pass here. The docstring says so.
  - `search_for_file`, under the advisory lock and only for a body with `file`: the run already has a search → that one (a withdrawn one only for a resend of the same `import_id`, by the rule above). Else, when an earlier run of the project with this hash has a live search → that search (locked), whatever source the body names: one file has one source, and `result.search` tells the caller which. An `id` in the body is checked first, so a bad one is refused even then. Else `search_for_import`. Then the run, and every run of the project with this hash and no search, get it, with their null file columns filled from `failure_summary`, and `relabel_runs` runs over those that had events. A withdrawn search of an earlier run is never joined. Every lookup by hash here compares `RUN_FILE_SHA256`.
  - `search_for_import`: with `id`, `owned_search_run(for_update=True)` and the three refusals; else a new row; else `None`.
  - `relabel_runs` goes through the runs' strong ids by `processed_at, id`: the article's own id of that family in that source, else the plain id when free, else the next suffix; one read, one bulk update of the rows that change. An id counts as taken only by an article that is in the project now (`articles.project_id = :project_id`). Ids of rows that had none stay null: the new run's events carry them.
  - Route `GET /{project_id}/articles/import/ris/seen?sha256=<64 hex>` → `ApiResponse[RisFileSeen]`, gates in the order of the import route, 60 a minute. It reads the newest `completed` run of the hash; the name is `RUN_FILE_NAME`, the same coalesce as the hash, defined beside it. `search` is filled only when it is live, that is, when an import of the file would join it.
  - `backend/AGENTS.md`, list "Row-in-parent": add "`search.runs.owned_search_run` (a search run in its project; `for_update` for writers; missing or foreign raise `NotFoundError`, answered 404)".
- [ ] **Step 4: Run green**, with the RIS and PRISMA test files. `npm run generate:api-types`; `npm run typecheck` → no error. **Backend gates, commit** `feat(ris): an import names its search or joins the one its file has`.

### Task 5: PubMed and Zotero imports name their search (U1, backend)

**Files:**
- Modify: `backend/app/schemas/pubmed_import.py`, `backend/app/services/pubmed_import_service.py`, `backend/app/api/v1/endpoints/pubmed_import.py`, `backend/app/schemas/zotero.py`, `backend/app/services/zotero_import_service.py`, `backend/app/api/v1/endpoints/zotero_import.py`, `backend/app/repositories/article_repository.py` (`create_run(..., search_run_id=None)`, `create_event(..., source_record_id=None)`), API types
- Test: create `backend/tests/integration/test_import_search_channels.py`; modify `test_pubmed_import_unit.py`, `test_zotero_import_endpoint_unit.py`

**Interfaces:**
- Consumes: `ImportSearch {id?, source?, source_label?, kind?, searched_on?, query_text?}`; `search_for_import(db, *, project_id, user_id, requested) -> SearchRun | None` (raises 404 or 422); `identified_by_source(db, project_id)`.
- Produces: `PubmedImportRequest.search: ImportSearch | None = None`; `SyncCollectionRequest.search: ImportSearch | None = None`; `PubmedImportService.start(project_id, requester_id, search: ImportSearch | None = None) -> UUID`; `ZoteroImportService.create_sync_run(project_id, collection_key, *, search: ImportSearch | None = None, search_run_id: UUID | None = None)`. The worker tasks' signatures do not change: the search is on the run row.

- [ ] **Step 1: Write the failing tests.** `test_the_old_body_still_works[pubmed|zotero]`: no search row, `search_run_id` null, today's figures. `test_pubmed_under_a_search`: events carry `source_record_id = pmid`; the row reads pubmed N, kind `database`, with its search date. `test_pubmed_events_carry_the_pmid_without_a_search`: figures as today. `test_zotero_under_embase`: events carry `zotero:<key>`; embase N. `test_a_collection_synced_before_then_under_a_database`: zotero 2 → embase 2, no new article. `test_an_import_joins_a_search_by_id[pubmed|zotero]`: `search: {id}` of a logged search of that source → no second `search_runs` row, the run points to it, the count is under its source. `test_a_retry_keeps_the_search[endpoint|service]`: one item fails, the retry run has the same `search_run_id`, still one search, embase N; also when the search was withdrawn meanwhile. `test_zotero_does_not_match_by_doi` (D8): a RIS article and the same DOI from Zotero under Embase → ris 1, embase 1, 2 articles. `test_a_refused_search_starts_nothing[pubmed|zotero]`: foreign id → 404, no run, `.delay` not called. `test_a_dry_run_writes_no_search`. `test_a_schema_fault_in_zotero_search_is_400`: an unknown key inside `search`, and a `search` without `source` or `id` → 400 with "Invalid or missing fields: search", no run, no search, `.delay` not called. That route validates its body by hand and answers every schema fault so today: keep its handler as it is. A PubMed body with the same faults → 422. A refusal of the service (404, 422) keeps its code on both routes.
- [ ] **Step 2: Run red.** `cd "$WT/backend" && pg uv run pytest tests/integration/test_import_search_channels.py -q` → FAIL.
- [ ] **Step 3: Implement.** The search and the pending run are written in one transaction, before the task is queued; the reviewer check and PubMed's configuration and queue checks come first. The retry endpoint and the service's own retry pass `search_run_id=<source run's>`. Zotero writes `source_record_id=f"zotero:{key}"` at its three item events (failed, skipped, saved); PubMed writes the PMID on every event.
- [ ] **Step 4: Run green**, with `tests/integration/test_pubmed_import.py tests/integration/test_import_role_gates.py tests/unit/test_pubmed_import_unit.py tests/unit/test_zotero_import_endpoint_unit.py tests/unit/test_zotero_import_service.py` → all pass. `npm run generate:api-types`. **Backend gates, commit** `feat(imports): PubMed and Zotero imports name their search`.

### Task 6: Correct and withdraw a search (U9, U8, backend)

**Files:**
- Create: `backend/app/services/search/corrections.py`, `backend/app/api/v1/endpoints/search_runs.py`, `backend/tests/integration/test_search_corrections.py`, `backend/tests/unit/test_search_runs_endpoint_unit.py`
- Modify: `backend/app/schemas/search_run.py`, `backend/tests/unit/test_import_search_schema.py`, `backend/app/api/v1/router.py` (prefix `/projects`), API types

**Interfaces:**
- Consumes: `owned_search_run(db, project_id, search_run_id, *, for_update=False) -> SearchRun`; `relabel_runs(db, *, project_id, run_ids, source, label)`; `take_advisory_xact_lock(db, project_id, PUBMED_IMPORT_LOCK)`; `is_project_member`, `is_project_reviewer`, `is_project_manager` in `app/api/deps/security.py` (none raises); `AuthorizationError` (403).
- Produces: `PATCH /api/v1/projects/{project_id}/searches/{search_run_id}` and `POST .../{search_run_id}/withdraw` → `ApiResponse[SearchRunRead]`; `correct_search(db, *, project_id, search_run_id, user_id, is_manager, body)`, `withdraw_search(db, *, project_id, search_run_id, user_id, is_manager)`.

```python
# SearchCorrection: extra="forbid", at least one field, only the fields sent change:
#   source, source_label, kind, platform, searched_on, query_text, limits_note, reported_count
#   The rules of ImportSearch hold (share its types): no NUL in any text, label 1 to 200, query 1 to 50,000, date at most
#   tomorrow in UTC. platform 1 to 200, limits_note 1 to 2,000, reported_count 0 to 2,147,483,647.
#   `source` and `searched_on` may be left out, never null; null empties the others.
# SearchRunRead = SearchRunRef plus kind, platform, query_text, query_origin, limits_note, reported_count, created_by,
#   corrections: list[SearchCorrectionEntry {at, by, field, old}], withdrawn_at, withdrawn_by
```

- [ ] **Step 1: Write the failing tests.** `test_two_corrections_at_once_keep_both_entries`: two sessions with `asyncio.gather`, one changes `platform`, one `limits_note` → both values, two entries with their old values. `test_a_correction_and_a_withdrawal_at_once`: both end, one of two outcomes only: corrected then withdrawn, or withdrawn and the correction refused. `test_who_may[creator|manager|other reviewer|viewer|non-member]` for both routes → 200, 200, 403, 403, 404. `test_the_order_of_the_answers`: a missing and a foreign id → the same 404 for a reviewer and a manager, 403 for a viewer, 404 for a non-member with the body of "no such project". `test_forged_fields_are_refused` on PATCH, one case each: `corrections`, `withdrawn_at`, `withdrawn_by`, `created_by`, `query_origin`, `project_id` → 422. Schema (unit): each bound above, a NUL in `platform` and in `limits_note`, null `source`, an empty body → refused. `test_a_corrected_source_moves_the_group`: embase 3 → scopus 3, and an id taken in Scopus by another record becomes `#2`. `test_what_cannot_be_corrected`: withdrawn → 422; `run_here` → 422, but it can be withdrawn; an `other` label sent for `embase` → 422; `other` without a label or kind → 422. `test_correcting_the_query`: text sets origin `pasted`, null sets `not_recorded`, the old text is in the entry. `test_an_equal_value_adds_no_entry`. `test_withdraw_twice_keeps_the_first`: same `withdrawn_at` and `withdrawn_by`, 200. `test_a_withdrawn_search_does_not_stop_its_import`: first batch, withdraw, second batch → 200, all articles in; group `ris` counts them, `embase` is gone.
  Handlers called directly (`__wrapped__`, in `test_search_runs_endpoint_unit.py`; httpx registers no coverage for handler lines), for both routes: non-member 404, viewer 403, and the service receives `is_manager` true or false and its answer comes back.
- [ ] **Step 2: Run red.** `cd "$WT/backend" && pg uv run pytest tests/integration/test_search_corrections.py tests/unit/test_search_runs_endpoint_unit.py tests/unit/test_import_search_schema.py -q` → FAIL.
- [ ] **Step 3: Implement.** Both take the advisory lock, then the row `FOR UPDATE`, and read old values only after that. The merged row is validated as a whole before the write; `kind` follows a known source. `corrections` is assigned as a new list, so SQLAlchemy sees the change. When source or label changed, `relabel_runs` runs over the search's runs. Gate, in this order: the endpoint answers 404 when `is_project_member` is false, 403 when `is_project_reviewer` is false (as `article_ris_import.py` does; `ensure_project_reviewer` would answer 403 to a non-member), and passes `is_project_manager` as `is_manager`; the service then reads `owned_search_run` (404), and last refuses who is neither creator nor manager (`AuthorizationError`, 403). `responses=` declares 403, 404 and 422. 60 calls a minute.
- [ ] **Step 4: Run green.** `npm run generate:api-types`. **Backend gates**; then the backend part of the slice once: all test files named in Tasks 1 to 6, with `pg` → all pass. Drop the private database. **Commit** `feat(search): correct or withdraw a search and keep the history`.

### Task 7: The file dialog asks where the file came from (U1, U4, frontend)

**Files:**
- Create: `frontend/lib/search/sources.ts`, `frontend/lib/search/guessSource.ts`, `frontend/lib/copy/search.ts` (registered in `frontend/lib/copy/index.ts`), `frontend/components/search/ImportSearchFields.tsx`, `frontend/components/search/FileSeenNotice.tsx`, `frontend/hooks/articles/useRisFileSeen.ts`, and tests `frontend/lib/search/guessSource.test.ts`, `frontend/lib/search/sources.test.ts`, `frontend/test/components/ImportSearchFields.test.tsx`, `frontend/test/components/RISImportDialog.search.test.tsx`, `frontend/test/hooks/useImportRis.test.tsx`
- Modify: `frontend/components/articles/RISImportDialog.tsx`, `frontend/services/articleImportService.ts`, `frontend/hooks/articles/useImportRis.ts`, `frontend/lib/query-keys/articles.ts` (`risSeen(projectId, sha256)`)
- Test: `frontend/test/services/articleImportService.test.ts`; `frontend/test/components/RISImportDialog.test.tsx` only where its mocks need the new call (666 lines, the gate stops at 800: the new dialog cases go in `RISImportDialog.search.test.tsx`)

**Interfaces:**
- Consumes: generated `ImportSearch`, `SearchRunRef`, `RisFileSeen {imported_at, file_name, search}`; `GET /api/v1/projects/{id}/articles/import/ris/seen?sha256=`; `search` goes only in the batch that has `file`; `RisImportResult.search`.
- Produces:

```ts
// lib/search/sources.ts
export type SearchSource = NonNullable<components['schemas']['ImportSearch']['source']>;   // SEARCH_SOURCES: the nine, `other` last
export const SEARCH_SOURCES: readonly SearchSource[];
export function searchSourceLabel(source: SearchSource, label?: string | null): string;   // the label itself for `other`
export interface SearchDraft {source: SearchSource | null; label: string; kind: 'database' | 'register'; searchedOn: string; query: string}
export function emptySearchDraft(source?: SearchSource | null): SearchDraft;   // date: today in the person's time zone
export function toImportSearch(draft: SearchDraft): ImportSearch | null;       // null when no source is picked
export function isSearchDraftReady(draft: SearchDraft): boolean;               // date set; label set with `other`
export function guessSource(records: ParsedRisRecord[]): SearchSource | null;   // lib/search/guessSource.ts
export function ImportSearchFields(props: {value: SearchDraft; onChange: (next: SearchDraft) => void; disabled?: boolean});
// articleImportService.ts
export function checkRisFile(projectId: string, sha256: string): Promise<ErrorResult<RisFileSeen>>;
export function importRisFile(projectId, file, from, search: ImportSearch | null, onProgress): Promise<RisImportOutcome>;
// RisImportProgress gains `search: SearchRunRef | null`, from RisImportResult.search: the search the run ended up in
```

- [ ] **Step 1: Write the failing tests.**
  - `guessSource`: Embase.com, Scopus, Web of Science, LILACS and ClinicalTrials.gov by the signatures of §12 (`UR` embase.com; `UR` scopus.com; `AN` `WOS:`; `DP` bvsalud.org; `SF` ClinicalTrials.gov); a mixed file, EBSCO and Ovid (platforms with many databases), and an empty list → `null`.
  - `sources`: each of the nine has a name; `other` gives its label; `toImportSearch` sends `source_label` and `kind` only with `other`, and no `query_text` when it is blank.
  - `ImportSearchFields`: the first option is "Several databases / not recorded", and then no other field is on screen; Embase shows date and query; "Other" adds name and kind; each field has a label; `max` of the date is today.
  - Dialog (`RISImportDialog.search.test.tsx`): `a guessed source can be changed` (Embase file → Embase preselected, person picks Scopus → the body has `scopus`); `without a source the body has no search key`; `other needs a name` (*Import* disabled, with the reason beside it); `a known file is announced with its date`: "This file was imported on Dec 12, 2026"; `a known file with a search keeps it`: "Its records stay under Embase." and the fields are not shown, no `search` is sent; `a known file without a live search shows the fields` (`search` null, also after a withdrawal); `the result says which search the file joined`: Scopus sent (the check had failed), the answer has Embase → "This file already belongs to a search in Embase. Its records stay there."; the same source in the answer → no such line; `a failed check never blocks the import` (500 and 404 → no notice, *Import* works); `the notice does not show for the import just made`.
  - Hook: `an import that created nothing but names a search refreshes the counts`: `created` 0 and a `search` sent, and `created` 0 with a search only in the answer → `screeningKeys.project` is invalidated (PRISMA and Methods sit under it); `created` 0 and no search → nothing is, as today.
  - Service: only the batch with `file` has `search`; *Continue* before a run id sends the same search again.
- [ ] **Step 2: Run red.** `cd "$WT" && npx vitest run frontend/lib/search frontend/test/components/ImportSearchFields.test.tsx frontend/test/components/RISImportDialog.test.tsx frontend/test/components/RISImportDialog.search.test.tsx frontend/test/hooks/useImportRis.test.tsx frontend/test/services/articleImportService.test.ts` → FAIL.
- [ ] **Step 3: Implement.** The draft is set when a file has been read (`emptySearchDraft(guessSource(records))`). `useRisFileSeen(projectId, sha256 | null)` is a query with `retry: false` and `staleTime: 0`; its error shows nothing. After an import its key is invalidated. `useImportRis` returns early today when nothing was created; an import can now move the PRISMA and Methods figures without creating an article, so `onSuccess` also calls `invalidateScreening` when a search was sent or `progress.search` is set (the article lists stay as they are when nothing was created), and the hook's docstring says so. The dialog compares the source and label it sent with `progress.search` for the "already belongs" line. The fields are native: `Select`, `Input type="date"`, `Textarea`, `Label` from `components/ui`. The notice is its own component, so the dialog (418 lines) stays readable. Copy in `search.ts`:

```ts
sourcePubmed: 'PubMed', sourceEmbase: 'Embase', sourceCentral: 'CENTRAL', sourceScopus: 'Scopus', sourceWos: 'Web of Science',
sourceLilacs: 'LILACS', sourceIctrp: 'ICTRP', sourceClinicaltrials: 'ClinicalTrials.gov', sourceOther: 'Other',
importedFrom: 'Where the records came from', notRecorded: 'Several databases / not recorded',
otherName: 'Name of the source', kind: 'Kind', kindDatabase: 'Database', kindRegister: 'Register',
searchedOn: 'Date of the search', query: 'Search text (optional)', needName: 'Write the name of the source.', needDate: 'Pick the date of the search.',
fileSeen: 'This file was imported on {{date}}. Importing it again adds only records that are no longer in the project.',
fileSeenSource: 'Its records stay under {{source}}.',
fileJoined: 'This file already belongs to a search in {{source}}. Its records stay there.',
```

- [ ] **Step 4: Run green, frontend gates.** **Commit** `feat(ris): say which search a file came from and announce a known file`.

### Task 8: The PubMed and Zotero dialogs ask the same (U1, frontend)

**Files:**
- Modify: `frontend/components/screening/PubMedImportDialog.tsx`, `frontend/hooks/screening/usePubmedImport.ts`, `frontend/services/screeningService.ts`, `frontend/components/articles/ZoteroImportDialog.tsx`, `frontend/hooks/useZoteroImport.ts`, `frontend/services/zoteroImportService.ts`, `frontend/types/zotero.ts`
- Test: `frontend/components/screening/__tests__/PubMedImportDialog.test.tsx`, `frontend/hooks/screening/__tests__/usePubmedImport.test.tsx`, `frontend/test/services/zoteroImportService.test.ts`, create `frontend/test/components/ZoteroImportDialog.search.test.tsx`

**Interfaces:**
- Consumes (Task 7): `ImportSearchFields {value, onChange, disabled?}`, `SearchDraft`, `emptySearchDraft(source?)`, `toImportSearch(draft): ImportSearch | null`, `isSearchDraftReady(draft)`; request field `search` of both routes, optional, snake_case inside.
- Produces: `startPubmedImport(projectId: string, pmids: string[], search: ImportSearch | null)`; `useStartPubmedImport` mutates with `{pmids, search}`; `ImportOptions.search?: ImportSearch`.

- [ ] **Step 1: Write the failing tests.** PubMed: `defaults to PubMed, today` (the body has `search: {source: 'pubmed', searched_on: <today>}`); `not recorded sends no search key`; the dry run never has `search`; an incomplete draft disables *Import* with the reason. Zotero: `the options step asks for the search and starts at not recorded`; `a database is sent with the sync` (`search` beside `collectionKey`); `not recorded sends today's body` (`toEqual` on the whole body); closing and opening the dialog resets the draft; `a sync that only skipped items refreshes the counts when it names a search`: stats with `skipped` 3 and the rest 0 → `onImportComplete` called once with a search, not called without one.
- [ ] **Step 2: Run red.** `cd "$WT" && npx vitest run frontend/components/screening/__tests__/PubMedImportDialog.test.tsx frontend/hooks/screening/__tests__/usePubmedImport.test.tsx frontend/test/services/zoteroImportService.test.ts frontend/test/components/ZoteroImportDialog.search.test.tsx` → FAIL.
- [ ] **Step 3: Implement.** The date is taken when the dialog opens, not when the page loaded. The Zotero draft is reset where the wizard's step is reset, and sits above the options of step 2. `ZoteroImportDialog` calls `onImportComplete` (the only refresh of the screening reads) when something was imported, updated, reactivated or removed; it now also calls it when a search was sent and `skipped > 0`, because those events count under that search. The search it tests is the one sent at the start, since the dialog can be minimised and its draft reset meanwhile. PubMed needs nothing: `useImportRunTracker` refreshes the family at the end of every run.
- [ ] **Step 4: Run green, frontend gates.** **Commit** `feat(imports): PubMed and Zotero dialogs ask for the search`.

### Task 9: PRISMA and Methods name every source (U7, frontend)

**Files:**
- Modify: `frontend/lib/screening/prismaSource.ts`, `frontend/components/prisma/PrismaCountsPanel.tsx`, `frontend/lib/reporting/flow.ts`, `frontend/lib/reporting/methodsText.ts`, `frontend/lib/copy/reporting.ts`
- Test: create `frontend/lib/screening/prismaSource.test.ts`; modify the tests of the panel, the flow and the Methods text

**Interfaces:**
- Consumes: `PrismaCountsRead.identified[]` and `MethodsFactsRead.sources[]`, both `PrismaSourceCount {source, count, label?, kind?, first_searched_on?, last_searched_on?, first_imported?, last_imported?}`; `SEARCH_SOURCES`, `searchSourceLabel(source, label?)` from `@/lib/search/sources`; `formatCalendarDate`.
- Produces: `prismaSourceLabel(source: string, label?: string | null): string`.

- [ ] **Step 1: Write the failing tests.** `every search source and every channel has a name`: over `[...SEARCH_SOURCES, 'zotero', 'ris', 'manual']`, the result is not the raw key; `other` with "PsycINFO" → "PsycINFO"; an unknown source stays as sent. Panel: two `other` rows with different labels are two rows, no duplicate React key. Flow: the box and the full text use the label. Methods: with search dates → "Embase (n = 812, searched Mar 1, 2026, imported Mar 2, 2026)", a range when the dates differ; without them, today's sentence, character for character; a source without import dates keeps the undated sentence.
- [ ] **Step 2: Run red.** `cd "$WT" && npx vitest run frontend/lib/screening/prismaSource.test.ts frontend/lib/reporting frontend/components/prisma` → FAIL.
- [ ] **Step 3: Implement.** `prismaSourceLabel` keeps its four channel names (`pubmed` stays "PubMed" from the same key as today) and asks `searchSourceLabel` for the rest. Row id: `source:${source}:${label ?? ''}`. New copy `mSearched: 'searched {{date}}'` and `mSearchedRange: 'searched {{from}} to {{to}}'`, put before the import dates. `ScreeningRecordList.tsx` and `lib/duplicates/pairs.ts` show an article's channel, not a search: they stay.
- [ ] **Step 4: Run green, frontend gates, then the slice once:** `cd "$WT" && npx vitest run frontend/lib frontend/test frontend/components/screening frontend/components/prisma frontend/hooks/screening` → all pass; `npm run generate:api-types` leaves no diff; `git fetch origin dev` and, if its migration head moved, the renumbering of Task 1. The PR body says, under "Deploy order": "Backend healthy first, then the frontend: an older backend refuses a PubMed or RIS import that names a search (422) and ignores a Zotero one. Roll back both together." **Commit** `feat(prisma): name each source of the search in the counts and the Methods text`.
