---
status: shipped
last_reviewed: 2026-12-24
owner: '@raphaelfh'
shipped_on: 2026-12-24
---

# Protocol facts (slice `facts`) Implementation Plan

> **Archived: historical record, not the current state.** Shipped in #1153.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Other modules read what the protocol says through one frozen interface, `ProtocolFacts`, and can write the first general criteria; no new code reads the protocol columns of `projects` directly.

**Architecture:** A pure function, `facts_of`, turns a protocol snapshot into `ProtocolFacts`. The live row and a stored version are both snapshots, so both go through it. `protocol_facts` picks the snapshot, `set_criteria` writes through `versioned_write`, two routes expose them. The Overview is the first reader that moves: `protocol_counts` gives it its numbers from the row it already loaded. A fitness check stops new outside readers and holds the present ones on a list that only shrinks.

**Tech Stack:** FastAPI, Pydantic v2, SQLAlchemy 2 async, Postgres (Supabase), pytest, Python `ast`.

**Spec:** [`docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-12-24-protocol-ideation-design.md`](../../../specs/archive/2027-01-01-shipped-sweep/2026-12-24-protocol-ideation-design.md), section 5, the `facts` row of section 8, the rules of section 6 that touch it, the roles paragraph of section 2.

## Global Constraints

- **Read `$WT/.claude/agents/ship-implementer-backend.md` first and work by it** (you may be a general engineer; that file is your seat). Where it and this plan differ, this plan wins. Load the skills it lists.
- **Worktree.** `WT=/Users/agent/claude-remote/Apps/prumo/.claude/worktrees/protocol-facts`, branch `feat/protocol-facts`. Use absolute paths and run `pwd` first: a shell may start in another worktree. Never push.
- **Red first:** every test a task names is written and seen failing before that task's implementation step, unless the step says it must pass at once. English only. Ruff line length 100, Python 3.11 syntax (no PEP 695 generics).
- **No migration in this slice.** The local Supabase database is shared with other sessions: never run `make db-fresh`, `make reset-db`, `supabase db reset` or `alembic stamp`, and leave the database at the head of `dev`.
- Never print `backend/.env`. If `Settings` reports missing variables, that file is not in the worktree: report `blocked`, do not invent values.
- No real AI model calls. No model name in code or commits.
- **Layers:** endpoint → service → repository → model. Endpoints call no repository. Schemas import no layer. Services `flush()`; the endpoint commits once.
- **Must not change:** the text sent to AI (byte-identical; do not edit the rendering code or the labels in `project_ai_context.py`), the protocol page's routes, and what the AI draft fills.
- **API:** `ApiResponse[T]` with typed models. Every `responses=` entry is an inline dict with a literal `"description"`. `@limiter.limit("60/minute")` on reads, `"30/minute"` on writes. Request models set `extra="forbid"`.
- `frontend/types/api/{openapi.json,schema.d.ts}` are generated, never edited by hand. After any route or schema change run `npm run generate:api-types` from `$WT` and commit both.
- Handler lines get no coverage through the ASGI client: each new endpoint also gets a direct unit test of its coroutine (`fn.__wrapped__`, collaborators patched in the endpoint module).
- **Tests must not depend on order.** CI splits the suite into four parts, each on its own database. Each test makes its own project: `make_project(db_session)` (rolled back) or the `project_id` fixture of `tests/integration/helpers/committed_project.py` (deleted after the test).
- Before each commit: `cd "$WT/backend" && uv run ruff check --fix . && uv run ruff format .`, then from `$WT` `python3 scripts/fitness/check_scope_guards.py` and `python3 scripts/fitness/check_layered_arch.py`. Run single `scripts/fitness/check_*.py` scripts, never `run_all.sh`.
- Vulture (dead code) is a list that only shrinks; Task 6 runs it. A symbol may wait for its caller until then.
- Each commit message ends with `Co-Authored-By: Claude Code <noreply@anthropic.com>`.

## Review Focus

1. **A criterion pasted from Word or a PDF** (no-break spaces, double spaces, split accents) → the same id as the typed one; a NUL character → 422 that names the place, never a 500. Tests: Tasks 2 and 4.
2. **An old row** (bare-string element, nested `timing`, null columns, junk items) → facts, never an error. Test: Task 2.
3. **Two managers create the criteria at once** (or one clicks twice) → one version, and a clear 409 for the second. Test: Task 4.
4. **An old version read after the review type was chosen** → `review_type` is still null at the version where nobody had chosen it. Test: Task 3.
5. **Criteria that differ only by case or spacing** share an id, but the Overview counts them apart today → its numbers must not move, nor what the protocol still needs. Test: Task 5.

## Rulings

| # | Ruling | Why | Cost if wrong |
|---|---|---|---|
| R1 | `other_sources` ← `protocol_metadata.other_id_methods` only. `unpublished_studies` feeds no fact | The page labels the first "Other sources" and the second "Unpublished studies" (`frontend/lib/copy/protocolFields.ts`) | Low: one more fact |
| R2 | `search_dates` is `{start, end}`, both free text or null | Two stored texts; joining them would invent a format | Low: the search module reads two keys |
| R3 | An element with no description and no criteria is left out, so an empty protocol has `elements: []` | "An empty protocol gives empty lists" | Low: drop one `if` |
| R4 | Id = `1-` + the first 16 hex digits of a SHA-256. `criteria_hash` has the same form | The prefix is the rule number the spec asks for. A protocol holds at most 700 criteria, so 64 bits do not collide | A longer id later is rule 2 |
| R5 | Case is ignored with `casefold()`, then composed again | It also handles `ß` and accents, which `lower()` does not | Low: rule 2 |
| R6 | "Has criteria" = one non-blank include or exclude item in any element or in the general criteria. Descriptions, notes, study designs, dates and languages do not count | The refusal protects criteria; the rest does not judge an article | Low: one expression, used by the fact and by the refusal |
| R7 | The Overview calls `protocol_counts(project)`, not `protocol_facts`. It returns the existing `OverviewProtocol` | The project is already loaded, so no query is added; the four numbers are exactly that model, so no new type | Low: one small function |
| R8 | `version` on the live read is the latest saved number, as on the protocol page. The text can be newer than it: a save landed between the reads of `live_state` (text of N+1, number N), or a seed, a migration or manual SQL changed the row outside the versions | One meaning for both reads, and the number always exists, so `?version=` of it works. `live_state` already reads in the safe order: never an older text with a newer number | A caller that stores the number next to something it made from the text must act on it: Task 3 gives the two ways, and the reference page repeats them |
| R9 | `final` is typed as null until slice `final`; no model for it now | Nothing fills it, and that slice decides its types | That slice widens one field |
| R10 | `?version=final` answers 422 now, like any text that is not a number | The spec brings it with slice `final` | None |
| R11 | "Somebody chose it" for the live row also counts a change made outside the versions (`stale`). The draft skips those fields earlier, so its behaviour stays | The row says so, and nobody else will | Low |
| R12 | `labels_for` gets the chosen type or null. A type nobody chose gives the same labels (`interventional`, `other` and null share them) | One rule; no second label table | None today; Task 2 pins it |
| R13 | The check watches the 11 snapshot columns plus `protocol_revision` | The spec lists "prompt context", which reads only that counter | Low: one name less |
| R14 | `project_details_service.py` is a named protocol module | It is one of the writers and compares what it is about to write | Low: one list entry |
| R15 | In this check a listed reader that is gone, or has no reason, fails. The other checks only report it | "A list that can only shrink": a line left behind would let the read come back | The session that removes a read also deletes its line |

