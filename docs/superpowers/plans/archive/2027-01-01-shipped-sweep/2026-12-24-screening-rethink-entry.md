---
status: shipped
last_reviewed: 2026-12-26
owner: '@raphaelfh'
shipped_on: 2026-12-26
---

# Screening rethink: automatic entry — implementation plan (slice `entry`)

> **Archived: historical record, not the current state.** Shipped in #1170.

> **For agentic workers:** use superpowers:subagent-driven-development, one task at a time.

**Goal:** every article is in title/abstract screening from the moment it exists, and every kept record is in full text from the moment it is kept. Nobody enrolls or sends. A project that does not screen sees no difference.

**Architecture:** two database triggers create the assignments; one migration does it for the rows that exist. "Has begun" (a choice or an answer) already decides whether a project screens. This slice makes the last readers that still looked at assignments follow it, then deletes enroll and send. It ships as one release: the readers come first in the build, and after the migration production only rolls forward (Decision 16).

**Spec:** `docs/superpowers/specs/2026-12-24-screening-rethink-design.md` (3.4, rules 1, 2, 3, 6 and 10, section 5 "Existing settings" and "No criteria yet", section 8 row `entry`, section 9).

## Global constraints

- English only. Commits are conventional and end with `Co-Authored-By: Claude Code <noreply@anthropic.com>`. Stage your own files by name; never `git add -A`, stash, switch branch or push. Never: `make db-fresh`, `make reset-db`, `supabase db reset`, `alembic stamp`, `scripts/fitness/run_all.sh`, `test_fitness_run_all.py`, real AI models, printing `backend/.env`.
- Before any backend test or migration, from `backend/`: `uv run python -c "from sqlalchemy.engine import make_url as u; from app.core.config import settings as s; print(u(s.async_database_url).database, u(s.migration_database_url).database)"` prints `prumo_dedup_test` twice, or stop.
- **The screening set:** `uv run pytest tests/integration -q -k "screening or prisma or overview or scope or reporting or external_selection or duplicate or protocol or batch or article_file_match or identified_by_source"`. Once at the end of a task; single files before that.
- **Migration number:** not fixed here. Before Task 3, and again before the merge, run `git fetch origin dev` and `git ls-tree --name-only origin/dev backend/alembic/versions/`, and take the next free number after the head (on 2026-12-26 the head was `0112_search_strategies`; the protocol session plans 0113). If it moved: change the file name, `revision`, `down_revision`, the head pins and `_R…` names in `test_migration_roundtrip.py`, and regenerate the manifest. Never merge two heads. Below, `NNNN_screening_entry` (at most 32 characters).
- Lock order: project row, article key (`FOR KEY SHARE`), title/abstract assignment, full-text assignment. Never take the project `FOR SHARE` and then `FOR UPDATE` in one transaction. Repositories flush, endpoints commit.
- A task that changes a public schema runs `npm run generate:api-types` from the repo root and commits the diff.
- Names marked **new** do not exist yet. Every other name was read in the code.
- **Nothing stored is deleted by this slice**, up or down: no answer, ruling, choice, assignment or setting.

## Decisions

1. **Article trigger.** `AFTER INSERT OR UPDATE OF project_id ON public.articles FOR EACH ROW`.
   - It covers the API, the imports, the browser (`articlesService.ts` inserts and updates through PostgREST), the service role and the seeds.
   - *Security:* `SECURITY DEFINER`, because `authenticated` has no right on `screening_assignments` (deny-all). It runs after the article's own RLS check and uses only `NEW.id` and `NEW.project_id`, so nobody can create an assignment for an article they may not write. `SET search_path = ''` with every name qualified. `REVOKE ALL` from `PUBLIC`, `anon`, `authenticated`. Listed in the privilege manifest with no grants.
   - *The article form sends `project_id` on every save*, so the trigger also fires on a plain edit. The conflict clause makes it do nothing.
   - *Move:* the new project gets an assignment; the old one keeps its row, which `live_assignments` already ignores. Moved back, the article finds its old answers.
   - *Delete and insert again:* the delete cascades as today; the new article is a new record.
   - *Why per row:* PostgreSQL does not allow transition tables on a trigger with more than one event or with a column list. The cost is one indexed insert per article; Task 3 measures 20,000 once.
2. **Full-text trigger, not service code.** `AFTER INSERT` on `screening_decisions` and on `screening_arbitrations`, `WHEN (NEW.decision IN ('include', 'maybe'))`: if the assignment is title/abstract, insert the article's `full_text` one, on conflict do nothing. It is `SECURITY INVOKER`: only the API writes those tables.
   - *Why:* a pair of answers that is **held** becomes decided when five minutes pass, with no write at all, so no service call exists "when the record is kept". Every kept record has an include or a maybe among its own answers or rulings, so this creates a superset of the kept ones, always in the same transaction (rule 6).
   - *An early one shows nothing:* `LoadedAssignments.states` returns a full-text record only while it is kept at title/abstract, `enrolled_by` is null and the table is deny-all. A colleague's include tells nobody anything.
   - It fires whatever the choice is. So turning the step on writes nothing, turning it off hides the records, and on again shows them plus those kept meanwhile. Old containers still answering during a deploy create them too.
   - *Lock:* the new row points at the article, so the insert needs the article's key while the answer already holds the assignment. A deletion takes the article first and the assignment by cascade: a deadlock. So every answer, undo and ruling takes the article key before any assignment, with the existing `DuplicateRepository.lock_articles`, as its docstring asks of every writer of such rows.
