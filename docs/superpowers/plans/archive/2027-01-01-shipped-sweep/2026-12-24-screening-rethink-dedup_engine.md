---
status: shipped
last_reviewed: 2026-12-24
owner: '@raphaelfh'
shipped_on: 2026-12-24
---

# Duplicate engine — implementation plan (slice `dedup_engine`)

> **Archived: historical record, not the current state.** Shipped in #1156.

> **For agentic workers:** use superpowers:subagent-driven-development, one task at a time.

**Goal:** after every import, certain copies are removed by a rule and possible ones wait for a person, with nothing a person decided ever touched.
**Architecture:** a pure rules module finds pairs over the whole project in memory; a Celery task applies them under the project lock; verdict rows gain a rule as author; possible pairs are stored.
**Tech stack:** Python, SQLAlchemy async, Alembic, Celery, React Query.
**Spec:** `docs/superpowers/specs/2026-12-24-screening-rethink-design.md`, 3.3, rules 10 to 13, section 5.

## Global constraints

- English only in code, comments, commits and copy. Commits end with `Co-Authored-By: Claude Code <noreply@anthropic.com>`; no model name anywhere.
- Never `make db-fresh`, `make reset-db`, `supabase db reset`, `alembic stamp`, bare `git stash`. The local database is shared: after testing the migration, `alembic downgrade <origin/dev head>`.
- Every id is bound to its project in the WHERE clause; `scripts/fitness/check_scope_guards.py` stays green. Repositories flush, never commit.
- `removed_duplicate` and `current_duplicate_verdict` (`duplicate_predicates.py`) stay the only removal predicate.
- Tasks 3 and 4 need the migration in the shared local database: `alembic upgrade head`, run the integration tests, `alembic downgrade <origin/dev head>` at once, in every task that needs it. Keep that window short; if `alembic current` shows a revision that is neither dev's head nor ours, stop and report.
- Rulings after the plan review: the enrol prompt keeps asking only when pairs wait (a check that ends later removes and enrols by itself, and the button goes in `entry`); the record count in the "checking" line comes with the read's `records`.
- Measured on 2026-12-24 (synthetic titles): the in-memory title join takes 0.4 s for 2,000 records and 21 s for 20,000 and equals brute force on 1,000; a `pg_trgm` self-join passed 50 s at 20,000. So: no database index, whole project on every check.
- This slice must be safe in production alone: today's Duplicates screen lists rule removals under Resolved, and its Undo is the Restore until `dedup_screen`.

## Task 1: the rules (pure)

**Files:** create `backend/app/services/duplicate_rules.py`, `backend/tests/unit/test_duplicate_rules.py`; modify `backend/app/repositories/duplicate_repository.py` (`CandidateSource`, `_sources_stmt`: add `authors`, `volume`, `pages`, and `protected`), `backend/app/schemas/duplicates.py` (the literals below, so that models and repositories may import them). `duplicate_candidates.py` and its test are deleted in Task 4, when their last caller moves.

**Produces:**

```python
# app/schemas/duplicates.py
MatchLabel = Literal["pmid", "doi_title", "title", "doi_only", "similar_title"]
DuplicateRule = Literal["pmid", "doi_title", "title"]
DuplicateCheckStatus = Literal["pending", "running", "done", "failed"]

# app/services/duplicate_rules.py
RULE_VERSION = 1
BASIS: dict[MatchLabel, DuplicateBasis]   # pmid; doi_title, doi_only: doi; the titles: title

@dataclass(frozen=True)
class Finding:
    certain: bool
    label: MatchLabel
    score: float               # title similarity, 0..1

@dataclass(frozen=True)
class FoundPair:
    article_id: UUID           # the copy
    kept_article_id: UUID      # suggest_kept of the two
    finding: Finding

@dataclass(frozen=True)
class Plan:
    removals: list[FoundPair]  # certain, safe to remove now
    waiting: list[FoundPair]   # a person decides

def similarity(a: str, b: str) -> float: ...
def classify(a: CandidateSource, b: CandidateSource) -> Finding | None: ...
def find_pairs(sources: Sequence[CandidateSource]) -> list[FoundPair]: ...
def suggest_kept(a: CandidateSource, b: CandidateSource) -> UUID: ...   # moved unchanged
def plan(
    sources, pairs, *, removed_into: dict[UUID, UUID],
    closed: set[frozenset[UUID]], apart: set[frozenset[UUID]],
) -> Plan: ...
```

