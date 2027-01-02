---
status: stable
last_reviewed: 2027-01-01
owner: '@raphaelfh'
---

# Extraction-Centric HITL Architecture

> **Status:** Stable · Owner: @raphaelfh
> Canonical reference for the data-extraction and quality-assessment stack post the 2026-04-27 unification. Read this before touching anything in `extraction_*`, `extraction_runs`, the workflow tables, or the Quality-Assessment flow.

## 1. Why this exists

Prumo originally had two parallel stacks: `extraction_*` for structured
data extraction (CHARMS templates, AI suggestions, reviewer/consensus) and
the 008 "unified evaluation model" skeleton for quality-assessment
(PROBAST, QUADAS-2). They duplicated workflow concepts (proposals,
decisions, consensus, published state) under different schemas, which made
it impossible to share UI, services, or audit infrastructure.

The 2026-04-27 refactor merged them into a single extraction-centric stack
with a `kind` discriminator — `extraction` vs `quality_assessment` — so a
PROBAST domain is just an `entity_type` with `kind=quality_assessment`,
its signaling questions are `extraction_fields`, and the entire
extract/consensus pipeline is shared.

## 2. The Run is the unit of work

A **Run** (`extraction_runs`) is the atomic HITL session for one
`(article × project_template × kind)`. Every proposal, decision, consensus
ruling, and published value belongs to exactly one Run. A Run progresses
through five stages, in this order — no skipping:

```text
pending → extract → consensus → finalized
             ↑__________|    ↓
      (reopen_to_extract)  cancelled (terminal at any non-terminal stage)
```

The `consensus → extract` **back-edge** is arbitrator-only and destructive:
`RunLifecycleService.reopen_to_extract`
(`POST /api/v1/runs/{id}/reopen-extraction`, `ensure_project_arbitrator`) sends a
consensus-stage run (either kind) back to `extract` **in place** (same run), hard-
deleting that run's `ExtractionConsensusDecision` + `ExtractionPublishedState`
rows (consensus-attached evidence cascades) while preserving reviewer
decisions/states/proposals and `reviewers_ready`. It sets `stage` directly and is
**deliberately absent from `_ALLOWED_TRANSITIONS`** so
`/advance` cannot reach it and `advance_stage` stays forward-only. Both kinds:
QA parks in `consensus` too since ADR-0018 (amended into ADR-0017 on 2026-09-10).
The discard is deliberate (constitution §IX reconciliation) and confirmed in
the UI — see [ADR-0017](../adr/0017-reopen-consensus-to-extract.md). Distinct from
the `finalized` reopen (`reopen_run` / `POST /runs/{id}/reopen`), which forks a
*new* child run. The child carries what was published as `source='system'`
proposals. They are nobody's answer (in either kind: consensus and publishing
read decisions only), so the form shows each as "Published before" and a reviewer
keeps one, or all that are still unanswered, as their own `edit` decision:
`POST /runs/{id}/decisions/keep-published`
(`ExtractionReviewService.keep_published`), with the source version in the
rationale. It never replaces an answer given meanwhile.

`stage` is the lifecycle position; `status` is the execution condition
(`pending` / `running` / `completed` / `failed`). They are orthogonal —
e.g. a Run can be `stage=extract, status=running` while the LLM is still
extracting.

When a Run is created it captures two immutable snapshots: `version_id`
(an `ExtractionTemplateVersion` row freezing the entity_types + fields
tree) and `hitl_config_snapshot` (a JSONB copy of the resolved
`reviewer_count` / `consensus_rule` / `arbitrator_id`). Version rows are
immutable, but the *pin* is stage-aware. Template configuration edits open
a draft; when a manager clicks **Publish**
(`POST /projects/{id}/templates/{tid}/republish-version` →
`TemplateVersionService.republish`), the live structure becomes a new active
version, and the publish re-pins runs still in an **editable** stage
(`pending`/`extract`) to the new version so open extraction/QA forms
render the edit. Runs in `consensus`/`finalized` keep the version they
were assessed under — editing the template never affects them.

### 2.1 User-facing vocabulary (do not leak "Run")

"Run" is internal ubiquitous language. It is correct in code, the schema,
the API (`/api/v1/runs/...`), and these docs — but it MUST NOT appear as a
**noun** in user-facing copy or toasts. End users are systematic-review
researchers; "Run" means nothing to them, whereas the tools they already
use (Covidence, DistillerSR) speak of *extraction* and *assessment*.

User-facing vocabulary is context-specific:

| Surface | Say | Not |
| --- | --- | --- |
| Quality-assessment screens | "assessment" | "Run" |
| AI suggestions panel | "AI extraction" | "Run" / "AI runs" |
| Shared (e.g. consensus settings) | phrase around "article" | "Run" |

The **verb** "to run" ("Run AI", "run assessments") is fine — only the
entity *noun* is banned. A copy regression guard
(`frontend/test/copy-run-vocabulary.test.ts`) fails if the plural noun
"Runs" reappears in any copy value. Rationale and the full string-level
change set live in
`docs/superpowers/specs/archive/2026-06-20-governance-sweep/2026-05-30-run-user-facing-vocabulary-design.md`.

### 2.2 Stage (DB) vs user-facing phase

The `extraction_run_stage` values
(`pending` / `extract` / `consensus` / `finalized` / `cancelled`)
are the **internal lifecycle**, NOT the model end users see. The UI presents
**three phases**:

| User-facing phase | DB stage(s) |
| --- | --- |
| **Extract** | `pending`, `extract` |
| **Consensus** | `consensus` |
| **Published** | `finalized` |

`extract` is the single editable stage (ADR-0014 collapsed the former
`proposal` + `review` into it). The AI writes `ai` proposals and humans write
their values **directly as per-user `ReviewerDecision`s** there, for both kinds
(no endpoint writes a human proposal — blind-review write defense); there
is no `proposal → review` auto-advance and no boundary materialization. The
shared RunHeader maps `extract` to a single node labelled **Extraction**
(extraction runs) or **Assessment** (QA runs), presented as one current-stage
chip (`RunHeader.RunStatus`) whose popover holds the 3-node timeline —
Extraction/Assessment → Consensus → Published — plus reviewer/divergence/role
status (design:
`docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-07-02-run-header-declutter-design.md`).
The primary action is one role/phase-aware control (ADR-0015; labels renamed
2026-07-02, semantics unchanged):
**"Finish extraction"** for a reviewer in Extract (sets the advisory
per-reviewer ready flag via `POST /runs/{id}/ready` — it does **not**
advance the run),
**"Start consensus"** for a manager/consensus in Extract (advances
`extract → consensus`; `/advance` refuses everybody else for any step but
opening the form for answers), and **"Publish"** for a
manager/consensus in Consensus
(`POST /runs/{id}/approve-finalize` — publishes every agreed coord then advances,
enabled only when complete and every divergence is resolved). Where nobody else
can answer an article, and nobody else did, the three are one step, **"Finish
and publish"** (`POST /runs/{id}/finish-and-publish`, one transaction through the
same rules; 409 `NOT_ALONE` when it does not apply). Who that is, per article, has one
rule, `ExtractionReviewerReadyService.others_on_runs`: `none` (one step), `left`
(somebody who can no longer answer worked on it, so Start consensus compares their
answers first) or `team`. The run view and the article lists serve it as `others`,
null for whoever may not start consensus: it tells that somebody answered. The
screens turn it into the next step with `nextStepFor`.

No publish drops a previously published value unnoticed: every door to
`finalized` counts the published values with no answer in their place, whether
nobody touched them or they were erased, undone or cleared
(`published_dropped_gate.dropped_published_count`, the twin of
`frontend/lib/runs/unkeptPublished.ts`), and answers 409
`PUBLISHED_VALUES_DROPPED` with the count. `/approve-finalize` and
`/finish-and-publish` go on when the body's `drop_published` names at least that
many; `/advance` has no such field, so it always refuses. The legacy header
`instance.status` finalize path is gone — its `extraction_instances.status` column
and `extraction_instance_status` enum were dropped in HITL Phase 3 (migration
`0030_drop_instance_status`); the run lifecycle lives solely on `extraction_runs`. Design:
`docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-06-21-hitl-lifecycle-alignment-design.md`.

## 3. Database — final schema

All tables live in the `public` schema with RLS enabled. Last
migration that touched `extraction_*`, or the role helpers its policies ask: `0127_two_rules`
(post-squash numbering; the head of the whole schema is the last file of
`backend/alembic/versions/`). Update this line in any PR that adds an
`extraction_*` migration.

Entry identity is enforced by the database: the partial unique index
`uq_extraction_instances_entity_key` holds one `metadata->>'entity_key'` per
`(article_id, entity_type_id, parent_instance_id)` coordinate, roots included
(`NULLS NOT DISTINCT`, keyed rows only). 0090 healed earlier duplicates first
(the oldest holder keeps the key; the others drop it and record the loss in
`entity_key_history`), and `entity_key.resolve_instance` answers a lost
creation race by re-reading the winner.

**AI usage ledger (0091).** `ai_usage_ledger` holds one append-only row per
model call: provider, model, key scope (NULL before credentials resolve),
pass kind (`extract` / `identify` / `verify` / `entailment` / `screen` /
`draft` / `suggest`), prompt version,
prompt and completion tokens (`total_tokens` is a stored generated column),
outcome (`ok` / `failed`) and the provider request id. A project delete
cascades; owner, run, attempt and batch links are `ON DELETE SET NULL`, so
usage outlives the work it metered. The table is backend-only with the 0072
posture: RLS on, a single `deny_all` policy, and every privilege revoked from
`authenticated` and `anon`. Every extraction flow adds its usage to the run's
`results.tokens` (`{prompt, completion, total}`), so it equals the run's `ok`
rows; usage behind a section that failed after answered calls, a degraded
verify, or a flow that rolled back is in the ledger only — the ledger is
authoritative for failed paths.

**API-only work (0081, 0126).** `authenticated` holds nothing on
`extraction_runs`, the ready marks and the extraction history tables
(evidence, reviewer decisions and states, consensus decisions, published
states, proposal records), and no write right on any other `extraction_*`
table but DELETE on `extraction_instances`, for pages opened before 0126 and
managers only by policy. The whole list of what a browser may write, with its
reasons, is `backend/tests/integration/test_browser_rights.py`. The RLS
policies remain the floor. The `refuse_append_only_change` trigger refuses
UPDATE/DELETE on reviewer decisions, consensus decisions and proposal
records for every role but the table owner, so FK cascades and backend
writes keep working.

