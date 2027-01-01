---
status: shipped
last_reviewed: 2026-12-26
owner: '@raphaelfh'
shipped_on: 2026-12-26
---

# Mark as final and amendments (slice `final`) Implementation Plan

> **Archived: historical record, not the current state.** Shipped in #1169.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A manager marks the protocol as final, keeps editing, records later changes as an amendment with a reason, and may take the mark back before screening. Every member sees the state in the header. Search and screening read the final version through the facts.

**Architecture:** One insert-only table, `protocol_marks`, points at saved versions; it holds no protocol text. A pure module, `protocol_marks.py`, answers "is it final, since which version, what changed". The page read, the facts and `again_basis` all ask it. One service writes a mark under the project lock, after the version module has made the history end at the live text. The page draws only what the read's new `marks` key announces.

**Tech Stack:** FastAPI, Pydantic v2, SQLAlchemy 2 async, Alembic, Postgres (Supabase), Celery, React 19 + React Compiler, TanStack Query, react-hook-form, vitest, Playwright, pytest.

**Spec:** [`docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-12-24-protocol-ideation-design.md`](../../../specs/archive/2027-01-01-shipped-sweep/2026-12-24-protocol-ideation-design.md): 4.7 up to "never used", the Final row of 4.8, `final` and `?version=final` in section 5, "Marks" and roles in section 6, the `final` row of section 8. It is approved by the owner; do not reopen it. Word and the Export menu are the next slice.

## Global Constraints

- **Your seat.** Tasks 1-4: read `$WT/.claude/agents/ship-implementer-backend.md` first. Tasks 5-7: `$WT/.claude/agents/ship-implementer-frontend.md`, and load `frontend-ux`. Where a seat file and this plan differ, this plan wins.
- **Worktree.** `WT=/Users/agent/claude-remote/Apps/prumo/.claude/worktrees/protocol-final`, branch `feat/protocol-final`, cut from `dev` once `again` is on it. Absolute paths; run `pwd` first. Never push. Code facts below are of commit 3befb5c0 of `feat/protocol-again`: find the symbol, not the line.
- **Red first:** every named test is written and seen failing before its implementation step, unless the step says it passes at once.
- **Database.** This slice has a migration, so it uses its own copied database (for example `prumo_final_test`), made by the controller with `alembic upgrade head` or as a TEMPLATE copy, never from a dump (the privilege manifest is regenerated on it), and named in this worktree's `backend/.env`. If that database is the shared one, or is missing, report `blocked`. Never `make db-fresh`, `make reset-db`, `supabase db reset`, `alembic stamp`. No AI model is called.
- English only. Ruff line length 100, Python 3.11 syntax. `npx --no-install`. Never print a `.env`.
- **Layers and locks:** endpoint → service → repository → model. One ownership predicate per read or write, and typed `ApiResponse` envelopes. Services `flush()`; the endpoint commits once. Request models `extra="forbid"`, `hide_input_in_errors=True`. The project row is locked first (`ProjectRepository.lock_for_update`), and everything a decision rests on is read after it. `protocol_marks.py` and `protocol_mark_service.py` never call `snapshot_of` and never read `projects` columns: they take `live_state(...)`. So they pass `check_protocol_boundary.py` without being added to its list; do not add them.
- `frontend/types/api/{openapi.json,schema.d.ts}` are generated (`npm run generate:api-types`) in each task that changes a schema. A new response key uses `default_factory`, so its generated type is optional.
- React Compiler: no `try/finally` in a hook or component, no `form.watch()`, no ref read or written during render. Copy goes through `t(ns, key)` and is used word for word.
- **Words.** The interface never says "approved", "validated" or "locked". Minimal colour: the mark is plain text, with no badge, no green and no lock icon.
- Before each commit. Backend: `cd "$WT/backend" && uv run ruff check --fix . && uv run ruff format .`, then `check_scope_guards.py`, `check_layered_arch.py`, `check_protocol_boundary.py`, and `scripts/vulture_baseline.py`. Frontend: `npm run typecheck && npm run lint && npm run deadcode && npm run deadcode:production`. Single scripts: `uv --directory backend run python ../scripts/fitness/check_<name>.py`.
- **Not ours:** `sidebarConfig.ts`, `ImportMenu.tsx`, `AppShell`, `Topbar`, `docs/ROADMAP.md`, Word, the Export menu. Commit messages end with the attribution line of the session that commits.

## The table

`protocol_marks`, one row per step, never changed:

| Column | Holds |
|---|---|
| `id`, `project_id` | FK `projects` ON DELETE CASCADE |
| `number` | 1, 2, 3… over **all** marks of the project, unique with `project_id`. It is "the last mark the person saw" |
| `kind` | `final`, `amendment`, `withdrawn` |
| `version` | the version marked; for `withdrawn`, the version of the mark taken back. FK `(project_id, version)` → `protocol_versions (project_id, number)` ON DELETE CASCADE |
| `reason` | an amendment's reason, 1 to 2,000 characters; null when not given, and for the other kinds |
| `author_id` | NOT NULL, FK `profiles` ON DELETE RESTRICT as in `protocol_versions` (SET NULL would be an update), indexed |
| `screening_begun` | whether screening had begun, read under the lock |
| `open_fields` | `text[]`, the keys of the needed fields still short at that moment, registration included; empty for `withdrawn` |
| `created_at` | `clock_timestamp()` |

- **Checks:** kind; `number >= 1`; number 1 is `final`; a reason only on an amendment and of 1 to 2,000 characters; `withdrawn` has no open fields and `screening_begun` false.
- **Insert-only for every role.** The trigger function is its own, `refuse_protocol_mark_change()`, shaped as `refuse_protocol_version_change()` of 0105: it lets a DELETE through only when the project is gone. The shared function of 0081 exempts the table owner, which is the backend's role.
- **Amendment number** is not stored: the mark's number minus that of the last `final` mark. A withdrawal is only possible with no amendment, so nothing comes between them.
- **`screening_begun` is stored**, not derived. The date screening began is computed from the stored choices and answers. An answer withdrawn later still counts, but deleting a record deletes its answers, so the date can move or go, and the mark would then change what it says. What was true when the mark was made is a fact of the mark. Whether a mark may be withdrawn **now** is always computed.

