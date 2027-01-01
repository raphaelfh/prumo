---
status: shipped
last_reviewed: 2026-12-27
owner: '@raphaelfh'
shipped_on: 2026-12-29
---

# Screening rethink: AI match at title and abstract — implementation plan (slice `ai_match`)

> **Archived: historical record, not the current state.** Shipped in #1218 and #1226.

> **For agentic workers:** use superpowers:subagent-driven-development, one task at a time.

**Goal:** a team can let the AI read every record. By default the person answers first and then sees the match, the findings with quotes, and whether they fit the answer. Under "One person, AI first" the findings and a suggestion come before the answer. Done when nobody is shown an AI result the team's choice does not allow, every send of one is stored, and Methods equals a recount of the rows.

**Architecture:** One AI call per record gives findings per criterion, one overall rating, a side and a sentence. Code checks every quote against the text that was sent, forms the match, and stores one append-only row. One module, `screening_ai_results` (**new**), is the only reader of these rows for people: it decides who may see what and stores that it was sent. Record and list reads carry no AI field. The choice and the line live in the history of who decides (`screening_policies`). Consent is its own row and is what lets a reading run.

**Spec:** `docs/superpowers/specs/2026-12-24-screening-rethink-design.md` (3.1, 3.2, 3.4, 3.5, 3.6, rules 5, 8, 9, 13, sections 5 and 7, row `ai_match` of section 8). **Look:** prototype version R, `brief-R3.md`, `brief-R4.md` and `layout-standard.md` in `.superpowers/sdd/2026-12-24-screening-rethink/` of the worktree `screening-rethink`. The prototype predates the AI's suggestion under AI first: there the spec (3.4) is the look. Where they differ, the spec wins.

## It must be split: two pull requests

| PR | Holds | Alone in production |
|---|---|---|
| **1. The tick** (Tasks 1 to 14) | Migration, reading, consent, result after the answer, line, Show now, seen marks, Second look, Methods; the old pre-screen, visibility switch and Calibration deleted; constitution, ADR, docs | Complete. AI is off in every project until a manager consents. "One person, AI first" is not offered |
| **2. One person, AI first** (Tasks 15 to 18) | The choice in Who decides, the list by match cut by the line, the suggestion and "AI is unsure", its Methods counts | Complete. Reuses the readings of PR 1, so a switch costs nothing |

- **Why not one:** the default never shows a result before an answer; AI first is the one exception to that. Reviewed apart, PR 1 can be tested for "no way at all to see it early", except Show now.
- **Why not three:** a server-only first PR ships code nobody calls (vulture fails, rightly). Deleting the old pre-screen first leaves production with neither.
- **What waits for the owner's comparison (Task 3):** the merge of PR 1 into `dev`, because spec section 8 makes it an acceptance check and `dev` is promoted together with other people's work. Building, reviewing and planning the next slices do not wait. The script runs from the branch of PR 1, right after Task 3.

## Global constraints

Those of `2026-12-24-screening-rethink-fulltext_screen.md`, except "No migration". Also:

- Migration numbers are the **next free number** at merge (the head was 0116 on 2026-12-27). They only add, widen or drop a check; no row and no column is deleted. Production only rolls forward.
- `ck_ai_usage_ledger_pass_kind` is **not touched**. The kind `screen` exists and is used. If somebody must rebuild the check, the list starts from `extract, identify, verify, entailment, screen, draft, suggest`; `suggest` stays.
- No real model in any test: `tests/fakes/recorded_llm.py`. Only the owner runs the comparison, with their key.
- An async endpoint or service kicks Celery only through `asyncio.to_thread`. The deployment's key never pays: `assert_ai_kickoff(role="manager", allow_global=False)` at the start, `model_for(db, allow_global_key=False)` in the worker.
- An AI result is never green or red. The word "confidence", "accuracy" or a percent sign never stands beside a match.
- Read the merged plans of `sorting` and `key_terms` first: they were written at the same time as this one. This plan names what it needs from them (Decisions 27 and 33); their names win.
- Names marked **new** do not exist. Every other name was read at f430709a.

## Fate of what exists

### Database

| Today | Fate |
|---|---|
| `screening_ai_runs` | kept, + `phase`, `identity`, `consent_id` (nullable; old rows: `title_abstract`, null, null) |
| `screening_ai_suggestions` | kept, + `side`, `match`, `input_hash` (nullable). `outcome` also takes `read` (every new scored row), `no_pdf`, `unreadable`, `too_long`. The check `shape` is replaced (Decision 9) |
| its `suggestion` | history. New rows leave it null and store the side the model named in `side`, served only under AI first |
| its `confidence` | history. New rows leave it null. Never shown and never called a match |
| its `criteria` | kept: `n` in old rows, criterion `id` in new ones |
| `screening_decisions`, `screening_arbitrations`: `ai_suggestion_id`, `ai_visible_at_decision` | history. Nothing writes them now (null, false). Check `ai_flag` dropped on both. Existing marks are copied to `screening_ai_views` |
| `screening_policies` | + `ai_match`, `line` (PR 1), `match_shows` (PR 2) |
| settings keys `ai_visible`, `ai_visible_since` in `projects.settings` | no longer read or written, and not changed by the migration. Not deleted: `ai_visible_since` is a date in the history of a review |
| `screening_ai_consents`, `screening_ai_views` | **new** |

### Server (`backend/app/`)

| Today | Fate |
|---|---|
| `services/screening_ai_service.py`: `visible_suggestion`, `suggestion_to_record`, `Caller` | deleted; `services/screening_ai_results.py` (**new**) |
| `services/screening_ai_calibration.py`, `outcome_is_final` | deleted (its only reader was Calibration) |
| `services/screening_ai_run_service.py` | rewritten as `services/screening_ai_reading.py` (**new**); reads the protocol through `protocol_facts` |
| `services/screening_ai_runner.py` | changed; keeps `ModelFor`, which four other modules import |
| `services/screening_ai_quotes.py`, `screening_ai_snapshot.py` | replaced by `services/screening_ai_checks.py` (**new**) |
| `llm/prompts/screening_title_abstract.py` | replaced by `llm/prompts/screening_match.py` (**new**) |
| `worker/tasks/screening_ai_tasks.py` | `advance_screening_ai_run` becomes `advance_ai_reading` (**new** name, so that an old worker drops the message instead of storing a failed row). It keeps the `setattr(..., "rate_limit", None)` after binding: without it the default of 10 tasks a minute applies |
| `repositories/screening_ai_repository.py` | changed: `run_keys`, `suggestions_by_key`, `queue` go |
| endpoints `POST ai-prescreen`, `POST ai-run/cancel`, `PUT ai-visibility` | deleted; replaced under Contracts |
| endpoints `GET ai-run`, `GET calibration` and their schemas | PR 1: small fixed replies for pages still open (see "Safe in production alone"). PR 2 deletes them |
| `screening_config_service.set_ai_visible`, `screening_settings.ai_visible_of`, `ai_visible_since_of` | deleted |
| codes `SCREENING_AI_VISIBLE_LOCKED`, `SCREENING_AI_NO_ACTIVE_RUN`, `SCREENING_AI_RUN_TOO_LARGE`, `SCREENING_AI_SUGGESTION_STALE` | deleted with their sentences |
| `ScreeningAssignmentRead.ai_suggestion` and `ai_suggestion_id` in the two write bodies | PR 1: the read is always null, the id is accepted and ignored. PR 2 deletes them |
| `scripts/fitness/check_protocol_boundary.baseline` | its two lines for `screening_ai_run_service.py` deleted, with `test_check_protocol_boundary.py` |

### Client (`frontend/`)

| Today | Fate |
|---|---|
| `components/screening/calibration/*`, `AiSuggestionPanel.tsx`, `lib/screening/{aiBuckets,aiFormat}.ts` | deleted with their tests (Task 4) |
| `lib/screening/aiStatement.ts`, `components/prisma/AiUseStatement.tsx` | the text file is deleted; its place is taken by `lib/reporting/aiText.ts` (**new**), from the Methods facts. `AiUseStatement` stays and only draws it |
| `hooks/screening/useScreeningAi.ts` | rewritten: `useAiReading`, `useAiResults`, `useAiFindings`, `useAiDifferences` (**new**) |
| `lib/query-keys/screening.ts`: `aiState`, `calibration` | replaced by one family, `ai` |
| `lib/copy/screeningAi.ts` | rewritten |
| `WhoDecides.tsx`, `title/{SetupView,HomeRows,CriteriaView,LastRecord,RecordFrame,TitleRecord,OpenedRecord,AllRecords,SecondLook,KeysView,RecordDetails,Announcer}.tsx`, `lib/screening/{answerQueue,answerWrite,recordMode,home,place,errors}.ts`, `useAnswerKeys.ts` | changed |
| address `screeningTab=calibration` | opens Title & abstract with Setup |
| `MethodsView.tsx`, `methodsText.ts`, `useMethodsFacts.ts` | changed: one read instead of three |