**One-live-run invariant (0045).** At most ONE non-terminal run (stage in
`pending` / `extract` / `consensus`) exists per `(project_id, article_id,
template_id, kind)` — enforced by the partial unique index
`uq_one_live_extraction_run_per_coord`. "The atomic HITL session for one
(article × project_template × kind)" is therefore a DB guarantee, not
service-layer folklore: a second live run used to silently shadow the first
one's reviewer decisions on session open (the run-orphaning data-loss bug).
Every run creator and reader resolves the coordinate's run through
`CurrentRunResolver` (`app/services/current_run.py`); the ranking is one
ORDER BY in `app/repositories/current_run_repository.py`: live before
finalized before cancelled, newest `created_at`, then `id` descending (runs
written in one transaction share `now()`). The live tier holds at most one
run, so it needs no finer ranking. The **current** run is the top-ranked one,
a cancelled run included (export, agent reads, MCP article status); the
**resolved** run is the current run unless cancelled
(`ExtractionRunStage.resolvable()`: the session, the extraction form, article
progress). The two writers take the `(article, template)` advisory lock:
`open_for_session` reuses the resolved run (a finalized run is shown
read-only) or creates one; `resolve_or_create_extract` (standalone AI
extraction) reuses the live run or creates one, and refuses a run in
consensus with the oracle's `RunWriteError(reason="stage")`. The 0045 heal
cancelled pre-existing duplicate live runs non-destructively (canonical = most
recent human work; shadows flipped to `cancelled`/`failed`, all workflow rows
kept).

### Value envelope & `absent_reason` marker (ADR-0016)

Every workflow value column (`proposed_value`, decision `value`, published
`value`) is a JSONB envelope
`{"value": <typed | null>, "unit"?: <str>, "absent_reason"?: "no_information" | "not_applicable" | "not_evaluated"}`.
The value stays **type-correct** — `null` when absent, never a string sentinel.
A coded `absent_reason` sibling marks a **resolved** "no value, on purpose"
answer (the source is silent / not applicable / not evaluated) and counts as
**filled** for the finalize gate; a bare `{"value": null}` (no marker) stays
**unresolved**. `backend/app/services/value_semantics.py` is the single
emptiness oracle (enum, labels, write-time normalizer), mirrored 1:1 by
`frontend/lib/extraction/valueSemantics.ts` via a shared cross-checked test
vector. All three dispositions are opt-in per field; `no_information` was
universal until `0062_allows_no_information`, so its column defaults `true`
while its two siblings default `false` — an absent key means "the marker was
available". It is turned OFF only where the answer set already encodes the
concept as a value (PROBAST+AI's fifth signaling answer), so one concept
keeps one control. The screens also leave it out of a scale with its own
"Unclear" (`offersNotReported`, the one rule for the AI line, the chip and the
bulk action). People read it as "Not reported" on screen and in the export
(`ABSENT_REASON_LABELS`; `NR` in the publication workbook). Historical in-band disposition strings
(`"No information"`, PROBAST `NI`/`NA`) were rewritten to the marker by
migration `0039_absent_reason_backfill`. Decision record:
[ADR-0016](../adr/0016-typed-absent-reason-marker.md).

**AI proposals** are offered only the codes a field allows (`no_information`,
`not_applicable`; never `not_evaluated`) and write, by the first rule that
applies: an offered `absent_reason` → its marker (an un-offered code is logged,
never written); an in-domain option answer (e.g. `NI`) → the value, whatever the
status; an uncertainty scale (an option coded `Unclear`, any case) answering
`not_found` → its own `Unclear` code, never a marker; any other `not_found` →
the `no_information` marker when allowed, else a bare null; `found` /
`ambiguous` → the value (ADR-0016 Amendment 2026-10).

### Core HITL tables (introduced pre-squash 0010 → 0012; evolving — see migration head above)

| Table | Append-only? | Purpose |
| --- | --- | --- |
| `extraction_template_versions` | No (mutable `is_active`) | Immutable schema snapshot of a project template. Unique `(project_template_id, version)`; partial unique index keeps exactly one `is_active` per template. Run references via `version_id`. Besides the `entity_types` tree, the snapshot carries the template-level `llm_template_instruction` and the QA rules `derived_judgments` / `scope_rules` only when the template declares them non-empty (0085 backfilled the rules into earlier versions). |
| `extraction_hitl_configs` | No | HITL config (reviewer count, consensus rule, arbitrator) scoped to `project` or `template`. Resolution: template > project > system default. Generated `scope_project_id` / `scope_template_id` carry `ON DELETE CASCADE` FKs, so a config goes with its project or template (0086). |
| `extraction_proposal_records` | **Yes** | One row per proposed value for a `(run, instance, field)` triplet. Source: `ai` / `human` / `system`. CHECK: `human` requires `source_user_id`. Append-only of *changes*: `ProposalLanding` (the one writer, `app/services/ai_extraction/landing.py`) re-uses the latest row when an AI value without an attempt is identical to it (an in-place verdict heal aside), so a replayed unchanged value doesn't grow a duplicate. **Attempt-owned AI proposals (0075) follow a different rule**: they carry `extraction_attempt_id` + `generation_snapshot`, a fresh attempt appends even when the value equals an earlier one, and a replay of the same attempt and coordinate returns the existing row without appending evidence (see [Extraction attempts](#extraction-attempts-and-per-call-generation-0075)). |
| `extraction_reviewer_decisions` | **Yes** | One row per reviewer decision: `accept_proposal` / `reject` / `edit`. CHECKs enforce that `accept_proposal` carries a `proposal_record_id` and `edit` carries a `value`. Same idempotent-re-record rule as proposals: an unchanged decision replay (same decision+value+proposal) is a no-op. A reversal or undo appends a new row; earlier rows are never rewritten. `CreateDecisionRequest.expected_current_decision_id` (optional) makes a write conditional: under the run lock, `ExtractionReviewService` compares it with the coordinate's latest decision and refuses a mismatch with `DecisionConflictError` (409 `DECISION_CONFLICT`). `null` says that no answer is expected yet; omitted keeps the unconditional write. A write that equals the stored answer returns that one. |
| `extraction_reviewer_states` | Materialized | Current `decision_id` per `(run, reviewer, instance, field)`. Upserted alongside each decision so reads are O(1). Unique `(run_id, reviewer_id, instance_id, field_id)`. |
| `extraction_consensus_decisions` | **Yes** | Conflict resolution: `select_existing` (arbitrator picks a reviewer decision) or `manual_override` (writes a value directly; rationale optional since `0032_optional_rationale`). CHECK `manual_override_complete` requires only `value` for an override. The newest row per coordinate stands. A client sends the one it showed (`seen_consensus_id`, null for an open question); when another stands, the write answers 409 `CONSENSUS_SETTLED_MEANWHILE` and stores nothing. |
| `extraction_published_states` | Mutable with version | Canonical value per `(run, instance, field)` with optimistic concurrency. Update uses `WHERE version = :expected` so 0 rows = 409 conflict. |
| `extraction_reviewer_ready` | Upsert | Per-`(run, reviewer)` advisory "I'm done extracting" flag (`is_ready`, `marked_ready_at`). Unique `(run_id, reviewer_id)`. Does **not** gate any stage transition; surfaces the "N/M finished" hint. Added `0029` (HITL Phase 2). |

### Extraction attempts and per-call generation (0075)

Migration `0075_extraction_attempts` (down revision `0074_ollama_provider`)
adds one table and two nullable proposal columns. Design:
`docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-09-14-extraction-review-table-workspace-design.md`
§12.

**`extraction_attempts`** (`ExtractionAttempt`,
`backend/app/models/extraction_attempt.py`) holds one row per deliberate AI
extraction request.

| Column | Nullable | Notes |
| --- | --- | --- |
| `id` | No | Primary key. `UNIQUE (id, run_id)` (`uq_extraction_attempt_id_run`) is the target of the proposal composite FK. |
| `request_id` | No | The client `requestId`, unique (`extraction_attempts_request_id_key`). |
| `owner_id` | No | FK `profiles` `ON DELETE RESTRICT`. The member who started the extraction and the only source of runner identity. |
| `project_id`, `article_id`, `template_id` | No | FKs `DEFERRABLE INITIALLY DEFERRED`. |
| `run_id` | No | FK `extraction_runs` `ON DELETE CASCADE`. |
| `request_payload` | No | JSONB. The normalized request (without `request_id`, with the resolved `run_id`) that a replay is compared against. |
| `status` | No | Text, default `pending`. CHECK `ck_extraction_attempts_status`: `pending` / `running` / `completed` / `failed` / `cancelled`. |
| `job_id` | Yes | Queue job id. |
| `engine` | Yes | JSONB `LlmTarget` frozen for this attempt: provider, model, modes, `connection_id`, `deviation`. No credentials; those are resolved per execution. |
| `result`, `error`, `error_code` | Yes | Terminal outcome, replayed on duplicate delivery. |
| `created_at`, `updated_at` | No | `now()` defaults. |

- **No client access.** RLS is enabled and the migration runs `REVOKE ALL ON
  public.extraction_attempts FROM anon, authenticated`. Only the backend reads
  or writes attempts.
- **Immutable scope.** Trigger `trg_extraction_attempt_scope`
  (`check_extraction_attempt_scope()`) refuses an UPDATE of `id`,
  `request_id`, `owner_id`, `project_id`, `article_id`, `template_id` or
  `run_id`, and requires the attempt's project/article/template to match its
  run.
- **Proposal columns.** `extraction_proposal_records` gains
  `extraction_attempt_id UUID NULL` and `generation_snapshot JSONB NULL`;
  legacy rows keep both `NULL`. The composite FK `fk_proposal_attempt_run`
  `(extraction_attempt_id, run_id) → extraction_attempts (id, run_id)` is
  `DEFERRABLE INITIALLY DEFERRED` with no delete action. Deleting an attempt
  that still has proposals therefore fails, while a run delete cascades to both.
  The partial unique index `uq_proposal_attempt_coordinate`
  `(extraction_attempt_id, instance_id, field_id, source) WHERE
  extraction_attempt_id IS NOT NULL` makes one attempt write a coordinate at
  most once. Trigger `trg_attempt_proposal_coordinates` checks that the
  attempt belongs to the proposal's run and that the instance and field belong
  to the attempt's article and template.

**Kickoff and `requestId`.** `POST /api/v1/extraction/sections` (202) is the
only AI extraction entry point of the review workspace. It is section-scoped;
there is **no question-level extraction** action or endpoint.
`SectionExtractionRequest.request_id` (alias `requestId`) is optional. The
browser's job store (`useSectionExtractionJobs.begin`,
`frontend/stores/sectionExtractionJobs.ts`) mints `crypto.randomUUID()` for
every deliberate kickoff. It reuses the previous id and payload only when the
last transport outcome was uncertain.

