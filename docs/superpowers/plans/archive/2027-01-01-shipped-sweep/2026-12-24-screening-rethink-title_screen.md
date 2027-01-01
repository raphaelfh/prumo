---
status: shipped
last_reviewed: 2026-12-26
owner: '@raphaelfh'
shipped_on: 2026-12-27
---

# Screening rethink: the title and abstract screens — implementation plan (slice `title_screen`)

> **Archived: historical record, not the current state.** Shipped in #1178.

> **For agentic workers:** use superpowers:subagent-driven-development, one task at a time.

**Goal:** a person opens Screening, presses one button and answers records with one key each. Home, Setup, reading screen, Second look and All records replace today's list-and-panel for title and abstract, on desktop and phone.

**Architecture:** the header holds four views; everything about a project's set-up moves into the right panel (`SidePanel`). Home, lists and counts come from the records read that exists, with two new row fields. Every title/abstract write goes through one small store outside React (`answerQueue`), which sends them one at a time. Full text keeps today's screen, with the title/abstract branches taken out.

**Spec:** `docs/superpowers/specs/2026-12-24-screening-rethink-design.md` (3.1, 3.2, 3.4, 3.5, 3.6, sections 4 and 5, row `title_screen` of section 8). **Look:** prototype version R and `layout-standard.md` in `.superpowers/sdd/2026-12-24-screening-rethink/` of the worktree `screening-rethink`. Where they differ, the spec wins.

## Global constraints

- English only, simple words, copy only in `frontend/lib/copy/`. Commits are conventional and end with the `Co-Authored-By` line of the session. Stage your own files by name; never `git add -A`, stash, switch branch or push. Never: `make db-fresh`, `make reset-db`, `supabase db reset`, `alembic stamp`, `scripts/fitness/run_all.sh`, `test_fitness_run_all.py`, real AI models, printing `backend/.env`.
- Before any backend test, from `backend/`: `uv run python -c "from sqlalchemy.engine import make_url as u; from app.core.config import settings as s; print(u(s.async_database_url).database, u(s.migration_database_url).database)"` prints `prumo_dedup_test` twice, or stop.
- **The screening set:** `uv run pytest tests/integration -q -k "screening or prisma or overview or scope or reporting or external_selection or duplicate or protocol or batch or article_file_match or identified_by_source"`. Once at the end of Task 1; single files before that.
- **Frontend gates**, from the repo root: `npm run typecheck`, `npm run lint`, `npm run test:run`, `npx knip --no-tag-hints`, `npx knip --production --no-tag-hints`, `python3 scripts/fitness/check_copy_keys.py`. The last three may fail between Task 2 and the end of Task 12, because new code has no reader yet. Everything is green at the end of Task 12.
- A public schema change runs `npm run generate:api-types` from the repo root and commits the diff.
- React Compiler: no `try/finally` or `throw` inside `try` in a component or hook; destructure any `*Ref` prop; bind a computed key to a const first.
- **No migration in this slice, and nothing stored is deleted.**
- Names marked **new** do not exist yet. Every other name was read in the code.

## Today's screens: kept, changed, deleted

`frontend/components/screening/`:

| File | Fate |
|---|---|
| `ScreeningTab` | rewritten as the router of the views (Task 12) |
| `ScreeningWorkspace` | changed: full text only; its title/abstract branches go. Deleted by `fulltext_screen` |
| `AssignmentView`, `ScreeningRecordPanel`, `ConflictRulingForm`, `ShortcutsHelp`, `DecisionButtons`, `ScreeningStatusViews` | changed: full text only |
| `FullTextRecordView`, `FullTextDecisionPane`, `FullTextFileNotice`, `BatchPdfAttachDialog`, `ScreeningRecordList` | kept for full text |
| `CriteriaPanel` | kept for full text; its type `ScreeningCriteria` is reused by the new Criteria view |
| `ScreeningRecordTable` (`downloadCsv`, `RecordBulkBar`), `ScreeningToolbarActions` (`OpenIncludedReportsLink`) | kept; the new screens reuse the named exports |
| `ScreeningParts` (`Notice`, `NoRecords`, `LoadingState`, `decisionLabel`, `RecordHeading`), `RecordMeta`, `StructuredAbstract`, `DecisionNote`, `AiSuggestionPanel` | kept, reused as they are |
| `RecordStatusChip` | changed: the words for "arbitrated", and `queueFlagLabel` (Decision 14) |
| `WhoDecides` | changed: fits 320 px, and has a read-only form |
| `ScreeningSettings` | deleted; Setup in the panel replaces it |
| `calibration/*` | kept until `ai_match` |
| `duplicates/*` | kept; `DuplicateAnswerBar` loses its empty band, `DuplicatesView` gains Setup in its panel (Decision 5) |

New folder `frontend/components/screening/title/`. Tests of a deleted branch go with it; `screeningWorkspace.fixtures.tsx` becomes full text only.

| Elsewhere | Fate |
|---|---|
| `useScreeningConfig`, `useScreeningRecords`, `useScreeningAssignment`, `useUndoAnswer`, `useScreeningMutations`, `useScreeningPolicy`, `useDuplicates`, `useScreeningAi` | kept |
| `useArticleScreeningStages` | kept: its gate on the config keeps the Articles list blank with no choice |
| `AuthContext`, `LeaveGuardDialog`, `useLeaveGuard` | changed: unsaved answers at sign-out and window close (Decision 11) |
| `useKeyGuard` | kept for full text; the new screens use `useAnswerGuard` |
| `lib/screening/records.ts` | changed: title/abstract-only helpers that lose their reader go; `progress` already leaves out records selected elsewhere |
| `lib/screening/keymap.ts` | changed: the title/abstract keys go, single keys can be off |
| `lib/screening/errors.ts` | changed: Decision 8 |
| `sectionViews.ts`, `SectionViewSwitcher`, `Topbar`, `Breadcrumb`, `HeaderActionsContext`, `SidePanel`, `useSidePanel` | changed (Task 4) |
| Links: `project_overview_actions.py`, `ScopedView.tsx:58` | changed: Decision 2 |

## Decisions

### Views and links

1. **Header views:** Title & abstract (default), Full text, Duplicates, Second look, in this order. Duplicates stays manager only, as its server reads are. All others show for every role. `calibration`, `all_records` and `settings` are no longer header views.
   - **All records and Calibration belong to Title & abstract**, which stays the active view there and on records opened from them; the phone's menu shows its name. The left slot shows "< Title & abstract". A record opened from Second look keeps Second look active.
   - **Calibration** stays at `screeningTab=calibration`, manager only, reached by a link in Setup. The link shows only once a choice is stored: before that the server refuses the run.
   - `hasWideViews` counts views today, so it would turn false. It becomes a flag of the section (`screening`).