## File Structure

| File | Responsibility |
|---|---|
| `backend/app/services/protocol_history.py` | gains the one rule for "somebody chose this value" |
| `backend/app/schemas/protocol_facts.py` | wire models: the facts, and the body of the criteria write |
| `backend/app/services/protocol_facts_service.py` | `facts_of` and `protocol_counts` (pure), `protocol_facts`, `set_criteria` |
| `backend/app/schemas/project_protocol.py`, `backend/app/utils/nul.py` | the criteria limits and the NUL refusal, each in one place |
| `backend/app/api/v1/endpoints/project_protocol.py` | two more routes |
| `backend/app/services/project_overview_service.py` | takes its protocol numbers from `protocol_counts` |
| `scripts/fitness/check_protocol_boundary.{py,baseline}` | the boundary and its list |
| `docs/reference/protocol-facts.md` | the interface, for people who write other modules |

---

### Task 1: One rule for "somebody chose this value"

**Worktree:** `/Users/agent/claude-remote/Apps/prumo/.claude/worktrees/protocol-facts`

**Files:**
- Modify: `backend/app/services/protocol_history.py`, `backend/app/services/protocol_draft_runner.py`
- Test: `backend/tests/unit/test_protocol_history.py`

**Interfaces:**
- Consumes: `VersionFacts` (`.changed_fields: list[str]`) from `app.repositories.protocol_version_repository`.
- Produces, in `app.services.protocol_history`:

```python
def was_chosen(
    key: str,
    value: ProtocolFieldValue,
    *,
    history: Sequence[VersionFacts],
    stale: Collection[str],
) -> bool: ...
```

