---
status: shipped
last_reviewed: 2026-12-25
owner: '@raphaelfh'
shipped_on: 2026-12-26
---

# Screening rethink: the duplicates screen — implementation plan (slice `dedup_screen`)

> **Archived: historical record, not the current state.** Shipped in #1165.

> **For agentic workers:** use superpowers:subagent-driven-development, one task at a time.

**Goal:** a manager settles one group of copies at a time with `S`, `D`, ticks and Undo; sees every removal and can restore it; copies answered differently go to Second look; the read stays fast at 20,000 records.

**Architecture:** groups are derived on the server from the stored pairs and the append-only verdicts, never stored. One write settles a group under the project lock. Second look and the queue hold-out are derived too, so Undo reverses them without extra writes. **No migration, no new threshold; entry, home and Setup are other slices.**

**Spec:** `docs/superpowers/specs/2026-12-24-screening-rethink-design.md` (3.3, 3.6, rules 8 and 10 to 13, sections 5 and 8); panel: `docs/superpowers/specs/2026-12-24-layout-standard-design.md`, PR 2.

## Global constraints

- English only. Commits are conventional and end with `Co-Authored-By: Claude Code <noreply@anthropic.com>`. Stage your own files by name; never `git add -A`, stash, switch branch or push. Never: `make db-fresh`, `make reset-db`, `supabase db reset`, `alembic stamp`, `scripts/fitness/run_all.sh`, `test_fitness_run_all.py`, real AI models, printing `backend/.env`.
- Before any backend test, from `backend/`: `uv run python -c "from sqlalchemy.engine import make_url as u; from app.core.config import settings as s; print(u(s.async_database_url).database, u(s.migration_database_url).database)"` prints `prumo_dedup_test` twice, or stop.
- **The screening set:** `uv run pytest tests/integration -q -k "screening or prisma or overview or scope or reporting or external_selection or duplicate or protocol or batch or article_file_match or identified_by_source"`. Run it once at the end of a task, single files before that.
- Lock order: project row, title/abstract assignment, full-text assignment. Repositories flush, endpoints commit. A task that changes a schema runs `npm run generate:api-types` and commits the diff.
- vulture must be clean after Task 2 and in every later backend task, knip after Task 9 (new symbols wait for their first caller until then). Never baseline one for that.
- Names marked **new** do not exist yet. Every other name was read in the code.

## Decisions

1. **Groups** are the connected parts of the graph of waiting pairs, after `waiting_pairs` has moved each pair to the records still live and dropped the closed ones. A copy is **direct** only when a pair of **its own two records** joins it to the kept one. A pair that reached the kept one through a removed record is **moved**: with B removed into A, B~C asks about C, but C and A may share nothing. Every other copy is **joined through** a neighbour: the lowest-numbered copy it matches, or the removed record it looked like. *Why on the server:* the answer must be checked against the same grouping under the lock.
   So the check stores each waiting pair with its **original** records, and the move happens only at read time; storing the moved pair would lose B~C after an Undo or Restore of B.
2. **Earlier rulings** do not join a group, but show in it: when the latest verdict of (kept, copy) is `distinct`, the copy carries who and when, and starts unticked.
3. **Kept copy:** extraction data, then a full-text answer or ruling, then a title/abstract answer, then today's `_keep_rank`. The rule path uses the same order, so `RULE_VERSION` becomes 2: each project checks once more (which also rewrites the pairs stored moved) and Methods names the version. Without the bump, two versions of one rule would carry one number.
4. **Queue hold-out:** a waiting copy leaves the queue of whoever would be asked to screen it, when it matches the kept one directly **and the kept one is itself in that phase**: it has a live assignment there and, at full text, is kept at title/abstract. Otherwise nobody would be asked about either record. For this rule alone the kept one is chosen **without looking at answers**: extraction data, then PDF, abstract, identifier, oldest. Otherwise a colleague's answer would change which copy is kept, and a record would enter or leave the other person's queue and tell on them. Derived; nothing is blocked: the record opens from All and can be answered. PRISMA still counts it as not yet screened.
5. **Reads are split and paged** on new paths. The slow part today is `classify` over every resolved pair plus both sides of all of them; the new reads never do that. *New paths, not a new shape at `GET /duplicates`:* an old bundle would crash on it.
6. **"Group changed"** is a `version`: a hash of the whole group's members, the kept copy, the direct flags and which kept pairs are ruled `distinct`. It hashes the meaning, never a verdict's id or date, so `cleared` and no verdict are the same and Undo gives the old version back. The spec says "the copies shown"; ids alone would miss a changed kept copy or ruling. The answer recomputes it under the project lock.
7. **Undo** sends the verdict ids the answer returned. It appends, per pair, the ruling that stood before (`distinct`, or `duplicate` when a Restore is undone), else `cleared`. A rule's removal goes back as the rule's: same rule, version, score and basis, no person, so Methods counts do not move. *Limits:* a `distinct` or `duplicate` put back carries the date, and a person's one the name, of who undid; an enrolment of the kept record stays.
8. **Confirmation** replaces today's `DUPLICATE_HAS_REVIEW_WORK` refusal. It asks when a removed copy has extraction or full-text work, when it is selected outside this review or linked to a study and the kept one is not, and when the **kept** record has extraction data and may leave the included set. The client confirms the exact list of records, so one that gained data meanwhile asks again. Undo and Restore do not ask: rule 10 is about bulk actions, and these put back one earlier state and delete nothing.
9. **Second look** is derived when states load: a decided kept record whose removed copies hold a counted answer on the other side reads `conflict`, until it is ruled on **while merged**: at the time of the ruling every step from the copy to the kept record was a current `duplicate`, and the copy has no newer answer. (Only comparing dates would ask again after a Restore and its Undo.) With two people, the kept record must first be decided by both (not `pending`, not `held`), so nothing shows early.
10. **Title/abstract differences stop counting once the kept record has a full-text answer.** `arbitrate` refuses title/abstract from then on, so the record would be stuck. Full-text differences still count. So every load carries what both phases need, or one record would be in Second look and in full text at once.
11. **PRISMA formulas stay.** A removed copy moves from screened to duplicates removed because `live_assignments` already excludes it.
12. **Old endpoints go last** (Task 11).