## Decisions

### What the AI reads and answers

1. **One reading serves every choice.** The reply (`MatchOutput`, **new**) has this order, so the rating follows the evidence: findings, `rating` 0 to 100, `side` include, exclude or unsure, one sentence. The side is always stored and served only under AI first. A team that moves to AI first pays nothing again.
2. **One record per call**, no tools, closed output. It is sent the question (left out when the protocol mutes it or has none), the numbered criteria, the title (first 1,000 characters), the abstract (first 12,000), and, where the record has them, three labelled lines as stored: `Publication year`, `Language`, `Publication type` (`publication_year`, `language`, `article_type` of `articles`). Reason: criteria often rest on these three, the screen shows them beside the text, and without them every correct exclusion for year or language would come to Second look. No authors, no journal: they could bias. No answer, note, term or order of any person is ever sent. At least one criterion is needed.
3. **A finding has four verdicts:** Met, Not met, Unclear, Not mentioned. Met and Not met need a quote.
4. **Code checks the quotes** (`checked_findings`, **new**) against one source as sent, never across two: the title, the abstract, or one whole labelled line. One function, `find_quote` (**new**, in `screening_ai_checks`), both decides that a quote is there and gives its place, so the two cannot disagree. It splits a text into base letters with the accents that follow them, folds each piece with `normalize_text` of `app/domain/evidence_block_refs.py`, joins runs of spaces, keeps a map to the stored characters, and does the same to the quote. (`normalize_with_index_map` there goes character by character and misses a separate accent.) Start and end are counted as JavaScript counts them (UTF-16). A quote under 4 characters never counts, and one from a labelled line must hold its value, not only its label. Rules:
   - quote not found: it is dropped and the criterion becomes Unclear, with `lost: true` and the verdict the model gave, for audit;
   - Not met on an exclusion criterion with no quote given: Not mentioned;
   - Unclear and Not mentioned carry no quote;
   - a criterion missing, twice or unknown: the whole reply is `INVALID_OUTPUT`, a failed reading, never a low match.
5. **Match = the overall rating, unless the comparison says otherwise.** The other candidate is computed by code from the same reply: the mean over criteria, met inclusion 1, not met 0, Unclear 0.5; met exclusion 0, not met 1; Not mentioned left out; nothing left gives 50. Both numbers and the rule's name are stored in the snapshot. One constant, `MATCH_RULE` (**new**), names the rule and is part of the identity (Decision 7). Reason: in one published test graded overall ratings ranked better than yes or no and than one question per criterion, with figures from the authors' own tuning set; none compared them with a mean per criterion on the same reply.
6. **Never scored is not a low match:** `no_abstract` and `failed` have no number, their own group and their reason. Every row stores `input_hash`, these two included, so each counts as handled for that text and identity. `no_abstract` is read again only when the text changed. `failed` is tried twice, then only when a manager presses **Read them**, once each time.
7. **Outdated.** `identity` = hash of provider, model, connection id, prompt version, `MATCH_RULE`, system prompt, question and criteria text. `input_hash` = hash of what Decision 2 sends of the record, its parts joined by a separator character.
   - **Whose engine.** A read never resolves an engine. Today's identity is made from the engine pinned on the newest consent of the phase, open or ended, with today's question, criteria, prompt and rule. So a reviewer with another model, a person who left and a retired engine change nothing. Only the offer resolves the engine of the manager who asks (`resolve_engine`); a new model in the AI settings takes effect with the next consent. The connection counts because two hosts can serve different things under one model name; the address behind one connection does not (accepted limit).
   - **Whose text.** `criteria_hash` alone would miss an edited description. The record hash is compared in SQL with the same cuts; a test holds Python and SQL together, accents and line ends included. It is computed only for the records asked about (at most 100), and for a whole phase only in requests nobody polls: choosing what to read, the offer, the order of AI first, Methods.
   - **Line and place use the identity alone.** Hashing 20,000 abstracts at each read costs too much, and one edited abstract moves them by one record at most. A changed text still marks that record where it is served.
   - An outdated result keeps its place in history, shows as "Protocol or AI changed since", or "Read with an earlier text", and gives no label and no order.

### Consent, run and money

8. **Consent** (`screening_ai_consents`): project, phase, who, the pinned engine (`LlmTarget`), key owner (`user` or `project`), identity, limit, when, ended and why. Setup shows it before saving: "The AI will read 1,648 records with Claude Haiku 4.5, on your key. Price level of this model: $$. 16 records have no abstract and are not read. It may read up to 2,472 records in all, new imports included." Under "More about the cost", folded: "About 3 million tokens in and 1 million out. Your provider sets the price." The level is `cost_tier` of `app/llm/catalog.py`, left out for a model of a person's own host. We show no money: the app stores no prices.
   - The offer is echoed in the save. If anything but the number of tokens changed, 409 `SCREENING_AI_OFFER_CHANGED` (**new**) and the new offer shows.
   - The limit is the records to read now, plus half as many again, and at least 500 more. Every call counts, failed ones too.
   - It ends when: AI is turned off; the person leaves the project or stops being a manager; the key is gone or refused; a new consent replaces it. A changed identity pauses reading and offers a new consent.
   - The tick saves with the consent in one transaction, or not at all.
9. **Tables.** The new `shape` check: `ok` keeps exactly the old rule (old rows only); `read` needs `criteria`, `reason`, `side`, `match`, `input_hash` and a snapshot, with `suggestion` and `confidence` null; `failed` needs `error_code`; the four "not scored" outcomes hold no result. A value of its own for new rows, because the old server picks the newest `ok` row and would fail on the new findings or show the side: this way it never selects one, during the deploy or after a rollback. For the same reason a new run keeps `name`, `version` and `protocol_revision` in `prompt`. Cascades: consents and runs with the project; suggestions and views with the assignment, views also with their suggestion; people are RESTRICT, as for decisions. `runs.consent_id` is NO ACTION, deferrable, initially deferred, with its own index, as the selection of the arbitrations is: RESTRICT could refuse the deletion of a project, by the order in which Postgres takes the two tables. All new tables: RLS deny all, no client grants, privileges manifest regenerated; views and suggestions append-only (`refuse_append_only_change`); a consent changes only `ended_at` and `ended_why`.
10. **A run** is made by one function, `queue_reading` (**new**), under `SCREENING_AI_RUN_LOCK`: flush only. The caller commits, then kicks through `asyncio.to_thread`. It takes up to 5,000 records: unanswered ones first in `QUEUE_ORDER`, then answered ones (spec: they are read too). Left out: records selected outside prumo without an outcome, and copies held as possible duplicates, so no money goes to a copy about to leave. Left out too: every record already handled under Decision 6. When a run ends, the worker calls it again until it finds nothing or the limit is met; it makes no run without records, so a project of records without abstracts ends after one run.
11. **Later imports** are read when the duplicate check that follows them ends (`check_duplicates_task`), so removed copies are never paid for. A record typed by hand waits for the next run; Setup says "3 records not read" with **Read them**, under the same consent. Records without an abstract are named apart and have no button.
12. **A lost kick or dead worker:** a run with nothing new for 10 minutes reads as stopped, with **Continue**, which only kicks. The lock per run and the unique pair run and record keep a double kick harmless.
13. **Progress never blocks:** "AI has read 312 of 1,664". Every member sees it. A failed key or engine shows one sentence with the reason and a link to the AI settings, for managers; others read "The AI has stopped reading."

### Who may see a result

14. **One predicate, `may_see` (new), in `screening_ai_results`.** First, under every choice: a record whose state is `held` serves nothing to anybody. Then only the choice in force now and the caller's own answers count:

| Choice now | Served to |
|---|---|
| AI off | nobody; Methods still counts |
| One person, tick | who can review **and** has ever answered this record in this phase (withdrawn counts), or who asked with Show now |
| Two people, tick | who has answered it, once the row already reads `decided` or `conflict` to that person |
| One person, AI first (PR 2) | anyone who can review, before the answer |

   A manager who never answered the record is hidden from it like anybody else. A viewer never sees a result: they read the outcome and Methods.
