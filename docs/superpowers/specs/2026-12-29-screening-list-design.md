---
status: shipped
last_reviewed: 2026-12-29
owner: '@raphaelfh'
---

# Screening: the list is the page

> **Delivery, 2027-01-01:** Shipped in #1227. It stays here because it is the design in force for the screens: it amends the rethink, whose `ai_fulltext` slice is open.

**Status:** approved by the owner on 2026-12-29, from a sketch. It replaces the home and the views of
§3.1 of [Screening, rethought](2026-12-24-screening-rethink-design.md) and ships after AI first and before
the AI at full text.

## Why

The owner used the live screens and said: duplicates should be the first step; the list of articles should be
visible in Title & abstract, Full text and Second look; the role of Second look is unclear; always aim for the
simplest flow. Today the list hides behind a row called "All records", under six rows of settings.

## Approved (binding)

1. **Tabs, in the order of the work:** Duplicates, Title & abstract, Full text, To resolve. Duplicates stays manager only.
2. **Landing.** Screening opened with no view in the address: a manager lands on Duplicates while groups wait to be
   compared; everybody else, and a manager with none waiting, on Title & abstract. A link that names a view opens that view.
3. **The list is the page** of Title & abstract and of Full text. Above it one line: how many are left, Start or Continue
   (Enter), then To screen, Answered and All with their counts, and the search. A click on a row opens the record.
4. **Settings leave the page.** Who decides, reading order, AI match and key terms are in Setup. Criteria are a view of
   the right panel. The Methods text stays only in Reporting.
5. **Second look is called To resolve** everywhere a person reads it, and says in one sentence what it holds.
6. **Two people:** the blinding rules do not change. Before the own answer: neither the colleague's answer nor the AI.
   After it, while the colleague is awaited: only the own answer. Agreed: the outcome and the AI. Differ: both answers and
   the AI, in To resolve. A manager has no extra view. AI first exists only with one person deciding.

## Choices left to the builder's side, settled here

- **One page, not two.** The home and All records become one component per phase. `all_records`, `list=1` and the
  legacy `status` addresses are replaced once by the new address, as `screeningPlace` does today; `pdf` keeps working.
- **The filter lives in the address** (`show=to_screen|answered|all`), so Back from a record returns to it, with the
  search text and the scroll place kept as today. Default: To screen while something is left, else All.
  To screen = `inMyQueue`. Answered = the person's own answer exists, newest first. All = every record, with today's
  flags. Counts and filters use only what the caller's own rows already say, so no number tells of a colleague.
- **A viewer** has no queue: no Start, no filter, the outcome column, and the line "N records. M decided."
- **Columns follow the filter.** To screen shows no empty "Your answer" and "AI match" columns: the title gets the room.
- **What needs a person stays on the page; what is only a setting does not.** Under the top line, at most one quiet line
  for each of these and only while true: an answer not saved (with Retry), the last record with Undo, a duplicate check
  running or failed, copies held, the AI reading in progress, stopped or failed, an order that did not load (Retry), a
  line that moved, no criteria yet, texts without a PDF. Nothing true, nothing drawn: no reserved empty space.
- **Setup** gets the reading order's sentence beside its switch, and a way to Key terms with the count.
- **Nothing left:** the line says it, with the next step as the one button (To resolve, Full text, Title & abstract or
  Compare duplicates); the list below shows All.
- **`second_look` stays** as the address value, API field and stored word: links in e-mails, bookmarks and the
  database use it. Only what a person reads changes: tab, page, buttons, Overview, Methods, notifications, the MCP guide.
- **To resolve** keeps its list, reasons and answers. Under its title, one sentence: what comes here (people differed,
  an exclusion the AI found no reason for, a Maybe, copies answered differently). It names the AI only where the
  AI is on. The empty page says the same in the future tense, not just "nothing".
- **An answer on a record opened from the list returns to the list**, with its filter and search, on the row that took
  its place. Only Start goes on from record to record.
- **Rows do not move under the person.** What is checked is said in the head of the table, and the list makes up for a
  line that comes or goes over it. Lines that only inform show one at a time.
- **The duplicate check has its line on Title & abstract only.** Missing PDFs are counted, and shown, among the records of
  the filter.
- **AI matches wait for a choice.** A list that shows All because nothing is left asks for none until Answered or All
  is pressed: what is asked for counts as shown.
- **The Duplicates tab has its count** of groups that wait, from the read the tab already makes.
- **Landing must not flicker** nor move somebody who already went elsewhere: decide once per entry, when the check has
  been read; a failed read means Title & abstract. It replaces the history entry, so Back leaves Screening.
- **Phone (390):** one line for the count and Start, filters that fit without wrapping, cards; no horizontal scroll.
- **Deleted in the same PR:** HomeRows, LastAnswers, the Methods view of the panel, the old views, their copy and tests.

## Must hold

- No request, count, order, timing or empty state tells a person an AI result or a colleague's answer they may not
  see. The list asks for AI results only for rows on screen that the person answered, as today; what is asked for counts
  as shown, so Answered must not ask for more than All did.
- 20,000 records: the page opens and filters as fast as All records does today.
- Keyboard: Enter starts, `/` searches, arrows and Enter in the list, `L` the line, `W` terms, `?` keys; Enter on a focused
  row opens the row, never Start. Focus returns to the row one came from.
- An answer never comes from a click in the list.
- Include right and green, Exclude left and red, both soft; the list never colours a row by the AI.
