---
status: shipped
last_reviewed: 2026-12-28
owner: '@raphaelfh'
shipped_on: 2026-12-28
---

# Screening rethink: key terms — implementation plan (slice `key_terms`)

> **Archived: historical record, not the current state.** Shipped in #1202.

> **For agentic workers:** use superpowers:subagent-driven-development, one task at a time.

**Goal:** the words that matter are underlined in the title and abstract, grouped under their criterion. They come from the protocol, from the person (select words, pick the criterion) and, on request, from the AI. Done when selected words become a term in two actions, no AI suggestion is served for an unanswered record, and a colleague's term is not served before both answered.

**Architecture:** The server decides which terms a person may see and returns one list. Protocol terms are worked out at each read and never stored. A pure function in the browser finds the terms in the text. Its twin in Python counts records for the AI suggestions, and one file of cases holds both to the same rule. Suggestions copy the shape of the search module's suggestions: a stored run, a worker, a closed answer, a snapshot, and append-only choices.

**Spec:** `docs/superpowers/specs/2026-12-24-screening-rethink-design.md` (3.2, 3.2.1, 3.5, 3.6, section 5 module Key terms, row `key_terms` of section 8). **Look:** prototype version R and `layout-standard.md` in `.superpowers/sdd/2026-12-24-screening-rethink/` of the worktree `screening-rethink`. Where they differ, the spec wins.

**Built before this:** `fulltext_screen` and `sorting`. This plan was written against the full-text code at `f430709a`. Read the real files again before Task 5.

## Global constraints

Those of `2026-12-24-screening-rethink-fulltext_screen.md` hold (test database check, the screening set, frontend gates, React Compiler, tests without machine speed or fonts, git rules), except its "No migration". Added here:

- One additive migration, **next free number** (the head was 0116 when this was written). It creates tables and changes none. No decision, note or history is touched.
- Terms change no order, no match and no answer. No text claims that they save time or are complete.
- An answer never waits for a term. If the terms fail, reading and answering go on.
- The queue is reached only through `app/worker/publish.py` (`check_queue_calls.py`). No kickoff spends the deployment's key. No real model in a test.
- The knip, vulture and copy-key gates may fail between Tasks 1 and 11, because new code has no reader yet. All are green at the end of Task 11.
- Names marked **new** do not exist. Every other name was read in the code.

## Current files: kept, changed, deleted

Nothing is deleted as a whole file: no earlier key-term feature exists. What is replaced inside a file goes in the same task.

| File | Fate |
|---|---|
| `components/screening/title/CriteriaView.tsx` | changed: the plain lists become numbered rows; the old bullet markup goes (Task 6) |
| `components/screening/fulltext/ReasonQuestion.tsx` | changed: found terms under each criterion while nothing is asked (Decision 7) |
| `components/screening/StructuredAbstract.tsx` | changed: draws each paragraph through `MarkedText` (**new**) |
| `components/screening/title/{RecordFrame,TitleRecord,OpenedRecord}.tsx` | changed: terms, lit criterion, selection menu, new view |
| `components/screening/title/{KeysView,HomeRows,TitleHome}.tsx`, `components/screening/ScreeningTab.tsx` | changed: keys, home row, shared view |
| `components/screening/title/RecordDetails.tsx` | changed: `RecordAbstract` passes the terms on, also in the folded abstract of a full text; MeSH and keywords get no marks |
| `hooks/screening/useAnswerKeys.ts` | changed: three options (Decision 9) |
| `components/screening/fulltext/FullTextBody.tsx` | changed: marks in its title; gives its viewer store to the record screen |
| `pdf-viewer/{PrumoPdfViewer.tsx,ui/SearchBar.tsx,core/{state,store}.ts}` | changed: the find bar can be opened with a word (Decision 8). Run screens keep their behaviour |
| `pdf-viewer/core/pageText.ts` | changed: `foldChar` and its ligature table move to `lib/text/fold.ts` (**new**); the old copy goes |
| `services/search/suggestions.py` | changed: the engine token and `EngineChangedError` move to `services/ai_start.py` (**new**), used by both |
| `services/reporting_methods_service.py`, `schemas/reporting_methods.py`, `lib/reporting/methodsText.ts` | changed: one sentence |
| `components/search/strategy/{SuggestTerms,SuggestedTermRow}.tsx` | kept. The engine problem lines (`PROBLEM`, `ChooseEngine`) move to a shared part, not a copy (Task 11) |

## Decisions

### Matching

1. **One rule, whole words.**
   - Text and term are folded first: accents off, case off, ligatures split, soft hyphen dropped (`foldChar`, with its map back to the original letters). Characters nobody sees (zero-width, direction) are left out too.
   - A word is a run of letters, digits and marks of any script. In scripts written without spaces (Han, Hiragana, Katakana, Thai, Lao, Khmer, Burmese) each letter is one word, so the same code finds a term inside a longer run.
   - A phrase matches the same words in the same order. Spaces, hyphens, dashes and apostrophes between them are alike: "home-based" finds "home based", not "homebased". It never crosses a paragraph.
   - **Other punctuation and signs: exactly those of the term, at the same place.** "2.5 mg", "diabetes, type 2", "COVID-19/SARS" and "CD4+ cells" are found as written; "usual care" does not cross the comma of "usual, care", and "diabetes, type 2" does not find "diabetes type 2". "≠" is not "=": of all accents and strokes that folding drops, the stroke of a sign (U+0338) stays. A space beside the sign does not count ("COVID-19 / SARS"), except between two numbers: "2.5" is not the end of one sentence and the start of the next in "group 2. 5 mg".
   - **No number is cut.** A point, a comma or a middle dot between two digits makes one number: "5 mg" does not mark the end of "2.5 mg", nor "BMI 30" the start of "BMI 30.5". A selection that cuts a number takes the whole of it.
   - **Every term that can be stored can be marked.** Signs at the ends are cut, and at the start a vowel sign that lost its letter. What is left must be inside the limits of Decision 5. By hand and at the server anything else is refused with one sentence, "A key term has 1 to 8 words of letters or numbers, and 2 to 80 characters."; a selection gives the sentence of Decision 10; a suggestion is dropped.
   - *Why whole words:* "rat" must not mark "rate".