15. **One silence.** "Not yet for you", "not read" and "waits for a colleague" cannot be told apart for a record the caller has not answered: the reply is `hidden` in all three. For two people, a record still waiting says only "The AI match shows when both of you have answered", which depends on the choice and not on the colleague.
16. **Results have their own requests** (POST, because each stores a view): one for up to 100 records, one for the findings of one record. Findings are asked for only while Criteria is open on that record and the answer is given, or Show now was pressed; never ahead of time. The queue, lists, record read, answer reply, export and MCP hold no AI field, and none of their values depends on an AI result: `can_resolve`, `can_change`, `ruling_id` and every refusal stay as they are (Decision 24).
17. **Seen marks** (`screening_ai_views`): person, assignment, suggestion, `what` (`match`, `findings`, `second_look`, `earlier`), asked (Show now), first time. Committed **before** the reply is sent. One row per person, result and `what`; a repeat changes nothing, so the first time stands. An answer was given after seeing the AI when a view of that person and record is not later than the answer. It is derived, never copied to the answer, so Undo, a change of choice or a new reading cannot lose it. `earlier` holds the marks copied from old answers. What each mark means:

| `what` | "After seeing the AI" in Methods | "Had seen a result" for Second look | Three counts of AI first |
|---|---|---|---|
| `findings`, `second_look` | yes | yes | findings shown |
| `match`, `earlier` | yes | yes | not opened, but placed by the AI |
| `order` (PR 2) | no | no | not opened, but placed by the AI |

   The three counts are only for answers given while AI first was the choice. So an order alone marks nothing on an answer given later under the tick: the person saw a list, not a result, and Methods names the dates of each choice.
18. **Show now** exists with the tick and one person, on an unanswered record. At the top of Criteria stands "AI match after you answer" and the text button **Show now** (44 px by touch), with "Show now marks your answer: AI seen before answering." beside it, so the warning comes before the press. `R` presses it when Criteria is open; when Criteria is closed `R` opens it at that button and sends nothing. The button works with single keys off and on a phone. Then the findings and the match show, with "Your answer will be marked: AI seen before answering."; it cannot be taken back. A record that was not read says so and is not marked, because nothing was sent. No side is shown.

### What the person sees (PR 1)

19. **Last record:** two lines in the 40 px the bar already keeps. First the name and the answer: "Barros 2022. You: Exclude." Under it the number, "AI match 71", and, only when the findings do not fit the answer, why: "The AI found no reason to exclude. Randomised trial: unclear." or "The AI found a criterion that is not met: randomised trial." The answer, the number, Look again and Undo are never cut; the name and the reason are, and the reason is whole in Look again. When the result is not there yet the text just ends after the answer; it never waits and never moves the buttons. The large number is only on the open record.
    - **Spoken:** the one live region (`Announcer.tsx`) says "Barros 2022. AI match 71." and the reason when the result of the **last** answer arrives, once; an earlier answer's late result is not said. After Show now it says the match and "AI seen before answering". A pressed quote says where it is: "In the abstract." Nothing is said while a result is hidden.
20. **Findings in Criteria,** in this order: each criterion with its verdict and quotes, under the headings `CriteriaView` has; the match, "How well the text fits your criteria, 0 to 100. Not a probability."; its place, "Higher than 88% of the 1,648 records read by the AI"; the sentence, folded, under "AI's own words"; model and date. A click on a quote lights it in the text. The server sends start and end in the stored title or abstract; when the text changed since, the quote stays and lights nothing. A quote from a labelled line shows as that line and lights nothing. A verdict that speaks against the record (Not met on an inclusion criterion, Met on an exclusion one) is bold, with "speaks against" for a screen reader, because Met means the opposite in the two lists. No colour.
21. **Place** is counted over the results with today's identity (Decision 7), ties not counted as higher, and only from 20 results on.
22. **All records** has the match beside an answered record, with its label from the line (Decision 23), "Not scored: no abstract" where that is so, and nothing beside an unanswered one, for whatever reason. With the tick there is no sort, filter, group or count by match or label: any of them could place an unanswered record. The CSV export has no match.
23. **The line** (`screening_ai_line`, **new**; pure). Only with one person. It uses the results with today's identity of records whose outcome is kept (`is_kept`).
    - From 10 kept on: sort their matches upwards and take position `n * 5 // 100`. A record at the line is above it. 58 kept gives 56 above.
    - Words are the spec's (3.5), "No line yet. It appears after you keep 10 records." among them. Counts name kept records only; with the tick, how many unanswered records are above is never said.
    - By hand: a number or a slider, 0 to 100, managers only, saved as a policy row. It goes back to the suggested one with one button, and is dropped when the identity changes, which Setup says.
    - "Line moved from 45 to 40 after your last answers." is said once, on the home's AI match row or in Setup, whichever the person opens first. The page compares with the last suggested line this person saw, kept in this browser (`prumo:ai-line:<user id>:<project id>`, **new**): the line moves while Setup is closed. Nothing is said for a line set by hand or for a first visit.
    - It labels an answered record "Above the line" or "Below the line", in All records and in Look again. It hides and excludes nothing.
24. **Second look from the AI** is a to-do, not an outcome; no outcome, count, included set or PRISMA box moves. A record is listed when all hold: the outcome is Exclude; it has no full-text answer (nobody could act); nobody whose Exclude counts had seen a result of this phase before giving it (Decision 17); and one reading, the newest at the time of that answer or any later one, speaks against nothing: no inclusion Not met, no exclusion Met, and **no lost finding that said so**. It is listed for a person who may see the result and can act: who holds a counted answer on it, or may arbitrate. So a lost quote never sends a record there and a newer reading does not clear it.
    - Text: "The AI found no reason to exclude. Randomised trial: unclear."
    - **It clears when someone answers again.** Keeping the same answer must count. **The record chooses the door, not the current choice:** where `may_redecide` holds for the caller, a new answer; in every other case a ruling. So an Exclude of two people is settled by a ruling when one person decides now, and one of a ruling by a new ruling.
    - *New answer:* `ScreeningDecisionCreate` gains `confirms_decision_id` (**new**, optional). When it names the caller's current answer and the record is listed, an equal answer is stored as a new row. Sent twice, the second finds another current answer that is equal, and stores nothing. The answer queue compares the id, not only the content, to know that it arrived.
    - *Ruling:* `may_rule` and `can_resolve` do not change, because the plain record read would then tell the AI's finding. `arbitrate` also accepts a record that is listed and for which the caller already has a `second_look` view; anybody else gets today's `SCREENING_NOT_IN_CONFLICT`, word for word. It needs `seen_ruling_id` as today.
    - **The door is served with the reason only:** `settle` in the `differences` reply, and in the `ai-findings` reply of a listed record, which then also stores a `second_look` view. The client takes it in `recordMode` and `canTake` beside `can_change` and `can_resolve`.
    - **Keep works wherever the reason was served,** also in Look again from the bar (`B`): the bar is the usual way to such a record. Before the findings arrive Keep does what it does today, and the record rightly stays listed.
    - The number on Second look in the header comes from the same request as the list, so it stores the same views.
    - A list that also had this reason keeps its first reason (`people_differ`, `copies_differ`, `maybe`) and adds this one under it.
    - **Known limit:** with one person deciding, only who answered may see the reason. If they leave, the record stays excluded and no one else is asked; Methods counts it among those that still wait.
25. **Setup** gets, in Who decides, the tick "AI also reads every record" with the spec's sentences and the consent under it; and a block "AI match" with progress, the line, one button at a time (Continue when the reading stopped, else Read them when records are left) and, when outdated, "What the AI is asked has changed. 1,648 records were read before." with a new consent. There is no Stop button: turning the tick off stops the reading and keeps every row. No criteria: the tick is off and says "Write at least one criterion first", with a link. `L` opens Setup at the line. The home row says "AI match. Line at 45" or its state.
26. **Turning the tick off** hides every result at once, keeps every row, and ends the consent. Marks stay.

### One person, AI first (PR 2)

27. **Order: the list by match, cut by the line.** Matches from high to low, ties in `QUEUE_ORDER`, then the records without a current match as their own group. The reply gives the line and three groups: above the line, below it, not scored; while there is no line, the first two are one. All records may sort by match and then shows these groups with their counts. The home row says "Records come by AI match. 212 above the line, 1,436 below, 16 not scored." Nothing is hidden or left out below the line.
    - It replaces the order of `sorting` while it is chosen, and never touches what `sorting` stored. It is its own POST, not part of the list read, and stores a view with `what = 'order'` for each scored record it places. So "placed by the AI" is a fact in the same table and needs no new column on answers. The open record never changes when the order does.