**The server-side AI kickoff gate.** Every endpoint that queues AI work runs
`api/deps/scope.assert_ai_kickoff` before any work is queued: the section
kickoff reaches it through `assert_kickoff_scope`, which first binds the
request coordinate (project, article, template, run) to the caller. The gate
checks, in order, the reviewer role (403 for a viewer or non-member), then the
engine-credential check (`engine_credentials.assert_engine_ready`, 409 when
no usable credential is configured), so a caller without the role never learns
the project's engine configuration. The batch kickoff (`extraction_batches.py`)
does not call the gate: it runs `ensure_project_reviewer`, then
`ExtractionBatchService.start` (engine check → queue probe → flush-only
create), commits, and only then calls `kick_batch`. The MCP `start_ai_run`
tool reaches the same `start` behind its own `@agent_tool` role check. The
worker re-resolves the engine at execution time; both checks only fail fast.

After the gate, `ExtractionAttemptService.prepare_request` does the following:

1. Uses a server `uuid4()` when the id is absent.
2. Picks the run: a client-sent `run_id` takes precedence; otherwise it reuses
   the run of an attempt the caller already owns, or resolves the live extract
   run (`CurrentRunResolver.resolve_or_create_extract`).
3. Refuses a run outside the `extract` stage: a finalized run answers 409
   `RUN_FINALIZED` (reopen it first), a run in consensus answers 409
   `RUN_BUSY`, and any other invalid stage transition answers 400
   (`InvalidStageTransitionError`).
4. Inserts through `ExtractionAttemptRepository.get_or_create`
   (`ON CONFLICT (request_id) DO NOTHING`).
5. Answers a different owner with 404 and a changed payload with 409
   (`requestId already belongs to a different extraction request`).
6. Commits before any queue IO, so an identical replay returns the original
   attempt and job.

The result:

- **A deliberate kickoff is a new attempt.** A fresh attempt appends proposals
  and evidence even when the values equal earlier ones.
- **A technical replay reuses the attempt.** A transport retry with the same
  `requestId`, a Celery retry or a duplicate delivery returns the existing
  proposal for the same attempt and coordinate, and appends no evidence.

**Worker execution** (`backend/app/worker/tasks/extraction_tasks.py`):

1. A preparation session freezes the attempt's engine (`freeze_attempt_engine`,
   first writer wins) **before** execution ownership.
2. `ExtractionAttemptService.execute_attempt` takes ownership in its own
   session by locking the attempt row (`ExtractionAttemptRepository.lock`,
   `SELECT … FOR NO KEY UPDATE`). A duplicate delivery of the same attempt waits,
   then returns the recorded terminal result or error.
3. Domain writes use a separate session. Retries read the pinned engine
   (`read_attempt_engine`) and re-validate access (`validate_attempt_engine`).

No run-row lock spans an LLM call. Every write against a run — proposal,
reviewer decision, consensus decision, AI landing, attempt kickoff — opens
with `open_run_for_write(db, run_id, expect=<StageSet>, instance_id?, field_id?)`
(`extraction_run_write.py`): `SELECT … FOR UPDATE` refreshed from the locked
row, a stage gate on a named `ExtractionRunStage` set (`live()`, `editable()`,
`reviewing()`, `with_current_values()`, `<stage>.only()`), coordinate coherence
for the (instance, field) pair, one `RunWriteError(reason=missing|stage|entry|coordinate)`,
whose text names no id. `extraction_runs.py` answers an entry that is no longer in the run
with a typed 409 `ENTRY_REMOVED` (the same for an unknown and a foreign id), a question off
the form with 422 and the rest with 400; the
section-extraction kickoff maps a finalized run to 409 `RUN_FINALIZED`
(`RunFinalizedError`), a run in consensus to 409 `RUN_BUSY` (`RunBusyError`)
and every other refusal to 400. The AI-extraction module
(`app/services/ai_extraction/`, interface `AiExtraction.run_from_request`)
commits a worker session before PDF assembly and before every model call.
Every candidate then lands through ONE seam, `ProposalLanding.land(run,
section, instance, candidates, generation)`: one `open_run_for_write` (lock +
stage gate), the post-model recheck of project membership (attempts) and
template exclusions, the singleton's instance, one
`assert_on_coordinates(run, [(instance, field), …])` for every candidate field,
then N rows + evidence and the section's provenance merge. A repeating group's
entry instance is written through the same gate (`ProposalLanding.open_entry`)
before its field call. Independent section attempts therefore interleave. The transition writers in `run_lifecycle_service` lock with the
underlying `load_run_for_update`; their gate is `_ALLOWED_TRANSITIONS` (or, for
finalize and the two reopens, the one source stage they leave), not a stage set.

**Per-call generation snapshots.** Every singleton or repeating-entry LLM call
builds its own snapshot and lands it with that call's proposals
(`ai_extraction.Generation`: engine, snapshot, attempt). Snapshots are never
shared across sibling calls, and a replay never replaces committed facts. The
write-side allowlist (`_SNAPSHOT_KEYS` plus nested `params`, `tokens` and
`prompt_composition` allowlists in `ai_extraction/landing.py`) is applied when
the `Generation` is built, so nothing identity-bearing reaches a row. The engine `provenance`
column stays for compatible consumers; legacy proposals have only that column.

**Privacy boundary.** Proposal JSON never stores credentials,
`ran_by_user_id` or `ran_by_name`. `proposal_generation_read.py` is the single
read boundary, and every reader goes through it:

- `_snapshot` re-applies a typed allowlist. `prompt_composition.article_ref`
  always reads `file_id: null` and `historical_input_available: false`; the
  mutable file id moves to `current_file_id`. There is no document versioning,
  so the original input shows as unavailable.
- `serialize_proposal_generation` adds `ran_by_user_id` / `ran_by_name` to the
  snapshot only from a `ProposalRevealContext`. That context comes from
  `suggestion_reveal_context` (per-run `run_reveals_peers`) or
  `proposal_reveal_context` (already-revealed run ids). The attempt owner and
  profile name are looked up only for revealed runs.
- Readers:
  - suggestions and history: `load_suggestions` and `get_suggestion_history`
    in `extraction_suggestion_read_service.py`
  - run details: `get_run_with_workflow_history` in
    `extraction_run_read_service.py`; run `results` also pass
    `scrub_results_ranby`
  - exports: `exports/ai_proposal_projection.py::proposal_model_used`, which
    uses an empty reveal context; exports carry no identity column

#### Accepted consequence: legacy proposals name no runner

Runner identity now comes only from the attempt owner (spec §12.2: identity
from the attempt owner after reveal; legacy cards invent no runner identity).
Proposals written before 0075 have no attempt. For them, QA and consensus
popovers show no "Run by {name}" header, including the arbitrator reveal, and
generation details show no "Ran by" row. The run row still receives a
per-section `ran_by_user_id` (`merge_provenance_section`, called by
`ProposalLanding.land`) and run reads scrub it
(`scrub_results_ranby`), but proposal runner identity no longer derives from
it: that value is last-write-wins per run, so it was never a truthful
per-proposal attribution. No backfill is planned. When one run holds attempts
by different owners, the popover names each version by its own runner
(compared by `ranByUserId`, falling back to the name). It never names one
runner for the whole run.

#### Review workspace (frontend)

- **Where it applies.** The review table renders only for editable data
  extraction. `ExtractionFullScreen` sets `presentation: 'review-table'` when
  the run kind is `extraction`, the stage is editable and the caller is not a
  `viewer`. QA, consensus, read-only and finalized views keep the default
  presentation.
- **Components** (`frontend/components/extraction/review/`):
  - `ExtractionReviewTable` / `ExtractionReviewRow`: question, value and AI
    proposal columns, in a fixed order with no reordering.
  - `ProposalPreview`, `ProposalDisclosure` and `ProposalCard`: every proposal
    as its own card, with compare and per-source locate.
  - `ReviewQuickActions`: accept (a toggle that reverses an acceptance),
    focus mode (`F`) and undo.
- **Acceptance, reversal and undo.** `useRunValues` is mounted by the
  page, so undo survives question and entry navigation. It records acceptance
  and reversal as typed reviewer decisions. Undo of the latest confirmed local
  decision (possibly on another question) sends
  `expected_current_decision_id`. When the answer changed in another tab, that
  step is dropped and the newer answer shows; only typed text stops saving until
  the person tries again.
- **Article removed as a duplicate** while its form is open, with no work stored: every write and
  Finish answer 409 `ARTICLE_REMOVED_DUPLICATE` (`hold_run_for_work`). The form turns read-only,
  autosave does not retry, and leaving asks nothing (`refusedSave.ts` and `mayAnswer` under
  `lib/runs/`), and shows what was typed as not saved. With work stored it still takes answers
  (ADR 0029), and Finish, consensus and publish answer the same 409. Either way the run view says
  `removed_duplicate` (`DuplicateRepository.removal_of`): the page names the article that stays and
  offers no Finish, consensus, publish, reopen or AI.
- **Focus mode** hides the other sections; the section rail follows the
  current navigation section.
- **Column resize.** The question and value columns resize only when the review
  pane is at least 900 px wide (`fitReviewColumns`, `ExtractionReviewTable`).
  Widths persist per reviewer and template under
  `prumo:extraction-review:{reviewerId}:{templateId}:columns`.
- **"Just updated" highlight** (`useJustUpdatedValue`, `.field-just-updated`): `useRunValues`
  dispatches the coordinates that a re-read changed, for both kinds, and `FieldInput` lights them.
  The review table does not: its editors (`FieldValueEditor`) do not subscribe.