2. **Spelling and plurals, by small closed rules.** They apply to both sides, so they only have to give equal forms, not correct words.
   - **One spelling,** for every word of 5 letters or more: `ae` and `oe` read as `e` ("anaemia", "oestrogen"); from 6 letters, `our` at the end or before a final `s`, `al` or `ed` reads as `or` ("tumour"); `is` before a final `e`, `ed`, `es`, `er`, `ers`, `ing`, `ation` or `ations` reads as `iz` ("randomised"), and `ys` before a final `e`, `ed`, `es`, `er`, `ers` or `ing` reads as `yz` ("analysed").
   - **A light plural, on the last word only.** Two words match when they are equal, or one is a singular of the other. The singulars of a word of 4 or more letters are: without its final `s`, unless it ends in `ss`, `us` or `is`; from 6 letters, without `es` after `s`, `x`, `ch` or `sh`; from 7 letters, without `es` after `r` or `n` ("tumores", "lesiones"); from 5 letters, `ies` as `y`.
   - **Ten pairs in a table:** women/woman, men/man, children/child, mice/mouse, feet/foot, teeth/tooth, analyses/analysis, diagnoses/diagnosis, metastases/metastasis, criteria/criterion. They too apply to the last word only.
   - Order: take the word and its singulars (rules and table), then put each in the one spelling, then compare. Length is counted on the folded word.

   Not covered: a plural on both words ("ensaios clínicos" from "ensaio clínico") and the Portuguese plurals that change the end ("lesões", "animais", "homens"). The person adds those as terms. *Why no stemming:* it needs a language per record, which is not stored, and it marks words nobody asked for. *Why these rules:* a criterion that says "randomised" and shows nothing in a text with "randomized" would push towards Exclude.
3. **Abbreviations keep their capitals.** A term of 2 to 5 letters or digits written in capitals ("MS", "AIDS", "RCT") matches only capitals, with an optional final `s` ("RCTs"). Other terms of 3 letters or fewer match exactly, without plural. **Same term:** `term_key` (**new**) is the folded words, with a space between two or the punctuation that stands there, so it is equal only where the same text is marked: "home-based" and "Home based" are one term, so are "diabetes, type 2" and "diabetes,type 2"; "2.5 mg" and "2 5 mg" are two, "diabetes, type 2" and "diabetes type 2" too. An abbreviation keeps its capitals, so "AIDS" and "aids" are two terms. A term equal to one the person has is not stored again. The key is worked out from the word at each read; the stored one is a record of the day. Adding, hiding and "already a key term" all compare this key, in both languages.
4. **Overlap:** the longest match wins, then the one that starts first. A letter has at most one mark. If two criteria hold the same term, the mark takes the first criterion's look and answers to both.
5. **Cost:** the text is split once. Terms sit in a map by the forms of their first word, so each word of the text costs one lookup, plus a comparison for the few terms that start with it. Limits: a term has 2 to 80 characters and 1 to 8 words of one paragraph, where a run of letters of the scripts without spaces counts as one word here; a person has at most 200 terms in a project; the page uses at most 400. Work is done when the record or the terms change, never on a key press. The builder measures once with 400 terms on a 20,000-word text and writes the figure in the report; no test asserts a time.
6. **Two implementations, one set of cases.** `frontend/lib/screening/termMatch.ts` (**new**) marks; `backend/app/services/screening_term_match.py` (**new**) counts. Both suites read `backend/tests/fixtures/screening_term_cases.json` (**new**), so a rule changed on one side fails the other. *Why not on the server only:* marks would wait for a request per record, and a new term would not show at once.

### Marks and the find

7. **Marks wherever the app itself draws title and abstract:** the queue, Look again, settling, a full-text record without a PDF, and with a PDF the title above it and the abstract folded in *Abstract and details*. An underline of 2 px and no change of size, so nothing moves. The line style and colour tell the group: population, intervention, comparator and outcomes use the `--pico-*` colours; study design and everything else use the muted text colour; a term of an exclusion criterion is dashed. Contrast of the line is at least 3:1 in both themes.
   - **Colour is never the only sign:** in the Criteria view each criterion lists its terms found in the open text, with the same line. A criterion without any lists nothing. "Also underlined" below lists the found terms of no criterion. At full text `ReasonQuestion`, which stands in its place, does the same for title and abstract while no reason is asked, without light or digits.
   - The underline is a plain `<span>`: no `<mark>`, `title`, role or description, because a screen reader would say it at every word. The rows of Criteria give the same in text.
   - `H` hides and shows the lines, in both phases. The lists in Criteria stay. The choice is kept in this browser per person (`prumo:key-term-marks:<user id>`, **new**).
   - Text stays text: React nodes, never HTML from a string.
8. **A PDF gets no marks now, only a find.** In Key terms at full text each term has *Find in the PDF*. It opens the viewer's own find bar with the word, goes to the first place, and closes Key terms, so Criteria is back and the answer keys work at once.
   - *Why:* the viewer paints one query at a time and reads pages as they come; marking all terms on all pages is new viewer work that the run screens share. A long paper with hundreds of underlines also helps little.
   - The find bar is state inside `PrumoPdfViewer`. The viewer store gets the action `openSearch(query)` (**new**), which sets the query, goes back to the first match when the query is the same, and grows a counter the viewer listens to. Both PDF and parsed text already search. The find uses the viewer's rule (part of a word counts); the button does not promise the same count.
   - **`openSearch` never moves the focus into the field:** there the next `I` would be typed instead of answering. `SearchBar` takes the focus only on `focusRequest`, which `Cmd/Ctrl+F` and the toolbar button both raise. Its previous and next buttons give the focus to the field only when it was opened that way.

### Keys

