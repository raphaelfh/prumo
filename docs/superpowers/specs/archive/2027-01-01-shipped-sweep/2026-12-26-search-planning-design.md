---
status: shipped
last_reviewed: 2026-12-29
owner: '@raphaelfh'
shipped_on: 2026-12-29
---

# Search belongs to planning: one strategy, one place to run it

> **Archived: historical record, not the current state.** Shipped in #1179, #1182, #1186, #1187, #1197, #1199 and #1223.

> **Status:** Approved 2026-12-26 (owner), ceiling prod. Follows `2026-12-24-search-module-design.md`, whose §4 (one
> sidebar item Search in Review with views Strategy and Sources) this document replaces.

## 1. Intent

The owner met two searches: the protocol's "Searches" section and the Review section "Search", each with its own
strategy text. Building and refining a strategy is planning, and the protocol needs its result. So:

- the strategy is built in **Planning > Search**, a view of the protocol page, and a manager saves it to the protocol;
- running, importing and logging live in **Review > Articles > Sources**;
- the researcher sees what the strategy returns (total, known articles, real titles) while editing it;
- one soft colour per concept links the concept, its words in the titles and its part of the query.

Anti-goals: a second strategy text to keep equal by hand; a protocol that changes because somebody edited a term;
a run whose query cannot be named; colour as the only sign of anything; a word that judges a result as good or bad.

Non-goals: strategies for Embase, LILACS and others (slice `translate` of the earlier spec); the search report (`report`, built
after this: a view of Reporting);
colour in Screening (next, with the same tokens); a PRESS workflow with roles; changes to PRISMA counting.

## 2. Approaches

- **A. Everything in Review > Search**, protocol section read only. Rejected by the owner: refining is planning.
- **B. Strategy in planning, runs in Articles (chosen).** One additive table keeps the strategy that each protocol save froze.
- **C. Move the strategy into the protocol document's JSON.** No table, but every keystroke would be a protocol edit,
  and reviewers, who may not write the protocol, could not refine.

## 3. Rules

**R1 Working strategy.** `search_strategies` stays as it is: autosaved, edited by reviewers and managers.

**R2 Save to protocol.** Managers only, enforced on the server (`require_project_manager`: outsiders 403, as `PATCH
/protocol`). `POST /projects/{id}/protocol/search`, body = `ProtocolSave` (`base_version`, `fields`, `note`, `keep`) +
`strategy_version` + `placement: "replace" | "append" | null`. `fields` holds only keys of the section `searches`, never
`search_strategy`; dates and languages only when the strategy is text (R4); `keep` holds only keys of the section. Otherwise 422,
whose answer never repeats a key the caller sent unless it is a known one (`*` stands for it). In ONE `versioned_write`,
locks in the order project, strategy:
1. the strategy row's version is not `strategy_version` → 409 `STRATEGY_CHANGED`; empty query → 422;
2. compute the protocol text (R3) and the limit fields (R4) from the locked rows;
3. clashes → 409 `FIELD_CLASH`. For keys sent in `fields` the rule is `save_protocol`'s. A computed key whose value equals
   the stored one is done; any other clashes when the stored value differs from the one at `base_version`, **also when the
   computed value equals the base**, unless `keep` names the stored value;
4. insert the frozen row (R5), write the columns through `write_project_columns`.
Returns the same `ProtocolRead` as `PATCH /protocol`. It never records an amendment, never writes outside the section, and
no term or query text reaches a log, a span or an error message (the 409 details carry the text to the manager only). The same
request sent again after a lost answer, old `base_version` included, answers 200 and adds nothing.

**R3 Protocol text.** Let P be the protocol's `search_strategy` now and Q the rendered query. The **query block** of P is a
query text found in P exactly once as whole lines (it starts at the start of P or of a line and ends at the end of P or of a line).
Among all candidates that have a block (the project's frozen rows and the working query), one whose block lies strictly inside another
candidate's block is dropped, then the newest frozen row wins, else the working query.
- P blank → Q.
- P has the query block of a frozen row or of the working query, chosen as above → only that block becomes Q; everything before
  and after it stays, so notes and the strategies of other databases written there survive.
- otherwise P was typed: `replace` → Q; `append` → P, a blank line, `PubMed strategy:`, a line break, Q; `null` → 409
  `STRATEGY_TEXT_TYPED` with the current text, nothing written.
- P also counts as typed when the text with its block replaced would not make R6 answer Q once Q's row is the newest (P also holds Q
  elsewhere, or Q would complete an older, longer query). An older query elsewhere in P does not matter. `append` answers
  `STRATEGY_TEXT_TYPED` too only when P with Q added would not make R6 answer Q either.