## Contracts

All under `/api/v1/projects/{project_id}/duplicates`, all `require_project_manager`, all in the `ApiResponse` envelope. Every schema below is **new**, in `backend/app/schemas/duplicates.py`.

```text
GET  /check                       120/min
  -> DuplicateStatusRead {check: DuplicateCheckRead, groups: int, removed: int}

GET  /groups?offset=0&limit=20&article=   60/min, limit 1..50
  -> DuplicateGroupsRead {total: int, offset: int, groups: [DuplicateGroupRead]}
  `article` answers the page that starts at the group holding it; none holds it: offset 0
  a page also ends after 60 copies, never before one group; next offset = offset + groups sent
  DuplicateGroupRead {version: str, copies: [DuplicateCopyRead], more: int}
                                                     copies[0] is the kept one; at most 20 sent, `more` is the rest
  DuplicateCopyRead {article_id, title, authors[], publication_year, journal_title, doi, pmid,
     abstract, ingestion_source, has_pdf,
     work: "extraction"|"full_text"|"title_abstract"|null,             that it exists, never what it says
     selected: bool, in_study: bool,
     direct: bool, joined_through: {article_id, title, removed: bool}|null,
     told_apart: {at, by_name}|null}

GET  /removed?offset=0&limit=50   60/min, limit 1..100, newest first
  -> DuplicateRemovedRead {total, items: [{article_id, title, ingestion_source, kept_article_id,
     kept_title, rule: str|null, removed_by_name: str|null, removed_at}]}

GET  /removed/ids                 60/min
  -> DuplicateRemovedIdsRead {article_ids: [uuid]}                     ReportPicker hides these

POST /answers                     120/min
  DuplicateAnswerCreate {version, kept_article_id, same: [uuid], different: [uuid], confirmed: [uuid] = []}
                                                     `same` and `different` hold at most 19 together
  -> DuplicateAnswerResult {verdict_ids: [uuid], removed: int, enrolled_kept: int,
                            remaining: [DuplicateGroupRead]}           what is left of this group, asked next, capped as a page

POST /undo                        60/min
  DuplicateUndoCreate {verdict_ids: [uuid], 1..19}
  -> DuplicateUndoResult {written: int}

POST /restore                     60/min
  DuplicateRestoreCreate {article_id}
  -> DuplicateRestoreResult {verdict_id: uuid}                         Undo accepts it
```

| Code | Status | When |
|---|---|---|
| `DUPLICATE_GROUP_CHANGED` (new) | 409 | no waiting group has this `version` and kept copy; nothing is written |
| `DUPLICATE_CONFIRM_NEEDED` (new) | 409 | `confirmed` is not exactly the records Decision 8 asks about; `details: {copies: [{article_id, title, work, selected, in_study}], kept_may_leave: bool}`; the kept record is in the list when `kept_may_leave` |
| `DUPLICATE_UNDO_CLOSED` (new) | 409 | a sent verdict is no longer the latest of its pair; or, for a Restore, the kept record is not live or the copy gained an answer, a ruling, extraction work, a selection or a study link since |
| `DUPLICATE_NOT_REMOVED` (new) | 409 | Restore on a record that is not removed now |
| 422 | | `same` and `different` overlap, hold the kept copy, hold an id outside the group, or are both empty |
| 404 | | a foreign or missing article, or a verdict that is not the caller's: one answer for all |

**What the client sends.** `S`: `same` = ticked, `different` = those unticked **by hand**; an untouched copy is in neither. `D`: `different` = every other copy sent. Copies counted in `more` are untouched, so they are asked next. A pair of two sends one id. Undo sends `verdict_ids`; an empty list (the same "different" again) offers no Undo.

## Safe in production alone

- **Old bundle, new API:** until Task 11 ships, both old endpoints work. After it, an old open tab gets 404: `isRefused` stops its polling and the page shows its load error; its enroll prompt reads no pairs and does not ask. Nothing wrong is stored. A reload fixes it.
- **New bundle, old API** (Vercel first): the reads answer 404, one line and Retry; the rest of Screening works, since `held_as_duplicate` missing reads as false.
- **Rows already stored** keep their meaning. **One visible change:** records merged by a person before this slice, whose copies had different answers, go to Second look on deploy and leave the included set until settled. Task 4 prints how many; the owner sees that number for production before the release.

## Review focus

