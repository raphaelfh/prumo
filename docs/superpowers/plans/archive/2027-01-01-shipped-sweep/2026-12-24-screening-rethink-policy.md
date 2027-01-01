---
status: shipped
last_reviewed: 2026-12-24
owner: '@raphaelfh'
shipped_on: 2026-12-25
---

# Who decides — implementation plan (slice `policy`)

> **Archived: historical record, not the current state.** Shipped in #1164.

> **For agentic workers:** use superpowers:subagent-driven-development, one task at a time.

**Goal:** a stored, dated choice of who decides replaces the reviewer counts; what is decided stays decided, a person can undo, and two people settle their own differences, blind until then.
**Architecture:** an append-only `screening_policies` table; `assignment_states` derives every outcome from the answers and the history of choices; one service sets and previews a choice; undo is one more append-only row.
**Tech stack:** Python, SQLAlchemy async, Alembic, React 19, TanStack Query.
**Spec:** `docs/superpowers/specs/2026-12-24-screening-rethink-design.md`, 3.4, rules 2, 4 to 8, 10, 13, sections 5 and 8.

## Global constraints

- English only in code, comments, commits and copy. Commits end with `Co-Authored-By: Claude Code <noreply@anthropic.com>`; no model name anywhere.
- Never `make db-fresh`, `make reset-db`, `supabase db reset`, `alembic stamp`, bare `git stash`.
- **Database.** Build and test on the private database `prumo_dedup_test`, named by this worktree's own `backend/.env` (gitignored), never on the shared `postgres`. Before the first migration or test of a task, run from `backend/` `uv run python -c "from sqlalchemy.engine import make_url as u; from app.core.config import settings as s; print(u(s.async_database_url).database, u(s.migration_database_url).database)"`: both names must be `prumo_dedup_test`, else stop and report. It stays at this branch's head; no downgrade after a task. Never print `.env` values.
- **"The screening set"** below is `uv run pytest tests/integration -q -k "screening or prisma or overview or scope or reporting or external_selection or duplicate or protocol or batch or article_file_match or identified_by_source"`.
- **Migration number.** Written here as `0111`, on top of dev's `0110_protocol_draft_ask`; another session may take it first. Before Task 1 and again before merge, read `git ls-tree --name-only origin/dev backend/alembic/versions/`, take the next free number and change the file name, `revision`, `down_revision`, the head pins and the `_R110_*` names of `test_migration_roundtrip.py`, then regenerate the privileges manifest. Never merge two heads.
- `assignment_states` stays the only derivation, `reveals_peers` the only blind rule, `included_article_ids` the only included set. Scope goes in the WHERE clause; `check_scope_guards.py` stays green. Repositories flush, never commit.
- **Lock order, everywhere:** project row, then the title/abstract assignment, then the full-text assignment. Answer, undo, resolve and extraction creation take the project `FOR SHARE` (`settings_for_share`); setting a choice takes it `FOR UPDATE`. Never upgrade share to update in one transaction. `decide`, `undo` and `arbitrate` call `load_policy` **after** `settings_for_share` returns: read earlier, the choice can be one that a waiting `set` has just replaced.
- No answer, note or ruling is updated or deleted by any path; the trigger `refuse_append_only_change` (0094) refuses it, for tests and fixtures too. A test that needs an old answer **inserts** it with an explicit `created_at`.
- **AI.** This slice creates **none** of the spec's AI columns: no `ai_match`, `match_shows` or `line`, no `ai_only` value, no reason id or protocol version on decisions. The slices that use them add them. The form shows neither "AI only" nor the AI tick. Today's AI-visibility switch, its keys and Calibration stay as they are until `ai_match`.
- Left to `entry`: the trigger, automatic full text, writing the default at the first answer, rule 3's warning, the seven usual reasons, deleting enroll and send. Until then an answer in a project with no choice stays refused with `SCREENING_NOT_CONFIGURED`: storing a default there would shrink the scope of a project that already extracts, with no warning.

## Safe in production alone

- **New database, old code.** The migration runs in the new container while the old one serves. It only adds a table, a nullable column and a wider CHECK. The two count keys **stay** in `projects.settings.screening`: without them the old code would answer "not configured" and empty the included set. New code never reads or writes them; `entry`'s migration deletes them. This moves the spec's "and go" by one slice.
- **A setting saved by the old code in those minutes** is not converted. After the deploy, run the read-only comparison query from the migration's docstring (projects whose keys and latest choices differ) and set any difference by hand in the screen.
- **Old bundle, new API.** `ScreeningConfigRead` keeps `reviewer_count` and `full_text_reviewer_count`, derived from the current choice, until `title_screen` deletes the screens that read them. The old form's `PUT .../config` answers 405 and changes nothing. **New bundle, old API:** the choices come from their own read, so Settings shows its error state and Retry.
- An older image exits at boot on the newer database: roll forward, or downgrade first.

