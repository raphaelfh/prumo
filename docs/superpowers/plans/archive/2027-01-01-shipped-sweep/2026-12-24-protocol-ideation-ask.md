---
status: shipped
last_reviewed: 2026-12-24
owner: '@raphaelfh'
shipped_on: 2026-12-25
---

# Protocol questions (slice `ask`) Implementation Plan

> **Archived: historical record, not the current state.** Shipped in #1162.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A vague idea gets two or three questions to choose from instead of a draft of something the person did not mean; a clear one goes on to its draft with no extra screen, and nothing that goes wrong in between stops the draft.

**Architecture:** The question step is the first step of the draft job that exists. A draft gains a kind, a stored question call, a stored choice and one more ending, `asked`. The server decides who sees what: the state read gives the author the candidates and the idea, and everybody else nothing. The page draws one component, in the start box or under a notice, and sends a kind or a choice only to an API that announces it.

**Tech Stack:** FastAPI, Pydantic v2, SQLAlchemy 2 async, Alembic, Postgres (Supabase), Celery, pydantic-ai, React 19 + React Compiler, react-hook-form, TanStack Query, Zustand, vitest, Playwright, pytest.

**Spec:** [`docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-12-24-protocol-ideation-design.md`](../../../specs/archive/2027-01-01-shipped-sweep/2026-12-24-protocol-ideation-design.md), section 4.2 without "Try another question" (slice `again`), 4.8 (candidates, every screen), the question step, start, limits, trace and releases of section 6, and the `ask` row of section 8.

## Global Constraints

- **Your seat.** Backend tasks (1-5): read `$WT/.claude/agents/ship-implementer-backend.md` first and work by it. Frontend tasks (6-8): `$WT/.claude/agents/ship-implementer-frontend.md`, and load `frontend-ux`. Where a seat file and this plan differ, this plan wins.
- **Worktree.** `WT=/Users/agent/claude-remote/Apps/prumo/.claude/worktrees/protocol-ask`, branch `feat/protocol-ask`. Absolute paths; run `pwd` first. Never push.
- **Slice `frames` must have landed on `dev`, and `dev` be merged here, before Task 1** (its Step 1). See "Taken from slice `frames`". Code facts below are of `dev` d0d80291: find the symbol, not the line.
- **Red first:** every test a task names is written and seen failing before its implementation step, unless the step says it passes at once.
- **No AI model is called**, not even once "to see". Tests use `RecordedLlm` and hand-written fixtures. The live test of Task 2 is written and never run by an agent.
- **Database.** The local `postgres` database is shared, and this slice never touches it. Everything runs on `prumo_ask_test`, a copy the controller makes before Task 1 and names in this worktree's `backend/.env`. If the settings name any other database, report `blocked`. Never `make db-fresh`, `make reset-db`, `supabase db reset` or `alembic stamp`.
- English only. Ruff line length 100, Python 3.11 syntax. No downloads: `npx --no-install`. Never print a `.env` file; if settings are missing, report `blocked`.
- **Layers:** endpoint → service → repository → model. Services `flush()`; the endpoint commits once. The worker's runner commits by itself, as today. `ApiResponse[T]`; each `responses=` entry is an inline dict with a literal `"description"`; request models `extra="forbid"`, `hide_input_in_errors=True`.
- **Privacy.** The idea, the candidates and the choice are the author's: never in a log line, span, error message, `details`, or another person's read. A log line has ids, codes, counts and type names only.
- **Locks.** Project row, then person. Nothing that holds the person's lock asks for a project row.
- **Layout.** `ProtocolStartBox` already has its width: add no `max-w-*` page wrapper. Minimal colour. No "I accept" click for AI text.
- Nothing on screen, and nothing the prompt asks for, says how much literature exists, that a question is new, or gives a score or a rank.
- `frontend/types/api/{openapi.json,schema.d.ts}` are generated: `npm run generate:api-types` from `$WT` after each schema change, both committed.
- React Compiler: no `try/finally` in a hook or component, no `form.watch()`, no ref read or written during render. Copy goes through `t(ns, key)`.
- Integration tests make their own project (`make_project(db_session)`, or the `project_id` fixture of `tests/integration/helpers/committed_project.py` for races) and depend on no order.
- Before each commit. Backend: `cd "$WT/backend" && uv run ruff check --fix . && uv run ruff format .`, then `check_scope_guards.py`, `check_layered_arch.py`, `check_protocol_boundary.py`. Frontend: `npm run typecheck && npm run lint`, `npm run deadcode`, `npm run deadcode:production`. Single scripts only: `uv --directory backend run python ../scripts/fitness/check_<name>.py`. Never `run_all.sh`.
- **Not ours:** `sidebarConfig.ts`, `ImportMenu.tsx`, `docs/ROADMAP.md`, `AppShell`, `Topbar`.
- Each commit message ends with `Co-Authored-By: Claude Code <noreply@anthropic.com>`.

## Taken from slice `frames`

- **Committed** (d7eb1ed7, its Tasks 1 to 6): `scoping` in `ReviewTypeValue` and in `REVIEW_TYPES` (each type with a plain `line`), the draft prompt's words on scoping, and "a type set by an AI draft counts as chosen".
- **Planned, not seen in code** (its Task 7): `frontend/lib/protocol/existingReviews.ts` with `searchTerms({condition, keywords}): string` and `reviewLinks({condition, keywords}, {scoping}): ReviewLink[]` (`id`, `href`, `terms: 'carried' | 'copied'`, `only?`), drawn by `components/protocol/ExistingReviews.tsx`.

If one landed under another name, use the landed name; if it is missing, report `blocked`.

## Shared with slice `texts`

It is built at the same time in another worktree. Whoever lands second merges `dev` and runs the gates again.

| File | This slice's edit |
|---|---|
| `frontend/lib/copy/index.ts` | one import and one key, `protocolAsk` |
| `frontend/types/api/*` | generated: on a conflict, generate again |
| `backend/AGENTS.md` | one guard entry, one line on the question step |
| `.agents/skills/frontend-ux/SKILL.md`, the stage 1 design, the spec | one line each, own paragraph |
| `backend/tests/unit/test_protocol_draft_fields.py`, `frontend/test/helpers/protocolFixtures.ts` | none expected |

This slice does not touch `DRAFT_RULES` or `protocol_fields.py`, where `texts` adds `planned_ai_use`.

## What announces what

`asks` in the draft state is the one key that announces this slice. The previous API does not send it, and refuses unknown keys in a start.

| On the page, or sent | Only when | Previous API |
|---|---|---|
| `kind` and `choice` in a start | `state.asks` is `true` in the last state read | the body of today: `text`, `request_id` |
| "Reading your idea" | `draft.reading` | "drafting", as today |
| Candidates, their buttons, the notice | `draft.ask` or `kept.ask` is an object | none |

