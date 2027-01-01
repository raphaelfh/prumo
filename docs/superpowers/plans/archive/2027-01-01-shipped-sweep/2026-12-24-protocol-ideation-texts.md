---
status: shipped
last_reviewed: 2026-12-24
owner: '@raphaelfh'
shipped_on: 2026-12-24
---

# Protocol starting texts (slice `texts`) Implementation Plan

> **Archived: historical record, not the current state.** Shipped in #1160.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The methods never start from a blank box: five fields offer fixed sentences by review type, without AI; the protocol says how AI will be used; and a write that leaves a metadata key out no longer erases it.

**Architecture:** The texts are a table in the frontend: pure functions choose the options and build the new value, one menu component puts it in the form as an ordinary edit. `planned_ai_use` is one more key of `protocol_metadata`, known to the registry, so versions, restore, marks and clashes need no code of their own. Keeping left-out keys is one merge in `update_details`, the only writer that replaced the whole column.

**Tech Stack:** FastAPI, Pydantic v2, SQLAlchemy 2 async, Postgres (Supabase), React 19 + React Compiler, react-hook-form, Radix menu, vitest, Playwright, pytest. No migration, no new request, no AI.

**Spec:** [`docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-12-24-protocol-ideation-design.md`](../../../specs/archive/2027-01-01-shipped-sweep/2026-12-24-protocol-ideation-design.md): 4.3, "Planned use of AI" in 4.4, 4.8 (Starting texts, every screen), the `texts` parts of 6, and the `texts` row of section 8.

## Global Constraints

- **Your seat.** Task 1: `$WT/.claude/agents/ship-implementer-backend.md`. Tasks 3 to 5: `$WT/.claude/agents/ship-implementer-frontend.md`, and load `frontend-ux`. Task 2 crosses both: read both. Where a seat file and this plan differ, this plan wins.
- **Worktree.** `WT=/Users/agent/claude-remote/Apps/prumo/.claude/worktrees/protocol-texts`, branch `feat/protocol-texts`. Absolute paths; run `pwd` first. Never push.
- **Slice `frames` must be on the branch before Task 1.** Check: `git -C "$WT" grep -l announcesFrames -- frontend/lib/protocol/frames.ts` prints the file. The controller merges it in; it is not there while this plan is being written. If it is missing, report `blocked`. This plan was written against `feat/protocol-frames` at d7eb1ed7 (its Task 7, the links, not yet landed): find the symbol, not the line.
- **Red first:** every test a task names is written and seen failing before its implementation step, unless the step says it passes at once.
- English only. Ruff line length 100. No AI model is named and none is called. No downloads: `npx --no-install`.
- **The shared local database gets no migration, and no test suite runs on it.** This slice uses its own copy, `prumo_texts_test`, at the migration head of the branch; the controller makes it before Task 1 and points this worktree's `backend/.env` at it, as was done for `frames`. Before the first integration run, print only the name:
  `cd "$WT/backend" && uv run python -c "from app.core.config import settings; print(settings.async_database_url.rsplit('/', 1)[1].split('?')[0])"`. Anything but `prumo_texts_test`: stop, report `blocked`. Only the browser tests use the shared local stack (Task 5).
- Never print a `.env` file. Never `make db-fresh`, `make reset-db`, `supabase db reset`, `alembic stamp`.
- **Layers:** endpoint → service → repository → model. Services `flush()`; the caller commits once.
- **Release order.** The page is live minutes before the API, and old tabs outlive both: see the table below.
- **AI text.** What extraction and screening receive stays byte-identical.
- No inserted text and no copy says that something was done, checked, verified or approved, or that no review exists.
- `frontend/types/api/{openapi.json,schema.d.ts}` are generated: `npm run generate:api-types` from `$WT` after each schema change, both committed.
- React Compiler: no `try/finally` in a hook or component, no `form.watch()`, no ref read or written during render. Copy goes through `t(ns, key)`; no key is assembled at runtime.
- No new `max-w-*` page wrapper, no new hue, no extra "I accept" step.
- Before each commit. Backend: `cd "$WT/backend" && uv run ruff check --fix . && uv run ruff format .`, then `check_scope_guards.py` and `check_layered_arch.py`. Frontend: `npm run typecheck && npm run lint && npm run deadcode && npm run deadcode:production`. Single scripts only: `uv --directory backend run python ../scripts/fitness/check_<name>.py`. Never `run_all.sh`.
- **Not ours:** `frontend/components/layout/sidebarConfig.ts`, `AppShell`, `Topbar`, `frontend/components/articles/ImportMenu.tsx`, `docs/ROADMAP.md`; and of slice `ask`: `backend/app/llm/prompts/protocol_draft.py`, the draft services, tables and routes, `ProtocolStartBox`, ADR 0028.
- Each commit message ends with `Co-Authored-By: Claude Code <noreply@anthropic.com>`.

**Files `ask` may touch too.** Keep these edits to the lines named; on a conflict, both sides stay:
`frontend/lib/copy/index.ts` (one import, one entry), `frontend/types/api/*` (generate again), `frontend/test/helpers/protocolFixtures.ts`, `backend/tests/unit/test_protocol_draft_fields.py` (one count, one name), `backend/AGENTS.md`, `.agents/skills/frontend-ux/SKILL.md`, the two design documents.

## What announces what

One key announces this slice: `document.protocol_metadata.planned_ai_use` in the protocol read. The new API always sends it, `""` when empty; the previous one never does.

| On the page | Shown when | Previous API |
|---|---|---|
| **Insert a starting text**, in five fields | the key is there, and the person can edit | no menu |
| **Planned use of AI** | the key is there | no field, so it is never sent (the previous API refuses an unknown key with 422) |
| "Planned use of AI" in Copy for PROSPERO and Export .md | the field holds text | absent |

An old tab against the new API: it saves only the leaves it edited, and `merged_columns` keeps the rest; a field it does not know is dropped from its lists (`isFieldKey`). An old agent: Task 1. During the minutes in which the previous API still runs, its details route and MCP tool still erase what they leave out; nothing in this slice can change that.

## Review Focus

