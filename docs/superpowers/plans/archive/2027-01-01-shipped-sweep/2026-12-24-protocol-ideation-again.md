---
status: shipped
last_reviewed: 2026-12-25
owner: '@raphaelfh'
shipped_on: 2026-12-26
---

# Try another question (slice `again`) Implementation Plan

> **Archived: historical record, not the current state.** Shipped in #1166.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Under the review question, the author of the last idea draft can ask for two or three other questions and draft again from one. That draft replaces only text an idea draft wrote and nobody touched since; it empties what the old question left behind, and names what it kept.

**Architecture:** One new service, `protocol_draft_again.py`, answers "is it offered, on which draft, and if not why". The state read, the start, the run before its call and the write under the project lock all ask it. Who last wrote a field comes from the fold over versions that already marks AI text, now giving the version; the draft rows say which versions an idea draft wrote. A suggestion is a draft row of kind `suggest`; a redraw is a row of kind `draft` with `may_replace`. The page adds one component under the review question and new words in the notices.

**Tech Stack:** FastAPI, Pydantic v2, SQLAlchemy 2 async, Postgres (Supabase), Celery, pydantic-ai, React 19 + React Compiler, TanStack Query, Zustand, vitest, Playwright, pytest.

**Spec:** [`docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-12-24-protocol-ideation-design.md`](../../../specs/archive/2027-01-01-shipped-sweep/2026-12-24-protocol-ideation-design.md): "Try another question" in 4.2, its row in 4.8, the start, limits, trace, replacing and releases of section 6, the `again` row of section 8.

## Global Constraints

- **Your seat.** Tasks 1-4: read `$WT/.claude/agents/ship-implementer-backend.md` first. Tasks 5-7: `$WT/.claude/agents/ship-implementer-frontend.md`, and load `frontend-ux`. Where a seat file and this plan differ, this plan wins.
- **Worktree.** `WT=/Users/agent/claude-remote/Apps/prumo/.claude/worktrees/protocol-again`, branch `feat/protocol-again`. Absolute paths; run `pwd` first. Never push. Code facts below are of `dev` 6523700a: find the symbol, not the line.
- **Red first:** every named test is written and seen failing before its implementation step, unless the step says it passes at once.
- **No AI model is called:** `RecordedLlm` and hand-written fixtures. **Database:** No migration (see below). Integration tests run on the database named in this worktree's `backend/.env`; if it is not at head 0110 or later, report `blocked`. Never `make db-fresh`, `make reset-db`, `supabase db reset`, `alembic stamp`.
- English only. Ruff line length 100, Python 3.11 syntax. `npx --no-install`. Never print a `.env`.
- **Layers and locks:** endpoint → service → repository → model. Services `flush()`; the endpoint commits once; the runner commits by itself. Request models `extra="forbid"`, `hide_input_in_errors=True`. Project row first, then the draft or the person; no lock and no open transaction during a model call.
- **Privacy.** The idea, the questions and the choice are the author's: never in a log line, span, error, `details` or another person's read. A log line has ids, codes, counts and type names only.
- Nothing on screen or asked of the model gives a score, a rank, a recommendation or a claim about the literature. Copy is used word for word.
- `frontend/types/api/{openapi.json,schema.d.ts}` are generated (`npm run generate:api-types`) in each task that changes a schema. New response and request keys use `default_factory`, so the generated type leaves them optional.
- React Compiler: no `try/finally` in a hook or component, no `form.watch()`, no ref read or written during render. Copy goes through `t(ns, key)`.
- Before each commit. Backend: `cd "$WT/backend" && uv run ruff check --fix . && uv run ruff format .`, then `check_scope_guards.py`, `check_layered_arch.py`, `check_protocol_boundary.py`, and `scripts/vulture_baseline.py`. Frontend: `npm run typecheck && npm run lint && npm run deadcode && npm run deadcode:production`. Single scripts: `uv --directory backend run python ../scripts/fitness/check_<name>.py`.
- **Not ours:** `sidebarConfig.ts`, `ImportMenu.tsx`, `docs/ROADMAP.md`, `AppShell`, `Topbar`. Commit messages end with the attribution line of the session that commits.

## No migration

Migration 0110 already gave `protocol_drafts` all this slice stores: `kind` takes `suggest`; `may_replace` exists and nothing writes it; `ask_shape` lets a `suggest` row end `asked`; `choice_shape` lets a choice go with kind `draft`, whatever `may_replace` says; `error_code` is free text (0106), so new codes need no CHECK; `result` is JSONB, so it takes the kept fields; `protocol_draft_uses.kind` takes `question`. If an implementer finds otherwise, stop and report: the next free number is 0112 (0111 is taken by another session).

## Who last wrote a field

`last_writes(history)` folds the versions into *field → the version that last wrote it*. A field is **idea text** when that version's number is the `seen_version` of a draft of this project with `source='idea'` and `outcome='done'` (`finish` stores there the number of the version it wrote), and the stored text has not changed since the latest version (`stale`).

| What happens to a field after an idea draft wrote it | Then it is |
|---|---|
| A person saves it, a colleague too, one item of a list, or Confirm on the review type | the person's: kept, and named |
| A connected agent writes it | the agent's: kept, not named |
| A pasted protocol's draft writes it (only possible once it is empty) | pasted: kept, not named |
| "Draft the empty fields" fills it from an idea / from a pasted text | idea text / pasted |
| A change outside the versions (`stale`, `external`), or it is only in the starting point (`baseline`) | nobody's: kept, not named |
| A restore | what it was after the version restored: idea text is idea text again, a person's is a person's |

## When it is offered

