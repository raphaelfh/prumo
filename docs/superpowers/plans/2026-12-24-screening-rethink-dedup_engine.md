---
status: approved
last_reviewed: 2026-12-24
owner: '@raphaelfh'
---

# Duplicate engine — implementation plan (slice `dedup_engine`)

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
- Measured on 2026-12-24 (synthetic titles): the in-memory title join takes 0.4 s for 2,000 records and 21 s for 20,000 and equals brute force on 1,000; a `pg_trgm` self-join passed 50 s at 20,000. So: no database index, whole project on every check.
- This slice must be safe in production alone: today's Duplicates screen lists rule removals under Resolved, and its Undo is the Restore until `dedup_screen`.

## Task 1: the rules (pure)

**Files:** create `backend/app/services/duplicate_rules.py`, `backend/tests/unit/test_duplicate_rules.py`; modify `backend/app/repositories/duplicate_repository.py` (`CandidateSource`, `_sources_stmt`: add `authors`, `volume`, `pages`). `duplicate_candidates.py` and its test are deleted in Task 4, when their last caller moves.

**Produces:**

```python
RULE_VERSION = 1
Label = Literal["pmid", "doi_title", "title", "doi_only", "similar_title"]

@dataclass(frozen=True)
class Finding:
    certain: bool
    label: Label
    basis: DuplicateBasis      # pmid | doi | title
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
def plan(sources, pairs, *, closed: set[frozenset[UUID]], ruled: set[frozenset[UUID]]) -> Plan: ...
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

**`plan`** (`closed`: latest verdict duplicate or distinct; `ruled`: any verdict a person ever wrote on the pair, `cleared` included):

- drop pairs in `closed`;
- certain pairs outside `ruled`: walk the connected groups; the kept record is the best by `_keep_rank`; a copy is removed only if it has a certain pair with the kept record itself, outside `ruled`, and has no review work;
- a certain pair not removed waits. A pair with a removed record goes, except that a live record whose only link was to a removed copy waits against that copy's kept record, with the same finding, unless that pair is closed;
- waiting pairs are ordered certain first, then score descending, then ids.

- [ ] Write the tests first: a **golden set** in the test file, one row per case with its expected `certain | possible | None`: every rule above at and just under each number; PubMed against RIS spelling of the same article ("Smith J" / "Smith, John" / "John Smith", "123-30" / "123–130"); accents; "Part 1" / "Part 2" with different DOIs (possible, never certain); two articles with the title "Editorial comment on sepsis care" and different years more than one apart (None); erratum, retraction note and "Retracted:"; preprint and its article; conference abstract and its article; the same conference abstract twice (possible); the same DOI with another title (possible).
- [ ] Join test: 400 seeded random titles with near copies, `find_pairs` equals an all-pairs loop over `classify`.
- [ ] `plan` tests: chain A-B-C where only A-B and B-C are certain (B removed, C waits against A); a copy with review work is never removed; a pair cleared by a person is never removed again; two records that both have review work wait; removing nothing when `closed` holds all.
- [ ] Run `cd backend && uv run pytest tests/unit/test_duplicate_rules.py -q` red, implement, green; `make lint-backend`; commit `feat(duplicates): rules for certain and possible copies`.

## Task 2: migration and models

**Files:** create `backend/alembic/versions/0107_duplicate_rules.py`; modify `backend/app/models/article_duplicate.py`, `backend/app/models/__init__.py`, `backend/app/infrastructure/privileges/manifest.json` (by its command), `backend/tests/integration/test_migration_roundtrip.py`, `backend/tests/integration/test_screening_schema.py`.

Before writing, read `git ls-tree --name-only origin/dev backend/alembic/versions/`; take the next free number after its head.

- `article_duplicate_verdicts`: `decided_by` becomes nullable; add `rule` text, `rule_version` integer, `score` double precision, all null. Short CHECK names: `one_author` = `num_nonnulls(decided_by, rule) = 1`; `rule_shape` = `rule IS NULL OR (verdict = 'duplicate' AND rule_version IS NOT NULL AND score IS NOT NULL)`; `rule_value` = rule in pmid, doi_title, title.
- `article_duplicate_pairs` (`ArticleDuplicatePair`): id, project_id, article_id, kept_article_id (all three FK, cascade), `certain` boolean, `label` (CHECK, the five labels), `basis` (CHECK), `score`, `rule_version`, created_at. CHECK `not_self`. Unique index on `(project_id, least(article_id, kept_article_id), greatest(article_id, kept_article_id))`; index on each article column.
- `article_duplicate_checks` (`ArticleDuplicateCheck`): project_id primary key (FK, cascade), `status` CHECK pending, running, done, failed; requested_at not null; started_at, finished_at, rule_version null.
- Both new tables: RLS on, one `deny_all` policy, all privileges revoked from `anon` and `authenticated`, as 0106 does. `SET LOCAL lock_timeout = '10s'` first.
- Downgrade: delete the rows with a rule (no person's row), drop the columns and tables, `decided_by` back to NOT NULL. The docstring says so.

- [ ] Tests first, following the 0106 roundtrip test: up and down with one person verdict that survives both ways; a rule row accepted, a row with both authors or none refused; `anon` and `authenticated` cannot read either new table; the head pin moves.
- [ ] Implement; `uv run python -m app.infrastructure.privileges regenerate`; run the three test files and `test_privilege_manifest.py`; `alembic downgrade <origin/dev head>`; commit `feat(duplicates): rule verdicts, waiting pairs and checks`.

## Task 3: the check and its triggers

**Files:** create `backend/app/services/duplicate_check_service.py`, `backend/app/worker/tasks/duplicate_tasks.py`, `backend/tests/integration/test_duplicate_check.py`; modify `backend/app/worker/celery_app.py` (`include` and `task_routes`, queue `imports`), `backend/app/worker/tasks/import_tasks.py`, `backend/app/api/v1/endpoints/article_ris_import.py`, `backend/app/api/v1/endpoints/duplicates.py`, `backend/app/repositories/duplicate_repository.py`, `backend/app/schemas/duplicates.py`, `backend/app/services/duplicate_service.py`.

**Produces:**

```python
class DuplicateCheckService:
    async def request(self, project_id: UUID) -> None   # upsert pending + requested_at; flush only
    async def run(self, project_id: UUID) -> bool       # True: requested again while running
    async def fail(self, project_id: UUID) -> None