3. **One function gives the live full-text records:** `LoadedAssignments.states`. It gains the missing half: `{}` for `full_text` when `policy.has_full_text` is false. Today PDF matching (`article_file_match_service`) and a read by id ignore the step being off.
4. **`full_text_candidates` is deleted**, and with it `awaiting_send` and `full_text_ready`: nothing waits to be sent. A test proves that every kept record has its full-text assignment.
   - `awaiting_full_text` stays, with the meaning its message already has ("{{n}} awaiting full text."): the live full-text records with no outcome. Pending, held and conflict count alike, so it tells nobody that a colleague answered. It comes from the snapshots `included_article_ids` already reads, and it is the only line that says why Included is empty in Extraction and Quality.
5. **Backfill:** one `INSERT ... SELECT` for every article, removed duplicates included, so a Restore puts the record back in the queue. Then one for each title/abstract assignment that has an include or a maybe. `enrolled_by` null, `enrolled_at` now.
6. **PRISMA of a project that does not screen.** Without a guard, the backfill would move every article from `other_removed` to `not_yet_screened`. `not_yet_screened` is 0 while `screening_began_at` is null. In a project that has begun, articles never enrolled do move to `not_yet_screened`: that is rule 2.
7. **Selected elsewhere.** Such an article now has an assignment, so the selection itself must keep it out of the title/abstract queue: the row gains `selected_elsewhere` (**new**), beside `held_as_duplicate`, and the Overview's `to_screen` skips it.
   - The flag is true for an actively selected record with **no outcome**. An outcome already shows to everyone, so the flag tells nothing new. It never asks whether somebody answered: a record leaving or entering the queue, or a total that moves, would tell that a colleague did.
   - **Progress** at title/abstract leaves the flagged records out, in the Overview's team figure and in the list's "x of n decided". Otherwise a finished project would read "100 of 140 decided" for ever, while PRISMA says nothing is left. Once such a record has an outcome it counts in both numbers.
   - It opens from All and can be answered. Title/abstract only: at full text the record is there because someone kept it.
   - The AI run and the calibration queue skip it too: today's run would now spend money on it, and it would cut the blind prefix short.
   - PRISMA's external box (`unanswered_groups`) does not read assignments, so it does not move.
8. **Possible duplicates.** The held rule stays "only while the kept record is in the phase". At title/abstract, "in the phase" now means "live and without the `selected_elsewhere` flag"; otherwise nobody would be asked about either. `enroll_kept` goes: the kept record always has its own assignment. The check no longer needs to protect a selected kept record from entering, because the selection does it.
9. **Queue order** is `md5(assignment id)` alone, the same for everyone. Consequence: records imported later mix with the old ones, so the AI pre-screen's blind prefix can shrink after an import. Accepted: calibration goes with `ai_match`. `prefix_by_enrollment` has no reader in the frontend and no meaning now; it is deleted.
10. **The default is stored at the first answer.** `decide` at title/abstract with no choice stored takes the project `FOR UPDATE`, reads again, and writes one person for both phases, `set_by` the person who answers. A second first answer waits, then finds the choice. `undo` and `arbitrate` still refuse with `SCREENING_NOT_CONFIGURED`.
11. **Rule 3 has one door: Who decides.** The first save counts the project's articles that have extraction or quality data, are not removed and are not selected elsewhere; it refuses with that count until `confirmed_affected` matches, as other changes do today. `mark_selected` (**new**, first save only) also selects them outside prumo in the same transaction.
    - *What the mark does:* the articles stay in scope as "Externally selected". They are not in "Included reports", which becomes the default list of Extraction and Quality once screening includes something, nor in the Overview's extraction and quality figures. The dialog says so.
    - A **first answer** in such a project is refused with the same code and count, and a manager starts it in Who decides. *Why:* only managers may select reports or accept that articles stay out of Included reports, and one door means one check.
    - Source text of the mark: "Chosen before screening in prumo", no date. It shows in PRISMA's external box and can be removed like any other.
12. **Rule 10** needs nothing new: a change of choice, turning the step on or off, and a duplicate answer already list and ask. Turning full text off after an answer is already refused (`has_full_text_work`). Tests pin both now that the assignments come by themselves.
13. **Seven usual reasons**, full text only, on the server, when the protocol has none: `Wrong population`, `Wrong intervention or exposure`, `Wrong comparator`, `Wrong outcome`, `Wrong study design`, `Wrong publication type`, `Other`. They never reach an AI prompt, the protocol's own counts or the criteria panel. A reason already stored stays as text when the protocol gains its own.
14. **The screens stay as they are** until `title_screen`. The records read still answers 409 with no choice, and the Articles list stays blank for a project that does not screen. So the default at the first answer is reachable by the API only, until `title_screen` opens the list.
15. **The two old count keys in `projects.settings.screening` stay.** Nothing reads or writes them since `0111_screening_policies`. Deleting them needs the owner's own yes, and goes with the three old Methods fields after the promotion. This replaces the spec's line for this slice.
16. **One release.** The code before this slice knows only one reason to keep a selected article out of the queue, the missing assignment. Beside the migration it would ask people to screen those articles, and answers are append-only. Production had no external selection on 2026-12-26, so there is nothing it could show wrongly in the minutes of a deploy. Query 4 is run again right before the promotion: any row, and this is decided again. After the migration, never roll the code back past this slice: roll forward.