9. **At title/abstract `1` to `9` find a criterion; at full text a digit only answers the question after `E`.** The two never meet:

   | Where | Digit |
   |---|---|
   | Title/abstract, reading | lights that criterion's words and scrolls to the first; again turns the light off |
   | Full text, reading | nothing, as today |
   | Full text, question open | picks the reason, as today |
   | "Add as key term to" menu open | picks the criterion |
   | Another panel view, a dialog or the Keys view open | nothing |

   - `useAnswerKeys` gets `onCriterion(at)`, `onTerms` and `onMarks` (all **new**). `onCriterion` is bound only when `reasons` is undefined. It does not go through `useAnswerGuard` and cannot answer. A held key does not repeat. The menu cannot open while the question is open.
   - *Why not digits at full text too:* the same key would find before `E` and answer after it. One slip stores a reason. There is also little to find: the PDF has no marks.
   - Criteria are numbered on the page, from the rows it already shows: inclusion from 1, then exclusion, further ones by click. These are the numbers the reasons have at full text when the protocol has exclusion criteria, because both come from the same two lists.
   - **Rows and terms meet by side and exact text, never by number:** the two reads can be from before and after a protocol save. A row that finds no partner shows no terms, is left out of the menu of Decision 10, and makes the page read both once more. Two rows whose texts differ only in case or spacing share one criterion id: both show its terms and both light them.
   - **A press always shows an answer.** The row says "3 places" or "None found as written" and is `aria-pressed` while lit. When the Criteria view is not on screen, the same stands in one line just above the answer bar (`TermLine`, **new**): "Criterion 2: 3 places." or "Criterion 2: none of its key terms found as written." It covers text and moves nothing. It goes with the next digit, answer, selection, click elsewhere, scroll or record, never by time, and Tab does not close it. The live region says it too. No text says that the criterion is met or not.
   - `W` opens Key terms; with words selected it opens the menu instead. `W` works on the home, in the lists and beside any view, like `?`. `H` works while reading. With single keys off, digits, `W` and `H` do nothing; the buttons still work.
   - `W` puts the focus on the view's heading, as every view does, so Esc closes it. The *Add a term* field comes next by Tab. In the field, Esc moves the focus to the heading; a second Esc closes.

### From selected words to a term

10. **Two actions: select, pick.** Selecting words in the title or abstract opens a small menu, "Add as key term to": the criteria in their own words with digits 1 to 9; then, without a digit, each element of the question that has a description and no criterion of its own ("Comparator", "Outcome(s)"), by its label; then *No criterion*. One click, tap or digit adds the term. It works wherever Decision 7 marks.
    - The menu has `role="menu"` and is a portal, a direct child of `document.body`: so answer keys already wait (`isDialogOpen`) and the bar already says why (`watchOverlays` sees only children of the body). It opens when the pointer is released, not while dragging. It takes no focus, so copy still works; arrow down goes into it. Esc, a click elsewhere or an empty selection closes it and does nothing else.
    - **Touch:** the browser's own handles select. The menu then sits just above the answer bar, away from the system's own menu, with rows of 44 px. It takes at most 40% of the height and scrolls inside; if it would cover the selected words, the text scrolls them into view above it.
    - **Keyboard:** page text has no caret, so `W`, then Tab to the *Add a term* field: type, choose the criterion, Enter. The field stands first in the view and keeps the focus after an add. The criterion last used is chosen already.
    - Spaces and punctuation at the ends are cut. A selection over two paragraphs, over 80 characters or over 8 words gives one sentence instead of the list: "Select up to 8 words from one paragraph."
    - **The way back is there at once:** `TermLine` says "Added to criterion 2." with the button *Undo*, which removes the term. It is no menu and no dialog, so the answer keys work. `U` stays the key that takes back an answer, never a term.
    - The mark shows at once. A refused save takes it away and says so once, with Retry. The term already in the list is not added twice; the menu says "Already a key term" from the person's own list only. A criterion that left the protocol meanwhile (`CRITERION_CHANGED`) gets no Retry: the page reads the criteria again and asks "The criteria changed. Pick again."
    - One quiet hint under the abstract, "Select words to add a key term.", until the first use or the third record. Kept in this browser.
    - Only people who may review add terms. A viewer sees marks and the list.

### Which terms, and where they are kept

11. **Protocol terms are derived, not stored**, by `services/screening_protocol_terms.py` (**new**, pure) from `protocol_facts`:
    - the keywords as written;
    - a criterion or an element's description, when the whole text has at most 4 words, or is a plain list: every part between commas or semicolons has at most 4 words ("or" and "and" at the start of a part are cut off). Any other text gives nothing: a sentence is never cut at "and", "or" or a slash.
    - A text or part is dropped when it holds a digit, "and", "or", a comparison ("older", "more", "less", "at least") or a negation ("no", "not", "without"), or is one of a short list of general words ("studies", "patients", "human"). The lists hold English, Portuguese and Spanish. In a script without spaces a part has at most 8 letters.
    - *Why so few:* a wrong word is underlined for the whole team on the first record, and each person must hide it. "Adults aged 18 years or older", "Studies with 10 or more participants" and "Trials with or without placebo" give nothing. The person's own words and *Suggest terms* fill the rest. No AI does it silently.
    - The group is the criterion, by its id in `protocol_facts`, or the element of a description; a keyword has none. Found terms without a criterion stand in one quiet line under Criteria: "Also underlined: usual care (comparator)."
