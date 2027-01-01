---
status: shipped
last_reviewed: 2026-12-21
owner: '@raphaelfh'
shipped_on: 2026-12-20
---

# Slice `overview`: role-aware Overview Implementation Plan

> **Archived: historical record, not the current state.** Shipped in #1113.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**MIGRATION: NO.** This slice adds no table, column, index, policy or Alembic revision (Ruling 1). The Alembic head on `dev` when it starts is whatever `external` left (`0098_external_selections`); nothing here touches it, so no head-pin moves.

**Spec:** [`docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-12-20-puraite-roadmap-design.md`](../../../specs/archive/2027-01-01-shipped-sweep/2026-12-20-puraite-roadmap-design.md) §5.7 (inherited rules in §5, anti-goals in §2, delivery order in §6, decisions in §7), problem statement in [`docs/reference/puraite-ux-review.md`](../../../../reference/puraite-ux-review.md) ("Personal resume or Overview": a compact, caller-scoped projection, one request, never revealing a hidden conflict, personal queue and team progress kept distinct). Built on `dev` AFTER slices `routing`, `scope_api`, `entry`, `scope_ui`, `fulltext` and `external` have merged.

**Goal:** the **Overview** tab stops being a "Coming soon" placeholder and answers "what do I do next here" for the caller's role: one projection (`GET /api/v1/projects/{id}/overview`) returns stage cards (protocol, references, screening, full text, extraction, quality) built only from caller-visible data plus ONE `next_action {label_key, href}` chosen for the caller's role; the tab renders the cards and the single primary action. A manager, a seated reviewer, a viewer and an unseated arbitrator each get the expected action; a reviewer can never learn that a conflict exists; personal work and team progress are separate, labelled and never summed; one API request per load.