## Review focus

Each line is pinned by a test in the task named.

1. A colleague's answer inferred from an error: undo, a repeated answer and a resolve during the hold answer exactly as when the colleague has not answered (Tasks 5, 6).
2. A manager who also screens learns from a preview, or from the count in a refused save, what a colleague answered (Task 3), or that they answered a record during its hold (Task 5).
3. A person sees the AI suggestion after answering, undoes, and answers again: the new answer is marked as made with the AI visible (Task 5).
4. A title/abstract change and a full-text answer on the same article at the same moment: one of them is refused (Task 3).
5. Undo pressed twice quickly withdraws one answer, not two (Task 5).
6. A second person answers a record one person already decided (Task 3).

## Task 1: migration and models (a)

**Files:** create `backend/alembic/versions/0111_screening_policies.py`; modify `backend/app/models/screening.py` (`ScreeningPolicy`, `ScreeningDecision.withdraws_id`; `_DECISION_CHECK` splits), `backend/app/models/__init__.py`, `backend/app/infrastructure/privileges/manifest.json` (by its command), `backend/tests/integration/test_migration_roundtrip.py`, `test_screening_schema.py`.

- `screening_policies`: `id`; `project_id` (FK, cascade, not null); `phase`; `decides`; `set_by` (FK profiles, `SET NULL`, nullable); `created_at` (not null, default `clock_timestamp()`). Short CHECK names: `phase` = title_abstract, full_text; `decides` = one_person, two_people, none; `none_is_full_text` = `decides <> 'none' OR phase = 'full_text'`. Index `(project_id, phase, created_at DESC, id DESC)`.
- RLS on, one `deny_all` policy, all revoked from `anon` and `authenticated`, as 0107 does. `SET LOCAL lock_timeout = '10s'` first.
- `screening_decisions`: the `decision` CHECK also takes `withdrawn`; `withdraws_id` uuid null, composite FK `(assignment_id, withdraws_id)` to `(assignment_id, id)`, deferred NO ACTION as `fk_screening_arbitrations_selected_decision_match`; unique index on `withdraws_id`; CHECK `withdrawn_names_one` = `(decision = 'withdrawn') = (withdraws_id IS NOT NULL)`. The arbitrations' CHECK is unchanged.
- Conversion, for each project whose `reviewer_count` is a JSON integer from 1 to 3: a title/abstract row (1: one_person; 2 or 3: two_people) and a full-text row (the same mapping; absent or invalid: none). `created_at` = the project's first `enrolled_at`, else now; `set_by` null. Any other project gets no row.
- Downgrade: raises, naming the count, when a `withdrawn` row exists: dropping it would silently make a withdrawn answer count again. Otherwise it writes the current choices back to the count keys (a key of 3 stays 3 under two_people), then drops the column and the table. The docstring says what is lost: the dates of choices, and with them some outcomes (a record one person decided before a change to two people reads as pending under the old count). It also says that, going up, a count of 3 becomes two people, so a record with two of three answers stops being pending.

- [ ] Tests first, on the 0107 pattern: a **production fixture** (one project, count 1, 12 title/abstract assignments, one include, one exclude) keeps all 14 rows byte-equal up and down, gets two rows dated at the first `enrolled_at`, and keeps its settings; counts 2, 3 (two of three answers: decided when they agree, a conflict when not; asserted in Task 3, when the derivation exists), absent, `true`, `"2"` and 4; a project with settings and no assignment; the downgrade after a choice changed; the downgrade refused with a `withdrawn` row; `withdrawn` refused on an arbitration, without `withdraws_id`, twice for one decision, and for a decision of another assignment; deleting an article with a withdrawn answer works; `anon` and `authenticated` cannot read the table.
- [ ] Implement; `uv run python -m app.infrastructure.privileges regenerate`; run both files, `test_privilege_manifest.py` and `uv run alembic check`; commit `feat(screening): store who decides as dated rows`.

## Task 2: the choice, its service and API (b)

**Files:** create `backend/app/repositories/screening_policy_repository.py`, `backend/app/services/screening_policy.py`, `backend/app/services/screening_policy_service.py`, `backend/tests/unit/test_screening_policy.py`, `backend/tests/integration/test_screening_policy.py`; modify `backend/app/schemas/screening.py`, `backend/app/api/v1/endpoints/screening.py`, `backend/app/schemas/common.py`.

**Produces:**