12. **A person's term keeps the criterion's id and its words of that day**, or the element and its label. A reworded criterion has a new id. Its terms, and those of an element that is gone, then move to a group "No longer in the protocol", with the old words. They stay marked until removed; a digit does not find them. Nothing is guessed about which new criterion replaced it.
13. **Removing.** Your own term: removed for you now, and for colleagues by Decision 15. A protocol term or a colleague's: hidden for you only. Both have Undo and both are rows, never a DELETE. *Why:* one person must not change what another sees while they read, and hiding by the word needs no id of a colleague's row.
14. **Two tables, both new, in one migration.** The spec names one; the second is needed because a suggestion runs in a worker and keeps its AI snapshot.
    - `screening_terms`, **append-only** (trigger `refuse_append_only_change`, as in 0115). Each row is one thing a person did: `project_id` (CASCADE), `person_id` (SET NULL), `kind`, `term_id`, `term`, `term_key`, `criterion_id`, `criterion_text`, `side`, `element`, `assignment_id` (the record it was done beside, SET NULL), `run_id` and `candidate`, `created_at` (`clock_timestamp()`).

      | `kind` | Names | Means |
      |---|---|---|
      | `added`, `restored` | `term_id` | the term is in use |
      | `used` | `term_id`, run and candidate | the same, from a suggestion. Also written when the person has the word already |
      | `removed` | `term_id` | not in use |
      | `hidden`, `shown` | word and criterion or element | for this person only |
      | `dismissed`, `undismissed` | run and candidate | for this person only |

      CHECKs hold this shape, and that a row names a criterion or an element, never both. The newest row counts. `term_id` is made at the first `added` or `used` and keeps the terms of two deleted accounts apart. "From the AI" is a term whose first row is `used`.
    - **No unique key on the word.** One person's writes in a project queue on `take_advisory_xact_lock(db, project_id, person_id)`; under it the service looks for the person's own term with the same `term_key` and criterion or element. In use: it answers with that one and stores nothing (`used` is stored always). Removed: it writes `restored`. *Why:* a key over the person fails when a second account with the same word is deleted, and one over the project would tell that a colleague has the word.
    - `screening_term_runs`: the columns and life of `search_suggestion_runs`, without concept, strategy version, question and headings; plus `criteria_hash`. Candidates keep the criterion's id, words and side of that day, reason and count. A run belongs to its asker: the request is unique per project, asker and `request_id`, the one open run per project and asker, and every lookup names the asker.
    - RLS on, no policy, no grant to `anon` or `authenticated`; the privilege manifest is made again. All go with the project. Deleting an article empties `assignment_id` and keeps the term: it belongs to the project.
    - The ledger needs no change: the pass kind `suggest` exists.

### Blinding

15. **The server decides; the page is never sent what it may not show.** One function, `visible_terms` (**new**), is the only reader:

    | Who decides now | Read without a record (home, lists) | Read beside a record |
    |---|---|---|
    | One person, in every phase in use | the protocol's and the whole team's | the same |
    | Two people in any phase, or no choice yet | the protocol's and your own | the same, plus colleagues' when `reveals_peers` is true for you on this record |

    - **Of a colleague's rows, only some count for you,** and the newest of those says whether the term is in use. A row done beside no record counts. A row done beside a record counts:
      - while two people decide or nothing is chosen: only when that record has a live state and `reveals_peers` is true for you there. A record that `assignment_states` does not return (moved, a removed copy, no longer in full text) hides its rows;
      - while one person decides: unless that record is held, because its authors may still take their answers back.
    - So an add, a *Use*, a *Restore* and also a removal beside a record that waits change nothing for a colleague until that record is revealed. A term they could see before stays.
    - **Every write goes to the record's address whenever a record is open,** also from the panel; the project's address is for the home and the lists.
    - A deleted article leaves its rows without a record, so they count: nobody can answer it any more.
    - Nothing else tells: no hidden count, no "2 more after you answer", no name, no different error. The read runs the same queries in both cases, and while one person decides a held record looks like any other: only the rows done beside it are left out. A colleague's term comes without id, date or record.
    - The panel says one fixed sentence to everybody while two people decide: "While two people decide, terms you add show only to you until you have both answered."
    - Methods and exports: Decision 21.
16. **A change of who decides works at the next read**, with nothing to convert. One to two: colleagues' terms disappear from open records; what a person already saw stays seen, and Setup's text is not changed for it. Two to one: the team's terms show. A record with one answer is then decided by the rules that exist; one with two answers inside the hold stays held, and the rows done beside it wait until the hold ends. The terms query is read again after a policy change.

### AI suggestions

17. **Only when asked.** *Suggest terms* is in the panel for people who may review. The line beside it names the model and what is sent: the criteria, the keywords and your own terms; no record. It runs on the person's or the project's key.
    - `assert_ai_kickoff(allow_global=False)`, then the engine token (another engine since the page was read gives `ENGINE_CHANGED`), the queue probe, the quota, a flush-only start, commit, and the kick. The probe (`is_worker_alive`), both quota calls (`spend`) and the kick are blocking calls to Redis: each goes through `asyncio.to_thread`, with no transaction open. The same `request_id` of the same person gives the same run. One open run per person.
    - The worker takes the model by `model_for(db, allow_global_key=False)`, as the search task does: a key removed after the start ends the run, and the deployment's is never used.
    - It needs one criterion at least, and the project's switch that lets the AI read the protocol. Without either the panel says which, with the way to it for a manager.
    - *Why no record is sent:* a suggestion drawn from abstracts or answers could show what a colleague decided, and the spec allows one record per call. The prototype's reasons such as "in 9 records you excluded" are not built.
18. **Untrusted both ways.** The protocol's text goes in fenced and inert (`protocol_draft.fenced`), with no tools and a closed answer: at most 15 of `{term, criterion number, reason of at most 160 characters}`. The app then drops a candidate that hides characters, breaks the limits of Decision 5, names no criterion, or is already in use for this person (compared by `term_key` with their own and the protocol's terms only). It counts the project's live title/abstract records that hold the word, by Decision 1, and drops a word found in none. The count is the app's, never the model's. Text is drawn as text.
19. **Never beside an unanswered record.** The read and the start beside a record go through the record's own address. The server gives no candidate and starts nothing unless the caller has a counted answer on it; it says only `answer_first`. The page does not even ask before that. On the home there is no record, so they show. A run that ends while an unanswered record is open changes nothing on the screen and gives no count or badge.
20. **Use and Dismiss.** *Use* makes a normal term of the person's ("from the AI" in the list), blinded like any other by the record it was used beside. If the person added the word by hand after the run, *Use* makes no second term but is recorded, and the candidate leaves the list. A candidate whose criterion was reworded since is stored with its old words, under "No longer in the protocol". *Dismiss* hides it, with Undo. A suggestion marks nothing before *Use*. Runs, uses and dismissals are the asker's; nobody else reads them, whoever decides.
    - The snapshot is `ai_job.call_record` unchanged (engine, prompt name and version, settings, hashes of the schema and of the input, tokens) plus `criteria_hash` and the key's scope, stored before the call and completed after it, as in the search module. It holds no text; the kept candidates are in the run. A run that ends badly says why, with Retry, and costs no term.