**Rules.**
- A choice can hold a value nobody chose: `review_type` starts as `interventional` (the column's default), `other` (what `create_project_with_member` stores) or null.
- True when any of these holds: `key` is in `stale`; a version in `history` changed `key`, whoever wrote it; `value` is not one of the values the field has before anybody chose. For `review_type` those are `(None, "interventional", "other")`, for every other key `("",)`.
- `_UNCHOSEN`, with its comment, moves from the runner to `protocol_history.py`. The runner keeps no copy. A later slice adds to this one rule.
- **The runner's behaviour must not change.** In `_still_empty`, the set `changed` and the line `chosen = …` go away; the call becomes `field_is_empty(field, stored, was_set=was_chosen(field.key, stored, history=state.history, stale=state.stale))`. The set `meanwhile` and its `continue` stay as they are. That `continue` already skips every stale field, so passing `stale` changes nothing there.

- [ ] **Step 1: See the runner's tests pass before any change**

Run: `cd "$WT/backend" && uv run pytest tests/integration/test_protocol_draft_runner.py -q`
Expected: PASS. Note the count.

- [ ] **Step 2: Write the failing test** in `test_protocol_history.py`, with the file's own `_v` helper

```python
_START = _v(1, "baseline", [])


@pytest.mark.parametrize(
    ("key", "value", "history", "stale", "chosen"),
    [
        ("review_type", "interventional", [], (), False),
        ("review_type", "other", [], (), False),
        ("review_type", None, [], (), False),
        ("review_type", "diagnostic", [], (), True),
        ("review_type", "interventional", [_START, _v(2, "edit", ["review_title"])], (), False),
        ("review_type", "interventional", [_START, _v(2, "edit", ["review_type"])], (), True),
        ("review_type", "other", [_START, _v(2, "external", ["review_type"])], (), True),
        ("review_type", "other", [_START], ("review_type",), True),
        ("protocol_metadata.review_status", "", [], (), False),
        ("protocol_metadata.review_status", "completed", [], (), True),
    ],
)
def test_a_value_counts_as_chosen_only_when_something_says_so(key, value, history, stale, chosen):
    assert was_chosen(key, value, history=history, stale=stale) is chosen
```

- [ ] **Step 3: Run it**

Run: `cd "$WT/backend" && uv run pytest tests/unit/test_protocol_history.py -q`
Expected: FAIL, `ImportError: cannot import name 'was_chosen'`.

- [ ] **Step 4: Implement** `was_chosen` in `protocol_history.py` and use it in the runner. Remove what the runner no longer uses.

- [ ] **Step 5: Run**

Run: `cd "$WT/backend" && uv run pytest tests/unit/test_protocol_history.py tests/integration/test_protocol_draft_runner.py -q`
Expected: PASS, the runner file with the count of Step 1 and no edit to it. `grep -rn "_UNCHOSEN" app` finds `protocol_history.py` only.

- [ ] **Step 6: Commit** `refactor(protocol): one rule for a value somebody chose`

---

### Task 2: The facts, as a pure function of a snapshot

**Worktree:** `/Users/agent/claude-remote/Apps/prumo/.claude/worktrees/protocol-facts`

**Files:**
- Create: `backend/app/schemas/protocol_facts.py`, `backend/app/services/protocol_facts_service.py`
- Test: `backend/tests/unit/test_protocol_facts.py` (new)

**Interfaces:**
- Consumes: `was_chosen(key, value, *, history, stale) -> bool` from `app.services.protocol_history` (Task 1); `document_of(snapshot) -> ProtocolDocument` from `app.services.protocol_fields`; `labels_for(review_type: str | None) -> dict[str, str]` from `app.services.project_ai_context`; `PicotsSlotKey` from `app.schemas.project_protocol`.
- Produces, in `app.services.protocol_facts_service`:

```python
CRITERION_RULE = 1
Side = Literal["include", "exclude"]

def criterion_id(side: Side, text: str) -> str: ...

def facts_of(
    snapshot: Mapping[str, Any],
    *,
    version: int | None,
    revision: int,
    history: Sequence[VersionFacts],
    stale: Collection[str] = (),
) -> ProtocolFacts: ...
```

- Produces the schema below. Write it as it stands; the descriptions are published in the API contract and say which stored field feeds each fact.

```python
"""What the protocol says, for the rest of prumo: frozen, and never the stored columns.

Each description names the field that feeds the fact, by its path in ``ProtocolDocument``.
A text nobody wrote is null, a list nobody filled is empty.
"""

class _Fact(BaseModel):
    model_config = ConfigDict(frozen=True)


class ProtocolCriterion(_Fact):
    """One criterion. The id survives a move, a change of case and a change of spacing."""

    id: str = Field(
        description="``<rule>-<hash>`` of include or exclude plus the text, without the element. "
        "The same text in two elements has one id; a rewording makes a new one."
    )
    text: str = Field(description="The criterion as stored, trimmed.")


class ProtocolElement(_Fact):
    """One element of the question that says something; an empty one is left out."""

    key: PicotsSlotKey
    label: str = Field(description="The element's name for the review type.")
    description: str | None = Field(description="From ``picots.<key>.description``.")
    include: tuple[ProtocolCriterion, ...] = Field(description="From ``picots.<key>.inclusion``.")
    exclude: tuple[ProtocolCriterion, ...] = Field(description="From ``picots.<key>.exclusion``.")


class ProtocolGeneralCriteria(_Fact):
    """The criteria that belong to no element."""

    include: tuple[ProtocolCriterion, ...] = Field(
        description="From ``eligibility_criteria.inclusion``."
    )
    exclude: tuple[ProtocolCriterion, ...] = Field(
        description="From ``eligibility_criteria.exclusion``."
    )
    notes: str | None = Field(description="From ``eligibility_criteria.notes``.")


class ProtocolSearchDates(_Fact):
    """Free text, as stored: not necessarily a date."""

    start: str | None = Field(description="From ``protocol_metadata.search_date_from``.")
    end: str | None = Field(description="From ``protocol_metadata.search_date_to``.")


class ProtocolFacts(_Fact):
    """What the protocol says, live or at one saved version."""

    version: int | None = Field(
        description="The version read. For the live text, the latest saved number, or null before "
        "the first change; the text is newer than that number when a save lands during the read "
        "or the project was changed outside the versions. Reading that number gives its own text."
    )
    revision: int = Field(
        description="The counter that moves with the elements, the general criteria, the study "
        "designs, the review type and the switch that sends them to the AI."
    )
    final: None = Field(
        default=None, description="Always null: a protocol cannot be marked as final yet."
    )
    review_type: str | None = Field(
        description="From ``review_type``; null while nobody chose it, whatever is stored."
    )
    title: str | None = Field(description="From ``review_title``.")
    question: str | None = Field(description="From ``protocol_metadata.review_question``.")
    condition: str | None = Field(description="From ``condition_studied``.")
    keywords: tuple[str, ...] = Field(description="From ``review_keywords``.")
    elements: tuple[ProtocolElement, ...] = Field(
        description="From ``picots``, in the order of the document."
    )
    general: ProtocolGeneralCriteria
    study_designs: tuple[str, ...] = Field(description="From ``study_design.types``.")
    date_restrictions: str | None = Field(
        description="From ``protocol_metadata.study_date_restrictions``."
    )
    search_dates: ProtocolSearchDates
    languages: str | None = Field(
        description="From ``protocol_metadata.language_restrictions``: free text, as stored."
    )
    databases: tuple[str, ...] = Field(description="From ``protocol_metadata.databases``.")
    strategy: str | None = Field(description="From ``search_strategy``.")
    other_sources: str | None = Field(description="From ``protocol_metadata.other_id_methods``.")
    criteria_hash: str | None = Field(
        description="``<rule>-<hash>`` of the sorted unique criterion ids; null without criteria. "
        "A move or a new description leaves it alone; ``revision`` covers those."
    )
    has_criteria: bool = Field(
        description="Whether any element or the general criteria hold a criterion."
    )
```

**Rules.**
- `facts_of` reads only `document_of(snapshot)`. That function already accepts every old shape and trims and drops blank list items. Do not read the raw snapshot.
- Order: elements as `PicotsSlots` declares them (population, index_models, comparator_models, outcomes, timing, setting_and_intended_use); criteria as stored, repeats kept.
- An element is left out when its description is blank and both lists are empty.
- A text that is blank after trimming is null; any other text is returned as stored, not trimmed.
- `review_type` is the stored value when `was_chosen("review_type", value, history=history, stale=stale)`, else null. Labels come from `labels_for(review_type)` with that result.
- **Normalisation of a criterion, rule 1:** `unicodedata.normalize("NFC", text)`, then `" ".join(text.split())` (this also collapses no-break spaces), then `.casefold()`, then NFC again.
- **Id:** `f"{CRITERION_RULE}-{digest}"`, where `digest` is the first 16 hex digits of the SHA-256 of `f"{side}\n{normalised}"` in UTF-8.
- **`criteria_hash`:** the same form and length, over the sorted unique ids joined with `"\n"`.
- Any change to these steps needs a new `CRITERION_RULE`. Say so in the constant's comment: other modules store these ids.

- [ ] **Step 1: Write the failing tests**

```python
_SEPSIS = "1-f664f4dceaea7761"   # include, "Adults with sepsis"
_ANIMALS = "1-fdaa6cc9a2272b35"  # exclude, "Animal studies"

def _facts(history=(), stale=(), **columns) -> ProtocolFacts:
    return facts_of(columns, version=None, revision=1, history=history, stale=stale)

def test_every_field_of_a_full_protocol():
    # every column filled; version=4, revision=9, one edit in the history that changed review_type.
    # Compare facts.model_dump(mode="json") with one literal dict that names EVERY key of
    # ProtocolFacts, so a missing or crossed mapping fails. Give each stored field its own text,
    # and also fill protocol_metadata.unpublished_studies: its text must appear nowhere.

@pytest.mark.parametrize("columns", [{}, dict.fromkeys(SNAPSHOT_COLUMNS)])
def test_an_empty_protocol_gives_empty_lists_and_nulls(columns):
    # elements, keywords, study_designs, databases == []; general == {"include": [], "exclude": [],
    # "notes": None}; search_dates == {"start": None, "end": None}; every other fact None,
    # has_criteria False, revision 1

def test_old_shapes_are_read_and_never_an_error():
    # picots {"population": "Adults", "index_models": None, "outcomes": ["junk"],
    #   "timing": {"prediction_moment": {"description": "admission",
    #              "exclusion": ["After discharge"]}, "prediction_horizon": ""}};
    # eligibility_criteria ["junk"]; study_design {"types": ["RCT", 7, None, " "]};
    # protocol_metadata None; review_keywords None; review_title "  "
    # -> element keys ["population", "timing"], population.description "Adults",
    #    timing.exclude texts ["After discharge"], study_designs ["RCT"], title None

def test_order_is_the_documents():
    # slots given in reverse key order, criteria "b", "a", "b" in one of them:
    # keys come in document order, texts stay ["b", "a", "b"], the two "b" share an id

def test_the_id_is_pinned():
    assert criterion_id("include", "Adults with sepsis") == _SEPSIS
    assert criterion_id("exclude", "Animal studies") == _ANIMALS
    assert criterion_id("exclude", "Adults with sepsis") == "1-f0879f71861aa5b1"

@pytest.mark.parametrize("text", ["ADULTS with sepsis", "  Adults   with\u00a0sepsis\n"])
def test_the_id_survives_case_and_spacing(text):
    assert criterion_id("include", text) == _SEPSIS

def test_composed_and_split_accents_share_an_id():
    assert criterion_id("include", "Caf\u00e9") == criterion_id("include", "CAFE\u0301")

@pytest.mark.parametrize("text", ["Adults with severe sepsis", "Adults with sepsis."])
def test_a_rewording_makes_a_new_id(text):
    assert criterion_id("include", text) != _SEPSIS

def test_a_move_keeps_the_id_and_the_hash():
    # "Adults with sepsis" in population, then in outcomes, then in the general criteria:
    # one id and one criteria_hash in all three

def test_the_hash_is_of_the_unique_ids():
    # population includes "Adults with sepsis", general excludes "Animal studies":
    # criteria_hash == "1-6a1a7b9a890914a8"
    # the same with a second copy in another element, other order, or a new description: equal
    # one criterion more, or the same text moved from include to exclude: different

@pytest.mark.parametrize("columns", [
    {"picots_config_ai_review": {"population": {"description": "Adults"}}},
    {"eligibility_criteria": {"inclusion": [" "], "exclusion": None, "notes": "Ask Ana"}},
    {"study_design": {"types": ["RCT"]}},
])
def test_text_that_is_not_a_criterion_is_not_one(columns):
    # has_criteria is False and criteria_hash is None

@pytest.mark.parametrize("stored", [None, "interventional", "other"])
def test_a_type_nobody_chose_is_null_and_keeps_the_labels_of_the_prompt(stored):
    # index_models has a description; review_type is None;
    # the element's label == labels_for(stored)["index_models"] == "Intervention"

def test_a_chosen_type_names_the_elements():
    # stored "diagnostic", no history -> review_type "diagnostic", label "Index test"
    # stored "interventional" with an edit of review_type in the history -> "interventional"

def test_facts_are_frozen():
    # assigning facts.title raises ValidationError; hash(facts) works, so no list is inside
```

- [ ] **Step 2: Run**

Run: `cd "$WT/backend" && uv run pytest tests/unit/test_protocol_facts.py -q`
Expected: FAIL, `ModuleNotFoundError: No module named 'app.services.protocol_facts_service'`.

- [ ] **Step 3: Implement** the schema and the pure half of the service. No database code yet.

- [ ] **Step 4: Run**

Run: `cd "$WT/backend" && uv run pytest tests/unit/test_protocol_facts.py tests/unit/test_project_ai_context.py -q`
Expected: PASS. If a pinned id differs, the rule is wrong, not the test.

- [ ] **Step 5: Commit** `feat(protocol): the facts of a protocol, from any snapshot`

---

### Task 3: Read the facts, live or at a version

**Worktree:** `/Users/agent/claude-remote/Apps/prumo/.claude/worktrees/protocol-facts`

**Files:**
- Modify: `backend/app/services/protocol_facts_service.py`, `backend/app/api/v1/endpoints/project_protocol.py`, generated API types
- Test: `backend/tests/integration/test_protocol_facts_api.py` (new), `backend/tests/unit/test_project_protocol_endpoint_unit.py`

**Interfaces:**
- Consumes: `facts_of(snapshot, *, version, revision, history, stale=()) -> ProtocolFacts` (Task 2, same module) and `ProtocolFacts` from `app.schemas.protocol_facts`; from `app.services.protocol_page_service`: `live_state(db, project_id) -> LiveState` with `.project`, `.snapshot`, `.latest` (a `ProtocolVersion` or `None`), `.history`, `.stale`, raising `NotFoundError("Project")`; from `app.services.protocol_version_service`: `owned_protocol_version(db, *, project_id, number) -> ProtocolVersion`; `ProtocolVersionRepository(db).facts(project_id) -> list[VersionFacts]`, oldest first.
- Produces:
  - `async def protocol_facts(db: AsyncSession, project_id: UUID, at: int | None = None) -> ProtocolFacts`
  - `GET /api/v1/projects/{project_id}/protocol/facts?version=<n>` → `ApiResponse[ProtocolFacts]`, handler `read_protocol_facts(project_id, request, db, version)`.

**Rules.**
- Live (`at is None`): the snapshot, history and `stale` of `live_state`; `version` = the latest saved number or null; `revision` = the project's `protocol_revision`. Use `live_state`, do not load the project yourself: it never pairs a number with an older text.
- **The live text can be newer than `version`:** a save that lands between the reads of `live_state` gives the text of N+1 with the number N, and so does a change made outside the versions. Do not hide it and do not add a lock to the read. The docstring of `protocol_facts` says it, and says what a caller that stores the number does, one of two:
  - It takes the project lock first, in the same transaction: `await ProjectRepository(db).lock_for_update(project_id)`, then `protocol_facts(db, project_id)`. Every save takes that lock, so none can land in between. It does not shut out a change made outside the versions.
  - It reads again at the number, `protocol_facts(db, project_id, at=facts.version)`, and works from that text. A saved version never changes, so this pair is always exact. Over HTTP it is the only way: `?version=<n>`.
- **`protocol_facts` checks no membership.** Its docstring says so, as that of `set_criteria` will: the caller has already passed the project's gate (the route here, a service's own endpoint elsewhere).
- Stored: `owned_protocol_version` binds the number to the project (404 `Protocol version not found` for a missing and a foreign number alike). `version` = `at`; `revision` = that version's `protocol_revision`; the history is cut to `number <= at`, because what was chosen later was not chosen then.
- The route uses `dependencies=[Depends(require_project_scope)]`: every member reads; an outsider and a missing project both get 403, before any version is looked up.
- `version: int | None = Query(default=None, ge=1, le=_INT4_MAX, description="A saved version; the live text when left out.")`. `final` is not a number, so it answers 422 until a later slice.
- `responses=`: 403 "Not a member of the project, or no such project", 404 "No such version in this project", 422 "version out of range". Rate `"60/minute"`. A read never commits and never makes a version.
- The first line of the endpoint module's docstring now also names the facts.