One function, `again_basis`, checks in this order, cheap checks first:

1. The project's last `done` idea draft is the caller's, and it is the draft the page named. Else `DRAFTED_AGAIN`.
2. Screening has not begun: `screening_policy.screening_began_at(db, project_id)` is `None` (a stored choice or an answer; enrolment alone does not count). Else `SCREENING_BEGUN`.
3. The review question is idea text, and equals the one in that draft's `result.values`. Else `QUESTION_CHANGED`.
4. **Slice `final` adds "the protocol is not final" here, as one more check with its own code, and nowhere else.** This slice builds nothing for it.

Every place that relies on it calls it: the state read (`again` is an object or null), the start under the project lock (409), the run just before its model call, and the write under the project lock (the draft ends `failed` with the code, and nothing is written). Enrolment locks the project row, and any insert of an assignment waits for that lock through its foreign key, so no screening starts between the last check and the write.

## What announces what

| On the page, or sent | Only when | Previous API |
|---|---|---|
| The link, the panel, `kind: 'suggest'`, `again` in a start | `state.again` is an object | the key is absent: no link; bodies as today |
| Words for a suggestion or a redraw | `draft.kind === 'suggest'`, `draft.replaces` | never |
| Kept fields | `draft.kept_fields` is not empty | absent: none |

- **Old tab, new API:** it cannot send `again`, so it can never replace. A finished redraw reads as a finished draft. A suggestion reads as an ended draft with no questions and no text, so it changes nothing there.
- **Previous worker, new API**, in the minutes of a deploy. It would run a `suggest` row as a draft. So that row's `prompt` has a name and a version and no `system_prompt`: the previous `_draft` stops on the missing key before its call, and the row ends `failed` with nothing written. A redraw it takes fills empty fields only.
- **Rolling back:** no schema step. The previous API cannot read the new codes, so first, with web and worker stopped: `UPDATE public.protocol_drafts SET error_code = 'STOPPED' WHERE error_code IN ('DRAFTED_AGAIN','QUESTION_CHANGED','SCREENING_BEGUN','PROTOCOL_QUESTION_LIMIT')`. Open `suggest` rows need nothing: they end as above.

## Review Focus

1. **Somebody edits a criterion, or the question, while the redraw runs** → that criterion is kept and named; an edited question means nothing at all is written. Tests: Task 2.
2. **Screening starts while the redraw runs** → nothing is written, and the page says why. Tests: Task 2, on two real sessions.
3. **A reply with no usable value for a replaceable field, also from a chosen question** → not one field is emptied. Tests: Task 2, both ways.
4. **Two tabs: one redraws, the other then presses its old question** → refused before any call, because it names the older draft. Tests: Tasks 1 and 5.
5. **An ordinary draft, an old tab or a colleague** → never replaces, never sees the idea or the questions. Tests: Tasks 1, 2 and 4.

## Rulings

Made while planning. "Behaviour" marks what a person could notice.

| # | Ruling | Why | Cost if wrong |
|---|---|---|---|
| R1 | A start names the draft it reconsiders: `again: <draft id>`. The server derives `may_replace` from it | One key carries both "may replace" and "from which state", so a stale tab is refused and an old one cannot replace | One field and one comparison |
| R2 | **Behaviour.** The question must also equal the one that draft proposed, not only be idea text | After a restore to an older idea draft's question, the kept idea is another one's | One condition |
| R3 | **Behaviour.** A colleague's "Draft the empty fields" from an idea makes theirs the last idea draft. The first author loses the offer, and the colleague gets it only if the question is as their draft proposed | The spec's words, "the author of the last idea draft that wrote something" | One query |
| R4 | **Behaviour.** Suggestions stay until a newer idea draft writes, or the offer ends; not at the next save. A failed redraw brings the same ones back | Saving other edits first is what a careful person does | One condition |
| R5 | **Behaviour.** The reply itself must have a value for at least one replaceable field, or nothing changes, not even emptying. With a choice, its question and review type do not count: code sets those | "The whole reply is empty or unusable": one that only answers kept fields, or repeats the choice, is as empty for the page | One condition |
| R6 | **Behaviour.** Named as kept: fields an idea draft can fill, not empty, last written by a person, a colleague too. Agent and pasted text stays, unnamed | The sentence says "you changed it" | One filter |
| R7 | **Behaviour.** The kept fields are named until the protocol is saved again or another draft or suggestion starts, as the "Drafted with AI" line is | The list is kept with the draft, so it survives a reload | Showing one more older draft |
| R8 | **Behaviour.** The offer is checked once more just before each model call | A redraw that can no longer be written should not cost a call; it gives its draft use back | None |
| R9 | A failed suggestion keeps its question use; a redraw refused at the write keeps its draft use | The call was made (ADR 0028) | None |
| R10 | **Behaviour.** The link is hidden while the question has an unsaved edit. Other unsaved edits do not matter: the existing clash choice covers a field that is both edited and replaced | The page would offer to replace what is being typed | One condition |
| R11 | While the offer stands, the idea lives in the panel only; when it ends, an unused text comes back as a kept text for 7 days | "One idea in one place", and no typed text is lost | One condition in the read |
| R12 | A suggestion takes the project's one open draft slot, for at most about 40 seconds | It is a draft row; a second running thing would need a second index | A partial index |

## File Structure