### AI batch runs (0076, 0093)

Migration `0076_extraction_batches` (down revision `0075_extraction_attempts`).
Design: `docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-09-15-ai-batch-runs-design.md`.

- **`extraction_batches`** (`ExtractionBatch`) — a reviewer's AI batch over
  articles of one project tool: `owner_id`, `project_id`, `template_id` (all
  `ON DELETE CASCADE`), `skip_articles_with_ai_suggestions`, `cancelled_at`,
  `stop_code`/`stop_message`. No status column: state (`active` / `finished` /
  `stopped` / `cancelled`, plus `stalled` after 15 min without progress) is
  derived in `extraction_batch_view.derive_batch`.
- **`extraction_batch_items`** (`ExtractionBatchItem`) — one row per article,
  `UNIQUE (batch_id, article_id)`; `status` `queued` / `dispatched` /
  `skipped` / `failed` / `cancelled`, `reason_code`, `attempt_id`
  (`ON DELETE SET NULL`). A dispatched item's outcome is its attempt's.
- **Agent origin (0093, ADR 0021).** `extraction_batches` gains
  `agent_token_id` (FK to `personal_access_tokens`, `ON DELETE SET NULL`),
  `agent_engine` (JSONB, the approved `EngineIdentity`: provider, model, mode, connection,
  endpoint hash and payer) and `agent_plan_digest` (TEXT, the approved plan).
  CHECK `agent_fields_check`: engine and digest are set together, and a token
  never without them. Indexes: unique partial
  `uq_extraction_batches_agent_plan_digest` (one batch per approved plan, so a
  repeated start replays), partial `ix_extraction_batches_agent_token_id`
  (revocation lookup) and partial `ix_extraction_batches_agent_project_created`
  `(project_id, created_at)` (the per-project daily agent cap).
  `ai_usage_ledger` gains `agent_token_id` with the same key and a partial
  index. A batch with a digest is agent-started (`started_by_agent`).
- **Agent stop codes.** Before each advance an agent batch re-checks
  `extraction_batch_agent_guard.agent_stop_reason`, in order:
  `AGENT_TOKEN_INACTIVE` (token revoked, expired or without the `ai_run`
  grant; revocation also stops it in the same transaction),
  `AGENT_RUNS_DISABLED` (the project policy no longer lets the owner start
  agent runs), `ENGINE_RETIRED`, then `AGENT_ENGINE_CHANGED` (engine,
  endpoint or payer differ from the approved identity). Queued items of a
  guard-stopped batch take reason `STOPPED_AGENT_GUARD`; an engine-failure
  stop uses `STOPPED_ENGINE_ERROR`; a cancel uses `CANCELLED`. In-flight
  items always finish. UI batches never run the guard.
- Backend-only: RLS enabled, `anon`/`authenticated` revoked.
- Execution: `advance_extraction_batch` (queue `extractions`) keeps at most 2
  articles in flight, opens the owner's session run
  (`HITLSessionService.open_or_resume`), creates the attempt with request id
  `uuid5(item.id)`, and enqueues `run_section_extraction_task` with
  `link`/`link_error` back to itself. Extraction templates run the full pass
  (`run_id` + `extract_all_sections` → `AIExtractionService._full_pass`); QA runs
  take the top-level pass (`run_id` alone → `_top_level`). An attempt failing with `MISSING_API_KEY`,
  `ENGINE_RETIRED` or `LLM_ENDPOINT_UNAVAILABLE` stops the batch.
- API: `/api/v1/extraction/batches` (`POST`, `GET`, `GET /{id}`,
  `POST /{id}/cancel`, `POST /{id}/resume`); guard `owned_batch`.
- **The per-batch advisory lock is taken on a dedicated connection**, not
  `self.db`. `advance` commits mid-loop (`prepare_request` commits before
  queue IO), and under `worker_session()`'s `NullPool` a commit closes the
  session's connection — which would drop a `pg_advisory_lock` taken on it
  at the very first commit and break the claim/dispatch loop's serialization. Undoing
  this (moving the lock back onto the domain session) reopens the double-claim
  race and can return a pooled connection to the API engine still holding a
  lock nothing releases.
- **`advance_extraction_batch`'s `rate_limit` is cleared after `Task.bind()`**,
  not via the `@celery_app.task(...)` decorator. `Task.bind()` treats a
  decorator `rate_limit=None` as "unset" and fills it from
  `task_default_rate_limit` ("10/m"), so clearing it only after binding is
  what actually removes the cap. Skipping this silently reintroduces a
  10/minute ceiling on advances, which stalls a batch whose completion
  callbacks arrive faster than that.

### Pre-existing tables — evolved