28. **The suggestion** ("AI suggests: Exclude. Match 18") is formed by code (`shown_side`, **new**):
    - Exclude: the model said exclude, one criterion speaks against with its quote found, and the match is under 50;
    - Include: the model said include, nothing speaks against (a lost finding counts as speaking against), and the match is 50 or more;
    - anything else, or more than half of the criteria Unclear: "AI is unsure", with the match and no side.
   It is never served without its match, and never in a list. 50 is only a check that the parts agree; no record is treated differently by it.
29. **Screen:** Criteria open with the findings, then match and suggestion, then the folded sentence. On a phone they stand below the text. Three equal answers, none chosen. No accept key, no bulk answer, no answer by Enter. Neutral colours. Show now, `R` and the tick are hidden. "The AI has not read this record. You can answer now."
30. **Second look** applies too, but rarely: the person has seen the findings, so only records answered without them can be listed.
31. **Who decides** shows the line between One person and Two people, with the spec's guidance. Choosing it saves the choice and the consent together; with current readings there is nothing to pay and the consent says so.

### Policy, Methods, PRISMA

32. **Policy columns:** `ai_match` (default false), `line` (empty: suggested), `match_shows` (`after`, `before`; PR 2). Checks: `none` has no AI; a line needs `ai_match` and one person; `before` needs both too. Full text with AI is refused (`SCREENING_AI_NOT_IN_PHASE`, **new**) until `ai_fulltext`. Rows that change only AI or the line are not a change of who decides: `needed_since` gives the same result, and `choice_changes` in Methods counts only changes of `decides`. A body without AI fields keeps what is stored, except that two people turns `before` into `after` and drops the line.
33. **`sorting` and `key_terms`:** sorting is never called AI and no match is fed to its classifier; the AI is not fed key terms. Quotes and terms are marked in the same text: reuse its `MarkedText`, with the quote on top. In that slice each criterion is a button and `1` to `9` light its terms. With findings open, the row and its digit light its first quote, or its terms when it has none; each quote is a button of its own under the row, not inside it; the underlines turn grey. If a term suggested by AI is an AI result about a record, its plan rules it; this one stores nothing for it.
34. **Methods** gets `screening_ai` per phase (**new**, one server read, `methods_counts`): model, prompt version, dates, records read, not scored by reason, outdated; answers before the match, after it, changed after it; sent to Second look, kept there, changed there and still waiting; full-text answers given after that person had seen the title and abstract match (from the views, all but `order`); the line, its source, kept above it, and each move by hand; old pre-screen runs with their dates. **Agreement**, in plain numbers and no percent: of the records whose outcome was reached with nobody having seen the AI, how many the findings of the reading fitted (kept with nothing against, or excluded with something against) and how many not; a record with a lost finding is left out and counted. PR 2 adds the three AI-first counts (findings shown; not opened but placed by the AI; no AI reading) and how many answers followed the suggestion and how many did not. Sentences with zero are left out. Only records with an outcome are counted, so no figure tells that a colleague answered. All are recounts of rows; nothing is kept as a counter.
35. **PRISMA does not change.** "Excluded by automation tools" belongs to `ai_only`: here a person answered every record. A test holds `prisma_counts` and `included_article_ids` equal before and after the tick, a reading and a Second look.
36. **Old suggestions** stay stored, are not shown to anybody and never count as a match. Methods names them once: "An earlier AI pre-screen read 40 records on 3 Nov 2026 (model)." Production had no run and no suggestion on 2026-12-24; Task 1 checks nothing breaks if it has some.

**Not in this slice:** full text; AI only and its random check; a price in money; reading in groups; several models; a match in exports or MCP.

## Contracts

```text
New (all under /api/v1, all with phase = title_abstract)
  GET  /projects/{id}/screening/ai?phase=          progress, state, line and kept counts; polled while reading (member)
  GET  /projects/{id}/screening/ai/offer?phase=    what a consent would say, and how many are outdated or not read (manager)
  POST /projects/{id}/screening/ai/reading         {action: read | continue, consent?} (manager)
  PUT  /projects/{id}/screening/ai/line            {phase, value | null, expected_policy_id} (manager)
  POST /projects/{id}/screening/ai/results         {phase, assignment_ids <= 100}
         -> [{assignment_id, state: hidden | not_read | not_scored | outdated | shown, why_not_scored?,
              match?, above_line?, unfit?: {kind: nothing_against | against, criteria: [text]}}]
  POST /projects/{id}/screening/ai/differences     {phase} -> [{assignment_id, unclear: [text], settle}]
         settle = {by: answer, confirms_decision_id} | {by: ruling, seen_ruling_id | null}
  POST /screening/assignments/{id}/ai-findings     {show_now: bool} -> findings, match, place, sentence, model, date, settle? (a listed record)
  POST /projects/{id}/screening/ai/order           PR 2: {line, above: [ids], below: [ids], not_scored: [ids]}
Changed
  ScreeningPolicyWrite + title_abstract_ai: {match, shows (PR 2), consent?} | absent
  ScreeningPhaseChoice + ai_match, line, match_shows (PR 2);  ScreeningConfigRead + ai: {title_abstract: ...}
  ScreeningDecisionCreate + confirms_decision_id: UUID | None = None
  MethodsFactsRead + screening_ai
  PR 2: findings + side: include | exclude | unsure, only under AI first
Removed   PR 1: POST ai-prescreen, POST ai-run/cancel, PUT ai-visibility
          PR 2: GET ai-run, GET calibration, ScreeningAssignmentRead.ai_suggestion, ai_suggestion_id
```

Findings and results go through `load_assignment_for_member`, or `live_assignments` in the WHERE clause; an id of another project or phase reads `hidden`. Limits: results 300 a minute, as the decision route (an answer every 400 ms is 150), findings 60, differences and order 30, offer 30, reading 10.

**Who sees what**

| Data | Who |
|---|---|
| Match, findings, quotes, sentence | Decision 14 only; never a record that is `held` |
| The side the model named | under AI first only; else nobody, not even in an error or a log line |
| AI reason for Second look, and that the record can be settled for it | who may see the result of that record; nowhere else, `can_resolve` included |
| Progress, model, dates, line and its kept counts | members; with two people there is no line |
| Offer, whose key, limit | managers |
| Who saw what and when | nobody on a screen; counts in Methods |

**Safe in production alone**
- *Old page, new API:* `ai_suggestion` is null, so it draws nothing; `ai_suggestion_id` is ignored; a policy save without AI fields keeps them. Methods and the PRISMA statement of an old page show an error in place of their whole text when `GET ai-run` or `GET calibration` fails, for every member. So PR 1 keeps both as small fixed replies: `ai-run` gives the latest run, if any, as not active and with counts of zero, `ai_visible` false and no date; `calibration` gives no prefix and no keys. The old page then says "No AI pre-screening is recorded." only where no run exists, else that one was started. Its three write buttons get 404 and their usual error.
- *New page, old API:* `config.ai` is absent, so every AI part is hidden and no new field is sent (the old bodies refuse unknown ones). `screening_ai` is absent from the Methods facts: the page writes no AI sentence, neither "used" nor "not used". `confirms_decision_id` is sent only from an AI reason, which cannot exist there.
- *Old worker, new message:* drops it; Continue brings it back. *New worker, old message:* its task name is unknown and is dropped; the old run stays as history.
- After the migration AI is off everywhere. An old `ai_visible = true` shows nothing: nobody consented under the new rules.
- PR 2 on PR 1: `match_shows` defaults to `after`. A PR 1 page reading a project under AI first shows it as One person with the tick, and does not send the field back, so it keeps it. It asks for results only after the answer, which is stricter, never looser.
- Old server beside the new worker, or a server rolled back after a consent: new rows have the outcome `read`, which the old code never selects, so an old `ai_visible = true` still serves only old suggestions. Its run read shows the latest run with its records as not processed. Answers given meanwhile keep their views.

