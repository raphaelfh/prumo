---
status: shipped
last_reviewed: 2026-12-27
owner: '@raphaelfh'
shipped_on: 2026-12-28
---

# Screening rethink: the full-text screens — implementation plan (slice `fulltext_screen`)

> **Archived: historical record, not the current state.** Shipped in #1190.

> **For agentic workers:** use superpowers:subagent-driven-development, one task at a time.

**Goal:** a person reads the PDF and answers with one key: Include, or Exclude with one main reason. Without a PDF they add one, say Not retrieved, or skip. Done when a reason is required and can be changed later by mouse, touch or key, and seven usual reasons work without a protocol.

**Architecture:** Full text uses the screens of `title_screen`: the same home, reading frame, answer bar, Second look and All records, each told which phase it serves. The answer queue exists once per person, project and phase. New parts are only what the phase adds: the PDF, the question for the reason, Add PDF, Not retrieved and Skip. Each view of the old full-text workspace is replaced in the task that builds the new one; the last task but one deletes what is left.

**Spec:** `docs/superpowers/specs/2026-12-24-screening-rethink-design.md` (3.2, 3.5, 3.6, section 4 rules 4, 6 and 8, section 5 "No criteria yet", row `fulltext_screen` of section 8). **Look:** prototype version R and `layout-standard.md` in `.superpowers/sdd/2026-12-24-screening-rethink/` of the worktree `screening-rethink`. Where they differ, the spec wins.

## Global constraints

- English only, simple words, copy only in `frontend/lib/copy/`. Commits are conventional and end with the `Co-Authored-By` line of the session. Stage your own files by name; never `git add -A`, stash, switch branch or push. Never: `make db-fresh`, `make reset-db`, `supabase db reset`, `alembic stamp`, `scripts/fitness/run_all.sh`, `test_fitness_run_all.py`, real AI models, printing `backend/.env`.
- Before any backend test, from `backend/`: `uv run python -c "from sqlalchemy.engine import make_url as u; from app.core.config import settings as s; print(u(s.async_database_url).database, u(s.migration_database_url).database)"` prints `prumo_dedup_test` twice, or stop.
- **The screening set:** `uv run pytest tests/integration -q -k "screening or prisma or overview or scope or reporting or external_selection or duplicate or protocol or batch or article_file_match or identified_by_source"`. Once at the end of Task 1; single files before that.
- **Frontend gates**, from the repo root: `npm run typecheck`, `npm run lint`, `npm run test:run`, `npx knip --no-tag-hints`, `npx knip --production --no-tag-hints`, `python3 scripts/fitness/check_copy_keys.py`. The last three may fail between Task 2 and the end of Task 8, because new code has no reader yet. Everything is green at the end of Task 8.
- A public schema change runs `npm run generate:api-types` from the repo root and commits the diff.
- React Compiler: no `try/finally` or `throw` inside `try` in a component or hook; destructure any `*Ref` prop; bind a computed key to a const first.
- **Tests do not depend on the speed of the machine:** hold the replies and stop the clock with `frontend/test/helpers/answerClock.ts`, `answerQueueServer.ts` and `settleRequests.ts`. No check depends on the system font. A save is shown as saved only when it is.
- **No migration, and nothing stored is deleted.** If one turns out to be needed, stop and say why; its number is 0117 and it may lose no decision, note or history.
- Another session is moving Search into Planning. Do not touch `Topbar.tsx`; keep edits to `copy/navigation.ts`, `SectionViewSwitcher.tsx` and `shell-frame.ui.e2e.ts` to the lines named here.
- Extend the `title_screen` parts for the phase; never copy one. Names marked **new** do not exist yet. Every other name was read in the code.

## Today's screens: kept, changed, deleted

`frontend/components/screening/`:

| File | Fate |
|---|---|
| `ScreeningWorkspace`, `AssignmentView`, `ScreeningRecordPanel`, `ConflictRulingForm`, `DecisionButtons`, `ScreeningStatusViews`, `FullTextDecisionPane`, `FullTextRecordView`, `ScreeningRecordList`, `CriteriaPanel` | deleted (Task 8). The type `ScreeningCriteria` moves to `title/CriteriaView` first (Task 4) |
| `ShortcutsHelp` | already gone; nothing to do |
| `ScreeningRecordTable` | deleted; `downloadCsv` and `RecordBulkBar` move to `RecordBulkBar.tsx` (**new** file, Task 7) |
| `ScreeningTab` | changed: Full text goes through the same views as Title & abstract (Tasks 5 to 7) |
| `ScreeningToolbarActions` | changed: `OpenIncludedReportsLink`, `ExportExcludedReportsButton`, `MissingPdfsShortcut` stay; `StartScreeningButton` goes |
| `BatchPdfAttachDialog` | kept; only its words change (Decision 9); opened from the full-text home and list |
| `FullTextFileNotice` | kept, above the PDF; its `showMissing` part goes, because the no-PDF screen says it |
| `ScreeningParts` | changed: `RecordBody` goes; the rest stays |
| `RecordMeta` | changed: what only `RecordBody` used goes; `RecordLink` stays |
| `RecordStatusChip`, `DecisionNote`, `StructuredAbstract`, `AiSuggestionPanel`, `WhoDecides`, `SetupButton`, `SingleKeysSwitch`, `calibration/*`, `duplicates/*` | kept |
| `title/{RecordFrame,TitleRecord,OpenedRecord,AnswerBar,AnswerMark,LastRecord,KeysView,Announcer,SecondLook,SettleAnswers,AllRecords,RecordRows,TitleHome,HomeRows,LastAnswers,NothingLeft,SetupView,RecordDetails,CriteriaView}` | changed: they learn the phase |
| `title/{ListFrame,RecordGone}` | kept |
| `__tests__/screeningWorkspace.fixtures.tsx` | changed: kept suites and `test/helpers/{openedRecord,duplicatesView}.tsx` use it. `renderWorkspace` and what only the old screen uses go; the row, config and server helpers stay. Renamed `screening.fixtures.tsx` in Task 8 |

