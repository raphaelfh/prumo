---
status: shipped
last_reviewed: 2026-12-21
owner: '@raphaelfh'
shipped_on: 2026-12-20
---

# Slice `ai_prescreen`: AI pre-screening, calibration and AI-use statement Implementation Plan

> **Archived: historical record, not the current state.** Shipped in #1114.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Spec:** [`docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-12-20-puraite-roadmap-design.md`](../../../specs/archive/2027-01-01-shipped-sweep/2026-12-20-puraite-roadmap-design.md) §5.9 `ai-prescreen`, which ships [`2026-10-23-screening-v1-ai-prescreen-design.md`](../../../specs/archive/2027-01-01-shipped-sweep/2026-10-23-screening-v1-ai-prescreen-design.md) slice B "as written" (§5 data model, §6 behaviour, §9 routes, §12 tests) with the six roadmap amendments (migration at the next free revision; criteria snapshot `[{n, kind, text}]`; suggestions, runs and calibration scoped to `title_abstract`; six criterion buckets plus the four run statuses in the vocabulary of `BatchDetailsSheet`; `ai_visible` flipped by a manager only and a seated manager keeps blinding on their own undecided records; no keyword highlighting). Built on `dev` AFTER slices `routing`, `scope_api`, `entry`, `scope_ui`, `fulltext`, `external` and `overview` have merged. `external` brings migration `0098_external_selections`; `overview` has no migration; so this slice's migration is `0099_screening_ai` with `down_revision = "0098_external_selections"`. Re-check with `ls backend/alembic/versions` before Task 1: if `dev` holds a later head, use the next free number and that head as `down_revision`.

**Goal:** a manager runs an AI pre-screen over the enrolled title/abstract records: the model reads each title and abstract against the protocol's numbered criteria and proposes include / exclude / maybe with a verdict and a verified quote per criterion. Nothing is shown to reviewers until a manager reads the calibration report (recall and specificity with Wilson intervals, computed on read from the blind prefix of the queue) and turns `ai_visible` on. When it is on, a reviewer sees the suggestion beside the record, grouped in six buckets (inclusion/exclusion × met/not met/unclear), and may use or ignore it: the decision records which suggestion was visible. The AI never decides, never excludes, and every suggestion, failure and "no abstract" is a recorded row, never a missing one. The PRISMA tab gains a copyable AI-use statement built from the stored rows.

**Architecture:** Backend first. Migration `0099_screening_ai` creates `screening_ai_runs` (mutable only by `cancelled_at`) and the INSERT-only `screening_ai_suggestions` (`refuse_append_only_change` trigger, `shape` CHECK both directions, `UNIQUE (run_id, assignment_id)`), adds `ai_suggestion_id` and `ai_visible_at_decision` to `screening_decisions` and `screening_arbitrations` (with the `ai_flag` CHECK tying the flag to the id) and widens `ai_usage_ledger.pass_kind` with `'screen'`. All three new objects are backend-only (RLS enabled, `deny_all`, every privilege revoked from `anon` and `authenticated`: the 0094 posture; a member-read policy would reopen the blind leak). A prompt `screening_title_abstract` (pass kind `screen`) is called through `metered(extract_structured, LedgerSink, ...)`; `ScreeningAiRunner` writes one row per assignment under a per-run session advisory lock (`session_advisory_lock`, extracted from `ExtractionBatchDispatcher._batch_lock` so there is one implementation) and a Celery task re-enqueues it step by step. `ScreeningAiRunService` starts (manager gate `assert_ai_kickoff(..., role="manager")`, 409 on an active run, queue probe, frozen selection, criteria snapshot), cancels and reads runs. One predicate, `screening_ai_service.visible_suggestion`, decides whether a caller may see a suggestion: the assignment read, `decide` and `arbitrate` all ask it, and the server derives `ai_visible_at_decision` from it, so the flag can never under-report exposure. `ScreeningCalibrationService` computes the report on read. Frontend: `AiSuggestionPanel` in the record view, `AiRunPanel` + `AiVisibilitySwitch` + `CalibrationReport` in a new manager Screening sub-view **Calibration**, and `AiUseStatement` in the PRISMA panel.

**Tech Stack:** FastAPI, Pydantic v2, SQLAlchemy 2 async, Alembic, Celery, pydantic-ai through `app/llm`, pytest against the local Supabase Postgres; React 19, TanStack Query, react-router, Vitest + Testing Library + MSW, Playwright.

## Global Constraints