| File | Holds |
|---|---|
| `backend/app/services/protocol_draft_again.py` (new) | the offer, the idea fields, what a redraw writes and what it kept |
| `backend/app/services/protocol_history.py` | `last_writes`, from which `field_origins` derives |
| `backend/app/services/protocol_draft_{service,runner,question}.py`, `llm/prompts/protocol_question.py` | start and state; the suggestion run and the replacing write; the second wording |
| `frontend/lib/copy/protocolAgain.ts` (new) | every new sentence |
| `frontend/components/protocol/TryAnother.tsx` (new) | the link and the panel |
| `frontend/components/protocol/DraftOutcome.tsx` (new) | `DoneLine` and `RunningLine`, moved out of `ProtocolNotices.tsx`, with the kept fields |

---

### Task 1: Whose text it is, when it is offered, and a start that may replace

**Files:**
- Create: `backend/app/services/protocol_draft_again.py`, `backend/tests/integration/test_protocol_draft_again.py`
- Modify: `protocol_history.py`, `protocol_draft_repository.py`, `protocol_draft_service.py`, `schemas/protocol_draft.py`, `schemas/common.py` (`ApiErrorCode`), `api/v1/endpoints/protocol_draft.py`, generated API types
- Test: also `tests/unit/test_protocol_history.py`, `tests/unit/test_protocol_draft_endpoint_unit.py` (two cases assert the exact arguments of `start_draft`), `tests/integration/test_protocol_draft_{start,api}.py` (its `may_replace` 422 case stays; the key is still unknown)

**Interfaces:**

```python
# services/protocol_history.py
def last_writes(history: Sequence[VersionFacts]) -> dict[str, VersionFacts]   # field_origins maps it to Writer
def changed_since(history: Sequence[VersionFacts], number: int) -> set[str]   # moved out of _still_empty, which calls it

# repositories/protocol_draft_repository.py
@dataclass(frozen=True, slots=True)
class IdeaDraft:
    id: UUID
    created_by: UUID
    created_at: datetime
    version: int              # seen_version: the version it wrote
    question: str | None      # result.values of the review question

async def idea_drafts(self, project_id: UUID) -> list[IdeaDraft]    # source idea, outcome done; newest first
# add(..., may_replace: bool)

# services/protocol_draft_again.py
RefusedAgain = Literal["DRAFTED_AGAIN", "QUESTION_CHANGED", "SCREENING_BEGUN"]
@dataclass(frozen=True, slots=True)
class Basis:
    draft: IdeaDraft
    state: LiveState
    idea_fields: frozenset[str]        # every field whose text is idea text now
async def again_basis(db, project_id, *, user_id: UUID, draft_id: UUID | None) -> Basis | RefusedAgain
    """``draft_id``: the draft the caller named; None, in the state read, takes the last one."""

# schemas/protocol_draft.py, ProtocolDraftStart
again: UUID | None      # default_factory None
```

**Rules:**
- `field_origins`, `ai_marked_fields` and `protocol_is_empty` keep their results: their present tests pass unchanged.
- `start_draft` takes `again: UUID | None`. Order: project lock, repeated request, **offer**, choice guard, running check, worker, limit, insert. A repeat answers before the offer is looked at.
- A refusal is a 409 with the code and no `details`. A missing, foreign or older draft id is `DRAFTED_AGAIN`: the id is only compared, never looked up, so it tells nothing.
- Schema: `again` with `kind: 'ask'` is 422; `again` with a text of `PROTOCOL_MIN_CHARS` (1,000) or more is 422. `kind: 'suggest'` stays 422 until Task 3.
- The row stores `may_replace = again is not None`. Until Task 2 such a draft fills empty fields only, and no page sends it.

- [ ] **Step 1: Write the failing tests**

```python
# test_protocol_history.py
def test_the_last_write_is_the_version_that_made_it()            # draft v1, edit v2 of one field: {a: 1, b: 2}
def test_restores_bring_back_and_nobodys_versions_forget()       # v3 restores 1: a -> 1; baseline, external
# test_protocol_draft_again.py
async def test_offered_to_the_author_of_the_last_idea_draft()    # Basis; idea_fields == what it filled
async def test_not_offered(change, code)                         # parametrized:
    # not the author, no idea draft, only a pasted draft, an older id: DRAFTED_AGAIN
    # question saved by the author, by a colleague, by an agent, changed outside: QUESTION_CHANGED
    # a stored screening choice, or one answer without a stored choice: SCREENING_BEGUN (a record only enrolled: still offered)
async def test_another_projects_drafts_count_for_nothing()       # same author, newer idea draft in B: A unchanged; B's id in A: DRAFTED_AGAIN
async def test_whose_text_it_is(change, field_stays_idea_text)   # one case per row of "Who last wrote a field"
async def test_a_restore_to_an_older_question_is_not_offered()   # R2; restored back, or drawn again word for word: offered
async def test_another_edited_field_leaves_the_offer()
# test_protocol_draft_start.py
async def test_a_start_that_names_the_draft_may_replace()        # may_replace true, with own words and with a choice
async def test_any_other_start_may_not()                         # text, choice, ask: false
async def test_a_refused_start_stores_nothing_and_takes_no_use(code)
async def test_the_same_request_again_answers_even_when_the_offer_is_gone()
async def test_an_older_draft_named_by_a_second_tab_is_refused()
# test_protocol_draft_api.py
async def test_again_is_refused_with_its_code()                  # 409, error.code, no text in the body
async def test_again_takes_no_ask_and_no_long_text()             # 422; 999 characters pass
async def test_again_is_for_managers()                           # 403 reviewer, outsider
# test_protocol_draft_endpoint_unit.py
async def test_a_start_passes_the_draft_it_reconsiders_on()
```