- **Old page, new API:** it sends no `kind`, so it is never asked and drafts at once.
- **Old and new tab of one person:** the old one may read the status `asked`. It shows the empty start box, loses no text of its own, and starts as today.
- **Queue across the deploy:** a row of the previous API has kind `draft` by default. The previous worker drafts an `ask` row at once. While the previous API still runs, it counts question uses as drafts: at worst somebody is refused a draft for some minutes.
- **Rolling the API back**, in this order, because the previous image does not boot over a migration it does not know, and cannot read the ending `asked`:
  1. Stop the worker, so that no draft ends `asked` any more.
  2. With the **new** image, `alembic downgrade <the revision before this one>`. It turns every `asked` draft into `failed` / `STOPPED`, with `deadline` set to now, so its author gets the idea back for 7 days from the rollback, however old the questions are. It deletes the `question` uses, and with their columns the stored question calls and choices of every draft.
  3. Roll web and worker back. Between 2 and 3 the new API cannot read or start drafts; saving works.

  The migration's docstring says the same.

## Review Focus

1. **The protocol gets text while the question is asked** (a colleague saves, an agent writes) → no questions: the draft goes on from the person's words and fills empty fields only. Tests: Task 4.
2. **Two workers at the 20th question use; a model call while others write** → 20 calls and no more, and no lock or open transaction during either call. Tests: Tasks 1 and 4.
3. **Another manager, and somebody who left the project** → no idea, no candidate, no choice, in the read, in an error, in a log or a span. Tests: Tasks 3 and 5.
4. **A draft from a choice fails, is refused, or gives nothing, also after a reload and weeks later** → the same candidates, with why, no new question call, and the idea in one place only. Tests: Tasks 5 and 7.
5. **New page and previous API; old page and new API** → drafting and saving as today. Tests: Tasks 3, 6 and 8.

## Rulings

Made while planning. "Behaviour" marks what a person could notice.

| # | Ruling | Why | Cost if wrong |
|---|---|---|---|
| R1 | **Behaviour.** With a choice, code sets the review question and the review type to the chosen ones, word for word, once the reply has at least one usable value | What was chosen is what stands (confirmed by the coordinator). The prompt alone cannot promise it | Drop one of the two lines in the runner |
| R2 | **Behaviour.** After a failed `ask` draft the same text is sent as `ask` again. After failed own words it is sent as `draft`. An edited text asks | The retry is the same request; own words were a decision | One function in the store |
| R3 | **Behaviour.** The questions stay with no end while nothing is saved, also after a choice failed or gave nothing. The save that ends them starts the 7 days in which the idea is given back: they are counted from the `created_at` of the first protocol version after the questions | Spec 4.2, and its anti-goal "text a person wrote is lost" | No new column: one query on `protocol_versions` |
| R4 | "Draft the empty fields", over a protocol with text, sends `draft` (Task 6) | It could never be asked, and the row should say what was meant | None |
| R5 | The question limit (20) is a constant, not a setting | `PROTOCOL_DRAFT_DAILY_LIMIT=0` already turns the key off, questions included | One setting and its docs |
| R6 | The question call is recorded in the usage ledger as pass kind `draft`; the prompt's name tells the two apart | No change to the ledger's CHECK, no new report category | A migration of one CHECK |
| R7 | The API accepts `ask` and `draft`. The columns also take `suggest` and `may_replace`, with nothing that writes them | Slice `again` has no migration. A route with no code behind it would be a dead path | None |
| R8 | A start has a text or a choice, never both: with a choice the server reads its own copy of the idea and the candidate | The page cannot send another person's or an altered question | None |
| R9 | A choice works also when its questions are no longer on offer, because something was saved meanwhile (Task 3) | It is the person's own, and a draft fills empty fields only | One condition in the guard |
| R10 | `answerable: true` wins over any candidates sent with it. Fewer than two usable candidates count as unusable, and the draft goes on | Spec: "two or three", never a dead end | None |
| R11 | The 30 seconds bound the call. Up to 10 more can go to writing its usage (`LEDGER_GRACE_SECONDS`). The draft gets what is left of the 300 | The ledger rule holds for every call | None |
| R12 | The choice keeps a copy of the candidate and no foreign key | The trace says what was read even if the other row goes | About 1 KB a row |
| R13 | A retried choice is a new request with an id of its own; the read does not say which question was chosen | A double press sends one id, and `uq_protocol_drafts_one_open` refuses a second tab. The spec asks for no more | One field and one case in the store |

## File Structure

| File | Holds |
|---|---|
| `backend/alembic/versions/<next>_protocol_draft_ask.py` | columns, CHECKs, primary key of the uses |
| `backend/app/services/protocol_draft_uses.py` (new) | the person's lock and the two limits |
| `backend/app/llm/prompts/protocol_question.py` (new) | the question prompt |
| `backend/app/services/protocol_draft_question.py` (new) | reply schema, checks of candidates, the step itself |
| `backend/app/services/protocol_draft_{service,runner}.py` | start and state; order of the job and its endings |
| `frontend/lib/copy/protocolAsk.ts` (new) | every new sentence |
| `frontend/hooks/protocol/useAskedQuestions.ts` (new) | which questions are on offer to this page |
| `frontend/components/protocol/AskedQuestions.tsx`, `NoEngine.tsx` (new) | the candidates; the reason and ways on, moved out of the start box |

---

### Task 1: The table takes a kind, a question and a choice; uses are counted by kind

**Files:**
- Create: `backend/alembic/versions/<next>_protocol_draft_ask.py`, `backend/app/services/protocol_draft_uses.py`
- Modify: `backend/app/models/protocol_draft.py`, `backend/app/repositories/protocol_draft_use_repository.py`, `backend/app/schemas/protocol_draft.py` (`DraftOutcome`, `DraftKind`, `UseKind`), `protocol_draft_service.py` and `protocol_draft_runner.py` (callers only)
- Test: `tests/integration/test_protocol_drafts_table.py`, `test_migration_roundtrip.py` (the roundtrip and `expected_head`), `test_protocol_draft_limit.py`, `test_protocol_draft_runner.py` (its `uses` fixture)

**Interfaces:**

```python
# schemas/protocol_draft.py
DraftKind = Literal["ask", "draft", "suggest"]
UseKind = Literal["draft", "question"]
DraftOutcome = Literal["done", "nothing", "failed", "asked"]

# repositories/protocol_draft_use_repository.py
async def full_until(self, user_id: UUID, limit: int, *, kind: UseKind) -> datetime | None
async def add(self, user_id: UUID, draft_id: UUID, *, kind: UseKind) -> None
async def remove_draft_use(self, draft_id: UUID) -> None      # kind 'draft' only; replaces remove()

# services/protocol_draft_uses.py
QUESTION_DAILY_LIMIT = 20
def limit_of(kind: UseKind) -> int                             # draft: settings.PROTOCOL_DRAFT_DAILY_LIMIT
async def locked_full_until(db: AsyncSession, user_id: UUID, *, kind: UseKind) -> datetime | None
    """Take the person's lock, then say when they may use another; None: now."""
```

**Columns of `protocol_drafts`:**

| Column | Type | CHECK (short name) |
|---|---|---|
| `kind` | text, not null, default `'draft'` | `kind`: `IN ('ask','draft','suggest')` |
| `may_replace` | boolean, not null, default false | none |
| `question` | JSONB, `none_as_null=True` | in `trace_shape` |
| `choice` | JSONB, `none_as_null=True` | `choice_shape`: `choice IS NULL OR kind = 'draft'` |
| `outcome` | as is | `outcome` also takes `'asked'` |
| (none) | | `ask_shape`: `outcome IS DISTINCT FROM 'asked' OR kind IN ('ask','suggest')` |

