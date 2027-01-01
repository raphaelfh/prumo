---
status: shipped
last_reviewed: 2026-12-21
owner: '@raphaelfh'
shipped_on: 2026-12-20
---

# Slice `scope_api`: the included-set resolver Implementation Plan

> **Archived: historical record, not the current state.** Shipped in #1107.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Spec:** [`docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-12-20-puraite-roadmap-design.md`](../../../specs/archive/2027-01-01-shipped-sweep/2026-12-20-puraite-roadmap-design.md) §5.3 (consumers: §5.4 `scope-ui`, §5.6 `external`). The spec merges via PR #1105; until then read it from the `puraite-roadmap` worktree.

**Goal:** one server function answers "which articles are the project's included reports", and one endpoint serves it, so Extraction, Quality Assessment, AI batches and export (later slices) stop re-deriving it. Outcomes only: no decision, reviewer or conflict leaves the function.

**Architecture:** `included_article_ids(db, project_id) -> ScopeResolution` lives in `backend/app/services/screening_review_service.py`, next to `assignment_states` (its only input; `assignment_states` already drops removed duplicates and moved articles). A new `article_scope_service.resolve_scope` wraps it for the three scopes and raises the typed 409 for `external`. A new endpoint module serves `GET /api/v1/projects/{id}/articles/scope`. The one include predicate (`is_include`) moves into `screening_outcome.py` and `prisma_service.reports_box` uses it too. The shared fixture `backend/tests/integration/fixtures/review_scope.py` builds the eight-report project every later scope slice imports. No migration, no frontend code.

**Tech Stack:** FastAPI, Pydantic v2, SQLAlchemy 2 async, pytest against real local Supabase Postgres, `openapi-typescript` via `npm run generate:api-types`.

## Global Constraints

- **Worktree.** `WT=/Users/agent/claude-remote/Apps/prumo/.claude/worktrees/roadmap-scope_api` (branch `claude/roadmap-scope-api`). Use `git -C "$WT"` and absolute paths; never touch the main checkout; never `git switch` there. Confirm with `git -C "$WT" status` that edits landed in `$WT`.
- **English only** in code, comments, commits, docs and copy keys.
- **Layering** `api -> services -> repositories -> models` (`scripts/fitness/check_layered_arch.py`). The endpoint imports a service and schemas only; the SQL for "all non-removed articles" lives in `ScreeningRepository` (it already owns `removed_duplicate`); `schemas` import no service.
- **API envelope.** `ApiResponse[ArticleScopeRead]` with a typed model (never `ApiResponse[dict[str, Any]]`; `check_api_response_envelope.py`). A new 409 is declared in `responses=` with a literal `"description"` (`check_response_descriptions.py`). Errors raise an `AppError` subclass; the global handler wraps them.
- **Ownership in the WHERE clause.** Every read takes `project_id` as a required keyword and scopes by it in SQL; no `db.get`-then-compare. The only ownership predicate is `require_project_scope` on the path; no new copy of any predicate (`check_scope_guards.py`).
- **Blind review.** Nothing a peer decided leaves the resolver: the response carries article ids, counts and the configured flag only. A pending record and a conflict contribute identically (neither is included, neither is counted anywhere).
- **Tests.** Integration over mocks, against the real local Supabase Postgres. From `$WT/backend`: `uv run pytest <path> -q -x` (one file or `-k`), `make test-backend` from `$WT` for the whole suite. Use `db_session` (SAVEPOINT-isolated); `client_as(...)` for HTTP; real members through `add_member`. Never `make db-fresh`, `make reset-db` or `supabase db reset` (the ONE local stack is shared by every worktree). No `alembic upgrade`: this slice has no migration, and the DB must stay at `dev`'s head.
- **No migration**, no model change, no new table.
- **API types.** The slice changes a route and a schema: `npm run generate:api-types` from `$WT` and commit `frontend/types/api/{openapi.json,schema.d.ts}` (Task 3).
- **Dead code.** The vulture baseline (`backend/.vulture_baseline`) stays untouched or shrinks. Vulture scans `backend/app` only, so `included_article_ids` has no app caller until Task 2; the vulture gate is therefore run at the end of Task 2 and Task 3, not Task 1 (single PR).
- **Commits.** One conventional commit per task, never push. End each commit message with `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`.
- **MCP.** No schema or error used by `backend/app/api/mcp/` changes (`ApiErrorCode` gains a member; the MCP error map is untouched).

## Rulings