1. **Blindness.** Nothing served says what a colleague answered; `work` says only that an answer exists (Tasks 2, 4, 5).
2. **No deadlock state:** every record in Second look can be settled by someone (Task 4).
3. **Undo is exact:** groups, queue and states after Undo equal those before, but for the limits of Decision 7 (Task 3).
4. **One ownership predicate** for verdicts, in the WHERE clause (Task 3). **Speed with stale statistics:** keep the per-row lookups of `duplicate_predicates.py` (Task 2).

## Order

| Runs together | Tasks | Why no file is shared |
|---|---|---|
| Wave 1 | 1, 6, 7 | backend only; dialog and keyboard; shell and panel |
| Wave 2 | 2, then 3, 4, 5 one after another | each regenerates the API types, and 3 to 5 share services |
| Wave 3 | 8, after 3 | hooks, services, the check line and `ReportPicker`; may run beside 4 or 5, but does not regenerate types |
| Wave 4 | 9, then 10, then 11 | same screen |

## Task 0: Import from PubMed leaves Screening (done elsewhere)

By another agent: `df8000a6` is on this branch. It owns `ScreeningTab.tsx`, `ScreeningWorkspace.tsx`, `ScreeningToolbarActions.tsx`, `ProjectView.tsx` and the `noArticles` keys of `lib/copy/screening.ts`. Tasks 1 to 4 and 6 to 8 do not touch them; Tasks 5, 9 and 11 first ask that its review is closed.

## Task 1: rank and groups, pure

**Files:** create `backend/app/services/duplicate_groups.py`, `backend/tests/unit/test_duplicate_groups.py`; modify `duplicate_rules.py`, `duplicate_repository.py`, `duplicate_check_service.py`, `duplicate_service.py`, `schemas/duplicates.py`, `backend/tests/unit/test_duplicate_rules.py`, `backend/tests/integration/{test_duplicate_check,test_duplicate_verdicts}.py`, `frontend/e2e/_fixtures/screening.ts` (its pinned `RULE_VERSION`).

```python
# schemas/duplicates.py, beside MatchLabel: the repository and the rules both import it
Work = Literal["extraction", "full_text", "title_abstract"]     # new
# duplicate_repository.py
CandidateSource.work: Work | None                               # new field, read in _sources_stmt
# duplicate_rules.py
RULE_VERSION = 2
@dataclass(frozen=True) class WaitingPair: pair: FoundPair; through: UUID | None     # new; pair is between live records, through = the removed record of a moved pair
def waiting_pairs(...) -> list[WaitingPair]                     # today list[FoundPair]
Plan.waiting: list[FoundPair]                                   # now the pairs as found, for storage
# duplicate_groups.py, all new
@dataclass(frozen=True) class GroupCopy: article_id; direct: bool; joined_through: UUID | None; told_apart: LatestVerdict | None
@dataclass(frozen=True) class Group: copies: tuple[GroupCopy, ...]; version: str     # copies[0] is kept
def groups(by_id, waiting: Sequence[WaitingPair], latest: Sequence[LatestVerdict]) -> list[Group]
```

- `protected` stays the test of what a **rule** may not remove; `work` only orders. `_keep_rank` puts `work` first, then its present terms.
- Copies after the kept one: those told apart from it last, else a capped group would send the same ones for ever; then direct first, then rank. Groups: certain first, then best score, then smallest id, so the order is stable between pages.
- `plan` stores every pair whose own latest verdict does not close it, with its original records; `waiting_pairs` moves and drops at read time. When an unmoved and a moved pair join the same two records, the copy is direct. The unique index holds, since `find_pairs` gives each pair once.
- `LatestVerdict` gains `id` (new field), which Undo needs.

- [ ] Unit tests first: a pair; A~B, B~C, A not C (C is joined through B); two and two joined by one edge; a closed edge splits a group; a `distinct` between kept and copy shows as `told_apart` while another edge holds them together; `cleared` shows nothing; a removed copy hands its edges to the kept one, **not direct**, and names the removed record; a second, unmoved pair makes it direct; the kept copy for **every ordered pair** of the four kinds of work, and a tie falling to PDF, abstract, identifier, date; `version` changes with a member, the kept copy, a direct flag and a `distinct`, and not with input order, a `cleared`, or the id or date of a verdict; 5,000 edges in one chain do not recurse. Integration: A~B, B~C, B removed, a check runs: B~C is still stored between B and C (the tests that pin the moved row change); a check at version 1 reads `outdated`; the rule keeps the copy with a full-text answer over one with a title/abstract answer.
- [ ] Implement; run the four test files and `make lint-backend`; commit `feat(duplicates): group copies and rank the kept one by its work`.

## Task 2: the light reads

**Files:** create `backend/app/services/duplicate_read_service.py`, `backend/tests/integration/test_duplicate_groups_read.py`; modify `schemas/duplicates.py`, `endpoints/duplicates.py`, `duplicate_repository.py`, `backend/tests/integration/test_duplicates_scale.py`, `backend/tests/unit/test_duplicates_unit.py`, generated types.

```python
async def waiting_groups(db, project_id) -> list[Group]       # new; THE reader of groups: Tasks 3 and 5 call it
class DuplicateReadService: status, groups_page, removed_page, removed_ids # new
DuplicateRepository.removed_page(*, project_id, offset, limit), group_fields(*, project_id, article_ids)   # new
```