**R4 Limits are edited once.** With a concept strategy, dates and languages are the strategy's limits and fill the protocol
on save: ISO dates; language names in English joined by commas. An existing limit is written. A limit that does not exist, which
includes all three for a text strategy, clears the field only when the field still holds the value rendered from the document of the row R6
finds for P before this save; other text stays. With a text strategy, or none, the three are plain protocol fields.
`StrategyRead` carries `protocol_fields` (the three rendered values, null = no limit), so the page can show each
hand-typed value that will change before the person confirms.

**R5 Frozen rows.** Table `search_strategy_versions`: `id`, `project_id` (CASCADE), `strategy_version` BigInteger ≥ 1,
`document` JSONB object, `query_text` (not blank), `created_by` (RESTRICT), `created_at`. Insert only, for every role
except the project-delete cascade (own trigger, as `protocol_marks`); RLS on, `deny_all`, no client grant; index on
(`project_id`, `created_at`) and `created_by`. The newest match wins. A save that changes nothing in the protocol adds a row only
when the newest row has another `strategy_version`; it then cuts no protocol version.

**R6 The protocol's query.** ONE resolver, `services/search/protocol_query.py`:
| `origin` | when | query and document |
|---|---|---|
| `saved` | P has the query block of a frozen row of this project; else of the working query | that row's, or the working one |
| `typed` | else P is not blank (it may be prose) | none |
| `none` | P is blank | none |
The candidates are chosen as in R3: a block strictly inside another candidate's block is dropped, then the newest wins. A restore of an old
protocol version therefore finds its frozen row again. `GET /projects/{id}/search-strategy/protocol`
(members; stranger 404) returns `origin`, `query_text`, `strategy_version`, `document`, `saved_at`, `saved_by_name`, `written` (R4's three
values of that document), `databases`, `protocol_text`, `protocol_version`, `question_changed`. `protocol_version` = the
newest version whose changed fields include `search_strategy`, else the baseline when it holds text; null before any version
and while the stored `search_strategy` differs from the latest version (`stale`; other fields do not count). `question_changed` = a later version changed the
question or a PICOTS element. The page asks again after every protocol write, restore, end of an AI draft and adoption of a
newer protocol: the protocol's `base_version` is part of its query key.

**R7 Runs.** `strategy_at` stays strict for known articles, suggestions and counts. Runs (`pubmed_run`, `register_run`)
accept the stored version, whose text must equal the rendered document, or else a frozen row of that project with that
`strategy_version`, whose text must equal **that row's `query_text`** and is not rendered again. `strategy_snapshot` also
records `protocol_version` when the run is the protocol's, else null: for PubMed the text equals the resolver's; for a register
the document used equals the resolver's document, or gives its query. Both are read before the source is asked. No column is added to `search_runs`. On the page, a run of the query that Sources
offers reads the resolver and the searches again at the press. It is sent only when the query is still the one shown and PubMed has no
live run that the row did not show; a read that fails sends nothing.

**R8 "Same" and "different" compare query text**, never version numbers: the saved strategy's `query_text` against the
resolver's. The search list compares each run with the resolver's query when `origin` is `saved`, else with the working one; the statement
count stays fixed; the row says "Query differs from the protocol's" or "Query differs from the strategy in Search", never
"earlier". Word asks the resolver too: the working query is printed, as "Working strategy, not in the protocol", unless it equals
the resolver's query, stands in P as whole lines beside it (not only inside a longer known query), or the whole field equals it
apart from spacing. So no query that stands in P as rendered is printed twice; one typed with other spacing within a note is other
text, as in R3, and the working query is then printed. "Still the one shown" in R7 compares query text too: the same query under a newer
version runs, with the newer version.