- [ ] **Step 1: Write the failing integration tests.** Copy the `_request` helper shape of `tests/integration/test_protocol_versions_api.py` (it clears the dependency overrides in `finally`). Save through `PATCH …/protocol`.

```python
async def test_a_project_nobody_wrote_gives_empty_facts(db_session): ...
    # 200; version None, revision 1, final None, review_type None, elements [], general lists [],
    # criteria_hash None, has_criteria False; versions_of(db, pid) == [] after the read

async def test_the_latest_version_and_the_live_text_say_the_same(db_session): ...
    # save title, review_type "diagnostic", one population criterion, databases;
    # GET without version == GET ?version=2, compared as whole "data" objects; version == 2

async def test_an_old_version_answers_as_it_stood(db_session): ...
    # save 1: population inclusion ["Adults"], index_models description "Lactate"
    # save 2: population inclusion ["Adults over 60"], review_type "diagnostic"
    # ?version=2: "Adults", review_type None, the label of index_models "Intervention",
    #             revision == versions_of(...)[1]["protocol_revision"]
    # ?version=3: "Adults over 60", "diagnostic", "Index test"; the two criteria_hash differ
    # ?version=1 (the starting point): elements [] and review_type None

async def test_a_change_outside_the_versions_keeps_the_latest_number(db_session): ...
    # save title "A" (version 2), then raw SQL sets review_title = 'B':
    # the live read answers title "B" with version 2; ?version=2 answers "A";
    # versions_of(...) still has two rows

async def test_a_type_set_outside_the_versions_counts_as_chosen(db_session): ...
    # after one save, raw SQL sets review_type = 'predictive_model', then 'other';
    # the live read answers "other"; ?version=2 answers None

async def test_an_unknown_and_a_foreign_version_are_404_alike(db_session): ...
    # project A has 3 versions, project B has 2: ?version=3 on B and ?version=99 on B
    # -> 404, code "NOT_FOUND", same message

@pytest.mark.parametrize("version", ["0", "-1", "2147483648", "final", "x"])
async def test_a_version_that_is_no_number_is_422(version, db_session): ...

@pytest.mark.parametrize("role", ["manager", "reviewer", "consensus", "viewer"])
async def test_every_member_reads(role, db_session): ...  # add_member(db, pid, role) -> 200

async def test_an_outsider_gets_403_and_no_data(db_session, client_as_outsider): ...
    # the project, the project with ?version=1, and an unknown project id: all 403,
    # and "criteria_hash" is not in any body
```

- [ ] **Step 2: Write the failing handler test** in `test_project_protocol_endpoint_unit.py`: `_facts_handler = pp.read_protocol_facts.__wrapped__`; add `facts=AsyncMock(return_value=_FACTS)` to the `collaborators` fixture, patched over `pp.protocol_facts`, with `_FACTS = facts_of({}, version=None, revision=1, history=[])`. For `version` in `(None, 3)`: awaited once with `(collaborators.db, project_id, at=version)`, `response.data == _FACTS`, the `trace_id` is passed on, nothing is committed.

- [ ] **Step 3: Run**

Run: `cd "$WT/backend" && uv run pytest tests/integration/test_protocol_facts_api.py tests/unit/test_project_protocol_endpoint_unit.py -q`
Expected: FAIL. The unit file fails with `AttributeError: … has no attribute 'read_protocol_facts'`; the integration tests get 404 for an unknown route.

- [ ] **Step 4: Implement** `protocol_facts` and the route.

