---
status: in_progress
last_reviewed: 2026-12-29
owner: '@raphaelfh'
---

# Screening, rethought: duplicates, a fast decision screen, and a team that may include AI — design

> **Delivery, 2027-01-01:** Every slice shipped but `ai_fulltext`.
>
> **Status:** Approved by the owner on 2026-12-24 (version R, the match after the answer, AI only
> last, the constitution clause), on the condition that every screen uses the full window and one
> header and side-panel standard: `2026-12-24-layout-standard-design.md` · Owner: @raphaelfh · Ceiling: prod
>
> **Amended 2026-12-25** at the owner's request: groups of more than two possible duplicates
> (3.3), the sides and soft colours of the answers (3.2), "One person, AI first" (3.4), where the
> AI also suggests whether to include, with its 0 to 100 score.
>
> **Amended 2026-12-29:** AI only is built. The example of section 6 had 11 kept, but the check stops at 10,
> and a share is rounded up. What was settled while building stands in section 8 under `ai_only`; the
> reasons are in [ADR 0033](../../adr/0033-ai-only-after-a-random-check.md).
>
> Our own design. For screening and deduplication it supersedes, all in
> `archive/2027-01-01-shipped-sweep/`,
> `2026-05-03-screening-and-imports-design.md`,
> `2026-10-23-screening-v1-ai-prescreen-design.md`,
> `2026-10-30-screening-workspace-design.md`, and the screening parts of
> `2026-12-20-puraite-roadmap-design.md`. Nothing in the live docs points at an
> outside proposal after it.

Marks: **[owner]** the owner decided it · **[call]** the author's choice, open to correction.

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

**Non-goals (this theme).** Early stopping and any "safe to stop" claim; linking several reports of one study (exists in Studies); finding PDFs;
three or more votes per record; asking a second person about records already decided;
user-set thresholds for duplicates; merging fields between copies; import dialogs and search (the search session); editing criteria
outside the protocol (the protocol session).

**Anti-goals.** An AI result that looks like a person's answer; an AI result shown before
a person's answer without the team having chosen it and the answer being marked; a number
about the AI that claims more than was measured; a control on the reading screen that this
record does not need; a removal, mode change or AI decision that cannot be undone or
traced; a setting that must be filled in before work can begin.

## 2. Approaches

| | What | Trade-off |
|---|---|---|
| A. Repair | Keep the five views, fix the dead ends, add modes to Settings | Cheapest, but keeps the shape people do not use |
| **B. New flow on the same ledger (recommended)** | New screens, team policy, dedup and AI role; keep the append-only decision tables and the one function that derives outcomes; delete the old screens and settings | Extraction, quality, export and PRISMA keep reading the same seam; no decision is converted |
| C. From zero | New tables and services for everything | Clean names, but every consumer moves and data is migrated for no visible gain |

## 3. What the person sees

Chosen by comparing three clickable versions with six test agents (simulated users, not
people), then merging them into the recommended one: the calm reading and home page of A, the
criteria rail of B, the list cut by the line of C.

### 3.1 Header, home and Setup

> Replaced in part on 2026-12-29 by [Screening: the list is the page](2026-12-29-screening-list-design.md): the order
> of the views, the home with its rows, All records as a view, and the name Second look, now To resolve.

The views stay in the **app header**, where screening has them today: **Title & abstract**,
**Full text**, **Duplicates**, **Second look**, always in the same place, each with the number
of records left. There is no second row of tabs. On the right: **Setup**, the bell and the panel
toggle. Header and right panel follow the layout standard, on every screen here.

The home of each phase says how many are left, has one filled button, and then quiet rows
written as sentences: who decides, AI match with its line, key terms and the text for the Methods
section open in the right panel; all records opens its own full-width view. No set-up step stands before the button.
Below, **Your last answers**: the last ten stored ones, without any AI result; on a first visit the
criteria stand there. **Setup** holds who decides, AI match and the line; key terms is its own view. Who cannot manage reads them without
the controls.

**Links.** `screeningTab` takes `title_abstract`, `full_text`, `duplicates`, `second_look` and
`all_records`. Old links keep working: `settings` opens the home with Setup, `status=conflict` opens
Second look, `status=to_screen` the home, `article` that record. The Overview links and their tests
change in the same slice.

### 3.2 Reading screen, the same in both phases

The text on the left at a readable width with the record's details beside it, the **criteria** in
the right panel, and an **answer bar** along the bottom of the content: answers on the left, the
last record's result on the right. The bar keeps its height and the answers their order and
places, whether the panel is open or not and also in Look again, where the current answer reads
"Keep Exclude" in its own place. An answer loads the next record at once.

- **Title & abstract**, left to right: `E` Exclude, `M` Maybe, `I` Include **[owner]**.
- **Full text:** the PDF. `I` Include; `E` turns the criteria in the panel into the question
  "Which criterion rules it out?", and their own digit picks the one main reason (required;
  the last one is "Other"). One list, one numbering. A bare digit never excludes. Exclude and Include keep
  their sides and the middle stays empty. Without a PDF only **Add PDF** and **Not retrieved**
  (`N`) show, neutral, sharing the full width on a phone, and `E` and `I` do nothing; `J` skips. One line repeats the person's own
  answer of the first phase, without its match. Adding a PDF answers nothing: the record stays open, now
  with `E` and `I`, and an outcome of Not retrieved stays until a person changes it.
- **Last record**, a reserved place in the bar, always with its name so it is not read as the
  open one: "Barros 2022. You: Exclude." and, on a line under it, "AI match 71" and, when the
  findings do not fit the answer, why, with **Look again** (`B`). The large number belongs only to the open record.
