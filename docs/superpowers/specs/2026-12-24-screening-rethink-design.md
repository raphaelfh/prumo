---
status: draft
last_reviewed: 2026-12-24
owner: '@raphaelfh'
---

# Screening, rethought: duplicates, a fast decision screen, and a team that may include AI — design

> **Status:** Draft, waiting for the owner's approval · Owner: @raphaelfh · Ceiling: prod
>
> Our own design. Once approved it supersedes, for screening and deduplication,
> `2026-05-03-screening-and-imports-design.md`,
> `2026-10-23-screening-v1-ai-prescreen-design.md`,
> `2026-10-30-screening-workspace-design.md`, and the screening parts of
> `2026-12-20-puraite-roadmap-design.md`. Nothing in the live docs points at an
> outside proposal after it.

Marks: **[owner]** the owner decided it · **[ask]** open, the owner decides ·
**[call]** the author's choice, open to correction.

## 1. Why

Nobody gets into screening. Production (read-only, 2026-12-24) has 8 projects and
2 screening decisions; the largest project, 1,976 records, never entered it. A
person meets about 8 clicks over 3 tabs before the first decision, and then dead
ends: a team of two cannot resolve its own conflict, a solo "maybe" never comes
back, nothing can be undone, and reviewer counts lock.

**Goal.** From imported records to an included set with one button to start, the
duplicates already out, AI helping where it is honest, and one sentence that says
who decides.

**Success, checkable:** a project with records and nothing set up reaches its
first decision in one click from the Screening page; a team of two finishes a
review without a third person; every number in PRISMA and every sentence in Methods
comes from stored rows; the two existing decisions read the same before and after.

**Non-goals (this theme).** Early stopping and any "safe to stop" claim; AI at full
text; linking several reports of one study (exists in Studies); finding PDFs;
three or more votes per record; asking a second person about records already decided;
user-set matching thresholds; merging fields
between copies; import dialogs and search (the search session); editing criteria
outside the protocol (the protocol session).

**Anti-goals.** An AI answer that looks like a person's; an AI answer shown before
a person's vote; a removal, mode change or AI decision that cannot be undone or
traced; a setting that must be filled in before work can begin.

## 2. Approaches

| | What | Trade-off |
|---|---|---|
| A. Repair | Keep the five tabs, fix the dead ends, add modes to Settings | Cheapest, but keeps the shape people do not use |
| **B. New flow on the same ledger (recommended)** | New screens, team policy, dedup and AI role; keep the append-only decision tables and the one function that derives outcomes; delete the old screens and settings | Extraction, quality, export and PRISMA keep reading the same seam; no decision is converted |
| C. From zero | New tables and services for everything | Clean names, but every consumer moves and data is migrated for no visible gain |

## 3. What the person sees

Five ideas to learn: **Include / Maybe / Exclude**, **Duplicates**, **To resolve**,
**Who decides**, **AI check**. Everything else is behaviour without a name.

### 3.1 Home of Screening

Pill tabs, each number is work left: **Title & abstract** `1,124 left` · **Full text**
`58 left` · **Duplicates** `12` · **Who decides**. Under them one sentence: "One person
decides. You see every record, likely relevant ones first. *Change*". Then the one filled
button, **Start screening** or **Continue screening**, and the list with the filters To
screen, To resolve, Included, Excluded, All. No set-up step stands before the button.
Who cannot manage sees the sentence without *Change*.

### 3.2 Decision screen

One record at a time, opened by the button or a row, left with Esc or Back to the same
place in the list. Title, authors, journal, year, source; abstract at reading size;
criteria beside it. Words from the protocol's criteria and keywords are underlined in the
abstract (solid for include, dotted for exclude; `H` hides them), never words taken from an
AI answer.

- **Title & abstract:** `I` Include, `M` Maybe, `E` Exclude, one key each, then the next
  record. A digit excludes with that reason; the reason is optional.
- **Full text:** the PDF beside criteria and reasons. `I` Include; `E`, then a digit for the
  one main reason (required); or **Not retrieved**. No Maybe. `J` skips. Records with a PDF
  come first; "Add PDFs (38 missing)" opens the existing batch dialog.
- `U` takes back the newest answer and returns to it. "541 of 1,664".
- No decision button is filled, so none is suggested. An answer that did not save stays on
  screen as "Not saved. Retry", and the queue does not run ahead of it.
- Phone: three buttons at thumb reach (default size, 44 px target), Undo on top, criteria folded.