- [ ] **Step 2: Run** `cd "$WT/backend" && uv run pytest tests/unit/test_protocol_history.py tests/unit/test_protocol_draft_endpoint_unit.py tests/integration/test_protocol_draft_again.py tests/integration/test_protocol_draft_start.py tests/integration/test_protocol_draft_api.py -q`. Expected: FAIL on the new names; after the implementation, PASS.
- [ ] **Step 3: Implement**, generate the API types, run the gates.
- [ ] **Step 4: Commit** `feat(protocol): know which text an idea draft wrote, and when it may be redrawn`

### Task 2: The redraw replaces, empties and keeps

**Files:**
- Modify: `protocol_draft_again.py`, `protocol_draft_runner.py`, `protocol_page_service.py` (the AI mark), `schemas/protocol_draft.py` (`DraftErrorCode` gains the three codes), `frontend/components/protocol/draftCopy.ts` and `frontend/lib/copy/protocolAgain.ts` (`FAILURES` must name each code or typecheck fails), `frontend/lib/copy/index.ts`, generated types
- Test: `test_protocol_draft_runner.py`, `tests/unit/test_protocol_draft_again_unit.py` (new)

**Interfaces:**

```python
# services/protocol_draft_again.py
@dataclass(frozen=True, slots=True)
class Redraw:
    edits: dict[str, ProtocolFieldValue]    # to write, cleared fields included; empty: write nothing
    filled: list[str]                       # fields the reply gave a value for, changed or not; empty with no edits
    kept: list[str]
def redraw(basis: Basis, values: Mapping[str, ProtocolFieldValue],
           empty: Mapping[str, ProtocolFieldValue], *, replied: Collection[str], seen_version: int) -> Redraw
    """``empty``: today's answer for the fields still empty (``_still_empty``).
    ``replied``: the fields the reply itself gave a value for."""
```

**Rules:**
- `_write` under the lock, for a `may_replace` draft: `lock_open`, `_still_manager`, `again_basis` (a code raises `_GivenUpError(code)`), then `redraw`. Every other draft keeps today's path untouched.
- Replaceable = `basis.idea_fields` within the fields an idea draft can fill (`DRAFT_RULES`), minus `changed_since(history, seen_version)`.
- `replied` is taken from the accepted values **before** `_as_chosen` adds the choice, and with a choice leaves out the two fields it sets. If it has no replaceable field: no edits, outcome `nothing` (R5). Else the edits are `empty`, the replaceable values that differ, and `canonical_value(key, None)` for each replaceable field with no value. No edits after all: `nothing`.
- With a choice and something replied, `_as_chosen` holds as today. If the review type is the person's, it stays, and is named.
- An emptied field is still idea text for the next redraw, but `read_protocol` leaves an empty field out of `ai_fields`, so it carries no AI mark. `ai_marked_fields` does not change.
- `kept`: fields an idea draft can fill, not empty after the write, last written by an `edit` version. Stored as `result["kept"]` (keys only). The reply's values for them stay in `result["values"]`, as today.
- All in one `versioned_write` with origin `ai_draft`: one version, marked AI, restorable. The three codes are raised before any column is written.
- `_draft` asks `again_basis` again before the call (R8). `trace.snapshot` is still unset then, so the existing failure path gives the draft use back.
- Failure copy, in `protocolAgain`: `QUESTION_CHANGED` "The review question was changed meanwhile, so nothing was replaced."; `SCREENING_BEGUN` "Screening has begun, so nothing was replaced."; `DRAFTED_AGAIN` "The protocol was drafted again meanwhile, so nothing was replaced."

- [ ] **Step 1: Write the failing tests**

```python
# test_protocol_draft_again_unit.py: redraw() on hand-made states
def test_replaces_idea_text_and_fills_what_is_empty()
def test_a_field_with_nothing_new_is_emptied()                   # text "", list [], review type None
def test_a_reply_with_nothing_replaceable_changes_nothing()      # only kept fields; only invalid; {}
def test_a_list_with_one_item_edited_is_the_persons()            # kept and named
def test_agent_pasted_and_outside_text_stays_unnamed()
def test_the_same_text_counts_as_filled_when_something_else_changed()
# test_protocol_draft_runner.py
async def test_a_redraw_is_one_version_and_can_be_restored()     # +1 version; restore gives the old text back
async def test_stale_criteria_go()                               # old inclusion and exclusion criteria, none in the reply: []
async def test_what_changed_meanwhile_is_kept(who)               # author's save, colleague's save: kept and named; agent: kept
async def test_an_edited_question_writes_nothing()               # failed / QUESTION_CHANGED, versions unchanged, use stays
async def test_a_screening_that_begins_meanwhile_writes_nothing()     # a screening choice stored during the call
async def test_screening_waits_for_the_write(start)               # two sessions; a stored choice, a first answer: each blocks until the redraw commits
async def test_refused_before_the_call_gives_the_use_back()      # a screening choice stored before the run: no llm call, no 'draft' use
async def test_a_reply_that_is_no_use_changes_nothing(end)       # empty, invalid, error, timeout
async def test_a_choice_with_a_reply_of_no_use_changes_nothing(reply)  # only a kept field; only the question and type: nothing, versions unchanged
async def test_an_emptied_field_has_no_ai_mark()                 # not in read_protocol().ai_fields; replaced ones are
async def test_an_ordinary_idea_draft_replaces_nothing()         # over a colleague's idea text; may_replace false
async def test_a_persons_review_type_stays_and_is_kept()         # Confirm, then a choice of another type
async def test_a_protocol_whose_type_was_emptied_still_reads()   # read_protocol with review_type None
async def test_a_redraw_after_a_redraw()                         # offered again on the newer draft
```

