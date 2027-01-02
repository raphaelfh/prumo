# Backend conventions (prumo)

For any non-trivial backend change, load the `backend-development` skill
before writing code. This file is the always-true core.

## Layering and SQL

- `api → services → repositories → models`, gated by
  `scripts/fitness/check_layered_arch.py`. Endpoints never touch the DB or
  return ORM objects.
- Use a repository (`backend/app/repositories/`) when a query is reused by
  >1 service, or the entity has several distinct query shapes. Otherwise
  inline `select()` in the owning service. Repositories call `flush()`,
  never `commit()`.
- Async code reaches Celery only by `await`ing `app/worker/publish.py` and
  `queue_health` (gate `check_queue_calls.py`); a publish given up may still arrive.

## Migrations

- App schema = Alembic only. From `backend/`:
  `alembic revision --autogenerate -m "..."` then `alembic upgrade head`.
- Revision ids must be **≤ 32 chars** (`alembic_version.version_num`
  is varchar(32); overflow breaks CI and the Coolify deploy).
- `auth`/`storage` schemas = Supabase CLI (`supabase migration new`). A
  `main` push deploys them through the Supabase GitHub integration; its
  `Supabase Preview` check is not a required context, so read it after a
  promotion that touches `supabase/`. Never a Supabase MCP
  `apply_migration`: its stamped version breaks every later deploy.
- The `ck` naming convention (`app/models/base.py`) wraps explicit names
  too: pass the SHORT name (`llm_instruction_len`) to both
  `CheckConstraint` and `op.create_check_constraint`. A pre-expanded
  `ck_<table>_...` literal double-wraps and is md5-truncated to 63 chars.
  Drop or recreate a baseline-named (un-prefixed) constraint with raw
  `op.execute("ALTER TABLE ... DROP/ADD CONSTRAINT <literal>")`; check the
  emitted DDL with `alembic upgrade <range> --sql`.
- A migration that adds an object to `public` or changes a GRANT/REVOKE
  also regenerates `app/infrastructure/privileges/manifest.json`
  (`uv run python -m app.infrastructure.privileges regenerate`); deploy
  runs `... apply` after Alembic (`... check` previews it read-only), and `test_privilege_manifest.py` gates it.
- The browser's write rights are the short list in `tests/integration/test_browser_rights.py`
  (0126). A new `public` table revokes them in its migration.
- Migration touching `extraction_*`? Update the migration-head line
  and `last_reviewed` in `docs/reference/extraction-hitl-architecture.md`.

## API contract

- Responses use the `ApiResponse` envelope with a typed model
  (`ApiResponse[dict[str, Any]]` fails `check_api_response_envelope.py`).
  Errors reach the client as `error.message`, not FastAPI's default
  `detail`: raise `HTTPException` or an `AppError` subclass and let
  `app/core/error_handler.py` wrap it.
- A create whose answer may get lost takes the client's `request_id`: `repeated_create.hold_new_id`
  derives the row's id from it and the scope, then the service returns the row that is there. The
  client sends it through `createOnce` (`frontend/integrations/api/repeat.ts`).
- Map an `IntegrityError` by constraint NAME with
  `app/core/integrity.py::violates_constraint`, never by raw SQLSTATE:
  Postgres 18 reports ON DELETE RESTRICT as 23001, not 23503.
- A Pydantic schema's class docstring and `Field(description=...)` are
  published in `openapi.json`. After ANY edit to a public schema class,
  comment-only included, run `npm run generate:api-types` from the repo
  root and commit the diff; the CI `API Contract` job fails otherwise.

## Ownership guards (BOLA)

Every client-supplied id is bound to the caller's scope before use, and
every such predicate has exactly ONE implementation. BOLA is this repo's
most repeated incident class, and every instance has been a copy of a
guard that drifted or was never made.

- **Membership / role** → the `public.is_project_*` SQL helpers, via
  `api/deps/security.py`. Never hand-roll `FROM public.project_members`:
  those helpers are what the RLS policies call, so a copy lets the API
  and the database disagree. Services cannot import `api.deps`, so a
  service calls the DB function directly (`SELECT public.is_project_member(...)`).
  They answer a signed-in person (`auth.uid()`) about themselves only (0127); the API has none
  at the database and asks about anybody.
  A dependency that reads a PATH parameter delegates to the imperative
  helper; the CI gate exempts no module, `security.py` included.