**Rules, in this order:**

1. `similarity`: Jaccard of the trigram sets `pg_trgm` uses (casefold, NFKD without marks, words of `\w+`, each padded with two spaces before and one after). Empty against anything is 0.
2. **Notice veto.** Exactly one of the two is a notice: `None`, whatever else matches. Notice: `article_type` in {published erratum, erratum, correction, corrigendum, retraction of publication, retraction notice, expression of concern}, or the title starts with erratum, corrigendum, correction, author correction, publisher correction, retraction, retraction note, retraction notice, expression of concern, followed by `:`, ` to`, ` for` or the end. `Retracted:` is the article itself, not a notice.
3. **Own-record veto.** Exactly one is a preprint (`article_type` contains "preprint", or DOI prefix 10.1101, 10.64898, 10.21203, 10.48550, 10.2139, 10.20944, 10.31234, 10.31219, 10.36227) or exactly one is conference-like (`is_conference_like`, moved unchanged): `None`, unless PMID or DOI is the same, then possible.
4. Same PMID: certain. Two conference-like records are never certain by any rule; what would be certain is possible.
5. Same DOI: certain when similarity >= 0.90, years within one or unknown, no first-author conflict and no first-page conflict. Otherwise possible, `doi_only`.
6. Equal `normalize_title` (moved unchanged) of at least 20 characters. Certain (`title`) only when year, first author, journal, volume and first page are all known and equal and neither PMID nor DOI conflicts (both known and different). Otherwise possible when years are within one or unknown.
7. Similarity >= 0.85 with the same first author and known years within one, or >= 0.95 alone, both titles of at least 20 normalised characters: possible, `similar_title`.

First author: name tokens of `authors[0]` (NFKD, casefold, tokens longer than one letter that are not all-capital initials of up to three letters). Same = the token sets meet; conflict = both known and disjoint. First page: `pages` up to the first hyphen or dash, trimmed, casefolded.

**`find_pairs`** compares only records that share a PMID, a DOI key or a normalised title, or pass the title join. The join: trigram sets, rarest first; for threshold t a set of n grams indexes its first `n - ceil(t*n) + 1`; candidates share one indexed gram and have at least `t*n` grams. Run it once at 0.95 over the project, and once at 0.85 inside each block of records sharing a first-author token. Each unordered pair is classified once.

**`protected`** (in `CandidateSource`, one SQL expression beside `review_work`): `review_work`, or an active external selection, or a live study-report link of the article in its project. Reuse the predicates of `external_selection_service` and `study_service` by moving the row-level half to a module both may import, never by copying. `_keep_rank` ranks `protected` first in place of `has_review_work`. A person's own ruling keeps today's guard (`refusing_work`).

**`plan`.** `sources` are **all** project records, removed ones included. `removed_into` maps each removed record to its keeper, followed to a live one. `closed`: pairs whose latest verdict is duplicate or distinct. `apart`: pairs on which a person ever wrote distinct or cleared.

1. Drop the pairs in `closed`. Between live records, build the groups joined by certain pairs. In a group that holds an `apart` pair nothing is removed: its certain pairs wait.
2. In any other group the kept record is the best by `_keep_rank`; a copy is removed only if it has a certain pair with the kept record itself and is not `protected`.
3. Add those removals to `removed_into` and replace each end of every remaining pair by its live record. Drop pairs that became one record, are `closed` or repeat (the best finding stays). All that is left waits, so a record whose only link was a removed copy waits against that copy's keeper **on every check**, not only on the first.
4. Order: certain first, then score descending, then ids.