- [ ] **Step 2: Run** `uv run pytest tests/unit/test_protocol_draft_again_unit.py tests/integration/test_protocol_draft_runner.py tests/integration/test_protocol_draft_again.py -q`, then `npm run typecheck` and the copy gate. Expected: red, then PASS.
- [ ] **Step 3: Commit** `feat(protocol): a redraw replaces only what an idea draft wrote`

### Task 3: Suggest other questions

**Files:**
- Modify: `llm/prompts/protocol_question.py`, `protocol_draft_question.py`, `protocol_draft_runner.py`, `protocol_draft_service.py`, `schemas/protocol_draft.py` (`kind` takes `suggest`; `DraftErrorCode` gains `PROTOCOL_QUESTION_LIMIT`), `schemas/common.py`, the endpoint's 409 and 429 descriptions, `draftCopy.ts` and `protocolAgain.ts`, generated types
- Test: `tests/unit/llm/test_protocol_question_prompt.py`, `tests/unit/test_protocol_draft_question.py`, `test_protocol_draft_{start,runner,api,limit}.py` (the `suggest` case of its 422 list goes)

**Interfaces:**

```python
# llm/prompts/protocol_question.py
def suggest_system_prompt() -> str
def render_suggest_prompt(text: str, current: str) -> str      # protocol_draft.render_user_prompt(text, current)
SUGGEST_VERSION: str
# services/protocol_draft_question.py
async def ask_question(*, text, ..., current: str | None = None) -> Asked
    """``current``: the question the protocol has now; then the reply is read as suggestions."""
```

**Rules:**
- The question step's own prompt and `VERSION` do not change by a byte. The other wording shares every line but the answerable paragraph, in place of which it says: "The researcher already has the question inside <chosen_question> and wants others. Always reply with answerable false and two or three candidate questions. None of them may ask what that question asks. The questions must differ in what one would find out, not in wording." `NAME` stays `protocol_question`; the version tells them apart.
- With `current`: `answerable` is ignored; a candidate equal to `current` (case and spaces aside) is dropped; fewer than two left is `unusable`.
- Start with `kind: 'suggest'`: needs `again` and a text, takes no choice. It takes no draft use. On the deployment's key, `locked_full_until(kind="question")` not `None` → 429 `PROTOCOL_QUESTION_LIMIT` with `details.limit_until`, no row. It is not refused for drafts used up.
- Run, for `kind == "suggest"`: `_engine`, `again_basis` (a code ends it), the limit once more and the question use, commit, `ask_question` with the question of the protocol, `keep_question`, then end `asked`. It never reaches `_draft`. `_question`'s "take the use" part becomes one helper that both kinds call.
- Other endings: `limit` → `PROTOCOL_QUESTION_LIMIT`, `timeout` → `TIMEOUT`, `unusable` → `INVALID_OUTPUT`, `failed` → `DRAFT_FAILED`. A question use once taken stays.
- The stored `prompt` is `{name, version}`, with no `system_prompt` (see "Previous worker"); the question's record keeps the whole prompt, as today.
- `_end_as_asked` takes over the end; its "the protocol got text meanwhile" check is for `ask` only.

- [ ] **Step 1: Write the failing tests**

```python
def test_the_question_prompt_is_byte_identical()                 # sha256 of system_prompt() and VERSION, taken before the change
def test_the_suggest_prompt_says_each_rule()                     # its three lines; no "When in doubt"
def test_both_forbid_the_same()                                  # every "- Never" line in both
def test_neither_text_can_close_a_fence()                        # idea and current question
def test_the_present_question_is_not_offered_again()             # case and spacing differ; one left: unusable
def test_answerable_is_not_an_answer_to_a_suggestion()           # true with three candidates: vague
async def test_a_suggestion_takes_no_draft_use()                 # also with 10 drafts used
async def test_the_21st_suggestion_is_refused_before_any_call()  # 429, code, time, no row
async def test_own_key_is_never_refused_for_questions()
async def test_a_suggestion_needs_the_draft_it_reconsiders()     # 422 without again, with a choice, without a text
async def test_a_suggestion_never_drafts()                       # one call, question prompt; versions unchanged; asked
async def test_a_failed_suggestion_says_why_and_costs_no_draft(ending, code)   # four endings; uses == ['question'] or []
async def test_nothing_is_asked_once_the_offer_is_gone()         # question edited, screening begun: no call, no use
async def test_no_transaction_is_open_during_the_call()
async def test_two_runs_at_the_last_question_use_make_one_call() # two projects at once
async def test_the_trace_names_the_suggest_prompt()
async def test_nothing_of_the_text_is_logged()
async def test_a_worker_that_does_not_know_suggest_writes_nothing()   # the row set to kind 'draft' by SQL, then run: failed, no call
async def test_suggest_choose_redraw()                           # suggest -> asked -> choice with again -> one version with the chosen question
```

- [ ] **Step 2: Run** the six test files. Expected: red, then PASS.
- [ ] **Step 3: Commit** `feat(protocol): suggest other questions without drafting`

### Task 4: The state read says it

**Files:** `schemas/protocol_draft.py`, `protocol_draft_service.py`, `protocol_draft_repository.py`, generated types, `frontend/test/helpers/protocolDraft.ts` (defaults). Test: `test_protocol_draft_api.py`, `test_protocol_draft_again.py`.

**Interfaces:**