- **The team** is written only by `project_member_service` (role, removal, leaving; a manager
  always stays, PM001 → 409 `LAST_MANAGER`); the browser holds no write grant on the table. Somebody
  joins only by accepting an invitation: `project_invitation_service._state` is the one rule of
  where it stands (its sender must still be a manager), and no answer to a manager may tell
  whether an address has an account. Nobody is given
  a project: `create_project_with_member` refuses a signed-in caller who names another owner.
- **A run by id** → `api/deps/scope.load_run_for_member`. It resolves the
  run, then checks membership on the run's own project, so there is no
  second client id to compare. It answers 404 missing / 403 non-member:
  the one accepted existence signal, because run ids are random uuid4
  (`assert_kickoff_scope` docstring).
- **An assignment by id** → `api/deps/scope.load_assignment_for_member`.
  Same shape as `load_run_for_member`: it resolves the screening
  assignment, then checks membership on the assignment's own project
  (404 missing / 403 non-member) and returns `ScreeningAssignmentRef`, not
  the ORM row. Decision and arbitration routes then run
  `ensure_project_reviewer` on `ref.project_id`; who may rule is the service's
  `may_rule` (seated or arbitrator, else 403). Assignment state and articles are read only through
  `screening_assignment_states.assignment_states` and
  `screening_repository.live_assignments`, whose article join also matches
  `articles.project_id`.
- **An article in the project's review scope** →
  `screening_review_service.included_article_ids` (the ONE included-set rule,
  built on `screening_assignment_states.assignment_states`, which returns a full-text
  assignment only while the project has a full-text step and the record is kept at title/abstract;
  `article_scope_service.resolve_scope` wraps it for `GET /projects/{id}/articles/scope`). Extraction, Quality, AI batches
  and export ask it for "is this article in scope" — never re-derive the rule
  from `assignment_states`, a client-supplied id list or `articleStage.ts`.
  Include is `screening_outcome.is_include`; PRISMA's `reports_box` uses the
  same test. The external scope is `external_selection_service.external_scope_ids`
  (selected, still in the project, minus `screening_review_service.excluded_article_ids`,
  whose test is `screening_outcome.is_exclude`). Outcomes only: nothing a peer
  decided leaves it. What the review has only because it was selected is
  `external_selection_service.selected_outside`, with its groups: the one figure of the Overview, Counts,
  the diagram and Methods, whoever answered there. `unanswered_count` (`externally_selected`) is a term of the
  sum of the identified records and is shown nowhere. The Overview (`project_overview_service.build_overview`)
  counts screening only through `assignment_states` + `screening_outcome.caller_status`
  and reads the included set through `included_article_ids`, so its figures never exceed what
  the records list shows the same role; it adds no predicate. A stage card counts
  the reports selected outside prumo apart (`external_in_scope`). Its references are
  `prisma_service.identification`, the figures Reporting prints; a full text needs a PDF while it has no
  outcome and no MAIN file (`frontend/lib/screening/pdfFilter.ts` is the twin in the list). The one next
  action, and its order, is `project_overview_actions.choose_next_action`. Export
  (`exports/extraction/run.resolve_request_ids`) and batch start
  (`ExtractionBatchService.create`) re-resolve it; the export `scope` and
  batch `scope` fields are the only client inputs.
  What an agent's AI run covers when nobody names the articles is
  `article_scope_service.ai_run_scope`.
- **Who decides** is read through `screening_policy.load_policy` and written only by
  `ScreeningPolicyService.set` and, for the default, by the first title/abstract answer
  (`ScreeningReviewService.decide`); `set_line` adds a row that repeats who decides.
  "Screening has begun" is `screening_policy.screening_began_at`; an answer that counts is
  `screening_repository.counted_answer`.
- **Assignments are created by the database** (the `enter_title_abstract` and `enter_full_text`
  triggers); never insert one.
- **Who may start screening** where articles already have extraction or quality data
  (`ScreeningPolicyRepository.leaving_at_start`): a manager, in Who decides, who confirms the count.
  A first answer there is refused.