1. **Home of the rule.** `screening_review_service.included_article_ids` (spec text), not a new module: it must sit beside `assignment_states` ("THE one place that loads and derives assignment state") and `full_text_candidates`, which it also calls. The three-scope wrapper `resolve_scope` is a separate service so the endpoint never branches on scope.
2. **PRISMA shares the predicate, not the call.** `prisma_service.reports_box` keeps its own snapshots (it also needs excluded, not-retrieved and pending counts, and reads `reports_included` only with full text on, where the resolver and PRISMA agree). Calling `included_article_ids` from PRISMA would double-load every full-text snapshot and add article-id queries it does not use. Instead the one include test becomes `screening_outcome.is_include(state)`, used by both; a parity test pins `reports_included == len(ids)`. PRISMA output is unchanged.
3. **`configured` means title/abstract reviewer count set** (the same condition `ScreeningReviewService.records` uses to answer `SCREENING_NOT_CONFIGURED`). Unconfigured: `included` and `awaiting_full_text` are empty/0, never an error; `scope=all` still lists the articles, with `screening: "unconfigured"`.
4. **`awaiting_full_text` is `len(full_text_candidates(...))`**: title/abstract outcome include or maybe, no full-text assignment, full text on; 0 with full text off. One rule shared with PRISMA's `full_text_in_progress`. If the spec meant include only, the count is high by the maybes.
5. **Ids sorted by UUID** for both `included` and `all` (deterministic, no extra query); not queue order.
6. **`scope` defaults to `included`** and an unknown value is the framework's 422. `external` raises `ScopeUnavailableError` (409 `SCOPE_UNAVAILABLE`) before any read; slice `external` replaces that branch.
7. **"Same with full text off" returns six ids, not two.** With full text off the rule is the title/abstract outcome, and the fixture's six live title/abstract includes (all but the removed duplicate and the never-enrolled report) qualify. The test asserts six and names why.
8. **Fixture location.** `backend/tests/integration/fixtures/review_scope.py` as the spec names it (a new package beside the existing `helpers/`; it composes the `helpers/screening_fixtures.py` builders, not a second copy).

## Acceptance map (spec §5.3, plus the inherited rules)

| Spec item | Test (file) |
|---|---|
| Eight-report fixture, full text on -> two ids | `test_full_text_on_resolves_the_two_final_inclusions` (resolver) |
| Same, full text off | `test_full_text_off_resolves_title_abstract_includes` (resolver) |
| Reopened inclusion leaves the set | `test_ruling_reopens_a_final_inclusion`, `test_solo_redecision_leaves_the_set_with_full_text_off` (resolver) |
| Never included: maybe, pending, conflict, not retrieved, moved, removed, unenrolled, awaiting | `test_maybe_and_pending_are_never_included`, `test_moved_article_leaves_the_set`, plus the fixture assertions (resolver) |
| Unconfigured screening | `test_unconfigured_screening_resolves_empty` (resolver), `test_unconfigured_screening_returns_empty_ids` (endpoint) |
| PRISMA shares the rule | `test_prisma_reports_included_matches_the_resolver` (resolver) |
| Viewer may read | `test_viewer_reads_the_scope` (endpoint) |
| Non-member 403 / unknown project | `test_non_member_is_refused`, `test_unknown_project_is_refused` (endpoint) |
| `scope=all` = every non-removed article | `test_all_scope_returns_every_non_removed_article` (endpoint) |
| `scope=external` -> 409 | `test_external_scope_is_unavailable` (endpoint) |
| Envelope + typed model; outcomes only | `test_response_carries_outcomes_only` (endpoint) |
| Handler branches (diff coverage) | `tests/unit/test_article_scope_endpoint_unit.py` |
| `check_scope_guards.py` passes with the guard registered | Task 3 command + `backend/AGENTS.md` entry |
| API types committed | Task 3 `npm run generate:api-types` diff |

---

### Task 1: Shared fixture, the include predicate and `included_article_ids`

**Files:**
- Create: `backend/tests/integration/fixtures/__init__.py` (empty)
- Create: `backend/tests/integration/fixtures/review_scope.py`
- Create: `backend/tests/integration/test_article_scope_resolver.py`
- Modify: `backend/app/services/screening_outcome.py` (add `is_include`)
- Modify: `backend/app/services/prisma_service.py` (`reports_box` uses `is_include`)
- Modify: `backend/app/services/screening_review_service.py` (`ScopeResolution`, `included_article_ids`)