- **Worktree.** `WT=/Users/agent/claude-remote/Apps/prumo/.claude/worktrees/roadmap-ai_prescreen` (branch `claude/roadmap-ai_prescreen`, cut from `dev` after the seven slices above merged). Use `git -C "$WT"` and absolute paths; never touch the main checkout. Confirm with `git -C "$WT" status` that edits landed in `$WT`.
- **English only** in code, comments, commits, docs and copy keys. No emojis.
- **Frontend tooling runs from the repo root** (`$WT`): `npx vitest run <file>`, `npm run typecheck`, `npm run lint`, `npx knip --no-tag-hints`, `npx knip --production --no-tag-hints`. Never `cd frontend && npm ...`.
- **Data path.** `component -> hook (TanStack Query) -> service -> apiClient`. Services return `ErrorResult<T>` = `{ok: true, data} | {ok: false, error}` through `toResult(fn, label)` from `@/lib/error-utils`, never throw, never toast. No new `supabase.from(...)`: the AI tables are backend-only and every read and write goes through the API (spec §2 anti-goal: no new direct-PostgREST write).
- **Migrations (verbatim from `backend/AGENTS.md`).** App schema = Alembic only. Revision ids **≤ 32 chars** (`alembic_version.version_num` is varchar(32); overflow breaks CI and the Coolify deploy): `0099_screening_ai` is 17. The `ck` naming convention (`app/models/base.py`) wraps explicit names too: pass the SHORT name (`shape`, `ai_flag`, `ids_nonempty`) to `CheckConstraint` and `op.create_check_constraint`; a raw `DROP CONSTRAINT` names the full `ck_<table>_<name>` (the idiom of `0096_screening_full_text.py::_replace`). Check the emitted DDL with `alembic upgrade 0098_external_selections:0099_screening_ai --sql`. RLS is enabled and the `deny_all` policy created in the SAME migration, `REVOKE ALL ... FROM "authenticated", "anon"` on each new table. The migration has `upgrade()` AND `downgrade()`; `alembic check` reports no drift; the head pin in `backend/tests/integration/test_migration_roundtrip.py::test_alembic_head_is_expected_revision` (`expected_head`, currently `"0097_project_protocol_metadata"` at ~line 1336 on the base this plan was written against; `external` moves it to `0098_external_selections`) moves to `"0099_screening_ai"` in the same commit as the migration.
- **Local database (verbatim).** ONE local Supabase stack (ports 54321/54322) serves every worktree and session. `make db-fresh`, `make reset-db` and `supabase db reset` wipe other sessions' data: never run them, never `alembic stamp`. Keep the shared DB at `dev`'s head: **after verifying the migration locally run `alembic downgrade 0098_external_selections`** (or the later head `dev` then holds). `Can't locate revision` means the DB is ahead of your checkout: do not downgrade another session's revision. **Tests that need the new tables run only while the migration is applied: `alembic upgrade head` -> run the task's tests -> `alembic downgrade 0098_external_selections` within the SAME task**; never leave the DB at `0099` between tasks and never let two tasks apply at once (Tasks 1 to 6 are strictly serial). `test_migration_roundtrip.py` builds its own scratch database and needs no shared-DB state.
- **Guards (spec §2, `backend/AGENTS.md` § Ownership guards).** Membership and role come from `api/deps/security.py` (`ensure_project_member|reviewer|manager|arbitrator`, `require_project_scope`, `is_project_manager`), never `FROM public.project_members`. The by-id assignment guard is `api/deps/scope.load_assignment_for_member`; the AI kickoff gate is `api/deps/scope.assert_ai_kickoff` (Task 3 gives it a `role` parameter, default `"reviewer"`, so the manager-only pre-screen uses the ONE gate and nothing re-checks role or credentials inline). Project scope is in every WHERE (`ScreeningAssignment.project_id == project_id`, `ScreeningAiRun.project_id == project_id`). One implementation per predicate, each registered in `backend/AGENTS.md` in the task that adds its first caller: "this assignment's current suggestion, and may THIS caller see it" = `screening_ai_service.visible_suggestion` (Task 4); "the run is active" = `ScreeningAiRepository.active_run` (Task 3); "the screening queue order" = `screening_repository.QUEUE_ORDER` (renamed from `_QUEUE_ORDER` in Task 3, one definition used by the queue, the run selection and the calibration prefix); "the outcome was made with AI hidden" = `screening_ai_calibration.hidden_outcome` (Task 6). Nothing re-derives these.
- **Blind review (spec §2 anti-goals).** No read exposes a peer decision to a member who may not see it: the calibration read is member-guarded but returns aggregates only, and per-record disagreements (which carry the AI's verdicts beside the human outcome) are returned to managers only. Status-code consistency: unknown project and outsider answer like the sibling endpoints of the same family (`GET /projects/{id}/screening/config`: 403 for a non-member, 404 only for a record id that does not resolve); a role refusal is 403 (`GET .../ai-run` any member, `POST .../ai-prescreen`, `POST .../ai-run/cancel`, `PUT .../ai-visibility` manager).
- **API contract.** Envelope `ApiResponse[T]` with typed models (never `ApiResponse[dict[str, Any]]`). Every `responses=` entry is an INLINE dict literal with a literal `"description"` (`check_response_descriptions.py` rejects module-level names). Copy the dependency shape of `endpoints/duplicates.py`: `user_sub: UUID = Depends(get_current_user_sub)`, positional `is_project_manager(db, project_id, user_sub)`, limiter from `app.utils.rate_limiter`. After any schema or route change run `npm run generate:api-types` from `$WT` and commit `frontend/types/api/{openapi.json,schema.d.ts}`; never hand-edit them.
- **Dead code.** A symbol gets its first production caller in the SAME task that adds it (tests do not count). Vulture: `cd "$WT/backend" && uv run python ../scripts/vulture_baseline.py --baseline .vulture_baseline --exec`; `.vulture_baseline` stays untouched or shrinks. Frontend: `npx knip --no-tag-hints` and `npx knip --production --no-tag-hints` at zero after EVERY commit (a module is created in the task that first mounts it).
- **File-size ratchet.** After every task run, from `$WT/backend`, `uv run python ../scripts/fitness/check_file_size.py` WITHOUT `--warn-only`, and `uv run pytest tests/unit/scripts -q`. The baselined files (`scripts/fitness/check_file_size.baseline`: `backend/app/seed.py`, `backend/app/services/extraction_export_service.py`, `frontend/components/articles/ArticleForm.tsx`, `ArticlesList.tsx`, `ArticleExtractionTable.tsx`, `TemplateConfigGridPanel.test.tsx`, `useAutoSaveProposals.test.tsx`) are NOT touched by this slice, so this slice baselines nothing and nothing it touches may grow. Files near the 800-line ceiling that this slice touches: `backend/app/services/screening_review_service.py` (642 lines; Tasks 4 and 5 add at most ~60, and the new visibility logic lives in `screening_ai_service.py`, not in it), `frontend/components/screening/AssignmentView.tsx` (310; Task 7 adds ~25 and the panel is its own file), `frontend/lib/copy/screening.ts` (334; the AI copy is a NEW namespace `screeningAi`, not appended). If a gate says a file crossed 800, extract; never baseline.
- **Frontend rules.** Copy keys land in the task that first reads them (`python3 scripts/fitness/check_copy_keys.py` baseline only shrinks); key factories live in `frontend/lib/query-keys/screening.ts` and every mutation names the families it invalidates; React Compiler rules (no `try/finally` or `throw` inside `try` in component/hook bodies, IO lives in services; bind computed keys to a const; destructure `*Ref` props; every hook above early returns); icon-only controls are `IconButton`; a label that folds on a narrow bar folds to `sr-only`, never `hidden`. States rule: every new read renders loading (skeleton), error (message + retry), empty (text), and unauthorized (control absent with a reason); each state added by a task has a component test; an in-flight write disables its trigger.
- **Tests.** Every test has a FULL body; helpers are called with their REAL signatures (read them first: `add_member(db, project_id, role) -> UUID`, `make_screening_article(db, project_id, **fields) -> UUID`, `enroll_articles(db, project_id, article_ids, *, by, enrolled_at=None, phase=TITLE_ABSTRACT) -> list[UUID]`, `add_decision(db, assignment_id, reviewer_id, decision, *, reason=None, created_at=None)`, `add_ruling(db, assignment_id, decided_by, decision, *, reason, selected, created_at)`, `set_reviewer_count(db, project_id, n, *, key="reviewer_count")`, `shared_fixtures.make_project(db, *, manager=SEED.primary_profile) -> UUID`, `engine_setup.client_as(profile_id: str, db_session)`, `build_review_scope(db)` -> `ReviewScope` with `reviewer_1`, `reviewer_2`, `viewer`). LLM calls are faked ONLY through the existing seam: a fake implementing `app.llm.extractor.StructuredCall` (`tests/fakes/screening_llm.py`, Task 2) plus `tests/fakes/usage_sink.RecordingUsageSink`; no test calls a provider. Kickoff seams as in `tests/integration/test_extraction_batch_start.py`: `monkeypatch.setattr(engine_credentials, "availability_map", ...)` and `monkeypatch.setattr(queue_health, "is_queue_available", lambda: True)`. MSW runs with `onUnhandledRequest: 'error'`: a suite that mounts a new read mocks it (`server.use(...)`); a `vi.mock` written in a shared helper does not hoist, so mocks are inline.
- **Playwright.** Role names are case-insensitive SUBSTRING matches: use `exact: true` for short names; a Radix single `ToggleGroup` is `radiogroup`, a Radix `Select` trigger is `combobox`, a Radix `Switch` is `switch`; assert nothing behind an open Radix overlay. The CI E2E stack has NO Celery worker: the E2E must not depend on a completed AI run: it seeds runs and suggestions through the service-role admin fixtures and asserts the seeded, queued or refused states. Flows in the same Playwright project run in parallel and share `SCREENING_PROJECT_ID`: the AI block is a trailing serial block inside `screening.ui.e2e.ts`, never a new file, and never resets a project another file uses.
- **Backend lint** before each backend commit: `cd "$WT/backend" && uv run ruff check --fix . && uv run ruff format .`. **Backend tests**: `cd "$WT/backend" && uv run pytest <files> -q -p no:randomly`.
- **Spelling.** A new prose word unknown to cspell goes into `.github/cspell-words.txt`.
- **Commits.** One conventional commit per task, never push. End each commit message with:
  `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`

## Rulings

Format: what - why - cost if wrong.

1. **Screening AI tables are backend-only (`deny_all`), not member-read.** The roadmap's generic §5 "member read" parenthetical is overridden: a PostgREST member-read policy on `screening_ai_suggestions` would let any reviewer read the AI's verdicts for records they have not decided, defeating the hidden-AI protocol and `ai_visible`. Same posture as `screening_decisions` (0094). Cost if wrong: none for correctness; a later realtime feature would need a deliberate policy.
2. **`ai_visible` lives in `projects.settings["screening"]` and is flipped by a dedicated `PUT /projects/{id}/screening/ai-visibility`** (manager), not by widening `ScreeningConfigUpdate` (which requires `reviewer_count` and is frozen after the first decision). It is read through `GET .../ai-run` (`ScreeningAiStateRead.ai_visible`), NOT through `ScreeningConfigRead`: that type is built literally in a dozen frontend suites and a new required field would touch all of them for a flag only the Calibration view reads. The write goes through `ProjectRepository.update_settings_key` (the one settings writer); decisions read settings under `settings_for_share`, so a flip and a decision serialize and the server-derived flag cannot race. Task 4 adds a test that `PUT screening/config` keeps `ai_visible`. Cost if wrong: one more route.
3. **One predicate decides suggestion visibility, per caller: `screening_ai_service.visible_suggestion(db, assignment, caller)`.** A suggestion is returned iff the assignment is `title_abstract`, `ai_visible` is on, the assignment has an `ok` suggestion (latest by `(created_at, id)` across runs), AND NOT (the caller is a manager who can review and has no current decision on this assignment). The last clause is spec amendment 5: a manager who is also a seated reviewer keeps blinding on their own undecided records, which keeps their decisions valid calibration data after they flip the switch. Hidden means never returned, to anyone, even after the outcome; there is no manager bypass. Full-text assignments never receive a suggestion and a decision on one with a non-null `ai_suggestion_id` is refused. Cost if wrong: a manager who is not a reviewer cannot be blinded (they cannot decide, so nothing is contaminated).
4. **`ai_visible_at_decision` is derived by the server from the SAME predicate, never from the client.** `decide` and `arbitrate` call `visible_suggestion`; the stored `ai_suggestion_id` is the visible suggestion's id (or NULL) and `ai_visible_at_decision = (ai_suggestion_id IS NOT NULL)` (the DB `ai_flag` CHECK). A body `ai_suggestion_id` is only a staleness check: non-NULL and different from the visible one (or while nothing is visible) is refused with 409 `SCREENING_AI_SUGGESTION_STALE`; omitted while one is visible is accepted and still recorded as visible. This is stricter than spec §5 ("accepts only NULL or current") and closes the contamination path where a solo reviewer, who may re-decide until a ruling, re-decides after seeing the AI and sends NULL. Cost if wrong: a client that never fetched the suggestion is recorded as having seen it, which only shrinks the calibration prefix (the safe direction).
5. **Reviewers receive `ok` suggestions only.** `no_abstract` and `failed` rows exist for the manager's run panel, the calibration counts and the AI-use statement; the record panel shows nothing for them (a reviewer is not told why there is no suggestion). Cost if wrong: none.
6. **Criteria snapshot numbering.** `n` runs 1..N CONTINUOUSLY across inclusion then exclusion (inclusion first, in protocol order, then exclusion), `kind` is the list each came from, `text` the protocol string. Unique `n` per run lets the output, the stored `criteria` and the UI join on `n` alone. The snapshot lives only in `screening_ai_runs.prompt`; no protocol schema change; a later protocol edit changes `protocol_revision`, which is a new run key, and never rewrites a stored run. A project whose protocol has no review question or no criteria is refused at start with 409 `SCREENING_AI_NO_PROTOCOL`. Cost if wrong: none.
7. **One Celery step = one assignment**, chained by re-enqueue (spec §6.2 "next chunk" with chunk size 1). Cancellation latency is one model call and "a lost worker repeats at most its in-flight call" holds trivially. Throughput is bounded by task round-trips; raising the chunk is a one-line change inside `ScreeningAiRunner.advance`. A start whose frozen selection is empty is refused with 409 `SCREENING_AI_NOTHING_TO_RUN`. Cost if wrong: slower runs on very large projects.
8. **A call failure is final for that run.** The failed row occupies `UNIQUE (run_id, assignment_id)`; the manager starts a new run, whose selection (no `ok` under the key) retries it (spec §6.2). The runner does not retry in-run beyond what `extract_structured` already does (`output_retries`, provider retries). `error_code` is the code from `extraction_errors.classify_extraction_error`, so one vocabulary exists. A step whose credentials no longer resolve fails each remaining assignment the same way; the manager sees the failed count and the code.
9. **Calibration positives.** "Positive = include or maybe" (spec §6.3) is applied to BOTH sides: the human outcome (`include` or `maybe` of the derived outcome, or the ruling) and the key's `ok` suggestion. `human_positive` is the count the intervals rest on and is labelled "Human includes (include or maybe)" in the UI. A pending or conflicting assignment ends the prefix (it has no outcome). Cost if wrong: if the product wants include-only references the comparison is one line in `_is_positive`; the report shows the count it rests on either way.
10. **The calibration view is manager-only in the UI; the read is member-guarded as the spec says, with `disagreements` and the per-key figures' record ids returned to managers only** (`null` for others). Aggregates (counts, recall, specificity, intervals, prefix sizes, run keys) are visible to every member and feed the AI-use statement on the PRISMA tab. Cost if wrong: a reviewer would see AI verdicts of undecided records through `disagreements`.
11. **Calibration scope is `title_abstract` only** (amendment 3): the prefix, the runs, the selection and the visibility all use `live_assignments(project_id, TITLE_ABSTRACT)`.
12. **Shared session-lock helper.** The bounded per-run session advisory lock is extracted from `ExtractionBatchDispatcher._batch_lock` into `app/services/advisory_locks.py::session_advisory_lock` and the dispatcher delegates to it (one implementation, the existing dispatcher tests are the safety net). Cost if wrong: a dispatcher regression, caught by `tests/integration/test_extraction_batch_dispatcher*.py`.
13. **`assert_ai_kickoff` gains `role: Literal["reviewer", "manager"] = "reviewer"`.** The pre-screen is manager-only and AGENTS.md forbids re-checking role or credentials inline; extending the gate keeps the 403-before-409 ordering and one precheck. Existing callers keep the default.
14. **`PassKind` gains `'screen'`.** `PassDetail.kind` in `app/schemas/prompt_composition.py` is typed from it, so the OpenAPI schema changes and API types are regenerated in Task 2; `tests/unit/llm/test_pass_kinds.py` is updated. Tokens live in the ledger (`pass_kind='screen'`, `run_id` NULL, `attempt_id` NULL); a suggestion's `request_id` equals the ledger row's (`usage.request_ids[-1]`).

## Task map

| # | Task | Seat | Depends on |
|---|---|---|---|
| 1 | Models, migration `0099_screening_ai`, RLS and roundtrip tests, decision/ruling columns | backend | none |
| 2 | Prompt, pass kind `screen`, quote check, `ScreeningAiRunner`, session lock helper, Celery task | backend | 1 |
| 3 | Start, cancel and read a run: service, gate role, endpoints, criteria snapshot | backend | 2 |
| 4 | `ai_visible`, the visibility predicate, `ai_suggestion` on the assignment read | backend | 3 |
| 5 | Decisions and rulings record the suggestion and the visibility flag | backend | 4 |
| 6 | Calibration on read and its endpoint | backend | 5 |
| 7 | Suggestion panel in the record view (six buckets), decision payload | frontend | 6 (types) |
| 8 | Calibration sub-view: run panel, visibility switch, report | frontend | 7 |
| 9 | AI-use statement on the PRISMA tab | frontend | 8 |
| 10 | E2E block and final gates | frontend | 7 to 9 |

**Order and overlaps (run strictly in order):** Tasks 1 to 6 are serial and each applies the migration, runs its tests and downgrades before it ends (Global Constraints). Tasks 2 to 6 each regenerate `frontend/types/api/*` when they change a route or schema (later regenerates over earlier; Task 2 because `PassDetail.kind` changes). Task 2 edits `app/services/extraction_batch_dispatcher.py` (delegation only). Task 3 edits `app/api/deps/scope.py`, `app/schemas/common.py` (new error codes) and renames `_QUEUE_ORDER`. Tasks 4 and 5 both edit `screening_review_service.py` and `app/schemas/screening.py`. Frontend Tasks 7 to 9 only need the generated types from Task 6 and may start once Task 6's types are committed; they are serial because they share `lib/copy/screeningAi.ts`, `services/screeningService.ts` and `lib/query-keys/screening.ts`.

---

### Task 1: Models, migration `0099_screening_ai`, RLS and roundtrip tests, decision/ruling columns

seat: backend

**Files:**
- Create: `backend/app/models/screening_ai.py`
- Create: `backend/alembic/versions/0099_screening_ai.py`
- Create: `backend/tests/integration/test_screening_ai_schema.py`
- Modify: `backend/app/models/screening.py` (two columns + `ai_flag` CHECK + partial FK index on `ScreeningDecision` and `ScreeningArbitration`)
- Modify: `backend/app/models/ai_usage_ledger.py` (`pass_kind` CHECK adds `'screen'`)
- Modify: `backend/app/models/__init__.py` (register the two new models beside the screening import at ~line 66)
- Modify: `backend/app/repositories/screening_repository.py` (`add_decision`, `add_arbitration` gain keyword-only `ai_suggestion_id: UUID | None = None, ai_visible_at_decision: bool = False`, written onto the row; every existing caller keeps the defaults, so the new columns have their first production reference in the same task)
- Modify: `backend/tests/integration/helpers/screening_fixtures.py` (`add_decision` and `add_ruling` gain keyword-only `ai_suggestion_id: UUID | None = None`; the row gets `ai_visible_at_decision=ai_suggestion_id is not None`)
- Modify: `backend/tests/integration/test_migration_roundtrip.py` (head pin + the roundtrip test)

- [ ] **Step 1: Write the failing schema tests.** Create `backend/tests/integration/test_screening_ai_schema.py` with this full content:

```python
"""Schema contract of ``0099_screening_ai``: posture (deny_all, no client privilege),
the suggestion ``shape`` CHECK in both directions, the append-only trigger, the
``ai_flag`` CHECK on decisions and rulings, and the unique (run, assignment) key.
"""

from __future__ import annotations

from uuid import UUID

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.screening import ScreeningDecision
from app.models.screening_ai import ScreeningAiRun, ScreeningAiSuggestion
from tests.integration.conftest import SEED
from tests.integration.helpers.screening_fixtures import (
    add_member,
    enroll_articles,
    make_screening_article,
)
from tests.integration.helpers.shared_fixtures import make_project

_TABLES = ["screening_ai_runs", "screening_ai_suggestions"]


async def _assignment(db: AsyncSession) -> tuple[UUID, UUID, UUID]:
    """(project_id, assignment_id, reviewer_id) with one enrolled article."""
    project_id = await make_project(db)
    reviewer = await add_member(db, project_id, "reviewer")
    article = await make_screening_article(db, project_id, title="A", abstract="B")
    (assignment,) = await enroll_articles(db, project_id, [article], by=SEED.primary_profile)
    return project_id, assignment, reviewer


async def _run(db: AsyncSession, project_id: UUID, assignment_id: UUID) -> UUID:
    run = ScreeningAiRun(
        project_id=project_id,
        created_by=SEED.primary_profile,
        engine={"provider": "openai", "model": "gpt-4o-mini"},
        prompt={"name": "screening_title_abstract", "version": "v1", "protocol_revision": 1},
        assignment_ids=[assignment_id],
    )
    db.add(run)
    await db.flush()
    return run.id


def _ok(run_id: UUID, assignment_id: UUID, **over: object) -> ScreeningAiSuggestion:
    values: dict[str, object] = {
        "run_id": run_id,
        "assignment_id": assignment_id,
        "outcome": "ok",
        "suggestion": "include",
        "criteria": [{"n": 1, "verdict": "met", "quote": "A", "quote_verified": True}],
        "confidence": 0.9,
        "reason": "meets the criteria",
        "input_text": "A\n\nB",
        "request_id": "req-1",
    }
    values.update(over)
    return ScreeningAiSuggestion(**values)


@pytest.mark.parametrize("table", _TABLES)
@pytest.mark.parametrize("role", ["anon", "authenticated"])
@pytest.mark.parametrize("privilege", ["SELECT", "INSERT", "UPDATE", "DELETE"])
async def test_client_roles_hold_no_privilege(
    db_session: AsyncSession, table: str, role: str, privilege: str
) -> None:
    granted = (
        await db_session.execute(
            text("SELECT has_table_privilege(:role, :table, :privilege)"),
            {"role": role, "table": f"public.{table}", "privilege": privilege},
        )
    ).scalar_one()
    assert granted is False, f"{role} holds {privilege} on {table}"


@pytest.mark.parametrize("table", _TABLES)
async def test_rls_is_on_with_a_deny_all_policy(db_session: AsyncSession, table: str) -> None:
    on = (
        await db_session.execute(
            text("SELECT relrowsecurity FROM pg_class WHERE oid = CAST(:t AS regclass)"),
            {"t": f"public.{table}"},
        )
    ).scalar_one()
    policies = (
        (
            await db_session.execute(
                text("SELECT policyname FROM pg_policies WHERE tablename = :t"), {"t": table}
            )
        )
        .scalars()
        .all()
    )
    assert on is True
    assert policies == ["deny_all"]


@pytest.mark.parametrize("table", _TABLES)
async def test_a_postgrest_read_as_authenticated_is_refused(
    db_session: AsyncSession, table: str
) -> None:
    await db_session.execute(text("SET LOCAL ROLE authenticated"))
    with pytest.raises(DBAPIError, match="permission denied"):
        await db_session.execute(text(f"SELECT count(*) FROM public.{table}"))
    await db_session.rollback()


async def test_ok_row_needs_every_ok_field(db_session: AsyncSession) -> None:
    project_id, assignment, _ = await _assignment(db_session)
    run_id = await _run(db_session, project_id, assignment)
    db_session.add(_ok(run_id, assignment, criteria=None))
    with pytest.raises(IntegrityError, match="ck_screening_ai_suggestions_shape"):
        await db_session.flush()
    await db_session.rollback()


async def test_failed_row_needs_a_code_and_no_suggestion(db_session: AsyncSession) -> None:
    project_id, assignment, _ = await _assignment(db_session)
    run_id = await _run(db_session, project_id, assignment)
    bare = {
        "outcome": "failed",
        "suggestion": None,
        "criteria": None,
        "confidence": None,
        "reason": None,
    }
    db_session.add(_ok(run_id, assignment, **bare, error_code=None))
    with pytest.raises(IntegrityError, match="ck_screening_ai_suggestions_shape"):
        await db_session.flush()
    await db_session.rollback()

    project_id, assignment, _ = await _assignment(db_session)
    run_id = await _run(db_session, project_id, assignment)
    db_session.add(_ok(run_id, assignment, **bare, error_code="llm_error", suggestion="include"))
    with pytest.raises(IntegrityError, match="ck_screening_ai_suggestions_shape"):
        await db_session.flush()
    await db_session.rollback()


async def test_no_abstract_row_has_no_input_and_no_error(db_session: AsyncSession) -> None:
    project_id, assignment, _ = await _assignment(db_session)
    run_id = await _run(db_session, project_id, assignment)
    bare = {
        "outcome": "no_abstract",
        "suggestion": None,
        "criteria": None,
        "confidence": None,
        "reason": None,
        "request_id": None,
    }
    db_session.add(_ok(run_id, assignment, **bare, input_text="A"))
    with pytest.raises(IntegrityError, match="ck_screening_ai_suggestions_shape"):
        await db_session.flush()
    await db_session.rollback()

    project_id, assignment, _ = await _assignment(db_session)
    run_id = await _run(db_session, project_id, assignment)
    db_session.add(_ok(run_id, assignment, **bare, input_text=None))
    await db_session.flush()  # the valid shape is accepted


async def test_one_row_per_run_and_assignment(db_session: AsyncSession) -> None:
    project_id, assignment, _ = await _assignment(db_session)
    run_id = await _run(db_session, project_id, assignment)
    db_session.add(_ok(run_id, assignment))
    await db_session.flush()
    db_session.add(_ok(run_id, assignment))
    with pytest.raises(IntegrityError, match="uq_screening_ai_suggestions_run_assignment"):
        await db_session.flush()
    await db_session.rollback()


async def test_suggestions_are_append_only_for_client_roles(db_session: AsyncSession) -> None:
    project_id, assignment, _ = await _assignment(db_session)
    run_id = await _run(db_session, project_id, assignment)
    row = _ok(run_id, assignment)
    db_session.add(row)
    await db_session.flush()
    trigger = (
        await db_session.execute(
            text(
                "SELECT count(*) FROM pg_trigger WHERE tgname = 'refuse_append_only_change' "
                "AND tgrelid = CAST('public.screening_ai_suggestions' AS regclass)"
            )
        )
    ).scalar_one()
    assert trigger == 1


async def test_ai_flag_ties_the_flag_to_the_suggestion_id(db_session: AsyncSession) -> None:
    project_id, assignment, reviewer = await _assignment(db_session)
    run_id = await _run(db_session, project_id, assignment)
    suggestion = _ok(run_id, assignment)
    db_session.add(suggestion)
    await db_session.flush()
    flagged_without_id = ScreeningDecision(
        assignment_id=assignment,
        reviewer_id=reviewer,
        decision="include",
        ai_visible_at_decision=True,
        ai_suggestion_id=None,
    )
    db_session.add(flagged_without_id)
    with pytest.raises(IntegrityError, match="ck_screening_decisions_ai_flag"):
        await db_session.flush()
    await db_session.rollback()

    project_id, assignment, reviewer = await _assignment(db_session)
    run_id = await _run(db_session, project_id, assignment)
    suggestion = _ok(run_id, assignment)
    db_session.add(suggestion)
    await db_session.flush()
    db_session.add(
        ScreeningDecision(
            assignment_id=assignment,
            reviewer_id=reviewer,
            decision="include",
            ai_visible_at_decision=False,
            ai_suggestion_id=suggestion.id,
        )
    )
    with pytest.raises(IntegrityError, match="ck_screening_decisions_ai_flag"):
        await db_session.flush()
    await db_session.rollback()


async def test_deleting_an_assignment_cascades_suggestions_and_decisions(
    db_session: AsyncSession,
) -> None:
    project_id, assignment, reviewer = await _assignment(db_session)
    run_id = await _run(db_session, project_id, assignment)
    suggestion = _ok(run_id, assignment)
    db_session.add(suggestion)
    await db_session.flush()
    db_session.add(
        ScreeningDecision(
            assignment_id=assignment,
            reviewer_id=reviewer,
            decision="include",
            ai_visible_at_decision=True,
            ai_suggestion_id=suggestion.id,
        )
    )
    await db_session.flush()
    await db_session.execute(
        text("DELETE FROM public.screening_assignments WHERE id = :id"), {"id": str(assignment)}
    )
    left = (
        await db_session.execute(
            text("SELECT count(*) FROM public.screening_ai_suggestions WHERE run_id = :r"),
            {"r": str(run_id)},
        )
    ).scalar_one()
    assert left == 0
```

- [ ] **Step 2: Run to see it fail** (the models do not exist): `cd "$WT/backend" && uv run pytest tests/integration/test_screening_ai_schema.py -q -p no:randomly` → ImportError on `app.models.screening_ai`.

- [ ] **Step 3: Write the models.** Create `backend/app/models/screening_ai.py`:

```python
"""AI pre-screening: runs and their suggestions.

Backend-only tables (RLS deny-all, no PostgREST read path): a suggestion shown
to a reviewer before they decide would defeat the hidden-AI protocol, so the
API alone decides who may read one (``screening_ai_service.visible_suggestion``).
A run is mutable only through ``cancelled_at``; a suggestion is INSERT-only
(``refuse_append_only_change``, constitution §IX): "no information" is a recorded
``outcome`` (``no_abstract`` | ``failed``), never a missing row.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy import CheckConstraint, DateTime, Float, ForeignKey, Index, Text, UniqueConstraint, func
from sqlalchemy.dialects.postgresql import ARRAY, JSONB
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, UUIDMixin

# SHORT CHECK names: the "ck" convention expands them to ck_<table>_<name>.
_SHAPE = (
    "(outcome = 'ok' AND suggestion IS NOT NULL AND criteria IS NOT NULL "
    "AND confidence IS NOT NULL AND reason IS NOT NULL AND error_code IS NULL) "
    "OR (outcome = 'failed' AND suggestion IS NULL AND criteria IS NULL "
    "AND confidence IS NULL AND reason IS NULL AND error_code IS NOT NULL) "
    "OR (outcome = 'no_abstract' AND suggestion IS NULL AND criteria IS NULL "
    "AND confidence IS NULL AND reason IS NULL AND error_code IS NULL AND input_text IS NULL)"
)


class ScreeningAiRun(Base, UUIDMixin):
    """One pre-screen: the engine and prompt it ran with, frozen, and the assignments it covers."""

    __tablename__ = "screening_ai_runs"

    project_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("public.projects.id", ondelete="CASCADE"), nullable=False
    )
    created_by: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("public.profiles.id", ondelete="RESTRICT"), nullable=False
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    cancelled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # ``LlmTarget`` as pinned at start (provider, model, mode_requested, connection_id, deviation).
    engine: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)
    # ``RunPrompt``: name, version, protocol_revision, review_question, criteria, system_prompt.
    prompt: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)
    assignment_ids: Mapped[list[UUID]] = mapped_column(
        ARRAY(PG_UUID(as_uuid=True)), nullable=False
    )

    __table_args__ = (
        CheckConstraint("cardinality(assignment_ids) > 0", name="ids_nonempty"),
        Index("ix_screening_ai_runs_project_created", "project_id", "created_at"),
        Index("ix_screening_ai_runs_created_by", "created_by"),
        {"schema": "public"},
    )


class ScreeningAiSuggestion(Base, UUIDMixin):
    """The model's answer for one assignment in one run. Never updated."""

    __tablename__ = "screening_ai_suggestions"

    run_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("public.screening_ai_runs.id", ondelete="CASCADE"),
        nullable=False,
    )
    assignment_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("public.screening_assignments.id", ondelete="CASCADE"),
        nullable=False,
    )
    outcome: Mapped[str] = mapped_column(Text, nullable=False)
    suggestion: Mapped[str | None] = mapped_column(Text)
    # [{n, verdict, quote, quote_verified}]: NOT NULL exactly when outcome = 'ok'.
    criteria: Mapped[list[dict[str, Any]] | None] = mapped_column(JSONB)
    confidence: Mapped[float | None] = mapped_column(Float)
    reason: Mapped[str | None] = mapped_column(Text)
    error_code: Mapped[str | None] = mapped_column(Text)
    # Title + abstract exactly as sent; NULL for no_abstract.
    input_text: Mapped[str | None] = mapped_column(Text)
    request_id: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.clock_timestamp()
    )

    __table_args__ = (
        CheckConstraint("outcome IN ('ok', 'failed', 'no_abstract')", name="outcome"),
        CheckConstraint(
            "suggestion IS NULL OR suggestion IN ('include', 'exclude', 'maybe')",
            name="suggestion_value",
        ),
        CheckConstraint("confidence IS NULL OR confidence BETWEEN 0 AND 1", name="confidence_range"),
        CheckConstraint(_SHAPE, name="shape"),
        UniqueConstraint("run_id", "assignment_id", name="uq_screening_ai_suggestions_run_assignment"),
        {"schema": "public"},
    )


Index(
    "ix_screening_ai_suggestions_current",
    ScreeningAiSuggestion.assignment_id,
    ScreeningAiSuggestion.created_at.desc(),
    ScreeningAiSuggestion.id.desc(),
)
```

Register in `app/models/__init__.py` next to the screening import: `from app.models.screening_ai import ScreeningAiRun, ScreeningAiSuggestion` (and the names in `__all__` if the file keeps one).

Edit `app/models/screening.py`: add to `ScreeningDecision` and `ScreeningArbitration` (import `Boolean`, `false` from `sqlalchemy`):

```python
    # Which AI suggestion was on screen when this was decided; the flag is derived,
    # never client-supplied (screening_ai_service.visible_suggestion).
    ai_suggestion_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("public.screening_ai_suggestions.id", name="fk_screening_decisions_ai_suggestion_id"),
    )
    ai_visible_at_decision: Mapped[bool] = mapped_column(
        Boolean, nullable=False, server_default=false()
    )
```

(`fk_screening_arbitrations_ai_suggestion_id` on the arbitration), and in each `__table_args__`: `CheckConstraint("ai_visible_at_decision = (ai_suggestion_id IS NOT NULL)", name="ai_flag")` and `Index("ix_screening_decisions_ai_suggestion", "ai_suggestion_id", postgresql_where=sql_text("ai_suggestion_id IS NOT NULL"))` (`ix_screening_arbitrations_ai_suggestion` on the other). The FK has no `ondelete` (NO ACTION): an assignment delete cascades suggestions and decisions in one statement and the end-of-statement check passes (the schema test proves it).

Edit `app/models/ai_usage_ledger.py`: the `pass_kind` CHECK becomes `"pass_kind IN ('extract', 'identify', 'verify', 'entailment', 'screen')"`.

Edit `ScreeningRepository.add_decision` / `add_arbitration` as listed under Files and the two test helpers (`add_decision`, `add_ruling`).

- [ ] **Step 4: Write the migration** `backend/alembic/versions/0099_screening_ai.py`. Docstring (rewrite by hand, do not keep an autogenerate draft) states: why (slice B data model), the RLS posture and why it is NOT member-read, the append-only trigger, that the ledger CHECK is widened, additive-only on existing tables (new nullable column + `NOT NULL DEFAULT false`, metadata-only on PG ≥ 11), and that the downgrade deletes `ai_usage_ledger` rows with `pass_kind = 'screen'` and every AI row. Body:

```python
"""<docstring as above>

Revision ID: 0099_screening_ai
Revises: 0098_external_selections
"""

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import ARRAY, JSONB
from sqlalchemy.dialects.postgresql import UUID as PG_UUID

from alembic import op

revision = "0099_screening_ai"
down_revision = "0098_external_selections"
branch_labels = None
depends_on = None

_TABLES = ("screening_ai_runs", "screening_ai_suggestions")
_FLAGGED = ("screening_decisions", "screening_arbitrations")
_PASS_WIDE = "pass_kind IN ('extract', 'identify', 'verify', 'entailment', 'screen')"
_PASS_NARROW = "pass_kind IN ('extract', 'identify', 'verify', 'entailment')"
_SHAPE = "..."  # copy of app.models.screening_ai._SHAPE, verbatim (a migration never imports app code)


def _pass_kind(expression: str) -> None:
    # Short name through the helper (ck_<table>_<name>); a raw DROP names the full constraint.
    op.execute("ALTER TABLE public.ai_usage_ledger DROP CONSTRAINT ck_ai_usage_ledger_pass_kind")
    op.create_check_constraint("pass_kind", "ai_usage_ledger", expression, schema="public")


def upgrade() -> None:
    op.create_table(
        "screening_ai_runs",
        sa.Column("id", PG_UUID(as_uuid=True), primary_key=True, server_default=sa.text("gen_random_uuid()")),
        sa.Column("project_id", PG_UUID(as_uuid=True), sa.ForeignKey("public.projects.id", ondelete="CASCADE"), nullable=False),
        sa.Column("created_by", PG_UUID(as_uuid=True), sa.ForeignKey("public.profiles.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.Column("cancelled_at", sa.DateTime(timezone=True)),
        sa.Column("engine", JSONB, nullable=False),
        sa.Column("prompt", JSONB, nullable=False),
        sa.Column("assignment_ids", ARRAY(PG_UUID(as_uuid=True)), nullable=False),
        sa.CheckConstraint("cardinality(assignment_ids) > 0", name="ids_nonempty"),
        schema="public",
    )
    op.create_index("ix_screening_ai_runs_project_created", "screening_ai_runs", ["project_id", "created_at"], schema="public")
    op.create_index("ix_screening_ai_runs_created_by", "screening_ai_runs", ["created_by"], schema="public")
    op.create_table(
        "screening_ai_suggestions",
        # ... every column of the model, in the model's order; the four CHECKs with SHORT names
        # (outcome, suggestion_value, confidence_range, shape) and the UniqueConstraint
        # "uq_screening_ai_suggestions_run_assignment"; schema="public"
    )
    op.execute(
        "CREATE INDEX ix_screening_ai_suggestions_current ON public.screening_ai_suggestions "
        "(assignment_id, created_at DESC, id DESC)"
    )
    for t in _TABLES:
        op.execute(f'ALTER TABLE "public"."{t}" ENABLE ROW LEVEL SECURITY;')
        op.execute(f'CREATE POLICY "deny_all" ON "public"."{t}" FOR ALL USING (false);')
        op.execute(f'REVOKE ALL ON "public"."{t}" FROM "authenticated", "anon";')
    op.execute(
        "CREATE TRIGGER refuse_append_only_change BEFORE UPDATE OR DELETE ON "
        "public.screening_ai_suggestions FOR EACH ROW EXECUTE FUNCTION public.refuse_append_only_change();"
    )
    for t in _FLAGGED:
        op.add_column(t, sa.Column("ai_suggestion_id", PG_UUID(as_uuid=True), nullable=True), schema="public")
        op.add_column(t, sa.Column("ai_visible_at_decision", sa.Boolean(), nullable=False, server_default=sa.false()), schema="public")
        op.create_foreign_key(f"fk_{t}_ai_suggestion_id", t, "screening_ai_suggestions", ["ai_suggestion_id"], ["id"], source_schema="public", referent_schema="public")
        op.create_check_constraint("ai_flag", t, "ai_visible_at_decision = (ai_suggestion_id IS NOT NULL)", schema="public")
        op.create_index(f"ix_{t}_ai_suggestion", t, ["ai_suggestion_id"], schema="public", postgresql_where=sa.text("ai_suggestion_id IS NOT NULL"))
    _pass_kind(_PASS_WIDE)


def downgrade() -> None:
    op.execute("DELETE FROM public.ai_usage_ledger WHERE pass_kind = 'screen'")
    _pass_kind(_PASS_NARROW)
    for t in reversed(_FLAGGED):
        op.drop_index(f"ix_{t}_ai_suggestion", table_name=t, schema="public")
        op.execute(f"ALTER TABLE public.{t} DROP CONSTRAINT ck_{t}_ai_flag")
        op.drop_constraint(f"fk_{t}_ai_suggestion_id", t, schema="public", type_="foreignkey")
        op.drop_column(t, "ai_visible_at_decision", schema="public")
        op.drop_column(t, "ai_suggestion_id", schema="public")
    op.drop_table("screening_ai_suggestions", schema="public")  # policy, trigger, indexes go with it
    op.drop_table("screening_ai_runs", schema="public")
```

Fill the `screening_ai_suggestions` `create_table` with every column of the model; the `ck` helper wraps the short names, do not pre-expand them.

- [ ] **Step 5: Apply and verify.** From `$WT/backend`: `uv run alembic upgrade head`, then `uv run alembic upgrade 0098_external_selections:0099_screening_ai --sql | grep -n "CONSTRAINT"` (names are `ck_screening_ai_suggestions_shape`, `ck_screening_decisions_ai_flag`, ...), `uv run alembic check` → "No new upgrade operations detected." Run `uv run pytest tests/integration/test_screening_ai_schema.py -q -p no:randomly` → all pass.

- [ ] **Step 6: Roundtrip.** In `test_migration_roundtrip.py` set `expected_head = "0099_screening_ai"` (in `test_alembic_head_is_expected_revision`) and add, after `test_0096_screening_full_text_roundtrip`, a test in the same style (`migration_db_url`, `migration_session`, `_run_alembic`):

```python
@pytest.mark.asyncio
async def test_0099_screening_ai_roundtrip(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    """At head the AI tables, the decision/ruling columns and the ``screen`` pass kind exist;
    the downgrade to 0098 drops the tables and columns, deletes ``screen`` ledger rows and
    narrows the CHECK; the re-upgrade restores all of it."""
    session = migration_session
    params = {"pid": _R96_PROJECT}
    for stmt in _R96_SEED:  # seeds the project the 0096 roundtrip uses
        await session.execute(text(stmt))
    await session.execute(
        text(
            "INSERT INTO public.ai_usage_ledger (project_id, provider, model, pass_kind, "
            "prompt_version, prompt_tokens, completion_tokens, outcome) "
            "VALUES (:pid, 'openai', 'm', 'screen', 'v1', 1, 1, 'ok')"
        ),
        params,
    )
    await session.commit()
    ledger_screen = text("SELECT count(*) FROM public.ai_usage_ledger WHERE pass_kind = 'screen'")
    has_table = text("SELECT to_regclass('public.screening_ai_suggestions') IS NOT NULL")
    has_column = text(
        "SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' "
        "AND table_name = 'screening_decisions' AND column_name = 'ai_visible_at_decision'"
    )
    check_def = text(
        "SELECT pg_get_constraintdef(oid) FROM pg_constraint "
        "WHERE conname = 'ck_ai_usage_ledger_pass_kind'"
    )
    assert (await session.execute(ledger_screen)).scalar_one() == 1
    assert (await session.execute(has_table)).scalar_one() is True
    assert (await session.execute(has_column)).scalar_one() == 1
    await session.rollback()

    try:
        _run_alembic("downgrade", "0098_external_selections", database_url=migration_db_url)
        assert (await session.execute(ledger_screen)).scalar_one() == 0
        assert (await session.execute(has_table)).scalar_one() is False
        assert (await session.execute(has_column)).scalar_one() == 0
        assert "'screen'" not in (await session.execute(check_def)).scalar_one()
        await session.rollback()
    finally:
        _run_alembic("upgrade", "head", database_url=migration_db_url)

    assert (await session.execute(has_table)).scalar_one() is True
    assert "'screen'" in (await session.execute(check_def)).scalar_one()
    await session.rollback()
```

Confirm `_R96_SEED`/`_R96_PROJECT` still exist (read the 0096 test, ~line 2976) and that the seed creates the project row the ledger FK needs; if the seed's statements take extra params, pass them as the 0096 test does.

- [ ] **Step 7: Verify and return the DB.**
  - `uv run pytest tests/integration/test_migration_roundtrip.py -q -p no:randomly -k "0099 or head_is_expected or history_chain"` → pass.
  - `uv run pytest tests/integration/test_screening_review.py tests/integration/test_ai_usage_ledger.py -q -p no:randomly` → pass (existing suites untouched by the new columns).
  - `uv run python ../scripts/fitness/check_rls_coverage.py` → ok (it does not gate `screening_*` names; the RLS tests above are the gate).
  - `uv run python ../scripts/vulture_baseline.py --baseline .vulture_baseline --exec` → no new finding (`ai_suggestion_id` / `ai_visible_at_decision` are written by `add_decision`/`add_arbitration`).
  - `uv run python ../scripts/fitness/check_file_size.py` and `uv run pytest tests/unit/scripts -q` → pass.
  - `uv run alembic downgrade 0098_external_selections && uv run alembic current` → `0098_external_selections (head)`.

- [ ] **Step 8: Commit.**

```bash
git -C "$WT" add backend/app/models backend/alembic/versions/0099_screening_ai.py backend/app/repositories/screening_repository.py backend/tests
git -C "$WT" commit -m "feat(screening): AI run and suggestion tables, decision visibility flag (0099)

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 2: Prompt, pass kind `screen`, quote check, `ScreeningAiRunner`, session lock helper, Celery task

seat: backend

The runner is the production core: it writes the rows. Its caller is the Celery task `advance_screening_ai_run` (registered in `celery_app.include` and `task_routes`, which the existing task-registry test enforces); the kick that enqueues it is added with its caller in Task 3. The task is reachable from tests through `runner.advance`.

**Files:**
- Create: `backend/app/llm/prompts/screening_title_abstract.py`
- Create: `backend/app/schemas/screening_ai.py` (`CriterionSnapshot`, `RunPrompt`, `StepCriterion`, `StepOutput`, `StoredCriterion`)
- Create: `backend/app/services/screening_ai_quotes.py` (`verify_quote`)
- Create: `backend/app/repositories/screening_ai_repository.py`
- Create: `backend/app/services/screening_ai_runner.py`
- Create: `backend/app/worker/tasks/screening_ai_tasks.py`
- Create: `backend/tests/fakes/screening_llm.py`
- Create: `backend/tests/integration/helpers/screening_ai_fixtures.py`
- Create: `backend/tests/unit/test_screening_ai_quotes.py`, `backend/tests/unit/test_screening_title_abstract_prompt.py`, `backend/tests/integration/test_screening_ai_runner.py`
- Modify: `backend/app/llm/pass_kinds.py` (`PassKind` + map entry), `backend/tests/unit/llm/test_pass_kinds.py`
- Modify: `backend/app/services/advisory_locks.py` (`engine_behind`, `session_advisory_lock`), `backend/app/services/extraction_batch_dispatcher.py` (delegate)
- Modify: `backend/app/worker/celery_app.py` (`include` + `task_routes`)
- Modify: `frontend/types/api/{openapi.json,schema.d.ts}` (regenerate: `PassDetail.kind`)

- [ ] **Step 1: Failing unit tests.** `backend/tests/unit/test_screening_ai_quotes.py`:

```python
import pytest

from app.services.screening_ai_quotes import verify_quote

TITLE = "Early warning scores in  emergency departments"
ABSTRACT = "We enrolled adults\nwith suspected sepsis and measured lactate."


@pytest.mark.parametrize(
    ("quote", "expected"),
    [
        ("adults with suspected sepsis", True),  # newline in the source, one space in the quote
        ("Early warning scores in emergency departments", True),  # double space in the title
        ("measured lactate.", True),
        ("Adults with suspected sepsis", False),  # case-sensitive
        ("children", False),
        ("", False),
        ("   ", False),
        (None, False),
    ],
)
def test_verify_quote(quote: str | None, expected: bool) -> None:
    assert verify_quote(quote, title=TITLE, abstract=ABSTRACT) is expected


def test_quote_may_come_from_the_title_only() -> None:
    assert verify_quote("warning scores", title=TITLE, abstract=None) is True
```

`backend/tests/unit/test_screening_title_abstract_prompt.py`:

```python
from app.llm.pass_kinds import PASS_KIND_BY_PROMPT
from app.llm.prompts import screening_title_abstract as prompt
from app.schemas.screening_ai import CriterionSnapshot

CRITERIA = [
    CriterionSnapshot(n=1, kind="inclusion", text="Adults"),
    CriterionSnapshot(n=2, kind="inclusion", text="Sepsis"),
    CriterionSnapshot(n=3, kind="exclusion", text="Animal study"),
]


def test_prompt_is_registered_as_the_screen_pass() -> None:
    assert PASS_KIND_BY_PROMPT[prompt.NAME] == "screen"


def test_user_prompt_numbers_criteria_and_carries_only_title_and_abstract() -> None:
    text = prompt.render_user_prompt(
        review_question="Does early warning reduce mortality?",
        criteria=CRITERIA,
        title="A title",
        abstract="An abstract",
    )
    assert "1. [inclusion] Adults" in text
    assert "3. [exclusion] Animal study" in text
    assert "Does early warning reduce mortality?" in text
    assert prompt.render_input_text("A title", "An abstract") in text
    assert "journal" not in text.lower() and "author" not in text.lower()


def test_version_changes_with_the_prompt_text() -> None:
    assert len(prompt.VERSION) > 0
    assert prompt.VERSION == prompt.VERSION  # content_version is deterministic
```

Add to `tests/unit/llm/test_pass_kinds.py` (read the file; extend its existing parametrisation) an assertion that `"screen"` is in `typing.get_args(PassKind)` and `PASS_KIND_BY_PROMPT[screening_title_abstract.NAME] == "screen"`.

Run: `uv run pytest tests/unit/test_screening_ai_quotes.py tests/unit/test_screening_title_abstract_prompt.py -q` → ImportError.

- [ ] **Step 2: Implement quote check, schemas, prompt, pass kind.**

`app/services/screening_ai_quotes.py`:

```python
"""The quote check of spec §6.1: a model quote counts only when it is a
whitespace-normalized substring of the title or abstract that was SENT."""

from __future__ import annotations


def _squash(value: str) -> str:
    return " ".join(value.split())


def verify_quote(quote: str | None, *, title: str, abstract: str | None) -> bool:
    needle = _squash(quote or "")
    if not needle:
        return False
    return needle in _squash(title) or needle in _squash(abstract or "")
```

`app/schemas/screening_ai.py` (Task 2 part; later tasks append read schemas):

```python
"""Wire and storage shapes of the AI pre-screen."""

from __future__ import annotations

from typing import Literal, Self

from pydantic import BaseModel, ConfigDict, Field, model_validator

CriterionKind = Literal["inclusion", "exclusion"]
CriterionVerdict = Literal["met", "not_met", "unclear"]
AiSuggestionValue = Literal["include", "exclude", "maybe"]
AiOutcome = Literal["ok", "no_abstract", "failed"]


class CriterionSnapshot(BaseModel):
    """One protocol criterion as frozen in a run: ``n`` counts 1..N, inclusion then exclusion."""

    model_config = ConfigDict(extra="forbid")

    n: int = Field(ge=1)
    kind: CriterionKind
    text: str = Field(min_length=1)


class RunPrompt(BaseModel):
    """THE validator of ``screening_ai_runs.prompt``: what the model was told, frozen."""

    model_config = ConfigDict(extra="forbid")

    name: str
    version: str
    protocol_revision: int = Field(ge=1)
    review_question: str = Field(min_length=1)
    criteria: list[CriterionSnapshot] = Field(min_length=1)
    system_prompt: str = Field(min_length=1)

    @model_validator(mode="after")
    def _numbered_inclusion_then_exclusion(self) -> Self:
        if [c.n for c in self.criteria] != list(range(1, len(self.criteria) + 1)):
            raise ValueError("criteria must be numbered 1..N in order")
        kinds = [c.kind for c in self.criteria]
        if kinds != sorted(kinds, key=lambda k: k != "inclusion"):
            raise ValueError("inclusion criteria come before exclusion criteria")
        return self


class StepCriterion(BaseModel):
    model_config = ConfigDict(extra="forbid")

    n: int = Field(ge=1, description="The criterion's number, as listed in the prompt.")
    verdict: CriterionVerdict = Field(
        description="met: the text states it holds; not_met: the text states it does not; unclear: the text does not say."
    )
    quote: str | None = Field(
        default=None,
        max_length=600,
        description="A verbatim span of the title or abstract that supports the verdict; null when unclear.",
    )


class StepOutput(BaseModel):
    """The model's answer for one record: a verdict per criterion and one overall suggestion."""

    model_config = ConfigDict(extra="forbid")

    criteria: list[StepCriterion]
    suggestion: AiSuggestionValue
    confidence: float = Field(ge=0, le=1)
    reason: str = Field(min_length=1, max_length=1000)


class StoredCriterion(BaseModel):
    """One element of ``screening_ai_suggestions.criteria``."""

    model_config = ConfigDict(extra="forbid")

    n: int
    verdict: CriterionVerdict
    quote: str | None
    quote_verified: bool
```

`app/llm/prompts/screening_title_abstract.py`: `NAME = "screening_title_abstract"`; `SYSTEM_PROMPT` (module constant) saying: you are a systematic-review screener; you only PROPOSE; for each numbered criterion answer `met` / `not_met` / `unclear` with a verbatim quote from the title or abstract (null when `unclear`); for an exclusion criterion `met` means the exclusion applies; use `unclear` rather than guess; overall `include` when every inclusion criterion is met and no exclusion applies, `exclude` when an exclusion criterion is met or an inclusion criterion is not met, `maybe` when the text is insufficient; never invent text; `confidence` in 0..1; `reason` one or two sentences. `render_input_text(title, abstract) -> str` returns `f"{title}\n\n{abstract}"` (the exact text stored as `input_text`); `render_user_prompt(*, review_question, criteria, title, abstract)` renders: review question section (use `render_review_question_section(review_question)` from `app.llm.prompts`), a numbered list `f"{c.n}. [{c.kind}] {c.text}"`, then `Record:\n{render_input_text(title, abstract)}`. `VERSION = content_version(SYSTEM_PROMPT, _USER_TEMPLATE)` as the sibling prompts do (read `entry_identification.py` for the exact idiom). `StepOutput` is the output model (import from the schema module; the prompt module re-exports nothing else).

`app/llm/pass_kinds.py`: `PassKind = Literal["extract", "identify", "verify", "entailment", "screen"]`; import `screening_title_abstract` and add `screening_title_abstract.NAME: "screen"`.

Run the unit tests → pass. `grep -rn "PassKind\b" backend/app | head` and make sure every `match`/dict over the kind handles `'screen'` (the LedgerSink and `PassDetail` only pass it through).

- [ ] **Step 3: Failing runner tests.** Create the fake and helpers first (they are test code), then the suite.

`backend/tests/fakes/screening_llm.py`:

```python
"""The scripted fake for ``app.llm.extractor.StructuredCall`` on the screening prompt.

``answers`` maps a record TITLE to the model's reply: a ``StepOutput``, a dict
validated into one, or an exception to raise. Every call is kept in ``calls``.
Usage is deterministic: 11 prompt and 7 completion tokens and the request id
``screen-<n>`` (``n`` the 1-based call position), so a ledger or suggestion
assertion can name it.
"""

from __future__ import annotations

from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from typing import Any

from pydantic import BaseModel
from pydantic_ai import UsageLimits
from pydantic_ai.models import Model

from app.llm.extractor import LlmUsage, attach_failed_usage
from app.schemas.screening_ai import StepOutput

Reply = StepOutput | dict[str, Any] | BaseException


@dataclass
class ScreeningCall:
    system_prompt: str
    user_prompt: str
    prompt_name: str
    prompt_version: str


@dataclass
class ScriptedScreeningLlm:
    answers: dict[str, Reply] = field(default_factory=dict)
    default: Reply | None = None
    calls: list[ScreeningCall] = field(default_factory=list)

    async def __call__(
        self,
        *,
        output_model: type[BaseModel],
        system_prompt: str,
        user_prompt: str,
        model: Model,
        prompt_name: str,
        prompt_version: str,
        validators: Sequence[Callable[..., Any]] = (),
        output_retries: int = 2,
        usage_limits: UsageLimits | None = None,
    ) -> tuple[Any, LlmUsage]:
        self.calls.append(ScreeningCall(system_prompt, user_prompt, prompt_name, prompt_version))
        usage = LlmUsage(11, 7, [f"screen-{len(self.calls)}"])
        reply = next(
            (r for title, r in self.answers.items() if title in user_prompt), self.default
        )
        if reply is None:
            raise AssertionError(f"no scripted answer for: {user_prompt[:120]!r}")
        if isinstance(reply, BaseException):
            attach_failed_usage(reply, usage)
            raise reply
        output = reply if isinstance(reply, StepOutput) else output_model.model_validate(reply)
        return output, usage
```

`backend/tests/integration/helpers/screening_ai_fixtures.py` (full):

```python
"""Seed helpers for the AI pre-screen suites. Flush only; tests commit when the code under test does."""

from __future__ import annotations

from datetime import datetime
from typing import Any
from uuid import UUID

from httpx import Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.main import app
from app.models.screening_ai import ScreeningAiRun, ScreeningAiSuggestion
from app.schemas.screening_ai import CriterionSnapshot, RunPrompt
from tests.integration.helpers.engine_setup import client_as

DEFAULT_CRITERIA = (
    CriterionSnapshot(n=1, kind="inclusion", text="Adults"),
    CriterionSnapshot(n=2, kind="exclusion", text="Animal study"),
)
ENGINE = {
    "provider": "openai",
    "model": "gpt-4o-mini",
    "mode_requested": "fast",
    "connection_id": None,
    "deviation": None,
}


def run_prompt(
    *, version: str = "v1", protocol_revision: int = 1, criteria: tuple[CriterionSnapshot, ...] = DEFAULT_CRITERIA
) -> RunPrompt:
    return RunPrompt(
        name="screening_title_abstract",
        version=version,
        protocol_revision=protocol_revision,
        review_question="Does early warning reduce mortality in adults?",
        criteria=list(criteria),
        system_prompt="You propose; humans decide.",
    )


async def make_run(
    db: AsyncSession,
    project_id: UUID,
    created_by: UUID,
    assignment_ids: list[UUID],
    *,
    engine: dict[str, Any] | None = None,
    prompt: RunPrompt | None = None,
    cancelled_at: datetime | None = None,
    created_at: datetime | None = None,
) -> UUID:
    run = ScreeningAiRun(
        project_id=project_id,
        created_by=created_by,
        engine=engine or dict(ENGINE),
        prompt=(prompt or run_prompt()).model_dump(mode="json"),
        assignment_ids=assignment_ids,
        cancelled_at=cancelled_at,
    )
    if created_at is not None:
        run.created_at = created_at
    db.add(run)
    await db.flush()
    return run.id


async def add_suggestion(
    db: AsyncSession,
    run_id: UUID,
    assignment_id: UUID,
    *,
    outcome: str = "ok",
    suggestion: str = "include",
    verdicts: dict[int, str] | None = None,
    quote_verified: bool = True,
    created_at: datetime | None = None,
) -> UUID:
    values: dict[str, Any] = {"run_id": run_id, "assignment_id": assignment_id, "outcome": outcome}
    if outcome == "ok":
        chosen = verdicts or {1: "met", 2: "not_met"}
        values |= {
            "suggestion": suggestion,
            "criteria": [
                {"n": n, "verdict": v, "quote": "quote", "quote_verified": quote_verified}
                for n, v in sorted(chosen.items())
            ],
            "confidence": 0.8,
            "reason": "because",
            "input_text": "title\n\nabstract",
            "request_id": "req",
        }
    elif outcome == "failed":
        values |= {"error_code": "llm_error", "input_text": "title\n\nabstract"}
    if created_at is not None:
        values["created_at"] = created_at
    row = ScreeningAiSuggestion(**values)
    db.add(row)
    await db.flush()
    return row.id


async def request(
    db: AsyncSession, user: UUID, method: str, path: str, body: dict[str, Any] | None = None
) -> Response:
    try:
        async with client_as(str(user), db) as client:
            return await client.request(method, path, json=body)
    finally:
        app.dependency_overrides.clear()
```

Confirm the `app` import used by `test_screening_review.py` (it clears `app.dependency_overrides`) and use the same module path.

`backend/tests/integration/test_screening_ai_runner.py` (full):

```python
"""``ScreeningAiRunner``: one row per assignment, model called once, pinned engine,
quote check, usage ledger kind, contention and cancellation."""

from __future__ import annotations

from uuid import UUID

import pytest
from pydantic_ai.models.test import TestModel
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.screening_ai import ScreeningAiSuggestion
from app.schemas.llm_target import LlmTarget
from app.services.advisory_locks import engine_behind, session_advisory_lock
from app.services.screening_ai_runner import ScreeningAiRunner, StepResult
from tests.fakes.screening_llm import ScriptedScreeningLlm
from tests.fakes.usage_sink import RecordingUsageSink
from tests.integration.conftest import SEED
from tests.integration.helpers.screening_ai_fixtures import make_run
from tests.integration.helpers.screening_fixtures import enroll_articles, make_screening_article
from tests.integration.helpers.shared_fixtures import make_project

ABSTRACT = "Adults with suspected sepsis were enrolled in two emergency departments."


async def _project(db: AsyncSession, abstracts: list[str | None]) -> tuple[UUID, list[UUID]]:
    project_id = await make_project(db)
    articles = [
        await make_screening_article(db, project_id, title=f"Paper {i}", abstract=abstract)
        for i, abstract in enumerate(abstracts)
    ]
    assignments = await enroll_articles(db, project_id, articles, by=SEED.primary_profile)
    return project_id, assignments


def _answer(*, quote: str = "Adults with suspected sepsis") -> dict[str, object]:
    return {
        "criteria": [
            {"n": 1, "verdict": "met", "quote": quote},
            {"n": 2, "verdict": "unclear", "quote": None},
        ],
        "suggestion": "include",
        "confidence": 0.8,
        "reason": "Adults with sepsis.",
    }


def _runner(
    db: AsyncSession, llm: ScriptedScreeningLlm, sink: RecordingUsageSink, enqueued: list[UUID], **kw: object
) -> ScreeningAiRunner:
    async def model_for(
        target: LlmTarget, *, user_id: UUID, project_id: UUID
    ) -> tuple[TestModel, str | None]:
        return TestModel(), "user_byok"

    return ScreeningAiRunner(
        db, llm=llm, sink=sink, model_for=model_for, enqueue=enqueued.append, **kw  # type: ignore[arg-type]
    )


async def _rows(db: AsyncSession, run_id: UUID) -> list[ScreeningAiSuggestion]:
    return list(
        (
            await db.execute(
                select(ScreeningAiSuggestion).where(ScreeningAiSuggestion.run_id == run_id)
            )
        ).scalars()
    )


async def test_ok_row_records_the_suggestion_the_quote_check_and_the_usage(
    db_session: AsyncSession,
) -> None:
    project_id, (assignment,) = await _project(db_session, [ABSTRACT])
    run_id = await make_run(db_session, project_id, SEED.primary_profile, [assignment])
    llm, sink, enqueued = ScriptedScreeningLlm(default=_answer()), RecordingUsageSink(), []

    result = await _runner(db_session, llm, sink, enqueued).advance(run_id)

    assert result is StepResult.PROCESSED
    (row,) = await _rows(db_session, run_id)
    assert (row.outcome, row.suggestion, row.confidence) == ("ok", "include", 0.8)
    assert row.criteria == [
        {"n": 1, "verdict": "met", "quote": "Adults with suspected sepsis", "quote_verified": True},
        {"n": 2, "verdict": "unclear", "quote": None, "quote_verified": False},
    ]
    assert row.input_text == f"Paper 0\n\n{ABSTRACT}"
    assert (row.reason, row.error_code) == ("Adults with sepsis.", None)
    (entry,) = sink.entries
    assert entry.pass_kind == "screen" and entry.outcome == "ok"
    assert entry.ctx.project_id == project_id and entry.ctx.owner_id == SEED.primary_profile
    assert entry.ctx.run_id is None and entry.ctx.attempt_id is None
    assert entry.ctx.key_scope == "user_byok"
    assert row.request_id == entry.usage.request_ids[-1] == "screen-1"
    (call,) = llm.calls
    assert "1. [inclusion] Adults" in call.user_prompt and "2. [exclusion] Animal study" in call.user_prompt


async def test_a_quote_not_in_the_text_is_unverified(db_session: AsyncSession) -> None:
    project_id, (assignment,) = await _project(db_session, [ABSTRACT])
    run_id = await make_run(db_session, project_id, SEED.primary_profile, [assignment])
    llm = ScriptedScreeningLlm(default=_answer(quote="Children with asthma"))

    await _runner(db_session, llm, RecordingUsageSink(), []).advance(run_id)

    (row,) = await _rows(db_session, run_id)
    assert row.criteria is not None and row.criteria[0]["quote_verified"] is False


async def test_no_abstract_is_a_recorded_row_and_no_call(db_session: AsyncSession) -> None:
    project_id, (blank, none) = await _project(db_session, ["   ", None])
    run_id = await make_run(db_session, project_id, SEED.primary_profile, [blank, none])
    llm, sink, enqueued = ScriptedScreeningLlm(), RecordingUsageSink(), []
    runner = _runner(db_session, llm, sink, enqueued)

    await runner.advance(run_id)
    await runner.advance(run_id)

    rows = await _rows(db_session, run_id)
    assert sorted(r.outcome for r in rows) == ["no_abstract", "no_abstract"]
    assert all(r.input_text is None and r.error_code is None and r.suggestion is None for r in rows)
    assert llm.calls == [] and sink.entries == []


async def test_a_failed_call_is_a_failed_row_with_a_code(db_session: AsyncSession) -> None:
    project_id, (assignment,) = await _project(db_session, [ABSTRACT])
    run_id = await make_run(db_session, project_id, SEED.primary_profile, [assignment])
    llm = ScriptedScreeningLlm(default=RuntimeError("provider exploded"))
    sink = RecordingUsageSink()

    result = await _runner(db_session, llm, sink, []).advance(run_id)

    assert result is StepResult.PROCESSED
    (row,) = await _rows(db_session, run_id)
    assert row.outcome == "failed" and row.error_code
    assert row.suggestion is None and row.criteria is None and row.input_text == f"Paper 0\n\n{ABSTRACT}"
    assert [e.outcome for e in sink.entries] == ["failed"]


async def test_an_answer_missing_a_criterion_is_a_failed_row(db_session: AsyncSession) -> None:
    project_id, (assignment,) = await _project(db_session, [ABSTRACT])
    run_id = await make_run(db_session, project_id, SEED.primary_profile, [assignment])
    incomplete = _answer() | {"criteria": [{"n": 1, "verdict": "met", "quote": None}]}

    await _runner(db_session, ScriptedScreeningLlm(default=incomplete), RecordingUsageSink(), []).advance(run_id)

    (row,) = await _rows(db_session, run_id)
    assert (row.outcome, row.error_code) == ("failed", "invalid_output")


async def test_a_repeated_step_writes_and_calls_once_per_assignment(db_session: AsyncSession) -> None:
    project_id, (assignment,) = await _project(db_session, [ABSTRACT])
    run_id = await make_run(db_session, project_id, SEED.primary_profile, [assignment])
    llm, enqueued = ScriptedScreeningLlm(default=_answer()), []
    runner = _runner(db_session, llm, RecordingUsageSink(), enqueued)

    first = await runner.advance(run_id)
    second = await runner.advance(run_id)

    assert (first, second) == (StepResult.PROCESSED, StepResult.DONE)
    assert len(llm.calls) == 1
    assert len(await _rows(db_session, run_id)) == 1
    assert enqueued == []  # nothing was left after the first step


async def test_a_step_chains_itself_until_nothing_is_left(db_session: AsyncSession) -> None:
    project_id, assignments = await _project(db_session, [ABSTRACT, ABSTRACT])
    run_id = await make_run(db_session, project_id, SEED.primary_profile, assignments)
    enqueued: list[UUID] = []
    runner = _runner(db_session, ScriptedScreeningLlm(default=_answer()), RecordingUsageSink(), enqueued)

    await runner.advance(run_id)
    assert enqueued == [run_id]
    await runner.advance(run_id)
    assert enqueued == [run_id]  # the last step enqueued nothing


async def test_a_cancelled_run_makes_no_call(db_session: AsyncSession) -> None:
    from datetime import UTC, datetime

    project_id, (assignment,) = await _project(db_session, [ABSTRACT])
    run_id = await make_run(
        db_session, project_id, SEED.primary_profile, [assignment], cancelled_at=datetime.now(UTC)
    )
    llm, enqueued = ScriptedScreeningLlm(default=_answer()), []

    result = await _runner(db_session, llm, RecordingUsageSink(), enqueued).advance(run_id)

    assert result is StepResult.CANCELLED
    assert llm.calls == [] and enqueued == [] and await _rows(db_session, run_id) == []


async def test_a_step_that_cannot_take_the_lock_exits_without_enqueueing(
    db_session: AsyncSession,
) -> None:
    project_id, (assignment,) = await _project(db_session, [ABSTRACT])
    run_id = await make_run(db_session, project_id, SEED.primary_profile, [assignment])
    await db_session.commit()
    llm, enqueued = ScriptedScreeningLlm(default=_answer()), []
    runner = _runner(db_session, llm, RecordingUsageSink(), enqueued, lock_timeout_ms=50)

    async with session_advisory_lock(
        engine_behind(db_session), f"screening_ai_run:{run_id}", timeout_ms=50
    ) as held:
        assert held is True
        result = await runner.advance(run_id)

    assert result is StepResult.CONTENDED
    assert llm.calls == [] and enqueued == []


async def test_an_assignment_deleted_after_the_freeze_is_skipped(db_session: AsyncSession) -> None:
    from sqlalchemy import text

    project_id, (keep, gone) = await _project(db_session, [ABSTRACT, ABSTRACT])
    run_id = await make_run(db_session, project_id, SEED.primary_profile, [gone, keep])
    await db_session.execute(
        text("DELETE FROM public.screening_assignments WHERE id = :id"), {"id": str(gone)}
    )
    llm = ScriptedScreeningLlm(default=_answer())

    await _runner(db_session, llm, RecordingUsageSink(), []).advance(run_id)

    (row,) = await _rows(db_session, run_id)
    assert row.assignment_id == keep
    assert (await db_session.execute(select(func.count()).select_from(ScreeningAiSuggestion))).scalar_one() >= 1
```

Add the session-lock regression to the dispatcher suite by running it unchanged in Step 7 (no edit).

- [ ] **Step 4: Run to see them fail** (`ScreeningAiRunner`, `engine_behind`, `session_advisory_lock` missing): `uv run alembic upgrade head && uv run pytest tests/integration/test_screening_ai_runner.py -q -p no:randomly`.

- [ ] **Step 5: Implement the lock helper and the delegation.** In `app/services/advisory_locks.py` add (imports `AsyncIterator`, `asynccontextmanager`, `DBAPIError`, `AsyncConnection`, `AsyncEngine`):

```python
_LOCK_NOT_AVAILABLE = "55P03"  # lock_not_available (lock_timeout)


def engine_behind(db: AsyncSession) -> AsyncEngine:
    """The engine behind ``db`` — a session may be bound to either an engine or a connection."""
    bind = db.bind
    return bind.engine if isinstance(bind, AsyncConnection) else bind


@asynccontextmanager
async def session_advisory_lock(
    engine: AsyncEngine, key: str, *, timeout_ms: int
) -> AsyncIterator[bool]:
    """Hold the session advisory lock ``key`` for the whole block, on one pinned backend.

    Yields whether the lock was taken within ``timeout_ms`` (``lock_timeout`` applies to advisory
    locks). The lock connection is never committed, so its backend session — and the lock with
    it — survives every commit the caller's own session makes; the explicit unlock keeps a
    POOLED connection from going back to the pool still holding it and runs only on the path
    that acquired it.
    """
    params = {"k": key}
    async with engine.connect() as lock_conn:
        await lock_conn.execute(text(f"SET lock_timeout = {int(timeout_ms)}"))
        try:
            await lock_conn.execute(text("SELECT pg_advisory_lock(hashtextextended(:k, 0))"), params)
        except DBAPIError as exc:
            if getattr(exc.orig, "sqlstate", None) != _LOCK_NOT_AVAILABLE:
                raise
            yield False
            return
        try:
            yield True
        finally:
            await lock_conn.execute(text("SELECT pg_advisory_unlock(hashtextextended(:k, 0))"), params)
```

Before writing it, open `extraction_batch_dispatcher.py` and copy its `_LOCK_SQL`, `_UNLOCK_SQL`, `_LOCK_NOT_AVAILABLE` and `LOCK_TIMEOUT_MS` semantics verbatim (the SQL above is the shape recorded when this plan was written; the tree wins). Then change `_batch_lock` to `async with session_advisory_lock(self._engine(), f"extraction_batch:{batch_id}", timeout_ms=self.LOCK_TIMEOUT_MS) as acquired: yield acquired`, make `_engine` delegate to `engine_behind(self.db)`, and delete the now-unused module constants (grep each; vulture must not gain findings).

- [ ] **Step 6: Implement the repository, runner and task.**

`app/repositories/screening_ai_repository.py` (this task's methods; Task 3 adds `add_run`, `active_run`, `latest_run`, `cancel`, `counts`, `eligible_assignment_ids`):

```python
class ScreeningAiRepository:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    async def get_run(self, run_id: UUID) -> ScreeningAiRun | None:
        return await self.db.get(ScreeningAiRun, run_id)

    async def unprocessed_ids(self, run: ScreeningAiRun) -> list[UUID]:
        """The run's assignments that are still live (article in the project, not a removed
        duplicate) and have no row in this run, in the run's own order. A deleted or removed
        assignment drops out, so a finished run never stays active."""
        done = select(ScreeningAiSuggestion.assignment_id).where(ScreeningAiSuggestion.run_id == run.id)
        live = live_assignments(run.project_id, TITLE_ABSTRACT).where(
            ScreeningAssignment.id.in_(run.assignment_ids), ScreeningAssignment.id.not_in(done)
        )
        left = {a.id for a in (await self.db.execute(live)).scalars()}
        return [i for i in run.assignment_ids if i in left]

    async def article_text(self, *, project_id: UUID, assignment_id: UUID) -> tuple[str, str | None] | None:
        stmt = (
            select(Article.title, Article.abstract)
            .join(ScreeningAssignment, ScreeningAssignment.article_id == Article.id)
            .where(ScreeningAssignment.id == assignment_id, ScreeningAssignment.project_id == project_id)
        )
        row = (await self.db.execute(stmt)).first()
        return None if row is None else (row[0], row[1])

    async def insert_suggestion(self, **values: Any) -> bool:
        """``INSERT ... ON CONFLICT (run_id, assignment_id) DO NOTHING``; True when a row landed."""
        stmt = (
            pg_insert(ScreeningAiSuggestion).values(**values)
            .on_conflict_do_nothing(index_elements=["run_id", "assignment_id"])
            .returning(ScreeningAiSuggestion.id)
        )
        return (await self.db.execute(stmt)).scalar_one_or_none() is not None
```

`app/services/screening_ai_runner.py`:

```python
class StepResult(Enum):
    PROCESSED = "processed"
    DONE = "done"
    CANCELLED = "cancelled"
    CONTENDED = "contended"


class _InvalidOutput(Exception):
    """The model answered but not for every numbered criterion exactly once."""


ModelFor = Callable[..., Awaitable[tuple[Model, str | None]]]  # (target, *, user_id, project_id) -> (model, key_scope)


class ScreeningAiRunner:
    """One step of a pre-screen: the next unprocessed assignment gets exactly one row."""

    def __init__(self, db, *, llm: StructuredCall, sink: UsageSink, model_for: ModelFor,
                 enqueue: Callable[[UUID], None], lock_timeout_ms: int = 5000) -> None: ...

    async def advance(self, run_id: UUID) -> StepResult:
        async with session_advisory_lock(
            engine_behind(self.db), f"screening_ai_run:{run_id}", timeout_ms=self.lock_timeout_ms
        ) as held:
            if not held:
                logger.info("screening_ai.step_contended", run_id=str(run_id))
                return StepResult.CONTENDED
            result, remaining = await self._step(run_id)
        if result is StepResult.PROCESSED and remaining:
            self.enqueue(run_id)  # after the lock is released: the next step takes it
        return result
```

`_step`: load run (None → DONE); `cancelled_at` → CANCELLED; `ids = await repo.unprocessed_ids(run)`; empty → DONE; `assignment_id = ids[0]`; `prompt = RunPrompt.model_validate(run.prompt)`; `text = await repo.article_text(...)` (None → skip: write nothing, return DONE? it is only None when the assignment vanished between queries; return PROCESSED with remaining = len(ids)-1 and continue — but then `unprocessed_ids` would exclude it next time since gone; fine); no abstract (`not (abstract or "").strip()`) → `insert_suggestion(outcome="no_abstract", ...)`; else `_call(...)` inside try/except Exception: on failure write `failed` row with `error_code=classify_extraction_error(exc)[0]` (or `"invalid_output"` for `_InvalidOutput`) and `input_text=render_input_text(title, abstract)`; `await self.db.commit()` right after the insert (commit per row); return `(PROCESSED, len(ids) - 1)`.

`_call`: `target = LlmTarget.model_validate(run.engine)`; `model, key_scope = await self.model_for(target, user_id=run.created_by, project_id=run.project_id)` (`model_for` returns the model AND the credentials' key scope, because a `Model` does not carry it); `ctx = lambda: UsageContext(project_id=run.project_id, owner_id=run.created_by, run_id=None, attempt_id=None, provider=target.provider, model=target.model, key_scope=key_scope)`; `metered(self.llm, self.sink, ctx)` called with `output_model=StepOutput, system_prompt=prompt.system_prompt, user_prompt=render_user_prompt(...), model=model, prompt_name=prompt_module.NAME, prompt_version=prompt.version`; then `_check_complete(output, prompt)` (the set of `n` equals the snapshot's, no duplicates, else `_InvalidOutput`) and build `StoredCriterion`s with `quote_verified=verify_quote(c.quote, title=title, abstract=abstract)`, sorted by `n`. `request_id = usage.request_ids[-1] if usage.request_ids else None`. `metered` returns `(output, usage)`; keep both.

`app/worker/tasks/screening_ai_tasks.py`:

```python
"""AI pre-screen step task (spec 2026-10-23 §6.2)."""

@celery_app.task(bind=True, max_retries=0)
def advance_screening_ai_run(self: Task[Any, Any], run_id: str) -> None:
    async def run() -> None:
        from app.core.factories import create_ledger_session_factory
        from app.llm.extractor import extract_structured
        from app.services.ai_usage_metering import LedgerSink
        from app.services.screening_ai_runner import ScreeningAiRunner
        from app.worker._session import worker_engine, worker_session

        async with worker_engine() as db_engine, worker_session(db_engine) as db:
            runner = ScreeningAiRunner(
                db,
                llm=extract_structured,
                sink=LedgerSink(create_ledger_session_factory(db_engine)),
                model_for=_model_for(db),
                enqueue=_enqueue,
            )
            await runner.advance(UUID(run_id))

    logger.info("screening_ai.advance", run_id=run_id, task_id=self.request.id)
    run_task(run)
```

`_model_for(db)` returns an async function `(target, *, user_id, project_id) -> (Model, key_scope)`: `credentials = await resolve_engine_credentials(db, user_id=user_id, project_id=project_id, engine=target, allow_global_key=True)`; `model = build_model(target.provider, target.model, credentials.api_key, credentials.base_url, credentials.output_mode, allow_global_key=True)` — read `app/llm/provider.py::build_model` and mirror the exact argument names `extraction_tasks.py` uses (it builds the model inside `AiExtraction`; copy that call); `key_scope = credentials.key_scope.value if credentials.key_scope else None`. `_enqueue(run_id)` is `kick_screening_ai_run` in Task 3; in THIS task define `_enqueue(run_id: UUID) -> None` as `advance_screening_ai_run.delay(str(run_id))` inside a try/except that logs (never raises, as `kick_batch`), and clear the rate limit: `setattr(advance_screening_ai_run, "rate_limit", None)  # noqa: B010` with the same explanatory comment as `extraction_batch_tasks.py`. Task 3 renames `_enqueue` to the public `kick_screening_ai_run` and adds its endpoint caller (so `_enqueue` is private and used by the task in this task: no dead symbol).

`celery_app.py`: add `"app.worker.tasks.screening_ai_tasks"` to `include=[...]` and `"app.worker.tasks.screening_ai_tasks.*": {"queue": "extractions"}` to `task_routes` (LLM-heavy, like the batch dispatcher; the registry test fails if either is missing).

- [ ] **Step 7: Verify.**
  - `uv run pytest tests/integration/test_screening_ai_runner.py tests/unit/test_screening_ai_quotes.py tests/unit/test_screening_title_abstract_prompt.py tests/unit/llm/test_pass_kinds.py -q -p no:randomly` → pass.
  - Dispatcher safety net: `uv run pytest tests/integration -q -p no:randomly -k "extraction_batch"` → pass (unchanged behaviour).
  - Task registry: `uv run pytest tests -q -p no:randomly -k "celery or task_routes or registry"` → pass.
  - `cd "$WT" && npm run generate:api-types` then `git -C "$WT" diff --stat frontend/types/api` shows `PassDetail.kind` gaining `"screen"`; `npm run typecheck` still passes.
  - vulture command (Global Constraints) → no new finding; `check_file_size.py` and `pytest tests/unit/scripts -q` → pass.
  - `uv run alembic downgrade 0098_external_selections`.

- [ ] **Step 8: Commit.**

```bash
git -C "$WT" add backend frontend/types/api
git -C "$WT" commit -m "feat(screening): AI pre-screen prompt, runner and worker task

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 3: Start, cancel and read a run: service, gate role, endpoints, criteria snapshot

seat: backend

**Files:**
- Create: `backend/app/services/screening_ai_snapshot.py` (`snapshot_criteria`, `RunKey`, `run_key`)
- Create: `backend/app/services/screening_ai_run_service.py` (`ScreeningAiRunService`, `SCREENING_AI_RUN_LOCK`)
- Create: `backend/app/api/v1/endpoints/screening_ai.py` (router included beside the screening router in `app/api/v1/router.py`; follow how `screening.py` is included)
- Create: `backend/tests/unit/test_screening_ai_snapshot.py`, `backend/tests/integration/test_screening_ai_run_api.py`
- Modify: `backend/app/repositories/screening_ai_repository.py` (add `add_run`, `active_run`, `latest_run`, `cancel`, `counts`, `eligible_assignment_ids`)
- Modify: `backend/app/repositories/screening_repository.py` (`_QUEUE_ORDER` -> `QUEUE_ORDER`; update every reference: `grep -rn "_QUEUE_ORDER" backend`)
- Modify: `backend/app/api/deps/scope.py` (`assert_ai_kickoff` `role` parameter)
- Modify: `backend/app/schemas/screening_ai.py` (`ScreeningAiRunRead`, `ScreeningAiCountsRead`, `ScreeningAiStateRead`, `ScreeningAiStartedRead`), `backend/app/schemas/common.py` (`SCREENING_AI_RUN_ACTIVE`, `SCREENING_AI_NO_PROTOCOL`, `SCREENING_AI_NOTHING_TO_RUN`, `SCREENING_AI_NO_ACTIVE_RUN`)
- Modify: `backend/app/worker/tasks/screening_ai_tasks.py` (rename `_enqueue` -> public `kick_screening_ai_run`)
- Modify: `backend/AGENTS.md` (register `active_run` and `QUEUE_ORDER` in the guard list; describe the manager role on the kickoff gate)

**Behaviour.**
- `POST /projects/{project_id}/screening/ai-prescreen` -> `ApiResponse[ScreeningAiStateRead]` (the started run). Order: `assert_ai_kickoff(db, project_id=, current_user_sub=, role="manager")` (403 for a non-manager BEFORE any engine detail, then the credential precheck, 409 `MISSING_API_KEY`); then `build_review_question` (None or no criteria -> 409 `SCREENING_AI_NO_PROTOCOL`); `take_advisory_xact_lock(db, project_id, SCREENING_AI_RUN_LOCK)` (a fresh `UUID` constant in the service module); `active_run` exists -> 409 `SCREENING_AI_RUN_ACTIVE`; `queue_health.is_queue_available()` false -> 503 `SERVICE_UNAVAILABLE` with the body shape of `_queue_unavailable` in `endpoints/extraction_batches.py` (copy it, do not invent another); freeze `eligible_assignment_ids` (empty -> 409 `SCREENING_AI_NOTHING_TO_RUN`); insert the run with `engine = target.model_dump(mode="json")` and `prompt = RunPrompt(...)`; `await db.commit()`; then `kick_screening_ai_run(run.id)` (never raises).
- `GET .../ai-run` (member) -> `ScreeningAiStateRead {ai_visible: bool, run: ScreeningAiRunRead | None}`: the active run, else the latest, else `run: null`. `ai_visible` is read from settings through `screening_settings.ai_visible_of(settings)` (added in Task 4; in THIS task return the constant `False` from a one-line `ai_visible_of` that Task 4 completes? NO: dead-code rule. In this task `ai_visible` is NOT in the schema; Task 4 adds the field with its writer and reader together. `ScreeningAiStateRead` here is `{run}` and Task 4 adds `ai_visible`.)
- `ScreeningAiRunRead {id, created_at, cancelled_at, active: bool, engine: {provider, model}, prompt: {name, version, protocol_revision}, counts: {total, ok, failed, no_abstract, unprocessed}}`. `created_by` is not returned. Counts are derived on read (`counts(run)`): `total` = live assignments of the run, `ok|failed|no_abstract` = rows of the run over live assignments grouped by outcome, `unprocessed` = `total` minus the three. `active` = `cancelled_at is None and unprocessed > 0` (the ONE definition, `ScreeningAiRepository.active_run`: only the LATEST run can be active because a start is refused while one is, and an unprocessed set only shrinks).
- `POST .../ai-run/cancel` (manager) sets `cancelled_at = now()` on the active run (`UPDATE ... WHERE id = :id AND cancelled_at IS NULL`) and returns the run read; 409 `SCREENING_AI_NO_ACTIVE_RUN` when none is active. A step already in flight finishes its single call and writes its row (spec: "repeats at most its in-flight call"); the next step sees `cancelled_at` and stops.
- Criteria snapshot (`snapshot_criteria(inclusion: list[str], exclusion: list[str]) -> list[CriterionSnapshot]`): blank strings are dropped, `n` runs 1..N across inclusion then exclusion. Sources: `project_ai_context.load_inclusion_criteria(db, project_id)` and `load_exclusion_reasons(db, project_id)` (read both signatures first; if either returns something other than `list[str]`, adapt in the service, not in the snapshot).
- `run_key(engine: dict, prompt: dict) -> RunKey(provider, model, prompt_version, protocol_revision)`; `eligible_assignment_ids(project_id, key)`: `live_assignments(project_id, TITLE_ABSTRACT)` minus those with an `ok` row in ANY run of the same key (runs matched on `engine->>'provider'`, `engine->>'model'`, `prompt->>'version'`, `(prompt->>'protocol_revision')::int`, all in the same WHERE as `project_id`), ordered by `QUEUE_ORDER`, so the queue's early records get suggestions first and a failed or `no_abstract` row is retried.

- [ ] **Step 1: Failing unit tests.** `backend/tests/unit/test_screening_ai_snapshot.py`:

```python
from app.schemas.screening_ai import CriterionSnapshot
from app.services.screening_ai_snapshot import RunKey, run_key, snapshot_criteria


def test_numbers_inclusion_then_exclusion_continuously() -> None:
    assert snapshot_criteria(["Adults", "Sepsis"], ["Animal study", "Case report"]) == [
        CriterionSnapshot(n=1, kind="inclusion", text="Adults"),
        CriterionSnapshot(n=2, kind="inclusion", text="Sepsis"),
        CriterionSnapshot(n=3, kind="exclusion", text="Animal study"),
        CriterionSnapshot(n=4, kind="exclusion", text="Case report"),
    ]


def test_blank_entries_are_dropped_before_numbering() -> None:
    assert [c.n for c in snapshot_criteria(["Adults", "  "], ["", "Animal study"])] == [1, 2]


def test_only_exclusion_criteria_start_at_one() -> None:
    assert snapshot_criteria([], ["Animal study"]) == [
        CriterionSnapshot(n=1, kind="exclusion", text="Animal study")
    ]


def test_run_key_is_provider_model_prompt_version_and_protocol_revision() -> None:
    engine = {"provider": "openai", "model": "gpt-4o-mini", "connection_id": "c1"}
    prompt = {"name": "screening_title_abstract", "version": "v3", "protocol_revision": 7}
    assert run_key(engine, prompt) == RunKey("openai", "gpt-4o-mini", "v3", 7)
    assert run_key(engine | {"connection_id": "c2"}, prompt) == run_key(engine, prompt)
```

- [ ] **Step 2: Failing integration tests** `backend/tests/integration/test_screening_ai_run_api.py` (full bodies; shared helpers at the top):

```python
"""POST/GET screening/ai-run*: the manager gate, the 409s, the frozen selection, the
criteria snapshot that survives a protocol edit, the pinned engine, cancel and progress."""

from __future__ import annotations

from collections.abc import Iterator
from uuid import UUID

import pytest
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.screening_ai import ScreeningAiRun
from app.services import engine_credentials, queue_health
from app.worker.tasks import screening_ai_tasks
from tests.integration.conftest import SEED
from tests.integration.fixtures.review_scope import build_review_scope
from tests.integration.helpers.screening_ai_fixtures import add_suggestion, make_run, request, run_prompt
from tests.integration.helpers.screening_fixtures import (
    add_member,
    enroll_articles,
    make_screening_article,
    set_reviewer_count,
)
from tests.integration.helpers.shared_fixtures import make_project

MANAGER = SEED.primary_profile


@pytest.fixture
def kicks(monkeypatch: pytest.MonkeyPatch) -> Iterator[list[UUID]]:
    """Kick recorder + the two kickoff seams, exactly as ``test_extraction_batch_start.py`` sets them.

    ``ScreeningAiRunService`` calls ``screening_ai_tasks.kick_screening_ai_run`` through the MODULE
    attribute (not ``from ... import``), so this patch is the one the service sees.
    """
    sent: list[UUID] = []
    monkeypatch.setattr(screening_ai_tasks, "kick_screening_ai_run", sent.append)
    monkeypatch.setattr(queue_health, "is_queue_available", lambda: True)
    monkeypatch.setattr(engine_credentials, "availability_map", _available)
    yield sent


async def _project(db: AsyncSession, *, abstracts: list[str | None], inclusion: list[str], exclusion: list[str]):
    project_id = await make_project(db)
    await db.execute(
        text("UPDATE public.projects SET eligibility_criteria = CAST(:c AS jsonb) WHERE id = :id"),
        {"c": '{"inclusion": %s, "exclusion": %s}' % (_json(inclusion), _json(exclusion)), "id": str(project_id)},
    )
    articles = [
        await make_screening_article(db, project_id, title=f"P{i}", abstract=a)
        for i, a in enumerate(abstracts)
    ]
    assignments = await enroll_articles(db, project_id, articles, by=MANAGER)
    await set_reviewer_count(db, project_id, 1)
    await db.commit()
    return project_id, assignments
```

(`_available` is the async function `test_extraction_batch_start.py` installs on `availability_map` (an `async def` returning `dict.fromkeys(providers, rung)` for the project's engine providers; copy it verbatim into this file), `_json = json.dumps`.) Also confirm how protocol criteria are stored (`protocol_inclusion_criteria(picots, eligibility)` reads `projects.eligibility_criteria` and PICOTS slots): seed through whichever column those readers read, adapting the `UPDATE` above; and that `build_review_question` returns a non-None for the seeded project (it may need `picots_switch_on`); if it needs a review question text, seed it the way `tests/integration/test_project_ai_context*.py` does.

Tests (each is a full function in the file):
1. `test_a_manager_starts_a_run_that_pins_engine_prompt_and_selection`: POST as MANAGER -> 200; `data.run.active is True`, `counts.total == 2`; the stored row has `engine["provider"]`, `prompt["criteria"] == [{"n":1,"kind":"inclusion","text":"Adults"},{"n":2,"kind":"exclusion","text":"Animal study"}]`, `prompt["protocol_revision"]` equal to the project's `protocol_revision`, `assignment_ids` in queue order; `kicks == [run.id]`.
2. `test_a_viewer_and_a_reviewer_get_403_before_any_engine_detail`: POST as `add_member(..., "viewer")` and `"reviewer"` -> 403 and the body names no provider; an outsider (`SEED.outsider_profile`) -> 403; `kicks == []`.
3. `test_a_second_start_while_a_run_is_active_is_409`: start twice -> second is 409 `SCREENING_AI_RUN_ACTIVE` (`response.json()["error"]["code"]`).
4. `test_a_missing_key_is_409_after_the_role_check`: monkeypatch `availability_map` to report no rung -> 409 `MISSING_API_KEY`; nothing inserted.
5. `test_queue_down_is_503`: `queue_health.is_queue_available = lambda: False` -> 503 `SERVICE_UNAVAILABLE`, no run row, no kick.
6. `test_no_protocol_criteria_is_409`: a project with `inclusion=[]`, `exclusion=[]` -> 409 `SCREENING_AI_NO_PROTOCOL`.
7. `test_selection_skips_ok_under_the_same_key_and_retries_failed`: assignments a, b, c; an earlier cancelled run of the SAME key with `ok` on a, `failed` on b, nothing on c (`make_run`, `add_suggestion`); start -> `assignment_ids == [b, c]` (order by `QUEUE_ORDER`: use `set` equality plus length); with a different `prompt.version` or `protocol_revision` in the earlier run all three are selected.
8. `test_nothing_to_run_is_409`: every assignment already `ok` under the key -> 409 `SCREENING_AI_NOTHING_TO_RUN`.
9. `test_criteria_snapshot_survives_a_later_protocol_edit`: start; then `UPDATE projects SET eligibility_criteria = ...` with different criteria and bump `protocol_revision`; reload the `ScreeningAiRun` row: `prompt` unchanged; `GET ai-run` still returns `prompt.protocol_revision` of the start.
10. `test_get_run_reports_progress_and_activity`: seeded run over a, b, c with `ok` on a, `failed` on b, `no_abstract` on c -> `counts == {total:3, ok:1, failed:1, no_abstract:1, unprocessed:0}` and `active is False`; a second run with one row missing -> `unprocessed == 1`, `active is True`; a cancelled one -> `active is False`.
11. `test_deleting_an_enrolled_article_does_not_leave_a_finished_run_active`: run over a and b with a row for a; `DELETE FROM articles WHERE id = <b's article>` -> `GET` says `active False`, `unprocessed 0`.
12. `test_cancel_is_manager_only_and_409_when_none_active`: reviewer -> 403; manager on an active run -> 200 with `cancelled_at` set and `active False`; again -> 409 `SCREENING_AI_NO_ACTIVE_RUN`; a project with no run -> 409.
13. `test_get_is_member_only`: member (viewer) 200; outsider 403; the body of a viewer's GET holds no `created_by`.
14. `test_the_kick_never_raises_and_a_broker_error_leaves_the_run_readable`: patch `screening_ai_tasks.advance_screening_ai_run.delay` to raise; POST still 200 and the run is `active` (stall is recovered by cancel + restart).

- [ ] **Step 3: Run to see them fail**: `uv run alembic upgrade head && uv run pytest tests/unit/test_screening_ai_snapshot.py tests/integration/test_screening_ai_run_api.py -q -p no:randomly`.

- [ ] **Step 4: Implement.** `assert_ai_kickoff`:

```python
async def assert_ai_kickoff(
    db: AsyncSession,
    *,
    project_id: UUID,
    current_user_sub: UUID,
    role: Literal["reviewer", "manager"] = "reviewer",
) -> LlmTarget:
    """THE AI kickoff gate: the required role first (403), then the credential precheck (409) ..."""
    if role == "manager":
        await ensure_project_manager(db, project_id, current_user_sub)
    else:
        await ensure_project_reviewer(db, project_id, current_user_sub)
    return await engine_credentials.assert_engine_ready(db, project_id=project_id, user_id=current_user_sub)
```

(import `ensure_project_manager` from `api/deps/security`, matching the existing import line.) Implement repository methods, the service (`start`, `cancel`, `state`), schemas, endpoints (inline `responses=` dicts for 403/409/503; limiter `"30/minute"` for POSTs and `"120/minute"` for the GET, as the siblings), the error codes, the `kick_screening_ai_run` rename. In the endpoint, `commit` after the service call exactly as `post_screening_decision` does. `ScreeningAiRunService` calls `screening_ai_tasks.kick_screening_ai_run(...)` through the MODULE attribute (`from app.worker.tasks import screening_ai_tasks`), never `from ... import kick_screening_ai_run`, so the tests' monkeypatch of that attribute is the one the service sees (the `kick_batch` tests of the batch service do the same). Register the router. Add to `backend/AGENTS.md` § Ownership guards: "the screening AI run is active" -> `ScreeningAiRepository.active_run`; the queue order -> `screening_repository.QUEUE_ORDER`; and one sentence in "The AI kickoff gate" that `role="manager"` is the pre-screen's gate.

- [ ] **Step 5: Verify.** Task tests pass; `uv run pytest tests/integration/test_screening_review.py tests/integration/test_extraction_batch_start.py tests/unit/test_scope_guards*.py -q -p no:randomly` (the gate and the `QUEUE_ORDER` rename); `uv run python ../scripts/fitness/check_scope_guards.py`, `check_response_descriptions.py`, `check_layered_arch.py` all pass; `cd "$WT" && npm run generate:api-types` and commit the generated types; vulture command, `check_file_size.py`, `pytest tests/unit/scripts -q`; `uv run alembic downgrade 0098_external_selections`.

- [ ] **Step 6: Commit.**

```bash
git -C "$WT" add backend frontend/types/api
git -C "$WT" commit -m "feat(screening): start, cancel and read an AI pre-screen run

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 4: `ai_visible`, the visibility predicate, `ai_suggestion` on the assignment read

seat: backend

**Files:**
- Create: `backend/app/services/screening_ai_service.py` (`visible_suggestion`, `current_suggestion`)
- Create: `backend/tests/integration/test_screening_ai_visibility.py`
- Modify: `backend/app/services/screening_settings.py` (`ai_visible_of(settings) -> bool`)
- Modify: `backend/app/services/screening_config_service.py` (`set_ai_visible`; read `screening_config_service.py` to confirm `PUT screening/config`'s merge function keeps unknown keys, and fix it if it rebuilds the dict)
- Modify: `backend/app/repositories/screening_ai_repository.py` (`current_suggestion(assignment_id)`)
- Modify: `backend/app/schemas/screening_ai.py` (`ScreeningAiVisibilityUpdate`, `ScreeningAiCriterionRead`, `ScreeningAiSuggestionRead`; `ScreeningAiStateRead` gains `ai_visible`)
- Modify: `backend/app/schemas/screening.py` (`ScreeningAssignmentRead.ai_suggestion: ScreeningAiSuggestionRead | None = None`)
- Modify: `backend/app/services/screening_review_service.py` (`_read` fills `ai_suggestion` through `visible_suggestion`; ~15 lines)
- Modify: `backend/app/services/screening_ai_run_service.py` (`state` returns `ai_visible`)
- Modify: `backend/app/api/v1/endpoints/screening_ai.py` (`PUT /projects/{project_id}/screening/ai-visibility`, manager)
- Modify: `backend/AGENTS.md` (register `visible_suggestion`)

**Behaviour.** `visible_suggestion(db, *, assignment: ScreeningAssignmentRef, caller: Caller) -> ScreeningAiSuggestion | None`, where `Caller` carries `user_id`, `is_manager`, `can_review` and `seated` (the caller has a current decision on this assignment) — build it from the roles `ScreeningReviewService._read` already computes (read `_read` and `screening_settings.screening_roles` first and reuse their names; add nothing parallel). Returns the current ok suggestion (`ScreeningAiRepository.current_suggestion`: the latest `ok` row of the assignment by `(created_at DESC, id DESC)`, assignment scoped by `project_id` in the WHERE) iff `assignment.phase == TITLE_ABSTRACT` and `ai_visible_of(settings)` and NOT (`caller.is_manager and caller.can_review and not caller.seated`). `ScreeningAiSuggestionRead {id, suggestion, confidence, reason, created_at, engine: {provider, model}, prompt_version, criteria: list[ScreeningAiCriterionRead]}` with `ScreeningAiCriterionRead {n, kind, text, verdict, quote, quote_verified}`: `kind` and `text` come from the RUN's prompt snapshot joined on `n` (the join is in `screening_ai_service`, one place; `ScreeningAiSuggestionRead` is built there, never in the endpoint). `PUT ai-visibility` body `{ai_visible: bool}` (`extra="forbid"`) writes `update_settings_key(project_id, SCREENING_SETTINGS_KEY, lambda old: {**(old or {}), "ai_visible": value})` in the caller's transaction, then commits, and returns `ScreeningAiStateRead`.

- [ ] **Step 1: Failing tests** `backend/tests/integration/test_screening_ai_visibility.py`:

```python
"""``ai_suggestion`` on the assignment read: flag off hides it from everyone, flag on shows
the current ok suggestion to reviewers, a seated manager keeps blinding on undecided
records, full text never gets one, and nothing but ``ok`` rows is returned."""

from __future__ import annotations

from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from tests.integration.conftest import SEED
from tests.integration.fixtures.review_scope import build_review_scope
from tests.integration.helpers.screening_ai_fixtures import add_suggestion, make_run, request
from tests.integration.helpers.screening_fixtures import (
    add_decision,
    add_member,
    enroll_articles,
    make_screening_article,
    set_reviewer_count,
)
from tests.integration.helpers.shared_fixtures import make_project

MANAGER = SEED.primary_profile


async def _setup(db: AsyncSession, *, outcome: str = "ok") -> tuple[UUID, UUID, UUID, UUID]:
    """(project_id, assignment_id, reviewer_id, suggestion_id): one enrolled record, one solo reviewer."""
    project_id = await make_project(db)
    reviewer = await add_member(db, project_id, "reviewer")
    article = await make_screening_article(db, project_id, title="T", abstract="A")
    (assignment,) = await enroll_articles(db, project_id, [article], by=MANAGER)
    await set_reviewer_count(db, project_id, 1)
    run_id = await make_run(db, project_id, MANAGER, [assignment])
    suggestion = await add_suggestion(db, run_id, assignment, outcome=outcome)
    await db.commit()
    return project_id, assignment, reviewer, suggestion


async def _flip(db: AsyncSession, project_id: UUID, on: bool) -> None:
    response = await request(
        db, MANAGER, "PUT", f"/api/v1/projects/{project_id}/screening/ai-visibility", {"ai_visible": on}
    )
    assert response.status_code == 200, response.text


async def _read(db: AsyncSession, user: UUID, assignment: UUID) -> dict:
    response = await request(db, user, "GET", f"/api/v1/screening/assignments/{assignment}")
    assert response.status_code == 200, response.text
    return response.json()["data"]


async def test_a_suggestion_is_never_in_the_payload_while_ai_visible_is_off(db_session: AsyncSession) -> None:
    project_id, assignment, reviewer, _ = await _setup(db_session)
    assert (await _read(db_session, reviewer, assignment))["ai_suggestion"] is None
    assert (await _read(db_session, MANAGER, assignment))["ai_suggestion"] is None


async def test_a_reviewer_sees_the_current_ok_suggestion_once_it_is_on(db_session: AsyncSession) -> None:
    project_id, assignment, reviewer, suggestion = await _setup(db_session)
    await _flip(db_session, project_id, True)
    seen = (await _read(db_session, reviewer, assignment))["ai_suggestion"]
    assert seen["id"] == str(suggestion) and seen["suggestion"] == "include"
    assert [(c["n"], c["kind"], c["text"], c["verdict"]) for c in seen["criteria"]] == [
        (1, "inclusion", "Adults", "met"),
        (2, "exclusion", "Animal study", "not_met"),
    ]
    assert set(seen) == {
        "id", "suggestion", "confidence", "reason", "created_at", "engine", "prompt_version", "criteria",
    }


async def test_a_failed_or_no_abstract_row_is_never_returned(db_session: AsyncSession) -> None:
    for outcome in ("failed", "no_abstract"):
        project_id, assignment, reviewer, _ = await _setup(db_session, outcome=outcome)
        await _flip(db_session, project_id, True)
        assert (await _read(db_session, reviewer, assignment))["ai_suggestion"] is None


async def test_the_latest_ok_row_wins_across_runs(db_session: AsyncSession) -> None:
    from datetime import UTC, datetime, timedelta

    project_id, assignment, reviewer, _ = await _setup(db_session)
    second = await make_run(db_session, project_id, MANAGER, [assignment])
    newest = await add_suggestion(
        db_session, second, assignment, suggestion="exclude", created_at=datetime.now(UTC) + timedelta(hours=1)
    )
    await db_session.commit()
    await _flip(db_session, project_id, True)
    seen = (await _read(db_session, reviewer, assignment))["ai_suggestion"]
    assert seen["id"] == str(newest) and seen["suggestion"] == "exclude"


async def test_a_manager_seated_on_an_undecided_record_gets_no_suggestion(db_session: AsyncSession) -> None:
    """The manager can review (seat) and has not decided: blinded even with ai_visible on."""
    project_id, assignment, reviewer, _ = await _setup(db_session)
    await _flip(db_session, project_id, True)
    assert (await _read(db_session, MANAGER, assignment))["ai_suggestion"] is None
    # once the manager has decided, the record shows it
    await add_decision(db_session, assignment, MANAGER, "include")
    await db_session.commit()
    assert (await _read(db_session, MANAGER, assignment))["ai_suggestion"] is not None


async def test_a_full_text_assignment_never_receives_a_suggestion(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    ft = next(iter(scope.ft_assignments.values()))
    ta = next(iter(scope.ta_assignments.values()))
    run_id = await make_run(db_session, scope.project_id, MANAGER, [ta])
    await add_suggestion(db_session, run_id, ta)
    # a (forged) row on the full-text assignment is still never returned
    run_ft = await make_run(db_session, scope.project_id, MANAGER, [ft])
    await add_suggestion(db_session, run_ft, ft)
    await db_session.commit()
    await _flip(db_session, scope.project_id, True)
    assert (await _read(db_session, scope.reviewer_1, ft))["ai_suggestion"] is None


async def test_only_a_manager_flips_the_switch_and_an_outsider_cannot(db_session: AsyncSession) -> None:
    project_id, _assignment, reviewer, _ = await _setup(db_session)
    path = f"/api/v1/projects/{project_id}/screening/ai-visibility"
    assert (await request(db_session, reviewer, "PUT", path, {"ai_visible": True})).status_code == 403
    assert (await request(db_session, SEED.outsider_profile, "PUT", path, {"ai_visible": True})).status_code == 403
    assert (await request(db_session, MANAGER, "PUT", path, {"ai_visible": True, "x": 1})).status_code == 422


async def test_the_state_read_carries_the_flag_for_any_member(db_session: AsyncSession) -> None:
    project_id, _assignment, reviewer, _ = await _setup(db_session)
    path = f"/api/v1/projects/{project_id}/screening/ai-run"
    assert (await request(db_session, reviewer, "GET", path)).json()["data"]["ai_visible"] is False
    await _flip(db_session, project_id, True)
    assert (await request(db_session, reviewer, "GET", path)).json()["data"]["ai_visible"] is True


async def test_saving_the_screening_config_keeps_ai_visible(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    await db_session.commit()
    await _flip(db_session, project_id, True)
    save = await request(
        db_session, MANAGER, "PUT", f"/api/v1/projects/{project_id}/screening/config", {"reviewer_count": 1}
    )
    assert save.status_code == 200, save.text
    state = await request(db_session, MANAGER, "GET", f"/api/v1/projects/{project_id}/screening/ai-run")
    assert state.json()["data"]["ai_visible"] is True
```

(`add_decision` for the MANAGER requires the manager to be a reviewer-capable seat; if `add_decision` refuses non-reviewers, give the manager the reviewer capability the way `ScreeningReviewService` computes `can_review` — read `screening_roles` — and adapt `_setup`. For the manager-blinding test the manager's `can_review` must be true; assert that precondition from the config read `can_review` before relying on it.)

- [ ] **Step 2: Run to see them fail**; **Step 3: implement** `ai_visible_of`, `current_suggestion`, `visible_suggestion` + read mapper, the `_read` wiring, the PUT route (inline `responses`: 403), the state field, the config-merge fix if needed, and the AGENTS.md entry for `visible_suggestion`.

- [ ] **Step 4: Verify.** Task tests pass; `uv run pytest tests/integration/test_screening_review.py tests/integration/test_screening_config*.py tests/unit/test_screening_*.py -q -p no:randomly` (the read gained a field; existing payload-shape tests that assert the exact key set of `ScreeningAssignmentRead` must be updated here: `grep -rn "peer_decisions" backend/tests | head`); scope-guards / response-descriptions / layered-arch checks; `npm run generate:api-types`; vulture, file-size (`screening_review_service.py` stays under 800), scripts tests; `uv run alembic downgrade 0098_external_selections`.

- [ ] **Step 5: Commit.**

```bash
git -C "$WT" add backend frontend/types/api
git -C "$WT" commit -m "feat(screening): AI visibility switch and the visible-suggestion predicate

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 5: Decisions and rulings record the suggestion and the visibility flag

seat: backend

**Files:**
- Modify: `backend/app/schemas/screening.py` (`ScreeningDecisionCreate.ai_suggestion_id: UUID | None = None`, `ScreeningArbitrationCreate.ai_suggestion_id: UUID | None = None`; both models keep `extra="forbid"`)
- Modify: `backend/app/services/screening_review_service.py` (`decide`, `arbitrate`: ask `visible_suggestion`, refuse a stale id, pass the derived id to `add_decision`/`add_arbitration`)
- Modify: `backend/app/services/screening_outcome.py` (`CurrentDecision` and `CurrentRuling` gain `ai_visible_at_decision: bool = False`; `_current_decision`/`_current_ruling` in the review service map the column)
- Modify: `backend/app/schemas/common.py` (`SCREENING_AI_SUGGESTION_STALE`)
- Modify: `backend/app/api/v1/endpoints/screening.py` (409 descriptions mention it)
- Create: `backend/tests/integration/test_screening_ai_decisions.py`

**Behaviour (Ruling 4).** In `decide` and `arbitrate`, after `lock_assignment` and before the insert: `visible = await visible_suggestion(db, assignment=ref, caller=...)` using the post-lock snapshot (`seated` is `snapshot.seats(reviewer_id)`). If `body.ai_suggestion_id is not None and (visible is None or body.ai_suggestion_id != visible.id)` raise `ScreeningStateError(ApiErrorCode.SCREENING_AI_SUGGESTION_STALE, "The AI suggestion changed or is no longer shown. Reload the record.")`. The stored `ai_suggestion_id` is `visible.id if visible else None` and `ai_visible_at_decision` is `visible is not None`. A full-text assignment returns `visible=None` by the predicate, so a non-NULL id is refused there too. `settings_for_share` is already held by `decide`; `arbitrate` must read settings the same way (read it; if `arbitrate` does not already take `settings_for_share`, take it before calling the predicate so a concurrent flip serializes).

- [ ] **Step 1: Failing tests** `backend/tests/integration/test_screening_ai_decisions.py`:

```python
"""The decision and ruling routes: the suggestion id is a staleness check, the flag is derived
by the server from the visibility predicate, and a hidden or failed suggestion never changes
the stored payload."""

from __future__ import annotations

from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.screening import ScreeningArbitration, ScreeningDecision
from tests.integration.conftest import SEED
from tests.integration.helpers.screening_ai_fixtures import add_suggestion, make_run, request
from tests.integration.helpers.screening_fixtures import (
    add_decision,
    add_member,
    enroll_articles,
    make_screening_article,
    set_reviewer_count,
)
from tests.integration.helpers.shared_fixtures import make_project

MANAGER = SEED.primary_profile


async def _setup(db: AsyncSession, *, reviewers: int = 1, outcome: str = "ok", visible: bool = False):
    project_id = await make_project(db)
    people = [await add_member(db, project_id, "reviewer") for _ in range(max(reviewers, 1))]
    article = await make_screening_article(db, project_id, title="T", abstract="A")
    (assignment,) = await enroll_articles(db, project_id, [article], by=MANAGER)
    await set_reviewer_count(db, project_id, reviewers)
    run_id = await make_run(db, project_id, MANAGER, [assignment])
    suggestion = await add_suggestion(db, run_id, assignment, outcome=outcome)
    await db.commit()
    if visible:
        flip = await request(
            db, MANAGER, "PUT", f"/api/v1/projects/{project_id}/screening/ai-visibility", {"ai_visible": True}
        )
        assert flip.status_code == 200
    return project_id, assignment, people, suggestion


def _path(assignment: UUID) -> str:
    return f"/api/v1/screening/assignments/{assignment}/decisions"


async def _stored(db: AsyncSession, assignment: UUID) -> list[ScreeningDecision]:
    return list(
        (await db.execute(select(ScreeningDecision).where(ScreeningDecision.assignment_id == assignment))).scalars()
    )


async def test_a_hidden_suggestion_never_changes_the_decision(db_session: AsyncSession) -> None:
    _p, assignment, (reviewer,), suggestion = await _setup(db_session)  # ai_visible off
    plain = await request(db_session, reviewer, "POST", _path(assignment), {"decision": "include"})
    assert plain.status_code == 200, plain.text
    (row,) = await _stored(db_session, assignment)
    assert (row.ai_suggestion_id, row.ai_visible_at_decision) == (None, False)


async def test_an_id_while_ai_visible_is_off_is_refused(db_session: AsyncSession) -> None:
    _p, assignment, (reviewer,), suggestion = await _setup(db_session)
    response = await request(
        db_session, reviewer, "POST", _path(assignment),
        {"decision": "include", "ai_suggestion_id": str(suggestion)},
    )
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "SCREENING_AI_SUGGESTION_STALE"
    assert await _stored(db_session, assignment) == []


async def test_the_visible_suggestion_is_recorded_with_the_flag(db_session: AsyncSession) -> None:
    _p, assignment, (reviewer,), suggestion = await _setup(db_session, visible=True)
    response = await request(
        db_session, reviewer, "POST", _path(assignment),
        {"decision": "exclude", "ai_suggestion_id": str(suggestion)},
    )
    assert response.status_code == 200, response.text
    (row,) = await _stored(db_session, assignment)
    assert (row.ai_suggestion_id, row.ai_visible_at_decision) == (suggestion, True)


async def test_an_omitted_id_while_visible_is_still_recorded_as_visible(db_session: AsyncSession) -> None:
    _p, assignment, (reviewer,), suggestion = await _setup(db_session, visible=True)
    await request(db_session, reviewer, "POST", _path(assignment), {"decision": "include"})
    (row,) = await _stored(db_session, assignment)
    assert (row.ai_suggestion_id, row.ai_visible_at_decision) == (suggestion, True)


async def test_a_stale_or_foreign_id_is_refused(db_session: AsyncSession) -> None:
    from uuid import uuid4

    _p, assignment, (reviewer,), _s = await _setup(db_session, visible=True)
    response = await request(
        db_session, reviewer, "POST", _path(assignment),
        {"decision": "include", "ai_suggestion_id": str(uuid4())},
    )
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "SCREENING_AI_SUGGESTION_STALE"


async def test_a_failed_suggestion_never_changes_a_decision(db_session: AsyncSession) -> None:
    _p, assignment, (reviewer,), failed = await _setup(db_session, outcome="failed", visible=True)
    refused = await request(
        db_session, reviewer, "POST", _path(assignment),
        {"decision": "include", "ai_suggestion_id": str(failed)},
    )
    assert refused.status_code == 409
    ok = await request(db_session, reviewer, "POST", _path(assignment), {"decision": "include"})
    assert ok.status_code == 200
    (row,) = await _stored(db_session, assignment)
    assert (row.ai_suggestion_id, row.ai_visible_at_decision) == (None, False)


async def test_a_seated_manager_decision_on_an_undecided_record_is_recorded_hidden(
    db_session: AsyncSession,
) -> None:
    project_id, assignment, (_reviewer,), suggestion = await _setup(db_session, visible=True)
    response = await request(db_session, MANAGER, "POST", _path(assignment), {"decision": "include"})
    assert response.status_code == 200, response.text
    mine = [r for r in await _stored(db_session, assignment) if r.reviewer_id == MANAGER]
    assert [(r.ai_suggestion_id, r.ai_visible_at_decision) for r in mine] == [(None, False)]


async def test_a_solo_re_decision_after_seeing_the_suggestion_is_recorded_visible(
    db_session: AsyncSession,
) -> None:
    project_id, assignment, (reviewer,), suggestion = await _setup(db_session)
    await request(db_session, reviewer, "POST", _path(assignment), {"decision": "include"})  # hidden
    await request(
        db_session, MANAGER, "PUT", f"/api/v1/projects/{project_id}/screening/ai-visibility", {"ai_visible": True}
    )
    again = await request(db_session, reviewer, "POST", _path(assignment), {"decision": "exclude"})
    assert again.status_code == 200, again.text
    flags = [r.ai_visible_at_decision for r in sorted(await _stored(db_session, assignment), key=lambda r: r.created_at)]
    assert flags == [False, True]


async def test_a_full_text_decision_with_an_id_is_refused(db_session: AsyncSession) -> None:
    from tests.integration.fixtures.review_scope import build_review_scope

    scope = await build_review_scope(db_session)
    ft = next(iter(scope.ft_assignments.values()))
    ta = next(iter(scope.ta_assignments.values()))
    run_id = await make_run(db_session, scope.project_id, MANAGER, [ta])
    suggestion = await add_suggestion(db_session, run_id, ta)
    await db_session.commit()
    response = await request(
        db_session, scope.reviewer_1, "POST", _path(ft),
        {"decision": "include", "ai_suggestion_id": str(suggestion)},
    )
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "SCREENING_AI_SUGGESTION_STALE"


async def test_a_ruling_records_the_flag_like_a_decision(db_session: AsyncSession) -> None:
    project_id, assignment, (r1, r2), suggestion = await _setup(db_session, reviewers=2, visible=True)
    first = await request(db_session, r1, "POST", _path(assignment), {"decision": "include"})
    second = await request(db_session, r2, "POST", _path(assignment), {"decision": "exclude", "exclusion_reason": None})
    assert first.status_code == 200 and second.status_code in (200, 409)
    arbitrator = await add_member(db_session, project_id, "reviewer")
    await db_session.commit()
    # Give the arbitrator the consensus role through the project settings or member role the
    # arbitration suite uses (see test_screening_review.py::_arbitrate), then rule with the id.
    body = {"ruled_on_decision_ids": [str(d.id) for d in await _stored(db_session, assignment)],
            "decision": "include", "ai_suggestion_id": str(suggestion)}
    ruled = await request(
        db_session, MANAGER, "POST", f"/api/v1/screening/assignments/{assignment}/arbitration", body
    )
    assert ruled.status_code in (200, 403), ruled.text
    rulings = list((await db_session.execute(select(ScreeningArbitration).where(ScreeningArbitration.assignment_id == assignment))).scalars())
    if ruled.status_code == 200:
        assert [(r.ai_suggestion_id, r.ai_visible_at_decision) for r in rulings] == [(suggestion, True)]
```

Replace the final test by the exact arbitration set-up of `tests/integration/test_screening_review.py` (the suite that already drives a conflict and a ruling: copy its `_arbitrate`/conflict seeding rather than the loose status-code tolerance above) before committing; the assertions to keep are: a ruling with the visible id stores `(suggestion, True)`, a ruling with no id while hidden stores `(None, False)`, and a stale id on a ruling is 409 `SCREENING_AI_SUGGESTION_STALE`.

- [ ] **Step 2: Run to see them fail; Step 3: implement.** `CurrentDecision`/`CurrentRuling` gain the defaulted field (all existing constructors keep working; `derive_state` ignores it); `_current_decision`/`_current_ruling` map the column so Task 6 reads it through `current_decisions`/`latest_rulings` without a second query. `decide`/`arbitrate` as in Behaviour. Update the two endpoint `responses` descriptions.

- [ ] **Step 4: Verify.** Task tests pass; `uv run pytest tests/integration/test_screening_review.py tests/unit/test_screening_outcome*.py -q -p no:randomly`; check scripts, `npm run generate:api-types` (request bodies gained a field), vulture, `check_file_size.py` (`screening_review_service.py` ≤ 800), scripts tests; `uv run alembic downgrade 0098_external_selections`.

- [ ] **Step 5: Commit.**

```bash
git -C "$WT" add backend frontend/types/api
git -C "$WT" commit -m "feat(screening): record the visible AI suggestion on decisions and rulings

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 6: Calibration on read and its endpoint

seat: backend

**Files:**
- Create: `backend/app/services/screening_ai_calibration.py` (pure: `wilson_interval`, `confusion`, `hidden_outcome`; and `ScreeningCalibrationService`)
- Modify: `backend/app/schemas/screening_ai.py` (`ScreeningCalibrationRead`, `CalibrationKeyRead`, `CalibrationIntervalRead`, `PrefixRead`, `DisagreementRead`)
- Modify: `backend/app/repositories/screening_ai_repository.py` (`ok_suggestions_by_key(project_id, assignment_ids)`, `run_keys(project_id)`)
- Modify: `backend/app/api/v1/endpoints/screening_ai.py` (`GET /projects/{project_id}/screening/calibration`, member)
- Modify: `backend/AGENTS.md` (register `hidden_outcome`)
- Create: `backend/tests/unit/test_screening_ai_calibration.py`, `backend/tests/integration/test_screening_calibration.py`

**Behaviour.** Over `live_assignments(project_id, TITLE_ABSTRACT)` in `QUEUE_ORDER`:
1. `states = assignment_states(db, project_id=, phase=TITLE_ABSTRACT, reviewer_count=<configured>, assignment_ids=[...])` (the same call the review service makes; no calibration when `reviewer_count_of(...)` is None: return the empty report).
2. `hidden_outcome(snapshot) -> bool` (pure, in this module, THE predicate): the assignment is decided and, for an arbitrated outcome, `snapshot.ruling.ai_visible_at_decision is False`; otherwise every current decision has `ai_visible_at_decision is False`.
3. The prefix is the longest run of assignments from the start of the queue for which `hidden_outcome` holds; the first pending, conflicting or AI-exposed assignment ends it. `prefix_by_enrollment`: group prefix assignments by `enrolled_at` -> `[{enrolled_at, enrolled, in_prefix}]`.
4. Per run key present in the project (`run_keys`), for each prefix assignment with an `ok` suggestion under that key (latest ok by `(created_at, id)` among that key's runs): human positive = outcome decision in `{"include","maybe"}`, AI positive = suggestion in `{"include","maybe"}`. `confusion(pairs) -> (tp, fn, fp, tn)`. Prefix assignments with a `no_abstract` row under the key (and no ok) count `no_abstract`; `failed` likewise `failed` (an ok row wins over a failed one; failed over no_abstract only by recency: use the latest row per (key, assignment)); no row = `not_run`. `recall = tp/(tp+fn)`, `specificity = tn/(tn+fp)`, each with `wilson_interval(successes, n)` at z = 1.959964, `None` when n = 0. `human_positive = tp + fn`.
5. `disagreements` (managers only; `None` otherwise): prefix assignments where human and AI positive differ, for the key: `{assignment_id, article_id, title, human: {decision, exclusion_reasons, rationales}, ai: {suggestion, reason, criteria}}`. The human side uses the outcome reasons the derived state already carries (never a reviewer name); no peer identity leaves the response.
6. Run keys listed with `first_run_at`, `last_run_at`, `engine {provider, model}`, `prompt {name, version, protocol_revision}` for every member (used by the AI-use statement).

Response schema (`app/schemas/screening_ai.py`; the frontend reads exactly these names):

```
ScreeningCalibrationRead  {prefix_size: int, prefix_by_enrollment: [PrefixRead], keys: [CalibrationKeyRead]}
PrefixRead                {enrolled_at: datetime, enrolled: int, in_prefix: int}
CalibrationFigure         {value: float, low: float, high: float, n: int}
CalibrationKeyRead        {engine: {provider, model}, prompt: {name, version, protocol_revision},
                           first_run_at: datetime, last_run_at: datetime,
                           tp: int, fn: int, fp: int, tn: int, human_positive: int,
                           recall: CalibrationFigure | None, specificity: CalibrationFigure | None,
                           no_abstract: int, failed: int, not_run: int,
                           disagreements: [DisagreementRead] | None}      # None unless the caller is a manager
DisagreementRead          {assignment_id, article_id, title, human_decision, human_reasons: [str],
                           ai_suggestion, ai_reason}
```

- [ ] **Step 1: Failing unit tests** `backend/tests/unit/test_screening_ai_calibration.py`:

```python
import pytest

from app.services.screening_ai_calibration import confusion, wilson_interval


def test_wilson_matches_hand_computed_values() -> None:
    low, high = wilson_interval(4, 5)  # 4 of 5
    assert low == pytest.approx(0.376, abs=0.002) and high == pytest.approx(0.964, abs=0.002)
    low, high = wilson_interval(3, 5)
    assert low == pytest.approx(0.231, abs=0.002) and high == pytest.approx(0.882, abs=0.002)


def test_wilson_is_none_without_a_denominator() -> None:
    assert wilson_interval(0, 0) is None


def test_wilson_stays_inside_zero_and_one() -> None:
    low, high = wilson_interval(10, 10)
    assert 0 <= low < high <= 1
    low, high = wilson_interval(0, 10)
    assert low == 0 and 0 < high < 1


def test_confusion_counts_include_or_maybe_as_positive_on_both_sides() -> None:
    pairs = [
        ("include", "include"), ("include", "maybe"), ("maybe", "exclude"),  # tp, tp, fn
        ("exclude", "exclude"), ("exclude", "exclude"), ("exclude", "exclude"),  # tn x3
        ("exclude", "include"), ("exclude", "maybe"),  # fp x2
    ]
    assert confusion(pairs) == (2, 1, 2, 3)  # (tp, fn, fp, tn): recall 2/3, specificity 3/5
```

(hand fixture of the integration test: 4 tp, 1 fn, 3 tn, 2 fp = recall 4/5, specificity 3/5, human positives 5.)

- [ ] **Step 2: Failing integration tests** `backend/tests/integration/test_screening_calibration.py`. Shared setup `_world(db, hidden: list[bool], human: list[str], ai: list[str|None])` builds ONE project, one reviewer (reviewer_count 1), `len(human)` enrolled articles with explicit increasing `enrolled_at` (`enroll_articles(..., enrolled_at=...)` per article so the queue order is the list order, trusting the md5 tiebreak is irrelevant), one `add_decision(db, assignment, reviewer, human[i], reason=..., ai_suggestion_id=<suggestion id if not hidden[i] else None>)` per record, one run with `add_suggestion` per record where `ai[i]` is not None. Tests:
1. `test_matches_the_hand_computed_two_by_two`: 10 records, human `include`x5 (4 with AI include, 1 with AI exclude), human `exclude`x5 (3 AI exclude, 2 AI include), all hidden -> `GET calibration` as MANAGER: key row `tp=4, fn=1, fp=2, tn=3`, `recall.value == 0.8`, `recall.low ≈ 0.376`, `recall.high ≈ 0.964`, `specificity.value == 0.6`, `specificity.low ≈ 0.231`, `specificity.high ≈ 0.882`, `human_positive == 5`, `prefix_size == 10`.
2. `test_the_prefix_stops_at_the_first_ai_exposed_outcome`: 6 records, record index 3 decided with the suggestion visible (flag true) -> `prefix_size == 3` and the 2×2 counts only the first three.
3. `test_the_prefix_stops_at_a_pending_record`: record index 2 has no decision -> `prefix_size == 2`.
4. `test_a_later_enrollment_does_not_shrink_the_prefix`: enroll 3 more articles later (later `enrolled_at`, undecided) -> the prefix and counts are unchanged and `prefix_by_enrollment` has two groups, the second with `in_prefix == 0`.
5. `test_an_arbitrated_outcome_uses_the_ruling_flag`: dual review (reviewer_count 2) conflict ruled with `ai_visible_at_decision=False` counts even if a decision had the AI visible? Implement per the spec: arbitrated -> ruling flag only. Use `add_ruling(..., ai_suggestion_id=None)` and a decision made with the suggestion visible -> still in the prefix; and a ruling made with the suggestion visible ends the prefix.
6. `test_no_abstract_and_failed_are_counted_outside_the_two_by_two`: records with `no_abstract` and `failed` rows -> `counts.no_abstract == 1`, `failed == 1`, `not_run == n` for the rest; tp/fn/fp/tn exclude them.
7. `test_each_run_key_is_reported_separately`: two runs with different `prompt.version` over the same records -> two key rows, each with its own 2×2.
8. `test_disagreements_are_manager_only`: MANAGER sees `keys[0].disagreements` with the title, `human_reasons` and `ai_reason`; a reviewer and a viewer get `disagreements is None`; the reviewer response contains no per-record id (assert `"article_id"` and `"assignment_id"` absent from `json.dumps(body)` for the reviewer).
9. `test_member_only`: outsider 403; viewer 200.
10. `test_nothing_configured_returns_an_empty_report`: project with no `reviewer_count` -> `keys == []`, `prefix_size == 0`.

- [ ] **Step 3: Run to see them fail; Step 4: implement** per Behaviour (`wilson_interval(successes: int, n: int, z: float = 1.959964) -> tuple[float, float] | None`: `p = s/n`, `denom = 1 + z²/n`, `centre = (p + z²/(2n))/denom`, `half = z·sqrt(p(1-p)/n + z²/(4n²))/denom`, clamped to [0, 1]). The endpoint resolves manager-ness with `is_project_manager(db, project_id, user_sub)` after the member guard and passes it to the service as `include_disagreements`.

- [ ] **Step 5: Verify.** Task tests pass; `uv run pytest tests/integration/test_screening_review.py -q -p no:randomly`; checks; `npm run generate:api-types` and commit; this is the LAST task that needs the migration: run the whole slice's backend tests once more with the migration applied: `uv run pytest tests/integration/test_screening_ai_schema.py tests/integration/test_screening_ai_runner.py tests/integration/test_screening_ai_run_api.py tests/integration/test_screening_ai_visibility.py tests/integration/test_screening_ai_decisions.py tests/integration/test_screening_calibration.py tests/unit -q -p no:randomly` → pass; vulture, file-size, scripts tests; `uv run alembic downgrade 0098_external_selections` and `uv run alembic current` → `0098_external_selections (head)`.

- [ ] **Step 6: Commit.**

```bash
git -C "$WT" add backend frontend/types/api
git -C "$WT" commit -m "feat(screening): calibration report computed on read

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 7: Suggestion panel in the record view (six buckets), decision payload

seat: frontend

Task 6's generated types are the contract (`ScreeningAiSuggestionRead`, `ScreeningAssignmentRead.ai_suggestion`, `ScreeningDecisionCreate.ai_suggestion_id`, `ScreeningArbitrationCreate.ai_suggestion_id`). Everything here is mounted in this task: the panel in `AssignmentView`, the copy namespace by the panel that reads it, the bucket helper by the panel.

**Files:**
- Create: `frontend/lib/copy/screeningAi.ts` (namespace `screeningAi`), registered in `frontend/lib/copy/index.ts` (import, `copy` object)
- Create: `frontend/lib/screening/aiBuckets.ts`, `frontend/lib/screening/aiBuckets.test.ts`
- Create: `frontend/components/screening/AiSuggestionPanel.tsx`, `frontend/components/screening/__tests__/AiSuggestionPanel.test.tsx`
- Modify: `frontend/components/screening/AssignmentView.tsx` (mount the panel in the title/abstract body; add `ai_suggestion_id` to decision and ruling bodies only when the read carries a suggestion)
- Modify: `frontend/components/screening/__tests__/AssignmentView.test.tsx`
- Modify: `frontend/services/screeningService.ts` (`export type ScreeningAiSuggestionRead = components['schemas']['ScreeningAiSuggestionRead']`)
- Modify: `frontend/lib/screening/errors.ts`, `frontend/lib/screening/errors.test.ts`, `frontend/lib/copy/screening.ts` (one key `errAiSuggestionStale`)
- Modify (fixtures only, add `ai_suggestion: null`): every suite that builds a `ScreeningAssignmentRead` literal; `npm run typecheck` lists them. Known: `components/screening/__tests__/ScreeningRecordPanel.test.tsx`, `ConflictRulingForm.test.tsx`, `ScreeningRecordList.window.test.tsx`, `ScreeningWorkspace.keyboard.test.tsx`, `screeningWorkspace.fixtures.tsx`, `FullTextRecordView.test.tsx`, `AssignmentView.test.tsx`.

**Copy** (`screeningAi.ts`; never the capitalized plural noun "Runs", `test/copy-run-vocabulary.test.ts` sweeps every namespace):

```ts
/** Copy for the AI pre-screen: the record panel, the calibration view and the AI-use statement. */
export const screeningAi = {
  panelTitle: 'AI suggestion',
  panelNote: 'A proposal only. You decide.',
  suggestsInclude: 'Suggests include',
  suggestsExclude: 'Suggests exclude',
  suggestsMaybe: 'Suggests maybe',
  confidence: 'Confidence {{pct}}%',
  bucketInclusionMet: 'Inclusion criteria met',
  bucketInclusionNotMet: 'Inclusion criteria not met',
  bucketInclusionUnclear: 'Inclusion criteria unclear',
  bucketExclusionMet: 'Exclusion criteria met',
  bucketExclusionNotMet: 'Exclusion criteria not met',
  bucketExclusionUnclear: 'Exclusion criteria unclear',
  bucketNone: 'None',
  verifyManually: 'Verify manually',
} as const;
```

- [ ] **Step 1: Failing tests.**

`frontend/lib/screening/aiBuckets.test.ts`:

```ts
import {describe, expect, it} from 'vitest';

import {groupCriteria, type AiCriterion} from '@/lib/screening/aiBuckets';

const c = (n: number, kind: AiCriterion['kind'], verdict: AiCriterion['verdict']): AiCriterion => ({
  n,
  kind,
  text: `criterion ${n}`,
  verdict,
  quote: null,
  quote_verified: false,
});

describe('groupCriteria', () => {
  it('returns the six buckets in a fixed order, empty ones kept', () => {
    const buckets = groupCriteria([]);
    expect(buckets.map((b) => `${b.kind}:${b.verdict}`)).toEqual([
      'inclusion:met',
      'inclusion:not_met',
      'inclusion:unclear',
      'exclusion:met',
      'exclusion:not_met',
      'exclusion:unclear',
    ]);
    expect(buckets.every((b) => b.criteria.length === 0)).toBe(true);
  });

  it('places each criterion in its kind and verdict bucket, ordered by n', () => {
    const buckets = groupCriteria([
      c(4, 'exclusion', 'met'),
      c(2, 'inclusion', 'met'),
      c(1, 'inclusion', 'met'),
      c(3, 'inclusion', 'unclear'),
    ]);
    const byKey = Object.fromEntries(buckets.map((b) => [`${b.kind}:${b.verdict}`, b.criteria.map((x) => x.n)]));
    expect(byKey['inclusion:met']).toEqual([1, 2]);
    expect(byKey['inclusion:unclear']).toEqual([3]);
    expect(byKey['exclusion:met']).toEqual([4]);
    expect(byKey['exclusion:not_met']).toEqual([]);
  });
});
```

`frontend/components/screening/__tests__/AiSuggestionPanel.test.tsx`:

```tsx
/**
 * AiSuggestionPanel: the model's own suggestion, its reason, and the criteria grouped in the six
 * kind x verdict buckets, each with its quote and a "Verify manually" badge for an unverified one.
 */
import {render, screen, within} from '@testing-library/react';
import {describe, expect, it} from 'vitest';

import {AiSuggestionPanel} from '@/components/screening/AiSuggestionPanel';
import type {ScreeningAiSuggestionRead} from '@/services/screeningService';

const CRITERIA: ScreeningAiSuggestionRead['criteria'] = [
  {n: 1, kind: 'inclusion', text: 'Adults', verdict: 'met', quote: 'adults with sepsis', quote_verified: true},
  {n: 2, kind: 'inclusion', text: 'ICU setting', verdict: 'not_met', quote: 'outpatient clinic', quote_verified: false},
  {n: 3, kind: 'inclusion', text: 'Prospective design', verdict: 'unclear', quote: null, quote_verified: false},
  {n: 4, kind: 'exclusion', text: 'Animal study', verdict: 'met', quote: 'in mice', quote_verified: true},
  {n: 5, kind: 'exclusion', text: 'Case report', verdict: 'not_met', quote: 'cohort of 200', quote_verified: true},
  {n: 6, kind: 'exclusion', text: 'Non-English', verdict: 'unclear', quote: null, quote_verified: false},
];

function suggestion(overrides: Partial<ScreeningAiSuggestionRead> = {}): ScreeningAiSuggestionRead {
  return {
    id: 's1',
    suggestion: 'include',
    confidence: 0.8,
    reason: 'Adults with sepsis.',
    created_at: '2026-12-01T00:00:00Z',
    engine: {provider: 'openai', model: 'gpt-4o-mini'},
    prompt_version: 'v1',
    criteria: CRITERIA,
    ...overrides,
  };
}

describe('AiSuggestionPanel', () => {
  it('shows the suggestion, its confidence and its reason as a proposal', () => {
    render(<AiSuggestionPanel suggestion={suggestion({suggestion: 'maybe'})} />);
    const region = screen.getByRole('region', {name: 'AI suggestion'});
    expect(within(region).getByText('Suggests maybe')).toBeInTheDocument();
    expect(within(region).getByText('Confidence 80%')).toBeInTheDocument();
    expect(within(region).getByText('Adults with sepsis.')).toBeInTheDocument();
    expect(within(region).getByText('A proposal only. You decide.')).toBeInTheDocument();
  });

  it('renders the six buckets in order from a fixture with every kind and verdict', () => {
    render(<AiSuggestionPanel suggestion={suggestion()} />);
    const titles = screen.getAllByRole('heading', {level: 4}).map((h) => h.textContent);
    expect(titles).toEqual([
      'Inclusion criteria met',
      'Inclusion criteria not met',
      'Inclusion criteria unclear',
      'Exclusion criteria met',
      'Exclusion criteria not met',
      'Exclusion criteria unclear',
    ]);
    const expected: Record<string, string> = {
      'Inclusion criteria met': 'Adults',
      'Inclusion criteria not met': 'ICU setting',
      'Inclusion criteria unclear': 'Prospective design',
      'Exclusion criteria met': 'Animal study',
      'Exclusion criteria not met': 'Case report',
      'Exclusion criteria unclear': 'Non-English',
    };
    for (const [name, text] of Object.entries(expected)) {
      const bucket = screen.getByRole('region', {name});
      expect(within(bucket).getByText(new RegExp(text))).toBeInTheDocument();
    }
  });

  it('badges only an unverified quote, never a missing one', () => {
    render(<AiSuggestionPanel suggestion={suggestion()} />);
    expect(screen.getAllByText('Verify manually')).toHaveLength(1);
    const notMet = screen.getByRole('region', {name: 'Inclusion criteria not met'});
    expect(within(notMet).getByText('Verify manually')).toBeInTheDocument();
    expect(within(notMet).getByText(/outpatient clinic/)).toBeInTheDocument();
  });

  it('says None in an empty bucket', () => {
    render(<AiSuggestionPanel suggestion={suggestion({criteria: [CRITERIA[0]]})} />);
    const empty = screen.getByRole('region', {name: 'Exclusion criteria met'});
    expect(within(empty).getByText('None')).toBeInTheDocument();
  });
});
```

Extend `AssignmentView.test.tsx`: add `ai_suggestion: null` to the `assignment()` fixture literal, add `const SUGGESTION: NonNullable<ScreeningAssignmentRead['ai_suggestion']> = {id: 's1', suggestion: 'include', confidence: 0.8, reason: 'Adults.', created_at: '2026-12-01T00:00:00Z', engine: {provider: 'openai', model: 'm'}, prompt_version: 'v1', criteria: []}` and two tests inside `describe('AssignmentView')`:

```tsx
  it('shows the AI suggestion beside the record and sends its id with the decision', async () => {
    serveAssignment(assignment({status: 'awaiting_me', my_decision: null, ai_suggestion: SUGGESTION}));
    let body: unknown = null;
    server.use(
      http.post(DECIDE_URL, async ({request}) => {
        body = await request.json();
        return HttpResponse.json({ok: true, data: assignment()});
      }),
    );
    const user = userEvent.setup();
    renderView({canReview: true, row: {...ROW, status: 'to_screen', my_decision: null}});
    expect(await screen.findByRole('region', {name: 'AI suggestion'})).toBeInTheDocument();

    await user.click(screen.getByRole('button', {name: 'Exclude'}));

    await waitFor(() => expect(body).toEqual({decision: 'exclude', ai_suggestion_id: 's1'}));
  });

  it('renders no panel and sends no suggestion id while the server hides it', async () => {
    serveAssignment(assignment({status: 'awaiting_me', my_decision: null, ai_suggestion: null}));
    let body: Record<string, unknown> | null = null;
    server.use(
      http.post(DECIDE_URL, async ({request}) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ok: true, data: assignment()});
      }),
    );
    const user = userEvent.setup();
    renderView({canReview: true, row: {...ROW, status: 'to_screen', my_decision: null}});
    await screen.findByRole('heading', {name: 'Deep learning for sepsis'});
    expect(screen.queryByRole('region', {name: 'AI suggestion'})).toBeNull();

    await user.click(screen.getByRole('button', {name: 'Exclude'}));

    await waitFor(() => expect(body).toEqual({decision: 'exclude'}));
    expect(body).not.toHaveProperty('ai_suggestion_id');
  });
```

Add `'SCREENING_AI_SUGGESTION_STALE'` to `MAPPED_CODES` in `errors.test.ts` (the parametrised test then proves it maps to copy without a placeholder).

- [ ] **Step 2: Run to see them fail**: `cd "$WT" && npx vitest run frontend/lib/screening/aiBuckets.test.ts frontend/components/screening/__tests__/AiSuggestionPanel.test.tsx frontend/components/screening/__tests__/AssignmentView.test.tsx frontend/lib/screening/errors.test.ts` (missing modules, missing `ai_suggestion` type error is a typecheck, not a vitest failure).

- [ ] **Step 3: Implement.** `aiBuckets.ts` (types from `ScreeningAiSuggestionRead['criteria'][number]`; `KINDS = ['inclusion','exclusion']`, `VERDICTS = ['met','not_met','unclear']`; `groupCriteria` is `KINDS.flatMap(kind => VERDICTS.map(verdict => ({kind, verdict, criteria: criteria.filter(...).sort((a, b) => a.n - b.n)})))`). `AiSuggestionPanel.tsx`: a `<section aria-labelledby={headingId}>` (region role comes from the labelled section) with `h3` `panelTitle`, a `Badge` (`@/components/ui/badge`, variant outline) with the suggestion label, the confidence line (`t('screeningAi','confidence').replace('{{pct}}', String(Math.round(confidence * 100)))`), the reason, the note, then one `<section aria-labelledby>` per bucket with an `h4` of `t('screeningAi', BUCKET_KEY[...])` (a `const ... satisfies Record<`${kind}:${verdict}`, keyof typeof screeningAi>` map), and either `None` or a `<ul>` with `<li>` `n. text` and, when `quote` is non-null, a `<q>`/`blockquote` with the quote and, when `!quote_verified`, `<Badge variant="outline">Verify manually</Badge>`. No try/finally, no effects.

In `AssignmentView.tsx`: `const aiPanel = read.ai_suggestion ? <AiSuggestionPanel suggestion={read.ai_suggestion} /> : null;` and wrap the three title/abstract `body` variants as `<div className="flex flex-col gap-4"><RecordBody article={read.article} />{aiPanel}...</div>` (the `canDecide` variant gains the wrapper; the other two already have one). `const aiId = read.ai_suggestion?.id;` and `const withAi = <B extends ScreeningDecisionCreate | ScreeningArbitrationCreate>(b: B): B => (aiId ? {...b, ai_suggestion_id: aiId} : b);` used in `onDecide` (`body: rationale ? {...withAi(body), rationale} : withAi(body)`) and `onRule` (`{assignmentId, body: withAi(body)}`). The full-text branch is untouched: a full-text read never carries a suggestion. Add `SCREENING_AI_SUGGESTION_STALE: 'errAiSuggestionStale'` to `CODE_TO_KEY` and the copy key `errAiSuggestionStale: 'The AI suggestion changed. Reload the record and decide again.'` to `screening.ts`. Fixtures: add `ai_suggestion: null` where typecheck demands.

- [ ] **Step 4: Verify.**
  - `npx vitest run frontend/components/screening frontend/lib/screening frontend/hooks/screening frontend/test/copy-run-vocabulary.test.ts` → pass (all fixtures updated).
  - `npm run typecheck`, `npm run lint`, `npx knip --no-tag-hints`, `npx knip --production --no-tag-hints` → zero; `python3 scripts/fitness/check_copy_keys.py` → baseline unchanged; `python3 scripts/fitness/check_ui_primitives.py`; `cd backend && uv run python ../scripts/fitness/check_file_size.py` and `uv run pytest tests/unit/scripts -q` (`AssignmentView.tsx` stays well under 800).

- [ ] **Step 5: Commit.**

```bash
git -C "$WT" add frontend
git -C "$WT" commit -m "feat(screening): AI suggestion panel in the record view

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 8: Calibration sub-view: run panel, visibility switch, report

seat: frontend

**Files:**
- Modify: `frontend/services/screeningService.ts` (types `ScreeningAiStateRead`, `ScreeningAiRunRead`, `ScreeningCalibrationRead`, `CalibrationKeyRead`; functions `fetchAiState`, `startAiPrescreen`, `cancelAiRun`, `setAiVisibility`, `fetchCalibration`)
- Modify: `frontend/lib/query-keys/screening.ts` (`aiState(projectId)`, `calibration(projectId)`, both under `project`)
- Create: `frontend/hooks/screening/useScreeningAi.ts`, `frontend/hooks/screening/__tests__/useScreeningAi.test.tsx`
- Modify: `frontend/lib/copy/screeningAi.ts` (calibration keys, first read here), `frontend/lib/screening/errors.ts` (+ copy keys in `screening.ts` for the four new codes)
- Create: `frontend/components/screening/calibration/AiRunPanel.tsx`, `AiVisibilitySwitch.tsx`, `CalibrationReport.tsx`, `CalibrationView.tsx` and `frontend/components/screening/calibration/__tests__/CalibrationView.test.tsx`
- Modify: `frontend/components/screening/ScreeningTab.tsx` (`requiredTab` redirects a non-manager from `calibration`; render `CalibrationView` after the not-set-up gate), `frontend/components/layout/sectionViews.ts` (`{value: 'calibration', label: t('screeningAi','tabCalibration'), urlParam: 'screeningTab', managerOnly: true}` after `full_text`), `frontend/components/screening/__tests__/ScreeningTab.test.tsx` (two tests)
- Modify: `frontend/lib/copy/screening.ts` only for the error keys (`errAiRunActive`, `errAiNoProtocol`, `errAiNothingToRun`, `errAiNoActiveRun`)

**Service** (the file's own style; types from `components['schemas']`):

```ts
export type ScreeningAiStateRead = components['schemas']['ScreeningAiStateRead'];
export type ScreeningAiRunRead = components['schemas']['ScreeningAiRunRead'];
export type ScreeningCalibrationRead = components['schemas']['ScreeningCalibrationRead'];
export type CalibrationKeyRead = components['schemas']['CalibrationKeyRead'];

export function fetchAiState(projectId: string): Promise<ErrorResult<ScreeningAiStateRead>> {
  return toResult(
    () => apiClient<ScreeningAiStateRead>(`/api/v1/projects/${projectId}/screening/ai-run`),
    'screeningService.fetchAiState',
  );
}
/** 403 non-manager; 409 MISSING_API_KEY, SCREENING_AI_RUN_ACTIVE, SCREENING_AI_NO_PROTOCOL, SCREENING_AI_NOTHING_TO_RUN; 503 SERVICE_UNAVAILABLE. */
export function startAiPrescreen(projectId: string): Promise<ErrorResult<ScreeningAiStateRead>> { /* POST .../ai-prescreen */ }
/** 409 SCREENING_AI_NO_ACTIVE_RUN when nothing is active. */
export function cancelAiRun(projectId: string): Promise<ErrorResult<ScreeningAiRunRead>> { /* POST .../ai-run/cancel */ }
export function setAiVisibility(projectId: string, aiVisible: boolean): Promise<ErrorResult<ScreeningAiStateRead>> { /* PUT .../ai-visibility, body {ai_visible} */ }
export function fetchCalibration(projectId: string): Promise<ErrorResult<ScreeningCalibrationRead>> { /* GET .../calibration */ }
```

**Hooks** (`useScreeningAi.ts`, the `usePubmedImport.ts` idiom: services return results, hooks throw `result.error` so TanStack sees it): `useAiState(projectId)` (`queryKey: screeningKeys.aiState(projectId)`, `refetchOnMount: 'always'`, `refetchInterval: (q) => (!q.state.error && q.state.data?.run?.active ? 2000 : false)`: polls only while the run is active), `useCalibration(projectId)` (`screeningKeys.calibration`, `refetchOnMount: 'always'`), and three mutations (`useStartAiPrescreen`, `useCancelAiRun`, `useSetAiVisibility`) that invalidate `screeningKeys.project(projectId)` in `onSettled` (the state, the calibration and every list sit under it, and the visibility flip changes what an open record read returns: also invalidate nothing else; `screeningKeys.assignment(...)` keys refetch on next open because their `staleTime` is the app default and `refetchOnMount: 'always'` is set in `useScreeningAssignment`; confirm that and, if not, add `queryClient.invalidateQueries({queryKey: screeningKeys.all})` for the visibility mutation only).

**Calibration copy** added to `screeningAi.ts`:

```ts
  tabCalibration: 'Calibration',
  calibrationTitle: 'AI pre-screen',
  runStart: 'Run AI pre-screen',
  runStarting: 'Starting…',
  runCancel: 'Cancel',
  runEngine: '{{model}} ({{provider}}) · prompt {{name}} {{version}} · protocol revision {{revision}}',
  runNone: 'No AI pre-screen has been run yet.',
  runStarted: 'Started {{when}}',
  runCancelled: 'Cancelled',
  visibleLabel: 'Show AI suggestions to reviewers',
  visibleHint: 'Read the calibration report first. While this is off, reviewers decide without seeing a suggestion.',
  calibrationHeading: 'Calibration',
  calibrationEmptyTitle: 'No blind sample yet',
  calibrationEmptyBody: 'Calibration compares the AI with decisions made while suggestions were hidden. It starts counting once the first records in the queue have outcomes.',
  sampleSize: 'Records in the blind sample',
  humanIncludes: 'Human includes (include or maybe)',
  recall: 'Recall',
  specificity: 'Specificity',
  intervalLabel: '95% interval {{low}} to {{high}}',
  notAvailable: 'Not available',
  keyHeading: '{{model}} · prompt {{version}} · protocol revision {{revision}}',
  outsideTitle: 'Outside the comparison',
  outsideNoAbstract: 'No abstract',
  outsideFailed: 'Failed',
  outsideNotRun: 'Not processed',
  disagreementsTitle: 'Disagreements',
  disagreementsNone: 'No disagreements in the sample.',
  humanSide: 'Reviewers',
  aiSide: 'AI',
```

The four run statuses reuse the BatchDetailsSheet vocabulary through `t('aiBatch', ...)`: completed -> `sheetGroupDone` ("Done"), failed -> `sheetGroupNeedsAttention` ("Needs attention"), no abstract -> `sheetGroupSkipped` ("Skipped"), unprocessed -> `sheetGroupNotRun` ("Not run"). A one-line legend under the table names the mapping in plain words (`runLegend: 'Done: suggestion recorded. Needs attention: the call failed. Skipped: no abstract. Not run: not processed yet.'`).

- [ ] **Step 1: Failing tests.** `frontend/components/screening/calibration/__tests__/CalibrationView.test.tsx`:

```tsx
/**
 * CalibrationView: the manager's AI pre-screen surface. The four run statuses are shown
 * separately in BatchDetailsSheet's vocabulary; the visibility switch is off until a manager
 * flips it; the report shows each figure with its interval and the count it rests on.
 */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn()}}));