21. **Methods:** "The AI suggested 12 key terms to underline in the text; 5 were used." The first counts the candidates of finished runs, the second the different candidates with a `used` row. Left out when the first is zero. While two people decide and any record waits, the field is empty for everyone, managers too, because it could move after a colleague's click. PRISMA does not change: a term decides nothing.

### Not in this slice

Marks in the PDF; words selected in the PDF or its parsed text; a digit that finds at full text; order or filters by term; terms for the AI match; record counts for terms that are not suggestions; editing a term (remove, add); sharing on purpose while two people decide; synonyms and stemming beyond Decision 2; writing in the protocol. When `ai_match` opens the AI's quotes, it may turn these marks grey; that is its work.

## Contracts

All under `/api/v1`, `ApiResponse` envelope, all names **new**. Every line exists at two addresses with the same bodies: **home** `/projects/{project_id}/screening/...` and **record** `/screening/assignments/{assignment_id}/...`. The second takes the project from the record (`load_assignment_for_member`), so there is no second id to compare, and answers 404 when the record has no live state, as `ScreeningReviewService._read` does.

| Address | Who | What |
|---|---|---|
| `GET terms` | members | `KeyTermsRead` |
| `POST terms` | reviewers | `KeyTermAdd {text, criterion_id or element or neither}`, both is 422; returns the term, also when it was there. A removed one is restored |
| `POST terms/changes` | reviewers | `KeyTermChange {kind, term_id}` for `removed` and `restored`, `{kind, text, criterion_id or element or neither}` for `hidden` and `shown` |
| `GET` and `POST term-suggestions` | reviewers | state of the caller's runs; start `{request_id, engine_token}` |
| `POST term-suggestions/{run_id}/choices` | the asker | `{candidate, choice}`: `used`, `dismissed`, `undismissed` |

At the record's address the last two lines need the caller's counted answer there: else `GET` gives `answer_first` and `POST` 409 `ANSWER_FIRST`. `POST terms` with a criterion or element that is not in the protocol: 409 `CRITERION_CHANGED`. The other writes do not ask that. Both codes go in `ApiErrorCode`.

`KeyTermsRead`: `criteria[] {id, side, text, element}`, each side's exact texts once, in the order of `protocol_inclusion_criteria` and `protocol_exclusion_reasons`, without a number, and two may share an id; `elements[] {key, label}`, those with a description and no criterion; `terms[] {id (the `term_id`) or null, text, origin (protocol, person, ai), criterion_id, criterion_text, element, mine, added_by or null}`; `hidden[]` (what I hid, to bring back); `can_add`; `own_until_answered` (from the policy alone, the same for all).

A viewer or a non-reviewer gets 403 on a write. Missing, foreign and a colleague's term are one 404.

| Person | Protocol | Own | Colleague's | Suggestions |
|---|---|---|---|---|
| Reviewer, one person decides | yes | yes | yes, by name | own runs, not beside an unanswered record |
| Reviewer, two decide | yes | yes | only on a record revealed to them | the same |
| Manager who reviews | the same as a reviewer; no exception for managers | | | the same |
| Arbitrator on a conflict | yes | yes | as `reveals_peers` says | no, unless they answered it |
| Viewer | yes | none | as the rule says | never |

**Safe in production alone**
- *Old page, new API:* new addresses only. The one changed answer, Methods, gains an optional field the old page does not read.
- *New page, old API:* terms answer 404. The page shows the text without marks, the numbered criteria work without words, and the panel says "Key terms could not be read." with Retry. Methods without the field prints no sentence. Answers are not touched.
- *New API, old worker:* the task is unknown to it. The run ends at its deadline as failed and can be asked again. No key is spent.
- *Migration first:* it only adds two tables. It sets a short `lock_timeout`, as 0115 does. After people have added terms, do not downgrade; roll forward.

## Review focus

1. Can anything tell one of two reviewers what the other did: a term, a name, a count, an error, a query that runs only sometimes, a refetch after a colleague's action, a term that goes away?
2. Can a digit ever store something it should not: menu open, question open, change of phase, a held key?
3. Is a suggestion in any response, log line or trace before the answer? Is the deployment's key safe?
4. Does an answer still go with one key while terms load, fail or save?
5. Do both matchers read the same cases, and do offsets point at the original letters ("ﬁ", accents, emoji)?

## Order

1 → 3 → 4 on the server; 2 any time before 4 and 5; 8 any time before 10, after 2 when one branch holds both; then 5 → 6 → 7 → 9 → 10 → 11 → 12. One agent follows the numbers.

**In parallel with another slice:** Tasks 1, 3 and 4 touch only the backend and the generated API types. Task 2 is new files, except the move of `foldChar`. Task 8 touches only `pdf-viewer`, so it can be built beside `sorting` or beside Tasks 1 to 7. Only one slice at a time may hold a new migration: agree the number, and give the generated types to whoever merges last. Tasks 5 to 7 and 9 to 11 change `RecordFrame`, `useAnswerKeys`, `CriteriaView` and `ScreeningTab`, which `sorting` and `ai_match` change too: not in parallel. Task 12 is last.

## Task 1: tables