- `waiting_groups` reads `stored_pairs`, `latest_verdicts`, `removed_into` and `article_sources` of the paired records **and of the live records that stand for them**, or a pair whose keeper is in no stored pair would be dropped. `compare_fields` is not reused: it has no abstract and is deleted in Task 11.
- `status` counts groups and `count_removed`; it reads the check first, as `DuplicateService.read` does today. `removed_page` lists each removed article once, by its latest `current_duplicate_verdict` row, and joins it through `article_of` with its `project_id` in the WHERE clause (the predicate binds only the kept article), so `total` equals `count_removed`. `removed_ids` serves the existing `ScreeningRepository.removed_duplicate_ids`. `_stored_finding` moves to `duplicate_groups.py`; `duplicate_service.py` imports it until Task 11. Names through `profile_names`.

- [ ] Tests first: shape of each read; kept copy first; a joined-through copy names its neighbour; `told_apart` with name and date; pages do not overlap and cover all; offset past the end gives an empty page with the right total; `article` on page 3 answers its group and offset, an unknown one offset 0; a group of 30 sends 20 and `more: 10`, with the version of all 30, and `D` twice reaches the last ten; a waiting pair whose keeper is in no stored pair is read; removed by rule and by person, newest first; a removal whose kept record left the project is absent, and so is a removed record that moved to another project; two current verdicts on one record give one item; reviewer and viewer 403, foreign project 403.
  **Blind:** the body of `/groups` is equal when a colleague's answer on a copy is Include, Exclude or Maybe.
- [ ] Scale, 20,000 records, 2,000 waiting pairs, 4,000 removals, statistics stale: `/check` under 300 ms, `/groups`, `/removed` first page and `/removed/ids` under 1 s, and each page of `/groups` and `/removed` under 200 KB, also with groups of 25. Keep the 1 s statement timeout of `test_a_read_does_not_depend_on_the_statistics` for all of them. If a ceiling fails, report the plan; do not raise it.
- [ ] Implement; generate types; commit `feat(duplicates): read groups and removals by page`.

## Task 3: answer, undo, restore

**Files:** create `backend/app/services/duplicate_answer_service.py`, `backend/tests/integration/test_duplicate_answers.py`; modify `duplicate_repository.py`, `schemas/{duplicates,common}.py`, `endpoints/duplicates.py`, `backend/tests/integration/test_screening_concurrency.py`, `backend/AGENTS.md` (the guard list), generated types.

```python
class DuplicateAnswerService: answer, undo, restore                                     # new
async def owned_verdicts(db, *, project_id, user_id, verdict_ids) -> list[...]          # new guard; missing or foreign -> 404
DuplicateRepository.add_verdict(...) -> UUID                                            # returns the id; today None
DuplicateRepository.pair_verdict_before(verdict) -> LatestVerdict | None                # new
```

- **Answer:** `lock_for_update` on the project, `waiting_groups`, find the group by `version`, check ids, check confirmation, then write one row per pair **with the kept copy**, never a chain. `basis` from the pair's finding, else `manual`. `enroll_kept` for the removed ones. A copy already `told_apart` gets no second `distinct`.
- `kept_may_leave` is true when the kept record has extraction work, is included now, and any copy in `same`, or a record removed into it, has an answer. It says "may", whatever that answer is, so it reveals nothing. It alone is enough to ask.
- **Undo:** same lock. Every row must be the latest of its pair, or nothing is written. `pair_verdict_before` says what to append (Decision 7); putting a `duplicate` back first checks the conditions in the table above. When the pair is no longer stored, store it again (`add_waiting`) only if `classify` accepts its own two records or a rule had removed it. A pair joined through another, or a `manual` one, was never a likeness of these two; its real pair is still stored.
- **Restore:** `distinct` on the current verdict's own pair.

- [ ] Tests first: `S` and `D` on a pair; A~B~C, `S` untouched: B goes, then `remaining` holds A and C, with C **not** direct and naming B; `S` with C unticked by hand: C is not asked again; `D` on two and two leaves the other two as a group; a "different" repeated writes nothing; each 422; 19 ids accepted by the answer and by its Undo, 20 refused; the same answer sent twice: the second is 409 and writes nothing; a new import, another manager's answer or a changed kept copy between read and answer: 409.
- [ ] Confirmation: asked for a copy with a run, an instance, a full-text answer, a full-text ruling; not for a title/abstract answer alone; refused when a second copy gained data; the data is still there after; `kept_may_leave` equal for Include and Exclude. **Kept with a run and included, no full-text step, copy answered only at title/abstract:** asks, names the kept record, writes nothing before the yes. A copy selected elsewhere or linked to a study: asks, unless the kept one has the same; `external_scope_ids` changes only after the yes, and Undo brings the study back.
- [ ] Undo: `/groups`, `/removed`, the records list and scope are **equal** before the answer and after Undo, for `S`, `D`, mixed, joined-through and `told_apart`; also after a check ran in between. The only fields left out are the date and name in `told_apart`; the enrolment that `S` added has its own test. Refused after another manager's ruling; another person's ids and another project's ids 404.
- [ ] Restore by rule and by person; then the next check does not remove it again. A~B, B~C, B removed, a check runs, B restored: C is joined to B again, not to A. **Undo of a Restore**, by rule and by person: the copy is removed again, PRISMA and the Methods counts by rule and by person are as before; 409 when the copy was answered since, or the kept one was itself removed.
- [ ] Real sessions, both orders: two managers on one group; an answer against the check, against a screening answer on the copy, and against `hold_for_extraction`.
- [ ] Implement; `check_scope_guards.py`; the screening set; commit `feat(duplicates): settle a group, take it back, restore a record`.

