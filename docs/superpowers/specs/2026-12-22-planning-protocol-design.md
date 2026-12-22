---
status: draft
last_reviewed: 2026-12-22
owner: '@raphaelfh'
---

# Planning & Protocol, stage 1: the protocol as a living document — design

> **Status:** Draft, awaiting the owner's approval · Owner: @raphaelfh
> Builds on [ADR 0023](../../adr/0023-review-protocol.md) (what the AI reads),
> [ADR 0025](../../adr/0025-fields-show-their-boundary-at-rest.md),
> [ADR 0026](../../adr/0026-sectioned-pages-are-one-column-on-a-phone.md) and
> [`frontend-ux`](../../../.agents/skills/frontend-ux/SKILL.md).
> Clickable throwaway prototype (private to the owner):
> <https://claude.ai/artifact/AX69WW2aevt7EDJ1Qt47A7>, tab **B**. It fixes the
> intent and the behaviour, not pixels; this document wins where they differ.

Marks used below: **[owner]** the owner decided it; **[call]** the author's
decision, open to correction.

## 1. Intent

Starting a systematic review is where researchers lose the most time: a blank
page, the same facts typed in several places, and no idea of what is still
missing. prumo should remove as many of those obstacles as it can, for a quick
review and for one done to Cochrane standard alike **[owner]**.

Stage 1 turns the Protocol tab into one page that reads as a protocol and is
edited in place. A researcher writes a question, gets a draft, changes what is
wrong and moves on.

**Success:** from a new project, a manager with a question in mind reaches a
readable protocol without opening a second screen, always sees what is
missing, and can tell what changed, when and by whom.

## 2. Where this sits

Agreed order **[owner]**: (1) this document; (2) preliminary search;
(3) import of Word and PDF protocols; (4) rapid mode, with recognised shortcuts
that are declared; (5) AI-use disclosure in Reporting. The MCP connection moved
into stage 1 once versions made its writes reversible. An in-app chat is
deferred **[owner]**. Each later stage gets its own design.

## 3. Goals, non-goals, anti-goals

**Goals**

1. One start box accepts a question, an idea or a pasted protocol.
2. An AI draft fills the protocol directly, with no approval step **[owner]**.
3. One page shows and edits the whole protocol; a board shows the same criteria
   by PICO element **[owner]**.
4. The outline always says what is missing.
5. Every save is a version that can be compared and restored.
6. Connecting Claude takes one short dialog opened from the protocol.

**Non-goals:** preliminary search, file import, rapid mode, re-screen flags,
ambiguity warnings, comments, a rich-text editor, live co-editing, any change to
what extraction or screening prompts contain.

**Anti-goals** (it fails if any is true, even if it works)

- A second copy of a fact. Text and fields must not be able to disagree.
- A confirmation the researcher will click without reading.
- The AI replacing something a person wrote.
- History that says a person approved text they were only shown.
- A criterion whose meaning flips by accident.

## 4. What exists today

- `ProjectProtocol.tsx` has six tabs: Overview, Eligibility, Searches, Methods,
  Timeline, Team & admin. **Two separate saves** live on it: `PicotsPane` saves
  the PICOTS slots, eligibility and study design through
  `PUT /projects/{id}/ai-context`; `useProjectSettings` saves the rest through
  `PATCH /projects/{id}/details`.
- Data sits on `projects`: `picots_config_ai_review` (six slots, each
  `{description, inclusion[], exclusion[]}`), `eligibility_criteria`,
  `study_design`, `protocol_metadata` (bounded by `ProtocolMetadata`),
  `review_title`, `review_rationale`, `condition_studied`, `review_keywords`,
  `review_context`, `search_strategy`, `review_type`.
- `protocol_revision` is a counter. It moves only for PICOTS, eligibility, study
  design, review type and the "send to AI" switch, and **AI runs and calibration
  are keyed by it**. It keeps no text.
- `REGISTRATION_FIELDS` (`project_registration.py`) is the server's list of what
  a registration needs; the Overview card counts it.
- Between them, the MCP tools `set_review_question` (PICOTS, the switch) and
  `update_project_details` (the rest) already write every protocol field. Sign-in for claude.ai works in production. Edit access is
  a box that is unticked by default on the consent page.
- Managers edit; every member reads.

## 5. Approaches

| | Approach | Trades off |
|---|---|---|
| A | Keep the six tabs; add a start box, versions and missing counts | Quickest; still a form, and the document exists only as an export |
| **B** | **One page that reads as the protocol; each passage is its field** | Replaces the Protocol screen; document and fields cannot drift |
| C | A question-by-question assistant, then the form | Kind to beginners; two screens to maintain and slow for experts |

**B was chosen [owner]** after using a prototype of all three, with the PICO
board as a second view **[owner]**. From C it keeps the plain question shown in
an empty field **[call]**.

A free rich-text protocol with AI extracting the fields was rejected: text and
fields drift apart, and each new extraction overwrites human edits.

## 6. The experience

### 6.1 Navigation