**Files:** migration `<next free>_screening_terms.py` (**new**); `app/models/screening_term.py` (**new**) and `models/__init__.py`; `app/repositories/screening_term_repository.py` (**new**); `infrastructure/privileges/manifest.json`; `test_screening_term_schema.py` (**new**), `test_screening_term_repository.py` (**new**), `test_migration_roundtrip.py`.
**A person can now:** nothing new.
**Failing tests first:** deleting a project removes all rows; deleting an article keeps the term and empties its record; deleting an account keeps the term without a name; deleting two accounts that had the same word and criterion works, and their terms stay two; a role other than the owner cannot update or delete a row (that is what the trigger refuses), and no repository method does; each wrong shape of a `kind` is refused; two people with one `request_id` get two runs, one person one; deleting two accounts that had a run works; `anon` and `authenticated` read nothing; two workers claim one run once; an expired run closes.
**Build:** Decision 14. Short names for CHECKs; revision id of 32 characters at most. Copy the life of a run from `search_suggestion_repository.py`; one predicate for a run by id, project and asker.
**Verify:** the new files, `test_privilege_manifest.py`, `test_migration_roundtrip.py`, `make lint-backend`. Leave the shared database at the head of `dev`.
**Depends on:** nothing.

## Task 2: matching

**Files:** `lib/text/fold.ts`, `lib/screening/termMatch.ts` and `termMatch.test.ts`; `app/services/screening_term_match.py`; `tests/unit/test_screening_term_match.py`; `tests/fixtures/screening_term_cases.json` (all **new**); `pdf-viewer/core/pageText.ts` (import only).
**A person can now:** nothing new.
**Failing tests first:** the shared cases, each `{text, terms, found: [{start, end, term}]}`: accents both ways, capitals, ligature, soft hyphen, hyphen and space, punctuation in the text only, in the term only and in both, each spelling and plural rule and each pair of the table, words they must not join ("rat"/"rate", "virus"/"viru", "mourning"/"morning", "hour"/"hor"), "MS" and "ms", "AIDS" and "aids" as two terms, "RCTs", "COVID-19", "β-blocker", "Crohn's", Chinese, Japanese, Thai, Arabic, Cyrillic, a Chinese term of 10 letters and a long Thai one inside the limits, overlap, a letter outside the basic plane before a match. In the browser only: offsets fall on the original text; 400 terms on a long text give the same as one by one. The PDF search tests still pass.
**Build:** Decisions 1 to 6. `findTerms(text, terms)` and `termKey(term)` (**new**); in Python `holds_term` and `term_key` (**new**). The file has a second list, `{term, key, words, fits}`, for the key and the limits. Offsets in the file are in Unicode characters; the TypeScript test converts them.
**Verify:** both unit suites, the `pdf-viewer` tests, `make lint-backend`.
**Depends on:** nothing.

## Task 3: the terms and who sees them

**Files:** `app/services/{screening_protocol_terms,screening_term_service}.py`, `app/schemas/screening_terms.py`, `app/api/v1/endpoints/screening_terms.py` (all **new**); `api/v1/router.py`; `backend/AGENTS.md`; generated API types; `tests/unit/test_screening_protocol_terms.py`, `tests/integration/test_screening_terms_api.py` (**new**).
**A person can now:** nothing on screen; the address works.
**Failing tests first:**
- protocol: short texts and plain lists give terms; the three examples of Decision 11, long sentences and general words give none; `criteria[]` has the same texts in the same order as `inclusion_criteria` of the records read and `exclusion_reasons` of the config, also with "Adults" and "adults" and the same text in two elements; `elements[]`; a protocol change shows at the next read, with nothing stored;
- blinding, two real people: Ana adds a word on a record; Bia does not get it on the home, before her answer, after her answer while it is held, or on another record both answered while the first still waits; she gets it when both are revealed; an uninvolved reviewer and a manager get no exception; the answer to Bia is byte for byte the same with and without Ana's word; Bia adds the same word without a refusal;
- the same for a *Restore* and for a word added from the panel beside the waiting record; a removal there takes nothing from Bia yet; a term Bia sees beside a revealed record stays when Ana adds it again beside a waiting one; the record of the term was moved, became a removed copy, or left full text: hidden from Bia, and back when it is live and revealed;
- one person: all see all; change to two hides them on open records, back shows them, but not a word added beside a record that is still held, until the hold ends (time set in the database); no choice yet counts as two;
- change of role, viewer 403, foreign and colleague's term one 404; add twice, also at the same moment and with no criterion, gives one term; an element; both a criterion and an element is 422; an unknown criterion is `CRITERION_CHANGED`; a record that is not live is 404; remove, undo, hide, show; hiding "aids" leaves "AIDS"; a reworded criterion keeps the term with the old words; the 201st term is refused with a sentence.

**Build:** Decisions 11 to 13, 15, 16. `visible_terms` asks `assignment_states` of both phases for the records its rows name, and `reveals_peers`; it never derives them. `owned_term` (a `term_id` in its author and project) goes in the guard list. The service calls `is_project_*` as services do.
**Verify:** the new tests, `check_scope_guards.py`, `check_protocol_boundary.py`, `check_layered_arch.py`, `check_api_response_envelope.py`, vulture, `npm run generate:api-types`.
**Depends on:** 1.

## Task 4: AI suggestions, server

**Files:** `app/services/ai_start.py`, `app/services/{screening_term_suggestions,screening_term_runner}.py`, `app/llm/prompts/screening_terms.py`, `app/worker/tasks/screening_term_tasks.py` (all **new**); `services/search/{suggestions,quotas}.py`, `llm/pass_kinds.py`, `worker/celery_app.py`, `endpoints/screening_terms.py`, `backend/AGENTS.md`; generated types; `test_screening_term_suggestions_api.py`, `test_screening_term_runner.py`, `test_screening_term_prompt.py` (**new**); `test_celery_app_task_registry.py`.
**A person can now:** nothing on screen.
**Failing tests first** (fake model):
- not a reviewer 403; no key of the person or project 409 even with a deployment key; another engine; queue down; quota; no criterion; protocol switch off; the same request twice; a second open run;
- `ANSWER_FIRST` beside an unanswered record, also after Undo, and the body holds no candidate, count or run; served after the answer; a colleague's run is never served;
- the probe, both quota calls and the kick run off the event loop, with no transaction open;
- the key is removed after the start and a deployment key exists: the run fails and no model is called;
- the prompt holds no title, abstract, answer or colleague's term; fence marks in a criterion are inert;
- hidden characters, long text, unknown criterion, word in use, word in no record are dropped; the count equals the shared rule; removed copies are not counted; a word only a colleague has is **not** dropped;
- timeout, refusal, cut answer and a crash end the run with a reason and keep the snapshot, which holds no text; an old run is closed at its deadline;
- *Use* twice gives one term; *Use* beside a record that waits is not shown to the colleague; a word added by hand after the run, then *Use*: one term, one `used` row, the candidate is gone; *Use* after its criterion was reworded; dismiss and undo.