1. **A writer that does not know the new key** (old tab, old agent, the details route) → the key and every other left-out key survive; an explicit empty value clears. Tests: Tasks 1 and 2.
2. **Inserting into a field that holds text, or over the limit** → the person's text stays to the letter; nothing is cut; the reason is said. Tests: Tasks 3 and 4.
3. **The type nobody confirmed, typed and unsaved, Other, or unknown** → no text of the wrong method is offered. Tests: Tasks 3 and 4.
4. **A database typed but not yet added, then the menu** → the typed name stays, once. Test: Task 4.
5. **The new page against the previous API** → no menu, no new field, saving works, the exports are as before. Tests: Tasks 2, 4 and 5.

## Rulings

| # | Ruling | Why | Cost if wrong |
|---|---|---|---|
| R1 | The merge lives in `update_details`, under the row lock it already takes. The page save needs nothing: `merged_columns` keeps stored keys today | The one writer that replaces the column with what was sent (`model_dump(exclude_unset=True)`) | None |
| R2 | `review_stage` is merged by phase too: a phase left out is kept, so `{"review_stage": {}}` changes nothing. A phase is cleared by sending it as `not_started`, and the tool says so | "For every key"; `{"pilot": "completed"}` would otherwise reset five phases. `not_started` is a phase's empty value | Low: one line |
| R3 | `{"protocol_metadata": {}}` now changes nothing, where it erased everything | It follows from the rule | A caller that wiped the column this way must send the empties; none is in the repository |
| R4 | `eligibility_criteria` and `study_design` are still replaced whole | The spec speaks of metadata keys | Low |
| R5 | A connected agent may write `planned_ai_use` through `update_project_details`, like any metadata field; the version says it came from an agent. "Never" is the rule of the AI draft | Settled. Spec 4.4: "No AI draft fills this field"; 8: it "survives an MCP write" | Refusing it is one check in the tool. |
| R6 | The draft's prompt does not change: it has no place for the field, and code accepts none. A pasted sentence about AI may still land in "Additional information", as today | `drafted_fields` leaves out `never`; the prompt belongs to `ask` | Low |
| R7 | `planned_ai_use` holds 4,000 characters, is not needed, and is in view, last in Methods, not behind "More details" | A new field nobody sees is not used | Low: one word (`rare`) |
| R8 | The Markdown writes it only when it holds text | PROSPERO's text stays as it is for everybody who leaves it empty | Low |
| R9 | Restoring a version from before the field empties it. The restore view lists that before the click, as for any field | `restored_columns` gives the raw column back; a special case would make "restore" mean two things | Low |
| R10 | The menu follows the type **on screen**, saved or not. A stored type nobody confirmed counts as not chosen | The texts need nothing from the server, and the person has just picked it. An old default must not offer methods for interventions | Low: one function |
| R11 | "Choose the review type to see more" stands only where a type adds options (risk of bias, synthesis, databases), and is a menu item that goes to the type field. Settled; Task 5 amends spec 4.3 | In the other two it would be untrue. In risk of bias it is the only entry, so the keyboard needs something to land on | Low |
| R12 | Databases without a type, or Other, offer a core set besides the shortcut | Otherwise the shortcut would be the only thing offered | Low: one row |
| R13 | "Shortcut: two databases" adds its two items to Databases **and** its sentence with "Limit: …" to **Other sources**. The menu says so before the click; afterwards Other sources is opened, in view and focused. Settled | Databases holds names, and other modules read each item as one (`facts.databases`): a sentence there would be searched as a database. Other sources is behind "More details" while empty on load, and an unsaved edit must not be out of sight | Low |
| R14 | Blanks are written `[like this]`. After an insertion the first blank is selected, so typing fills it. A blank with an example (`[agreement, for example 80%]`) is a blank like any other: it keeps its brackets until the person replaces it | No new control; what is left open is in plain view | A field with open blanks counts as filled, as any text does |
| R15 | An insertion only adds: after one empty line, the text before it unchanged. What is there already is not added again | Spec 4.3 | None |
| R16 | Over a limit nothing is added, in either field, and a toast says the limit | "Refused with that reason" | None |
| R17 | The shortcut's sentence asks for the names, `[name the two]`, instead of saying "the two databases listed" | The list may already hold others, or change later: "listed" would then be false. Nothing is removed for the person; when the list holds more than two, the toast says to remove the rest | One more blank to fill |
| R18 | Diagnostic risk of bias offers QUADAS-3, then QUADAS-2 | QUADAS-3 is the current tool; prumo's own quality template is QUADAS-2, so a team that assesses in prumo needs that one | Low: one row |

## File Structure

| File | Responsibility |
|---|---|
| `backend/app/services/project_details_service.py` | a metadata key left out is kept |
| `backend/app/schemas/{project_protocol,protocol,project_details}.py`, `backend/app/services/protocol_fields.py` | the new key, its rule, what a write means |
| `frontend/lib/protocol/startingTexts.ts` | which options a field has, and the value after an insertion. Pure |
| `frontend/lib/copy/protocolTexts.ts` | every sentence of this slice (namespace `protocolTexts`) |
| `frontend/components/protocol/StartingTextMenu.tsx` | the menu |
| `frontend/lib/protocol/frames.ts` | gains `announcesTexts`; still the only reader of announcing keys |

---

### Task 1: A metadata key left out of a write is kept

**Files:**
- Modify: `backend/app/services/project_details_service.py`, `backend/app/schemas/project_details.py`, `backend/app/api/mcp/tools/project_details.py` (`_DESCRIPTION`), `frontend/types/api/*` (generated)
- Test: `backend/tests/unit/test_project_details_merge.py` (new), `backend/tests/integration/test_project_details_api.py`, `backend/tests/integration/mcp/test_mcp_update_project_details.py`

**What is there:** both callers, `PATCH /projects/{id}/details` and the MCP tool, reach `update_details`. It compares the whole stored column with `expected`, then stores exactly the keys that were sent. No page writes `protocol_metadata` this way today.

**Interfaces:**

```python
# project_details_service.py
def merged_metadata(stored: Any, sent: Mapping[str, Any]) -> dict[str, Any]
    """``stored`` with the keys of ``sent`` laid over it; ``review_stage`` phase by phase."""
# schemas/project_details.py, ProjectDetailsFields
protocol_metadata: ProtocolMetadata | None = Field(
    default=None,
    description="Merged key by key: a key left out is kept, an explicit empty value clears it.",
)
```