The rail gains a nested group, **Planning & Protocol** **[owner]**, holding
**Protocol** and **Criteria board**. Both open the same tab
(`?tab=protocol`, `&view=board`). The group is always open, not an accordion
**[call]**. Stage 2 adds **Preliminary search** there; nothing is listed before
it works. `G P` still opens Protocol. Old `?section=` links open the page at the
matching heading.

### 6.2 Starting

Shown to a manager while the protocol has no content (every field below empty).
Everyone else sees the empty document.

```
What do you want to find out?
Write a question, an idea, or paste a protocol you already have.
[                                                              ]
Fill it in myself                            [Draft my protocol]
```

Two example questions sit under it. **Fill it in myself** opens the document
with whatever was typed as the review question. The new-project landing and the
Overview next action link here while the protocol is empty.

### 6.3 The draft

- The AI fills only empty fields, in one go. There is no accept step. For a
  PICOTS slot the description, the Include list and the Exclude list are three
  separate fields; a list holding one item is not empty. Review type counts as
  empty until a person or an AI has set it in some version. Yes/no fields are
  never drafted **[call]**.
- **From a question or an idea** it drafts: title, review question, condition,
  keywords, review type, the PICOTS descriptions and criteria, and study designs.
  It writes no rationale, no method and no fact about the literature or the team,
  because it would be inventing them **[call]**.
- **From a pasted protocol** it moves what the text says into the matching
  fields, as close to the original wording as the field allows, methods and
  registration included. What the text does not say stays empty.
- A field filled by an AI carries a small **AI draft** mark, one per field as
  defined above. It goes when a person changes that field.
- While it runs, the page says so and stays usable; leaving does not cancel it.
  If someone fills a field meanwhile, theirs stays.
- It runs on the project's AI engine. With none set up, the button is replaced by
  a line that says so, with links to set one up, to connect Claude and to start
  by hand.
- A failed draft keeps the typed text and offers another try.
- The box takes up to 60,000 characters, about a 20-page protocol. Longer text is
  refused with that limit stated, never cut silently **[call]**.

### 6.4 The document

```
Outline              Machine-learning models versus LACE…        v3
✓ Question           Research question
✓ Eligibility        In adults with heart failure, do…
○ Searches  2 left   Eligibility
○ Methods   2 left   [Population]  Adults discharged after…
○ Registration          Include  Aged 18 or older             ×
                        Exclude  Paediatric heart disease     ×
```

Every passage is its own field, edited where it is read, with the boundary rules
of ADR 0025: plain text at rest would break them, so a field shows a quiet
boundary and an empty one shows its question and a clear boundary **[call]**.
An empty field reads as a question ("Who is studied?").

| Section | Fields |
|---|---|
| Research question | title, review question, review type, condition, rationale, keywords, similar reviews, original-language title, living review |
| Eligibility | the six PICOTS slots with criteria, general criteria, study designs, context, date restrictions, additional outcomes, notes |
| Searches | databases, dates, languages, other sources, unpublished studies, strategy, link |
| Methods | selection, extraction, risk of bias, synthesis, subgroups, reporting bias, certainty |
| Registration | stage and dates, status, publication plans, contact, affiliation, funding, conflicts, country, registration id, protocol link, other details |

Nothing stored today loses its place. Rarely used fields sit behind "More
details" at the end of each section when empty **[call]**. The "send to AI"
switch and its preview stay, at the end of Eligibility.

**Copy for PROSPERO** and **Export .md** stay.

### 6.5 What is missing

The outline marks each section done or shows how many needed fields are left;
the header shows the total. Clicking goes to the first one. "Needed" is one
server list, extended from `REGISTRATION_FIELDS` with title, condition,
rationale, at least three keywords, the descriptions of the population, index
and outcomes slots, study designs (one or more) and the risk-of-bias plan
**[call]**. The comparator is asked for, not needed. The
Overview card uses the same list. Missing fields never block anything.

### 6.6 The board

Columns: Population, Index, Comparator, Outcomes, Timing, Setting, General (the
project-wide criteria). Labels follow the review type, as they do today. Each
column has **Include** and **Exclude**.

- Drag a criterion, or use its **Move to…** menu, to another column. The menu
  also serves touch and keyboard.
- A move never changes Include into Exclude or back.
- Add, edit and remove work as in the document.
- On a phone the columns scroll sideways.

Population, Index, Comparator and Outcomes each have a quiet colour; Timing,
Setting and General stay grey. The colour marks the label only, always with its
name, and is the same in the document, the board and the screening criteria list
**[call]**.

### 6.7 Saving and versions

- **One save for the whole page.** It replaces both current ones. **Save** opens
  a short summary of what changed and an optional "What changed?" line.
- Each save, AI draft, agent write and restore makes one version: number, author,
  date, origin, optional note, full content.
- **Versions** lists them, newest first, shows what each changed, and restores
  one. A restore is a new version; nothing is ever deleted.
- Origin is worded as what happened: "Drafted with AI", "Written by an AI agent
  (Claude)", "Edited". Never "approved".
- Consecutive writes by one agent within ten minutes are shown as one entry that
  opens to the individual ones **[call]**.