| Table | Notable evolution | Where |
| --- | --- | --- |
| `extraction_templates_global` | + `kind` column, unique `(id, kind)`; + `llm_template_instruction` TEXT NULL (CHECK ≤ 4000 — template-level general AI instruction, seeded per framework); + `instrument` TEXT NOT NULL DEFAULT `'custom'` (CHECK in `charms`, `charms_mm`, `probast`, `probast_ai`, `quadas2`, `custom` — stable instrument code set by the seed; the QA prompt names the instrument from it) | 0011 + 0047 + 0087 |
| `project_extraction_templates` | + `kind`, unique `(id, kind)`; + `llm_template_instruction` TEXT NULL (CHECK ≤ 4000 — copied from the global on clone; snapshot emits the key only when non-NULL); + `config_draft_since` TIMESTAMPTZ NULL (B-4 draft marker — stamped by the `trg_extraction_{entity_types,fields}_mark_draft` AFTER-row triggers on any live config write, cleared only inside `TemplateVersionService.republish`'s locked section, which is now the ONLY writer of a version row. Run creation used to lazily publish a v=1 snapshot from LIVE rows when a template had no active version — publishing a pending draft under the run creator's identity, logged as least-harm. Migration 0004 heals stranded templates and then enforces the invariant with DEFERRED constraint triggers, so that state cannot exist in committed data; the lazy publisher was unreachable and has been deleted rather than guarded); + `instrument` (0087 — copied from the global on clone and converged onto clones by the seed; `custom` for a blank template) | 0011 + 0047 + 0048 + 0087 |
| `extraction_runs` | + `kind`, `version_id` FK, `hitl_config_snapshot`; composite FK `(template_id, kind)` enforces template-run kind coherence; stage enum reconstructed | 0011 + 0014 |
| `extraction_evidence` | + `run_id`, `proposal_record_id`, `reviewer_decision_id`, `consensus_decision_id`. Legacy `target_type`/`target_id` columns dropped in 0017; CHECK now requires the workflow path. Target FKs are `ON DELETE CASCADE` — evidence follows its sole workflow target (0044; SET NULL could never satisfy the CHECK). + `content_version` INTEGER NULL (0089) — the `article_files.content_version` a grounded row's `position` was anchored against, stamped by the AI landing on grounded rows only; NULL = unknown and reads current. A row is **stale** when it is grounded, its `content_version` is not NULL and differs from the file's. A reparse (`DocumentParsingService.parse_article_file`) re-anchors, under the same per-file advisory lock (`evidence_reanchor.lock_file_blocks`) and transaction as the block rewrite, every grounded AI row on the file whose version is NULL or the previous one (`evidence_reanchor.reanchor_file`: exact match, then fuzzy): a match rewrites `position` (the stored `anchor.quote` is kept), `page_number` and `content_version`; a miss leaves the locator alone and stamps a NULL version with the previous one, so it reads stale. `text_content` never changes, and evidence on a human proposal, a reviewer decision or a consensus decision never moves. Partial index `idx_extraction_evidence_article_file_id` (`WHERE article_file_id IS NOT NULL`) serves the per-file read. | 0013 + 0017 + 0044 + 0089 |
| `extraction_entity_types` | **Structure is `parent_entity_type_id` + `cardinality` (0069).** `role`, its ENUM `extraction_entity_role`, the `ck_extraction_entity_types_role_parent` CHECK, the two `uq_..._one_container_per_*` partial unique indexes and the `trg_check_model_section_parent_role` trigger are all dropped: a repeating section is an entry group, a template may hold SEVERAL root groups, and a group may own a group at any depth. Replaced by `ck_extraction_entity_types_noun_on_repeating` (a repeating section always carries `entry_label`) and the deferred `trg_check_section_parent_repeats` (a section may name a parent only if that parent repeats; a section that owns children may not stop repeating). `check_cardinality_one` is dropped with them — B2 retired only the browser call, leaving a SECURITY DEFINER function granted to `authenticated` with no caller. Write RLS manager-gated (B-7): INSERT/UPDATE policies require `is_project_manager` (was member), both with explicit WITH CHECK, plus `template_id IS NULL` — the RLS floor against writing GLOBAL-catalogue sections (cross-tenant prompt injection via cloned `llm_description`; previously only the `template_xor` CHECK stood in the way). SELECT scoped to project members (0058): the policy is `can_read_entity_type(id, auth.uid())` — global-catalogue rows (`project_template_id IS NULL`) stay world-readable because the browser's global-template fallback in `queryEntityTypes` still reads them (the import dialog's section counts come from `GET /api/v1/templates/global`), project-lineage rows require `is_project_member`. It was `USING (true)` with no `TO` clause and a baseline SELECT grant to `anon`, so unauthenticated callers could read every project's sections, fields and authored `llm_description`. Manager DELETE unchanged. Residual: manager JWTs can still write via PostgREST (GRANT survives) — follow-up REVOKE recorded in the 0049 docstring. + `entry_label` TEXT NULL (B-8 entry noun — what reviewers call one entry of a repeating section. Meaningful for **every** `cardinality='many'` section at any depth (unlocked from the container in the entry-group train: the section PATCH, the create request and the portable bundle accept it wherever the section repeats; the AI identification prompt and the run form read it per section, falling back to "entry"). The container keeps its `'model'` default: backfilled `'model'` via a role-only predicate covering BOTH lineages, with the 0048 mark-draft trigger disabled during the backfill; seed stamps `"model"` on the catalogue containers; migration 0026's embedded snapshot SQL intentionally untouched — column post-dates its slot, `llm_template_instruction` precedent). `description` is the section's **AI instruction**: sent with every extraction of the section (`section_extraction` prompt) and, for a repeating section, as the entry-identification instruction (`entry_identification`); the run form never renders it. Editable after creation through the section PATCH (a blank clears it) and offered in every mode of the add-section dialog (entry-group follow-up). | 0049 + 0051 + 0058 0068 stamps the entry noun (`predictor`, `validation`) onto the two seeded global groups that shipped without one; clones are untouched (versioned config). |
| `extraction_fields` | + `allows_not_applicable`, `allows_not_evaluated`, `allows_no_information` opt-in disposition flags (ADR-0016, the third added by 0062 with a `true` server_default because the marker was universal before it; copied into `version.schema_` by the snapshot builder); write RLS manager-gated (B-7): INSERT/UPDATE require `is_project_manager` through the et→pet chain (global lineage never joins), UPDATE gains explicit WITH CHECK; per-section name uniqueness enforced by unique index `uq_extraction_fields_entity_type_name (entity_type_id, name)` — preceded by a deterministic first-free-suffix heal of pre-existing duplicates (both lineages, 0048 trigger left ENABLED so healed templates stamp as real drift; downgrade drops the index only). SELECT scoped to project members (0058) through the SAME predicate as its parent — `can_read_entity_type(entity_type_id, auth.uid())`; a field is visible exactly when its entity type is, expressed once so the two policies cannot drift (several frontend reads select fields by `entity_type_id` alone and rely on the id list being pre-filtered). `template_field_service` remaps a 23505 on this index to the typed duplicate error. Promotion runs the duplicate + hybrid-row audit from the 0050 docstring against prod FIRST. + `is_entity_key` (0059 — the field whose value identifies an entry of a repeating group; at most one per section via the partial unique index `uq_extraction_fields_one_entity_key`; `app/services/entity_key.py` owns the concept and the seeded coordinate list `ENTITY_KEY_FIELDS`). **Identity is versioned config**: the snapshot builder copies the flag into `version.schema_`, the publish diff reports a key move as two SEMANTIC `is_entity_key` changes (never destructive — it strands no recorded value and changes no gate; entries already materialized under the old key simply will not match a re-run), and Discard/Restore-vN round-trip it — the restore writer parks the key like a name (`false` is the park value) and releases every key the baseline does not grant, because the index is partial, immediate, and the update set settles in snapshot order; a section whose baseline holder is name-conflicted keeps the key where the draft put it rather than ending keyless. Era: snapshots published before this shipped lack the key while 0059/0066 stamped it on the live rows, so migration **0067** wrote each field's live flag into every stored snapshot by field id (the 0017 `role` precedent) — no seed-coordinate list in the diff engine, and a key a manager moved by hand between 0059 and 0067 is captured exactly; a field whose live row was already gone stays absent and reads as `false`. The AI re-run gate reads the PINNED flag too: `entity_key.key_field_of` takes the run's pinned entity type (`entity_types_for_version`, live-row fallback only when the pin carries no such section), so a key moved in an unpublished draft gates nothing until Publish re-pins — the 0067 residual is closed. **Every `cardinality='many'` section is an entry group**, at any depth and regardless of `role`: `app/services/ai_extraction` routes it through `extract_into_instances` (identify → `entity_key.resolve_instance` per entry at the `(article, entity_type, parent_instance)` coordinate → extract per entry with the prompt scoped to that entry — and, since the trees train's B1, every section under an entry is scoped to the whole chain of enclosing entries: `ancestry_of` walks `parent_instance_id` through `get_on_run`, and the section, QA and identification prompts name the chain), which is the model pipeline generalized; a keyless group refuses before any LLM call, and the `instances[0]` collapse that never filled repeats 2..N is gone. `RunViewField.is_entity_key` is on the wire so the run form can name the key: the add dialog (`AddEntryDialog`, every `onAddInstance` and the model selector) labels its input with the key field, lists the siblings and blocks an exact duplicate. **Creation itself is server-side** since the trees train's B2: `POST /api/v1/extraction/instances` (`entry_hierarchy_service`, guarded by `owned_template` WITH `kind`, `owned_article`, `owned_section` and `get_in_coordinate`, behind the member + reviewer gate) creates an entry of ANY repeating section — root or nested — stamps `metadata.entity_key`, materializes the section's `cardinality='one'` children in the same transaction, and records the key value as the caller's ReviewerDecision on the key field. A duplicate key at the `(article, entity_type, parent_instance)` coordinate is refused with a typed 409 `ENTRY_KEY_DUPLICATE` instead of being silently renamed. The model-only `POST /api/v1/extraction/models/manual` and the browser-side PostgREST insert are retired. **Re-key** is a reviewer action folded into rename — `PATCH /api/v1/extraction/instances/{id}` (`instance_identity_service`, guarded by `get_in_coordinate` + the reviewer gate) rewrites `label` and/or `metadata.entity_key` and appends `{who, when, from, to}` to `metadata.entity_key_history` (append-only, constitution §IX; `entity_key.rekey_instance`). Merge stays out (identity spec §7). Creating and renaming hold the run lock and are refused with a typed 409 `ENTRIES_CLOSED`, for everybody, unless the article takes answers now (`extraction_run_write.hold_open_for_entries`). **Delete** is server-side too, for one entry or several (trees B7): `DELETE /api/v1/extraction/instances` takes a distinct, non-empty `instanceIds` list behind the same member + reviewer gate; a manager removes any entry, anybody else only one they added and nobody else has answered in while the run is in `extract` (`entry_bulk_delete_service._assert_own_unanswered`, one 403 for every cause, so it does not say what a colleague did). It binds EVERY id to the request coordinate through `get_in_coordinate` before it touches a row, and refuses the whole batch on one unknown or out-of-coordinate id (404, the same answer for both, so it is no existence oracle) or one `cardinality='one'` instance (422). All-or-nothing because an entry cascades to its children, its values and its reviewer decisions: a loop of single deletes that gets halfway leaves audit-bearing tables in a state no undo restores. + `analysis_role` and `measure` (0101 — optional analysis mapping, spec 5.11: `analysis_role` is one of `estimate`, `lower`, `upper`, `se`, `n`, `events`, `cohort`, `model`, `timepoint`, `outcome`, `none` (CHECK `ck_extraction_fields_analysis_role_enum`, vocabulary in `app/schemas/analysis_roles.py`), `measure` is free text of 1 to 80 characters (CHECK `ck_extraction_fields_measure_len`); both nullable, no backfill, no new table, RLS untouched). **Roles are versioned config**: the snapshot builder emits the keys only when set, so existing versions and unmapped templates stay byte-identical, and the diff engine reports a change as SEMANTIC. A role edit therefore takes effect only after republish, and finalized runs keep the version they were assessed under. Analysis reads roles from the ACTIVE version snapshot by field id and never computes a statistic. Template import and rebuild-from-global paths may overwrite or wipe roles. | 0038 + 0049 + 0050 + 0058 + 0059 + 0062 + 0066 + 0067 + 0101 |

### Legacy tables — fully removed

The original 2026-04-27 cut had two transition shims (`ai_suggestions`,
`extracted_values`). Both are gone. Status today:

| Former table | Removed in | Replacement |
| --- | --- | --- |
| `ai_suggestions` | archived pre-squash migration `20260428_0019` | `extraction_proposal_records` (filter `source='ai'`) — `aiSuggestionService` reads here, derives status from the current reviewer_state. |
| `extracted_values` | Migration `0002_drop_extracted_values` | `extraction_reviewer_decisions` for per-user values, `extraction_published_states` for canonical post-consensus values. `ExtractionValueService` (frontend) wraps the read/write path. |
| `suggestion_status` enum | archived pre-squash migration `20260428_0019` | Status derived from reviewer_state's current decision (accept_proposal / edit / reject). |
| `extraction_source` enum | Migration `0002_drop_extracted_values` | `extraction_proposal_source` (ai/human/system) on ProposalRecord. |

### Enums introduced or modified

| Enum | Values | Migration |
| --- | --- | --- |
| `template_kind` | `extraction`, `quality_assessment` | 0011 |
| `hitl_config_scope_kind` | `project`, `template` | 0010 |
| `consensus_rule` | `unanimous`, `majority`, `arbitrator` | 0010 |
| `extraction_proposal_source` | `ai`, `human`, `system` | 0012 |
| `extraction_reviewer_decision` | `accept_proposal`, `reject`, `edit` | 0012 |
| `extraction_consensus_mode` | `select_existing`, `manual_override` | 0012 |
| `extraction_run_stage` (rebuilt) | `pending`, `extract`, `consensus`, `finalized`, `cancelled` | 0014, 0028 |

### RLS — workflow tables (post-0025, reviewer-scoped)

`INSERT` and `UPDATE` use `is_project_reviewer` (`manager` /
`reviewer` / `consensus` roles). `SELECT` on the reviewer-attributable
tables (`extraction_reviewer_decisions`, `extraction_reviewer_states`,
`extraction_proposal_records`) is **self-scoped** since
`0025_reviewer_scoped_select_rls` (the blind-leak fix): a member may
read a row only when (a) they authored it (`reviewer_id` /
`source_user_id` = `auth.uid()`), (b) they are a project
`manager`/`consensus` arbitrator (`is_project_arbitrator` SECURITY
DEFINER helper), or (c) the run is `finalized`. AI/system proposals
stay visible to all members. Non-attributable workflow tables keep
broad `is_project_member` SELECT.

Since `0126_browser_rights` the API is the only door: `authenticated` holds
no right at all on the workflow tables and on `extraction_runs`, and these
policies are the floor under any future grant. Since `0127_two_rules` the role
helpers answer a signed-in person about themselves only.

The policy and the service-layer filter in `extraction_run_read_service`
(the API connects as the owner, which bypasses RLS) MUST still encode the
identical predicate. Before 0025, SELECT gated only on
`is_project_member` and blinding lived in frontend JavaScript — the
exact posture that produced the blind-review leak. Do not reintroduce
it.

**Manager blind-review (ADR 0012) — a deliberate API-stricter-than-RLS
split.** Managers are blind by default and reveal peers per kind. The
policy lives in `projects.settings.managers_see_reviewers`
(`{extraction, quality_assessment}`, both default `false`), read **live**
at request time by `extraction_run_read_service.caller_can_see_peers(
project_id, user_id, kind)`: `consensus` arbitrator → always; `manager` →
the live per-kind setting; everyone else → `false`; any `finalized` run →
all. RLS `0025` is intentionally **unchanged** — a manager stays an
arbitrator and *may* SELECT peer rows at the DB layer, but the API path
withholds them when the toggle is off. This is sound because manager
blindness is a bias-control UX policy, not a confidentiality boundary (a
manager can flip the toggle). The hard boundary — reviewer↔reviewer
blinding — remains enforced identically at **both** layers, so the
identical-predicate rule still holds for the case that matters. The toggle
is written through a focused typed endpoint
(`PUT …/manager-review-visibility`, manager-only) that sets one kind and
preserves the other.

## 4. Conceptual flow

```text
ExtractionTemplateGlobal (kind = extraction | quality_assessment)
  └─ ProjectExtractionTemplate           (per-project clone, customizable)
       └─ ExtractionTemplateVersion      (immutable snapshot, exactly one active)
            ├─ ExtractionEntityType      (cardinality ONE / MANY)
            │    └─ ExtractionField      (typed: text/number/select/multiselect/...)
            │
            └─ Article + ProjectExtractionTemplate
                 ↓ creates
                 ExtractionRun
                   ├─ stage = pending → extract → consensus → finalized
                   ├─ version_id (frozen)
                   ├─ hitl_config_snapshot (frozen)
                   │
                   ├─ ExtractionInstance       (1 per (article × entity_type) for ONE; N for MANY)
                   ├─ ExtractionProposalRecord (append-only, source: ai/human/system)
                   ├─ ExtractionReviewerDecision (append-only)
                   ├─ ExtractionReviewerState  (materialized current decision)
                   ├─ ExtractionConsensusDecision (append-only, when reviewers diverge)
                   ├─ ExtractionPublishedState (canonical, optimistic version)
                   └─ ExtractionEvidence       (polymorphic FK → proposal/decision/consensus)
```

### 4.1 Entity type hierarchy invariants

Structure is `parent_entity_type_id` + `cardinality` (0069): every
`cardinality='many'` section is an entry group, a template may hold several
root groups, and a group may own a group at any depth. The `role` column, its
enum, the container indexes and the role triggers are dropped; the
`extraction_entity_types` row in §3 lists the constraints that replace them.

**Design rule: role-blind and depth-agnostic.** Design every repeating-group
mechanism (nouns, prompt scope, nesting, dialogs, exports, progress) for any
group at any depth: "model" is one noun a group may carry (`entry_label`), and
CHARMS is one seeded template. Key logic off `cardinality`, `is_required` and
whether instances exist, never off entity names such as `prediction_models`
(names are data in seed and migration files only). Prefer deleting model
vocabulary over making it a parameter.

**`sort_order` is display order only.** `TemplateCloneService` topologically
sorts before insertion (Kahn's algorithm with cycle detection), so seeds and
project clones can number `sort_order` locally per parent or globally without
breaking the clone.

### 4.2 LLM prompt module pattern

Prompts that drive LLM calls live in `backend/app/llm/prompts/` — one
module per prompt. Each module exposes:

- `NAME` (str) — a stable identifier used for logging and span tagging.
- `VERSION` (12-char content hash) — auto-bumps whenever the prompt text
  changes; stamped on every Logfire span alongside `NAME` so prompt
  regressions are traceable in production.
- `render(...)` — returns the user prompt string (pure function: no I/O,
  no globals, deterministic given inputs).
- `SYSTEM_PROMPT` constant, or `system_prompt(framework)` where the
  system prompt is parameterised by the calling context.

**Structured output** is enforced by the typed call layer
(`backend/app/llm/extractor.py::extract_structured`). How it travels is
the model's fact: `build_model` pins the provider registry row's
`output_mode` (`native` json_schema for OpenAI and Gemini, `tool` for
Anthropic and Ollama Cloud) into the pydantic-ai model profile, and a custom
host runs on the `capabilities.output_mode` its endpoint probe stored on the
connection (carried by `EngineCredentials`). There
are no `*_RESPONSE_SCHEMA` JSON-schema constants and no tolerant parsers: if the model returns structurally invalid output,
the call layer reasks (up to `DEFAULT_USAGE_LIMITS.request_limit`) and
then raises `AgentRunError`, which fails the run. Callers must catch that
exception.

**Output models** — static schemas (e.g. `EntryIdentificationOutput`, whose `entry_identification` prompt is parameterized by the pinned repeating group — label, entry noun, key field, description — and serves the model container and every other entry group alike) are
defined next to their prompt module. Template-driven schemas whose shape
depends on the active template version are built at runtime by
`backend/app/llm/schema.py::build_output_models`.

**Article-text input (2026-06-24).** The `article_text` passed to each
`render(...)` is no longer raw `pypdf` text truncated at 15k. The extraction
services call `build_prompt_input` (`app/services/extraction_prompt_input.py`),
which always assembles it from the persisted blocks through
`app/llm/assembler.py::assemble_for_model` (a deterministic
`render_blocks_to_markdown(..., block_refs=True)` + IMRaD-aware whole-section
dropping under `LLM_ASSEMBLY_BUDGET_TOKENS`). Every kept block carries its
citation ref followed by a space (`[p3·b12]`, or `[p3·b12–b18]` above a table); the refs are
prompt-only and the stored `content_markdown` the reader shows is unchanged
(ADR-0013 Amendment 2026-10). The assembly event is logged as
`extraction.assembly`. When an article has never been parsed,
`build_prompt_input` runs `PymupdfParser` **once** via `DocumentParsingService`
and persists blocks + `content_markdown` atomically — it is never re-parsed
afterward. The `pypdf` fallback (`pdf_processor.py`, `blocks_from_plain_text`,
the `pypdf` dep) has been **removed**; no unbounded-text path remains.
See ADR-0011 (block input) and ADR-0013 (stored markdown, prompt block refs, deterministic highlight).

Unit tests for the prompt layer live in
`backend/tests/unit/llm/test_prompts.py`.

### 4.3 Project template import (extraction catalogue)

The template catalogue is read through the API, never PostgREST (constitution §VI). The extraction **Import template** dialog lists `GET /api/v1/templates/global?kind=extraction`, any signed-in user, with `entity_types_count` per template. `kind` is required, because `extraction_templates_global` holds both lineages, and `is_global = false` retires a template from the listing for both kinds. A project's own templates, active and inactive, come from `GET /api/v1/projects/{project_id}/templates?kind=`, members only (`require_project_scope`). The Quality-Assessment full screen resolves its `:templateId` against those two lists, so an id from another project resolves as not found. **Do not** insert `project_extraction_templates` from the frontend: a deferred trigger requires every project template to have an **active** `extraction_template_versions` row at commit time, so creation stays in the API layer.

| Step | What happens |
| ------ | ---------------- |
| **UI** | Calls `POST /api/v1/projects/{project_id}/templates/clone` with `global_template_id` and `kind=extraction` (JWT via `apiClient`), for a template picked from the catalogue listing above. |
| **Service** | `template_versioning.clone_template` is **idempotent** on `(project_id, global_template_id)`: first call creates the project row, `extraction_entity_types`, `extraction_fields`, and exactly one active version; later calls return the existing clone and current counts. |
| **Heal** | Drift is measured against the **active version snapshot**, never the global template. Zero-state clones (empty live structure) rebuild from the global — **except** when the live `llm_template_instruction` differs from the one pinned in the active version, which raises `PendingConfigDraftError` (409). The rebuild resets structure but never that column, and `republish` snapshots it live, so healing would publish prompt text nobody approved — and session-open reaches this branch as any project **member**. `fail_if_pending_draft` cannot guard it: the rebuild's own inserts stamp the marker (0048, `COALESCE` with no `IS NULL` predicate), so the flag would refuse every heal; the marker alone would refuse the documented delete-everything factory recovery, whose marker is a trigger byproduct. Exit = Publish, then re-import. Non-empty drift (e.g. an edit whose republish call was lost) **self-heals by publishing the live structure** as a new version (`TemplateVersionService.republish`) — never wipe-and-rebuild: with user-editable templates a count mismatch is indistinguishable from a deliberate edit, and the historical wipe destroyed customizations. Factory recovery = delete the template and re-import. |

**File import/export (2026-08-23).** The same dialog (now "Switch template")
also lists the project's own templates — active and inactive — with *Switch
to* (`PATCH …/templates/{id}`, which since this slice deactivates the
extraction sibling first) and *Delete* (`DELETE …/templates/{id}`: guards run
under `SELECT … FOR UPDATE` — 409 `TEMPLATE_ACTIVE` / `TEMPLATE_IN_USE`, else
DB cascade, which since 0086 includes the template-scoped `extraction_hitl_configs` row; the locked
pre-check is load-bearing because `extraction_runs` also carries a composite
CASCADE FK to the template). `GET …/templates/{id}/export` serializes the
**live** structure as a `prumo-template@1` document (`app/schemas/
template_portable.py`: nested, UUID-free, `role` derived from nesting + a
`group` flag); `POST …/templates/import` creates a **new** active template
from one and publishes v1 through `republish`. Design:
`docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-08-23-template-portable-import-export-design.md`.

**Create from scratch (2026-08-23).** `POST …/templates` (manager-gated,
`template_create_service.create_blank_template`) is the third creation path
and the one with no source: it inserts the row with **one section and no
question** and publishes v1, so the manager lands in the configuration editor,
on a published — not permanently draft — template, at its first question. It is the same tail as the
file import (deactivate the extraction sibling via
`deactivate_sibling_extraction_templates`, then `republish`), minus the
document parse and tree build. This is the path that replaced a direct
frontend insert, which could not satisfy either invariant above: it commits
alone (so the deferred trigger fires with no active version) and it cannot
deactivate the incumbent (so the partial unique index refuses it).

Configuration flows for QA tools may call the same clone endpoint before sessions; session lifecycle for QA vs extraction is in §5.

**Production timeouts** — The SPA (e.g. on Vercel) calls the API host directly (`VITE_API_URL`). Slow clones are usually capped by **Gunicorn’s worker timeout** (defaults to **30s** if not raised): the master kills the worker while SQLAlchemy is still working, and the browser sees a timeout or connection reset. Set Gunicorn `-t` to at least the clone request budget (the production Dockerfile uses **120s** (`-t 120`)); the import client uses the same **120s** `fetch` budget.

**Performance (clone service)** — Prefer **set-based reads** and **minimal round-trips**: load all global fields for the template’s entity types in **one** `IN (...)` query instead of per–entity-type queries; combine structure **counts** into a **single** SQL statement; after a heal insert, derive counts from the in-memory tree instead of re-querying. Deeper wins later would be a DB-side `INSERT … SELECT` clone (one statement), traded off against migration and trigger complexity.

## 5. Quality-Assessment specifics

QA reuses every primitive — there are no QA-specific tables. PROBAST and
QUADAS-2 are seeded as `extraction_templates_global` rows with
`kind='quality_assessment'` (`backend/app/seed.py:seed_probast` and
`seed_quadas2`). Their structure:

- **Domain** = an `EntityType` (Participants, Predictors, Outcome,
  Analysis, Overall), all `cardinality='one'`.
- **Signaling question** = a `Field` of type `select` that stores the codes
  `Y`/`PY`/`PN`/`N` (PROBAST; the historical `NI`/`NA` options are now coded
  dispositions — `no_information` is universal and `not_applicable` is the
  per-field opt-in flag, ADR-0016) or `Y`/`N`/`Unclear` (QUADAS-2). The option
  labels are the instrument's words ("Yes", "Probably yes", …), declared once in
  `backend/app/seed_answers.py`; scoring reads the code only. The seed spells out
  the labels of an older catalogue (`seed_instrument.converge_signaling_labels`),
  never those of a project's own copy.
- **Risk of Bias / Applicability concerns** = two summary `select`
  fields per domain, `allowed_values=['Low','High','Unclear']`. Manual for
  these two; PROBAST+AI derives them (below).
- **Overall** = a special domain (`cardinality='one'`) with
  `overall_risk_of_bias` + `overall_applicability` summary fields.
  The recorded `overall_risk_of_bias` is the only overall of the Appraisal sheet,
  the quality summary and its figure; a worst-case `Overall` is worked out only for
  a tool that does not ask the question.

Both flows open a session through the unified
`POST /api/v1/hitl/sessions` endpoint:

- `kind=quality_assessment` with `global_template_id` → the backend
  clones the global PROBAST/QUADAS-2 template into the project
  (idempotent), ensures one instance per top-level domain for the
  article, and parks a Run in `extract`.
- `kind=extraction` with `project_template_id` → no clone, just opens
  or resumes a Run on the existing project template.

That is for whoever can review. A viewer opens the same address and creates
nothing: 200 with the run that stands, or a typed 404 `RUN_NOT_STARTED` while
nobody has started the article (`HITLSessionService.read_existing`).
For everybody, an article that is not in the project answers 404
`ARTICLE_NOT_IN_PROJECT`.

Every field change becomes a per-user `edit` `ReviewerDecision`, as in
extraction. As of 2026-07-09 (ADR-0018) QA mirrors the extraction stage
flow instead of a one-shot publish: reviewers signal readiness ("Finish
assessment"), an **arbitrator** opens consensus (`extract → consensus`, which
materializes reviewer decisions), resolves any divergence in the consensus
panel, and **Publish** publishes every agreed value then advances to
`finalized`. Resolving/publishing consensus (`POST /runs/{id}/consensus`) and
flipping a run to `finalized` (via `approve-finalize` or `advance`) are
arbitrator-only for **both** kinds; the earlier reviewer-level, single-click QA
"Publish assessment" is retired.

### PROBAST+AI — the third QA global

PROBAST+AI is a third `kind='quality_assessment'` catalogue row, seeded from
its own modules (`backend/app/seed_probast_ai.py` +
`backend/app/seed_probast_ai_data.py`, split off because `app.seed` sits at
its file-size ratchet cap). The seeder **converges unconditionally on every
boot**: the row is UPDATEd in place and its entity types replaced under
deterministic ids, never gated on a version compare — so a corrected spec
reaches a database that already has the row (the one skip is a loud safety
valve when recorded work references the catalogue's own entity types).
`version` is decorative display metadata, never a gate. Its signaling
questions answer Y/PY/PN/N/NI, so `allows_no_information` is off per field —
the answer set already encodes the concept, and one concept keeps one control.
The Step-2 study-type classifier is the single field that keeps the marker:
none of its three options means "the article does not say".

`project_extraction_templates.schema` (JSONB, `schema_` on the model) is a
live contract, not decoration. It carries two sibling keys:

- **`derived_judgments`** — the rollup spec. Each domain judgment gets a
  derived DEFAULT (`signaling_worst`) that the assessor may override, and the
  Step-4 overall values are computed (`worst_domain`) and never entered.
  Overriding a default with an empty rationale blocks finalize — see the
  third gate under **ConsensusRule** in §6.
- **`scope_rules`** — which sections each Step-2 study-type classification
  takes out of play, retiring the earlier `dev_`/`eval_` name-prefix
  convention.

Both are read **live** off the project template by every consumer — the
AI-path guard (`app/services/llm_field_filter.py`, `derived_judgments` only:
the model is asked about every section whatever the study type), progress
(`frontend/lib/qa/scopedProgress.ts` via `studyTypeScope`), export parity
(`app/services/extraction_export_service.py`) and the finalize backstop
(`app/services/qa_divergence_gate.py`) — while the entity-types tree those
same consumers walk comes from the run's FROZEN `version_id`. That
live-vs-frozen split is the non-obvious invariant to preserve here.

In the export, that parity is applied **once**, on the resolved
`value_map`, in `resolve_layout` before any sheet builder reads it
(`mark_out_of_scope_values`, `app/services/exports/extraction_scope_marking.py`): an out-of-scope coordinate is stamped with
the same `"Not applicable"` label the run view renders, so the matrix, the
per-section tidy tables and the appraisal summary inherit it without any
builder receiving the schema. The classifier's own section is never
stamped — the appraisal re-reads the map, and a stamped classifier would
answer "Not applicable" to "which sections are out of scope?".

### QA / Data-extraction code reuse boundary

Both flows share the **field-level primitives** but diverge above that:

| Layer | Shared? | Where |
| --- | --- | --- |
| `FieldInput` (typed input per field) | ✅ Yes | `frontend/components/extraction/FieldInput.tsx`. Consumed by `QASectionAccordion` (QA) and by `SectionAccordion` in its default presentation (read-only extraction). Editable data extraction renders `ExtractionReviewTable` with `FieldValueEditor` instead (see [Review workspace](#review-workspace-frontend)). |
| `RunScreenShell` (split workspace + run header + consensus table + reopen) | ✅ Yes | `frontend/components/runs/RunScreenShell.tsx`, fed by `useRunLifecycleScreen`; both full-screen pages render it. |
| `ExtractionValueService` (find the latest finalized run) | ✅ Yes | `frontend/services/extractionValueService.ts`. Reopen detection only; values are read and written through the run endpoints (`extractionRunService`, `useRunValues`). Peer values are never read here — the bespoke `loadValuesForOthers` dual-read was removed (ADR 0012). |
| `RunReviewerComparison` (server-blinded reviewer compare view) | ✅ Yes | `frontend/components/runs/RunReviewerComparison.tsx`. Both screens render it for the manager/consensus compare surface, fed by `reviewerSummary.decisionsByCoord` (from `/runs/{id}/view`) — no direct Supabase read, blind callers get no peer columns. Gated by `useComparisonPermissions(projectId, userId, kind)`. |
| `useProjectQATemplate` / `useHITLProjectTemplates` | ❌ Distinct | QA needs `kind='quality_assessment'` filter; extraction operates on project clones. |
| Form panel structure | ❌ Distinct | Extraction supports multi-instance (`cardinality='many'`) + AI suggestions panel; QA is 1:1 per domain. Both now carry a per-kind assess/extract↔compare view-mode toggle that swaps in the shared `RunReviewerComparison`. Trying to unify the rest creates over-engineering. |
| `HITLExportDialog` (.xlsx export: mode, output shape, template picker) | ✅ Yes | `frontend/components/hitl/HITLExportDialog.tsx`, mounted by `ExtractionInterface` and `QualityAssessmentInterface` through each table's `toolbarActions` slot. One template = no picker, so the extraction surface is unchanged; QA passes every enabled tool, active one first. Single-user mode is single-tool — reviewer eligibility is per template. |
| Header actions | ❌ Distinct | Each kind passes its own actions to the shared `RunHeader`. Both expose the compare view-mode toggle (shown only when the caller may see peers). |

**Rule of thumb:** if you're adding behaviour that touches a *single field*
(rendering, validation, evidence), put it in the shared primitive
(`FieldInput` or the value service). If it touches *flow* (multi-instance,
publish, AI), keep it in the page-specific component.

## 6. Glossary

### Modeling primitives

- **Template** — Canonical structure defining what to extract or assess.
  Lives in `extraction_templates_global` (shared catalogue, e.g. CHARMS,
  PROBAST, PROBAST+AI, QUADAS-2) or `project_extraction_templates` (clone
  per project, customizable).
- **TemplateVersion** — Immutable snapshot of an `entity_types` + `fields`
  tree at a point in time. Every Run references a version, so editing the
  template never mutates past assessments.
- **EntityType** — In extraction, a "section" (e.g. *Outcome*); in QA, a
  *domain* (e.g. PROBAST *Participants*). `cardinality` is `one`
  (single instance per article) or `many`.
- **Field** — Typed variable inside an entity_type
  (`text/number/date/select/multiselect/boolean`), with
  `allowed_values`, `validation_schema`, `llm_description`.
- **Instance** — Concrete realization of an entity_type for one article.
  PROBAST *Participants* → 1 instance/article; CHARMS *Prediction Models*
  → N instances/article.
- **kind** — `extraction` vs `quality_assessment`. Discriminator on
  `Template` and `Run`. Coherence enforced via composite FK `Run
  (template_id, kind) → Template (id, kind)` plus unique `(id, kind)`.

### HITL lifecycle

- **Consensus surface** — The resolve-mode compare table
  (`RunReviewerComparison` inside `ConsensusResolutionPanel`) rendered by
  both run screens during the consensus stage; adopt-or-override per
  coordinate. The earlier `ConsensusPanel` card list was deleted in #483.
- **Run** — *Atomic unit of HITL work* (see §2).
- **stage / status** — orthogonal axes (see §2).
- **ProposalRecord** — Append-only proposed value. `source=human`
  requires `source_user_id`.
- **ReviewerDecision** — Append-only per-reviewer decision:
  `accept_proposal` (with `proposal_record_id`), `reject`, or `edit`
  (with `value`).
- **ReviewerState** — Materialized snapshot pointing at the latest
  `ReviewerDecision` per `(run, reviewer, instance, field)`. Upserted
  alongside every new decision.
- **ConsensusDecision** — Append-only resolution when reviewers diverge.
  `select_existing` (arbitrator picks a reviewer decision) or
  `manual_override` (writes a value directly; rationale optional).
- **PublishedState** — Canonical published value per `(run, instance,
  field)`, with an integer `version` for optimistic concurrency.
- **Evidence** — Polymorphic — points at a PDF (article_file_id, page,
  position, text_content) and at exactly one of
  `proposal_record_id`/`reviewer_decision_id`/`consensus_decision_id`.
- **Extraction attempt** — One deliberate AI section extraction
  (`extraction_attempts`, 0075), keyed by the client `requestId`. It owns its
  proposals, its frozen engine and the runner identity (its `owner_id`). A
  technical replay reuses it; a new kickoff creates a new one.
- **Generation snapshot** — The immutable, identity-free facts of one LLM call
  (engine, prompt version and composition, params, tokens, modes), stored on
  each proposal that call produced. Legacy proposals have none and show
  generation details as unavailable.

### Configuration

- **HitlConfig** — Reviewer count + consensus rule + optional arbitrator,
  scoped to a project or a template. Resolution: template > project >
  system default (1 reviewer, unanimous).
- **HitlConfigSnapshot** — JSONB copy of the resolved HitlConfig at Run
  creation time, stored on the Run. Guarantees that "what config was in
  effect when this decision was made?" is always answerable.
- **ConsensusRule** — `unanimous` / `majority` / `arbitrator`. Stored/frozen
  per-run config (display + CRUD only); the backend finalize path does **not**
  read it. Finalize gates are (1) `consensus_count > 0` (`EmptyFinalizeError`),
  (2) the extraction-only required-field completeness gate (ADR-0009), and (3)
  the derived-judgment rationale backstop (`DivergenceRationaleError`, via
  `qa_divergence_gate.divergence_rationale_failure`) — see
  `run_lifecycle_service.py`; all three answer 400. (1) and (2) are no longer a
  dead-end: `approve_and_finalize` (ADR-0015) publishes every agreed coord then
  advances in one transaction, so a complete run always satisfies them. (3) is
  not auto-satisfiable — it reads the run's PUBLISHED states against the
  template's `derived_judgments` spec and refuses a judgment that overrides its
  derived default with an empty rationale, so "Publish" can still
  refuse an otherwise-complete run until a manager records the rationale in
  Resolve divergence. It is data-driven and kind-neutral: a template declaring
  no `derived_judgments` exits on the first lookup, so it is inert for
  extraction. `majority` has no vote math; `arbitrator_id` is consumed only for
  unblinding visibility.
- **ReviewerReady** — advisory per-`(run, reviewer)` "I'm done extracting" flag
  (`extraction_reviewer_ready`, ADR-0015). Toggled via `POST /runs/{id}/ready`
  (membership + reviewer-role gated); does **not** gate any transition. The run
  view exposes an `N/M finished` hint. M is whom the run waits for
  (`extraction_reviewer_ready_service.expected_on_run`): the members whose role
  is to review, and a manager or consensus member once they answered or finished
  in the run; with no reviewer in the project, the managers. N is how many of
  them finished. That a manager did is told only to them and to an unblinded
  caller. How many of the same people answered (`answered_count`) is null for a
  blinded caller. `articles_ready_to_compare` applies the same rule to a
  worklist, for whoever may start consensus, and leaves out an article they have
  to themselves (`others` is `none`): there is nothing to compare.
  WHO marked ready is peer-attributable participation metadata (ADR-0012): the
  API scrubs `reviewers_ready` to the caller's own entry unless the caller is
  unblinded (`peers_revealed`). Single home of the scrub:
  `ExtractionReviewerReadyService.ready_summary`. `GET /runs/{id}/reviewers`
  names only the caller until the run reveals peers to them. The RLS SELECT
  (`0041`, superseding 0029's member-wide read) self-scopes with the 0025
  carve-outs (own row OR arbitrator OR finalized), so both read paths encode
  the reviewer↔reviewer boundary in lockstep.
- **managers_see_reviewers** — Per-kind manager blind-review policy on
  `projects.settings` (`{extraction, quality_assessment}`, both default
  `false` = managers blind). Read **live** by the API read path
  (`caller_can_see_peers`), not snapshotted onto the run. See §3 and ADR
  0012. **Consensus auto-reveal (ADR-0015):** independently of this toggle, an
  arbitrator (manager/consensus) is unblinded once the run reaches `consensus`
  (run-scoped, mirroring the `finalized` auto-unblind) — no toggle write; plain
  reviewers stay blind. The run payload's `peers_revealed` echoes the effective
  unblind.

### Legacy (fully removed)

- **AISuggestion** — Old AI-suggestion table; status was mutated by
  accept/reject. Replaced by `ProposalRecord` (source=ai). Removed in
  archived pre-squash migration `20260428_0019`.
- **ExtractedValue** — Old per-user value store. Replaced by
  `ReviewerDecision` (per-user, with run stage `extract` required) for
  in-flight values, and `PublishedState` for canonical post-consensus
  values. Removed in migration `0002_drop_extracted_values`.

  The frontend writes through `extractionRunService`
  (`frontend/services/extractionRunService.ts`:
  `appendReviewerDecision`); `ExtractionValueService` keeps only the
  `findLatestFinalizedRun` read.

  **Stage advance (extraction).** For `kind=extraction`, `EXTRACT` is the single
  editable stage (ADR-0014): `HITLSessionService.open_or_resume` parks the run
  there, the AI writes its `ai` proposals, and humans write their values
  **directly as per-user `ReviewerDecision`s** via `/decisions` (no endpoint
  writes a human proposal — blind-review write defense). The collaborative surface — per-reviewer decisions, the "X/N
  reviewers" counter, the "0% until you accept" progress — therefore exists live
  in `EXTRACT`; there is **no** `proposal → review` auto-advance and **no**
  boundary materialization (both removed in ADR-0014, which superseded ADR-0010).
  AI proposals remain suggestions to accept. A manager/consensus advances
  `EXTRACT → CONSENSUS` explicitly via **"Start consensus"** (ADR-0015; label
  renamed 2026-07-02); reviewers signal completion with the advisory
  **"Finish extraction"** flag (which does not advance).
  `CONSENSUS → FINALIZED` is the one-action **"Publish"**
  (`approve_and_finalize`: publish every agreed coord, then advance). "Run AI" is
  disabled once a run leaves `EXTRACT`.

## 7. References

- **Original design spec (immutable):**
  `docs/superpowers/specs/archive/2026-06-20-governance-sweep/2026-04-27-extraction-hitl-and-qa-design.md`
- **Execution plans (archived):**
  `docs/superpowers/plans/archive/2026-04-27-hitl-unification/`
- **Seeds:** `backend/app/seed.py` (`seed_probast`, `seed_quadas2`) and
  `backend/app/seed_probast_ai.py` + `backend/app/seed_probast_ai_data.py`
  (PROBAST+AI — own modules, see §5)
- **Reusable services:**
  - `app/services/run_lifecycle_service.py` — Run create + advance_stage
    with precondition matrix; pins the template's active version.
  - `app/services/ai_extraction/` — AI extraction: `AiExtraction.run_from_request`
    in, every candidate landed through `ProposalLanding` (one lock, stage gate
    and coordinate bind; append-only rows with the ADR-0019 source refusal).
    The model call is the `app.llm.extractor.StructuredCall` seam;
    `tests/fakes/recorded_llm.py` is its test adapter.
  - `app/services/extraction_attempt_service.py` — `prepare_request`
    (`requestId` insert-or-replay) and `execute_attempt` (attempt-row
    ownership, terminal replay) for AI section extraction.
  - `app/services/proposal_generation_read.py` — the single safe
    serialization boundary for proposal generation snapshots and
    reveal-gated runner identity (suggestions, history, run details, exports).
  - `app/services/extraction_review_service.py` — reviewer decisions
    (the per-user value store now flows through here).
  - `app/services/extraction_consensus_service.py` — consensus resolution
    and PublishedState materialization (with optimistic concurrency).
  - `app/services/template_clone_service.py` — kind-parametrized
    global → project structure copy. Validates the global template's
    `kind` matches what the caller asked for. Structure only: it never
    publishes and never imports `template_versioning`.
  - `app/services/qa_divergence_gate.py` — the finalize-time derived-judgment
    rationale rule; a rule module (pure `divergences_without_rationale` plus
    its async loader), not a service class like the others in this list. Its
    `_rationale_is_empty` deliberately mirrors the client's `rationaleIsEmpty`
    rather than `value_semantics.is_value_filled`, so the backstop is never
    stricter than the form that fed it.
  - `app/services/template_versioning/` — the draft/published boundary;
    its `__init__` is the whole public API, the `_`-modules are private
    (`tests/unit/test_template_versioning_boundary.py`). `clone_template`
    (idempotent on `(project_id, global_template_id)`) publishes what the
    clone service copied; `TemplateVersionService.republish` freezes the
    live structure into a new active `ExtractionTemplateVersion` (v+1;
    prior rows untouched) and re-pins `pending`/`extract` runs to it —
    surface for `POST /projects/{id}/templates/{tid}/republish-version`.
    Plus `discard_draft`, `restore_version` and the read models
    (config status/diff, active version tree, version history).
  - `app/services/hitl_session_service.py` — one-shot HITL setup for
    both kinds: clones (QA only) + seeds top-level instances + opens
    or resumes a Run + advances to EXTRACT. Surface for
    `POST /api/v1/hitl/sessions`.
- **Frontend services:**
  - `frontend/services/extractionValueService.ts` — finds the latest
    finalized run, for reopen detection only.
  - `frontend/services/aiSuggestionService.ts` — AI proposals shaped
    as the `AISuggestion` view, read-only. Accepting, rejecting and typing are
    decisions written by `frontend/hooks/runs/useRunValues.ts`.
- **Frontend hooks:** `frontend/hooks/runs/` (run-scoped TanStack Query
  hooks), `frontend/hooks/qa/` (QA-specific orchestration).