```python
# app/schemas/screening.py
Decides = Literal["one_person", "two_people", "none"]
class ScreeningPolicyChange(BaseModel):          # extra="forbid"; title_abstract refuses "none"
    title_abstract: Decides
    full_text: Decides
class ScreeningPolicyWrite(ScreeningPolicyChange):
    expected_title_abstract_id: UUID | None      # the rows the person saw; None: no choice yet
    expected_full_text_id: UUID | None
    confirmed_affected: int | None = None        # used from Task 3

# app/services/screening_policy.py: no import of the review service
REQUIRED: dict[Decides, int]                     # one_person 1, two_people 2
@dataclass(frozen=True, slots=True)
class PolicyChoice:
    id: UUID | None                              # None: a previewed choice, not stored
    decides: Decides
    created_at: datetime
@dataclass(frozen=True, slots=True)
class PhasePolicy:
    history: tuple[PolicyChoice, ...]            # oldest first
    current: Decides | None
    def needed_since(self, answered_at: datetime) -> int: ...
@dataclass(frozen=True, slots=True)
class ProjectPolicy:                             # ScreeningPolicy is the ORM row
    title_abstract: PhasePolicy
    full_text: PhasePolicy
    configured: bool                             # title/abstract has a choice
    has_full_text: bool                          # current full-text choice is not None and not "none"
    def phase(self, phase: ScreeningPhase) -> PhasePolicy: ...
    def changed(self, change: ScreeningPolicyChange, at: datetime) -> ProjectPolicy: ...
async def load_policy(db, project_id: UUID) -> ProjectPolicy: ...
async def screening_began_at(db, project_id: UUID) -> datetime | None: ...

# app/services/screening_policy_service.py
class ScreeningPolicyService:
    async def read(self, project_id: UUID) -> ScreeningPolicyRead: ...
    async def set(self, project_id: UUID, user_id: UUID, body: ScreeningPolicyWrite) -> ScreeningPolicyRead: ...
```

- `needed_since` (rule 5): the smallest `REQUIRED` over the choice in force at `answered_at` and every later one, `none` skipped. An answer older than the first row uses the first row.
- `screening_began_at` (rule 2): the earlier of the first policy row and the first answer that is not a `withdrawn` row.
- `ScreeningPolicyRead`: per phase `{id, decides}` or null; `reviewer_capable`; `can_remove_full_text`.
- `set`: lock the project `FOR UPDATE`, load, compare both expected ids (409 `SCREENING_POLICY_CHANGED`), then write one row per phase that changed. Changing a phase to `two_people` with fewer than two members who can screen: 409 `SCREENING_TOO_FEW_REVIEWERS`. `none` once a full-text answer or ruling exists: 409 `SCREENING_CONFIG_FROZEN`, message "Full text already has answers, so the step stays."
- `GET` and `PUT /projects/{id}/screening/policy`, both `ensure_project_manager`: only Settings reads it.

- [ ] Unit tests: `needed_since` for one, two, one-two, two-one, one-two-one and two-one-two, with the answer before, between and after each row, and exactly at a row's time.
- [ ] Integration tests: first save writes two rows; saving the same choice writes none; stale id; two managers at once (real sessions: one wins, one 409); too few reviewers; `none` refused after a full-text answer, allowed after that answer was withdrawn; reviewer, viewer and non-member 403; another project's rows never read.
- [ ] Implement; run both files and `check_layered_arch.py`, `check_api_response_envelope.py`, `check_scope_guards.py`; commit `feat(screening): set who decides`.

## Task 3: the derivation and the preview (c)

**Files:** modify `backend/app/services/screening_outcome.py`, `screening_review_service.py`, `screening_config_service.py`, `screening_settings.py`, `screening_policy_service.py`, `backend/app/repositories/screening_repository.py`, `duplicate_repository.py`; every caller of the old signature: `prisma_service.py`, `project_overview_service.py`, `reporting_methods_service.py`, `screening_ai_calibration.py`, `article_file_match_service.py`; `backend/app/seed_screening.py`; tests below, `helpers/screening_fixtures.py`, `fixtures/review_scope.py`, `test_duplicate_check.py`, `test_duplicate_verdicts.py`, and every file that `rg -l "set_reviewer_count|reviewer_count_of|derive_state|screening/config" backend/tests` finds (among them `test_screening_config*.py`, `_review*.py`, `_records*.py`, `_ai_visibility.py`, `_ai_decisions.py`, `_removal.py`, `test_seed_screening.py`).

**Produces:**

```python
def derive_state(phase: PhasePolicy, decisions: Sequence[CurrentDecision], ruling: CurrentRuling | None,
                 *, is_full_text: bool, has_full_text: bool) -> AssignmentState
# AssignmentState.phase: "pending" | "held" | "conflict" | "decided"   ("held" is produced from Task 5)
async def assignment_states(db, *, project_id, phase, policy: ProjectPolicy, assignment_ids=None)
async def included_article_ids(db, project_id, *, policy: ProjectPolicy | None = None)  # None: load it
def may_join(snapshot, reviewer_id: UUID) -> bool         # replaces the reviewer cap
def may_redecide(snapshot, policy: PhasePolicy, reviewer_id: UUID) -> bool
async def preview(self, project_id, change: ScreeningPolicyChange) -> ScreeningPolicyPreview
```