**R9 Start box.** New pure rule `protocol_is_unstarted`: every field outside the section `searches` is empty. It decides
the start box and the AI draft's question step (both places in `protocol_draft_runner`), and the "start with your
question" offer. `protocol_is_empty` keeps deciding Word, Export and Mark as final. `ProtocolRead` gains `is_unstarted`,
optional, falling back to `is_empty`. On the page the box also needs that nobody chose "Fill it in myself" and that no field
outside `searches` has an unsaved edit; the same rule serves `isStarting`, the way back to the box, the "own question" flag of
a new draft and both arrival checks of `useProtocolDocument`. Pending AI questions end only on a version that changed something
outside `searches`, on the server and on the page.

**R10 Concept counts.** `POST /projects/{id}/search-strategy/concept-counts` `{strategy_version, concept_id}` →
`{count, without}`. `count` = the concept alone, without limits. `without` = the whole query, limits kept, less that concept,
only when three or more concepts have a term, else null. Unknown concept, concept without terms or text strategy → 422 before
any quota or call. Reviewer role, limiter, strict version; each uncached ESearch spends one term-count unit and is
cached on its own; a value PubMed did not give is null. The page shows what it has and never keeps an answer with a value missing: **Count again**
asks the server again (a missing `without` counts only when three or more concepts have a term). A spent quota is said once, beside the concepts,
never in a message that floats; it stops only the concepts still to count, and the person can ask for the total and the terms again.

**R11 Peer review.** Optional `peer_review`: `name` (1..200, one line), `reviewed_on` (date, not in the future), `note`
(≤ 1000), `query_text` (the query reviewed). "Not in the future" is the person's own today, kept by the browser; the server allows one
day more, for time zones. Name and note are sent as they are stored: trimmed, a blank note null. A document without a review stays version 1 and is stored, returned and frozen
WITHOUT the key; a document with one is version 2; the code reads both. "Reviewed on an earlier query" when the
texts differ. It never blocks and changes no query. A form left open never writes over what was not seen: when the stored review, or for a new review the saved
query, is no longer the one it opened on, Save writes nothing, keeps what was typed, shows the newer review or says that the query changed, and
asks for Save again, which takes the present one. Any other change of the strategy in between does not stop it.

**R12 Records.** `POST /projects/{id}/searches/pubmed/records` `{query_text, order: "best" | "random", page: 0..99}` →
`{count, records[≤10], not_shown}`, record = `pmid, title, journal, year, abstract, mesh[], doi`. `best`: ESearch with
`sort=relevance` (exactly this string: PubMed ignores an unknown one and answers newest first), `retstart=page*10`,
`retmax=10`; a test pins the posted form. `random`: the full id list in one order per query, shuffled with a seed made of the
query and cut in tens by `page`, so that no record comes twice and the list ends; above 9,999 records 422
`RANDOM_TOO_LARGE`. The count and id list of `random` are kept compressed for 1 hour in the day cache's store; `best` stores
nothing. `not_shown` counts ids without an article record (books). Reviewer role, own quota (20 a minute), limiter, one
deadline of 40 s for the request, 502 when PubMed does not answer or answers EFetch with anything but a set of articles (a page
of books only is an answer), 503 without a contact address (`NCBI_EMAIL`). After the last record or page 99, Another 10 is
off and says which.

## 4. What the user sees

### 4.1 Planning > Search (`?tab=protocol&protocolTab=search`)
- Sidebar, Planning & Protocol: Research question, Eligibility, **Search**, Methods, Registration. Search opens the view,
  carries the section's "left" count and the shortcut G F. No other entry is called Search. It is highlighted on the view
  and while the document's section Searches is on screen.
- A full-width third view of the protocol page. Drawn before the start box, so an empty protocol can hold a strategy.
- Top line: **Databases** … **Dates** … **Languages** … Edit → panel **Where and when to search**: databases, published
  from / to, languages, a reason per limit, and under More: other methods, unpublished studies, link to the strategy.
  With a concept strategy, dates, languages and their reasons are its limits; with a text strategy or none they are the
  protocol's own form fields, like databases and More. Form fields go with Save to protocol or with the page's Save. The
  panel's inputs have their own ids. Reviewers read what is the protocol's.