**Architecture:** Backend first, three tasks, no migration. `schemas/project_overview.py` holds the typed read. `services/project_overview_actions.py` is the pure rule table (`OverviewFacts` → `OverviewNextAction | None`, first match wins, hrefs from one table). `services/project_overview_service.build_overview` is the one projection: roles from `screening_roles`, per-phase figures from `assignment_states` + `caller_status` (the exact rule the records list uses, so no figure tells a caller more than `GET …/screening/records` tells the same role), the included set from `article_scope_service.resolve_scope(…, "included")`, the missing-PDF count from one new `ScreeningRepository.count_full_text_without_main` built on the existing `live_assignments` + `has_main_pdf`, "published" from `CurrentRunResolver`, templates from `template_summaries`. `GET /projects/{id}/overview` (`require_project_scope`, `ApiResponse[ProjectOverviewRead]`) is a thin handler. Frontend: `ProjectEntryActions` (the Articles empty-state actions, extracted so the Overview's new-project state shows the same three) and `useImportSelect`; `projectOverviewService` → `useProjectOverview` (key `screeningKeys.overview`, nested under `screeningKeys.project`) → `OverviewTab` (loading / error / forbidden / new project / viewer / next action) → `OverviewCards` (personal and team in separate labelled groups). `ProjectView` mounts `OverviewTab`; `ComingSoonPanel`, `SidebarNavItem.comingSoon` and copy key `comingSoonBody` are deleted (`comingSoonTitle` stays: `UserMenu`).

**Tech Stack:** FastAPI, Pydantic v2, SQLAlchemy 2 async, pytest against the local Supabase Postgres; React 19, TanStack Query, react-router, Vitest + Testing Library + MSW, Playwright.

## Global Constraints

- **Worktree.** `WT=/Users/agent/claude-remote/Apps/prumo/.claude/worktrees/roadmap-overview` (branch `claude/roadmap-overview`, cut from `dev` after `routing`, `scope_api`, `entry`, `scope_ui`, `fulltext` and `external` merged). Use `git -C "$WT"` and absolute paths; never touch the main checkout. Confirm with `git -C "$WT" status` that edits landed in `$WT`. `backend/.env` exists in the worktree.
- **English only** in code, comments, commits, docs and copy keys.
- **Frontend tooling runs from the repo root** (`$WT`): `npx vitest run <file>`, `npm run typecheck`, `npm run lint`, `npx knip --no-tag-hints`, `npx knip --production --no-tag-hints`. Never `cd frontend && npm ...`.
- **Data path.** `component -> hook (TanStack Query) -> service -> apiClient`. Services return `ErrorResult<T>` (`{ok: true, data} | {ok: false, error}`) via `toResult(fn, label)` from `@/lib/error-utils`, never throw, never toast. No new `supabase.from(...)`. This slice adds no write at all.
- **Backend.** Layering `api -> services -> repositories -> models` (`scripts/fitness/check_layered_arch.py`). Envelope `ApiResponse[ProjectOverviewRead]` with a typed model (never `ApiResponse[dict[str, Any]]`); errors raise `HTTPException`/`AppError`; every `responses=` entry is an INLINE dict literal with a literal `"description"` (`check_response_descriptions.py` rejects module-level names). Membership through `api/deps/security.py` (`require_project_scope`), roles through `screening_roles` (the same `public.is_project_*` SQL the RLS policies call); never `FROM public.project_members`. Ownership is in the WHERE clause of the existing readers this slice reuses. **No new ownership predicate and no new guard**: "is this article in scope" stays `article_scope_service.resolve_scope` (one implementation), "caller's status of a record" stays `screening_outcome.caller_status`, "has a PDF" stays `screening_repository.has_main_pdf`. Nothing here re-derives any of them.
- **Blind review (spec §2 anti-goal).** Nothing a peer decided leaves the endpoint beyond what `GET …/screening/records` already gives the same role. Every screening figure goes through `assignment_states` + `caller_status`; `conflicts_for_you` is `null` for anyone who cannot arbitrate and counts only conflicts an unseated arbitrator may resolve. No reviewer id, decision, rationale or exclusion reason is in the payload.
- **No migration**, no model change, no new table (Ruling 1).
- **API types.** Task 3 adds a route and schemas: run `npm run generate:api-types` from `$WT` and commit `frontend/types/api/{openapi.json,schema.d.ts}`. Never hand-edit them. Frontend tasks 5 and 6 import the shapes from `@/types/api/schema`.
- **Backend lint** before each backend commit: `cd "$WT/backend" && uv run ruff check --fix . && uv run ruff format .`, then `make lint-backend` from `$WT`.
- **Backend tests** run against the already-running local Supabase: `cd "$WT/backend" && uv run pytest <files> -q -p no:randomly`. Never `make db-fresh`, `make reset-db` or `supabase db reset`; no `alembic upgrade`/`downgrade` in this slice (no migration). Fixtures that really exist (read them before use): `tests/integration/fixtures/review_scope.py` (`build_review_scope(db) -> ReviewScope` with `project_id, reviewer_1, reviewer_2, viewer, inclusion_a, inclusion_b, full_text_exclusion, not_retrieved, awaiting_full_text, unresolved, removed_duplicate, never_enrolled, ta_assignments, ft_assignments`, `MANAGER`, `turn_full_text_off(db, project_id)`); `helpers/screening_fixtures.py` (`add_member(db, project_id, role) -> UUID` creates a NEW user and returns its id, `make_screening_article(db, project_id, **fields) -> UUID`, `enroll_articles(db, project_id, article_ids, *, by, phase=...) -> list[UUID]`, `add_decision(db, assignment_id, reviewer_id, decision, *, reason=None) -> UUID`, `set_reviewer_count(db, project_id, n, *, key="reviewer_count")`); `helpers/shared_fixtures.make_project(db) -> UUID` (manager = `SEED.primary_profile`); `helpers/engine_setup.client_as(profile_id: str, db)` (an `AsyncClient`, always `app.dependency_overrides.clear()` in a `finally`); `helpers/export_fixtures.make_run(db, *, project_id, article_id, template_id, profile_id)`; `tests.integration.conftest.clone_charms(db, project_id, user_id)` (`.project_template_id`).
- **Fitness** from `$WT`: `PATH="$PWD/backend/.venv/bin:$PATH" bash scripts/fitness/run_all.sh`. **File-size ratchet** (no `--warn-only`): `backend/.venv/bin/python scripts/fitness/check_file_size.py` and `cd backend && uv run pytest tests/unit/scripts -q` must pass. Baselined files this slice touches: **`frontend/components/articles/ArticlesList.tsx`** (baseline `1335`; `external` Task 8a may already have shrunk it: read `scripts/fitness/check_file_size.baseline` first). Task 4 only REMOVES lines from it (it must not grow) and tightens the baseline for that path with `--update-baseline`. No other baselined file is touched; new files stay far below the 800-line soft ceiling (`ProjectView.tsx`, `screening_repository.py`, `project_protocol.py` are each under 450 lines and grow by under 30).
- **Query keys** come from the factories in `frontend/lib/query-keys/`; every mutation names the key families it invalidates. This slice has NO mutation. It adds `screeningKeys.overview(projectId)` nested under `screeningKeys.project(projectId)`, so every screening write (decision, arbitration, enrolment, send to full text, import through `invalidateScreening`) refreshes it; extraction and quality writes do not touch screening keys, so the read is `refetchOnMount: 'always'` (Ruling 9).
- **Copy.** Every string goes through `frontend/lib/copy/overview.ts` (new namespace `overview`, registered in `frontend/lib/copy/index.ts` in Task 5); `python3 scripts/fitness/check_copy_keys.py` baseline only shrinks. **A copy key lands in the task that first reads it** (Task 5 owns the shell and action keys, Task 6 the card keys); deleted UI deletes its keys (`comingSoonBody`).
- **Production knip is zero after every commit.** A component, hook, service or lib file is created in the task that first mounts it. Run both `npx knip --no-tag-hints` and `npx knip --production --no-tag-hints` at the end of every frontend task. `backend/.vulture_baseline` stays untouched or shrinks: Task 1 and 2 symbols have their first `app/` caller in Task 3, so run the vulture command only at the end of Task 3 (`cd backend && uv run python ../scripts/vulture_baseline.py --baseline .vulture_baseline --exec`).
- **MSW runs with `onUnhandledRequest: 'error'`.** Every suite that mounts a component gaining a request needs its handler. Components gaining a request here: `OverviewTab` (one `GET …/overview`) and, through it, `ProjectView` on `?tab=overview` only. Existing suites that mount `ProjectView` (`test/pages/ProjectView.states.test.tsx`, `.screeningTabs`, `.articleEditor`, `.importDialogs`, `test/legacyArticleRoutes.test.tsx`, `test/appShell.routes.test.tsx`, `test/components/ArticlesSplitShell.dirtyGuard.test.tsx`) never open `?tab=overview` (checked: they use `articles`, `screening`, `extraction`, `quality`), so none needs a handler; the new `ProjectView.overview.test.tsx` mocks `OverviewTab`. `ArticlesList` gains no request (Task 4 moves the Zotero hook call, it does not add one): `test/ArticlesList.*.test.tsx` keep their existing `useZoteroIntegration` and `useProjectMemberRole` mocks and must still pass unchanged.
- **Hook calls above early returns** (React Compiler): `useProjectOverview` and every other hook sit above each `return` in `OverviewTab`; the Zotero/navigate hooks live in `OverviewNewProject`, mounted only in the new-project state, so a normal Overview load makes no Zotero read. No `try/finally` or `throw` inside `try` in component bodies; bind computed keys to a const; destructure `*Ref` props.
- **States rule (spec §5).** Overview renders loading (skeleton, never an empty page), error (message + retry), forbidden (403/404: message, no retry), new project (entry actions), viewer (cards, no action), empty next action ("nothing needs you"); a component test covers each. The read is one projection: it fails or succeeds whole.
- **Icon-only controls** are `IconButton`; buttons never carry a height in `className` (`check_button_scale.py`, Task 4 shrinks the `ArticlesList` baseline entry because the extracted buttons use `size="default"`); no `cursor-*` classes (`check_ui_primitives.py`).
- **Playwright.** Role names are case-insensitive substrings: use `exact: true` for short names (`Overview`). A Radix single `ToggleGroup` is `radiogroup`. Nothing is asserted behind an open Radix menu or dialog (assert the link before the import menu opens). E2E files in the same Playwright project run in parallel: the new flow creates its OWN project and resets nothing another file uses.
- **MCP.** Nothing in `backend/app/api/mcp/` reads or changes a schema or error this slice touches; no mapping needed.
- **Spelling.** A new prose word unknown to cspell goes into `.github/cspell-words.txt`.
- **Commits.** One conventional commit per task (Task 5 and 6 may be two each if the implementer needs them), never push. End each commit message with the `Co-Authored-By:` line the implementing session is told to use (this plan was written for `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`).

## Rulings

1. **Ruling: no migration, no new table — the Overview is a read over tables that exist.** Counts come from `articles`, `screening_assignments`, `screening_decisions`, `screening_arbitrations`, `article_files`, `extraction_runs`, `projects` (`protocol_metadata`, `eligibility_criteria`, `settings`). Cost if wrong: none identified; a stored "last visited" or dismissible hint would need a table and is not asked for.
2. **Ruling: the extraction and quality "scope count" is the Included reports scope, and "published" is the number of those reports that have a finalized run on an active template of the kind — `external` is not folded in.** The card reads `resolve_scope(db, project_id, "included")` once (`in_scope`) and, per active template of the kind, `CurrentRunResolver.current_by_article` restricted to those ids; a report counts once if any active template of the kind has a `FINALIZED` current run (the same stage the export eligibility treats as consensus-complete). The list's own default (All articles when nothing is included, Externally selected) stays in the Extraction/Quality scope selector; the Overview does not duplicate the default rule. Cost if wrong: a project working on All articles sees `0 included`; the card's empty note says so and the action is the manager's `set_up_screening`/`open_included_reports` step. Counting the external scope would be one more `resolve_scope` call and one field.
3. **Ruling: every screening figure is `caller_status` counted, so Overview equals the records list.** `to_screen` = records with status `awaiting_me` (the list's `to_screen`), `decided` = records with an outcome (`included/excluded/maybe/not_retrieved`), `enrolled` = live assignments of the phase, `conflicts_for_you` = status `conflict` (an arbitrator with no decision on the record) and `null` for a caller who cannot arbitrate. Pending and conflict records both count as "enrolled, not decided" for a team figure, exactly as the list shows them. A parity test pins this for four roles. Cost if wrong: a figure that disagrees with a tab the user can open; the parity test is the guard.
4. **Ruling: personal work and team progress are separate typed objects (`personal`, `team`) and the UI never adds across them.** `personal` is `null` for a caller with no review or arbitration role (a viewer). Cost if wrong: none; summing would be a UI change a test forbids.
5. **Ruling: `next_action` is the first matching rule of one table, evaluated for the caller's roles; personal work outranks manager steps, resolving a conflict outranks one's own queue, full text outranks title/abstract.** (1) viewer → none; (2) arbitrator with conflicts for them → `resolve_conflicts` (full text first); (3) reviewer with records to screen → `screen_full_text`, then `screen_title_abstract`; (4) non-manager → none; (5) manager: no references → `import_references`; no inclusion criteria → `plan_eligibility`; screening not set up → `set_up_screening`; references not enrolled → `enroll_references`; reports awaiting full text → `plan_eligibility` when there are no exclusion reasons (the `sendBlocker` rule) else `send_to_full_text`; missing PDFs → `attach_missing_pdfs`; included reports and no active extraction template → `set_up_extraction`; included reports → `open_included_reports`; else none. Why: a conflict blocks the record for everyone, a personal queue only blocks the caller; the order mirrors the review flow. Cost if wrong: one rule moved in `choose_next_action`; the table test names every ordering.
6. **Ruling: `href` is an app-relative query string (`?tab=…`) built from ONE table (`HREFS`) and the UI renders it with `<Link to={{search: href}}>`.** The Articles empty state already links this way. A unit test parses every href and checks `tab` is a sidebar id. The full-text href is the `fulltext` slice's contract (`pdf=missing&status=all`); no symbol is imported. Cost if wrong: a renamed URL parameter breaks one table line and one test.
7. **Ruling: registration completeness is a fixed list of 12 PROSPERO submission fields (`REGISTRATION_FIELDS`) — `review_question`, `databases`, `screening_plan`, `data_extraction_plan`, `data_synthesis_strategy`, `start_date`, `named_contact`, `named_contact_email`, `organisational_affiliation`, `funding`, `conflicts_of_interest`, `country` — and the card shows `registration_missing` of `registration_total`.** The spec asks for "registration fields missing count" without naming them; the PROSPERO 2025/2026 schema (`ProtocolMetadata`) has ~35 fields, most optional. Cost if wrong: edit one tuple and one test number.
8. **Ruling: stage cards are read-only; the single primary next action is the only call to action.** No per-card link or button (spec: "cards without actions" for a viewer, "the single primary next action"); navigation stays in the sidebar. Cost if wrong: a link per card is one prop.
9. **Ruling: the read is `refetchOnMount: 'always'` and keyed under `screeningKeys.project`.** Screening writes invalidate it; extraction publication and PDF attachment do not, and the Overview remounts every time the tab is opened (the PRISMA hook's reasoning). Cost if wrong: a card is stale until the tab is reopened.
10. **Ruling: the new-project state reuses the Articles empty-state actions through one extracted `ProjectEntryActions` and one `useImportSelect` hook.** Spec §5.7 says "the three entry actions from §5.2"; copying the JSX would be a second implementation. The new-project block REPLACES the next-action block (one "Import references" on the page). Cost if wrong: none; the extraction also shrinks the size-baselined `ArticlesList.tsx`.
11. **Ruling: "one request per Overview load" counts API-client requests.** The test records every `/api/v1/` request (MSW `request:start`) and expects exactly `GET /api/v1/projects/p1/overview`. In the new-project state `ImportMenu` and `useImportSelect` inherit `useProjectMemberRole` and `useZoteroIntegration` (PostgREST reads the Articles empty state already makes); those are mocked in the suites and mounted only in that state. Cost if wrong: passing a `role` prop into `ImportMenu` is a follow-up.
12. **Ruling: a non-member gets `403` from the API (`require_project_scope`, the same answer as an unknown project: no existence oracle); the UI renders forbidden for 403/404 and never reaches the tab for a non-member** (`ProjectView` already renders its own forbidden/not-found view from the project read). Spec's "existing not-found view" is `ProjectView`'s. Cost if wrong: none.
13. **Ruling: `ComingSoonPanel`, `SidebarNavItem.comingSoon` and copy key `comingSoonBody` are deleted outright; `comingSoonTitle` stays (`UserMenu`).** The sidebar tests that asserted `not.toBe(true)` on the deleted field now assert the property is absent. Cost if wrong: none.
14. **Ruling: the projection recomputes `assignment_states` per phase and again inside `resolve_scope`; there is no cache.** PRISMA, the config read and the scope read already do the same; one Overview load is about eight small queries. Cost if wrong: for very large projects share one snapshot between `_phase_card` and the scope resolver (a follow-up inside one service).

## Task map

| # | Task | Seat | Depends on | Parallel with |
|---|---|---|---|---|
| 1 | Overview schemas and the next-action rule table | backend | none | 4 |
| 2 | Missing-PDF count, registration helper, `build_overview` | backend | 1 | 4 |
| 3 | `GET /projects/{id}/overview`, authorization and blind tests, API types | backend | 2 | 4 |
| 4 | `ProjectEntryActions` + `useImportSelect` extracted from `ArticlesList` | frontend | none | 1, 2, 3 |
| 5 | Overview shell: service, key, hook, `OverviewTab` states and next action, mount, delete the placeholder | frontend | 3, 4 | none |
| 6 | Stage cards: personal and team in separate labelled groups | frontend | 5 | none |
| 7 | E2E flow, docs and final gates | frontend | 1 to 6 | none |

**File overlaps (run strictly in order, never in parallel):** `backend/app/schemas/project_overview.py` and `backend/app/services/project_overview_actions.py` (Task 1 creates; Tasks 2 and 3 only import); `backend/app/services/project_overview_service.py` (Task 2); `frontend/types/api/*` (Task 3 only); `frontend/lib/copy/overview.ts` (Task 5 creates, Task 6 appends); `frontend/components/overview/OverviewTab.tsx` (Task 5 creates, Task 6 mounts the cards); `frontend/test/helpers/overviewFixtures.ts` (Task 5 creates, Task 6 reuses); `frontend/pages/ProjectView.tsx` (Task 5 only). Backend Tasks 1 to 3 and frontend Task 4 share no file and may run in parallel; Task 5 is the first frontend task that needs the regenerated API types.

---

### Task 1: Overview schemas and the next-action rule table

seat: backend. Depends on: none. Overlaps: none.

**Files:**
- Create: `backend/app/schemas/project_overview.py`
- Create: `backend/app/services/project_overview_actions.py`
- Create (test): `backend/tests/unit/test_project_overview_actions.py`

- [ ] **Step 1: Write the failing test** (`backend/tests/unit/test_project_overview_actions.py`)

```python
"""The Overview's next action: first matching rule, evaluated for the caller's roles (roadmap spec 5.7)."""

from __future__ import annotations

from dataclasses import replace
from typing import Any, get_args
from urllib.parse import parse_qs

import pytest

from app.schemas.project_overview import OverviewActionKey
from app.services.project_overview_actions import HREFS, OverviewFacts, choose_next_action

_TABS = {"overview", "protocol", "articles", "screening", "extraction", "quality", "prisma", "settings"}
_TA = "?tab=screening&screeningTab=title_abstract"
_FT = "?tab=screening&screeningTab=full_text"


def facts(**over: Any) -> OverviewFacts:
    """A set-up project where nothing needs anyone, seen by a manager who is also a reviewer."""
    base = OverviewFacts(
        can_manage=True,
        can_review=True,
        can_arbitrate=True,
        total_references=10,
        inclusion_criteria=2,
        exclusion_reasons=2,
        screening_configured=True,
        not_enrolled=0,
        full_text_enabled=True,
        awaiting_send=0,
        missing_pdfs=0,
        to_screen_title_abstract=0,
        to_screen_full_text=0,
        conflicts_title_abstract=0,
        conflicts_full_text=0,
        in_scope=0,
        extraction_templates=1,
    )
    return replace(base, **over)


def pick(f: OverviewFacts) -> tuple[str, str] | None:
    action = choose_next_action(f)
    return None if action is None else (action.label_key, action.href)


MANAGER_STEPS = [
    ({"total_references": 0}, ("import_references", "?tab=articles")),
    ({"inclusion_criteria": 0}, ("plan_eligibility", "?tab=protocol&section=eligibility")),
    ({"screening_configured": False}, ("set_up_screening", "?tab=screening&screeningTab=settings")),
    ({"not_enrolled": 4}, ("enroll_references", _TA)),
    ({"awaiting_send": 3}, ("send_to_full_text", _TA)),
    ({"awaiting_send": 3, "exclusion_reasons": 0}, ("plan_eligibility", "?tab=protocol&section=eligibility")),
    ({"missing_pdfs": 2}, ("attach_missing_pdfs", f"{_FT}&pdf=missing&status=all")),
    ({"in_scope": 5, "extraction_templates": 0}, ("set_up_extraction", "?tab=extraction&extractionTab=configuration")),
    ({"in_scope": 5}, ("open_included_reports", "?tab=extraction&scope=included")),
    ({}, None),
]


@pytest.mark.parametrize(("over", "expected"), MANAGER_STEPS)
def test_a_manager_without_personal_work_gets_the_first_open_step(
    over: dict[str, Any], expected: tuple[str, str] | None
) -> None:
    # A pure manager: arbitration and screening roles off so only the manager table applies.
    assert pick(facts(can_review=False, can_arbitrate=False, **over)) == expected


def test_earlier_manager_steps_win_over_later_ones() -> None:
    everything = facts(
        can_review=False,
        can_arbitrate=False,
        total_references=0,
        inclusion_criteria=0,
        screening_configured=False,
        not_enrolled=9,
        awaiting_send=3,
        missing_pdfs=3,
        in_scope=3,
        extraction_templates=0,
    )
    assert pick(everything) == ("import_references", "?tab=articles")
    assert pick(replace(everything, total_references=5))[0] == "plan_eligibility"
    assert pick(replace(everything, total_references=5, inclusion_criteria=1))[0] == "set_up_screening"
    assert (
        pick(replace(everything, total_references=5, inclusion_criteria=1, screening_configured=True))[0]
        == "enroll_references"
    )


def test_a_reviewer_screens_full_text_before_title_abstract() -> None:
    reviewer = facts(can_manage=False, can_arbitrate=False, to_screen_title_abstract=3, to_screen_full_text=2)
    assert pick(reviewer) == ("screen_full_text", f"{_FT}&status=to_screen")
    assert pick(replace(reviewer, to_screen_full_text=0)) == ("screen_title_abstract", f"{_TA}&status=to_screen")


def test_a_reviewer_who_is_not_a_manager_never_gets_a_manager_step() -> None:
    reviewer = facts(
        can_manage=False, can_arbitrate=False, total_references=0, inclusion_criteria=0, missing_pdfs=4
    )
    assert pick(reviewer) is None


def test_an_unseated_arbitrator_resolves_conflicts_before_screening_her_own_queue() -> None:
    consensus = facts(
        can_manage=False, can_arbitrate=True, conflicts_full_text=1, to_screen_title_abstract=5
    )
    assert pick(consensus) == ("resolve_conflicts", f"{_FT}&status=conflict")
    only_ta = replace(consensus, conflicts_full_text=0, conflicts_title_abstract=2)
    assert pick(only_ta) == ("resolve_conflicts", f"{_TA}&status=conflict")


def test_a_caller_who_cannot_arbitrate_is_never_sent_to_conflicts() -> None:
    reviewer = facts(can_manage=False, can_arbitrate=False, conflicts_full_text=3, conflicts_title_abstract=3)
    assert pick(reviewer) is None


def test_personal_work_outranks_a_manager_step() -> None:
    manager = facts(can_arbitrate=False, not_enrolled=4, to_screen_title_abstract=2)
    assert pick(manager) == ("screen_title_abstract", f"{_TA}&status=to_screen")


def test_a_viewer_gets_no_action_whatever_the_project_needs() -> None:
    viewer = facts(
        can_manage=False,
        can_review=False,
        can_arbitrate=False,
        total_references=0,
        to_screen_title_abstract=5,
        conflicts_full_text=2,
    )
    assert pick(viewer) is None


def test_every_action_key_has_one_href_and_every_href_names_a_valid_tab() -> None:
    assert set(HREFS) == set(get_args(OverviewActionKey))
    every = [*HREFS.values(), f"{_FT}&status=conflict"]
    for href in every:
        assert href.startswith("?"), href
        assert parse_qs(href[1:])["tab"][0] in _TABS, href
    assert len(set(every)) == len(every) - 2  # enroll_references and send_to_full_text share the TA tab
```

(`dict[str, Any]` values in `MANAGER_STEPS` are `replace()` keyword overrides; `replace` works on a frozen `slots=True` dataclass.)

- [ ] **Step 2: Run the test and see it fail**

Run: `cd "$WT/backend" && uv run pytest tests/unit/test_project_overview_actions.py -q -p no:randomly`
Expected: collection error `ModuleNotFoundError: No module named 'app.schemas.project_overview'`.

- [ ] **Step 3: Implement the schemas** (`backend/app/schemas/project_overview.py`)

```python
"""The project Overview read: stage cards built only from caller-visible data (roadmap spec 5.7).

Outcomes only. Personal work (``personal``) and team progress (``team``) are separate
objects and are never summed. No reviewer, decision, rationale or exclusion reason is here.
"""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

OverviewActionKey = Literal[
    "import_references",
    "plan_eligibility",
    "set_up_screening",
    "enroll_references",
    "screen_title_abstract",
    "screen_full_text",
    "resolve_conflicts",
    "send_to_full_text",
    "attach_missing_pdfs",
    "set_up_extraction",
    "open_included_reports",
]


class OverviewNextAction(BaseModel):
    label_key: OverviewActionKey = Field(description="Copy key the client maps to a label.")
    href: str = Field(description="App-relative query string, e.g. ``?tab=articles``.")


class OverviewProtocol(BaseModel):
    inclusion_criteria: int = Field(description="Distinct inclusion criteria in the protocol.")
    exclusion_reasons: int = Field(description="Distinct exclusion reasons in the protocol.")
    registration_missing: int = Field(description="Registration fields still empty.")
    registration_total: int = Field(description="Registration fields counted.")


class OverviewReferences(BaseModel):
    total: int = Field(description="Every article of the project, removed duplicates included.")
    removed_duplicates: int


class OverviewTeamProgress(BaseModel):
    enrolled: int = Field(description="Live records in the phase.")
    decided: int = Field(description="Records with an outcome; pending and conflict count as not decided.")


class OverviewPersonalWork(BaseModel):
    to_screen: int = Field(description="Records waiting for the caller's decision.")
    conflicts_for_you: int | None = Field(
        description="Conflicts the caller may resolve; null unless the caller can arbitrate."
    )


class OverviewPhase(BaseModel):
    reviewers_per_record: int
    team: OverviewTeamProgress
    personal: OverviewPersonalWork | None = Field(
        description="Null for a caller with no review or arbitration role."
    )


class OverviewScreening(BaseModel):
    configured: bool
    not_enrolled: int = Field(description="Live references not yet enrolled in title/abstract.")
    title_abstract: OverviewPhase | None = Field(description="Null while screening is not set up.")


class OverviewFullText(BaseModel):
    enabled: bool
    awaiting_send: int = Field(description="Title/abstract includes and maybes not yet in full text.")
    missing_pdfs: int | None = Field(description="Full-text reports without a MAIN file; null when off.")
    progress: OverviewPhase | None = Field(description="Null when full text is off.")


class OverviewStage(BaseModel):
    active_templates: int
    in_scope: int = Field(description="Included reports (the Included reports scope).")
    published: int = Field(description="Included reports with a finalized run on an active template.")


class ProjectOverviewRead(BaseModel):
    can_manage: bool
    can_review: bool
    can_arbitrate: bool
    protocol: OverviewProtocol
    references: OverviewReferences
    screening: OverviewScreening
    full_text: OverviewFullText
    extraction: OverviewStage
    quality: OverviewStage
    next_action: OverviewNextAction | None
```

- [ ] **Step 4: Implement the rule table** (`backend/app/services/project_overview_actions.py`)

```python
"""The Overview's next action: one rule table, first match wins (roadmap spec 5.7).

Pure: no database. ``choose_next_action`` reads only :class:`OverviewFacts`, which the
projection fills from caller-scoped figures, so the choice can reveal nothing the caller's
own figures do not. Order: a conflict the caller may resolve, then the caller's own
queue (full text before title/abstract), then, for a manager only, the next open setup
step. A viewer gets none.
"""

from __future__ import annotations

from dataclasses import dataclass

from app.schemas.project_overview import OverviewActionKey, OverviewNextAction

_TA = "?tab=screening&screeningTab=title_abstract"
_FT = "?tab=screening&screeningTab=full_text"

#: THE href of each action: an app-relative query string the client renders as a link.
HREFS: dict[OverviewActionKey, str] = {
    "import_references": "?tab=articles",
    "plan_eligibility": "?tab=protocol&section=eligibility",
    "set_up_screening": "?tab=screening&screeningTab=settings",
    "enroll_references": _TA,
    "screen_title_abstract": f"{_TA}&status=to_screen",
    "screen_full_text": f"{_FT}&status=to_screen",
    "resolve_conflicts": f"{_TA}&status=conflict",
    "send_to_full_text": _TA,
    "attach_missing_pdfs": f"{_FT}&pdf=missing&status=all",
    "set_up_extraction": "?tab=extraction&extractionTab=configuration",
    "open_included_reports": "?tab=extraction&scope=included",
}
_RESOLVE_FULL_TEXT = f"{_FT}&status=conflict"


@dataclass(frozen=True, slots=True)
class OverviewFacts:
    can_manage: bool
    can_review: bool
    can_arbitrate: bool
    total_references: int
    inclusion_criteria: int
    exclusion_reasons: int
    screening_configured: bool
    not_enrolled: int
    full_text_enabled: bool
    awaiting_send: int
    missing_pdfs: int
    to_screen_title_abstract: int
    to_screen_full_text: int
    conflicts_title_abstract: int
    conflicts_full_text: int
    in_scope: int
    extraction_templates: int


def _action(key: OverviewActionKey, href: str | None = None) -> OverviewNextAction:
    return OverviewNextAction(label_key=key, href=href or HREFS[key])


def _personal_work(f: OverviewFacts) -> OverviewNextAction | None:
    if f.can_arbitrate and f.conflicts_full_text > 0:
        return _action("resolve_conflicts", _RESOLVE_FULL_TEXT)
    if f.can_arbitrate and f.conflicts_title_abstract > 0:
        return _action("resolve_conflicts")
    if f.can_review and f.to_screen_full_text > 0:
        return _action("screen_full_text")
    if f.can_review and f.to_screen_title_abstract > 0:
        return _action("screen_title_abstract")
    return None


def _manager_step(f: OverviewFacts) -> OverviewNextAction | None:
    if f.total_references == 0:
        return _action("import_references")
    if f.inclusion_criteria == 0:
        return _action("plan_eligibility")
    if not f.screening_configured:
        return _action("set_up_screening")
    if f.not_enrolled > 0:
        return _action("enroll_references")
    if f.full_text_enabled and f.awaiting_send > 0:
        # Sending needs exclusion reasons (the Screening toolbar's own blocker).
        return _action("plan_eligibility" if f.exclusion_reasons == 0 else "send_to_full_text")
    if f.full_text_enabled and f.missing_pdfs > 0:
        return _action("attach_missing_pdfs")
    if f.in_scope > 0:
        return _action("set_up_extraction" if f.extraction_templates == 0 else "open_included_reports")
    return None


def choose_next_action(f: OverviewFacts) -> OverviewNextAction | None:
    """The one primary action for the caller, or ``None`` (a viewer, or nothing to do)."""
    if not (f.can_manage or f.can_review or f.can_arbitrate):
        return None
    personal = _personal_work(f)
    if personal is not None:
        return personal
    return _manager_step(f) if f.can_manage else None
```

- [ ] **Step 5: Verify**

Run: `cd "$WT/backend" && uv run pytest tests/unit/test_project_overview_actions.py -q -p no:randomly`
Expected: all pass (17 tests: 10 parametrized steps + 7). If `test_every_action_key_has_one_href...` fails on the final `len(set(every)) == len(every) - 2` line, the count is `HREFS` (11 values, `enroll_references` and `send_to_full_text` share one string) plus the extra FT conflict href: recompute from the table, do not loosen the first two assertions.
Run: `cd "$WT/backend" && uv run ruff check --fix . && uv run ruff format . && uv run mypy app/schemas/project_overview.py app/services/project_overview_actions.py`
Expected: clean.

- [ ] **Step 6: Commit**

```bash
git -C "$WT" add backend/app/schemas/project_overview.py backend/app/services/project_overview_actions.py backend/tests/unit/test_project_overview_actions.py
git -C "$WT" commit -m "feat(overview): overview schemas and the next-action rule table

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 2: Missing-PDF count, registration helper, `build_overview`

seat: backend. Depends on: Task 1. Overlaps: `backend/app/repositories/screening_repository.py` (one method at the end), `backend/app/services/project_protocol.py` (one constant and one function).

**Files:**
- Modify: `backend/app/repositories/screening_repository.py` (add `count_full_text_without_main`)
- Modify: `backend/app/services/project_protocol.py` (add `REGISTRATION_FIELDS`, `missing_registration_fields`; extend the module docstring by one sentence)
- Create: `backend/app/services/project_overview_service.py`
- Create (tests): `backend/tests/unit/test_project_protocol_registration.py`, `backend/tests/integration/test_project_overview_service.py`

- [ ] **Step 1: Write the failing tests**

`backend/tests/unit/test_project_protocol_registration.py`:

```python
"""Registration completeness: which PROSPERO submission fields a protocol still leaves empty."""

from __future__ import annotations

from app.services.project_protocol import REGISTRATION_FIELDS, missing_registration_fields


def test_twelve_fields_are_counted() -> None:
    assert len(REGISTRATION_FIELDS) == 12
    assert len(set(REGISTRATION_FIELDS)) == 12


def test_empty_or_absent_metadata_misses_every_field() -> None:
    assert missing_registration_fields(None) == 12
    assert missing_registration_fields({}) == 12


def test_blank_strings_and_blank_databases_count_as_missing() -> None:
    metadata = {"review_question": "   ", "databases": ["", "  "], "country": ""}
    assert missing_registration_fields(metadata) == 12


def test_filled_fields_are_not_missing() -> None:
    metadata = {"review_question": "Does X predict Y?", "databases": ["PubMed"], "country": "BR"}
    assert missing_registration_fields(metadata) == 9


def test_a_field_outside_the_list_changes_nothing() -> None:
    assert missing_registration_fields({"additional_info": "note", "is_living_review": True}) == 12
```

`backend/tests/integration/test_project_overview_service.py`:

```python
"""build_overview on real Postgres: the caller-scoped projection behind the Overview tab (roadmap spec 5.7)."""

from __future__ import annotations

from collections import Counter
from typing import Any
from uuid import UUID

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.main import app
from app.models.article import ArticleFile
from app.models.extraction import ExtractionRun, ExtractionRunStage
from app.models.screening import FULL_TEXT
from app.schemas.project_overview import ProjectOverviewRead
from app.services.project_overview_service import build_overview
from app.services.project_protocol import REGISTRATION_FIELDS
from tests.integration.conftest import clone_charms
from tests.integration.fixtures.review_scope import (
    MANAGER,
    ReviewScope,
    build_review_scope,
    turn_full_text_off,
)
from tests.integration.helpers.engine_setup import client_as
from tests.integration.helpers.export_fixtures import make_run
from tests.integration.helpers.screening_fixtures import (
    add_decision,
    add_member,
    enroll_articles,
    make_screening_article,
    set_reviewer_count,
)
from tests.integration.helpers.shared_fixtures import make_project

pytestmark = [pytest.mark.asyncio, pytest.mark.integration]


async def _overview(db: AsyncSession, user: UUID, project_id: UUID) -> ProjectOverviewRead:
    return await build_overview(db, project_id=project_id, user_id=user)


async def _records(db: AsyncSession, user: UUID, project_id: UUID, phase: str) -> list[dict[str, Any]]:
    try:
        async with client_as(str(user), db) as client:
            response = await client.get(
                f"/api/v1/projects/{project_id}/screening/records", params={"phase": phase}
            )
    finally:
        app.dependency_overrides.clear()
    assert response.status_code == 200, response.text
    return response.json()["data"]["rows"]


async def test_cards_on_the_eight_report_project(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    view = await _overview(db_session, scope.reviewer_1, scope.project_id)

    assert (view.references.total, view.references.removed_duplicates) == (8, 1)
    assert view.screening.configured is True
    assert view.screening.not_enrolled == 1
    ta = view.screening.title_abstract
    assert ta is not None
    assert (ta.reviewers_per_record, ta.team.enrolled, ta.team.decided) == (1, 6, 6)
    ft = view.full_text.progress
    assert ft is not None
    assert (ft.reviewers_per_record, ft.team.enrolled, ft.team.decided) == (2, 5, 4)
    assert view.full_text.enabled is True
    assert view.full_text.awaiting_send == 1
    assert view.full_text.missing_pdfs == 5
    assert (view.extraction.in_scope, view.quality.in_scope) == (2, 2)


async def test_personal_work_and_team_progress_are_separate_objects(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    manager = await _overview(db_session, MANAGER, scope.project_id)
    reviewer = await _overview(db_session, scope.reviewer_1, scope.project_id)
    viewer = await _overview(db_session, scope.viewer, scope.project_id)

    assert reviewer.full_text.progress is not None and reviewer.full_text.progress.personal is not None
    assert reviewer.full_text.progress.personal.conflicts_for_you is None
    assert manager.full_text.progress is not None and manager.full_text.progress.personal is not None
    assert manager.full_text.progress.personal.conflicts_for_you == 1
    assert viewer.full_text.progress is not None and viewer.full_text.progress.personal is None
    assert viewer.screening.title_abstract is not None and viewer.screening.title_abstract.personal is None
    # The team figures are the same for every role.
    assert viewer.full_text.progress.team == reviewer.full_text.progress.team == manager.full_text.progress.team


async def _conflict_or_pending(db: AsyncSession, *, conflict: bool) -> tuple[UUID, UUID]:
    project_id = await make_project(db)
    r1 = await add_member(db, project_id, "reviewer")
    r2 = await add_member(db, project_id, "reviewer")
    await set_reviewer_count(db, project_id, 1)
    await set_reviewer_count(db, project_id, 2, key="full_text_reviewer_count")
    article = await make_screening_article(db, project_id, title="Disputed")
    (ta,) = await enroll_articles(db, project_id, [article], by=MANAGER)
    await add_decision(db, ta, r1, "include")
    (ft,) = await enroll_articles(db, project_id, [article], by=MANAGER, phase=FULL_TEXT)
    await add_decision(db, ft, r1, "include")
    if conflict:
        await add_decision(db, ft, r2, "exclude", reason="Not ML")
    return project_id, r1


async def test_a_reviewer_cannot_tell_a_conflict_from_a_pending_record(db_session: AsyncSession) -> None:
    in_conflict, r1_conflict = await _conflict_or_pending(db_session, conflict=True)
    pending, r1_pending = await _conflict_or_pending(db_session, conflict=False)

    seen_in_conflict = await _overview(db_session, r1_conflict, in_conflict)
    seen_pending = await _overview(db_session, r1_pending, pending)

    assert seen_in_conflict.model_dump() == seen_pending.model_dump()
    assert seen_in_conflict.next_action is None


async def test_an_unconfigured_project(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    await make_screening_article(db_session, project_id, title="Alone")

    view = await _overview(db_session, MANAGER, project_id)

    assert view.screening.configured is False
    assert view.screening.title_abstract is None
    assert view.screening.not_enrolled == 1
    assert view.full_text.enabled is False
    assert view.full_text.progress is None and view.full_text.missing_pdfs is None
    assert view.extraction.in_scope == 0
    assert view.next_action is not None and view.next_action.label_key == "plan_eligibility"


async def test_full_text_off_leaves_title_abstract_includes_in_scope(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    await turn_full_text_off(db_session, scope.project_id)

    view = await _overview(db_session, MANAGER, scope.project_id)

    assert view.full_text.enabled is False
    assert view.full_text.awaiting_send == 0
    assert view.full_text.missing_pdfs is None and view.full_text.progress is None
    assert view.extraction.in_scope == len(scope.title_abstract_includes)


async def test_missing_pdfs_counts_only_reports_without_a_main_file(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    for article_id, role in ((scope.inclusion_a, "MAIN"), (scope.inclusion_b, "SUPPLEMENT")):
        db_session.add(
            ArticleFile(
                project_id=scope.project_id,
                article_id=article_id,
                file_type="pdf",
                storage_key=f"{scope.project_id}/{article_id}.pdf",
                file_role=role,
            )
        )
    await db_session.flush()

    view = await _overview(db_session, MANAGER, scope.project_id)

    assert view.full_text.missing_pdfs == 4  # five live full-text reports, one with a MAIN file


async def _run(db: AsyncSession, scope: ReviewScope, template: UUID, article: UUID, stage: str) -> None:
    run: ExtractionRun = await make_run(
        db, project_id=scope.project_id, article_id=article, template_id=template, profile_id=MANAGER
    )
    run.stage = stage
    await db.flush()


async def test_published_counts_included_reports_with_a_finalized_run(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    template = (await clone_charms(db_session, scope.project_id, MANAGER)).project_template_id
    await _run(db_session, scope, template, scope.inclusion_a, ExtractionRunStage.FINALIZED.value)
    await _run(db_session, scope, template, scope.inclusion_b, ExtractionRunStage.EXTRACT.value)
    await _run(db_session, scope, template, scope.never_enrolled, ExtractionRunStage.FINALIZED.value)

    view = await _overview(db_session, MANAGER, scope.project_id)

    assert view.extraction.active_templates == 1
    assert (view.extraction.in_scope, view.extraction.published) == (2, 1)  # never_enrolled is out of scope
    assert (view.quality.active_templates, view.quality.published) == (0, 0)


async def test_protocol_counts(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    await db_session.execute(
        text(
            "UPDATE public.projects SET eligibility_criteria = CAST(:e AS jsonb), "
            "protocol_metadata = CAST(:m AS jsonb) WHERE id = :p"
        ),
        {
            "e": '{"inclusion": ["Adults"], "exclusion": ["Wrong population", "Not ML"]}',
            "m": '{"review_question": "Does X predict Y?", "databases": ["PubMed"]}',
            "p": str(project_id),
        },
    )

    view = await _overview(db_session, MANAGER, project_id)

    assert (view.protocol.inclusion_criteria, view.protocol.exclusion_reasons) == (1, 2)
    assert view.protocol.registration_total == len(REGISTRATION_FIELDS)
    assert view.protocol.registration_missing == len(REGISTRATION_FIELDS) - 2


async def test_figures_equal_the_records_list_statuses_for_every_role(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    fresh = await make_screening_article(db_session, scope.project_id, title="Fresh")
    (ta,) = await enroll_articles(db_session, scope.project_id, [fresh], by=MANAGER)
    await add_decision(db_session, ta, scope.reviewer_1, "include")
    await enroll_articles(db_session, scope.project_id, [fresh], by=MANAGER, phase=FULL_TEXT)

    for user in (MANAGER, scope.reviewer_1, scope.reviewer_2, scope.viewer):
        view = await _overview(db_session, user, scope.project_id)
        for phase, card in (
            ("title_abstract", view.screening.title_abstract),
            ("full_text", view.full_text.progress),
        ):
            assert card is not None
            counts = Counter(row["status"] for row in await _records(db_session, user, scope.project_id, phase))
            decided = sum(counts[s] for s in ("included", "excluded", "maybe", "not_retrieved"))
            enrolled = sum(n for status, n in counts.items() if status != "not_enrolled")
            assert (card.team.decided, card.team.enrolled) == (decided, enrolled), (user, phase)
            if card.personal is None:
                assert user == scope.viewer
                continue
            assert card.personal.to_screen == counts["to_screen"], (user, phase)
            assert (card.personal.conflicts_for_you or 0) == counts["conflict"], (user, phase)


async def test_an_unknown_project_is_not_found(db_session: AsyncSession) -> None:
    from uuid import uuid4

    from app.core.error_handler import NotFoundError

    with pytest.raises(NotFoundError):
        await _overview(db_session, MANAGER, uuid4())
```

(Move the two local imports in the last test to the top of the file if `ruff` flags `PLC0415`.)

- [ ] **Step 2: Run the tests and see them fail**

Run: `cd "$WT/backend" && uv run pytest tests/unit/test_project_protocol_registration.py tests/integration/test_project_overview_service.py -q -p no:randomly`
Expected: `ImportError` on `REGISTRATION_FIELDS` / `app.services.project_overview_service`.

- [ ] **Step 3: Implement the repository method.** Append to `ScreeningRepository` in `backend/app/repositories/screening_repository.py`, after `count_removed` (it reuses `live_assignments` and `has_main_pdf`, both defined above in the module: no new predicate):

```python
    async def count_full_text_without_main(self, *, project_id: UUID) -> int:
        """Live full-text reports with no ``MAIN`` file: the "Missing PDFs" figure.

        The same rows ``record_rows(project_id, FULL_TEXT)`` lists, with the same
        ``has_main_pdf`` test, so the count and the list's ``has_pdf`` cannot disagree.
        """
        missing = live_assignments(project_id, FULL_TEXT).where(~has_main_pdf(Article)).subquery()
        return int((await self.db.execute(select(func.count()).select_from(missing))).scalar_one())
```

- [ ] **Step 4: Implement the registration helper.** In `backend/app/services/project_protocol.py` add `from collections.abc import Mapping` and `from typing import Any` to the imports, append one sentence to the module docstring ("It also names the registration fields the Overview counts."), and append:

```python
#: The PROSPERO submission fields the Overview counts as "registration" (spec 5.7).
#: Ours to edit: the schema has ~35 fields, most optional.
REGISTRATION_FIELDS: tuple[str, ...] = (
    "review_question",
    "databases",
    "screening_plan",
    "data_extraction_plan",
    "data_synthesis_strategy",
    "start_date",
    "named_contact",
    "named_contact_email",
    "organisational_affiliation",
    "funding",
    "conflicts_of_interest",
    "country",
)


def _is_blank(value: object) -> bool:
    if isinstance(value, str):
        return not value.strip()
    if isinstance(value, list):
        return not any(isinstance(item, str) and item.strip() for item in value)
    return not value


def missing_registration_fields(metadata: Mapping[str, Any] | None) -> int:
    """How many of :data:`REGISTRATION_FIELDS` the protocol metadata leaves empty."""
    values = metadata or {}
    return sum(1 for key in REGISTRATION_FIELDS if _is_blank(values.get(key)))
```

- [ ] **Step 5: Implement the projection** (`backend/app/services/project_overview_service.py`)

```python
"""The project Overview: one caller-scoped projection over screening, scope and extraction progress.

Every screening figure goes through ``assignment_states`` and ``caller_status``, the rule the
records list uses, so no figure tells a caller more than ``GET .../screening/records`` tells
the same role: a conflict shows only to an arbitrator with no decision on it, only as
``conflicts_for_you``. Team and personal figures are separate fields, never summed. The read
succeeds or fails whole: nothing is returned partially.
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Sequence
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_handler import NotFoundError
from app.models.extraction import ExtractionRunStage, TemplateKind
from app.models.screening import FULL_TEXT, TITLE_ABSTRACT
from app.repositories.project_repository import ProjectRepository
from app.repositories.screening_repository import ScreeningRepository
from app.schemas.mcp_projects import McpTemplateSummary
from app.schemas.project_overview import (
    OverviewFullText,
    OverviewPersonalWork,
    OverviewPhase,
    OverviewProtocol,
    OverviewReferences,
    OverviewScreening,
    OverviewStage,
    OverviewTeamProgress,
    ProjectOverviewRead,
)
from app.schemas.screening import ScreeningPhase
from app.services.article_scope_service import resolve_scope
from app.services.current_run import CurrentRunResolver
from app.services.project_ai_context import load_exclusion_reasons, load_inclusion_criteria
from app.services.project_overview_actions import OverviewFacts, choose_next_action
from app.services.project_protocol import REGISTRATION_FIELDS, missing_registration_fields
from app.services.project_read_service import template_summaries
from app.services.screening_outcome import caller_status
from app.services.screening_review_service import assignment_states
from app.services.screening_settings import ScreeningRoles, reviewer_count_of, screening_roles


async def _phase_card(
    db: AsyncSession,
    *,
    project_id: UUID,
    user_id: UUID,
    roles: ScreeningRoles,
    phase: ScreeningPhase,
    reviewer_count: int | None,
) -> OverviewPhase | None:
    """One phase's team progress and the caller's own work; ``None`` while the phase is off."""
    if reviewer_count is None:
        return None
    snapshots = await assignment_states(
        db, project_id=project_id, phase=phase, reviewer_count=reviewer_count
    )
    status = Counter(
        caller_status(
            snapshot.state,
            seated=snapshot.seats(user_id),
            is_arbitrator=roles.can_arbitrate,
            can_review=roles.can_review,
        )
        for snapshot in snapshots.values()
    )
    personal = (
        OverviewPersonalWork(
            to_screen=status["awaiting_me"],
            conflicts_for_you=status["conflict"] if roles.can_arbitrate else None,
        )
        if roles.can_review or roles.can_arbitrate
        else None
    )
    return OverviewPhase(
        reviewers_per_record=reviewer_count,
        team=OverviewTeamProgress(enrolled=len(snapshots), decided=status["decided"]),
        personal=personal,
    )


async def _published(
    db: AsyncSession, project_id: UUID, template_ids: Sequence[UUID], article_ids: Sequence[UUID]
) -> int:
    """Reports in ``article_ids`` with a finalized current run on at least one of the templates."""
    if not template_ids or not article_ids:
        return 0
    resolver = CurrentRunResolver(db)
    finalized: set[UUID] = set()
    for template_id in template_ids:
        runs = await resolver.current_by_article(
            project_id=project_id, template_id=template_id, article_ids=article_ids
        )
        finalized |= {a for a, run in runs.items() if run.stage == ExtractionRunStage.FINALIZED.value}
    return len(finalized)


async def _stage(
    db: AsyncSession,
    project_id: UUID,
    templates: Sequence[McpTemplateSummary],
    kind: TemplateKind,
    in_scope: Sequence[UUID],
) -> OverviewStage:
    ids = [t.template_id for t in templates if t.is_active and t.kind == kind.value]
    return OverviewStage(
        active_templates=len(ids),
        in_scope=len(in_scope),
        published=await _published(db, project_id, ids, in_scope),
    )


def _to_screen(card: OverviewPhase | None) -> int:
    return card.personal.to_screen if card is not None and card.personal is not None else 0


def _conflicts(card: OverviewPhase | None) -> int:
    personal = card.personal if card is not None else None
    return (personal.conflicts_for_you or 0) if personal is not None else 0


async def build_overview(
    db: AsyncSession, *, project_id: UUID, user_id: UUID
) -> ProjectOverviewRead:
    """The Overview for ``user_id``; the caller has already passed the membership gate."""
    project = await ProjectRepository(db).get_by_id(project_id)
    if project is None:
        raise NotFoundError("Project", str(project_id))
    ta_count = reviewer_count_of(project.settings, TITLE_ABSTRACT)
    ft_count = reviewer_count_of(project.settings, FULL_TEXT)
    roles = await screening_roles(db, project_id, user_id)
    repo = ScreeningRepository(db)

    total = await repo.count_project_articles(project_id=project_id)
    removed = await repo.count_removed(project_id=project_id)
    ta = await _phase_card(
        db, project_id=project_id, user_id=user_id, roles=roles, phase=TITLE_ABSTRACT, reviewer_count=ta_count
    )
    ft = await _phase_card(
        db, project_id=project_id, user_id=user_id, roles=roles, phase=FULL_TEXT, reviewer_count=ft_count
    )
    not_enrolled = total - removed - (ta.team.enrolled if ta is not None else 0)

    included = await resolve_scope(db, project_id, "included")
    awaiting_send = included.awaiting_full_text if ft_count is not None else 0
    missing_pdfs = (
        await repo.count_full_text_without_main(project_id=project_id) if ft_count is not None else None
    )
    templates = await template_summaries(db, project_id=project_id)
    extraction = await _stage(db, project_id, templates, TemplateKind.EXTRACTION, included.ids)
    quality = await _stage(db, project_id, templates, TemplateKind.QUALITY_ASSESSMENT, included.ids)

    inclusion = await load_inclusion_criteria(db, project_id)
    exclusion = await load_exclusion_reasons(db, project_id)
    registration_missing = missing_registration_fields(project.protocol_metadata)

    action = choose_next_action(
        OverviewFacts(
            can_manage=roles.can_manage,
            can_review=roles.can_review,
            can_arbitrate=roles.can_arbitrate,
            total_references=total,
            inclusion_criteria=len(inclusion),
            exclusion_reasons=len(exclusion),
            screening_configured=ta_count is not None,
            not_enrolled=not_enrolled,
            full_text_enabled=ft_count is not None,
            awaiting_send=awaiting_send,
            missing_pdfs=missing_pdfs or 0,
            to_screen_title_abstract=_to_screen(ta),
            to_screen_full_text=_to_screen(ft),
            conflicts_title_abstract=_conflicts(ta),
            conflicts_full_text=_conflicts(ft),
            in_scope=len(included.ids),
            extraction_templates=extraction.active_templates,
        )
    )
    return ProjectOverviewRead(
        can_manage=roles.can_manage,
        can_review=roles.can_review,
        can_arbitrate=roles.can_arbitrate,
        protocol=OverviewProtocol(
            inclusion_criteria=len(inclusion),
            exclusion_reasons=len(exclusion),
            registration_missing=registration_missing,
            registration_total=len(REGISTRATION_FIELDS),
        ),
        references=OverviewReferences(total=total, removed_duplicates=removed),
        screening=OverviewScreening(
            configured=ta_count is not None, not_enrolled=not_enrolled, title_abstract=ta
        ),
        full_text=OverviewFullText(
            enabled=ft_count is not None,
            awaiting_send=awaiting_send,
            missing_pdfs=missing_pdfs,
            progress=ft,
        ),
        extraction=extraction,
        quality=quality,
        next_action=action,
    )
```

Check before running: `project.protocol_metadata` and `project.settings` are the `Project` attributes `prisma_service` and `models/project.py` use; `ProjectRepository.get_by_id` is the `BaseRepository` method; `NotFoundError("Project", str(project_id))` matches `NotFoundError(resource, resource_id)`.

- [ ] **Step 6: Verify**

Run: `cd "$WT/backend" && uv run pytest tests/unit/test_project_protocol_registration.py tests/integration/test_project_overview_service.py tests/integration/test_screening_records.py tests/integration/test_prisma_counts.py -q -p no:randomly`
Expected: all pass (5 + 10 new tests; the two existing suites prove the repository file still behaves).
If `test_cards_on_the_eight_report_project` disagrees on a count, re-read `build_review_scope`'s docstring and recount before changing the service: the figures (references 8/1, TA 6 enrolled/6 decided, FT 5/4, 5 missing PDFs, 1 not enrolled, 1 awaiting) are derived from the fixture, not from the implementation.
Run: `cd "$WT/backend" && uv run ruff check --fix . && uv run ruff format . && uv run mypy app/services/project_overview_service.py app/repositories/screening_repository.py app/services/project_protocol.py` and `make lint-backend` from `$WT`.
Expected: clean. Run `PATH="$PWD/backend/.venv/bin:$PATH" python3 scripts/fitness/check_layered_arch.py` and `python3 scripts/fitness/check_scope_guards.py` from `$WT`: both exit 0 (no new predicate: the service only calls existing readers).

- [ ] **Step 7: Commit**

```bash
git -C "$WT" add backend/app/repositories/screening_repository.py backend/app/services/project_protocol.py backend/app/services/project_overview_service.py backend/tests/unit/test_project_protocol_registration.py backend/tests/integration/test_project_overview_service.py
git -C "$WT" commit -m "feat(overview): caller-scoped overview projection, missing-PDF count and registration helper

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 3: `GET /projects/{id}/overview`, authorization and blind tests, API types

seat: backend. Depends on: Task 2. Overlaps: `backend/app/api/v1/router.py` (one import and one include line), `backend/AGENTS.md` (one sentence), `frontend/types/api/*` (regenerated).

**Files:**
- Create: `backend/app/api/v1/endpoints/project_overview.py`
- Modify: `backend/app/api/v1/router.py`, `backend/AGENTS.md`
- Create (tests): `backend/tests/integration/test_project_overview_endpoint.py`, `backend/tests/unit/test_project_overview_endpoint_unit.py`
- Regenerate: `frontend/types/api/openapi.json`, `frontend/types/api/schema.d.ts`

- [ ] **Step 1: Write the failing tests**

`backend/tests/integration/test_project_overview_endpoint.py`:

```python
"""GET /projects/{id}/overview over HTTP on real Postgres: roles, blind review, envelope (roadmap spec 5.7)."""

from __future__ import annotations

from typing import Any
from uuid import UUID, uuid4

import pytest
from httpx import Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_handler import NotFoundError
from app.main import app
from tests.integration.conftest import SEED
from tests.integration.fixtures.review_scope import MANAGER, build_review_scope
from tests.integration.helpers.engine_setup import client_as
from tests.integration.helpers.screening_fixtures import (
    add_member,
    enroll_articles,
    make_screening_article,
)
from tests.integration.helpers.shared_fixtures import make_project

pytestmark = [pytest.mark.asyncio, pytest.mark.integration]

_FT_CONFLICT = {"label_key": "resolve_conflicts", "href": "?tab=screening&screeningTab=full_text&status=conflict"}
_TA_QUEUE = {
    "label_key": "screen_title_abstract",
    "href": "?tab=screening&screeningTab=title_abstract&status=to_screen",
}


async def _get(db: AsyncSession, user: UUID, project_id: UUID) -> Response:
    try:
        async with client_as(str(user), db) as client:
            return await client.get(f"/api/v1/projects/{project_id}/overview")
    finally:
        app.dependency_overrides.clear()


async def _data(db: AsyncSession, user: UUID, project_id: UUID) -> dict[str, Any]:
    response = await _get(db, user, project_id)
    assert response.status_code == 200, response.text
    assert response.json()["ok"] is True
    return response.json()["data"]


async def test_four_roles_get_their_next_action(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    consensus = await add_member(db_session, scope.project_id, "consensus")

    # The manager and a consensus member have no decision on the full-text conflict: it is theirs to resolve.
    assert (await _data(db_session, MANAGER, scope.project_id))["next_action"] == _FT_CONFLICT
    assert (await _data(db_session, consensus, scope.project_id))["next_action"] == _FT_CONFLICT
    # A viewer sees the cards and is offered nothing.
    assert (await _data(db_session, scope.viewer, scope.project_id))["next_action"] is None
    # A seated reviewer with nothing left to screen is offered nothing...
    assert (await _data(db_session, scope.reviewer_1, scope.project_id))["next_action"] is None
    # ...until a record arrives for them.
    fresh = await make_screening_article(db_session, scope.project_id, title="Fresh")
    await enroll_articles(db_session, scope.project_id, [fresh], by=MANAGER)
    assert (await _data(db_session, scope.reviewer_1, scope.project_id))["next_action"] == _TA_QUEUE


async def test_a_manager_of_a_new_project_is_sent_to_import_then_to_eligibility(
    db_session: AsyncSession,
) -> None:
    project_id = await make_project(db_session)
    empty = await _data(db_session, MANAGER, project_id)
    assert empty["references"] == {"total": 0, "removed_duplicates": 0}
    assert empty["next_action"] == {"label_key": "import_references", "href": "?tab=articles"}

    await make_screening_article(db_session, project_id, title="First")
    after_import = await _data(db_session, MANAGER, project_id)
    assert after_import["next_action"] == {
        "label_key": "plan_eligibility",
        "href": "?tab=protocol&section=eligibility",
    }


async def test_a_reviewer_never_learns_that_a_conflict_exists(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)  # one full-text record is in conflict
    data = await _data(db_session, scope.reviewer_1, scope.project_id)

    for phase in (data["screening"]["title_abstract"], data["full_text"]["progress"]):
        assert phase["personal"]["conflicts_for_you"] is None
    assert data["next_action"] is None
    # Enrolled but not decided is all the team figure says: four of five decided.
    assert (data["full_text"]["progress"]["team"]) == {"enrolled": 5, "decided": 4}


async def test_the_arbitrator_sees_only_the_conflicts_she_may_resolve(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    manager = (await _data(db_session, MANAGER, scope.project_id))["full_text"]["progress"]["personal"]
    assert manager == {"to_screen": 0, "conflicts_for_you": 1}


async def test_response_shape_is_pinned(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    data = await _data(db_session, scope.reviewer_1, scope.project_id)

    assert set(data) == {
        "can_manage", "can_review", "can_arbitrate", "protocol", "references", "screening",
        "full_text", "extraction", "quality", "next_action",
    }  # fmt: skip
    assert set(data["protocol"]) == {
        "inclusion_criteria", "exclusion_reasons", "registration_missing", "registration_total",
    }  # fmt: skip
    assert set(data["screening"]) == {"configured", "not_enrolled", "title_abstract"}
    assert set(data["screening"]["title_abstract"]) == {"reviewers_per_record", "team", "personal"}
    assert set(data["screening"]["title_abstract"]["team"]) == {"enrolled", "decided"}
    assert set(data["screening"]["title_abstract"]["personal"]) == {"to_screen", "conflicts_for_you"}
    assert set(data["full_text"]) == {"enabled", "awaiting_send", "missing_pdfs", "progress"}
    assert set(data["extraction"]) == {"active_templates", "in_scope", "published"}


async def test_a_viewer_reads_cards_without_personal_work(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    data = await _data(db_session, scope.viewer, scope.project_id)

    assert (data["can_manage"], data["can_review"], data["can_arbitrate"]) == (False, False, False)
    assert data["screening"]["title_abstract"]["personal"] is None
    assert data["full_text"]["progress"]["personal"] is None
    assert data["next_action"] is None


async def test_non_member_and_unknown_project_are_refused_alike(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    foreign = await _get(db_session, SEED.outsider_profile, scope.project_id)
    unknown = await _get(db_session, MANAGER, uuid4())

    assert foreign.status_code == unknown.status_code == 403  # no existence oracle


async def test_the_read_fails_whole(db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch) -> None:
    scope = await build_review_scope(db_session)

    async def boom(*_args: object, **_kwargs: object) -> None:
        raise NotFoundError("Project", str(scope.project_id))

    monkeypatch.setattr("app.services.project_overview_service.resolve_scope", boom)
    response = await _get(db_session, MANAGER, scope.project_id)

    assert response.status_code == 404
    assert response.json()["ok"] is False
    assert response.json().get("data") is None
```

`backend/tests/unit/test_project_overview_endpoint_unit.py`:

```python
"""Direct handler call so the endpoint body registers in diff coverage."""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any
from uuid import uuid4

import pytest

from app.api.v1.endpoints import project_overview as module
from app.schemas.project_overview import (
    OverviewFullText,
    OverviewProtocol,
    OverviewReferences,
    OverviewScreening,
    OverviewStage,
    ProjectOverviewRead,
)

_handler = module.get_project_overview.__wrapped__  # without @limiter.limit


def _read() -> ProjectOverviewRead:
    stage = OverviewStage(active_templates=0, in_scope=0, published=0)
    return ProjectOverviewRead(
        can_manage=True,
        can_review=True,
        can_arbitrate=True,
        protocol=OverviewProtocol(
            inclusion_criteria=0, exclusion_reasons=0, registration_missing=12, registration_total=12
        ),
        references=OverviewReferences(total=0, removed_duplicates=0),
        screening=OverviewScreening(configured=False, not_enrolled=0, title_abstract=None),
        full_text=OverviewFullText(enabled=False, awaiting_send=0, missing_pdfs=None, progress=None),
        extraction=stage,
        quality=stage,
        next_action=None,
    )


async def test_handler_wraps_the_projection_in_the_envelope(monkeypatch: pytest.MonkeyPatch) -> None:
    project_id, user = uuid4(), uuid4()
    read = _read()
    seen: dict[str, Any] = {}

    async def fake_build(_db: object, *, project_id: object, user_id: object) -> ProjectOverviewRead:
        seen.update(project_id=project_id, user_id=user_id)
        return read

    monkeypatch.setattr(module, "build_overview", fake_build)
    request = SimpleNamespace(state=SimpleNamespace(trace_id="t-1"))
    response = await _handler(request, project_id, object(), user)

    assert response.data == read and response.trace_id == "t-1"
    assert seen == {"project_id": project_id, "user_id": user}
```

- [ ] **Step 2: Run the tests and see them fail**

Run: `cd "$WT/backend" && uv run pytest tests/integration/test_project_overview_endpoint.py tests/unit/test_project_overview_endpoint_unit.py -q -p no:randomly`
Expected: unit test `ImportError` (no `project_overview` module); integration tests 404 on the unknown route.

- [ ] **Step 3: Implement the endpoint** (`backend/app/api/v1/endpoints/project_overview.py`)

```python
"""The project Overview: one caller-scoped projection for the Overview tab (roadmap spec 5.7)."""

from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Depends, Request

from app.api.deps.security import require_project_scope
from app.core.deps import DbSession
from app.schemas.common import ApiResponse
from app.schemas.project_overview import ProjectOverviewRead
from app.services.project_overview_service import build_overview
from app.utils.rate_limiter import limiter

router = APIRouter()


@router.get(
    "/projects/{project_id}/overview",
    responses={403: {"description": "Not a member of this project"}},
)
@limiter.limit("60/minute")
async def get_project_overview(
    request: Request,
    project_id: UUID,
    db: DbSession,
    user_sub: UUID = Depends(require_project_scope),
) -> ApiResponse[ProjectOverviewRead]:
    """Stage cards and the caller's next action, from caller-visible data only."""
    overview = await build_overview(db, project_id=project_id, user_id=user_sub)
    return ApiResponse.success(overview, trace_id=getattr(request.state, "trace_id", None))
```

In `backend/app/api/v1/router.py` add `project_overview,` to the import list (alphabetical, after `project_details,`) and, next to the other `include_router` lines: `api_router.include_router(project_overview.router, tags=["projects"])`.

In `backend/AGENTS.md`, extend the "An article in the project's review scope" bullet (§ Ownership guards) with one sentence: "The Overview (`project_overview_service.build_overview`) counts screening only through `assignment_states` + `screening_outcome.caller_status` and reads the included set through `resolve_scope`, so its figures never exceed what the records list shows the same role; it adds no predicate."

- [ ] **Step 4: Regenerate the API types.** From `$WT`: `npm run generate:api-types`. Commit `frontend/types/api/{openapi.json,schema.d.ts}`; never hand-edit. Check: `grep -c "ProjectOverviewRead" frontend/types/api/schema.d.ts` is at least 2 and `grep -n "ApiResponse_ProjectOverviewRead_" frontend/types/api/openapi.json` finds the envelope.

- [ ] **Step 5: Verify**

Run: `cd "$WT/backend" && uv run pytest tests/integration/test_project_overview_endpoint.py tests/unit/test_project_overview_endpoint_unit.py tests/integration/test_project_overview_service.py tests/unit/test_project_overview_actions.py -q -p no:randomly`
Expected: all pass (8 + 1 + 10 + 17).
Run from `$WT`: `npx vitest run frontend/test/apiSchemaDrift.test.ts` → pass. `cd backend && uv run ruff check --fix . && uv run ruff format . && uv run mypy app && uv run python ../scripts/vulture_baseline.py --baseline .vulture_baseline --exec` → clean (the Task 1 and 2 symbols now have `app/` callers). `PATH="$PWD/backend/.venv/bin:$PATH" bash scripts/fitness/run_all.sh` from `$WT` → exit 0 (includes `check_response_descriptions.py`, `check_layered_arch.py`, `check_scope_guards.py`, `check_api_response_envelope.py`).
Run the MCP suite to prove nothing moved: `cd backend && uv run pytest tests/integration/mcp -q -p no:randomly` → pass.

- [ ] **Step 6: Commit**

```bash
git -C "$WT" add backend/app/api/v1/endpoints/project_overview.py backend/app/api/v1/router.py backend/AGENTS.md backend/tests/integration/test_project_overview_endpoint.py backend/tests/unit/test_project_overview_endpoint_unit.py frontend/types/api/openapi.json frontend/types/api/schema.d.ts
git -C "$WT" commit -m "feat(overview): GET /projects/{id}/overview with blind and role tests

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 4: `ProjectEntryActions` + `useImportSelect` extracted from `ArticlesList`

seat: frontend. Depends on: none (parallel with Tasks 1 to 3). Overlaps: `frontend/components/articles/ArticlesList.tsx` (only removes lines; `external` Task 8a also edits it: re-read before starting).

A pure refactor: the Articles empty state's three actions and the import-choice routing become one component and one hook, both mounted by `ArticlesList` in this task (so knip stays at zero) and by the Overview in Task 5.

**Files:**
- Create: `frontend/components/articles/ProjectEntryActions.tsx`, `frontend/hooks/articles/useImportSelect.ts`
- Modify: `frontend/components/articles/ArticlesList.tsx`
- Create (tests): `frontend/components/articles/ProjectEntryActions.test.tsx`, `frontend/hooks/articles/useImportSelect.test.tsx`
- Update baselines: `scripts/fitness/check_file_size.baseline`, `scripts/fitness/check_button_scale.baseline` (ratchet down only)

- [ ] **Step 1: Write the failing tests**

`frontend/components/articles/ProjectEntryActions.test.tsx`:

```tsx
/**
 * The three entry actions of a project with no references: the import menu, Add manually and
 * a way to plan eligibility first. The Articles empty state and the Overview render this one component.
 */
import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {MemoryRouter} from 'react-router';
import {beforeEach, describe, expect, it, vi} from 'vitest';

import {ProjectEntryActions} from '@/components/articles/ProjectEntryActions';

const memberRole = vi.hoisted(() => ({role: 'manager' as 'manager' | 'viewer'}));
vi.mock('@/hooks/useProjectMemberRole', () => ({
  useProjectMemberRole: () => ({role: memberRole.role, isManager: memberRole.role === 'manager', loading: false}),
}));

function renderActions() {
  const onSelectImport = vi.fn();
  const onOpenAddArticle = vi.fn();
  render(
    <MemoryRouter initialEntries={['/projects/p1?tab=overview']}>
      <ProjectEntryActions projectId="p1" onSelectImport={onSelectImport} onOpenAddArticle={onOpenAddArticle}/>
    </MemoryRouter>,
  );
  return {onSelectImport, onOpenAddArticle};
}

beforeEach(() => {
  memberRole.role = 'manager';
});

describe('ProjectEntryActions', () => {
  it('offers Import references, Add manually and Plan eligibility first', () => {
    renderActions();

    expect(screen.getByRole('button', {name: 'Import references'})).toBeInTheDocument();
    expect(screen.getByRole('button', {name: 'Add manually'})).toBeInTheDocument();
    expect(screen.getByRole('link', {name: 'Plan eligibility first'})).toHaveAttribute(
      'href',
      expect.stringContaining('tab=protocol&section=eligibility'),
    );
  });

  it('Add manually calls the handler once', async () => {
    const {onOpenAddArticle} = renderActions();

    await userEvent.click(screen.getByRole('button', {name: 'Add manually'}));

    expect(onOpenAddArticle).toHaveBeenCalledTimes(1);
  });

  it('opens the same three import methods and reports the chosen one', async () => {
    const user = userEvent.setup();
    const {onSelectImport} = renderActions();

    await user.click(screen.getByRole('button', {name: 'Import references'}));
    expect((await screen.findAllByRole('menuitem')).map((item) => item.textContent)).toEqual([
      'PubMed IDs',
      'RIS file',
      'Zotero',
    ]);
    await user.click(screen.getByRole('menuitem', {name: 'RIS file'}));

    expect(onSelectImport).toHaveBeenCalledWith('ris');
  });

  it('shows every import method disabled with the reason to a viewer', async () => {
    memberRole.role = 'viewer';
    const user = userEvent.setup();
    const {onSelectImport} = renderActions();

    await user.click(screen.getByRole('button', {name: 'Import references'}));
    const items = await screen.findAllByRole('menuitem');

    expect(items).toHaveLength(3);
    for (const item of items) {
      expect(item).toHaveAttribute('aria-disabled', 'true');
      expect(item).toHaveTextContent('Viewers cannot import references.');
    }
    expect(onSelectImport).not.toHaveBeenCalled();
  });
});
```

`frontend/hooks/articles/useImportSelect.test.tsx`:

```tsx
/** Which dialog an import choice opens; Zotero that is not configured goes to its settings instead. */
import {act, render, renderHook, screen} from '@testing-library/react';
import {MemoryRouter, useLocation} from 'react-router';
import type {ReactNode} from 'react';
import {beforeEach, describe, expect, it, vi} from 'vitest';

import {useImportSelect} from '@/hooks/articles/useImportSelect';

const zotero = vi.hoisted(() => ({isConfigured: true}));
vi.mock('@/hooks/useZoteroIntegration', () => ({useZoteroIntegration: () => zotero}));

function Where() {
  const location = useLocation();
  return <div data-testid="where">{location.pathname}{location.search}</div>;
}

function wrapper({children}: {children: ReactNode}) {
  return (
    <MemoryRouter initialEntries={['/projects/p1?tab=overview']}>
      {children}
      <Where/>
    </MemoryRouter>
  );
}

beforeEach(() => {
  zotero.isConfigured = true;
});

describe('useImportSelect', () => {
  it.each(['pubmed', 'ris', 'zotero'] as const)('opens the %s dialog when it can', (method) => {
    const onOpenImport = vi.fn();
    const {result} = renderHook(() => useImportSelect(onOpenImport), {wrapper});

    act(() => result.current(method));

    expect(onOpenImport).toHaveBeenCalledWith(method);
    expect(screen.getByTestId('where')).toHaveTextContent('/projects/p1?tab=overview');
  });

  it('routes Zotero to the integrations settings when it is not configured', () => {
    zotero.isConfigured = false;
    const onOpenImport = vi.fn();
    const {result} = renderHook(() => useImportSelect(onOpenImport), {wrapper});

    act(() => result.current('zotero'));

    expect(onOpenImport).not.toHaveBeenCalled();
    expect(screen.getByTestId('where')).toHaveTextContent('/settings?tab=integrations');
  });

  it('still opens PubMed and RIS when Zotero is not configured', () => {
    zotero.isConfigured = false;
    const onOpenImport = vi.fn();
    const {result} = renderHook(() => useImportSelect(onOpenImport), {wrapper});

    act(() => result.current('ris'));

    expect(onOpenImport).toHaveBeenCalledWith('ris');
  });
});
```

(`render` is imported only if lint wants it used: drop it from the import list if unused.)

- [ ] **Step 2: Run the tests and see them fail**

Run: `cd "$WT" && npx vitest run frontend/components/articles/ProjectEntryActions.test.tsx frontend/hooks/articles/useImportSelect.test.tsx`
Expected: both fail to resolve the new modules.

- [ ] **Step 3: Implement**

`frontend/hooks/articles/useImportSelect.ts`:

```ts
/**
 * What an import choice does: open that import dialog, except Zotero that is
 * not configured, which goes to the integrations settings. The Articles toolbar,
 * the empty project and the Overview's new-project state share this routing.
 */
import {useNavigate} from 'react-router';

import type {ImportMethod} from '@/components/articles/ImportMenu';
import {useZoteroIntegration} from '@/hooks/useZoteroIntegration';

export function useImportSelect(onOpenImport: (method: ImportMethod) => void): (method: ImportMethod) => void {
  const navigate = useNavigate();
  const {isConfigured} = useZoteroIntegration();
  return (method) =>
    method === 'zotero' && !isConfigured ? navigate('/settings?tab=integrations') : onOpenImport(method);
}
```

`frontend/components/articles/ProjectEntryActions.tsx`:

```tsx
/**
 * The three ways to start a project with no references: Import references (the
 * one import menu), Add manually, and a plain link to plan eligibility first.
 * Rendered by the Articles empty state and by the Overview's new-project state.
 */
import {Import} from 'lucide-react';
import {Link} from 'react-router';

import {ImportMenu, type ImportMethod} from '@/components/articles/ImportMenu';
import {Button} from '@/components/ui/button';
import {t} from '@/lib/copy';

interface ProjectEntryActionsProps {
  projectId: string;
  onSelectImport: (method: ImportMethod) => void;
  onOpenAddArticle: () => void;
}

export function ProjectEntryActions({projectId, onSelectImport, onOpenAddArticle}: ProjectEntryActionsProps) {
  return (
    <div className="flex flex-col items-center gap-3">
      <div className="flex flex-wrap items-center justify-center gap-3">
        <ImportMenu projectId={projectId} onSelect={onSelectImport}>
          <Button
            size="default"
            className="px-6 text-[13px] font-medium rounded-lg bg-foreground text-background hover:bg-foreground/90 transition-colors shadow-xs"
          >
            <Import className="mr-2 h-4 w-4"/>
            {t('articles', 'importReferences')}
          </Button>
        </ImportMenu>
        <Button
          size="default"
          variant="outline"
          onClick={onOpenAddArticle}
          className="px-6 text-[13px] font-medium rounded-lg border-border/50 hover:bg-muted/50 transition-colors"
        >
          {t('articles', 'emptyAddManually')}
        </Button>
      </div>
      <Link
        to={{search: '?tab=protocol&section=eligibility'}}
        className="text-[13px] text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
      >
        {t('articles', 'emptyPlanEligibility')}
      </Link>
    </div>
  );
}
```

`ArticlesList.tsx`: (a) import `ProjectEntryActions` and `useImportSelect`; (b) replace the block under `const emptyContent = showEmpty ? (` that holds the `<div className="flex flex-col items-center gap-3">` with the two buttons and the link (find it with `grep -n "importReferences" frontend/components/articles/ArticlesList.tsx`) by `<ProjectEntryActions projectId={projectId} onSelectImport={selectImport} onOpenAddArticle={onOpenAddArticle}/>`; (c) replace `const navigate = useNavigate();`, `const { isConfigured: hasZoteroConfigured } = useZoteroIntegration();` and the `selectImport` definition (`grep -n "selectImport =" …`) by `const selectImport = useImportSelect(onOpenImport);` (keep it above every early return, where the three lines it replaces were); (d) delete the imports `useZoteroIntegration`, `Button` only if now unused, and `useNavigate` / `Import` only if `grep` shows no other use in the file (lint reports them). Do not change anything else in the file.

- [ ] **Step 4: Ratchet the baselines.** From `$WT`: `wc -l frontend/components/articles/ArticlesList.tsx` must be below the baseline value; then `backend/.venv/bin/python scripts/fitness/check_file_size.py --update-baseline frontend/components/articles/ArticlesList.tsx` and `python3 scripts/fitness/check_button_scale.py --update-baseline` (its `ArticlesList.tsx:7` entry drops by two because the extracted buttons use `size="default"`). `git diff scripts/fitness/` must show only decreases.

- [ ] **Step 5: Verify**

Run: `cd "$WT" && npx vitest run frontend/components/articles/ProjectEntryActions.test.tsx frontend/hooks/articles/useImportSelect.test.tsx frontend/test/ArticlesList.emptyState.test.tsx frontend/test/ArticlesList.toolbar.test.tsx frontend/test/ArticlesList.screeningColumn.test.tsx frontend/test/ArticlesList.deleteGate.test.tsx frontend/test/ArticlesList.rowControls.test.tsx`
Expected: all pass, the existing `ArticlesList.*` suites UNCHANGED (their `useZoteroIntegration` and `useProjectMemberRole` mocks still apply; the empty-state Zotero routing test passes through the hook).
Run: `npm run typecheck && npm run lint && npx knip --no-tag-hints && npx knip --production --no-tag-hints && python3 scripts/fitness/check_copy_keys.py && python3 scripts/fitness/check_button_scale.py && backend/.venv/bin/python scripts/fitness/check_file_size.py && (cd backend && uv run pytest tests/unit/scripts -q)`
Expected: all exit 0 / pass.

- [ ] **Step 6: Commit**

```bash
git -C "$WT" add frontend/components/articles/ProjectEntryActions.tsx frontend/components/articles/ProjectEntryActions.test.tsx frontend/hooks/articles/useImportSelect.ts frontend/hooks/articles/useImportSelect.test.tsx frontend/components/articles/ArticlesList.tsx scripts/fitness/check_file_size.baseline scripts/fitness/check_button_scale.baseline
git -C "$WT" commit -m "refactor(articles): one ProjectEntryActions and useImportSelect for the empty project

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 5: Overview shell: service, key, hook, `OverviewTab` states and next action, mount, delete the placeholder

seat: frontend. Depends on: Task 3 (generated types), Task 4. Overlaps: `frontend/pages/ProjectView.tsx`, `frontend/components/layout/sidebarConfig.ts` (this task only), `frontend/lib/copy/index.ts`, `frontend/lib/copy/layout.ts`, `frontend/lib/query-keys/screening.ts`.

**Files:**
- Create: `frontend/services/projectOverviewService.ts`, `frontend/hooks/project/useProjectOverview.ts`, `frontend/components/overview/OverviewTab.tsx`, `frontend/components/overview/OverviewNewProject.tsx`, `frontend/components/overview/OverviewNextAction.tsx`, `frontend/lib/copy/overview.ts`, `frontend/test/helpers/overviewFixtures.ts`
- Modify: `frontend/lib/query-keys/screening.ts` (+ `screening.test.ts`), `frontend/lib/copy/index.ts`, `frontend/lib/copy/layout.ts` (delete `comingSoonBody`), `frontend/pages/ProjectView.tsx`, `frontend/components/layout/sidebarConfig.ts`
- Delete: `frontend/components/layout/ComingSoonPanel.tsx`
- Tests: create `frontend/components/overview/__tests__/OverviewTab.test.tsx`, `frontend/test/pages/ProjectView.overview.test.tsx`; modify `frontend/test/sidebar-screening-tabs.test.ts`, `frontend/test/sidebar-qa-tab.test.ts`, `frontend/lib/query-keys/screening.test.ts`

- [ ] **Step 1: Write the failing tests**

`frontend/test/helpers/overviewFixtures.ts` (shared with Task 6):

```ts
import type {ProjectOverviewRead} from '@/services/projectOverviewService';

type Phase = NonNullable<ProjectOverviewRead['screening']['title_abstract']>;

export function phaseFixture(over: Partial<Phase> = {}): Phase {
  return {
    reviewers_per_record: 2,
    team: {enrolled: 9, decided: 5},
    personal: {to_screen: 2, conflicts_for_you: null},
    ...over,
  };
}

/** A configured project seen by a manager who reviews and arbitrates; override per test. */
export function overviewFixture(over: Partial<ProjectOverviewRead> = {}): ProjectOverviewRead {
  return {
    can_manage: true,
    can_review: true,
    can_arbitrate: true,
    protocol: {inclusion_criteria: 2, exclusion_reasons: 2, registration_missing: 3, registration_total: 12},
    references: {total: 40, removed_duplicates: 4},
    screening: {
      configured: true,
      not_enrolled: 0,
      title_abstract: phaseFixture({personal: {to_screen: 2, conflicts_for_you: 0}}),
    },
    full_text: {
      enabled: true,
      awaiting_send: 0,
      missing_pdfs: 0,
      progress: phaseFixture({team: {enrolled: 7, decided: 3}, personal: {to_screen: 3, conflicts_for_you: 0}}),
    },
    extraction: {active_templates: 1, in_scope: 12, published: 4},
    quality: {active_templates: 0, in_scope: 12, published: 0},
    next_action: {
      label_key: 'screen_title_abstract',
      href: '?tab=screening&screeningTab=title_abstract&status=to_screen',
    },
    ...over,
  };
}
```

`frontend/components/overview/__tests__/OverviewTab.test.tsx`:

```tsx
/**
 * OverviewTab: loading, error, forbidden, new project, viewer and the single next action.
 * One projection request per load; the role-specific figures are Task 6's cards.
 */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {delay, http, HttpResponse} from 'msw';
import {MemoryRouter, useLocation} from 'react-router';
import {describe, expect, it, vi} from 'vitest';

// A session token: apiClient refuses to send a request without one.
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
// PostgREST reads the new-project state's import menu inherits from the Articles empty state.
vi.mock('@/hooks/useProjectMemberRole', () => ({
  useProjectMemberRole: () => ({role: 'manager', isManager: true, loading: false}),
}));
vi.mock('@/hooks/useZoteroIntegration', () => ({useZoteroIntegration: () => ({isConfigured: true})}));

import {OverviewTab} from '@/components/overview/OverviewTab';
import type {ProjectOverviewRead} from '@/services/projectOverviewService';
import {overviewFixture} from '@/test/helpers/overviewFixtures';
import {server} from '@/test/mocks/server';

const URL = '*/api/v1/projects/:projectId/overview';
const ok = (data: unknown) => HttpResponse.json({ok: true, data});
const fail = (status: number, code: string) =>
  HttpResponse.json({ok: false, error: {code, message: code}}, {status});

const VIEWER = {can_manage: false, can_review: false, can_arbitrate: false, next_action: null} as const;
const NEW_PROJECT = {references: {total: 0, removed_duplicates: 0}} as const;

function Where() {
  const location = useLocation();
  return <div data-testid="where">{location.pathname}{location.search}</div>;
}

function renderTab() {
  const client = new QueryClient({defaultOptions: {queries: {retry: false, gcTime: 0}}});
  const onOpenImport = vi.fn();
  const onOpenAddArticle = vi.fn();
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/projects/p1?tab=overview']}>
        <OverviewTab projectId="p1" onOpenImport={onOpenImport} onOpenAddArticle={onOpenAddArticle}/>
        <Where/>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return {onOpenImport, onOpenAddArticle};
}

const serve = (over: Partial<ProjectOverviewRead> = {}) =>
  server.use(http.get(URL, () => ok(overviewFixture(over))));

describe('OverviewTab states', () => {
  it('shows a skeleton while the read is in flight, never an empty page', async () => {
    server.use(http.get(URL, async () => {
      await delay('infinite');
      return ok(overviewFixture());
    }));
    renderTab();

    expect(await screen.findByTestId('overview-loading')).toHaveAttribute('aria-busy', 'true');
    expect(screen.queryByText('Nothing needs your attention right now.')).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('shows the error with Try again, and the data after a retry', async () => {
    let calls = 0;
    server.use(http.get(URL, () => (++calls === 1 ? fail(500, 'INTERNAL') : ok(overviewFixture()))));
    renderTab();

    expect(await screen.findByText('Could not load the overview')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', {name: 'Try again'}));

    expect(await screen.findByRole('link', {name: 'Screen titles and abstracts'})).toBeInTheDocument();
    expect(screen.queryByText('Could not load the overview')).toBeNull();
  });

  it.each([403, 404])('answers %s with a no-access message and no retry', async (status) => {
    server.use(http.get(URL, () => fail(status, 'FORBIDDEN')));
    renderTab();

    expect(await screen.findByText('You do not have access to this project.')).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: 'Try again'})).toBeNull();
  });

  it('makes exactly one API request per load', async () => {
    serve();
    const seen: string[] = [];
    const onStart = ({request}: {request: Request}) => {
      if (request.url.includes('/api/v1/')) seen.push(new URL(request.url).pathname);
    };
    server.events.on('request:start', onStart);
    renderTab();

    await screen.findByRole('link', {name: 'Screen titles and abstracts'});
    server.events.removeListener('request:start', onStart);

    expect(seen).toEqual(['/api/v1/projects/p1/overview']);
  });
});

describe('OverviewTab next action', () => {
  it('renders the single primary action as a link built from the server href', async () => {
    serve();
    renderTab();

    const link = await screen.findByRole('link', {name: 'Screen titles and abstracts'});

    expect(link).toHaveAttribute('href', expect.stringContaining('tab=screening&screeningTab=title_abstract&status=to_screen'));
    expect(screen.getAllByRole('link')).toHaveLength(1);
  });

  const LABELS: Record<NonNullable<ProjectOverviewRead['next_action']>['label_key'], string> = {
    import_references: 'Import references',
    plan_eligibility: 'Plan eligibility criteria',
    set_up_screening: 'Set up screening',
    enroll_references: 'Enroll references in screening',
    screen_title_abstract: 'Screen titles and abstracts',
    screen_full_text: 'Screen full texts',
    resolve_conflicts: 'Resolve conflicts',
    send_to_full_text: 'Send to full text',
    attach_missing_pdfs: 'Attach missing PDFs',
    set_up_extraction: 'Set up data extraction',
    open_included_reports: 'Open included reports',
  };

  it.each(Object.entries(LABELS))('labels %s as "%s"', async (labelKey, label) => {
    serve({next_action: {label_key: labelKey as keyof typeof LABELS, href: '?tab=articles'}});
    renderTab();

    expect(await screen.findByRole('link', {name: label})).toHaveAttribute('href', expect.stringContaining('tab=articles'));
  });

  it('says nothing needs attention when a reviewer has no action', async () => {
    serve({can_manage: false, can_arbitrate: false, next_action: null});
    renderTab();

    expect(await screen.findByText('Nothing needs your attention right now.')).toBeInTheDocument();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('gives a viewer no action and no button, only a note', async () => {
    serve(VIEWER);
    renderTab();

    expect(await screen.findByText('You have view-only access to this project.')).toBeInTheDocument();
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByText('Nothing needs your attention right now.')).toBeNull();
  });
});

describe('OverviewTab new project', () => {
  it('shows the three entry actions instead of a next-step block', async () => {
    serve({...NEW_PROJECT, next_action: {label_key: 'import_references', href: '?tab=articles'}});
    const {onOpenAddArticle} = renderTab();

    expect(await screen.findByText('No references yet')).toBeInTheDocument();
    expect(screen.getAllByRole('button', {name: 'Import references'})).toHaveLength(1);
    expect(screen.queryByRole('link', {name: 'Import references'})).toBeNull();
    expect(screen.getByRole('link', {name: 'Plan eligibility first'})).toHaveAttribute(
      'href',
      expect.stringContaining('tab=protocol&section=eligibility'),
    );
    await userEvent.click(screen.getByRole('button', {name: 'Add manually'}));
    expect(onOpenAddArticle).toHaveBeenCalledTimes(1);
  });

  it('opens the chosen import method', async () => {
    serve({...NEW_PROJECT, next_action: {label_key: 'import_references', href: '?tab=articles'}});
    const {onOpenImport} = renderTab();

    await userEvent.click(await screen.findByRole('button', {name: 'Import references'}));
    await userEvent.click(await screen.findByRole('menuitem', {name: 'RIS file'}));

    expect(onOpenImport).toHaveBeenCalledWith('ris');
  });

  it('shows a viewer of a new project text only', async () => {
    serve({...NEW_PROJECT, ...VIEWER});
    renderTab();

    expect(await screen.findByText('No references yet')).toBeInTheDocument();
    expect(screen.getByText('References appear here once a team member adds them.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('button', {name: 'Import references'})).toBeNull());
    expect(screen.queryByRole('link')).toBeNull();
  });
});
```

(`it.each(Object.entries(LABELS))` gives eleven cases. `Where` is rendered for debugging parity with sibling suites: remove it and the `useLocation` import if unused.)

`frontend/test/pages/ProjectView.overview.test.tsx`:

```tsx
/** ProjectView renders the Overview tab itself, no longer the coming-soon placeholder. */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {MemoryRouter, Route, Routes, useLocation} from 'react-router';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn(), warning: vi.fn()}}));
vi.mock('@/services/projectsService', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/services/projectsService')>()),
    loadProjectById: vi.fn(),
    loadProjectArticles: vi.fn(),
}));
vi.mock('@/components/overview/OverviewTab', () => ({
    OverviewTab: ({projectId, onOpenAddArticle}: {projectId: string; onOpenAddArticle: () => void}) => (
        <div data-testid="overview-tab" data-project-id={projectId}>
            <button type="button" onClick={onOpenAddArticle}>add article</button>
        </div>
    ),
}));
vi.mock('@/components/articles/ZoteroImportDialog', () => ({ZoteroImportDialog: () => null}));
vi.mock('@/components/articles/RISImportDialog', () => ({RISImportDialog: () => null}));

import ProjectView from '@/pages/ProjectView';
import {ProjectProvider} from '@/contexts/ProjectContext';
import {loadProjectArticles, loadProjectById} from '@/services/projectsService';

function Where() {
    const location = useLocation();
    return <div data-testid="where">{location.search}</div>;
}

function renderAt(path: string) {
    const client = new QueryClient({defaultOptions: {queries: {retry: false, gcTime: 0}}});
    return render(
        <QueryClientProvider client={client}>
            <MemoryRouter initialEntries={[path]}>
                <ProjectProvider>
                    <Routes>
                        <Route path="/projects/:projectId" element={<ProjectView/>}/>
                    </Routes>
                    <Where/>
                </ProjectProvider>
            </MemoryRouter>
        </QueryClientProvider>,
    );
}

beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(loadProjectById).mockResolvedValue({
        ok: true,
        data: {id: 'p1', name: 'Project', description: null, review_title: null, condition_studied: null},
    } as never);
    vi.mocked(loadProjectArticles).mockResolvedValue({ok: true, data: []} as never);
});

describe('ProjectView overview tab', () => {
    it('renders the Overview for ?tab=overview and never the placeholder', async () => {
        renderAt('/projects/p1?tab=overview');

        expect(await screen.findByTestId('overview-tab')).toHaveAttribute('data-project-id', 'p1');
        expect(screen.queryByText('Coming soon')).toBeNull();
    });

    it('lets the Overview open the manual article editor on Articles', async () => {
        renderAt('/projects/p1?tab=overview');

        await userEvent.click(await screen.findByRole('button', {name: 'add article'}));

        expect(screen.getByTestId('where').textContent).toContain('tab=articles');
        expect(screen.getByTestId('where').textContent).toContain('articleEditor=add');
    });
});
```

Extend `frontend/lib/query-keys/screening.test.ts` with:

```ts
describe('screeningKeys.overview', () => {
  it('sits under the project prefix, so every screening write refreshes it', async () => {
    expect(screeningKeys.overview('p')).toEqual(['screening', 'project', 'p', 'overview']);
    expect(partialMatchKey(screeningKeys.overview('p'), screeningKeys.project('p'))).toBe(true);
    const client = new QueryClient();
    client.setQueryData(screeningKeys.overview('p'), {ok: true});
    await invalidateScreening(client, 'p');
    expect(client.getQueryState(screeningKeys.overview('p'))?.isInvalidated).toBe(true);
  });
});
```

Sidebar tests: in `frontend/test/sidebar-screening-tabs.test.ts` and `frontend/test/sidebar-qa-tab.test.ts` replace each `expect(item?.comingSoon).not.toBe(true);` / `expect(qaItem?.comingSoon).not.toBe(true);` with `expect(item).not.toHaveProperty('comingSoon');` (`qaItem` in the QA file), and add to `sidebar-screening-tabs.test.ts`:

```ts
  it('Overview is a real tab, not a coming-soon placeholder', () => {
    const item = sidebarItems.find((i) => i.id === 'overview');
    expect(item).toBeDefined();
    expect(item).not.toHaveProperty('comingSoon');
  });
```

- [ ] **Step 2: Run the tests and see them fail**

Run: `cd "$WT" && npx vitest run frontend/components/overview/__tests__/OverviewTab.test.tsx frontend/test/pages/ProjectView.overview.test.tsx frontend/lib/query-keys/screening.test.ts frontend/test/sidebar-screening-tabs.test.ts`
Expected: module-not-found for the Overview files; `screeningKeys.overview` undefined; the sidebar `not.toHaveProperty('comingSoon')` fails for `overview` (the field is still set).

- [ ] **Step 3: Implement the data layer.**

`frontend/lib/query-keys/screening.ts`: add inside `screeningKeys`, after `prisma`:

```ts
  /** The Overview projection: under `project`, so every screening write refreshes it. */
  overview: (projectId: string) => [...screeningKeys.project(projectId), 'overview'] as const,
```

`frontend/services/projectOverviewService.ts`:

```ts
/** The project Overview read (roadmap spec 5.7). Typed client, `ErrorResult`, no toasts. */
import {apiClient} from '@/integrations/api/client';
import {toResult, type ErrorResult} from '@/lib/error-utils';
import type {components} from '@/types/api/schema';

export type ProjectOverviewRead = components['schemas']['ProjectOverviewRead'];

/** Stage cards and the caller's next action. 403 for a non-member. */
export function fetchProjectOverview(projectId: string): Promise<ErrorResult<ProjectOverviewRead>> {
  return toResult(
    () => apiClient<ProjectOverviewRead>(`/api/v1/projects/${encodeURIComponent(projectId)}/overview`),
    'projectOverviewService.fetchProjectOverview',
  );
}
```

`frontend/hooks/project/useProjectOverview.ts`:

```ts
import {useQuery} from '@tanstack/react-query';

import {screeningKeys} from '@/lib/query-keys/screening';
import {fetchProjectOverview, type ProjectOverviewRead} from '@/services/projectOverviewService';

/**
 * The Overview projection. Always refetched on mount: extraction publication and a PDF
 * attachment never invalidate screening keys, and a co-reviewer's decision never reaches this cache.
 */
export function useProjectOverview(projectId: string) {
  return useQuery<ProjectOverviewRead, Error>({
    queryKey: screeningKeys.overview(projectId),
    enabled: Boolean(projectId),
    refetchOnMount: 'always',
    queryFn: async () => {
      const result = await fetchProjectOverview(projectId);
      if (!result.ok) throw result.error;
      return result.data;
    },
  });
}
```

- [ ] **Step 4: Implement copy.** Create `frontend/lib/copy/overview.ts` and register it in `frontend/lib/copy/index.ts` (`import {overview} from './overview';` and `overview,` in `copy`):

```ts
/** Copy for the project Overview tab (roadmap spec 5.7). */
export const overview = {
  title: 'Overview',
  loading: 'Loading the overview',
  errorTitle: 'Could not load the overview',
  errorBody: 'The project summary could not be read.',
  forbiddenTitle: 'No access',
  forbiddenBody: 'You do not have access to this project.',
  nextStepTitle: 'Next step',
  nothingToDo: 'Nothing needs your attention right now.',
  viewerNote: 'You have view-only access to this project.',
  newProjectTitle: 'No references yet',
  newProjectBody: 'Import references, add one by hand, or plan your eligibility criteria first.',
  newProjectViewerBody: 'References appear here once a team member adds them.',
  actionImportReferences: 'Import references',
  actionPlanEligibility: 'Plan eligibility criteria',
  actionSetUpScreening: 'Set up screening',
  actionEnrollReferences: 'Enroll references in screening',
  actionScreenTitleAbstract: 'Screen titles and abstracts',
  actionScreenFullText: 'Screen full texts',
  actionResolveConflicts: 'Resolve conflicts',
  actionSendToFullText: 'Send to full text',
  actionAttachMissingPdfs: 'Attach missing PDFs',
  actionSetUpExtraction: 'Set up data extraction',
  actionOpenIncluded: 'Open included reports',
} as const;
```

In `frontend/lib/copy/layout.ts` delete the `comingSoonBody` line (keep `comingSoonTitle`).

- [ ] **Step 5: Implement the components.**

`frontend/components/overview/OverviewNextAction.tsx` (the label map is the ONE consumer of the action keys: a literal table, as the copy gate requires):

```tsx
/** The single primary next action of the Overview, rendered from the server's `label_key` and `href`. */
import {Link} from 'react-router';

import {Button} from '@/components/ui/button';
import {t} from '@/lib/copy';
import type {ProjectOverviewRead} from '@/services/projectOverviewService';

type NextAction = NonNullable<ProjectOverviewRead['next_action']>;

const LABEL = {
  import_references: 'actionImportReferences',
  plan_eligibility: 'actionPlanEligibility',
  set_up_screening: 'actionSetUpScreening',
  enroll_references: 'actionEnrollReferences',
  screen_title_abstract: 'actionScreenTitleAbstract',
  screen_full_text: 'actionScreenFullText',
  resolve_conflicts: 'actionResolveConflicts',
  send_to_full_text: 'actionSendToFullText',
  attach_missing_pdfs: 'actionAttachMissingPdfs',
  set_up_extraction: 'actionSetUpExtraction',
  open_included_reports: 'actionOpenIncluded',
} as const satisfies Record<NextAction['label_key'], string>;

export function OverviewNextAction({action}: {action: NextAction | null}) {
  return (
    <section aria-labelledby="overview-next-step" className="flex flex-col gap-2">
      <h3 id="overview-next-step" className="text-xs font-medium text-muted-foreground">
        {t('overview', 'nextStepTitle')}
      </h3>
      {action === null ? (
        <p className="text-[13px] text-foreground">{t('overview', 'nothingToDo')}</p>
      ) : (
        <Button asChild size="default" className="w-fit">
          <Link to={{search: action.href}}>{t('overview', LABEL[action.label_key])}</Link>
        </Button>
      )}
    </section>
  );
}
```

`frontend/components/overview/OverviewNewProject.tsx`:

```tsx
/** A project with no references: the same three entry actions as the Articles empty state. */
import type {ImportMethod} from '@/components/articles/ImportMenu';
import {ProjectEntryActions} from '@/components/articles/ProjectEntryActions';
import {useImportSelect} from '@/hooks/articles/useImportSelect';
import {t} from '@/lib/copy';

interface OverviewNewProjectProps {
  projectId: string;
  /** A viewer sees the explanation only. */
  canAct: boolean;
  onOpenImport: (method: ImportMethod) => void;
  onOpenAddArticle: () => void;
}

export function OverviewNewProject({projectId, canAct, onOpenImport, onOpenAddArticle}: OverviewNewProjectProps) {
  const selectImport = useImportSelect(onOpenImport);
  return (
    <section className="flex flex-col items-center gap-4 rounded-lg border border-dashed border-border/40 bg-muted/10 px-4 py-16 text-center">
      <h3 className="text-base font-medium text-foreground">{t('overview', 'newProjectTitle')}</h3>
      <p className="max-w-sm text-[13px] text-muted-foreground">
        {t('overview', canAct ? 'newProjectBody' : 'newProjectViewerBody')}
      </p>
      {canAct && (
        <ProjectEntryActions projectId={projectId} onSelectImport={selectImport} onOpenAddArticle={onOpenAddArticle}/>
      )}
    </section>
  );
}
```

`frontend/components/overview/OverviewTab.tsx`:

```tsx
/**
 * The project Overview: what to do next here, for the caller's role. One projection
 * (`useProjectOverview`) feeds every card and the single next action; it fails or
 * succeeds whole. Hooks sit above every early return.
 */
import type {ImportMethod} from '@/components/articles/ImportMenu';
import {ErrorState} from '@/components/patterns/ErrorState';
import {Skeleton} from '@/components/ui/skeleton';
import {useProjectOverview} from '@/hooks/project/useProjectOverview';
import {t} from '@/lib/copy';

import {OverviewNewProject} from './OverviewNewProject';
import {OverviewNextAction} from './OverviewNextAction';

interface OverviewTabProps {
  projectId: string;
  onOpenImport: (method: ImportMethod) => void;
  onOpenAddArticle: () => void;
}

function OverviewSkeleton() {
  return (
    <section data-testid="overview-loading" aria-busy="true" aria-label={t('overview', 'loading')} className="mx-auto flex max-w-4xl flex-col gap-4 px-6 py-8">
      <Skeleton className="h-6 w-40"/>
      <Skeleton className="h-9 w-56"/>
      <Skeleton className="h-24 w-full"/>
    </section>
  );
}

export function OverviewTab({projectId, onOpenImport, onOpenAddArticle}: OverviewTabProps) {
  const overview = useProjectOverview(projectId);
  const data = overview.data;
  if (data === undefined) {
    if (!overview.isError) return <OverviewSkeleton/>;
    const status = (overview.error as {status?: number}).status;
    return status === 403 || status === 404 ? (
      <ErrorState title={t('overview', 'forbiddenTitle')} message={t('overview', 'forbiddenBody')}/>
    ) : (
      <ErrorState
        title={t('overview', 'errorTitle')}
        message={t('overview', 'errorBody')}
        onRetry={() => void overview.refetch()}
      />
    );
  }

  const isViewer = !data.can_manage && !data.can_review && !data.can_arbitrate;
  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-6 px-6 py-8">
      <h2 className="text-[15px] font-medium text-foreground">{t('overview', 'title')}</h2>
      {data.references.total === 0 ? (
        <OverviewNewProject
          projectId={projectId}
          canAct={!isViewer}
          onOpenImport={onOpenImport}
          onOpenAddArticle={onOpenAddArticle}
        />
      ) : isViewer ? (
        <p className="text-[13px] text-muted-foreground">{t('overview', 'viewerNote')}</p>
      ) : (
        <OverviewNextAction action={data.next_action}/>
      )}
    </div>
  );
}
```

Mount in `frontend/pages/ProjectView.tsx`: replace the `case 'overview':` body with

```tsx
      case 'overview':
        return (
            <OverviewTab
                projectId={projectId || ''}
                onOpenImport={setImportDialog}
                onOpenAddArticle={openArticleEditorAdd}
            />
        );
```

and swap the imports: remove `import {LayoutDashboard} from "lucide-react";` and `import {ComingSoonPanel} from "@/components/layout/ComingSoonPanel";`, add `import {OverviewTab} from "@/components/overview/OverviewTab";`. In `sidebarConfig.ts` delete the `comingSoon?: boolean;` field with its doc comment and `, comingSoon: true` from the `overview` item. Delete `frontend/components/layout/ComingSoonPanel.tsx`. Then `grep -rn "ComingSoonPanel\|comingSoonBody\|comingSoon:" frontend` must find nothing (`comingSoonTitle` in `UserMenu` and `profileUploadComingSoon` are different keys and stay).

- [ ] **Step 6: Verify**

Run: `cd "$WT" && npx vitest run frontend/components/overview/__tests__/OverviewTab.test.tsx frontend/test/pages frontend/lib/query-keys/screening.test.ts frontend/test/sidebar-screening-tabs.test.ts frontend/test/sidebar-qa-tab.test.ts frontend/components/layout/sidebarConfig.test.ts frontend/test/appShell.routes.test.tsx frontend/test/projectSectionNav.test.tsx`
Expected: all pass (OverviewTab: 4 + 4 + 11 + 3 = 22 tests; the other ProjectView suites unchanged).
Run: `npm run typecheck && npm run lint && npx knip --no-tag-hints && npx knip --production --no-tag-hints && python3 scripts/fitness/check_copy_keys.py && python3 scripts/fitness/check_react_query_keys.py && python3 scripts/fitness/check_frontend_data_path.py`
Expected: all exit 0 (copy-key baseline unchanged or smaller; `comingSoonBody` is gone). Then `npx vitest run` over the whole `frontend/test` and `frontend/components` trees once (`npm run test:run`) → no new failures.

- [ ] **Step 7: Commit**

```bash
git -C "$WT" add frontend/services/projectOverviewService.ts frontend/hooks/project/useProjectOverview.ts frontend/components/overview frontend/lib/copy/overview.ts frontend/lib/copy/index.ts frontend/lib/copy/layout.ts frontend/lib/query-keys/screening.ts frontend/lib/query-keys/screening.test.ts frontend/pages/ProjectView.tsx frontend/components/layout/sidebarConfig.ts frontend/test/helpers/overviewFixtures.ts frontend/test/pages/ProjectView.overview.test.tsx frontend/test/sidebar-screening-tabs.test.ts frontend/test/sidebar-qa-tab.test.ts
git -C "$WT" rm frontend/components/layout/ComingSoonPanel.tsx
git -C "$WT" commit -m "feat(overview): Overview tab shell with the role-aware next action

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 6: Stage cards — personal and team in separate labelled groups

seat: frontend. Depends on: Task 5. Overlaps: `frontend/lib/copy/overview.ts` (appends keys), `frontend/components/overview/OverviewTab.tsx` (mounts the cards).

**Files:**
- Create: `frontend/components/overview/OverviewCards.tsx`, `frontend/components/overview/OverviewPhaseGroups.tsx`
- Modify: `frontend/components/overview/OverviewTab.tsx`, `frontend/lib/copy/overview.ts`
- Test: create `frontend/components/overview/__tests__/OverviewCards.test.tsx`; extend `OverviewTab.test.tsx` with one test

- [ ] **Step 1: Write the failing tests**

`frontend/components/overview/__tests__/OverviewCards.test.tsx`:

```tsx
/**
 * OverviewCards: the stage cards. Personal work and team progress sit in separate labelled
 * groups and no figure is a sum of the two; a conflict shows only to a caller who may resolve it.
 */
import {render, screen, within} from '@testing-library/react';
import {describe, expect, it} from 'vitest';

import {OverviewCards} from '@/components/overview/OverviewCards';
import type {ProjectOverviewRead} from '@/services/projectOverviewService';
import {overviewFixture, phaseFixture} from '@/test/helpers/overviewFixtures';

function renderCards(over: Partial<ProjectOverviewRead> = {}) {
  return render(<OverviewCards data={overviewFixture(over)}/>);
}

const numbers = (element: HTMLElement) => (element.textContent ?? '').match(/\d+/g) ?? [];

const TA_AND_FT: Partial<ProjectOverviewRead> = {
  screening: {
    configured: true,
    not_enrolled: 0,
    title_abstract: phaseFixture({team: {enrolled: 9, decided: 5}, personal: {to_screen: 2, conflicts_for_you: null}}),
  },
  full_text: {
    enabled: true,
    awaiting_send: 0,
    missing_pdfs: 0,
    progress: phaseFixture({team: {enrolled: 8, decided: 6}, personal: {to_screen: 3, conflicts_for_you: null}}),
  },
};

describe('OverviewCards screening', () => {
  it('puts personal work and team progress in separate labelled groups', () => {
    renderCards(TA_AND_FT);

    const mine = screen.getByRole('group', {name: 'Title and abstract: your work'});
    const team = screen.getByRole('group', {name: 'Title and abstract: team progress'});

    expect(within(mine).getByText('2 to screen')).toBeInTheDocument();
    expect(within(team).getByText('5 of 9 decided')).toBeInTheDocument();
    expect(within(mine).queryByText(/decided/)).toBeNull();
    expect(within(team).queryByText(/to screen/)).toBeNull();
  });

  it('shows no summed figure: each group carries only its own numbers', () => {
    renderCards(TA_AND_FT);

    expect(numbers(screen.getByRole('group', {name: 'Title and abstract: your work'}))).toEqual(['2']);
    expect(numbers(screen.getByRole('group', {name: 'Title and abstract: team progress'}))).toEqual(['5', '9']);
    expect(numbers(screen.getByRole('group', {name: 'Full text: your work'}))).toEqual(['3']);
    expect(numbers(screen.getByRole('group', {name: 'Full text: team progress'}))).toEqual(['6', '8']);
  });

  it('shows conflicts only to a caller who may resolve them, and only when there are some', () => {
    const withConflicts = phaseFixture({personal: {to_screen: 0, conflicts_for_you: 2}});
    const {rerender} = renderCards({screen_placeholder: undefined} as never);
    rerender(
      <OverviewCards
        data={overviewFixture({
          screening: {configured: true, not_enrolled: 0, title_abstract: withConflicts},
        })}
      />,
    );
    expect(within(screen.getByRole('group', {name: 'Title and abstract: your work'})).getByText('2 conflicts to resolve')).toBeInTheDocument();

    rerender(
      <OverviewCards
        data={overviewFixture({
          screening: {
            configured: true,
            not_enrolled: 0,
            title_abstract: phaseFixture({personal: {to_screen: 1, conflicts_for_you: null}}),
          },
        })}
      />,
    );
    expect(screen.queryByText(/conflict/i)).toBeNull();

    rerender(
      <OverviewCards
        data={overviewFixture({
          screening: {
            configured: true,
            not_enrolled: 0,
            title_abstract: phaseFixture({personal: {to_screen: 1, conflicts_for_you: 0}}),
          },
        })}
      />,
    );
    expect(screen.queryByText(/conflict/i)).toBeNull();
  });

  it('gives a viewer the team group only', () => {
    renderCards({
      can_manage: false,
      can_review: false,
      can_arbitrate: false,
      screening: {configured: true, not_enrolled: 0, title_abstract: phaseFixture({personal: null})},
      full_text: {enabled: true, awaiting_send: 0, missing_pdfs: 0, progress: phaseFixture({personal: null})},
    });

    expect(screen.getByRole('group', {name: 'Title and abstract: team progress'})).toBeInTheDocument();
    expect(screen.queryByRole('group', {name: /your work/})).toBeNull();
  });

  it('says screening is not set up, and lists unenrolled references when there are some', () => {
    renderCards({screening: {configured: false, not_enrolled: 40, title_abstract: null}});

    expect(screen.getByText('Screening is not set up yet.')).toBeInTheDocument();
    expect(screen.queryByRole('group', {name: /Title and abstract/})).toBeNull();
  });

  it('counts references not yet enrolled', () => {
    renderCards({screening: {configured: true, not_enrolled: 7, title_abstract: phaseFixture()}});

    expect(screen.getByText('7 references not enrolled yet')).toBeInTheDocument();
  });
});

describe('OverviewCards full text', () => {
  it('says full text is off', () => {
    renderCards({full_text: {enabled: false, awaiting_send: 0, missing_pdfs: null, progress: null}});

    expect(screen.getByText('Full-text screening is off.')).toBeInTheDocument();
    expect(screen.queryByText(/missing PDF/i)).toBeNull();
  });

  it('shows reports awaiting full text and missing PDFs', () => {
    renderCards({full_text: {enabled: true, awaiting_send: 4, missing_pdfs: 3, progress: phaseFixture()}});

    expect(screen.getByText('4 reports awaiting full text')).toBeInTheDocument();
    expect(screen.getByText('3 missing PDFs')).toBeInTheDocument();
  });

  it('says no PDFs are missing at zero', () => {
    renderCards({full_text: {enabled: true, awaiting_send: 0, missing_pdfs: 0, progress: phaseFixture()}});

    expect(screen.getByText('No PDFs are missing')).toBeInTheDocument();
  });
});

describe('OverviewCards protocol, references and review stages', () => {
  it('summarises the protocol and the references', () => {
    renderCards();

    expect(screen.getByText('2 inclusion criteria')).toBeInTheDocument();
    expect(screen.getByText('2 exclusion reasons')).toBeInTheDocument();
    expect(screen.getByText('3 of 12 registration fields missing')).toBeInTheDocument();
    expect(screen.getByText('40 references')).toBeInTheDocument();
    expect(screen.getByText('4 removed as duplicates')).toBeInTheDocument();
  });

  it('asks for eligibility criteria when the protocol has none', () => {
    renderCards({protocol: {inclusion_criteria: 0, exclusion_reasons: 0, registration_missing: 12, registration_total: 12}});

    expect(screen.getByText('No eligibility criteria yet')).toBeInTheDocument();
  });

  it('shows the included reports and the published ones for extraction and quality', () => {
    renderCards();

    const extraction = screen.getByRole('region', {name: 'Data extraction'});
    expect(within(extraction).getByText('12 included reports')).toBeInTheDocument();
    expect(within(extraction).getByText('4 published')).toBeInTheDocument();
    const quality = screen.getByRole('region', {name: 'Quality assessment'});
    expect(within(quality).getByText('No template yet')).toBeInTheDocument();
  });

  it('says no report is included yet', () => {
    renderCards({extraction: {active_templates: 1, in_scope: 0, published: 0}});

    expect(within(screen.getByRole('region', {name: 'Data extraction'})).getByText('No included reports yet')).toBeInTheDocument();
  });

  it('has no link or button: the cards are read-only', () => {
    renderCards();

    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });
});
```

(The `conflicts` test above contains a stray first `renderCards({screen_placeholder…})` line: write it cleanly as `const {rerender} = render(<OverviewCards data={overviewFixture({screening: {…withConflicts}})}/>);` and drop the cast, then the two rerenders. Keep the three assertions.)

Add to `OverviewTab.test.tsx` (inside `describe('OverviewTab next action', …)`):

```tsx
  it('renders the stage cards under the next action', async () => {
    serve();
    renderTab();

    expect(await screen.findByRole('region', {name: 'Data extraction'})).toBeInTheDocument();
    expect(screen.getByRole('region', {name: 'Screening'})).toBeInTheDocument();
    expect(screen.getByRole('region', {name: 'Protocol'})).toBeInTheDocument();
  });
```

and change its "renders the single primary action" test's `expect(screen.getAllByRole('link')).toHaveLength(1)` stays valid (cards are link-free).

- [ ] **Step 2: Run the tests and see them fail**

Run: `cd "$WT" && npx vitest run frontend/components/overview/__tests__/OverviewCards.test.tsx`
Expected: module not found (`OverviewCards`).

- [ ] **Step 3: Append the copy keys** to `frontend/lib/copy/overview.ts` (these are first read by the cards):

```ts
  cardProtocol: 'Protocol',
  cardReferences: 'References',
  cardScreening: 'Screening',
  cardFullText: 'Full text',
  cardExtraction: 'Data extraction',
  cardQuality: 'Quality assessment',
  inclusionCriteria: '{{n}} inclusion criteria',
  exclusionReasons: '{{n}} exclusion reasons',
  noEligibility: 'No eligibility criteria yet',
  registrationMissing: '{{missing}} of {{total}} registration fields missing',
  registrationComplete: 'Registration fields complete',
  referencesTotal: '{{n}} references',
  referencesRemoved: '{{n}} removed as duplicates',
  screeningOff: 'Screening is not set up yet.',
  notEnrolled: '{{n}} references not enrolled yet',
  phaseTitleAbstract: 'Title and abstract',
  phaseFullText: 'Full text',
  groupYourWork: '{{phase}}: your work',
  groupTeam: '{{phase}}: team progress',
  toScreen: '{{n}} to screen',
  conflictsToResolve: '{{n}} conflicts to resolve',
  teamDecided: '{{decided}} of {{enrolled}} decided',
  fullTextOff: 'Full-text screening is off.',
  awaitingFullText: '{{n}} reports awaiting full text',
  missingPdfs: '{{n}} missing PDFs',
  noMissingPdfs: 'No PDFs are missing',
  includedReports: '{{n}} included reports',
  noIncludedReports: 'No included reports yet',
  publishedReports: '{{n}} published',
  noTemplate: 'No template yet',
```

(Each is read by `OverviewCards`/`OverviewPhaseGroups` below: if the implementation renders no text for a key, delete the key: `check_copy_keys.py` fails on dead keys.)

- [ ] **Step 4: Implement the components.**

`frontend/components/overview/OverviewPhaseGroups.tsx`:

```tsx
/**
 * One screening phase as two separate labelled groups: the caller's own work and the team's
 * progress. Never summed: each group prints only its own figures.
 */
import {t} from '@/lib/copy';
import type {ProjectOverviewRead} from '@/services/projectOverviewService';

type Phase = NonNullable<ProjectOverviewRead['screening']['title_abstract']>;

const fill = (template: string, values: Record<string, string | number>) =>
  Object.entries(values).reduce((text, [key, value]) => text.replace(`{{${key}}}`, String(value)), template);

export function OverviewPhaseGroups({phaseLabel, phase}: {phaseLabel: string; phase: Phase}) {
  const {team, personal} = phase;
  return (
    <div className="flex flex-col gap-3">
      {personal !== null && (
        <div role="group" aria-label={fill(t('overview', 'groupYourWork'), {phase: phaseLabel})} className="flex flex-col gap-1">
          <p className="text-[13px] text-foreground">{fill(t('overview', 'toScreen'), {n: personal.to_screen})}</p>
          {personal.conflicts_for_you !== null && personal.conflicts_for_you > 0 && (
            <p className="text-[13px] text-foreground">
              {fill(t('overview', 'conflictsToResolve'), {n: personal.conflicts_for_you})}
            </p>
          )}
        </div>
      )}
      <div role="group" aria-label={fill(t('overview', 'groupTeam'), {phase: phaseLabel})} className="flex flex-col gap-1">
        <p className="text-[13px] text-foreground">
          {fill(t('overview', 'teamDecided'), {decided: team.decided, enrolled: team.enrolled})}
        </p>
      </div>
    </div>
  );
}
```

`frontend/components/overview/OverviewCards.tsx` (a `Card` section helper with `<section aria-label>` so it is a `region`; each card is a read-only list of lines):

```tsx
/** The Overview's stage cards: read-only summaries; the single next action lives above them. */
import type {ReactNode} from 'react';

import {t} from '@/lib/copy';
import type {ProjectOverviewRead} from '@/services/projectOverviewService';

import {OverviewPhaseGroups} from './OverviewPhaseGroups';

const fill = (template: string, values: Record<string, string | number>) =>
  Object.entries(values).reduce((text, [key, value]) => text.replace(`{{${key}}}`, String(value)), template);

function Card({title, children}: {title: string; children: ReactNode}) {
  return (
    <section aria-label={title} className="flex flex-col gap-2 rounded-lg border border-border/40 p-4">
      <h3 className="text-xs font-medium text-muted-foreground">{title}</h3>
      {children}
    </section>
  );
}

const Line = ({children}: {children: ReactNode}) => <p className="text-[13px] text-foreground">{children}</p>;

function StageLines({stage}: {stage: ProjectOverviewRead['extraction']}) {
  return (
    <>
      <Line>
        {stage.in_scope === 0
          ? t('overview', 'noIncludedReports')
          : fill(t('overview', 'includedReports'), {n: stage.in_scope})}
      </Line>
      {stage.active_templates === 0 ? (
        <Line>{t('overview', 'noTemplate')}</Line>
      ) : (
        <Line>{fill(t('overview', 'publishedReports'), {n: stage.published})}</Line>
      )}
    </>
  );
}

export function OverviewCards({data}: {data: ProjectOverviewRead}) {
  const {protocol, references, screening, full_text: fullText} = data;
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <Card title={t('overview', 'cardProtocol')}>
        {protocol.inclusion_criteria === 0 ? (
          <Line>{t('overview', 'noEligibility')}</Line>
        ) : (
          <>
            <Line>{fill(t('overview', 'inclusionCriteria'), {n: protocol.inclusion_criteria})}</Line>
            <Line>{fill(t('overview', 'exclusionReasons'), {n: protocol.exclusion_reasons})}</Line>
          </>
        )}
        <Line>
          {protocol.registration_missing === 0
            ? t('overview', 'registrationComplete')
            : fill(t('overview', 'registrationMissing'), {
                missing: protocol.registration_missing,
                total: protocol.registration_total,
              })}
        </Line>
      </Card>
      <Card title={t('overview', 'cardReferences')}>
        <Line>{fill(t('overview', 'referencesTotal'), {n: references.total})}</Line>
        <Line>{fill(t('overview', 'referencesRemoved'), {n: references.removed_duplicates})}</Line>
      </Card>
      <Card title={t('overview', 'cardScreening')}>
        {screening.title_abstract === null ? (
          <Line>{t('overview', 'screeningOff')}</Line>
        ) : (
          <>
            <OverviewPhaseGroups phaseLabel={t('overview', 'phaseTitleAbstract')} phase={screening.title_abstract}/>
            {screening.not_enrolled > 0 && (
              <Line>{fill(t('overview', 'notEnrolled'), {n: screening.not_enrolled})}</Line>
            )}
          </>
        )}
      </Card>
      <Card title={t('overview', 'cardFullText')}>
        {fullText.progress === null ? (
          <Line>{t('overview', 'fullTextOff')}</Line>
        ) : (
          <>
            <OverviewPhaseGroups phaseLabel={t('overview', 'phaseFullText')} phase={fullText.progress}/>
            {fullText.awaiting_send > 0 && (
              <Line>{fill(t('overview', 'awaitingFullText'), {n: fullText.awaiting_send})}</Line>
            )}
            <Line>
              {fullText.missing_pdfs
                ? fill(t('overview', 'missingPdfs'), {n: fullText.missing_pdfs})
                : t('overview', 'noMissingPdfs')}
            </Line>
          </>
        )}
      </Card>
      <Card title={t('overview', 'cardExtraction')}>
        <StageLines stage={data.extraction}/>
      </Card>
      <Card title={t('overview', 'cardQuality')}>
        <StageLines stage={data.quality}/>
      </Card>
    </div>
  );
}
```

(`cardFullText` and `phaseFullText` are both 'Full text': that is one string twice; keep both keys only if both are read, otherwise reuse one. The "Full text: your work" group name comes from `phaseFullText`; the card region name "Full text" from `cardFullText`.)

Mount: in `OverviewTab.tsx` render `<OverviewCards data={data}/>` after the new-project / viewer / next-action block, in the non-new-project branch only (a project with no references has no figures worth showing):

```tsx
      {data.references.total > 0 && <OverviewCards data={data}/>}
```

with `import {OverviewCards} from './OverviewCards';`. Wrap the existing ternary and this line in one fragment inside the container `div`.

- [ ] **Step 5: Verify**

Run: `cd "$WT" && npx vitest run frontend/components/overview frontend/test/pages`
Expected: all pass (OverviewCards 16 tests, OverviewTab 23).
Run: `npm run typecheck && npm run lint && npx knip --no-tag-hints && npx knip --production --no-tag-hints && python3 scripts/fitness/check_copy_keys.py && python3 scripts/fitness/check_ui_primitives.py && python3 scripts/fitness/check_button_scale.py`
Expected: all exit 0 (every `overview` key is read; none is dead).

- [ ] **Step 6: Commit**

```bash
git -C "$WT" add frontend/components/overview frontend/lib/copy/overview.ts
git -C "$WT" commit -m "feat(overview): stage cards with personal and team progress kept apart

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 7: E2E flow, docs and final gates

seat: frontend. Depends on: Tasks 1 to 6. Overlaps: `frontend/e2e/flows/projects.e2e.ts` (appends one test).

**Files:**
- Modify: `frontend/e2e/flows/projects.e2e.ts`
- Docs: none beyond the `backend/AGENTS.md` sentence of Task 3 (no new env var, route family or operational procedure; `docs/ROADMAP.md` already lists the roadmap from `routing`)

- [ ] **Step 1: Add the E2E test** at the end of the `test.describe("Projects navigation flows", …)` block in `frontend/e2e/flows/projects.e2e.ts`. It creates its OWN project (nothing another file uses is reset; `projects.e2e.ts` runs in the `local-ui` project with other files in parallel):

```ts
  test("a new project's Overview offers the entry actions and no placeholder", async ({ page }) => {
    const required = missingEnvKeys(["E2E_USER_EMAIL", "E2E_USER_PASSWORD"]);
    test.skip(required.length > 0, `Missing required env: ${required.join(", ")}`);

    await loginViaUi(page);
    await page.getByRole("button", { name: "New Project" }).first().click();
    await page.getByPlaceholder(/Systematic Review on Type 2 Diabetes/).fill(`E2E overview ${Date.now()}`);
    await page.getByRole("button", { name: "Create Project" }).click();
    await expect(page).toHaveURL(/\/projects\/[0-9a-f-]{36}$/);

    await page.getByTestId("app-shell").getByRole("button", { name: "Overview", exact: true }).click();
    await expect(page).toHaveURL(/tab=overview/);
    await expect(page.getByText("No references yet")).toBeVisible();
    await expect(page.getByText("Coming soon")).toHaveCount(0);
    // Asserted before the menu opens: an open Radix menu hides the rest of the page.
    await expect(page.getByRole("link", { name: "Plan eligibility first" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Add manually" })).toBeVisible();
    await page.getByRole("button", { name: "Import references", exact: true }).click();
    for (const name of ["PubMed IDs", "RIS file", "Zotero"]) {
      await expect(page.getByRole("menuitem", { name })).toBeVisible();
    }
  });
```

- [ ] **Step 2: Final gates** from `$WT` (all must pass; fix at the owning task's commit if not):

```bash
PATH="$PWD/backend/.venv/bin:$PATH" bash scripts/fitness/run_all.sh
backend/.venv/bin/python scripts/fitness/check_file_size.py
(cd backend && uv run pytest tests/unit/scripts -q)
(cd backend && uv run pytest tests/unit/test_project_overview_actions.py tests/unit/test_project_protocol_registration.py tests/unit/test_project_overview_endpoint_unit.py tests/integration/test_project_overview_service.py tests/integration/test_project_overview_endpoint.py -q -p no:randomly)
(cd backend && uv run python ../scripts/vulture_baseline.py --baseline .vulture_baseline --exec)
npm run typecheck && npm run lint && npx knip --no-tag-hints && npx knip --production --no-tag-hints
npm run test:run
python3 scripts/fitness/check_copy_keys.py
grep -rn "ComingSoonPanel\|comingSoonBody" frontend && echo "STILL REFERENCED" || echo "clean"
```

Expected: every command exits 0; the last prints `clean`. `git diff dev -- frontend/types/api/` equals the Task 3 commit only. With the dev stack running, `npx playwright test frontend/e2e/flows/projects.e2e.ts --project=local-ui` passes (the new test plus the four existing); without the stack, run `npx playwright test --list frontend/e2e/flows/projects.e2e.ts` and report the stack was unavailable.

- [ ] **Step 3: Commit**

```bash
git -C "$WT" add frontend/e2e/flows/projects.e2e.ts
git -C "$WT" commit -m "test(e2e): a new project's Overview offers the entry actions

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

## Acceptance map (spec §5.7 plus the inherited rules)

| Spec item | Test (file) |
|---|---|
| `GET /projects/{id}/overview` (member) returns stage cards from caller-visible data only | `test_cards_on_the_eight_report_project`, `test_figures_equal_the_records_list_statuses_for_every_role` (`test_project_overview_service.py`); `test_response_shape_is_pinned` (`test_project_overview_endpoint.py`) |
| Protocol card: eligibility present, registration fields missing count | `test_protocol_counts`, `test_twelve_fields_are_counted`, `test_blank_strings_and_blank_databases_count_as_missing` (`test_project_protocol_registration.py`); `summarises the protocol and the references`, `asks for eligibility criteria when the protocol has none` (`OverviewCards.test.tsx`) |
| References card: total, removed duplicates | `test_cards_on_the_eight_report_project`; `summarises the protocol and the references` |
| Screening card: configured, caller's `to_screen` per phase, team progress decided/enrolled | `test_cards_on_the_eight_report_project`, `test_personal_work_and_team_progress_are_separate_objects`, `test_an_unconfigured_project`; `puts personal work and team progress in separate labelled groups`, `says screening is not set up…` |
| No conflict count for a non-arbitrator | `test_a_reviewer_never_learns_that_a_conflict_exists` (endpoint), `test_a_reviewer_cannot_tell_a_conflict_from_a_pending_record` (service), `test_the_arbitrator_sees_only_the_conflicts_she_may_resolve`; `shows conflicts only to a caller who may resolve them, and only when there are some` |
| Full text card: missing PDFs | `test_missing_pdfs_counts_only_reports_without_a_main_file`, `test_full_text_off_leaves_title_abstract_includes_in_scope`; `shows reports awaiting full text and missing PDFs`, `says full text is off`, `says no PDFs are missing at zero` |
| Extraction and quality cards: scope count, published count | `test_published_counts_included_reports_with_a_finalized_run`; `shows the included reports and the published ones for extraction and quality`, `says no report is included yet` |
| One `next_action {label_key, href}` for the caller's role: manager, seated reviewer, viewer, unseated arbitrator | `test_four_roles_get_their_next_action`, `test_a_manager_of_a_new_project_is_sent_to_import_then_to_eligibility` (endpoint); the rule table (`test_project_overview_actions.py`: 10 manager steps, ordering, reviewer, arbitrator, viewer, personal-outranks-manager, href table) |
| A reviewer never learns that a conflict exists | the three tests named in the "No conflict count" row; conflict and pending are indistinguishable (`model_dump()` equality) |
| Overview tab renders the cards and the single primary next action | `renders the single primary action as a link built from the server href`, `labels %s as "%s"` (11 cases), `renders the stage cards under the next action` (`OverviewTab.test.tsx`) |
| `ComingSoonPanel`, `SidebarNavItem.comingSoon`, `comingSoonBody` deleted; `comingSoonTitle` stays | `Overview is a real tab, not a coming-soon placeholder` (`sidebar-screening-tabs.test.ts`), the two `not.toHaveProperty('comingSoon')` assertions, `renders the Overview for ?tab=overview and never the placeholder` (`ProjectView.overview.test.tsx`); knip (production and full) and the `grep` in Task 7 Step 2; `UserMenu` still compiles against `comingSoonTitle` (typecheck) |
| Personal work and team progress labelled separately and never summed | `puts personal work and team progress in separate labelled groups`, `shows no summed figure: each group carries only its own numbers` (`OverviewCards.test.tsx`); typed `personal`/`team` objects (`test_response_shape_is_pinned`) |
| One request per Overview load | `makes exactly one API request per load` (`OverviewTab.test.tsx`: the only `/api/v1/` request is `GET …/overview`) |
| States: loading skeleton | `shows a skeleton while the read is in flight, never an empty page` |
| States: error with retry | `shows the error with Try again, and the data after a retry` |
| States: new project (the three entry actions from §5.2) | `shows the three entry actions instead of a next-step block`, `opens the chosen import method`; shared component `ProjectEntryActions.test.tsx` (4 tests); E2E `a new project's Overview offers the entry actions and no placeholder` |
| States: viewer (cards without actions) | `gives a viewer no action and no button, only a note`, `shows a viewer of a new project text only`, `gives a viewer the team group only`, `has no link or button: the cards are read-only`; backend `test_a_viewer_reads_cards_without_personal_work` |
| States: non-member (existing not-found view) | `answers %s with a no-access message and no retry` (403, 404); backend `test_non_member_and_unknown_project_are_refused_alike` (403, no existence oracle); `ProjectView.states.test.tsx` (existing) for the project-level view |
| The read is one projection: fails or succeeds whole | `test_the_read_fails_whole`, `test_an_unknown_project_is_not_found` |
| Inherited: API types regenerated | Task 3 Step 4 + `apiSchemaDrift.test.ts`; `git diff` of `frontend/types/api/{openapi.json,schema.d.ts}` in the Task 3 commit |
| Inherited: copy keys | `check_copy_keys.py` in Tasks 4 to 7; `comingSoonBody` deleted |
| Inherited: dead code | knip (both) after every frontend task; vulture at the end of Task 3 and in Task 7 |
| Inherited: query keys | `screeningKeys.overview` test (`screening.test.ts`); no mutation in this slice (stated in Global Constraints) |
| Inherited: guards | no new predicate; `check_scope_guards.py` and `check_layered_arch.py` pass (Task 2 and Task 3 Verify); `backend/AGENTS.md` sentence (Task 3) |
| Inherited: new tables | not applicable (no migration; Ruling 1) |
| Inherited: E2E | `projects.e2e.ts` new test (Task 7); no existing flow clicks the Overview or reads "Coming soon" (grep in Task 5 Verify) |
| Inherited: MCP | no MCP module reads the new schemas; `tests/integration/mcp` run in Task 3 Verify |

## Assumptions about earlier slices

Reliance is minimal: no code symbol from `fulltext` or `external` is imported or called.

**From `fulltext` (URL contract and one definition only)**
- `?tab=screening&screeningTab=full_text&pdf=missing&status=all` is the full-text deep link (fulltext Task 3 and Panel amendment 1: `pdf=missing` with no `?status=` shows every row; the plan's E2E opens `…&pdf=missing&status=all`). `HREFS["attach_missing_pdfs"]` hard-codes that string and the unit test pins it; if `fulltext` renamed the parameter, one table line changes.
- "Missing PDFs counts every full-text row without a MAIN, Not retrieved ones included" (fulltext Ruling 11, `row.has_pdf`). This slice computes the same figure with its own one-query `count_full_text_without_main` built on `has_main_pdf` (already on `dev`), NOT on fulltext's `full_text_identity_rows`; the Overview figure and the Missing PDFs (n) shortcut agree because both read `has_main_pdf`. No fulltext backend symbol is used.
- `fulltext` adds no migration, so it does not move the Alembic head.

**From `external`**
- `article_scope_service.resolve_scope(db, project_id, "included")` keeps its signature and `ArticleScopeRead` keeps `ids`, `count`, `screening`, `awaiting_full_text` (external adds `external_selected` and resolves `scope=external`; the `ScopeUnavailableError` class and `SCOPE_UNAVAILABLE` code it deletes are not referenced here). The Overview does NOT request `external` and ignores `external_selected` (Ruling 2).
- `external` Task 8a may have shrunk `frontend/components/articles/ArticlesList.tsx`: Task 4 reads the baseline value on `dev` instead of assuming `1335`.
- `external` Panel amendment 9 appends its E2E as a trailing serial block inside `screening.ui.e2e.ts`; this slice touches only `projects.e2e.ts` and creates its own project.
- `external` moves the Alembic head to `0098_external_selections`; this slice has no migration and moves no head-pin.

**From slices already on `dev` (`routing`, `scope_api`, `entry`, `scope_ui`)**
- Backend: `article_scope_service.resolve_scope`; `screening_review_service.assignment_states` and `AssignmentSnapshot.seats`; `screening_outcome.caller_status`; `screening_settings.reviewer_count_of` and `screening_roles` (`ScreeningRoles.can_manage/can_review/can_arbitrate`); `screening_repository.live_assignments`, `has_main_pdf`, `count_project_articles`, `count_removed`; `project_read_service.template_summaries`; `current_run.CurrentRunResolver.current_by_article`; `project_ai_context.load_inclusion_criteria`/`load_exclusion_reasons`; `api/deps/security.require_project_scope`; `tests/integration/fixtures/review_scope.py` and the helpers listed in Global Constraints.
- Frontend: `screeningKeys.project` and `invalidateScreening`; `ImportMenu`/`ImportMethod` (`entry`); `useProjectMemberRole`; `ProjectView`'s `importDialog` state and `openArticleEditorAdd` (`entry`); `?tab=`/`?section=`/`?screeningTab=`/`?status=`/`?scope=` URL parameters owned by their screens (`routing` leaves unknown parameters alone); `ErrorState`, `Skeleton`; `test/mocks/server` (MSW); `createQueryWrapper`.
- Spec §5.7 depends on `scope-ui`, `fulltext` and `external` only through the hrefs above and `resolve_scope`.

## Risks

- **Blind leak through the projection.** Mitigation: every screening figure is `caller_status` counted; `conflicts_for_you` is `null` outside arbitration; a parity test compares the figures with the records list for four roles; a twin test shows a reviewer's payload is byte-identical for a conflict and a pending record.
- **Next-action rule disagreement.** The order in Ruling 5 is a product choice taken without an owner answer (as decisions 6 to 12 of the spec were); one table, one test per ordering.
- **Registration list.** The 12 fields (Ruling 7) are our reading of "registration fields"; confirm with the owner when approving.
- **Load.** One load runs `assignment_states` per phase plus again in `resolve_scope` plus a per-template `current_by_article`; acceptable at current project sizes (Ruling 14).
- **`published` meaning.** Read as "finalized run" (Ruling 2); if the owner meant "published template", the card changes to a template count (one field).

## Panel amendments (2026-12-20) — binding, they override the task text

Where a snippet and the tree disagree, the tree wins: re-read every helper and
recompute every count before asserting it. Every test has a full body.

1. **Task 1** — the HREFS test ends with
   `assert HREFS["enroll_references"] == HREFS["send_to_full_text"]` and
   `assert len(set(every)) == len(every) - 1`. Test counts quoted in later
   steps are indicative only; assert on "all passed", not on a number.
2. **Rule table** — `not_enrolled` must not count reports that are
   externally selected and never enrolled (PRISMA's
   `other_removed = total - enrolled - removed - externally_selected`,
   `prisma_service.py`), or `enroll_references` stays true forever on a
   project that uses the external scope. Read the figure from the existing
   screening config/PRISMA read instead of re-deriving it; add a test with an
   externally selected, never-enrolled report.
3. **Task 2** — the registration field list and its read rule go in a new
   small module (not `app/services/project_protocol.py`, which owns the
   revision bump). Add two pins: `missing_pdfs` equals the count of full-text
   records with `has_pdf` false for the manager (parity with
   `frontend/lib/screening/pdfFilter.ts` `missingPdfCount` over the records
   read), and `REGISTRATION_FIELDS ⊆ ProtocolMetadata.model_fields`.
4. **Task 3** — the handler is named `read_project_overview` (not
   `get_project_overview`, which is the MCP read in
   `project_read_service`). Non-member and unknown project both answer 403
   through `require_project_scope`, as every sibling member read does.
5. **Task 4** — `ArticlesList.tsx` is at 1303 lines and
   `check_button_scale.baseline` has `ArticlesList.tsx:6` (slice `external`
   already extracted the selection bar): re-read both before extracting
   `ProjectEntryActions`; the suite list also includes
   `frontend/test/ArticlesList.externalAction.test.tsx`. Baselines only
   shrink; the button-scale baseline is hand-edited for the moved lines only.
6. **Task 5** — `OverviewTab` uses `isReadOnly(roles)` from
   `frontend/lib/screening/records.ts`. Drop `reviewers_per_record` from the
   schema unless a card renders it.
7. **Task 6** — delete the stray
   `renderCards({screen_placeholder: undefined} as never)` line from the test.
8. **Ruling 9** gains the writer table: imports, article create/delete and
   file attach invalidate `screeningKeys.project` (which holds
   `screeningKeys.overview`); extraction/quality finalize, protocol,
   registration and template edits happen in other sections and rely on
   `refetchOnMount: 'always'`. **Ruling 14**: the read costs roughly 25-30
   small queries, no per-record N+1; acceptable for a landing read, noted in
   the PR body.
9. Before the PR: `backend/.venv/bin/python scripts/fitness/check_file_size.py`
   (no `--warn-only`) and `uv run pytest tests/unit/scripts -q`. E2E: every
   locator checked against the component and copy file; `exact: true` for
   short names; nothing asserted behind an open Radix overlay; the flow uses
   its own project.