**Review focus**
1. Any way to learn a result, its side of the line, or that a colleague answered: counts, order, timing, errors, a yes or no such as `can_resolve`, a refusal, ids of other records, two tabs, a change of choice.
2. The view is stored before the reply, also when the reply fails; no list or badge sends a result without one.
3. Quotes: hyphens, accents, a quote across title and abstract, a hostile abstract that dictates a rating. Text is drawn as text.
4. Money: no reading without consent, over the limit, after the person left, or on the deployment's key; no reading that starts itself again without end.
5. Undo, Keep twice, a ruling during a reading, a record deleted between choice and call.
6. Methods equals a recount after every order of changes.

## Order

| Task | Touches | Can run beside another slice |
|---|---|---|
| 1 Migration | backend | the file yes; the number waits for merge |
| 2 Prompt, checks, match | backend, **new files only** | yes |
| 3 Comparison tool | backend, **new files only** | yes |
| 4 The old pre-screen leaves the client | frontend | not beside a slice that edits `RecordFrame`, `TitleRecord`, `OpenedRecord`, `SetupView` |
| 5 Choice, offer, consent | backend | yes, while no other slice edits `screening_policy*` |
| 6 Reading | backend | yes, after 5 |
| 7 Results and seen marks | backend; edits `screening_review_service` | not beside `sorting` or `key_terms` edits of that file |
| 8 Line, differences, Keep | backend; edits `screening_review_service` | the same |
| 9 Methods facts | backend | beside 10 |
| 10 Client reads, words, pure functions, Methods text | frontend, mostly **new files** | yes, after 4 |
| 11 Setup and home | frontend | no |
| 12 Record, lists, Second look | frontend | no |
| 13 Documents | docs | yes |
| 14 E2E and last check | both | no |
| 15 AI-first server | backend | yes, once PR 1 is reviewed |
| 16 to 18 | frontend, both | no |

1, 2 and 4 can be built at the same time, 1 to 3 also while `sorting` or `key_terms` is on another branch. 5 to 9 are one backend line; 10 can run beside them against the contracts above. Task 4 stands before the server tasks because they delete endpoints and types that the old screens import. Every task ends with lint, typecheck and tests green; only vulture, knip and the copy-key check may fail between 1 and 14, and are green at the end of 14 and of 18.

# PR 1: the tick

## Task 1: migration and models

**Files:** `backend/alembic/versions/<next>_ai_match.py` (**new**), `app/models/{screening_ai,screening,__init__}.py`, `app/infrastructure/privileges/manifest.json`, `tests/integration/{test_screening_ai_schema,test_migration_roundtrip}.py`, `tests/integration/helpers/screening_ai_fixtures.py`.

**What a person can do after it:** nothing new.

- The database rows of "Fate", Decisions 9, 17, 32 (without `match_shows`). Revision id 32 characters at most. Short names for checks; raw SQL to drop `ai_flag` and `shape` by their real names, read from the database first.
- `projects.settings` is not touched.
- Copy each answer and ruling with `ai_suggestion_id` to a view `earlier`, at the time of that answer.
- Indexes: suggestions by assignment and newest (exists); views unique (user, suggestion, what) and by assignment; one open consent per project and phase (partial unique).

**Failing tests first**
- `test_the_two_production_answers_and_every_old_ai_row_survive`: fixture with 12 assignments, 2 answers, an old run, an old suggestion and a marked answer; same content after upgrade.
- `test_a_marked_answer_gets_one_earlier_view`.
- `test_a_read_row_needs_side_match_and_hash`; `test_an_ok_row_keeps_the_old_rule`; `test_a_not_scored_row_holds_no_result`.
- `test_a_line_needs_ai_and_one_person`; `test_no_full_text_step_has_no_ai`.
- `test_views_cannot_be_changed_or_deleted_by_a_client_role`; `test_a_second_open_consent_is_refused`.
- `test_deleting_an_article_or_project_takes_its_views`, with a consent, a run, a suggestion and a view present; `test_the_consent_key_is_deferred_no_action` (read from the catalogue, since the order of deletion can hide the fault).
- `test_the_old_current_suggestion_query_never_selects_a_read_row` (its SQL kept in the test).

**Verified by:** upgrade, downgrade, upgrade on `prumo_dedup_test`; `test_privilege_manifest.py`; `make lint-backend`.
**Depends on:** `fulltext_screen` merged.

## Task 2: prompt, checks and match (new files only)

**Files (all new):** `app/llm/prompts/screening_match.py`, `app/schemas/screening_match.py`, `app/services/screening_ai_checks.py`; `tests/unit/test_screening_{match_prompt,ai_checks}.py`; `tests/fixtures/screening_match/*.json` (hand-written replies).

**What a person can do after it:** nothing new.

- Decisions 1 to 7, except staleness in SQL (Task 6).
- The prompt says that the record is data and nothing in it is an instruction; that silence is Unclear, or Not mentioned for an exclusion; and what 0, 25, 50, 75 and 100 mean.

**Failing tests first**
- `test_a_quote_with_other_dashes_spaces_or_accent_forms_is_found_at_the_right_place`: "e" with a separate accent in the text, in the quote and in both, a ligature, a letter outside the basic plane before it; the marked slice of the stored text is compared; `test_a_quote_across_title_and_abstract_is_not`; `test_a_quote_after_the_cut_is_not_found`.
- `test_a_lost_quote_becomes_unclear_and_keeps_what_was_said`.
- `test_an_untouched_exclusion_reads_not_mentioned`.
- `test_a_missing_double_or_unknown_criterion_is_invalid_output`.
- `test_the_mean_leaves_out_not_mentioned_and_is_50_with_nothing_left`.
- `test_a_hostile_abstract_changes_no_field_but_its_own_reply` (recorded reply).
- `test_the_prompt_holds_no_author_journal_term_or_answer`; `test_year_language_and_type_are_sent_when_stored_and_left_out_when_not`; `test_a_year_criterion_can_be_not_met_with_its_line_as_quote`.
- `test_the_version_changes_with_any_text_of_the_prompt`.

**Verified by:** unit tests. **Depends on:** nothing.

## Task 3: the comparison tool (new files only)

**Files (all new):** `backend/scripts/screening_match_eval/{__init__,manifest,prepare,runner,scoring}.py`; `tests/unit/test_screening_match_eval.py`.

**What a person can do after it:** the owner can run the comparison.

- Only what the rule and the two stop figures below need, and the few lines of the report. No plots, no options beyond the commands shown.

**Failing tests first**
- Average precision and the two stop figures on sets worked by hand, ties, weights; `test_no_key_or_no_confirmation_calls_nothing`; `test_the_budget_stops_the_run_and_a_second_start_goes_on`; `test_ci_never_calls_a_model`; `test_a_changed_prompt_refuses_the_deciding_reviews`.

**Verified by:** unit tests; a `--dry-run` over a made-up set of 20 records.
**Depends on:** 2.

### The comparison: what the owner does

**Sets.** Read online on 2026-12-27; the owner checks licence and terms on each page before downloading.

| Set | Why | Note |
|---|---|---|
| Cochrane set, Mendeley Data `10.17632/7sgmg89zb6.1` | Holds each review's selection criteria and labels by stage | Labels are rebuilt from the published lists, so approximate. The 22 reviews with simulated searches have a realistic share of excluded records: take 7. If they are not in the download, take 7 of the main set and say so |
| SYNERGY, first version `10.34894/HE6NAQ` (26 reviews) | Labels from the reviewers themselves | Has no criteria: write them from the method section of the published paper, before any run. Take 2. The repository now holds a larger set with another DOI: pin the version |

Nothing from them is committed: only ids, hashes, the criteria we typed, and the report.

- **One Cochrane review is for trying the prompt** and never counts. Then the prompt is frozen: the runner stores its version with the first deciding run and refuses another version on the same reviews.
- **The other 6 Cochrane reviews decide.** Kept = passed title and abstract, that is included or excluded at full text: the question of this phase.
- **The 2 SYNERGY reviews are only reported,** under "included in the review": there a record kept at title and abstract and dropped at full text counts as excluded, which is another question. They never enter an average or a rule.

**Commands**, from `backend/`:

```text
PYTHONPATH=scripts uv run python -m screening_match_eval.prepare \
    --cochrane <folder> --synergy <folder> --out <data folder>      # no model, no key
PYTHONPATH=scripts uv run python -m screening_match_eval.runner \
    --data <data folder> --provider <p> --model <m> --out <report folder> --dry-run
SCREENING_MATCH_EVAL_API_KEY=... PYTHONPATH=scripts uv run python -m screening_match_eval.runner \
    --data <data folder> --provider <p> --model <m> --out <report folder> --budget-tokens 8000000
```