- **Show now** (`R`) opens the AI for the open record before the answer and marks that answer
  for good. It exists only when one person decides with the match after the answer, not under AI first
  (3.4) and not during a random check (section 6).
- **Look again**, also any answered record: the same screen with the AI open (3.5).
- **Second look** is the one place for everything that needs another reading, and says why:
  "You and Ana differ", "AI findings do not fit your answer", "Your maybe". The AI has findings,
  never an opinion there: "The AI found no reason to exclude. Randomised trial: unclear." or "The
  AI found a criterion that is not met: randomised trial."
- **All records:** search, one row per record with the answer and, once answered, the match.
- **Keys** are printed only on the answers and on Enter; the rest is in the **Keys** panel (`?`): `U` undo,
  `J`/`K` move, `1`-`9` find a criterion in the text at title/abstract
  (further ones by click; at full text a digit only picks the reason after `E`), `H` marks, `W` key terms, `L` line, Esc
  back. `?` can turn single keys off (WCAG 2.1.4). A held key does nothing, an answer key is
  ignored until 350 ms of quiet after a new record appears, and no answer key works while Setup,
  key terms, keys, a menu or a slider is open (the bar says so; Criteria does not pause them): in the prototypes a fast double press answered a record nobody had read.
- **Soft colours [owner].** Exclude, Maybe and Include carry tints of equal strength from the
  app's danger, warning and success hues (8% at rest, 14% on hover, 20% pressed), so the
  buttons favour none, also when the AI suggests one. The word stays in the text colour; the hue is on a fixed icon and the border, and
  the place is fixed, so colour is never the only sign. The recorded answer has 16% and a solid
  2 px border in its own colour. The same small icon and hue marks an answer in lists and in the
  last record; rows are never tinted. An AI result is never green or red. The rule of
  `frontend-ux` that a recorded choice is always green with a check changed in `title_screen` (2026-12-26).
- An answer that did not save stays on
  screen as "Not saved. Retry", and the queue does not run ahead of it.
- Phone: text first, answers at thumb reach, 44 px targets, criteria one tap away. Under AI first
  the findings stand below the text.

### 3.2.1 Key terms

Words worth seeing, underlined in the text and grouped under their criterion, so colour is
never the only sign. Three sources: **from the protocol** (keywords, PICO, criteria; read
live, never copied), **yours** (select words in the text, pick the criterion), **suggested by
AI** (on request; each with its reason and number of records, *Use* or *Dismiss*). A
suggestion does nothing until a person uses it, and never shows on a record that is not
answered. Terms belong to the project; showing them is personal. While two people decide, a
term one of them adds or accepts shows only to that person until both have answered, because
an underlined word tells the other what the first one thinks. They change no order and no
match, and the app claims no speed or accuracy for them.

At full text the title and the folded abstract are underlined; the PDF is not. There each term
has *Find in the PDF*, which opens the reader's search with the word in it, and words selected in
the PDF do not become a term: they are typed in Key terms.

### 3.3 Duplicates

Checked after every import, and once when an existing project first opens Screening. Certain
copies are **removed**; possible duplicates wait as groups of two or more **[owner]**; the rest
are left alone.

- **One group per screen**, only the differing rows in focus. The kept copy comes first, marked
  "Kept", and stays fixed; the others stand beside it in columns of at least 240 px and scroll.
  The app picks the kept copy and never asks which: extraction data first, then full-text
  answers, then title and abstract answers, then today's order.
- **Two copies:** `S` Same record, `D` Different. No ticks.
- **Three or more:** one question, "Which of these are the kept record?" Each other copy has a
  checkbox, "Same as the kept one", with its number, which is also its key. It starts ticked only
  when that copy matches the kept one directly. A copy joined only through another starts
  unticked and says so: "Looks like copy 2, not like the kept one".
- **`S`** removes the ticked copies and is off when nothing is ticked. A copy the person unticked
  by hand is stored as different. A copy nobody touched stores nothing and comes back as the next
  pair. The button says both: "Same record: remove 2. 1 more to compare".
- **`D`**, "None is the same", sets each copy apart from the kept one only. Those that still look
  alike come back as their own group.
- **An earlier answer** about a pair shows on the copy, "You said different on 3 Nov", which
  starts unticked; the same answer again writes nothing.
- **`U`** takes back the whole answer to the group and puts back what stood before it. `J`/`K`
  move between groups. A held key does nothing, a key waits for 350 ms of quiet after a group
  appears, the same key is not taken twice within 600 ms, and all pause while a menu, Setup or a
  confirmation is open.
- Both buttons are neutral, `D` on the left and `S` on the right.
- **Phone:** the kept copy on top, then one card per copy with only its differing rows and a
  44 px tick, both buttons at the bottom.

**Removed** lists each removal with its rule or person, and **Restore**, one copy at a time.
While a group waits, its unanswered copies that match the kept one directly stay out of the
screening queue, as long as the kept one is itself in that phase (at title/abstract, not selected
elsewhere without an outcome; at full text, kept at title/abstract), else nobody would be asked about either. A copy joined only through another
stays in, because it may be another study.
Nothing is blocked.

Only who can manage sees Duplicates, its count, Removed and Restore, as today **[call]**.

### 3.4 Who decides

One list per phase and one tick. Guidance shows only under the chosen line.