The folder keeps the name `title/`: renaming it would hide the real change in the diff. The new full-text parts go in `frontend/components/screening/fulltext/` (**new**).

| Elsewhere | Fate |
|---|---|
| `lib/screening/{answerQueue,answerWrite,answerQueues,notices,recordMode,home,place,errors}.ts`, `hooks/screening/{useAnswerQueue,useAnswerKeys}.ts` | changed |
| `lib/screening/pdfFilter.ts`, `useBatchAttach`, `useMatchArticleFiles`, `useScreeningCounts`, `useScreeningAssignment`, `useScreeningRecords`, `useArticleScreeningStages` | kept |
| `useKeyGuard`, `useScreeningMutations`, `useUndoAnswer`, `lib/screening/keymap.ts`, `test/helpers/keyGuard.ts` | deleted with their tests |
| `lib/screening/records.ts` | changed: `inMyQueue`, `isReadOnly`, `secondLookRows` and the CSV functions stay; status views, column filters, `nextToScreen` and `progress` go when knip finds no reader |
| `pdf-viewer/{PrumoPdfViewer,primitives/Viewer,hooks/useDocumentLoader,ui/ErrorState}`, `components/runs/RunPdfContent`, `components/extraction/DocumentSwitcher` | changed: Decision 8. The run screens use them too and keep their behaviour, except the better failure message and a scroll box the keyboard can reach |
| `components/articles/ArticleDocumentsBody`, `ArticleFileUploadDialogNew`, `usePdfPanel`, `ListDetailSplitShell` | kept; other pages use them |
| `RunSplitShell` | changed: its nested form goes, if `FullTextRecordView` was its only user |
| `project_overview_actions.py` | changed: Decision 20 |

Tests of a deleted file go with it. The task that replaces a view (5, 6 or 7) moves the cases that still hold to the test of the new screen; its report lists each case and where it went.

## Decisions

### Saving

1. **One answer queue per person, project and phase.** `answerQueues.ts` adds the phase to its key; `useAnswerQueue(projectId, phase)` gives it to `connect`, to the list, to Undo and to the toast's id and address.
   - **They cannot cross:** each queue is fed only by its own phase's list, and assignment ids differ by phase. A record read does not say its phase and needs no filter: `seen` and `lost` move nothing for an id the queue does not list, and `seen` learns the stored note always, also before the list is there. Each queue has its own failure, notes and Undo, so `U` at full text never takes back a title/abstract answer.
   - **Listening is not reading.** `Announcer`, `UnsavedLine` and the guards hear both queues. `useAnswerQueue` reads the full-text list only when the config is read and `whoDecides(config).full_text` is `one_person` or `two_people`; else the server refuses it, so nothing is asked and its `listStale` is not said. Title/abstract reads as today.
   - Both may send at the same moment, after a change of view. The server puts them in order (project row, article, title/abstract assignment, full-text assignment); the one that loses is refused, said once, and its queue goes on.
   - A stored answer still refreshes both phases, because one changes the other.
   - **A failure is seen from everywhere in Screening.** `UnsavedLine` names the phase and the record, "Full text, not saved: Barros 2022. Retry", one line per phase that failed; tests that quote its old words change with it. The lists, Duplicates and Calibration show it for both phases; the home and the reading screen show the other phase's, above the content. Retry opens it in its own phase.
2. **The reason travels with the answer.** `GivenAnswer`, `FailedAnswer` and `given` gain `exclusionReason` (**new**). `bodyOf` sends it. `isStored`, `hasArrived` and `settledByColleague` compare it: today they look at the decision only, so a lost reply would count another reason as stored. `SETTLED_DIFFERENTLY` carries the reason too, and says it: "A colleague settled this record as Exclude, Wrong outcome, meanwhile."
3. **A reason the protocol no longer has** (409 `SCREENING_UNKNOWN_EXCLUSION_REASON`): the group in `errors.ts` changes from `stay` to `look_again`. The record comes back not saved, its reasons are read again, and the person picks again. Retry would only fail again. The text loses "Reload": "The protocol's exclusion reasons changed. Pick again."

### The reason

4. **The server gives the list of reasons.** `exclusion_reasons_for` at full text returns:
   - with exclusion criteria: each inclusion criterion as "Not met: …", then the exclusion criteria, then "Other";
   - without exclusion criteria: the seven usual reasons, as today.
   - Why "Not met": an unmet inclusion criterion is the most common reason. Stored word for word it would read the wrong way round in PRISMA and the CSV ("excluded: adults with heart failure").
   - The word is "Other", as today, not "Other reason": stored rows and PRISMA already group by it. The same text appears once. A text over 1000 characters, the limit of an answer, is cut to it, so what is offered is always accepted.
   - **A reason that stands on the record stays usable** after it left the protocol. `decide` also accepts the reason of the caller's own current answer; `arbitrate` also those of the current answers and of the ruling that stands, after its check that the caller saw them. So Keep with a new note works, and a settling can take either reason given. No screen sends `selected_decision_id` any more: nothing reads it, and what is stored stays.
   - Title/abstract, the AI prompt and the protocol's counts do not change: they read `protocol_exclusion_reasons`.