## Task 4: copies answered differently, PRISMA and Methods

**Files:** modify `screening_assignment_states.py`, `screening_repository.py`, `screening_review_service.py`, `screening_ai_calibration.py`, `reporting_methods_service.py`, the Methods facts schema, `frontend/components/screening/AssignmentView.tsx`, `frontend/lib/copy/screening.ts`, `frontend/lib/reporting/methodsText.ts`, `frontend/lib/copy/reporting.ts` and their tests; create `backend/tests/integration/test_screening_merged_answers.py`; modify `test_prisma_counts.py`, `test_reporting_methods.py`, generated types.

```python
AssignmentSnapshot.copies_differ: bool                        # new; state is then conflict
ScreeningRepository.merged_answers(*, project_id)             # new; both phases: kept article id -> answers of its removed copies, and the verdicts on the way
LoadedAssignments.merged, .answered_at_full_text              # new; the same whatever phase or subset was loaded
```

- `load_assignments` also reads `merged_answers`, following removals to the record that stands today. One query, and none when the project has no person's removal: `protected` keeps a rule from removing an answered copy.
- `load_assignments` always fills both new fields, also for `phase=TITLE_ABSTRACT`, for `assignment_ids`, and before its early return. "Answered at full text" is one rule, shared with `_answered_at_full_text`, so the state and `arbitrate` cannot disagree.
- A copy speaks through its ruling if it has one, else through each counted answer. Sides are those of `derive_state`: at title/abstract, Exclude against Include or Maybe; without a full-text step a Maybe is in Second look already. At full text, a different decision, or Exclude for a different reason.
- Which ruling settles a difference: Decision 9, as one pure function over the verdicts on the way from copy to kept.
- `may_redecide` is false when `copies_differ`: the same answer again would change nothing. `may_rule` needs no change (`conflict`), so the person who answered, or an arbitrator, settles it.
- The assignment read gains `copies_differ` (new field), true **only when `caller_status` is `conflict` for this caller**: anyone else reads `awaiting_others` and must learn of no disagreement. It serves no answer of the copy, name or date.
- `AssignmentView.tsx` shows "A removed copy of this record was answered differently." above the ruling form, in both phases; without it a person alone sees their own answer and no reason to settle anything.
- `outcome_is_final` takes whether the record is in a waiting group, and is then false: a merge can reopen it, and calibration must not show a manager the AI's verdict before that. Calibration asks `waiting_groups`. *Limit, in the docstring and ADR 0029:* a copy imported later can still reopen a record whose verdict was shown.
- **Methods:** `dedupLine` states the person count also when no rule removed anything (today it needs `duplicate_rule_version`). New fact `settled_after_merge` per phase, and its sentence: "{{n}} records whose copies had different answers were decided again." These records are left out of `settled_by_pair` and `settled_by_other`.

- [ ] Tests first, as a table of kept answer by copy answer, per phase, with and without a full-text step: the state and who may settle it. One person: differs, ruled, decided; Undo of the merge returns the first state; merging a second copy after the ruling asks again; ruled, restored and that undone does not ask again; merged, undone, ruled, merged again asks. A chain C into B into A. A copy with no answer changes nothing; a kept record with none goes to the normal queue and no answer moves.
- [ ] **Two people:** while the kept record has zero, one or two unsettled answers, every read in the blindness table of the `policy` plan (its Task 5) is equal with the copy's answer as Include, Exclude or absent.
- [ ] **Not told:** once the kept record is settled, an unseated reviewer and a viewer read `copies_differ: false`, and the same status and empty peers as in an ordinary conflict between two people. The seated reviewers and an arbitrator read true.
- [ ] **One state:** the title/abstract state of each record is equal through a title/abstract load, a full-text load, an `every_phase` load and a single-assignment load, with and without a full-text answer.
- [ ] The sentence shows for one and for two people, at title/abstract and at full text, and not without `copies_differ`. Calibration withholds a disagreement on a record in a waiting group.
- [ ] **No dead end:** for every state with `copies_differ`, someone has `can_resolve`, and resolving works; a kept record with a full-text answer does not go back to title/abstract.
- [ ] PRISMA: the identity in `prisma_invariants.py` holds before, after `S`, after ruling and after Undo; "duplicate records removed" rises by one per removed copy. Methods: only people, only rules, both, none.
  A project with no merged answers makes the same outcomes as constants captured before the change. Print the count of existing decided records that would reopen as a read-only query in the PR body.
- [ ] Implement; the screening set; commit `feat(screening): copies answered differently get a second look`.

## Task 5: waiting copies stay out of the queue

**Files:** modify `duplicate_read_service.py`, `screening_review_service.py`, `schemas/screening.py`, `project_overview_service.py`, `frontend/lib/screening/records.ts`, `ScreeningWorkspace.tsx` (its own `to_screen` filter), `RecordStatusChip.tsx`, `lib/copy/screening.ts`; tests `test_screening_records.py`, `test_project_overview_service.py`, `records.test.ts`, `ScreeningWorkspace.test.tsx`; generated types.