- [ ] **Step 5: Run**

Run: `cd "$WT/backend" && uv run pytest tests/integration/test_protocol_facts_api.py tests/unit/test_project_protocol_endpoint_unit.py tests/unit/test_protocol_facts.py tests/unit/test_request_trace_privacy.py -q`
Expected: PASS.

- [ ] **Step 6: Regenerate the API types.** Run `npm run generate:api-types` from `$WT`. `git -C "$WT" diff frontend/types/api` shows one new path and the new schemas (`ProtocolFacts`, `ProtocolElement`, `ProtocolCriterion`, `ProtocolGeneralCriteria`, `ProtocolSearchDates`, and the response envelope); no existing schema changes.

- [ ] **Step 7: Commit** `feat(protocol): read the facts, live or at a version`

---

### Task 4: Write the first criteria from another module

**Worktree:** `/Users/agent/claude-remote/Apps/prumo/.claude/worktrees/protocol-facts`

**Files:**
- Modify: `backend/app/schemas/protocol_facts.py`, `backend/app/schemas/project_protocol.py`, `backend/app/schemas/protocol.py`, `backend/app/utils/nul.py`, `backend/app/schemas/common.py`, `backend/app/services/protocol_facts_service.py`, `backend/app/api/v1/endpoints/project_protocol.py`, generated API types
- Test: `backend/tests/integration/test_protocol_set_criteria.py` (new), `backend/tests/unit/test_project_protocol_endpoint_unit.py`

**Interfaces:**
- Consumes: `protocol_facts(db, project_id, at=None) -> ProtocolFacts` (`.has_criteria: bool`, `.general.include[].text`) and `facts_of` in `app.services.protocol_facts_service`; `live_state(db, project_id) -> LiveState` from `protocol_page_service`; `versioned_write(db, project_id, *, actor, write)` and `VersionActor(user_id=…)` (origin `edit` by default) from `protocol_version_service`; `merged_columns(snapshot, edits) -> dict` and `canonical_value(key, raw)` from `protocol_fields`; `write_project_columns(db, project, *, columns)` from `project_protocol`; `AppError(code, message, status_code)` from `app.core.error_handler`.
- Produces:

```python
# app/schemas/project_protocol.py: the limits, once
Criterion = Annotated[str, StringConstraints(min_length=1, max_length=500)]  # was _Criterion
CriteriaList = Annotated[list[Criterion], Field(max_length=50)]
# EligibilityCriteria.inclusion / .exclusion: CriteriaList = Field(default_factory=list)

# app/utils/nul.py: the body of ProtocolSave._no_nul, moved; ProtocolSave calls it
def refuse_nul(data: Any) -> Any: ...  # returns data, or raises ValueError naming the place

# app/schemas/protocol_facts.py
class ProtocolCriteriaWrite(BaseModel):  # extra="forbid"
    include: CriteriaList = Field(default_factory=list)
    exclude: CriteriaList = Field(default_factory=list)

# app/schemas/common.py, ApiErrorCode, after PROTOCOL_DRAFT_LIMIT
PROTOCOL_HAS_CRITERIA = "PROTOCOL_HAS_CRITERIA"

# app/services/protocol_facts_service.py
async def set_criteria(
    db: AsyncSession, project_id: UUID, criteria: ProtocolCriteriaWrite, *, user_id: UUID
) -> ProtocolFacts: ...
```

- Route: `POST /api/v1/projects/{project_id}/protocol/criteria` → 200 `ApiResponse[ProtocolFacts]`, handler `set_protocol_criteria(project_id, body, request, db, manager)`.

**Rules.**
- It writes the **general** criteria (`eligibility_criteria.inclusion` and `.exclusion`) and nothing else. The notes and any other stored key of that column stay: `merged_columns` keeps them. Only a side the caller sent with a non-blank item is written.
- **Refused** when the protocol already has criteria: `AppError(code=ApiErrorCode.PROTOCOL_HAS_CRITERIA, message="The protocol already has criteria.", status_code=409)`, built by a small function as `_already_running` in `protocol_draft_service.py`. "Has criteria" is the fact `has_criteria`: one non-blank include or exclude item in any element or in the general criteria. A description, notes or study designs are not criteria.
- **The check runs inside `write()`**, on a fresh `live_state` read under the project row lock that `versioned_write` takes. A check before the lock would let two requests both pass.
- The first change of a project is preceded by its starting point, so `versions_of` shows `["baseline", "edit"]`: that is one change.
- The body is refused (422) with no non-blank criterion at all (`model_validator(mode="after")`, message "Send at least one criterion."), above the limits, with an unknown key, or with a NUL character (`model_validator(mode="before")` calling `refuse_nul`).
- The service only flushes and checks no role; its docstring says the caller has passed the manager gate and commits. The route uses `Depends(require_project_manager)`, `"30/minute"`, and commits once.
- `responses=`: 403 "Not a manager of the project, or no such project", 409 "Refused: the protocol already has criteria (PROTOCOL_HAS_CRITERIA)", 422 "No criterion, too many or too long, an unknown key, or a NUL character".

- [ ] **Step 1: Write the failing integration tests**

```python
async def test_the_first_criteria_make_one_version_and_come_back_as_facts(db_session): ...
    # body {"include": ["Adults"], "exclude": ["Animal studies"]} -> 200
    # data: general include/exclude texts, has_criteria True, version 2, revision == before + 1
    # data == the "data" of a fresh GET …/protocol/facts
    # versions: origins ["baseline", "edit"]; [1].changed_fields == ["eligibility_criteria.inclusion",
    #   "eligibility_criteria.exclusion"]; [1].author_id == SEED.primary_profile

async def test_notes_and_the_rest_of_the_protocol_stay(db_session): ...
    # first save eligibility notes "Ask Ana", population description "Adults", title "T"
    # POST only {"include": ["ICU"]} -> 200, one more "edit" with
    # changed_fields == ["eligibility_criteria.inclusion"]; notes, description and title unchanged

_HAS = [
    ("eligibility_criteria", {"inclusion": ["Adults"]}),
    ("eligibility_criteria", {"exclusion": ["Animals"]}),
    ("picots_config_ai_review", {"outcomes": {"inclusion": ["Mortality"]}}),
    ("picots_config_ai_review", {"timing": {"prediction_moment": {"exclusion": ["Late"]},
                                            "prediction_horizon": ""}}),
]
@pytest.mark.parametrize(("column", "value"), _HAS)
async def test_a_protocol_with_criteria_is_refused(column, value, db_session): ...
    # raw SQL sets the column -> 409, code "PROTOCOL_HAS_CRITERIA";
    # versions_of == [] and the column is as it was

_HAS_NOT = [
    ("eligibility_criteria", {"inclusion": ["  "], "exclusion": None, "notes": "Ask Ana"}),
    ("eligibility_criteria", ["junk"]),
    ("picots_config_ai_review", {"population": {"description": "Adults"}, "timing": "at admission"}),
    ("study_design", {"types": ["RCT"], "notes": ""}),
]
@pytest.mark.parametrize(("column", "value"), _HAS_NOT)
async def test_other_text_is_no_criterion(column, value, db_session): ...  # -> 200

@pytest.mark.parametrize(("body", "said"), [
    ({}, "at least one criterion"),
    ({"include": ["  "], "exclude": ["\t"]}, "at least one criterion"),
    ({"include": [f"c{i}" for i in range(51)]}, "include"),
    ({"exclude": ["x" * 501]}, "exclude"),
    ({"include": ["Adults"], "notes": "x"}, "notes"),
    ({"include": ["ok", "a\x00b"]}, "include.1"),
])
async def test_a_bad_body_is_422_and_writes_nothing(body, said, db_session): ...
    # code "VALIDATION_ERROR", `said` in the message, no NUL in it, versions_of == []

@pytest.mark.parametrize("role", ["reviewer", "consensus", "viewer"])
async def test_only_a_manager_writes(role, db_session): ...  # 403, versions_of == []

async def test_an_outsider_and_a_missing_project_get_403(db_session, client_as_outsider): ...

async def test_two_at_once_make_one_version(session_factory, project_id): ...
    # committed_project.race(session_factory, first, second)
    # first: set_criteria(db, project_id, ProtocolCriteriaWrite(include=["A"]), user_id=…)
    # second: the same with ["B"] inside `with pytest.raises(AppError) as raised`;
    #   raised.value.code == "PROTOCOL_HAS_CRITERIA", status_code == 409
    # afterwards origins == ["baseline", "edit"] and the general include texts == ["A"]
```