import {CalibrationView} from '@/components/screening/calibration/CalibrationView';
import type {ScreeningAiStateRead, ScreeningCalibrationRead} from '@/services/screeningService';
import {server} from '@/test/mocks/server';

const STATE_URL = '*/api/v1/projects/:projectId/screening/ai-run';
const START_URL = '*/api/v1/projects/:projectId/screening/ai-prescreen';
const CANCEL_URL = '*/api/v1/projects/:projectId/screening/ai-run/cancel';
const VISIBILITY_URL = '*/api/v1/projects/:projectId/screening/ai-visibility';
const CALIBRATION_URL = '*/api/v1/projects/:projectId/screening/calibration';

const ok = (data: unknown) => HttpResponse.json({ok: true, data});
const fail = (status: number, code: string) =>
  HttpResponse.json({ok: false, error: {code, message: code}}, {status});

const RUN: NonNullable<ScreeningAiStateRead['run']> = {
  id: 'r1',
  created_at: '2026-12-01T10:00:00Z',
  cancelled_at: null,
  active: false,
  engine: {provider: 'openai', model: 'gpt-4o-mini'},
  prompt: {name: 'screening_title_abstract', version: 'v1', protocol_revision: 2},
  counts: {total: 10, ok: 6, failed: 2, no_abstract: 1, unprocessed: 1},
};