- Once screening has begun, the list shows where, and Reporting → Methods says
  how many times eligibility changed after that and when. When screening has
  begun and a save changes or removes an exclusion, the summary adds: "Decisions
  already made keep the reason as it was worded." It gives no count, because a
  count would reveal other reviewers' work.
- If someone else saved first, the page compares three things field by field: the
  version it loaded, the current one and its own edits. Only a field changed on
  both sides clashes; the page names it and offers the current **Load latest** and
  **Keep mine**. Everything else is merged. A list (one slot's Include, keywords,
  databases) is one field **[call]**.
- Leaving with unsaved edits asks first, as today.

Everyone on the project reads versions. Managers save and restore.

### 6.8 Connect my Claude

A button in the protocol header opens a dialog:

1. Copy the prumo address.
2. Add it in Claude: Settings, Connectors, Add custom connector. Sign in to
   prumo and tick **Edit project setup**. On a Team or Enterprise plan an owner
   adds it first.
3. **Check the connection.** It reads the user's own connections: connected with
   editing, connected read-only (says how to fix it), or not found yet.
4. A ready first request naming this project, with a copy button.

Other clients link to Settings → Integrations. Once connected with editing the
button reads "Claude connected". The dialog says that what Claude writes becomes
a version.

## 7. Rules for the build

- **What a version holds:** every field in the 6.4 table plus the "send to AI"
  switch. Project name and description are not protocol and are left out.
- **Preconditions.** The page saves against the version number it loaded. The MCP
  tools keep their present `expected_revision` and `expected` contracts, so
  connected agents do not break; their results add the new version number.
- **Restore** writes the old content as a new version. If it changes a field that
  moves `protocol_revision`, the counter goes up; an old value is never reused,
  because AI runs treat equal numbers as equal text. Restoring brings back the
  switch too, and the summary shown before restoring says so when it changes.
- **"Screening has begun"** is one server rule: the project has had a record
  enrolled for screening. "Eligibility changed after that" counts the versions
  since, restores included, whose criteria or slot descriptions differ from the
  version before. An agent's grouped writes count once each: the Methods line
  reports facts, the grouping is only for reading.
- **Configuration** keeps only name, description and its non-protocol settings.
  Any protocol field still editable there moves to the document.
- **Creation and seed** write no version of their own; the starting-point rule
  below covers them.

- **Version storage.** One insert-only table of protocol versions. The current
  values stay on `projects`, which every reader keeps using; the version is
  written in the same transaction and under the same row lock as the change, by
  the existing writers, so no path (page, Configuration, MCP) can skip it. An
  unchanged save makes no version.
- **Numbering is separate from `protocol_revision`.** Only today's fields move
  that counter. Moving it for a funding edit would restart AI calibration. Each
  version records the counter's value.
- **Existing projects** get their stored protocol as the first version at their
  next change, marked as the starting point, author unknown.
- **The draft mark is derived** from versions (the field still equals what the
  last AI version put there), not stored as a flag.
- **AI trace (constitution §IX).** Each draft records its input text, prompt,
  provider, model, usage and result. Input text is untrusted: it can only produce
  schema-valid field values inside the existing length bounds. It is not logged.
- **ADR 0023 holds.** The draft reads only the text the user submitted. No
  additional stored field reaches extraction or screening prompts.
- **Permissions** reuse the existing member and manager guards; versions and
  drafts are bound to their project in the query. No direct PostgREST writes.
- **Prompts stay byte-identical** for a project whose protocol did not change.
- New ADR: versions, their separation from the counter, and no approval step.
- `docs/ROADMAP.md` and the 2026-12-20 roadmap design note that the rail now has
  a nested group and that revision history is no longer deferred.
- Replaced screens, saves, copy keys and tests are deleted in the same PR.

## 8. Order of delivery

Each is its own PR and leaves the app whole.

1. **Versions** on the server, for every writer, and the MCP results carry the
   new version number.
2. **The document**: page, one save, missing list, versions dialog, navigation.
3. **The board** and PICO colours.
4. **Start box and AI draft.**
5. **Connect my Claude**, and the Methods line on changes after screening began.

## 9. How we know it works

- Editing on the page, in Configuration and through MCP each leave exactly one
  version, and restoring one gives back every protocol field.
- A funding edit makes a version and does not move `protocol_revision`; a
  criterion edit does both.
- Two managers saving at once lose nothing silently.
- The draft never changes a field that has text; the mark goes on edit.
- A pasted protocol holding instructions to the AI yields field values only.
- No drag, menu or key moves a criterion between Include and Exclude.
- Overview and the outline always agree on what is missing.
- A viewer and a reviewer read everything and can change nothing.
- At 360 px there is no sideways page scroll and targets are 44 px; light and dark
  pass the contrast tests; the board works by keyboard alone.
- Old `?section=` links land in the right place.

## 10. Left to the builder

Table and endpoint shapes, how the draft runs in the background, how the diff is
computed (by field, and criteria by text; a reworded criterion may show as one
removed and one added), exact colours within the contrast rules, final copy, and
how the new page is split into files.