- [ ] **Step 0: Preflight (read-only).** The worktree has no gitignored env.
  ```bash
  WT=/Users/agent/claude-remote/Apps/prumo/.claude/worktrees/roadmap-scope_api
  [ -f "$WT/backend/.env" ] || cp /Users/agent/claude-remote/Apps/prumo/backend/.env "$WT/backend/.env"
  nc -z 127.0.0.1 54322 && echo pg-up || echo pg-down
  cd "$WT/backend" && uv run alembic current
  ```
  If `pg-down`, start the shared stack with `make start` from `$WT` (never a reset) and re-run. `alembic current` must print `dev`'s head; if it says `Can't locate revision`, follow `backend/AGENTS.md` § Local database. Do not run `alembic upgrade`.

- [ ] **Step 1: Write the fixture module** `backend/tests/integration/fixtures/review_scope.py`:
  ```python
  """The eight-report review project every scope slice tests against.

  Title/abstract has ONE reviewer, full text has TWO. Reports (all in one fresh project):
  inclusion_a / inclusion_b  title/abstract include; full text decided include by both
  full_text_exclusion        title/abstract include; full text excluded by both
  not_retrieved              title/abstract include; full text not_retrieved by both
  awaiting_full_text         title/abstract include; not enrolled in full text
  unresolved                 title/abstract include; full text conflict (include vs exclude)
  removed_duplicate          title/abstract include; removed as a duplicate of inclusion_a
  never_enrolled             in no phase
  Full text on: the included set is {inclusion_a, inclusion_b}. Full text off it is the six
  live title/abstract includes (``title_abstract_includes``).
  """

  from __future__ import annotations

  from dataclasses import dataclass
  from uuid import UUID

  from sqlalchemy.ext.asyncio import AsyncSession

  from app.models.screening import FULL_TEXT
  from app.repositories.project_repository import ProjectRepository
  from tests.integration.conftest import SEED
  from tests.integration.helpers.screening_fixtures import (
      add_decision,
      add_member,
      enroll_articles,
      make_screening_article,
      remove_duplicate,
      set_reviewer_count,
  )
  from tests.integration.helpers.shared_fixtures import make_project

  MANAGER = SEED.primary_profile


  @dataclass(frozen=True)
  class ReviewScope:
      project_id: UUID
      reviewer_1: UUID
      reviewer_2: UUID
      viewer: UUID
      inclusion_a: UUID
      inclusion_b: UUID
      full_text_exclusion: UUID
      not_retrieved: UUID
      awaiting_full_text: UUID
      unresolved: UUID
      removed_duplicate: UUID
      never_enrolled: UUID
      ta_assignments: dict[UUID, UUID]  # article id -> title/abstract assignment id
      ft_assignments: dict[UUID, UUID]  # article id -> full-text assignment id

      @property
      def included(self) -> set[UUID]:
          return {self.inclusion_a, self.inclusion_b}

      @property
      def title_abstract_includes(self) -> set[UUID]:
          return self.included | {
              self.full_text_exclusion,
              self.not_retrieved,
              self.awaiting_full_text,
              self.unresolved,
          }

      @property
      def non_removed(self) -> set[UUID]:
          return self.title_abstract_includes | {self.never_enrolled}


  async def turn_full_text_off(db: AsyncSession, project_id: UUID) -> None:
      """Drop ``full_text_reviewer_count``; the full-text assignments stay as rows."""
      await ProjectRepository(db).update_settings_key(
          project_id,
          "screening",
          lambda old: {k: v for k, v in (old or {}).items() if k != "full_text_reviewer_count"},
      )


  async def build_review_scope(db: AsyncSession) -> ReviewScope:
      project_id = await make_project(db)
      r1 = await add_member(db, project_id, "reviewer")
      r2 = await add_member(db, project_id, "reviewer")
      viewer = await add_member(db, project_id, "viewer")
      await set_reviewer_count(db, project_id, 1)
      await set_reviewer_count(db, project_id, 2, key="full_text_reviewer_count")
      titles = ["Inclusion A", "Inclusion B", "Full-text exclusion", "Not retrieved",
                "Awaiting full text", "Unresolved", "Removed duplicate", "Never enrolled"]
      a, b, fte, nr, awaiting, unresolved, removed, never = [
          await make_screening_article(db, project_id, title=t) for t in titles
      ]
      enrolled = [a, b, fte, nr, awaiting, unresolved, removed]
      ta = dict(zip(enrolled, await enroll_articles(db, project_id, enrolled, by=MANAGER), strict=True))
      for article_id in enrolled:
          await add_decision(db, ta[article_id], r1, "include")
      in_full_text = [a, b, fte, nr, unresolved]
      ft = dict(zip(in_full_text, await enroll_articles(
          db, project_id, in_full_text, by=MANAGER, phase=FULL_TEXT), strict=True))
      for article_id in (a, b):
          await add_decision(db, ft[article_id], r1, "include")
          await add_decision(db, ft[article_id], r2, "include")
      for reviewer in (r1, r2):
          await add_decision(db, ft[fte], reviewer, "exclude", reason="Wrong population")
          await add_decision(db, ft[nr], reviewer, "not_retrieved")
      await add_decision(db, ft[unresolved], r1, "include")
      await add_decision(db, ft[unresolved], r2, "exclude", reason="Not ML")
      await remove_duplicate(db, project_id, removed, a)
      return ReviewScope(project_id, r1, r2, viewer, a, b, fte, nr, awaiting, unresolved,
                         removed, never, ta, ft)
  ```
  Run `cd "$WT/backend" && uv run ruff format tests/integration/fixtures` after writing (the sketch above is not pre-formatted).

- [ ] **Step 2: Write the failing resolver tests** `backend/tests/integration/test_article_scope_resolver.py`:
  ```python
  """included_article_ids on real Postgres: the one included-set rule (spec 5.3)."""

  from __future__ import annotations

  from sqlalchemy.ext.asyncio import AsyncSession

  from app.services.prisma_service import prisma_counts
  from app.services.screening_review_service import included_article_ids
  from tests.integration.conftest import SEED
  from tests.integration.fixtures.review_scope import build_review_scope, turn_full_text_off
  from tests.integration.helpers.screening_fixtures import (
      add_decision, add_ruling, enroll_articles, make_screening_article, move_article,
      set_reviewer_count,
  )
  from tests.integration.helpers.shared_fixtures import make_project

  MANAGER = SEED.primary_profile


  async def test_full_text_on_resolves_the_two_final_inclusions(db_session: AsyncSession) -> None:
      scope = await build_review_scope(db_session)
      resolution = await included_article_ids(db_session, scope.project_id)
      assert resolution.screening == "configured"
      assert len(resolution.ids) == 2
      assert set(resolution.ids) == scope.included
      assert list(resolution.ids) == sorted(resolution.ids)
      assert resolution.awaiting_full_text == 1  # only the report never sent to full text


  async def test_full_text_off_resolves_title_abstract_includes(db_session: AsyncSession) -> None:
      scope = await build_review_scope(db_session)
      await turn_full_text_off(db_session, scope.project_id)
      resolution = await included_article_ids(db_session, scope.project_id)
      # Ruling 7: the title/abstract rule applies; removed duplicate and never-enrolled stay out.
      assert set(resolution.ids) == scope.title_abstract_includes
      assert len(resolution.ids) == 6
      assert resolution.awaiting_full_text == 0


  async def test_ruling_reopens_a_final_inclusion(db_session: AsyncSession) -> None:
      scope = await build_review_scope(db_session)
      await add_ruling(db_session, scope.ft_assignments[scope.inclusion_b], MANAGER,
                       "exclude", reason="Not ML")
      resolution = await included_article_ids(db_session, scope.project_id)
      assert set(resolution.ids) == {scope.inclusion_a}


  async def test_solo_redecision_leaves_the_set_with_full_text_off(db_session: AsyncSession) -> None:
      scope = await build_review_scope(db_session)
      await turn_full_text_off(db_session, scope.project_id)
      await add_decision(db_session, scope.ta_assignments[scope.inclusion_a],
                         scope.reviewer_1, "exclude", reason="Not ML")
      resolution = await included_article_ids(db_session, scope.project_id)
      assert scope.inclusion_a not in resolution.ids
      assert len(resolution.ids) == 5


  async def test_maybe_and_pending_are_never_included(db_session: AsyncSession) -> None:
      scope = await build_review_scope(db_session)
      await turn_full_text_off(db_session, scope.project_id)
      maybe = await make_screening_article(db_session, scope.project_id, title="Maybe")
      pending = await make_screening_article(db_session, scope.project_id, title="Pending")
      maybe_assignment, _ = await enroll_articles(db_session, scope.project_id, [maybe, pending], by=MANAGER)
      await add_decision(db_session, maybe_assignment, scope.reviewer_1, "maybe")
      resolution = await included_article_ids(db_session, scope.project_id)
      assert set(resolution.ids) == scope.title_abstract_includes


  async def test_moved_article_leaves_the_set(db_session: AsyncSession) -> None:
      scope = await build_review_scope(db_session)
      await move_article(db_session, scope.inclusion_b, SEED.secondary_project)
      resolution = await included_article_ids(db_session, scope.project_id)
      assert set(resolution.ids) == {scope.inclusion_a}


  async def test_unconfigured_screening_resolves_empty(db_session: AsyncSession) -> None:
      project_id = await make_project(db_session)
      await make_screening_article(db_session, project_id, title="Alone")
      resolution = await included_article_ids(db_session, project_id)
      assert (resolution.screening, resolution.ids, resolution.awaiting_full_text) == ("unconfigured", (), 0)
      await set_reviewer_count(db_session, project_id, 1)  # configured, nothing enrolled
      configured = await included_article_ids(db_session, project_id)
      assert (configured.screening, configured.ids) == ("configured", ())


  async def test_prisma_reports_included_matches_the_resolver(db_session: AsyncSession) -> None:
      scope = await build_review_scope(db_session)
      counts = await prisma_counts(db_session, scope.project_id)
      resolution = await included_article_ids(db_session, scope.project_id)
      assert counts.reports_included == len(resolution.ids) == 2
  ```

- [ ] **Step 3: Run red.** `cd "$WT/backend" && uv run pytest tests/integration/test_article_scope_resolver.py -q -x` -> FAIL (`ImportError: cannot import name 'included_article_ids'`). If instead the fixture raises a DB constraint (a trigger or CHECK on an insert), fix the fixture, not the rule, and re-run until the ImportError is the first failure.

- [ ] **Step 4: Implement.**
  - `screening_outcome.py`, after `AssignmentState`/`_PENDING`/`_CONFLICT`:
    ```python
    def is_include(state: AssignmentState) -> bool:
        """THE included-outcome test: a decided state whose outcome is ``include``.

        Pending, conflict, maybe, exclude and not_retrieved are never included, so
        a conflict reads like a pending record. Every included count and set asks this.
        """
        return state.outcome is not None and state.outcome.decision == "include"
    ```
  - `prisma_service.py::reports_box`: import `is_include` from `app.services.screening_outcome` (add to the existing `AssignmentState` import) and change the branch `elif outcome.decision == "include":` to `elif is_include(state):` (the `not_retrieved` branch stays before it; the exclude branch below is unchanged).
  - `screening_review_service.py`: import `Literal` (typing), `FULL_TEXT`/`TITLE_ABSTRACT` are already imported; add `is_include` to the `screening_outcome` import. After `full_text_candidates` add:
    ```python
    @dataclass(frozen=True, slots=True)
    class ScopeResolution:
        """The included set and what the caller needs to explain it; outcomes only."""

        screening: Literal["configured", "unconfigured"]
        ids: tuple[UUID, ...]
        awaiting_full_text: int


    async def included_article_ids(db: AsyncSession, project_id: UUID) -> ScopeResolution:
        """THE included-set rule, built on ``assignment_states``.

        Full text on (``full_text_reviewer_count`` set): the full-text outcome is
        ``include``. Off: the title/abstract outcome is. Never included: a removed
        duplicate or moved article (``assignment_states`` drops them), ``maybe``,
        pending, conflict, ``not_retrieved``, a never-enrolled article, and a
        title/abstract include still awaiting full text. An unconfigured project
        (no title/abstract reviewer count) resolves to no ids. Ids are sorted; no
        decision, reviewer or conflict leaves this function. The phases are read
        without a shared snapshot, so a transition committed between them can show
        for one fetch only.
        """
        project = await ProjectRepository(db).get_by_id(project_id)
        project_settings = project.settings if project else None
        ta_count = reviewer_count_of(project_settings, TITLE_ABSTRACT)
        if ta_count is None:
            return ScopeResolution("unconfigured", (), 0)
        ft_count = reviewer_count_of(project_settings, FULL_TEXT)
        phase, count = (TITLE_ABSTRACT, ta_count) if ft_count is None else (FULL_TEXT, ft_count)
        snapshots = await assignment_states(
            db, project_id=project_id, phase=phase, reviewer_count=count
        )
        included = {aid for aid, snap in snapshots.items() if is_include(snap.state)}
        by_article = await ScreeningRepository(db).live_assignment_ids_by_article(
            project_id=project_id, phase=phase
        )
        ids = tuple(sorted(a for a, assignment in by_article.items() if assignment in included))
        awaiting = (
            0
            if ft_count is None
            else len(await full_text_candidates(db, project_id=project_id, ta_reviewer_count=ta_count))
        )
        return ScopeResolution("configured", ids, awaiting)
    ```
    The file stays under 800 lines (593 today). Update the module docstring's last paragraph with one line: "``included_article_ids`` is THE included-set rule; no consumer re-derives it."

- [ ] **Step 5: Run green and gates.**
  ```bash
  cd "$WT/backend" && uv run pytest tests/integration/test_article_scope_resolver.py tests/integration/test_prisma_counts.py tests/integration/test_screening_records.py -q
  cd "$WT" && make lint-backend
  ```
  Expected: all PASS (PRISMA and records suites prove the predicate swap changed no output); lint exits 0 with no new mypy-baseline pair.

- [ ] **Step 6: Commit.**
  ```bash
  git -C "$WT" add backend/tests/integration/fixtures backend/tests/integration/test_article_scope_resolver.py backend/app/services
  git -C "$WT" commit -m "feat(screening): add the included-set resolver and the shared review-scope fixture

  Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>"
  ```

---

### Task 2: `scope` endpoint, typed model, 409 and authorization tests

**Files:**
- Modify: `backend/app/schemas/common.py` (`ApiErrorCode.SCOPE_UNAVAILABLE`)
- Create: `backend/app/schemas/article_scope.py`
- Modify: `backend/app/repositories/screening_repository.py` (`live_article_ids`)
- Create: `backend/app/services/article_scope_service.py`
- Create: `backend/app/api/v1/endpoints/article_scope.py`
- Modify: `backend/app/api/v1/router.py` (import + `include_router`)
- Create: `backend/tests/integration/test_article_scope_endpoint.py`
- Create: `backend/tests/unit/test_article_scope_endpoint_unit.py`

- [ ] **Step 1: Write the failing endpoint tests** `backend/tests/integration/test_article_scope_endpoint.py`:
  ```python
  """GET /projects/{id}/articles/scope over HTTP on real Postgres (spec 5.3)."""

  from __future__ import annotations

  from uuid import UUID, uuid4

  from httpx import Response
  from sqlalchemy.ext.asyncio import AsyncSession

  from app.main import app
  from tests.integration.conftest import SEED
  from tests.integration.fixtures.review_scope import build_review_scope
  from tests.integration.helpers.engine_setup import client_as
  from tests.integration.helpers.screening_fixtures import make_screening_article
  from tests.integration.helpers.shared_fixtures import make_project

  MANAGER = SEED.primary_profile


  async def _get(db: AsyncSession, user: UUID, project_id: UUID, scope: str = "included") -> Response:
      try:
          async with client_as(str(user), db) as client:
              return await client.get(
                  f"/api/v1/projects/{project_id}/articles/scope", params={"scope": scope}
              )
      finally:
          app.dependency_overrides.clear()


  async def test_viewer_reads_the_scope(db_session: AsyncSession) -> None:
      scope = await build_review_scope(db_session)
      response = await _get(db_session, scope.viewer, scope.project_id)
      assert response.status_code == 200, response.text
      data = response.json()["data"]
      assert response.json()["ok"] is True
      assert data["scope"] == "included"
      assert set(data["ids"]) == {str(i) for i in scope.included}
      assert data["count"] == 2
      assert data["screening"] == "configured"
      assert data["awaiting_full_text"] == 1


  async def test_response_carries_outcomes_only(db_session: AsyncSession) -> None:
      scope = await build_review_scope(db_session)
      data = (await _get(db_session, scope.reviewer_1, scope.project_id)).json()["data"]
      assert set(data) == {"scope", "ids", "count", "screening", "awaiting_full_text"}
      assert str(scope.unresolved) not in data["ids"]  # the conflict is just "not included"


  async def test_all_scope_returns_every_non_removed_article(db_session: AsyncSession) -> None:
      scope = await build_review_scope(db_session)
      data = (await _get(db_session, MANAGER, scope.project_id, "all")).json()["data"]
      assert set(data["ids"]) == {str(i) for i in scope.non_removed}
      assert data["count"] == 7
      assert str(scope.removed_duplicate) not in data["ids"]


  async def test_external_scope_is_unavailable(db_session: AsyncSession) -> None:
      scope = await build_review_scope(db_session)
      response = await _get(db_session, MANAGER, scope.project_id, "external")
      assert response.status_code == 409
      assert response.json()["error"]["code"] == "SCOPE_UNAVAILABLE"


  async def test_unconfigured_screening_returns_empty_ids(db_session: AsyncSession) -> None:
      project_id = await make_project(db_session)
      article = await make_screening_article(db_session, project_id, title="Alone")
      included = (await _get(db_session, MANAGER, project_id)).json()["data"]
      assert (included["ids"], included["count"], included["screening"]) == ([], 0, "unconfigured")
      everything = (await _get(db_session, MANAGER, project_id, "all")).json()["data"]
      assert everything["ids"] == [str(article)] and everything["screening"] == "unconfigured"


  async def test_non_member_is_refused(db_session: AsyncSession) -> None:
      scope = await build_review_scope(db_session)
      for scope_name in ("included", "all", "external"):
          response = await _get(db_session, SEED.outsider_profile, scope.project_id, scope_name)
          assert response.status_code == 403, scope_name


  async def test_unknown_project_is_refused(db_session: AsyncSession) -> None:
      response = await _get(db_session, MANAGER, uuid4())
      assert response.status_code == 403  # no existence oracle: same answer as a foreign project
  ```

- [ ] **Step 2: Write the failing unit test** `backend/tests/unit/test_article_scope_endpoint_unit.py` (direct handler call, as `tests/unit/test_entry_create_endpoint_unit.py` does, for diff coverage):
  ```python
  from __future__ import annotations

  from types import SimpleNamespace
  from uuid import uuid4

  from app.api.v1.endpoints import article_scope as module
  from app.schemas.article_scope import ArticleScopeRead

  _handler = module.get_article_scope.__wrapped__  # without @limiter.limit


  async def test_handler_wraps_the_resolution_in_the_envelope(monkeypatch) -> None:
      project_id = uuid4()
      read = ArticleScopeRead(scope="all", ids=[uuid4()], count=1, screening="configured",
                              awaiting_full_text=0)
      seen: dict[str, object] = {}

      async def fake_resolve(db: object, pid: object, scope: object) -> ArticleScopeRead:
          seen.update(pid=pid, scope=scope)
          return read

      monkeypatch.setattr(module, "resolve_scope", fake_resolve)
      request = SimpleNamespace(state=SimpleNamespace(trace_id="t-1"))
      response = await _handler(request, project_id, object(), uuid4(), "all")
      assert response.data == read and response.trace_id == "t-1"
      assert seen == {"pid": project_id, "scope": "all"}
  ```
  (The handler's parameter order is `request, project_id, db, _user_sub, scope`; keep it so.)

- [ ] **Step 3: Run red.** `cd "$WT/backend" && uv run pytest tests/integration/test_article_scope_endpoint.py tests/unit/test_article_scope_endpoint_unit.py -q -x` -> FAIL (404 on the route / `ImportError: article_scope`).

- [ ] **Step 4: Implement.**
  - `schemas/common.py`: add `SCOPE_UNAVAILABLE = "SCOPE_UNAVAILABLE"` to `ApiErrorCode` (after `DUPLICATE_KEPT_IS_REMOVED`).
  - `schemas/article_scope.py`:
    ```python
    """The article scope an extraction, quality or export consumer works on."""

    from __future__ import annotations

    from typing import Literal
    from uuid import UUID

    from pydantic import BaseModel, Field

    ArticleScopeName = Literal["included", "all", "external"]


    class ArticleScopeRead(BaseModel):
        """Article ids in a scope. Outcomes only: no decision, reviewer or conflict."""

        scope: ArticleScopeName
        ids: list[UUID] = Field(description="Article ids in the scope, sorted.")
        count: int = Field(description="Length of ``ids``.")
        screening: Literal["configured", "unconfigured"] = Field(
            description="``unconfigured`` while title/abstract screening has no reviewer count."
        )
        awaiting_full_text: int = Field(
            description="Reports whose title/abstract outcome is include or maybe and that are "
            "not yet in full text; 0 with full text off."
        )
    ```
  - `ScreeningRepository.live_article_ids` (after `removed_duplicate_ids`):
    ```python
    async def live_article_ids(self, *, project_id: UUID) -> list[UUID]:
        """The project's article ids that are not removed duplicates, by id."""
        stmt = (
            select(Article.id)
            .where(Article.project_id == project_id, ~removed_duplicate(Article))
            .order_by(Article.id)
        )
        return list((await self.db.execute(stmt)).scalars().all())
    ```
  - `services/article_scope_service.py`:
    ```python
    """One entry point for "which articles is this consumer working on" (spec 5.3)."""

    from __future__ import annotations

    from uuid import UUID

    from sqlalchemy.ext.asyncio import AsyncSession

    from app.core.error_handler import AppError
    from app.repositories.screening_repository import ScreeningRepository
    from app.schemas.article_scope import ArticleScopeName, ArticleScopeRead
    from app.schemas.common import ApiErrorCode
    from app.services.screening_review_service import included_article_ids


    class ScopeUnavailableError(AppError):
        """A 409: the scope exists in the contract but cannot be resolved yet."""

        def __init__(self, scope: ArticleScopeName) -> None:
            super().__init__(
                code=ApiErrorCode.SCOPE_UNAVAILABLE.value,
                message=f"The '{scope}' article scope is not available for this project.",
                status_code=409,
            )


    async def resolve_scope(db: AsyncSession, project_id: UUID, scope: ArticleScopeName) -> ArticleScopeRead:
        """``included`` = ``included_article_ids``; ``all`` = every non-removed article."""
        if scope == "external":
            raise ScopeUnavailableError(scope)
        resolution = await included_article_ids(db, project_id)
        ids = (
            list(resolution.ids)
            if scope == "included"
            else await ScreeningRepository(db).live_article_ids(project_id=project_id)
        )
        return ArticleScopeRead(
            scope=scope,
            ids=ids,
            count=len(ids),
            screening=resolution.screening,
            awaiting_full_text=resolution.awaiting_full_text,
        )
    ```
  - `endpoints/article_scope.py` (mirrors `prisma.py`):
    ```python
    """The article scope resolver: which articles Extraction, Quality and export work on."""

    from __future__ import annotations

    from typing import Annotated
    from uuid import UUID

    from fastapi import APIRouter, Depends, Query, Request

    from app.api.deps.security import require_project_scope
    from app.core.deps import DbSession
    from app.schemas.article_scope import ArticleScopeName, ArticleScopeRead
    from app.schemas.common import ApiResponse
    from app.services.article_scope_service import resolve_scope
    from app.utils.rate_limiter import limiter

    router = APIRouter()


    @router.get(
        "/projects/{project_id}/articles/scope",
        responses={409: {"description": "The scope is not available yet (scope=external)"}},
    )
    @limiter.limit("120/minute")
    async def get_article_scope(
        request: Request,
        project_id: UUID,
        db: DbSession,
        _user_sub: UUID = Depends(require_project_scope),
        scope: Annotated[ArticleScopeName, Query(description="included, all or external")] = "included",
    ) -> ApiResponse[ArticleScopeRead]:
        """Article ids in a scope: the included reports, every non-removed article, or externally selected."""
        read = await resolve_scope(db, project_id, scope)
        return ApiResponse.success(read, trace_id=getattr(request.state, "trace_id", None))
    ```
  - `router.py`: add `article_scope,` to the import list (alphabetical, before `article_text_blocks`) and `api_router.include_router(article_scope.router, tags=["articles"])` after the `prisma` line.

- [ ] **Step 5: Run green and gates.**
  ```bash
  cd "$WT/backend" && uv run pytest tests/integration/test_article_scope_endpoint.py tests/integration/test_article_scope_resolver.py tests/unit/test_article_scope_endpoint_unit.py -q
  cd "$WT" && make lint-backend
  cd "$WT/backend" && uv run python ../scripts/vulture_baseline.py --baseline .vulture_baseline --exec
  ```
  Expected: PASS; lint 0; vulture reports no new finding (every new app symbol now has an app caller).

- [ ] **Step 6: Commit.**
  ```bash
  git -C "$WT" add backend
  git -C "$WT" commit -m "feat(articles): add the article scope endpoint with a typed 409 for external

  Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>"
  ```

---

### Task 3: Register the guard, regenerate API types, final gates

**Files:**
- Modify: `backend/AGENTS.md` (Ownership guards enumeration)
- Modify: `frontend/types/api/openapi.json`, `frontend/types/api/schema.d.ts` (generated)
- Possibly modify: `scripts/fitness/README.md` (only if it lists guards; it does not today, leave it)

- [ ] **Step 1: Failing check first.** The guard is not yet enumerated, and the contract is stale:
  ```bash
  cd "$WT" && grep -c "included_article_ids" backend/AGENTS.md          # expect 0
  cd "$WT" && npm run generate:api-types && git -C "$WT" status --short frontend/types/api   # expect both files modified
  ```
  (This is the CI `API Contract` job's failure, reproduced before the fix is committed.)

- [ ] **Step 2: Register the guard.** In `backend/AGENTS.md` § Ownership guards, directly after the "An assignment by id" bullet and before "Row-in-parent", add:
  ```markdown
  - **An article in the project's review scope** →
    `screening_review_service.included_article_ids` (the ONE included-set rule,
    built on `assignment_states`; `article_scope_service.resolve_scope` wraps it
    for `GET /projects/{id}/articles/scope`). Extraction, Quality, AI batches
    and export ask it for "is this article in scope" — never re-derive the rule
    from `assignment_states`, a client-supplied id list or `articleStage.ts`.
    Include is `screening_outcome.is_include`; PRISMA's `reports_box` uses the
    same test. Outcomes only: nothing a peer decided leaves it.
  ```
  The guard is not added to the row-in-parent list: it is not a row-in-parent pair.

- [ ] **Step 3: Regenerate and inspect the contract.**
  ```bash
  cd "$WT" && npm run generate:api-types
  git -C "$WT" diff --stat frontend/types/api
  git -C "$WT" diff frontend/types/api/openapi.json | grep -c "ArticleScopeRead"   # expect >= 1
  ```
  Expected diff: one new path `/api/v1/projects/{project_id}/articles/scope` (GET, 200/409/422) and the `ArticleScopeRead` schema, nothing else. Any unrelated hunk means the branch is behind `dev`: stop and report, do not commit it. Then `cd "$WT" && npm run typecheck` (expect exit 0).

- [ ] **Step 4: Fitness and dead-code gates.**
  ```bash
  cd "$WT" && python3 scripts/fitness/check_scope_guards.py        # expect exit 0, no new duplicate-predicate
  cd "$WT" && PATH="$WT/backend/.venv/bin:$PATH" bash scripts/fitness/run_all.sh   # expect all checks pass
  cd "$WT/backend" && uv run python ../scripts/vulture_baseline.py --baseline .vulture_baseline --exec
  cd "$WT" && git -C "$WT" diff --stat backend/.vulture_baseline scripts/fitness/check_scope_guards.baseline   # expect empty: baselines untouched
  cd "$WT" && bash scripts/docs/check-frontmatter.sh
  ```
  If `check_scope_guards.py` reports a duplicate-predicate for `live_article_ids` or the resolver, the new `.where` repeats an `{id, project_id}` signature: reuse the existing method instead of baselining (the baseline only shrinks).

- [ ] **Step 5: Full backend suite.** `cd "$WT" && make test-backend` -> all pass, no new skips. Mid-run, count `F`/`E` in the progress line; no `= N passed =` summary line means the run is inconclusive.

- [ ] **Step 6: Commit.**
  ```bash
  git -C "$WT" add backend/AGENTS.md frontend/types/api/openapi.json frontend/types/api/schema.d.ts
  git -C "$WT" commit -m "docs(backend): register the included-set guard and regenerate API types

  Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>"
  ```

**Done when:** `GET /api/v1/projects/{id}/articles/scope` serves `included|all|external` per the acceptance map, every row of that map names a passing test, `check_scope_guards.py` and the fitness suite pass with the guard enumerated in `backend/AGENTS.md`, the generated types are committed, baselines are untouched, and nothing was pushed.

## Panel amendments (2026-12-20) — binding on every task

1. In `tests/unit/test_article_scope_endpoint_unit.py`, the fake resolver's
   first parameter is `_db`, not `db` (ruff ARG001).
2. Before every lint run in every task:
   `cd backend && uv run ruff check --fix . && uv run ruff format .`, then
   `make lint-backend` from the worktree root. `ruff format --check .` covers
   the whole backend, not only the fixtures directory.
3. Local environment: neither the main checkout nor this worktree has a
   `backend/.env`, and the local Supabase database starts with no app schema.
   Task 1 preflight creates `backend/.env` from `backend/.env.example` with
   the local stack's values (`supabase status -o env` in `supabase/`), then
   runs `uv run alembic upgrade head` from `backend/`. Never `db-fresh` or
   `reset-db`. `backend/.env` is gitignored and is never committed.
4. `awaiting_full_text` counts title/abstract `include` and `maybe` not yet
   in full text (the existing `full_text_candidates` rule); `scope-ui` labels
   it "awaiting full text".