```python
async def held_copies(db, project_id) -> dict[UUID, UUID]     # new; copy -> kept; THE hold-out rule (Decision 4), blind to answers
def held_in_phase(held, in_phase) -> set[UUID]                # new, duplicate_groups.py; held only while the kept one is in the phase
ScreeningRecordRow.held_as_duplicate: bool = False            # new; not a new status, which would break old bundles
```

- `held_as_duplicate` is set only on a row whose status for this caller is `to_screen`, so it needs no answer of anybody else. The order without answers is one function beside `_keep_rank`, which shares its last terms; `protected` is not in it, because it holds answers.
- `_phase_card` leaves held copies out of `to_screen`, so the Overview still never exceeds the list. `team.enrolled` does not change.
- Client: one new `inMyQueue(row)` in `records.ts` is asked by `progress`, `nextToScreen`, `statusCounts`, `filterRecords` and `queueAfter` in `ScreeningWorkspace.tsx`. `onDecided` keeps its own test, so a held record answered from All still moves on. The record stays in All with the chip "Possible duplicate".
- AI runs and the calibration prefix are not changed: a waiting copy stops the prefix until its group is settled.
- *Accepted limit:* the copy held may be the one the Duplicates screen would keep, when only an answer makes it so. The kept record of the pair is still in the phase.

- [ ] Tests first: direct held; joined through, moved and kept not held; a record the caller answered not flagged; after `S`, `D`, Undo and Restore; **with two people deciding, a reviewer's rows, counts and Overview are equal whether a colleague answered the copy, the kept record or neither, and whatever the answer**; `decide` on a held copy works; Overview equals the list for manager and reviewer; auto-advance skips a held copy; its row is in All.
- [ ] Implement; commit `feat(screening): possible duplicates wait outside the queue`.

## Task 6: dialog focus and key guard

**Files:** modify `frontend/components/patterns/AppDialog.tsx`, `frontend/hooks/useKeyboardShortcuts.ts` and their tests; create `frontend/hooks/useAnswerGuard.ts` and its test.

- `AppDialog` keeps `focusedOpener()` when it opens and calls `returnFocus` on close (both exist in `lib/dialogOpener.ts`), unless the caller passes `onCloseAutoFocus`.
- `ChordBinding` gains `ignoreRepeat` (new): a held key does nothing.
- `useAnswerGuard(subject)` (new): refuses for 350 ms after `subject` changes, and the same key within 600 ms. It returns `allow(key): boolean`; the clock is read in the handler, not in render.

- [ ] Tests first: Escape and Cancel return the focus to the opener with no trigger; a removed opener does not throw; a caller's own handler wins; the three users of `AppDialog` still pass. Held `S` fires once; 349 and 351 ms; 599 and 601 ms; another key is not delayed by the 600 ms.
- [ ] Implement; `useAnswerGuard` waits for Task 9, its first caller; commit `fix(ui): a dialog without a trigger returns the focus`.

## Task 7: `SidePanel`

**Files:** create `frontend/components/layout/SidePanel.tsx`, `frontend/hooks/useSidePanel.ts` and tests; modify `frontend/components/ui/resizable-panel.tsx`, `resizable-panel.test.tsx` (additions only), `AppShell.tsx`, `docs/superpowers/design-system/sidebar-and-panels.md`, `.agents/skills/frontend-ux/SKILL.md`, `frontend/lib/copy/layout.ts` or the file that holds the shell's copy.