- Left: concepts, one open at a time (closed ones stay mounted; a closed header says "Term not added", "Suggesting" or
  "N suggestions" when true); header = position number, name, number of terms, records alone. One **Add a term** box whose
  menu offers: add as phrase (Enter), nearby words, look up in MeSH, the protocol's keywords. Term menu: exact / nearby,
  narrower headings, synonyms from MeSH, remove. Suggest terms as today. Three or more concepts: "Without this concept: N".
  Then Add a concept, more limits (publication type, humans), Reused strategy, Peer review (with **Copy for review**).
- The header of a concept that opens, by a press, a new concept, Undo or a removal, stays in sight in the scroll pane, without animation.
- Right: total and date; **Save to protocol** and "Same as the protocol" / "Different from the protocol"; known articles
  with its outdated state; **Best match** / **Random 10** / Another 10; Show the query. It imports nothing (from slice `sources`).
- The view is its own scroll pane under the page's notices; the results pane sticks inside it and is measured from it, not
  from the window. Below 56 rem of the view's own width the results go under the concepts, and a bar below the pane keeps the total with **See them**.
  The bar says a failure of the total in the pane's words when no earlier total stands; with one it shows that total, dimmed, with "earlier". A floating message and the bar never cover each other. Touch targets are 44 px by their hit
  area; the text boxes of the concepts and of the peer review are 44 px high on touch.
- Records always show with the PubMed credit, and the privacy line says that showing records sends the query too.
- **Best match** and **Random 10** are buttons that show which one is pressed, not radios: a press asks PubMed, and a second press goes
  back to the first ten. Once one is pressed, its first ten follow each new checked query. While the view is hidden no records are asked.
- Without a strategy there is nothing to compare: the line stands under the start screen only to say that the protocol could not be read.
- "Different from the protocol" has **Compare** beside it, and a menu with **Use the protocol's strategy** (`saved` only): after a
  confirmation the frozen document becomes the working strategy by the normal autosave, known articles and peer review kept.
- `question_changed`: one line, "The research question changed after this strategy was saved."
- Not a manager: "A manager saves this to the protocol." Viewer: reads all, checks nothing. Above the view a reviewer reads "You can edit
  the strategy. Only project managers can edit the protocol."; a viewer only that they can read the strategy.
- Save is off, with the reason said, while: the strategy is unsaved or in conflict, the query is empty, a protocol save
  runs, a clash is open, an idea draft is running, or the page holds an unsaved edit of the strategy text, dates or languages
  typed in the document ("Save or discard your edits first.", Go to field; with a text strategy only the strategy text counts,
  because its dates and languages go with the save), or the comparison with the protocol is not read.
- Save is off too, with "Nothing to save.", only when all of this holds: the query is the protocol's, no field of `searches`
  has an unsaved edit, the stored dates and languages equal the strategy's (concept strategy), the working strategy has the version
  of the row found, and that row was saved to the protocol (`saved_at`). An equal query alone never turns it off.
- On the page the save is its own operation under the one-at-a-time guard of `useProtocolDocument`: it validates and sends only
  edits of `searches`, leaves every other edit unsaved, and leaves the page's save note alone. Its clash never enters the page's
  ledger nor its Keep mine: the view reloads and shows stored beside new, and **Replace** repeats this same request with
  `keep`. After `STRATEGY_TEXT_TYPED`, which names the text only, it repeats with the `base_version` of the first request, so
  that any other field changed since is still refused and shown in a second dialog; the `base_version` of a refusal is used only after
  `FIELD_CLASH`, which names every clash. Old values are drawn from the protocol read that `base_version` speaks for.
- A save from Search that does not end as saved while the view is hidden or gone is told by a message without any query text,
  which leads back to Search. After a change of account nothing is told.
- An AI draft that ends while only fields of `searches` have unsaved edits lands, and those edits stay.
- `STRATEGY_CHANGED`: the new strategy loads. If its query and limits are the ones that were on screen, the page sends once
  more by itself; otherwise "[Name] changed the strategy. Read it and save again." If the page's edits of `searches` changed
  meanwhile, it sends nothing again and says "You edited the protocol while it was being saved. Check your edits and save again."