## Contracts

```text
Removed   POST /projects/{id}/screening/enroll; ScreeningEnrollRequest, ScreeningEnrollResult
          ScreeningConfigRead.full_text_ready, .not_enrolled
          ScreeningRecordStatus "not_enrolled"
          OverviewScreening.not_enrolled; OverviewFullText.awaiting_send
          Overview actions enroll_references, send_to_full_text
          DuplicateAnswerResult.enrolled_kept
          prefix_by_enrollment, PrefixRead
Changed   ScreeningRecordRow.assignment_id: uuid                 (was uuid | null)
          ScreeningRecordRow + selected_elsewhere: bool          new; true while selected and without an outcome; always false at full text
          ArticleScopeRead.awaiting_full_text: live full-text records without an outcome   (was: kept, not sent)
          ScreeningPolicyWrite + mark_selected: bool = false     new; 422 unless this is the first save
          GET .../assignments/{id} and .../records: exclusion_reasons at full text are never empty
          ScreeningConfigRead.exclusion_reasons: still the protocol's own, may be empty
          OverviewTeamProgress.enrolled: at title/abstract, without the selected_elsewhere records
Kept      ScreeningConfigRead.enrolled, .full_text_enrolled: live records of the phase
```

`SCREENING_CONFIRM_NEEDED` (409, `details: {affected}`) now also answers the first save and the first answer.

## Safe in production alone

- **Deploy:** the image runs `alembic upgrade head`, then the privileges, then the seed, while the old container still serves. Creating a trigger waits for open writes on its table and holds new ones until the commit; reads go on. `lock_timeout` is 10 s: on a busy moment the migration fails whole and the old code keeps serving. The largest project has 1,976 records.
- **The first promotion** goes from 0106 to this slice in one `alembic upgrade`, which is one transaction. There reads do wait: 0107 takes `article_duplicate_verdicts` exclusively and holds it to the end, and the old code reads that table wherever it leaves out removed duplicates. On a quiet local database such a read waited 0.9 s; with an import open it waited 10 s, and then the whole upgrade failed and the database stayed at 0106. Nothing is lost. Promote while no import is running.
- **Old code on the new database** (the minutes of the deploy only): enroll and send answer "0 enrolled". A project that does not screen would show its articles as "not yet screened" in PRISMA, and an article selected elsewhere would be in the queue (none exists in production). The code production runs also takes a full-text assignment for "sent by a manager", and the trigger now makes one at the first include:
  - nobody can change or rule on a title/abstract answer of that record until the new container serves;
  - with two people and full text on, the colleague sees the record in full text, so learns of the include, and can answer it there. If that colleague then excludes it at title/abstract, the conflict can no longer be ruled on, also after the deploy.
  - The second needs a project with two people and full text on: query 5. The window is minutes, but longer if a step after Alembic fails.
- **Never roll the code back** once the migration has run (Decision 16). Roll forward.
- **Old bundle, new API:** the enroll button gets 404 and a message; a missing count reads as zero. **New bundle, old API:** no enroll button for those minutes.
- **Downgrade** drops the triggers and functions and keeps every row: deleting assignments could take answers with them. Upgrading again adds only what is missing.
- **What people see** in a project that screens: articles never enrolled appear in To screen, and kept records never sent appear in full text. The included set does not change.
- **Before the promotion**, run these on production, read only, and show the owner the numbers. They read the count keys, because production is at 0106 and `screening_policies` comes with 0111. **After the deploy**, run the query in the docstring of `0111_screening_policies.py`, which compares the count keys with the stored choices.