`_DESCRIPTION` gains, before "Every applied or refused change is audited.": `Inside protocol_metadata send only the keys you change: a key left out is kept, and an explicit empty value ("", [] or false) clears it. Phases of review_stage are kept the same way; not_started clears one.`

**Rules:**
- The merge runs after the `expected` check, on the locked row, and never changes the stored object in place (plain JSONB sees reassignment only).
- A stored value that is not a mapping reads as `{}`. Stored keys the schema does not know stay.
- `expected` does not change: still the whole column as last read. `before` and `after` stay whole columns.
- The refusal of null (`_NOT_NULL_COLUMNS`) stays.

- [ ] **Step 1: Write the failing tests**

```python
# test_project_details_merge.py
def test_a_key_left_out_is_kept_and_an_empty_one_clears()
    # {"funding": "A", "databases": ["X"], "is_living_review": True} + {"databases": [], "is_living_review": False}
    #   -> {"funding": "A", "databases": [], "is_living_review": False}
def test_a_review_phase_left_out_is_kept()          # {"pilot": "completed"} over {"searching": "started"}: both
def test_an_unknown_stored_key_stays_and_a_broken_column_reads_as_empty()   # {"legacy": 1}; "text"; None
def test_the_stored_object_is_not_changed()
# test_project_details_api.py: an own project (helpers/shared_fixtures.make_project)
async def test_every_metadata_key_left_out_survives_a_details_write()
    # a filled value for every name in ProtocolMetadata.model_fields (asserted, so a new key must be added here);
    # the write sends funding alone; the stored column equals the filled one with funding replaced
async def test_a_review_phase_is_cleared_by_not_started_and_an_empty_stage_changes_nothing()
    # {"review_stage": {"pilot": "not_started"}}: that phase alone; {"review_stage": {}}: 200, column equal, no version
async def test_an_explicit_empty_clears_through_the_details_route()     # "", [], false: 200; the other keys stay; one version,
                                                                        # changed_fields names exactly the cleared keys
async def test_an_empty_metadata_object_changes_nothing()               # 200, stored column equal, no version
# test_mcp_update_project_details.py
async def test_a_metadata_write_keeps_the_keys_it_leaves_out()          # after = whole merged column; version origin "agent",
                                                                        # changed_fields == ["protocol_metadata.funding"]
async def test_the_tool_says_what_leaving_a_key_out_means()             # "a key left out is kept" and "not_started clears one" in the description
```

- [ ] **Step 2: Run** `cd "$WT/backend" && uv run pytest tests/unit/test_project_details_merge.py tests/integration/test_project_details_api.py tests/integration/mcp/test_mcp_update_project_details.py -q`. Expected: the new tests fail.
- [ ] **Step 3: Implement**, regenerate the API types.
- [ ] **Step 4: Run** Step 2's command with `tests/unit/test_project_details_schema.py tests/integration/test_project_details_service.py tests/integration/test_protocol_version_cut.py tests/integration/test_protocol_versions_api.py tests/integration/test_protocol_page_save.py`, and `npm run typecheck`. Expected: PASS. A test that relied on erasing is corrected and named in the report.
- [ ] **Step 5: Commit** `fix(protocol): a metadata key left out of a write is kept`

---

### Task 2: Planned use of AI, from the database to the exports

**Files:**
- Modify: `backend/app/schemas/project_protocol.py`, `backend/app/schemas/protocol.py`, `backend/app/services/protocol_fields.py`, `frontend/lib/protocol/{fields,rules,frames,prosperoMarkdown}.ts`, `frontend/lib/copy/protocolFields.ts`, `frontend/components/protocol/ProtocolSection.tsx`, `frontend/test/helpers/protocolFixtures.ts`, `frontend/types/api/*` (generated)
- Test: `backend/tests/unit/{test_protocol_fields,test_protocol_draft_fields,test_protocol_history}.py`, `backend/tests/integration/{test_protocol_page_save,test_protocol_page_read,test_protocol_versions_api}.py`, `mcp/test_mcp_update_project_details.py`, `frontend/lib/protocol/{fields,frames,prosperoMarkdown}.test.ts`, `ProtocolDocument.test.tsx`

**What is there:** the registry has 67 fields, 7 in methods; `test_registry_names_every_leaf_of_the_document_once` ties registry, write and read models together. `ProtocolSave.keep` takes at most 67 entries, and `test_keep_can_name_every_field` pins that to the registry. In the frontend `ProtocolFieldKey` comes from the generated types, so the typecheck fails until the key has its place. `rules.test.ts` compares every bound with the API's.

**Interfaces:**

```python
# ProtocolMetadata, after certainty
planned_ai_use: str = Field(default="", max_length=4000)
# ProtocolMetadataRead, after certainty (its docstring: 37 keys)
planned_ai_use: str = ""
# PROTOCOL_FIELDS: last name of the methods block, not needed
# DRAFT_RULES: _meta_rule("never", "is_living_review", "review_stage", "planned_ai_use")
# ProtocolSave.keep: max_length=68
```

```ts
// fields.ts, after certainty
'protocol_metadata.planned_ai_use': field('methods', 'prose', 'plannedAiUseLabel', 'plannedAiUseAsk'),
// rules.ts, TEXT
'protocol_metadata.planned_ai_use': 4000,
// frames.ts: the previous API's document has no such key, although the generated type says it does
export function announcesTexts(read: ProtocolRead): boolean;
// protocolFixtures.ts: a read of the API before this slice; previousRead() leaves the key out too
export function readBeforeTexts(read?: ProtocolRead): ProtocolRead;
```

**Copy** (`protocolFields`): `plannedAiUseLabel: 'Planned use of AI'`, `plannedAiUseAsk: 'Which steps will use AI, with which tool, and who checks it?'`

**Rules:**
- `ProtocolSection` leaves the key out of the section when `announcesTexts` is false; it appears by itself once a newer read is taken.
- Markdown: `### Planned use of AI` after "Certainty of evidence", only when it holds text; through `bodyText` like the others.
- It is no part of the facts, the AI context, the needs or the counter.