2. **One function reads the address:** `screeningPlace(params, {canManage, chosen})` (**new**, `lib/screening/place.ts`), pure, returns the view, the record and whether Setup opens. The tab replaces an old address by the new one, once, with no toast.

   | Address | Opens |
   |---|---|
   | none, `title_abstract`, or an unknown value | home |
   | `settings` | home with Setup open, for every role |
   | `title_abstract&status=conflict` | Second look |
   | `title_abstract&status=to_screen` | home |
   | `title_abstract` with any other `status` | All records; the parameter is dropped |
   | `title_abstract&article=X`, with or without `status` | that record; Back goes to the home |
   | `second_look&article=X`, `all_records&article=X` | that record; Back goes to that list |
   | `calibration`, `duplicates` without the right; `calibration` before a choice | home |
   | `full_text` with any `status`, `pdf`, `article` | today's full-text screen, unchanged |

   - `title_abstract&read=1` is the queue: the current record is not in the address, so an answer adds no history step. A reload opens the first record left. Opening a record from a list writes `article` with a normal history step, so the browser's Back works.
   - **A record that is gone or not yours:** when `article` is not in the records read, or its assignment answers 403 or 404, the page goes back to the place its Back names, with one sentence in the live region and on the page.
   - **The header switch clears `article`, `status` and `read`** for Screening (`SectionViewSwitcher`). The effect in `ScreeningTab` that strips them on every view change goes, because it would also strip the record that Second look opens in Full text. What it also does, reading the config again on a view change, stays.
   - The Overview sends the new addresses: `set_up_screening` to `screeningTab=title_abstract`, `screen_title_abstract` to `title_abstract`, `resolve_conflicts` to `second_look`. `_RESOLVE_FULL_TEXT` keeps `full_text&status=conflict`. `ScopedView` keeps `settings`, which now means Setup.
3. **Counts in the header.** One hook, `useScreeningCounts` (**new**), reads the phase records queries that are already cached, with `select`. No new endpoint. Left = my status `to_screen`, without `held_as_duplicate` and `selected_elsewhere`. Second look = my status `conflict` in both phases. The full-text read runs only when a full-text step exists. Duplicates as today. Zero shows nothing. A viewer has no counts.
4. **Header folds**, on the bar's own width: Setup becomes an icon first, then the counts of the views become `sr-only`, then the views become one menu (740, as today), whose button shows name and count. Under 370 the count on that button is `sr-only`; under 360 the Setup icon goes and Setup is in the panel's menu only. The exact widths are set by measuring four views with "1,976" each at 740–1100, mouse and touch (Task 4). Between 740 and 799 the left slot is 9rem instead of 7.5rem if that measure allows it; otherwise it stays as it is.
5. **Setup in the header, on every view.** `SetupButton` (**new**) fills the header's action slot once per view. A page has one panel, so what the button does depends on who owns it:

   | View | Setup |
   |---|---|
   | home, reading screen, All records, Second look | a view of the panel this slice adds |
   | Duplicates | a third view of its own `SidePanel`; `S`, `D` and digits wait while it is open, as with Keys |
   | Full text, Calibration | goes to the home with Setup open (`screeningTab=settings`). Full text keeps the split shell, which owns the toggle and `mod+Shift+B` until the next slice |

   Pressed again while Setup is open, it leaves it (Decision 17).
   - **Back link:** a new header slot, `useSetHeaderBack` / `useHeaderBack` (**new**), beside the ones in `HeaderActionsContext`. It is drawn in the left slot in place of the crumb, as an icon alone where the slot is narrow. Texts: "Title & abstract" from the queue, "All records", "Second look", and "Back to reading" in a Look again opened from the queue.

### Home and Setup