5. **`E` asks; a digit, a click or a tap answers.** An Exclude is never sent without a reason.
   - **The criteria are the list.** At full text Criteria shows the reasons numbered from 1 before `E` too: "Include if" (the "Not met: " ones, shown without that prefix), "Exclude if", then Other. Without exclusion criteria: the inclusion criteria, if any, as plain lines, then the seven under "Reasons to exclude". `E` changes the heading to "Which criterion rules it out?" ("What is the main reason?" for the seven) and makes the rows buttons; nothing moves and no number changes. What is sent is always the server's text; after the answer every place shows that text.
   - A reason in use that left the protocol comes last, under "No longer in the protocol", only in Look again and settling. An inclusion criterion that is not in the reasons (an old API) is a plain line.
   - **Where it is asked.** Another view open (Setup, Keys): a click on Exclude first ends that visit, as Esc does (`panel.close`). Then, docked and open: in the panel. Closed, or where the panel would cover the page: the list rises above the bar, at most 60% of the height, as the criteria sheet does. The panel stays as that leaves it.
   - The bar says "Choose one in the panel." or "Choose one above." and holds only **Cancel** (Esc), in the place of Exclude. Its height does not change.
   - **Keys while asked:** the digits 1 to 9 (further reasons by click), Esc, `?`, and Enter on a focused button. `E`, `I`, `N`, `J`, `K`, `U`, `B` and a bare Enter do nothing, in the queue, in Look again and with an unsaved answer alike. At any other time a digit does nothing.
   - Esc cancels the question before it does anything else. A new record, a refusal or a change of view closes it.
   - `useAnswerGuard` covers the digits too: a held or doubled `E` or digit picks nothing.
   - **Focus,** the same from the panel and from the raised list:

     | After | Focus goes to |
     |---|---|
     | `E`, Exclude or Change reason | the question's heading, so that Enter picks nothing |
     | Cancel or Esc | the button that asked |
     | a reason, Skip or a refusal | the title of the record that opens |
     | an answer that did not save | Retry, as today |
     | the upload dialog closes with a new PDF | the title; the upload's own message says it was added |
     | the upload dialog closes without one | Add PDF |
     | the file menu closes | the title |
6. **Changing the reason later.** In Look again the line reads "Your answer: Exclude, Wrong outcome" with **Change reason** (`E`), beside Keep Exclude (Enter) and Include (`I`). Change reason asks the same question with today's reason marked. The same one again is Keep and writes nothing.
   - **A long reason** (a criterion may have 500 characters) is cut to one line in the bar and in lists, never the answer's word or a button. The whole text is in the question, in "Abstract and details" of the opened record (Decision 8), and in the accessible name. Under 35rem Change reason stands in the bar's middle row, beside Criteria and Note.
   - One person decides: a new answer (`can_change`). A settled record: a new ruling (`can_resolve`). Two people, still waiting: only Undo of one's own last answer, as at title/abstract. Two people who gave the same reason: closed, and the screen says why. Those are the server's rules today.
7. **Undo** after an Exclude opens the record without a question and gives the note back. It does not bring the reason back as chosen.
   - **Known limit, in both phases and older than this slice:** the note comes back only when this page has read or sent the answer. After a reload, an Undo pressed before that opens the record without its note. The note stays stored with the answer that was taken back.

### The record

8. **The PDF is the record** and gets the room.
   - **Head.** The title at base size, cut to one line, which opens on a click or tap (the whole title is always in the page for a screen reader). From 800 px, one line under it with the authors and "Title & abstract: you answered Include". Under 800 px (`useIsPanelCover`) that line moves to "Abstract and details", and the title hides while the question is asked. The earlier answer is the person's own, from the title/abstract records read, never a match or a colleague's; without one there is nothing.
   - **Budget:** with no question, notice or open note the PDF's scroll box has at least 55% of the window height at 390x844, and 60% at 1280x720 with the panel open. Measured in the E2E.
   - **"Abstract and details"** is a folded part at the end of Criteria, in the panel and in the phone's sheet, not while asked. It is no new view, so it pauses no key. In Look again and settling it also holds the whole reasons.
   - **Scrolling by key:** while the focus is on the title or the page itself, Space, Shift+Space, PageUp, PageDown, Up, Down, Home and End scroll the PDF, or its parsed text. Fields, buttons, the panel and the question keep their own keys. It works with single keys off. The scroll box has a name, `tabIndex` 0 and a visible focus.
   - **Text not readable:** `FullTextFileNotice` above the PDF, with its Retry. Being read by the server is not said: it does not matter to who reads the PDF, and the file menu's dot shows it. Answers work.
   - **The file does not load:** `ErrorState` of the viewer says one line from `lib/copy/`, never the raw message, with Retry, which loads the same file again. Answers work. While it loads: the viewer's own loading state.
   - **Several files:** `DocumentSwitcher`, main file first. Changing file answers nothing. Its trigger counts as a text field and would swallow every key, so on this screen the focus goes to the title when the menu closes: an optional prop through `RunPdfContent` (and its memo comparison).
   - The 350 ms of quiet starts when the record is on screen, not when the PDF is: a slow file must not block a person who has read it elsewhere.