- **Rule 4.** A ruling wins, except Maybe with no full-text step: that is a conflict, whoever recorded it, and `arbitrate` refuses a new one, picked or typed (`SCREENING_DECISION_NOT_IN_PHASE`). Fewer answers than `needed_since(newest answer)`: pending. Title/abstract: all exclude, excluded (reasons may differ, as today); no exclude and a full-text step: kept, `maybe` if anybody said Maybe, else `include`; no exclude and no step: `include` if nobody said Maybe, else conflict; exclude against the rest: conflict. Full text: all include; all `not_retrieved`; all exclude with one reason; anything else conflict. All answers count, a former third one too. Kind: one answer `solo`, more `consensus`.
- **Who may still answer (rule 5).** A person without a counted answer may answer only while the derived phase is `pending` (`may_join`), in both phases; else 409 `SCREENING_REVIEWER_CAP`. Never compare the number of answers with the current choice: after one person decided and the choice became two people, a second answer would reopen the record, from somebody who has already seen the first.
- **One person who said Maybe with no full-text step** is a conflict they close by answering again: `may_redecide` = the current choice is one_person, exactly one counted answer, the caller's, and no ruling. `outcome_is_final` treats any single answer without a ruling as open, whatever the current choice.
- **Counted answers.** One SQL predicate, `counted_answer()` in `screening_repository.py` (not `withdrawn`, not named by a `withdraws_id`), used by `current_decisions`, `review_work` and `compare_fields`.
- **Rule 6.** For `full_text`, `assignment_states` returns only assignments whose article is kept at title/abstract. The full-text list, PDF matching (`full_text_identity_rows`) and `count_full_text_without_main` take their ids from it. `_sent_to_full_text` becomes `_answered_at_full_text`: an empty assignment blocks nothing. `refusing_work` in `duplicate_repository.py` changes the same way (a counted full-text answer or a ruling, not an assignment), with that line of ADR 0029; the verdict already holds the project `FOR UPDATE`, so no answer can slip in. A full-text answer or ruling locks the article's title/abstract assignment first, and title/abstract writers check for a full-text answer after taking the same lock.
- **Rule 7** then holds by construction: included at full text among kept records.
- **`preview`** (`POST /projects/{id}/screening/policy/preview`, manager) derives with `policy.changed(change, now)`, never with a second rule; `now` is the database's `clock_timestamp()`, as for answers. Per phase:
  - `decided_stay`: decided before and after. `reopen`: decided before, not after (turning the step off sends kept Maybes to Second look).
  - `stop_waiting`: when the change moves the phase from two people to one, every record that reads as waiting (`pending` or `held`) and has a counted answer, **whatever the answer and however many**.
  - `affected`: articles with an extraction run or instance (quality included) that enter or leave the included set, plus every `stop_waiting` record with such data in the phase that gives the included set after the change, whether or not it would enter. First 50 titles and the total.
  - **Blind:** so no figure or title depends on what a colleague said (a Maybe would not become final) or on whether they answered a record the caller answered.
- **Rule 10.** `set` recomputes `affected` under the lock with the same function; when it is above zero and `confirmed_affected` differs, 409 `SCREENING_CONFIRM_NEEDED` with that count in `details`.
- `ScreeningConfigRead` derives the two counts from the current choices. `ta_reviewer_count` of a row is the number of answers that decided it.

**Deleted:** `reviewer_count_of`, `_COUNT_KEY`, `_MIN_REVIEWERS`, `_MAX_REVIEWERS`; `ScreeningConfigService.set_config`, `ScreeningConfigUpdate`, `PUT .../screening/config`; `reviewer_count_locked`, `full_text_count_locked`; `project_has_decision`; `has_assignment` if nothing in `app/` calls it. The test helper `set_reviewer_count` becomes `set_policy(db, project_id, *, title_abstract, full_text="none")`, dated two hours back; `turn_full_text_off` uses it.