- [ ] **Step 1: Write the failing tests**

```python
# test_protocol_fields.py: 68 fields, methods 8. test_protocol_draft_fields.py: never 4, and the key in the `never` set
def test_no_draft_can_fill_the_planned_use_of_ai()       # in neither output_model; a reply that carries
                                                         # protocol_metadata__planned_ai_use gives no accepted value and no skip
# test_protocol_page_save.py
async def test_planned_ai_use_saves_as_one_version_and_moves_no_counter()   # changed_fields == [key]; revision and preview equal
async def test_a_page_that_does_not_know_the_key_keeps_it()   # stored; PATCH with funding alone; still there
# test_mcp_update_project_details.py
async def test_planned_ai_use_survives_a_write_that_leaves_it_out()         # {"protocol_metadata": {"funding": "X"}}
# test_protocol_page_read.py: the key is in the read of a project whose column is {}, as ""
# test_protocol_versions_api.py: restoring a snapshot without the key empties it and names it in changed_fields
# test_protocol_history.py: a protocol that holds this field alone is not empty
```

```tsx
// fields.test.ts: 68 fields, methods 8. frames.test.ts: announcesTexts for protocolRead(), readBeforeTexts(), previousRead()
// prosperoMarkdown.test.ts: 'writes the planned use of AI when there is one, and no heading when there is none or no key'
// ProtocolDocument.test.tsx
it('asks for the planned use of AI at the end of Methods, in view while empty')
it('saves it: the request carries that leaf alone')
it('an API that does not know it: no field, and a save of another field works')
it('it appears when a newer read brings it')
```

- [ ] **Step 2: Run** `cd "$WT/backend" && uv run pytest tests/unit/test_protocol_fields.py tests/unit/test_protocol_draft_fields.py tests/unit/test_protocol_history.py tests/integration/test_protocol_page_save.py tests/integration/test_protocol_page_read.py tests/integration/test_protocol_versions_api.py tests/integration/mcp/test_mcp_update_project_details.py -q` and `npx vitest run frontend/lib/protocol frontend/components/protocol`. Expected: red.
- [ ] **Step 3: Implement**, regenerate the API types. `FIELD_HINTS` needs no entry: only drafted fields are looked up.
- [ ] **Step 4: Run** the same, `uv run pytest tests/unit -q`, `npm run test:run`, `check_copy_keys.py`, `check_response_descriptions.py`. `test_project_ai_context.py` and `tests/unit/llm` pass unedited: the prompts have not moved. Expected: PASS.
- [ ] **Step 5: Commit** `feat(protocol): the protocol says how AI will be used, and no draft writes it`

---

### Task 3: The texts, and what an insertion does

**Files:**
- Create: `frontend/lib/copy/protocolTexts.ts`, `frontend/lib/protocol/startingTexts.ts`, `frontend/lib/protocol/startingTexts.test.ts`
- Modify: `frontend/lib/copy/index.ts`

**Interfaces:**

```ts
export type StartingField =
  | 'protocol_metadata.screening_plan' | 'protocol_metadata.data_extraction_plan' | 'protocol_metadata.rob_plan'
  | 'protocol_metadata.data_synthesis_strategy' | 'protocol_metadata.databases';
export interface StartingText {
  label: ProtocolTextsCopyKey;
  /** The sentences: for a text field, or for Other sources when `items` is there. */
  text?: ProtocolTextsCopyKey;
  /** Databases to add. */
  items?: readonly string[];
  /** A short line under the option's name in the menu. */
  note?: ProtocolTextsCopyKey;
}
export function isStartingField(key: ProtocolFieldKey): key is StartingField;
/** The type the person sees as chosen: the typed one, else the stored one if somebody chose it; '' for none. */
export function shownType(edits: Edits, read: ProtocolRead): string;
/** `more`: choosing a type would add options. */
export function startingTexts(field: StartingField, type: string): {options: readonly StartingText[]; more: boolean};
export type Insertion =
  | {
      kind: 'insert';
      edits: Edits;
      /** Databases that were missing; empty for a text field. */
      added: string[];
      /** The field that got a text, and its first blank, else the end of the text. None when only items were added. */
      select?: {key: ProtocolFieldKey; range: [start: number, end: number]};
    }
  | {kind: 'present'}
  | {kind: 'refused'; reason: string};   // the message of PROTOCOL_RULES
export function insertion(field: StartingField, option: StartingText, values: ProtocolDocument): Insertion;
```

**Rules:**
- The table is `Record<StartingField, {any: StartingText[]; by: Partial<Record<ReviewType, StartingText[]>>}>`. `by[type]` is the whole menu for that type; `any` is the menu for no type, Other and an unknown value. `more` is true when `by` has entries and none is for this type.
- Text: an empty or blank field takes the text alone; otherwise the text before, unchanged, then line breaks up to one empty line, then the text. `present` when the field already contains it.
- Items: added in order at the end, without those already there (compared trimmed, ignoring case). `present` when none is left and, for the shortcut, the sentence is in Other sources too.
- Every new value goes through `PROTOCOL_RULES[key].safeParse`. One failure refuses the whole insertion.

**Options** (labels are copy keys; the two `Shortcut:` options stand last):

| Field | No type, Other | By type |
|---|---|---|
| Study selection | `selectTwo`, `selectShort` | the same for all |
| Data extraction | `extractTwo`, `extractShort` | the same for all |
| Risk of bias | none | interventional `robRob2`, `robRobins`; predictive_model `robProbast`; prognostic `robQuips`; diagnostic `robQuadas3`, `robQuadas`; qualitative `robJbi`; scoping `robNone` |
| Synthesis | `synDescribe` | interventional, predictive_model, diagnostic, prognostic: `synPool` with the type's own text, `synDescribe`; scoping `synMap`; qualitative `synThematic` |
| Databases | `dbUsual` (core set), `dbShort` | all seven but Other: `dbUsual` with the type's set, `dbShort` |

**Databases**, constants in `startingTexts.ts`:

| Set | Items |
|---|---|
| core | `MEDLINE (via PubMed)`, `Embase`, `Scopus` |
| interventional | `MEDLINE (via PubMed)`, `Embase`, `Cochrane Central Register of Controlled Trials (CENTRAL)` |
| predictive_model | `MEDLINE (via PubMed)`, `Embase`, `Scopus`, `IEEE Xplore` |
| diagnostic, prognostic | `MEDLINE (via PubMed)`, `Embase`, `Web of Science Core Collection` |
| qualitative | `MEDLINE (via PubMed)`, `Embase`, `CINAHL`, `APA PsycInfo` |
| scoping | `MEDLINE (via PubMed)`, `Embase`, `CINAHL`, `Scopus` |
| shortcut | `MEDLINE (via PubMed)`, `Embase`; qualitative: `MEDLINE (via PubMed)`, `CINAHL` |

Notes: `dbShort` has `alsoOther`; the interventional `dbUsual` has `registers`, because trial registers are not bibliographic databases and are never added to Databases.

**Copy of the menu** (`protocolTexts`):

```ts
insert: 'Insert a starting text',
menuHint: 'Added after what is there. Fill in the [brackets].',
menuHintItems: 'Added after what is there. Remove what you will not search.',
chooseType: 'Choose the review type to see more',
alsoOther: 'Also adds its limit to Other sources',
registers: 'Trial registers go in Other sources',
present: 'Already there. Nothing was added.',
refused: 'Nothing was added. {{reason}}.',
addedItems: 'Added to Databases: {{items}}',
addedItemsAndOther: 'Added to Databases: {{items}}. Its limit is in Other sources.',
addedOther: 'Both databases are in the list. The limit is in Other sources.',
moreThanTwo: 'The list holds more than two databases. Remove those you will not search.',

selectTwo: 'Two reviewers',
selectShort: 'Shortcut: one reviewer after a shared sample',
extractTwo: 'Two reviewers',
extractShort: 'Shortcut: one extracts, one checks',
robRob2: 'RoB 2, for randomised trials',
robRobins: 'ROBINS-I, for non-randomised studies',
robProbast: 'PROBAST+AI',
robQuips: 'QUIPS',
robQuadas3: 'QUADAS-3',
robQuadas: 'QUADAS-2',
robJbi: 'JBI checklist',
robNone: 'Not planned',
synPool: 'Pool if comparable, else describe',
synDescribe: 'Describe only',
synMap: 'Map the evidence',
synThematic: 'Thematic synthesis',
dbUsual: 'Usual databases',
dbShort: 'Shortcut: two databases',
```

**The texts, verbatim** (same namespace; each is one string, one paragraph):

| Key | Text |
|---|---|
| `selectTwoText` | Two reviewers will screen titles and abstracts, and then full texts, independently against the eligibility criteria. They will settle disagreements by discussion or, if needed, with [a third reviewer]. The reason for each exclusion at full text will be recorded. |
| `selectShortText` | Two reviewers will independently screen the same sample of at least 20% of the titles and abstracts and discuss their disagreements. Once they reach [agreement, for example 80%], one reviewer will screen the remaining records. The same approach will be used for full texts, and the reason for each exclusion at full text will be recorded. Limit: a single reviewer may miss eligible studies. |
| `extractTwoText` | Two reviewers will extract the data independently, with a form piloted on [number] of the included studies. They will settle disagreements by discussion or, if needed, with [a third reviewer]. The form will cover [the main data items]. Missing data will be handled by [contacting the authors, or another plan]. |
| `extractShortText` | One reviewer will extract the data, limited to [the most relevant items], with a form first piloted on [number] of the included studies. A second reviewer will check all extracted data against the study reports for accuracy and completeness. Limit: a check may miss errors that independent extraction would show. |
| `robRob2Text` | Two reviewers will independently assess the risk of bias of the randomised trials with RoB 2, for the results on [outcomes]. The effect of interest is that of [assignment to the intervention, or adherence to it]. They will settle disagreements by discussion or, if needed, with [a third reviewer]. The judgements will be used in the synthesis by [for example, a sensitivity analysis without studies at high risk of bias]. |
| `robRobinsText` | Two reviewers will independently assess the risk of bias of the non-randomised studies of the intervention with ROBINS-I [2016 version or version 2], for the results on [outcomes]. The effect of interest is that of [assignment to the intervention, or adherence to it]. The main confounders are [list]; the main co-interventions are [list, 2016 version only]. They will settle disagreements by discussion or, if needed, with [a third reviewer]. The judgements will be used in the synthesis by [for example, a sensitivity analysis without studies at high risk of bias]. |
| `robProbastText` | Two reviewers will independently assess each prediction model with PROBAST+AI: the quality and applicability of its development, and the risk of bias and applicability of its evaluation, as far as the study reports them. They will settle disagreements by discussion or, if needed, with [a third reviewer]. The judgements will be used in the synthesis by [for example, a sensitivity analysis without studies at high risk of bias]. |
| `robQuipsText` | Two reviewers will independently assess the risk of bias of each study with QUIPS: participation, attrition, measurement of the prognostic factor, measurement of the outcome, confounding, and analysis and reporting. The main confounders to consider are [list]. They will settle disagreements by discussion or, if needed, with [a third reviewer]. The judgements will be used in the synthesis by [for example, a sensitivity analysis without studies at high risk of bias]. |
| `robQuadas3Text` | Two reviewers will independently assess the accuracy estimates for [tests and target condition] with QUADAS-3: risk of bias (participants, index test, target condition, analysis) and applicability (the first three). The ideal test accuracy trial for each review question is [description]. They will settle disagreements by discussion or, if needed, with [a third reviewer]. The judgements will be used in the synthesis by [for example, a sensitivity analysis without studies at high risk of bias]. |
| `robQuadasText` | Two reviewers will independently assess the risk of bias and the applicability of each study with QUADAS-2: patient selection, index test, reference standard, and flow and timing. The signalling questions will be adapted to this review by [how]. They will settle disagreements by discussion or, if needed, with [a third reviewer]. The judgements will be used in the synthesis by [for example, a sensitivity analysis without studies at high risk of bias]. |
| `robJbiText` | Two reviewers will independently appraise each study with the JBI critical appraisal checklist for qualitative research. They will settle disagreements by discussion or, if needed, with [a third reviewer]. The appraisal will be reported item by item, without a total score, and used in the synthesis by [for example, testing the themes without the weaker studies]. |
| `robNoneText` | Risk of bias will not be assessed, because this scoping review maps the evidence and does not estimate effects. |
| `synPoolInterventionalText` | Results will be pooled when at least [number] studies are similar enough in population, intervention, comparison and outcome, in a [random-effects or common-effect] meta-analysis with [effect measure] for each outcome. Heterogeneity will be described with [tau², I² and a prediction interval]. [Randomised and non-randomised studies will be analysed separately.] Otherwise the results will be described in text and tables, grouped by [intervention, population or outcome]. |
| `synPoolPredictiveText` | Results will be pooled when at least [number] studies evaluate the same model for the same outcome and [time horizon, if any] in similar populations. Discrimination ([c-statistic]) and calibration ([observed to expected ratio]) will be pooled separately in [random-effects or common-effect] meta-analyses. Performance in the development data will be kept apart from performance in external data. Otherwise the results will be described in text and tables, grouped by [model or outcome]. |
| `synPoolDiagnosticText` | Results will be pooled when at least [number] studies evaluate the same test for the same target condition. Sensitivity and specificity will be analysed together, in a [bivariate or HSROC] model chosen by whether the studies share a threshold. Otherwise the sensitivity and specificity of each study will be shown in a plot and described in text and tables, grouped by [test or threshold]. |
| `synPoolPrognosticText` | Results will be pooled when at least [number] studies measure the same factor and outcome over a similar time in similar populations, in [random-effects or common-effect] meta-analyses of [adjusted hazard ratios or odds ratios]. Adjusted and unadjusted estimates will be kept apart, and the factors each study adjusts for will be shown. Otherwise the results will be described in text and tables, grouped by [factor or outcome]. |
| `synDescribeText` | The results will be described without a meta-analysis, because [reason]. Studies will be grouped by [population, topic or outcome]. For each group, text and tables will show the number of studies and participants, [the measure used to compare results] and how the results differ between studies. Conclusions will not rest on counting statistically significant results. |
| `synMapText` | The evidence will be mapped, without pooling results or estimating effects. Tables and [charts] will show the number of studies by [concept, population, context, design and year]. A short text will describe which topics the studies cover and where the gaps are. |
| `synThematicText` | The findings of the included studies will be combined by thematic synthesis. [Number] reviewers will code the findings line by line, group the codes into descriptive themes and develop analytical themes from them. Quotations from participants will be kept apart from the interpretations of the study authors. Differences in coding will be settled by [how]. |
| `dbShortText` | To save time, only two bibliographic databases will be searched, [name the two], together with [the reference lists of the included studies]. Limit: studies found only in other databases or in trial registers may be missed. |