- First save over typed text, or over hand-typed dates or languages: a dialog shows old and new, with **Replace** or
  **Keep the text and add the query** for the text. Otherwise it saves at once. The server refuses typed text only, so the page finds
  the hand-typed dates and languages itself, before it sends anything: a stored value that is not blank, that the strategy's limit would
  replace by another, and that is not the one in `written`. The same rows stand beside a typed text.
- After a save: "Saved to the protocol.", **Go to Sources**, and when the protocol is final: "This change is not yet an
  amendment." with **Record amendment**, the existing dialog.
- Start screen (no strategy; approved 2026-12-28, replaces the first one): a centered column, "Build your PubMed search", and in this order:
  1. What the protocol holds, when it holds text. Typed by hand: **Check it as a PubMed query**, which opens a box with that text, neither
     saved nor sent before **Use this query**. A saved strategy: **Use the protocol's strategy**, which asks first only after Start over.
     Three lines of the text, the rest on demand; for managers **Edit it in the protocol**.
  2. The parts of the question, each with a tick, its number, color and text; those suggested start ticked. **Build with these N concepts**.
     Without parts it says what is missing (no question, a question without parts, a question not saved), with the way to write it and
     **Start with an empty concept**.
  3. Other ways: **Paste a PubMed query** (the same box, empty) and, when 1 does not offer the field, **Write the strategy in the protocol**.
  The first of these that applies has the only filled button. A text in the box that was changed asks before leaving, and over a newer
  version it is a conflict. A viewer reads the text and the parts, without buttons.
- The header, the draft notices and the "left" count behave on this view as on a started protocol; the sidebar's Search never
  leaves the start box for good.

### 4.1.1 The strategy in blocks (approved 2026-12-29; over 4.1 where they differ)

- With a strategy, the view stands on a quiet ground and each subject is one block: on the left the strategy (concepts with their limits,
  or the text) and **Notes for your report**; on the right **PubMed finds**, **Does it find your key articles?** and **Look at some
  records**. The two columns share the whole width, whatever the sidebar does. Controls fill their block; prose stays at 36em.
- The info tint marks one thing, PubMed's answer. Concepts keep their own colours. Whether the protocol has this query is a tinted label in words.
- PubMed's reading is behind **See how PubMed read it**. Warnings, skipped phrases, an outdated result and failures never are.
- **Notes for your report** folds. It starts closed when nothing is noted and open when something is, opens by itself when a first note
  arrives, and never closes by itself. Its rows, each closed at first and with its state in words beside its name: limits in this query
  and why (text strategy only; a concept strategy writes the reason with each limit), reused search or published filter, and peer review of
  the query with **Copy for review**. **No limits used** writes that sentence in the note.
- A folded row or block keeps what was typed, says "Not finished" while some of it cannot be saved yet, and leaving still asks.
- A print shows every note that holds something, folded or not. PubMed's reading, like the query, prints when it is open.
- What each block and row is for is in a hint beside its name: a tooltip with a mouse or the keyboard, a popover on touch.
- A viewer sees no row that is empty and that they cannot fill; the peer review row stays, for the copy.
- Tests: `ReportNotes.test.tsx`, `StrategyCheckPane.test.tsx`, `StrategyLook.test.tsx`, `search-planning.ui.e2e.ts`.

### 4.2 The protocol document
Section **Searches** keeps its fields. `search_strategy` shows its text, "Same as / Different from the working strategy" and
**Open Search**; typing stays possible. "Try another question" never touches the section (`DRAFT_RULES`).

### 4.3 Articles > Sources (`?tab=articles&articlesTab=sources`)
- Views **Articles** (default) and **Sources** in the top bar.
- Groups Databases and Registers. Planned databases without a live search show as rows; order in a group: needs action,
  planned, done. Names are matched ignoring case, punctuation and spaces: PubMed, MEDLINE, MEDLINE/PubMed, MEDLINE (via
  PubMed) = PubMed; Embase, Embase.com = Embase; Cochrane, Cochrane Library, CENTRAL and its full name = CENTRAL; Web of Science
  with or without Core Collection; every name in `startingTexts` is tested. A name with Ovid, EBSCO or ProQuest is never
  PubMed. Names of one source share a row. Any other name logs as Other with that label, and its row closes when a live
  search has the label, case ignored.