- [ ] `test_screening_outcome.py`, rewritten first: a table of **every ordered pair** of include, exclude, maybe (title/abstract, with and without a step) and of include, exclude with reason A, exclude with reason B, not_retrieved (full text), each with its expected phase and decision; every single answer; three answers; every ruling, Maybe with and without a step included. Then one-two-one and two-one-two over every single answer and pair: no decided record changes.
- [ ] Integration: the production fixture gives the same record rows, assignment reads, scope and Overview as constants captured **from today's code before the change**; preview equals result for every change between the six valid choices (`decided_stay`, `reopen` and the included set recounted after `set`; `stop_waiting` equals the answered records that waited before and take no second person after); the whole preview, and the 409 of `set`, are the same when a colleague's one answer is Include, Exclude or Maybe, with and without a full-text step; confirmation asked, refused with an old count, accepted; an empty full-text assignment stops counting when its title/abstract outcome goes, and returns with it; turning the step off and on with only empty assignments; an empty full-text assignment no longer refuses a duplicate verdict, an answered one does. **Both phases:** one person decides, the choice becomes two people, a second reviewer's answer is refused and the outcome and the included set do not change; a third reviewer is refused on a conflict.
- [ ] `test_screening_concurrency.py`, real sessions, both orders: a choice against an answer; a title/abstract change against a full-text answer (one is refused); a change to two people against a second reviewer's answer on a decided record (always refused).
- [ ] Seed: write choices through `ScreeningPolicyService.set`, and insert the seeded answers with a `created_at` one hour back, so that Task 5 does not hold them.
- [ ] Run the screening set, `uv run pytest tests/unit -q -k "screening or prisma or overview or reporting"`, `make lint-backend`, `python scripts/vulture_baseline.py`; commit `feat(screening): derive outcomes from the choices in force`.

## Task 4: every reader of "has begun" (d)

**Files:** modify `prisma_service.py`, `prisma_invariants.py`, `backend/app/schemas/prisma.py`, `external_selection_service.py`, `project_overview_service.py`, `project_overview_actions.py`, `reporting_methods_service.py`, `protocol_version_service.py`, `protocol_page_service.py`, `screening_repository.py`; tests `test_prisma_counts.py`, `test_prisma_external.py`, `test_prisma_screening_box.py`, `test_project_overview_service.py`, `test_project_overview_actions.py`, `test_article_scope_resolver.py`, `test_protocol_page_read.py`, `test_protocol_versions_api.py`, `test_reporting_methods.py`, `test_external_selection_service.py`.

| Reader | Before | After |
|---|---|---|
| Protocol page and versions, Methods eligibility sentence | `first_enrolled_at` | `screening_began_at` |
| Scope, Overview `screening_configured` | a count is set | `policy.configured` |
| PRISMA `screened` | assignments | records with an answer or a ruling |
| PRISMA `not_yet_screened` (new) | none | live assignments with neither, not selected elsewhere |
| PRISMA external box | selected, not enrolled | `unanswered_groups`: selected, no answer |
| PRISMA `other_removed` | total minus the rest | the same, and the number does not change |
| Overview `not_enrolled` | total minus enrolled minus external | `count_unenrolled`: no assignment, not removed, not selected |

- `identified_total` = duplicates removed + other removed + selected elsewhere + screened + not yet screened, in `prisma_invariants.py` too. A withdrawn only answer makes a record not yet screened again.
- Waiting, held and conflict records count alike in every figure, as pending and conflict do today.
- `ta_maybe` stays and counts kept Maybes; without a full-text step a Maybe, a ruling included, is in Second look, so it is 0.

**Deleted:** `first_enrolled_at`, `never_enrolled_groups`. `count_enrolled` stays for the enroll counts until `entry`.

- [ ] Tests first: the production fixture reads screened 2, not yet screened 10, and the same begin date as before; no choice and no assignment: PRISMA, scope, Overview and the protocol page equal constants captured before the change; enrolled with no choice and no answer: not begun; a choice with no assignment: begun; a selected record enrolled without an answer, then answered: moves from the external box to screened, and the identity holds at each step; `count_unenrolled` never counts a selected record twice.
- [ ] Implement; `rg "first_enrolled_at|never_enrolled_groups|reviewer_count_of" backend` finds nothing; run the files; commit `feat(screening): screening begins with a choice or an answer`.

## Task 5: undo and the hold (e)

**Files:** modify `screening_outcome.py`, `screening_review_service.py`, `screening_repository.py`, `screening_ai_service.py` (docstring of `Caller.seated`), `schemas/screening.py`, `schemas/common.py`, `endpoints/screening.py`; create `backend/tests/integration/test_screening_undo.py`; modify `test_screening_review.py`, `test_screening_calibration.py`, `test_screening_concurrency.py`, `helpers/screening_fixtures.py` (`add_decision` dates an answer `clock_timestamp()` less one hour by default, which keeps the order and settles it; tests that make a pair answer through the API and expect an outcome insert the first answers with it).

**Produces:**

```python
HOLD = timedelta(minutes=5)                      # screening_outcome.py
CurrentDecision.settled: bool                    # computed in SQL by current_decisions
def may_undo(snapshot: AssignmentSnapshot) -> bool
async def undo(self, project_id: UUID, reviewer_id: UUID, body: ScreeningUndo) -> ScreeningUndoResult
# ScreeningUndo: phase, decision_id; ScreeningUndoResult: assignment, undoable
# undoable: {decision_id, assignment_id} | None, also on ScreeningRecordsRead for its phase
# (null when that read has no phase)
```