For `session_factory` and `project_id`, assign the fixtures at module level as `test_protocol_page_save.py` does.

- [ ] **Step 2: Write the failing handler tests** in `test_project_protocol_endpoint_unit.py`: `_criteria_handler = pp.set_protocol_criteria.__wrapped__`, `pp.set_criteria` patched in the `collaborators` fixture. One test: awaited once with `(collaborators.db, project_id, body, user_id=user)`, one commit, the facts and the `trace_id` in the envelope. One test: when the service raises `AppError`, it is raised on and nothing is committed.

- [ ] **Step 3: Run**

Run: `cd "$WT/backend" && uv run pytest tests/integration/test_protocol_set_criteria.py tests/unit/test_project_protocol_endpoint_unit.py -q`
Expected: FAIL, `ImportError: cannot import name 'ProtocolCriteriaWrite'` and no attribute `set_protocol_criteria`.

- [ ] **Step 4: Implement.** Move the limits and the NUL refusal first, then the service, then the route.

- [ ] **Step 5: Run**

Run: `cd "$WT/backend" && uv run pytest tests/integration/test_protocol_set_criteria.py tests/integration/test_protocol_facts_api.py tests/integration/test_protocol_page_save.py tests/unit/test_project_protocol_endpoint_unit.py tests/unit/test_protocol_fields.py -q`
Expected: PASS. `test_protocol_page_save.py` passes without an edit: that proves the page's limits and NUL message did not move.

- [ ] **Step 6: Regenerate the API types** with `npm run generate:api-types` from `$WT`. The diff adds one path and `ProtocolCriteriaWrite`; `EligibilityCriteria` and `ProtocolSave` do not change.

- [ ] **Step 7: Commit** `feat(protocol): another module can write the first criteria`

---

### Task 5: The Overview asks the protocol module for its numbers

**Worktree:** `/Users/agent/claude-remote/Apps/prumo/.claude/worktrees/protocol-facts`

**Files:**
- Modify: `backend/app/services/protocol_facts_service.py`, `backend/app/services/project_overview_service.py`
- Test: `backend/tests/integration/test_project_overview_service.py`

**Interfaces:**
- Consumes: `facts_of(snapshot, *, version, revision, history, stale=()) -> ProtocolFacts` in `app.services.protocol_facts_service`; its `.elements` and `.general` each have `.include` and `.exclude`, tuples of `ProtocolCriterion(id, text)`. `snapshot_of(project)` and `field_values(snapshot)` from `app.services.protocol_fields`; `protocol_needs(values) -> list[ProtocolNeed]` (`.missing: bool`) from `app.services.protocol_needs`; `OverviewProtocol(inclusion_criteria, exclusion_reasons, needed_missing, needed_total)`, four integers, from `app.schemas.project_overview`.
- Produces, in `app.services.protocol_facts_service`:

```python
def protocol_counts(project: Project) -> OverviewProtocol: ...
```

- `ProjectOverviewRead` and every number in it stay as they are.

**Rules.**
- `protocol_counts` is pure: it takes the row the Overview already loaded, calls `snapshot_of(project)` once, and gets all four numbers from that snapshot. No query is added, so the statement bound of the Overview test and its measured number do not change.
- It calls `facts_of` with `version=None`, `revision=project.protocol_revision` and `history=()`. The history only decides `review_type`, which these numbers do not use.
- **How criteria are counted today, and must stay counted:** `protocol_inclusion_criteria` and `protocol_exclusion_reasons` return the items of every element, then the general ones, without repeats of the **exact trimmed text**. So "Adults" in two places counts once, but "Adults" and "adults" count twice, and so do two texts that differ by an inner space. Therefore count distinct `text`, **never distinct `id`**: ids ignore case and spacing and would lower the number.
- What is needed: `needed_missing` is how many of the needs have `.missing`, `needed_total` how many there are, as `build_overview` computes them now.
- `build_overview` calls `protocol_counts(project)` once, passes the two criteria counts to `OverviewFacts` and the whole object as `protocol=`. It keeps `project.settings`: the screening settings are not protocol columns.
- Remove from the Overview the imports of `protocol_exclusion_reasons`, `protocol_inclusion_criteria`, `field_values`, `snapshot_of`, `protocol_needs` and `OverviewProtocol`. Leave the functions: other modules use them.

- [ ] **Step 1: Write the test of today's numbers and see it PASS on the old code**

```python
async def test_the_protocol_numbers_count_by_exact_text(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    # raw SQL, as test_protocol_counts does:
    # picots_config_ai_review = {
    #   "population": {"description": "Adults in intensive care", "inclusion": ["Adults", "adults"]},
    #   "outcomes": {"inclusion": ["Adults", "30-day  mortality"]},      <- two spaces
    #   "timing": {"prediction_moment": {"exclusion": ["After discharge"]},
    #              "prediction_horizon": ""}}
    # eligibility_criteria = {"inclusion": ["Adults ", "30-day mortality", " "],
    #   "exclusion": ["After discharge", "Not ML"]}
    # protocol_metadata = {"review_question": "Does X predict Y?", "databases": ["PubMed"]}
    view = await _overview(db_session, MANAGER, project_id)
    assert (view.protocol.inclusion_criteria, view.protocol.exclusion_reasons) == (4, 2)
    assert (view.protocol.needed_missing, view.protocol.needed_total) == (18, 21)
```

Run: `cd "$WT/backend" && uv run pytest tests/integration/test_project_overview_service.py -q`
Expected: PASS, the new test included. It pins what must not move: the three needed fields filled are the question, the population's description and the databases.

- [ ] **Step 2: Write the failing test that the protocol module is the source**

```python
async def test_the_protocol_numbers_come_from_the_protocol_module(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    project_id = await make_project(db_session)
    told = OverviewProtocol(
        inclusion_criteria=3, exclusion_reasons=1, needed_missing=5, needed_total=9
    )
    monkeypatch.setattr(
        "app.services.project_overview_service.protocol_counts", lambda project: told
    )
    view = await _overview(db_session, MANAGER, project_id)
    assert view.protocol == told
```

Run the same command. Expected: this test FAILS with `AttributeError: … has no attribute 'protocol_counts'`; the others pass.

- [ ] **Step 3: Implement** `protocol_counts`, then use it in `build_overview`.

- [ ] **Step 4: Run**