**To resolve** is the one place for everything that needs another look, and each record says
why: "You disagree", "AI would keep it", "Your maybe". It is offered when the queue ends and
is always a filter.

### 3.3 Duplicates

Checked after every import, and once when an existing project first opens Screening. Certain
copies are **removed**; possible duplicates wait as groups; the rest are left alone. A group
shows the copies side by side with only the differing rows in focus: `S` Same record, `D`
Different. The app keeps the most complete copy and never asks which. **Removed** lists each
removal with its rule or person, and **Restore**. While a group waits, only the copy that
would be kept is in the screening queue, so nobody reads a record twice; nothing is blocked.

### 3.4 Who decides

One list per phase and one tick. Guidance shows only under the chosen line.

| Choice | Guidance shown |
|---|---|
| **One person** decides | Title/abstract: accepted by Cochrane, but finds fewer studies than two people. Full text: Cochrane asks for two people. |
| **Two people** decide, without seeing each other's answers | What Cochrane asks for at full text. Settle differences together. |
| **AI only** **[ask]** (title/abstract, under "More") | Not accepted for a review presented as systematic. |
| Tick: **AI also reads every record and flags exclusions it would keep** (title/abstract) | You still read every record. The AI does not replace a second person. Say in your report that you used it. |

Full text has one more line, **No full-text step**. **Default [call]:** one person in both
phases, no AI. When two or more members can screen, the full-text line suggests "Two people"
in one click. A default becomes a stored choice at the first answer, so a new member never
flips it.

**Changing it later** is always possible and applies to what is still open. What is decided
stays decided. Before saving, one sentence says what moves: "312 decided records stay. 45 with
one answer become final." No answer is ever deleted.

**Two people differ.** Both see the record under To resolve with both answers. Either of them,
or a manager or consensus member, records what they agreed, stored with that name.

### 3.5 AI

- **Likely relevant first** is called sorting, never AI. A small text classifier inside
  prumo, no key and no cost, learns from the person's own answers after 5 kept and 5
  excluded and reorders the rest every 25 answers. The open record never moves. With two
  people, each order comes from that person's answers only. Methods says the list was sorted.
- **AI check** (the tick). Turning it on shows the number of records, the model and whose
  key pays, and asks once; later imports are read under the same consent, up to the shown
  limit. Nobody waits for it and nobody sees an AI answer before answering. An exclusion the
  AI would keep goes to To resolve with the criteria and the quotes from the abstract; the
  person's next answer is final. It also reads what was excluded before it was turned on.
  Changed criteria, model or prompt mark its answers outdated and offer a new reading, but a
  record already under To resolve stays there until a person answers. Records it could not
  read are counted. At the end one line says "The AI would have missed 2 of 21 included".

### 3.6 States

| State | What shows |
|---|---|
| Loading | Skeleton rows |
| No records | "No records yet" and **Import records** |
| Duplicate check running | "Checking 1,976 records for duplicates", screening already usable |
| Nothing left | "1,664 screened. 18 to resolve. 96 for full text", one button for the first that is not zero |
| Waiting for a colleague | "You are done. Ana has 210 left." |
| AI reading | "AI has read 312 of 1,664", never blocks |
| AI failed, or no key | One line with the reason and a link; screening goes on |
| New records after finishing | "38 new records to screen"; PRISMA is marked incomplete |
| Not a member, or gone | The app's existing no-access and not-found pages |
| Cannot screen (viewer) | The list, read-only |

## 4. Rules

1. **Entry.** A database trigger gives every article a title/abstract assignment when it is
   created or moved to a project (the browser also writes articles directly); the migration
   does it for existing ones. "Enroll" and "Send to full text" go.
2. **Screening has begun** when the project has a policy row or an answer, no longer when an
   assignment exists. Every reader of the old meaning changes with it: scope, PRISMA,
   overview, protocol page and versions, external selection. PRISMA "screened" counts
   answered records; the rest are "not yet screened". An article selected elsewhere stays out
   of the queue by its selection, not by a missing assignment.
3. **Starting in a project that already has extraction or quality data** warns once with the
   count and offers to mark those articles as already selected, so none leaves the scope.
4. **Outcome of a completed set of answers.** Exclude from everybody: excluded. Include or
   Maybe from everybody: kept (with a full-text step), else included if nobody said Maybe,
   else To resolve. Exclude against Include or Maybe: To resolve. A final answer wins.
5. **Decided stays decided.** A record is decided when its answers satisfy any choice in force
   since its newest answer. Nothing is stamped or stored, and switching one, two, one and back
   changes no decided record.