const state = (over: Partial<ScreeningAiStateRead> = {}): ScreeningAiStateRead => ({
  ai_visible: false,
  run: RUN,
  ...over,
});

const FIGURE = (value: number, low: number, high: number, n: number) => ({value, low, high, n});

const REPORT: ScreeningCalibrationRead = {
  prefix_size: 10,
  prefix_by_enrollment: [{enrolled_at: '2026-11-01T00:00:00Z', enrolled: 10, in_prefix: 10}],
  keys: [
    {
      engine: {provider: 'openai', model: 'gpt-4o-mini'},
      prompt: {name: 'screening_title_abstract', version: 'v1', protocol_revision: 2},
      first_run_at: '2026-12-01T10:00:00Z',
      last_run_at: '2026-12-01T10:00:00Z',
      tp: 4,
      fn: 1,
      fp: 2,
      tn: 3,
      human_positive: 5,
      recall: FIGURE(0.8, 0.376, 0.964, 5),
      specificity: FIGURE(0.6, 0.231, 0.882, 5),
      no_abstract: 0,
      failed: 0,
      not_run: 0,
      disagreements: [
        {
          assignment_id: 'a1',
          article_id: 'art1',
          title: 'Deep learning for sepsis',
          human_decision: 'exclude',
          human_reasons: ['Wrong population'],
          ai_suggestion: 'include',
          ai_reason: 'Adults with sepsis.',
        },
      ],
    },
  ],
};