9. **No PDF:** "There is no PDF for this record yet.", then the details and abstract.
   - **A record without an answer of mine:** the bar offers only **Add PDF** and **Not retrieved** (`N`), neutral, sharing the full width on a phone; Note and Skip stay beside them. `E` and `I` do nothing.
   - **Look again** without a PDF: the standing answer can be kept (Enter) and its reason changed (`E`), and Not retrieved is offered; the other answer waits for a PDF. **Settling** offers all three (Decision 15). In both, Add PDF stands under the sentence, not in the bar.
   - `hasMainPdf` (**new**, one function in `lib/screening/recordMode.ts`): once the files are read, they alone decide. While that read is on its way or has failed, the row's `has_pdf` decides.
   - Add PDF opens `ArticleFileUploadDialogNew`. When it closes with a file, the PDF opens on the same record, with `E` and `I`. Nothing is answered by adding.
   - With a PDF, Not retrieved is not offered, except as the answer that stands and in settling. A record answered Not retrieved whose PDF arrives later says so and offers Exclude and Include.
   - This is a rule of the screen. The server still takes any full-text answer, so nothing stored becomes wrong. A viewer gets no Add PDF.
   - One verb on the Screening screens: Add PDF, Add PDFs. Only copy values change, not keys.
10. **Skip** (`J`) opens the next record and stores nothing. A quiet Skip button stands beside Note on every record of the queue, with or without a PDF, so touch has it too. Title/abstract keeps `J` as it is, which stops at the end, and gets no button. Here, at the end, it goes on to the first one skipped, so nobody is stuck. It is absent when this is the only one left, in Look again and in settling. `K` goes back one, as today.
    - **The order is the server's** (`QUEUE_ORDER`), never changed here: `sorting` owns it. Cost: skips are not stored, so after a reload the skipped records come again, one `J` each. The home therefore says how many have no PDF, with the way to add them (Decision 17).
11. **The record leaves full text while it is open** (title/abstract answer undone or changed, step turned off, merged as a duplicate): said once, and the next one opens. An answer already pressed is refused by the server and said once. This is the queue's existing path. A question that was open closes.
12. **No AI on these screens.** The server gives none at full text today. No row, key, text or empty place for it.

### Second look and settling

13. **Second look opens a full-text record in Second look**, so Back and "next" work as for title/abstract. The address says the phase (`phase=full_text`; without it, title/abstract), written by the row that was opened. `OpenedRecord` reads the row of that phase only and never changes phase while it is open: when a colleague settles a title/abstract conflict and the article gets a full-text row, the screen goes on showing the title/abstract record, as it is now. `TitleRecord` keys it by phase and article.
14. **Reasons are shown.** `ScreeningSecondLookAnswer` gains `exclusion_reason`. The list and the settling screen say "You and Ana chose different reasons" with both, by name. It is given only where the answers already are.
15. **Settling always offers Exclude, Not retrieved and Include,** Not retrieved in the middle, with or without a PDF: one of the two may have had the file. Exclude asks for the reason and marks the ones already given, by name.
    - It is sent through `queue.rule`, which carries `seen_ruling_id`. Today's `ConflictRulingForm` sends none, so it can overwrite a colleague's ruling. A newer one gives 409 `SCREENING_STALE_DECISIONS`: the record is read again and the person decides again.
    - An earlier ruling's note stays not shown, as at title/abstract.
16. **A merged copy that was answered differently** reads as at title/abstract; what the copy's answer was is never said. **Held copies** stay out of the queue and are counted on the home.

### Home, lists, addresses

17. **The full-text home is `TitleHome` with the phase:** "58 full texts left", "46 to read, 12 without a PDF" when some have none, "Read the text, then answer Exclude with one main reason, or Include.", Start or Continue, last record, rows, last answers; also **Add PDFs** and **Missing PDFs (n)**.
    - Nothing yet, or nothing kept: "No full texts yet. Records you include or mark Maybe come here." and a button to Title & abstract.
    - Nothing left: what waits next, the colleague's number, and the link to the included reports.
    - No full-text step: says so, with Open Setup for managers and "A manager can add it in Setup." for others.
    - A viewer: counts and lists only.
    - The browser's memory of "finished" gains the phase in its key for full text; the title/abstract key stays, so nobody sees "new records" by mistake.
18. **All records** of full text gains a PDF column and the Missing PDFs filter; it keeps search, row checks, export of the checked rows and Export excluded reports. The old column filters go, as they did at title/abstract. Second look gets no row checks.
19. **Setup is a panel view here too.** It says: "The protocol has no exclusion criteria, so seven usual reasons are offered at full text.", with the link to the criteria for who can edit them, only while that is so.
20. **Addresses.** `screeningTab=full_text` stays, so old links work. `screeningPlace` returns `phase` (**new** field) with the views it already has. The first row that fits wins:

    | Address after `full_text` | Opens |
    |---|---|
    | `article=X` | that record. Back: with `read=1` the queue; else with `list=1` All records, its `pdf` kept; else the home |
    | `read=1` | the queue |
    | `list=1` (**new**), with `pdf=missing` or `attached` | All records |
    | `status=conflict` | Second look |
    | `status=to_screen`, or nothing | home |
    | any other `status`, or `pdf` alone | All records |

    `second_look&article=X&phase=full_text` (**new**) opens a full-text record in Second look. `replaceWith` drops what the row does not name.

    `PLACE_PARAMS` (`article`, `phase`, `read`, `list`, `pdf`, `status`) lives once in `lib/screening/place.ts`. All who write an address clear by it and then set their own: `ScreeningTab`, `RecordRows` (`useOpenRecord`, `UnsavedLine`), `TitleHome`, `RecordFrame`, `SectionViewSwitcher`. `useOpenRecord` from All records keeps `list` and `pdf`. Overview: "Screen full texts" → `full_text`; "Attach missing PDFs" → `full_text&list=1&pdf=missing`; full-text conflicts → `second_look`.