```sql
-- 1. Enrolled, but no choice and no answer: reads as "does not screen". Expected: 0 rows.
SELECT a.project_id, count(*) FROM public.screening_assignments a
JOIN public.projects p ON p.id = a.project_id
WHERE coalesce((p.settings -> 'screening' -> 'reviewer_count')::text NOT IN ('1', '2', '3'), true)
  AND NOT EXISTS (SELECT 1 FROM public.screening_decisions d
                  JOIN public.screening_assignments b ON b.id = d.assignment_id
                  WHERE b.project_id = a.project_id)
GROUP BY 1;
-- 2. Records that will appear in To screen, by project that screens. At most: it also counts
--    removed duplicates and records selected elsewhere, which stay out of the queue.
SELECT ar.project_id, count(*) FROM public.articles ar
JOIN public.projects p ON p.id = ar.project_id
WHERE (p.settings -> 'screening' -> 'reviewer_count')::text IN ('1', '2', '3')
  AND NOT EXISTS (SELECT 1 FROM public.screening_assignments s
                  WHERE s.article_id = ar.id AND s.project_id = ar.project_id AND s.phase = 'title_abstract')
GROUP BY 1;
-- 3. Records in a queue today that leave it because they are selected elsewhere.
SELECT e.project_id, count(*) FROM public.external_selections e
JOIN public.screening_assignments s ON s.project_id = e.project_id AND s.article_id = e.article_id
WHERE e.removed_at IS NULL AND s.phase = 'title_abstract' GROUP BY 1;
-- 4. Selected elsewhere with no assignment: they get one, and the old code would queue them. Expected: 0 rows.
SELECT e.project_id, count(*) FROM public.external_selections e
JOIN public.articles ar ON ar.id = e.article_id AND ar.project_id = e.project_id
WHERE e.removed_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM public.screening_assignments s
                  WHERE s.article_id = ar.id AND s.project_id = ar.project_id AND s.phase = 'title_abstract')
GROUP BY 1;
-- 5. Two people and full text on: the old code would show a colleague's include. Expected: 0 rows.
SELECT p.id FROM public.projects p
WHERE (p.settings -> 'screening' -> 'reviewer_count')::text IN ('2', '3')
  AND (p.settings -> 'screening' -> 'full_text_reviewer_count')::text IN ('1', '2', '3');
```

**Known limits.** An AI pre-screen covers at most 5,000 records (`MAX_ASSIGNMENTS_PER_RUN`) and now covers the whole project, so a larger one cannot start it until `ai_match`. Removing a selection puts the record back in the queue. The count and the mark of Decision 11 are of the articles that have data when screening starts: one that an AI batch still under way reaches later, or a removed duplicate with data that is restored later, is in neither Included reports nor Externally selected until a manager selects it.

## Review focus

1. **A project that does not screen is unchanged:** scope, PRISMA, Overview, protocol page (Tasks 1, 3).
2. **Blindness:** no list, count, total or full-text row changes because a colleague answered (Tasks 1, 2, 3).
3. **Privileges:** no client role can execute the functions or read the table (Task 3).
4. **Locks:** an answer and a deletion of its article never deadlock (Tasks 1, 3); two first answers at once store one choice, and no lock is upgraded (Task 6).
5. **No answer, choice or assignment is deleted**, up or down (Task 3).

## Order

| Wave | Tasks | Model tier | Why |
|---|---|---|---|
| 1 | 1 | highest (Opus) | the readers must be right before the rows exist; blindness and locks |
| 2 | 2 | middle (Sonnet) | the lists follow the new flag |
| 3 | 3, then 4 | 3: highest (Opus); 4: middle (Sonnet) | the tests that enroll by hand change with the trigger; the screening set must be green again at the end of 4, not of 3 |
| 4 | 5, then 6 | 5: middle (Sonnet); 6: highest (Opus) | both change `screening_review_service.py` and the API types |
| 5 | 7, then 8 | middle (Sonnet) | frontend; `npm run typecheck` fails from Task 4 until the end of Task 7 |
| 6 | 9 | middle (Sonnet) | E2E and docs |

## Task 1: readers follow "has begun" and the selection

**Files:** `backend/app/services/{prisma_service,screening_assignment_states,screening_review_service,project_overview_service,screening_ai_calibration,screening_ai_run_service}.py`, `backend/app/repositories/{screening_repository,screening_ai_repository}.py`, `backend/app/schemas/{screening,screening_ai}.py`, `backend/AGENTS.md` (lock order), API types; tests `test_screening_concurrency.py`, `test_prisma_counts.py`, `test_prisma_external.py`, `test_screening_records.py`, `test_project_overview_service.py`, `test_screening_ai_run_api.py`, `test_screening_calibration.py`, `test_article_file_match_service.py`, **new** `backend/tests/integration/test_screening_entry.py`.

- `screening_repository.py`: `selected_elsewhere(article)` **new**, one predicate (an active `external_selections` row of the article in its project, with `ACTIVE_SELECTION`), written as an EXISTS so it can be used on `LIVE_ARTICLE`. `QUEUE_ORDER` becomes the one-element tuple `(func.md5(cast(ScreeningAssignment.id, Text)),)`; correct its comment.
- `prisma_counts`: `not_yet_screened` is 0 when `screening_began_at` is null. `other_removed` keeps its formula.
- `LoadedAssignments.states`: full text returns `{}` without a full-text step.
- `_phase_rows` and `_phase_card`: at title/abstract, the flagged records (selected elsewhere and no outcome; `active_ids`, but in `screening_review_service` read the selection through the repository, because `external_selection_service` imports that module) are not to screen and are not "in the phase" for `held_in_phase`. `_phase_card` also leaves them out of `team.enrolled`.
- `ScreeningReviewService._lock`: first `DuplicateRepository.lock_articles(project_id=…, article_ids=[ref.article_id])`, then the assignments, in both phases. Correct the module docstring and "Screening lock order" in `backend/AGENTS.md`.
- `eligible_assignment_ids` and `ScreeningAiRepository.queue` leave them out. `unprocessed_ids` and `counts` do not change: a started run keeps its own list.
- `ScreeningAiRunService.start` refuses `SCREENING_NOT_CONFIGURED` with no choice stored: with automatic entry it would otherwise run on a project that does not screen.
- Delete `_by_enrollment`, `prefix_by_enrollment`, `PrefixRead`, `QueueEntry.enrolled_at`.

