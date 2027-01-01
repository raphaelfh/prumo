---
status: shipped
last_reviewed: 2026-12-28
owner: '@raphaelfh'
shipped_on: 2026-12-28
---

# Screening rethink: likely relevant first — implementation plan (slice `sorting`)

> **Archived: historical record, not the current state.** Shipped in #1198.

> **For agentic workers:** use superpowers:subagent-driven-development, one task at a time.

**Status 2026-12-28:** Tasks 1 to 9 are built on `feat/screening-sorting-final`, not merged. Two details differ from the text below:

- Decision 13: `passed` keeps the records as they were open, not only their ids, so `K` brings one back with its true mark.
- The home has the next record ready before "Continue" is pressed. Turned off there, sorting ends with the record after that one.

**Goal:** after a person has kept 5 and excluded 5 records at title and abstract, their own list is sorted: likely relevant first, sorted again every 25 answers. No key, no cost, no AI model. Done when a fixture shows that relevant records come earlier than at random, and a colleague's answers never change my order.

**Architecture:** a pure module learns word weights from one person's own answers and scores every record. A worker task runs it and stores the result, one row per person and project, in `screening_orders` (**new**). The records read gives each row the caller's own place beside the shared one. The answer queue in the browser follows that place and never moves the open record. Each answer stores whether a sorted list brought its record; Methods and calibration read that.

**Spec:** `docs/superpowers/specs/2026-12-24-screening-rethink-design.md`: 3.5 ("Likely relevant first", Methods), section 4 rules 1 and 9, section 5 (module Order), row `sorting` of section 8. Prototype R shows the order only as one line in All records and as sentences in Methods. This plan departs from it: All records stays in the shared order (Decision 6), and the home names the order of reading. Use the home rows and Setup sections that exist.

## Global constraints

Those of `2026-12-24-screening-rethink-fulltext_screen.md` hold, with these differences:

- **There is one migration.** Its number is the next free number when Task 2 starts (the head was 0116 when this was written). It only adds. No stored row is changed or deleted.
- Never leave the migration applied on the shared local database at a branch-only revision (`backend/AGENTS.md`, Local database).
- Until their callers exist, two gates may fail: vulture between Task 1 and the end of Task 5, knip and the copy-key gate between Task 6 and the end of Task 8. Baseline nothing for it. All are green at the end of the slice.
- **Words.** It is called "sorting", "sorted", "likely relevant first". Never call it AI, and never deny it either ("It is not AI" is a claim about methods that does not hold: it is a small learning classifier, and the text says so). No score and no "safe to stop"; nothing suggests that the rest need not be read.
- Test records are made up from word lists in the test. No downloaded or copied abstract.
- Names marked **new** do not exist. Every other name was read in the code of `screening-fulltext`; the full-text plan is assumed built.

## Fate of current files

| File | Fate |
|---|---|
| `QUEUE_ORDER` in `repositories/screening_repository.py` | kept, unchanged: the one shared starting order (Decision 6) |
| `screening_ai_repository.py` | kept, unchanged |
| `services/screening_ai_calibration.py` | changed: where the sample ends (Decision 11) |
| `services/screening_review_service.py` (`records`, `decide`), `screening_record_rows.py`, `screening_outcome.py` (`CurrentDecision`), `screening_assignment_states.py` (`_current_decision`), `schemas/screening.py`, `models/screening.py`, `endpoints/screening.py` | changed |
| `services/reporting_methods_service.py`, `schemas/reporting_methods.py`, `lib/reporting/methodsText.ts`, `lib/copy/reporting.ts` | changed: the sentence on order |
| `lib/screening/{answerQueue,answerWrite}.ts`, `hooks/screening/useAnswerQueue.ts` | changed |
| `title/{TitleHome,HomeRows,SetupView,OpenedRecord}.tsx`, `calibration/CalibrationReport.tsx` | changed |
| `ScreeningTab.tsx`, `duplicates/DuplicatesView.tsx` | kept: they mount `SetupView`, which reads its own data |
| `lib/screening/records.ts` (sorting of lists, CSV) | kept: lists and files stay in the shared order |

This slice replaces nothing, so it deletes nothing.

## Decisions

### The classifier