**Sources.** A methods review of 2026-12-24 opened the sources and set the wording above. The screening and extraction shortcuts follow the Cochrane rapid reviews guidance (Nussbaumer-Streit et al. 2023, [10.1136/bmjebm-2022-112185](https://doi.org/10.1136/bmjebm-2022-112185)), beside Garritty et al. 2024 ([10.1136/bmj-2023-076335](https://doi.org/10.1136/bmj-2023-076335)); PROBAST+AI is Moons et al. 2025 ([10.1136/bmj-2024-082505](https://doi.org/10.1136/bmj-2024-082505)); QUADAS-3 is [10.7326/ANNALS-25-02104](https://doi.org/10.7326/ANNALS-25-02104) (2026: four domains, judged for each estimate). Change no text without a new methods check.

- [ ] **Step 1: Write the failing tests**

```ts
// which options
it.each(SEVEN_TYPES)('offers the options of the table for %s, in its order')
it.each(['', 'other', 'something-old'])('without a usable type (%s): only what does not depend on it, and more is true for three fields')
it('a scoping review is offered no tool and no pooling; Not planned and Map the evidence instead')
it('shownType: typed wins, also when unsaved; typed null is ''; a stored default nobody chose is ''; a chosen one counts')
// the wording, over every text of the table
it('says what will be done, never that something was done, checked, verified, approved or validated')
//   none matches /\b(was|were|has been|have been|checked|verified|approved|validated)\b/i, nor /no (existing |similar )?reviews?\b/i
it('every shortcut ends with one sentence that starts with "Limit: ", and no other text has one')
it('a blank with an example keeps its brackets: "for example" and "if any" stand only inside a pair')
it('the two-database sentence never says "listed", whatever the list holds')
it('no set of databases holds a trial register')
it('brackets are balanced and never empty; every text is within every limit of its field')
it('every label that starts with "Shortcut: " belongs to a shortcut, and stands last')
// the insertion
it('an empty or blank field takes the text; a filled one keeps its text to the letter, then one empty line, then the text')
it('selects the first blank; a text without one puts the cursor at its end')     // robNoneText; offsets in a filled field
it('the same text twice: present')
it('adds the databases that are missing, in order, whatever the case of those there')
it('the two-database shortcut fills Databases and Other sources in one insertion, and selects the first blank of Other sources')
it('the shortcut with both databases there adds the sentence alone; with the sentence there too: present')
it('over the limit nothing is added: 3,990 characters; 49 databases and a set of three; a full Other sources stops both')
it('changes no other field')                                                     // Object.keys(edits)
```

- [ ] **Step 2: Run** `npx vitest run frontend/lib/protocol/startingTexts.test.ts`. Expected: red.
- [ ] **Step 3: Implement.** Every copy key stands as a quoted literal in `startingTexts.ts`, so `check_copy_keys.py` sees it. The menu's own keys wait for Task 4: do not commit before it if that gate or knip is red; then Tasks 3 and 4 are two reviews and one commit.
- [ ] **Step 4: Run** the same, `npm run typecheck && npm run lint`, `check_copy_keys.py`. Expected: PASS, but for the keys and exports Task 4 uses. List them in the report.
- [ ] **Step 5: Commit**, when the gates allow it: `feat(protocol): starting texts for the methods, by review type`

---

### Task 4: The menu in the five fields

**Files:**
- Create: `frontend/components/protocol/StartingTextMenu.tsx`, `frontend/components/protocol/__tests__/StartingTextMenu.test.tsx`
- Modify: `frontend/components/protocol/ProtocolField.tsx` (`head`, and nothing else of the controls), `frontend/hooks/protocol/useGoToField.ts`
- Test also: `frontend/components/protocol/__tests__/ProtocolDocument.test.tsx` (the closed "More details")

**What is there:** `ValueField` draws the label row `head` for prose and tags alike. `MoveMenu` is the pattern for a menu that places the focus itself (`onCloseAutoFocus`). `useListDraft` holds the text being typed in a list as the last item of the value, and turns it into a row when the field loses the focus. So the form's value already holds a name typed and not added, and Databases needs no setter of its own. `useGoToField` opens "More details" for a field behind it (`REVEAL_FIELD`), scrolls to the field and focuses it.

**Interfaces:**

```tsx
export function StartingTextMenu({doc, fieldKey, label}: {
  doc: ProtocolDocumentApi;
  fieldKey: StartingField;
  label: string;
})
// useGoToField.ts: `select` is applied after the focus; without it nothing changes for today's callers
export function useGoToField(): (key: ProtocolFieldKey, select?: [start: number, end: number]) => void;
```

**Rules:**
- Drawn when `isStartingField(fieldKey)`, `can_edit` and `announcesTexts(read)`. A reader sees nothing.
- Trigger: `<Button variant="ghost" size="xs">` at the right end of the label row, which wraps on a narrow page. Its name is "Insert a starting text: Study selection", the part after the text `sr-only`. No icon-only form, no colour.
- Menu: the hint line as `DropdownMenuLabel`; one item per option; an option's `note` in muted text under its name; when `more`, the last item is `chooseType`, which goes to the review type. Nothing is checked, highlighted or marked as recommended. Items wrap and are at least 44px on a coarse pointer, like `MoveMenu`.
- The type is read with `useProtocolFact(doc, (edits, ledger) => shownType(edits, ledger.read))`, so the menu follows a type just typed. The insertion is computed when an item is chosen, from `doc.form.getValues()`, not from the render.
- Writing: every field, Databases too, through `doc.form.setValue(key, value, {shouldDirty: true, shouldTouch: true, shouldValidate: true})`.
- Afterwards, once the menu has closed (`onCloseAutoFocus`, so the field is drawn with its new text): with `select`, `goTo(select.key, select.range)`. For the shortcut that is Other sources, opened if it was behind "More details". Otherwise the focus goes back to the button.
- Toasts. Databases: `addedItems`; for the shortcut `addedItemsAndOther`, or `addedOther` when `added` is empty; and `moreThanTwo` as its description when the list then holds more than two. When only items were missing and the sentence is there: `addedItems`. `present`: `toast.info`. `refused`: `toast.error`. A text field needs none.
- It writes to the form only. No request, no change of any setting, nothing by itself.

- [ ] **Step 1: Write the failing tests** (the real hook and the fake server, as in `ReviewTypeField.test.tsx`, inside a `MemoryRouter`)

```tsx
it('stands in the five fields, named after each, and in no other')
it('by keyboard alone: opens, chooses, and lands on the first blank; typing replaces that blank only')
it('is an unsaved edit: Save is offered, no request goes out; Discard takes it back')
it('a filled field keeps its text and gets the new one after it; an AI draft mark goes, as for any edit')
it('follows the type as it is typed; an old default nobody confirmed offers no tool')
it('no type: Risk of bias has only "Choose the review type to see more", which focuses the type')
it('Study selection never says that a type adds something')
it('nothing is preselected')                                   // no aria-checked, no aria-selected, no "recommended"
it('databases: adds the missing ones, says which, and keeps a name typed and not added, once')
it('two databases: says before the click that Other sources gets the limit; both change in one save')
it('two databases into a list that holds others: nothing is removed, and the toast asks to remove the rest')
it('two databases when both are there: only Other sources changes, and the toast names no empty list')
it('already there: says so, changes nothing, and the focus is on the button')
it('a diagnostic review is offered QUADAS-3, then QUADAS-2; for interventions Databases says where registers go')
it('over the limit: nothing changes in either field, and the toast says the limit')
it('the save carries the chosen field alone')                  // body.fields equals {protocol_metadata: {screening_plan}}: no setting
it('a clash on an inserted text is asked about like any other')
it('a reader has no button')
it('an API before this slice: no button; a save works')        // readBeforeTexts(), previousRead()
// ProtocolDocument.test.tsx
it('two databases: Other sources opens from "More details" with its text, focused on the first blank')
```

- [ ] **Step 2: Run** `npx vitest run frontend/components/protocol/__tests__/StartingTextMenu.test.tsx frontend/components/protocol/__tests__/ProtocolDocument.test.tsx`. Expected: red.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the same, `npm run test:run`, typecheck, lint, both knip modes, `check_copy_keys.py`, `check_ui_primitives.py`, `check_button_scale.py`, `check_file_size.py`. Expected: PASS.
- [ ] **Step 5: Look at it:** `/design-review` of Methods and Searches, 1440 and 360 px, light and dark, menu open: the label is whole, the button wraps under it instead of pushing it, an inserted text is not clipped.
- [ ] **Step 6: Commit** `feat(protocol): the methods start from a text, not from a blank box`

---

### Task 5: The browser, the docs and every gate

**Files:**
- Create: `frontend/e2e/flows/protocol-texts.ui.e2e.ts`
- Modify: docs (Step 3)

- [ ] **Step 1: Write** the browser tests with `_fixtures/new-project.ts` (`createProject`, `removeMade`, `uniqueName`):

```ts
test("by keyboard alone: choose a type, insert a risk-of-bias text, fill its blank, save, reload")
// before the type: only 'Choose the review type to see more'. After the reload the text is there, and one version names risk of bias
test("a shortcut goes after the person's text, names its limit, and leaves screening as it is")
// the text typed first stands unchanged above it; every PATCH of the page has only protocol_metadata in `fields`;
// no other request writes (method not GET) while the menu is used
test("two databases: both fields, one save; Other sources is in view with its text")
test("planned use of AI is saved, exported, and kept by a page that does not know it")
// Export .md holds the heading and the text; then a PATCH by the API with funding alone, as an old tab sends it; reload: still there
test("against the previous API nothing new is offered, and saving works")
// page.route the protocol read, dropping document.protocol_metadata.planned_ai_use: no menu, no field, a title saves
test("a phone: no sideways scroll, 44px targets")      // 360 x 740: Methods, Searches, the menu open in Risk of bias and Databases
test("axe is clean in light and dark")                 // the same states, and the toast of a refusal
```

- [ ] **Step 2: Run** them against this worktree's own page **and** API, on free ports. The API runs from this worktree against the **shared local database**, whose users the sign-in needs, not against `prumo_texts_test`: **no migration** is run on it, and the tests write only `E2E …` projects that they remove. The controller gives the API that database's address; never print it. The API refuses to start while its database lacks a migration of the branch (`check_pending_migrations` in `backend/app/main.py`), and `frames` brings one. If the shared database is behind, stop and ask the controller: no migration, no stamp, and no change or bypass of that check. No browser case of this slice stores the scoping type; unit tests cover it. The page port must be one the local sign-in and the API's CORS accept; without the `.env` files or such a port, ask the controller. `E2E_FRONTEND_URL=http://127.0.0.1:<port> npx playwright test --project=local-ui protocol`. The other protocol flows run too and stay green. Break one new case on purpose and see it fail. No `E2E …` project of your run is left; stop only the servers you started. Before Step 4, `backend/.env` names `prumo_texts_test` again (the check in Global Constraints).
- [ ] **Step 3: Docs**, each with `last_reviewed`:
  - `docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-12-24-protocol-ideation-design.md`: 4.3: the two-database shortcut writes its limit to Other sources; the line "Choose the review type to see more" stands only in the fields where a type adds options, so not in Study selection and Data extraction; in the table, QUADAS-3 and QUADAS-2 (diagnostic) and "Shortcut: one extracts, one checks"; sources, Nussbaumer-Streit et al. 2023 (https://doi.org/10.1136/bmjebm-2022-112185) beside Garritty; 6, "From slice `texts`": also phase by phase in the review stage.
  - `docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-12-22-planning-protocol-design.md`: 6.4, planned use of AI is a field of Methods; 6.3, no draft fills it. One sentence each, pointing to the new spec.
  - `backend/AGENTS.md`, at "Writing a protocol column": a details or MCP write merges `protocol_metadata` key by key (`project_details_service.merged_metadata`); a new metadata key needs a registry entry, a draft rule and its place in `fields.ts`.
  - `.agents/skills/frontend-ux/SKILL.md` §9 item 13: a starting text is added after what is there, never by itself, and lands on its first blank.
- [ ] **Step 4: Run every gate**

```bash
cd "$WT" && npm run typecheck && npm run lint && npm run test:run && npm run build && npm run deadcode && npm run deadcode:production
cd "$WT/backend" && uv run ruff check . && uv run ruff format --check . && uv run pytest tests/unit -q
uv run pytest tests/integration -q -k "protocol or project_details or overview or readiness or ai_context or reporting"
uv run python ../scripts/vulture_baseline.py --baseline .vulture_baseline --exec
{ uv run mypy app --ignore-missing-imports || true; } | uv run python ../scripts/mypy_baseline.py --baseline .mypy_baseline
cd "$WT" && for c in protocol_boundary scope_guards layered_arch api_response_envelope response_descriptions file_size retired_symbols copy_keys ui_primitives button_scale frontend_data_path react_query_keys; do
  uv --directory backend run python "../scripts/fitness/check_$c.py" || echo "FAILED $c"; done
bash scripts/docs/check-frontmatter.sh
npm run generate:api-types && git diff --exit-code frontend/types/api
git diff --stat origin/dev...HEAD -- backend/alembic docs/ROADMAP.md frontend/components/layout frontend/components/articles/ImportMenu.tsx backend/app/llm
```

  Expected: green; no baseline grew; the last command prints nothing once `frames` is on `dev`. Markdownlint and cspell run only if `npx --no-install` finds them; CI runs both.
- [ ] **Step 5: Commit** `test(protocol): starting texts in the browser; docs say what a write keeps`

---

## Spec → tests

| Must be shown | Test |
|---|---|
| Options by type and with none (4.3, 8) | Task 3 the table for seven types and without one; Task 4 "follows the type", "no type" |
| Nothing preselected | Task 4 "nothing is preselected" |
| Insert into an empty and a filled field | Task 3 the insertion; Task 4 filled field, keyboard; Task 5 e2e 1 and 2 |
| Over the limit: refused with the reason | Task 3 and Task 4 "over the limit" |
| Every shortcut names its limit | Task 3 "every shortcut ends…"; Task 5 e2e 2 and 3 |
| Screening settings unchanged | Task 4 "the save carries the chosen field alone"; Task 5 e2e 2 |
| No claim that something was done or checked | Task 3, the wording |
| An ordinary unsaved edit; clash on save as for any edit (4.8) | Task 4 "is an unsaved edit", "a clash…" |
| Planned use of AI saves and exports | Task 2 page save, `ProtocolDocument`, `prosperoMarkdown`; Task 5 e2e 4 |
| It survives an MCP write, and an old page | Task 2 `test_planned_ai_use_survives_a_write_that_leaves_it_out`, `test_a_page_that_does_not_know_the_key_keeps_it`; Task 5 e2e 4 |
| No AI draft fills it, also from a pasted protocol (4.4) | Task 2 `test_no_draft_can_fill_the_planned_use_of_ai` |
| Every left-out key survives, an empty one clears (6) | Task 1, unit and both routes |
| The tool's description says so (6) | Task 1 `test_the_tool_says_what_leaving_a_key_out_means` |
| The page works without the new key | Tasks 2 and 4 with `readBeforeTexts()`; Task 5 e2e 5 |
| AI text unchanged | Task 2 Step 4, and revision and preview in the page save test |
| 360 px, 44 px, keyboard alone, dark, axe | Task 5 e2e 1, 6 and 7 |

## Open questions for the owner

None. The two of the first draft are settled (R5, R13).