21. **The old count fields** (`reviewer_count`, `full_text_reviewer_count`, `full_text_enrolled`) lose their direct readers: the screens ask `whoDecides`. Only its fallback for an old API reads them. The API keeps them; they go in the first release after this one is in production.

### Not in this slice

AI match, findings, quotes, consent, seen marks (`ai_match`, `ai_fulltext`); sorting; key terms and digits that find a criterion in the text; showing an earlier ruling's note; storing skips; renaming the folder `title/`; removing the count fields from the API. None has a button, key, text or empty place here. For `ai_fulltext`: `R`, "Show now" in the spec, already turns the page while the pointer or focus is in the viewer.

## Contracts

```text
Changed   ScreeningAssignmentRead.exclusion_reasons, ScreeningRecordsRead.exclusion_reasons (full text only):
              with exclusion criteria: "Not met: <inclusion>"..., <exclusion>..., "Other"
              without: the seven usual reasons, unchanged
          POST decisions and POST arbitration at full text accept that list, and a reason that stands
              on the record (Decision 4)
          ScreeningSecondLookAnswer + exclusion_reason: str | None = None
          Overview hrefs: Decision 20
Kept      every endpoint, limit, status and code; ScreeningConfigRead.exclusion_reasons (protocol only);
          ScreeningConfigRead count fields; seen_ruling_id stays optional
Removed   nothing
```

**Who sees what**

| Data | Who |
|---|---|
| A colleague's reason | only when the caller's row status is `conflict`, inside `second_look`, or in `peer_decisions` as today |
| The person's own title/abstract answer | that person |
| The outcome's reason | who sees the outcome today |
| PDF, All records, exports | every member, as today |
| Add PDF, Add PDFs, answers | who can do it today; the server checks |

**Safe in production alone**
- API and bundle can go in either order. Old bundle, new API: its buttons show the longer list; the new field is unknown to it; the Overview's PDF link still filters. New bundle, old API: the question shows the list it gets, Second look says that answers differ without the reasons, and a reason that left the protocol is refused with a sentence.
- Reasons stored before stay valid as history. One that left the list still shows, and can be kept, also with a new note, or taken in a settling of that record. It is not offered elsewhere.
- Rollback of either side loses nothing. After a server rollback, "Not met: …" and "Other" beside criteria stay stored and counted, but cannot be picked.
- What people notice: the list beside the record and the keys 1, 2, 3 are gone at full text. Stated in the PR.

**Review focus**
1. Two queues at once: a save, Undo and failure of one phase never touch the other.
2. No Exclude without a reason; no reason picked by a held key, Enter, or a digit outside the question.
3. Blindness of reasons with two people, the hold included.
4. An open record never becomes another one: phase in Second look, `hasMainPdf` with a slow or failed files read. Old and mixed addresses, each role.
5. What was deleted: nothing kept has lost its reader or its test.

## Order

One agent, one task after another, in this order. 1 to 4 change no screen, except the list of reasons (1). 5, 6 and 7 each put their own views in the app and look at them there; `ScreeningTab` shows the old workspace only for the full-text views not yet replaced. 8 deletes. 9 proves it. Nothing ships before the PR merges. Where a shared part gains the phase, title/abstract passes `title_abstract` in the same task and its existing tests pass unchanged.

## Task 1: server

**Files:** `backend/app/services/{project_ai_context,screening_review_service,screening_record_rows,project_overview_actions}.py`, `backend/app/schemas/screening.py`, `backend/AGENTS.md` (one line: which reasons a full-text answer may cite → `exclusion_reasons_for`, and those that stand on the record); tests `test_protocol_exclusion_reasons.py`, `test_project_overview_actions.py`, `test_screening_records_unit.py`, `test_screening_review.py`, `test_screening_arbitration.py`, `test_screening_records.py`, `test_screening_rethink.py`; `frontend/types/api/*`; the fixtures typecheck asks for.

**What a person can do after it:** in today's screen, pick an unmet inclusion criterion or Other when the protocol has criteria.

- Decisions 4, 14, and the three links of 20. Read `backend-development` first. Reuse `protocol_inclusion_criteria`; no second reader of the protocol.

**Failing tests first**
- `test_full_text_reasons_are_the_criteria_then_other`: order, "Not met: ", no text twice, a text of 1200 characters is cut to 1000 and an answer with it is stored.
- `test_seven_usual_reasons_without_exclusion_criteria`: also with inclusion criteria only; an answer with one is stored.
- `test_title_abstract_reasons_and_the_ai_prompt_do_not_change`.
- `test_an_unmet_inclusion_criterion_is_stored_and_counted_in_prisma` under the text that was picked.
- `test_a_ruling_takes_the_same_reasons`.
- `test_my_own_reason_that_left_the_protocol_keeps_with_a_new_note`; `test_the_standing_ruling_keeps_with_a_new_note`; `test_a_conflict_whose_two_reasons_left_the_protocol_takes_either`; `test_a_reason_that_left_and_stands_nowhere_is_refused`.
- `test_second_look_gives_the_reasons_only_on_a_conflict_i_may_see`: held pair, waiting record and viewer get none.
- `test_overview_links_point_to_the_full_text_views`.