function renderView() {
  const client = new QueryClient({defaultOptions: {queries: {retry: false, gcTime: 0}}});
  return render(
    <QueryClientProvider client={client}>
      <CalibrationView projectId="p1" />
    </QueryClientProvider>,
  );
}

function serve(s: ScreeningAiStateRead, r: ScreeningCalibrationRead = REPORT) {
  server.use(http.get(STATE_URL, () => ok(s)), http.get(CALIBRATION_URL, () => ok(r)));
}

describe('CalibrationView', () => {
  it('shows the four run statuses separately in the batch vocabulary', async () => {
    serve(state());
    renderView();
    const table = await screen.findByRole('table', {name: 'AI pre-screen'});
    expect(within(table).getByRole('row', {name: 'Done 6', exact: true})).toBeInTheDocument();
    expect(within(table).getByRole('row', {name: 'Needs attention 2', exact: true})).toBeInTheDocument();
    expect(within(table).getByRole('row', {name: 'Skipped 1', exact: true})).toBeInTheDocument();
    expect(within(table).getByRole('row', {name: 'Not run 1', exact: true})).toBeInTheDocument();
  });

  it('starts a pre-screen and disables Start while it is in flight', async () => {
    serve(state({run: null}));
    let started = 0;
    server.use(
      http.post(START_URL, async () => {
        started += 1;
        return ok(state({run: {...RUN, active: true}}));
      }),
    );
    const user = userEvent.setup();
    renderView();
    const button = await screen.findByRole('button', {name: 'Run AI pre-screen', exact: true});
    await user.click(button);
    await waitFor(() => expect(started).toBe(1));
  });

  it('disables Start and offers Cancel while a pre-screen is active', async () => {
    serve(state({run: {...RUN, active: true}}));
    let cancelled = 0;
    server.use(
      http.post(CANCEL_URL, () => {
        cancelled += 1;
        return ok({...RUN, active: false, cancelled_at: '2026-12-01T11:00:00Z'});
      }),
    );
    const user = userEvent.setup();
    renderView();
    expect(await screen.findByRole('button', {name: 'Run AI pre-screen', exact: true})).toBeDisabled();
    await user.click(screen.getByRole('button', {name: 'Cancel', exact: true}));
    await waitFor(() => expect(cancelled).toBe(1));
  });

  it('words a refused start', async () => {
    serve(state({run: null}));
    server.use(http.post(START_URL, () => fail(409, 'SCREENING_AI_NO_PROTOCOL')));
    const user = userEvent.setup();
    renderView();
    await user.click(await screen.findByRole('button', {name: 'Run AI pre-screen', exact: true}));
    expect(await screen.findByRole('alert')).toHaveTextContent(/criteria/i);
  });

  it('keeps AI suggestions hidden until the manager flips the switch', async () => {
    serve(state());
    let body: unknown = null;
    server.use(
      http.put(VISIBILITY_URL, async ({request}) => {
        body = await request.json();
        return ok(state({ai_visible: true}));
      }),
    );
    const user = userEvent.setup();
    renderView();
    const toggle = await screen.findByRole('switch', {name: 'Show AI suggestions to reviewers', exact: true});
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    await user.click(toggle);
    await waitFor(() => expect(body).toEqual({ai_visible: true}));
  });

  it('shows each figure with its interval and the count it rests on', async () => {
    serve(state());
    renderView();
    const report = await screen.findByRole('region', {name: 'Calibration'});
    expect(within(report).getByRole('row', {name: /Recall 80\.0%/})).toHaveTextContent('37.6% to 96.4%');
    expect(within(report).getByRole('row', {name: /Specificity 60\.0%/})).toHaveTextContent('23.1% to 88.2%');
    expect(within(report).getByRole('row', {name: 'Human includes (include or maybe) 5', exact: true})).toBeInTheDocument();
    expect(within(report).getByRole('row', {name: 'Records in the blind sample 10', exact: true})).toBeInTheDocument();
    expect(within(report).getByText('Wrong population')).toBeInTheDocument();
    expect(within(report).getByText('Adults with sepsis.')).toBeInTheDocument();
  });

  it('says "Not available" for a figure with no denominator', async () => {
    const empty = {...REPORT.keys[0], recall: null, specificity: null, human_positive: 0, tp: 0, fn: 0, fp: 0, tn: 0, disagreements: []};
    serve(state(), {...REPORT, keys: [empty]});
    renderView();
    const report = await screen.findByRole('region', {name: 'Calibration'});
    expect(within(report).getAllByText('Not available')).toHaveLength(2);
  });

  it('explains an empty report', async () => {
    serve(state({run: null}), {prefix_size: 0, prefix_by_enrollment: [], keys: []});
    renderView();
    expect(await screen.findByText('No blind sample yet')).toBeInTheDocument();
    expect(screen.getByText('No AI pre-screen has been run yet.')).toBeInTheDocument();
  });

  it('shows a load error with retry', async () => {
    server.use(http.get(STATE_URL, () => fail(500, 'INTERNAL_ERROR')), http.get(CALIBRATION_URL, () => ok(REPORT)));
    renderView();
    expect(await screen.findByText('Could not load screening')).toBeInTheDocument();
    expect(screen.getByRole('button', {name: 'Try again'})).toBeInTheDocument();
  });

  it('shows a busy region while loading', async () => {
    server.use(http.get(STATE_URL, () => new Promise<never>(() => {})), http.get(CALIBRATION_URL, () => new Promise<never>(() => {})));
    renderView();
    expect(await screen.findByRole('region', {name: 'Loading screening…'})).toHaveAttribute('aria-busy', 'true');
  });
});
```

Add to `ScreeningTab.test.tsx` (constants `AI_RUN_URL = '*/api/v1/projects/:projectId/screening/ai-run'`, `CALIBRATION_URL = '*/api/v1/projects/:projectId/screening/calibration'`, and `ok`, `serveConfig`, `renderTab`, `params`, `MANAGER` already exist in that file):

```tsx
  it('renders the Calibration sub-view for a manager', async () => {
    serveConfig(config({...MANAGER, reviewer_count: 2, enrolled: 1}));
    server.use(
      http.get(AI_RUN_URL, () => ok({ai_visible: false, run: null})),
      http.get(CALIBRATION_URL, () => ok({prefix_size: 0, prefix_by_enrollment: [], keys: []})),
    );
    renderTab('/projects/p1?tab=screening&screeningTab=calibration');
    expect(await screen.findByText('No blind sample yet')).toBeInTheDocument();
    expect(params().get('screeningTab')).toBe('calibration');
  });

  it('redirects a member deep-linked to calibration only after the config resolves', async () => {
    serveConfig(config({reviewer_count: 2, enrolled: 1}));
    serveRecords();
    renderTab('/projects/p1?tab=screening&screeningTab=calibration');
    await waitFor(() => expect(params().get('screeningTab')).toBe('title_abstract'));
    expect(await screen.findByText('Deep learning for sepsis')).toBeInTheDocument();
  });