- **Settled:** five minutes old by the database clock, or the same person has a later answer on **another** assignment of that project and phase. A later answer that was withdrawn still settles: a released record never goes back into the hold.
- **Held:** two or more counted answers, no ruling, one of them not settled. It has no outcome, and reads `awaiting_others` to everybody, an unseated reviewer included (never `awaiting_me`); `may_join` refuses a third person. Every reader already treats a state without an outcome as waiting; nothing else asks about the hold.
- **Undo** (`POST /projects/{id}/screening/undo`, `ensure_project_reviewer`): project for share, then the assignments in lock order. `decision_id` is **compared with the caller's own newest counted answer on a live record** of that phase (one on a removed duplicate or an article that left the project is passed over), never looked up, so a foreign id and an old one both answer 409 `SCREENING_NOT_LAST_ANSWER`. It appends a `withdrawn` row naming that answer, with no reason, note or AI flag. `undoable` is that answer when `may_undo`, else null.
- `may_undo`: no ruling, no full-text answer when at title/abstract, and either one counted answer or a held record. Else 409 `SCREENING_UNDO_CLOSED`, which is reachable only when the outcome or the difference already shows to that person.
- **Two accepted limits**, written in the docstring of `may_undo` and of the hold. One person's outcome shows to the team, so if it is withdrawn and two people decide by then, the second person may have seen the first answer. If a manager changes to one person during a hold, for at most five minutes the record reads decided when the colleague has not answered and waiting when they have: that they answered shows, what they said does not.
- A second answer in two-person mode without undo stays `SCREENING_DECISION_FINAL`, whether or not the colleague answered.
- **AI flag:** `Caller.seated` becomes "has ever answered this record", withdrawn answers included, in `decide`, `arbitrate` and `_read`.

- [ ] Tests first: answer, undo, the earlier answer counts again; two undos in a row, on one record and across two; the same undo sent twice; undo of a solo record sent to full text but unanswered there, then refused after a full-text answer, and refused after a ruling; an answer on a record since removed as a duplicate, or moved, is passed over and the one before it can be undone; undo by a person who lost the reviewer role 403; another project's decision id; a note on a withdrawn answer is still stored.
- [ ] **Blindness, as a table:** for each of decide again, undo, resolve, assignment read, records, PRISMA, Overview, scope, Methods, config, the preview and `PUT /policy` (its 409 and count included), the status code and body the first person gets are **equal** with and without the colleague's answer while the record is held, apart from ids and times, with the choice unchanged. The preview is compared for every change. PRISMA `screened` counts a record once however many answers it has.
- [ ] The hold ends at five minutes (4:59 and 5:01, by `created_at` at insert) and at each person's next answer; it needs both people settled; it does not start again when that next answer is undone; a held record stops the calibration prefix; an answer after undo keeps the AI flag; a third reviewer sees a held record as in review.
- [ ] Real sessions: undo against the colleague's answer, both orders; undo against the duplicate check.
- [ ] Implement; run the screening set and `check_scope_guards.py`; commit `feat(screening): undo an answer, and hold a pair's outcome`.

## Task 6: resolving by the pair (f)

**Files:** modify `screening_outcome.py`, `screening_review_service.py`, `screening_errors.py`, `schemas/common.py`, `schemas/screening.py`, `endpoints/screening.py`, `project_overview_service.py`, `project_overview_actions.py`, `schemas/project_overview.py`; tests `test_screening_arbitration.py`, `test_screening_arbitration_unit.py`, `test_screening_outcome.py`, `test_project_overview_actions.py`, `test_project_overview_service.py`.

- `reveals_peers` and `caller_status`: a conflict shows to an arbitrator **or a seated reviewer**. An unseated reviewer still reads waiting. Held shows to nobody.
- `may_rule(snapshot, phase, *, seated, is_arbitrator)`: seated or arbitrator, and in conflict, already ruled, or `not_retrieved` at full text. Same endpoint (`POST .../arbitration`); its gate becomes `ensure_project_reviewer`, and the service answers 403 to a caller who is neither. A held record answers `SCREENING_NOT_IN_CONFLICT`, as a waiting one does.
- The ruling stores who recorded it (`decided_by`, as today; `CurrentRuling` gains it, for Methods). `ruled_on_decision_ids` must still equal the counted answers, so an answer that moved is `SCREENING_STALE_DECISIONS`.
- `ScreeningAssignmentRead` gains `can_change` and `can_resolve`, computed by `may_redecide` and `may_rule`; the screen stops deriving both.
- The Overview offers "resolve" to anyone whose own figures hold a conflict, not to arbitrators only: `_phase_card` stops nulling `conflicts_for_you` for a plain reviewer, and its description changes.