| Choice | Guidance shown |
|---|---|
| **One person** decides | Title/abstract: accepted by Cochrane, but finds fewer studies than two people. Full text: Cochrane asks for two people. |
| **One person, AI first** **[owner]** | The AI reads each record first. You then read it and answer every one. This counts as one person, not two. Seeing the AI first can sway you, even when it is wrong. Say in your report that you used it. Full text: Cochrane asks for two people. |
| **Two people** decide, without seeing each other's answers | Title/abstract: finds more studies than one person. Full text: what Cochrane asks for. Settle differences together. |
| **AI only** **[owner]** (title/abstract, under "More") | Not accepted for a review presented as systematic. |
| Tick: **AI also reads every record** and shows its match and the quotes (either phase) | You still read every record. The AI does not replace a second person. Say in your report that you used it. Hidden under AI first, which includes it. |

Full text has one more line, **No full-text step**. **Default [call]:** one person in both
phases, no AI. When two or more members can screen, the full-text line suggests "Two people"
in one click. A default becomes a stored choice at the first answer, so a new member never
flips it.

**Changing it later** is always possible and applies to what is still open. What is decided
stays decided. Before saving, one sentence says what moves: "312 decided records stay. 45
no longer wait for a second person." No answer is ever deleted.

**Two people differ.** Both see the record under Second look with both answers. Either of them,
or a manager or consensus member, records what they agreed, stored with that name.

**When the AI match shows [owner]:** the line decides, there is no separate setting. With the
tick it shows after the answer; under One person, AI first it shows before. With two people it shows only after both have answered, and a record that still waits for the second
person never shows it, whatever the setting is changed to. The test agents, the one in the
owner's role included, all ended at "after", so that is what the tick means.

**One person, AI first.** On screen: the text; Criteria open with Met, Not met or Unclear and the
quote of each; the AI's suggestion with the match, "AI suggests: Exclude. Match 18"; its own
sentence folded; then the three equal answers, none chosen. Records come by match, those not scored in
their own group after. A record without a reading can be answered at once: "The AI has not read
this record. You can answer now." Nothing is decided without the person.

**The suggestion [owner].** Under AI first, and only there, the AI says Include or Exclude
together with its score from 0 to 100. Both come from the same reading and must agree with the
findings **[call]**: Exclude needs a criterion that speaks against the record, with its quote;
when score, findings and suggestion do not fit together, or the criteria are mostly Unclear, it
says "AI is unsure" and gives no side. It is labelled as the AI's, in neutral colours, never on an
answer button, and there is no key or button that accepts it or answers several records at once
**[call]**. Methods counts how many answers followed the suggestion and how many did not.

### 3.5 AI

- **Likely relevant first** is called sorting, never AI. A small text classifier inside
  prumo, no key and no cost, learns from the person's own answers after 5 kept and 5
  excluded and reorders the rest every 25 answers. The open record never moves. With two
  people, each order comes from that person's answers only. Methods says the list was sorted.
- **AI match** (the tick, one per phase). The AI reads the text against the written criteria
  and returns, for each criterion, Met, Not met or Unclear with a literal quote, and then one
  rating from 0 to 100 of how well the text fits. It says include or exclude only
  under AI first (3.4). Shown as
  `72`, with "How well the text fits your criteria, 0 to 100. Not a probability" and its place
  among the records read so far, "Higher than 88% of the 1,648 records read by the AI". Never a percentage, confidence or accuracy.
- **Reasons.** Quotes first; a click lights the passage (page number at full text). The AI's
  own sentence is folded, because written explanations raise agreement even when wrong. A quote
  that is not in the text (after the normalising the evidence anchors already do) is dropped and the
  criterion becomes Unclear; a finding that lost its quote never sends a record to Second look.
  An exclusion
  criterion the text never touches shows "Not mentioned", not "Not met".
- **Not scored** (no abstract, no PDF, unreadable, failed) is its own group, never a low match.
- **The line**, the threshold, in both phases. No fixed cut-off carries over between reviews, so
  it comes from the person's own answers and only describes them. After 10 kept records it is
  set so that at least 95% of those kept so far are above it: "56 of the 58 records you kept so
  far are above this line. Records you have not read may differ." Before that: "No line yet. It
  appears after you keep 10 records." A person may move it, or set one by hand from the start in
  either phase; until 10 are kept its sentence is "Set by hand. Not yet compared with your own
  answers." The rule is stated beside it, and when it moves by itself one line says so: "Line
  moved from 45 to 40 after your last answers." It labels
  and sorts, never hides or excludes, and only speaks about records whose match this person may
  already see: with the tick, no label, group, order or filter tells where an unanswered
  record stands. Under AI first, the list by match cut by the line is the reading order, at title and
  abstract and at full text.
  With two people there is no line. New criteria, model or prompt recompute it **[call]**: a
  line from a random sample with a confidence bound was dropped, because 150 random records are
  enough in only 22% of reviews where 5% of records are relevant, and in 2% where 3% are.
- **Seen or not seen.** Every time the server sends any AI result about a record (match, place,
  finding, quote, label, reason), in a record or in a list, it stores who got it, for which
  phase, and when. An answer given in that phase after that is marked for good, also after Undo
  or a change of the setting, and the first answer is kept beside a changed one. The full-text
  screen does not show the first phase's match before the answer; whoever saw it earlier is
  counted apart: "N full-text answers came after that person had seen the title and abstract match".