- The page passes its views (`id`, `label`, `content`); the content goes through a portal into the shell, so page state survives. The toggle fills the existing slot (`useSetPanelToggle`); `mod+Shift+B`.
- 360 wide, 320 to 640 or half the window; the content keeps 480, measured live, else the sidebar steps aside through a separate flag that is never saved. Open state, width and view are remembered per person and page type; the storage key holds the user id.
- Top row, level with the header: the view's name, which is a menu of the views, and the toggle. Nothing chosen: the list of views with icon, name and key, never a count.
- `mod+B` while the sidebar stepped aside opens it and closes the panel. The toggle does not move between open and closed.
- Under 800 px, or on a phone on its side (as the prototype's `small()`), a view covers everything below the header, with **Close**. One content tree on both sides; one new hook for the switch, beside `useIsNarrow`.
- New options of `resizable-panel`, off by default: keep content mounted; no collapse by click, Enter, Space or snap; arrows follow the side; a named handle; Home and End; double-click resets; a live maximum; 44 px targets on a coarse pointer. The sidebar relies on unmounting and must not change.
- Focus: the toggle leaves it alone; choosing a view moves it to the view's heading; closing with the focus inside returns it to the toggle; Escape leaves the view. Role `complementary`. It never opens by itself.

- [ ] Tests first: each bullet, with the measured width given by a stub; what only a real layout shows (0 px movement, 44 px, 480 kept, no sideways page scroll) is Task 11's E2E. `/design-review` checks that `mod+Shift+B` works in Chrome, Safari and Firefox; where it does not, no shortcut is shown. The present `resizable-panel.test.tsx` unchanged and green; a second user on the same browser does not get the first one's width; the page's typed text survives closing and the 800 px switch.
- [ ] Implement; `appShell.frame.test.tsx` and `appShell.routes.test.tsx`; commit `feat(shell): one right panel for pages`.

## Task 8: services, hooks, polling, announcements

**Files:** create `frontend/services/duplicateGroupsService.ts`, `frontend/hooks/screening/useDuplicateGroups.ts`, `frontend/lib/duplicates/groups.ts`, `frontend/components/screening/duplicates/DuplicateAnnouncer.tsx` and tests; modify `hooks/screening/useDuplicates.ts` and its test, `components/articles/ReportPicker.tsx`, `DuplicateCheckLine.tsx`, `lib/query-keys/screening.ts`, `lib/duplicates/{check,errors}.ts`, `lib/copy/duplicates.ts`, and the five tests that mock the old read for the picker (`reportPicker`, `linkRelatedReportDialog`, `relatedPublicationsPanel`, `studyOverlapFlags`, `studyReverseAndFlags`).

- New keys under `screeningKeys.duplicates(projectId)`: `duplicateStatus`, `duplicateGroups`, `duplicatesRemoved`, `duplicatesRemovedIds`. An answer, Undo and Restore call `invalidateScreening`.
- **The group on screen is held by its kept article's id**, never by its place in the list, because a refetch reorders. After an answer it is `remaining[0]`, taken from the answer, else the next in order; after Undo, the group that `/groups?article=` finds for the kept record just undone. `J` and `K` past the end of a page fetch the next or the previous one.
- `ReportPicker` reads `/removed/ids` in place of the old pair list: `/removed` is paged and would offer removed records.
- `lib/duplicates/groups.ts`, pure: `differingRows(copies)`, `answerFor(group, ticks, 'same' | 'different')`, `sameLabel(group, ticks)`, `whyUnticked(group, copy)`.
- **Polling** lives in `useDuplicateCheck`, which moves from the heavy read to `/check`: its query, the write of the POST's answer into the cache, and the refetch when a check ends, all on `duplicateStatus`. Only while a check is on its way: 3 s, after each failure 6, 12, 24, 30; after five failures in a row it stops, with one line and Retry. A success goes back to 3 s; 403 and 404 stop at once. The query has `retry: false`, and failures in a row are counted beside it: `fetchFailureCount` starts again at each poll.
- **Announcer:** one `role="status"` region, mounted above every loading, error and empty branch and empty at first, because a region added together with its text is not read. It says: the check ended ("Check finished. 12 groups to compare."), the check failed, what an answer did and what is next ("2 removed. Next: <kept title>, 3 copies."), the group changed, restored, undone. `DuplicateCheckLine` loses its `role="status"`, or the same news is read twice. The same text twice is announced twice.

- [ ] Tests first, through `useDuplicateCheck`: each delay and the stop on 5xx, with fake timers; Retry; a check that ends refetches the screening family once; the picker hides a removed record past the hundredth; group 21 by `J`; an `article` on page 3; after a reorder the same group stays; the announcer's node is the same before and after; `answerFor` for untouched, ticked and unticked by hand; labels "Same record", "Same record: remove 2", "Same record: remove 2. 1 more to compare"; error text for each new code.
- [ ] Implement; `check_react_query_keys.py`, `check_frontend_data_path.py`; commit `feat(duplicates): read groups, poll with care, announce`.

## Task 9: the Duplicates screen

**Files:** create `DuplicatesView.tsx`, `DuplicateGroupTable.tsx`, `DuplicateAnswerBar.tsx`, `DuplicateConfirmDialog.tsx` in `frontend/components/screening/duplicates/` with tests; modify `ScreeningTab.tsx`, `lib/copy/duplicates.ts`; delete `DuplicatesWorkspace.tsx`, `DuplicatePairList.tsx`, `DuplicateComparePanel.tsx`, their three tests, `lib/duplicates/pairs.ts` and its test (move `sourceLabel` to `groups.ts` if used). `DuplicateCheckLine.tsx` stays.

- One group on screen, over the whole width: columns share the spare width, text in a cell stops at 36em. Differing rows first and in focus; a row equal in all copies is one quiet line. The kept column is first, marked "Kept" and fixed; others at least 240 px, scrolling.
- For a keyboard and a screen reader: each copy is a labelled group ("Copy 2, PubMed"), each value carries the name of its field, the scroller is a named region that takes focus, and a tick that is focused or toggled by its digit scrolls into view clear of the fixed column.
- **Answer bar** at the bottom of the content, outside the scroll: `D` left, `S` right, with room kept for the last result, so nothing moves.
- Two copies: "Is this the same record twice? The copy marked Kept stays.", **Different** `D` left, **Same record** `S` right, neutral. Three or more: "Which of these are the kept record?", a `ui/checkbox` "Same as the kept one" with its number `2` to `9` (a copy past nine has no key), **None is the same** `D`. `S` is off with nothing ticked.
- An unticked copy says why: "Looks like copy 2, not like the kept one", "Looks like '<title>', already removed, not like the kept one" (this line also shows on a pair, which has no ticks), "You said different on 3 Nov" (or the person's name). A copy with work says so: "Has full-text answers", "Selected outside this review", "In a study". `more` shows as "10 more copies are asked next."
- `U` and **Undo** beside the last answer, also for groups. `J` and `K` move between groups. Bare keys pause while a menu or dialog is open (`useKeyboardShortcuts` sees them), while any panel view covers the page, and while **Keys** is open at any width, since the panel is not a dialog: the bar then says "Answer keys wait while Keys is open. Esc closes it." and the buttons still work. Removed, docked, does not pause them.
- **While an answer, Undo or Restore is on its way**, buttons, ticks and bare keys are off. The 350 ms of quiet holds for a click on `S` or `D` too.
- 409 changed: nothing saved, said once, the new group shows. 409 confirm: titles, what leaves (also "selected outside this review" and "part of a study"), "Their data stays."; with `kept_may_leave`, the kept title and "The kept record may go to Second look and leave the included list until it is settled."
- Under 800 px: the kept copy on top, a card per copy with only its differing rows, 44 px ticks, both buttons at the bottom.
- States: checking (count), check failed, list failed (header and panel stay), empty: "No duplicates to compare." only when the check is done; while it runs, never ran or failed, its line stands alone, or above the group when there are groups.
  `VIEW_PARAMS` loses `kept` only: `status` is the filter of the two reading views and must still be dropped on a change of view; `article` opens the group that holds that record, and an unknown one falls to the first.

- [ ] Component tests first: `S`, `D`, digits, `U`, `J`, `K`; a double `S` and a double click answer one group, both while the call is open and after it returned with the next group on screen; ticks reset with the group and survive a background refetch of the same `version`; focus stays on the page's heading after an answer; each state; confirm sends exactly the listed ids; names of the ticks, copies and values for a screen reader; exactly one `role="status"` in every state; Keys open pauses `S` but not the button; the branch under 800 px by `matchMedia`. Sizes and scrolling are checked in Task 11, since jsdom has no layout.
- [ ] Implement; typecheck, lint, both knip modes, `check_copy_keys.py`; `/design-review` at 1440x900, 1280x720, 820x1180, 390x844; commit `feat(duplicates): one group at a time`.

## Task 10: Removed and Keys

**Files:** create `RemovedView.tsx`, `DuplicateKeysView.tsx` beside the screen, with tests; modify `DuplicatesView.tsx`, `lib/copy/duplicates.ts`.

- **Removed:** title, source, "Same DOI" or the person's name, date, **Restore** one at a time, "Show more" by page. Empty: "Nothing is removed." Restore keeps the focus on the next row, or the heading. "Restored" with **Undo** stands by the list's heading, because on a phone the view covers the answer bar.
  **Keys** lists only what this page binds now; `?` opens it. Setup is another slice: do not add an entry for it.

- [ ] Tests first: rule and person; Restore busy, done, refused with `DUPLICATE_NOT_REMOVED` (the row leaves, said once); paging; Undo inside the view; `?`; keyboard only; the panel's loading and failure stay inside the panel.
- [ ] Implement; commit `feat(duplicates): see and restore what was removed`.

## Task 11: count in the header, old path deleted, E2E, docs

**Files:** modify `SectionViewSwitcher.tsx`, `ScreeningToolbarActions.tsx`, `endpoints/duplicates.py`, `duplicate_service.py`, `schemas/{duplicates,common}.py`, `duplicate_repository.py`, `seed_screening.py`, `docs/adr/0029-duplicates-removed-by-rule.md`, `backend/AGENTS.md`, `scripts/fitness/check_retired_symbols.py`, `frontend/e2e/flows/screening.ui.e2e.ts`, `frontend/e2e/_fixtures/screening.ts`, generated types.

- The Duplicates tab shows the number of groups, to managers only, from `duplicateStatus`; nothing at zero. Other counts and the order of views belong to `title_screen`. The enroll prompt asks with the number of groups.
- **Deleted:** `GET /duplicates`, `POST /duplicates/verdicts`, `DuplicateService` with `write_verdicts` and `_may_remove`, `DuplicatesRead`, `DuplicatePair`, `DuplicateSide`, `DuplicateVerdictCreate`, `DuplicateVerdictsCreate`, `DuplicateVerdictsResult`, `compare_fields`, `has_refusing_work`, `DUPLICATE_HAS_REVIEW_WORK`, `DUPLICATE_KEPT_IS_REMOVED`, `duplicatesService.ts`, the old hooks in `useDuplicates.ts` (`useDuplicateCheck` stays), their copy keys and tests. Before deleting a test, move its case to Task 3's file or name the test that covers it.
- ADR 0029: version 2 and why, keep order, group answers, Undo, Restore, confirmation in place of refusal, Second look, the hold-out without answers, and the calibration limit of Task 4. `backend/AGENTS.md`: `owned_verdicts`, `waiting_groups`, `held_copies` and `copies_differ`, one line each.

- [ ] E2E first, by keyboard at 1440 and by touch at 390: `S`, `D`, ticks, Undo, Restore; A~B~C; the confirmation; a held copy absent from To screen; "Duplicates removed" in PRISMA; Restore and its Undo at 390. Layout, at 1440, 1280x720, 820 and 390 with `hasTouch`: no sideways page scroll, `S` and `D` inside the window and moved 0 px by the panel, content at least 480 when docked, 44 px targets on touch, the focused tick visible beside the fixed column. Rewrite the merge and undo steps and "shows a duplicate a rule removed and undoes it". CI has no worker: the fixture writes pairs, check and verdicts itself.
- [ ] Implement; `rg "write_verdicts|useDuplicates\(|fetchDuplicates\(|DuplicatesWorkspace|DuplicatePairList|DUPLICATE_HAS_REVIEW_WORK" backend/app frontend --glob '!frontend/types/**'` finds nothing; vulture baseline; both knip modes; `check_copy_keys.py`; `bash scripts/docs/check-frontmatter.sh`; the screening set; `make quality-scan` once.
- [ ] Commit `refactor(duplicates): delete the pair list and its endpoints`.