```python
class ProtocolDraftAgain(BaseModel):
    """What the caller may reconsider: only for the author of the last idea draft."""
    draft_id: UUID                     # what a start sends as ``again``
    version: int                       # the protocol version this was read at
    idea: str
    ask: ProtocolDraftAsk | None       # the newest suggestions
    questions_until: datetime | None   # no question use left on the deployment's key until then
# ProtocolDraftState.again: ProtocolDraftAgain | None      (default_factory None)
# ProtocolDraftRead.replaces: bool; .kept_fields: list[str]   (default_factory)
# LatestDraft.kept: list[str]        # result["kept"], read as "skipped" is
# AskedDraft.kind: DraftKind
```

**Rules:**
- `again` is computed last: null at once when a draft runs, unless it is the caller's own suggestion, so that the panel stays while it waits.
- `idea`: the text of the caller's newest `suggest` or `may_replace` row made after the basis draft, else the basis draft's. `ask`: their newest `suggest` row after it that ended `asked`. A later failed one does not take them away (R4). One scoped query each, by project and `created_by`; the polled `latest` still defers every large column.
- `_left` never puts a suggestion's questions in `draft.ask`: those are for the start box and the line above the document. An own `suggest` or `may_replace` row that wrote nothing counts as left while it is `recent`. Its `input_text` is null while `again` stands and is given back once it does not (R11).
- To anybody else an ended suggestion is no news. `kept_fields` is empty for anybody but the author; `replaces` is for all.
- `asks` and every present key keep their meaning.

- [ ] **Step 1: Write the failing tests**

```python
async def test_the_state_offers_it_with_the_kept_idea()
async def test_each_reason_not_to_offer_reads_null()             # the cases of test_not_offered
async def test_it_stays_while_my_suggestion_runs_and_goes_while_a_draft_does()
async def test_suggestions_are_in_again_only()                   # draft.ask and kept.ask null
async def test_a_save_of_another_field_keeps_the_suggestions()
async def test_a_failed_redraw_brings_the_same_suggestions_back()
async def test_a_done_redraw_ends_them()                         # new draft_id, ask null, idea is the redraw's
async def test_an_unused_text_comes_back_when_the_offer_ends()   # input_text null before, the text after; not after 7 days
async def test_no_question_left_says_until_when()                # own key: null
async def test_kept_fields_survive_a_reload_until_the_next_save()
async def test_another_projects_suggestions_are_not_mine_here()  # same author, project B: A's idea and ask unchanged
async def test_an_ended_suggestion_is_no_news_to_a_colleague(end)     # asked, failed: draft and kept are null
async def test_a_colleague_reads_no_idea_no_question_no_kept_field()   # marker text in no response of theirs
```

- [ ] **Step 2: Run** both files and `test_protocol_draft_start.py`, then generate the types and `npm run typecheck`. Expected: red, then PASS.
- [ ] **Step 3: Commit** `feat(protocol): the draft state says when another question can be tried`

### Task 5: The page's requests, and what the notices say

**Files:**
- Create: `frontend/components/protocol/DraftOutcome.tsx` (`DoneLine` and `RunningLine` move there; removed from `ProtocolNotices.tsx`)
- Modify: `stores/protocolStartText.ts`, `hooks/protocol/useProtocolDraft.ts`, `ProtocolNotices.tsx`, `draftCopy.ts`, `lib/copy/protocolAgain.ts`
- Test: `test/hooks/useProtocolDraft.test.tsx`, `__tests__/ProtocolNotices.draft.test.tsx`

**Interfaces:**

```ts
interface DraftRequest {text: string; kind: 'ask' | 'draft' | 'suggest'; choice: ...; again?: string}
type StartHow =
  | {own: true; text?: string; again?: string}
  | {choice: ...; text: string; again?: string}
  | {suggest: true; text: string; again: string}
  | undefined;
// DraftRefused.why also: {again: 'DRAFTED_AGAIN' | 'QUESTION_CHANGED' | 'SCREENING_BEGUN'} | {questionsUntil: string}
```

```ts
// protocolAgain.ts, besides the failures of Tasks 2 and 3
runningSuggest: 'The AI is looking for other questions. Nothing in the protocol changes.',
runningRedraw: 'The AI is drafting again. It replaces only text that an earlier draft from an idea wrote.',
kept: 'Kept because you or a colleague changed it. Check it against the new question.',
nothingReplaced: 'The AI gave back nothing it could use, so nothing was changed.',
```

**Rules:**
- The request id is one per text, kind, choice **and** `again`. A given-back id never serves a request with `again` or of kind `suggest`, and `kindFor` ignores both.
- `sendDraft` sends `again` and `suggest` only as given, and `StartHow` with them exists only where `state.again` does. A 409 with one of the three codes, or a 429 `PROTOCOL_QUESTION_LIMIT`, reads the state again and says that reason; `refusalSentence` has the words.
- `settle` first drops the request. For a `suggest` or `replaces` draft with no `input_text` it stops there: it never clears or fills the start box's text. With one (the offer ended), it is a kept text as any other, and `endedSentence` says why.
- `endedSentence` answers `nothingReplaced` for a `replaces` draft that ended `nothing`. The panel says it (Task 6); once the offer has ended, the kept text's line does.
- The running line says which of the three it is, to everybody. It is not drawn for the caller's own suggestion: the panel says it.
- Under the done line, one item per kept field: its label as a link button (`useGoToField`), then `kept`. The list scrolls inside a bounded height on a phone, as the clash list does. It follows the done line's own rules: gone after the next save, waiting while the page has unsaved edits and an older text.

- [ ] **Step 1: Write the failing tests**