- **Methods text** is counted from stored answers, never from the current setting: how many
  records one person and two people decided and how many wait; answers before the match, after
  it, and changed after it; how many the AI sent to Second look and how many changed; reading
  order, random at first and then learned, also said on the home screen; under AI first, three
  counts: findings shown before the answer, findings not opened but the record placed by the AI's
  order, and no AI reading, the only one that is "without the AI"; the random check when one
  was run; how many key terms the AI suggested and how many were used; the line and any move by hand. A sentence whose
  count is zero is left out.
- **Consent.** Turning it on shows the number of records, the model and whose key pays, and
  asks once per phase; choosing AI first saves the choice and the consent together; later imports are read under the same consent, up to the shown limit.
  Nobody waits for it. It also reads what was answered before it was turned on.
- **Second look** from the AI is a to-do, not an outcome. At title/abstract it lists an exclusion
  when no criterion speaks against the record; at full text also an inclusion when one does.
  The person's answer keeps counting everywhere until someone answers again, so turning the AI
  on never takes an article out of extraction. It is derived from every reading since that
  answer, so a newer reading does not clear it. At full text it also lists an exclusion whose reason does
  not fit the findings: "You excluded for: animal study. The AI found no text for that. It found:
  randomised trial, not met." With two people both see it, and what they
  agree is recorded as in "Two people differ". Changed criteria, model or prompt mark the
  results outdated and offer a new reading.

### 3.6 States

| State | What shows |
|---|---|
| Loading | Skeleton rows |
| No records | "No records yet. Records you import in Articles or Search appear here." and **Import records**, a link to Articles; a viewer sees no link. Screening has no other import control **[owner]** |
| Duplicate check running | "Checking 1,976 records for duplicates", screening already usable |
| Nothing left | "1,664 screened. 18 to resolve. 96 for full text", one button for the first that is not zero |
| Waiting for a colleague | "You are done. Ana has 210 left." |
| AI reading | "AI has read 312 of 1,664", never blocks |
| AI failed, or no key | One line with the reason and a link; screening goes on |
| The open record was removed or moved | Said once; the next one loads |
| Someone else took the last place on the record | Said once; the next one loads |
| The duplicate check failed | One line and Retry |
| The group of duplicates changed while open | Nothing is saved; said once; the new group shows |
| AI first, record not read yet | "The AI has not read this record. You can answer now." |
| The choice was changed by someone else | The new one is shown; nothing is saved over it |
| New records after finishing | "38 new records to screen"; PRISMA is marked incomplete |
| A list or record did not load | One line and Retry; header and panel stay |
| Record gone or not yours | Back to the list with one sentence |
| Duplicates, Removed, Second look or All records empty | One sentence each |
| PDF loading, or its text not readable | Said above the PDF; answers still work |
| A panel view loading or failed | Inside the panel only |
| No full-text step | The view says so, with a link to Setup for who can manage |
| Viewer | Home without the filled button and last answers; Setup read-only |
| Not a member, or gone | The app's existing no-access and not-found pages |
| Cannot screen (viewer) | The list, read-only |

## 4. Rules

1. **Entry.** A database trigger gives every article a title/abstract assignment when it is
   created or moved to a project (the browser also writes articles directly); the migration
   does it for existing ones. The function is SECURITY DEFINER with a fixed search_path and no
   EXECUTE for client roles; it fires after insert or update of `project_id` and does nothing on
   conflict, so an article moved back finds its old answers. The starting order is
   `md5(assignment id)` alone. "Enroll" and "Send to full text" go.
2. **Screening has begun** when the project has a policy row or an answer, no longer when an
   assignment exists. Every reader of the old meaning changes with it: scope, PRISMA,
   overview, protocol page and versions, the Methods eligibility sentence, external selection. It
   began at the earlier of the first policy row and the first answer. PRISMA "screened" counts
   answered records and gains `not_yet_screened`: identified = duplicates removed + other removed
   + selected elsewhere + screened + not yet screened. The external box counts active selections
   with no answer. An article selected elsewhere stays out
   of the queue by its selection, not by a missing assignment.
3. **Starting in a project that already has extraction or quality data** warns once with the
   count and offers to mark those articles as already selected, so none leaves the scope. The server refuses
   with the count until the request carries the confirmation.
4. **Outcome of a completed set of answers.** Exclude from everybody: excluded. Include or
   Maybe from everybody: kept (with a full-text step), else included if nobody said Maybe,
   else Second look. Exclude against Include or Maybe: Second look. At full text, two exclusions
   with different reasons: Second look; not retrieved from everybody: not retrieved; not
   retrieved against any other answer: Second look. A final answer wins,
   except a final Maybe with no full-text step: that is Second look too.
5. **Decided stays decided.** A record is decided when its answers satisfy any choice in force
   since its newest answer. Nothing is stamped or stored, and switching one, two, one and back
   changes no decided record. One person, AI first counts as one person.
6. **Full text.** A record kept at title/abstract gets its full-text assignment in the same
   transaction. It is live while that outcome stands: one function returns the live full-text
   assignments, and the queue, PDF matching, the missing-PDF count, PRISMA, scope and the AI all
   use it. An empty assignment blocks nothing (the
   guards test for an answer, not for an assignment); a full-text answer closes title/abstract for that record. Turning the step on does the same
   for all kept records; turning it off is refused after the first full-text answer.
7. **Included set.** With a full-text step, included there and kept at title/abstract; without,
   included at title/abstract. One function, as today.
