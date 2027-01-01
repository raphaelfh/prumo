---
status: shipped
last_reviewed: 2026-12-26
owner: '@raphaelfh'
shipped_on: 2026-12-23
---

# Planning & Protocol, stage 1: the protocol as a living document — design

> **Archived: historical record, not the current state.** Shipped in #1137, #1138, #1139, #1141 and #1143.

> **Status:** Approved 2026-12-22 (owner), ceiling prod; spec gate reconciled the
> same day (technical corrections only) · Owner: @raphaelfh
>
> Builds on [ADR 0023](../../../../adr/0023-review-protocol.md) (what the AI reads),
> [ADR 0025](../../../../adr/0025-fields-show-their-boundary-at-rest.md),
> [ADR 0026](../../../../adr/0026-sectioned-pages-are-one-column-on-a-phone.md) and
> [`frontend-ux`](../../../../../.agents/skills/frontend-ux/SKILL.md).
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

This is the state before the slices `versions` and `document`; the files and routes named here were replaced by them.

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
(`?tab=protocol`, and `&protocolTab=board` through the `sectionViews.ts`
registry). The group is always open, not an accordion **[call]**; the child whose
view is shown is the active one. Stage 2 adds **Preliminary search** there;
nothing is listed before it works. `G P` still opens Protocol. This supersedes,
in the 2026-12-20 roadmap design, "No accordion sidebar and no new top-level
rail entry" (§2, for this always-open group only), "gains no accordion" (§4) and
the Protocol row of the §4 table. "Protocol keeps `?section=`" stays true.

`?section=` stays and scrolls to a heading, so today's links keep working:
`overview`, `details` → Research question; `question` → Eligibility, as today;
`eligibility`, `searches`, `methods` → their own; `timeline`, `admin` → Registration. The `review` and
`review-question` redirects from Configuration stay.

### 6.2 Starting

Shown to a manager while the protocol is empty (one server rule, section 7).
Everyone else sees the empty document.

```
What do you want to find out?
Write a question, an idea, or paste a protocol you already have.
[                                                              ]
Fill it in myself                            [Draft my protocol]
```

Two example questions sit under it. **Fill it in myself** opens the document
with whatever was typed as the review question. A text over 4,000 characters
stays beside the empty document, with Copy. The New project dialog leads to the
same two ways. Today's
links to the protocol (Overview next action, "Plan eligibility first") open this
tab, so they reach the box while the protocol is empty; when they appear does not
change.

### 6.3 The draft

> **Since 2026-12-24** a draft of a short idea may first ask which question is
> meant, and end with two or three to choose from. Such a draft gives its draft
> use back; the question has a limit of its own. See the
> [ideation design](2026-12-24-protocol-ideation-design.md), 4.2. The author of
> the last idea draft may also have another question drawn, which may replace
> text an idea draft wrote (same section, "Try another question").

- The AI fills only empty fields, in one go. There is no accept step. For a
  PICOTS slot the description, the Include list and the Exclude list are three
  separate fields; a list holding one item is not empty. Review type counts as
  empty until a person or an AI has set it in some version. Yes/no fields are
  never drafted **[call]**.
- **From a question or an idea** it drafts: title, review question, condition,
  keywords, review type, the PICOTS descriptions and criteria, and study designs.
  It writes no rationale, no method and no fact about the literature or the team,
  because it would be inventing them **[call]**. A text of 1,000 characters or
  more is read as a protocol, a shorter one as a question or an idea. A value
  longer than its field is left out and named, never cut; the page says why each
  field was left out.
- **From a pasted protocol** it moves what the text says into the matching
  fields, as close to the original wording as the field allows, methods and
  registration included. What the text does not say stays empty. Facts such as
  dates, names, funding, status and the registration number are filled only when
  they stand in the text word for word; a date in another written form counts
  only when it can be read one way. A review status is read only from a labelled
  entry. The review stage is not drafted: it is a set of states, not words, and
  the page asks for it.
- No draft fills the planned use of AI
  ([protocol ideation design](2026-12-24-protocol-ideation-design.md), 4.4).
- A field filled by an AI carries a small **AI draft** mark, one per field as
  defined above. It goes when a person changes that field.
- While it runs, the page says so and stays usable; leaving does not cancel it.
  If someone fills a field meanwhile, theirs stays.
- **Whose key.** With an own key or connection for the engine of the project
  (the person's or the project's), it runs on that engine. Otherwise it runs on
  Claude: on an own Anthropic key if there is one, else on a key the deployment
  keeps for drafts alone (`PROTOCOL_DRAFT_ANTHROPIC_API_KEY`). No other key of
  the deployment is used for a draft, `ANTHROPIC_API_KEY` included: that one opens
  screening and extraction on Claude to every member, without a limit. Only
  drafts change engine: screening and extraction keep theirs (ADR 0028).