Run: `cd "$WT/backend" && uv run pytest tests/integration/test_project_overview_service.py tests/integration/test_project_overview_endpoint.py tests/unit/test_project_overview_actions.py tests/unit/test_project_overview_endpoint_unit.py tests/unit/test_protocol_facts.py -q`
Expected: PASS; no older assertion was edited. `grep -nE "picots_config_ai_review|eligibility_criteria|snapshot_of|field_values|protocol_needs" app/services/project_overview_service.py` finds nothing.

- [ ] **Step 5: Commit** `refactor(overview): the protocol module counts what the overview shows`

---

### Task 6: The boundary check, and the documents

**Worktree:** `/Users/agent/claude-remote/Apps/prumo/.claude/worktrees/protocol-facts`

**Files:**
- Create: `scripts/fitness/check_protocol_boundary.py`, `scripts/fitness/check_protocol_boundary.baseline`, `docs/reference/protocol-facts.md`
- Modify: `scripts/fitness/run_all.sh`, `scripts/fitness/README.md`, `.github/workflows/ci.yml` (one comment), `docs/README.md`, `backend/AGENTS.md`
- Test: `backend/tests/unit/scripts/test_check_protocol_boundary.py`, `backend/tests/unit/scripts/test_check_protocol_boundary_canary.py` (both new)

**Interfaces:**
- Consumes: the tree after Task 5 (`project_overview_service.py` reads no protocol column and does not call `snapshot_of`); `SNAPSHOT_COLUMNS` from `app.services.protocol_fields`, in the test only. The script imports nothing from `app`: that would construct `Settings`.
- Produces: `python3 scripts/fitness/check_protocol_boundary.py [--repo-root PATH] [--baseline PATH]`, exit 0 clean, 1 finding, 2 nothing trustworthy was scanned. Style model: `scripts/fitness/check_layered_arch.py`, without its telemetry and JSONL options. Names the test reads: `PROTOCOL_COLUMNS: frozenset[str]`, `PROTOCOL_MODULES: frozenset[str]` (repo-relative paths), `load_baseline(path) -> dict[str, str]` (entry → reason).

**What it does.** It parses every `.py` under `backend/app/` and reports each read of the protocol columns of a project row outside the named modules. A finding is `path:what`, without a line number in the key, so moving code does not matter but a new column in a listed file fails.

- `PROTOCOL_COLUMNS`: `review_title`, `condition_studied`, `review_rationale`, `review_context`, `search_strategy`, `review_type`, `review_keywords`, `picots_config_ai_review`, `eligibility_criteria`, `study_design`, `protocol_metadata`, `protocol_revision`.
- `PROTOCOL_MODULES`, all in `backend/app/services/`: `protocol_fields.py`, `protocol_page_service.py`, `protocol_version_service.py`, `protocol_facts_service.py`, `project_protocol.py`, `project_ai_context.py`, `project_details_service.py`. Exact names, no `protocol_*` pattern: a new module must be added on purpose.
- **What counts as a project row**, so that a column of the same name on `Article`, `ProtocolVersion` or a run never alarms: the class `Project`; a name or an attribute called `project` (`member.project`); a name annotated with `Project`; a name assigned from an expression that contains `Project` or `ProjectRepository`. Names are collected per file.
- **What counts as a read:** `<project row>.<column>` (this covers `select(Project.review_type)` and `load_only(...)`); `getattr(<project row>, "<column>")`, reported as the column; `getattr(<project row>, <anything not a constant>)`, reported as `getattr`; a string constant that is not a docstring, holds `FROM`, `JOIN` or `UPDATE` followed by `projects` or `public.projects`, and names a column as a whole word.
- **The raw snapshot is a read too.** `snapshot_of(project)` in `protocol_fields.py` returns all the columns at once, so any use of it outside the named modules is reported as `snapshot_of`: a `from … import snapshot_of`, with or without `as`, whatever the module (this covers every call under either name), and any attribute `.snapshot_of` (`protocol_fields.snapshot_of(row)`, also when the module has another name). The argument does not matter.
- **Not reported:** a keyword when building a row (`Project(review_type=…)`, `seed_screening.py`), calls to other functions of the protocol modules such as `load_exclusion_reasons` or `protocol_counts`, and the snapshot of a stored version (`version.snapshot`). The docstring says what it cannot see: a row under another name in a file that never mentions `Project`, `Project.__table__.c`, the `.snapshot` of a `LiveState` (`protocol_draft_runner.py` uses it), and SQL whose columns and table sit in different pieces. It also says that SQL joining `projects` to a table with a column of the same name is reported.
- **The list** is `scripts/fitness/check_protocol_boundary.baseline`, one `path:what  # reason` per line. Exit 1 on a read that is not listed, on a listed read that is gone ("delete the line"), and on a line without a reason.
- Exit 2: no `.py` files, or a file that does not parse.
- The failure message says what to do: "Read it through `protocol_facts_service.protocol_facts` (docs/reference/protocol-facts.md)."

The first list, checked against the tree on 2026-12-24 (all under `backend/app/services/`):

| Entry | Reason to write |
|---|---|
| `project_read_service.py:getattr` | the agent's project overview returns the stored details, which it sends back as `expected` in an edit |
| `project_read_service.py:protocol_revision` | the same read tells the agent the counter |
| `project_setup_readiness.py:protocol_revision` | the readiness answer carries the counter |
| `project_setup_readiness.py:review_type` | warns when no type is stored; moves when "chosen" replaces "stored" there |
| `run_prompt_context.py:protocol_revision` | one-column read on every run view, to show that the question moved |
| `screening_ai_run_service.py:eligibility_criteria` | the screening session moves it to the facts |
| `screening_ai_run_service.py:picots_config_ai_review` | the screening session moves it to the facts |

`screening_config_service.py` and `screening_review_service.py` call helpers of `project_ai_context.py`, which this check does not report.

- [ ] **Step 1: Write the failing canary** `test_check_protocol_boundary_canary.py`. It writes one file under `tmp_path/backend/app/services/other.py`, runs the script as a subprocess with `--repo-root tmp_path --baseline <file or /dev/null>`, `timeout=15`.

```python
_READS = {
    "attribute": ("def f(project):\n    return project.review_title\n", "review_title"),
    "member": ("def f(member):\n    return member.project.study_design\n", "study_design"),
    "annotated": ("def f(row: 'Project | None'):\n    return row.review_type\n", "review_type"),
    "loaded": (
        "async def f(db):\n    row = await ProjectRepository(db).get_by_id(1)\n"
        "    return row.eligibility_criteria\n", "eligibility_criteria"),
    "select": ("s = select(Project.id, Project.protocol_revision)\n", "protocol_revision"),
    "getattr": ("def f(project):\n    return getattr(project, 'search_strategy')\n", "search_strategy"),
    "getattr loop": ("def f(project, names):\n    return [getattr(project, n) for n in names]\n", "getattr"),
    "sql": ("s = text('SELECT p.review_keywords FROM public.projects p')\n", "review_keywords"),
    "snapshot": (
        "from app.services.protocol_fields import snapshot_of\n\n\n"
        "def f(row):\n    return snapshot_of(row)\n", "snapshot_of"),
    "snapshot renamed": (
        "from app.services.protocol_fields import snapshot_of as snap\n\n\n"
        "def f(row):\n    return snap(row)\n", "snapshot_of"),
    "snapshot through the module": (
        "from app.services import protocol_fields as fields\n\n\n"
        "def f(row):\n    return fields.snapshot_of(row)\n", "snapshot_of"),
    "f-string": ("s = f'SELECT protocol_metadata FROM projects WHERE {x}'\n", "protocol_metadata"),
}
test_an_outside_read_fails[name]      # rc 1; f"backend/app/services/other.py:{what}" in stdout

_NOT_READS = {
    "article": "def f(article):\n    return article.study_design\n",
    "article column": "s = select(Article.study_design)\n",
    "version": "def f(version):\n    return version.protocol_revision\n",
    "version snapshot": "def f(version):\n    return field_values(version.snapshot)\n",
    "payload": "def f(current):\n    return current['study_design']\n",
    "other column": "def f(project):\n    return project.name, project.settings, getattr(project, 'name')\n",
    "building a row": "p = Project(eligibility_criteria={}, review_type='other')\n",
    "docstring": '"""Reads review_type FROM projects through the facts."""\n',
    "other table": "s = text('SELECT study_design FROM public.articles')\n",
}
test_what_is_not_a_read_passes[name]  # rc 0

test_a_protocol_module_may_read       # the "attribute" source as services/protocol_facts_service.py: 0
test_a_listed_read_passes             # list "backend/app/services/other.py:review_title  # why": 0
test_a_new_column_in_a_listed_file_fails   # the file also reads project.review_type: 1
test_a_line_without_a_reason_fails    # 1
test_a_listed_read_that_is_gone_fails # the file reads nothing: 1, and the entry is in stdout
test_an_empty_tree_is_an_error        # 2
test_a_file_that_does_not_parse_is_an_error  # 2
```