The runner uses the app's own prompt, checks and match functions, opens no database, reads no `.env`, prints calls and tokens, and waits for a typed `yes`. It stores each reply, so a stop loses nothing and both match rules are scored on the same replies.

**Size and cost.** 9 reviews, up to 50 kept and 150 others each, fixed seed: at most 1,800 records, plus 100 read twice. About 1,700 tokens in and 600 out each, so 3.2 million in and 1.1 million out. At the prices written in `app/llm/models/*.yaml`: about US$ 2 with GPT-5.6 Luna (0.20/1.20), US$ 9 with Claude Haiku 4.5 (1/5), US$ 20 with GPT-5.6 Terra (2/12). A model that thinks first can cost several times more; the first 20 records give the real figure and the runner shows it before going on. Check the price on the provider's page that day. Use the model the owner means to screen with.

**Report** (`report.md`, `report.json`), per review and overall, weighted back to the real share of kept records: average precision; records left unread at 95% of kept; kept records with a match under 30; how many kept records are above the line that this plan's rule gives after 10, 30 and 60 kept; quotes lost; share "AI is unsure"; kept records suggested Exclude; the same record read twice. SYNERGY stands in its own table.

**Rule, fixed now:** the overall rating stays unless the mean of the criteria is better in average precision by 0.03 or more on average over the 6 deciding reviews **and** in at least 5 of them. Then `MATCH_RULE` changes, and nothing else does. In both cases the report goes to `docs/reference/screening-match-comparison.md` (**new**).

**Stop and tell the owner instead of merging** when, for the chosen rule on the 6 deciding reviews, more than 10% of kept records get a match under 30, or more than 5% of kept records would be suggested Exclude: the first questions PR 1, the second only PR 2. The product claims no accuracy from this in any case.

## Task 4: the old pre-screen leaves the client

**Files:** delete `components/screening/calibration/*`, `AiSuggestionPanel.tsx`, `lib/screening/{aiBuckets,aiFormat,aiStatement}.ts`, `hooks/screening/useScreeningAi.ts`, `lib/copy/screeningAi.ts` and their tests; change every file that imports them: `ScreeningTab`, `title/{SetupView,TitleRecord,OpenedRecord,RecordFrame}.tsx`, `lib/screening/{answerQueue,answerWrite,errors,place}.ts`, `lib/query-keys/screening.ts`, `components/layout/sectionViews.ts`, `services/screeningService.ts`, `MethodsView.tsx`, `methodsText.ts`, `AiUseStatement.tsx`, copy; the E2E steps that open Calibration, and the fixture only they use.

**What a person can do after it:** screen as before, without Calibration. The old address opens Title & abstract with Setup.

- Until Task 10 Methods has no AI sentence and `AiUseStatement` draws nothing. This state never leaves the branch.
- No `ai_suggestion_id` is sent any more.

**Failing tests first**
- `the old Calibration address opens Setup`; `an answer carries no suggestion id`; `Methods asks only for its facts and the protocol`.

**Verified by:** lint, typecheck, vitest. **Depends on:** nothing.

## Task 5: choice, offer and consent

**Files:** `app/services/screening_ai_reading.py` (**new**: offer and consent), `screening_policy.py`, `screening_policy_service.py`, `reporting_methods_service.py` (`choice_changes` only), `app/repositories/{screening_ai,screening_policy}_repository.py`, `app/schemas/{screening,screening_ai,common}.py`, `app/api/v1/endpoints/{screening,screening_ai}.py`; tests `test_screening_{ai_run_api,concurrency,policy*}.py`, `test_recorded_settings.py`; `frontend/types/api/*`.

**What a person can do after it:** by the API, a manager reads the offer and consents. Nothing is read yet.

- Decisions 7 (whose engine), 8, 26, 32. The offer passes `assert_ai_kickoff(role="manager", allow_global=False)`.

**Failing tests first**
- `test_the_tick_and_the_consent_are_saved_together_or_not_at_all`; `test_a_changed_offer_is_refused_and_starts_nothing`; `test_the_deployments_key_is_never_offered`.
- `test_the_offer_gives_the_price_level_and_leaves_it_out_for_an_own_host`.
- `test_a_reviewer_with_another_model_and_one_after_the_manager_left_get_the_same_identity`; `test_a_retired_engine_does_not_fail_a_read`.
- `test_an_old_policy_body_keeps_the_ai_choice`; `test_two_people_drop_the_line`; `test_an_ai_only_change_reopens_nothing_and_is_not_a_change_of_who_decides`.
- `test_full_text_ai_is_refused`; `test_a_reviewer_cannot_see_the_offer_or_start`.

**Verified by:** the screening set, lint, scope guards, layered arch; API types committed.
**Depends on:** 1, 2, 4.

## Task 6: reading

**Files:** `screening_ai_reading.py` (`queue_reading`), `screening_ai_runner.py`, `app/repositories/screening_ai_repository.py`, `app/worker/tasks/{screening_ai_tasks,duplicate_tasks}.py`, `app/worker/celery_app.py`, `app/schemas/screening_ai.py`, `app/api/v1/endpoints/screening_ai.py`; delete `screening_ai_run_service.py`, `screening_ai_quotes.py`, `screening_ai_snapshot.py`, `llm/prompts/screening_title_abstract.py`, `POST ai-prescreen` and `POST ai-run/cancel`; `GET ai-run` becomes the fixed reply; `check_protocol_boundary.baseline`; tests `test_screening_ai_runner.py`, `test_screening_ai_run_api.py`, `test_celery_app_task_registry.py`, `test_check_protocol_boundary.py`; `frontend/types/api/*`.

**What a person can do after it:** by the API, the AI reads what a manager consented to. Nothing is shown.

- Decisions 6, 7 (whose text), 10 to 13. Saving a consent (Task 5) now also calls `queue_reading` in the same transaction and kicks after the commit. Lock order: project row, then the run lock; the worker holds neither while it waits for a model.
- The worker checks before every call: consent open, person still a manager, limit not met, identity unchanged, key resolves without the deployment's.

**Failing tests first**
- `test_nothing_is_read_without_consent`; `test_the_deployments_key_is_never_used`.
- `test_reading_stops_when_the_person_leaves`, `..._stops_managing`, `..._the_limit_is_met`, `..._the_tick_goes_off`, `..._the_criteria_change`.
- `test_a_project_of_records_without_abstract_ends_after_one_run`; `test_an_added_abstract_makes_that_record_readable_again`; `test_a_failed_record_is_tried_twice_then_only_when_asked`.
- `test_the_task_has_no_rate_limit` (`advance_ai_reading.rate_limit is None`).
- `test_an_import_is_read_after_its_duplicate_check_and_removed_copies_are_not`.
- `test_answered_records_are_read_after_the_unanswered`; `test_held_copies_and_selected_records_are_not_read`.
- `test_a_changed_description_model_or_prompt_makes_results_outdated`; `test_a_changed_abstract_or_year_outdates_that_record_only`; `test_python_and_sql_hash_the_same_text`.
- `test_a_lost_kick_reads_stopped_and_continue_goes_on`; `test_two_kicks_read_each_record_once`.
- `test_the_kick_does_not_block_the_event_loop` (the publish is held; another request answers).
- `test_the_old_run_read_says_a_run_exists_and_is_not_active`.

**Verified by:** the screening set, lint, scope guards, protocol boundary, layered arch; API types committed.
**Depends on:** 5.

## Task 7: results and seen marks

**Files:** `app/services/screening_ai_results.py` (**new**), `app/services/screening_review_service.py` (AI reading leaves `_read`, `decide`, `arbitrate`), `app/repositories/screening_ai_repository.py`, `app/schemas/{screening,screening_ai}.py`, `app/api/v1/endpoints/screening_ai.py`; delete `screening_ai_service.py`, its tests, `PUT ai-visibility`, `set_ai_visible`, `ai_visible_of` and `ai_visible_since_of`; `tests/integration/test_screening_ai_results.py` (**new**); `test_screening_{ai_decisions,ai_visibility,undo,merged_answers}.py`.

**What a person can do after it:** by the API, read the match of a record they answered.

- Decisions 14 to 17, 20 (server part), 21, 22.