- **The limit.** On the drafts' key a person can start 10 drafts in any 24
  hours, over all projects; deleting a project gives none back. A draft that
  ends before anything was sent to the AI does. With an own key there is no
  limit. When they are used, the button is replaced by a line that says when the
  next one is free, also above a written protocol. There is no counter before
  that. That time is in the reader's own time zone, the one exception to times in
  UTC: it is a time to come back, not a record.
- **Which Claude.** A draft with no own key for its engine runs on `claude-sonnet-5-6`
  (`PROTOCOL_DRAFT_MODEL`). Every draft on a Claude model that takes an effort asks
  for `low` (`PROTOCOL_DRAFT_EFFORT`), also on an own key; screening and extraction
  keep `medium`. The default model does not require 30-day data
  retention.
- With no key it may use, the button is replaced by a line that says so. Both
  lines come with links to add a key, to connect Claude and to start by hand.
- A failed draft keeps the typed text and offers another try: the text comes
  back to its author for seven days.
- A draft is asked for under a request id, so a repeated click never runs twice.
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

Every passage is its own field, edited where it is read. Fields use the standard
`Input` and `Textarea` with the one boundary ADR 0025 allows, so where to type is
always visible **[call]**. An empty field shows its question ("Who is studied?")
as the placeholder. Each has a real label. The outline is `SectionLayout`,
extended with a status slot and scroll-to-heading.

| Section | Fields |
|---|---|
| Research question | title, review question, review type, condition, rationale, keywords, similar reviews, original-language title, living review |
| Eligibility | the six PICOTS slots with criteria, general criteria and its notes, study designs and its notes, context, date restrictions, additional outcomes |
| Searches | databases, dates, languages, other sources, unpublished studies, strategy, link to it |
| Methods | selection, extraction, risk of bias, synthesis, subgroups, reporting bias, certainty |
| Registration | stage and dates, status, publication plans, contact name, contact email, affiliation, funding, conflicts, country, registration id, protocol link, other registration details, existing review by the same authors, additional information |

Nothing stored today loses its place. Rarely used fields sit behind "More
details" at the end of each section when empty **[call]**. The "send to AI"
switch and its preview stay, at the end of Eligibility.

Since 2026-12-24 Similar reviews is always in view, and a scoping review keeps
some elements behind "More details" ([protocol ideation design](2026-12-24-protocol-ideation-design.md), 4.4 and 4.5).
Planned use of AI is a field of Methods (the same design, 4.4).

**Copy for PROSPERO** and **Export .md** stay.

Since 2026-12-26 both sit in one **Export** menu with **Download Word** ([protocol ideation design](2026-12-24-protocol-ideation-design.md), 4.7).

### 6.5 What is missing

The outline marks each section done or shows how many needed fields are left;
the header shows the total. Clicking goes to the first one. "Needed" is one
server list, extended from `REGISTRATION_FIELDS` with title, condition,
rationale, at least three keywords, the descriptions of the population, index
and outcomes slots, study designs (one or more) and the risk-of-bias plan
**[call]**. The comparator is asked for, not needed. The
Overview card uses the same list. Missing fields never block anything.

Since 2026-12-24 what is needed depends on the review type, and what registration
needs is counted apart ([protocol ideation design](2026-12-24-protocol-ideation-design.md), 4.5 and 4.6).

### 6.6 The board

Columns: Population, Index, Comparator, Outcomes, Timing, Setting, General (the
project-wide criteria). Labels follow the review type, as they do today. Each
column has **Include** and **Exclude**.

- Drag a criterion, or use its **Move to…** menu, to another column. The menu
  also serves touch and keyboard.
- A move never changes Include into Exclude or back.
- Add, edit and remove work as in the document.
- On a phone the columns scroll sideways.

Since 2026-12-24 a scoping review's empty waiting columns sit behind a toggle
([protocol ideation design](2026-12-24-protocol-ideation-design.md), 4.5).

Population, Index, Comparator and Outcomes each have a quiet colour; Timing,
Setting and General stay grey. The colour marks the label only, always with its
name, and is the same in the document and the board **[call]**.

### 6.7 Saving and versions

- **One save for the whole page.** It replaces both current ones. **Save** opens
  a short summary of what changed and an optional "What changed?" line.
- Each save, AI draft, agent write and restore makes one version: number, author,
  date, origin, optional note, full content.
- **Versions** lists them, newest first, shows what each changed, and restores
  one. A restore is a new version; nothing is ever deleted.
- Origin is worded as what happened: "Edited", "Drafted with AI", "Written by an
  AI agent" with the connection's name, "Restored from v3", "Starting point",
  "Changed outside prumo's editor". Never "approved".
- Consecutive writes by one connection within ten minutes are shown as one entry that
  opens to the individual ones **[call]**.