def kick_duplicate_check(project_id: UUID) -> None      # after the caller's commit; never raises
```

- `request` then commit then `kick_duplicate_check` is the whole contract for importers (this session's and the search session's). No article ids: the whole project is checked, which also covers records typed by hand.
- `run`: set running, commit. Read sources and verdicts, `find_pairs`. Then lock the project row (`ProjectRepository.lock_for_update`; answering takes the same row for share), read sources and verdicts **again**, keep the found pairs whose two records are still there, `classify` them again on the fresh rows, `plan`, then: enrol the kept record where only the copy was enrolled (`_enroll_kept`, moved to a function both services call; `enrolled_by` is the copy's), add the verdicts (`rule`, `rule_version`, `score`, no person), replace the project's waiting pairs, set done, commit. A missing project ends quietly.
- An exception: rollback, `fail`, commit, log, no retry. `time_limit` 600. The task kicks itself once more when `run` returns True.
- Triggers, each after its commit: RIS endpoint when `created > 0`; the PubMed task; the Zotero import and retry tasks. A failed kick never fails the import.
- `POST /projects/{id}/duplicates/check`: `require_project_manager`, 202, `ApiResponse[DuplicateCheckRead]`, 10/minute: request, commit, kick.
- `DuplicateCheckRead`: `status` (`never`, `pending`, `running`, `done`, `failed`), `finished_at`, `outdated` (the rule version differs from today's). Pending or running for more than 30 minutes reads as `failed`.

- [ ] Integration tests first (real database, task run in eager mode or `run` called directly): a certain pair leaves the title/abstract queue after an import; a copy with an answer, a full-text assignment or extraction data is never removed; a pair a person cleared or called distinct survives a new check; `run` twice writes one verdict; an answer committed between the first read and the lock keeps that record (monkeypatch the seam); a request during a run makes it run again; another project's identical article is untouched; reviewer 403, non-member 403, manager 202; an unknown project ends quietly; the failure path reads `failed`; one direct unit test of the endpoint coroutine.
- [ ] Implement; run the file, `tests/unit` for the worker registry, `scripts/fitness/check_scope_guards.py`, `check_layered_arch.py`, `check_api_response_envelope.py`; commit `feat(duplicates): check a project after every import`.

## Task 4: read, rule on and report

**Files:** modify `backend/app/services/duplicate_service.py`, `backend/app/schemas/duplicates.py`, `backend/app/services/reporting_methods_service.py`, `backend/app/schemas/reporting_methods.py`, `backend/app/seed_screening.py` if it relies on computed pairs, `backend/tests/integration/test_duplicates_read.py`, `test_duplicates_scale.py`, `test_duplicate_verdicts.py`; delete `duplicate_candidates.py` and its test. Frontend: `frontend/services/duplicatesService.ts`, `frontend/hooks/screening/useDuplicates.ts`, `frontend/components/screening/duplicates/*`, `frontend/lib/duplicates/pairs.ts`, `frontend/lib/copy/duplicates.ts`, `frontend/lib/reporting/methodsText.ts`, `frontend/lib/copy/reporting.ts`, `frontend/types/api/*` (generated), their tests, `frontend/e2e/flows/screening.ui.e2e.ts`.

- `read`: open = stored waiting pairs whose two records are in the project, not removed, and whose latest verdict does not close them; tier `exact` when certain, else `possible`; the `likely` tier goes from the schema, the filter and the copy. `match_label` gains `similar_title`. The read carries `check: DuplicateCheckRead`. Resolved rows carry `rule` and a null name.
- `write_verdicts`: keeps today's guards. A person's `duplicate`, `distinct` or `cleared` deletes nothing from the waiting table; the read filters. `cleared` on a rule removal is a person's row, so no rule removes that pair again; the pair returns to open, so `cleared` also makes sure a waiting pair exists.
- Methods: `duplicates_by_rule`, `duplicates_by_person` and `duplicate_rule_version` (null when no rule row), counted with `current_duplicate_verdict`. The text adds one sentence: "{{n}} duplicate records were removed automatically by matching rules (version {{v}}) and {{m}} by a person." PRISMA's `duplicates_removed` needs no change; a test proves that a rule removal counts there once.
- Screen, today's Duplicates view only: one line for the check ("Checking for duplicates.", "The duplicate check did not finish." with Retry, nothing when done), "Removed by rule" in place of the name, "Similar title" as the reason. Opening Screening as a manager requests a check once when the status is `never` or `outdated`; while pending or running the read refetches every 3 seconds.
- `npm run generate:api-types` and commit the result.

- [ ] Backend tests first (read, Undo of a rule removal then a new check leaves it alone, Methods counts, PRISMA once), then frontend tests (each check state, one request only, rule label), then the code.
- [ ] Run: the backend files above, `npm run test:run -- duplicates methodsText`, `npm run typecheck`, `npm run lint`, both `npx knip` modes, `scripts/fitness/check_copy_keys.py`, `python scripts/vulture_baseline.py` from `backend/`; commit `feat(duplicates): show and report what the rules removed`.

## Task 5: docs

**Files:** `backend/AGENTS.md` (one line under Ownership guards: a check is requested only through `DuplicateCheckService.request`, commit, then `kick_duplicate_check`; removal by rule is written only by `run`), a new ADR `docs/adr/00NN-duplicates-removed-by-rule.md` (next free number: why certain copies go without asking, what a rule may never touch, how to undo, rule versions), `docs/reference/` pages that describe duplicates (grep).

- [ ] Write, `bash scripts/docs/check-frontmatter.sh`, commit `docs(duplicates): rules, limits and how to undo`.