**Failing tests first:**
- `test_a_project_that_never_screened_reads_the_same_with_and_without_assignments`: 3 articles with extraction data, one selected elsewhere, one removed duplicate. Read `GET /articles/scope`, PRISMA, the Overview and the protocol page; insert title/abstract assignments for all; read again. Equal, but for the Overview's `not_enrolled` (gone in Task 4).
- `test_selected_elsewhere_is_out_of_the_queue_by_its_selection`: list flag, Overview `to_screen`, AI selection, calibration queue; the external box keeps its count; the record can still be answered, and then PRISMA counts it as screened.
- `test_a_colleagues_answer_does_not_change_selected_elsewhere` (two people): neither the flag, nor `to_screen`, nor the team total moves after the first answer.
- `test_progress_reaches_its_total_with_records_selected_elsewhere`: every queue record decided, two selected: the Overview reads n of n, the rows give the same, and PRISMA's `not_yet_screened` is 0.
- `test_an_answer_that_waits_for_a_deletion_finds_no_record` (`test_screening_concurrency.py`, two connections): the deletion has locked the article and not yet deleted it; an answer, a ruling and an undo each wait, then the first two get the normal 404 and the undo `SCREENING_NOT_LAST_ANSWER`.
- `test_a_copy_whose_kept_record_is_selected_elsewhere_stays_in_the_queue`.
- `test_full_text_off_matches_no_pdf_and_opens_no_full_text_record`; `test_queue_order_ignores_enrolled_at`; `test_ai_run_needs_a_choice`.

**Accept:** the screening set is green. Tests that fixed an order through `enrolled_at` compute it with a helper `queue_order(ids)` (**new**, `screening_fixtures.py`: sort by `md5(str(id))`).

## Task 2: names and totals in the lists

**Files:** `frontend/lib/screening/{records,articleStage}.ts`, `frontend/components/screening/{RecordStatusChip,ScreeningRecordTable,AssignmentView}.tsx`, `frontend/lib/copy/{screening,screeningAi}.ts`, their tests; `frontend/e2e/flows/screening.ui.e2e.ts` and `screening.duplicates.ts` (order only).

- `inMyQueue` also needs `!selected_elsewhere` (missing reads as false).
- `progress()` leaves a `selected_elsewhere` row out of `enrolled`; it has no outcome, so it is not in `decided` either.
- `RecordStatusChip` takes `selectedElsewhere` (**new**) and, on a To screen row, reads "Selected elsewhere", in the neutral tone of `held`. If both are true, "Possible duplicate" wins: it is the one somebody must settle.
- `articleScreeningStage`: a held row reads "Possible duplicate" and a selected To screen one "Selected elsewhere", with no phase prefix, instead of "To screen".
- The AI run dialog keeps "up to {{n}}"; its two texts say that records already read **or selected elsewhere** are skipped.
- E2E: the queue order is now `md5` of the assignment id. Read it from the records API instead of expecting Delta last.

**Failing tests first:** `articleStage.test.ts`: held, selected, both, neither; a held flag on a decided row does nothing; `records.test.ts`: neither is in To screen or in the "left" count, both are in All; three decided records and two selected ones read "3 of 3", also when a selected one is `in_review` or `waiting`; a project that does not screen shows no chip (`useArticleScreeningStages.test.tsx`).

**Accept:** `npm run typecheck`, `npm run lint`, `npm run test:run`, both knip modes, `check_copy_keys.py`, both E2E files. The screening set once more.

## Task 3: triggers and backfill

**Files:** create `backend/alembic/versions/NNNN_screening_entry.py`; modify `backend/app/infrastructure/privileges/manifest.json` (regenerated), `backend/tests/integration/{test_migration_roundtrip,test_screening_schema,test_screening_entry,test_screening_concurrency}.py`, `backend/tests/integration/helpers/screening_fixtures.py`. No `extraction_*` table changes, so `extraction-hitl-architecture.md` stays as it is (0111 left it too).