- Once screening has begun, the list shows where, and Reporting → Methods says
  how many times eligibility changed after that and when. A project whose history
  starts after screening began says instead that changes before that date were not
  recorded, and still counts the later ones. When screening has
  begun and a save changes or removes an exclusion, the summary adds: "Decisions
  already made keep the reason as it was worded." It gives no count, because a
  count would reveal other reviewers' work.
- If someone else saved first, the page compares three things field by field: the
  version it loaded, the current one and its own edits. Only a field changed on
  both sides clashes; the page names it and offers the current **Load latest** and
  **Keep mine**. Everything else is merged. A list (one slot's Include, keywords,
  databases) is one field **[call]**. The same holds when the page takes a newer
  text while edits remain: a field changed on both sides is shown as a clash.
- Leaving with unsaved edits asks first: closing or reloading the browser tab, and
  moving away through the rail, the phone menu, a shortcut, the project switcher,
  the user menu or sign-out. The browser's Back button is not covered. This is
  new; today only switching tabs inside Protocol asks.

Everyone on the project reads versions. Managers save and restore.

Since 2026-12-26 a manager can also mark a version as final and record later changes as
amendments ([protocol ideation design](2026-12-24-protocol-ideation-design.md), 4.7).

### 6.8 Connect my Claude

A button in the protocol header opens a dialog:

1. **Open Claude**: a link that opens Claude's *Add custom connector* with prumo's
   name and address filled in; the address can also be copied, for adding it by
   hand (Customize, Connectors, Add custom connector).
2. Sign in to prumo and tick **Edit project setup**. On a Team or Enterprise plan
   an owner adds the connector first.
3. **Check the connection.** It reads the user's own sign-in connections: one with
   editing, one read-only (says how to fix it), or none active yet. It shows the
   connection's own name and does not claim which product it is.
4. A ready first request naming this project, with a copy button; a second one
   that writes, once editing is allowed.

Managers see the button; others do not, since only a manager's connection can
write. The consent page's text on editing is corrected: protocol edits apply at
once. Other clients link to Settings → Integrations. Once connected with editing the
button reads "Connected". The dialog says that what Claude writes becomes
a version.

### 6.9 States

