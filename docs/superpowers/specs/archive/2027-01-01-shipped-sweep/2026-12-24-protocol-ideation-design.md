---
status: shipped
last_reviewed: 2026-12-24
owner: '@raphaelfh'
shipped_on: 2026-12-26
---

# From a raw idea to a consolidated protocol — design

> **Archived: historical record, not the current state.** Shipped in #1153, #1155, #1157, #1160, #1162, #1166, #1169 and #1172.

> **Status:** Approved 2026-12-24 (owner), ceiling prod. Builds on the
> [stage 1 design](2026-12-22-planning-protocol-design.md), whose rulings stand,
> and on ADRs [0023](../../../../adr/0023-review-protocol.md),
> [0027](../../../../adr/0027-protocol-versions.md) and
> [0028](../../../../adr/0028-protocol-draft-key.md).
> Clickable throwaway prototype (private to the owner):
> <https://claude.ai/artifact/5Wa6x2mj2V1ftHKpfLvR2p>. It fixes the intent and the
> flow, not pixels; this document wins where they differ.

Marks: **[owner]** the owner decided it; **[call]** the author's decision, open
to correction.

## 1. Intent

A researcher with only a vague idea gets, with few obstacles, to a consolidated,
versioned protocol, whose structured data the search and screening modules read
through one documented interface **[owner]**.

What stops that today: a new project lands on Articles; a vague idea gets one
guess that cannot be taken back; the draft leaves the methods blank; nothing says
that the protocol is ready; other modules read raw columns of `projects`.

## 2. Goals, non-goals, anti-goals

**Goals**

1. A project starts from the idea, and lands on the protocol.
2. A vague idea is turned into a question by choosing, not by guessing.
3. The methods never start from a blank box, with or without AI.
4. The team can mark the protocol as final, and explain what changes later.
5. The protocol leaves prumo as a Word file a supervisor can comment on.
6. Search and screening read one interface; nobody else reads the columns.

**Non-goals:** Word/PDF import (deferred **[owner]**; pasting works); a
rapid/full mode; PRISMA-P checklist export; quality scores for a question; an AI
verdict on novelty; a search inside the protocol; an in-app chat; comments;
"open points" beside fields; frameworks beyond the ones in 4.6.

**Anti-goals** (it fails if any is true)

- A clear question has to pass an extra screen.
- prumo says that no review exists, or that somebody checked, verified or
  approved something.
- "Final" locks a field or blocks a module.
- Text a person wrote is replaced or lost.
- A second copy of a fact that can go stale.

**Roles.** A manager edits, drafts, sets criteria, marks as final, records an
amendment and withdraws. Every member reads, sees the final label and downloads
the Word file. An outsider gets the answer the project routes give today.

## 3. Approaches

| | Approach | Trades off |
|---|---|---|
| **A** | **One button; prumo asks back only when the idea is vague** | One more short AI call |
| B | Draft first, show doubts beside the fields | The wrong guess has already filled everything |
| C | A guided path, one screen per step | More clicks, a second surface over the same data |

**A was chosen [owner]** after the prototype. Seven expert lenses rejected C. An
adversarial pass replaced a second "help me" button by the single button, added
the starting texts, and replaced a "1.0" label, which collided with the version
numbers, by "Final" and "Amendment".

## 4. The experience

### 4.1 New project (slice `start`)