- [ ] Write the tests first: a **golden set** in the test file, one row per case with its expected `certain | possible | None`: every rule above at and just under each number; PubMed against RIS spelling of the same article ("Smith J" / "Smith, John" / "John Smith", "123-30" / "123–130"); accents; "Part 1" / "Part 2" with different DOIs (possible, never certain); two articles with the title "Editorial comment on sepsis care" and years more than one apart (possible: rule 7 asks a person); erratum, retraction note and "Retracted:"; preprint and its article; conference abstract and its article; the same conference abstract twice (possible); the same DOI with another title (possible).
- [ ] Join test: 400 seeded random titles with near copies, `find_pairs` equals an all-pairs loop over `classify`.
- [ ] `plan` tests: chain A-B-C where only A-B and B-C are certain (B removed, C waits against A), then the same `plan` with B already removed gives the same waiting pair; a `protected` copy is never removed and is kept over an unprotected one; a pair cleared by a person is never removed again; A and B ruled distinct are not both removed into D; two records that both have review work wait; removing nothing when `closed` holds all.
- [ ] Run `cd backend && uv run pytest tests/unit/test_duplicate_rules.py -q` red, implement, green; `make lint-backend`; commit `feat(duplicates): rules for certain and possible copies`.

## Task 2: migration and models

**Files:** create `backend/alembic/versions/0107_duplicate_rules.py`; modify `backend/app/models/article_duplicate.py`, `backend/app/models/__init__.py`, `backend/app/infrastructure/privileges/manifest.json` (by its command), `backend/tests/integration/test_migration_roundtrip.py`, `backend/tests/integration/test_screening_schema.py`.

Before writing, read `git ls-tree --name-only origin/dev backend/alembic/versions/`; take the next free number after its head.