**Verified by:** the screening set, `make lint-backend`, vulture baseline, `check_scope_guards.py`; API types committed.
**Depends on:** nothing.

## Task 2: the answer queue, per phase and with the reason

**Files:** `lib/screening/{answerQueue,answerWrite,answerQueues,notices,errors}.ts`, `hooks/screening/useAnswerQueue.ts`, `components/screening/title/{Announcer,RecordRows}.tsx` (`UnsavedLine`), `components/screening/ScreeningTab.tsx` (only the calls), `lib/copy/{screening,screeningRead,screeningLists}.ts`, their tests, `test/helpers/answerQueueServer.ts`.

**What a person can do after it:** nothing new; title/abstract works as before.

- Decisions 1, 2, 3, 11; `skip()` (**new**) of Decision 10, on the queue's own `following`. The other phase's `UnsavedLine` on the home and the reading screen comes with Tasks 5 and 7. A notice says the reason: "Barros 2022: Exclude, Wrong outcome saved".

**Failing tests first**, held replies and a stopped clock
- "a full-text answer and a title/abstract answer are sent at once, and each queue sees only its own"; "Undo at full text names the full-text answer"; "a failure in one phase does not stop the other"; "a read of the other phase opens, closes and says nothing"; "a record read before the list still gives its note back at Undo";
- "with no full-text step, and while the config loads, the full-text list is not asked for and nothing is said";
- "an answer goes with its reason, and Retry sends the same one"; "after a lost reply, the same answer with another reason is not taken as stored"; "a colleague's ruling with another reason is not taken as the same, and the text names that reason";
- "a reason the protocol no longer has: the record is read again and Retry is not offered";
- "skip opens the next, then the first skipped; it stores nothing; alone, it stays";
- "sign-out and closing the window ask for an unsaved answer of either phase";
- "a title/abstract undo that wins makes the full-text answer refused, said once, and the queue goes on";
- `useAnswerQueue.random.test.tsx` also runs with full text and reasons.

**Verified by:** the queue tests, every `title/__tests__` file unchanged but for the words of `UnsavedLine`, typecheck, lint.
**Depends on:** 1 (types).

## Task 3: addresses and words

**Files:** `lib/screening/{place,home,recordMode}.ts`, `components/navigation/SectionViewSwitcher.tsx` (only `PLACE_PARAMS`), `components/screening/title/{SecondLook,OpenedRecord,TitleHome,SetupView,RecordRows,RecordFrame}.tsx` and `components/screening/ScreeningTab.tsx` (only their use of the counts, of `screeningPlace` and of `PLACE_PARAMS`), `lib/copy/{screeningRead,screeningHome,screeningLists}.ts`, their tests.

**What a person can do after it:** the old screen still opens for every full-text address; old links keep working.

- Decisions 20, 21, `hasMainPdf` of 9, and the sentences of `recordMode` for the phase: why a record is closed, what is offered, Keep with the reason. `ScreeningTab` still shows the workspace for every full-text place.

**Failing tests first**
- the table of Decision 20, for manager, reviewer and viewer, with and without a full-text step, and mixed addresses (`read=1&list=1&pdf=missing`, `read=1&article=X`, `article=X&list=1&pdf=missing`);
- "the header switch, Undo, Retry and Open Setup leave no parameter of the place before";
- "offered at full text": PDF; no PDF; files still being read; files read failed; files read without a main file while the row still says yes; my Exclude or Include without a PDF (Keep and Change reason work); Not retrieved with a PDF since; settling; no Maybe anywhere;
- "each closed record says why": two people agreed, a colleague's turn, a viewer;
- "without the new fields, who decides comes from the counts"; "finished at title/abstract is not finished at full text".

**Verified by:** those tests, typecheck, lint.
**Depends on:** 2.

## Task 4: the bar, the keys and the question

**Files:** `components/screening/title/{AnswerBar,AnswerMark,KeysView,CriteriaView,LastRecord}.tsx`, `hooks/screening/useAnswerKeys.ts`, `components/screening/fulltext/ReasonQuestion.tsx` (**new**), their tests, `CriteriaPanel.tsx` (its type moves), `lib/copy/screeningRead.ts`.

**What a person can do after it:** nothing yet; the parts are drawn from props and tested alone.

- Decisions 5, 6 (the line) and the bar of 9 and 10. `AnswerMark` gains Not retrieved, neutral. Exclude stays left, Include right; the middle is empty, or Not retrieved when settling. `KeysView` lists the phase's own keys: `E` `I` `N`, 1 to 9 in the question, `J` Skip, `K` `U` `B` Esc `?`, the scroll keys, and the viewer's own: `R` turns the page while the pointer is over the PDF, Cmd/Ctrl+F searches it.
- The bar still knows no store and no query. Read `frontend-development` and `frontend-ux` first.

**Failing tests first**
- "`E` calls no answer; then `2` answers Exclude with the second reason"; the same by click and by touch;
- "a digit without the question does nothing"; "`E` then Enter picks nothing"; "a held `E`, a held digit and a double press answer at most once";
- "Esc closes the question and stays on the record"; "a new `turn` closes it"; "twelve reasons: the tenth by click";
- "while asked, `I`, `N`, `J`, `K`, `U`, `B` and Enter do nothing", in the queue, in Look again and with an unsaved answer;
- "the numbers and rows are the same before and after `E`"; "without exclusion criteria the seven show before `E`"; "a \"Not met\" row shows the criterion and sends the server's text"; "a reason that left the protocol comes last";
- "Cancel and Esc give the focus back to Exclude, or to Change reason"; "a reason of 500 characters is cut, and Change reason, Undo and the answers stay"; "with single keys off the buttons still work";
- "without a PDF the bar has Add PDF and Not retrieved, and `E` and `I` do nothing"; "with a PDF `N` does nothing"; "at title/abstract `N` and digits do nothing";
- "the question is a named group, its rows are buttons, and the reason that stands is marked in words".