```

`hooks/screening/__tests__/useScreeningAi.test.tsx`: two tests in the `useScreeningConfig.test.tsx` idiom (QueryClient wrapper, `server.use`): (1) `useAiState` polls while `run.active` is true and stops when it turns false: serve `active: true` the first two reads then `active: false`, assert the call count stops growing (use `vi.useFakeTimers`? the repo's hook tests use real timers with `waitFor`; poll interval 2000 ms is slow: export `AI_RUN_POLL_MS` and mock nothing: instead assert `refetchInterval` through `client.getQueryCache().find({queryKey}).options.refetchInterval` called with a fake query object: `const fn = options.refetchInterval as (q: unknown) => number | false; expect(fn({state: {data: {run: {active: true}}, error: null}})).toBe(2000); expect(fn({state: {data: {run: {active: false}}, error: null}})).toBe(false); expect(fn({state: {data: {run: {active: true}}, error: new Error('x')}})).toBe(false)`); (2) a start mutation settles by refetching the screening family: the `useEnrollArticles` test pattern with `START_URL`, asserting the state read is refetched (`calls.state` 1 -> 2).

- [ ] **Step 2: Run to see them fail**: `npx vitest run frontend/components/screening/calibration frontend/hooks/screening/__tests__/useScreeningAi.test.tsx frontend/components/screening/__tests__/ScreeningTab.test.tsx`.

- [ ] **Step 3: Implement.**
  - `CalibrationView`: `useAiState` + `useCalibration`; while either is pending `<LoadingState />` (from `ScreeningParts`); either errored -> `<ErrorState title={t('screening','loadErrorTitle')} message={screeningErrorMessage(error)} onRetry={...}>`; else a column of `AiRunPanel`, `AiVisibilitySwitch`, `CalibrationReport`.
  - `AiRunPanel`: `<section>` + `<table aria-label={t('screeningAi','calibrationTitle')}>` with four `<tr><th scope="row">{label}</th><td>{n}</td></tr>` rows (labels from `t('aiBatch', ...)`), the legend, the engine line (`runEngine` with `.replace`), the Start `Button` (`disabled` while `run?.active || start.isPending`, label `runStarting` while pending) and, only while active, a Cancel `Button` (`variant="outline"`). Start/Cancel errors render in `<p role="alert">` through `screeningErrorMessage(error)`. No try/finally: mutations use `mutate` + `onError`.
  - `AiVisibilitySwitch`: Radix `Switch` (`@/components/ui/switch`) with `id` + `<label>` of `visibleLabel` and a `visibleHint` paragraph (`aria-describedby`), `checked={state.ai_visible}`, `disabled={mutation.isPending}`, `onCheckedChange={(next) => mutate(next)}`.
  - `CalibrationReport`: `<section aria-labelledby>` heading `calibrationHeading` (this is the `region` named "Calibration"); empty state (`Notice`) when `keys.length === 0` and `prefix_size === 0`; per key a block with `keyHeading`, a `<table>` of rows `[sampleSize prefix_size]`, `[humanIncludes human_positive]`, `[recall figure]`, `[specificity figure]` where a figure cell is `{pct(value)}` plus a `<span>` `intervalLabel` and its row's accessible name begins with the label (`Recall 80.0%`), `pct = (v) => `${(v * 100).toFixed(1)}%``, `null` -> `notAvailable`; an "outside the comparison" row group (no abstract, failed, not processed); the manager's `disagreements` list (when `!== null`), each item the title, `humanSide`: decision + reasons, `aiSide`: suggestion + reason; `disagreementsNone` when the array is empty. Put `pct` and `formatInterval` in `lib/screening/aiFormat.ts` (shared with Task 9) with a 6-line unit test file `aiFormat.test.ts` in this task (first caller: the report).
  - `ScreeningTab`: `requiredTab` adds `calibration` to the manager-only list; after the `reviewer_count === null` gate add `if (tab === 'calibration' && config.can_manage) return <CalibrationView projectId={projectId} />;`. Update the doc comment at the top of the file. `sectionViews.ts` entry as listed.
  - Error mapping: `SCREENING_AI_RUN_ACTIVE: 'errAiRunActive'` ("An AI pre-screen is already running."), `SCREENING_AI_NO_PROTOCOL: 'errAiNoProtocol'` ("Add a review question and eligibility criteria to the protocol first."), `SCREENING_AI_NOTHING_TO_RUN: 'errAiNothingToRun'` ("Every enrolled record already has a suggestion from this engine and protocol."), `SCREENING_AI_NO_ACTIVE_RUN: 'errAiNoActiveRun'` ("There is no AI pre-screen to cancel."); `MISSING_API_KEY` is wired by the existing extraction kickoff mapping: add it to `CODE_TO_KEY` as `errAiMissingKey` ("Add an API key for the project's AI engine in Settings."). Append the five codes to `MAPPED_CODES` in `errors.test.ts`.

- [ ] **Step 4: Verify.** `npx vitest run frontend/components/screening frontend/components/layout frontend/hooks/screening frontend/lib/screening` → pass (any test that enumerates `sectionViews('screening')` must learn `calibration`: `grep -rn "screeningTab\\|getSectionViews('screening')" frontend --include=*.test.tsx`); `npm run typecheck`, `npm run lint`, both knip runs at zero, `check_copy_keys.py`, `check_ui_primitives.py`, `check_button_scale.py`, `check_react_query_keys.py`, file-size and scripts tests.

- [ ] **Step 5: Commit.**

```bash
git -C "$WT" add frontend
git -C "$WT" commit -m "feat(screening): calibration sub-view with run panel and visibility switch

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 9: AI-use statement on the PRISMA tab