- **Changing what was answered** → `screening_assignment_states.may_undo`, `may_redecide`
  and `may_rule` are the only change rules; `may_join` says who may still add an answer.
  A ruling carries the `ruling_id` its author saw (`seen_ruling_id`); `arbitrate` refuses it when
  another one stands. `held` is decided only in `screening_outcome.derive_state`. Undo compares the client's
  decision id with the caller's newest counted answer, never looks it up.
  An answer equal to the caller's current counted one (decision, reason and note) stores nothing and
  returns the record, so a retry leaves one row (`ScreeningReviewService.decide`). The one exception to
  this and to `may_rule` is a second look at an exclusion, below.
- **"A removed copy was answered differently"** → `screening_merged_answers`, asked only by
  `LoadedAssignments.states`: the record reads `conflict` with `copies_differ` until a ruling made
  while the copy was merged into it (`ruled_while_merged`). A read serves `copies_differ` only to
  a caller whose status is `conflict`, and never the copy's answer.
- **Which reasons a full-text answer may cite** → `project_ai_context.exclusion_reasons_for`,
  and those that stand on the record (`ScreeningReviewService._check_reason`).
- **Screening lock order:** project row, then the article's key
  (`DuplicateRepository.lock_articles`), then the title/abstract assignment, then the
  full-text one. Answer, undo, ruling and extraction creation take the project
  `FOR SHARE` (`settings_for_share`), setting a choice and the first answer, which stores
  one, `FOR UPDATE`; never upgrade in one
  transaction. Read the policy after the share lock returns.
- **Changing how a question was settled in consensus** → `ExtractionConsensusService.record_consensus`
  alone compares the decision its author saw (`seen_consensus_id`) with the standing one, under the
  run lock; the same choice sent twice stores one row.
- **An article stays in its project**: the database refuses a changed `articles.project_id` for
  every role (0127). Rows from before it may still have moved, so a read keeps binding an
  assignment to the article's current project.
- **Extraction work** → `duplicate_repository.extraction_work`: somebody answered, the AI proposed
  a value, or one was published. A form only opened, or an entry without an answer, is none; never
  ask whether a run exists. `DuplicateRepository.with_form_answers` is the same rule without what only
  the AI proposed. Of an included record it is told only through `screening_form_answers`, because it
  tells that somebody began the form, never whose or what: `form_answers` of a row to who may replace
  their answer or rule on it now, `undoable.leaves_included` of the one answer that Undo takes back.
  Opening a form goes through `article_read_service.hold_for_extraction`, and whatever writes the first answer, proposal or final answer, or finishes, through
  `hold_run_for_work`, before any other lock (ADR 0029). The AI asks the same before it reads the
  PDF and before each paid step (`Pipeline.before_external_work`): a removed duplicate ends the
  attempt, never one section. Finishing, starting consensus and publishing ask it with
  `ends_answering`: refused on every removed record, also one that has work.