```sql
SET LOCAL lock_timeout = '10s';

CREATE FUNCTION public.enter_title_abstract() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  INSERT INTO public.screening_assignments (project_id, article_id, phase)
  VALUES (NEW.project_id, NEW.id, 'title_abstract')
  ON CONFLICT (project_id, article_id, phase) DO NOTHING;
  RETURN NULL;
END $$;

CREATE FUNCTION public.enter_full_text() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  INSERT INTO public.screening_assignments (project_id, article_id, phase)
  SELECT a.project_id, a.article_id, 'full_text' FROM public.screening_assignments a
  WHERE a.id = NEW.assignment_id AND a.phase = 'title_abstract'
  ON CONFLICT (project_id, article_id, phase) DO NOTHING;
  RETURN NULL;
END $$;

REVOKE ALL ON FUNCTION public.enter_title_abstract(), public.enter_full_text()
  FROM PUBLIC, anon, authenticated;

CREATE TRIGGER trg_articles_enter_title_abstract
  AFTER INSERT OR UPDATE OF project_id ON public.articles
  FOR EACH ROW EXECUTE FUNCTION public.enter_title_abstract();
CREATE TRIGGER trg_screening_decisions_enter_full_text
  AFTER INSERT ON public.screening_decisions FOR EACH ROW
  WHEN (NEW.decision IN ('include', 'maybe')) EXECUTE FUNCTION public.enter_full_text();
CREATE TRIGGER trg_screening_arbitrations_enter_full_text
  AFTER INSERT ON public.screening_arbitrations FOR EACH ROW
  WHEN (NEW.decision IN ('include', 'maybe')) EXECUTE FUNCTION public.enter_full_text();

-- After the triggers, whose locks hold new writes until the commit: no article falls between.
INSERT INTO public.screening_assignments (project_id, article_id, phase)
SELECT project_id, id, 'title_abstract' FROM public.articles
ON CONFLICT (project_id, article_id, phase) DO NOTHING;

INSERT INTO public.screening_assignments (project_id, article_id, phase)
SELECT a.project_id, a.article_id, 'full_text' FROM public.screening_assignments a
WHERE a.phase = 'title_abstract' AND (
  EXISTS (SELECT 1 FROM public.screening_decisions d
          WHERE d.assignment_id = a.id AND d.decision IN ('include', 'maybe'))
  OR EXISTS (SELECT 1 FROM public.screening_arbitrations r
             WHERE r.assignment_id = a.id AND r.decision IN ('include', 'maybe')))
ON CONFLICT (project_id, article_id, phase) DO NOTHING;
```

One statement per `op.execute`. All of it is one transaction. A withdrawn include also gets a full-text row: harmless, by Decision 2. Downgrade: `lock_timeout`, drop the three triggers and the two functions, nothing else; the docstring says why the rows stay.

`enroll_articles` in the test helpers becomes an upsert that sets `enrolled_at` and `enrolled_by` and returns the ids in input order, so the files that use it keep working.

**Failing tests first:**
- `test_screening_schema.py`: each of these leaves exactly one title/abstract assignment: an ORM insert; an insert **as `authenticated`** with a member's JWT claims (what PostgREST does); an edit that sends the same `project_id`; an upsert. An insert by a non-member is refused and leaves none. A move leaves one live assignment in the new project; moved back, the old answer is read again.
- `authenticated` and `anon` cannot select or insert `screening_assignments` nor execute either function (`has_function_privilege`).
- Include, maybe and a kept ruling create one full-text assignment; exclude and `withdrawn` create none; an answer at full text creates none; two answers create one.
- `test_every_kept_record_has_its_full_text_assignment`: one person, two people, a held pair after its five minutes with **no further write**, a ruling, and a duplicate settled in Second look.
- `test_an_early_full_text_assignment_shows_nowhere`: two people, one include; the colleague's records, config, Overview and PRISMA are equal to those before it.
- `test_full_text_off_and_on_again` through `PUT policy`: on, kept A; off (no answer yet), kept B; on: A and B, no duplicate row. After one full-text answer, off is refused with `SCREENING_CONFIG_FROZEN`.
- `test_restore_brings_a_removed_copy_back_to_the_queue`.
- `test_NNNN_screening_entry_roundtrip`: production's shape (12 assignments, 2 decisions; more articles than assignments; a removed duplicate; a project with no choice). Ids, `enrolled_at` and decisions of the 12 and the 2 are the same after up, down and up; nothing is deleted.
- `projects.settings` is the same before and after, up and down.
- `test_keeping_a_record_while_its_article_is_deleted_is_no_deadlock` (two connections, both orders), by an answer and by a ruling: one waits; the answer commits or gets the normal 404. Check that it fails with the article lock of Task 1 taken out.

**Measure once, not a test:** insert 20,000 articles in the importer's way in a rolled-back transaction, with and without the trigger, and write both times in the PR.

**Accept:** `test_privilege_manifest.py`, `test_schema_drift.py`, `test_migration_roundtrip.py`, `test_screening_schema.py`, `test_screening_entry.py` green; `alembic upgrade <range> --sql` read by eye.

## Task 4: delete enroll and send, server

**Files:** `backend/app/api/v1/endpoints/screening.py`, `backend/app/schemas/{screening,project_overview,article_scope,duplicates,prisma}.py`, `backend/app/services/{screening_config_service,screening_review_service,prisma_service,project_overview_service,project_overview_actions,article_scope_service,duplicate_check_service,duplicate_answer_service}.py`, `backend/app/repositories/{screening_repository,duplicate_repository}.py`, `backend/app/seed_screening.py`, API types, `scripts/fitness/check_retired_symbols.py`, and the tests that name these.