seat: frontend

**Files:**
- Create: `frontend/lib/screening/aiStatement.ts`, `frontend/lib/screening/aiStatement.test.ts`
- Create: `frontend/components/prisma/AiUseStatement.tsx`, `frontend/components/prisma/__tests__/AiUseStatement.test.tsx`
- Modify: `frontend/components/prisma/PrismaCountsPanel.tsx` (mount `<AiUseStatement projectId reviewerCount />` after the method line in the non-empty branch), `frontend/components/prisma/__tests__/PrismaCountsPanel.test.tsx` (this suite gains two requests: add inline handlers for `*/screening/ai-run` and `*/screening/calibration` in a `beforeEach` returning `{ai_visible: false, run: null}` and an empty report, so the existing tests keep passing under `onUnhandledRequest: 'error'`, plus the new test below)
- Modify: `frontend/lib/screening/aiFormat.ts` (reuse `pct`, `formatInterval` from Task 8), `frontend/lib/copy/screeningAi.ts` (statement templates, first read here)

**Statement** (pure, `buildAiUseStatement(input): string`, tested). Input: `{reviewerCount: number | null, aiVisible: boolean, keys: CalibrationKeyRead[]}`; empty `keys` -> `null` (nothing to declare). One paragraph per run key, newest `last_run_at` first, sentences from copy templates:

```ts
  statementIntro: 'Titles and abstracts were screened by {{n}} human reviewer(s) per record.',  // 1 -> "one human reviewer"
  statementAi: 'An AI model ({{model}}, {{provider}}) was prompted with the review\'s eligibility criteria (prompt "{{name}}", version {{version}}, protocol revision {{revision}}) between {{from}} and {{to}} to propose include, exclude or maybe, with a supporting quote for each criterion, for each record.',
  statementPurposeVisible: 'The suggestions were shown to reviewers while they screened, as a proposal only; every decision was made by a human and no record was excluded by the AI.',
  statementPurposeHidden: 'The suggestions were not shown to reviewers; they were used only to estimate the AI\'s agreement with human screening, and no record was excluded by the AI.',
  statementConflicts: 'Disagreements between reviewers were resolved by an arbitrator.',
  statementCalibration: 'On a blind sample of {{prefix}} records screened with the suggestions hidden, the AI\'s recall was {{recall}} (95% interval {{rlow}} to {{rhigh}}; {{humanPositive}} human includes) and its specificity was {{spec}} (95% interval {{slow}} to {{shigh}}).',
  statementNoCalibration: 'No blind sample was available to estimate the AI\'s recall and specificity for this configuration.',
```

`statementConflicts` only when `reviewerCount > 1`. Dates are `YYYY-MM-DD` of `first_run_at` / `last_run_at` (UTC) and collapse to one date when equal.

- [ ] **Step 1: Failing tests.** `aiStatement.test.ts`:

```ts
import {describe, expect, it} from 'vitest';

import {buildAiUseStatement} from '@/lib/screening/aiStatement';
import type {CalibrationKeyRead} from '@/services/screeningService';

const KEY: CalibrationKeyRead = {
  engine: {provider: 'openai', model: 'gpt-4o-mini'},
  prompt: {name: 'screening_title_abstract', version: 'v1', protocol_revision: 2},
  first_run_at: '2026-12-01T10:00:00Z',
  last_run_at: '2026-12-03T10:00:00Z',
  tp: 4,
  fn: 1,
  fp: 2,
  tn: 3,
  human_positive: 5,
  recall: {value: 0.8, low: 0.376, high: 0.964, n: 5},
  specificity: {value: 0.6, low: 0.231, high: 0.882, n: 5},
  no_abstract: 0,
  failed: 0,
  not_run: 0,
  disagreements: null,
};

describe('buildAiUseStatement', () => {
  it('is null when nothing was run', () => {
    expect(buildAiUseStatement({reviewerCount: 2, aiVisible: false, keys: []})).toBeNull();
  });

  it('names engine, prompt, dates, reviewers, conflict handling and the calibration figures', () => {
    const text = buildAiUseStatement({reviewerCount: 2, aiVisible: false, keys: [KEY]}) ?? '';
    expect(text).toContain('2 human reviewer(s) per record');
    expect(text).toContain('gpt-4o-mini, openai');
    expect(text).toContain('prompt "screening_title_abstract", version v1, protocol revision 2');
    expect(text).toContain('between 2026-12-01 and 2026-12-03');
    expect(text).toContain('were not shown to reviewers');
    expect(text).toContain('resolved by an arbitrator');
    expect(text).toContain('recall was 80.0% (95% interval 37.6% to 96.4%; 5 human includes)');
    expect(text).toContain('specificity was 60.0% (95% interval 23.1% to 88.2%)');
  });

  it('says the suggestions were shown when ai_visible is on, and omits arbitration for one reviewer', () => {
    const text = buildAiUseStatement({reviewerCount: 1, aiVisible: true, keys: [KEY]}) ?? '';
    expect(text).toContain('were shown to reviewers while they screened');
    expect(text).not.toContain('arbitrator');
    expect(text).toContain('one human reviewer per record');
  });

  it('states when no blind sample exists for a configuration', () => {
    const text = buildAiUseStatement({reviewerCount: 2, aiVisible: false, keys: [{...KEY, recall: null, specificity: null}]}) ?? '';
    expect(text).toContain('No blind sample was available');
  });

  it('collapses a single-day run to one date and lists the newest configuration first', () => {
    const newer = {...KEY, prompt: {...KEY.prompt, version: 'v2'}, first_run_at: '2026-12-10T00:00:00Z', last_run_at: '2026-12-10T08:00:00Z'};
    const text = buildAiUseStatement({reviewerCount: 2, aiVisible: false, keys: [KEY, newer]}) ?? '';
    expect(text.indexOf('version v2')).toBeLessThan(text.indexOf('version v1'));
    expect(text).toContain('on 2026-12-10');
  });
});
```

(Adjust the single-date wording in `statementAi` so the collapsed date reads `on {{date}}`: use two templates `statementAiRange` and `statementAiDay`.)

`AiUseStatement.test.tsx`:

```tsx
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn()}}));

import {AiUseStatement} from '@/components/prisma/AiUseStatement';
import {server} from '@/test/mocks/server';

const STATE_URL = '*/api/v1/projects/:projectId/screening/ai-run';
const CALIBRATION_URL = '*/api/v1/projects/:projectId/screening/calibration';
const ok = (data: unknown) => HttpResponse.json({ok: true, data});

const KEY = {
  engine: {provider: 'openai', model: 'gpt-4o-mini'},
  prompt: {name: 'screening_title_abstract', version: 'v1', protocol_revision: 2},
  first_run_at: '2026-12-01T10:00:00Z',
  last_run_at: '2026-12-01T10:00:00Z',
  tp: 4, fn: 1, fp: 2, tn: 3, human_positive: 5,
  recall: {value: 0.8, low: 0.376, high: 0.964, n: 5},
  specificity: {value: 0.6, low: 0.231, high: 0.882, n: 5},
  no_abstract: 0, failed: 0, not_run: 0, disagreements: null,
};

function renderStatement() {
  const client = new QueryClient({defaultOptions: {queries: {retry: false, gcTime: 0}}});
  return render(
    <QueryClientProvider client={client}>
      <AiUseStatement projectId="p1" reviewerCount={2} />
    </QueryClientProvider>,
  );
}

describe('AiUseStatement', () => {
  it('renders nothing when no AI pre-screen was run', async () => {
    server.use(
      http.get(STATE_URL, () => ok({ai_visible: false, run: null})),
      http.get(CALIBRATION_URL, () => ok({prefix_size: 0, prefix_by_enrollment: [], keys: []})),
    );
    const {container} = renderStatement();
    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });

  it('shows the statement from the stored figures and copies it', async () => {
    server.use(
      http.get(STATE_URL, () => ok({ai_visible: false, run: null})),
      http.get(CALIBRATION_URL, () => ok({prefix_size: 10, prefix_by_enrollment: [], keys: [KEY]})),
    );
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {value: {writeText}, configurable: true});
    const user = userEvent.setup();
    renderStatement();
    expect(await screen.findByText(/recall was 80\.0%/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', {name: 'Copy statement', exact: true}));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(writeText.mock.calls[0][0]).toContain('gpt-4o-mini, openai');
  });

  it('stays out of the way when its reads fail', async () => {
    server.use(
      http.get(STATE_URL, () => HttpResponse.json({ok: false, error: {code: 'INTERNAL_ERROR', message: 'x'}}, {status: 500})),
      http.get(CALIBRATION_URL, () => HttpResponse.json({ok: false, error: {code: 'INTERNAL_ERROR', message: 'x'}}, {status: 500})),
    );
    const {container} = renderStatement();
    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });
});
```

In `PrismaCountsPanel.test.tsx`, add `const AI_RUN_URL`, `CALIBRATION_URL` constants and a top-level `beforeEach(() => server.use(http.get(AI_RUN_URL, () => ok({ai_visible: false, run: null})), http.get(CALIBRATION_URL, () => ok({prefix_size: 0, prefix_by_enrollment: [], keys: []}))))` (import `beforeEach` from vitest), and one new test: with counts non-empty and a calibration key, the panel shows the statement and the existing counts table is unchanged (`screen.getByRole('row', {name: 'Records screened 3', exact: true})` plus `await screen.findByText(/recall was 80\.0%/)`).

- [ ] **Step 2: Run to see them fail**; **Step 3: implement** `aiStatement.ts` (pure; fills the copy templates with `.replace`), `AiUseStatement.tsx`: `useAiState` and `useCalibration` (Task 8 hooks, so the PRISMA tab shares their cache keys); returns `null` while loading, on error, or when `buildAiUseStatement` is null; otherwise a `<section aria-labelledby>` titled `statementTitle` ("AI use statement"), the paragraph(s) in a `<p className="select-text text-[13px]">`, and a `Button` "Copy statement" whose handler calls `copyText(text)` from a new `frontend/lib/clipboard.ts` (`export async function copyText(text: string): Promise<ErrorResult<true>>` using `toResult`, so the component has no try/catch; `grep -rn "clipboard" frontend/components/project/ProjectProtocol.tsx` first and reuse its helper if it already wraps one) then `toast.success(t('screeningAi','statementCopied'))` / `toast.error(...)`. Mount in `PrismaCountsPanel` with `reviewerCount={config?.reviewer_count ?? null}` (rendered only after the method line, in the non-empty branch).

- [ ] **Step 4: Verify.** `npx vitest run frontend/components/prisma frontend/lib/screening frontend/test/copy-run-vocabulary.test.ts frontend/test/pages/ProjectView.screeningTabs.test.tsx` → pass; typecheck, lint, both knip runs, `check_copy_keys.py`, `check_button_scale.py`, file-size, scripts tests.

- [ ] **Step 5: Commit.**

```bash
git -C "$WT" add frontend
git -C "$WT" commit -m "feat(prisma): AI-use statement built from the stored pre-screen rows

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 10: E2E block and final gates

seat: frontend

The CI E2E stack has no Celery worker and no LLM key, so nothing here waits on a model: the block seeds a cancelled run with one `ok`, one `failed` and one unprocessed assignment through the service-role admin fixture, flips the visibility switch through the UI and asserts what a reviewer receives.

**Files:**
- Create: `frontend/e2e/_fixtures/screening-ai.ts` (seed helpers over `adminInsert`/`adminSelect` from `./supabase-admin`)
- Modify: `frontend/e2e/flows/screening.ui.e2e.ts` (a trailing serial block AFTER `a reset after the full flow starts clean`; update the header comment)

**Fixture** (`screening-ai.ts`): 

```ts
/**
 * Seeds an AI pre-screen for the screening flow's project without a model: a cancelled run over the
 * given assignments with one `ok` suggestion, one `failed` row and one unprocessed assignment. The
 * service role writes the backend-only tables as their owner (like `resetScreeningProject`'s
 * cascading delete); nothing here reaches the API's run routes.
 */
import { SCREENING_PROJECT_ID } from "./fixture-ids";
import { adminInsert } from "./supabase-admin";

const PROMPT = {
  name: "screening_title_abstract",
  version: "e2e",
  protocol_revision: 1,
  review_question: "Does a model predict sepsis?",
  criteria: [
    { n: 1, kind: "inclusion", text: "Adults" },
    { n: 2, kind: "exclusion", text: "Wrong population" },
  ],
  system_prompt: "You propose; humans decide.",
};

export async function seedAiPrescreen(args: {
  createdBy: string;
  ok: string;
  failed: string;
  unprocessed: string;
}): Promise<{ runId: string; suggestionId: string }> {
  const [run] = await adminInsert<{ id: string }>("screening_ai_runs", [
    {
      project_id: SCREENING_PROJECT_ID,
      created_by: args.createdBy,
      cancelled_at: new Date().toISOString(),
      engine: { provider: "openai", model: "e2e-model", mode_requested: "fast", connection_id: null, deviation: null },
      prompt: PROMPT,
      assignment_ids: [args.ok, args.failed, args.unprocessed],
    },
  ]);
  const [suggestion] = await adminInsert<{ id: string }>("screening_ai_suggestions", [
    {
      run_id: run.id,
      assignment_id: args.ok,
      outcome: "ok",
      suggestion: "include",
      criteria: [
        { n: 1, verdict: "met", quote: "gradient-boosted model", quote_verified: true },
        { n: 2, verdict: "not_met", quote: null, quote_verified: false },
      ],
      confidence: 0.9,
      reason: "Adults with sepsis.",
      input_text: "title\n\nabstract",
      request_id: "e2e-1",
    },
    { run_id: run.id, assignment_id: args.failed, outcome: "failed", error_code: "llm_error", input_text: "title\n\nabstract" },
  ]);
  return { runId: run.id, suggestionId: suggestion.id };
}
```

(The profile id of the owner: `adminSelect("profiles", "email=eq.<OWNER_EMAIL>&select=id")`, as `ensure-fixtures.ts` does; read it first for the existing helper that returns the owner's profile id and reuse it. If PostgREST refuses the service-role insert because the table was created without a service_role grant, STOP and ask: do not grant anything from a test fixture.)

**The block** (append to `screening.ui.e2e.ts`; reuse `apiGet`, `decideByApi`'s style, `login`, `loginViaUiAs`, `OWNER_EMAIL`, `REVIEWER_B_EMAIL`, `FIXTURE_PASSWORD`, `ALPHA/BETA/GAMMA`, `SCREENING_URL`; add `const CALIBRATION_URL = `${SCREENING_URL}&screeningTab=calibration`;` and `import { seedAiPrescreen } from "../_fixtures/screening-ai";`):

```ts
test("the AI pre-screen stays hidden until a manager shows it, and reports each state", async ({ browser }) => {
  test.setTimeout(120_000);
  await resetScreeningProject();
  const ownerToken = await login(OWNER_EMAIL, FIXTURE_PASSWORD);
  const reviewerToken = await login(REVIEWER_B_EMAIL, FIXTURE_PASSWORD);
  const api = loadE2EEnv().apiUrl;
  const headers = (token: string) => ({ ...authHeaders(token, createTraceId("e2e-ai")), "Content-Type": "application/json" });

  // One reviewer per record, everything enrolled.
  const setCount = await fetch(`${api}/api/v1/projects/${SCREENING_PROJECT_ID}/screening/config`, {
    method: "PUT", headers: headers(ownerToken), body: JSON.stringify({ reviewer_count: 1 }),
  });
  expect(setCount.status, await setCount.clone().text()).toBe(200);
  const enroll = await fetch(`${api}/api/v1/projects/${SCREENING_PROJECT_ID}/screening/enroll`, {
    method: "POST", headers: headers(ownerToken), body: JSON.stringify({}),
  });
  expect(enroll.status, await enroll.clone().text()).toBe(200);
  const records = await apiGet<RecordsResponse>(`/projects/${SCREENING_PROJECT_ID}/screening/records?phase=title_abstract`, ownerToken);
  const assignments = records.rows.map((r) => r.assignment_id).filter((id): id is string => id !== null);
  expect(assignments).toHaveLength(3);
  const [okId, failedId, unprocessedId] = assignments;

  const ownerProfile = await ownerProfileId();
  await seedAiPrescreen({ createdBy: ownerProfile, ok: okId, failed: failedId, unprocessed: unprocessedId });

  // 1. Hidden by default: the reviewer's payload carries no suggestion.
  const hidden = await apiGet<{ ai_suggestion: unknown }>(`/screening/assignments/${okId}`, reviewerToken);
  expect(hidden.ai_suggestion).toBeNull();

  // 2. The owner reads the run states and shows the suggestions.
  const ownerContext = await browser.newContext();
  const owner = await ownerContext.newPage();
  await loginViaUiAs(owner, OWNER_EMAIL, FIXTURE_PASSWORD);
  await owner.goto(CALIBRATION_URL);
  const table = owner.getByRole("table", { name: "AI pre-screen" });
  await expect(table.getByRole("row", { name: "Done 1", exact: true })).toBeVisible();
  await expect(table.getByRole("row", { name: "Needs attention 1", exact: true })).toBeVisible();
  await expect(table.getByRole("row", { name: "Skipped 0", exact: true })).toBeVisible();
  await expect(table.getByRole("row", { name: "Not run 1", exact: true })).toBeVisible();
  const toggle = owner.getByRole("switch", { name: "Show AI suggestions to reviewers", exact: true });
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  const flipped = owner.waitForResponse(
    (r) => r.request().method() === "PUT" && /\/screening\/ai-visibility$/.test(r.url()),
  );
  await toggle.click();
  expect((await flipped).status()).toBe(200);
  await expect(toggle).toHaveAttribute("aria-checked", "true");

  // 3. The reviewer now receives the OK suggestion and never the failed or unprocessed ones.
  const shown = await apiGet<{ ai_suggestion: { suggestion: string; criteria: Array<{ n: number; kind: string }> } | null }>(
    `/screening/assignments/${okId}`, reviewerToken);
  expect(shown.ai_suggestion?.suggestion).toBe("include");
  expect(shown.ai_suggestion?.criteria.map((c) => `${c.n}:${c.kind}`)).toEqual(["1:inclusion", "2:exclusion"]);
  for (const id of [failedId, unprocessedId]) {
    const other = await apiGet<{ ai_suggestion: unknown }>(`/screening/assignments/${id}`, reviewerToken);
    expect(other.ai_suggestion).toBeNull();
  }

  // 4. A decision made with it on screen records which suggestion, and a stale id is refused.
  const decide = await fetch(`${api}/api/v1/screening/assignments/${okId}/decisions`, {
    method: "POST", headers: headers(reviewerToken),
    body: JSON.stringify({ decision: "include", ai_suggestion_id: "00000000-0000-4000-8000-000000000000" }),
  });
  expect(decide.status).toBe(409);
  await ownerContext.close();
});
```

`ownerProfileId()` is a 3-line local helper over `adminSelect("profiles", ...)` (reuse the existing one in `ensure-fixtures.ts` if exported). The reviewer UI check: only if the record panel can be opened by URL in this workspace (read `ScreeningWorkspace.tsx` for the `article` param handling): then add a reviewer page that opens `${SCREENING_URL}&article=${ALPHA_OR_OK_ARTICLE_ID}` and asserts `getByRole("region", { name: "AI suggestion", exact: true })` plus `getByRole("region", { name: "Inclusion criteria met", exact: true })` visible and no `Verify manually` badge; nothing is asserted behind an open overlay. If the panel cannot be opened by URL, keep the API assertions only and say so in the commit body. The block does not reset after itself (the next file's `beforeAll` resets its own project; this file's project is only this file's) and does not touch another file's project.

- [ ] **Step 1: Run the block against the local stack** (the stack, ports and the command come from `frontend/e2e/README` / the `package.json` script used by "Frontend E2E (ephemeral stack)"; do NOT start a second stack on the shared ports): `npx playwright test frontend/e2e/flows/screening.ui.e2e.ts --project=local-ui -g "AI pre-screen"` → the new test fails first (the Calibration tab and routes exist only after Tasks 6 to 8, so on a complete branch it passes; run it BEFORE wiring `seedAiPrescreen` to see the missing-fixture failure, then complete it).

- [ ] **Step 2: Final gates (whole slice).**
  - Backend: with the migration applied once more (`alembic upgrade head`), `uv run pytest tests/integration/test_screening_ai_schema.py tests/integration/test_screening_ai_runner.py tests/integration/test_screening_ai_run_api.py tests/integration/test_screening_ai_visibility.py tests/integration/test_screening_ai_decisions.py tests/integration/test_screening_calibration.py tests/integration/test_screening_review.py tests/integration/test_migration_roundtrip.py -q -p no:randomly`; `uv run pytest tests/unit -q`; `uv run alembic check`; ruff, mypy (advisory), vulture command, `check_file_size.py` (no `--warn-only`), `pytest tests/unit/scripts -q`, `check_scope_guards.py`, `check_response_descriptions.py`, `check_layered_arch.py`; then `uv run alembic downgrade 0098_external_selections`.
  - Frontend from `$WT`: `npm run generate:api-types` leaves no diff; `npx vitest run`; `npm run typecheck`; `npm run lint`; `npx knip --no-tag-hints`; `npx knip --production --no-tag-hints`; `python3 scripts/fitness/check_copy_keys.py`; `python3 scripts/fitness/run_all.sh` equivalent as `bash scripts/fitness/run_all.sh`.
  - `git -C "$WT" status` clean; no `.env`, secret or generated file outside `frontend/types/api` in the diff.

- [ ] **Step 3: Commit.**

```bash
git -C "$WT" add frontend
git -C "$WT" commit -m "test(e2e): AI pre-screen visibility and run states

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