6. **Full text.** A record kept at title/abstract gets its full-text assignment in the same
   transaction. It is live while that outcome stands. An empty assignment blocks nothing; a
   full-text answer closes title/abstract for that record. Turning the step on does the same
   for all kept records; turning it off is refused after the first full-text answer.
7. **Included set.** With a full-text step, included there and kept at title/abstract; without,
   included at title/abstract. One function, as today.
8. **Undo** appends `withdrawn` for the person's newest answer in that phase; the derivation
   then ignores that person for the record. With two people, the colleague's answer and the
   outcome stay hidden from the person until they answer another record or five minutes pass;
   from then on a change goes through To resolve. A person working alone can also open any
   record and change it, until a full-text answer exists.
9. **AI check.** To resolve holds a record when the outcome is excluded, nobody who excluded it
   had seen the AI, and an AI answer says include or maybe. It never takes a record out of the
   included set.
10. **Leaving or entering the included set** by any bulk action (choice, full-text step,
    duplicate) lists the articles with extraction or quality data and asks to confirm. Data stays.
11. **Certain duplicates** (rule set v1): same PMID; or same DOI, title similarity of at least
    0.90, years within one, no conflict of first author or first page; or same normalised
    title, year, first author, journal, volume and first page with no conflicting identifier.
    **Possible:** same DOI with another title; same title with another DOI; title similarity of
    at least 0.85 with the same first author and years within one, or at least 0.95 alone.
    **Never paired:** a correction, erratum or retraction with its article. A preprint or a
    conference abstract is its own record **[call]**. The numbers are starting values, held by
    a golden set of pairs in the tests.
12. **A rule never** touches a pair a person ruled on, a copy with an answer or extraction
    work, or a conference-like record. In a group every removed copy must match the kept one
    directly. Restore writes "different". When a person says Same and both copies were
    answered differently, the kept copy goes to To resolve.
13. **PRISMA and Methods** come from the rows, and every slice carries its own part: removals by
    rule and by person count as "duplicate records removed"; "excluded by automation tools"
    counts only records an AI excluded with no person's answer; Methods names records decided
    under each choice, dates of changes, how differences were settled, duplicate rules
    version, sorting, and for AI the model, dates, role and agreement.

## 5. Building blocks

Each module owns its tables; others call its functions only.

| Module | Interface | Owns |
|---|---|---|
| Duplicates | `check(project, article_ids)`, `rule`, `restore`, `counts` | `article_duplicate_verdicts` (+ `rule`, `rule_version`, `score`; `decided_by` nullable; exactly one of person or rule), new `article_duplicate_pairs` (possible ones) |
| Who decides | `current`, `preview(change)`, `set(change, expected_policy_id)` | new `screening_policies` (append-only: project, phase, decides, ai_check, set_by, created_at) |
| Decisions | `decide`, `undo`, `resolve`, `articles_with_activity`; `assignment_states` stays the only derivation | `screening_assignments`, `screening_decisions` (+ `withdrawn`, reason id, protocol version), `screening_arbitrations` |
| Order | `order_for(project, person)` | new `screening_orders` (one row per person) |
| Screening AI | `start(consent)`, `current_answers`, `agreement` | `screening_ai_runs`, `screening_ai_suggestions` |
| Scope (consumers) | `resolve_scope`, same signature | nothing |

- **Existing settings.** The two count keys in `projects.settings.screening` become policy rows
  (1 to one person; 2 or 3 to two people; no full-text count to no full-text step) and go; the
  AI-visibility keys go with the `ai_check` slice. Projects that never used screening get no row.
- **Contracts (agreed with the sessions, provisional).** Protocol: `protocol_facts` for criteria
  and `set_criteria`; a decision stores the reason's id, text and protocol version, and counts
  group by the text. Search: every received record becomes an article unless it is the same
  source id from the same source; they record it on the import run (`article_sync_runs` and
  `article_sync_events`, linked to their `search_runs`) and call `check`. They switch only
  after `check` is on `dev`; until then a file import still skips known PMIDs and DOIs, as today.
- **No criteria yet.** One line above the button, "No criteria yet. Add them to underline words
  and use the AI check", opens the include/exclude box (or the protocol page until
  `set_criteria` exists). The server accepts seven usual full-text reasons when the protocol
  has none. The AI check needs at least one criterion.
