---
status: shipped
last_reviewed: 2026-12-26
owner: '@raphaelfh'
shipped_on: 2026-12-26
---

# Download the protocol as Word (slice `word`) Implementation Plan

> **Archived: historical record, not the current state.** Shipped in #1172.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every member downloads the saved protocol as a Word file, in PRISMA-P order, that shows its gaps, says which text an AI drafted, and lists its amendments. Word, Copy for PROSPERO and Export .md sit in one **Export** menu. This is the last of eight slices, so it also closes the roadmap.

**Architecture:** The API makes the file. A service reads everything (live state, marks, versions, drafts, Search's saved query). A pure module turns that into plain blocks (headings, paragraphs, lists, tables). One renderer, the only module that imports `docx`, turns blocks into bytes in a thread. Who drafted a field is one new fold beside `last_writes`. The page asks for the file only when its own read says it can be made.

**Tech Stack:** FastAPI, Pydantic v2, SQLAlchemy 2 async, python-docx 1.2.0, React 19 + React Compiler, TanStack Query, Radix DropdownMenu, sonner, vitest, Playwright, pytest.

**Spec:** [`docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-12-24-protocol-ideation-design.md`](../../../specs/archive/2027-01-01-shipped-sweep/2026-12-24-protocol-ideation-design.md): "Word" in 4.7, the Word row of 4.8, section 6, the `word` row of section 8. Approved by the owner; do not reopen it. File styling, layout and exact copy are the builder's (section 9) and are settled below.

## Global Constraints

- **Your seat.** Tasks 1-3: read `$WT/.claude/agents/ship-implementer-backend.md` first. Tasks 4-6: `$WT/.claude/agents/ship-implementer-frontend.md`, and load `frontend-ux`. Where a seat file and this plan differ, this plan wins.
- **Worktree.** `WT=/Users/agent/claude-remote/Apps/prumo/.claude/worktrees/protocol-word`, branch `feat/protocol-word`, cut from `dev` once `final` is on it. Absolute paths; run `pwd` first. Never push. Code facts below are of 7553ca3d (`feat/protocol-final`, before most of `final` was built) and of b8932f90 (`dev`, Search): find the symbol, not the line.
- **Red first:** every named test is written and seen failing before its implementation step, unless the step says it passes at once.
- **No migration.** Everything printed is already stored: text and history in `protocol_versions`, the model in `protocol_drafts.engine`, marks in `protocol_marks`, the query behind `current_strategy`. If a step seems to need a column, stop and report.
- **Database.** Never `make db-fresh`, `make reset-db`, `supabase db reset`, `alembic stamp`. No AI model is called.
- English only. Ruff line length 100, Python 3.11 syntax. `npx --no-install`. Never print a `.env`.
- **Layers:** endpoint → service → repository → model. The route writes nothing; its one commit ends the read (Task 1). None of the new modules calls `snapshot_of` or reads `projects` protocol columns; they take `live_state(...)`, so they pass `check_protocol_boundary.py` without being added to its list. Do not add them.
- **Nothing of the text** in a log line, a trace, an error, a URL or a response header. The one log line has project id, version, byte count and milliseconds.
- React Compiler: no `try/finally` in a hook or component, no `form.watch()`, no ref read or written during render. Interface copy goes through `t(ns, key)`, word for word. A new response key uses `default_factory`, so its generated type is optional.
- **Words.** Neither the page nor the file's fixed sentences say "approved", "validated" or "locked". Minimal colour: the file is black on white.
- Before each commit. Backend: `cd "$WT/backend" && uv run ruff check --fix . && uv run ruff format .`, then `check_scope_guards.py`, `check_layered_arch.py`, `check_protocol_boundary.py`, `check_file_size.py`, and `scripts/vulture_baseline.py`. Frontend: `npm run typecheck && npm run lint && npm run deadcode && npm run deadcode:production`. Single scripts: `uv --directory backend run python ../scripts/fitness/check_<name>.py`.
- **Not ours:** `sidebarConfig.ts`, `ImportMenu.tsx`, `AppShell`, `Topbar`, the Methods text of Reports (`methodsText.ts`, `reporting_methods_service.py`), the content of `prosperoMarkdown`. Commit messages end with the attribution line of the session that commits.

## What this slice takes from `final`

It was not built when this was written; it is on `dev` since 69368bc7 (0113). Screening's next slice lets a first answer begin screening without anybody saving who decides: `screening_began_at` stays the only question asked. **First step of Task 1:** find each name on `dev`. A renamed one is adapted here and named in the task report; one whose meaning differs is reported before any code.

| Name | Used for |
|---|---|
| `protocol_marks.standing(db, project_id)` → `Standing(last, final, amendment, marked)` | the status line; `final` null means not final now |
| `protocol_marks.changes_since(marked, live)` | the fields of each amendment and the count since; registration and the AI switch are already left out |
| `ProtocolMark.{number, kind, version, reason, screening_begun, created_at}` and the mark repository's read of a project's marks | the amendments table |
| `ProtocolRead.marks`, every mark written under `lock_for_update` of the project row | Task 4; the consistent read of Task 1 |
| `useFinalActions(...)` → `{foldable, menu, dialogs}`; **Withdraw final mark** as the one item of `menu` | what stays in More actions |
| `protocolFinal.noReason` ("Reason not given") | the file prints the same words |

## Where the file is made

On the server. The history, the marks' snapshots and the drafts' models are only there, and a browser-made file would need all of them sent first, plus a Word library in the bundle. `python-docx` 1.2.0 is already in the image: `uv.lock` has it through docling. It becomes a declared dependency, `python-docx>=1.2.0` (MIT; its own needs are `lxml`, BSD-3-Clause, and `typing-extensions`, all installed). `uv lock` must change only prumo's own dependency list in `uv.lock`; any other package that moves is reverted and reported.

**The route.** `GET /api/v1/projects/{project_id}/protocol/word`, `require_project_scope` (every member), `10/minute`, shaped as `export_audit`: `response_model=None`, `Response | ApiResponse[...]` as its annotation.

| Case | Answer |
|---|---|
| Member of any role, protocol not empty | 200, `application/vnd.openxmlformats-officedocument.wordprocessingml.document`, `Cache-Control: no-store`, `Content-Disposition: attachment; filename="protocol-v14.docx"` |
| No saved version yet | the same, `protocol.docx` |
| Empty protocol | 409 `PROTOCOL_EMPTY`, "The protocol has no text yet." |
| Outsider, or no such project | 403, one answer, as the other protocol routes |
| Not signed in | 401 |

The header carries the version only. The page puts the project's name in front: `<slug>-protocol-v14.docx`, so no project name reaches a header.

**Size and time.** No total limit: fields already have limits. A Before or After cell of the amendments table holds at most 4,000 characters; past that it is cut and ends with the "cut" sentence below. Rendering runs in `asyncio.to_thread`, after every read and with no lock held. The page stops waiting after 60 seconds, as `apiClient` does.

## The document

Portrait A4, `Heading 1` and `Heading 2` as real heading styles, all black. Every field of a section prints under its label. The labels are the page's own (`protocolFields.ts`); the elements' names come from `labels_for`, with "Target condition" for a diagnostic review.

| # | Heading 1 | Holds, in this order |
|---|---|---|
| – | the title (style Title) | the status line; the download sentence |
| 1 | Rationale | `review_rationale` |
| 2 | Review question | review question, review type, condition, keywords, title in the original language, living review |
| 3 | Existing reviews | `check_similar` |
| 4 | Eligibility criteria | the table; notes on the general criteria; notes on study designs; study dates; additional outcomes; context and setting |
| 5 | Information sources and search strategy | databases, search from, search to, languages, search strategy, other sources, unpublished studies, link to the search strategy |
| 6 | Methods | study selection, data extraction, risk of bias, synthesis, subgroups, reporting bias, certainty of evidence |
| 7 | Use of AI | planned use of AI; **How this text was drafted** (Heading 2) |
| 8 | Amendments | the sentences and the table; its own landscape section |
| 9 | Registration and administrative information | the registration fields that hold something, in registry order; portrait again |

**What each thing becomes**

| Input | In the file |
|---|---|
| Empty text, list or choice of sections 1-7 | "Not yet decided" in italics |
| Review type nobody chose (`review_type_chosen`) | "Not yet decided", never the stored default |
| Living review | "Yes" when on; "No" when off and a version or an outside change touched it; else "Not yet decided" |
| Empty registration field; a review stage with nothing started | left out; with none filled, heading 9 is left out too |
| Review stage with something started | one line per phase, "Screening against inclusion criteria: Started" |
| The switch "Send to the AI" | never printed |
| Title empty | the project's name as the title, and "Title: Not yet decided" as the first field of section 2 |
| A PICOTS element | one row: **Element**, **Description**, **Include**, **Exclude**; lists as bullets; each empty cell "Not yet decided" |
| General criteria; study designs | the last two rows; general criteria has an empty Description cell; study designs has its list in Include and the other cells empty |
| Scoping review | "Concept" and "Context"; an element of `waiting_slots` that holds nothing is left out, as in the .md |
| Keywords, databases | one line, joined with "; " |
| A blank line in a text; one line break | a new paragraph; a line break |
| A link | plain text, never a hyperlink or a field |
| Non-Latin text, emoji, U+200E, U+200F, U+061C | kept as typed. Paragraphs are not set right to left |
| Control characters except tab and line break, lone surrogates, U+FFFE, U+FFFF | removed: XML 1.0 cannot hold them. `\r\n` and `\r` become `\n` first |
| Text that looks like XML, Markdown or a field code | itself: the library escapes it, and nothing here writes raw XML from text |

Table headers repeat on each page. The template's own "python-docx" author and comment are replaced: title is the review's title (first 255 characters), author and comments are empty, dates are now. The header row and the fixed labels are bold.

**Fixed sentences** (in `protocol_word_content.py`; dates are "24 December 2026", in UTC)

| Where | Text |
|---|---|
| Status, final | "Final since 24 December 2026 (version 14)." |
| Status, amended | "Final since 24 December 2026 (version 14). Amendment 2 on 9 January 2027 (version 19)." |
| Status, not final | "Draft, version 19, saved on 9 January 2027. Not marked as final."; with no version, "Draft with no saved version. Not marked as final." |
| Added when final with changes since | "Changed since then and not recorded as an amendment: Population: Include; Synthesis." |
| Added when the row changed outside the versions | "The text also has changes made outside prumo's versions." |
| Download | "Downloaded from prumo on 10 January 2027. Dates are in UTC." |
| Query, saved in Search only | "Query saved in Search (PubMed, version 4):" then the query |
| Query, the two differ | the protocol's text, then "The query saved in Search (PubMed, version 4) is different:" and the query |
| Query, unreadable | "The query saved in Search could not be read when this file was made." |
| No amendment, final | "No amendments.", after the first-rows sentence when there is one |
| Not final, no first rows looked for | "The protocol is not marked as final, so no amendment is recorded." |
| First rows, final | "Screening began on 2 January 2027, before the protocol was marked as final. The first rows are the changes made in between." |
| First rows, not final | "Screening began on 2 January 2027 and the protocol is not marked as final. The rows are the changes made since." |
| No first row, final | "Screening began on 2 January 2027, before the protocol was marked as final. No net change was recorded in between." |
| No first row, not final | "Screening began on 2 January 2027 and the protocol is not marked as final. No net change has been recorded since." |
| No first row, not final, no saved version | "Screening began on 2 January 2027 and the protocol is not marked as final. No version of the protocol was saved, so changes made since are not recorded." |
| A first row with no date, after the first-rows sentence | "A change whose date is not recorded was made outside prumo and may be older than the start of screening." |
| History starts later | "Changes made before 3 January 2027 were not recorded." |
| Start of screening gone | "Screening had begun when the protocol was marked as final. When it began is no longer recorded, so changes made in between are not listed." |
| Cut cell | "… (cut here; the whole text is in version 14 in prumo)"; for unversioned text, "… (cut here; the whole text is in prumo)" |

**Which search strategy.** `current_strategy(db, project_id)` returns the PubMed query saved in Search, its version and mode; the protocol field is what the team wrote in the protocol, and only that is versioned, marked and amended. So the protocol's text always comes first and Search's is never put in its place. Compared with whitespace runs collapsed: equal, it prints once with no sentence; different, both print. An empty field with a query in Search prints the query and no "Not yet decided". `StrategyUnreadableError` prints its sentence and the file is still made. The query is never cut.

## Who drafted a field

One new fold, `ai_drafts(history, stale)` in `protocol_history.py`, over the **whole** history. `last_writes` forgets the draft once a person edits; this one does not. Nothing else derives it, on the page or in the file.

```python
@dataclass(frozen=True, slots=True)
class AiDraft:
    version: VersionFacts                                # the newest AI version that wrote the field
    since: Literal["untouched", "person", "outside"]     # what happened to its text afterwards

def ai_drafts(history: Sequence[VersionFacts], stale: Collection[str]) -> dict[str, AiDraft]
```

| What happens | The field |
|---|---|
| "Draft the empty fields", from an idea or a pasted text | drafted, by that version |
| A redraw ("Try another question") | drafted, by the redraw; the older draft is forgotten |
| A person edits it, once or many times, also emptying it and writing again | drafted, then edited by a person. It stays so: whether a text was rewritten enough to stop counting is not something prumo can judge |
| A connected agent writes it, over anything | from a connected agent, by that version |
| A person edits what an agent wrote | from a connected agent, then edited by a person |
| A restore | what it was after the version it copies; a version with no AI writer gives none |
| A change outside prumo (`external`), or `stale` now | drafted, then changed outside prumo: neither list can say who did it |
| `baseline`; an edit with no draft before it | not listed |
| Empty now, or the switch | not listed (left out where it is printed) |

The model of an `ai_draft` version is `engine.model` of the draft with outcome `done` whose `seen_version` is that number. **How this text was drafted** prints one bullet per version, oldest first, fields in registry order, only the parts that hold something:

| Part | Text |
|---|---|
| Lead, list 1 | "Drafted by AI:" |
| Lead, list 2 | "Drafted by AI, then edited by a person:" |
| Lead, outside | "Drafted by AI, then changed outside prumo. Who changed it is not recorded:" |
| Bullet | "claude-sonnet-5-6, 24 December 2026, version 3: Rationale; Population: Include" |
| Bullet, pasted text | "claude-sonnet-5-6, 24 December 2026, version 3, from a text a person pasted: …" |
| Bullet, no draft row | "model not recorded, 24 December 2026, version 3: …" |
| Bullet, agent | "a connected agent, whose model is not recorded, 24 December 2026, version 5: …" |
| None | "No text of this version of the protocol is recorded as drafted by AI." |
| No history from the start | "Changes made before 3 January 2027 were not recorded." (when version 1 is a `baseline`) |

An agent's own name is not printed: it is what the client calls itself, and nobody checked it.

## The amendments table

Seven columns: **No.**, **Date**, **Field**, **Before**, **After**, **Reason**, **Screening had begun**. One row per changed field; lists one item per line. Field names and values are printed as in the document, with the labels of today's review type.

- **The chain** is the mark in force's last `final` mark and the amendments after it. Amendment *n* gives one row for each field of `changes_since(snapshot of the mark before, its own snapshot)`, with its number, its date, its reason or "Reason not given", and its stored `screening_begun` as Yes or No.
- **Changes after the last mark** are not an amendment: the status line names them.
- **First rows.** When the first mark of the chain says screening had begun, the rows before amendment 1 are the changes between the start of screening and that mark: No. "Before final", Reason "Reason not given", screening Yes. Start: the last version saved at or before `screening_began_at`; when none is that old, version 1, with "History starts later". End: the marked version. The change is the net one, so a field changed and put back is not listed. Date: the newest version in between that changed the field; "Not recorded" when that version is `external`, whose time is when prumo noticed the change. A first row whose Before and After both print "Not yet decided" is left out; a row of a numbered amendment always stays.
- **The start is gone or later than the mark** (the only answered record was deleted): no first rows, and the sentence says so. The mark's own word is kept.
- **Not final, screening begun** (never marked, or withdrawn): the same rows, ending at the text being downloaded; No. is "Not final". A field changed outside the versions has "Not recorded" as its date.

## What announces what

| On the page | Only when | Previous API |
|---|---|---|
| **Download Word** | `read.word` is true: the API can make the file and the saved protocol is not empty | key absent: not offered |
| **Export** with Copy for PROSPERO and Export .md | not the start box, as those two items today | the same |

- **Page first, API later:** the Export menu holds its two items. **Old tab, new API:** it ignores the key and keeps its old menu. **API rolled back under an open page:** the request answers 404, the dialog says that the file was not made, and the next read takes the item away. Rolling back needs nothing: no data is written.

## Review Focus

1. **Text written to break a file** (control characters, `]]>`, a field code, 6,000 characters with no space) → the file opens and holds the text. Tests: Task 1.
2. **The file claims more or less AI than there was** (redraw, restore, a person's edit, an outside change) → the table above, one test per row. Tests: Task 2.
3. **Changes made after screening began are left out** → shown before the first mark, and said when they cannot be. Tests: Task 3.
4. **A person downloads while they have unsaved edits** → told first that the file holds the saved text. Tests: Tasks 4 and 6.
5. **Search's query taken for the protocol's** → both printed and labelled, never swapped; and it is in no log. Tests: Task 2.

## Rulings

Made while planning. "Behaviour" marks what a person could notice.

| # | Ruling | Why | Cost if wrong |
|---|---|---|---|
| R1 | Made by the API, in the request | See "Where the file is made"; the file is small | A queued job |
| R2 | **Behaviour.** The protocol's strategy first, Search's second when it differs | Only the first is versioned and amended; printing one alone hides a difference a reader must see. The sentence names Search and its version, so under "Final since" it is not taken for the marked text | One condition |
| R3 | **Behaviour.** An outside change is a third list, beside the spec's two | "Edited by a person" would be a guess, and leaving the field out would hide the AI | One lead sentence |
| R4 | **Behaviour.** One edit by a person moves a field to list 2 for good, however small or large | Any threshold would be prumo judging authorship | A rule in one fold |
| R5 | **Behaviour.** When an agent writes over a draft, the field is the agent's, and the older draft's model is not printed | The newest AI text is the one in the file; Versions has the rest | A list of versions per field |
| R6 | **Behaviour.** With screening begun and nothing final, the changes since are listed too | The spec names only the case with a first mark; without this the file would be silent where it matters most | One condition |
| R7 | **Behaviour.** The first rows are net changes, not one row per save | The same rule as amendments; Versions has each save | One loop |
| R8 | **Behaviour.** Every empty cell of the eligibility table that has a field behind it says "Not yet decided" | The spec's rule, word for word | One condition |
| R9 | **Behaviour.** Before and After are cut at 4,000 characters, with the version named | Two 50-item lists side by side are not a table; nothing is dropped in silence | One constant |
| R10 | **Behaviour.** Word holds the saved text; Copy and Export .md keep the text on screen | The spec for Word; the other two "do not change" | Two sentences of copy |
| R11 | **Behaviour.** Export is a button at every width; More actions goes when it would be empty | A menu inside a menu is hard by touch and keyboard | One class name |
| R12 | English labels are written a second time, on the server, and a test compares them with the page's | The server has none today; making the page read them from the API would touch every field | One generated file |

## File Structure

| File | Holds |
|---|---|
| `backend/app/services/protocol_labels.py` (new) | the page's field, review type, status, phase and state labels in English; `field_name(key, labels)` |
| `backend/app/services/protocol_word_content.py` (new) | pure: `WordInputs` → blocks; every fixed sentence |
| `backend/app/services/protocol_amendments.py` (new) | pure rows of the amendments table, and the one read that feeds them |
| `backend/app/services/exports/protocol/docx_file.py` (new) | blocks → bytes; the only importer of `docx`; text cleaning |
| `backend/app/services/protocol_word_service.py` (new) | the reads, in order, and the thread |
| `frontend/components/protocol/export/{ExportMenu,useWordDownload,WordDialog}.tsx` (new) | the menu, the request, the one dialog |
| `frontend/lib/copy/protocolExport.ts` (new) | the menu's copy |

### Task 1: The file, its order and its gaps

**Files:**
- Create: `protocol_labels.py`, `protocol_word_content.py`, `exports/protocol/{__init__,docx_file}.py`, `protocol_word_service.py` (all under `backend/app/services/`), `backend/tests/unit/{test_protocol_labels,test_protocol_word_content,test_docx_file}.py`, `backend/tests/integration/test_protocol_word_api.py`
- Modify: `backend/pyproject.toml`, `backend/uv.lock`, `backend/app/api/v1/endpoints/project_protocol.py`, `backend/app/schemas/common.py` (`ApiErrorCode`: `PROTOCOL_EMPTY`), `backend/app/services/protocol_page_service.py`, `tests/unit/test_project_protocol_endpoint_unit.py`, generated API types

**Interfaces** (every dataclass is `frozen=True, slots=True`):
```python
# services/exports/protocol/docx_file.py
class Heading:  text: str; level: Literal[1, 2]
class Text:     text: str; label: str | None = None; muted: bool = False    # muted: italics
class Bullets:  items: tuple[str, ...]
Cell = tuple[Text | Bullets, ...]
class Table:    header: tuple[str, ...]; rows: tuple[tuple[Cell, ...], ...]; landscape: bool = False
Block = Heading | Text | Bullets | Table
def clean(text: str) -> str
def render(title: str, blocks: Sequence[Block], *, now: datetime) -> bytes

# services/protocol_word_content.py
class WordInputs:                          # Tasks 2 and 3 add fields
    project_name: str
    values: Mapping[str, ProtocolFieldValue]; labels: Mapping[str, str]; type_chosen: bool; living_set: bool
    standing: Standing; changed_since: tuple[str, ...]
    version: int | None; saved_at: datetime | None; outside: bool; now: datetime
def word_blocks(inputs: WordInputs) -> list[Block]

# services/protocol_word_service.py
class WordFile:  title: str; blocks: tuple[Block, ...]; filename: str; version: int | None    # plain values, no ORM row
async def protocol_word(db: AsyncSession, project_id: UUID, *, now: datetime) -> WordFile

# services/protocol_page_service.py
def page_labels(review_type: str | None) -> dict[str, str]     # labels_for, plus "Target condition"
```

**Rules:**
- **One consistent read.** `live_state` runs three statements, and under READ COMMITTED a save between them leaves its fields in `stale`: the file would say "changed outside prumo" of a colleague's save. So `protocol_word` first takes the project row `FOR SHARE` (`ProjectRepository.settings_for_share`, there today). Every save, draft, agent write and mark takes that row `FOR UPDATE` first, so none lands until the reads end, and `stale` then means only a real outside change. REPEATABLE READ does not fit: the membership guard has already queried on this session. A re-read could be overtaken again.
- The lock is short: `protocol_word` returns plain blocks, the route commits (nothing was written; it releases the row), and only then renders in the thread. Marks are read once.
- The review type comes from `field_values(state.snapshot)["review_type"]`, never `state.project.review_type`: the boundary check refuses that. `state.project.name` is fine.
- `read_protocol` uses `page_labels` too; it is moved out of it, not copied. `labels_for` does not change: it feeds the AI's text.
- `protocol_word` raises the 409 through an `AppError`, before anything is built. "Empty" is `protocol_is_empty`, the rule of the page's `is_empty`.
- `clean` is applied by `render` to every string, fixed ones included, so no caller can forget it. Its pattern is its own: openpyxl's `ILLEGAL_CHARACTERS_RE` lets U+FFFE and surrogates through.
- Rows are added with `table.add_row().cells`, never `table.cell(r, c)`, which walks the whole table on each call.
- `word_blocks` prints every key of `PROTOCOL_FIELDS` except the switch. A test counts them, so a field added later cannot be forgotten.

- [ ] **Step 1: Find `final`'s names** (table above); `uv run alembic heads` shows one head, with 0113 on `0112_search_strategies` (two: stop and report, it is `final`'s to mend). Then write the failing tests
```python
# test_protocol_labels.py
def test_every_label_is_the_pages_own()                          # reads frontend/lib/copy/protocolFields.ts, protocol.ts, types/project.ts as text; label by label
def test_every_registry_key_has_a_name(key)                      # "Population: Include", "General criteria: Exclude", "Target condition" for diagnostic
# test_docx_file.py  (each opens the bytes again with docx.Document)
def test_headings_paragraphs_bullets_and_tables_come_back()      # styles Heading 1, List Bullet; header row marked to repeat
def test_a_blank_line_is_a_paragraph_and_a_break_is_a_break()    # "a\r\nb\r\n\r\nc": two paragraphs, one break, no doubles
def test_hostile_text_is_only_text(text)                         # NUL, \x0b, \x1b, U+FFFE, lone surrogate, "]]>", "<w:p/>", "&amp;", '{ HYPERLINK "http://x" }', 6,000 x: opens; same text minus what XML cannot hold; no w:hyperlink, w:instrText, w:fldSimple
def test_other_scripts_are_kept(text)                            # Arabic with U+200F, Chinese, Devanagari, emoji
def test_every_part_of_the_file_is_well_formed()                 # each .xml and .rels in the zip parses; testzip() is None
def test_the_files_properties_say_nothing_of_the_library()       # author, comments '', title cut at 255, created == now
def test_amendments_turn_the_page_and_the_next_heading_turns_it_back()  # three sections: portrait, landscape, portrait
# test_protocol_word_content.py  (blocks, no docx)
def test_the_order_of_the_headings()                             # the nine, exactly
def test_every_field_is_printed_once()                           # each key given a marker; the switch absent
def test_an_empty_protocol_field_says_so()                       # each key of sections 1-7
def test_an_empty_registration_field_is_left_out()               # and the heading when none is filled; a stage with nothing started counts as empty
def test_the_eligibility_table(review_type, rows)                # PICOTS, scoping without and with a filled waiting element, diagnostic; general criteria and designs last
def test_a_choice_nobody_made_is_not_decided()                   # review type; living review never touched, then on, then off
def test_no_title_prints_the_projects_name_and_the_gap()
def test_the_status_line(state, text)                            # final, amended, changed since, draft, no version, outside change: the table's sentences
def test_no_fixed_sentence_says_a_forbidden_word()
# test_protocol_word_api.py
async def test_every_member_downloads(role)                      # manager, reviewer, viewer, consensus: 200, type, no-store, filename protocol-v{n}.docx, opens
async def test_the_file_holds_the_saved_state()                  # save, download, save again, download
async def test_an_outsider_and_a_missing_project_are_one_answer()   # 403, no bytes; not signed in: 401
async def test_an_empty_protocol_is_refused()                    # 409 PROTOCOL_EMPTY
async def test_a_save_or_a_mark_during_the_read_waits(what)      # two real sessions (committed_project.py): started between the version read and the row read. The file has the old text, number and status and no "outside prumo"; then the write succeeds, and the next file has it
async def test_the_service_itself(state)                         # protocol_word(db_session, ...) called directly: filled, empty (409); Tasks 2 and 3 add unreadable query, marks
# test_project_protocol_endpoint_unit.py  (the handler through __wrapped__)
async def test_the_word_route_commits_before_it_renders()        # type, no-store, the name with and without a version; one commit
async def test_nothing_of_the_text_is_logged_or_traced()         # a marker in the title, a criterion and the project's name: not in logs, spans or headers (as test_protocol_draft_api.py does)
```

- [ ] **Step 2: Run** `cd "$WT/backend" && uv run pytest tests/unit/test_protocol_labels.py tests/unit/test_docx_file.py tests/unit/test_protocol_word_content.py tests/unit/test_project_protocol_endpoint_unit.py tests/integration/test_protocol_word_api.py tests/integration/test_protocol_page_read.py -q`. Expected: FAIL on the missing modules; `test_protocol_page_read.py` passes at once and stays green.
- [ ] **Step 3: Implement.** Declare the dependency, run `uv lock`, and read `git diff backend/uv.lock`: prumo's own list only. If `uv lock` cannot reach the index, report it; do not edit the lock by hand. Generate the API types, run the gates. Until Task 3 section 8 prints "No amendments." or the "Not final" sentence; until Task 2 section 7 prints the planned use only. No page offers the file yet. **Commit** `feat(protocol): the protocol as a Word file, in PRISMA-P order`

### Task 2: Who drafted the text, and the search strategy

**Files:**
- Modify: `protocol_history.py`, `protocol_word_content.py`, `protocol_word_service.py`, `backend/app/repositories/protocol_draft_repository.py`
- Test: `tests/unit/test_protocol_history.py`, `tests/unit/test_protocol_word_content.py`, `tests/integration/test_protocol_word_api.py`

**Interfaces** (every dataclass is `frozen=True, slots=True`):
```python
# services/protocol_history.py: AiDraft and ai_drafts, as above
# repositories/protocol_draft_repository.py
class WrittenBy:  version: int; model: str; source: str           # 'idea' | 'protocol' (pasted)
async def written_by(self, project_id: UUID) -> list[WrittenBy]   # outcome done; version = seen_version
# WordInputs adds
drafts: Mapping[str, AiDraft]; written_by: Mapping[int, WrittenBy]
recorded_from: datetime | None                                    # when version 1 is a baseline
strategy: CurrentStrategy | Literal["unreadable"] | None
```

**Rules:**
- `last_writes` and `ai_drafts` replay a restore the same way, so they share one private replay in the module (state per version, restore copies it). What `last_writes` returns does not change; its tests pass untouched.
- `written_by` selects `engine` and `source` only, never `input_text` or `result`. Two drafts cannot name one version: the later one would have had to write it.
- Only a draft whose outcome is `done` wrote something. A version with no such row prints "model not recorded", never a default from the settings.
- Membership was checked by the route, so `current_strategy` may be called. Only `StrategyUnreadableError` is caught. Any other error fails the download.

- [ ] **Step 1: Write the failing tests**
```python
# test_protocol_history.py
def test_who_drafted(history, stale, expected)                   # one case per row of "Who drafted a field", plus:
    # restore of a version older than the draft: none; restore of an edited draft: person; restore of a restore
    # edit, then redraw: untouched, by the redraw; external, then person: person; person, then external: outside
# test_protocol_word_content.py
def test_the_two_lists_with_model_and_date()                     # exact bullets; none, and a late history, say so; versions oldest first; fields in registry order
def test_a_pasted_text_an_agent_and_a_missing_model()            # the three bullets; the agent's own name nowhere
def test_an_outside_change_is_in_neither_list()                  # its own lead
def test_an_empty_field_and_the_switch_are_not_listed()          # a redraw that emptied a criterion
def test_the_search_strategy(field, search, printed)             # equal but for spacing: once; differ: both; Search only: no "Not yet decided"; none; unreadable; 50,000 characters whole
# test_protocol_word_api.py
async def test_drafted_then_edited_through_the_real_writes()     # helpers/protocol_drafted.py: draft, save one field, agent write, restore; the file's lists
async def test_a_redraw_names_its_own_model()                    # two drafts with different engines
async def test_another_project_with_the_same_numbers_stays_out() # its own drafts, model, marks and text; Task 3 extends it to the amendments
async def test_a_drafts_private_text_is_in_no_file()             # another member's file: no marker of the pasted text, of a skipped value or of a colleague's text kept out
async def test_an_outside_change_reaches_the_file()              # raw SQL on the row: the status sentence and the third AI list
async def test_the_saved_query_is_printed_and_never_logged()     # helpers/search_strategy.py; a marker in the query
async def test_a_query_from_a_newer_prumo_does_not_stop_the_file()
```

- [ ] **Step 2: Run** the three files and `-k "protocol_history or protocol_page"`. Expected: FAIL, then PASS.
- [ ] **Step 3: Implement**, run the gates. **Commit** `feat(protocol): the Word file says what an AI drafted, and shows the saved query`

### Task 3: The amendments

**Files:**
- Create: `backend/app/services/protocol_amendments.py`, `backend/tests/unit/test_protocol_amendments.py`
- Modify: `protocol_word_content.py`, `protocol_word_service.py`, `backend/app/repositories/protocol_version_repository.py`
- Test: `tests/unit/test_protocol_word_content.py`, `tests/integration/test_protocol_word_api.py`

**Interfaces** (every dataclass is `frozen=True, slots=True`):
```python
# services/protocol_amendments.py
class AmendmentRow:
    number: int | Literal["before_final", "not_final"]
    date: datetime | None                       # None: "Not recorded"
    key: str
    before: ProtocolFieldValue; after: ProtocolFieldValue
    before_version: int; after_version: int | None    # named by a cut cell; None: unversioned text
    reason: str | None; screening_begun: bool
class Amendments:
    rows: tuple[AmendmentRow, ...]
    began: datetime | None                      # set only when first rows are looked for
    recorded_from: datetime | None              # history starts after screening began
    start_lost: bool
async def amendments(db: AsyncSession, project_id: UUID, *, state: LiveState, marks: Sequence[ProtocolMark], began: datetime | None) -> Amendments
# repositories/protocol_version_repository.py
async def snapshots(self, project_id: UUID, numbers: Collection[int]) -> dict[int, dict[str, Any]]
# WordInputs adds
amendments: Amendments
```

**Rules:**
- The marks are read once, under the lock of Task 1; the status line (`standing_of(marks, marked)`) and the chain rest on the same rows.
- One query for all the snapshots a file needs, not one per mark. The numbers come from the project's own marks and history, never from the request.
- Which fields count is `changes_since`, for amendments and first rows alike. Do not filter by section here.
- `began` is `screening_began_at(db, project_id)`. It is used only for where the first rows start; whether screening had begun at a mark is what the mark stored.
- The sentences come before the table. With no rows, no table is made, only the sentence.

- [ ] **Step 1: Write the failing tests**
```python
# test_protocol_amendments.py  (pure part, histories and marks built in the test)
def test_one_row_per_changed_field_against_the_mark_before()     # amendment 2 compares with amendment 1, not with the first mark; registration and the switch give none
def test_only_the_chain_in_force_counts()                        # final, withdrawn, final, amendment: one amendment, number 1
def test_where_the_first_rows_start(history, began, start)       # last version at or before; exactly at; none that old: version 1 and recorded_from
def test_first_rows_are_net_and_dated_by_the_last_version_that_changed_the_field()   # changed and put back: none
def test_the_start_of_screening_is_gone_or_after_the_mark()      # start_lost, no first rows; none either when the mark came before screening
def test_not_final_with_screening_begun_ends_at_the_live_text()  # never marked; withdrawn; a stale field has no date and no version
# test_protocol_word_content.py
def test_the_seven_columns_and_the_words()                       # "Reason not given", Yes, No, "Before final", "Not final", "Not recorded"
def test_a_long_cell_is_cut_and_names_its_version()              # 4,000 whole; 4,001 cut; unversioned: the other sentence
def test_each_sentence_of_the_amendments_section(state, text)
# test_protocol_word_api.py
async def test_the_table_after_real_marks()                      # mark, save, amend with a reason, save, amend without; rows read back from the file
async def test_screening_began_before_the_first_mark()           # a stored choice, a save, the mark: the save is a first row
async def test_a_change_after_the_last_mark_is_in_the_status_line_only()
async def test_an_outside_change_before_an_amendment()           # the external version's text is in the row
```

- [ ] **Step 2: Run** the three files, then `-k protocol` over both folders. Expected: FAIL, then PASS.
- [ ] **Step 3: Implement**, run the gates. Build one file with 50 amendments of 20 fields and put its time and size in the task report; over 5 seconds, report before going on. **Commit** `feat(protocol): the Word file lists the amendments`

### Task 4: One Export menu

**Files:**
- Create: `frontend/components/protocol/export/{ExportMenu,useWordDownload,WordDialog}.tsx`, `frontend/lib/copy/protocolExport.ts`, `frontend/components/protocol/__tests__/ExportMenu.test.tsx`
- Modify: `backend/app/schemas/protocol.py`, `protocol_page_service.py`, `tests/integration/test_protocol_page_read.py`, generated API types; `ProtocolHeaderActions.tsx`, `frontend/lib/protocol/prosperoMarkdown.ts` (file name only), `frontend/services/protocolService.ts`, `frontend/hooks/protocol/headerFocus.ts`, `frontend/lib/copy/{protocol,index}.ts`, `frontend/test/helpers/protocolFixtures.ts`
- Tests that name the old items: `ProtocolHeaderActions.connect.test.tsx`, `ProtocolPage.reviewType.test.tsx`, `ProtocolPage.test.tsx`, `protocolMissingTotal.test.tsx`

**Copy** (`protocolExport`)

| Key | Text |
|---|---|
| `button` | "Export" |
| `word` | "Download Word" |
| `copyProspero`, `exportMd`, `copied`, `copyFailed`, `mdDone` | moved from `protocol` with the words they have today |
| `preparing` | "Preparing the Word file" |
| `wordDone` | "Word file downloaded" |
| `unsavedTitle` | "You have unsaved edits" |
| `unsavedBody` | "The Word file holds the saved protocol. Your unsaved edits will not be in it. To include them, save first." |
| `unsavedGo` | "Download the saved text" |
| `failedTitle` | "The Word file was not made" |
| `failedBody` | "Your protocol has not changed. Try again in a moment." |
| `emptyBody` | "The saved protocol has no text yet." (`PROTOCOL_EMPTY`) |
| `retry` | "Try again" |

**Interfaces** (every dataclass is `frozen=True, slots=True`):
```python
# schemas/protocol.py, ProtocolRead
word: bool = Field(default_factory=lambda: False, description="Whether this API can make the Word file of the saved protocol now.")
```

```ts
// services/protocolService.ts
downloadProtocolWord(projectId: string): Promise<ErrorResult<{blob: Blob; filename: string}>>   // apiBlobClient, signal: AbortSignal.timeout(60_000)
// lib/protocol/prosperoMarkdown.ts
projectSlug(projectName: string): string                      // '' when nothing Latin is left; protocolFilename uses it and returns what it returns today
// components/protocol/export/useWordDownload.tsx
useWordDownload(projectId: string, projectName: string): {pending: boolean; failure: string | null; start: () => void; clear: () => void}
// components/protocol/export/ExportMenu.tsx
ExportMenu({doc, projectName}: {doc: ProtocolDocumentApi; projectName: string})
```

**Rules:**
- **The menu.** A ghost button like Versions: the icon at every width, its words from 46.25rem, `title` and `aria-label` "Export". Items in this order: Download Word (only with `read.word`), Copy for PROSPERO, Export .md. Not drawn on the start box. It is for every member.
- **Download Word.** With no unsaved edits it starts at once. With unsaved edits `WordDialog` asks first; Cancel has the focus. The file is always the saved text, which may be newer than the page when somebody else saved.
- **Preparing.** The button shows a spinner and `preparing` is said in a `role="status"` line; the item is disabled, so a second press starts nothing. The rest of the page works.
- **Failed**, for any reason, a refused or a lost request and the 60 seconds included: `WordDialog` opens with the reason and **Try again**. A dialog and not a toast, because a toast goes away and is hard to reach by keyboard. The server's own message is never shown.
- **File name:** `${slug}-${filename}`, or the server's name alone when the slug is empty. Saved with `triggerDownload`; Export .md uses it too, and its hand-made object URL goes.
- **More actions** keeps what the bar has folded, and Withdraw. `final` already computes when it is empty (`emptyMenuFrom` in `ProtocolHeaderActions.tsx`, with `FOLD` in `headerAction.tsx`): today only the start box has an empty menu of its own. With Copy and Export gone it applies everywhere, so derive the width from the last thing that is still folded, for each state, and check it in the sweep. Every width in this plan is from before `final` was built: the code wins, and Export must be added to its `FOLD` sums. Tailwind needs the class names in full. Update the comment on the widths and the JSDoc.
- **Focus** after the dialog goes to the Export button (`EXPORT_BUTTON_ID`). `final` sends the focus after a withdrawal through `focusMoreControl` (More actions, else Versions). Now the menu can be gone at every width, not only on the start box: keep that function, and test it here.
- **Deleted here:** the `copy` and `export` items of `ProtocolHeaderActions`, `copy`, `exportFile`, `documentOnScreen` and `textOnScreen` in it (moved to `ExportMenu`), and `copyProspero`, `exportProspero`, `copiedSuccess`, `copiedError`, `exportedSuccess` of `protocol`. `protocolFrames.copiedScoping` stays. No test keeps an old key alive.
- What Copy and Export .md write does not change: the text on screen, saved and unsaved.

- [ ] **Step 1: Write the failing tests**
```tsx
// ExportMenu.test.tsx
it('holds Word, Copy for PROSPERO and Export .md, in that order')       // More actions holds none; Copy and .md give the text on screen, unsaved edits included
it('downloads the file with the project in its name')                   // slug; a project named in Chinese: the server's name alone
it('unsaved edits: says so first; Cancel asks for nothing; going on downloads')
it('while preparing: said aloud, the item is off, one request for two presses')
it('failed: a dialog with Try again, and trying again works')           // 500, no network, 429; the server's message is not shown
it('gives up after 60 seconds')                                         // fake timers
it('the saved protocol is empty by now: says so')                       // PROTOCOL_EMPTY
it('the previous API, or nothing saved yet: two items, no Word')        // previousRead
it('a reader gets the same menu; the start box has no Export')
it('More actions goes when it would be empty, and stays with Withdraw') // the class for each case
it('the focus goes back to Export when the dialog closes')
it('after Withdraw the focus is on a control the bar draws')             // More actions hidden by a stubbed isShown; never on the page's body
```

```python
# test_protocol_page_read.py
async def test_word_is_announced_when_the_saved_protocol_is_not_empty()   # new project: false; after a save: true; the same for a reviewer
```

- [ ] **Step 2: Run** `npm run test:run -- frontend/components/protocol` and the read test. Expected: the new ones FAIL, the four old files FAIL once the items move, all PASS after.
- [ ] **Step 3: Implement**, change the four old files to open Export, generate the API types, run both sets of gates and `check_copy_keys.py`, `check_button_scale.py`, `check_ui_primitives.py`, `check_frontend_data_path.py`. **Commit** `feat(protocol): one Export menu with Download Word`

### Task 5: Two unstable tests

Both are ours and were red on CI without a change of the product. Tests only, unless the proof below says otherwise.

- [ ] **Step 1: `frontend/e2e/flows/protocol-draft.ui.e2e.ts`, "going elsewhere while the project is being created starts nothing".** It makes two projects in a row, so the toast of the first can still be up when the second comes, and `getByText('Project created successfully!')` finds two. Wait for the answer of the held `create_project_with_member` request instead of the toast's words. The rest of the test stays.
- [ ] **Step 2: `TryAnother.test.tsx`, "no question left: asks again once the time has come, without a reload"** (red once on dev 18a64cf0, 40 of 40 green under load since). Not proved yet: a read is still on its way when the clock jumps, the refetch of the interval joins it and gets the old answer, and the next try is a minute later. First prove it: hold the answer of a second read across the jump and see the same failure. If it is proved, the test waits until no read is on its way before the jump; the test of the same name in `ProtocolStartBox.test.tsx` gets the same. If it is not proved, change nothing and report what you saw.
- [ ] **Step 3:** run both unit files ten times and typecheck and lint. The browser case is run in Task 6. **Commit** `test(protocol): two tests no longer race a toast and a read`

### Task 6: The browser, the docs and every gate

**Files:** Create `frontend/e2e/flows/protocol-word.ui.e2e.ts`. Modify `frontend/e2e/flows/{protocol,protocol-board,protocol-connect,protocol-texts}.ui.e2e.ts` (they open More actions for Copy and Export), `docs/ROADMAP.md`, `docs/adr/0027-protocol-versions.md`, `backend/AGENTS.md`, `.agents/skills/frontend-ux/SKILL.md`, `docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-12-22-planning-protocol-design.md`, `backend/.vulture_baseline` only if it shrinks.

- [ ] **Step 1: Browser tests.** The API and the page both come from this worktree; ports of their own, stopped afterwards by the process ids that were started. Without `.env` files, ask the controller. Nothing is stubbed except where said.

  1. By keyboard alone: open Export, Download Word; the download's name ends in `-protocol-v{n}.docx`; its bytes start with `PK` and are more than 5,000.
  2. Type without saving, Download Word: the warning; Cancel; again, go on; the file comes. Save: no warning.
  3. The route stubbed to fail once: the dialog, Try again, the file. Then, at 1280 px, Withdraw by keyboard: More actions is gone and the focus is on a button of the bar.
  4. A reviewer downloads. An outsider's own token gets 403 from the route.
  5. The previous API (`word` taken out of the read): two items; a draft (stubbed, `draft-route.ts`) and a save work.
  6. `setBarWidth` from 320 to 1600 with `barFaults` empty, for a manager with a final protocol, changes since and unsaved edits (the fullest bar), and for a reader; `expectFitsPhone` at 360 px, 44 px targets and `violations` empty in light and dark, for the bar, the open menu and both states of the dialog. Break one on purpose and see it fail.
- [ ] **Step 2: Open the file in Word or LibreOffice once**, if one is installed: a protocol with a draft, an edit, a mark and two amendments. No repair message, landscape only for the amendments, headings in the navigation pane. If neither is installed, say so in the report; the owner does it in the live check.
- [ ] **Step 3: Docs.**
  - **`docs/ROADMAP.md`, once, for all eight slices.** Add under the current cycle one shipped item, "From a raw idea to a consolidated protocol", with the merge dates and PR numbers read from `git log origin/dev`, one line each for `facts`, `start`, `frames`, `ask`, `texts`, `again`, `final` and `word`, and a link to the spec. In the RCT bullet, "and Markdown export" becomes "a final mark with amendments, and Word and Markdown export". In the deferred list, "PRISMA-trAIce toggle and DOCX/PPTX export" says that the protocol's Word file shipped and the rest did not; "Protocol document import" says that a pasted text is read and a file is not. The search item belongs to the search session: leave it. Set `last_reviewed`.
  - ADR 0027, amended with the date: "The marks are derived" now has a second derivation, `ai_drafts`, which keeps the draft after a person's edit; both replay the same versions, and nothing is stored.
  - `backend/AGENTS.md`: "Who drafted a protocol field, over the whole history → `protocol_history.ai_drafts`; who last wrote it → `last_writes`. The Word file is made only by `protocol_word_service`; `docx` is imported only by `exports/protocol/docx_file.py`, which cleans every string."
  - `frontend-ux` §10: the bar's controls and widths with Export, and when More actions goes. Stage 1 design: one note at "Copy for PROSPERO and Export .md stay" with a link to the spec.
- [ ] **Step 4: Run every gate**

```bash
cd "$WT" && npm run typecheck && npm run lint && npm run test:run && npm run build && npm run deadcode && npm run deadcode:production
cd "$WT/backend" && uv run ruff check . && uv run ruff format --check . && uv lock --check && uv run pytest tests/unit -q
uv run pytest tests/integration -q -k "protocol or overview or strategy or trace_privacy or reporting"
uv run alembic heads && uv run alembic check
uv run python ../scripts/vulture_baseline.py --baseline .vulture_baseline --exec
{ uv run mypy app --ignore-missing-imports || true; } | uv run python ../scripts/mypy_baseline.py --baseline .mypy_baseline
cd "$WT" && for c in protocol_boundary scope_guards layered_arch api_response_envelope response_descriptions file_size retired_symbols copy_keys ui_primitives button_scale frontend_data_path react_query_keys; do
  uv --directory backend run python "../scripts/fitness/check_$c.py" || echo "FAILED $c"; done
bash scripts/docs/check-frontmatter.sh
npm run generate:api-types && git diff --exit-code frontend/types/api
grep -rniE "\b(approved|validated|locked)\b" frontend/lib/copy/protocol*.ts backend/app/services/protocol_word_content.py
grep -rn "import docx\|from docx" backend/app | grep -v exports/protocol/docx_file.py
git diff --stat origin/dev...HEAD -- backend/alembic frontend/components/layout frontend/components/articles/ImportMenu.tsx frontend/lib/reporting backend/app/services/reporting_methods_service.py
```

  Expected: green, one head, no baseline grew, and the last three commands print nothing. **Commit** `test(protocol): Word and the Export menu in the browser; the roadmap says what shipped`. The PR body carries the next section.

## For the promotion and the live check

- No migration, no new variable, no worker change. The API image is rebuilt because the lock changed; `python-docx` was already in it through docling. The page may go live before the API: Word appears once the API answers `word`.
- `final` before this one brings a migration whose rollback loses the marks. This slice adds nothing to that; rolling back `word` alone is safe.
- Live check, on a test project of the owner's: draft from an idea, edit one field, save, mark as final, change a criterion, record an amendment without a reason, download as a manager and as a reviewer, and **open the file in Word itself**: no repair message; the edited field in list 2 with the model and date; one amendment row with "Reason not given". Then an outsider's request answers 403, and the log line has no text.

## Spec → tests

| Must be shown (4.7, 4.8, 6, 8) | Test |
|---|---|
| The order, title and status line; "Not yet decided"; empty registration left out | Task 1 `test_the_order_of_the_headings`, `test_the_status_line`, `test_an_empty_protocol_field_says_so`, `test_an_empty_registration_field_is_left_out` |
| Both AI lists with model and date, from the whole history; the agent line; the strategy | Task 2 `test_the_search_strategy`, `test_who_drafted`, `test_the_two_lists_with_model_and_date`, `test_a_pasted_text_an_agent_and_a_missing_model`, `test_drafted_then_edited_through_the_real_writes` |
| Amendments with number, date, field, before, after, reason, screening | Task 3 `test_the_seven_columns_and_the_words`, `test_the_table_after_real_marks` |
| Changes between the start of screening and the first mark | Task 3 `test_where_the_first_rows_start`, `test_screening_began_before_the_first_mark` |
| Hostile text cannot break the file; a valid document | Task 1 `test_hostile_text_is_only_text`, `test_every_part_of_the_file_is_well_formed`; Task 6 step 2 |
| Saved state, with the unsaved warning | Task 1 `test_the_file_holds_the_saved_state`; Task 4; Task 6 e2e 2 |
| Preparing; failed with a retry; empty not offered | Task 4; Task 6 e2e 3; Task 1 `test_an_empty_protocol_is_refused` |
| A member downloads, an outsider does not | Task 1 `test_every_member_downloads`, `test_an_outsider_and_a_missing_project_are_one_answer`; Task 6 e2e 4 |
| One Export menu; Reports' Methods text unchanged | Task 4; the last gate of Task 6 |
| Previous API and old tab | Task 4 'the previous API'; Task 6 e2e 5 |
| 360 px, 44 px, keyboard, dark, axe | Task 6 e2e 1 and 6 |

## Not verified while planning (nothing was run)

- `final`'s interfaces: read from its plan. Task 1 starts by checking them. That lxml refuses exactly what `clean` removes: `test_hostile_text_is_only_text` decides. That Word opens the file without a repair message: the tests read it with python-docx and an XML parser only.
- That the bar has room for one more icon at 320 px beside the final mark button, More actions and Save. If `barFaults` finds an overlap, `final`'s mark button folds into More actions below 24rem, as Connect and Versions do; Export does not fold.
- That the scope-guard gate accepts `snapshots(project_id, numbers)` as a read of its own. If it calls it a second copy of `owned_protocol_version`'s predicate, both go through one repository query.