**Verified by:** those tests, `title/__tests__/AnswerBar.test.tsx` unchanged. Their look is checked in Task 5, where they are in the app.
**Depends on:** 2, 3.

## Task 5: the reading screen

**Files:** `components/screening/title/{RecordFrame,TitleRecord,RecordDetails}.tsx`, `components/screening/fulltext/{FullTextBody,NoPdf}.tsx` (**new**), `components/screening/{FullTextFileNotice,ScreeningTab}.tsx`, `components/runs/RunPdfContent.tsx`, `components/extraction/DocumentSwitcher.tsx`, `pdf-viewer/{PrumoPdfViewer,primitives/Viewer,hooks/useDocumentLoader,ui/ErrorState}.tsx` (the hook is `.ts`), `lib/copy/{screeningRead,pdf}.ts`, tests `fulltext/__tests__/FullTextRecord.test.tsx` (**new**) and those of the files above.

**What a person can do after it:** at `full_text&read=1`, screen full texts from the first to the last record. Home, single records and lists are still the old ones.

- Decisions 5, 8, 9, 10, 11. `ScreeningTab` sends the full-text queue to `TitleRecord`. `RecordFrame` takes the phase and the body to draw. `FullTextBody` joins `FullTextFileNotice`, `ArticleDocumentsBody` and `RunPdfContent`, with a new viewer store for each record. With a PDF the body does not scroll; the viewer does. No second panel or split on the page.
- The reasons come from the open record's own read, never from the config. The panel keeps the width it has.

**Failing tests first**
- "`E`, then a digit stores Exclude with that reason and opens the next record, its title focused";
- "the panel open on Criteria asks there; closed, or at 390, the list rises above the bar"; "Setup open: a click on Exclude ends the visit and asks, a digit answers, and Esc cancels only the question";
- each row of the focus table, from the panel and from the raised list; "after another file is chosen, `E` asks";
- "the scroll keys move the open PDF, or its text, from the title, and not from a field, a button or the question";
- "Abstract and details opens under the criteria and pauses no key";
- "a file that does not load: our sentence, no raw message, Retry loads it, and `I` stores";
- "a title/abstract save that failed shows here with its record and phase, and Retry opens it there";
- "no PDF: details, Add PDF and Not retrieved; after Add PDF the same record has its PDF and `E`"; "the files read failed: Retry, and Not retrieved is not offered for a row that has a PDF";
- "text being read: no notice"; "not readable: the notice, and `I` stores"; "two files: the main one first, the other does not answer";
- "Skip twice, then the end: the first skipped is back"; "the only one left has no Skip"; "a tap on Skip works with a PDF open";
- "the last record: Nothing left, with the last record and Undo"; "Undo opens it with its note and no question";
- "a slow save: the third press is refused and says Saving"; "a failed save brings back the record, the answer and the reason, and Retry stores it";
- "the record leaves full text: said once, the question closes, the next opens";
- "the line shows my own title/abstract answer, and is absent without one"; "no AI is asked for or shown".

**Verified by:** those tests, `TitleRecord.test.tsx`, the run screens' and the viewer's tests (`primitives.test.tsx` changes its words); in a browser with a real PDF at 1440x900, 1280x720, 820x1180 and 390x844: the budget of Decision 8, one bar height with and without the question, mouse, touch and keys, and PageDown, `I`, PageDown on the next record with no Tab or click.
**Depends on:** 4.

## Task 6: Look again, Change reason and settling

**Files:** `components/screening/title/{TitleRecord,OpenedRecord,SettleAnswers,SecondLook,RecordRows}.tsx`, `components/screening/ScreeningTab.tsx`, `lib/copy/{screeningRead,screeningLists}.ts`, `test/helpers/openedRecord.tsx`, their tests.

**What a person can do after it:** from Second look, open and settle a full-text record on the new screen, reasons and all.

- Decisions 6, 13, 14, 15, 16. `ScreeningTab` sends every full-text `article=X` to `TitleRecord`.

**Failing tests first**
- "Change reason by mouse, by touch and by `E`: one new answer with the new reason"; "the same reason again writes nothing"; "a settled record: a new ruling with the reason";
- "two people, waiting: no Change reason, Undo of my last answer"; "two people agreed: closed, with why"; "a viewer has no bar";
- "a stored reason that left the list shows, and Keep works, also with a new note"; "my Exclude without a PDF: Keep and Change reason work";
- "settling sends the decisions and the ruling that were seen"; "a colleague settled it since: not saved, read again, decided again" (409 `SCREENING_STALE_DECISIONS`);
- "different reasons: both named, both marked in the question, also when both left the protocol"; "Not retrieved against Exclude: three answers, Not retrieved in the middle, also without a PDF";
- "a merged copy answered differently says so and never what it was"; "without `exclusion_reason` (old API) the row still opens";
- "Second look goes from a title/abstract record to a full-text one and back"; "a title/abstract conflict is open and the list then brings a full-text row for the same article: the screen stays, and no key sends anything to the full-text assignment".