**Build:** Decisions 17 to 20. Map the new prompt to `suggest` in `PASS_KIND_BY_PROMPT`. Quota names of its own, 5 a minute and 30 an hour, as for search. Records are read for the count in portions of 500. `owned_term_run` (a run in its project and asker) goes in the guard list. Moving the engine token changes no search answer.
**Verify:** new tests, `test_search_suggestions_api.py`, `test_suggestion_runner.py`, `test_suggestion_checks.py`, `test_search_route_limits.py`, fitness checks of Task 3, generated types.
**Depends on:** 1, 2, 3.

## Task 5: marks in the text

**Files:** `services/keyTermsService.ts`, `hooks/screening/useKeyTerms.ts`, `components/screening/terms/MarkedText.tsx`, `lib/screening/termMarks.ts`, `lib/copy/keyTerms.ts` and its entry in the copy index (all **new**); `lib/query-keys/screening.ts`; `StructuredAbstract`, `RecordDetails`, `RecordFrame`, `FullTextBody`, `useAnswerKeys` (`onMarks`), `KeysView`, `index.css`.
**A person can now:** see the protocol's words underlined, and hide them with `H`.
**Failing tests first:** marks in title and abstract with their group, at full text also in the title over the PDF and the folded abstract; dashed for exclusion; MeSH unmarked; a text such as `<img onerror>` stays text; `H` hides, remembers, does not repeat; no marks and no message in the text when the read fails, and `I` still answers; a new record never shows the terms of the one before; a marked paragraph has the same text and no added role, title or description; a policy change or an answer reads the terms again.
**Build:** Decision 7. The key is the project, or the record with its answer state. Beside a record the page asks the record's address. The next record's terms are asked together with the record.
**Verify:** the new tests, `TitleRecord`, `OpenedRecord`, `useAnswerKeys` suites, typecheck, lint; once by hand with VoiceOver.
**Depends on:** 2, 3.

## Task 6: numbered criteria and digits

**Files:** `components/screening/terms/TermLine.tsx` (**new**); `CriteriaView`, `ReasonQuestion`, `RecordFrame`, `TitleRecord`, `OpenedRecord`, `useAnswerKeys` (`onCriterion`), `KeysView`, `lib/copy/keyTerms.ts`; `title/__tests__/CriteriaView.test.tsx` (**new**), `useAnswerKeys.criteria.test.tsx` (**new**).
**A person can now:** see under each criterion its words found in this text, and press `2` or click criterion 2 to light them and go to them.
**Failing tests first:**
- numbers equal those of the reasons at full text for the same protocol; found terms under their criterion, none for a criterion without any, still there with marks hidden; at full text too, and gone while the reason is asked; "Also underlined" lists only found ones; "No criteria yet" unchanged;
- a digit or a click lights and scrolls to the first, again turns it off (`aria-pressed`); another digit moves the light; "3 places" and "None found as written" in the row; with the panel closed, or on a phone, the same in the line above the bar; the live region; a tenth criterion by click;
- "Adults" and "adults" both light the same words; a protocol saved between the two reads: no row has another's terms, and both are read once more;
- a digit answers nothing and does not delay the next `I`; full text: a digit does nothing while reading and still answers in the question; nothing while Setup, Keys or a menu is open, or with single keys off; the light is gone on the next record.

**Build:** Decisions 7, 9, 11 and 12. Rows are buttons that keep a visible focus. `ReasonQuestion` draws the found terms with the same part as `CriteriaView`; its rows and digits stay as they are. The home's criteria use the same view without buttons.
**Verify:** new tests, `useAnswerKeys.reasons.test.tsx`, `AnswerBar.fullText.test.tsx`.
**Depends on:** 5.

## Task 7: selected words become a term

**Files:** `components/screening/terms/SelectionMenu.tsx`, `hooks/screening/useTextSelection.ts`, `lib/screening/selectedWords.ts` (**new**, with tests); `RecordFrame`, `FullTextBody` (a click that ends a selection does not open or cut its title), `useKeyTerms`, `useAnswerKeys`, copy.
**A person can now:** select words, press a digit, and see them underlined.
**Failing tests first:** pointer: select and click is a term, with one request; digit does the same; the menu waits for the release; answer keys wait while it is open and work after it, and the bar's sentence comes and goes with it; Esc closes the menu and does not leave the record; copy works; words selected in the title over a PDF leave its height alone; arrows inside the menu; touch: menu above the bar, at most 40% high with ten long criteria at 390x844, the selected words in view, rows of 44 px, handles moved again update it; two paragraphs, 9 words, only spaces; selection outside the text or in the PDF gives nothing; an element without criteria is offered and stored as element; a viewer gets no menu; not at the open question; after an add the line offers Undo: it removes the term, sends no decision, and `U` still takes back the answer; the line goes with the next record; a criterion that left the protocol asks again without Retry; save refused takes the mark away and Retry brings it back; record changed before the reply; same word again; the hint is gone at the third record and after a use.
**Build:** Decision 10. The request goes to the record's address. Listen to `selectionchange` and the release of the pointer in one place.
**Verify:** new tests; by hand in Chrome and Safari, and an emulated phone, with the words chosen by touch.
**Depends on:** 6.

## Task 8: a find that can be asked for