8. **Undo** appends `withdrawn` for the person's newest answer in that phase; the one before it,
   if any, counts again. The row names the decision it withdraws and counts nowhere as an answer;
   arbitrations do not accept the value. Once a final answer exists there is no undo: a new final
   answer is recorded instead. With two people, the colleague's answer and the outcome stay hidden
   from the person until they answer another record or five minutes pass; from then on a change
   goes through Second look. Until then the record is waiting, for everyone, in
   every count, list, scope and report. A person working alone can also open any
   record and change it, until a full-text answer exists.
   A manager is blinded to the AI suggestion only on a record they have never answered, a
   withdrawn answer included.
9. **AI match.** An answer given under AI first stores whether the AI's order placed the record.
   Second look lists a record when the outcome is excluded, nobody who excluded it
   had seen that phase's result, and the findings hold no Not met inclusion and no Met
   exclusion. At full text the reverse holds too. The AI never changes an outcome.
10. **Leaving or entering the included set** by any bulk action (choice, full-text step,
    duplicate) lists the articles with extraction or quality data and asks to confirm. Data stays.
    A person's Same on a copy with full-text answers or extraction data asks the same, in place
    of today's refusal.
11. **Certain duplicates** (rule set v1): same PMID; or same DOI, title similarity of at least
    0.90, years within one, no conflict of first author or first page; or same normalised
    title, year, first author, journal, volume and first page with no conflicting identifier.
    **Possible:** same DOI with another title; same title with another DOI; title similarity of
    at least 0.85 with the same first author and years within one, or at least 0.95 alone.
    **Never paired:** a correction, erratum or retraction with its article. A preprint or a
    conference abstract is its own record **[call]**. Title similarity is the share
    of common three-letter pieces, as `pg_trgm` defines it, computed in the app. Candidates come
    only from shared PMID, shared DOI, equal normalised title, or a join on the rarest pieces,
    never from comparing all pairs (0.4 s for 2,000 records, 21 s for 20,000). The
    numbers are starting values, held by a golden set of pairs in the tests.
12. **A rule never** touches a pair a person ruled on, a copy with an answer or extraction
    work, selected elsewhere or linked to a study, or a conference-like record. In a group every removed copy must match the kept one
    directly. Restore writes `distinct`. Undo writes `cleared`, or the ruling that stood before the
    answer it takes back. When a person says Same and any of the copies were answered
    differently, the kept copy goes to Second look; with two people only after both have answered
    it, and until then the group shows only that a copy has an answer. An answer never moves from
    one record to another: a kept copy without one goes to the normal queue.
13. **PRISMA and Methods** come from the rows, and every slice carries its own part: removals by
    rule and by person count as "duplicate records removed"; "excluded by automation tools"
    counts only records an AI excluded with no person's answer; Methods names records decided
    under each choice, dates of changes, how differences were settled (only where the answers differ), duplicate rules
    version, sorting, and for AI the model, dates, role and agreement.

## 5. Building blocks

Each module owns its tables; others call its functions only.