The dialog asks one thing: **What do you want to find out?** ("A rough idea is
enough. You can also paste a protocol."). It is the same dialog from the
dashboard and from the sidebar.

- **Draft my protocol** (primary): creates the project, opens Protocol and starts
  the request at once, with no second click. The line "Your text goes to the AI
  service that writes the draft." stays under the box.
- **Fill it in myself**: creates it and opens the document with the text as the
  review question, as an unsaved edit, as that button does today.
- **I already have records**: asks only for a name and lands on Articles.

The name is the first line of the text, cut at a word to at most 80 characters;
shorter than three characters, it is "Untitled review". It can be changed in
Configuration, as today. The description leaves the dialog and stays in
Configuration. The start box stays for a project whose protocol is empty.

If the request cannot start (no engine, limit reached, no worker, offline) the
project exists and the start box shows the text and today's reason. If creation
fails the dialog stays open with the text. Until the request is accepted the text
lives in the open tab only, with today's warning before leaving.

**Without AI.** A pasted text over 4,000 characters is a dead end today. **Fill
it in myself** then opens the document and keeps the text on the page, in the
existing "your text is kept" notice with Copy; nothing is cut. Each review type
is explained by one plain line in the type field.

Creation keeps using the existing database function. No new direct write from the
browser is added; every other write of this design goes through the API.

### 4.2 Which of these do you mean? (slices `ask` and `again`)

**The question step (`ask`).** For a text under 1,000 characters (today's limit
between an idea and a pasted protocol) the draft first asks the AI, in at most 30
seconds, if the text is already an answerable question. It is the first step of
the same draft, so everything a draft promises holds: the person can leave or
reload the page, a double click pays once, and only the author sees the text. It
runs only while the protocol is empty; if it is no longer empty when the answer
comes, the draft goes on from the person's words.

- **Clear:** the draft goes on by itself. The person sees no extra screen.
- **Vague:** the draft ends with two or three candidate questions, shown in the
  start box. Each has the question, the review type in plain words, "Choose this
  if you want to know…", what it assumes, links to look for existing reviews
  (4.4) and **Draft from this question**. Below them: **Draft from my own words**
  and **Change my idea**, which puts the text back in the box.
- **Failed, too slow, unusable, or the limit of question calls reached:** the
  draft goes on from the person's words. It is never a dead end.

A draft from a candidate reads the idea and the chosen question, and proposes the
chosen type. The text sent stays an idea, whatever its length with the question.
Candidates carry no claim about the literature and no score. They survive a
reload and stay until the author starts another draft or the protocol is saved.
If somebody's save ends them, the author gets the idea back in the "your text is
kept" notice, for the seven days a draft that gave nothing has. If the author
opened the document meanwhile, the notice above it says that questions are
waiting and opens them. If the draft from a choice is refused or fails, the same
candidates come back and nothing is asked again. Another manager sees only that
the project has no draft running.

**Try another question (`again`)** is a link under the review question. It is
offered to the author of the last idea draft that wrote something, while the
review question is still as that draft wrote it, the protocol is not final and
screening has not begun. It shows the kept idea, editable and still under 1,000
characters, with **Suggest questions**, which gives two or three candidates and
never starts a draft by itself. If it fails, or no question call is left, it says
so and offers **Draft from my own words**, and a retry when that helps. Nothing in the protocol
changes until one of the two draft buttons is used.

That draft may then replace text, under these rules:

- Only fields that an idea draft can fill, last written by an idea draft and not
  changed since the new draft started. Pasted text that a draft moved, text from
  a connected agent and text a person wrote or edited are never touched.
- Such a field that gets nothing new is emptied, so no criterion of the old
  question stays. If the whole reply is empty, unusable or failed, nothing
  changes.
- Marks are per field: a list with one item edited by a person is the person's.
  After the draft, a notice names each field kept for that reason, with a link:
  "Kept because you or a colleague changed it. Check it against the new question." This includes
  the review type.
- It is one version, so it can be restored. Every condition of the offer is
  checked at the start and again at the write; if one no longer holds, it writes
  nothing and says why.
- Every other draft fills empty fields only, as today, also from an idea and also
  over a colleague's draft.

### 4.3 Starting texts (slice `texts`)

Study selection, data extraction, risk of bias, synthesis and databases have
**Insert a starting text**: a menu of fixed sentences, chosen by review type,
with no AI. Choosing one puts it in the field, at the end if the field has text;
it is an ordinary unsaved edit. The field's own text is always the person's.

With the review type not chosen, or Other, the menu shows the options that do not
depend on it. The line "Choose the review type to see more" stands only in the
fields where a type adds options (risk of bias, synthesis, databases), so not in
Study selection and Data extraction. An insertion that would pass the field's
limit is refused with that reason.

Shortcuts of rapid reviews are options of the same menu, named "Shortcut: …".
Their text always ends with "Limit: …" (Garritty et al., BMJ 2024;384:e076335;
Nussbaumer-Streit et al. 2023, https://doi.org/10.1136/bmjebm-2022-112185).
None is preselected. They change text only, never the settings of screening. The
two-database shortcut adds its databases to Databases and writes its sentence,
with the limit, to Other sources.

| Field | Options |
|---|---|
| Study selection | Two reviewers · Shortcut: one reviewer after a shared sample of at least 20% |
| Data extraction | Two reviewers · Shortcut: one extracts, one checks |
| Risk of bias | by type: RoB 2 and ROBINS-I (intervention), PROBAST+AI (prediction), QUIPS (prognostic), QUADAS-3 and QUADAS-2 (diagnostic), JBI checklist (qualitative), not planned (scoping) |
| Synthesis | by type: pool if comparable, else describe · describe only · map (scoping) · thematic (qualitative) |
| Databases | a set by type, inserted as items · Shortcut: two databases |

### 4.4 Has it been reviewed already? (slice `frames`)

The existing field **Similar reviews** (`check_similar`) moves out of "More
details", with links under it. The terms are built from the condition and the
keywords (from the candidate, on a candidate) and are visible.

- With the terms in the link: PubMed (systematic-review filter), ED-Reviews (the
  successor of Epistemonikos.org, beta), and OSF for a scoping review. OSF gets
  one phrase, the condition or the first keyword: its search is not Boolean.
- Copy the terms, then open the search page: PROSPERO, Cochrane Library.

**Add today's check** inserts the date and the terms, and leaves "Where I looked"
and "What I found" for the person. prumo never fills those. The link templates
live in one file, which the candidates of 4.2 use too. When the search module
offers its preview, it replaces the links here; this slice does not wait for it.

**Planned use of AI** (slice `texts`) is one new optional field in Methods:
"Which steps will use AI, with which tool, and who checks it?". What drafted the protocol is not
written there: the Word file states it from the records (4.7). No AI draft fills
this field, also not from a pasted protocol.

### 4.5 What is left (slice `frames`)

The count in the header, the outline, the sidebar and the Overview speak of the
protocol alone. The seven registration fields are shown apart, as "7 to
register", and never as something missing. Search strategy and review type join
the needed fields. The server decides what is needed; the page and the Overview
ask the one function that exists for it, which now also knows the type and
whether somebody chose it.

**A review type nobody chose is missing.** New projects start with none ("Choose
the review type"). An older project whose stored value is one of the two old
defaults and that no version ever changed shows its value with "Nobody has
confirmed this yet" and **Confirm**, which records a version naming the type,
unless somebody chose or changed it meanwhile. No old row is rewritten.

### 4.6 Review types (slice `frames`)

- New type **Scoping review**, also on the board and in the draft's prompt:
  Population, Concept, Context, in the slots
  `population`, `index_models`, `setting_and_intended_use`. The other three slots
  wait under "More details". Outcomes, risk of bias and certainty are not needed.
  Copy for PROSPERO says that PROSPERO does not accept scoping reviews and names
  OSF.
- Diagnostic: `condition_studied` reads **Target condition**.
- Labels in the AI context follow the new type in the same slice. For every
  existing type the text sent to extraction and screening stays byte-identical.

### 4.7 Final, amendments (slice `final`) and Word (slice `word`)

**Mark as final** is in the header once the protocol is saved. One dialog lists
the open fields of the protocol, each with **Go to field**, and the registration
fields folded; it says "You can keep editing. Later changes are listed as
amendments." The button reads "Mark as final" or "Mark as final with N open".

- The header then shows **Final · v14 · 24 Dec 2026**; after later saves, "N
  changes since".
- **Record amendment** shows each changed field, before and now, and asks "Why did
  the plan change?" (optional; exported as "Reason not given"). The label becomes
  **Amendment 1 · v17**.
- Changes to registration fields and to the switch that sends the protocol to the
  AI are versions, never amendments.
- Two people at once: the request names the version and the last mark the person
  saw, and is refused if either is no longer the latest.
- If screening had begun, the first mark and each amendment say so.
- **Withdraw** takes the final mark back while there is no amendment and
  screening has not begun. The withdrawal is recorded.
- The words "approved", "validated" and "locked" are never used.

**Download Word** works at any time for every member, from the saved state (with
unsaved edits it says so first). Order of PRISMA-P: title and status line,
rationale, question, existing reviews, eligibility table, sources and strategy,
the methods, planned use of AI, amendments, registration. An empty protocol field
prints "Not yet decided"; an empty registration field is left out. A line built
from the whole version history gives two lists, "drafted by AI" and "drafted by
AI, then edited by a person", with model and date, and says which fields came
from a connected agent, whose model is not recorded. The amendments table has
number, date, field, before, after, reason and whether screening had begun. If
screening began before the first mark, it starts with the changes made since
then. Word, Copy for
PROSPERO and Export .md sit in one **Export** menu, which replaces their items in
"More actions". The Methods text of Reports keeps its own rule and does not change.

### 4.8 States

| Where | States that must exist |
|---|---|
| New project | empty text; creating; creation failed; engine missing, limit reached, no worker or offline after creation; name too short in "I already have records" |
| Candidates | reading; two or three; went on to the draft; reloaded in each of these; document opened meanwhile; protocol saved by another person or an agent; start from a choice refused, failed or gave nothing; seen by another manager |
| Try another question | offered; not offered (not the author, edited, final, screening begun); suggesting; suggestion failed; no question call left, with the time; fields kept; nothing written, with the reason |
| Starting texts | empty field; field with text; type not chosen; over the limit; clash on save as for any edit |
| Existing reviews | no terms yet; copy failed |
| Final | loading; failed to load; never saved; none; final; changes since; amendment; withdrawn; screening begun; someone saved or marked meanwhile (refused, page refreshed); unsaved edits (the dialog says the mark covers the saved text and lists its open fields); write failed; read-only member sees the label and no button |
| Word | preparing; failed with retry; unsaved edits; empty protocol (not offered) |
| Every request | not signed in, not a member, not found: as the project routes answer today |
| Every screen | 360 px without sideways scroll, 44 px targets, keyboard alone, light and dark, axe clean |

## 5. The interface for other modules (slice `facts`)

`app/services/protocol_facts_service.py`, `protocol_facts(db, project_id,
at=None) -> ProtocolFacts`; the same over `GET /api/v1/projects/{id}/protocol/facts`
(member guard, `?version=<n>|final`). Read-only, frozen. By default it returns
the live text.

- `version` (null before the first change), `revision`, `final`
  (`{version, date, amendment, changed_since}` or null; null until slice
  `final`), `review_type` (null when nobody chose it), `title`, `question`,
  `condition`, `keywords[]`
- `elements[]`: `key`, `label` by review type, `description`, `include[]`,
  `exclude[]`; `general`: `include[]`, `exclude[]`, `notes`. Order is the
  document's.
- `study_designs[]`, `date_restrictions`, `search_dates`, `languages` (free text,
  as stored), `databases[]`, `strategy`, `other_sources`
- `criteria_hash`, `has_criteria`

A criterion is `{id, text}`. The id is a hash of include or exclude plus the
normalised text (zero-width spaces, soft hyphens and BOMs dropped, Unicode
composed, trimmed, inner spaces collapsed, case ignored), without the element: a move keeps it, a rewording makes a new one, the
same text in two elements shares it. `criteria_hash` is a hash of the sorted
unique ids: a move or a new description leaves it alone, and `revision` covers
those. Both carry the number of the rule that made them. An empty protocol gives
empty lists and nulls, never an error; an unknown version, or `final` with no
mark, is not found. `?version=final` arrives with slice `final`. The schema says
which stored field feeds each fact.

`set_criteria(db, project_id, criteria, *, user_id)`, where `criteria` is the
validated body of include and exclude lists, and its route
(`POST …/protocol/criteria`, manager guard) write general criteria through
`versioned_write` and return fresh facts. It is refused when the protocol already
has criteria. The screening module calls it; it gets no page of its own here.

A fitness check, `scripts/fitness/check_protocol_boundary.py`, fails when backend
code outside the named protocol modules reads the protocol columns of `projects`.
The raw snapshot of a project counts as such a read. The present readers
(screening, setup readiness, project read, prompt context) start on a list with
reasons that can only shrink; the screening session removes its own.
`project_overview_service.py` moves in this slice. The
frontend's project lists read the name and the type directly today; they are
outside this check.

Agreed with the two sibling sessions on 2026-12-24. The search module owns runs,
counts, per-database text and the preview of existing reviews, and writes no
protocol field.

## 6. Rules for the build

- **Question step.** Runs in the worker, inside the draft job, with its own prompt
  and a 30-second limit that is part of the job's present 300 seconds; no second
  table and no exception to "AI runs in Celery". A draft gets a new ending,
  "asked", which holds the candidates; its author reads them and the text as they
  read the text of a draft that gave nothing.
- **A start says what it is**, and the draft row keeps it: ask first, draft
  without asking, or suggest only; and whether it may replace. A start that does
  not say (an old tab, a row stored by the previous API) drafts at once, as today.
  A chosen candidate names the draft it came from, which must be the caller's, in
  the project and ended "asked"; own words name none. The page's request id is one
  per text, kind and choice.
- **Limits.** On the drafts key a person has 20 question steps in any 24 hours,
  apart from the 10 drafts **[owner]**. Uses are counted where the draft uses are,
  one row per draft and kind, and each count reads its own kind. A start with no
  draft left is refused as today, before any question. A start that ends "asked"
  gives its draft use back and keeps the question use; a suggestion takes no draft
  use, however it ends, and with no question use left it is refused before any
  call. Deleting a project gives none back. The person's own key is not counted.
  ADR 0028 is amended.
- **Trace (constitution §IX).** The draft row keeps both calls: candidates, prompt
  versions, engine, usage, and the choice. The text is untrusted, fenced, never
  logged; the output is schema-valid only.
- **Replacing** (4.2) needs a start made from "Try another question"; which fields
  it may touch is decided under the project lock, against the versions at that
  moment, never from what the page sent.
- **Confirm** (4.5) and the marks need what `versioned_write` does not do, as it
  records nothing without a change. The version module gains, in `frames`, a
  function that records the review type as chosen with the text unchanged, and, in
  `final`, one that records the starting point or an outside change alone.
- **Marks.** One insert-only table: project, kind (final, amendment, withdrawn),
  number, version, reason, author, whether screening had begun, open fields,
  time. A project with no version gets its starting point first, and a live row
  ahead of its version is recorded first.
- "Changes since" compares the marked version with the live row over every field
  outside Registration and the AI switch, study designs included.
- **New tables** follow the house rules: RLS with no client access, revoke,
  privilege manifest, named guard in the query. Check the Alembic head on
  `origin/dev` before creating and before merging.
- **Releases.** One push starts both deploys, and the page is live minutes before
  the API; old tabs outlive both. So in every slice the page shows a new control,
  or sends a new field or value, only when the API's own read (protocol read or
  draft state) carries the key that announces it.
- Creating a project sends the review type as an explicit null (slice `frames`);
  leaving it out stores "other".
- Today a details write or an MCP write erases every metadata key it leaves out.
  From slice `texts` a key left out is kept, for every key, and an explicit empty
  value clears it; the review stage is also merged phase by phase, and a phase is
  cleared by `not_started`. The tool's description says so.
- `python-docx` becomes a declared dependency (it is only transitive today).
- Agents never call a real model: stubs and fixtures.
- Replaced code, copy keys and tests go in the same PR. ROADMAP, `backend/AGENTS.md`,
  `frontend-ux`, ADRs and the stage 1 design's status notes change with the slice
  that makes them untrue; ROADMAP changes in the last slice, once for the theme. A new
  ownership guard is listed in `backend/AGENTS.md`.
- The enum value for scoping cannot be taken back by a downgrade; the migration
  says so and the roundtrip test allows it.

## 7. Order of delivery

Each is its own PR and safe in production alone.

`facts,start | frames | ask,texts | again | final | word`

Slices of one wave share no hand-written file (`texts` leaves the draft's prompt
alone). New copy goes in a file of its own
per slice where one can be made. Generated API types are regenerated when a slice
is updated on `dev`. Migrations: `frames` (enum), `ask` (drafts, uses), `final`
(marks). A slice is several tasks; no brief passes about 300 lines.

## 8. How we know it works

| Slice | Must be shown by a test |
|---|---|
| facts | Every field from a full, an empty and a legacy-shaped protocol; `?version=`, unknown version; member reads, outsider does not; id survives a move, a case and a spacing change, and changes on a rewording; hash rule; order kept; `review_type` null when nobody chose; `set_criteria` makes one version, refuses a reviewer and existing criteria; the fitness check fails on a new outside reader; Overview shows what it showed |
| start | Idea to a running draft in one submit, from both entry points; by hand; with records to Articles; no description asked; the AI line is there; name rule (long, short, several lines, emoji); creation failure keeps the text; each refusal after creation shows the text and reason; long paste without engine loses nothing; start box still there for an empty protocol; one line per review type |
| frames | Scoping shows three slots and the others under "More details", on page and board, needs neither outcomes nor risk of bias; PROSPERO copy explains; Target condition; count excludes registration in all four places; type not chosen and missing strategy count; Confirm records one version, also when two people confirm at once; a new project stores no type; prompt bytes unchanged for each existing type; Similar reviews in view; link templates, encoding and terms; OSF for scoping only; the check line claims nothing |
| ask | 1,000 characters or more asks nothing; clear goes on to the draft; vague ends with two or three; failure, time limit and used-up limit go on; a protocol with text is never asked, also when it got text meanwhile; a start that does not say it can ask is never asked; reload in each state; a colleague's draft, a colleague's save and an agent's write leave the author the idea; a refused or failed draft from a choice brings the candidates back; double submit pays once; idea and choice reach the prompt and the idea rules hold; own words; change my idea; no score and no claim; another manager and an outsider see no text; both limits counted apart, per person, given back as ruled, own key free; hostile text gives only schema-valid candidates; nothing of the text in logs; trace of both calls |
| texts | Options by type and with none; nothing preselected; insert into empty and filled field; over the limit; every shortcut names its limit; screening settings unchanged; planned use of AI saves, exports, and survives an MCP write; every left-out key survives, an empty one clears; the page works without the new key |
| again | Offered and not offered, each condition; suggestions never start a draft; own words after a failed suggestion are not asked again; the 21st suggestion calls nothing; a failed one costs no draft; an ordinary idea draft over a colleague's replaces nothing; replaces idea-draft text only; pasted, agent and edited text stay; stale AI criteria go; empty or failed reply changes nothing; an edited question and a screening start meanwhile write nothing; one version, restorable; kept fields named |
| final | Mark, amend, withdraw and each refusal; reviewer refused; two managers at once; unsaved edits; open fields listed with links; header text and count of changes; "Reason not given"; first mark after screening began; study design change is listed, registration and the AI switch are not; insert-only in the database; facts carry it, `?version=final`; "Try another question" stops, also for a draft already running; no "approved", "validated" or "locked" in the copy |
| word | Order, gaps, amendments, changes between screening start and first mark, both AI lists, agent line; hostile text cannot break the file; opens as a valid document; saved state with the unsaved warning; empty not offered; retry; member downloads, outsider does not; one Export menu |
| each with a page | 360 px without sideways scroll, 44 px, keyboard alone, dark, axe; against the previous API nothing new is offered, and drafting and saving still work |

## 9. Left to the builder

Table and column names, exact copy of the starting texts within the rules above,
the prompt of the question step, how the Word file is styled, and file layout.
