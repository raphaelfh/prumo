---
status: shipped
last_reviewed: 2026-12-24
owner: '@raphaelfh'
shipped_on: 2026-12-24
---

# Protocol frames (slice `frames`) Implementation Plan

> **Archived: historical record, not the current state.** Shipped in #1157.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The protocol asks for what its type of review needs: a scoping review has its own three elements, a type nobody chose is missing until somebody chooses or confirms it, registration is counted apart, and "has it been reviewed already?" has links that carry the terms.

**Architecture:** The server decides. The read gains two keys (`review_type_chosen`, `more_slots`), one more label, and needs that know the type and whether it was chosen; the page draws from them and never works them out again. Confirm is one function of the version module that records a version with the text unchanged, behind one manager route. The links are pure functions in one frontend file.

**Tech Stack:** FastAPI, Pydantic v2, SQLAlchemy 2 async, Alembic, Postgres (Supabase), React 19 + React Compiler, react-hook-form, TanStack Query, vitest, Playwright, pytest.

**Spec:** [`docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-12-24-protocol-ideation-design.md`](../../../specs/archive/2027-01-01-shipped-sweep/2026-12-24-protocol-ideation-design.md), sections 4.4 (without "Planned use of AI", which is slice `texts`), 4.5, 4.6, 4.8 (Existing reviews, every screen), the `frames` parts of 6, and the `frames` row of section 8.

## Global Constraints

- **Your seat.** Backend tasks (1-3): read `$WT/.claude/agents/ship-implementer-backend.md` first and work by it. Frontend tasks (4-7): `$WT/.claude/agents/ship-implementer-frontend.md`, and load `frontend-ux`. Where a seat file and this plan differ, this plan wins.
- **Worktree.** `WT=/Users/agent/claude-remote/Apps/prumo/.claude/worktrees/protocol-frames`, branch `feat/protocol-frames`. Absolute paths; run `pwd` first. Never push.
- **Slice `start` must be on the branch before Task 1.** See "Taken from slice `start`". Line numbers below are of `dev` 88f24420 (backend) and of `start` at 0f12b53f, with its Task 4 in progress (frontend): find the symbol, not the line.
- **Red first:** every test a task names is written and seen failing before its implementation step, unless the step says it passes at once. For a red frontend run, new functions may first exist as stubs that throw `'todo'`.
- English only. Ruff line length 100, Python 3.11 syntax. No AI model is named and none is called. No downloads: `npx --no-install`.
- **The local database is shared.** Never `make db-fresh`, `make reset-db`, `supabase db reset` or `alembic stamp`. Only Task 1 says when the migration may be applied there.
- Never print a `.env` file. If settings are missing, report `blocked`.
- **Layers:** endpoint → service → repository → model. Services `flush()`; the endpoint commits once. `ApiResponse[T]`; each `responses=` entry is an inline dict with a literal `"description"`; `@limiter.limit("30/minute")` on writes; request models `extra="forbid"`.
- **Release order.** The page is live minutes before the API, and old tabs outlive both. A new control or value appears only when the protocol read carries the key that announces it (table below). Against the previous API the page drafts, saves and restores as today.
- **Layout.** Another session is standardising it (one 48px header, no maximum page width, running text capped at 36em). Add no `max-w-*` page wrapper.
- **AI text.** What extraction and screening receive stays byte-identical for the six existing types and for no type.
- Nothing on screen or inserted into a field may say that no review exists, or that something was checked, verified or approved.
- `frontend/types/api/{openapi.json,schema.d.ts}` are generated: `npm run generate:api-types` from `$WT` after each schema change, both committed.
- React Compiler: no `try/finally` in a hook or component, no `form.watch()`, no ref read or written during render. Copy goes through `t(ns, key)`.
- Tests make their own project (`make_project(db_session)`, or the `project_id` fixture of `tests/integration/helpers/committed_project.py` for races) and depend on no order: CI runs the suite in four parts.
- Before each commit. Backend: `cd "$WT/backend" && uv run ruff check --fix . && uv run ruff format .`, then `check_scope_guards.py` and `check_layered_arch.py`. Frontend: `npm run typecheck && npm run lint`, both knip modes (`npm run deadcode`, `npm run deadcode:production`). Single scripts only: `uv --directory backend run python ../scripts/fitness/check_<name>.py`. Never `run_all.sh`.
- **Not ours:** `frontend/components/layout/sidebarConfig.ts`, `frontend/components/articles/ImportMenu.tsx`, `docs/ROADMAP.md`.
- Each commit message ends with `Co-Authored-By: Claude Code <noreply@anthropic.com>`.

## Taken from slice `start`

Read in `/Users/agent/claude-remote/Apps/prumo/.claude/worktrees/protocol-start`.

- **Committed** (Tasks 1 to 3, HEAD 0f12b53f): `createProject(name)` sends `{p_name}` alone, and its test 'creates with the name alone' pins exactly that key; `useCreateProject().create(request)` and `AddProjectDialog` never ask for a type.
- **In the working tree, not committed** (Task 4): `REVIEW_TYPES: Record<ReviewType, {label: string; line: keyof typeof reviewTypes}>` in `frontend/types/project.ts`; namespace `frontend/lib/copy/reviewTypes.ts` with `lineInterventional` … `lineOther`; `SelectItem`'s `hint`; in `ProtocolField` the chosen type's line under the field with id `${id}-hint`, and a `SelectContent` no wider than the room there is.
- **Not built** (Task 5): `frontend/e2e/_fixtures/new-project.ts` (`made`, `removeMade`, `uniqueName`, `createProject`, `landedOnProtocol`), and `violations` / `expectFitsPhone` that take where to look.

If one of these landed under another name, use the landed name; if it is missing, report `blocked`.

## What announces what

`review_type_chosen` is the one key that announces this slice: a boolean in every protocol read of the new API, absent from the previous one. `more_slots` is data.

| Control or value on the page | Shown when the protocol read has | Previous API |
|---|---|---|
| "Scoping review" in the list | `review_type_chosen`, true or false | six types |
| "Nobody has confirmed this yet", **Confirm** | `review_type_chosen` is `false`, and a type is stored | neither |
| The line that the elements follow after a save | `review_type_chosen` | none |
| Links, terms, **Add today's check** | `review_type_chosen` | the field alone |
| Elements behind "More details", the board's toggle | `more_slots` is not empty | all six in view |
| "Target condition" | `labels.condition_studied` | "Condition" |
| "7 to register" on the Overview | `to_register`, in the Overview's own read | the old line alone |

Not gated, because they need nothing new: "to register" in outline and sidebar, the header's count, **Similar reviews** in view, the "Choose the review type" placeholder, and the explicit null of a new project (the column and the database function take it today).

## Review Focus