| Module | Interface | Owns |
|---|---|---|
| Duplicates | `request(project)`, `resolve_group(shown, kept, same, different)`, `restore`, `counts` | `article_duplicate_verdicts` (+ `rule`, `rule_version`, `score`; `decided_by` nullable; exactly one of person or rule), new `article_duplicate_pairs` (possible ones), new `article_duplicate_checks` (per project: running, done or failed, rule version, when) |
| Who decides | `current`, `preview(change)`, `set(change, expected_policy_id)` | new `screening_policies` (append-only: project, phase, decides, ai_match, match_shows, line (empty: suggested), set_by, created_at) |
| Decisions | `decide`, `undo`, `resolve`, `articles_with_activity`; `assignment_states` stays the only derivation | `screening_assignments`, `screening_decisions` (+ `withdrawn`, reason id, protocol version), `screening_arbitrations` |
| Order | `order_for(project, person)` | new `screening_orders` (one row per person) |
| Screening AI | `start(phase, consent)`, `result_for(person, record)` (the only reader; stores the view), `differences`, `methods_counts` | `screening_ai_runs`, `screening_ai_suggestions` (+ `match`, findings per criterion id; its shape check no longer asks for a suggestion and a confidence; `outcome` also takes `no_pdf`, `unreadable`, `too_long`), new `screening_ai_views` (person, assignment, suggestion, when), new `screening_ai_consents` (project, phase, who, model, key owner, limit, when, ended) |
| AI only | `start_check`, `accept`, `decide_batch` | new `screening_ai_checks` (project, phase, sampled assignments, accepted by, when), new `screening_ai_decisions` (assignment, suggestion, decision, when) |
| Key terms | `visible_terms(project or record)`, `add_term`, `change_term`, `start_suggestions`, `choose` | new `screening_terms` (append-only: what a person did with a word, theirs or the AI's; protocol terms are read, not stored), new `screening_term_runs` (each request to the AI, its candidates and its snapshot) |
| Scope (consumers) | `resolve_scope`, same signature | nothing |

- **How the check runs.** An importer calls `request(project_id)`, commits, then kicks a Celery task,
  which checks the whole project. An article typed by hand is covered by the next check.
- **A group's answer** is checked under the project lock against the copies that were shown: if the
  group changed, nothing is saved. It writes one verdict row for each pair with the kept copy, never
  a chain, and returns them so Undo takes back that answer alone. No migration.
- **`ai_match` and `match_shows`** stay columns, written by the chosen line: AI first is one
  person, AI on, shown before.
- **The seen mark** is derived from `screening_ai_views`. The check that ties
  `ai_visible_at_decision` to `ai_suggestion_id` goes; both columns stay as history. An import after
  consent queues a new run under it; reading stops if that person leaves or the limit is reached.
- **New tables** state their cascade on project, article and assignment deletion; a pair read
  requires both articles in the project.
- **Existing settings.** The two count keys in `projects.settings.screening` become policy rows
  (1 to one person; 2 or 3 to two people; no full-text count to no full-text step) and go with
  `entry`; the
  AI-visibility keys go with the `ai_match` slice. Projects that never used screening get no row.
  Migrated rows take the project's first `enrolled_at` when there is one, and `set_by` is nullable.
- **Contracts.** Protocol (on `dev`, raphaelfh/prumo#1153): `protocol_facts` for criteria and
  `set_criteria`, whose caller passes the gates; a decision stores the reason's id, text and
  protocol version (nullable, read under the project lock), and counts group by the text. The slice
  that moves the AI reads to the facts deletes their two lines in `check_protocol_boundary.baseline`. Search: every received record becomes an article unless it is the same
  source id from the same source; they record it on the import run (`article_sync_runs` and
  `article_sync_events`, linked to their `search_runs`) and request a check. They switch only
  after the check is on `dev`; until then a file import still skips known PMIDs and DOIs, as today.
- **No criteria yet.** One line above the button, "No criteria yet. Add them to underline words
  and get an AI match", opens the include/exclude box, for who can manage, only while there are
  none. When the protocol has none the server accepts seven usual full-text reasons: wrong
  population, intervention or exposure, comparator, outcome, study design, publication type, other; otherwise the reasons are the criteria. The AI match needs at least one criterion. The
  stored `confidence` of an old AI answer is not a match and is never shown as one.
- **What the AI is given.** Results are current while the hash of exactly what was sent (already
  in the stored snapshot) stays the same with the same model and prompt version, not while the criteria hash does. At full text it gets
  the parsed pages, with a token limit of its own sized for papers; a paper over it is Not
  scored, with that reason.
- **Views and the panel.** A sent result counts as seen, so a closed panel requests no AI result,
  Criteria is keyed by record and phase, and key-term suggestions are neither requested nor
  counted beside an unanswered record. Findings are their own query, enabled only while Criteria is
  open for that record and never prefetched (under AI first it opens by itself, and on a phone the
  findings load with the record); record and list reads carry no AI field.
- **Kept from today:** the note (in the answer bar), batch PDF attach and the Missing PDF filter (full
  text home), exports and row checks (All records), the full-text file notice (above the PDF), the
  link to included reports (Nothing left). The rest of today's screening screens goes with the
  slice that replaces it.
- **Keys and `G`.** A letter that completes a `G` sequence never reaches a page key.
- **Security.** New tables deny all through RLS, reached only by the API. Every id is bound to
  its project in the WHERE clause. Preview and header counts, lists, order,
  filters, scope, PRISMA, overview and AI results obey blinding.
  Abstracts are untrusted: one record per AI call, no tools, closed output, rendered as text.
- **Races.** Answering takes the project row for share, setting a choice, or writing
  the first policy row, for update; removing a
  duplicate locks both assignments and rechecks answers.
- **Deleted with the slice that replaces them:** enroll and send endpoints and buttons, reviewer
  counts and their lock, `calibration/`, the AI-visibility switch and endpoint,
  `ScreeningSettings`, `DuplicatesWorkspace` and its list, their copy keys and tests.

## 6. AI only [owner: last]

The last slice: title/abstract only, only with a full-text step
(where people read), only with written criteria. It starts with a **random check** on this
review: records drawn at random from those with an abstract and no answer, answered by a person,
the AI hidden everywhere, in both phases and in Second look (pauses included), until 10 are kept or the check is given up. Then, one-sided 95%
as everywhere: "You kept 10 of 150. The AI would have dropped 1 of them. With 95% confidence, it
could drop up to 40% of the records you would keep." It is on only when 10 were kept and a named
manager, having seen that sentence, accepts it; the number and the name go to Methods. At 5%
relevant records the check takes about 200 answers, at 1% about 1,000. The AI may exclude only on
an unmet criterion with a quote found in the abstract; unsure, failed or without abstract goes to
a person. Its decisions are rows of their own, shown as "AI"; a person's answer always wins; new
criteria, model or prompt need a new check. Methods reports all of it.

## 7. Principle and record

Constitution section IX gains a clause (2.5.0): an AI may take part in a screening
outcome only in a role the team chose and stored; its result is never shown as a
person's answer; it is hidden until the person answers unless the team chose otherwise, and
then every such answer is marked; it is always reversible and counted apart in
every report. A new ADR (next free number at merge) records the reasons and sources, and replaces the two anti-goals of the older specs. Also
updated: `docs/ROADMAP.md`, `docs/reference/puraite-benchmark.md`, `README.md`,
`backend/AGENTS.md` guards, and a new `docs/reference/screening-architecture.md`.

## 8. Slices

Each is one PR, safe in production alone, with its own PRISMA and Methods part. `,` shares a
wave. The rest run one after the other: they share the screening page, the Methods text and the generated API types.

`dedup_engine, shell_frame | policy | dedup_screen | entry | title_screen | fulltext_screen | sorting | key_terms | ai_match | ai_fulltext | ai_only`

| Slice | Delivers | Accepted when |
|---|---|---|
| dedup_engine | Rules, the check, possible pairs, counts by rule | Golden set: no distinct pair removed; an answered copy never removed; a restored pair survives a new check; concurrent answer and removal cannot both win; a correction, erratum or retraction is never paired |
| shell_frame | The layout standard's frame: header in the content column, full-height sidebar, both toggles fixed in the window corners | One 48 px header and no outer margin at 1440, 1280x720, 820 and 390; each toggle moves 0 px when its side opens; every existing page still opens |
| policy | Policies, new derivation, "has begun", full-text step, resolving by the pair, undo, Who decides (inside `ScreeningSettings`, in place of the count fields, until `title_screen` moved it to the panel, 2026-12-26) | Table test of rule 4 for every pair of answers; one-two-one and two-one-two flip no outcome; preview equals result; colleague's answer never served early; both production decisions (one include, one exclude, one reviewer) read the same (fixture); the hold ends after another answer or five minutes; two undos in a row work; Calibration reads the policy until `ai_match` removes it |
| dedup_screen | Groups, Removed, Restore; the shared `SidePanel` with its first user | `S`, `D`, ticks, undo and Restore by keyboard and on a phone (E2E); A like B, B like C, A not like C: `S` untouched, then C is asked next; `D` on two and two leaves the other two as a group; undo brings back an earlier "different"; a double `S` answers one group only; the kept copy by each pair of kinds of work; a copy with full-text answers or extraction data asks first and says what leaves; Same on copies answered differently goes to Second look; the queue holds out only direct matches; first commit: "Import from PubMed" leaves Screening, and every role that can import still can from Articles and Search |
| entry | Trigger, backfill, automatic full text, the seven usual reasons on the server, the Overview's actions and counts; enroll and send deleted | A project without screening shows the same extraction, PRISMA, overview and protocol page before and after; external selection keeps its box; rules 3 and 10 ask first; a browser insert and a project move each leave exactly one assignment; turning full text off is refused after an answer |
| title_screen | Home, Setup, reading screen, Second look, All records, phone | From records and no set-up, one click then `I` stores a decision (E2E); a failed save stops the queue; a held or doubled key answers one record, and a steady quick pace (one answer every 400 ms) loses none; until `ai_match`, Calibration stays a manager view, where the AI run starts and stops, and the new screens keep showing today's suggestion under today's rules and sending its id; `G E`, `G R` on an open record store nothing; a viewer sees Setup read-only; single keys can be turned off |
| fulltext_screen | PDF, reasons, Not retrieved, Skip | A reason is required and can be changed later by mouse, touch or key; seven usual reasons work without a protocol |
| sorting | Classifier (named in the plan, its dependency declared) and order | Relevant records come earlier than at random (fixture); a colleague's answers never change my order |
| key_terms | Terms from the protocol and the person, AI suggestions, panel, marks | Selected words become a term in two actions; no suggestion is served for an unanswered record; a colleague's term is not served before both answered |
| ai_match | Match, line, findings, quotes, consent, views, Second look reason, Methods counts at title/abstract; calibration deleted; ADR, constitution, docs | With the default no response holds a match before the person's answer; a quote not in the text never reaches the screen; Undo and lists keep the mark; the Methods text equals a recount of the rows after every change of setting; a suggestion is served only under AI first, always with its score, and never one the findings contradict; with the tick nothing served tells on which side of the line an unanswered record is; one overall rating and the mean of the criteria were compared on public labelled sets, run by the owner because it spends their key |
| ai_fulltext | Match, line and findings with pages at full text | A quote opens its passage; no PDF means not scored; the full-text screen never shows the first phase's match before the answer; turning it on leaves the included set unchanged |
| ai_only | Random check and section 6 | Without 10 kept and a named acceptance nothing is decided; pausing the check shows nothing; PRISMA splits person and automation |

`title_screen`, built 2026-12-26, settled at planning:

- One press saves and the next record opens at once. Saves go one at a time, at most two are
  unsaved, and a failed one brings its record back.
- The same answer, reason and note as the person's current one stores nothing.
- Calibration belongs to Title & abstract and is reached from Setup, by managers, until `ai_match`.
- Full text kept its screen until `fulltext_screen`.

`fulltext_screen`, built 2026-12-27, settled at planning:

- Full text uses the screens of `title_screen`, told which phase they serve. A person has one answer
  queue per project and phase, so a save that waits in one phase never holds the other.
- The criteria in the panel are the numbered list before `E` too; `E` only makes its rows buttons. With
  the panel closed, or where it would cover the page, the list rises above the bar.
- Without exclusion criteria the seven usual reasons follow the inclusion criteria, numbered from 1.
- The PDF has at least 60% of the window's height at 1280x720 with the panel open, and 55% at 390x844.
- `J` at the end goes on to the first record skipped. Skips are not stored.
- Settling offers Exclude, Not retrieved and Include, with a PDF or without: one of the two may have
  had the file. Two people who exclude for different reasons go to Second look, which names both.
- Without a PDF a first answer can only be Not retrieved. This is a rule of the screen; the server
  takes any full-text answer.
- No AI on these screens until `ai_fulltext`.
- The old count fields stay in the API until the first release after this one.

`sorting`, built 2026-12-28, settled at planning:

- Sorting is on by itself, and each person has their own switch, "Likely relevant first", in Setup. No
  response tells anyone else, a manager included, whether it is on or what the order is.
- Each answer stores whether a sorted list brought its record. The mark comes from the record as it
  was opened, and a later answer to the same record repeats the first one's.
- Methods counts those answers. While two people decide and records wait it gives no figure, only how
  a list could be sorted.
- The calibration sample ends at the first record that a sorted list brought, until `ai_match` removes it.
- All records and Second look stay in the shared starting order. The home says in which order the
  person reads.
- A new order never moves the open record: the next one is the first of the new list.

`key_terms`, built 2026-12-28, settled at planning:

- Whole words match, whatever their accents, case, spelling or plural. Punctuation between them must
  be that of the term: "2.5 mg" and "diabetes, type 2" are found as written, and a term without any
  crosses none. What could never be marked is not stored. The browser and the server each have the
  rule and read the same test cases. No number is cut: "5 mg" does not
  mark the end of "2.5 mg".
- Protocol terms are only short texts and plain lists; a sentence gives none. Nothing is stored for them.
- A PDF has no marks, no digits that find a criterion and no words to select: a find instead (3.2.1).
- "Both have answered" is what frees a word: once the wait of 3.4 is over, beside a revealed record.
  A word can go again when its record leaves screening; the page says nothing of it.
- Suggestions run on the person's own or the project's key only, and send the criteria, the keywords
  and the person's own terms, never a record.
- Methods gives no figure on suggested terms, to anybody, while two people decide and records wait.
- Editing a term, and counts for terms that are not suggestions, are left out.

`ai_match`, first part (the AI beside the people), built 2026-12-28, settled at planning and review:

- "One person, AI first" is the second part, below.
- In the answer bar the match has the second line, so that the name of the record is never cut to a
  letter on a narrow screen.
- A reading is outdated when anything the AI is asked changed: the criteria, the question, the study
  designs, or the model and prompt. The words name no single cause.
- Methods gives no figure on agreement or Second look, to anybody, while a title and abstract record
  waits, or while a record that the AI read has no outcome.
- While answers go on, what the AI put in Second look is read again every 15 seconds at most, and at
  once when the person leaves the records.
- The last record on the home has no match.

`ai_match`, second part (One person, AI first), built 2026-12-29, settled at planning and building:

- Match and suggestion are two lines, not one sentence: "AI match 18", then "AI suggests: Exclude".
- On a narrow screen Criteria stands under the text of the record and is not opened over it.
- All records keeps its usual order until the person presses Sort by AI match.
- With the AI already reading, the choice needs no new consent and says that it starts no reading.
- The person's own sorting has no switch and no line on the home while AI first is the choice; what it
  learned stays.

`ai_only`, built 2026-12-29, settled at planning and building:

- The whole order is drawn and stored at the start, with the reading each record is judged by. The tenth
  kept record ends the check; a record passed over holds it.
- A record drawn once is in no other check with the same criteria and model.
- No limit is set: the named manager judges the figure. Every check goes to Methods, also one given up.
- The AI decides only records of the drawn order that nobody answered and whose AI result nobody saw.
- From the acceptance on, one answer is enough for each record, also where two people decided before.
- A copy with a person's answer that is merged into a record the AI decided gives the record back to
  people, except once its full text has an answer: then the AI's include stands.
- Taking back covers all decisions at once, but not those whose full text has an answer.
- There is no home: Setup starts the check and takes back, one line over the list tells how far the AI
  is and how many it excluded unread, and the list has the filter Excluded by AI.
- PRISMA splits the exclusions at title and abstract by a person and by automation tools.

`entry`, settled at planning:

- One release, and no way back: after its migration production only rolls forward.
- The two count keys in `projects.settings.screening` stay until after the promotion; this
  replaces "go with `entry`" in section 5.
- A second trigger, on an include or maybe at title/abstract, creates the full-text assignment.
- Rule 3 has one door, Who decides: a first answer in a project with extraction or quality data
  is refused.
- Articles marked there show as Externally selected, not in Included reports.
- A possible duplicate stays out of the queue only while its kept record is live in the phase
  and is not selected elsewhere without an outcome. This replaces "enrolled" in section 3.3:
  every article now has an assignment.

Every migration keeps the 12 assignments and 2 decisions, up and down, and leaves no new table
readable by `anon` or `authenticated`. `policy` and `entry` also update the screening seed.

Each slice updates its own steps of `screening.ui.e2e.ts` in the same PR, and tests every state of
3.6 it brings.

## 9. Risks

- **Automatic removal of a distinct record.** Narrow rules, decided copies protected,
  Restore, counts by rule. Published tools all remove some (Bateup 2026).
- **Automatic entry changing extraction for projects that do not screen.** Rule 2, and
  a test on each consumer.
- **Reading cost of the AI.** Consent per phase with the count; cancel; today's per-call limits.
- **The match steers later answers**, even when shown only after each one. The mark, the counts
  in Methods make it visible; they do not remove it.
- **The suggestion steers the person.** In a reader study of mammograms, very experienced readers
  were right 82% of the time when the AI was right and 45.5% when it was wrong (RSNA, 2 May 2023).
  The owner chose it for AI first; the guidance under that line, the quotes and the counts in
  Methods make it visible, they do not remove it.
- **The rating itself is not validated on prumo's users.** One overall rating against the mean
  of the criteria is compared on public labelled sets before `ai_match` ships; the screen claims
  nothing beyond counts of this review's own answers.
- **The line is read as a promise.** Its sentence counts what was kept and says that unread
  records may differ; no percentage of "relevant records found" appears anywhere.
- **The order is itself a hint:** less care for the last records. Setup says so.
- **AI only is misread as safe.** Section 6, the label, and the Methods text.

## 10. Sources

Cochrane Handbook ch. 4 v6.5.1 and MECIR C39 to C41; RAISE 1 to 3 v4 (Aug and Sep
2026, consultation drafts); Flemyng et al. 2025 (Cochrane, Campbell, JBI, CEE position
statement); PRISMA 2020 flow template; PRISMA-S item 16; Gartlehner 2020; Bateup 2026.
PRISMA-trAIce is used as a list of fields only: the PRISMA Executive does not endorse it.