**Verified by:** those tests; the title/abstract cases of `OpenedRecord.test.tsx` and `SecondLook.test.tsx` unchanged; Look again and settling in a browser at the four sizes.
**Depends on:** 5.

## Task 7: home, All records and Setup

**Files:** `components/screening/title/{TitleHome,HomeRows,LastAnswers,NothingLeft,AllRecords,RecordRows,SetupView}.tsx`, `components/screening/RecordBulkBar.tsx` (**new**), `components/screening/{ScreeningRecordTable,ScreeningToolbarActions,ScreeningTab,BatchPdfAttachDialog}.tsx`, `lib/copy/{screening,screeningHome,screeningLists}.ts`, `title/__tests__/listHarness.tsx`, their tests.

**What a person can do after it:** everything in this plan, in the app: home, All records and Setup of full text are new, and nothing opens the old workspace.

- Decisions 17, 18, 19, and the words of 9. Full text goes through the same branches of `ScreeningTab` as Title & abstract. The empty states of today's `FullText` (`ftNotYetTitle`, `ftNoStepTitle`, `ftNoStepMember`) stay, inside the home. `GoToSetup` stays only where a view has no panel.

**Failing tests first**
- in `ScreeningTab.test.tsx`: "each address of Decision 20 opens its screen"; "no full-text step: managers Open Setup, others the sentence"; "nobody has chosen: the way back"; "a change of view during a save keeps the answer, and the other phase works"; "Setup opens as a panel over a full-text record, and keys pause"; "one panel, one toggle, one header on every full-text view";
- "a full-text save fails while Title & abstract is open: a visible Retry there leads to full text";
- "58 left, how many have no PDF, Start becomes Continue"; "held copies are counted and not in the 58";
- "nothing kept yet: the way back to Title & abstract"; "nothing left: the included reports, or the colleague's number";
- "last answers show the reason, and Not retrieved with its mark"; "an unsaved answer shows with Retry";
- "Add PDFs opens the batch dialog with every row; a viewer has no button"; "Missing PDFs (3) opens the list with three";
- "the filter and the search work together, and Back keeps both"; "nothing without a PDF: one sentence";
- "export holds the checked rows, with reasons; Export excluded reports holds all of them, whatever the filter";
- "Setup says the seven usual reasons are offered only while there are no exclusion criteria; the link only for who can edit"; "a list that did not load: one line and Retry";
- "at 390 the rows are cards with title, answer and PDF".

**Verified by:** those tests; title/abstract cases of the same files unchanged; home and All records in a browser at the four sizes.
**Depends on:** 6.

## Task 8: deletion

**Files:** every file marked deleted or changed above that still is, `components/screening/ScreeningTab.tsx` (the old branch), `lib/copy/screening.ts`, `lib/screening/records.ts` + test, `components/runs/RunSplitShell.tsx` + test, the fixtures file and its readers, `knip.jsonc` only if an exception ends.

**What a person can do after it:** the same as before it.

- First compare the reports of Tasks 5 to 7 with the old tests: a case that still holds and is on no list moves now, before its file goes.
- Delete what knip names in both modes, then what loses its reader by that, until both are at zero. Delete copy keys only when `check_copy_keys.py` names them. Baselines only shrink.

**Verified by:** all frontend gates green, `npm run build`, `grep` for each deleted name gives nothing in `frontend/`. The report lists lines deleted and any case moved.
**Depends on:** 7.

## Task 9: E2E, looks and documents

**Files:** `frontend/e2e/flows/screening.ui.e2e.ts` (steps 5, 6, 6b), `frontend/e2e/flows/screening.fulltext.ts` (**new**, cases called from that flow as `screening.title.ts` is), `frontend/e2e/_fixtures/{screening-title,screening-page}.ts`, `frontend/e2e/flows/shell-frame.ui.e2e.ts` (only what named the old screen), the spec (settled points under `fulltext_screen` in section 8; "Other" and Add PDF in 3.2), `docs/superpowers/design-system/sidebar-and-panels.md` §7 (keys), this plan's status.

- **Reason by key:** project without a protocol; Full text, Start, `E`, `4`; the stored reason is "Wrong outcome"; PRISMA counts it.
- **Reason changed later** three times on one record: by mouse, by key, and by touch at 390x844. One person decides; the newest reason stands and the earlier rows are still stored.
- **No PDF:** `E` stores nothing; Skip comes back at the end; `N`; Add PDF from the filtered list; the outcome stays Not retrieved until the person changes it.
- **Reading by key:** PageDown moves the PDF, `I`, PageDown moves the next one, with no Tab or click. The two budgets of Decision 8.
- **Two people**, different reasons: neither sees the other's before both answered; Second look; one settles; the other, with the old screen open, is asked to look again.
- **Both phases at once:** hold a title/abstract save, answer at full text, release: both stored, each Undo takes back its own.
- CI runs no parse worker: no case waits for "parsed", and no notice is expected for a file that waits. Wait for stored answers, not for time.

**Looks:** 1440x900, 1280x720, 820x1180, 390x844, light and dark, panel open and closed: home, queue with PDF, the question in the panel and above the bar, no PDF, Look again, settling, All records, Setup, nothing left. Beside the prototype's shots. No overlap, no cut answer, nothing outside the window.

**Verified by:** the new flow 10 times in a row without a retry, the title/abstract flows once, all gates of Task 8 again. Stop only the servers you started.
**Depends on:** 8.