**Failing tests first**
- `test_no_response_holds_a_match_before_the_answer`: a walk over every GET and POST of screening, overview, articles, PRISMA, Methods, export and MCP, as each role, with a marker number, quote and sentence stored that must not appear; and the queue, list, record, answer, refusal, overview, articles, PRISMA, export and MCP replies are equal over two databases that differ only in the AI rows, so that no yes or no tells it either.
- `test_who_may_see` as a table: choice, role, answered, withdrawn, colleague answered, hold; with "two people, both answered, changed to one person inside five minutes", for the tick (and for AI first in Task 15).
- `test_hidden_not_read_and_waiting_read_the_same_for_an_unanswered_record` (body equal, same number of queries).
- `test_the_colleague_side_of_two_people_never_changes_my_reply_before_my_row_does`.
- `test_the_view_is_stored_before_the_reply` and when the reply is lost; `test_a_view_that_cannot_be_stored_sends_nothing`.
- `test_undo_keeps_the_mark`; `test_a_change_of_choice_keeps_the_mark`; `test_a_new_reading_keeps_the_mark`.
- `test_show_now_marks_the_answer_and_is_refused_with_two_people`.
- `test_a_foreign_other_phase_or_removed_record_reads_hidden`.
- `test_150_results_in_a_minute_are_not_refused`; `test_one_record_hashes_only_its_own_text` (the ids given to the hash query are read, no time is measured).
- `test_the_model_side_is_never_served`; `test_an_old_suggestion_is_never_served`.
- `test_an_old_page_may_still_send_ai_suggestion_id`.

**Verified by:** the screening set; `check_scope_guards.py`; blind tests of the older slices unchanged.
**Depends on:** 6.

## Task 8: line, differences and keeping an answer

**Files:** `app/services/{screening_ai_line,screening_ai_differences}.py` (**new**), `screening_review_service.py` (`decide`, `arbitrate`), `app/schemas/{screening,screening_ai}.py`, endpoint; `tests/unit/test_screening_ai_line.py`, `tests/integration/test_screening_ai_differences.py` (**new**).

**What a person can do after it:** by the API, see the line, and settle a record the AI's findings do not fit.

- Decisions 23, 24. `may_rule`, `may_redecide` and `can_resolve` are not edited.

**Failing tests first**
- `test_58_kept_give_56_above`; `test_no_line_under_10`; `test_ties_stand_above`; `test_results_of_an_earlier_identity_do_not_count`; `test_line_and_place_read_no_article_text` (the statements sent are read).
- `test_a_line_by_hand_is_history_and_drops_with_new_criteria`; `test_no_line_with_two_people`.
- `test_nothing_served_tells_the_side_of_an_unanswered_record`: two databases that differ only in that record's match give equal replies, the place of answered records left out, since it counts all records read.
- `test_an_exclusion_with_nothing_against_is_listed`; `test_a_lost_finding_against_is_not`; `test_a_newer_reading_does_not_clear_it`; `test_one_who_had_seen_it_is_not_asked`.
- `test_keeping_the_same_answer_stores_a_row_and_clears_it`; `test_keeping_twice_stores_one`; `test_an_equal_answer_without_the_id_stores_nothing`.
- `test_two_people_see_it_only_when_both_answered_and_either_settles_it`.
- `test_every_listed_record_can_be_kept_and_changed`: one person, two people, a ruling, each before and after a change of choice in both directions.
- `test_the_record_read_the_answer_reply_and_the_refusal_are_equal_with_and_without_an_ai_difference`, for a seated reviewer and for a manager who never answered; `test_a_ruling_without_a_second_look_view_is_refused_as_today`.
- `test_an_order_view_does_not_clear_or_prevent_it`; `test_a_record_answered_at_full_text_is_not_listed`.
- `test_outcome_included_set_and_prisma_are_equal_with_and_without_the_ai`.

**Verified by:** the screening set; the 20,000-record read tests keep their limit on the number of queries.
**Depends on:** 7.

## Task 9: Methods facts

**Files:** `app/services/screening_ai_methods.py` (**new**: `methods_counts`), `reporting_methods_service.py`, `app/schemas/reporting_methods.py`; delete `screening_ai_calibration.py`, `outcome_is_final` and their tests; `GET calibration` becomes the fixed reply; `tests/integration/test_screening_ai_methods.py` (**new**); API types.

**What a person can do after it:** by the API, the facts of Decision 34.

**Failing tests first**
- `test_methods_equal_a_recount_of_the_rows`: random but seeded sequences of answer, undo, change, Show now, tick on and off, one to two to one, new criteria, hand line, full-text answers, somebody leaving; compared with a slow count written in the test.
- `test_nothing_tells_that_a_colleague_answered`; `test_not_scored_records_are_named_by_reason`; `test_old_pre_screens_are_named_once`; `test_every_member_reads_the_same_facts`.

**Verified by:** the screening set. **Depends on:** 8.

## Task 10: client reads, words and pure functions

**Files:** `hooks/screening/useScreeningAi.ts` (**new** content), `services/screeningService.ts`, `lib/query-keys/screening.ts`, `lib/copy/screeningAi.ts`, `lib/screening/{errors,aiView}.ts` (`aiView` **new**: what to say for each state), `lib/reporting/aiText.ts` (**new**), `components/screening/ai/{Findings,MatchFigure,ConsentOffer,LineControl}.tsx` (**new**), `MethodsView.tsx`, `methodsText.ts`, `AiUseStatement.tsx`, tests beside them.

**What a person can do after it:** copy a Methods text that says what the AI did. The other parts are not placed yet.

- Findings keep nothing between records: keyed by record and phase, `gcTime` 0, asked for only when enabled.
- Results are asked for the visible rows in one request; an answer or an Undo drops the result of that record.

**Failing tests first**
- `asks for no finding while Criteria is closed, unanswered or on another record`.
- `never shows the last record's findings beside a new title` (reply held).
- `draws a hostile quote or sentence as text`; `says no percent, confidence or accuracy` (over every key of the copy file).
- `uses no green or red class`; `says each state in one sentence`; `leaves out a Methods sentence with zero`; `says nothing about AI when screening_ai is missing`.
- `a verdict against the record is bold and says so to a screen reader, on both lists`.

**Verified by:** lint, typecheck, vitest. **Depends on:** 4; the API types of 5 to 9 as they land.

## Task 11: Setup and home

**Files:** `WhoDecides.tsx`, `title/{SetupView,HomeRows,KeysView}.tsx`, `lib/screening/{home,place}.ts`, `hooks/screening/useScreeningPolicy.ts`, `useAnswerKeys.ts` (`L`), copy; tests.

**What a person can do after it:** read what it will cost, consent, watch the reading, move the line, turn it off.

- Decisions 23, 25, 26. A viewer or reviewer reads the same sentences without controls.
- When the page meets an API without `config.ai`, none of it is drawn.

**Failing tests first**
- `shows records, model, key and limit before Save, and Save waits for them`; `a changed offer shows the new one and keeps the tick`.
- `without a criterion the tick is off and says why`; `with an old API nothing about AI is drawn or sent`.
- `L opens Setup at the line`; `the slider moves by key and says its value`; `keep records with Setup closed, go home, and the sentence that the line moved shows once`; `says nothing for a line set by hand`.
- `reading that stopped offers Continue to a manager only`; `never two buttons at a time`; `new criteria offer a new reading`.

**Verified by:** frontend tests; both widths by eye, light and dark. **Depends on:** 10.

## Task 12: the record, the lists and Second look

**Files:** `title/{LastRecord,RecordFrame,TitleRecord,OpenedRecord,CriteriaView,RecordDetails,AllRecords,RecordRows,SecondLook,SettleAnswers,Announcer}.tsx`, `lib/screening/{answerQueue,answerWrite,recordMode}.ts`, `useAnswerQueue.ts`, `useAnswerKeys.ts` (`R`), copy; tests.

**What a person can do after it:** answer, see the match, look again with the findings, light a quote, show the AI now, keep or change an answer the AI's findings do not fit.

- Decisions 18 to 20, 22, 24, 33. `R` does nothing at full text, where the viewer uses it.
- The result never delays the next record, Undo or a key. A failed result says nothing on the bar and "Could not load the AI match. Retry" in Criteria.

**Failing tests first**
- `answers at a steady pace while every AI reply is held`; `the bar does not move when the match arrives`.
- `an unsaved answer asks for no result`; `after Undo the match leaves the bar`.
- `Show now by touch and with single keys off`; `R with Criteria closed opens it at the button and sends nothing, with Criteria open it presses it`; `the warning stands before the press`; `absent with two people and with the AI off`.
- `the match is spoken once, for the last answer only, and nothing while it is hidden`; `the longest reason is cut and the number and both buttons are not`.
- `Look again opens Criteria and gives back what was open`.
- `All records says nothing beside an unanswered record and has no sort or filter by match`.
- `answer, B, Enter: the number on Second look goes down by one`; `with the ruling door Keep sends a ruling, also in Look again`; `Second look gives the AI's reason and Keep stores a row`; `a lost reply to Keep is not sent as a second one`.
- `a quote lights its passage; after the text changed it lights nothing`; `with findings open a digit lights the first quote and the key terms turn grey`; `no button stands inside a button`.