| Where | States that must exist |
|---|---|
| Document, board | loading (skeleton); load error with retry; project missing or not yours (today's project view); read-only for non-managers, saying why; save refused or offline, edits kept; over the 4,000-character AI limit (a warning; today there is only a counter) |
| Board | a column with no criteria; a move that fails to save behaves as any unsaved edit |
| Start box | nothing typed; over the limit; no AI engine; today's drafts used; too many requests; already running, also when a colleague started it; failed; finished with nothing it could fill; checking for a running draft; that check failed |
| Versions | loading; error; one version: loading, error, not found; none yet; long list, loaded in pages; author no longer in the project; restoring what is already current is not offered; restore refused because someone saved |
| Connect | checking; check failed; none, read-only, editing |
| Methods sentence | no change; one change; several changes; "changes before <date> were not recorded", when the history starts after screening began |

On a phone the header folds Copy, Export, Versions and Connect into one menu;
Save stays. The missing total stays too, also when it is above zero: the bar
draws it, and below 400px it is the first item of that menu. "Nothing missing"
is drawn from 480px.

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
  enrolled for screening (the earliest enrolment that still exists). "Eligibility changed after that" counts the versions
  since, restores included, whose criteria or slot descriptions differ from the
  version before. An agent's grouped writes count once each: the Methods line
  reports facts, the grouping is only for reading.
- **Configuration** already edits only name and description, which are not
  protocol: such a save makes no version, wherever it comes from.
- **Agent identity** on a version is a copy of the connection's id and name taken
  at the time, since connections can be deleted. The name is untrusted text.
- **Missing list.** `missing_registration_fields` becomes one function over the
  whole protocol that also returns the section of each field; the Overview read,
  its copy and the outline use it.
- **Cache.** Save, restore and draft refresh every view that shows the protocol:
  AI context, runs, Overview, project list and screening settings.
- **Creation and seed** write no version of their own; the starting-point rule
  below covers them.

- **Version storage.** One insert-only table of protocol versions. The current
  values stay on `projects`, which every reader keeps using. One function cuts the
  version, once per transaction, after the writers have flushed and under the row
  lock they hold; the page, both existing endpoints and both MCP tools go through
  it (slice `document` then removes the `/ai-context` endpoint). A page save that touches both halves makes one version and moves the counter
  at most once. An unchanged save makes no version.
- **Nothing can slip past.** Under the lock, if the live row differs from the
  latest version (seed, a data migration, a manual fix), that state is first kept
  as "Changed outside prumo's editor".
- **Old shapes.** A version keeps the columns as stored. "Unchanged", "empty" and
  the comparison read them through today's tolerant readers, so a legacy row does
  not look changed.
- **"The protocol is empty"** is one server rule, used by the start box and the
  draft: no field of 6.4 has content. Review type, yes/no, stage and status fields
  hold defaults from creation, so they count only when a version by a person or an
  AI set them.
- **Tables.** Three new ones: protocol versions (insert-only, enforced in the
  database), protocol drafts (the run's state and its AI trace) and draft uses
  (who started one on the drafts' key, and when). All follow
  the house rules for new tables: row-level security with no client access,
  privilege manifest, a named row-in-project guard.
- **The draft runs as a background task** behind the manager guard, on the engine
  and key 6.3 names, metered like every AI call, one at a time per project.
- **Numbering is separate from `protocol_revision`.** Only today's fields move
  that counter. Moving it for a funding edit would restart AI calibration. Each
  version records the counter's value.
- **Existing projects** get their stored protocol as the first version at their
  next change, marked as the starting point, author unknown.
- **The draft mark is derived**, not stored: the field's current value was put
  there by a version of AI origin (draft or agent) and no person's version has
  changed it since. A restore brings back the marks of the version it restores.
- **AI trace (constitution §IX).** Each draft records its input text, prompt,
  provider, model, usage and result. Input text is untrusted: it can only produce
  schema-valid field values inside the existing length bounds. It is not logged.
- **ADR 0023 holds.** The draft reads only the text the user submitted. No
  additional stored field reaches extraction or screening prompts.
- **Permissions** reuse the existing member and manager guards; versions and
  drafts are bound to their project in the query. No direct PostgREST writes.
- **Prompts stay byte-identical** for a project whose protocol did not change.
- New ADR: versions, their separation from the counter, and no approval step.
- Docs that change with it: `docs/ROADMAP.md` (split "import and revision diff"),
  the 2026-12-20 roadmap design, `sidebar-and-panels.md`,
  `docs/how-to/connect-an-ai-agent.md`, `frontend-ux`,
  `frontend-development`, `backend/AGENTS.md`.
- Replaced screens, saves, copy keys and tests are deleted in the same PR.

## 8. Order of delivery

Each is its own PR and leaves the app whole. The three of the last wave touch
separate files and can be built side by side.

1. **`versions`** — versions on the server for every writer; the read, save, list
   and restore endpoints; the "changed after screening began" facts in the
   Methods read; MCP results carry `version` (`revision` keeps its meaning).
2. **`document`** — page, one save, missing list, versions dialog, navigation,
   leave guard, and the start box with **Fill it in myself** only.
3. **`board`** (board, PICO colours, its rail entry), **`draft`** (AI draft in the
   start box) and **`connect`** (the dialog, and the Methods sentence).

## 9. How we know it works

| Slice | Must be shown by a test |
|---|---|
| versions | One version per page save touching both halves, per MCP write and per REST write; none for an unchanged, name-only or description-only save; none lost for a legacy-shaped row |
| versions | A change made outside is kept before the next version; the first version of an existing project is its stored protocol |
| versions | A funding edit makes a version and leaves `protocol_revision`; a criterion edit moves it once; restore moves it forward, never back, and restores every field and the switch |
| versions | Two managers saving at once: different fields merge, the same field answers a clash; versions cannot be updated or deleted; another project's version is not found |
| versions | Manager writes; reviewer, consensus and viewer read; an outsider gets nothing; the prompt text of an unchanged protocol is byte-identical |
| versions | Changes after screening began count criteria and slot changes only, restores included |
| document | Every field of 6.4 loads, saves and exports; outline and Overview agree on what is missing; three-keyword rule |
| document | Every `?section=` value of 6.1 lands on its heading; rail active state; leave guard on each exit; each state of 6.9 |
| document | Clash names the field and keeps other edits; versions compare and restore; agent grouping; no origin says "approved"; the exclusion notice carries no number |
| board | Drag, menu and keyboard move a criterion between elements; none can change Include into Exclude; same data as the document |
| draft | Only empty fields change, also when one is filled meanwhile; no rationale, method or fact from a bare question; pasted text with instructions yields field values only; over the limit is refused with the text kept |
| draft | No engine, running, failed and nothing-to-fill states; one at a time; trace recorded and input not logged; mark appears and goes on edit |
| connect | None, read-only, editing and failed check; hidden for non-managers; Methods sentence with zero, one and several changes, and with changes before <date> not recorded |
| every UI slice | 360 px with no sideways page scroll, 44 px targets, keyboard alone, contrast in light and dark, axe clean |

## 10. Left to the builder

Table and endpoint shapes, how the diff is computed (by field, and criteria by text; a reworded criterion may show as one
removed and one added), exact colours within the contrast rules, final copy, and
how the new page is split into files.