**The migration number.** 0113, on `0112_search_strategies` (the search session's slice `builder`, agreed 2026-12-26; not on dev yet when this was written). Until that slice is on `dev`, `down_revision` is `0111_screening_policies`; it moves to 0112 when `dev` is merged in. A renumber touches four places, all in Task 1: the file name, `revision` and `down_revision` in it, `expected_head` in `test_migration_roundtrip.py`, and the name of the new round-trip test. Everywhere else this plan and the code name the table. Merge `dev` and run `uv run alembic heads` first, again before the PR; two heads mean renumber, never a merge revision.

## What each step does

One route, `POST /api/v1/projects/{project_id}/protocol/marks`, for managers (`require_project_manager`), 30 a minute as the other writes. The body names what the person saw: `{"kind": "final", "base_version": 14, "last_mark": null, "reason": null}`. It answers with the page's read (`ProtocolRead`). Under the project lock, in this order:

1. **The same request again.** The last mark has number `last_mark + 1` (1 when null), the same kind, author, reason, and, except for `withdrawn`, `version == base_version`: answer 200 with the read, add nothing.
2. **Compare.** `base_version` equals `live_state(...).base_version`, and `last_mark` equals the last mark's number or both are null. Else 409 `PROTOCOL_CHANGED`.
3. **Allowed?** By the table. Else 409 with its code.
4. **The version.** For `final` and `amendment`, the version module makes the history end at the live text: a starting point when there is no version, an `external` version when the row was changed outside. The number it returns equals `base_version`. A withdrawal records no version.
5. **Insert** the mark, with `screening_begun` and `open_fields` read under the same lock.

| Step | Allowed when | Else |
|---|---|---|
| `final` | the protocol is not empty and is not final now (never marked, or withdrawn) | `PROTOCOL_MARK_NOT_POSSIBLE` |
| `amendment` | it is final now and at least one change counts | `PROTOCOL_MARK_NOT_POSSIBLE` |
| `withdrawn` | it is final now with no amendment, and `screening_began_at(db, project_id)` is null | screening: `SCREENING_BEGUN`; otherwise `PROTOCOL_MARK_NOT_POSSIBLE` |

- **A screening that begins meanwhile.** A stored choice takes the project row `FOR UPDATE` and an answer takes it `FOR SHARE`, so both wait for the mark, or the mark waits for them and then reads them. Two people: the second waits for the lock, then finds a newer mark or version: `PROTOCOL_CHANGED`.
- 422: an unknown key or kind, a reason with another kind than `amendment`, over 2,000 characters, or with NUL. A blank reason is stored as null. 403: reviewer, outsider and missing project, one answer.

## What counts as a change

`changes_since` compares the snapshot of the version last marked (final or amendment) with the live row, field by field with `changed_keys`, and drops the fields of section `registration` and of kind `switch`. "N changes" is N fields; study designs are one. Nothing is stored, so nothing goes stale. The header, the facts, the amend dialog and the server's own "nothing to amend" all use this one list.

| What happens after a mark | The count | An amendment |
|---|---|---|
| A save, by a person, a connected agent, or "Draft the empty fields" | each field that now differs | shows those fields |
| A field edited and then put back, or a restore to the marked text | back to 0 | none to record |
| A restore to another version | the fields that differ from the marked text | shows them |
| A change outside the versions | counted at once | the `external` version is recorded first, and the amendment marks it |
| Registration fields, the AI switch | 0; a version is made as today | never shown |
| Confirm on the review type | 0: no text changes | none |
| "Try another question" | cannot happen: refused while final | – |
| Unsaved edits in a browser | 0 | the dialog says they are not covered |

## "Not final" in `again`

One check in `again_basis`, after `SCREENING_BEGUN` and before `live_state`: if the project is final now, `PROTOCOL_FINAL`. The state read, the start, the run before its call and the write under the lock already ask that function, so all four stop. A redraw that is running when the mark lands writes nothing and says why; one that writes first makes the mark's `base_version` old. A withdrawal brings the offer back; an amendment does not. Ordinary drafts still fill empty fields while final, and count as changes: final stops no other module and no other write.

## What announces what

| On the page | Only when | Previous API |
|---|---|---|
| The label, "N changes since" | `read.marks.final` is an object | key absent: nothing |
| **Mark as final** | `read.marks` is an object, `can_edit`, not final, not empty | nothing |
| **Record amendment**, **Withdraw** | final and changes, `can_edit`; `read.marks.can_withdraw` | nothing |
| Marks in the versions list | the list's `marks` is not empty | absent: none |

- **Old tab, new API:** it ignores the new keys and still saves. It offers "Try another question" until its next read, and the server refuses. Its `t()` gives an empty string for a code it does not know, so that tab shows the ended draft without a reason until it is reloaded. Task 4 ends that for later codes.
- **Previous worker, new API**, in the minutes of a deploy: it does not know "final" and could write a redraw over a protocol marked in those minutes. That is one version, counted as changes and restorable. Accepted.
- **Rolling back** loses the marks: say so to the owner first. Stop web and worker; run the downgrade with the **new** image, one step (it also rewrites the one draft code the previous image cannot read); then roll web and worker back. The previous image does not start over a revision it does not know. The versions recorded for a mark stay; they are ordinary versions.

## Review Focus

1. **Two managers press at once, or one marks while the other saves** → one mark, on the text its author saw; the other is refused and shown the new state. Tests: Task 2, on two real sessions.
2. **Screening begins while a withdrawal is on its way** → refused, or the mark was gone first; never both. Tests: Task 2.
3. **A project with text and no version, or a row changed outside** → the version is recorded before the mark, and the mark names the text that was on screen. Tests: Task 2.
4. **A redraw that is running when the protocol is marked** → nothing is written. Tests: Task 4.
5. **A count that includes a registration field, or misses study designs** → an amendment of nothing, or a change nobody is told about. Tests: Task 2.

## Rulings

Made while planning. "Behaviour" marks what a person could notice.

| # | Ruling | Why | Cost if wrong |
|---|---|---|---|
| R1 | One route with a `kind`. The request carries `base_version`, not `version` | `version` is null before the first version and old after an outside change; `base_version` is the number the text on screen has or will get, and restore already compares it | One field |
| R2 | **Behaviour.** Offered when the protocol is not empty, also with no saved version | Older projects have text and no version; the spec gives them a starting point first | One condition |
| R3 | `screening_begun` is stored; the right to withdraw is computed | See "The table" | One column |
| R4 | **Behaviour.** Withdraw is allowed with changes since, and marking again after it. It follows screening as it stands: a withdrawn answer still counts as begun; only when the answered records were deleted and no choice is stored is it possible again | The spec names two conditions only, and the product has one definition of "begun" | One condition |
| R5 | **Behaviour.** An amendment with no counted change is refused | It would list nothing | One condition |
| R6 | **Behaviour.** An amendment covers everything since the last mark; none can be left out | Leaving a change out would hide it | A field list in the body and the table |
| R7 | **Behaviour.** An amendment cannot be withdrawn or reworded | Spec: withdraw is for no amendment. The confirm step says so | A new kind |
| R8 | **Behaviour.** The facts carry the project's present mark, also when an older version is read | "Is this project final" is not a property of the text read | One argument |
| R9 | **Behaviour.** `?version=final` after an amendment gives the amendment's version | It is the plan now in force | One query |
| R10 | **Behaviour.** The label's date is written as the rest of the page writes dates ("Dec 24, 2026"), in the reader's time zone | One date format; the spec's is an example | One formatter |
| R11 | **Behaviour.** While a field waits for a choice between two texts, the three buttons are off, as Save is | The page's base is not settled | One condition |
| R12 | **Behaviour.** The same request again (same author, kind, reason and text, one mark later) answers 200. Beyond the spec, which refuses an old mark | After a lost answer the page would say "nothing was recorded", which is false | One condition removed |

## File Structure

| File | Holds |
|---|---|
| `backend/app/models/protocol_mark.py`, `backend/alembic/versions/0113_protocol_marks.py` (new) | the table |
| `backend/app/services/protocol_marks.py` (new) | the rule and its reads: `Standing`, `changes_since`. Imported by the page, the facts and `again`; imports none of them |
| `backend/app/{services/protocol_mark_service,repositories/protocol_mark_repository,schemas/protocol_mark}.py` (new) | the write under the lock; its queries; its shapes |
| `frontend/components/protocol/final/{useFinalActions,MarkFinalDialog,WithdrawDialog,AmendDialog}.tsx` (new) | header parts and dialogs, so `ProtocolHeaderActions.tsx` only places them |

---

### Task 1: The table

**Files:**
- Create: `backend/alembic/versions/0113_protocol_marks.py`, `backend/app/models/protocol_mark.py`, `backend/tests/integration/test_protocol_marks_table.py`
- Modify: `backend/app/models/__init__.py`, `backend/app/infrastructure/privileges/manifest.json` (regenerated), `backend/tests/integration/test_migration_roundtrip.py`

**Rules:**
- Columns, checks and trigger as in "The table" above; pattern: 0105. `SET LOCAL lock_timeout = '10s'` first, in both directions. RLS on, with the `deny_all` policy; REVOKE ALL on the table from `anon` and `authenticated`; REVOKE EXECUTE on the function from PUBLIC, `anon` and `authenticated`. Short CHECK names, the same in the model.
- The downgrade turns `error_code = 'PROTOCOL_FINAL'` (Task 4) in `protocol_drafts` into `'STOPPED'`, since the previous image cannot read it, as 0110 does for its own; then it drops the table and the function. Its docstring says the marks are lost.
- `uv run python -m app.infrastructure.privileges regenerate`; the diff adds one table with empty grants and one function, nothing else.

- [ ] **Step 1: Write the failing tests**

```python
# test_protocol_marks_table.py  (raw SQL, own project)
async def test_a_mark_cannot_be_changed_or_deleted(statement)    # update, delete: 42501, as the backend's own role
async def test_deleting_the_project_takes_its_marks()            # project_delete_service.delete_project_row
async def test_one_number_once_per_project()                     # unique; the same number in another project passes
async def test_a_mark_needs_a_version_of_its_own_project()       # missing number, another project's number: FK
async def test_what_the_table_refuses(row, constraint)           # parametrized, each by its CHECK name:
    # unknown kind; number 0; number 1 not final; reason on final; reason ''; 2,001 characters; withdrawn with open fields; withdrawn with screening_begun
async def test_nobody_but_the_backend_reads_it(role)             # anon, authenticated: permission denied
# test_migration_roundtrip.py: expected_head moves
async def test_0113_protocol_marks_roundtrip()
    # up: table, function, policy, index; down: none left, versions untouched, a PROTOCOL_FINAL draft reads STOPPED, other codes stay; up again
```

- [ ] **Step 2: Run** `cd "$WT/backend" && uv run pytest tests/integration/test_protocol_marks_table.py tests/integration/test_migration_roundtrip.py tests/integration/test_privilege_manifest.py -q`. Expected: FAIL on the missing table; after the implementation, PASS.
- [ ] **Step 3: Implement**, run `uv run alembic upgrade head` on this worktree's own database, then `uv run alembic check` (zero) and the gates. **Commit** `feat(protocol): a table for the marks final, amendment and withdrawn`

### Task 2: Mark, amend, withdraw, and the page's read

**Files:**
- Create: `backend/app/repositories/protocol_mark_repository.py`, `backend/app/services/{protocol_marks,protocol_mark_service}.py`, `backend/app/schemas/protocol_mark.py`, `backend/tests/unit/test_protocol_marks.py`, `backend/tests/integration/{test_protocol_mark_service,test_protocol_marks_api}.py`
- Modify: `protocol_version_service.py`, `protocol_page_service.py`, `schemas/protocol.py`, `schemas/common.py` (`ApiErrorCode`: `PROTOCOL_CHANGED`, `PROTOCOL_MARK_NOT_POSSIBLE`), `api/v1/endpoints/project_protocol.py`, `tests/unit/test_project_protocol_endpoint_unit.py`, generated API types

**Interfaces:**

```python
# services/protocol_marks.py
@dataclass(frozen=True, slots=True)
class Standing:
    last: ProtocolMark | None        # the newest mark of any kind
    final: ProtocolMark | None       # the mark in force; None when never marked or withdrawn
    amendment: int | None            # 1 for the first amendment; None for the first mark
    marked: Mapping[str, Any] | None # the snapshot of final.version

def standing_of(marks: Sequence[ProtocolMark], marked: Mapping[str, Any] | None) -> Standing
async def standing(db: AsyncSession, project_id: UUID) -> Standing
def changes_since(marked: Mapping[str, Any], live: Mapping[str, Any]) -> list[str]      # registry order

# services/protocol_version_service.py
async def record_state(db: AsyncSession, project: Project, latest: ProtocolVersion | None, live: dict[str, Any]) -> int
    """Records the starting point or an outside change alone, through ``_keep_the_state_before``.
    The caller holds the project lock. Returns the number the history ends at."""

# services/protocol_mark_service.py
async def mark_protocol(db, project_id: UUID, *, author_id: UUID, body: ProtocolMarkRequest) -> None

# schemas/protocol_mark.py
class ProtocolFinalMark(BaseModel):   # changed: the fields that count, in registry order
    version: int; date: datetime; amendment: int | None; changed: list[str]; screening_begun: bool
class ProtocolMarks(BaseModel):       # last: sent back as last_mark
    last: int | None; final: ProtocolFinalMark | None; can_withdraw: bool
# schemas/protocol.py, ProtocolRead
marks: ProtocolMarks | None          # default_factory None in the type only; this API always sends it
```

**Rules:**
- The order and the refusals of "What each step does" above are the contract. Only the comparison comes before "allowed?", so a person who saw an old state is told that, not that the step is impossible.
- `read_protocol` reads the marks **before** `live_state`: a mark that lands between the two reads is then missing for one read, and never paired with an older text. `can_withdraw` is about the project, not the caller; the page also asks `can_edit`.
- `open_fields` comes from `protocol_needs` over the live values, with `review_type_chosen` of the history. Recording a starting point does not choose the review type.
- `standing` reads the marked version through `owned_protocol_version`, the one guard for a version by number; the mark repository has no query on versions.
- A 409 has the code and no `details`. No log line has the reason; ids, kind and numbers only.

- [ ] **Step 1: Write the failing tests**

```python
# test_protocol_marks.py
def test_the_standing(kinds, final_number, amendment)            # none; final; final+2 amendments: 2; withdrawn: None; final, withdrawn, final, amendment: 1
def test_what_counts_as_a_change(field, counts)                  # every registry field: registration and the switch no, all others yes
def test_the_same_text_in_another_form_is_no_change()            # null and '' as changed_keys has it; order of keys
# test_protocol_mark_service.py
async def test_marking_a_saved_protocol()                        # number 1, version == latest, no new version, open fields named
async def test_marking_with_no_version_records_the_starting_point()   # baseline v1, then the mark on 1
async def test_an_outside_change_is_recorded_first(step)         # final, amendment: external n+1, then the mark on it
async def test_marking_does_not_choose_the_review_type()         # review_type stays in open_fields, and missing on the read
async def test_the_mark_says_whether_screening_had_begun(began)  # none; stored choice; one answer. On final and amendment
async def test_the_mark_keeps_what_it_said()                     # the only answered record is deleted later: still true
async def test_an_amendment_marks_the_live_text(reason)          # text kept; '' and spaces: null; numbers 1 then 2
async def test_the_count(change, expected)                       # one case per row of "What counts as a change"
async def test_nothing_to_amend_is_refused(change)               # none; registration only; the switch only; put back
async def test_withdraw_and_mark_again()                         # with changes since too (R4); three rows, numbers 1 2 3
async def test_not_possible(step, state)                         # empty protocol; final twice; amend or withdraw when not final; withdraw after an amendment
async def test_withdraw_after_screening_began_is_refused(began)  # choice, answer, answer withdrawn since: SCREENING_BEGUN
async def test_an_old_version_or_an_old_mark_is_refused(step)    # PROTOCOL_CHANGED, also where the step is impossible too
async def test_the_same_request_again_adds_nothing(step)         # same read, one row; by another manager: PROTOCOL_CHANGED
async def test_a_refused_step_records_no_version()               # outside change plus old last_mark: still no external
# two real sessions, tests/integration/helpers/committed_project.py
async def test_two_managers_mark_at_once_one_wins()
async def test_a_save_and_a_mark_at_once()                       # the save first: PROTOCOL_CHANGED; the mark first: one change
async def test_screening_waits_for_a_withdrawal(what)            # choice, answer: after the commit; the other order: SCREENING_BEGUN
# tests/unit/test_project_protocol_endpoint_unit.py  (the handler through __wrapped__)
async def test_a_mark_passes_the_caller_and_the_body_and_commits_once()    # returns the page's read
async def test_a_refused_mark_is_not_committed()                 # the 409 goes through
# test_protocol_marks_api.py
async def test_a_manager_marks_and_gets_the_page()               # 200; marks.last 1, final.changed []
async def test_can_withdraw_on_the_read(state, expected)         # final: true; never marked, withdrawn, amended, screening begun (choice, answer): false
async def test_a_reviewer_reads_the_mark_and_cannot_make_one()   # GET has marks; POST 403
async def test_an_outsider_and_a_missing_project_are_one_answer()   # 403; not signed in: 401, nothing stored
async def test_what_the_request_refuses(body)                    # 422: reason with final, 2,001, NUL, unknown key, unknown kind; the reason is in no log line and no error
```

- [ ] **Step 2: Run** `uv run pytest tests/unit/test_protocol_marks.py tests/unit/test_project_protocol_endpoint_unit.py tests/integration/test_protocol_mark_service.py tests/integration/test_protocol_marks_api.py -q`, then `-k protocol` over both folders. Expected: FAIL, then PASS.
- [ ] **Step 3: Implement**, generate the API types, run the gates. `versioned_write` keeps calling `_keep_the_state_before`; `record_state` is the only other caller. **Commit** `feat(protocol): mark as final, record an amendment, withdraw`

### Task 3: The final version for search and screening, and marks among the versions

**Files:**
- Modify: `backend/app/services/protocol_facts_service.py`, `backend/app/schemas/protocol_facts.py`, `backend/app/api/v1/endpoints/project_protocol.py`, `backend/app/services/protocol_marks.py`, `backend/app/services/protocol_version_service.py` and `backend/app/repositories/protocol_version_repository.py` (`members_among`), `backend/app/schemas/protocol.py`, `backend/app/schemas/protocol_mark.py`, `docs/reference/protocol-facts.md`, generated API types
- Test: `tests/unit/test_protocol_facts.py`, `tests/integration/test_protocol_facts_api.py`, `tests/integration/test_protocol_versions_api.py`, `tests/unit/test_project_protocol_endpoint_unit.py` (it patches `list_versions`)

**Interfaces:**

```python
# schemas/protocol_facts.py (frozen)
class ProtocolFinal(BaseModel):
    version: int
    date: datetime
    amendment: int | None        # null for the first mark
    changed_since: int           # fields of the live text that differ, registration and the AI switch left out
# ProtocolFacts.final: ProtocolFinal | None     replaces the "always null" field

# services/protocol_facts_service.py
async def protocol_facts(db, project_id, at: int | Literal["final"] | None = None) -> ProtocolFacts
def facts_of(..., final: ProtocolFinal | None = None) -> ProtocolFacts      # counts_of passes nothing

# services/protocol_marks.py
async def versions_with_marks(db, project_id: UUID, *, before: int | None, limit: int) -> ProtocolVersionPage

# schemas/protocol_mark.py
class ProtocolMarkRead(BaseModel):
    number: int; kind: Literal["final", "amendment", "withdrawn"]; amendment: int | None; version: int
    reason: str | None; author_name: str | None; author_is_member: bool
    screening_begun: bool; open_fields: list[str]; created_at: datetime
# ProtocolVersionPage.marks: list[ProtocolMarkRead]     # default_factory list; oldest first; only of the versions on the page
```

**Rules:**
- `at="final"` reads the version of the mark in force (R9) with everything that follows from reading that number. Nothing final (never marked, or withdrawn): `NotFoundError`, a 404 as an unknown version. It never falls back to the live text.
- `final` is the project's present mark on every read (R8). It is read before the text, as on the page.
- The query `version` takes an integer in today's range or the word `final`; `Final`, `x`, `0`, `-1` and an empty value stay 422. Move `"final"` out of the parametrized 422 case in `test_protocol_facts_api.py`, and change the two tests that pin `final` as always null.
- `counts_of` and `project_setup_readiness` do not change what they return.
- The route calls `versions_with_marks`, which adds the marks to what `list_versions` returns. It lives in `protocol_marks.py`, because that module already imports the version module and the reverse would be a cycle.
- **Who is still a member.** Today's `authors_in_project` selects from `protocol_versions`, so it would report a manager who only marked as having left. Replace it by `members_among(project_id, ids)`: `profiles.id` in the given ids and `public.is_project_member(project_id, id)`. Versions and marks both use it; one call for the marks of a page, not one per row.
- `protocol-facts.md`: `at="final"` and `?version=final`; the 404 and what a caller does then (it says that nothing is final and lets the person choose; it does not read the live text silently); what `final` holds, what counts in `changed_since`; and that a caller that stores a result keeps `final.version`, which is always exact. "Final" blocks no module.

- [ ] **Step 1: Write the failing tests**

```python
# test_protocol_facts.py
def test_final_is_null_until_marked_and_then_as_given()
# test_protocol_facts_api.py
async def test_the_live_facts_name_the_final_version()           # version, date, amendment null, changed_since 0; 2 after a save of two fields, a registration field and the switch
async def test_version_final_reads_the_marked_text()             # after later saves: the marked criteria and its criteria_hash
async def test_version_final_after_an_amendment()                # the amendment's version, amendment 1
async def test_version_final_when_nothing_is_final(state)        # never saved, never marked, withdrawn: 404
async def test_an_older_version_still_says_what_is_final_now()
async def test_a_reviewer_reads_the_final_version()              # 200; outsider 403
async def test_what_version_refuses(value)                       # 'x', 'Final', 0, -1, '': 422
# the versions list
async def test_marks_come_with_the_versions_of_their_page()      # 2 pages: each mark once; withdrawn under its version; none of another project
async def test_a_mark_names_its_author_and_says_who_left()       # a member who wrote no version: still a member; one who left: not
```

- [ ] **Step 2: Run** the three files. Expected: FAIL, then PASS.
- [ ] **Step 3: Implement**, generate the API types, run the gates and `bash scripts/docs/check-frontmatter.sh`. **Commit** `feat(protocol): search and screening can read the final version`

### Task 4: "Try another question" stops when final

**Files:**
- Modify: `backend/app/services/protocol_marks.py` (`is_final`), `backend/app/services/protocol_draft_again.py` (`RefusedAgain`, one check), `protocol_draft_service.py` (`_REFUSED_AGAIN`), `schemas/protocol_draft.py` (`DraftErrorCode`), `schemas/common.py` (`ApiErrorCode`), `api/v1/endpoints/protocol_draft.py` (the 409 text), `frontend/hooks/protocol/useProtocolDraft.ts` (`REFUSED_AGAIN`), `frontend/components/protocol/draftCopy.ts` (`AGAIN`), `frontend/lib/copy/protocolAgain.ts`, generated API types
- Test: `test_protocol_draft_again.py`, `test_protocol_draft_{start,runner}.py`, `frontend/test/hooks/useProtocolDraft.test.tsx`, `frontend/components/protocol/__tests__/ProtocolNotices.draft.test.tsx`

**Rules:**
- The code is `PROTOCOL_FINAL`. The check stands after `SCREENING_BEGUN` and before `live_state`, in `again_basis` and nowhere else. The server's message: "The protocol is marked as final."
- The page's sentence, key `failedFinal`, beside the three others: `The protocol was marked as final, so nothing was replaced.`
- `failureSentence` gives an empty sentence for a code it does not know. From now on such a code reads `draftFailed`, so the next new code is never silent in an old tab.

- [ ] **Step 1: Write the failing tests**

```python
# test_protocol_draft_again.py: test_not_offered gains
    # final, amended: PROTOCOL_FINAL; final and screening begun: SCREENING_BEGUN
async def test_a_withdrawal_brings_the_offer_back()
# test_protocol_draft_start.py: test_a_refused_start_stores_nothing_and_takes_no_use gains the code
async def test_an_ordinary_draft_still_fills_empty_fields_when_final()
# test_protocol_draft_runner.py
async def test_marked_final_before_the_call_makes_no_call()      # the draft use is given back, as for the other codes
async def test_marked_final_while_the_redraw_runs_writes_nothing()    # two sessions; error_code PROTOCOL_FINAL, no version
```

```tsx
// both frontend files: the parametrized cases gain
['PROTOCOL_FINAL', 'The protocol was marked as final, so nothing was replaced.'],
// ProtocolNotices.draft.test.tsx
it('a code this page does not know still says that the draft failed')
```

- [ ] **Step 2: Run** the five files (`uv run pytest …`, `npm run test:run -- <file>`). Expected: FAIL, then PASS.
- [ ] **Step 3: Implement**, generate the API types, run both sets of gates. **Commit** `feat(protocol): no other question once the protocol is final`

### Task 5: The header, marking and withdrawing

**Files:**
- Create: `frontend/lib/copy/protocolFinal.ts`, `frontend/components/protocol/final/{useFinalActions,MarkFinalDialog,WithdrawDialog}.tsx`, `frontend/components/protocol/__tests__/ProtocolFinal.test.tsx`
- Modify: `frontend/lib/copy/index.ts`, `frontend/hooks/protocol/useProtocolDocument.ts` (one operation), the file of `restoreProtocolVersion` (one request), `ProtocolHeaderActions.tsx`, `frontend/hooks/protocol/headerFocus.ts`, `frontend/test/helpers/protocolFixtures.ts` (`marks` in `protocolRead`, a marks route in `createProtocolServer` by the server's own rule, `previousRead` without the key), `frontend/test/hooks/useProtocolDocument.test.tsx`, `TryAnother.test.tsx` (of `again`)

**Copy** (`protocolFinal`):

```ts
label: 'Final · v{{n}} · {{date}}', amended: 'Amendment {{a}} · v{{n}}',
changedOne: '1 change since', changedMany: '{{n}} changes since',
markButton: 'Mark as final', markOpen: 'Mark as final with {{n}} open',
markTitle: 'Mark the protocol as final',
keepEditing: 'You can keep editing. Later changes are listed as amendments.',
openTitle: 'Still open', nothingOpen: 'No field of the protocol is open.',
registration: 'Registration fields still open ({{n}})',
goToField: 'Go to field',
unsaved: 'You have unsaved edits. This covers the saved text, not those edits.',
begunNow: 'Screening has already begun. The record will say so.',
withdrawButton: 'Withdraw final mark',
withdrawTitle: 'Withdraw the final mark?',
withdrawBody: 'The protocol goes back to not final. The withdrawal is recorded and stays in the versions. The text does not change.',
withdrawConfirm: 'Withdraw',
marked: 'The protocol is marked as final.', withdrawn: 'The final mark was withdrawn.',
changed: 'Someone changed the protocol or its mark meanwhile, so nothing was recorded. The page now shows the latest.',
begun: 'Screening has begun, so the mark stays.',
notPossible: 'This is no longer possible. The page now shows the latest.',
reloadFailed: 'Nothing was recorded, and the latest protocol could not be loaded. Reload the page.',
failed: 'Could not record this. Try again.',
```

**Interfaces:**

```ts
// useProtocolDocument
type MarkOutcome = 'marked' | 'refused' | 'failed' | 'busy';
mark(step: {kind: 'final' | 'amendment' | 'withdrawn'; reason?: string}, seen: {base: number; last: number | null}): Promise<MarkOutcome>
// final/useFinalActions.tsx
useFinalActions(doc, {goTo, unsaved}): {foldable: Foldable[]; menu: HeaderAction[]; dialogs: ReactNode}
```

**Rules:**
- **The operation** is built as `restore` is: inside `exclusive`; success → `land(read, {})`, so unsaved edits stay; a 409 → `reload(asked)`, then the sentence of its code, or `reloadFailed`; anything else → `failed`, and the dialog stays open with its state. An open dialog is drawn from the ledger's read and follows it; `seen` is the read it was drawn from at the click, as `shownBase` is for a restore, so a read that lands between the click and the request is refused, not marked unseen. `exclusive` and its failure words gain one entry.
- **The draft state follows the mark.** After every success and every 409, whether or not the reload worked, the operation invalidates `protocolKeys.draft(projectId)`: `again` depends on the mark, and nothing else refetches it, since a mark usually adds no version. Not in `invalidateProtocol`, which every save calls.
- **The label** is plain text for everybody, in the tone of the total of missing fields, before **Versions**. With changes it reads "Final · v14 · Dec 24, 2026 · 2 changes since". Drawn from 37.5rem of the bar; below that it is the inert item of More actions, as the total for a reader is. No live region: a toast says what the person did.
- **One button** for who can edit: **Mark as final** when not final and not empty. It is foldable like Versions, an outline button with its words from 46.25rem. **Withdraw final mark** is only in More actions, only with `can_withdraw`. Off while saving or while a field waits for a choice (R11). Nothing on the start box. In this task a final protocol with changes shows the count and no button; Task 6 adds it.
- **Mark dialog:** `keepEditing`; the open fields of the **saved** text (`read.needs` with `missing`, not `openNeeds`, which counts unsaved edits), each a row with its label and **Go to field**; registration fields in a closed Collapsible, only when there are any; `unsaved` with edits; `begunNow` when `read.screening_began_at` is set. The button counts the protocol's open fields, not those of registration: `markOpen` with N, else `markButton`. Open fields never stop it.
- **Go to field** closes the dialog, then moves the focus with `useGoToField` in `onCloseAutoFocus`, as the header does for the first missing field.
- **Withdraw** asks in an `AlertDialog`; the focus starts on Cancel.
- After any dialog closes the focus goes to the control that opened it; if that is gone, to Versions (`focusVersionsControl`), and to More actions when the bar has folded it.

- [ ] **Step 1: Write the failing tests**

```tsx
// useProtocolDocument.test.tsx
it('a mark sends the version and the last mark on screen')              // body exactly
it('unsaved edits stay, and are not in the mark')
it('refused because someone saved: the page has the newest text, edits kept, and says so')
it('a failed mark leaves everything and can be sent again')             // a lost answer, two presses: one mark on the server
it('refused, and the reload fails: it says nothing was recorded, and edits stay')
it('a mark, a withdrawal, an amendment and a refusal each read the draft state again')   // also when the reload fails
// TryAnother.test.tsx, with the real operation and no refetch by hand
it('marked final: the link and an open panel go; withdrawn: the link comes back')
it('refused because a colleague marked it: the link goes')
// ProtocolFinal.test.tsx
it('the previous API: nothing new in the bar or the menu')
it('an empty protocol, and the start box: nothing')
it('text with no saved version can be marked')                          // body base_version 1, last_mark null
it('lists the open fields of the saved text, registration folded')      // an unsaved fill does not shorten the list
it('the button counts the open fields without registration; with none it says so and has no number')
it('Go to field closes the dialog and the field has the focus')
it('says that unsaved edits are not covered, and when screening has already begun')
it('then shows Final, the version and the date, and later no, one or two changes')
it('a member who cannot edit sees the label and no button, in the bar and folded')
it('Withdraw is in the menu only when the server allows it, and asks first; then Mark as final is back')
it('a failed write keeps the mark dialog, and the withdraw dialog, open as they were')
it('refused: changed, screening begun, no longer possible, each in its words')   // the focus is on a control that exists
it('is off while a field waits for a choice')
it('folds and unfolds with the bar, offered once')
it('never says approved, validated or locked')                          // every value of protocolFinal
```

- [ ] **Step 2: Run** `npm run test:run -- frontend/test/hooks/useProtocolDocument.test.tsx frontend/components/protocol`, plus `check_ui_primitives.py`, `check_button_scale.py`, `check_copy_keys.py`. Expected: red, then PASS. Copy keys used only by Task 6 are added there.
- [ ] **Step 3: Look at it** at 360 px and full width, light and dark, with the longest label, **Mark as final**, the total and Save in the bar at once. **Commit** `feat(protocol): mark the protocol as final from the header`

### Task 6: Recording an amendment, and marks in the versions list

**Files:**
- Create: `frontend/components/protocol/final/AmendDialog.tsx`
- Modify: `useFinalActions.tsx`, `protocolFinal.ts`, `VersionsDialog.tsx` (537 lines, ceiling 800: put the mark's lines in `final/MarkLines.tsx`), `frontend/lib/protocol/versionGroups.ts`
- Test: `ProtocolFinal.test.tsx`, `VersionsDialog.test.tsx`, `versionGroups.test.ts`

**Copy** (added to `protocolFinal`):

```ts
amendButton: 'Record amendment', amendTitle: 'Record an amendment',
amendLead: 'What changed since {{since}}:',
amendFixed: 'An amendment cannot be changed or withdrawn later.',
reason: 'Why did the plan change?',
reasonOptional: 'Optional. Left empty, it reads "Reason not given".',
compareFailed: 'The earlier text could not be loaded.',
amendDone: 'The amendment is recorded.',
rowFinal: 'Marked as final by {{who}} on {{date}}',
rowAmendment: 'Amendment {{a}} by {{who}} on {{date}}',
rowWithdrawn: 'Final mark withdrawn by {{who}} on {{date}}',
rowOpen: 'Open at that time: {{fields}}',
rowBegun: 'Screening had begun.', noReason: 'Reason not given',
```

**Rules:**
- **Record amendment** takes the place of **Mark as final** in the bar when the protocol is final and `final.changed` is not empty. With no changes there is no button.
- **The dialog** shows each field of `final.changed`, before and now: before from `useProtocolVersion(projectId, final.version)`, now from the ledger's read (the saved text), through `diffDocuments` and `ChangeList`. The list is filtered by `final.changed`, never by a rule of the page's own: the server says what counts. Loading: a skeleton. Failed: `compareFailed` with Retry, and the record button is off, because the person must see what they record.
- The reason is a textarea with the note's counter pattern, at most 2,000 characters; Cmd+Enter records. It survives a failed request and a refusal. After a refusal the dialog stays open on the new changes if there still are any and the protocol is final; else it closes.
- `unsaved` and `begunNow` as in the mark dialog. If the page's read moves while the dialog is open, the list follows it, and the request names what is shown.
- **The versions list:** under the row of a version, one line per mark of it, oldest first; for an amendment the reason or `noReason`; `rowBegun` when it says so; `rowOpen` with field labels for `final`. Authors who left are named as on the rows today. A version with a mark is never folded into a group of one connection's writes: `versionEntries` takes the marked numbers.
- Marks arrive with the pages of the list, so "Load older" brings theirs. The list is refetched after a mark: `land` already does it.

- [ ] **Step 1: Write the failing tests**

```tsx
// ProtocolFinal.test.tsx
it('shows each changed field, before and now, and no other')            // a registration change is not there; study designs are
it('sends the reason; an empty one is null')
it('then reads Amendment 1 and the version, with no changes; the second starts from the first')
it('says when screening has already begun, and that unsaved edits are not covered')
it('loading, and failed with a retry; nothing can be recorded meanwhile')
it('takes 2,000 characters, with the counter; Cmd+Enter records')
it('failed, or refused with the new changes listed: the reason is still there')
it('refused and nothing left to record: it closes and says so')
it('a newer read while it is open: the list and the request follow')
it('no changes, a reader, or the previous API: no button')
// VersionsDialog.test.tsx
it('shows the marks under their version, for every member')             // final, amendment with its reason, withdrawn
it('says Reason not given, that screening had begun, and what was open')
it('older marks come with older versions')
it('an API without marks: the list of today')
// versionGroups.test.ts
it('never folds a marked version into a group')
```

- [ ] **Step 2: Run** the three files and `check_file_size.py`. Expected: red, then PASS. **Commit** `feat(protocol): record an amendment with its reason, and show marks among the versions`

### Task 7: The browser, the docs and every gate

**Files:** Create `frontend/e2e/flows/protocol-final.ui.e2e.ts`. Modify `docs/adr/0027-*.md`, `docs/reference/deployment.md`, `backend/AGENTS.md`, `.agents/skills/frontend-ux/SKILL.md`, `docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-12-22-planning-protocol-design.md`, `backend/.vulture_baseline` only if it shrinks.

- [ ] **Step 1: Browser tests.** The API and the page both come from this worktree, on this worktree's own database, since the migration is not on `dev`; ports of their own, stopped afterwards by the process ids that were started. Without `.env` files, ask the controller. Nothing is stubbed except in 5.

  1. By keyboard alone: mark with open fields, go to one of them, come back, mark, read the label; change a criterion and a registration field, save, "1 change since"; record the amendment with a reason; find both marks in Versions.
  2. Two pages as two managers: both open the dialog, one marks, the other is refused and sees the label.
  3. Withdraw; then mark again, store a screening choice, reload: Withdraw is gone.
  4. A reviewer: the label and the marks in Versions, no button and no menu item.
  5. The previous API (the `marks` keys taken out of the answers): the page of today; a draft (stubbed, `draft-route.ts`) and a save work.
  6. `setBarWidth` from 320 to 1600 with `barFaults` empty; `expectFitsPhone` at 360 px, 44 px targets and `violations` empty in light and dark, for the header, the mark, amend and withdraw dialogs and the versions list. Break one on purpose and see it fail.
- [ ] **Step 2: Docs.**
  - ADR 0027, amended with the date: final is a mark on a version and no approval step; it stops nothing except "Try another question"; marks are insert-only; changes since are computed.
  - `deployment.md`: the rollback steps above, with "the marks are lost".
  - `backend/AGENTS.md`: "Whether a protocol is final, and what changed since → `protocol_marks.standing` and `changes_since`; never re-derived. Marks are written only by `protocol_mark_service`."
  - `frontend-ux`: the header's state label and its one button. Stage 1 design: one note with a link to the spec. Not ROADMAP.
- [ ] **Step 3: Run every gate**

```bash
cd "$WT" && npm run typecheck && npm run lint && npm run test:run && npm run build && npm run deadcode && npm run deadcode:production
cd "$WT/backend" && uv run ruff check . && uv run ruff format --check . && uv run pytest tests/unit -q
uv run pytest tests/integration -q -k "protocol or overview or migration or privilege or trace_privacy or screening or project_delete"
uv run alembic heads && uv run alembic check
uv run python ../scripts/vulture_baseline.py --baseline .vulture_baseline --exec
{ uv run mypy app --ignore-missing-imports || true; } | uv run python ../scripts/mypy_baseline.py --baseline .mypy_baseline
cd "$WT" && for c in protocol_boundary scope_guards layered_arch api_response_envelope response_descriptions file_size retired_symbols copy_keys ui_primitives button_scale frontend_data_path react_query_keys; do
  uv --directory backend run python "../scripts/fitness/check_$c.py" || echo "FAILED $c"; done
bash scripts/docs/check-frontmatter.sh
npm run generate:api-types && git diff --exit-code frontend/types/api
grep -rniE "\b(approved|validated|locked)\b" frontend/lib/copy/protocol*.ts
git diff --stat origin/dev...HEAD -- docs/ROADMAP.md frontend/components/layout frontend/components/articles/ImportMenu.tsx
```

  Expected: green, one head, no baseline grew, and the last two commands print nothing. **Commit** `test(protocol): final and amendments in the browser; docs say what a mark is`. The PR body carries the rollback steps and that they lose the marks.

---

## Spec → tests

| Must be shown (4.7, 4.8, 5, 6, 8) | Test |
|---|---|
| Mark, amend, withdraw, each refusal, a repeated request; starting point or outside change recorded first; insert-only in the database | Tasks 1, 2, 5 and 6 |
| Reviewer refused; a member who cannot edit sees the label and no button | Task 2 `test_a_reviewer_reads_the_mark_and_cannot_make_one`; Task 5; Task 7 e2e 4 |
| Two managers at once; someone saved or marked meanwhile, page refreshed | Task 2 two-session tests; Tasks 5 and 6 'refused'; Task 7 e2e 2 |
| Unsaved edits: the mark covers the saved text and lists its open fields | Task 5 |
| Open fields listed with links, registration folded, "with N open" | Task 5; Task 7 e2e 1 |
| First mark and amendment after screening began say so | Task 2 `test_the_mark_says_whether_screening_had_begun`; Tasks 5 and 6 |
| Withdraw only with no amendment and before screening, checked under the lock | Task 2; Task 7 e2e 3 |
| Header text and count of changes; "Amendment 1 · v17"; "Reason not given" | Tasks 5 and 6 |
| Study designs listed; registration and the AI switch not | Task 2 `test_what_counts_as_a_change`, `test_the_count`; Tasks 3 and 6 |
| Facts carry it; `?version=final`; not found when nothing is final | Task 3 |
| "Try another question" stops, also for a draft already running, and comes back after a withdrawal | Task 4; on the page, Task 5 |
| Loading, failed to load, write failed, never saved, none | loading and failed to load are the page's own, unchanged; Task 5 |
| Previous API and old tab | Tasks 4, 5 and 6; Task 7 e2e 5 |
| 360 px, 44 px, keyboard, dark, axe; none of the three forbidden words | Task 7 e2e 1 and 6, and its gate; Task 5 |

## Not verified while planning (nothing was run)

- That the bar has room for the label, one button, the total, Connect, Versions and Save at 46.25rem. If `barFaults` finds an overlap, the label folds first and its width moves up; no other control changes.
- That deleting a project passes the trigger through both cascades (project → marks, project → versions → marks), whichever comes first. `test_deleting_the_project_takes_its_marks` decides.