1. **Our own naive Bayes on words, limited to words that tell the two groups apart.** Python's standard library, about 120 lines, no new dependency.

   | | Dependency | Result on our made-up records, share of the list read to find 95% of the relevant (mean of 5 seeds, two kinds of signal) | Work |
   |---|---|---|---|
   | Random order | – | 0.91 / 0.89 | – |
   | Naive Bayes, every word | none | 0.92 / 0.91 | 1.2 s |
   | **Naive Bayes, words with z of 2 or more** | none | 0.62 / 0.49 | 1.3 s |
   | Same, z of 3 or more | none | 0.45 / 0.54 | 1.3 s |
   | Logistic regression in plain Python | none | 0.65 / 0.56 | 30 s |
   | Logistic regression with numpy | numpy comes only through docling and is not declared | not measured | – |
   | scikit-learn | absent from `uv.lock`; a large new dependency | not measured | – |

   - "Work" is processor time for five whole reviews of 600 records, on one machine.
   - **These figures depend on how the records are made up.** With other filler words (30 seeds) random gave 0.94 / 0.93, every word 0.84 / 0.75, z of 2 0.45 / 0.35, z of 3 0.34 / 0.34. The word limit was better both times; how bad "every word" is changed. Neither says anything about real abstracts, where naive Bayes on all words is a common choice. No text of the app may quote them.
   - The limit is kept because it helped on both and keeps the table of weights small. The question at the end asks for a check on real records; this slice does not wait for it.
2. **How it learns.** Kept = Include or Maybe; excluded = Exclude.
   - A record is the set of its words: title, abstract, `keywords`, `mesh_terms`. Each word counts once.
   - A word is used if it is in 2 or more answered records and the difference between its share in the kept and in the excluded is at least `MIN_Z = 2.0` standard errors (pooled). Task 1 may choose another value from 2 to 3, once, on seeds the tests do not use.
   - Weight = `log((kept + m) / (K + 1)) − log((excluded + m) / (E + 1))`, with `m` the word's share in all answered records. Score = the sum of the weights of the record's words.
   - **The first order is rough.** With 5 and 5, a word in 3 records passes when all 3 fall on one side, which chance does for about 1 in 6 such words. On the made-up records the first order still put the relevant at 0.17 / 0.14 of the list on average, against 0.5 at random, so it needs no stricter limit. It has its own test.
   - Add with `math.fsum`: a set of strings has another order in each process, and a plain sum would then differ in its last digits.
   - Equal scores keep the starting order. The same answers always give the same list.
   - `SORTING_VERSION = 1`. Any change of the rule raises it, so that Methods stays true for old answers.
3. **Languages.** NFKD, `casefold`, no accents, words of two or more letters in any alphabet; digits are left out. Text without spaces between words (Chinese, Japanese, Thai) gives pairs of neighbouring characters. No translation, no stemming, no stop list.
   - A record in another language than the answered ones, or without an abstract, shares few words, so its score is near zero: it stands among the undecided ones, not on purpose at the end. As the person answers such records, their words count too.
4. **Size.** Two passes: learn from the answered texts, then score the live records in chunks of 1,000 and keep only id and score. Measured once with 20,000 made-up records (37 MB of text) and 2,000 answers: about 2.2 s of processor time and 34 MB more memory, without the database. Task 3 repeats it with the database and writes the figures in its report; it is no test. The worker child is recycled near 400 MB, so the texts are never all loaded.

### Where and when

5. **A worker task, asked for by the answer that makes it due.**
   - **One query, one set.** `ScreeningOrderRepository.my_answers` (**new**) gives the person's newest counted answer (`counted_answer`) on each live title/abstract assignment of the project: assignment, decision, `created_at`. It reads the person's decisions, with `reviewer_id` in the WHERE, then asks which of those records are live: joined in one statement, a project just imported compares every record with every answer (4 s for 10,000 and 2,000). Due, learning, `kept`, `excluded`, `learned_from` and `learned_through` all use it, so a changed answer counts once, and withdrawn answers, rulings and records no longer live count nowhere.
   - **Due:** sorting is on, the set has 5 kept and 5 excluded, and either there is no order yet or 25 of the answers are newer than `learned_through`. Falling under 5 later, by Undo or a change, keeps the order there is until there are 5 and 5 again: with nothing kept a new list would be the starting order, stored as sorted.
   - With an order, the check first counts the person's rows since `learned_through`; under 25 it ends there, without reading the set.
   - `ask_if_due` (**new**) only flushes and answers True when the caller must kick. One upsert sets `requested_at` where sorting is on and `requested_at` is empty or older than 5 minutes; only the caller it returns a row to gets True.
   - `sort_if_due(db, project_id, person_id)` (**new**, beside the task, formed like `request_check_after_import`) asks, commits, then kicks with `await asyncio.to_thread(kick_sorting, ...)` (**new**), which probes `queue_health.is_queue_available()` first, as `kick_duplicate_check` does. It never raises: an answer must not fail because of its sorting. The decision endpoint calls it after its own commit.
   - **The task ends the request.** When it saves, the same UPDATE sets `requested_at` to null; when it ends without saving, it sets it to null too. So 25 fast answers one minute after an order are sorted on time. A lost or broken task leaves it set and leaves the old order; the next answer after 5 minutes asks again.
   - The task reads the set again. Fewer than 5 and 5 by now (Undo): it ends without saving. It saves only if its `learned_through` is newer than the stored one, so a slow old task cannot replace a new order.
   - Queue `imports`, `max_retries=0`, `time_limit=120`, its own `rate_limit="60/m"`: the default of 10 a minute would hold up a team.
   - Not in the request: some seconds of work on the event loop would delay everybody.