**Deleted:** `ScreeningSelfArbitrationError`, `SCREENING_SELF_ARBITRATION`, their copy and the four tests that refuse a seated arbitrator (rewritten to accept).

- [ ] Tests first: either of the pair resolves with a colleague's answer, their own, or another; a manager and a consensus member who did not screen it; a third reviewer and a viewer 403; to a seated manager, the preview and `PUT /policy` answer the same whether the colleague is silent or disagrees on a record the manager answered; both of the pair at once (one wins, the other is stale or a second final answer, both rows kept); a new final answer after a final answer; refused while held and after a full-text answer; the peers' names and notes appear only on release; two plain reviewers each get the Overview's figure and action for their own conflict, a third gets neither.
- [ ] Implement; commit `feat(screening): the pair settles its own differences`.

## Task 7: extraction work after a duplicate check (ADR 0029)

The follow-up belongs here: it is the last writer that does not take the project row first. Reading the code shows runs are not enough: `HITLSessionService.open_or_resume` seeds instances before its run, and `EntryHierarchyService.create_entry` writes an instance with no run.

**Files:** modify `backend/app/services/article_read_service.py`, `run_lifecycle_service.py`, `current_run.py`, `hitl_session_service.py`, `entry_hierarchy_service.py`, `extraction_batch_dispatcher.py`, `schemas/common.py`, `docs/adr/0029-duplicates-removed-by-rule.md`; tests `test_screening_concurrency.py`, `test_run_lifecycle_service.py`, `test_hitl_session.py`, `test_extraction_batch_dispatcher.py`.

```python
async def hold_for_extraction(db, *, project_id: UUID, article_id: UUID) -> None
# settings_for_share, owned_article, then ArticleRemovedDuplicateError (an AppError, 409
# ARTICLE_REMOVED_DUPLICATE)
```

- It refuses only a removed duplicate with **no** run or instance, so older work on a merged record still opens. A missing or foreign article keeps each caller's error.
- Called first in `open_or_resume`, `create_run`, `create_entry`, and in both `CurrentRunResolver` creators **before** the advisory lock (project first, always). `reopen` needs nothing: its parent run already protects the record. Republish and AI landing write only where a run exists.
- `ExtractionBatchDispatcher._dispatch_one` catches the new class beside `NotFoundError` and skips the item (`NO_LONGER_AVAILABLE`, `discard_writes=True`). Uncaught, it would leave `advance` and stop the batch at that item every time.
- The ADR's "Bad: an extraction run or instance created after a check..." line becomes: safe both ways, and refused on a record the check just removed.

- [ ] Real sessions, both orders, for a session open, a direct run and a manual entry against the check; a removed record with an old run still opens; no deadlock with a template republish and a choice being set (extend `test_every_writer_at_once_ends_without_a_deadlock`).
- [ ] A batch whose first article is removed after it was created skips that item and dispatches the next.
- [ ] Run these files and the screening set; commit `fix(extraction): do not start work on a record a check just removed`.

## Task 8: Who decides, Methods and PRISMA on screen (g)

**Files:** create `frontend/components/screening/WhoDecides.tsx`, `frontend/hooks/screening/useScreeningPolicy.ts`, `frontend/hooks/screening/useUndoAnswer.ts` and their tests; modify `ScreeningSettings.tsx`, `ScreeningToolbarActions.tsx`, `ScreeningWorkspace.tsx`, `AssignmentView.tsx`, `ConflictRulingForm.tsx`, `ScreeningTab.tsx`, `components/prisma/PrismaCountsPanel.tsx`, `AiUseStatement.tsx`, `lib/screening/{errors,records,aiStatement}.ts`, `lib/reporting/{methodsText,flow}.ts`, `lib/copy/{screening,screeningAi,reporting,overview}.ts`, `components/overview/OverviewPhaseGroups.tsx`, `test/helpers/overviewFixtures.ts`, `OverviewCards.test.tsx`, `services/screeningService.ts`, `lib/query-keys/screening.ts`, `types/api/*` (generated); backend `reporting_methods_service.py`, `schemas/reporting_methods.py`; `frontend/e2e/flows/screening.ui.e2e.ts`, `frontend/e2e/_fixtures/{screening,fixture-ids}.ts`.

- **Who decides** replaces the two count groups inside `ScreeningSettings`; the exclusion reasons stay. One radio list per phase; guidance only under the chosen line, in the spec's words:
  - One person decides. Title/abstract: "Accepted by Cochrane, but finds fewer studies than two people." Full text: "Cochrane asks for two people."
  - Two people decide, without seeing each other's answers: "What Cochrane asks for at full text. Settle differences together."
  - Full text only: No full-text step.