- **Security.** New tables deny all through RLS, reached only by the API. Every id is bound to
  its project in the WHERE clause. Preview counts, order, filters and AI answers obey blinding.
  Abstracts are untrusted: one record per AI call, no tools, closed output, rendered as text.
- **Races.** Answering takes the project row for share, setting a choice for update; removing a
  duplicate locks both assignments and rechecks answers.
- **Deleted with the slice that replaces them:** enroll and send endpoints and buttons, reviewer
  counts and their lock, `calibration/`, the AI-visibility switch and endpoint,
  `ScreeningSettings`, `DuplicatesWorkspace` and its list, their copy keys and tests.

## 6. AI only [ask]

If the owner wants it, it is the last slice: title/abstract only, only with a full-text step
(where people read), only with written criteria. It starts with a **check on this review**:
records drawn at random and unsorted, answered by a person who does not see the AI, 100 and
then 50 at a time until at least 10 are kept. Then: "You kept 11. The AI would have dropped 1.
The true miss rate could be as high as 41%." Under 10 kept it stays off. The AI may exclude only
on an unmet criterion with a quote found in the abstract; unsure, failed or without abstract
goes to a person. Its decisions are rows of their own, shown as "AI"; a person's answer always
wins; new criteria, model or prompt need a new check. Methods reports all of it.

## 7. Principle and record

Constitution section IX gains a clause (2.5.0): an AI may take part in a screening
outcome only in a role the team chose and stored; its answer is never shown as a
person's, never before a person's vote where a person votes, is always reversible,
and is counted apart in every report. A new ADR (next free number at merge) records
the reasons and sources, and replaces the two anti-goals of the older specs. Also
updated: `docs/ROADMAP.md`, `docs/reference/puraite-benchmark.md`, `README.md`,
`backend/AGENTS.md` guards, and a new `docs/reference/screening-architecture.md`.

## 8. Slices

Each is one PR, safe in production alone, with its own PRISMA and Methods part. `|` is a wave.

`dedup_engine | policy, dedup_screen | entry | title_screen | fulltext_screen, sorting | ai_check | ai_only (if approved)`

| Slice | Delivers | Accepted when |
|---|---|---|
| dedup_engine | Rules, `check`, possible pairs, counts by rule | Golden set: no distinct pair removed; an answered copy never removed; a restored pair survives a new check; concurrent answer and removal cannot both win |
| policy | Policies, new derivation, "has begun", full-text step, resolving by the pair, undo, Who decides view | Table test of rule 4 for every pair of answers; one-two-one and two-one-two flip no outcome; preview equals result; colleague's answer never served early; both production decisions read the same (fixture) |
| dedup_screen | Groups, Removed, Restore | `S`, `D`, undo and Restore by keyboard and on a phone (E2E) |
| entry | Trigger, backfill, automatic full text; enroll and send deleted | A project without screening shows the same extraction, PRISMA, overview and protocol page before and after; external selection keeps its box; rules 3 and 10 ask first |
| title_screen | Home, decision screen, To resolve, criteria line, phone | From records and no set-up, one click then `I` stores a decision (E2E); a failed save stops the queue |
| fulltext_screen | PDF, reasons, Not retrieved, Skip | A reason is required; seven usual reasons work without a protocol |
| sorting | Classifier and order | Relevant records come earlier than at random (fixture); a colleague's answers never change my order |
| ai_check | The tick, consent, To resolve reason, agreement line; calibration deleted; ADR, constitution, docs | No response holds an AI answer before the person's; an open record survives a criteria change (stubs only) |
| ai_only | Section 6 | Without a passed check nothing is decided; PRISMA splits person and automation |

## 9. Risks

- **Automatic removal of a distinct record.** Narrow rules, decided copies protected,
  Restore, counts by rule. Published tools all remove some (Bateup 2026).
- **Automatic entry changing extraction for projects that do not screen.** Rule 2, and
  a test on each consumer.
- **Reading cost of the AI check.** Consent with the count; cancel; today's per-call limits.
- **AI only is misread as safe.** Section 6, the label, and the Methods text.

## 10. Sources

Cochrane Handbook ch. 4 v6.5.1 and MECIR C39 to C41; RAISE 1 to 3 v4 (Aug and Sep
2026, consultation drafts); Flemyng et al. 2025 (Cochrane, Campbell, JBI, CEE position
statement); PRISMA 2020 flow template; PRISMA-S item 16; Gartlehner 2020; Bateup 2026.
PRISMA-trAIce is used as a list of fields only: the PRISMA Executive does not endorse it.