6. **`QUEUE_ORDER` stays the shared order; the personal one is an addition.** It is used by the choice of records for an AI run, by calibration, by the read without a phase, by lists, by files. `order_for(project_id, person_id)` (**new**) is the only reader of the personal order.
   - Each row keeps `queue_rank` and gains `my_place` (**new**). So All records, Second look, the CSV and an old page do not change, and no file carries a personal order.
   - `my_place` is given for all rows of the title/abstract read or for none. It is the record's position in the **stored** list: where a record is no longer live a gap stays, so places never change while the order is the same. Records imported since come after the length of the stored list, in the starting order, until the next learning. Answered records have a place too, so an undone one returns to its own.
7. **Title and abstract only.** The spec has one row per person; the full-text list is short, and what decides there is in the PDF. The full-text queue keeps the starting order, and Skip depends on it.
8. **`screening_orders`** (**new** table), key (`project_id`, `person_id`), foreign keys to `projects` and `profiles`, both `ON DELETE CASCADE`. `is_on` boolean, default true; `requested_at`; and, all null or all set (CHECK `learned_together`), `assignment_ids` uuid[], `learned_at`, `learned_through`, `learned_from` integer (how many answers), `version` smallint. Index `ix_screening_orders_person_id`, because the key does not lead with it. RLS on with no policy, `anon` and `authenticated` revoked, privileges manifest regenerated.
   - It is working state and is written over: about 320 KB for 20,000 records. What must be kept is on the answer (Decision 10).

### What the person sees

9. **On by itself, and each person's own switch.**
   - **Where:** Setup is one panel, opened from Title & abstract, Full text and Duplicates, and is the same in all three. For whoever can review (`config.can_review`) it has a section "Title & abstract: sorting" with the switch "Likely relevant first". It reads its own `GET .../screening/order` (**new**), so it needs no list.
   - **Text:** "A small word-based classifier inside prumo learns only from your own answers. This sorting sends nothing to an AI model. You still see every record. The order is a hint: read the last records with the same care as the first. Records without an abstract or in another language are harder to place."
   - Off returns to the starting order at the next read and keeps the row; on again uses the stored order, and asks for a new one if due.
   - The switch is personal because a project switch would let one reviewer change what the other reads. No response gives a person another one's switch, order or state, managers included. A viewer sees nothing of it.
   - **The home** of Title & abstract has one row, "Reading order", which opens Setup. It is there for whoever can review, while something is left:

     | State | Text |
     |---|---|
     | on, no order, fewer than 5 and 5 | "Random. Sorted after you keep 5 and exclude 5. So far: 3 kept, 5 excluded." |
     | on, no order, 5 and 5 reached | "Random for now. Sorted after one of your next answers." |
     | sorted | "Likely relevant first, learned from 85 of your answers. No record is left out." |
     | off | "Random. Sorting is off." |

     The second one is what a person in the middle of a review sees on the first day, and while the worker is away.
   - "No record is left out" is there because "likely relevant first" can be read as a filter. The row prints no total.
   - **The known risk:** the order itself is a hint. Who knows it may read the early records kindly and the late ones with less care. The sentence in Setup says so; no score, word list or mark on a record adds to it.
   - While reading, nothing announces a new order.