- With no choice stored, one person is preselected in both phases and Save is on. With two or more members who can screen, the full-text group offers "Two people" in one click. "Two people" is disabled, with the reason, when fewer than two can screen; "No full-text step" when `can_remove_full_text` is false.
- A changed form asks for the preview: "312 decided records stay. 45 no longer wait for a second person. 3 go to Second look." (a zero is left out; "become final" would be false for a Maybe). Save waits for it. With `affected`, the titles and a dialog, "3 articles with extraction or quality data may enter or leave the included list. Their data stays.", then Save sends the count. A 409 reloads the choices or the preview and keeps the person's selection.
- **Undo last answer:** a text button in the toolbar, only while `undoable` is present; it opens the record again.
- **Second look:** `statusConflict` reads "Second look" in place of "Reviewers disagree"; it is the default view for anyone who has one. The Overview says the same: "{{n}} for a second look" and "Open Second look" replace its conflict words. `AssignmentView` reads `can_change` and `can_resolve`; when both hold (one person's Maybe) it offers the answer again. For a seated person the ruling form lists their own answer as "You" beside the colleague's and sends every id.
- **Methods** (rule 13), from new facts per phase: `decided_by_one`, `decided_by_two`, `waiting` (one number: no answer, waiting, held and second look together), `settled_by_pair`, `settled_by_other` (the ruling's `decided_by` is, or is not, one of those who answered), `choice_changes` (dates after the first). Sentences: "At title and abstract, one person decided {{n}} records and two people, without seeing each other's answers, decided {{m}}."; "{{n}} records still wait."; "Differences were settled by the two people themselves in {{a}} records and by another team member in {{b}}."; "Who decides was changed on {{dates}} (UTC)." Same for full text; singular forms; a sentence with only zeros is left out.
- **PRISMA:** a "Not yet screened" line in the panel and the diagram; the empty state shows only when screened and not yet screened are both 0.

**Deleted:** `ReviewForm`, `CountOptions`, `useSetScreeningConfig`, `setScreeningConfig` and their copy; `title_abstract_reviewers`, `full_text_reviewers`, `arbitrators` and `mReviewers*`, `mConflict*`; `methodLine` and `prismaMethod*` (they name an arbitrator, and Methods now says it); the "Maybe (not assessed)" line and its keys; the statement's `statementConflicts` is reworded to "Disagreements were settled by the reviewers or another team member."

- [ ] Backend Methods tests first: the figures equal a recount of the rows after one-two-one, a ruling by the pair and one by a manager; `waiting` does not move when a held record becomes a second look.
- [ ] Component tests: every state of the form (none stored, stored, too few people, step locked, preview pending and failed, confirmation, stale), keyboard use, no AI choice in the DOM; undo present, absent, refused; the pair's ruling form; Methods text for one, two, mixed and no records.
- [ ] `npm run generate:api-types`; run `npm run test:run -- screening prisma reporting`, `npm run typecheck`, `npm run lint`, both `npx knip` modes, `check_copy_keys.py`, `check_react_query_keys.py`; `/design-review` on Settings at 1440 and 390.
- [ ] E2E: the owner picks "Two people" at title/abstract and no full-text step; the fixture gains a fourth screened record, Delta, which B and C each answer **last**, so Alpha, Beta and Gamma are released by a later answer and Delta still reads waiting (no wait, and no re-dating: the trigger refuses it); then reviewer B, one of the pair, settles Beta. Delta is appended to `SCREENING_ARTICLES`, so the positions of the others hold; every total in the file's flows goes from four articles to five. The full-text step turns on through Who decides. `resetScreeningProject` deletes `screening_policies`; the AI flow sets its choice by `PUT .../policy`. Run `npm run test:e2e:local -- screening.ui` only against a stack that already serves this branch on the private database, else say that CI runs it.
- [ ] Commit `feat(screening): who decides, undo and second look on screen`.

## Task 9: docs

**Files:** `backend/AGENTS.md`, `docs/reference/extraction-hitl-architecture.md` (migration head only if the gate asks), the spec (section 5: the count keys go with `entry`), `scripts/fitness/check_retired_symbols.py` (`reviewer_count_of`, `first_enrolled_at`, `SCREENING_SELF_ARBITRATION`).

`backend/AGENTS.md`, one line each under Ownership guards: a choice is read through `load_policy` and written only by `ScreeningPolicyService.set`; "screening has begun" is `screening_began_at`; an answer that counts is `counted_answer`; `may_undo`, `may_redecide` and `may_rule` are the only change rules, `may_join` says who may still add an answer, and `held` is decided only in `derive_state`; undo compares the id with the caller's newest answer; the lock order; extraction work starts through `hold_for_extraction`. Correct the lines on `outcome_is_final`, the arbitration gate, the included set and the external box.

- [ ] Write; `bash scripts/docs/check-frontmatter.sh`; `make quality-scan`; check the migration number again; commit `docs(screening): who decides, undo and their guards`.