- **Row-in-parent** → the named guard for that pair:
  `project_template_active_service.owned_template`,
  `template_section_service.owned_section`,
  `template_field_service.owned_field` (a field in a section of its template),
  `article_read_service.owned_articles` (and `owned_article`, which delegates),
  `article_read_service.owned_article_file` (an article file in its article;
  `resolve_article_file` wraps it with the latest-PDF fallback),
  `extraction_batch_service.owned_batch` (a batch in its owner, who is still
  a project member),
  `ExtractionInstanceRepository.get_in_coordinate`,
  `llm_connection_service.owned_user_connection` (a user-scope connection
  in its owner), `llm_connection_service.owned_project_connection` (a
  project-scope connection in its project), `pat_service.owned_token` (a
  personal access token or OAuth connection in its owner; `kind` is part
  of the predicate), `screening_review_service.owned_decisions` (screening
  decisions in their assignment), `duplicate_answer_service.owned_verdicts` (duplicate
  rulings in their author and their project, an Undo's own rows left out; any missing,
  foreign or another person's raises `NotFoundError`, answered 404),
  `screening_ai_only.owned_ai_check` (a random check of the AI match in its project; missing
  or foreign raise `NotFoundError`, answered 404),
  `external_selection_service.owned_selections`
  (ACTIVE external selections of articles in their project; any missing, foreign
  or removed raises `ExternalSelectionNotFoundError`, answered 404),
  `screening_term_service.owned_term` (a key term, by its `term_id`, in its author and
  project; missing, foreign or a colleague's raise `NotFoundError`, answered 404),
  `screening_term_suggestions.owned_term_run` (a run of suggested key terms in its asker and
  project; the same one 404; `screening_term_repository._by_id` is the only copy of the
  predicate),
  `study_service.owned_study` (a study in its project) and
  `study_service.owned_report` (the LIVE link of an article in its study, in the
  project; `for_update` locks it for the writer; missing, foreign or reversed
  raise `StudyNotFoundError`, answered 404; the predicates `_study_where` and
  `_live_report_where` are the only copies) and
  `study_service.owned_overlap_flag` (a suspected-overlap flag in its project;
  missing or foreign raise `StudyNotFoundError`, answered 404; `_flag_where` is
  the only copy of the predicate),
  `protocol_version_service.owned_protocol_version` (a protocol version, by
  number, in its project; missing or foreign raise `NotFoundError`, answered 404),
  `protocol_draft_service.owned_asked_draft` (a draft that ended `asked`, in its project
  and its author; missing, foreign, another person's or not asked raise `NotFoundError`,
  answered 404; `protocol_draft_repository._by_id` is the only copy of a draft's
  `{id, project_id}` predicate),
  `ExtractionAttemptRepository.get_owned` (a section attempt by request id in its
  owner), `search.runs.owned_search_run` (a search run in its project; `for_update` for
  writers; missing or foreign raise `NotFoundError`, answered 404; `find_search_run` is the
  only copy of the predicate),
  `project_member_service.owned_member` (a membership in its project; missing or foreign
  raise `NotFoundError`, answered 404),
  `project_invitation_service.owned_invitation` (an invitation in its project, locked) and
  `project_invitation_service.owned_by_person` (an invitation in the signed-in person whose
  CONFIRMED `auth.users` email it names, locked; each answers one 404 for missing and foreign)
  and `ArticleRepository.get_owned_run` / `run_in_project` (a Zotero or
  import sync run in its requester, or in its project). Need a new pair? Add
  ONE guard and import it — never copy a sibling. This list is load-bearing:
  the CI gate matches WHERE-clause shapes, so it cannot see a
  `db.get`-then-compare copy — the enumeration is what prevents copy #3.
- **Writing a protocol column** → `protocol_version_service.versioned_write`, once per
  transaction, wrapping the writer; `project_protocol.write_project_columns` is the
  only column writer. Never set a protocol column or `protocol_revision` anywhere else.
  A details or MCP write merges `protocol_metadata` key by key
  (`project_details_service.merged_metadata`); a new metadata key needs a registry
  entry, a draft rule and its place in `fields.ts`.
- **Reading the protocol from another module** → `protocol_facts_service.protocol_facts`
  (`docs/reference/protocol-facts.md`). It checks no membership: the caller has passed
  the gate. Only the modules named in `scripts/fitness/check_protocol_boundary.py` read
  the columns or call `snapshot_of`; its list only shrinks. The first general criteria are
  written by `protocol_facts_service.set_criteria`, which refuses a protocol that has any.
  `search.protocol_query` and `search.protocol_save` read `search_strategy`, the three
  limit fields, `protocol_metadata.databases` and, for the search report, `review_title`,
  `other_id_methods` and `unpublished_studies` from `live_state`, not from `protocol_facts`, because they need the exact
  stored text, the base version and the history; `check_protocol_boundary.py` cannot see a
  `.snapshot`, so this sentence is the record.
- **Counting a query in a source** → `search.preview.preview_search`
  (`docs/reference/search-preview.md`); it checks the reviewer role and the person's quota
  itself, and never commits the caller's session.
- **Reading records of a query** → `search.records.read_records`; never EFetch from a route.
- **The search strategy** is read and written only through `search.strategy`
  (`docs/reference/current-strategy.md`); its query text is made only by
  `search/render/pubmed.py`. Where a query stands in the protocol comes only from
  `search.protocol_query`. Nothing else decides which query is the protocol's; a PubMed run
  takes a version through `runnable`. The frozen rows and the protocol's query are written only by
  `search.protocol_save`; the trigger of migration 0116 refuses to change or delete a row.
- **Suggested search terms** are started only through `search.suggestions.start_suggestion`
  and run only by `suggestion_runner`, on the person's own or the project's key, never the
  deployment's; `search_suggestion_repository._by_id` is the only ownership predicate. A
  decision tells what a person did; the strategy document is the authority on what was
  searched.
- **"Somebody chose this value"** → `protocol_history.was_chosen`; a stored
  `interventional` or `other` alone does not say so. Confirming a stored type is
  `protocol_version_service.record_review_type`, a version with no text changed. A mark
  (`record_state`) also writes one with no save behind it: the starting point, or an outside
  change.
- **Whether a protocol is final, and what changed since** → `protocol_marks.standing` and
  `changes_since`; never re-derived. Marks are written only by `protocol_mark_service`, and
  a trigger (migration 0113) refuses to change or delete one. Their kinds are enumerated in
  `schemas/protocol_mark.ProtocolMarkKind` and the `kind` check of `models/protocol_mark.py`.
- **A protocol draft** is started only through `protocol_draft_service.start_draft`
  and run only by `protocol_draft_runner`; its engine, and whose key it runs on, is
  `protocol_draft_engine.draft_engine` (ADR 0028), never the kickoff gate below; which fields it may fill is
  `protocol_fields.DRAFT_RULES`; its text is returned only to its author. The question step
  runs only in `protocol_draft_runner`; the person's lock and both limits are
  `protocol_draft_uses`. The questions are read by their author only, through the state read.
- **Whether a protocol may be redrawn, and which text is an idea draft's** →
  `protocol_draft_again.again_basis`; never re-derived. Only a start that names the
  draft may replace.
- **"Who last wrote a protocol field"** → `protocol_history.last_writes`. Which fields an
  AI drafted, over the whole history → `protocol_history.ai_drafts`, which keeps the draft
  after a person's edit.
- **The protocol's Word file** → `protocol_word_service.protocol_word` reads it into blocks
  and checks no membership; `services/exports/protocol/docx_file.render` makes the bytes. That
  module is the only one in `app/` that imports `docx`, and it cleans every string.
- **What a trace records** → `app/llm/observability.py`, whose docstring states what
  is left out and what is not (AI prompts, log-line fields, headers). A log line's
  request path, query and validation errors go through `app/core/redaction.py`.
  A new free-text path parameter fails `test_request_trace_privacy.py`.
- **What a protocol still needs** → `protocol_needs.protocol_needs`, by review type, asked
  by the page and the Overview; never re-derive it. A [blank] of a starting text still in a field
  counts (`protocol_blanks.BLANKS`, the same ones as `frontend/lib/copy/protocolTexts.ts`).
- **"May THIS person see an AI result of this record"** → `screening_ai_results.may_see`
  (title/abstract; the choice in force, their own answers, `caller_status`; no manager bypass).
  The result rows are read for people only by `screening_ai_results.readings_of`, and which row
  is today's is `standing`; quotes and sentence come from `ScreeningAiRepository.words`, for a row it
  gave. Only `screening_ai_show` makes a reply about a record. No other holds an AI value, or differs
  by one: not the queue, a record, an answer, a refusal, an export or an MCP tool. Of all records
  together, only the line and Methods tell anything.
- **The list by AI match** → `screening_ai_order.read_order`, for one person and only while the choice
  in force is `ai_first` (else 409): never sort, count or filter by match elsewhere. It marks each
  record it placed with `order`, which is no result seen. `side` is served only under AI first, by
  `screening_ai_show`, with the mark `suggestion`.
- **What was shown is stored before it is sent**: `ScreeningAiRepository.store_views`, then
  commit, then the reply. "After seeing the AI" is `screening_ai_differences.had_seen` over
  those marks; never a flag on the answer. Methods adds what the AI alone had decided by then
  (`screening_ai_methods._Told`), which the list tells everybody.
- **The line of the AI match** → `screening_ai_line.line_now`, for one person deciding; by hand
  written only by `ScreeningPolicyService.set_line`.
- **An exclusion the AI found nothing for** →
  `screening_ai_differences.speaking_against_the_exclusion`; who is asked, and through which
  door, is `differences_for`. `decide` (the same answer, with `confirms_decision_id`) and `arbitrate`
  open that door only for `shown_difference`;
  `may_rule`, `may_redecide` and `can_resolve` know nothing of it, and nobody else is told.
- **"Is a random check open"** → `screening_ai_results.check_open`. Until it ends nobody, managers
  included, learns anything the AI found, nor any count of it: whatever would tell asks it and says
  "hidden" or raises `screening_errors.hidden_by_check`. A reply that sends an AI result takes the
  project row for share first and keeps it until its mark is committed; `screening_ai_only.start_check`
  takes it for update. The pool, the run and the result are decided only in `screening_ai_only`; the
  order drawn and the reading each record is judged by are stored at the start and never change.
  `checking` of the screening config tells the client, which then asks for no AI result.
- **What the AI alone would decide of a record** → `screening_ai_rule.ai_decision`, never the match nor
  the line. A figure of a check comes from its row, through `screening_ai_only.result_of`.
- **What the AI decides alone** (`ai_only`, title/abstract) → `screening_ai_decisions`: `_judge` is
  the only rule of which record it decides, for the forecast and the batch. `screening_ai_decisions`
  rows are written only by `decide_batch` and `take_back`; `ai_only` is chosen only by
  `screening_ai_only.accept`, never by a policy write. Its outcome has kind `ai`, is made only by
  `screening_outcome.derive_state` and is no answer: a person's answer replaces it, a merged copy's
  answer silences it until full text has one (`LoadedAssignments._ai_speaks`), and what learns from
  or compares with people asks `screening_outcome.by_people`. Whoever can review sees the findings of a record it decided
  (`may_see`). The forecast of a manager may not move with the answer of one of two people.
- **What Methods says of the AI** → `screening_ai_methods.methods_counts` (checks and AI only:
  `screening_ai_only_methods`), a recount of rows
  on records with an outcome; `test_screening_ai_methods.py` counts them a second way. The second
  look and the agreement are null for everybody while a title/abstract record waits, or while one
  that the AI read has no outcome (selected elsewhere): their change after one answer would tell
  what the AI found there.
- **What Methods says of extraction and quality** → `reporting_forms_methods.forms_facts`: reports whose
  current run is finalized only, chosen by the export's `eligible_consensus`. No figure, null or gap there
  may move with the work on a report that is not published (`test_reporting_forms_methods.py`).
- **Which required questions have no answer** → `required_answers.unanswered_required`, for the refusal to publish
  an extraction and for the published assessments that the Overview and Methods count and the list names (`incomplete_assessments`).
- **Which type of review a quality tool is made for** → `made_for` of the catalogue (`template_catalogue_service`);
  the Overview asks `offers_tool_for`.
- **"May THIS person see a colleague's key term"** → `screening_term_service.visible_terms`,
  the only reader of `screening_terms` for a page. It asks `assignment_states`' loader and
  `reveals_peers` for the records the rows name, and runs the same queries whether or not a
  colleague has a word. The protocol's terms come from `screening_protocol_terms`, derived at
  each read; whether a text holds a term is `screening_term_match.holds_term`, the twin of
  `frontend/lib/screening/termMatch.ts`.
- **Suggested key terms** are started only through `screening_term_suggestions.start_suggestions`
  and run only by `screening_term_runner`, on the person's own or the project's key, never the
  deployment's. Beside a record its caller has not answered, nothing is told or started
  (`ensure_answered`, `answer_first`), and no record, answer or colleague's term is sent.
  Their count in Methods (`reporting_methods_service._term_suggestions`) is null for everybody
  while two people decide and a record waits.
- **Whom a run waits for** → `extraction_reviewer_ready_service.expected_on_run`: the reviewers,
  and a manager or consensus member once they answered or finished there; with no reviewer, the
  managers. Every "N of M" comes from it (`reviewer_count`, `ready_count`, `answered_count`), the client
  counts nobody itself, and a manager's part is told only to them and to whoever the run reveals peers to
  (`extraction_run_read_service.run_reveals_peers`, which also rules the names of
  `GET /runs/{id}/reviewers`). "Ready to compare" is
  `article_progress_service.articles_ready_to_compare`, None for anybody who may not start
  consensus; a count of it asks that function.
- **"Does this person have the article to themselves"** →
  `ExtractionReviewerReadyService.others_on_runs`, per run; finish-and-publish refuses by it. It tells
  that somebody answered, so only whoever may start consensus is told (the run view, and
  `article_progress_service.others_told` for a list and the Overview).
- **Who may move an article on** (`POST /runs/{id}/advance`): to `extract`, whoever can review;
  to any later step, whoever may settle differences (`ensure_project_arbitrator`).
- **Opening an article** (`POST /hitl/sessions`): whoever can review opens or resumes its run;
  a viewer reads the run that stands (`HITLSessionService.read_existing`, 404 `RUN_NOT_STARTED`
  when there is none) and creates nothing.
- **Whether an article takes entry changes now** → `extraction_run_write.hold_open_for_entries`:
  adding and renaming an entry answer one 409 `ENTRIES_CLOSED` while its run is being compared,
  published or cancelled, for everybody, under the run lock.
- **Who may remove an entry of a repeating section** →
  `entry_bulk_delete_service.delete_entries`, the only delete of an entry: a manager any;
  anybody else who can review, one they added and nobody else has answered in
  (`_assert_own_unanswered`, under the run lock, which adding an entry takes too:
  `extraction_run_write.lock_runs_at`, after `hold_for_extraction`). Every refusal is one 403 with one
  message. For an own entry it tells that somebody else worked there, as the ready count does:
  accepted. Who it was and what they answered is never told.
- **The request coordinate** for an AI kickoff endpoint →
  `api/deps/scope.assert_kickoff_scope` (`POST /extraction/sections`). A new
  kickoff endpoint imports it: the retired `/extraction/models` shipped
  without the binding because the logic lived inline in its sibling.
- **The AI kickoff gate** (required role 403, then the engine-credential
  precheck 409) → `api/deps/scope.assert_ai_kickoff`; `role="reviewer"` is the
  default, `role="manager"` is the gate of the AI in screening.
  `assert_kickoff_scope` ends in it. A batch is started only through
  `ExtractionBatchService.start` (engine precheck → queue probe → flush-only
  create): its caller passes `ensure_project_reviewer` first, commits, then
  `kick_batch`. Never re-check the role or credentials inline. A kickoff that must not spend the
  deployment's key passes `assert_ai_kickoff(allow_global=False)`.
- **The AI reads records in screening** only under an open consent
  (`screening_ai_reading.give_consent`). A run is made only by
  `screening_ai_reading.queue_reading` (project row for share, then the run lock; flush only,
  never kicks): its caller commits, then kicks `screening_ai_tasks`. The run being read is
  `ScreeningAiRepository.active_run`. Unless a manager asked (`asked_for`), a run leaves out the
  records added since the consent and the last finished duplicate check, so no copy is paid for.
  Before each call `screening_ai_runner` asks again for the consent, the AI in the choice in
  force, the person's role, the limit, what the AI is asked and whose key it is; it holds no
  transaction while the model answers.
- **The screening queue order** → `screening_repository.QUEUE_ORDER`, the shared starting
  order: the queue and the AI run selection use it; never re-derive it. A person's own order is
  read only through `screening_order_service.order_for`, learned only from `my_answers`; no response
  gives it to anyone else.
- **"Selected elsewhere, so nobody is asked about it"** →
  `screening_assignment_states.selected_without_outcome` (the records list and the Overview);
  in SQL, `screening_repository.selected_elsewhere`. It never asks whether somebody answered.
- **An MCP tool's project** → the `@agent_tool(requires=…, project_arg=…)`
  choke point in `app/api/mcp/server.py`, in order: token scope, per-token
  rate limit, project resolution (`get_article_project_id` for
  article-scoped tools; `project_arg=None` tools such as `list_projects`
  read only the caller's own rows), then
  `is_project_member` (false → `NOT_FOUND`) and, for writes, the
  non-raising `is_project_manager` (false → `MANAGER_REQUIRED`). It maps
  the booleans, never `ensure_*` (their 403s differ only in detail text).
  Register tools through `@agent_tool`, never the SDK's `@mcp.tool()`; no
  tool re-checks membership or role. A `requires="read"` tool that writes
  (`send_feedback`) states all five rule fields, with `project_arg=None` and
  `role="member"`: no membership is checked, so it may touch only the
  caller's own rows. After changing a tool or prompt, read
  `app/api/mcp/skill/SKILL.md` and run
  `uv run python -m scripts.mcp_guide_surface`;
  `test_mcp_guide_current.py` names what changed.
- **Scope goes in the WHERE clause**, never a compare after `db.get` /
  `get_by_id`. A scoped SELECT never locks a foreign row, and makes
  "missing" and "foreign" indistinguishable — no existence oracle.
- A row-in-parent guard gives one error for missing and foreign alike,
  404-class, and the message names no field of the foreign row (not even
  its editor's name).
- Endpoints may not reach a repository, so an api-layer guard calls the
  service wrapper (`assert_instance_in_coordinate`), not the repo.
- **The groups of copies that wait** → `duplicate_read_service.waiting_groups`, the one
  reader: what is shown, counted and answered is grouped by it. Never read the stored pairs
  as groups. Articles a person selected (`chosen`, two to five) are one group through
  `duplicate_read_service.chosen_group`: stored nowhere before the answer, so nothing waits for it
  or is held, and answered by the same `answer` with its locks, confirmation and Undo. Any article can
  be asked about there, so `DuplicateReadService.chosen` tells of a screening answer only where the
  record has an outcome in that step or the caller answered it
  (`_answers_known`), by the same statements whatever stands on it: an assignment at full text already
  tells that somebody kept the article.
- **A duplicate ruling in its author and project** → `duplicate_answer_service.owned_verdicts`
  (Undo; missing, foreign, another person's or itself an Undo: one 404).
- **A possible duplicate kept out of the queue** → `duplicate_read_service.held_copies` with
  `duplicate_groups.held_in_phase`, asked per phase; chosen without answers, it blocks nothing.
- **"A removed copy was answered differently"** → `AssignmentSnapshot.copies_differ`, read
  from `assignment_states` and never re-derived.
- **Asking for a duplicate check** → `DuplicateCheckService.request`, commit, then
  `kick_duplicate_check` when it answered True
  (an import: `request_check_after_import`).
  A rule's removal is written only by `DuplicateCheckService.run`, and put back as it was
  when a Restore is undone (`DuplicateAnswerService.undo`); a new writer that
  protects a record from it takes the project row for share first (ADR 0029).

CI: `scripts/fitness/check_scope_guards.py` — a second implementation of
an existing predicate fails the gate. Grandfathering needs a baseline
line with a reason in the same PR; the baseline only shrinks.

## Dead code

- CI runs a vulture **shrink-only ratchet** (`scripts/vulture_baseline.py`,
  baseline `backend/.vulture_baseline`, config `[tool.vulture]`). A new
  finding fails CI: delete the dead symbol. Only a genuinely
  framework-consumed one (Starlette `dispatch`, Celery `on_failure`) is
  baselined, with `--exec --update` in the same PR and the reason in the
  PR body; tighten the baseline the same way after deleting dead code.
  Field declarations under `app/schemas` and `app/models` are excluded by
  design; don't move dead logic there.
- Vulture scans `app/` only (`[tool.vulture] paths = ["app"]`): tests are
  not consumers. Rerouting a public function's last `app/` caller makes it
  a finding even if tests still call it — route the caller through the
  public function, or delete it after `git log --all -S<name>` shows no
  open branch needs it.

## Tests

- Integration over mocks: pytest runs against the real local Supabase
  Postgres (RLS, CHECK constraints, deferred triggers are invisible to
  mocks). Deferred-trigger tests need the `db_session_real` fixture.
- Integration setup helpers must scope article/template queries by
  `project_id`.
- Run with `make test-backend`; the seed graph is auto-created by the
  autouse `seeded_integration_db` fixture in `tests/integration/conftest.py`
  (its ids are in `SEED`). Fixture and
  authorization-test recipes: the `web-testing` skill.
- A test subprocess env is `{**os.environ, "VAR": ...}`, never hand-built:
  CI has no `backend/.env`.

## Local database

- ONE local Supabase stack (ports 54321/54322) serves every worktree and
  session. `make db-fresh`, `make reset-db` and `supabase db reset` wipe
  other sessions' data and auth users — coordinate with peers before
  running them.
- Keep the shared DB at `dev`'s head. Applying a migration that exists only
  in your worktree stamps an `alembic_version` other checkouts cannot
  resolve, and their backend exits at boot: `alembic downgrade <dev head>`
  as soon as local verification is done.
- `Can't locate revision` means the DB is ahead of your checkout. If
  `git ls-tree -r --name-only origin/dev backend/alembic/versions` lists
  the revision, your branch is behind dev: update it. Otherwise a peer's
  unmerged migration is applied: ask its session to roll it back. Never
  `alembic stamp`, and never downgrade another session's revision.