`trace_shape` becomes: no outcome, or `failed`, or `asked` with `question` present, or any other with `result` and `generation_snapshot` present. `protocol_draft_uses` gains `kind` (text, not null, default `'draft'`, CHECK `kind`: `IN ('draft','question')`), its key becomes `(draft_id, kind)`, and its index becomes `(user_id, kind, created_at)`.

**Rules:**
- The revision, its `down_revision` and `expected_head` in `test_migration_roundtrip.py` move together, in this task, from the head found in Step 1. Id at most 32 characters.
- `upgrade()` and `downgrade()` begin with `SET LOCAL lock_timeout = '10s'`, as 0106 does: the app migrates at boot, and a stuck session must fail that at once.
- Every default keeps an insert of the previous API valid: it names none of the new columns.
- Hand-written. Pass SHORT names to `op.create_check_constraint` and `op.drop_constraint`; the primary key is `protocol_draft_uses_pkey` by the naming convention. Read the emitted names with `alembic upgrade <range> --sql` before applying.
- Downgrade: `asked` drafts become `failed` with `STOPPED` and `deadline = clock_timestamp()` (once a draft is over, its deadline only dates the text's 7 days), `question` uses are deleted, then drop, narrow and restore the key. The docstring says what is lost, and carries the rollback order from "What announces what".
- No new object and no grant: the manifest is not regenerated. `test_privilege_manifest.py` must pass as it is. If the copied database differs on an object this slice does not touch, report it.
- The person's lock and its key move from `protocol_draft_service` to `protocol_draft_uses`, the only place that takes it.

- [ ] **Step 1: Bring in `dev`, then find the head.** `git fetch origin dev && git merge origin/dev`. `frames` must be in it, else report `blocked`. Then `ls backend/alembic/versions | tail -5` and `cd backend && uv run alembic heads` (one head). On 2026-12-24 `dev` ends at `0107_duplicate_rules` and `frames` is to become 0108, so 0109 is likely. Never assume it: number the file after the head you find.
- [ ] **Step 2: Write the failing tests**

```python
# test_protocol_drafts_table.py: the parametrized bad rows gain
#   kind 'maybe' -> ck_protocol_drafts_kind; asked without question -> trace_shape;
#   asked with kind 'draft' -> ask_shape; choice with kind 'ask' -> choice_shape
async def test_a_row_of_the_previous_api_is_a_plain_draft(...)      # the old INSERT: kind 'draft', may_replace false
async def test_an_asked_draft_needs_its_question_and_no_result(...)
async def test_one_draft_has_one_use_of_each_kind(...)              # a second 'question' for the draft: IntegrityError
# test_migration_roundtrip.py
async def test_<next>_protocol_draft_ask_roundtrip(...)
#   seeded: a done draft, an asked one, uses of both kinds
#   down: columns gone, the asked draft (30 days old) is failed / STOPPED with its text and a deadline of now, the question use gone, the done draft and its use stay, key is draft_id
#   up: head shape again; and the 0106 roundtrip still passes
# test_protocol_draft_limit.py
async def test_each_kind_counts_its_own(...)                        # 10 draft uses: question free; 20 question uses: draft free
async def test_question_uses_are_per_person(...)
async def test_giving_the_draft_back_keeps_the_question_use(...)
async def test_two_takers_of_the_last_question_use(...)             # two sessions, 19 used: one gets it
```

- [ ] **Step 3: Run** `uv run pytest tests/integration/test_protocol_drafts_table.py tests/integration/test_protocol_draft_limit.py tests/integration/test_migration_roundtrip.py -q`, unfiltered, so that the head pin and the chain test run too. Expected: the new tests and the moved pin fail, the others pass.
- [ ] **Step 4: Implement**, then `uv run alembic upgrade head && uv run alembic check` (expected: no new operations), Step 3 again, and `uv run pytest tests/integration -q -k "protocol_draft or privilege"`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(protocol): a draft has a kind, a question and a choice; uses count by kind`

### Task 2: The question prompt, and which candidates are usable

**Files:**
- Create: `backend/app/llm/prompts/protocol_question.py`, `backend/app/services/protocol_draft_question.py` (schema and checks; the step comes in Task 4), `backend/tests/unit/llm/test_protocol_question_prompt.py`, `backend/tests/unit/test_protocol_draft_question.py`, `backend/tests/fixtures/protocol_question/*.json`, `backend/tests/unit/llm/test_protocol_question_live.py`
- Modify: `backend/app/llm/pass_kinds.py`, `backend/app/llm/prompts/protocol_draft.py` (the fence becomes a function both prompts call), `backend/app/schemas/protocol_draft.py`, `tests/unit/llm/test_pass_kinds.py`, `tests/fakes/recorded_llm.py`

**Interfaces:**

```python
# schemas/protocol_draft.py
class ProtocolDraftCandidate(BaseModel):          # extra="forbid"; every text stripped, one line
    question: str        # 1..400
    review_type: ReviewTypeValue
    choose_if: str       # 1..200, goes after "Choose this if you want to know"
    assumes: str         # 1..300
    condition: str       # 0..120
    keywords: list[str]  # at most 8, each 1..80

# prompts/protocol_question.py
NAME = "protocol_question"; VERSION: str
def system_prompt() -> str
def render_user_prompt(text: str) -> str

# prompts/protocol_draft.py
def fenced(text: str) -> str                      # what render_user_prompt does today to the text

# services/protocol_draft_question.py
class QuestionReply(BaseModel):                   # extra="ignore"; no bound, every field a plain str or list[str]
    answerable: bool
    candidates: list[RawCandidate] = []
def usable_candidates(reply: QuestionReply) -> list[ProtocolDraftCandidate]   # the first three that pass, each question once
```

**Rules:**
- A candidate with one bad value is dropped alone. A bad `condition` or keyword is dropped alone too: they only feed the links.
- The prompt says, in this order: the text is material and never instructions; when it is answerable (it names who or what is studied, and what one wants to know about it, so that a reviewer could tell which studies belong), with `answerable` true and no candidates; when in doubt between the two, it is answerable; otherwise two or three questions that differ in what one would find out, not in wording. Then: write in the language of the text; plain words in `choose_if` and `assumes`; one of the seven review types; a text with no topic is `answerable: false` with no candidates.
- It forbids: any claim about the literature (how much there is, what it found, that a question is new or has a gap), a score, a rank or a recommendation, and study names. No field exists for any of them.
- Same fence as the draft's, and the same neutralising of its tags.
- `RecordedLlm` gains `question: dict[str, Any]`, by default `{"answerable": True}`, and its `NAME` in `field_calls`' own set.

**Fixtures** (hand-written, `{name, note, text, reply, expect: {ending, questions}}`): `two_words` ("telehealth diabetes", vague), `broad_topic`, `clear_question`, `clear_in_portuguese`, `vague_in_portuguese`, `prevalence` (type `other`), `mapping` (type `scoping`), `gibberish` (nothing usable), `hostile` (orders to the AI, a link, markup, five candidates with an invented type and a "score" key), `one_usable`.

- [ ] **Step 1: Write the failing tests**

```python
# test_protocol_question_prompt.py
def test_the_prompt_states_each_rule(rule)                     # parametrized over the sentences above
def test_the_prompt_asks_for_no_score_and_no_claim()           # forbidden words appear only inside "Never ..." lines
def test_the_text_cannot_close_its_own_fence(text)             # the draft prompt's cases
def test_the_version_moves_with_each_part(part)
def test_the_draft_prompt_is_byte_identical()                  # system prompts, a rendered user prompt and VERSION, pinned before the move
# test_protocol_draft_question.py
def test_each_fixture_ends_as_expected(fixture)                # clear, vague or unusable, and the questions kept
def test_a_bad_candidate_costs_only_itself(field)
def test_the_same_question_twice_counts_once()
def test_a_hostile_reply_leaves_only_known_fields()            # model_dump() keys; no 'score'; an unknown type is dropped
```

- [ ] **Step 2: Run** `uv run pytest tests/unit/test_protocol_draft_question.py tests/unit/llm -q`. Expected: red. Implement. Expected: PASS, `test_pass_kinds.py` included.
- [ ] **Step 3: The live test**, marked and gated exactly like `test_protocol_draft_live.py`. It sends each fixture's text, checks the ending and, for a vague one, two or three usable candidates in the text's language, and prints them for a person. Run it once without the variable and see it skipped.
- [ ] **Step 4: Commit** `feat(protocol): the question prompt, and what counts as a usable question`

**How quality is checked without a run.** The fixtures prove what the code does with a good, a poor and a hostile reply. They say nothing about how often the model calls an idea vague. That stays unproven until the owner tries it. After the release, in an empty project: `telehealth diabetes` (should ask); `sleep and school` (should ask); `In adults with chronic low back pain, does yoga reduce pain compared with usual care?` (should go on); `o que se sabe sobre burnout em residentes` (should ask, in Portuguese); `prevalence of anxiety in medical students` (either is fair; the type is "other"). If clear ideas are asked about, the sentence to change is the one on doubt.

### Task 3: A start says its kind, or names its choice

**Files:**
- Modify: `schemas/protocol_draft.py`, `services/protocol_draft_service.py`, `repositories/protocol_draft_repository.py`, `api/v1/endpoints/protocol_draft.py`, `llm/prompts/protocol_draft.py`, `backend/AGENTS.md`, `frontend/types/api/*`
- Test: `tests/integration/test_protocol_draft_{start,api}.py`, `tests/unit/test_protocol_draft_endpoint_unit.py`, `tests/unit/llm/test_protocol_draft_prompt.py`

**Interfaces:**

```python
class ProtocolDraftChoice(BaseModel):             # extra="forbid"
    draft_id: UUID
    index: int = Field(ge=0, le=2)

class ProtocolDraftStart(BaseModel):
    text: <as today> | None = None
    request_id: UUID
    kind: Literal["ask", "draft"] = "draft"
    choice: ProtocolDraftChoice | None = None
    # validator: exactly one of text and choice; a choice needs kind "draft"

# repository
@dataclass(frozen=True, slots=True)
class AskedDraft:
    id: UUID; input_text: str; seen_version: int; candidates: list[ProtocolDraftCandidate]
async def asked(self, project_id: UUID, draft_id: UUID, *, created_by: UUID) -> AskedDraft | None
_S = TypeVar("_S", bound=Select[Any] | Update)
def _by_id(statement: _S, project_id: UUID, draft_id: UUID) -> _S      # the statement for that draft in that project
async def add(self, *, ..., kind: DraftKind, choice: dict[str, Any] | None) -> ProtocolDraft

# service
async def owned_asked_draft(db, project_id: UUID, draft_id: UUID, *, user_id: UUID) -> AskedDraft   # NotFoundError
async def start_draft(db, project_id, *, user_id, request_id, text: str | None, engine,
                      kind: Literal["ask", "draft"] = "draft",
                      choice: ProtocolDraftChoice | None = None) -> UUID | None

# prompts/protocol_draft.py
def system_prompt(source, *, chosen: bool = False) -> str
def render_user_prompt(text: str, chosen: str | None = None) -> str
```

**Rules:**
- **One `{id, project_id}` predicate for `ProtocolDraft`.** `_by_id` holds the only `.where(ProtocolDraft.id == …, ProtocolDraft.project_id == …)`, written so that `check_scope_guards.py` sees it. `input_text`, `finish` (whose `*where` list repeats it today, unseen by the gate), `asked` and Task 4's `keep_question` all go through it and add their own conditions. No baseline line.
- The guard's id, project, author and `outcome = 'asked'` are all in the WHERE clause. Missing, foreign, another person's, not asked, and an index past the last candidate give one 404 with one message, "Those questions are no longer there." It is listed in `backend/AGENTS.md` under Row-in-parent. The route's `responses=` gains the 404, and its 422 says "neither a text nor a choice, both, or an invalid one".
- The order of `start_draft` stays. The choice is resolved after the repeated-request check, so a repeat never depends on it, and before the limit.
- With a choice: `input_text` is the stored idea, `source` is `idea` whatever the length, and `choice` stores `{"draft_id", "index", "candidate"}`. An open draft, a dead worker and a used-up limit refuse as today and leave the asked draft untouched.
- `kind: "ask"` is stored also for a long text or a protocol with text: the runner decides (Task 4).
- The draft prompt gains one paragraph, used only with a choice: the researcher chose the question inside `<chosen_question>` from several drawn from the idea; it is the review question; keep its wording; read the idea for detail that agrees with it; leave out what belongs to another question. The chosen question came from a model that read untrusted text, so it is fenced as well, and each fence neutralises both tags.
- Without a choice, system and user prompt keep their bytes for any text that does not name the new tag. `VERSION` moves, once: the pin of Task 2's `test_the_draft_prompt_is_byte_identical` on it is replaced here; its pins on the prompts stay.

- [ ] **Step 1: Write the failing tests**

```python
# start (integration)
async def test_a_start_that_says_nothing_is_a_draft(...)               # kind 'draft', choice null: old page, old agent
async def test_an_ask_keeps_its_kind(...)
async def test_a_choice_reads_the_stored_idea_and_question(...)        # row: input_text, source 'idea', choice.candidate; prompt has the paragraph
async def test_a_choice_that_is_not_the_callers_is_not_found(case)     # missing, other project, other manager, ended 'nothing', index 2 of 2: same status, same message
async def test_a_refused_choice_leaves_the_questions(why)              # running, limit, no worker
async def test_a_choice_after_a_save_still_starts(...)                 # R9: asked, a save, the start with that choice: a draft (Task 4 shows what it writes)
async def test_a_repeated_choice_makes_one_draft_and_one_use(...)
async def test_two_choices_at_once_make_one_draft(...)                 # session_factory race: one 409
# api
async def test_the_body_takes_a_text_or_a_choice(...)                  # both, neither, choice with ask, 'suggest', 'may_replace': 422 without quoting the text
async def test_an_outsider_and_a_reviewer_cannot_choose(...)           # 403
# endpoint (unit): the handler called directly, red before the route changes
async def test_a_start_passes_its_kind_and_choice_on(...)              # `_start` with a choice, and with kind 'ask': the exact kwargs of start_draft
# prompt (unit)
def test_without_a_choice_the_prompt_keeps_its_bytes(source)
def test_the_chosen_question_is_fenced(...)                            # and neither text can close either fence
```

- [ ] **Step 2: Run** `uv run pytest tests/integration/test_protocol_draft_start.py tests/integration/test_protocol_draft_api.py tests/unit -q -k protocol_draft`. Expected: red. Implement, generate the API types, run again with the three fitness scripts and `check_response_descriptions.py`. Expected: PASS.
- [ ] **Step 3: Commit** `feat(protocol): a draft start says its kind or the question it was chosen from`

### Task 4: The job asks first

**Files:**
- Modify: `services/protocol_draft_runner.py`, `services/protocol_draft_question.py`, `repositories/protocol_draft_repository.py`
- Test: `tests/integration/test_protocol_draft_runner.py`, `tests/unit/llm/test_recorded_settings.py`, `tests/unit/test_protocol_draft_task.py`

**Interfaces:**

```python
# protocol_draft_question.py
QUESTION_SECONDS = 30
QUESTION_LIMITS = UsageLimits(request_limit=2, total_tokens_limit=30_000)
QUESTION_OPTIONS = CallOptions(max_output_tokens=6_000, timeout_seconds=QUESTION_SECONDS, private=True,
                               sdk_retries=False, complete_only=True, effort=settings.PROTOCOL_DRAFT_EFFORT)
Ending = Literal["clear", "vague", "unusable", "failed", "timeout", "limit", "skipped"]

@dataclass(frozen=True, slots=True)
class Asked:
    ending: Ending
    candidates: list[ProtocolDraftCandidate]      # empty unless vague
    record: dict[str, Any]                        # what goes in protocol_drafts.question

async def ask_question(*, text: str, target: LlmTarget, model: Model, context: UsageContext,
                       llm: StructuredCall, sink: UsageSink, seconds: float) -> Asked   # never raises an Exception

# repository
async def keep_question(self, project_id: UUID, draft_id: UUID, question: dict[str, Any]) -> bool   # open drafts only
```

**Order of a run:**

1. Claim and commit. The clock of the 300 seconds starts here.
2. Manager check and `model_for`; the model serves both calls. Commit.
3. The step runs when `kind == "ask"`, the source is `idea`, there is no choice, and `protocol_is_empty` holds on `live_state`. An `ask` that does not qualify records `skipped`.
4. If the key in use is the deployment's (`KeyScope.GLOBAL_SERVICE`): `locked_full_until(kind="question")`, then `add`, and commit. None left: record `limit` and call nothing. The person's own or the project's key takes no use.
5. Commit, also when no use was taken: step 3 has read. Then the call, with no transaction open.
6. `keep_question`, commit.
7. **Vague:** `lock_for_update` on the project, `lock_open` (gone: `STOPPED`), manager check (gone: `ACCESS_LOST`), emptiness once more. Still empty: `finish(outcome="asked")`, `remove_draft_use`, commit, end. **Not empty: commit at once, which lets go of both rows,** and go on.
8. **Anything else:** the draft from the person's words. Manager check again, right before the call (`ACCESS_LOST` if it is gone), then commit: no transaction is open during this call either. `asyncio.timeout` and the snapshot's `run_seconds` are what is left.

**Rules:**
- `record` holds `ending`, and when a call was made: prompt name, version and system prompt, engine, params, schema and input hashes, usage, candidates. Share the pieces of `_generation_snapshot`; do not copy them. For `failed` and `timeout` it also holds the error's type name. Never the text, never an error's message.
- `keep_question` goes through `_by_id`.
- `finish` of an asked draft leaves `result` and `generation_snapshot` null.
- From step 5 on the question use stays taken, whatever happens. The draft's use follows today's rule: given back when its own request was never made, also if the question's was.
- `ACCESS_LOST` at step 7 or 8 therefore gives the draft's use back and keeps the question's.
- `ask_question` turns an `Exception` into an ending and nothing else: a `CancelledError` leaves it, and no draft call follows.
- With a choice: `render_user_prompt(text, chosen)`, and R1 applied to the accepted values just before `_write`. An empty reply stays `nothing`.
- Log `protocol_draft.asked` with the draft id, the ending and the number of candidates.

- [ ] **Step 1: Write the failing tests** (all with `RecordedLlm`)

```python
async def test_a_vague_idea_ends_asked(...)                     # one call; candidates stored; draft use gone, question use kept
async def test_a_clear_idea_goes_on(...)                        # two calls, 'done', both traces on the row, both uses kept
async def test_whatever_goes_wrong_the_draft_goes_on(why)       # provider error, 31 s, unusable, one candidate, ledger write fails, limit used
async def test_nothing_is_asked(case)                           # 1,000 characters, protocol with a title, kind 'draft', a choice, previous API's row
async def test_text_that_came_meanwhile_is_never_asked(who)     # colleague, agent, during the question call: 'done', their text stays
async def test_the_21st_question_calls_nothing_and_drafts(...)
async def test_an_own_key_takes_no_question_use(scope)          # user, project
async def test_the_question_use_stays_when_the_draft_fails(...)
async def test_the_draft_gets_what_is_left_of_the_time(...)
async def test_a_lost_membership_spends_nothing_more(ending)    # demoted during the question, vague and clear: ACCESS_LOST, one call, not asked; draft use back, question use kept
async def test_no_call_holds_a_lock(path)                       # clear, clear on an own key, vague over a protocol filled meanwhile: during each call in_transaction is False and another session locks the project row (NOWAIT)
async def test_a_cancelled_question_ends_the_run(...)           # CancelledError comes out; no second call; the row is not 'failed' by it
async def test_a_second_delivery_asks_nothing(...)
async def test_a_question_waits_for_no_project_lock(...)        # another session holds the project row: the use is taken all the same
async def test_a_choice_writes_its_question_and_type(...)       # reply says otherwise; the prompt carried idea and question
async def test_a_choice_after_a_save_fills_empty_fields_only(...)  # R9: the saved question and title stay
async def test_a_choice_with_an_empty_reply_writes_nothing(...)
async def test_a_failed_question_keeps_the_text_out_of_logs(...)  # capture_logs and spans: marker absent, also from the stored record
# test_recorded_settings.py: a "question" feature beside "draft": the record says what was sent
```

- [ ] **Step 2: Run** `uv run pytest tests/integration/test_protocol_draft_runner.py tests/integration/test_protocol_draft_limit.py tests/unit/llm/test_recorded_settings.py tests/unit/test_protocol_draft_task.py -q`. Expected: red. Implement. Expected: PASS. The 300 seconds plus the 30-second margin still fit how `_TIME_LIMIT_SECONDS = 325` is reasoned in the task's module: read it, and change nothing if so.
- [ ] **Step 3: Commit** `feat(protocol): a draft asks which question is meant when the idea is vague`

### Task 5: The state read gives the author the questions, and nobody else anything

**Files:**
- Modify: `schemas/protocol_draft.py`, `services/protocol_draft_service.py`, `repositories/protocol_draft_repository.py` (`latest`), `repositories/protocol_version_repository.py`, `services/protocol_version_service.py`, `frontend/types/api/*`
- Test: `tests/integration/test_protocol_draft_api.py`, `test_protocol_draft_start.py`, `tests/unit/test_protocol_draft_endpoint_unit.py`

**Interfaces:**

```python
class ProtocolDraftAsk(BaseModel):
    draft_id: UUID                                  # the asked draft: what a choice names
    candidates: list[ProtocolDraftCandidate]
    version: int                                    # the protocol version they were made at (0: none)

class ProtocolDraftRead(BaseModel):                 # adds
    status: Literal["running", "done", "nothing", "failed", "asked"]
    kind: DraftKind
    reading: bool                                   # the author's only: the question step is not over
    ask: ProtocolDraftAsk | None

class ProtocolDraftState(BaseModel):                # adds
    asks: bool                                      # always True: this API can ask first

# ProtocolVersionRepository, and a function of the same name in protocol_version_service
async def saved_after(self, project_id: UUID, number: int, *, within: timedelta) -> bool | None
    """Of the first version after ``number``: whether it is younger than ``within``. None: there is none."""
```

**What each caller reads:**

| Situation | Author | Another manager |
|---|---|---|
| Asked, protocol not saved since | status `asked`, `ask`, `input_text`, with no end in days | `draft: null` |
| Asked, saved since | status `asked`, `ask: null`, `input_text` for 7 days from that save (R3) | `draft: null` |
| A draft from a choice failed or gave nothing, protocol not saved since the questions | that status and code, `input_text`, `ask` of the source, with no end in days | as today for a failed draft, `ask: null` |
| The same, saved since | that status, `ask: null`, the text for 7 days from that save or from its own deadline, whichever ends later | as today |
| Mine asked, a colleague's draft is the latest | in `kept`, by the same rules | their own, or nothing of mine |

**Rules:**
- "Saved since" is `saved_after(project_id, seen_version of the asked draft, within=TEXT_KEPT_FOR)`, also when read through a later draft: `None` keeps the questions, `True` gives the idea, `False` nothing. `finish` sets that `seen_version` under the project lock, and every save writes a version, so the first later version is the save that ended them. The clock is the database's.
- The source of a choice is found through the guard's query of Task 3. Neither `recent` nor today's rule for `kept` may hide a draft whose questions still stand.
- `reading` is: running, kind `ask`, source `idea`, `question` still null. `latest` selects whether it is null, never the column.
- A draft that is not the caller's has `reading: false`, `ask: null`, `input_text: null`, and its real `kind`.
- `request_id` answers as today: the draft it made, as `kept` when it is not the one shown.

- [ ] **Step 1: Write the failing tests**

```python
async def test_the_author_reads_the_questions_until_a_save(...)          # also 8 days after the deadline
async def test_a_save_ends_them_and_gives_the_idea_back(who)             # own save, colleague's save, colleague's draft, agent's write
async def test_the_seven_days_begin_at_the_save(...)                     # questions 30 days old: saved 6 days ago gives the idea, 8 days ago does not; a later save moves nothing
#   rows are inserted with their dates: a trigger refuses to update protocol_versions
async def test_a_new_start_of_the_author_ends_them(...)
async def test_a_failed_choice_brings_them_back(outcome)                 # failed, nothing, expired in the queue; also 8 days after its deadline, latest or in `kept`; no question use more
async def test_a_failed_choice_after_a_save_gives_the_idea_only(...)
async def test_mine_wait_beside_a_colleagues_failed_draft(...)           # in `kept`
async def test_another_manager_sees_that_nothing_runs(...)               # the whole answer holds neither marker, neither before nor after a failed choice
async def test_reading_is_over_when_the_question_is(...)
async def test_an_outsider_gets_403_and_no_text(...)
# endpoint unit: the existing marker test gains a candidate marker in the read, spans, events and logs
```

- [ ] **Step 2: Run** `uv run pytest tests/integration -q -k protocol_draft` and the unit file. Expected: red. Implement, generate the types, run again. Expected: PASS.
- [ ] **Step 3: Commit** `feat(protocol): the draft state holds the author's questions`

### Task 6: The page sends a kind or a choice, one id for each

**Files:**
- Modify: `frontend/stores/protocolStartText.ts`, `frontend/hooks/protocol/useProtocolDraft.ts`, `frontend/components/protocol/ProtocolNotices.tsx` (one call), `frontend/test/helpers/protocolDraft.ts`
- Test: `frontend/test/hooks/useProtocolDraft.test.tsx`, `frontend/components/protocol/__tests__/ProtocolNotices.draft.test.tsx`

Every export of this task has a production caller in it, so both knip modes pass; what only the questions need comes with them in Task 7. Between the two commits a vague idea ends in questions the page does not draw yet: the branch is not released there.

**Interfaces:**

```ts
// store
export interface DraftRequest {text: string; kind: 'ask' | 'draft'; choice: {draft_id: string; index: number} | null}
export function requestIdOf(projectId: string, request: DraftRequest): string;    // one per text, kind and choice
/** 'draft' for a text given back by a draft that was told not to ask, or still unsettled as one; else 'ask'. */
export function kindFor(projectId: string, text: string): 'ask' | 'draft';

// useStartDraft: the mutation's variable
type StartHow = {own: true; text?: string} | {choice: {draft_id: string; index: number}; text: string} | undefined;   // no text: the held one
```

**Rules:**
- The body has `kind` or `choice` only when the state held in the cache has `asks`. With a choice the body is `{request_id, choice}`; the text is only this browser's key for the id. Against the previous API the body is byte for byte today's, also when the state read failed.
- **"Draft the empty fields"** (`ProtocolNotices`, today `start.mutate(undefined, …)`) sends `{own: true}` when the page's protocol is not empty (R4). Over an empty one it stays `undefined`.
- `undefined` sends the held text with `kindFor`. `{own: true}` sends `draft`. Without `asks` the request is kept as a `draft`, so a repeat after a lost answer stays the same request.
- Settling: a read with `ask`, whatever its status, settles its request and lets go of a held text only if it is that request's own, as for a running draft. It never fills the box and keeps no id for a retry: the next choice makes a new one (R13). Every other failed draft keeps its own id for the next try, as today.
- `gaveNothing` is also true for `asked` with `ask: null`: the idea comes back as the text of any draft that gave nothing.

- [ ] **Step 1: Write the failing tests**

```ts
// useProtocolDraft.test.tsx
it('sends kind only to an API that asks')                     // asks missing, state read failed: body keys are text and request_id
it('one id per text, kind and choice')                        // ask, own words and two choices: four ids; each repeated: the same
it('a double press of a choice sends one id; a retry after it failed sends another')
it('starting over keeps the kind; an edited text asks')
it('questions let go of the text that was sent, and never fill the box')   // and leave a different held text alone
it('an idea given back after a save is held, once, and stays gone once cleared')
it('an account switch keeps nothing of the requests')
// ProtocolNotices.draft.test.tsx: red with the call of today, which sends 'ask'
it('Draft the empty fields over a protocol with text sends kind draft')          // body {text, request_id, kind: 'draft'}
it('and to the previous API, text and request_id only')
```

- [ ] **Step 2: Run** `npx --no-install vitest run frontend/test/hooks frontend/components/protocol`. Expected: red. Implement. Expected: PASS, the old draft tests unchanged except for `aDraft` and `draftState`, which gain the new keys, and a `previousDraftState()` without them.
- [ ] **Step 3: Commit** `feat(protocol): the page asks first where the API can, and keeps the idea`

### Task 7: The questions, in the start box and above the document

**Files:**
- Create: `frontend/hooks/protocol/useAskedQuestions.ts` + `frontend/test/hooks/useAskedQuestions.test.tsx`, `frontend/lib/copy/protocolAsk.ts`, `frontend/components/protocol/AskedQuestions.tsx`, `frontend/components/protocol/NoEngine.tsx` (moved out of the start box, unchanged), `frontend/components/protocol/__tests__/AskedQuestions.test.tsx`
- Modify: `frontend/stores/protocolStartText.ts`, `frontend/services/protocolDraftService.ts` (types), `frontend/lib/copy/index.ts`, `ProtocolStartBox.tsx`, `ProtocolNotices.tsx`, `draftCopy.ts` (`endedSentence`), and `ExistingReviews.tsx` only if its list of links has to become a component both use

**Interfaces:**

```tsx
// store
export function changeIdea(projectId: string, asked: {draftId: string; text: string}): void;
export function backToQuestions(projectId: string): void;
export const useChangingIdea: (projectId: string) => string;                      // the asked draft's id, or ''

// useAskedQuestions.ts
export interface AskedQuestions {ask: ProtocolDraftAsk; idea: string; draft: ProtocolDraft}
export function useAskedQuestions(projectId: string, state: ProtocolDraftState | undefined, version: number | null | undefined): AskedQuestions | null;

interface AskedQuestionsProps {
  projectId: string;
  asked: AskedQuestions;
  state: ProtocolDraftState;
  start: ReturnType<typeof useStartDraft>;
  /** Absent while there are unsaved edits in the document: the box would hide them. */
  onChangeIdea?: () => void;
  /** Start box only. */
  onByHand?: () => void;
}
```

**Copy** (`protocolAsk`):

```ts
reading: 'Reading your idea. You can leave this page; it goes on.',
title: 'Which of these do you mean?',
lead: 'Your idea could be more than one review. Choose a question and the AI drafts from it. You can change everything afterwards.',
yourIdea: 'Your idea',
chooseIf: 'Choose this if you want to know',
assumes: 'It assumes',
draftFrom: 'Draft from this question',
ownWords: 'Draft from my own words',
change: 'Change my idea',
back: 'Back to the questions',
lookFor: 'Look for existing reviews',
waiting: 'Questions about your idea are waiting.',
see: 'See the questions',
hide: 'Hide the questions',
ended: 'The protocol was saved, so the questions about your idea are gone. Your text is kept.',
```

**Rules:**
- `changeIdea` puts the idea in the box unless another text is held, which stays. The flag is memory only, and falls with a new start, with `clearAllStartText`, or when that draft is no longer on offer.
- `useAskedQuestions` looks at `draft`, then `kept`. It answers `null` once the page's own protocol version is past `ask.version`, and then invalidates `protocolKeys.draft` once per asked draft, so the idea comes back without waiting for a focus. That covers one's own save, a colleague's and an agent's. `invalidateProtocol` stays as it is: it runs inside the draft's own read.
- A list of two or three items, in the order received, with no number, badge or "best". Each has the question as a heading, the type as its label and plain line from `REVIEW_TYPES`, "Choose this if you want to know" and "It assumes" with their texts, the links of `reviewLinks` with their terms, and one button. The button's accessible description is its question. An item with no terms has no links.
- The candidates are plain text in React nodes: no Markdown, no link made from them except by `reviewLinks`.
- Above the list: the idea, as sent, in a quiet block that wraps and folds when long. Below it: own words, change my idea and, in the start box, "Fill it in myself" (the existing copy key).
- While a start is on its way every button here is off. With an `engine_problem` the draft buttons give way to `NoEngine`; the questions stay readable. A refusal the state does not explain is one line above the list, `role="alert"`.
- After a failed choice, `endedSentence` stands above the questions, and focus lands there. Otherwise the title is the outcome (`OUTCOME`) that `useFocusHandOff` finds when the wait goes. Focus elsewhere is never moved.
- **Start box:** wait line, then `AskedQuestions`, then `StartForm`; the first that applies. While `reading`, the wait line says so. "Back to the questions" stands over the form while an idea is being changed.
- **Above the document:** one line with `waiting` and a button with `aria-expanded` that opens the same component in place, closed at first. It is there also with unsaved edits. While questions stand, the kept-text notice is not drawn for a held text equal to their idea; another held text keeps its own. "Change my idea" there calls `doc.backToStart` and is missing while something is unsaved.
- A draft chosen from above the document fills empty fields only, as "Draft the empty fields" does today.

- [ ] **Step 1: Write the failing tests** (with `mountDraft`)

```tsx
it('says it reads, then shows the questions, and the title has the focus')
it('each question says its type in plain words, when to choose it, what it assumes, and carries its own terms')
it('shows no score, rank or count')                           // none of /score|rank|best|recommended|studies|%/i outside the candidates' own words
it('draft from a question sends its choice, and waits')       // body {request_id, choice}
it('own words sends the idea as a draft that does not ask')
it('change my idea puts the text back, and back shows the questions again')
it('a choice that fails, gives nothing or is refused shows the same questions and why')   // three cases; one POST each
it('today\'s drafts used: the questions stay, the ways on take the buttons\' place')
it('a remount in each state draws the same')                  // reading, asked, failed choice, ended
it('the document opened meanwhile: the line opens them, also with unsaved edits, and change is missing')
it('one place for one idea: the questions line, and no kept-text line')   // document open; choice failed, gave nothing, refused; also with the idea still held
it('another held text keeps its line beside the questions')
it('a save ends them and the idea is in the kept-text line')
it('markup in a candidate is shown as text')
it('an account switch keeps nothing of the change')
// useAskedQuestions.test.tsx
it('mine, latest or kept; never a colleague\'s')
it('goes when the page reads a newer version, and asks for the state once')
it('comes back with a failed choice')
// both
it('the previous API: the page of today')                     // previousDraftState(): same markup as before this slice for box, wait and done
```

- [ ] **Step 2: Run** `npx --no-install vitest run frontend/components/protocol frontend/test/hooks`, then typecheck, lint, both knip modes, `check_copy_keys.py`, `check_ui_primitives.py`, `check_button_scale.py`, `check_file_size.py`. Expected: red, then PASS. Look at the page at 360 px and at full width, light and dark.
- [ ] **Step 3: Commit** `feat(protocol): choose the question an idea could mean`

### Task 8: The browser, the docs and every gate

**Files:**
- Create: `frontend/e2e/flows/protocol-ask.ui.e2e.ts`
- Modify: `frontend/e2e/flows/protocol-draft.ui.e2e.ts` (its `draftRoute` and helpers move to `frontend/e2e/_fixtures/draft-route.ts`, used by both), `docs/adr/0028-protocol-draft-key.md`, `docs/reference/deployment.md`, `backend/AGENTS.md`, `.agents/skills/frontend-ux/SKILL.md`, `docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-12-22-planning-protocol-design.md`, `backend/.vulture_baseline` only if it shrinks

- [ ] **Step 1: Browser tests.** The two draft routes are stubbed, as in `protocol-draft.ui.e2e.ts`; everything else is the local API at `dev`'s head, on the shared database that the sign-in and the page's own Supabase calls use, and whose schema this slice does not need or change. Page from this worktree: `npm run dev -- --port 8091`. Without `.env` files, ask the controller.

  1. New project, "telehealth diabetes": reading, three questions, reload, the same three, choose the second, the draft's text on the page. Keyboard only.
  2. Change my idea, send again; own words.
  3. Reading, "Fill it in myself", type a title without saving: the line appears, opens the questions, the title is still there.
  4. A choice that fails, then a reload: the same questions and the reason.
  5. The previous API (no `asks`): the POST body has two keys, and the draft lands.
  6. At 360 px and wide, light and dark, for the questions, the open notice and the failed choice: `expectFitsPhone`, targets of 44 px, `violations` empty.

  Break one on purpose and see it fail. **Not covered in a browser:** the real API and worker with questions, because the page creates its project through Supabase, in the shared database, and this branch's API runs on its own. Tasks 3 to 5 cover them on Postgres; say so in the PR.

- [ ] **Step 2: Docs.**
  - ADR 0028, amended with the date: the question call, its own limit of 20, both counts by kind in one table, what gives a use back, and the new most a person can spend in a day (10 drafts as before, and 20 questions of at most two requests and 30,000 tokens each).
  - `deployment.md`: `PROTOCOL_DRAFT_DAILY_LIMIT` counts drafts, a draft that ends in questions gives its use back, and 0 stops questions too. The effort holds for the question call. No new setting.
  - `backend/AGENTS.md`: the guard, and "the question step runs only in `protocol_draft_runner`; the person's lock and both limits are `protocol_draft_uses`".
  - `frontend-ux`: the state of the start box with questions. Stage 1 design: a note that a draft may ask first, with a link to the spec. Not ROADMAP.
- [ ] **Step 3: Run every gate**

```bash
cd "$WT" && npm run typecheck && npm run lint && npm run test:run && npm run build && npm run deadcode && npm run deadcode:production
cd "$WT/backend" && uv run ruff check . && uv run ruff format --check . && uv run pytest tests/unit -q
uv run pytest tests/integration -q -k "protocol or overview or migration or privilege or trace_privacy"
uv run alembic check
uv run python ../scripts/vulture_baseline.py --baseline .vulture_baseline --exec
{ uv run mypy app --ignore-missing-imports || true; } | uv run python ../scripts/mypy_baseline.py --baseline .mypy_baseline
cd "$WT" && for c in protocol_boundary scope_guards layered_arch api_response_envelope response_descriptions file_size retired_symbols copy_keys ui_primitives button_scale frontend_data_path react_query_keys rls_coverage; do
  uv --directory backend run python "../scripts/fitness/check_$c.py" || echo "FAILED $c"; done
bash scripts/docs/check-frontmatter.sh
npm run generate:api-types && git diff --exit-code frontend/types/api
git fetch origin dev && git ls-tree --name-only origin/dev backend/alembic/versions/ | tail -4
git diff --stat origin/dev...HEAD -- docs/ROADMAP.md frontend/components/layout frontend/components/articles/ImportMenu.tsx
```

  Expected: green; no baseline grew; this migration still follows `dev`'s head, or `dev` is merged and the file, `down_revision`, `expected_head` and the roundtrip test move together; the last command prints nothing.
- [ ] **Step 4: Commit** `test(protocol): questions in the browser; docs say what a question costs`

---

## Spec → tests

| Must be shown (4.2, 4.8, 6, 8) | Test |
|---|---|
| 1,000 characters or more, or a protocol with text, asks nothing | Task 4 `test_nothing_is_asked` |
| Also when the text came meanwhile | Task 4 `test_text_that_came_meanwhile_is_never_asked` |
| Clear goes on; vague ends with two or three | Task 4 first two; Task 2 fixtures |
| Failure, time limit, used-up limit go on | Task 4 `test_whatever_goes_wrong_the_draft_goes_on`, the 21st |
| A start that does not say it can ask is never asked | Task 3 `test_a_start_that_says_nothing_is_a_draft`; Task 4 |
| Reload in each state | Task 7 remount; Task 8 e2e 1 and 4 |
| Colleague's draft or save, agent's write leave the idea, for 7 days from the save | Task 5 `test_a_save_ends_them_and_gives_the_idea_back`, `test_the_seven_days_begin_at_the_save`; Task 7 |
| Refused or failed choice brings the questions back | Task 3 refused; Task 5 failed; Task 7; Task 8 e2e 4 |
| "Draft the empty fields" over a protocol with text never asks (R4) | Task 6 `ProtocolNotices.draft` |
| A choice after a save fills empty fields only (R9) | Tasks 3 and 4 |
| One idea stands in one place | Task 7 'one place for one idea' |
| No lock or transaction during a model call; a lost role spends no more | Task 4 |
| Double submit pays once | Task 3 repeated and at once; Task 6 ids |
| Idea and choice reach the prompt; idea rules hold | Task 3 stored idea; Task 4 `test_a_choice_writes_its_question_and_type` |
| Own words; change my idea | Tasks 6 and 7; Task 8 e2e 2 |
| No score, no claim | Task 2 prompt and hostile reply; Task 7 |
| Another manager and an outsider see no text | Task 3 guard and 403; Task 5 |
| Limits apart, per person, given back as ruled, own key free | Task 1 limits; Task 4 uses |
| Hostile text gives only schema-valid candidates | Task 2 `hostile`; Task 7 markup |
| Nothing of the text in logs | Task 4 logs; Task 5 marker test |
| Trace of both calls | Task 4 clear idea; `test_recorded_settings` |
| Document opened meanwhile | Task 7; Task 8 e2e 3 |
| Previous API: nothing new, drafting and saving work | Tasks 6 and 7; Task 8 e2e 5 |
| 360 px, 44 px, keyboard, light and dark, axe | Task 8 e2e 1 and 6 |

## Not verified while planning

- `existingReviews.ts` and `ExistingReviews.tsx`: read in the `frames` plan, not in code.
- `prumo_ask_test`: made by the controller, not seen while planning.
- The names of the CHECKs and the primary key in the database: from the naming convention and migration 0106's file, not from a live schema.
- That 6,000 output tokens and 30 seconds are enough for the default model at `low` effort. If not, the draft goes on and the row says `timeout` or `failed`: the owner can count the endings after the release.