- Delete: `enroll_screening`, both enroll schemas, `MAX_ENROLL_ARTICLES`, `ScreeningConfigService.enroll` and `_enroll_full_text`, `full_text_candidates`, `ScreeningRepository.enroll`, `count_unenrolled`, `assigned_article_ids`, `enroll_kept`, `DuplicateRepository.enrolled_among` and `selected_among`, and the fields in Contracts. Let vulture name anything else that lost its last caller. `ProjectNotFoundError` stays.
- `record_rows` reads `live_assignments` in both phases; `RecordSource.assignment_id` is never null; the "enrolled first" branch and `not_enrolled` go. A row with no snapshot (an unlocked read between two commits) is not listed.
- `full_text_in_progress` is `box.without_outcome > 0`.
- `included_article_ids`: `awaiting_full_text` counts the full-text snapshots it has just read whose outcome is null; 0 without a full-text step. Correct the field's description and its docstring.
- Overview actions: the manager's order becomes import, `plan_eligibility` (no inclusion criteria), `set_up_screening`, `attach_missing_pdfs`, extraction. `OverviewFacts` loses `not_enrolled`, `awaiting_send`, `exclusion_reasons`.
- Seed: drop both enroll calls and `_ENROLLED`. Articles #13 to #18 are now in the queue: change the comments and the counts in `test_seed_screening.py`. Keep it idempotent.
- `RETIRED` gains `enroll_screening` and `ScreeningEnrollRequest`, slice "screening rethink, entry".

**Tests:** delete those of the endpoint (`test_screening_config.py`, `test_screening_config_unit.py`) and of `enroll_kept`. Add to `test_duplicate_answers.py`: `test_the_kept_record_is_already_in_screening`; to `test_project_overview_actions.py`: a table with one row for each manager state (no records; no inclusion criteria; no choice; missing PDFs; in scope without and with a template; nothing left) that expects the exact action. To `test_article_scope_resolver.py`: `awaiting_full_text` is the same for a full-text record that is pending, held or in conflict, and drops when it has an outcome; adapt `fixtures/review_scope.py`, whose kept report now has its full-text assignment. Task 1's equality test now compares the whole Overview.

**Accept:** the screening set, `make lint-backend`, vulture (baseline not grown), `check_scope_guards.py`, `check_retired_symbols.py`.

## Task 5: the seven usual reasons

**Files:** `backend/app/services/{project_ai_context,screening_review_service}.py`, tests `test_screening_review.py`, `test_screening_arbitration.py`, `test_screening_records.py`, `test_project_overview_service.py`.

`exclusion_reasons_for(db, project_id, phase)` (**new**, beside `load_exclusion_reasons`): the protocol's; if none and the phase is full text, `USUAL_FULL_TEXT_REASONS` (**new**, the seven of Decision 13). `decide`, `arbitrate`, `_read` and `records` use it; `records` without a phase uses title/abstract. The config read, the AI run and `protocol_facts` do not.

**Failing tests first:** without criteria, an exclude at full text with each of the seven is stored, one outside them is `SCREENING_UNKNOWN_EXCLUSION_REASON`, and none is still `SCREENING_REASON_REQUIRED`; with one protocol reason the seven are refused; at title/abstract without criteria no reason is offered or accepted; a ruling accepts them; a stored usual reason still shows and counts in PRISMA after the protocol gains its own; the AI run without criteria is still `SCREENING_AI_NO_PROTOCOL`.

## Task 6: starting

**Files:** `backend/app/repositories/screening_policy_repository.py`, `backend/app/services/{screening_policy_service,screening_review_service}.py`, `backend/app/schemas/screening.py`, API types; tests `test_screening_policy.py`, `test_screening_concurrency.py`, `test_screening_entry.py`.

- `ScreeningPolicyRepository.leaving_at_start(project_id) -> list[tuple[UUID, str]]` (**new**): id and title of the project's articles with an extraction run or instance (the predicates of `titles_with_extraction`, shared, not copied), not a removed duplicate, not selected elsewhere; ordered by title, id.
- `_preview` with no choice stored answers `affected` and `affected_titles` from it; the phase figures do not change. `set` then refuses as it does today.
- `mark_selected` with a stored choice: `ValidationError` (422). On the first save it calls `external_selection_service.select_articles` for those ids, in slices of `MAX_SELECTION_IDS`, after the policy rows and in the same transaction. The project is already held `FOR UPDATE`, so its share lock is not an upgrade.
- `decide`: at title/abstract, read the policy first; if there is none, take the project `FOR UPDATE`, read again, and if there is still none: `leaving_at_start` not empty → `SCREENING_CONFIRM_NEEDED` with the count and "This project already has extraction data. A manager starts screening in Who decides."; else add `one_person` for both phases. Otherwise go on as today. Never take the share lock before this check.

**Failing tests first:**
- First save with 2 articles with data: 409 with `affected: 2`; a wrong count 409; confirmed: stored, and the two are out of the included set; confirmed with `mark_selected`: both in `external_scope_ids` and in PRISMA's external box, and not in the queue. Then include one other record: the included set and the Overview's `in_scope` hold that one only, and the two marked are still in the external scope. Quality-only data counts; an article already selected or removed does not.
- `mark_selected` later: 422. No partial write: a failure in the selection stores no choice.
- First answer, no data: two rows, one person, `set_by` the reviewer, the answer decided. With data: 409, no row of any kind.
- Two first answers at once on two connections: one choice per phase, both answers stored, no deadlock. A first answer and a first `PUT policy` at once: one wins; the save, if second, is `SCREENING_POLICY_CHANGED`.
- `undo` and `arbitrate` with no choice: still `SCREENING_NOT_CONFIGURED`.