- PubMed planned: **Run and import N** with the protocol's query (`saved`); `typed`: "The protocol's text was typed by hand"
  with **Check it as a PubMed query** (opens the paste box filled) and, when there is a working strategy, **Run the working
  strategy** with "Not in the protocol yet. Save it to the protocol in Search." for who can save to the protocol (as **Save to
  protocol** in Search), else "Not in the protocol yet. A manager saves it in Search."; while it is not known who can save, only
  "Not in the protocol yet.", also in the box of **Update search**, whose line follows the answer; `none`: **Run the working strategy** when there is
  one, else **Build a search**. Above 9,999 the run is off, says why, and offers **Split and run in parts**: the paste box with
  the protocol's query and the existing advice. No text tells the person to change the strategy's own dates to split it.
- A count names its strategy when it is not the protocol's ("Strategy in Search: 812 records"), also above the limit and when
  a run is refused as too large; the protocol's is on Run. While the
  paste box is open it alone has Run and the line on what is sent; the box is titled by the action that opened it. A text that a row put in the box is not in the address: after a reload that box is not
  opened, and the row offers its action again (`searchPanel=filled`; `paste`, the person's own box, opens as before).
- PubMed also has a row when it is not planned but the protocol holds a query or a working strategy exists, because the workspace runs nothing.
- For reviewers and managers, opening Sources asks PubMed for the count by itself, once per version, and only for the protocol's query
  (`saved`) or a stored working strategy, never for a typed text. The line on what is sent to PubMed stands under the row.
- On each return to the view, when the window is looked at again and after a refused or lost run, the protocol's query and the list of searches are
  both read again, and Run is off until both have answered. When a press sends nothing (R7), the row is drawn again and says why: the query
  changed, PubMed was searched meanwhile, or what could not be read (the protocol, the searches, or both, also in the toast of a person
  who left), with **Try again**, which reads and never runs.
- One run of a source at a time in a project: a person who leaves Articles during a run and comes back finds it under way, in the row, the
  paste box and the ClinicalTrials.gov panel, and nothing sends a second one.
- What could not be read is named alone (the protocol, the searches, or both) and said once on the page, with one **Try again**: by the open panel that needs it, else by PubMed's row while it
  waits, else above the rows. A strategy that could not be read is not "no strategy": neither **Build a search** nor "No search yet".
- Other databases: "Planned · needs its own query", **Log a search** with the source chosen. ClinicalTrials.gov and WHO
  ICTRP always have a row; the ClinicalTrials.gov panel offers the concepts of the protocol's document when `origin` is
  `saved`, else of the working strategy, and says which.
- `saved` and the working strategy differs: one line, "The strategy in Search is different. Sources uses the protocol's
  query.", **Open Search**.
- A source with several runs shows the newest; the others fold under "N other runs, also counted in PRISMA"; withdrawn
  ones listed apart as no longer reported as a source; an earlier run that failed or is incomplete is said on the parent row.
- Row menu: **Update search** (the protocol's query; says when it differs from the last run and when an end date leaves out
  recent records), **Repeat the exact query**, add file, correct, withdraw.
- **Add files or log a search**: import files, paste a PubMed query, log a search, search ClinicalTrials.gov.
- Empty Articles list: adds **Run planned searches** when databases are planned. It and **Go to Sources** give Sources the focus.

### 4.4 Old links and leaving
- Before the section is resolved, with replace: `tab=search&searchTab=strategy` → the Search view; any other `tab=search` →
  Sources, keeping `searchPanel`.
- One leave guard per page. `ProtocolPage` asks when the protocol has edits, the strategy could not be saved, or a box
  holds half-typed text (term, MeSH, known article, limit, reused source, peer review). Changing view inside the
  protocol loses nothing: strategy draft and view stay mounted once seen. In Articles both views stay mounted once seen; the
  paste and log guard moves there. A hidden view keeps text and state only: its shortcuts, panel toggle and header actions are off.
  None of its dialogs stands over another view: one that was open is there again on return, with what was written in it.
- While Sources is shown, any way back to Articles of the same project (sidebar, drawer, shortcut, view switcher, Back) finds the article form
  as it was, with what was typed. A move that would drop a typed form while Articles is shown, such as Articles in the sidebar, asks the
  form's own question first; a form without edits is left as before.
- For telling how a run ended, a hidden view counts as gone: one message while it is hidden, and nothing about it again on return. Back before
  the answer, the person reads it in the view only. A run saved while Articles is shown moves nobody; on return its row takes the
  focus only when nothing else has it.
- A strategy edit that leaving would send neither asks nor is dropped, also when the person leaves without saving protocol
  edits; only a strategy that could not be saved is dropped by that answer. Sources only reads the strategy: it never asks
  about it nor drops it.
- The browser's Back from Search to Sources cannot be stopped, and goes without a question. Decided: what it loses is accepted.
  Lost: every unsaved edit of the whole protocol page, with the databases typed in the panel, the choices made between two
  versions and the save note; every half-typed box (term, MeSH search, known article, reused source, the limit dialog, a date or
  language held in the panel); a query text the server refuses (empty or too long), of which the last good one is kept; an open
  question of Save to protocol (a message says so when the save ends after leaving). Not lost: a waiting strategy edit is sent,
  one that failed is sent again; a conflict stays in memory, with a message; a Save to protocol or a run under way goes on, and a
  message tells when it fails. A later slice can stop it as the panels do (`usePanelGuard`), or keep the edits in a store.
- A strategy that could not be saved, or is in conflict, stays in memory off Search: signing out and closing the tab ask about it,
  moves inside the app do not.
- "Go to field" decides from the key, the address and the strategy read, never from what is in the page. A strategy not read
  yet is not "no strategy": the decision waits for that read, and a read that fails opens the document. A missing `search_strategy` opens the
  Search view (the document when there is no strategy), databases, dates, languages and More open it with the panel; a
  field with an error or an unsaved edit typed in the document, and every other field, opens the document.

### 4.5 Colour
Tokens `--pico-population-soft`, `-index-soft`, `-comparator-soft`, `-outcomes-soft`, light and dark. A PICO concept has its
own hue; timing, setting and custom concepts take the free hues in document order and keep them while the page is open;
from the fifth on, neutral. Always with the position number: concept header, words in titles and abstracts (soft fill and
underline on every mark; the number only at the first mark of each concept in one title and in one abstract, so that the page
stays calm), Show the query, "missed by". Above the open query, "This is the saved query, without your last changes." stands only while a save
failed or the text is one the server refuses. Once a newer version was read, as in a conflict, the saved query is that one, so the line says
"This is the query as you last read it. The strategy was changed elsewhere." Neither stands during an ordinary save: it would move the page. Sources states: icon, words, 10% tint, that of a failed one of its text
token, because the dark fill at 10% is nearly the page. Text on a soft fill ≥ 4.5:1 in both themes,
tested. `frontend-ux` rule 11 is rewritten to allow it.
A reader hears no number inside a title. An opened record says once, for a reader only, which concepts are marked in it. A copied text has no numbers.
In forced colours a mark keeps its underline and number on the page's own colour, and the button that is pressed has the system's highlight.
A print has the light theme whatever the screen has, is as long as what it holds, and leaves the sidebar and the bar of the total out.

### 4.6 States
| Where | loading | empty | error | no right |
|---|---|---|---|---|
| Search view | skeleton | start screen | "could not load", Try again | viewer reads |
| Total and records | last result dimmed, "Checking PubMed" | "Add a term to see records." / "No records." | "PubMed did not answer.", Check again, last result stays, dimmed | "Only reviewers and managers can check PubMed." |
| Records of a concept | "Counting..."; after an edit the last figure dimmed, "earlier" | no figure without a term | "Not counted", Count again; a spent quota said once | no figure |
| State line | none until read | "Not in the protocol yet" | "Could not compare with the protocol", Try again | same text |
| Sources | skeleton; Run off while the protocol's query or the list is read again | registers + Add | Try again; a failed second read keeps the rows, and nothing runs until both are read | rows without actions |

"Only reviewers and managers can check PubMed." stands in the results pane, where the total would be. The container of the state line
is always there, so that a screen reader hears each change of it. So is the one of the records, which says checking, range, failure,
refusal and why the list ended.

A list of records is of an earlier query when the text it was asked for differs from the saved query, when an edit is not saved, or
when the saved query has no checked count, as after a check that failed. It is then dimmed, "This result is about an earlier query."
is said, and the buttons are off with that reason. It is dimmed too while a new query, order or page is asked. When the saved query has 0
records no older list shows.

## 5. Slices and tests

Waves: `server | place | workspace,titles | sources | colour`. Each is safe in production alone.

| Slice | Content | Must be proved |
|---|---|---|
| `server` | R2 to R11, migration, generated types, Word wording ("Working strategy, not in the protocol") | every R3 case, a note and another database's strategy around the query; R4 kept, cleared, overwritten, concepts to text; base Q, stored T, save Q → clash; a frozen row no longer rendered the same still runs; version 1 documents stay readable by the old schema; Word prints one query after `append`; reviewer and stranger 403 on the save, stranger 404 on the reads; one version per save; two saves at once; concurrent autosave; restore finds its row; run of a frozen version after the strategy moved on; unknown version refused before any call; append-only for every role; project delete; privacy; roundtrip |
| `place` | third view, plan panel, sidebar (G F moves here), redirect of the strategy link, one guard, start rule, state line and its menu, Save to protocol with dialog and amendment; Review's entry is renamed **Sources** (no shortcut); Run stays in the workspace, does not move the person, and says "Search saved" with **Go to Sources** through the guarded navigation | guard with both dirty; view change keeps half-typed text; "Leave without saving" still sends a waiting strategy; a run with unsaved protocol edits loses none; go to field from each view; box still offered after a save; header bar sweeps |
| `workspace` | concept accordion, one box, concept counts, peer review, narrow layout | closed concept keeps typed text; suggestion arriving in a closed concept; keyboard |
| `titles` | R12 and the records list, no colour | order, seed, books, above 9,999, time out; query never in a log |
| `sources` | Articles views, planned rows, folded runs, Update search, remaining redirects; Review's entry and the workspace's Run go | alias map; each `origin`; PRISMA numbers unchanged; article form survives a view change; hidden Articles ignores its shortcuts; `shell-frame` counts 12 entries |
| `colour` | §4.5 | contrast test; fifth concept; removal keeps hues |

One E2E flow, with PubMed stubbed at the API, grows with the slices: build, save to protocol, run from Sources.
Docs in the same PR as the change: `docs/reference/current-strategy.md`, `backend/AGENTS.md` (the resolver and the writer
are the only ones), ROADMAP lines that still say searches stay outside prumo.

## 6. Decided by the builder, cost if wrong

- The protocol's query is found by its text, not by a link. Wrong: a hand edit inside the query makes the text "typed" and the next save asks; an edit around it does not.
- A save keeps what a person wrote around the query. Wrong: an old note stays in the protocol until edited.
- A query that stands inside a longer known query is not the protocol's. Wrong: a note line that happens to complete an older query makes that older one the protocol's until the next save.
- A very short query, one word alone on a line of a note, still counts as the block. Wrong: that note line is replaced by the new query.
- `question_changed` stays on after a save that changes nothing, because it cuts no version. Wrong: the notice stays until the query changes.
- A register run is the protocol's by its document too, not only by its text. Wrong: none known; without it a new printing of the same document would lose the badge.
- Typed text is never run directly. Wrong: one more click for people who typed a valid query.
- The Import menu stays in Articles beside Sources. Wrong: two ways to the same dialog.
- A PICO concept added while another concept in the strategy holds its hue is neutral until the page is opened again, because hues do not move. A removed concept does not hold one against it. Wrong: one grey PICO concept for a while, still with its number and name.
- Random is refused above 9,999: PubMed lists no more, so the draw would not be random.

## 7. Not checked

No test with users. PubMed's relevance order is its own and changes over time. The share of relevant titles in a random ten is not promised.