```tsx
it('one id per text, kind, choice and draft reconsidered')              // the same twice: one id
it('a given-back id never serves a suggestion or a redraw')
it('sends what it reconsiders, and only then')                          // three bodies, exact keys
it('a refusal says its own reason, and reads the state again')          // three codes; the limit with its time
it('a suggestion leaves the text in the start box alone')               // held text kept through running, asked and failed
it('a text whose offer ended comes back as a kept text, with why')     // failed codes; nothing: nothingReplaced, never draftNothing
it('says a suggestion or a redraw runs, to a colleague too')
it('names each kept field with a link that goes to it')                 // review type too; press: focus in the field
it('the kept fields are there after a remount, and gone after a save')
it('a redraw over an unsaved edit of the same field asks which to keep')  // the existing clash, both texts shown
it('the previous API: the notices of today')                            // previousDraftState(): same markup
```

- [ ] **Step 2: Run** `npx --no-install vitest run frontend/components/protocol frontend/test/hooks`, typecheck, lint, both knip modes, `check_copy_keys.py`, `check_file_size.py`. Expected: red, then PASS. `StartHow` members with no caller yet are types, which knip does not report on their own.
- [ ] **Step 3: Commit** `feat(protocol): say what a redraw did and what it kept`

### Task 6: Try another question, on the page