10. **Each answer stores whether a sorted list brought its record.** `screening_decisions.sorting_version` (**new**, smallint, nullable, 0 or more): null = not recorded (before this slice, full text, a withdrawal); 0 = not from a sorted list; 1 = from a list sorted by version 1.
    - **The mark comes from the open record, never from the list of the moment:** the queue sends `from_sorted_list: true` (**new**, optional, default false) when `open.order !== null` (Decision 13), as it was when the record opened. So the record on screen when the first order arrives is stored as 0, and the one on screen when sorting is turned off as 1. Look again, All records and rulings do not send it.
    - The server writes the `version` of the caller's own stored order, whether sorting is on or off now, or 0 if there is none; it never takes a version from outside.
    - **Only the first answer decides.** If the person has an earlier answer on this record, withdrawn or not, the new row repeats the value of the first one, null included. So Undo, a change and Look again keep the truth about how the record came, also after the page was loaded again.
    - `CurrentDecision` gains `sorting_version: int | None = None` (**new**), which plays no part in the derivation and leaves in no response. The spec's rule 9 ("the AI's order placed the record") gets its own column in its own slice.
    - The same answer sent twice still stores nothing.
11. **Calibration ends where sorting begins.** Its sample is the unbroken run from the start of `QUEUE_ORDER`. With sorting on, which records have an outcome depends on how relevant they look, so a run that goes on would lean to relevant records, and its recall and specificity are quoted in the AI-use statement.
    - The run also ends at the first record where a current decision has `sorting_version` of 1 or more. `hidden_outcome` does not change. Older answers (null) came from the random order and count as today.
    - In effect the sample stops near the size it had at the first order, until `ai_match` removes calibration. `CalibrationReport` says it: "Only records read in random order count, so the sample ends at the first one that a sorted list brought. To let it grow further, each person turns off Likely relevant first in Setup before keeping 5 and excluding 5."
    - Managers only, as today. The AI run still goes by `QUEUE_ORDER`, so a sorted record may not have its suggestion yet. That is allowed today and is for `ai_match` to settle.
12. **Methods always says the order at title and abstract**, from stored answers only.
    - **Counted:** the current decisions of the title/abstract snapshots `methods_facts` already loads: `answers` all, `sorted_answers` with 1 or more, `unrecorded` with null, `versions` of the sorted ones.
    - **None sorted:** "Records were listed in random order."
    - **Some sorted:** "Records were first listed in random order. After a person had kept (Include or Maybe) 5 and excluded 5, and again after every 25 answers, prumo sorted the rest of that person's list, likely relevant first, with a word-based classifier (naive Bayes, version 1) that learned only from that person's own answers. 1,240 of 1,664 answers were on records that a sorted list brought. Sorting excluded no record." Two versions: "versions 1 and 2".
    - **Some unrecorded:** also "For 2 answers the order was not recorded." All unrecorded: only that sentence. No answer: nothing.
    - **Two people decide now, and `waiting` is above zero:** a figure would tell one how far the other is. The server sends the object with null figures, whether or not anything was sorted, and the text gives the method alone: "Records were first listed in random order. After a person had kept (Include or Maybe) 5 and excluded 5, and again after every 25 answers, that person's list could be sorted, likely relevant first, with a word-based classifier (naive Bayes) that learned only from that person's own answers. Sorting excluded no record."
    - PRISMA does not change: sorting removes nothing.

### The open record

13. **A new order changes what comes next, never what is on screen.**
    - The records read gives `my_order_at` (**new**), the `learned_at` its places belong to. `RecordRef` gains `order: string | null` (**new**): the `my_order_at` of the list its `rank` belongs to, null for the starting order. `rank` = `my_place ?? queue_rank`.
    - A place from another list means nothing. `placeOf(ref)` (**new**) returns the rank if the ref's `order` is the current one, else −1. `build` (`ahead`), `following` and `step` compare with it, so after a new order the next record is the first of the new list.
    - `setListed` keeps `rank` and `order` of the listed row. Today it writes those of the ref it is given, which may come from All records or an older list. An undone record that is not listed gets `order: null`.
    - Nothing else in the queue changes. What is on its way, failed, waiting, noted or undone is held by id, and going back after Undo (`resume`) looks up by id. A failed record comes back with the ref it had, so with its mark.
    - **`K` after a new order:** no row stands before the open one, so `K` would do nothing. The queue keeps `passed` (**new**), the ids left with `J`, newest last. When no row stands before, `K` takes the newest of them that still waits. A record passed with `J` may also come first again by itself: it is still unanswered.
    - No new request: the list is read at least every 15 s while answering and 2 s after a rest, and that read brings the order. `readList` refreshes everything under `screeningKeys.project`, so the row and Setup follow.

### Blindness

14. The weights, and the order between any two records, come only from the caller's own answers and the records' texts. Which records are live can depend on a colleague (the duplicate rule leaves an answered copy alone); that shows in today's list too, and sorting adds nothing to it. The due check reads only the caller's rows, so the time an answer takes tells nothing about others. A record decided by others leaves the queue by today's rules, not by this order.