1. **Two people confirm at once, or one confirms while another changes the type** → one version, or none; the other person's type stands and the page says so. Tests: Task 3, Task 4.
2. **A scoping review that already has outcomes or a comparator written** (it was "Interventions" before) → that text stays in view, is saved, is sent to the AI and is exported. Tests: Tasks 1 and 6.
3. **The new page against the previous API, and an old row** → no scoping option, no Confirm, no links; counts, drafting and saving work. Tests: Tasks 4 to 7.
4. **Unsaved edits while confirming, or while the type changes the elements** → nothing typed is lost or moved from under the cursor. Tests: Tasks 4 and 6.
5. **Terms with quotes, `&`, `#`, accents, line breaks, or none at all** → encoded in the query, shown exactly as sent, and nothing sent before a click. Test: Task 7.

## Rulings

| # | Ruling | Why | Cost if wrong |
|---|---|---|---|
| R1 | No migration for "no type". `projects.review_type` is nullable and `create_project_with_member` stores `p_review_type` as given, so an explicit null stores null; leaving it out stores `other` | Read in `baseline_v1.sql` (`review_type` column, the function's insert) | None: Task 4's e2e proves it |
| R2 | The only migration adds the enum value `scoping`. Its downgrade does nothing and says so, like the forward-only 0026 and 0084 | Postgres cannot drop an enum value; no migration here adds one yet. `IF NOT EXISTS` lets the re-upgrade pass | After a project became scoping, the previous API must not be relied on to load it: fix forward, do not roll back. The docstring says so |
| R3 | Labels: Population, **Concept**, **Context**. The other three slots keep the labels of `other` | Spec 4.6; filled old text needs a name | Low: a table row |
| R4 | A slot is one unit. The three that wait are shown in the page and on the board when any of their three fields holds something on load | "Metadata and texts are never dropped", and the rule "More details" has today | Low |
| R5 | Labels, elements and needs follow the **saved** type, as the labels do today. While another type is chosen and not saved, one line under the field says when they change | The server decides; a second copy of the rules in the page would drift | One save later than ideal; a table per type in the read would fix it |
| R6 | `openNeeds` takes the server's `missing` for a field that is not edited, and counts only what is typed | An unconfirmed "Interventions" has content and is still missing: the page cannot tell by content | Low: one expression |
| R7 | A type is missing when it is null or when `was_chosen` says no. Null is missing even after a version touched it. `was_chosen` itself does not change: `scoping` is no start value, so it counts as chosen | Spec 4.5. An untouched yes/no or stage counts as chosen today, and no need reads either | Low |
| R8 | An AI draft or an agent that set the type counts as a choice, as today | `was_chosen` counts any version; the "AI draft" mark already says who | Low |
| R9 | Confirm sends the type the person saw. If the stored one differs, or somebody chose it already, nothing is recorded and the fresh read comes back with 200 | "Unless somebody chose or changed it meanwhile" | None: the page compares |
| R10 | A Confirm version has `changed_fields = ["review_type"]`, origin `edit`, the snapshot as it is, and the counter as it is | The text to the AI does not change, so runs and calibration must not restart | Low |
| R11 | `labels` in the protocol read gains `condition_studied` for diagnostic reviews only. `labels_for` does not | `labels_for` also feeds the AI text, the facts and MCP answers | Low |
| R12 | Counts keep one list, `needs`, with registration in it under its section; each reader splits by section. The Overview gets `to_register`, the number still open | The split works against the previous API too | Low |
| R13 | The Overview's old line stays until its API answers `to_register` | The server's number is shown as sent; it lasts minutes | Low |
| R14 | Readiness asks the facts, and one sentence covers "none" and "not confirmed". Its next step also names the page | An agent that sends the stored type again records nothing: "call update_project_details" alone would loop | Low: one text |
| R15 | Terms: the condition AND (keyword OR keyword …), each a quoted phrase, first 8 keywords, without one equal to the condition | Keywords here include synonyms; all of them joined by AND finds nothing | Low: one function |
| R16 | OSF gets one phrase: the condition, or the first keyword without one. Its link shows that phrase | OSF's search is not Boolean and wants every word: tried on its public index, `"heart failure"` finds 614 registrations and the full expression 1 | Low |
| R17 | PROSPERO and Cochrane are links that also copy on click, not a copy that opens a window afterwards | A window opened after a wait is blocked by some browsers. If the copy fails the page still opens and the terms are in view | Low |
| R18 | The links and the check button are gated on `review_type_chosen`, although they need nothing from the API. Moving **Similar reviews** into view is not | Spec 8: "against the previous API nothing new is offered" | None |
| R19 | "Add today's check" adds an unsaved edit at the end of the field. Over 4,000 characters it adds nothing and says so | Cutting a person's text would lose it | Low |
| R20 | Readers see the terms and the links, and no Add button | They search, not edit | Low |
| R21 | Confirming the type makes an otherwise empty protocol non-empty (`is_empty` false), so the start box does not come back on the next visit. Intended: choosing and saving a type does the same today | A person decided something about this protocol; the version says so | None: decided by the coordinator |
| R22 | One announcing key, `review_type_chosen`; the read lists no types. The page knows the types, the API validates them | All keys arrive in one deploy, so a list would announce nothing more | A type added later needs its own announcement |
| R23 | An element that has the focus when the list of waiting elements changes stays where it is, in either direction, on page and board, until the list changes again or the page is opened anew | Moving it remounts the field and drops the focus and the cursor | One element out of its place for one visit |

## File Structure

| File | Responsibility |
|---|---|
| `backend/alembic/versions/0108_review_type_scoping.py` | the enum value |
| `backend/app/services/project_ai_context.py` | labels of a scoping review |
| `backend/app/llm/prompts/protocol_draft.py` | what a draft is told about scoping |
| `backend/app/services/protocol_needs.py` | what is needed, by type; which slots wait |
| `backend/app/services/protocol_history.py` | `review_type_chosen`: a type that is there and that somebody chose |
| `backend/app/services/protocol_version_service.py` | `record_review_type`: a version with the text unchanged |
| `backend/app/services/protocol_page_service.py`, endpoint, schema | new read keys, `confirm_review_type`, its route |
| `frontend/lib/protocol/frames.ts` | the only reader of the announcing keys |
| `frontend/components/protocol/ReviewTypeField.tsx` | choosing and confirming the type |
| `frontend/lib/protocol/existingReviews.ts` | terms, link templates, the check text |
| `frontend/components/protocol/ExistingReviews.tsx` | the block under Similar reviews |
| `frontend/lib/copy/protocolFrames.ts` | all new copy of this slice (namespace `protocolFrames`) |

---

### Task 1: Scoping review exists in the database, the labels and the draft's prompt

**Files:**
- Create: `backend/alembic/versions/0108_review_type_scoping.py`
- Modify: `backend/app/models/base.py:29`, `backend/app/models/project.py:35-47`, `backend/app/schemas/project_details.py:20`, `backend/app/services/project_ai_context.py:66-98`, `backend/app/llm/prompts/protocol_draft.py`, `frontend/types/api/*` (generated)
- Test: `backend/tests/integration/test_migration_roundtrip.py`, `backend/tests/unit/test_project_ai_context.py`, `backend/tests/unit/test_project_details_schema.py`, `backend/tests/unit/llm/test_protocol_draft_prompt.py`

**What is there:** the six types are listed in the enum, `POSTGRESQL_ENUM_VALUES`, `ReviewType` and `ReviewTypeValue`; `test_enum_types.py` already compares two of them. `labels_for` varies only the I and C labels. The round-trip tests run on a scratch database, and `test_alembic_head_is_expected_revision` pins the head.

**Interfaces:**
- Produces: `ReviewTypeValue` with `"scoping"`; `labels_for("scoping")` with `index_models: "Concept"`, `setting_and_intended_use: "Context"`, the other four as for `other`.

**Rules:**
- Migration: `revision = "0108_review_type_scoping"` (24 characters), `down_revision` = the head of `origin/dev` that day (now `0107_duplicate_rules`): look before creating it and again before merging; if another landed, renumber file, id and tests. One statement: `ALTER TYPE public.review_type ADD VALUE IF NOT EXISTS 'scoping'`. `downgrade()` runs nothing.
- Its docstring says: a value cannot be taken back; the downgrade leaves it, and rows that use it stay as they are; a later migration in the same upgrade run must not use the value (Postgres refuses it before the commit); after a project uses it, go forward instead of back to the previous API.
- The privilege manifest is **not** regenerated: no object, signature or grant changes.
- Prompt, exact changes in `protocol_draft.py`; the rest of the file stays:
  - review type hint, before `other`: `scoping (maps what has been studied on a topic, usually before a narrower question); `
  - `index_models` description: `What is evaluated: the intervention, exposure, test, model or phenomenon; in a scoping review, the concept`
  - `setting_and_intended_use` description: `Where the studies take place and, for a test or model, how it is meant to be used; in a scoping review, the context`
  - idea task, title: `ends by naming the design ("a systematic review" or "a scoping review")`
  - idea task, new item after "the review type …": `- for a scoping review, only the population, the concept and the context: leave the comparison, the outcomes and the timing empty unless the text names them;`

- [ ] **Step 1: Pin the present bytes.** In `test_project_ai_context.py`, `test_the_text_of_every_existing_type_is_unchanged`, parametrized over the six types and `None`: `render_review_question(FULL_PICOTS, type, eligibility, design)` with one include, one exclude and one design equals a **literal** pasted from the tree before any change. It passes at once and must never be edited in this slice.
- [ ] **Step 2: Write the failing tests**

```python
def test_a_scoping_review_reads_population_concept_context():
    # population, index_models, setting filled: exactly
    # "- Population: P\n- Concept: C\n- Context: X"
def test_a_scoping_review_still_sends_an_outcome_that_was_written():
    # + outcomes: "- Outcome(s): O" stands between Concept and Context
def test_scoping_is_an_accepted_review_type()          # ProjectDetails and ProtocolFieldsWrite; "mapping" is still refused
def test_the_draft_is_told_about_scoping()             # the five sentences above; "scoping" is in the enum of output_model("idea", ...)
async def test_0108_review_type_scoping_roundtrip():
    # enum_range at head ends with scoping; a project row set to it; downgrade to 0107_duplicate_rules: value and row still there;
    # upgrade head: no error, the value is there once
```

  Update `_WORDING` in the prompt test and `expected_head`.
- [ ] **Step 3: Run** `cd "$WT/backend" && uv run pytest tests/unit/test_project_ai_context.py tests/unit/test_project_details_schema.py tests/unit/test_enum_types.py tests/unit/llm/test_protocol_draft_prompt.py -q`. Expected: the new tests fail, the pin passes.
- [ ] **Step 4: Implement**, regenerate the API types.
- [ ] **Step 5: Run** Step 3's command, `tests/unit/llm`, and `uv run pytest tests/integration/test_migration_roundtrip.py -q` (scratch database). Expected: PASS.
- [ ] **Step 6: The shared database.** Tasks 2, 3 and 7 write `scoping` rows, so the local database needs the value. It is only added, and other sessions do not see it. But its recorded revision must stay at `dev`'s head: run `uv run alembic upgrade head`, `uv run alembic check` (expected: no new operations), then `uv run alembic downgrade <dev's head>`. Because of R2 the value stays; that is accepted (no enum test pins `review_type` in the database). Report that you did this.
- [ ] **Step 7: Commit** `feat(protocol): scoping review is a review type, with its own element names`

---

### Task 2: What is needed knows the type, and the Overview asks the same function

**Files:**
- Modify: `backend/app/services/protocol_fields.py` (registry), `protocol_needs.py`, `protocol_history.py`, `protocol_page_service.py:107-124`, `protocol_facts_service.py:82-97,184-203`, `project_overview_service.py:174`, `project_setup_readiness.py:231-240`, `backend/app/schemas/project_overview.py:33-38`, `scripts/fitness/check_protocol_boundary.baseline`, `frontend/test/helpers/overviewFixtures.ts`, `frontend/types/api/*` (generated)
- Test: `backend/tests/unit/test_protocol_needs.py`, `test_protocol_history.py`, `test_protocol_facts.py`, `test_project_overview_endpoint_unit.py`, `backend/tests/integration/test_project_overview_service.py`, `test_project_overview_endpoint.py`, `test_protocol_page_read.py`, `mcp/test_mcp_setup_readiness.py`

**What is there:** the registry marks 21 needed fields, 7 of them in registration. `protocol_needs(values)` counts content. `protocol_counts(project)` is pure and passes `history=()`. The Overview may issue 30 statements and issues 25 (`OVERVIEW_STATEMENT_BOUND`).

**Interfaces:**

```python
# protocol_history.py
def review_type_chosen(value: ProtocolFieldValue, *, history: Sequence[VersionFacts], stale: Collection[str]) -> bool
    # not None, and was_chosen("review_type", ...). facts_of uses it too.
# protocol_needs.py
def protocol_needs(values: Mapping[str, ProtocolFieldValue], *, type_chosen: bool) -> list[ProtocolNeed]
# protocol_facts_service.py
def counts_of(snapshot, *, revision: int, history, stale) -> OverviewProtocol      # pure
async def protocol_counts(db: AsyncSession, project_id: UUID) -> OverviewProtocol   # through live_state
# OverviewProtocol
to_register: int = Field(description="Fields needed only to register the review and still short.")
```

**Rules:**
- Needed now: the 14 protocol fields of today, plus `review_type` and `search_strategy` = 16; registration 7, unchanged. For `scoping`, not `picots.outcomes.description` and not `protocol_metadata.rob_plan` = 14. Certainty is needed for no type.
- The need `review_type` has `minimum` 1 and is missing when `type_chosen` is false. Every other need counts content as today. The exceptions by type are one mapping in `protocol_needs.py`.
- `needed_missing` and `needed_total` leave the section `registration` out. Update both descriptions.
- Readiness (`REVIEW_TYPE_MISSING`, still `warn`) reads `protocol_facts(db, project.id).review_type is None`. Message: `Nobody has chosen the review type.` Next step: `call update_project_details with review_type; if the stored one is already right, a manager confirms it on the Protocol page`. Delete its line in the baseline.
- `tests/integration/mcp/test_mcp_setup_readiness.py` sets `prognostic` by SQL: that counts as chosen.

- [ ] **Step 1: Write the failing tests** (and move the present counts)

```python
# test_protocol_needs.py
def test_the_needed_fields_and_their_sections()       # 23 = 16 + 7; order: review_type third, search_strategy after databases
def test_a_type_nobody_chose_is_missing()             # "interventional", type_chosen=False: missing; True: not
def test_scoping_needs_neither_outcomes_nor_risk_of_bias()   # 14 + 7; a filled outcome does not bring the need back
@pytest.mark.parametrize("review_type", SIX_TYPES)
def test_every_other_type_needs_the_same_sixteen(review_type)
# test_protocol_history.py: review_type_chosen
#   (None, touched by an edit) False; ("scoping", no history) True; ("other", touched) True; ("other", none) False
# test_project_overview_service.py
#   test_protocol_counts: needed_total 16, needed_missing 14, to_register 7
#   test_the_protocol_numbers_count_by_exact_text: (13, 16), to_register 7
#   ..._come_from_the_protocol_module: patch with an async function (db, project_id)
# test_protocol_page_read.py: page and Overview agree
#   the missing needs outside registration == needed_missing == 15 of 16; inside == to_register == 7
#   the same after an edit that sets review_type: 14
# test_mcp_setup_readiness.py
#   type NULL, and stored "other" that no version touched: the item with the texts above; "other" touched by a version: no item
```

- [ ] **Step 2: Run** `uv run pytest tests/unit/test_protocol_needs.py tests/unit/test_protocol_history.py tests/unit/test_protocol_facts.py tests/unit/test_project_overview_endpoint_unit.py tests/integration/test_project_overview_service.py tests/integration/test_project_overview_endpoint.py tests/integration/test_protocol_page_read.py tests/integration/mcp/test_mcp_setup_readiness.py -q`. Expected: red on the new counts and arguments.
- [ ] **Step 3: Implement.** The statement test must stay under 30; write the measured number into its comment. Regenerate the API types and give `overviewFixture` `needed_missing: 3, needed_total: 16, to_register: 7`; correct `OverviewCards.test.tsx` only where it stops compiling.
- [ ] **Step 4: Run** Step 2's command, `tests/unit/scripts/test_check_protocol_boundary_canary.py`, `check_protocol_boundary.py`, `npm run typecheck`. Expected: PASS; the baseline is one line shorter.
- [ ] **Step 5: Commit** `feat(protocol): what is missing knows the review type and leaves registration apart`

---

### Task 3: Confirm, and the keys that announce this slice

**Files:**
- Modify: `backend/app/services/protocol_version_service.py`, `protocol_page_service.py`, `protocol_needs.py`, `backend/app/schemas/protocol.py:134-157`, `backend/app/api/v1/endpoints/project_protocol.py`, `frontend/test/helpers/protocolFixtures.ts` (two keys), `frontend/types/api/*` (generated)
- Test: `backend/tests/integration/test_protocol_confirm_type.py` (new), `test_protocol_page_read.py`, `backend/tests/unit/test_project_protocol_endpoint_unit.py`

**What is there:** `versioned_write` locks the project row, writes `baseline` before the first change and `external` before a change that follows an outside one, and records nothing when nothing changed. `committed_project.race` runs two writes at once.

**Interfaces:**

```python
# protocol_version_service.py
async def record_review_type(db: AsyncSession, project_id: UUID, *, actor: VersionActor, seen: str) -> bool
    """Record the stored review type as chosen, text unchanged. False, and nothing recorded, when the
    stored type is not ``seen`` or somebody chose it already."""
# protocol_page_service.py
async def confirm_review_type(db: AsyncSession, project_id: UUID, *, user_id: UUID, seen: str) -> ProtocolRead
# protocol_needs.py
def waiting_slots(review_type: str | None) -> list[PicotsSlotKey]   # scoping: comparator_models, outcomes, timing; else []
# schemas/protocol.py
class ProtocolTypeConfirm(BaseModel):       # extra="forbid"
    review_type: ReviewTypeValue
# ProtocolRead gains
review_type_chosen: bool        # required, no default: it announces the slice. "Somebody chose the stored review type; false also when there is none."
more_slots: list[PicotsSlotKey] # "Slots that wait behind More details for this review type."
```

Route: `POST /{project_id}/protocol/review-type/confirm`, handler `confirm_protocol_review_type`, `require_project_manager`, 30/minute, `ApiResponse[ProtocolRead]`; `responses`: 403 `Not a manager of the project, or no such project`, 422 `Unknown review type`.

**Rules:**
- Everything is decided under `ProjectRepository.lock_for_update`: read latest, history and stale fields after the lock, then `review_type_chosen`. A change of the type outside the versions counts as chosen, so nothing is recorded.
- The step that adds `baseline` or `external` is shared with `versioned_write`: take it out into one private function; do not copy it. `versioned_write` keeps its behaviour and its tests.
- `labels` in the read: `labels_for(type)` plus `"condition_studied": "Target condition"` when the type is `diagnostic`. The key is absent for every other type.

- [ ] **Step 1: Write the failing tests**

```python
# test_protocol_confirm_type.py: a project stored as "interventional" that no version touched, unless said
async def test_confirm_records_one_version_naming_the_type()
    # versions 1 baseline [], 2 edit ["review_type"], author; both snapshots equal; protocol_revision unmoved;
    # read: review_type_chosen True, version 2, the need review_type no longer missing
async def test_confirm_makes_an_empty_protocol_not_empty()
    # nothing else written: is_empty True before, False in the answer and in the next read;
    # a second empty project where "diagnostic" is saved through PATCH instead: False too (R21)
async def test_confirm_keeps_an_outside_change_first()      # title changed by SQL after version 2: 3 external, 4 edit ["review_type"]
async def test_confirm_records_nothing_when_it_was_chosen() # by an edit, by an agent, by SQL: 200, no new version
async def test_confirm_records_nothing_for_another_type()   # seen "other", stored "diagnostic" and NULL: 200, stored value back
async def test_two_confirms_at_once_make_one_version()      # committed_project.race: [1 baseline, 2 edit]
async def test_a_confirm_and_a_new_type_at_once()           # race with save_protocol(review_type="diagnostic"): stored diagnostic,
                                                            # never a confirm version after it
async def test_who_may_confirm()                            # reviewer, viewer, outsider, missing project: 403; "mapping": 422
# test_protocol_page_read.py
#   new keys for NULL, untouched "other", "diagnostic" (labels.condition_studied), "scoping" (more_slots, Concept, Context)
#   condition_studied is in no other type's labels
# test_project_protocol_endpoint_unit.py: passes manager and type, commits once
```

- [ ] **Step 2: Run** `uv run pytest tests/integration/test_protocol_confirm_type.py tests/integration/test_protocol_page_read.py tests/unit/test_project_protocol_endpoint_unit.py -q`. Expected: red, no such route and keys.
- [ ] **Step 3: Implement**, regenerate the API types. `protocolRead()` in the fixtures gets `review_type_chosen: false`, `more_slots: []`, so the frontend compiles.
- [ ] **Step 4: Run** Step 2's command with `tests/integration/test_protocol_version_cut.py tests/integration/test_protocol_versions_api.py tests/integration/test_protocol_page_save.py`, then `check_response_descriptions.py`, `check_api_response_envelope.py`, vulture (`uv run python ../scripts/vulture_baseline.py --baseline .vulture_baseline --exec`), the mypy baseline as in the `facts` plan, and `npm run typecheck && npm run test:run`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(protocol): a review type nobody chose can be confirmed, as one version`

---

### Task 4: Choosing and confirming the type on the page

**Files:**
- Create: `frontend/lib/protocol/frames.ts` + `frames.test.ts`, `frontend/components/protocol/ReviewTypeField.tsx`, `frontend/lib/copy/protocolFrames.ts`, `frontend/components/protocol/__tests__/ReviewTypeField.test.tsx`
- Modify: `frontend/lib/copy/{index,reviewTypes,protocolFields}.ts`, `frontend/types/project.ts`, `frontend/integrations/supabase/types.ts`, `frontend/services/{projectsService,protocolService}.ts`, `frontend/hooks/protocol/useProtocolDocument.ts`, `frontend/components/protocol/{ProtocolField,VersionsDialog}.tsx`, `frontend/test/helpers/protocolFixtures.ts`
- Test: also `frontend/test/services/projectsService.test.ts`, `frontend/test/hooks/useProtocolDocument.test.tsx`, `VersionsDialog.test.tsx`

**Interfaces:**

```ts
// lib/protocol/frames.ts: the previous API sends neither key, although the generated type says it does
type Announced = Partial<Pick<ProtocolRead, 'review_type_chosen'>>;
export function announcesFrames(read: ProtocolRead): boolean;                 // review_type_chosen is there, true or false
export function offersType(read: ProtocolRead, type: string): boolean;        // type !== 'scoping' || announcesFrames(read)
export function isUnconfirmed(read: ProtocolRead): boolean;                   // review_type_chosen === false and a type is stored
// protocolService.ts
export function confirmReviewType(projectId: string, seen: string): Promise<ErrorResult<ProtocolRead>>;
// ProtocolDocumentApi
confirmType(): Promise<'confirmed' | 'changed' | 'failed' | 'busy'>;
```

**Copy** (`protocolFrames`, except where named):

```ts
unconfirmed: 'Nobody has confirmed this yet',
confirm: 'Confirm',
confirmed: 'Review type confirmed',
typeChanged: 'Somebody changed the review type meanwhile. This is the one saved now.',
typeOnSave: 'The elements and what is left follow the new type once you save.',
versionTypeConfirmed: 'The review type was confirmed: {{type}}. No text changed.',
// protocolFields:  reviewTypeAsk: 'Choose the review type',  confirmFailed: 'Could not confirm the review type. Try again.'
// reviewTypes:     lineScoping: 'A map of what has been studied, before a narrower question.'
// REVIEW_TYPES.scoping: {label: 'Scoping review', line: 'lineScoping'}, before `other`
```

**Rules:**
- `createProject(name)` sends `{p_name: name, p_review_type: null}`. The generated argument type has no null: cast at this one call, with a comment that leaving it out stores "other".
- `integrations/supabase/types.ts` is generated: take from the generator only the two hunks with `scoping` (after `other`), not other sessions' changes.
- `ProtocolField` hands `reviewType` to `ReviewTypeField`, which keeps what the select does today: the line of the type, the unknown stored value as an option, `aria-describedby`.
- Options: `REVIEW_TYPES` filtered by `offersType`. A stored `scoping` always shows its label.
- Unconfirmed: the sentence, id `${id}-unconfirmed` and in the trigger's description, and for who can edit a **Confirm** button (accessible name `Confirm Interventions`, visible word first). Both go while another type is chosen and not saved. A reader sees the sentence alone.
- `typeOnSave` shows while the typed type differs from the saved one and `announcesFrames`.
- `confirmType` uses `exclusive` and `land(read, {})`, like `restore`: edits typed before and during it survive. It sends the **saved** type. Answer with another type: `'changed'` and the toast `typeChanged`; else the toast `confirmed`. Afterwards the focus is on the type's trigger, since the button is gone. The button is disabled while `doc.saving`.
- The versions dialog: no changes and `changed_fields` exactly `['review_type']` → `versionTypeConfirmed` with the type's label; any other version without changes keeps `versionNoText`.
- Fixtures: `needsOf` gets the two new needs, the scoping exceptions and the missing type; the fake server gets the confirm route with the rule of R9, records the request, and has `chosen`. New `previousRead(over?)`: today's 21 needs, without the two keys and `labels.condition_studied`.

- [ ] **Step 1: Write the failing tests**

```tsx
// projectsService: 'creates with the name and an explicit empty type'
//   Object.keys(args) equals ['p_name', 'p_review_type']; args.p_review_type is null
// frames.test.ts: each function for the new read, previousRead(), a stored null
// ReviewTypeField
it('a new project asks: Choose the review type, no sentence, no Confirm')
it('an old default shows its value, the sentence and Confirm; confirming takes both away and focuses the field')
it('confirming keeps a title typed before, and one typed while it runs')
it('somebody chose another type meanwhile: their type is shown and said')   // no second request
it('a failed confirm says so and can be tried again')
it('choosing another type hides Confirm and says when the elements follow')
it('a reader reads the sentence and has no button')
it('the previous API: six options, no sentence, no Confirm; a save works')
it('Scoping review is offered, with its line, when the API announces the slice, also when a type is already chosen')
// VersionsDialog: 'a confirmed type is said in words'
```

- [ ] **Step 2: Run** `npx vitest run frontend/lib/protocol frontend/components/protocol frontend/test/services/projectsService.test.ts frontend/test/hooks`. Expected: the new tests are red.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the same, `npm run test:run`, typecheck, lint, both knip modes, `check_copy_keys.py`, `check_ui_primitives.py`, `check_button_scale.py`, `check_frontend_data_path.py`. Expected: PASS. Counts in older tests move by the two new needs only.
- [ ] **Step 5: Commit** `feat(protocol): a new project has no review type until somebody chooses one`

---

### Task 5: The count speaks of the protocol; registration stands apart

**Files:**
- Modify: `frontend/lib/protocol/fields.ts` (`openNeeds`), `frontend/components/protocol/{ProtocolHeaderActions,ProtocolDocument,SectionStatus}.tsx`, `frontend/components/protocol/outline.ts`, `frontend/components/layout/{SidebarNavItem,ProjectSidebar,MobileSidebar}.tsx`, `frontend/components/overview/OverviewCards.tsx`, `frontend/lib/copy/{protocolFrames,overview}.ts`
- Test: `fields.test.ts`, `protocolMissingTotal.test.tsx`, `ProtocolPage.test.tsx`, `ProtocolDocument.test.tsx`, `ProjectSidebar.test.tsx`, a `MobileSidebar` case beside it, `OverviewCards.test.tsx`

**What is there:** the header totals `openNeeds(...)`, and its jump takes the first one. Outline and both sidebars draw `<SectionStatus left={n} />`; the sidebars get `left` through `sidebarConfig.ts`, which is not ours and whose section entries have the id `protocol-<section>`.

**Interfaces:**

```ts
// fields.ts
export function openNeeds(edits: Edits, read: ProtocolRead): ProtocolNeed[];       // R6; all sections, as today
export const isToRegister = (need: ProtocolNeed): boolean => need.section === 'registration';
// SectionStatus
export function SectionStatus({left, toRegister}: {left: number; toRegister?: boolean})
// outline.ts
/** The sidebar's entry for Registration, by the id `sidebarConfig` gives it. */
export const isRegistrationEntry = (id: string): boolean => id === 'protocol-registration';
```

**Copy:** `protocolFrames.toRegister: '{{n}} to register'`, `overview.toRegister: '{{n}} to register'`.

**Rules:**
- Header: total, "Nothing missing" and the jump count only what is not `isToRegister`. The header says nothing about registration.
- Outline, sidebar, phone drawer: Registration shows `7 to register`, falls as fields are filled, and has the check and "Done" at 0. The other sections do not change.
- Overview: a second line `toRegister` under the needed line when `to_register` is above 0. Without the key (previous API) no line, and the first line shows the server's numbers.

- [ ] **Step 1: Write the failing tests**

```tsx
// fields: 'an unedited field takes the server's word, an edited one is counted'
//   stored 'interventional', need missing: open; edits {review_type: 'diagnostic'}: not open; edits {review_type: null}: open
// header: only registration open → 'Nothing missing', no button; 5 protocol + 7 registration → '5 left', and the jump lands in the protocol
//   the same two with previousRead()
// outline: Registration reads 'Registration, 7 to register'; one contact name typed: '6 to register'; none open: 'Registration, Done'
// ProjectSidebar and MobileSidebar: Registration says 'toRegister', Methods still 'outlineLeft'
//   and the id is real: deriveSidebarNav(...) has exactly one entry for which isRegistrationEntry is true
// Overview: '3 of 16 needed fields missing' and '7 to register'; to_register 0, and absent: no second line
```

- [ ] **Step 2: Run** `npx vitest run frontend/lib/protocol frontend/components/protocol frontend/components/layout frontend/components/overview`. Expected: red.
- [ ] **Step 3: Implement.** Rewrite the assertions that say "left" for registration; delete none.
- [ ] **Step 4: Run** the same, typecheck, lint, both knip modes, `check_copy_keys.py`. `git diff --stat -- frontend/components/layout/sidebarConfig.ts` prints nothing.
- [ ] **Step 5: Look at it:** `/design-review` of the sidebar at its narrowest (240 px), the outline strip at 360 px and the Overview card: "7 to register" is whole, and the section's name is not cut to nothing.
- [ ] **Step 6: Commit** `feat(protocol): what is left is the protocol's; registration is counted apart`

---

### Task 6: The elements follow the type, on page and board

**Files:**
- Modify: `frontend/lib/protocol/{criteria,fields,frames,prosperoMarkdown}.ts`, `frontend/components/protocol/{ProtocolSection,ProtocolBoard,MoveMenu,ElementLabel,ProtocolHeaderActions}.tsx`, `frontend/lib/copy/protocolFrames.ts`
- Test: `criteria.test.ts`, `prosperoMarkdown.test.ts`, `ElementLabel.test.tsx`, `ProtocolDocument.test.tsx`, `ProtocolBoard.test.tsx`, `protocolBoardPage.test.tsx`, `ProtocolPage.test.tsx` (copy toast), `frames.test.ts`, and the label cases in `ChangeList.test.tsx` and, for a clash, `ProtocolPage.test.tsx`

**What is there:** `ProtocolSection` decides once, on mount, which rare fields are in the page. The board draws all of `CRITERIA_COLUMNS`, and `MoveMenu` lists them. `ElementLabel` has one letter per slot. Fields live in the form, not in the inputs: moving one loses nothing.

**Interfaces:**

```ts
// frames.ts: read the key as optional, like the other one
export function waitingSlots(read: ProtocolRead): readonly SlotKey[];         // more_slots ?? []
// criteria.ts
/** The columns of `slots` that hold nothing in this document: no description, no include, no exclude. */
export function emptyColumns(document: ProtocolDocument, slots: readonly SlotKey[]): ColumnId[];
// fields.ts: fieldLabel('condition_studied', labels) → labels.condition_studied ?? own label
// prosperoMarkdown.ts
export function prosperoMarkdown(document: ProtocolDocument, labels: Record<string, string>, projectName: string, waiting?: readonly SlotKey[]): string;
// MoveMenu gets `columns: readonly CriteriaColumn[]`
```

**Copy** (`protocolFrames`): `copiedScoping: 'Copied. PROSPERO does not accept scoping reviews: OSF does.'`, `moreElements: 'More details'`. The Markdown's second line for a scoping review, in place of today's: ``> PROSPERO does not accept scoping reviews. OSF Registries (`https://osf.io/registries`) does. The fields below are in PROSPERO's order.``

**Rules:**
- Page: Population, Concept, Context, General, study designs; the empty waiting slots are the first blocks behind "More details", before the rare fields. A slot is one block (R4). "More details (n filled)" counts them.
- Decided when the page opens, and again only when the read's list of waiting slots changes (the type was saved, here or by somebody else). Never by typing, and not by another save. The element that holds the focus at that moment stays where it is, in either direction (R23): its block is neither moved nor remounted. The section knows it from state set by its own focus and blur events, not by reading `document.activeElement` or a ref during render. The board keeps the column with the focus drawn by the same rule.
- "Go to this field", errors and clashes reach a waiting field as they reach a rare one.
- Board: the same columns, and a **More details** toggle (`aria-expanded`, `aria-controls` the board's pane) in the board's top row, only when a column waits. Open, the waiting columns stand in their usual place. Closing it hides only the columns that are empty at that moment.
- `MoveMenu` offers the columns that are drawn, so a criterion never moves out of sight.
- Chips: letter C for the labels Concept and Context, colours by slot as today; every other label keeps its letter.
- Diagnostic: **Target condition** on the page, in clash notices, change lists, versions and in the copy.
- Copy for PROSPERO and Export: for a scoping review (the type on screen) the line above; an empty waiting slot is left out, a filled one is written; the copy toast is `copiedScoping`. For every other type the text is byte-identical to today's, but for "Target condition".
- No waiting slots in the read (previous API, or any other type): page and board exactly as today.

- [ ] **Step 1: Write the failing tests**

```tsx
// ProtocolDocument
it('a scoping review shows Population, Concept, Context; the other three wait under More details')
it('an outcome written before stays in the page, as a whole element')          // only an exclude filled is enough
it('saving the type moves the empty elements and keeps what is typed in them') // unsaved comparator text: still saved in the next PATCH
it('typing in a waiting element does not move it, nor does a save')
it.each(['comparator_models', 'outcomes', 'timing'])('an empty %s with the focus stays when somebody else saves Scoping')
// focus its description; deliver a refetched read with scoping, its labels and more_slots:
// the same DOM node is in the page, outside "More details", and is document.activeElement;
// the other two are behind "More details"; blur alone moves nothing
it('the way back: an element open behind More details keeps the focus when the type stops being scoping')
it('goes to a clash in a waiting element: More details opens, the field has the focus')
it('a diagnostic review asks for the Target condition; the others for the Condition')
// ProtocolBoard
it('three elements and General, the rest behind More details; open, six in their usual order')
it('Move to… offers the drawn columns only')
it('closing More details keeps a column that got a criterion')
it('a column with the focus stays drawn when the waiting list changes')   // same node, still focused
it('a reader has the toggle too')
// both: 'no more_slots: as today' with previousRead() and an unknown extra key
// ElementLabel: Concept C, Context C, 'Index test' I, 'Setting and intended use' S
// prosperoMarkdown: scoping line; empty outcomes absent, filled comparator present; interventional equals the literal of today
//   diagnostic: 'Target condition' is there and 'Condition studied' is not
// ChangeList, and a clash on ProtocolPage: a diagnostic review names 'Target condition'
// ProtocolPage, copy toast: 'Copy for PROSPERO' on a scoping review shows copiedScoping; on another type today's toast
// frames.test.ts: waitingSlots for the new read, [] for previousRead()
```

- [ ] **Step 2: Run** `npx vitest run frontend/lib/protocol frontend/components/protocol`. Expected: red.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the same, `npm run test:run`, typecheck, lint, both knip modes, `check_copy_keys.py`, `check_ui_primitives.py`, `check_button_scale.py`, `check_file_size.py`. Expected: PASS.
- [ ] **Step 5: Look at it:** `/design-review` of page and board for a scoping review, 1440 and 360 px, light and dark, "More details" open and closed.
- [ ] **Step 6: Commit** `feat(protocol): a scoping review has its own elements on page and board`

---

### Task 7: Has it been reviewed already? Then the browser, the docs and every gate

**Files:**
- Create: `frontend/lib/protocol/existingReviews.ts` + `existingReviews.test.ts`, `frontend/components/protocol/ExistingReviews.tsx`, `frontend/components/protocol/__tests__/ExistingReviews.test.tsx`, `frontend/e2e/flows/protocol-frames.ui.e2e.ts`
- Modify: `frontend/lib/protocol/fields.ts` (`check_similar` is no longer `rare`), `frontend/components/protocol/ProtocolSection.tsx`, `frontend/lib/copy/protocolFrames.ts`, `frontend/e2e/flows/protocol-board.ui.e2e.ts:508`, docs (Step 6)

**Interfaces:**

```ts
export interface SearchSubject {condition: string; keywords: readonly string[]}
/** What the links carry and the page shows; '' when there is nothing to search for. */
export function searchTerms(subject: SearchSubject): string;
export interface ReviewLink {
  id: 'pubmed' | 'edReviews' | 'osf' | 'prospero' | 'cochrane';
  href: string;
  /** `carried`: in the address. `copied`: the person pastes them. */
  terms: 'carried' | 'copied';
  /** What this link searches for, when it is not `searchTerms`. */
  only?: string;
}
export function reviewLinks(subject: SearchSubject, options: {scoping: boolean}): ReviewLink[];   // [] without terms
export function withTodaysCheck(text: string, terms: string, today: Date): {text: string; cursor: number};
```

A candidate question (slice `ask`) has a condition and keywords of its own: it calls the same functions. Build nothing for it.

**Templates** (this file only; `q` is `encodeURIComponent`):

| Link | Address |
|---|---|
| PubMed | `https://pubmed.ncbi.nlm.nih.gov/?term={q}&filter=pubt.systematicreview` |
| ED-Reviews | `https://reviews.epistemonikos.org/en/search?query={q}` |
| OSF | `https://osf.io/search?search={q}&tab=3` (3 = registrations) |
| PROSPERO | `https://www.crd.york.ac.uk/PROSPERO/search` |
| Cochrane Library | `https://www.cochranelibrary.com/advanced-search` |

Checked on 2026-12-24: PubMed answered with its filter on; the ED-Reviews and OSF parameters were read in those sites' own code; PROSPERO answered; Cochrane refuses automated requests and was not seen.

**Copy** (`protocolFrames`):

```ts
existingTitle: 'Has it been reviewed already?',
existingTerms: 'Search terms',
existingNoTerms: 'Fill in the condition or the keywords, and links to search with them appear here.',
linkPubmed: 'PubMed reviews', linkEdReviews: 'ED-Reviews (beta)', linkOsf: 'OSF, for {{terms}}',
linkProspero: 'PROSPERO (copies the terms)', linkCochrane: 'Cochrane Library (copies the terms)',
opensNewTab: 'opens in a new tab',
addCheck: "Add today's check",
addCheckTooLong: 'No room: the field holds 4,000 characters. Shorten it first.',
```

**Rules:**
- Terms: trim, collapse white space, drop `"` `“` `”`; each phrase in straight quotes; a keyword equal to the condition or to another one, ignoring case, is dropped; first 8. `"heart failure" AND ("telemonitoring" OR "remote care")`; one keyword without brackets; keywords alone without the condition; the condition alone.
- The block stands under **Similar reviews**, only when `announcesFrames`. It follows what is typed, saved or not. OSF only when the **saved** type is `scoping`, not one chosen and not saved.
- Links are `<a target="_blank" rel="noreferrer">`. Nothing is requested before a click: no prefetch, no preview, no request of prumo's own. PROSPERO and Cochrane start the copy in the same click and do not prevent the opening. The copy is `useCopyToClipboard().copy(terms)`, the one home for it: a failure shows its toast (`common.copyFailed`), and the terms stay in view to be selected. No copy or state of our own for it.
- `withTodaysCheck` appends, after one empty line when there is text:

```text
24 December 2026. Terms: "heart failure" AND "telemonitoring"
Where I looked: 
What I found: 
```

  The date is the person's own day, written in English (`en-GB`, day, long month, year). The cursor lands after `Where I looked: `, and the field has the focus. Nothing else is ever filled in. It is an unsaved edit like any other.

- [ ] **Step 1: Write the failing tests**

```ts
// existingReviews.test.ts
it.each([...])('builds the terms')                        // the four shapes above, duplicates, nine keywords, quotes, blank items
it('carries the terms encoded, and nothing in PROSPERO or Cochrane')
//  new URL(href).searchParams.get('term') === searchTerms(subject), with é, &, #, %, + and a line break in the condition
it('OSF only for scoping, with one phrase')                // searchParams: search '"heart failure"', tab '3'
it('no terms, no links')
it('the check says when and with which terms, and claims nothing')   // exact text; not /checked|verified|no review|none found/i
it('keeps the text before it and puts the cursor where the person writes')
// ExistingReviews.test.tsx
it('Similar reviews is in view with nothing written in it, before More details')
it('shows the terms and follows the condition as it is typed')
it('no terms yet: the sentence, no link, no button')
it('OSF is there for a saved scoping review; not for another type, nor while Scoping is chosen and not saved')
it('PROSPERO copies and still opens; a failed copy toasts and leaves the terms in view')          // click not default-prevented
it('Add today\'s check fills the date and the terms, focuses the place to write, and Save is offered')
it('over 4,000 characters: nothing changes and it says why')
it('a reader has the links and no button')
it('the previous API: the field alone')
```

- [ ] **Step 2: Run** `npx vitest run frontend/lib/protocol/existingReviews.test.ts frontend/components/protocol`. Expected: red. Then implement and run again with typecheck, lint and both knip modes. Expected: PASS.
- [ ] **Step 3: Commit** `feat(protocol): existing reviews are one click from the question`
- [ ] **Step 4: In the browser**, `protocol-frames.ui.e2e.ts`, with `_fixtures/new-project.ts`; external sites are never opened (`context.route` answers them with an empty page and records the address):

```ts
test("a new project has no type; choosing Scoping by keyboard alone changes page and board")
// 'Choose the review type'; after Save: Population, Concept, Context, General; More details has the rest; reload: the same
test("an old default is confirmed once, from two windows")
// a fresh project, review_type set to 'other' with adminUpdate (_fixtures/supabase-admin.ts); both press Confirm; one version says so; neither shows Confirm
test("the terms go out on the click only, and today's check waits for the person")
test("against the previous API nothing new is offered, and drafting and saving work")
// page.route the protocol read, dropping the two keys and labels.condition_studied; draft route stubbed as in protocol-draft
test("a phone: no sideways scroll, 44px targets")      // 360 x 740: type list open, unconfirmed, links, long terms, board with More details
test("axe is clean in light and dark")                 // the same states
```

  In `protocol-board.ui.e2e.ts:508` Registration now ends in `to register`. Run against this worktree's own page as in Task 5 of the `start` plan (`npm run dev -- --port 8091`). The page needs **this branch's API**: start it from this worktree on a free port, with the local database as Task 1 left it. Without `.env` files, ask the controller. Break one new case on purpose and see it fail. No `E2E …` project of your run is left; stop only the servers you started.
- [ ] **Step 5: Try the five links by hand** once with `"heart failure" AND "telemonitoring"`, in a browser: each opens a search page, and the first three show the terms. If one does not, correct its template or make it `copied`; report what you saw. If you cannot open a browser, say so in the report: the owner tries them on the preview.
- [ ] **Step 6: Docs**, each with `last_reviewed`:
  - `docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-12-24-protocol-ideation-design.md` 4.4, at the links: "OSF gets one phrase, the condition or the first keyword: its search is not Boolean."
  - `docs/adr/0027-protocol-versions.md`: "A save that changes nothing makes no version" gains the one exception, confirming the review type, and why it moves no counter.
  - `docs/reference/protocol-facts.md`: `review_type` is null until chosen or confirmed; a table row "Confirm the review type": id –, `criteria_hash` same, `revision` same, `version` moves.
  - `backend/AGENTS.md`: at "Somebody chose this value", `record_review_type` is the only version without a change; "What a protocol needs" → `protocol_needs`, by type.
  - Stage 1 design `2026-12-22-planning-protocol-design.md` §6.4 (Similar reviews in view; scoping), §6.5 (needed fields, registration apart), §6.6 (columns of a scoping review): one sentence each, pointing to the new spec.
  - `.agents/skills/frontend-ux/SKILL.md` §9 item 13: elements the type does not use wait there too; decided on load and when the type is saved.
- [ ] **Step 7: Run every gate**

```bash
cd "$WT" && npm run typecheck && npm run lint && npm run test:run && npm run build && npm run deadcode && npm run deadcode:production
cd "$WT/backend" && uv run ruff check . && uv run ruff format --check . && uv run pytest tests/unit -q
uv run pytest tests/integration -q -k "protocol or overview or readiness or migration or ai_context or project_details"
uv run python ../scripts/vulture_baseline.py --baseline .vulture_baseline --exec
{ uv run mypy app --ignore-missing-imports || true; } | uv run python ../scripts/mypy_baseline.py --baseline .mypy_baseline
cd "$WT" && for c in protocol_boundary scope_guards layered_arch api_response_envelope response_descriptions file_size retired_symbols copy_keys ui_primitives button_scale frontend_data_path react_query_keys; do
  uv --directory backend run python "../scripts/fitness/check_$c.py" || echo "FAILED $c"; done
bash scripts/docs/check-frontmatter.sh
npm run generate:api-types && git diff --exit-code frontend/types/api
git fetch origin dev && git ls-tree --name-only origin/dev backend/alembic/versions/ | tail -4
git diff --stat origin/dev...HEAD -- docs/ROADMAP.md frontend/components/layout/sidebarConfig.ts frontend/components/articles/ImportMenu.tsx
```

  Expected: green; no baseline grew; 0108 still follows the head of `dev`; the last command prints nothing. Markdownlint and cspell run only if `npx --no-install` finds them; CI runs both.
- [ ] **Step 8: Commit** `test(protocol): frames in the browser; docs follow the review type`

---

## Spec section 8 → tests

| Must be shown | Test |
|---|---|
| Three slots, the others under "More details", page and board | Task 6 `ProtocolDocument`, `ProtocolBoard`; Task 7 e2e 1 |
| Needs neither outcomes nor risk of bias | Task 2 `test_scoping_needs_neither_outcomes_nor_risk_of_bias` |
| PROSPERO copy explains | Task 6 `prosperoMarkdown`, copy toast |
| Target condition | Task 3 page read; Task 6 `ProtocolDocument` |
| Count without registration in all four places | Task 5 header, outline, sidebar and drawer, Overview; Task 2 page and Overview agree |
| Type not chosen, and missing strategy, count | Task 2 `test_a_type_nobody_chose_is_missing`, `test_the_needed_fields_and_their_sections` |
| Confirm records one version, also two at once | Task 3 confirm and race tests; Task 7 e2e 2 |
| A new project stores no type | Task 4 `projectsService`; Task 7 e2e 1 |
| Prompt bytes unchanged for each existing type | Task 1 Step 1 |
| Draft's prompt knows scoping | Task 1 `test_the_draft_is_told_about_scoping` |
| Similar reviews in view | Task 7 `ExistingReviews` |
| Link templates, encoding, terms; OSF for scoping only | Task 7 `existingReviews.test.ts` |
| The check line claims nothing | Task 7 `existingReviews.test.ts` |
| Nothing moves from under the cursor when the type changes | Task 6 `ProtocolDocument`, `ProtocolBoard` focus cases |
| No terms yet; copy failed | Task 7 `ExistingReviews` |
| Enum value stays after a downgrade | Task 1 `test_0108_review_type_scoping_roundtrip` |
| Previous API: nothing new, drafting and saving work | Tasks 4 to 7 with `previousRead()`; Task 7 e2e 4 |
| 360 px, 44 px, keyboard alone, dark, axe | Task 7 e2e 1, 5 and 6 |