**Files:**
- Create: `frontend/components/protocol/TryAnother.tsx`, `frontend/components/protocol/__tests__/TryAnother.test.tsx`
- Modify: `ProtocolField.tsx` (under the review question only), `AskedQuestions.tsx` (optional `title` and `lead`), `lib/copy/protocolAgain.ts`, `hooks/protocol/headerFocus.ts` (the running line's id), `hooks/protocol/useAskedQuestions.ts` (its re-read becomes `useReadPast(projectId, id, at, version)`, used by both)

```ts
link: 'Try another question',
lead: 'The AI can suggest other questions from your idea. Nothing in the protocol changes until you draft from one.',
idea: 'Your idea',
suggest: 'Suggest questions',
retry: 'Suggest again',
waiting: 'Looking for other questions. You can leave this page; it goes on.',
title: 'Other questions your idea could be',
titleLead: 'Drafting from one replaces the text an earlier draft from an idea wrote. What you or a colleague changed stays.',
ownWords: 'Draft from my own words',
ownWordsNote: 'This also replaces that text.',
limit: "You have used today's question suggestions. The next is free {time}.",
failed: 'The AI could not suggest other questions.',
close: 'Close',
```

**Rules:**
- Shown when `state.again` is an object, `ai_fields` has the review question, that field has no unsaved edit (R10), and the caller can edit. When the page's protocol version passes `again.version`, `useReadPast` reads the draft state again, once per `draft_id` and version; typed text and an open panel stay meanwhile.
- A link-styled button with `aria-expanded`; the panel opens in place, inside the page's own width, with minimal colour. It starts open when there are suggestions, one is running, or the last own suggestion or redraw failed or gave nothing. Closing holds until the `draft_id` changes.
- Form: the idea in a textarea, at most 999 characters, with the existing counter pattern; **Suggest questions**. What is typed lives in the start-text store under a key of its own, so a remount keeps it and leaving warns as for any unsent text; a start that is accepted drops it, since the server has it.
- Waiting: `waiting` takes the focus of the button that was pressed, and hands it to the outcome (`useFocusHandOff`).
- Suggestions: `AskedQuestions` with `title` and `lead`, its starts carrying `again`. "Change my idea" there shows the form again, with the idea; nothing is sent.
- After a failed or refused suggestion: the reason, **Draft from my own words** with its note, and **Suggest again** when time or another try can help. With `questions_until` set: `limit` with the time, own words, and no suggest button. With an `engine_problem`: `NoEngine` in place of the draft buttons; at the drafts' limit suggesting still works.
- Own words send `kind: 'draft'` with `again`: never asked again, never a suggestion first.
- Starting a redraw takes the panel away. If its button had the focus, the running line takes it. One that failed or gave nothing brings the panel back open, with `endedSentence` over the same suggestions, or over the form when there are none.
- Every control is off while a start is on its way. Targets 44 px on touch.

- [ ] **Step 1: Write the failing tests** (with `mountDraft`)

```tsx
it('is under the review question, for its author only')                 // again null, absent, reader: no link
it('goes while the question is being edited, and comes back; another unsaved edit does not hide it')
it('suggest sends the idea as typed, and drafts nothing')               // one POST: kind suggest, again
it('999 characters at most')
it('waits, then shows two or three questions, and the title has the focus')
it('draft from a question sends the choice and what it reconsiders')
it('a failed suggestion says why, and own words are not asked again')   // body kind draft, again; one POST
it('no question left: the time, own words, no suggest button')
it('drafts used up: suggesting works, drafting says until when')
it('a failed redraw opens it again with the same questions and why')
it('a redraw that gave nothing says so there, also after a remount')    // nothingReplaced, with questions and with own words
it('refused because screening began: the link goes and the reason is said')
it('a remount in each state draws the same, typed text too')            // form, waiting, questions, failed
it('a save elsewhere keeps the questions and the open panel')
it('a newer version reads the state once, and the link goes when it is no longer offered')   // exactly one GET per version
it('a second tab that redrew: the old question is refused and the panel follows')
it('shows no score, rank or recommendation')
it('the previous API: the field of today')
```

- [ ] **Step 2: Run** as in Task 5, plus `check_ui_primitives.py` and `check_button_scale.py`. Look at it at 360 px and full width, light and dark. Expected: red, then PASS.
- [ ] **Step 3: Commit** `feat(protocol): try another question`

### Task 7: The browser, the docs and every gate

**Files:** Create `frontend/e2e/flows/protocol-again.ui.e2e.ts`. Modify `frontend/e2e/_fixtures/draft-route.ts` (a state with `again`), `docs/adr/0028-protocol-draft-key.md`, `docs/reference/deployment.md`, `backend/AGENTS.md`, `.agents/skills/frontend-ux/SKILL.md`, `docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-12-22-planning-protocol-design.md`, `backend/.vulture_baseline` only if it shrinks.

- [ ] **Step 1: Browser tests.** The draft routes are stubbed; the page comes from this worktree (`npm run dev -- --port 8091`); the API from a checkout at the shared database's revision, removed afterwards. Without `.env` files, ask the controller.

  1. By keyboard alone: the link, change the idea, suggest, reload, the same questions, draft from the second, the new text, the kept fields, a link to one of them.
  2. A failed suggestion, then own words. A used-up limit with its time.
  3. A redraw that ends `SCREENING_BEGUN`: the old text is there, and the reason.
  4. An unsaved title while a redraw lands: the title is still there.
  5. The previous API: no link, a draft and a save work.
  6. At 360 px and wide, light and dark, for the form, the questions, the failure and the kept fields: `expectFitsPhone`, 44 px targets, `violations` empty.

  Break one on purpose and see it fail. The replacing itself is not seen in a browser: Task 2 proves it on Postgres. Say so in the PR.
- [ ] **Step 2: Docs.**
  - ADR 0028, amended with the date: a suggestion is a question call with no draft use, refused at the start when none is left; a redraw is one draft use; both on the limits that exist.
  - `deployment.md`: `PROTOCOL_DRAFT_DAILY_LIMIT` does not count suggestions. No new setting. The rollback step above.
  - `backend/AGENTS.md`: "Whether a protocol may be redrawn, and which text is an idea draft's → `protocol_draft_again.again_basis`; never re-derived. Only a start that names the draft may replace."
  - `frontend-ux`: the panel under a field, and the kept list. Stage 1 design: one note with a link to the spec. Not ROADMAP.
- [ ] **Step 3: Run every gate**

```bash
cd "$WT" && npm run typecheck && npm run lint && npm run test:run && npm run build && npm run deadcode && npm run deadcode:production
cd "$WT/backend" && uv run ruff check . && uv run ruff format --check . && uv run pytest tests/unit -q
uv run pytest tests/integration -q -k "protocol or overview or migration or privilege or trace_privacy or screening_config"
uv run alembic check
uv run python ../scripts/vulture_baseline.py --baseline .vulture_baseline --exec
{ uv run mypy app --ignore-missing-imports || true; } | uv run python ../scripts/mypy_baseline.py --baseline .mypy_baseline
cd "$WT" && for c in protocol_boundary scope_guards layered_arch api_response_envelope response_descriptions file_size retired_symbols copy_keys ui_primitives button_scale frontend_data_path react_query_keys; do
  uv --directory backend run python "../scripts/fitness/check_$c.py" || echo "FAILED $c"; done
bash scripts/docs/check-frontmatter.sh
npm run generate:api-types && git diff --exit-code frontend/types/api
git diff --stat origin/dev...HEAD -- backend/alembic docs/ROADMAP.md frontend/components/layout frontend/components/articles/ImportMenu.tsx
```

  Expected: green, no baseline grew, and the last command prints nothing.
- [ ] **Step 4: Commit** `test(protocol): another question in the browser; docs say what a redraw may touch`. The PR body carries the rollback step.

---

## Spec → tests

| Must be shown (4.2, 4.8, 6, 8) | Test |
|---|---|
| Offered and not offered, each condition | Task 1 `test_not_offered`, `test_whose_text_it_is`; Task 4; Task 6 first three |
| Every condition at the start and at the write | Task 1 refused starts; Task 2 edited question, screening |
| Suggestions never start a draft | Task 3 `test_a_suggestion_never_drafts`, `test_a_worker_that_does_not_know_suggest_writes_nothing`; Task 6 |
| Own words after a failed suggestion are not asked again | Task 6; Task 7 e2e 2 |
| The 21st suggestion calls nothing; a failed one costs no draft | Task 3 |
| An ordinary idea draft over a colleague's replaces nothing | Task 2 |
| One version, restorable; only idea text is replaced; pasted, agent and edited text stay | Tasks 1 and 2 |
| Stale AI criteria go; empty or failed reply changes nothing | Task 2 `test_stale_criteria_go`, `test_a_choice_with_a_reply_of_no_use_changes_nothing` |
| Nothing written, with the reason | Task 5 kept text; Task 6 'gave nothing' and 'refused because'; Task 7 e2e 3 |
| Kept fields named, with links, after a reload too | Tasks 2, 4 and 5; Task 7 e2e 1 |
| Suggestions survive a reload and come back after a failed redraw | Tasks 4 and 6 |
| Double press, repeated request, two tabs; unsaved edits | Task 1 last two starts; Tasks 5 and 6; Task 7 e2e 4 |
| No text, question or kept field to a colleague, nor in logs; the suggestion's trace | Tasks 3 and 4 |
| Previous API and old tab | Task 1 "any other start"; Tasks 5 and 6 last; Task 7 e2e 5 |
| 360 px, 44 px, keyboard, dark, axe | Task 7 e2e 1 and 6 |

## Not verified while planning (nothing was run)

- Every reader of a null review type. The column is nullable, and `labels_for`, `waiting_slots`, `review_type_chosen` and `ReviewTypeField` take null; Task 2 tests the protocol read.
- That text stored by a draft equals the text in its `result.values` character for character. `_still_empty` already compares the two shapes; `test_offered_to_the_author_of_the_last_idea_draft` fails if not.
- That the default model gives two usable questions that differ from the present one. If not, the person reads "could not suggest" and can use their own words.