## Contracts

| What | Shape | Who |
|---|---|---|
| `GET` records, `phase=title_abstract` | row: `my_place: int \| null`; body: `my_order_at: datetime \| null` (both **new**, optional) | the caller's own; null for a viewer, at full text, without a phase, when off and when not learned |
| `GET /projects/{project_id}/screening/order` (**new**) | `ScreeningOrderRead` (**new**): `{is_on, learned_at, learned_from, kept, excluded}`; `kept` and `excluded` are today's, `learned_from` is of the stored order; no row yet: on, null, null and the counts | `ensure_project_reviewer`; the caller's own; a viewer 403 |
| `PUT` the same path | `{is_on: bool}` → the same object | the same; writes only the caller's row, and creates it if there is none |
| `POST` decision | `from_sorted_list: bool = false` (**new**) | as today; without effect at full text |
| Methods facts | `sorting: {answers, sorted_answers, unrecorded, versions} \| null` (**new**, optional); the four are null together while two people decide and records wait; `sorting` is null while nobody has chosen who decides | every member, as today |

- `order_for`, `ask_if_due`, `learn`, `read` and `set_on` live in `services/screening_order_service.py` (**new**), the queries in `repositories/screening_order_repository.py` (**new**). No id of another person is ever taken from the client, so there is no new ownership guard.

## Safe in production alone

- **Migration first, old API:** a new table and a nullable column without a default. The old API never names them; its answers read null, "not recorded".
- **Old page, new API:** the page ignores `my_place` and stays in the starting order. It does not send the mark, so its answers are stored as 0, which is true.
- **New page, old API:** no `my_place`, no `my_order_at`: rank is `queue_rank` and no mark is sent. `GET .../order` answers 404, and the row and the section do not show. `ScreeningDecisionCreate` refuses unknown fields, so a marked answer that reaches an old API process during the change is refused with 422; it stays "not saved" and Retry stores it when the new process answers.
- **New API, old worker:** the unknown task is dropped. The order is asked for again after 5 minutes.
- **People in the middle of a review** get a sorted list after one of their next answers. The open record stays, the home says it, Setup turns it off.
- To stop it without a roll back: forward only, by making `ask_if_due` and `order_for` return nothing. Answers and their marks stay.

## Review focus

1. Can any response, order, figure or delay tell one reviewer what the other did?
2. Does the open record, a note, a failed answer or Undo survive a new order at every moment?
3. Is a mark ever stored that is not true?
4. Can an answer fail because of sorting?
5. Does any text call it AI, deny it, or come close to "filter" or "you may stop"?

## Order

1 and 2 can be built at the same time. 3 needs both. 4 and 5 need 3; 5 follows 4 because they share files. 6 needs 4, and 7 needs 5: they can be built at the same time. 8 needs 5 and 7. 9 is last.

| Task | Touches | Beside another slice |
|---|---|---|
| 1 | only new backend files | yes |
| 2 | backend only | yes, if no other slice adds a migration then |
| 3 | new backend files, `celery_app.py` | yes |
| 4, 5 | backend and generated API types | with a slice that leaves `screening_review_service.py` and `endpoints/screening.py` alone |
| 6 | Methods and calibration, backend and frontend | with a slice that leaves both alone |
| 7, 8, 9 | screening frontend, E2E, documents | no |

## Task 1: the classifier

**Files:** `backend/app/services/screening_sorting.py` (**new**, pure: no database, no settings), `backend/tests/unit/test_screening_sorting.py` (**new**), `backend/tests/unit/sorting_records.py` (**new**: the made-up records).

**What a person can do after it:** nothing yet.

- `words(title, abstract, keywords, mesh_terms) -> frozenset[str]`, `learn_weights(kept, excluded) -> dict[str, float]`, `score(weights, words) -> float`, `SORTING_VERSION`, `MIN_EACH = 5`, `AGAIN_EVERY = 25`, `MIN_Z` (all **new**).
- **The records:** 600, of which 40 relevant, seeded `random.Random`. Two kinds: a relevant record has each of 8 topic words with chance 0.6 and others with 0.12; or 6 of 25 topic words, while a quarter of the others have 3. The rest is common and rare filler words. The test plays the whole loop: starting order, learn at 5 and 5, again every 25.

