---
status: stable
last_reviewed: 2027-01-01
owner: '@raphaelfh'
---

# Screening architecture

How the AI takes part in title and abstract screening: what is stored, who sees what, and which
module decides. The reasons are in [ADR 0032](../adr/0032-ai-takes-part-in-screening.md) and, for an AI
that decides alone, [ADR 0033](../adr/0033-ai-only-after-a-random-check.md); the guards every change
must keep are in [`backend/AGENTS.md`](../../backend/AGENTS.md). Paths are under `backend/app/`.

The AI is off until a manager turns it on. It reads beside the people who decide, and changes no
outcome, no count, no PRISMA box and no list of included records. The one exception is
[AI only](#ai-only), at title and abstract. At full text no AI reads.

## The screens

The frontend is under `frontend/components/screening/`; the design is
[Screening: the list is the page](../superpowers/specs/2026-12-29-screening-list-design.md).

| Tab | Address (`screeningTab`) | What it is |
| --- | --- | --- |
| Duplicates | `duplicates` | groups of copies to compare, or with `compare` the articles selected in a list; managers only |
| Title & abstract | `title_abstract` | the records of the phase, with Start |
| Full text | `full_text` | the same for full text |
| To resolve | `second_look` | what needs one more decision, of both phases |

`screeningTab=ai_check` is the result of the last random check. It is no tab: Setup and the end of a check lead to it.

- `lib/screening/place.ts` is the one reader of the address. `show=to_screen|answered|all` is the filter of a
  list; without it a list shows what is left to screen, and all records once nothing is. `read=1` is the
  queue and `article` one record. Older addresses (`all_records`, `list=1`, `status`) are replaced once.
- Screening opened without a view decides where to go once (`Landing` in `ScreeningTab.tsx`): a manager with
  groups to compare lands on Duplicates, everybody else on Title & abstract. A read that fails or is late
  means Title & abstract. The decision replaces the history entry.
- `title/RecordsPage.tsx` is the page of both phases. Its counts and filters read only the caller's own rows. The
  list asks for AI matches only once the person chose Answered or All, and only for answered rows in sight. The order
  by match comes only under AI first. Counts of missing PDFs, and their filter (`pdf`), are of the records shown that have no file and no outcome (`needsPdf`).
- An answer given on a record opened from a list goes back to that list. `title/listMemory.ts` keeps its search and
  the place of the row until it shows again; if the row has left, the next one takes the focus. Another tab or
  section forgets both. Only the queue goes on by itself.
- Lines over the rows come and go. While the pointer or the focus is in the rows, `ListFrame` keeps the rows still. Of
  the lines that only inform (`data-news`) it shows one at a time.
- A ruling has no Undo: a new one corrects it. To resolve, and the record opened from it, say what the person settled
  last with the way back (`title/LastSettled.tsx`), only while that ruling stands. The line of the last answer says it
  too while nothing was answered or taken back since. Who settled a record
  (`settled_by_name`) is served with its answers, to those who may see them, and to nobody else.
- Undo, or an answer, that takes an article with answers in data extraction or quality assessment out of the included
  ones asks first; those answers are kept (`title/useLeavesIncluded.tsx`). Before an answer or a ruling the row says it
  (`form_answers`), only to who can give one now. Before Undo `undoable.leaves_included` says it, of the one answer that
  Undo takes back: the answer before it may be an Include too.
- The page of the record I answered last has Undo, also once the line elsewhere names a record I settled since.
- With nothing left a page has one button, where the person goes on: `nextStep` in `lib/screening/home.ts`.
- PDFs are matched to their reports in the browser (`lib/screening/reportMatch.ts`); a match is only proposed.
- "Second look" is a word of the code, the API and the database. A person reads "To resolve".

## Tables

All are backend-only: no client reads them.

| Table | One row is | Changes |
| --- | --- | --- |
| `screening_policies` | one choice of a phase: who decides, `ai_match`, `match_shows`, `line` | append-only |
| `screening_ai_consents` | one time a manager let the AI read: engine, whose key, `identity`, `record_limit` | once, when it ends (`ended_at`, `ended_why`) |
| `screening_ai_runs` | one list of records to read under a consent | only `cancelled_at` |
| `screening_ai_suggestions` | what one run found on one record: `criteria`, `match`, `input_hash`, `generation_snapshot` | append-only |
| `screening_ai_checks` | one random check: `identity`, how many were drawn, its figures | once each: when it ends, is accepted, is stopped |
| `screening_ai_check_records` | one drawn record: its place in the order and the reading it is judged by | once each: when the check ends (`person_outcome`, `would_drop`), when the AI is done with it (`handled_at`, `left_because`) |
| `screening_ai_decisions` | one decision the AI made alone, with criterion and quote, or its take-back | append-only |
| `screening_ai_views` | one result shown to one person: `what`, `show_now`, `first_seen_at` | append-only; the first time stands |

The outcomes of a reading are `read`, `no_abstract` and `failed`. Rows with the outcome `ok` come
from the pre-screen that prumo had before; they are counted in Methods as earlier runs and never
shown. `ai_suggestion_id` and `ai_visible_at_decision` on `screening_decisions` and
`screening_arbitrations` are history too: nothing writes them, and each such answer has a view
`earlier`.

## Consent and reading

`services/screening_ai_reading.py` makes the offer, takes the consent and makes the runs;
`services/screening_ai_runner.py` reads.

- A manager sees the offer (how many records, the model, whose key) and sends it back. If it is no
  longer the offer, the consent is refused with the new one. The key is the manager's own or the
  project's, never the deployment's.
- The limit is the records to read at that moment and half as many again, at least 500 more.
- Sent: the review question, the numbered criteria, and the record's title, abstract, year,
  language and publication type. Not sent: authors, journal, answers, notes, key terms.
- Records without an answer are read first, in the shared starting order. A copy that waits for a
  duplicate ruling is not read, nor a record that was selected elsewhere and has no outcome.
- Records that an import adds are read after the duplicate check has ended, under the same consent.
  A manager may ask for them sooner.
- Before each call the runner asks again: is the consent open, is the AI still on, is the person
  still a manager, is the limit kept, are the criteria the same, is the key there.
- A record that fails is tried twice, then only when a manager asks. Five failures in a row stop
  the reading until a manager presses Continue.

## What a reading holds

`services/screening_ai_checks.py`, without a database or a model.

- Each criterion gets a verdict: met, not met, unclear or not mentioned. A quote counts only when it
  stands in the text that was sent. A verdict whose quotes are not found becomes unclear, and the
  loss is stored with it.
- The match is the model's overall rating, 0 to 100 (`MATCH_RULE`).
- A reply that leaves a criterion out, or gives one twice, is a failed reading.

**Identity** (`reading_identity`) is what the AI was asked: the engine, the prompt, the match rule,
the question and the criteria. `input_hash` is the text of the record that was sent. A reading is
today's when both are the same as now; otherwise it is outdated (`screening_ai_results.standing`).
The lists then give no match for it. The opened record still gives its match, quotes and sentence,
said to be from before the change and without a place among the other records. Changed criteria also
stop the reading until a manager consents again. Criteria put back as they were bring the old
readings back, and a line set by hand with them.

## Who may see a result

`screening_ai_results.may_see` is the only rule.

| | One person decides | One person, AI first | Two people decide |
| --- | --- | --- | --- |
| Before the person's own answer | only that record, on Show now, marked | yes | never |
| After it | yes, also when the answer was withdrawn | yes | once the record is decided or in conflict |

- Under AI only the first column holds, and whoever can review also sees the findings of each record
  the AI decided. After a finished check they see those of the kept records it would have dropped.
- Never while a random check is open.
- Never for a viewer, never while the AI is off, never in the minutes an answer is held. A manager
  has no other right than a reviewer.
- A reply that hides a result never says why: not read, not yet for you and waiting for a colleague
  read the same.
- `services/screening_ai_show.py` makes the replies. The view is stored and committed before the
  reply is sent.
- "After seeing the AI" is `screening_ai_differences.had_seen`: a view of that person on that record,
  no later than their answer. Methods adds every answer given after the AI alone had decided the record,
  as the list says so to everybody; a take-back does not change that.
- How far the reading is, and the line, are served to every member. Why a reading stopped is told to
  a manager only.

## One person, AI first

A choice of who decides at title and abstract: `match_shows` is `before`, which needs the AI and one
person. A choice of two people stores `after`. Nothing is answered by the AI: no answer is chosen
beforehand, and no key or button takes its suggestion.

- **The order.** `services/screening_ai_order.py` (`read_order`) gives the caller's records by match,
  from high to low, as assignment ids: `{line, above, below, not_scored}`. Every record is in one of
  the three lists, answered ones too. Without a line all scored ones are in `above`. `not_scored`
  is in the shared starting order and never says why. It is a reply of its own because it hashes
  every text; nothing of it comes with the records. To screen shows that order as groups with a heading: Above
  the line, Below the line, Not read by the AI. Without a line a single group has none. No match stands beside a record that waits for an answer.
- With any other choice it answers 409 `SCREENING_AI_NOT_IN_PHASE`. One person may ask 30 times a
  minute.
- Of each record it places it stores the view `order`: the AI gave the record its place, and nothing
  of the result was shown.
- The page ignores an id it does not know, and puts a record that the order lacks after the others. A
  new order never moves the open record. When the order fails, records come in the shared starting
  order and the page says so. The person's own sorting is not used, and what it stored stays.
- **The suggestion.** `side` in the findings is `include`, `exclude` or `unsure`; it is null under
  every other choice. Sending it stores the view `suggestion` beside `findings`. On screen it stands
  in Criteria, never on an answer button and never in a list.
- After a change of the choice the page drops every match, finding, suggestion and order it holds.

## The line

`services/screening_ai_line.py`. It parts more from less relevant records, and exists only while the
AI is on and one person decides.

- Suggested from 10 kept records on (include or maybe), of those with a reading of today: at most 5
  in 100 of them fall below it. A match at the line is above it.
- A manager may set it by hand. That counts while the AI is asked what it was asked then.
- It labels records that the person may see, and under AI first it cuts the list in two. It hides and
  excludes nothing.
- How many kept records are above it is not given while fewer than 10 are kept.

## Second look

A person reads it as To resolve. `services/screening_ai_differences.py`. A record excluded at title and abstract is listed when a
reading found nothing that speaks against it (a verdict against that lost its quote counts as
against), nobody behind the outcome had seen a result before, and
nobody answered its full text. The reading is the newest one at the time of the answer, or a later one.

- It is listed only for somebody who may see the result and can act on it. The list gives the way to
  settle it: their own answer again where they may change it, else a ruling.
- An answer or a ruling after seeing it settles it, the same one too. A newer reading does not.
- `decide` and `arbitrate` in `services/screening_review_service.py` accept it only from somebody
  who was shown it there (`shown_difference`).

## The random check

It tells how many of the records people keep the AI alone would drop. The check itself decides nothing.
`services/screening_ai_only.py` holds the pool, the run and the result; `ai_decision` in
`services/screening_ai_rule.py` is the one rule of what the AI alone would decide.

- A manager starts it in Setup, once the AI has read every record and there is a full-text step. The
  order of all records nobody touched is drawn and stored at once, with the reading of each.
- What counts is the unbroken run from the first drawn record to the tenth that is kept. A record
  passed over stops it.
- While it is open nobody is told an AI result, managers too (`check_open`), and who decides cannot
  change. `ai.title_abstract.checking` of the screening config says so to every screen: the client then
  asks for no AI result, and lists the records in the order drawn (`GET .../ai/check`).
- Other criteria or another model pause it. The earlier ones put it back.
- Its end stores the figures once. One that was given up, or kept fewer than 10, tells nothing of the AI.
- A record drawn once is in no other check with the same criteria and model.
- The client asks for the check when Setup is open or a check is. While none is open a manager's read hashes
  every abstract, so it is not asked again after each answer. `pool` null means not counted, not zero.

## AI only

A choice of who decides at title and abstract that no policy write can make. A manager does a random
check (`services/screening_ai_only.py`) and accepts its result: `accept` stores the choice with
their name. Refused without a full-text step, after changed criteria, and when the figures they read
are no longer so. Also refused, without a figure, once fewer than 10 records of the check are left
(`LEFT`): the figures over one record would say what the AI found in it before anybody answered.
Larger remains whose records all fall on one side still tell it; the figures are what a manager accepts.

- **What it decides** (`services/screening_ai_decisions.py`, `_judge`): records the check drew that
  nobody answered or saw a result of, by the reading the check pinned. One with more than half of the
  criteria unclear goes to a person; so does a record whose text changed, a possible duplicate and
  one with extraction or quality data. Why is stored in `left_because`.
- **Batches** of 200 (`decide_ai_only`), without a call to a model. New criteria or a later check
  pause them; another choice of who decides stops them for good.
- **An AI outcome is no answer.** Kind `ai`; the first answer of a person replaces it, and Undo
  brings it back. One answer is enough, also where two people decided before. It is never compared
  with people nor learned from.
- **A merged copy.** An answer of a person to a copy that was merged into the record silences the AI's
  decision, and people are asked again. Once the record has an answer at full text, the copy's answer
  no longer counts and the AI's include stands, as an include by people does
  (`LoadedAssignments._ai_speaks`). A record selected outside prumo is not excluded by the AI either.
- **On the screens.** The list says "AI: Excluded" or "AI: Kept", has the filter Excluded by AI
  (`show=ai_excluded`), and one line tells how many nobody has read. A record kept by the AI says so at full
  text. PRISMA splits the exclusions at title and abstract into by a person and by automation tools (AI).
- **Taking back** withdraws every decision but those of a record whose report has an answer at full
  text, and lets one person decide. No row of a person changes. Setup asks for its figures only where
  the AI was once let decide (`ai.title_abstract.accepted` of the screening config).
- While two people still decide, the forecast ignores an answer that has no outcome yet, so it does
  not tell what the AI found in a record one of them answered.

## Methods

`services/screening_ai_methods.py` counts rows at each read; nothing is kept as a total. Every member
gets the same figures: what was read, answers before and after seeing a result, second looks, moves of
the line, and how often the outcome fitted the findings.

- An answer counts only on a record that has an outcome.
- `ai_first` is null while nobody chose it. Of the answers given while it was the choice it counts those
  after the findings were shown, those where the match only gave the record its place, and those with
  neither: together all of them. `followed` and `not_followed` compare the answer with the last
  suggestion shown, Maybe as Include; an unsure AI counts in neither. Both are null whenever the second
  look is.
- The second look and the agreement are null, for everybody, while a title and abstract record waits
  for an answer, or while a record that the AI read has no outcome, such as one selected elsewhere.
  The Methods text then says nothing of them. An open random check holds them back too.
- `checks` names every random check, given up or not, with the figures of its end. An open one has none.
  `changed_later` counts the records whose outcome by people is another one now. `accepted_by`,
  `accepted_at` and `stopped_at` say who let the AI decide on its result, and until when.
- `ai_decisions` counts what the AI decided alone. It and `checks` are in
  `services/screening_ai_only_methods.py`.

## Endpoints

`api/v1/endpoints/screening_ai.py`, under `/api/v1`.

| Route | Who | What |
| --- | --- | --- |
| `GET /projects/{project_id}/screening/ai` | member | how far the reading is, and the line |
| `GET /projects/{project_id}/screening/ai/offer` | manager | what a consent would let the AI read |
| `POST /projects/{project_id}/screening/ai/reading` | manager | read what is not read, or continue |
| `PUT /projects/{project_id}/screening/ai/line` | manager | set the line, or go back to the suggested one |
| `POST /projects/{project_id}/screening/ai/results` | member | the match beside answered records |
| `POST /projects/{project_id}/screening/ai/differences` | member | the records for a second look |
| `POST /projects/{project_id}/screening/ai/order` | reviewer | the caller's records by AI match, under AI first only |
| `GET /projects/{project_id}/screening/ai/check` | member | how far the random check is, or its last result; for managers what an acceptance would do |
| `POST /projects/{project_id}/screening/ai/check` | manager | start, finish or give up a check |
| `POST /projects/{project_id}/screening/ai/check/missed` | reviewer | the kept records the AI would have dropped |
| `POST /projects/{project_id}/screening/ai/check/accept` | manager | let the AI decide |
| `GET /projects/{project_id}/screening/ai/decisions` | manager | how far it is, and what a take-back would do |
| `POST /projects/{project_id}/screening/ai/decisions` | manager | continue, or take everything back |
| `POST /screening/assignments/{assignment_id}/ai-findings` | member | the findings and quotes of one record |

The AI is turned on and off with who decides: `PUT /projects/{project_id}/screening/policy`.