- `article_duplicate_verdicts`: `decided_by` becomes nullable; add `rule` text, `rule_version` integer, `score` double precision, all null. Short CHECK names: `one_author` = `num_nonnulls(decided_by, rule) = 1`; `rule_shape` = `rule IS NULL OR (verdict = 'duplicate' AND rule_version IS NOT NULL AND score IS NOT NULL)`; `rule_value` = rule in pmid, doi_title, title.
- `article_duplicate_pairs` (`ArticleDuplicatePair`): id, project_id, article_id, kept_article_id (all three FK, cascade), `certain` boolean, `label` (CHECK from `MatchLabel`), `score`, created_at. No basis or rule version here: the label gives the first and the check row the second. CHECK `not_self`. Unique index on `(project_id, least(article_id, kept_article_id), greatest(article_id, kept_article_id))`; index on each article column.
- `article_duplicate_checks` (`ArticleDuplicateCheck`): project_id primary key (FK, cascade), `status` CHECK pending, running, done, failed; requested_at not null; started_at, finished_at, rule_version null.
- Both new tables: RLS on, one `deny_all` policy, all privileges revoked from `anon` and `authenticated`, as 0106 does. `SET LOCAL lock_timeout = '10s'` first.
- Downgrade: delete the rows with a rule (no person's row), drop the columns and tables, `decided_by` back to NOT NULL. The docstring says so.

- [ ] Tests first, following the 0106 roundtrip test: up and down with one screening assignment, its decision, one person verdict and one rule verdict present: the first three survive both ways, the rule row goes on the way down; a rule row accepted, a row with both authors or none refused; `anon` and `authenticated` cannot read either new table; the head pin moves.
- [ ] Implement; `uv run python -m app.infrastructure.privileges regenerate`; run the three test files and `test_privilege_manifest.py`, and `uv run alembic check`; `alembic downgrade <origin/dev head>`; commit `feat(duplicates): rule verdicts, waiting pairs and checks`.

## Task 3: the check and its triggers

**Files:** create `backend/app/services/duplicate_check_service.py`, `backend/app/worker/tasks/duplicate_tasks.py`, `backend/tests/integration/test_duplicate_check.py`; modify `backend/app/worker/celery_app.py` (`include` and `task_routes`, queue `imports`), `backend/app/worker/tasks/import_tasks.py`, `backend/app/api/v1/endpoints/article_ris_import.py`, `backend/app/api/v1/endpoints/duplicates.py`, `backend/app/repositories/duplicate_repository.py`, `backend/app/schemas/duplicates.py`, `backend/app/services/duplicate_service.py`.

**Produces:**

```python
class DuplicateCheckService:
    async def request(self, project_id: UUID) -> bool   # flush only; True: the caller must kick after its commit
    async def run(self, project_id: UUID) -> bool       # True: requested again while running
    async def fail(self, project_id: UUID) -> None

def kick_duplicate_check(project_id: UUID) -> None      # after the caller's commit; never raises
```

- `request` records `requested_at` every time and answers False while a check is pending or running and fresh (under 30 minutes), so the up to 50 requests of one import join. A task that finds nothing requested since the last start ends at once.
- The check never takes `PUBMED_IMPORT_LOCK`: importers hold it per batch.
- `request` then commit then `kick_duplicate_check` is the whole contract for importers (this session's and the search session's). No article ids: the whole project is checked, which also covers records typed by hand.
- `run`: set running, commit. Read all project records and the verdicts, `find_pairs`, with no lock held. Then lock the project row (`ProjectRepository.lock_for_update`; answering takes the same row for share), read sources and verdicts **again**, keep the found pairs whose two records are still there, `classify` them again on the fresh rows, `plan`, then: enrol the kept record where only the copy was enrolled (`_enroll_kept`, moved to a function both services call; `enrolled_by` is the copy's and may be null), add the verdicts (`rule`, `rule_version`, `score`, no person), replace the project's waiting pairs, set done, commit. A missing project ends quietly.
- An exception: rollback, `fail`, commit, log, no retry. `time_limit` 600. The task kicks itself once more when `run` returns True.
- One helper, `request_check_after_import(db, project_id)`: request, commit, kick; it rolls back, logs and returns on any error, so an import that is already committed never fails or runs again because of it. Callers: the RIS endpoint when `created > 0`; the PubMed task on every way out, the failed run and the time limit included, since its batches are already committed; the Zotero import and retry tasks.
- `POST /projects/{id}/duplicates/check`: `require_project_manager`, 202, `ApiResponse[DuplicateCheckRead]`, 10/minute: request, commit, kick.
- `DuplicateCheckRead`: `status` (`never`, `pending`, `running`, `done`, `failed`), `finished_at`, `records` (project records), `outdated` (the rule version differs from today's). Pending or running for more than 30 minutes reads as `failed`.

- [ ] Integration tests first (real database, task run in eager mode or `run` called directly): a certain pair leaves the title/abstract queue after an import; a copy with an answer, a full-text assignment or extraction data is never removed; a pair a person cleared or called distinct survives a new check; `run` twice writes one verdict; an answer committed between the first read and the lock keeps that record (monkeypatch the seam); a request during a run makes it run again; another project's identical article is untouched; reviewer 403, non-member 403, manager 202; an unknown project ends quietly; the failure path reads `failed`; `never`, `outdated`, and pending and running at 29 and 31 minutes; when only the copy was enrolled the kept record ends with exactly one live assignment and the copy's `enrolled_by`; an externally selected copy and one linked to a study stay; the chain gives the same waiting pair after two runs; while `run` holds the lock a waiting `decide` is refused afterwards; 50 requests during one run lead to one later run.
- [ ] Trigger tests: each caller asks once, after its own commit; RIS with nothing created does not ask; an error in `request` or in the broker leaves the import's answer unchanged. Update `tests/unit/test_article_ris_import_endpoint_unit.py` and `tests/integration/test_worker_eager_mode.py`. Direct unit tests of both endpoint coroutines (RIS and check).
- [ ] `test_duplicates_scale.py` times `find_pairs` on 10,000 records (under 30 s) besides the read.
- [ ] Implement; run the file, `tests/unit` for the worker registry, `scripts/fitness/check_scope_guards.py`, `check_layered_arch.py`, `check_api_response_envelope.py`; commit `feat(duplicates): check a project after every import`.

## Task 3b: what the reviews of tasks 1 to 3 left open

Rulings kept from the build: a request that joins a `pending` check does not move `requested_at` (a lost check would otherwise never read failed); a run asked again while running closes as `pending`; `protected` replaces `has_review_work` in `CandidateSource`.

- `run`: under the project lock and before `_apply`, end without writing when `started_at` is no longer this run's, so that a replaced run never overwrites the newer waiting pairs.
- `external_selection_service.select_articles` (first selection and a selection made again) and the writers of study links in `study_service` take the project row `FOR SHARE` before they check for removed duplicates, as an answer does. Two real sessions, both orders, for each writer: a record a person has just selected or linked is never removed, and one a rule has just removed is refused.
- The Zotero import and its retry ask for a check also when they end in failure, since they commit item by item.
- `_NOTICE_TITLE` also reads `Erratum.` and `[Erratum to: ...]`: strip punctuation at both ends first; golden rows for both.
- `plan` keeps a stable order when two findings tie, and one check reaches the final state: a second check with unchanged records removes nothing (random projects in the test).
- Delete `similarity` from `duplicate_rules.py` if no app code calls it, and test its behaviour through `classify` and `find_pairs`.

## Task 4: read, rule on and report

**Files:** modify `backend/app/services/duplicate_service.py`, `backend/app/schemas/duplicates.py`, `backend/app/services/reporting_methods_service.py`, `backend/app/schemas/reporting_methods.py`, `backend/app/seed_screening.py` (seed the waiting pair it relies on), `backend/tests/integration/test_duplicates_read.py`, `test_duplicates_scale.py`, `test_duplicate_verdicts.py`; delete `duplicate_candidates.py` and its test. Frontend: `frontend/services/duplicatesService.ts`, `frontend/hooks/screening/useDuplicates.ts`, `frontend/components/screening/duplicates/*`, `frontend/lib/duplicates/pairs.ts`, `frontend/lib/copy/duplicates.ts`, `frontend/lib/reporting/methodsText.ts`, `frontend/lib/copy/reporting.ts`, `frontend/types/api/*` (generated), their tests, `frontend/e2e/flows/screening.ui.e2e.ts`.

- `read`: open = stored waiting pairs whose two records are in the project, not removed, and whose latest verdict does not close them; tier `exact` when certain, else `possible`; the `likely` tier goes from the schema, the filter and the copy. The read carries `check: DuplicateCheckRead`. Resolved rows carry `rule` and a null name.
- `write_verdicts`: keeps today's guards. A person's `duplicate`, `distinct` or `cleared` deletes nothing from the waiting table; the read filters. `cleared` on a rule removal is a person's row, so no rule removes that pair again; the pair returns to open, so `cleared` also makes sure a waiting pair exists.
- Methods: `duplicates_by_rule`, `duplicates_by_person` and `duplicate_rule_version` (null when no rule row), counted with `current_duplicate_verdict`. The text adds one sentence: "{{n}} duplicate records were removed automatically by matching rules (version {{v}}) and {{m}} by a person." PRISMA's `duplicates_removed` needs no change; a test proves that a rule removal counts there once.
- Screen, today's Duplicates view only: one line for the check ("Checking 1,976 records for duplicates.", "The duplicate check did not finish." with Retry, nothing when done), "Removed by rule" in place of the name, "Similar title" as the reason. Opening Screening as a manager requests a check once when the status is `never` or `outdated`; while pending or running the read refetches every 3 seconds. **When the status leaves pending or running, and after the POST, `invalidateScreening(queryClient, projectId)` runs once**: the check moves the queue, scope, PRISMA, Overview and Methods too.
- `npm run generate:api-types` and commit the result.

- [ ] Backend tests first (read, Undo of a rule removal then a new check leaves it alone, Methods counts, PRISMA once), then frontend tests (each check state, one request only, the invalidation on finish and after the POST, rule label), then the code.
- [ ] E2E: `frontend/e2e/_fixtures/screening.ts` deletes and seeds one waiting pair and one `done` check row at the current rule version, since CI has no worker; Merge, Undo and Merge stay as they are; add one step for a rule removal shown as "Removed by rule" with Undo. Run `npm run test:e2e:local -- screening.ui` if a local stack is up, else say that CI runs it.
- [ ] Run: the backend files above, `npm run test:run -- duplicates methodsText`, `npm run typecheck`, `npm run lint`, both `npx knip` modes, `scripts/fitness/check_copy_keys.py`, `python scripts/vulture_baseline.py` from `backend/`; commit `feat(duplicates): show and report what the rules removed`.

## Task 5: docs

**Files:** `backend/AGENTS.md` (one line under Ownership guards: a check is requested only through `DuplicateCheckService.request`, commit, then `kick_duplicate_check`; removal by rule is written only by `run`), a new ADR `docs/adr/00NN-duplicates-removed-by-rule.md` (next free number: why certain copies go without asking, what a rule may never touch, how to undo, rule versions), `docs/reference/` pages that describe duplicates (grep).

- [ ] Write, `bash scripts/docs/check-frontmatter.sh`, commit `docs(duplicates): rules, limits and how to undo`.