**Failing tests first**
- "relevant records come earlier than at random": for both kinds, over 5 fixed seeds, the mean share read to find 95% of the relevant is at most 0.75 and at least 0.15 under that of the starting order;
- "the first order alone helps": for both kinds, over the same seeds, the mean place of the relevant records still unread, right after 5 and 5, is at most 0.35 of the list (0.5 is random);
- "labels given at random bring no gain": over 8 seeds the mean is within 0.1 of the starting order;
- "a word equally common in both groups gets no weight"; "a word found in one answered record gets no weight";
- "the same answers give the same list": the inputs in another order, and in two processes with different `PYTHONHASHSEED`;
- "equal scores keep the starting order"; "an empty text scores 0";
- "accents, capitals, Greek and Cyrillic words, Chinese pairs"; "a Portuguese group among English records is sorted once answers in Portuguese exist, and before that is not all at the end".

All of it is seeded, so nothing depends on chance or on speed. It proves the mechanism, not the gain in a real review; the docstring says so.

**Verified by:** `uv run pytest tests/unit/test_screening_sorting.py -q`, `make lint-backend`.
**Depends on:** nothing.

## Task 2: storage

**Files:** a migration (next free number, `<number>_screening_orders`), `backend/app/models/screening.py` (`ScreeningOrder` **new**, `ScreeningDecision.sorting_version`), `backend/app/models/__init__.py`, `backend/app/infrastructure/privileges/manifest.json`, `backend/tests/integration/{test_migration_roundtrip,test_screening_schema}.py`.

**What a person can do after it:** the same as before.

- Decision 8. Follow `0115_search_suggestions.py`: `lock_timeout`, RLS on, revoke, short CHECK names (`sorting_version >= 0`; `learned_from`, `version` not negative; `learned_together`).
- The downgrade is for local use only; production goes forward.

**Failing tests first**
- "up and down keep every decision, note and withdrawal"; "old decisions read null";
- `public.screening_orders` joins the list in `test_every_foreign_key_leads_an_index`;
- "an order is stored whole or not at all"; "`anon` and `authenticated` can read or write nothing in it"; "project or person deleted: the row goes".

**Verified by:** those files, `test_privilege_manifest.py`; then downgrade the shared database to the head of `dev`.
**Depends on:** nothing.

## Task 3: learning in the background

**Files:** `backend/app/services/screening_order_service.py`, `backend/app/repositories/screening_order_repository.py`, `backend/app/worker/tasks/screening_order_tasks.py` (all **new**: the task, `kick_sorting`, `sort_if_due`), `backend/app/worker/celery_app.py` (`include`, `task_routes`), `backend/tests/integration/test_screening_order.py` (**new**), `backend/tests/unit/test_celery_app_task_registry.py`.

**What a person can do after it:** nothing visible; nothing calls it yet.

- Decisions 4, 5 and 14. `learn(project_id, person_id)` reads `my_answers` with their texts, then streams `live_assignments(project_id, "title_abstract")` with only id, title, abstract, keywords and MeSH, in `QUEUE_ORDER`.
- `learned_through` = the newest `created_at` in the set read, not the time of the save: an answer given meanwhile counts for the next 25.

**Failing tests first**
- "4 kept and 5 excluded: not due; the fifth kept makes it due, once"; "24 more: no; 25: yes"; **"25 more answers one minute after the first order: asked for again"**;
- "Maybe counts as kept; a withdrawn answer and a ruling do not count"; "one record changed from Include to Exclude counts once"; "25 answers on records removed since: not due";
- "Undo between the request and the task: nothing is saved and `requested_at` is empty"; "a task that breaks: the old order stays, and it is asked for again after 5 minutes";
- **"with a colleague's answers, without them, and with the opposite ones, the records live in all three stand in the same order"**; "a colleague's due check does not touch my row";
- "`ask_if_due` raises inside: `sort_if_due` does not"; "the broker is away: nothing raises"; "two at once kick once"; "an older task does not replace a newer order"; "off: nothing is asked for";
- "the publish runs outside the event loop" (as the test of the duplicate kick does).

**Verified by:** those tests, the unit tests of the Celery registry and routes, `make lint-backend`. The report has the time and memory for 20,000 made-up records with the database, and the time of the due check for a person with 2,000 answers.
**Depends on:** 1, 2.

## Task 4: the mark on the answer