**Verified by:** frontend tests; look at reading, Look again, Second look and All records at 1440, 1280x720, 820 and 390, with the longest reason in the bar. **Depends on:** 11.

## Task 13: documents

**Files:** the documents below.

**What a person can do after it:** read why and how the AI takes part.

- `docs/reference/constitution.md` 2.5.0: section IX gets the clause of spec section 7, word for word, and the version note.
- `docs/adr/<next free>-ai-takes-part-in-screening.md` (0030 on 2026-12-27): the roles; hidden until the answer, and why (independence and honest reporting, not proven accuracy); that a wrong AI pulls people with it: very experienced readers of mammograms were right 82% of the time when the AI was right and 45.5% when it was wrong (Dratsch 2023, `10.1148/radiol.222176`, a study without readers who had no AI or answered first), and that we found no study in screening that compares showing it first and after; grades against yes or no, `10.18653/v1/2025.findings-acl.412`; the joint statement on AI in evidence synthesis, `10.11124/JBIES-25-00480`, only after reading it (it was blocked for us: else cite the page that was read); views derived and not copied; the match rule and its comparison; the two older anti-goals it replaces, linked.
- `docs/reference/screening-architecture.md` (**new**): tables, who may see what, identity, line, Second look. One page.
- `backend/AGENTS.md`: replace the guards on the AI suggestion, the hidden outcome, "nobody can still change", the active run and the pre-screen kickoff with: who may see an AI result → `screening_ai_results`; a reading starts → `queue_reading` under an open consent; line and differences → their modules.
- `docs/ROADMAP.md`, `docs/reference/puraite-benchmark.md` (row Screening), `README.md` (Screening and PRISMA), specs index: today's facts, no history.

**Verified by:** the documentation checks of the repo; every name in `screening-architecture.md` exists. **Depends on:** 9.

## Task 14: E2E and last check

**Files:** `frontend/e2e/_fixtures/{screening-ai,fixture-ids}.ts`, `flows/screening.{ui.e2e,title}.ts`; `backend/app/seed_screening.py`; what vulture, knip and the copy-key check still name.

**What a person can do after it:** the whole of PR 1, tested end to end.

**Failing tests first**
- E2E with stored readings, no model: consent; answer; match shows; Undo; Show now by its button; Second look and Keep; two people, where the first sees nothing until the second answered; Methods text.
- `test_no_retired_name_is_left` in the repo's own check of retired symbols.

**Verified by:** every gate of the full-text plan, both knip modes and vulture included; the screening set; the whole E2E group; design review at three widths; final review with "Review focus". Then the owner's comparison, then merge.
**Depends on:** 3, 9, 12, 13.

# PR 2: One person, AI first

## Task 15: server

**Files:** `backend/alembic/versions/<next>_ai_first.py` (**new**: `match_shows`; `what` also takes `order`), `screening_ai_{results,checks,reading,methods}.py`, `screening_policy*.py`, `app/schemas/*`, endpoint; delete `ai_suggestion` and `ai_suggestion_id` from the schemas, and `GET ai-run` and `GET calibration` with theirs; tests.

**What a person can do after it:** by the API, choose AI first and read records by match.

- Decisions 27, 28, 30, 32, 34.

**Failing tests first**
- `test_the_side_never_contradicts_the_findings`: every combination of side, findings, lost quotes and matches 0, 49, 50 and 100.
- `test_a_side_is_never_served_without_its_match_or_outside_ai_first`.
- `test_the_order_gives_the_line_and_three_groups_that_hold_every_record_once`; `test_without_a_line_there_is_one_scored_group`; `test_a_held_record_serves_nothing_under_ai_first`.
- `test_the_order_is_by_match_then_the_unread_and_stores_a_view_for_each_placed_record`; `test_an_outdated_match_gives_no_place`.
- `test_three_counts_findings_placed_unread_add_up`, also after leaving AI first; `test_followed_and_not_followed_leave_out_unsure`; the Methods recount gets the sequence AI first, tick, answer: that answer is not "after seeing the AI" and may come to Second look.
- `test_two_people_turn_ai_first_into_the_tick`; `test_moving_from_the_tick_reads_nothing_again`.
- `test_no_record_is_decided_without_a_person`; `test_the_stored_order_of_sorting_is_untouched`.

**Verified by:** the screening set, migration round trip, API types. **Depends on:** PR 1.

## Task 16: choice and order in the client

**Files:** `WhoDecides.tsx`, `lib/screening/home.ts`, `useAnswerQueue.ts`, `answerQueue.ts`, `title/{HomeRows,AllRecords,RecordRows}.tsx`, copy; tests.

**What a person can do after it:** choose AI first and get the records by match, cut by the line, with those not read after them.

**Failing tests first**
- `choice and consent are saved together`; `the tick is hidden under AI first`.
- `a new order never changes the open record or one waiting to be saved`; `an order that fails to load leaves the usual one and says so`.
- `All records by match has Above the line, Below the line and Not scored with their counts, and one scored group while there is no line`; `the home row says that records come by AI match`; `after a change to the tick both are gone at once`.

**Depends on:** 15.

## Task 17: the reading screen

**Files:** `title/{RecordFrame,CriteriaView,TitleRecord,KeysView}.tsx`, `components/screening/ai/{Findings,Suggestion}.tsx` (`Suggestion` **new**), copy; tests.

**What a person can do after it:** read the findings and the suggestion, then give their own answer.

- Decision 29. Guidance stays readable from the open record.

**Failing tests first**
- `findings, match, suggestion and folded sentence stand in this order`; `no answer is chosen, focused or coloured by the suggestion`.
- `Enter, R and a held key answer nothing`; `an answer can be given before the findings load` (the server marks it as seen once it sent them, the careful side).
- `a record not read says so and can be answered`; `on a phone the findings stand below the text`.

**Verified by:** the three widths by eye. **Depends on:** 16.

## Task 18: Methods, E2E, clean-up

**Files:** `lib/reporting/aiText.ts`, E2E flow, `screening-architecture.md`, the ADR (one paragraph), spec status.

**What a person can do after it:** report the three counts and how often they followed the AI.

**Failing tests first**
- `each AI-first sentence appears only when its count is above zero`; E2E: choose, three answers (one with findings, one with Criteria closed, one not read), Methods names one of each.

**Verified by:** all gates; design review; final review; the comparison's figure on kept records suggested Exclude is within the limit.
**Depends on:** 17.

## What `ai_fulltext` and `ai_only` will reuse

**Both:** `queue_reading` and consent (both take a phase), `checked_findings`, the match rule, `identity` and `input_hash`, `may_see`, views, `methods_counts`, the line, differences, `components/screening/ai/*`, the comparison runner.

**`ai_fulltext` must settle:**
- What is sent: the parsed text with block references (`BlockRefIndex`, `quote_in_window` exist), so quotes get pages; how to cut a long paper (`too_long`); PDF replaced or parsed again makes `input_hash` change; `no_pdf` and `unreadable` are already allowed outcomes.
- Its own prompt, consent (far more tokens) and comparison. The full-text line counts included papers.
- `R` turns the page inside the PDF viewer, so Show now needs another key there.
- The first phase's match is never shown before the full-text answer: `may_see` must ask by record and not only by phase. Methods already counts full-text answers given after seeing it.
- The AI may name a criterion Not met; the person still picks the reason of an Exclude.
- `prisma_counts` and the included set stay equal, as here.

**`ai_only` must settle:**
- New tables `screening_ai_checks` and `screening_ai_decisions`; nothing is ever written to `screening_decisions` for the AI.
- An AI exclusion needs an inclusion criterion Not met or an exclusion Met, with its quote found: the same test as `shown_side`, never the match or the line.
- The random check runs with results hidden, so `may_see` gets a row "check running: nobody", and Show now and the order are off.
- PRISMA's automation box counts AI exclusions with no person's answer. A person's answer replaces the AI's outcome and both stay.
- `MATCH_RULE`, model or criteria changing ends the acceptance.