**Files:** `pdf-viewer/core/{state,store}.ts`, `pdf-viewer/PrumoPdfViewer.tsx`, `pdf-viewer/ui/SearchBar.tsx`, `pdf-viewer/__tests__/open-search.test.tsx` (**new**).
**A person can now:** nothing new.
**Failing tests first:** `openSearch` opens the bar with the word, in the PDF and in the parsed text; the same word again goes to the first place; another word replaces it; the focus stays where it was, also after the previous and next buttons; `Cmd/Ctrl+F` and the toolbar button still put the caret in the field, on every press; closing and asking again works.
**Build:** Decision 8. The listener is inside `Viewer.Root`, so it reads whichever store the viewer uses.
**Verify:** all `pdf-viewer` tests, among them `search-refocus.test.tsx`, and those of the run screens.
**Depends on:** nothing.

## Task 9: the Key terms view

**Files:** `components/screening/terms/{KeyTermsView,TermRow,AddTerm}.tsx` (**new**, with tests); `RecordFrame` (one entry in `otherViews`); copy.
**A person can now:** open Key terms from the panel's menu on a record; add, remove, undo and hide.
**Failing tests first:** the field first, then groups in the order of the criteria, "Also underlined", "No longer in the protocol"; where each comes from ("from the protocol", "yours", "from the AI", "Ana's"); the fixed sentence with two people and no other difference in the page whether or not a colleague has terms; remove and undo keep the focus; hidden ones can be brought back; add by keyboard to a criterion and to an element; every write goes to the record's address; type, Enter, Esc, Esc, then `I` stores one answer; loading, failed and empty stay inside the panel; viewer without controls.
**Build:** Decisions 10, 12, 13, 15. The switch "Underline key terms" is the same setting as `H`.
**Verify:** new tests, `TitleRecord` and `OpenedRecord` suites.
**Depends on:** 7.

## Task 10: the ways in

**Files:** `ScreeningTab` (an entry for the home and the lists only; the record keeps its own of Task 9, which writes to the record's address), `HomeRows`, `TitleHome`, `RecordFrame`, `KeysView`, `useAnswerKeys` (`onTerms`), `FullTextBody` (gives its viewer store to the record screen), `KeyTermsView` (*Find in the PDF*); copy.
**A person can now:** open Key terms from the home or with `W`, and find a term in the PDF.
**Failing tests first:** the row "Key terms: 14 in use." counts what this person sees; `W` from the home, the lists and a record, with the focus on the heading; `W`, Esc, `I` stores one answer; `W` with words selected opens the menu; with single keys off `W` does nothing and the button still opens the view; keys wait while it is open and the bar says why; the same view in both phases; on the home a write goes to the project's address; *Find in the PDF*, then `I` stores one answer and the query is unchanged; it closes Key terms, also where the view covers the page; it is absent without a PDF.
**Build:** Decisions 8 and 9.
**Verify:** new tests, `ScreeningTab.test.tsx`, `TitleHome.test.tsx`, both knip modes for these files.
**Depends on:** 8, 9.

## Task 11: suggestions on screen

**Files:** `components/screening/terms/SuggestKeyTerms.tsx`, `hooks/screening/useTermSuggestions.ts`, `services/termSuggestionsService.ts`, `components/ai/EngineProblem.tsx` (all **new**); `KeyTermsView`; `components/search/strategy/SuggestTerms.tsx` (uses the shared part; its copy goes); copy.
**A person can now:** ask the AI for words, and use or dismiss each.
**Failing tests first:** beside an unanswered record there is no request at all, only "Suggestions wait until you answer this record."; after the answer they are read; moving to the next record empties them at once, before any reply; an old reply for the last record is not drawn; the model and what is sent stand beside the button; each engine problem and its way on; running, failed, nothing found; term, criterion, reason and count shown as text; Use goes to the record's address when one is open, underlines at once and moves the focus to the next; Dismiss and Undo; no badge or count on the panel's button or the home row; viewer sees none of it.
**Build:** Decisions 17 to 20. In the panel right after *Add a term*, titled "Suggested by the AI, not in use".
**Verify:** all frontend gates green; `SuggestTerms.test.tsx`.
**Depends on:** 4, 10.

## Task 12: Methods, E2E, looks and documents

**Files:** `reporting_methods_service.py`, `schemas/reporting_methods.py`, generated types, `lib/reporting/methodsText.ts`, `lib/copy/reporting.ts`; `test_reporting_methods.py`, `methodsText` tests; `frontend/e2e/flows/screening.ui.e2e.ts`; `docs/superpowers/design-system/sidebar-and-panels.md` (section 7, keys), the spec (3.2 and 3.2.1: at full text a PDF has a find, no marks, no digits and no selected words; section 5: two tables; section 8, what was settled here), `docs/README.md` if a page is added.
**A person can now:** read in Methods what the AI's words did.
**Failing tests first:** none asked gives no sentence; 12 and 5; a candidate used twice counts once; one and one in the singular; with two people and a record waiting the field is empty for every role and a colleague's *Use* changes nothing in the answer; an old API gives no sentence. E2E, with the terms seeded and no real model: marks on the first record; `1` lights; select, digit, underlined, Undo; `W`, remove, undo; full text: a digit does nothing, the find opens; two people: B does not get A's word, then does after both answered and the wait is over (state set in the database, no waiting in the test).
**Looks:** 1440x900, 1280x720, 820x1180, 390x844, light and dark: record with marks, criterion lit, menu open, panel with suggestions, panel empty and failed, a record with no abstract, a long criterion, full text with the find. Check the underline's contrast with a tool, in both themes.
**Verify:** the screening set once, all frontend gates, both E2E projects that hold screening, the five review questions answered in the report.
**Depends on:** all.

## Owner questions

None stops the work. Three things the spec promises for "both phases" are not at full text with a PDF; each is built as said here unless the owner says otherwise:

1. Terms are not underlined in the PDF; each has *Find in the PDF* instead (Decision 8).
2. `1` to `9` do not find a criterion there; a digit only picks the reason after `E` (Decision 9).
3. Words selected in the PDF do not become a term; the person types them in Key terms.