**Files:** `backend/app/repositories/screening_repository.py` (`add_decision`, and the person's first answer on an assignment), `backend/app/services/{screening_review_service,screening_outcome,screening_assignment_states}.py`, `backend/app/schemas/screening.py`, `backend/app/api/v1/endpoints/screening.py`, `frontend/types/api/{openapi.json,schema.d.ts}`, `backend/tests/integration/test_screening_order.py`.

**What a person can do after it:** nothing visible; an old page works as before, and orders begin to be learned.

- Decision 10. `post_screening_decision` commits, then calls `sort_if_due` for a title/abstract record. The response is built before it.

**Failing tests first**
- "`from_sorted_list` without a stored order stores 0; with one, its version; with one and sorting off, its version; at full text null";
- "answered from a sorted list, undone, answered again without the mark: 1"; "first from the random list, changed later with the mark: 0"; "an answer of before this slice, changed: null";
- "the same answer twice stores one row"; "`sorting_version` is in no response";
- "sorting raises, or the broker is away: the answer is stored and returned".

**Verified by:** those tests, the screening set of the full-text plan once, `make lint-backend`, `npm run generate:api-types` with its diff, `npm run typecheck`.
**Depends on:** 3.

## Task 5: the personal place and the switch

**Files:** `backend/app/services/{screening_order_service,screening_review_service,screening_record_rows}.py`, `backend/app/schemas/screening.py`, `backend/app/api/v1/endpoints/screening.py`, `frontend/types/api/{openapi.json,schema.d.ts}`, `backend/tests/integration/test_screening_order.py`.

**What a person can do after it:** nothing visible; the API gives each person their own order.

- Decisions 6 and 7. `_phase_rows` still orders by `QUEUE_ORDER`; `records` adds `my_place` and `my_order_at`. `merge_phases` leaves `my_place` null. `PUT` commits, then calls `sort_if_due` when turned on.

**Failing tests first**
- "a colleague's response has none of my places, counts or switch, a manager's neither; a viewer gets null in the records and 403 on both routes; another project 404 or 403 as its neighbours";
- "`queue_rank` and the order of the rows do not change"; "a record imported later comes after"; "a removed copy leaves a gap and moves no other place"; "an undone one has its place";
- "off: no `my_place`; on again: the stored order"; "off before the first order: nothing is learned";
- "`GET` before any answer: on, null, 0 and 0"; "after 3 and 5: 3 and 5"; "after an order: `learned_from` stays while the counts go on".

**Verified by:** as Task 4, and vulture.
**Depends on:** 4.

## Task 6: Methods and calibration

**Files:** `backend/app/services/{reporting_methods_service,screening_ai_calibration}.py`, `backend/app/schemas/reporting_methods.py`, their tests, `frontend/types/api/*`, `frontend/lib/reporting/methodsText.ts` + test, `frontend/lib/copy/{reporting,screeningAi}.ts`, `frontend/components/screening/calibration/CalibrationReport.tsx` + test.

**What a person can do after it:** read in Methods in which order records were listed; a manager reads why the calibration sample ends.

- Decisions 11 and 12. The sentence stands after the paragraph of title and abstract.

**Failing tests first**
- "counts from stored answers: turning sorting off changes nothing"; "an answer changed later counts once; a withdrawn one does not count";
- "two people with records waiting: the four are null, and the response is the same whether the colleague gave 0 or 50 answers from a sorted list"; "nothing waiting: the figures"; "one person decides: the figures at any time";
- the text: "none sorted: random"; "some sorted, with the 5 and 5, the 25 and Maybe"; "one answer: singular"; "two versions"; "some and all unrecorded"; "two people waiting: no figure, and it does not say that a list was sorted"; "an old API without the field: no sentence"; "it does not have the word AI";
- calibration: "the sample ends at the first record that a sorted list brought, though it is decided"; "two people: one marked answer is enough"; "older answers count as before"; "the report has the sentence".

**Verified by:** those tests; the other Methods and calibration tests unchanged; `npm run typecheck`.
**Depends on:** 4.

## Task 7: the answer queue

**Files:** `frontend/lib/screening/{answerQueue,answerWrite}.ts` + tests, `frontend/hooks/screening/useAnswerQueue.ts` + tests (the `random` one too), `frontend/components/screening/title/OpenedRecord.tsx`, `frontend/test/helpers/answerQueueServer.ts`, fixtures that build a `RecordRef`.

**What a person can do after it:** read likely relevant records first.

- Decisions 10 and 13. `list()` takes `order: string | null` (**new**). `OpenedRecord` gives its ref `order: null`: a record from a list has no place in the queue.
- `isStored` and `hasArrived` do not compare the mark. A failed answer sent again keeps the mark of its record.

**Failing tests first**
- "a new order arrives while a record is open: it stays, with its note, and the next is the first of the new list"; "…while a note is typed"; "…with one answer sending and one waiting: both stored, each on its own record"; "…after a failure: the failed record comes back, then the new list";
- "Undo after a new order opens the undone record, then returns to where the person was";
- "the records read ahead are those of the new order"; "the same order read again moves nothing"; "records removed before the open one, same order: the next one is still the next";
- "`K` right after a new order opens the record last passed with `J`; with none passed it does nothing";
- "the record open when the first order arrives sends no mark, the next one does"; "the record open when sorting is turned off sends it, the next one does not"; "Look again and All records send no such field";
- "full text keeps `queue_rank`"; "without `my_place` (old API) all is as before";
- the random test of the queue also changes the order at random moments: no answer lost, none stored twice or on another record.

**Verified by:** those tests, all other tests of the queue unchanged, `npm run typecheck`, `npm run lint`.
**Depends on:** 5.

## Task 8: home and Setup

**Files:** `frontend/components/screening/title/{TitleHome,HomeRows,SetupView}.tsx`, `frontend/components/screening/title/SortingSwitch.tsx` (**new**), `frontend/hooks/screening/useScreeningOrder.ts` (**new**: the read and the switch), `frontend/services/screeningService.ts`, `frontend/lib/query-keys/screening.ts` (`order(projectId)` **new**, under `project`), `frontend/lib/copy/screeningHome.ts`, their tests and those of `ScreeningTab` and `DuplicatesView`.

**What a person can do after it:** see in which order they read and why, and turn sorting off and on.

- Decision 9. The switch is the `Switch` of `components/ui/`, with a label. The read runs only with `config.can_review`. The mutation puts its response in the cache and invalidates the records of title and abstract. While it saves the switch waits; if it fails it goes back and one line says so.
- The read answers 404 (old API): no row, no section. Another failure: no row; in Setup one line and Retry.

**Failing tests first**
- "each of the four states of the home, with the person's own figures"; "nothing left: no row"; "the row opens Setup"; "the home of full text has no row";
- "Setup from Title & abstract, Full text and Duplicates has the same section"; "a viewer and an old API: no row and no section";
- "off: the next record is of the starting order, the open one stays"; "it fails: the switch goes back and says so"; "by keyboard, with its name read out";
- "no text of this slice calls sorting AI, says that it is not, or has the words score or stop".

**Verified by:** those tests, all frontend gates green, `npm run build`; home and Setup in a browser at 1440x900, 1280x720, 820x1180 and 390x844, light and dark.
**Depends on:** 5, 7.

## Task 9: E2E and documents

**Files:** `frontend/e2e/flows/screening.sorting.ts` (**new**, called from `screening.ui.e2e.ts` as `screening.title.ts` is), `frontend/e2e/_fixtures/screening-title.ts`, the spec, `backend/AGENTS.md`, this plan's status.

- **The E2E stack in CI has no worker and no Redis.** So the flow stores the order itself: `adminInsert("screening_orders", …)` with an order the test chooses and a `learned_through` far in the future, so that a local worker never replaces it. The header of the file says so. That an answer asks for the task, and what the task learns, is proved in Tasks 3 and 4 only.
- **One person:** 12 made-up records. Read and answer one in the starting order; with the second one open, insert the order; wait for a records read with `my_order_at`, not for a time; the open record is the same; the next one is the first by `my_place`; the home says "Likely relevant first"; turned off, the starting order again; every record can still be reached.
- **Two people:** each has an order of their own and reads by it; Methods gives no figure until nothing waits, then gives it.
- **The spec:** settled points under `sorting` in section 8 (the mark, where calibration ends, All records in the shared order); in section 9 the risk "The order is itself a hint: less care for the last records. Setup says so."
- **`backend/AGENTS.md`:** under the line on `QUEUE_ORDER`, "the shared starting order. A person's own order is read only through `screening_order_service.order_for`, learned only from `my_answers`; no response gives it to anyone else." In the line on `hidden_outcome`, the calibration prefix also ends at the first record with a current decision of `sorting_version` 1 or more.

**Verified by:** the new flow 10 times in a row without a retry, the title/abstract and full-text flows once, all gates. Stop only the servers you started.
**Depends on:** 6, 8.

## Not in this slice

Order at full text; order by the AI (`ai_match`, spec rule 9); a stopping rule or an estimate of what is left; showing which words counted; sharing an order between people; learning from the protocol's key terms.

## Questions for the owner

One, and nothing waits for it: may we download one public labelled screening set, to compare every word, z of 2, z of 3 and random on real abstracts? It spends no key. If another value is clearly better, `MIN_Z` changes and `SORTING_VERSION` becomes 2.