- [ ] **Step 2: Write the failing green-path test** `test_check_protocol_boundary.py`. Load the script with `importlib` as `test_backend_test_part.py` does; if it defines a dataclass, register the module in `sys.modules` before `exec_module`.

```python
test_the_tree_is_clean            # subprocess on the real tree: rc 0
test_the_columns_are_those_of_a_version
    # CHECK.PROTOCOL_COLUMNS == {*SNAPSHOT_COLUMNS, "protocol_revision"}
test_every_named_module_exists    # each of PROTOCOL_MODULES is a file in the repository
test_the_list_only_shrinks
    # set(load_baseline(path)) <= _AT_THE_START, a literal set of the seven entries above
```

- [ ] **Step 3: Run**

Run: `cd "$WT/backend" && uv run pytest tests/unit/scripts/test_check_protocol_boundary.py tests/unit/scripts/test_check_protocol_boundary_canary.py -q`
Expected: FAIL, the script does not exist.

- [ ] **Step 4: Implement the script and the list.** Run `python3 scripts/fitness/check_protocol_boundary.py` from `$WT`: it must report exactly the seven entries before the list exists, and OK with it. If it reports anything else, find out why before you add a line; the list may not grow past the seven.

- [ ] **Step 5: Wire it.** In `run_all.sh`, after the `check_retired_symbols.py` block, the same two-line `run_check` shape. CI needs no new step: the `fitness` job runs `run_all.sh`. In `.github/workflows/ci.yml`, the comment above that job says "Five checks are shrink-only RATCHETS"; make it six and add "protocol boundary". In `scripts/fitness/README.md`: a row in "Current checks" (invariant, what it cannot see, that a stale line fails here), and the script's name in the sentence that lists the checks without `--jsonl-out` and `--emit-telemetry` ("five accept neither" becomes six). Set its `last_reviewed` to 2026-12-24, in the frontmatter and in the status line.

- [ ] **Step 6: Run**

Run: `cd "$WT/backend" && uv run pytest tests/unit/scripts/test_check_protocol_boundary.py tests/unit/scripts/test_check_protocol_boundary_canary.py "tests/unit/scripts/test_fitness_run_all.py::test_every_check_on_disk_is_wired_into_run_all" -q`
Expected: PASS. Do not run the other test of that last file: it runs `run_all.sh`.

- [ ] **Step 7: Write `docs/reference/protocol-facts.md`** (frontmatter `status: stable`, `last_reviewed: 2026-12-24`, `owner: '@raphaelfh'`), at most 80 lines:
  1. What it is for: other modules read the protocol here and nowhere else.
  2. How to call it: `protocol_facts(db, project_id, at=None)` in the backend, `GET …/protocol/facts?version=<n>` outside; who may read; 403, 404, 422. The backend call checks no membership: its caller has passed the project's gate.
  3. What `version` means on the live read: the latest saved number, with a text that can be newer. What a caller that stores the number does: read under the project lock (`ProjectRepository.lock_for_update`, same transaction), which shuts out other saves but not a change made outside the versions; or read again at that number, which is always exact and the only way over HTTP.
     For the facts themselves, one sentence that points to `app/schemas/protocol_facts.py`, whose descriptions name the stored field of each. Copy no table of fields here.
  4. Criterion id and `criteria_hash`: the rule in four steps, the rule number in front, and this table of what moves:

     | Change | id | `criteria_hash` | `revision` | `version` |
     |---|---|---|---|---|
     | Move a criterion to another element | same | same | moves | moves |
     | Change case or spacing of a criterion | same | same | moves | moves |
     | Reword a criterion | new | moves | moves | moves |
     | New element description, study design or review type | – | same | moves | moves |
     | New title, question, databases, dates or strategy | – | same | same | moves |

  5. `set_criteria` and `POST …/protocol/criteria`: general criteria only, manager, what counts as "has criteria", the 409 code, one version; it checks no role and the caller commits.
  6. The boundary check, and what to do when it fails.

  Add its row to the Reference table of `docs/README.md` and set that file's `last_reviewed` to 2026-12-24.

- [ ] **Step 8: Add to `backend/AGENTS.md`**, after the bullet "**Writing a protocol column**":
  - **Reading the protocol from another module** → `protocol_facts_service.protocol_facts` (`docs/reference/protocol-facts.md`). It checks no membership: the caller has passed the gate. Only the modules named in `scripts/fitness/check_protocol_boundary.py` read the columns or call `snapshot_of`; its list only shrinks. The first general criteria are written by `protocol_facts_service.set_criteria`, which refuses a protocol that has any.
  - **"Somebody chose this value"** → `protocol_history.was_chosen`; a stored `interventional` or `other` alone does not say so.

- [ ] **Step 9: Run the whole slice's gates**

```bash
cd "$WT/backend" && uv run python ../scripts/vulture_baseline.py --baseline .vulture_baseline --exec
{ uv run mypy app --ignore-missing-imports || true; } | uv run python ../scripts/mypy_baseline.py --baseline .mypy_baseline
uv run pytest tests/unit/test_protocol_facts.py tests/unit/test_protocol_history.py tests/unit/test_project_protocol_endpoint_unit.py tests/integration/test_protocol_facts_api.py tests/integration/test_protocol_set_criteria.py tests/integration/test_project_overview_service.py -q
cd "$WT" && for c in protocol_boundary scope_guards layered_arch api_response_envelope response_descriptions file_size retired_symbols; do python3 "scripts/fitness/check_$c.py" || echo "FAILED $c"; done
git add docs/reference/protocol-facts.md && bash scripts/docs/check-frontmatter.sh
npx -y markdownlint-cli@0.45.0 --config .github/markdownlint.json docs/reference/protocol-facts.md docs/README.md scripts/fitness/README.md backend/AGENTS.md
npx -y cspell@8.17.5 --config .github/cspell.json docs/reference/protocol-facts.md docs/README.md scripts/fitness/README.md backend/AGENTS.md
npm run generate:api-types && git diff --exit-code frontend/types/api
```

Expected: all pass, and no baseline file but the new one changed. The frontmatter script reads tracked files only, hence the `git add` first. A word cspell does not know goes into `.github/cspell-words.txt`, in alphabetical order.

- [ ] **Step 10: Commit** `feat(fitness): the protocol columns have one way in`