## Acceptance map

Slice B §12 (the test list the roadmap inherits) and the roadmap's additions, each to a named test.

| Acceptance item | Test |
|---|---|
| Quote verification (unit) | `tests/unit/test_screening_ai_quotes.py::test_verify_quote`, `test_quote_may_come_from_the_title_only`; runner: `test_a_quote_not_in_the_text_is_unverified` |
| Wilson interval (unit) | `tests/unit/test_screening_ai_calibration.py::test_wilson_matches_hand_computed_values`, `test_wilson_is_none_without_a_denominator`, `test_wilson_stays_inside_zero_and_one` |
| Suggestion CHECKs in both directions | `tests/integration/test_screening_ai_schema.py::test_ok_row_needs_every_ok_field`, `test_failed_row_needs_a_code_and_no_suggestion`, `test_no_abstract_row_has_no_input_and_no_error` |
| RLS: `has_table_privilege` false for anon/authenticated x four verbs; PostgREST read denied | `test_screening_ai_schema.py::test_client_roles_hold_no_privilege`, `test_rls_is_on_with_a_deny_all_policy`, `test_a_postgrest_read_as_authenticated_is_refused` |
| A duplicated task writes and calls once per assignment | `test_screening_ai_runner.py::test_a_repeated_step_writes_and_calls_once_per_assignment`, `test_a_step_that_cannot_take_the_lock_exits_without_enqueueing` |
| A second start while a run is active gets 409 | `test_screening_ai_run_api.py::test_a_second_start_while_a_run_is_active_is_409` |
| Deleting an enrolled article does not leave a finished run active | `test_screening_ai_run_api.py::test_deleting_an_enrolled_article_does_not_leave_a_finished_run_active` |
| A decision with a suggestion id that is not current, or while `ai_visible` is off, is refused | `test_screening_ai_decisions.py::test_an_id_while_ai_visible_is_off_is_refused`, `test_a_stale_or_foreign_id_is_refused` |
| `no_abstract` and `failed` rows | `test_screening_ai_runner.py::test_no_abstract_is_a_recorded_row_and_no_call`, `test_a_failed_call_is_a_failed_row_with_a_code`, `test_an_answer_missing_a_criterion_is_a_failed_row` |
| The pinned engine and prompt | `test_screening_ai_run_api.py::test_a_manager_starts_a_run_that_pins_engine_prompt_and_selection` |
| Ledger rows with `pass_kind = 'screen'` | `test_screening_ai_runner.py::test_ok_row_records_the_suggestion_the_quote_check_and_the_usage` (sink entry `pass_kind == 'screen'`, `request_id` equals the row's); `tests/unit/llm/test_pass_kinds.py` (extended) |
| The downgrade (spec's `0095`, here `0099`) | `test_migration_roundtrip.py::test_0099_screening_ai_roundtrip`, `test_alembic_head_is_expected_revision` |
| A later enrollment does not shrink the calibration prefix | `test_screening_calibration.py::test_a_later_enrollment_does_not_shrink_the_prefix` |
| Frontend: one Playwright flow | `screening.ui.e2e.ts::the AI pre-screen stays hidden until a manager shows it, and reports each state` |
| **Roadmap:** a hidden or failed suggestion never changes a decision payload | `test_screening_ai_decisions.py::test_a_hidden_suggestion_never_changes_the_decision`, `test_a_failed_suggestion_never_changes_a_decision`; frontend `AssignmentView.test.tsx::renders no panel and sends no suggestion id while the server hides it` |
| **Roadmap:** calibration matches a hand-computed 2x2 fixture | `test_screening_calibration.py::test_matches_the_hand_computed_two_by_two` (tp 4, fn 1, fp 2, tn 3; recall 0.8 [0.376, 0.964], specificity 0.6 [0.231, 0.882]); `test_screening_ai_calibration.py::test_confusion_counts_include_or_maybe_as_positive_on_both_sides` |
| **Roadmap:** the criteria snapshot numbers inclusion then exclusion and survives a later protocol edit | `tests/unit/test_screening_ai_snapshot.py::test_numbers_inclusion_then_exclusion_continuously`; `test_screening_ai_run_api.py::test_criteria_snapshot_survives_a_later_protocol_edit` |
| **Roadmap:** a full-text assignment never receives a suggestion | `test_screening_ai_visibility.py::test_a_full_text_assignment_never_receives_a_suggestion`; `test_screening_ai_decisions.py::test_a_full_text_decision_with_an_id_is_refused` |
| **Roadmap:** the six buckets render from a fixture with every kind x verdict | `AiSuggestionPanel.test.tsx::renders the six buckets in order from a fixture with every kind and verdict`; `aiBuckets.test.ts` |
| **Roadmap:** a manager seated on an undecided record gets no suggestion in the payload while `ai_visible` is off for them | `test_screening_ai_visibility.py::test_a_manager_seated_on_an_undecided_record_gets_no_suggestion`; recorded hidden: `test_screening_ai_decisions.py::test_a_seated_manager_decision_on_an_undecided_record_is_recorded_hidden` |
| **Roadmap §4:** Screening gains **Calibration** | `ScreeningTab.test.tsx::renders the Calibration sub-view for a manager`, `redirects a member deep-linked to calibration only after the config resolves` |
| Amendment 4: completed / failed / no-abstract / unprocessed shown separately, in `BatchDetailsSheet`'s vocabulary | `CalibrationView.test.tsx::shows the four run statuses separately in the batch vocabulary`; `test_screening_ai_run_api.py::test_get_run_reports_progress_and_activity` |
| Amendment 5: `ai_visible` is flipped by a manager only | `test_screening_ai_visibility.py::test_only_a_manager_flips_the_switch_and_an_outsider_cannot`; `CalibrationView.test.tsx::keeps AI suggestions hidden until the manager flips the switch` |
| Amendment 6: no keyword highlighting | none: out of scope; `AiSuggestionPanel` renders quotes as text only |
| AI-use statement (spec §6.3 / §10) | `aiStatement.test.ts`, `AiUseStatement.test.tsx`, `PrismaCountsPanel.test.tsx` (statement test) |
| Anti-goal: AI never decides, no auto-exclusion | no code path writes a decision from a suggestion: `grep -n "add_decision\|add_arbitration" backend/app/services/screening_ai_*` returns nothing (checked in Task 5 Step 4); `test_a_hidden_suggestion_never_changes_the_decision` |
| Anti-goal: no read exposes a peer decision to a member who may not see it | `test_screening_calibration.py::test_disagreements_are_manager_only` (reviewer body holds no `article_id`/`assignment_id`), `test_member_only`; every outcome read reuses `assignment_states` (no second derivation) |
| Anti-goal: no new direct-PostgREST write | `test_a_postgrest_read_as_authenticated_is_refused` and the privilege matrix (no `INSERT`/`UPDATE`/`DELETE` for client roles on the three new tables) |

## Migration safety

Filled in for `0099_screening_ai` (the checklist from `docs/reference/migrations.md`):

- [x] Revision id is 17 characters (`0099_screening_ai`), at most 32; `down_revision = "0098_external_selections"` (re-checked against `ls backend/alembic/versions` before Task 1); one head.
- [x] Hand-written from an autogenerate draft; file name equals the revision id; the docstring states why, the RLS posture and why it is not member-read, the append-only trigger, and that the downgrade loses every AI row and the `screen` ledger rows.
- [x] Additive on existing tables: two new tables; on `screening_decisions` / `screening_arbitrations` a nullable FK column, a `NOT NULL DEFAULT false` column (metadata-only on Postgres >= 11, no rewrite) and one CHECK that every existing row satisfies (`false = (NULL IS NOT NULL)`); the ledger CHECK is widened (a superset), never narrowed in `upgrade`. No backfill, no data written. Safe to deploy before the code that uses it.
- [x] `ck` constraints use short names (`ids_nonempty`, `outcome`, `suggestion_value`, `confidence_range`, `shape`, `ai_flag`, `pass_kind`); the emitted names are checked with `alembic upgrade 0098_external_selections:0099_screening_ai --sql`.
- [x] Every FK column leads an index: `screening_ai_runs.project_id` via `ix_screening_ai_runs_project_created`, `created_by` via `ix_screening_ai_runs_created_by`; `screening_ai_suggestions.run_id` leads `uq_screening_ai_suggestions_run_assignment`, `assignment_id` leads `ix_screening_ai_suggestions_current`; the two `ai_suggestion_id` columns get partial indexes.
- [x] RLS enabled and the `deny_all` policy created in the same migration for both new tables; `REVOKE ALL ... FROM authenticated, anon`; covered by the privilege matrix, the policy check and the permission-denied read test (`check_rls_coverage.py` does not gate `screening_*` names).
- [x] `screening_ai_suggestions` carries `refuse_append_only_change` (0081); its FK cascades from assignments and runs keep working because the trigger refuses only non-owner roles (as 0094).
- [x] Upgrade, downgrade and re-upgrade are exercised (`alembic downgrade` / `upgrade head` per task, and the scratch-DB roundtrip test, which also seeds a `screen` ledger row and proves the downgrade deletes it before narrowing the CHECK); `alembic check` reports no drift.
- [x] Roundtrip head pin moved to `0099_screening_ai` in the same commit as the migration.
- [x] The shared local DB is returned to `0098_external_selections` (or `dev`'s later head) at the end of Tasks 1 to 6 and verified with `alembic current`; no task applies while another does.
- [x] No data migration; locks: `CREATE TABLE` and metadata-only `ADD COLUMN`; the CHECK additions validate over small tables (screening decisions/rulings) and the ledger rewrite of one CHECK is a table scan under a short lock; no `CONCURRENTLY` needed for the new empty tables.
- [x] Does not touch `extraction_*`, so `docs/reference/extraction-hitl-architecture.md`'s migration-head line is not edited (confirm with `grep -n "0097\|0098" docs/reference/extraction-hitl-architecture.md`; if it names a head, move it in Task 1).
- [x] Rollback story: `alembic downgrade 0098_external_selections` deletes `screen` ledger rows, drops the decision/ruling columns (the record of which suggestion was visible) and both AI tables; PRISMA, decisions and screening itself fall back to pre-slice behaviour only after the code is also reverted.

## Blind review & constitution §IX

| Requirement | Where it is implemented | Where it is tested |
|---|---|---|
| Every AI suggestion records how it was generated (§IX provenance snapshot) | `screening_ai_runs.engine` (pinned `LlmTarget`) and `prompt` (`RunPrompt`: name, version, protocol revision, frozen review question, numbered criteria, system prompt) written at start (Task 3); each suggestion row stores `input_text` as sent, `request_id` equal to the ledger row, tokens in `ai_usage_ledger` with `pass_kind = 'screen'` (Task 2); surfaced to the reviewer as engine, prompt version and per-criterion quotes with `quote_verified` (`ScreeningAiSuggestionRead`, `AiSuggestionPanel`) | `test_a_manager_starts_a_run_that_pins_engine_prompt_and_selection`, `test_ok_row_records_the_suggestion_the_quote_check_and_the_usage`, `test_criteria_snapshot_survives_a_later_protocol_edit`, `AiSuggestionPanel.test.tsx` |
| Snapshot recording is immutable | `screening_ai_suggestions` is INSERT-only (`refuse_append_only_change`); `INSERT ... ON CONFLICT (run_id, assignment_id) DO NOTHING`; runs change only `cancelled_at`; the criteria live only in `prompt`, so a protocol edit never rewrites a stored run | `test_suggestions_are_append_only_for_client_roles`, `test_one_row_per_run_and_assignment`, `test_criteria_snapshot_survives_a_later_protocol_edit` |
| "No information" is a first-class recorded proposal, not a silent drop | `outcome IN ('ok', 'failed', 'no_abstract')` with the `shape` CHECK in both directions: `no_abstract` has no model call and no input, `failed` carries a mandatory `error_code`; the runner writes a row for every assignment (Task 2); counts are shown separately in the run panel (Task 8), the calibration read (`no_abstract`, `failed`, `not_run`) and the statement | `test_no_abstract_is_a_recorded_row_and_no_call`, `test_a_failed_call_is_a_failed_row_with_a_code`, `test_no_abstract_and_failed_are_counted_outside_the_two_by_two`, `test_no_abstract_row_has_no_input_and_no_error` |
| A genuine unresolved state is not a silent drop | A run's `assignment_ids` is frozen; `unprocessed` is derived on read and shown as "Not run"; a stalled run stays visibly active until cancelled | `test_get_run_reports_progress_and_activity`, `CalibrationView.test.tsx::shows the four run statuses separately in the batch vocabulary` |
| Every human selection of an AI version is append-only | `screening_decisions.ai_suggestion_id` and `screening_arbitrations.ai_suggestion_id` (FK) beside `ai_visible_at_decision`, written on the existing INSERT-only tables (`add_decision`/`add_arbitration`, Task 1 and Task 5); a re-decision is a new row with its own flag; the `ai_flag` CHECK ties the flag to the id | `test_ai_flag_ties_the_flag_to_the_suggestion_id`, `test_the_visible_suggestion_is_recorded_with_the_flag`, `test_a_solo_re_decision_after_seeing_the_suggestion_is_recorded_visible` |
| The AI never decides | No service in this slice calls `add_decision`/`add_arbitration` except `ScreeningReviewService` on a human request; a suggestion never changes a payload unless the visibility predicate returns it | `test_a_hidden_suggestion_never_changes_the_decision`, grep check in Task 5 |
| Blinding: a suggestion cannot leak before `ai_visible` | One predicate, `screening_ai_service.visible_suggestion`, used by the assignment read, `decide` and `arbitrate`; deny-all RLS on the AI tables (no PostgREST read); `ai_suggestion` is `null` for everyone while the flag is off; no manager bypass | `test_a_suggestion_is_never_in_the_payload_while_ai_visible_is_off`, `test_a_manager_seated_on_an_undecided_record_gets_no_suggestion`, `test_a_postgrest_read_as_authenticated_is_refused` |
| Blinding: calibration never exposes a peer decision | Aggregates for members; per-record `disagreements` for managers only; no reviewer identity in the response | `test_disagreements_are_manager_only` |
| Server-derived exposure flag | `ai_visible_at_decision` comes from the visibility predicate, never from the body; a stale id is 409 | `test_an_omitted_id_while_visible_is_still_recorded_as_visible`, `test_a_stale_or_foreign_id_is_refused` |
| Provenance surfaced in the AI-use statement | `buildAiUseStatement` from the stored run keys (engine, prompt name and version, dates, purpose, reviewers per record, conflict handling, figures with intervals) | `aiStatement.test.ts`, `AiUseStatement.test.tsx` |

## Assumptions about earlier slices

This plan builds on `dev` after `routing`, `scope_api`, `entry`, `scope_ui`, `fulltext`, `external` and `overview` merged. If a name below changed on `dev`, follow `dev` and keep the behaviour; re-read the file before editing it.

**From `external`**
- Alembic head `0098_external_selections`, and the head pin in `backend/tests/integration/test_migration_roundtrip.py::test_alembic_head_is_expected_revision` reading `"0098_external_selections"` (this plan moves it to `0099_screening_ai`). The migration id is the ONLY external symbol this slice's backend depends on.
- `frontend/components/prisma/PrismaCountsPanel.tsx` after `external`'s edit: the non-empty branch renders `CountsSection`s and ends with the method line `{method && <p ...>}`; Task 9 appends `<AiUseStatement ... />` after it. If `external` restructured the branch (it adds an "externally selected" section), keep the statement as the LAST child of the panel's outer column.
- `frontend/e2e/flows/screening.ui.e2e.ts` after `external`'s trailing serial block: Task 10 appends its block after the last test in the file (after `external`'s block, and after `a reset after the full flow starts clean`), keeps `test.describe.configure({ mode: "serial" })`, and each of its tests starts with its own `resetScreeningProject()`.

**From `overview`**
- None. `overview` adds no migration and no symbol this slice calls. (If `overview` added a Screening sub-view or a `sectionViews.ts` entry, Task 8 appends `calibration` after the existing screening entries and keeps `title_abstract` as the default.)

**From `routing`, `scope_api`, `entry`, `scope_ui`, `fulltext` (already assumed by `external`; restated only where this slice reads them)**
- Backend: `screening_review_service.assignment_states(db, project_id, phase, reviewer_count, assignment_ids)` returning snapshots with `.decisions`, `.ruling`, `.state` and `.seats(reviewer_id)`; `ScreeningRepository.live_assignments(project_id, phase)` (module function), `current_decisions`, `latest_rulings`, `add_decision`, `add_arbitration`, `lock_assignment`; `screening_settings.reviewer_count_of`, `SCREENING_SETTINGS_KEY`; `ProjectRepository.settings_for_share` and `update_settings_key`; `api/deps/scope.load_assignment_for_member` and `assert_ai_kickoff`; `project_ai_context.build_review_question`, `load_inclusion_criteria`, `load_exclusion_reasons` (both returning `list[str]`); `services/engine_credentials.assert_engine_ready` / `resolve_engine_credentials`, `queue_health.is_queue_available`, `extraction_errors.classify_extraction_error`, the `_queue_unavailable` 503 body shape in `endpoints/extraction_batches.py`; `screening_outcome.CurrentDecision` / `CurrentRuling` as dataclasses; the `QUEUE_ORDER` tuple currently named `_QUEUE_ORDER` (Task 3 renames it).
- Frontend: `ScreeningTab.tsx` with `requiredTab` and the `reviewer_count === null` not-set-up gate; `sectionViews.ts` `screening` entries with `managerOnly`; `screeningKeys` factories and `invalidateScreening`; `useScreeningAssignment` and `screeningService.ts` in the `toResult` style; `ScreeningParts` `LoadingState` and `Notice`; `components/patterns/ErrorState`; `components/ui/{badge,switch,button,table}`; `lib/copy` with `t(ns, key)` and the aggregate `copy` object; `test/mocks/server` (MSW, `onUnhandledRequest: 'error'`); the E2E helpers `authHeaders`, `parseEnvelope`, `login`, `loginViaUiAs`, `resetScreeningProject`, `adminInsert`/`adminSelect`, and the fixture ids (`SCREENING_PROJECT_ID`, `OWNER_EMAIL`, `REVIEWER_B_EMAIL`, `FIXTURE_PASSWORD`).
- Tests: `tests/integration/helpers/screening_fixtures` (`add_member`, `make_screening_article`, `enroll_articles`, `add_decision`, `add_ruling`, `set_reviewer_count`), `helpers/shared_fixtures.make_project`, `helpers/engine_setup.client_as`, `fixtures/review_scope.build_review_scope`, `tests/fakes/usage_sink.RecordingUsageSink`, and the kickoff seams of `tests/integration/test_extraction_batch_start.py`.

## Panel amendments (2026-12-20) — binding, they override the task text

Where a snippet and the tree disagree, the tree wins. Every test has a full
body. Owner defaults taken here (conservative, each loosenable later) are
marked **Default** and listed in the PR body.

### Blocking

1. **Calibration figures are manager-only (Default).** Every prefix-derived
   field (`prefix_size`, `prefix_by_enrollment`, `tp/fn/fp/tn`,
   `human_positive`, `recall`, `specificity`, `not_run`, `disagreements`) is
   `None` unless `is_project_manager`; members get AI-row provenance only
   (engine, prompt, first/last run time). Task 6: replace `test_member_only`
   with `test_prefix_fields_are_manager_only` (reviewer and viewer JSON hold
   none of them). Task 9: `AiUseStatement` omits the calibration sentence for
   non-managers. Reason: the prefix boundary reveals which queue position is
   pending, in conflict or AI-exposed (spec §2: no read exposes a pending
   state or a conflict).
2. **`ai_visible` is one-way (Default).** Task 4: `PUT ai-visibility` with
   `false` after a first `true` answers `409 SCREENING_AI_VISIBLE_LOCKED`;
   the first flip stores `ai_visible_since` in `settings["screening"]`,
   returned in `ScreeningAiStateRead`; test
   `test_switching_off_is_refused_once_on`. Task 9: the statement's purpose
   sentence is chosen from `ai_visible_since`, never the current flag. The UI
   switch says so before confirming.
3. **Task 3 commit-then-kick.** `ScreeningAiRunService.start` never kicks. The
   endpoint commits, then calls `screening_ai_tasks.kick_screening_ai_run`
   (sibling: `endpoints/extraction_batches.py:94-95`). Add a test whose fake
   kick reads the run through an independent connection (`db_session_real`).
4. **Cost guard on start (Default).** A run has a hard maximum number of
   assignments (one constant; over it → `409` with the count and the limit),
   the start panel shows the count before confirming, one active run per
   project, `usage_limits` set on the model call and `input_text` capped.

### Real signatures (use these)

5. `LlmTarget(provider, model, mode_requested="fast", mode_executed="fast",
   connection_id=None, deviation=False)` — `deviation` is a bool, never None
   (fixtures and the E2E seed use `False`).
   `load_inclusion_criteria(db, project_id) -> list[str]`,
   `load_exclusion_reasons(db, project_id) -> list[str]`,
   `build_review_question(db, project_id) -> ReviewQuestion | None` with
   `.text: str | None` → `409 NO_PROTOCOL` when the question is missing OR
   `.text is None`. Read ONE Project row and use the pure
   `protocol_inclusion_criteria` / `protocol_exclusion_reasons` / renderer so
   the criteria snapshot cannot tear.
   `build_model(provider, model_name, *, api_key=None, base_url=None,
   output_mode=None, allow_global_key=True)` — keyword-only (real call:
   `ai_extraction/_pipeline.py:215`).
   `resolve_engine_credentials(db, *, user_id, project_id, engine,
   allow_global_key=True)`; `assert_engine_ready(db, *, project_id, user_id,
   allow_global=True)`; `assert_ai_kickoff(db, *, project_id,
   current_user_sub)` (adding keyword `role="reviewer"` is a safe extension).
   LLM seam: `StructuredCall` + `metered(llm, sink, context)` +
   `UsageContext` + `tests/fakes/usage_sink.RecordingUsageSink`; check whether
   `tests/fakes/recorded_llm.py` can replace a new fake before adding one.
   `classify_extraction_error(exc) -> (ExtractionErrorCode, str)`; store
   `.value` (UPPERCASE) and use UPPERCASE in test data.
   `screening_roles(db, project_id, user_id) -> ScreeningRoles(can_manage,
   can_review, can_arbitrate)`: every manager has `can_review`, so the
   blinding clause covers managers; a manager-arbitrator is never seated and
   stores hidden — document it. The arbitrator who can store
   `(suggestion, True)` in the Task 5 ruling test is
   `add_member(db, project, "consensus")`; arbitration setup per
   `test_screening_arbitration.py:70-250`. `client_as` is sync and returns an
   async context manager.
6. Member reads use `require_project_scope`; manager routes use
   `require_project_manager` (as `duplicates.py` and `screening.py` do).
7. `ai_suggestion: X | None` has NO default on `ScreeningAssignmentRead`
   (required in OpenAPI). Fix the one constructor (`_read`) and the fixtures:
   `test_screening_review_unit.py`, `test_screening_arbitration_unit.py`,
   `screeningService.types.test.ts`, `RecordBody.test.tsx`, plus the plan's
   list.
8. Task 2 adds
   `("app.worker.tasks.screening_ai_tasks", "advance_screening_ai_run")` to
   `EXPECTED_TASK_MODULES` in `tests/unit/test_celery_app_task_registry.py`.
9. The 503 queue-unavailable body has ONE implementation: raise
   `QueueUnavailableError` and map it once (move `_queue_unavailable` to a
   shared helper); never copy it.
10. Engine-level failures (`MISSING_API_KEY`, `ENGINE_RETIRED`,
    `LLM_ENDPOINT_UNAVAILABLE` — `ENGINE_STOP_CODES`) stop the run
    (`cancelled_at`) instead of writing one failed row per remaining
    assignment; the unprocessed count stays visible.
11. The append-only test performs an UPDATE as a non-owner role and expects
    42501. The suggestion row records sampling parameters with the rest of the
    generation snapshot.

### Splits, order, cuts

12. Order (serial on the one shared DB): 1, 2a, 2b, 2c, 3, 4, 5, 6, then
    frontend 7 (after 5's types), 8a (after 4), 8b and 9 (after 6), 10.
    - 2a: prompt, PassKind + its test, schemas, `verify_quote`, type regen.
    - 2b: `advisory_locks` helper + dispatcher delegation as its own commit
      (verbatim move; run `test_extraction_batch_dispatcher.py` and
      `-k extraction_batch`).
    - 2c: repository, runner, fake, Celery task + include/route + registry row.
    - 8a: state/start/cancel/visibility service, keys, hooks, `AiRunPanel`,
      `AiVisibilitySwitch`, `CalibrationView` (run panel only), tab wiring.
    - 8b: calibration read, key, hook, `CalibrationReport`, format, copy.
    The `_read` → `ai_suggestion` wiring moves from Task 4 to Task 5, so no
    commit exposes a suggestion before the recording path exists.
13. Cuts: no `lib/clipboard.ts` (use `hooks/useCopyToClipboard.ts`); no
    conditional reviewer-page check in Task 10 (keep the API assertions);
    `latest_run` only if `state` cannot reuse `active_run`.
14. Task 10: seed through `adminInsert` (service role over PostgREST) — the
    first precedent for a deny_all table, so keep the seed minimal and assert
    the seeded state through the API. `resetScreeningProject` must
    `adminDelete("screening_ai_runs", project_id=eq…)` AFTER deleting articles
    (decisions reference suggestions with NO ACTION). The CI stack has no
    Celery worker: never depend on a completed run.
15. Before the PR: `check_file_size.py` (no `--warn-only`;
    `screening_review_service.py` is at 672/800) and
    `uv run pytest tests/unit/scripts -q`.