## Task 7: delete enroll and send, screens

**Files:** `frontend/components/screening/{ScreeningToolbarActions,ScreeningWorkspace,ScreeningTab,ScreeningRecordList,ScreeningRecordTable,ScreeningRecordPanel,RecordStatusChip}.tsx`, `frontend/hooks/screening/useScreeningConfig.ts`, `frontend/services/screeningService.ts`, `frontend/lib/screening/{records,articleStage}.ts`, `frontend/components/overview/{OverviewCards,OverviewNextAction}.tsx`, `frontend/components/articles/PubMedImportDialog.tsx`, `frontend/lib/copy/{screening,screeningAi,overview,duplicates,pubmedImport}.ts`, their tests and fixtures; delete `SendBlockerNote.test.tsx`.

- Delete `EnrollAllButton`, `SendToFullTextButton`, `SendBlockerNote`, `sendBlocker`, `useEnrollArticles`, `enrollArticles`, "Enroll selected" and its `canEnroll` prop, the `not_enrolled` status and view, the enroll-anyway prompt, the two Overview actions and lines, and every copy key left without a reader (`check_copy_keys.py`; then typecheck **and** tests, because a missing key shows as blank).
- `NotSetUp` shows "no records" when `config.enrolled === 0`. `FullTextOff` keeps its notice without a toolbar.
- Full text with nothing to read: "No records in full text yet", "Records kept at title and abstract appear here by themselves.", for every role.
- `prismaEmptyBody`: "Counts appear once screening starts." `screeningAi.ts`: "enrolled records" becomes "records".
- The link "{{k}} to full text" on the title/abstract list stays: it is the one place there that says where the kept records went. It reads `config.full_text_enrolled`, shows above zero, and says "{{k}} in full text →". `onOpenFullText` and `openFullText` stay.
- The criteria panel takes its exclusion criteria from `config.exclusion_reasons`, the protocol's own. The reason picker and the reason filter keep the reasons of the read, which may be the seven usual ones.
- `PubMedImportDialog`: delete the line about enrolling, its two copy keys and the `canManage` it needed. The counts above it say what was imported.
- `errAiNothingToRun`: "Every record already has a suggestion from this engine and protocol."
- `ScopedView` and its message do not change.
- The grey tone of `stageDuplicate` no longer borrows `RECORD_STATUS_TONE.not_enrolled`: use `not_retrieved`'s.

**Failing tests first:** `ScreeningRecordList.test.tsx`: the link shows the count of full text and is absent at zero; `FullTextWorkspace.test.tsx`: with no protocol criteria there is no criteria panel and the picker offers seven reasons; `PubMedImportDialog.test.tsx`: a finished import names no enrolling, for a manager and for a reviewer.

**Accept:** `npm run typecheck`, `npm run lint`, `npm run test:run`, both knip modes, `check_copy_keys.py`; `grep -rniE "\benrol" frontend/lib/copy` finds only the `{{enrolled}}` placeholder of `teamDecided`.

## Task 8: Who decides asks when starting

**Files:** `frontend/components/screening/WhoDecides.tsx`, `frontend/lib/copy/screening.ts`, `frontend/components/screening/__tests__/WhoDecides.test.tsx`.

With no stored choice and `affected > 0`, the existing `AffectedDialog` changes its words: title "Start screening?"; body "{{n}} articles already have extraction or quality data. Once screening starts, Included reports shows only what screening includes. Nothing is deleted."; one tick, on by default: "Mark them as selected outside prumo. You find them under Externally selected.". Save sends `confirmed_affected` and `mark_selected`. Later changes keep today's dialog, without the tick.

**Failing tests first:** the tick on and off send the right body; one article uses the singular; a 409 with another count refetches and keeps what was picked; Cancel sends nothing; the tick is reached and changed by keyboard; a later change shows no tick.

## Task 9: E2E and documents

- `screening.ui.e2e.ts` and `screening.duplicates.ts`: drop every enroll call and the Send click; wait for the kept records in full text instead. After the reset (`frontend/e2e/_fixtures/screening.ts` deletes and inserts the articles, so the trigger runs): `enrolled` 5, `not_yet_screened` 0, `other_removed` 5, because nothing has begun. The held-copy test expects the counts of all five articles. Add: an article typed in the browser form is in To screen on the next load, with no other step.
- `backend/AGENTS.md`: replace the enrolment wording in "An article in the project's review scope"; add one rule, "**Assignments are created by the database** (`enter_title_abstract`, `enter_full_text`); never insert one"; the full-text guard names the step; who may start (Decision 11).
- ADR 0029: the lock order gains the article key for answers; replace the two sentences about enrolling the kept record: every article is in screening, so nothing is enrolled. `docs/reference/puraite-ux-review.md` is a dated review: leave it.
- Spec: under `entry`, one line for each: one release and no way back, the two count keys that stay, the second trigger, the one door of rule 3 and where marked articles show.

**Accept:** both E2E files pass on the local stack at 1440 and 390; the screening set and all frontend gates once more. Then `/design-review` on Screening, full text and Who decides.