6. **Home** (`TitleHome`, **new**). Two columns when the content is at least 40rem wide: left the number left, one filled button and the last record; right the quiet rows. "Your last answers", or the criteria on a first visit, stand below across the full width. Under 40rem everything is one column, in that order.
   - **Button:** "Start screening", or "Continue" once the person has an answer (Enter).
   - **Last record:** the same `LastRecord` as in the answer bar (answer, Look again, Undo), at every width, also when nothing is left. Undo shows while the records read has an `undoable`, so it survives a reload.
   - **Rows in this slice:** **Who decides** ("One person decides.", opens Setup), **All records** ("540 of 1,664 answered.", its own view), **Methods** ("Counts and wording to copy.", opens the panel with today's `MethodsView`). There is no row for AI match, key terms or sorting: nothing says that they will come.
   - **"Answered"** (`lib/screening/home.ts`, **new**), out of the rows not selected elsewhere: the ones I answered, and the ones whose outcome or difference I may already see. A colleague's answer that still waits never moves it. For a viewer the number is the decided rows.
   - **Your last answers:** ten rows, newest first, from `my_answered_at`; a click opens Look again. On a first visit (no answer of mine) the criteria stand there. A phone shows no last answers; it does show the criteria on a first visit.
   - No criteria in the protocol: one line above the button with a link to the include and exclude box, managers only.
   - **Never chosen, no records, or an empty project** all open the home. Nothing opens Settings any more. No records shows `NoRecords`.
   - **Duplicate check:** `DuplicateCheckLine` stands above the rows, managers only, with the check that `ScreeningTab` already holds: running, failed or not readable, with Retry.
   - Included reports: `OpenIncludedReportsLink` moves to the "nothing left" state.
   - **Nothing left:** "1,664 screened. 18 to resolve. 96 for full text", parts that are zero left out, and one button for the first that is not zero. "Screened" is the answered number above. **Possible duplicates that wait** (my `to_screen` rows with `held_as_duplicate`) are their own part, "30 wait as possible duplicates": a button to Duplicates for managers, "A manager compares them." for others. While any wait, the page never says "done".
   - **Waiting for a colleague:** "You are done. Ana has 210 left." The number is my own rows with status `waiting`, which I can already see, without the ones selected elsewhere: nobody is asked about those. The name comes from `useProjectMembers` when exactly two members can screen; otherwise "210 wait for a second person." While a sentence about waiting shows, the records are read again every minute. Accepted limit: for up to five minutes after both have answered, the number still counts the record. Saying less would tell that the colleague answered.
   - **New records after finishing:** "38 new records to screen". The browser remembers, per person and project, that nothing was left and which possible duplicates waited then (`prumo:screening-done:<user>:<project>`). When one of those is among the records left, or without that memory, it reads "38 left". No stored server state.
   - **Viewer:** "1,664 records. 540 decided.", the rows, no button, no last record, no last answers.
7. **Setup** (`SetupView`, **new**) is a panel view: `WhoDecides`, the link to Calibration (managers, once a choice is stored), the link to the protocol's criteria (managers). The list of exclusion reasons goes: Criteria shows them.
   - Who cannot manage sees the same sentences with no controls. They read the choice from the config (Contracts), because the policy endpoints stay manager only. One helper, `whoDecides(config)`, gives the choice in today's words (`one_person`, `two_people`, `none`), so `WhoDecides` uses the option texts it has; where the new fields are missing it reads the old counts.
   - A choice changed by someone else: today's `errPolicyChanged` path stays.
8. **Starting where data exists** (409 `SCREENING_CONFIRM_NEEDED` on a first answer). `errConfirmNeeded` belongs to the Save in Who decides and stays there. In the answer bar the text is new: "12 articles already have extraction or quality data. A manager confirms the start in Who decides." with the number from `details.affected`; a manager gets **Open Setup**, others the sentence alone. The answer stays on screen as not saved; after the confirmed save, Retry stores it.

### Reading and answering

9. **Reading screen** (`TitleRecord`, **new**): text at 16 px, at most 36em, on the left; details (authors, journal, year, identifiers, type, MeSH, keywords) in a 160 px column beside it, or under the text when the content is under 800. Criteria is the panel's main view: open on a first visit from 800 up, and every record screen starts at it. The answer bar closes the content.
   - The AI suggestion: `AiSuggestionPanel` stands under the text whenever the read brings `ai_suggestion`, and its id goes with the answer or ruling. The server's `visible_suggestion` stays the only rule. Its colours are neutral already.
10. **Answer bar** (`AnswerBar`, **new**): `E` Exclude, `M` Maybe, `I` Include, always in this order and place; Note; then **the line**: the last record or a message. The height is fixed for each layout, so nothing moves, and before the first answer only the line is empty.

    | Bar width | Rows |
    |---|---|
    | from 50rem | one: answers and Note on the left, the line on the right |
    | 35 to 50rem | two: the line; answers and Note |
    | under 35rem | three: the line; a button with the word **Criteria** and Note; the answers, 44 px high, sharing the width |

    - From 800 up Criteria is in the panel, so the bar has no Criteria button there.
    - **What wins the line:** "Not saved", then a refusal, then why the keys wait, then "Saving…", then the last record. The name of the record is cut first; Retry, Look again and Undo are never cut. In Second look the line holds both answers.
    - `DuplicateAnswerBar` keeps only its buttons and one line on a phone, which removes its empty band.
    - Keys on the buttons are printed in `foreground`: `muted-foreground` on a 14% tint is 4.0–4.4 to 1, below 4.5.
    - **Note** opens a field above the bar (`DecisionNote`, `useDecisionNoteForm`) and is sent with the answer. A draft is kept by record, so it is still there when the person comes back to that record. No key answers while typing.
11. **How an answer is saved** (`answerQueue`, **new**, plain TypeScript, read with `useSyncExternalStore`).
    - **One store for every title/abstract write:** queue answers, undo, a change in Look again, a ruling. There is one per person and project, held outside the screens, so the header views, the browser's Back and another section lose nothing.
    - **The next record shows at once**, from the prefetch of the next three. Saves go one at a time, in order. At most two answers are unsaved: one on its way, one waiting. A third press does nothing and the bar says "Saving…"; the person stays on the record they are reading.
    - "The queue does not run ahead" (spec 3.2) means: nothing is stored after a failed answer. Waiting for each save would add a round trip to the 350 ms of quiet, and could not keep one answer every 400 ms.
    - **A failed save** (no network, 408, 5xx) brings its record back. The waiting answer is not sent; it follows once the failed one is stored.
      - The record shows the unsaved answer in its place, and the line says "Not saved. Retry". Retry is the main button (Enter) and takes the focus; the 350 ms of quiet start again.
      - Another answer replaces the unsaved one. It is sent at once, after the same check as Retry.
      - While the person types a note the screen does not switch: the line names the record, "Not saved: Barros 2022", and the record comes back when they leave the field.
      - After the save, the queue goes on at the first record without an answer.
      - Outside the reading screen: the home and the lists show "1 answer not saved" with Retry, which opens that record. Outside Screening one toast says it, with Open.
    - **Retry reads the assignment first.** If my stored answer already equals this one, the first try did arrive, and nothing is sent. The server closes the rest: the same answer, reason and note as my current counted answer stores nothing and returns the record (Contracts), so a slow first try and its Retry leave one row, and one Undo takes it back.
    - **Too many requests (429)** is not a failure yet: the store waits and sends again by itself every 5 s, "Saving…", and only after 60 s says "Not saved". The limits rise to fit the pace (Contracts).
    - **A refusal** (`SCREENING_REVIEWER_CAP`, `SCREENING_PHASE_ADVANCED`, `SCREENING_DECISION_FINAL`, 404) is said once and the queue goes on with the next record. `SCREENING_CONFIRM_NEEDED` is not one of these: Decision 8.
    - **While no choice is stored**, the first answer waits for its save before the next record shows, so no second answer can stand behind a refused start. Its save stores the choice, so from then on the queue counts it as stored and reads the config again.
    - **Undo, a change and a ruling run alone.** `U` pressed during a save is taken: from that press answers are refused, the saves end, then the undo is sent. If a save fails meanwhile, the undo is dropped and the failed record comes back. Answers stay refused, "Saving…", until the undone record is open and its 350 ms have passed, so `U` then `I` never answers the next record.
    - **Where Undo lands:** on the undone record, in the queue, focus on its title, from the reading screen, the home and "nothing left" alike. After its new answer the queue goes on from where it was.
    - **The cached records read is kept true by the responses:** a saved answer updates its row and sets `undoable` to that answer; an undo sets `undoable` from its own response, restores the row and puts the record back in the queue. A read that began before a write never undoes what the write put there.
    - **Reading the list again:** when nothing has been pending for 2 s, at once after a refusal, at least every 15 s while answering, and on leaving. A read never replaces the open record; if the open record is gone or moved, it is said once and the next loads.
    - **Two people on one queue.** Everybody has the same order. A prefetched record that no longer awaits me is skipped before it shows, and the list is read again. A record read less than 30 s ago is not read again when it opens.
    - **Leaving:** the store lives on, so leaving Screening asks nothing. Signing out and closing the window ask while an answer is unsaved, exactly as they do for unsent start-box text (`anyStartText`). A change of account clears the store and ignores late responses; nothing is ever sent for another person. A session that ends by itself clears it too, as it does every unsent text.
12. **Keys.**
    - `useAnswerGuard(subject, {sameKeyMs, burstMs})` (options **new**; Duplicates keeps 600 and no burst rule; 0 and 250 here). The subject is the record once its text is on screen; before that every answer is refused. 350 ms of quiet after a new record; a held key does nothing (`ignoreRepeat`); a refused press never starts the 350 ms again. **The same key within 250 ms of its last press, taken or refused, is refused**, so a burst answers one record and one answer every 400 ms is always taken.
    - Answer keys wait while Setup, Methods or Keys is the open panel view, or a dialog or menu is open. The bar says "Answer keys wait while Setup is open. Esc closes it." The buttons still work. Criteria does not pause them.
    - `U` undo, `J` / `K` next and previous without answering, `B` Look again at the last record, `?` Keys, Enter the main button. Esc leaves Setup, Methods or Keys first (Decision 17), then goes back.
    - **`G E`, `G R` and every other letter after `G` do nothing on the page.** Today each `useKeyboardShortcuts` keeps its own memory of `G`, so the page's `e` still fires. The memory becomes one for the window. This also fixes `G S` in Duplicates.
    - **Single keys off:** a switch in the Keys view, stored in this browser as `prumo:single-keys` = `off`. `useKeyboardShortcuts` and `screeningKeyAction` read it. It stops every single letter, digit and `?`, and the `G` sequences; Enter, Esc, arrows and keys with ⌘ or Ctrl stay. With `?` off, the Keys view is reached from the panel's menu. The key hints on the buttons go too.
    - *Per browser, not per account:* it follows the keyboard or speech tool in use there, and needs no server change.
13. **Last record and Look again.** Last record: "Barros 2022. You: Exclude." with Look again and Undo.
    - **Look again** is the reading screen on any answered record. The server's read decides what it offers:

      | Read | Bar |
      |---|---|
      | `can_change` | my answer is "Keep Exclude" in its own place, with Enter; Keep writes nothing and goes back. Another answer is stored as a new decision, waits for the save, and goes back |
      | not `can_change`, `can_resolve` | settling (Decision 15); an agreed answer is the Keep, another one is a new ruling, so a wrong final answer can be corrected |
      | neither | no answer buttons; the outcome or the status, and one sentence |

    - **The sentence when nothing can change** uses only what the caller already sees. Two people decide: "Two people decide, so only your last answer can be taken back." One person decides and the outcome is one person's, or it was agreed: "This record already has a full-text answer." Anything else: "This answer can no longer be changed." It reads the same whether or not a colleague answered.
    - **On a record I did not answer**, opened from All records, the answer buttons show only when the read says `awaiting_me` and the caller can review. A colleague's decided record, one in review, and every record for a viewer show the outcome or status, read-only.

### Lists

14. **All records** (`AllRecords`, **new**): full width, search, columns Record, Year, Source, Your answer (icon, hue, word). Row checks and CSV export are kept (`recordsToCsv`, `RecordBulkBar`). Rows are windowed as today. On a phone they are cards. The search field is one element at every width, so crossing 800 keeps its focus.
    - **Keys, here and in Second look:** the list is one tab stop. Arrows and `J` / `K` move, Enter opens, `x` checks a row (All records). With single keys off, arrows and Enter still work. Back scrolls the opened row into the window and gives it the focus.
    - **Selected elsewhere:** the server sends that flag to every role, but the client shows it only on `to_screen`, so a viewer reads "In review, 0 of 4 decided". `queueFlagLabel` returns it for `in_review` too (Task 9; the Articles list follows, it uses the same function). The totals already leave those records out. No server change.
    - A viewer sees the outcome in place of "Your answer".
15. **Second look** (`SecondLook`, **new**): the number of records, **Start** (Enter), which opens the first, then the list at full width; Record, Why, Answers. Records of both phases; a full-text one opens today's full-text screen on that record. On a phone each record is a card: title, why, then the answers. `RecordRows` draws both lists and changes to cards at the same width.
    - Why: "You and Ana differ", "Your maybe", "An answer was Maybe", "A removed copy was answered differently". The reason about AI findings comes with `ai_match`.
    - **My own Maybe**, when the read says `can_change`, is answered again as a decision, not a ruling. A person working alone can then still undo it and change it later.
    - **Settling**, for the rest: the reading screen with both answers in the bar's line. `E`, `M`, `I` record what was agreed, through today's arbitration endpoint with the ids of the answers shown. Maybe is not offered without a full-text step, where the server refuses it. A stale 409 reloads and says so.
    - After a save the next one opens; after the last one, and after Keep, the list.
    - Names show, as the spec asks (3.2, 3.4) and `AssignmentDecisions` already does. The "Reviewer A" labels stay in the full-text form until `fulltext_screen`.
    - Empty: "Nothing needs a second look." For a viewer, who is never sent such a status: "People who screen see here what needs a second look."
16. **"Arbitrated"** also names an outcome the pair settled itself. `outcomeArbitrated` becomes "agreed after a second look", `statusArbitrated` "Agreed". The stored value and API value stay.

### Frame, colours, focus

17. **Panel.** `useSidePanel(pageType, {start, openFirst})` (options **new**): `start` is the main view of a page, `openFirst` opens it on a first visit from 800 up. Page types: `screening` (no main view) and `screening-record` (main view Criteria). A person's open or closed choice is remembered as today.
    - **On a page with a main view, the others are visits.** Esc, Close, or the same button on Setup, Methods or Keys goes back to Criteria when the panel was open before, and closes the panel when it was not. The remembered open state does not change. Esc on Criteria itself is left to the page: it goes back. The panel toggle and `mod+Shift+B` open and close the panel, and that is remembered.
    - **Phone, Criteria:** a view may say `inPage` (**new**). Then `SidePanel` does not cover or block the page; the record screen draws the view itself above the answer bar, at most 60% high, with Close. Setup, Methods and Keys cover the screen as today.
    - A view that loads or fails does so inside the panel only.
    - Reduced motion: the panel opens without its one narrow frame (`resizable-panel.tsx`, the frame before the width is set).
18. **Colours** as tokens in `index.css`: `--answer-exclude`, `--answer-maybe`, `--answer-include` (**new**), equal to the existing `--destructive-text`, `--warning-text`, `--success-text` of each theme. Tint 8% at rest, 14% hover, 20% pressed, 16% with a solid 2 px border when recorded. Icon X, ?, check. The word is `foreground`.
    - Computed on the app's backgrounds: words at least 12.4 to 1 in both themes; icons and borders at least 3.9 (light) and 4.6 (dark) on every tint. The lowest is Exclude, pressed, light. The need is 4.5 for text and 3 for icons.
    - One component, `AnswerMark` (**new**), draws icon and hue in the bar, the lists and the last record. Rows are never tinted.
    - `frontend-ux` §4 rule 5 gains: screening answers show the recorded state in their own hue, 16% and a 2 px border. The success ring stays for everything else.
19. **Focus and screen readers.** After an answer the focus goes to the new record's title (today it falls to the body), unless it is in the panel or the note, so a screen reader reads the title once. One polite live region says only what the focus cannot, and names the record it is about, never the next one: "Barros 2022: Exclude saved", "Not saved: Barros 2022", a refusal, "Answer undone". Nothing on these screens toasts. Back returns the focus to the row that was opened. Buttons have the names "Exclude", "Maybe", "Include"; Keep is part of the name. 24 px targets with a mouse, 44 px on touch.

### Shared fixes handed over

20. **A write that ends while a list loads for the first time.** Proved in the installed 5.108.9: `invalidateQueries` reuses a first read already on its way, so the old list stays. The app's client (`AppQueryClient`, **new**, in `lib/query-client.ts`, used by `App.tsx`) overrides `invalidateQueries`: it first cancels the matching active queries that have no data yet. Proved on the same version: two reads, new data, no error shown. No caller changes.
21. **Overview before a choice:** `OverviewScreening.configured` is already sent. When false, the full-text card reads "Nobody has chosen yet whether full texts are screened." and the title/abstract card "Screening has not started." The action is worded "Start screening"; its key stays `set_up_screening`.
22. **PRISMA before screening:** the counts stay, so stored tests and sums hold. `PrismaCountsRead` gains `screening_began` (Contracts). When false, the panel and the diagram name that number "Not screened in prumo" instead of "removed for other reasons".
23. **Small ones:** the comment at `PanelToggleButton.tsx:43`, and "header toggle" in the titles of the two `ArticlesSplitShell` tests, are corrected.
24. **The empty page in `shell-frame.ui.e2e.ts`** (lines 295, 326, 507; twice on one run). Cause unknown, so no guess is built in. Task 13 runs these three 20 times with trace on. If it shows, find the cause before merging; if not, say so in the PR with the counts. No retry or longer wait is added to hide it.

### Not in this slice

PDF, reasons, Not retrieved, Skip (`fulltext_screen`); sorting; key terms, `H`, `W`, digits; AI match, line, `R`, `L`, consent, quotes (`ai_match`). None has a button, row, key, text or empty place here. **The full-text view keeps today's screen**, also in the header count. Its two empty states are told apart:
- **Nobody has chosen** (`reviewer_count` null): the default has a full-text step, so it says "No full texts yet. Records you include or mark Maybe come here." with a button to Title & abstract.
- **No full-text step was chosen:** it says so, with Setup for managers, "A manager can add it in Setup." for others.

## Contracts

```text
Changed   GET /projects/{id}/screening/records        200 with no choice stored (was 409 SCREENING_NOT_CONFIGURED);
                                                      still 409 when a choice is stored and the asked phase is "none"
          ScreeningRecordsRead.reviewer_count: int | null      null while nothing is chosen
          ScreeningRecordRow + my_answered_at: datetime | null = null
          ScreeningRecordRow + second_look: ScreeningSecondLook | null = null     new schema
              why: "people_differ" | "maybe" | "copies_differ"
              answers: [{reviewer_name: str | null, mine: bool, decision}]
          ScreeningConfigRead + title_abstract_decides, full_text_decides: Decides | null = null
              Decides is the existing "one_person" | "two_people" | "none"
          PrismaCountsRead + screening_began: bool = true
          POST /screening/assignments/{id}/decisions: the same decision, reason and note as the caller's current
              counted answer stores nothing and returns the record (was a second row, or 409 SCREENING_DECISION_FINAL)
          Limits per minute: that POST 120 -> 300, GET /screening/assignments/{id} 120 -> 600
          Overview hrefs: Decision 2
Kept      ScreeningConfigRead.reviewer_count, .full_text_reviewer_count, .full_text_enrolled,
          .reviewer_capable, .enrolled; ScreeningRecordRow.ta_reviewer_count
          every endpoint and every other write; POST undo and POST arbitration still refuse with no choice
Removed   no endpoint: every one still has a reader
```

**Who sees what**

| Data | Who |
|---|---|
| `my_answered_at` | the caller's own counted answer only; null after an undo |
| `second_look` | only when the caller's row status is `conflict`, which the server gives only to a seated person or an arbitrator once the answers may be seen (`caller_status`). Built from that status, never from the raw state. `copies_differ` never says what the copy's answer was |
| `*_decides` | every member; the sentence is already shown to them as a count today |
| policy read, preview and write | managers only, as today |
| records with no choice | the status each role has today for an unanswered record; a phased `full_text` read with no choice gives no rows |

The old config fields stay in this slice: the old bundle reads them, and the full-text screen still uses three. `fulltext_screen` deletes the last readers; the fields go in the first release after that one is in production.

## Safe in production alone

- No migration. API and bundle can go in either order.
- **Old bundle, new API:** with no choice it never asks for records (it waits for `reviewer_count`), so the null is not seen. The new `set_up_screening` address opens its "not set up" page, which links to Settings. `second_look` is unknown to it and opens Title/abstract.
- **New bundle, old API** (minutes): the records read answers 409 with no choice; the home shows one line and Retry. Missing new fields read as null: no last answers, Second look rows without a reason, Setup reads the old counts, PRISMA as today. The old limits answer 429 to a very quick person: the store waits and sends again. A repeated answer is caught by the check before Retry. A test runs the new screens on a response without these fields.
- **Rollback** of either side is safe; nothing stored has a new shape.
- **An identical answer is no longer a second row.** Nothing is lost: the first row holds the same answer, reason and note, with the AI mark it was given under. It is what Keep does.
- **What people notice:** the list beside the record is gone at title/abstract; keys 1, 2, 3 become `E`, `M`, `I`. At full text the old keys stay until the next slice. Known limit, stated in the PR.

## Review focus

1. Blindness: `second_look`, "Ana has 210 left", the answered number, the sentence when an answer cannot change, a viewer's list.
2. The answer queue: order, failure, Retry after a lost response, undo during a save, Back, sign-out, two tabs, two people.
3. Keys: nothing stored by a held key, a burst, `U` then `I`, `G` + letter, or with a panel view open.
4. Old addresses, each role. One panel and one toggle on every view.

## Order

| Wave | Tasks | Model tier | Why |
|---|---|---|---|
| 1 | 1, 2, 3 | 1, 2: highest; 3: middle | server reads and one write rule that must lose no answer; shared hooks used by every page; tokens |
| 2 | 4, 5 | highest | the frame every page uses; the store that must lose no answer |
| 3 | 6, 7, 8, 9 | 6: highest; 7, 8, 9: middle | the bar and its keys; home, lists and words |
| 4 | 10 | highest | the reading screen joins the store, the bar and the panel |
| 5 | 11 | highest | Look again and settling: which write, and blindness |
| 6 | 12 | highest | wiring and deletions, all gates green |
| 7 | 13 | middle | E2E and documents |

No file is in two tasks of one wave. Copy: Task 3 creates and registers `lib/copy/screeningRead.ts`, `screeningHome.ts` and `screeningLists.ts` (**new**). `screeningRead.ts` then belongs to Task 6, 10 and 11 in turn, `screeningHome.ts` to Task 7, `screeningLists.ts` to Task 8. `lib/copy/screening.ts` belongs to Task 5 in wave 2, Task 9 in wave 3 and Task 12 in wave 6.

## Task 1: server

**Files:** `backend/app/schemas/{screening,prisma}.py`, `services/{screening_review_service,screening_config_service,prisma_service,project_overview_actions}.py`; `api/v1/endpoints/screening.py` (limits and the 409 text); tests `test_screening_records.py`, `test_screening_records_unit.py`, `test_screening_review.py`, `test_screening_concurrency.py`, `test_screening_production_fixture.py`, `test_screening_config.py`, `test_prisma_counts.py`, `test_project_overview_actions.py`; `frontend/types/api/*`; the row and config fixtures typecheck asks for.

- `records`: refuse only when `policy.configured` and the asked phase has no `required`; everything else follows from the pending state a phase without a choice already has. `test_records_phase_is_optional_and_closed` keeps passing unchanged.
- `decide`: after the lock and the snapshot, before the refusals, compare with the caller's counted answer; equal means return `_read`. It reads nothing about a colleague that the GET does not give.
- `second_look` from the row's own status; names through `profile_names`, one read for all rows.
- Read `backend-development` first. No new predicate: reuse `record_status`, `copies_differ`.

**Failing tests first**
- `test_records_open_before_anybody_chose`: 200, every row `to_screen` for a reviewer, `in_review` for a viewer, `reviewer_count` null; the first answer then stores the default.
- `test_my_answered_at_is_only_mine` and null after undo.
- `test_second_look_only_on_a_conflict_i_may_see`: held pair, waiting record and viewer get null; both seated people and a manager get both names; `copies_differ` names no answer of the copy.
- `test_config_says_who_decides_to_every_member`.
- `test_prisma_says_that_screening_has_not_begun`, counts unchanged.
- `test_overview_links_point_to_the_new_views`; the old address in `test_screening_production_fixture.py` changes with it.
- `test_the_same_answer_twice_is_one_row`, one person and two people, then one undo leaves no answer; another note or reason is still a new answer, or refused as today.
- `test_one_reviewer_posting_twice_at_once_writes_one_decision` now expects two good responses and one row.
- `test_the_limits_fit_one_answer_every_400_ms`: reads the two registered limits, as `test_screening_records_unit.py` does.

**Accept:** the screening set, `make lint-backend`, vulture baseline, `check_scope_guards.py`; API types committed.

## Task 2: keys and refetch

**Files:** `hooks/useKeyboardShortcuts.ts` + test, `hooks/useAnswerGuard.ts` + test, `lib/singleKeys.ts` (**new**) + test, `lib/screening/keymap.ts` + test, `lib/query-client.ts` + test (**new**), `App.tsx`, `docs/superpowers/design-system/sidebar-and-panels.md` §7.

- Decisions 12 and 20. The `G` memory resets between tests.

**Failing tests first**
- "a letter after G runs no page key, whichever hook hears it first" (both mount orders); "the letter works again after the time is over".
- "single keys off: letters, digits, ? and G do nothing; Enter, Esc, arrows and mod keys work"; "switching it on works at once, without a reload".
- "a refused press does not start the wait again"; "the same key every 400 ms is always taken"; "five presses 150 ms apart are one answer"; "presses at 0, 180 and 360 ms are one answer"; Duplicates' 600 stays.
- "a write that ends during the first read shows the new data", with the real `AppQueryClient`; "a query with data is refetched once"; "`refetchType: 'none'` cancels nothing".

**Accept:** every existing test of the two hooks passes unchanged.

## Task 3: colours, the mark and the last record

**Files:** `frontend/index.css`, `components/screening/title/{AnswerMark,LastRecord}.tsx` + tests, `lib/copy/index.ts` and the three new copy files, `components/ui/resizable-panel.tsx` + test, `components/layout/PanelToggleButton.tsx`, the two `ArticlesSplitShell` tests, `.agents/skills/frontend-ux/SKILL.md`.

- Decision 18, and the reduced-motion part of 17 and 23. `LastRecord` only draws: record, answer, `onLookAgain`, optional `onUndo`. The bar and the home both use it.

**Failing tests first:** a contrast test that reads the tokens from `index.css` and computes word, icon and border on each tint in both themes; "with reduced motion the panel has its full width in its first frame"; "the last record names the record and its answer; no Undo without `onUndo`".

## Task 4: the frame

**Files:** `components/layout/{sectionViews.ts,SidePanel.tsx}`, `components/navigation/{SectionViewSwitcher,Topbar,Breadcrumb}.tsx`, `contexts/HeaderActionsContext.tsx`, `hooks/useSidePanel.ts`, `lib/screening/place.ts` (**new**), `hooks/screening/useScreeningCounts.ts` (**new**), `components/screening/SetupButton.tsx` (**new**), `components/screening/ScreeningTab.tsx` (mounts the button, and loses the strip effect; nothing else), `lib/copy/navigation.ts`, `docs/superpowers/design-system/sidebar-and-panels.md` §10, their tests.

- Decisions 1–5 and 17. Until Task 12 the Setup button opens today's `settings` view, so the header is measured with everything it will hold. `place.ts` is pure and has the whole table of Decision 2 as its test.
- Articles and Duplicates pass no new option and must behave as before.

**Failing tests first**
- the address table, for manager, reviewer and viewer, before and after a choice;
- "four views in fixed order; a reviewer has no Duplicates"; "Title & abstract is active on All records and Calibration, also as the name of the phone's menu"; "the wide fold does not depend on the number of views";
- "counts leave out held copies and records selected elsewhere"; "no full-text read without a full-text step"; "a viewer has no counts";
- "an in-page view neither covers nor blocks the page under 800"; "a record starts at Criteria whatever was open last"; "first visit: open from 800, closed under it";
- "Criteria open, Setup, then Esc: Criteria is back, also after a reload"; "closed, Setup, then Esc: closed"; "Esc on Criteria reaches the page";
- "the header switch leaves no `article`, `status` or `read`; a link that names a record keeps it";
- "Setup folds to an icon, then leaves under 360; its name stays".

**Accept:** in a browser, no overlap and no cut name with four counts of 1,976 at bar widths 390, 600, 640, 739, 740, 800, 810, 826, 1024, mouse and touch. The numbers go in the task report.

## Task 5: the answer queue

**Files:** `lib/screening/answerQueue.ts`, `hooks/screening/useAnswerQueue.ts` (both **new**) + tests, `lib/screening/errors.ts` + test, `lib/copy/screening.ts` (new error texts only), `hooks/useLeaveGuard.ts`, `components/layout/LeaveGuardDialog.tsx`, `contexts/AuthContext.tsx`, `lib/copy/layout.ts`, their tests.

- Decisions 8 and 11. The store knows no React and no query client: it gets `send`, `check`, `undo`, `rule` and `now`. The hook joins it to the services and the cache; the screens never call `useDecide`, `useUndoAnswer` or `useArbitrate`, which stay for full text.
- `errors.ts` says which codes mean "go on", "stay", "send again" or "needs Setup". Every code of `CODE_TO_KEY` is in one group; a test fails for a new code without one. An unknown code, a 403 and a stale AI suggestion mean stay; the stale one reads the record again first.

**Failing tests first**, fake clock and server
- "ten answers, one every 400 ms, 300 ms per save: ten stored, in order, one at a time";
- "with 2 s per save the third press is refused, says Saving and stays on its record";
- "a failed save brings its record back and the next answer is not sent until Retry works";
- "Retry after a lost response sends nothing twice"; "another answer replaces the unsaved one"; "429 is sent again by itself, and is Not saved after 60 s";
- "U then I before the undo returns stores nothing on the next record"; "U during a save takes back that answer once it is stored"; "two undos in a row"; "an undone record is in the queue again, and the queue goes on from where it was";
- "a list read that began before a save brings back neither the record nor the old undoable";
- "a full record is said once and the queue goes on"; "the first answer of a project waits for its save"; "409 confirm needed keeps the answer";
- "a colleague ten records ahead: their records are skipped without an answer"; "a refusal reads the list at once"; "steady answering reads it every 15 s"; "a record read seconds ago is not read again";
- "Back and a change of view keep the failed and the waiting answer"; "sign-out and closing the window ask"; "another account sends nothing and sees nothing"; "a save that fails while no Screening view is mounted says it once, in a toast with Open".

## Task 6: the answer bar and its keys

**Files:** `components/screening/title/{AnswerBar,KeysView}.tsx`, `hooks/screening/useAnswerKeys.ts` (all **new**) + tests, `lib/copy/screeningRead.ts`, `components/screening/duplicates/DuplicateAnswerBar.tsx` + test.

- Decisions 10 and 12, and the look of Keep in 13. The bar gets its answers, its line and its handlers as props; it knows no store and no query.
- Read `frontend-development` and `frontend-ux` first.

**Failing tests first**
- "a held key, a double press and five quick presses call the answer once";
- "with Setup, Methods, Keys or a menu open E, M and I call nothing and the line says why; the buttons work; Criteria does not pause them";
- "G E and G R call nothing" (with `useNavigationShortcuts` mounted);
- "Not saved wins the line over a refusal, a refusal over the last record"; "a long name is cut, Retry and Undo are not";
- "Keep Exclude stands in the place of Exclude and has Enter"; "single keys off takes the hints away";
- "under 35rem there is a button named Criteria".

**Accept:** in a browser the bar has one height with and without a last record, a message and Not saved, at bar widths 390, 500, 640 and 800, mouse and touch.

## Task 7: home and Setup

**Files:** `components/screening/title/{TitleHome,HomeRows,LastAnswers,NothingLeft,SetupView,MethodsPanel,CriteriaView}.tsx` (**new**) + tests, `components/screening/WhoDecides.tsx` + test, `lib/screening/home.ts` (**new**, pure numbers) + test, `lib/copy/screeningHome.ts`.

- Decisions 6 and 7. `LastAnswers` and the home use `AnswerMark` and `LastRecord` of Task 3. `CriteriaView` is the first visit's list here and the panel's view in Task 10.

**Failing tests first**
- "an empty project has a home with Import records; a viewer has no link";
- "never chosen: the button works, no set-up stands before it";
- "Start becomes Continue after an answer; Enter presses it";
- "nothing left shows the first part that is not zero"; "Ana has 210 left" only with exactly two who can screen, without records selected elsewhere; "with a fake clock, the waiting sentence gives way to 18 to resolve";
- "possible duplicates that wait are named, and nothing says done": manager with the button, reviewer without; "38 new records", and "38 left" when a released copy is among them;
- "answered counts my answers while nothing is decided"; "a colleague's waiting answer does not change my number";
- "Look again and Undo stand under the button at 390, after a reload and with nothing left"; "an unsaved answer shows with Retry";
- "ten last answers, newest first, no AI result"; "first visit shows the criteria"; "phone has no last answers"; "two columns from 40rem, one under it";
- "no criteria: managers get the link, others nothing";
- "a viewer reads Setup without one control, and no policy request is made"; "without the new fields the sentence comes from the counts"; "no Calibration link before a choice";
- "the duplicate check shows running, failed and Retry, managers only";
- "loading shows skeleton rows"; "a failed read shows one line and Retry"; "a panel view that fails leaves the home alone".

**Accept:** the home at 1440, 1280x720, 820 and 390, panel open and closed, beside `L-home-*.png`.

## Task 8: All records and Second look

**Files:** `components/screening/title/{AllRecords,SecondLook,RecordRows}.tsx` (**new**) + tests, `lib/copy/screeningLists.ts`.

- Decisions 14 and 15. Reuse `useRecordWindow` and the CSV functions.

**Failing tests first**
- "a viewer reads the outcome in place of Your answer";
- "a reviewer's list never shows an outcome that is not theirs to see" on a waiting row;
- "each reason has its sentence; a row without `second_look` (old API) has none and still opens";
- "a full-text row links to `full_text` with its record"; "Start opens the first";
- "one tab stop; arrows, J, K, Enter and x; with single keys off arrows and Enter still work"; "Back gives the focus to a row that was outside the window";
- "at 390 both lists are cards: title, why, both answers";
- "search keeps focus and text when the width crosses 800"; "2,000 rows draw only the visible ones"; "export holds the checked rows";
- the two empty sentences, the viewer's one, and "nothing matches the search".

## Task 9: words on Overview, PRISMA and statuses

**Files:** `components/overview/{OverviewCards,OverviewNextAction}.tsx`, `lib/copy/{overview,reporting,screening}.ts`, `components/prisma/PrismaCountsPanel.tsx`, `lib/reporting/flow.ts`, `components/screening/RecordStatusChip.tsx`, their tests, and `FullTextRecordView.test.tsx` and `ScreeningRecordList.test.tsx`, which name the old words.

- Decisions 16, 21 and 22, and `queueFlagLabel` of Decision 14.

**Failing tests first:** "before a choice the Overview does not say off"; "PRISMA before screening names the articles as not screened in prumo", panel and diagram; "without the field it reads as today"; "an outcome the pair settled reads Agreed", and at full text "2 reviewers, agreed after a second look"; "a viewer reads Selected elsewhere, not In review".

## Task 10: the reading screen

**Files:** `components/screening/title/{TitleRecord,RecordDetails,Announcer}.tsx` (**new**) + tests, `lib/copy/screeningRead.ts`.

- Decisions 9, 11 and 19, and Criteria of 17, for the queue. It joins the store (Task 5), the bar (Task 6) and `CriteriaView` (Task 7). Setup and Methods arrive as panel views from the caller.
- Read `frontend-development` and `frontend-ux` first.

**Failing tests first**
- "I stores include and shows the next record, focus on its title"; "an answer before the text is there is refused";
- "a failed save comes back with its answer, Retry has the focus and Enter sends it"; "I on the returned record replaces its answer and does not touch the next one";
- "a note typed on the next record is still there after a failed save"; "typing answers nothing and the screen does not switch under it"; "the note goes with its record";
- "U from the record, the home and nothing left opens the undone record";
- "with a slow save and two answers the live region names each saved record, never the next";
- "the suggestion shows only when served, and its id is sent";
- "409 confirm needed: the sentence with the number, Open Setup for a manager only, then Retry stores it";
- "open record gone: said once, the next loads"; "a record that did not load has one line and Retry";
- "phone: Criteria is above the bar, the answers stay reachable".

## Task 11: Look again and settling

**Files:** `components/screening/title/{TitleRecord,SettleAnswers}.tsx` (the second **new**) + tests, `lib/screening/recordMode.ts` (**new**, pure) + test, `lib/copy/screeningRead.ts`.

- Decision 13 and the settling part of 15. `recordMode(read, config)` gives `answer`, `change`, `settle` or `read_only`, and the sentence. Settle takes its answers from `peer_decisions` and `my_decision`.

**Failing tests first**
- the mode table: `can_change`, `can_resolve`, neither; "decided by a colleague", "in review" and "viewer" have no answer buttons;
- each sentence in its case; "the two-people sentence is the same whether or not the colleague answered";
- "Keep writes nothing"; "a change waits for its save, then goes back";
- "one person's Maybe answered again is a decision, not a ruling, and can be undone and changed";
- "a settled record can be settled again; Keep writes nothing";
- "settling sends the ids of the answers shown, and the suggestion's id when served; no Maybe without a full-text step"; "a stale 409 reloads and says so"; "after the last one the list shows";
- "an article that is not in the read, a 403 and a 404 go back with one sentence", from each of the three addresses.

## Task 12: wiring and deletions

**Files:** `components/screening/{ScreeningTab,ScreeningWorkspace,AssignmentView,ScreeningRecordPanel,ConflictRulingForm,ShortcutsHelp,DecisionButtons,ScreeningStatusViews}.tsx`, delete `ScreeningSettings.tsx`, `components/screening/duplicates/DuplicatesView.tsx`, their tests and fixtures, `lib/screening/{records,keymap}.ts`, `lib/copy/{screening,duplicates}.ts`; tests `projectSectionNav`, `sidebar-screening-tabs`, `ProjectView.screeningTabs`, `overviewFixtures`, `OverviewTab`.

- `ScreeningTab` renders by `screeningPlace`. It owns the `useSidePanel` of the title/abstract views and Second look; Duplicates owns its own and takes `SetupView` as a view; Full text and Calibration have none (Decision 5). `useDuplicateCheck` stays mounted in the tab.
- The two empty states of Full text ("Not in this slice").
- Every `phase === 'title_abstract'` branch goes from the old components, with its props, tests and copy: settings and "not set up" texts, `keyboardHint`, `keyboardHintNoMaybe`, `shortcutDecide`, `tabSettings`, `openSettings` and what `check_copy_keys.py` then lists. Before a key is deleted, search for it; `t()` shows an empty text for a missing one.

**Failing tests first**
- "each address of the table renders its screen", through the real tab;
- "Second look, a full-text row: that report is open"; "header switch: no record, status or queue is left in the address";
- "every view has one panel toggle at most, and one `mod+Shift+B` toggles once"; "Setup opens from every view"; "S and D wait while Setup is open in Duplicates";
- "Full text before a choice does not say off"; "with no full-text step it does, with Setup for a manager"; both for a viewer;
- "full text works as before without title/abstract props"; "the new screens on a response of the old API".

**Accept:** all frontend gates of Global constraints, green.

## Task 13: E2E and documents

**Files:** `frontend/e2e/flows/{screening.ui,shell-frame.ui}.e2e.ts`, `flows/screening.duplicates.ts`, `_fixtures/{screening-page,screening,ensure-fixtures,fixture-ids}.ts`; `backend/AGENTS.md` (a repeated answer stores nothing); the spec's `title_screen` lines, dated.

| Today's step | Becomes |
|---|---|
| owner lands on Settings and saves Who decides | owner lands on the home; opens Setup, chooses, saves |
| "To screen 4", "All 4" | "4 records left"; All records has 4 |
| B: Start screening, key `1`, record panel, "you: 0 left", Undo last answer | Start, `I`, last record in the bar, the home with nothing left, `U` |
| Second look tab, "Use Reviewer A's decision", "Saved what was agreed" | Second look view, open the record, `I`, the list is empty |
| settings address, "2 in full text" | Setup; the header count of Full text |
| full-text steps, AI test at the calibration address | unchanged |
| "To screen 4/5" at 1440 and 390 | the home's number |
| reset test: `reviewer_count` null, 5 and 5 | unchanged, plus `screening_began` false |
| shell-frame: opens `settings` and saves; five views | home and Setup; the views of Decision 1 |

Data: a viewer user joins `ensure-fixtures.ts` and is a member of the screening project. The project with 12 articles and the one with extraction data (one article, one run opened through the API) are made by their tests and removed by `removeMade`.

New tests
- "from records and no set-up, one click then I stores a decision";
- "one answer every 400 ms stores twelve of twelve" (own project of 12 articles; the POSTs are counted);
- "a failed save stops the queue": one POST aborted, the next not sent, then Retry;
- "the server stored it but the response was lost": Retry leaves one answer, and one `U` takes it back;
- "a held key, a double press and a burst answer one record"; "U then I at once stores nothing on the next record";
- "G E and G R store nothing"; "Setup open: I, E and M store nothing, and Esc brings Criteria back";
- "single keys off, then on again by click";
- "a viewer reads Setup and has no button";
- "a project with extraction data": refused, Open Setup, confirm, Retry stores;
- phone 390: read, open Criteria from the bar, answer, undo, and undo the last answer from the home; targets of 44 px;
- header widths of Task 4 again, on the finished page;
- the layout standard's checks at 1440, 1280x720, 820 and 390.

Decision 24: the three shell-frame tests 20 times, with the counts in the PR.

**Accept:** `/design-review` of home, record, Setup, Second look and All records in light and dark at the four sizes, beside the prototype's `shots/L-*.png`; both E2E files green twice in a row; no real AI model runs.
