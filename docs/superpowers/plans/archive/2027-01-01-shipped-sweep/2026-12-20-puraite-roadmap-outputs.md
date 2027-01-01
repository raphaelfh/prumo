---
status: shipped
last_reviewed: 2026-12-21
owner: '@raphaelfh'
shipped_on: 2026-12-20
---

# Slice `outputs`: PRISMA diagram, quality summary, audit log and methods text: Implementation Plan

> **Archived: historical record, not the current state.** Shipped in #1116.

> **For agentic workers:** REQUIRED SUB-SKILL: use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task by task. Steps use checkbox (`- [ ]`) syntax for tracking. Each task names its seat (`backend` or `frontend`); a seat touches only its own side of the repo.

**Spec:** `docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-12-20-puraite-roadmap-design.md` section 5.10 (plan seams `outputs-diagram`, `outputs-quality`, `outputs-audit`, `outputs-methods`), with section 4 (navigation), section 2 (anti-goals) and decisions 10, 11 and 12.

**Goal:** Turn the existing PRISMA counts into a reportable set of outputs: an accessible PRISMA 2020 flow diagram (SVG and PNG export), a quality summary (domain by report matrix plus traffic-light plot for PROBAST, PROBAST+AI and QUADAS-2), a manager-only audit log with CSV/JSON export, and a copyable Methods paragraph built only from stored rows. Reporting is the relabelled `prisma` section; Quality gains a Summary subview.

**Architecture:** No migration. Every output is a read over tables that exist at alembic head `0100_related_publications`. The diagram reads the existing `GET /projects/{id}/prisma` (extended with two required fields); the quality summary calls the existing export layout resolver in consensus mode; the audit log is a paginated UNION over `agent_actions` and `ai_usage_ledger` through one typed serializer that cannot carry payloads; the methods facts call `prisma_counts` once so the paragraph and the diagram can never disagree. The frontend gets a `reporting` section registry entry with subviews Counts, Diagram, Methods and Audit log, and a `summary` subview in Quality. Hand-built SVG, no chart library.

**Tech Stack:** FastAPI + SQLAlchemy 2 async + Pydantic v2 (backend); React 18 + TypeScript + TanStack Query + MSW + Vitest + Playwright (frontend). Builds on dev after the unmerged slices `overview` (no migration), `ai_prescreen` (`0099_screening_ai`) and `studies` (`0100_related_publications`).

## Global Constraints

These bind every task. Task text does not repeat them; a task that breaks one is not done.

- **Worktree.** `WT=/Users/agent/claude-remote/Apps/prumo/.claude/worktrees/roadmap-outputs`, branch `claude/roadmap-outputs`. Run everything from `$WT`. Never push. One conventional commit per task, ending with `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`. A PR body (if one is ever written) ends with `🤖 Generated with [Claude Code](https://claude.com/claude-code)`.
- **Tooling.** Frontend tooling runs from the repo root (`npm run ...`, `npx vitest run <file>`), never `cd frontend && npm`. Backend lint: `cd "$WT/backend" && uv run ruff check --fix . && uv run ruff format .`. Backend tests: `cd "$WT/backend" && uv run pytest <files> -q -p no:randomly` against the shared local Supabase. Never `make db-fresh`, `reset-db` or `supabase db reset`.
- **Guards.** Member reads use `require_project_scope`; the audit log and its export use `require_project_manager`. The project scope is in every WHERE clause (never fetch by id then compare). No new guard and no second ownership predicate: the quality summary reuses `project_template_active_service.owned_template`.
- **Endpoints.** `responses=` is an inline dict literal with a literal `"description"` per code. Return type is `ApiResponse[...]`. Every new read model field is REQUIRED (no default), so every fixture that constructs a changed read model fails to compile until it is swept; each task lists the fixtures it sweeps.
- **API types.** After every schema change run `npm run generate:api-types` and commit `frontend/types/api/openapi.json` and `frontend/types/api/schema.d.ts` in the same commit.
- **Vulture.** The first production caller of every new symbol lands in the same task: `cd "$WT/backend" && uv run python ../scripts/vulture_baseline.py --baseline .vulture_baseline --exec`.
- **File-size ratchet.** `backend/.venv/bin/python scripts/fitness/check_file_size.py` (no `--warn-only`) and `cd "$WT/backend" && uv run pytest tests/unit/scripts -q` pass after every commit. Baselined files never grow: `extraction_export_service.py` (1599) is called, never edited; extract rather than grow.
- **Blind review.** Every new figure is derivable from what the same role already reads. No pending count, no conflict count, no peer decision. A parity test per read proves two projects that differ only in pending versus conflict state return identical payloads. No AI verdict counts as a human decision.
- **Frontend.** Copy keys land in the task that first reads them (`python3 scripts/fitness/check_copy_keys.py`; its baseline only shrinks). Production knip is zero after every commit (`npx knip --no-tag-hints` and `npx knip --no-tag-hints --production`). MSW runs with `onUnhandledRequest: 'error'`: each task names the suites that gain a request. Services return `toResult(fn, label)` -> `ErrorResult` from `@/lib/error-utils`. Query keys come from key factories with named invalidations (no literal `queryKey` arrays: `check_react_query_keys.py`). React Compiler rules: hooks above early returns, no `try/finally/throw` in component bodies, bind computed keys to a `const`, destructure `*Ref` props. Icon-only controls use `IconButton`. Folded text is `sr-only`, never hidden. Baselines only shrink.
- **Tests.** Full bodies with real helper signatures. Playwright: `exact: true`, Radix roles, nothing asserted behind an open overlay, no Celery worker in CI, new flows are a trailing serial block in an existing flow file, downloads via `page.waitForEvent('download')` (precedent `frontend/e2e/flows/template-portable.ui.e2e.ts`) or the API request context.
- **Language.** English only. New words go to `.github/cspell-words.txt`.
- **Fitness.** Before the last commit: `PATH="$PWD/backend/.venv/bin:$PATH" bash scripts/fitness/run_all.sh`.

## Rulings

- **Ruling: no migration.** Every output reads existing tables (`articles`, `screening_*`, `agent_actions`, `ai_usage_ledger`, `personal_access_tokens`, project settings, extraction runs) — a migration would add a second source of truth for facts already stored — cost if wrong: a late `0101_<short>` (down_revision `0100_related_publications`) plus a roundtrip-pin update; none of the twelve tasks would change.
- **Ruling: `screened_decided` is computed from the same decided-state set that feeds `excluded` and `sought_for_retrieval`, and `screened - screened_decided` is never exposed on its own** — a reviewer already reads `screened`, `excluded` and `sought_for_retrieval`, so the difference (pending plus conflict, merged) is already derivable and a parity test proves pending and conflict are indistinguishable — cost if wrong: a blind-review leak; the field is one removable line.
- **Ruling: arithmetic invariants are asserted server-side into a required `invariant_violations: list[str]` and the diagram is replaced by a visible warning when it is non-empty** — a wrong figure in a publication is worse than no figure, and the client must not re-derive arithmetic — cost if wrong: a false positive hides a correct diagram, so the invariant set is deliberately conservative (only identities the service already guarantees) and every violation names the identity.
- **Ruling: `studies_included` and `studies_reconciled_at` belong to the `studies` slice; this slice only renders them** (`null` renders "Not verified") — one owner per field; redefining them would fork the contract — cost if wrong: a trivial rename at render sites.
- **Ruling: external selection is a separate side box "Selected outside prumo" with "Screened before selection: Not recorded", never added to `studies_included`** — consistent with the `studies` ruling that `studies_included` counts the INCLUDED set only, and prumo has no screening record for those reports — cost if wrong: one box moves in `flow.ts`.
- **Ruling: the diagram is a fixed-palette figure on a white card (`role="img"` with `<title>`/`<desc>` plus a text alternative list), not theme-colored** — an exported SVG or PNG must look identical in light and dark mode and in a manuscript — cost if wrong: a palette constant.
- **Ruling: PNG export rasterizes the exported SVG string through an `Image` and a 2x canvas** — no dependency, one source of truth for both formats — cost if wrong: swap `rasterize` in `exportFigure.ts`.
- **Ruling: the server returns a per-cell `tone` (`high|unclear|low|none`) and the client stops mirroring judgment vocabulary** — spec requires removing the hand-mirrored `JUDGMENT_LABELS` dependency for this view; an unknown label maps to `unclear` (never silently green) — cost if wrong: a mapping table in `appraisal_summary.py`.
- **Ruling: the quality summary is consensus-only (finalized runs) and reports only an aggregate `not_finalized` count** — it reuses `resolve_layout(mode=CONSENSUS)` so it can never disagree with the Excel/CSV export, and a per-stage breakdown could reveal peer progress — cost if wrong: add a count field.
- **Ruling: the traffic light is offered only when the template's `instrument` is `probast`, `probast_ai` or `quadas2`; any other instrument returns `status: "unsupported_instrument"` with the table still absent** — decision 11 — cost if wrong: extend the tuple.
- **Ruling: "via Claude" is the personal access token's name; the actor is the profile name (`profile_names`)** — the token name is what the member typed when connecting the client, the ledger has no richer label — cost if wrong: label wording only.
- **Ruling: audit pagination is offset (limit 1..100, default 50), ordered `(created_at desc, id desc)`; export is capped at 50,000 rows with an `X-Audit-Truncated` header** — a stable order makes offset pages consistent; unbounded export is a memory risk — cost if wrong: raise the cap.
- **Ruling: the Methods paragraph's AI sentence is the `ai_prescreen` slice's `buildAiUseStatement`, not a second wording** — one sentence, one owner; "No AI pre-screening is recorded." when it returns `null` — cost if wrong: a one-line change.
- **Ruling: `?tab=prisma` stays the section id and the `R` shortcut; the default subview is `counts` so the existing heading "PRISMA counts" and every e2e path keep working** — decision 12 — cost if wrong: none for users, one default in `sectionViews.ts`.

## Task map

| # | Seat | Seam | Task |
|---|------|------|------|
| 1 | backend | outputs-diagram | PRISMA `screened_decided` and server-side invariants |
| 2 | backend | outputs-quality | Quality summary service and endpoint |
| 3 | backend | outputs-audit | Audit log read, serializer and guards |
| 4 | backend | outputs-audit | Audit export (CSV and JSON) |
| 5 | backend | outputs-methods | Methods facts service and endpoint |
| 6 | frontend | outputs-diagram | Reporting section, navigation relabel and tab shell |
| 7 | frontend | outputs-diagram | Flow model and `PrismaFlowDiagram` |
| 8 | frontend | outputs-diagram | SVG and PNG export |
| 9 | frontend | outputs-quality | Quality Summary subview |
| 10 | frontend | outputs-audit | Audit log view and export |
| 11 | frontend | outputs-methods | Methods view |
| 12 | frontend | all | End-to-end block and final gates |

Backend tasks 1 to 5 are independent of each other except that every one regenerates the API types, so land them in order and rebase `frontend/types/api/*` by regenerating, never by merging. Frontend tasks 6 to 11 need their backend task merged first (7 needs 1, 9 needs 2, 10 needs 3 and 4, 11 needs 5).

## Backend tasks

### Task 1: PRISMA `screened_decided` and server-side invariants

**seat:** backend. Seam `outputs-diagram`.

**Files:**
- Create: `backend/app/services/prisma_invariants.py`, `backend/tests/unit/test_prisma_invariants.py`
- Modify: `backend/app/services/prisma_service.py` (284 lines, stays small), `backend/app/schemas/prisma.py`
- Modify (fixture sweep, required fields): `backend/tests/unit/test_prisma_endpoint_unit.py`, `backend/tests/unit/test_prisma_screening_box.py` (the exact-field-set test), `backend/tests/integration/test_prisma_counts.py`
- Modify (frontend fixture sweep, compiler-enforced): `frontend/components/prisma/__tests__/PrismaCountsPanel.test.tsx` (`COUNTS`, `FT_ON`, `FT_OFF`), plus every fixture the `studies` and `ai_prescreen` slices added that constructs `PrismaCountsRead` (find them with `grep -rn "sought_for_retrieval" frontend --include=*.ts --include=*.tsx -l`)
- Regenerate: `frontend/types/api/openapi.json`, `frontend/types/api/schema.d.ts`

New required fields on `PrismaCountsRead`: `screened_decided: int` (title/abstract assignments with an outcome, beside `screened`) and `invariant_violations: list[str]`.

- [ ] **Step 1: Write the failing unit test**

```python
# backend/tests/unit/test_prisma_invariants.py
"""The PRISMA arithmetic identities, asserted server-side (spec 5.10)."""

from __future__ import annotations

from app.schemas.prisma import PrismaCountsRead, PrismaReasonCount
from app.services.prisma_invariants import invariant_violations


def _counts(**over: object) -> PrismaCountsRead:
    base: dict[str, object] = {
        "identified": [],
        "identified_total": 10,
        "duplicates_removed": 1,
        "records_not_found": 0,
        "other_removed": 1,
        "externally_selected": 1,
        "externally_selected_groups": [],
        "screened": 7,
        "screened_decided": 6,
        "excluded": 3,
        "excluded_by_reason": [PrismaReasonCount(reason="wrong population", count=2)],
        "excluded_reasons_differ": 1,
        "excluded_without_reason": 0,
        "sought_for_retrieval": 3,
        "ta_included": 2,
        "ta_maybe": 1,
        "reports_not_retrieved": None,
        "reports_assessed": None,
        "reports_excluded_by_reason": None,
        "reports_included": None,
        "full_text_in_progress": None,
        "invariant_violations": [],
    }
    base.update(over)
    return PrismaCountsRead.model_construct(**base)  # type: ignore[arg-type]


def test_consistent_counts_have_no_violation() -> None:
    assert invariant_violations(_counts()) == []


def test_identified_total_must_equal_its_parts() -> None:
    assert invariant_violations(_counts(identified_total=11)) == ["identified_total"]


def test_screened_decided_must_equal_excluded_plus_sought() -> None:
    assert invariant_violations(_counts(screened_decided=5)) == ["screened_decided"]


def test_screened_decided_cannot_exceed_screened() -> None:
    got = invariant_violations(_counts(screened=5, identified_total=8, other_removed=0))
    assert "screened_decided_over_screened" in got


def test_sought_must_equal_include_plus_maybe() -> None:
    assert invariant_violations(_counts(ta_maybe=0)) == ["sought_for_retrieval"]


def test_excluded_must_equal_reasons_plus_differ_plus_without() -> None:
    assert invariant_violations(_counts(excluded_without_reason=1)) == ["excluded"]


def test_negative_removed_counts_are_violations() -> None:
    got = invariant_violations(_counts(duplicates_removed=-1, identified_total=8))
    assert "duplicates_removed_negative" in got


def test_full_text_identity_is_checked_only_when_full_text_is_on() -> None:
    on = _counts(
        reports_assessed=3,
        reports_included=2,
        reports_excluded_by_reason=[PrismaReasonCount(reason="x", count=2)],
    )
    assert invariant_violations(on) == ["reports_assessed"]
    assert invariant_violations(_counts()) == []
```

The arithmetic in `_counts()`: parts of `identified_total` are `duplicates_removed 1 + other_removed 1 + externally_selected 1 + screened 7 = 10`; `excluded 3 = 2 + differ 1 + without 0`; `sought 3 = ta_included 2 + ta_maybe 1`; `screened_decided 6 = 3 + 3`.

- [ ] **Step 2: Run it and see it fail**

Run: `cd "$WT/backend" && uv run pytest tests/unit/test_prisma_invariants.py -q -p no:randomly`
Expected: collection error `ModuleNotFoundError: No module named 'app.services.prisma_invariants'`.

- [ ] **Step 3: Implement**

`backend/app/services/prisma_invariants.py`:

```python
"""Arithmetic identities of the PRISMA counts, as a pure function.

Each returned string names the identity that broke; the diagram refuses to draw
while the list is non-empty. Only identities the service already guarantees are
checked, so a violation means a bug or a corrupt row, never a normal state.
"""

from __future__ import annotations

from app.schemas.prisma import PrismaCountsRead


def invariant_violations(c: PrismaCountsRead) -> list[str]:
    broken: list[str] = []
    if c.identified_total != (
        c.duplicates_removed + c.other_removed + c.externally_selected + c.screened
    ):
        broken.append("identified_total")
    if c.duplicates_removed < 0:
        broken.append("duplicates_removed_negative")
    if c.other_removed < 0:
        broken.append("other_removed_negative")
    if c.screened_decided != c.excluded + c.sought_for_retrieval:
        broken.append("screened_decided")
    if c.screened_decided > c.screened:
        broken.append("screened_decided_over_screened")
    if c.sought_for_retrieval != c.ta_included + c.ta_maybe:
        broken.append("sought_for_retrieval")
    reasons = sum(r.count for r in c.excluded_by_reason)
    if c.excluded != reasons + c.excluded_reasons_differ + c.excluded_without_reason:
        broken.append("excluded")
    if c.externally_selected != sum(g.count for g in c.externally_selected_groups):
        broken.append("externally_selected")
    if c.reports_assessed is not None:
        by_reason = sum(r.count for r in (c.reports_excluded_by_reason or []))
        if c.reports_assessed != (c.reports_included or 0) + by_reason:
            broken.append("reports_assessed")
    included_reports = c.reports_included if c.reports_assessed is not None else c.ta_included
    if c.studies_included is not None and included_reports is not None:
        if c.studies_included > included_reports:
            broken.append("studies_included")
    return broken
```

`backend/app/schemas/prisma.py`: add `screened_decided: int` directly under `screened: int` with the docstring comment "Title/abstract assignments that have an outcome: `excluded + sought_for_retrieval`." and `invariant_violations: list[str]` as the last field.

`backend/app/services/prisma_service.py`:
1. Add `decided: int` to `ScreeningBox` (after `screened`). In `screening_box` count it where the outcome exists: initialise `decided = 0` with the other counters, `decided += 1` after the `if outcome is None: continue` guard, pass `decided=decided` to the constructor.
2. In `prisma_counts` build the read model with `screened_decided=box.decided` and `invariant_violations=[]`, then end with
   `read = PrismaCountsRead(...)` and
   `return read.model_copy(update={"invariant_violations": invariant_violations(read)})`; import `invariant_violations` at the top.

This is the first production caller of `invariant_violations`. Update the docstring invariant line to mention `screened_decided`.

Fixture sweep: add `screened_decided=` and `invariant_violations=[]` (or the matching real values) to every construction found above. In `test_prisma_screening_box.py::test_prisma_payload_has_one_in_progress_flag_and_no_pending_or_conflict_count` the exact field set now includes `screened_decided` and `invariant_violations`: add both to the expected set; the assertion that no `pending`/`conflict` field exists stays.

- [ ] **Step 4: Parity and integration tests**

Append to `backend/tests/integration/test_prisma_counts.py` (use the file's existing `_get_prisma`, `client_as`, `build_review_scope` imports; add `from tests.integration.helpers.screening_fixtures import add_decision` only if absent):

```python
@pytest.mark.asyncio
async def test_screened_decided_excludes_pending_and_conflict_and_is_blind(db_session):
    scope = await build_review_scope(db_session)
    payload = await _get_prisma(db_session, scope.project_id, MANAGER)
    assert payload["screened_decided"] == payload["excluded"] + payload["sought_for_retrieval"]
    assert payload["screened_decided"] <= payload["screened"]
    assert payload["invariant_violations"] == []
    # pending and conflict are merged: nothing in the payload names either
    assert not {k for k in payload if "pending" in k or "conflict" in k}
```

If `_get_prisma` in the file has a different signature than `(db, project_id, profile_id)`, adapt the call to the real one; keep the three assertions.

- [ ] **Step 5: Verify**

```
cd "$WT/backend" && uv run ruff check --fix . && uv run ruff format .
uv run pytest tests/unit/test_prisma_invariants.py tests/unit/test_prisma_endpoint_unit.py tests/unit/test_prisma_screening_box.py tests/integration/test_prisma_counts.py -q -p no:randomly
```
Expected: all pass. Then `cd "$WT" && npm run generate:api-types`; expected diff only adds the two fields. Then `npx tsc --noEmit -p frontend` expected: errors only in fixtures not yet swept, fix until clean. Then `npx vitest run frontend/components/prisma/__tests__/PrismaCountsPanel.test.tsx` expected pass. Then the vulture, file-size and `tests/unit/scripts` gates from Global Constraints.

- [ ] **Step 6: Commit**

```
git add backend frontend/types/api frontend/components/prisma
git commit -m "feat(prisma): screened_decided and server-side count invariants

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

### Task 2: Quality summary service and endpoint

**seat:** backend. Seam `outputs-quality`.

**Files:**
- Create: `backend/app/schemas/quality_summary.py`, `backend/app/services/quality_summary_service.py`, `backend/app/api/v1/endpoints/quality_summary.py`, `backend/tests/integration/test_quality_summary_endpoint.py`, `backend/tests/unit/test_judgment_tone.py`
- Modify: `backend/app/services/exports/extraction/appraisal_summary.py` (185 lines; add `judgment_tone`), `backend/app/api/v1/router.py` (import and `include_router`)
- Regenerate: `frontend/types/api/*`

Endpoint: `GET /api/v1/projects/{project_id}/quality/summary?scope=included|all|external&template_id=<uuid>`. Member read (`require_project_scope`). `scope` defaults to `included`. `template_id` is optional; absent means the project's active quality-assessment template (`project_read_service.template_summaries`, first summary with `kind == "quality_assessment"` and `is_active`).

Response `QualitySummaryRead` (all fields required):
`template_id: UUID | None`, `template_name: str | None`, `instrument: str | None`, `status: Literal["ready","no_template","unsupported_instrument","no_reports"]`, `scope: Literal["included","all","external"]`, `in_scope: int`, `not_finalized: int`, `domains: list[str]`, `overall_labels: list[str]`, `rows: list[QualitySummaryRow]` where `QualitySummaryRow = {article_id: UUID, label: str, cells: list[QualityCell], overall: QualityCell}` and `QualityCell = {label: str | None, tone: Literal["high","unclear","low","none"]}`.

- [ ] **Step 1: Write the failing tests**

```python
# backend/tests/unit/test_judgment_tone.py
import pytest

from app.services.exports.extraction.appraisal_summary import judgment_tone


@pytest.mark.parametrize(
    ("label", "tone"),
    [
        ("High", "high"), ("critical", "high"), ("Serious", "high"),
        ("Unclear", "unclear"), ("Some concerns", "unclear"), ("Moderate", "unclear"),
        ("Low", "low"),
        (None, "none"), ("", "none"), ("  ", "none"),
        ("Brand new label", "unclear"),
    ],
)
def test_judgment_tone(label: str | None, tone: str) -> None:
    assert judgment_tone(label) == tone
```

```python
# backend/tests/integration/test_quality_summary_endpoint.py
"""Quality summary: consensus matrix over the export layout, never its own rule."""

from __future__ import annotations

from uuid import UUID

import pytest
from sqlalchemy import text

from tests.integration.conftest import SEED
from tests.integration.helpers.engine_setup import client_as
from tests.integration.test_extraction_export_appraisal_summary import _seed_finalized_qa_run


async def _use_instrument(db, template_id: UUID, instrument: str) -> None:
    await db.execute(
        text("UPDATE public.project_extraction_templates SET instrument = :i WHERE id = :t"),
        {"i": instrument, "t": str(template_id)},
    )
    await db.flush()


async def _get(db, project_id: UUID, profile: UUID, qs: str) -> tuple[int, dict]:
    async with client_as(str(profile), db) as client:
        resp = await client.get(f"/api/v1/projects/{project_id}/quality/summary{qs}")
    return resp.status_code, resp.json()


@pytest.mark.asyncio
async def test_matrix_and_overall_reuse_the_export_judgment(db_session):
    fx = await _seed_finalized_qa_run(db_session)
    await _use_instrument(db_session, fx.qa_template_id, "probast")
    status, body = await _get(
        db_session, fx.project_id, fx.user_id,
        f"?scope=all&template_id={fx.qa_template_id}",
    )
    assert status == 200
    data = body["data"]
    assert data["status"] == "ready"
    assert data["domains"] == [fx.domain1_label, fx.domain2_label]
    row = data["rows"][0]
    assert [c["label"] for c in row["cells"]] == ["Low", "High"]
    assert [c["tone"] for c in row["cells"]] == ["low", "high"]
    assert row["overall"] == {"label": "High", "tone": "high"}


@pytest.mark.asyncio
async def test_unsupported_instrument_has_no_rows(db_session):
    fx = await _seed_finalized_qa_run(db_session)
    await _use_instrument(db_session, fx.qa_template_id, "custom")
    _, body = await _get(
        db_session, fx.project_id, fx.user_id,
        f"?scope=all&template_id={fx.qa_template_id}",
    )
    assert body["data"]["status"] == "unsupported_instrument"
    assert body["data"]["rows"] == []


@pytest.mark.asyncio
async def test_template_of_another_project_is_404(db_session):
    fx = await _seed_finalized_qa_run(db_session)
    status, _ = await _get(
        db_session, SEED.primary_project, SEED.primary_profile,
        f"?scope=all&template_id={fx.qa_template_id}",
    )
    assert status == 404


@pytest.mark.asyncio
async def test_non_member_is_refused(db_session):
    fx = await _seed_finalized_qa_run(db_session)
    status, _ = await _get(db_session, fx.project_id, SEED.outsider_profile, "?scope=all")
    assert status in (403, 404)


@pytest.mark.asyncio
async def test_no_template_status_when_project_has_none(db_session):
    from tests.integration.helpers.shared_fixtures import make_project

    project_id = await make_project(db_session)
    _, body = await _get(db_session, project_id, SEED.primary_profile, "?scope=all")
    assert body["data"]["status"] == "no_template"
    assert body["data"]["rows"] == []
```

If `_seed_finalized_qa_run`'s `user_id` is not a project member with read access, use `SEED.primary_profile` as the caller instead (the seed's manager); check the fixture before running.

- [ ] **Step 2: Run, see them fail**

Run: `cd "$WT/backend" && uv run pytest tests/unit/test_judgment_tone.py tests/integration/test_quality_summary_endpoint.py -q -p no:randomly`
Expected: `ImportError: cannot import name 'judgment_tone'` and 404 on the endpoint.

- [ ] **Step 3: Implement `judgment_tone`**

Append to `appraisal_summary.py`:

```python
_HIGH_TONE = frozenset({"critical", "serious", "high"})


def judgment_tone(label: str | None) -> str:
    """Traffic-light tone of a rendered judgment label: ``high|unclear|low|none``.

    Blank is ``none``; ``low`` is the only green; every label that is not
    clearly high or low (including a novel one) reads ``unclear``, so an unknown
    vocabulary never shows as a green light.
    """
    if label is None or not str(label).strip():
        return "none"
    folded = str(label).strip().casefold()
    if folded in _HIGH_TONE:
        return "high"
    if folded == "low":
        return "low"
    return "unclear"
```

- [ ] **Step 4: Implement the schema, service and endpoint**

`backend/app/schemas/quality_summary.py`:

```python
"""Read models of the quality summary (spec 5.10). All fields required."""

from __future__ import annotations

from typing import Literal
from uuid import UUID

from pydantic import BaseModel

Tone = Literal["high", "unclear", "low", "none"]


class QualityCell(BaseModel):
    label: str | None
    tone: Tone


class QualitySummaryRow(BaseModel):
    article_id: UUID
    label: str
    cells: list[QualityCell]
    overall: QualityCell


class QualitySummaryRead(BaseModel):
    template_id: UUID | None
    template_name: str | None
    instrument: str | None
    status: Literal["ready", "no_template", "unsupported_instrument", "no_reports"]
    scope: Literal["included", "all", "external"]
    in_scope: int
    not_finalized: int
    domains: list[str]
    overall_labels: list[str]
    rows: list[QualitySummaryRow]
```

`backend/app/services/quality_summary_service.py` (calls the export service, never edits it):

```python
"""Quality summary: the export's consensus appraisal matrix, as JSON.

Reuses ``ExtractionExportService.resolve_layout`` in CONSENSUS mode, so the
matrix, the overall judgment and the finalized-only eligibility are the export's,
not a second rule. Only an aggregate ``not_finalized`` count is returned.
"""

from __future__ import annotations

from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.extraction import ProjectExtractionTemplate
from app.schemas.quality_summary import QualityCell, QualitySummaryRead, QualitySummaryRow
from app.services import article_scope_service, project_read_service
from app.services.exports.extraction.appraisal_summary import judgment_tone
from app.services.exports.values import display_value
from app.services.extraction_export_service import ExportMode, ExtractionExportService
from app.services.project_template_active_service import owned_template

TRAFFIC_LIGHT_INSTRUMENTS = ("probast", "probast_ai", "quadas2")


def _cell(label: object) -> QualityCell:
    text = None if label is None else str(label)
    return QualityCell(label=text, tone=judgment_tone(text))


def _empty(scope: str, status: str, *, template=None, in_scope: int = 0) -> QualitySummaryRead:
    return QualitySummaryRead(
        template_id=template.id if template else None,
        template_name=template.name if template else None,
        instrument=template.instrument if template else None,
        status=status,  # type: ignore[arg-type]
        scope=scope,  # type: ignore[arg-type]
        in_scope=in_scope,
        not_finalized=0,
        domains=[],
        overall_labels=[],
        rows=[],
    )


async def _default_template_id(db: AsyncSession, project_id: UUID) -> UUID | None:
    summaries = await project_read_service.template_summaries(db, project_id=project_id)
    for s in summaries:
        if s.kind == "quality_assessment" and s.is_active:
            return s.template_id
    return None


async def quality_summary(
    db: AsyncSession,
    *,
    project_id: UUID,
    user_id: UUID,
    scope: str,
    template_id: UUID | None,
) -> QualitySummaryRead:
    resolved = template_id or await _default_template_id(db, project_id)
    if resolved is None:
        return _empty(scope, "no_template")
    template = await owned_template(
        db, project_id=project_id, template_id=resolved, kind="quality_assessment"
    )
    if template.instrument not in TRAFFIC_LIGHT_INSTRUMENTS:
        return _empty(scope, "unsupported_instrument", template=template)
    ids = list((await article_scope_service.resolve_scope(db, project_id, scope)).ids)
    if not ids:
        return _empty(scope, "no_reports", template=template)
    layout = await ExtractionExportService(db, user_id).resolve_layout(
        project_id=project_id,
        template_id=template.id,
        mode=ExportMode.CONSENSUS,
        article_ids=ids,
        include_ai_metadata=False,
        anonymize_reviewer_names=True,
    )
    appraisal = layout.appraisal
    if appraisal is None or not appraisal.rows:
        out = _empty(scope, "no_reports", template=template, in_scope=len(ids))
        return out.model_copy(update={"not_finalized": len(ids)})
    rows = [
        QualitySummaryRow(
            article_id=row.article_id,
            label=row.record_label,
            cells=[
                _cell(None if v is None else display_value(v, field, target="matrix"))
                for v, field in zip(row.domain_verdicts, appraisal.domain_fields, strict=True)
            ],
            overall=_cell(row.overall),
        )
        for row in appraisal.rows
    ]
    return QualitySummaryRead(
        template_id=template.id,
        template_name=template.name,
        instrument=template.instrument,
        status="ready",
        scope=scope,  # type: ignore[arg-type]
        in_scope=len(ids),
        not_finalized=max(len(ids) - len(rows), 0),
        domains=list(appraisal.domain_labels),
        overall_labels=sorted({r.overall.label for r in rows if r.overall.label}),
        rows=rows,
    )
```

Remove the unused `select` and `ProjectExtractionTemplate` imports if ruff flags them. `owned_template` raises `ProjectTemplateNotFoundError`; the endpoint maps it to 404.

`backend/app/api/v1/endpoints/quality_summary.py`:

```python
"""Quality summary read (spec 5.10)."""

from __future__ import annotations

from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, status

from app.api.deps.security import require_project_scope
from app.core.deps import DbSession
from app.schemas.common import ApiResponse
from app.schemas.quality_summary import QualitySummaryRead
from app.services import quality_summary_service
from app.services.project_template_active_service import ProjectTemplateNotFoundError
from app.utils.rate_limiter import limiter

router = APIRouter()


@router.get(
    "/projects/{project_id}/quality/summary",
    response_model=ApiResponse[QualitySummaryRead],
    responses={
        404: {"description": "No such project, or the template is not a quality template of this project"},
        403: {"description": "Not a member of this project"},
    },
)
@limiter.limit("30/minute")
async def get_quality_summary(
    request: Request,
    project_id: UUID,
    db: DbSession,
    user_id: UUID = Depends(require_project_scope),
    scope: Literal["included", "all", "external"] = "included",
    template_id: UUID | None = None,
) -> ApiResponse[QualitySummaryRead]:
    try:
        data = await quality_summary_service.quality_summary(
            db, project_id=project_id, user_id=user_id, scope=scope, template_id=template_id
        )
    except ProjectTemplateNotFoundError:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Template not found") from None
    return ApiResponse(ok=True, data=data)
```

Register in `router.py` beside the `prisma` router: `from app.api.v1.endpoints import quality_summary` and `api_router.include_router(quality_summary.router, tags=["quality"])` (mirror how `prisma` is included, including its prefix argument if any).

- [ ] **Step 5: Verify**

```
cd "$WT/backend" && uv run ruff check --fix . && uv run ruff format .
uv run pytest tests/unit/test_judgment_tone.py tests/integration/test_quality_summary_endpoint.py tests/integration/test_extraction_export_appraisal_summary.py -q -p no:randomly
```
Expected: pass (the existing appraisal export tests prove `judgment_tone` did not disturb the export). Then `npm run generate:api-types`, vulture and file-size gates (`extraction_export_service.py` must still be 1599 lines: `wc -l backend/app/services/extraction_export_service.py`).

- [ ] **Step 6: Commit**

```
git add backend frontend/types/api
git commit -m "feat(quality): consensus quality summary read with judgment tone

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

### Task 3: Audit log read, serializer and guards

**seat:** backend. Seam `outputs-audit`.

**Files:**
- Create: `backend/app/schemas/audit.py`, `backend/app/repositories/audit_repository.py`, `backend/app/services/audit_service.py`, `backend/app/api/v1/endpoints/audit.py`, `backend/tests/integration/test_audit_endpoint.py`, `backend/tests/unit/test_audit_serializer.py`
- Modify: `backend/app/api/v1/router.py`
- Regenerate: `frontend/types/api/*`

Endpoint: `GET /api/v1/projects/{project_id}/audit?limit=50&offset=0`, manager only. `AuditEntryRead` (all required; nullables are `X | None`): `id: UUID`, `occurred_at: datetime`, `source: Literal["agent","ai"]`, `actor_name: str | None`, `via: str | None`, `action: str` (tool for agent rows, `pass_kind` for ai rows), `outcome: str`, `error_code: str | None`, `target_label: str | None` (template name), `provider: str | None`, `model: str | None`, `prompt_tokens: int | None`, `completion_tokens: int | None`. `AuditPageRead = {items, total, limit, offset}`. The model has NO `input`, `before`, `after`, `request_id`, token id or any id other than the row's own `id`.

- [ ] **Step 1: Write the failing tests**

```python
# backend/tests/unit/test_audit_serializer.py
"""The audit read model cannot carry a payload (decision 10)."""

from app.schemas.audit import AuditEntryRead, AuditPageRead

_FORBIDDEN = {"input", "before", "after", "request_id", "token_id", "agent_token_id"}


def test_entry_model_has_no_payload_fields() -> None:
    assert not (_FORBIDDEN & set(AuditEntryRead.model_fields))


def test_page_model_fields() -> None:
    assert set(AuditPageRead.model_fields) == {"items", "total", "limit", "offset"}
```

```python
# backend/tests/integration/test_audit_endpoint.py
"""Audit log: manager only, project-scoped, attributed, payload-free."""

from __future__ import annotations

import json
from uuid import UUID, uuid4

import pytest
from sqlalchemy import text

from tests.integration.conftest import SEED
from tests.integration.helpers.engine_setup import client_as
from tests.integration.helpers.screening_fixtures import add_member
from tests.integration.helpers.shared_fixtures import make_project

SECRET = "SECRET-PROMPT-PAYLOAD"


async def _token(db, user_id: UUID, name: str) -> UUID:
    token_id = uuid4()
    await db.execute(
        text(
            "INSERT INTO public.personal_access_tokens "
            "(id, user_id, name, scope, kind, token_hash, token_prefix, expires_at) "
            "VALUES (:id, :u, :n, 'read_write', 'pat', :h, :p, now() + interval '30 days')"
        ),
        {"id": str(token_id), "u": str(user_id), "n": name, "h": uuid4().hex, "p": uuid4().hex[:8]},
    )
    return token_id


async def _agent_row(db, project_id: UUID, user_id: UUID, token_id: UUID, tool: str) -> None:
    await db.execute(
        text(
            "INSERT INTO public.agent_actions "
            "(id, token_id, user_id, project_id, tool, input, before, after, outcome) "
            "VALUES (gen_random_uuid(), :t, :u, :p, :tool, CAST(:i AS jsonb), "
            "CAST(:b AS jsonb), CAST(:a AS jsonb), 'applied')"
        ),
        {
            "t": str(token_id), "u": str(user_id), "p": str(project_id), "tool": tool,
            "i": json.dumps({"prompt": SECRET}), "b": json.dumps({"x": SECRET}),
            "a": json.dumps({"y": SECRET}),
        },
    )


async def _get(db, project_id: UUID, profile: UUID, qs: str = ""):
    async with client_as(str(profile), db) as client:
        return await client.get(f"/api/v1/projects/{project_id}/audit{qs}")


@pytest.mark.asyncio
async def test_manager_sees_attributed_rows_without_any_payload(db_session):
    project_id = await make_project(db_session)
    token_id = await _token(db_session, SEED.primary_profile, "Claude")
    await _agent_row(db_session, project_id, SEED.primary_profile, token_id, "propose_extraction")
    resp = await _get(db_session, project_id, SEED.primary_profile)
    assert resp.status_code == 200
    data = resp.json()["data"]
    assert data["total"] == 1
    item = data["items"][0]
    assert item["source"] == "agent"
    assert item["action"] == "propose_extraction"
    assert item["via"] == "Claude"
    assert item["outcome"] == "applied"
    assert SECRET not in resp.text
    assert not {"input", "before", "after"} & set(item)


@pytest.mark.asyncio
async def test_non_manager_member_gets_403(db_session):
    project_id = await make_project(db_session)
    reviewer = await add_member(db_session, project_id, "reviewer")
    resp = await _get(db_session, project_id, reviewer)
    assert resp.status_code == 403


@pytest.mark.asyncio
async def test_rows_of_another_project_never_appear(db_session):
    mine = await make_project(db_session)
    other = await make_project(db_session)
    token_id = await _token(db_session, SEED.primary_profile, "Claude")
    await _agent_row(db_session, other, SEED.primary_profile, token_id, "propose_extraction")
    resp = await _get(db_session, mine, SEED.primary_profile)
    assert resp.json()["data"] == {"items": [], "total": 0, "limit": 50, "offset": 0}


@pytest.mark.asyncio
async def test_pagination_orders_newest_first_and_reports_total(db_session):
    project_id = await make_project(db_session)
    token_id = await _token(db_session, SEED.primary_profile, "Claude")
    for i in range(3):
        await _agent_row(db_session, project_id, SEED.primary_profile, token_id, f"tool_{i}")
    page = (await _get(db_session, project_id, SEED.primary_profile, "?limit=2&offset=0")).json()["data"]
    rest = (await _get(db_session, project_id, SEED.primary_profile, "?limit=2&offset=2")).json()["data"]
    assert page["total"] == 3 and len(page["items"]) == 2 and len(rest["items"]) == 1
    ids = [i["id"] for i in page["items"] + rest["items"]]
    assert len(set(ids)) == 3


@pytest.mark.asyncio
async def test_limit_is_bounded(db_session):
    project_id = await make_project(db_session)
    resp = await _get(db_session, project_id, SEED.primary_profile, "?limit=1000")
    assert resp.status_code == 422
```

If the `personal_access_tokens` INSERT needs more NOT NULL columns, read `backend/app/models/personal_access_token.py` and add them; keep `name="Claude"`.

- [ ] **Step 2: Run, see them fail**

Run: `cd "$WT/backend" && uv run pytest tests/unit/test_audit_serializer.py tests/integration/test_audit_endpoint.py -q -p no:randomly`
Expected: `ModuleNotFoundError: app.schemas.audit` and 404 from the endpoint.

- [ ] **Step 3: Implement**

`backend/app/schemas/audit.py`:

```python
"""Audit log read models (decision 10): no raw payloads, ever.

The model lists exactly what a manager may read: who, via which connected
client, what, the outcome and a target label. `input`, `before`, `after`,
`request_id` and token ids are not fields, so no code path can leak them.
"""

from __future__ import annotations

from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel


class AuditEntryRead(BaseModel):
    id: UUID
    occurred_at: datetime
    source: Literal["agent", "ai"]
    actor_name: str | None
    via: str | None
    action: str
    outcome: str
    error_code: str | None
    target_label: str | None
    provider: str | None
    model: str | None
    prompt_tokens: int | None
    completion_tokens: int | None


class AuditPageRead(BaseModel):
    items: list[AuditEntryRead]
    total: int
    limit: int
    offset: int
```

`backend/app/repositories/audit_repository.py` (one UNION ALL, project scope in each arm's WHERE, payload columns never selected):

```python
"""Audit rows of one project over agent_actions and ai_usage_ledger."""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any
from uuid import UUID

from sqlalchemy import Row, func, literal, select, union_all
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.agent_action import AgentAction
from app.models.ai_usage_ledger import AiUsageLedger
from app.models.extraction import ProjectExtractionTemplate
from app.models.personal_access_token import PersonalAccessToken


def _union(project_id: UUID) -> Any:
    agent = (
        select(
            AgentAction.id.label("id"),
            AgentAction.created_at.label("occurred_at"),
            literal("agent").label("source"),
            AgentAction.user_id.label("actor_id"),
            PersonalAccessToken.name.label("via"),
            AgentAction.tool.label("action"),
            AgentAction.outcome.label("outcome"),
            AgentAction.error_code.label("error_code"),
            ProjectExtractionTemplate.name.label("target_label"),
            literal(None).label("provider"),
            literal(None).label("model"),
            literal(None).label("prompt_tokens"),
            literal(None).label("completion_tokens"),
        )
        .select_from(AgentAction)
        .outerjoin(PersonalAccessToken, PersonalAccessToken.id == AgentAction.token_id)
        .outerjoin(
            ProjectExtractionTemplate,
            (ProjectExtractionTemplate.id == AgentAction.template_id)
            & (ProjectExtractionTemplate.project_id == project_id),
        )
        .where(AgentAction.project_id == project_id)
    )
    ai = (
        select(
            AiUsageLedger.id.label("id"),
            AiUsageLedger.created_at.label("occurred_at"),
            literal("ai").label("source"),
            AiUsageLedger.owner_id.label("actor_id"),
            PersonalAccessToken.name.label("via"),
            AiUsageLedger.pass_kind.label("action"),
            AiUsageLedger.outcome.label("outcome"),
            literal(None).label("error_code"),
            literal(None).label("target_label"),
            AiUsageLedger.provider.label("provider"),
            AiUsageLedger.model.label("model"),
            AiUsageLedger.prompt_tokens.label("prompt_tokens"),
            AiUsageLedger.completion_tokens.label("completion_tokens"),
        )
        .select_from(AiUsageLedger)
        .outerjoin(PersonalAccessToken, PersonalAccessToken.id == AiUsageLedger.agent_token_id)
        .where(AiUsageLedger.project_id == project_id)
    )
    return union_all(agent, ai).subquery("audit")


class AuditRepository:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    async def page(self, project_id: UUID, *, limit: int, offset: int) -> tuple[Sequence[Row[Any]], int]:
        u = _union(project_id)
        total = int((await self.db.execute(select(func.count()).select_from(u))).scalar_one())
        rows = (
            await self.db.execute(
                select(u).order_by(u.c.occurred_at.desc(), u.c.id.desc()).limit(limit).offset(offset)
            )
        ).all()
        return rows, total

    async def all_rows(self, project_id: UUID, *, cap: int) -> tuple[Sequence[Row[Any]], int]:
        """Up to ``cap`` newest rows and the project's total row count."""
        return await self.page(project_id, limit=cap, offset=0)
```

If the real column names differ (`AgentAction.template_id`, `AiUsageLedger.owner_id`), follow the models read in the plan research: `agent_actions(created_at, token_id, user_id, project_id, template_id, tool, outcome, error_code)` and `ai_usage_ledger(created_at, project_id, owner_id, agent_token_id, provider, model, pass_kind, prompt_tokens, completion_tokens, outcome)`.

`backend/app/services/audit_service.py`:

```python
"""Audit log page: attribution by profile name and connected-client name."""

from __future__ import annotations

from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.repositories.audit_repository import AuditRepository
from app.schemas.audit import AuditEntryRead, AuditPageRead
from app.services.profile_names import profile_names


async def entries(
    db: AsyncSession, project_id: UUID, *, limit: int, offset: int
) -> tuple[list[AuditEntryRead], int]:
    rows, total = await AuditRepository(db).page(project_id, limit=limit, offset=offset)
    names = await profile_names(db, {r.actor_id for r in rows if r.actor_id})
    items = [
        AuditEntryRead(
            id=r.id,
            occurred_at=r.occurred_at,
            source=r.source,
            actor_name=names.get(r.actor_id) if r.actor_id else None,
            via=r.via,
            action=r.action,
            outcome=r.outcome,
            error_code=r.error_code,
            target_label=r.target_label,
            provider=r.provider,
            model=r.model,
            prompt_tokens=r.prompt_tokens,
            completion_tokens=r.completion_tokens,
        )
        for r in rows
    ]
    return items, total


async def audit_page(db: AsyncSession, project_id: UUID, *, limit: int, offset: int) -> AuditPageRead:
    items, total = await entries(db, project_id, limit=limit, offset=offset)
    return AuditPageRead(items=items, total=total, limit=limit, offset=offset)
```

`backend/app/api/v1/endpoints/audit.py`:

```python
"""Audit log (manager only, decision 10)."""

from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request

from app.api.deps.security import require_project_manager
from app.core.deps import DbSession
from app.schemas.audit import AuditPageRead
from app.schemas.common import ApiResponse
from app.services import audit_service
from app.utils.rate_limiter import limiter

router = APIRouter()


@router.get(
    "/projects/{project_id}/audit",
    response_model=ApiResponse[AuditPageRead],
    dependencies=[Depends(require_project_manager)],
    responses={403: {"description": "Only project managers read the audit log"}},
)
@limiter.limit("60/minute")
async def get_audit(
    request: Request,
    project_id: UUID,
    db: DbSession,
    limit: int = Query(50, ge=1, le=100),
    offset: int = Query(0, ge=0),
) -> ApiResponse[AuditPageRead]:
    return ApiResponse(ok=True, data=await audit_service.audit_page(db, project_id, limit=limit, offset=offset))
```

Register in `router.py` like Task 2 (`tags=["audit"]`).

- [ ] **Step 4: Verify**

```
cd "$WT/backend" && uv run ruff check --fix . && uv run ruff format .
uv run pytest tests/unit/test_audit_serializer.py tests/integration/test_audit_endpoint.py -q -p no:randomly
```
Expected: pass. `npm run generate:api-types`; vulture and file-size gates.

- [ ] **Step 5: Commit**

```
git add backend frontend/types/api
git commit -m "feat(audit): manager-only paginated audit log without payloads

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

### Task 4: Audit export (CSV and JSON)

**seat:** backend. Seam `outputs-audit`.

**Files:**
- Create: `backend/app/services/audit_export.py`, `backend/tests/unit/test_audit_export.py`
- Modify: `backend/app/api/v1/endpoints/audit.py`, `backend/tests/integration/test_audit_endpoint.py`
- Regenerate: `frontend/types/api/*`

`GET /api/v1/projects/{project_id}/audit/export?format=csv|json` (manager): an attachment `audit-<project_id>.csv|json`, built from the same `AuditEntryRead` list (so it can carry no payload), capped at `AUDIT_EXPORT_CAP = 50_000` rows; `X-Audit-Truncated: true` when `total > cap`.

- [ ] **Step 1: Write the failing tests**

```python
# backend/tests/unit/test_audit_export.py
import csv
import io
import json
from datetime import UTC, datetime
from uuid import uuid4

from app.schemas.audit import AuditEntryRead
from app.services.audit_export import to_csv, to_json


def _entry(**over) -> AuditEntryRead:
    base = dict(
        id=uuid4(), occurred_at=datetime(2026, 12, 1, tzinfo=UTC), source="agent",
        actor_name="Ana Silva", via="Claude", action="propose_extraction",
        outcome="applied", error_code=None, target_label="PROBAST", provider=None,
        model=None, prompt_tokens=None, completion_tokens=None,
    )
    base.update(over)
    return AuditEntryRead(**base)


def test_csv_has_a_header_and_one_row_per_entry() -> None:
    rows = list(csv.DictReader(io.StringIO(to_csv([_entry(), _entry(source="ai")]))))
    assert len(rows) == 2
    assert set(rows[0]) == set(AuditEntryRead.model_fields)
    assert rows[0]["actor_name"] == "Ana Silva" and rows[0]["via"] == "Claude"


def test_csv_neutralizes_formula_cells() -> None:
    rows = list(csv.DictReader(io.StringIO(to_csv([_entry(actor_name="=HYPERLINK(1)")]))))
    assert rows[0]["actor_name"].startswith("'")


def test_json_round_trips_the_entries() -> None:
    entry = _entry()
    assert json.loads(to_json([entry]))[0]["id"] == str(entry.id)
```

Append to `test_audit_endpoint.py`:

```python
@pytest.mark.asyncio
async def test_export_csv_is_manager_only_and_payload_free(db_session):
    project_id = await make_project(db_session)
    token_id = await _token(db_session, SEED.primary_profile, "Claude")
    await _agent_row(db_session, project_id, SEED.primary_profile, token_id, "propose_extraction")
    reviewer = await add_member(db_session, project_id, "reviewer")
    async with client_as(str(reviewer), db_session) as client:
        denied = await client.get(f"/api/v1/projects/{project_id}/audit/export?format=csv")
    assert denied.status_code == 403
    async with client_as(str(SEED.primary_profile), db_session) as client:
        ok = await client.get(f"/api/v1/projects/{project_id}/audit/export?format=csv")
        as_json = await client.get(f"/api/v1/projects/{project_id}/audit/export?format=json")
    assert ok.status_code == 200 and "attachment" in ok.headers["content-disposition"]
    assert "propose_extraction" in ok.text and SECRET not in ok.text
    assert SECRET not in as_json.text and as_json.json()[0]["action"] == "propose_extraction"
```

- [ ] **Step 2: Run, see them fail**

Run: `cd "$WT/backend" && uv run pytest tests/unit/test_audit_export.py tests/integration/test_audit_endpoint.py -q -p no:randomly`
Expected: `ModuleNotFoundError: app.services.audit_export`; export test 404.

- [ ] **Step 3: Implement**

`backend/app/services/audit_export.py`:

```python
"""CSV and JSON serialization of audit entries (same model as the page read)."""

from __future__ import annotations

import csv
import io
import json
from collections.abc import Sequence

from app.schemas.audit import AuditEntryRead

AUDIT_EXPORT_CAP = 50_000
_COLUMNS = list(AuditEntryRead.model_fields)
_FORMULA = ("=", "+", "-", "@", "\t", "\r")


def _safe(value: object) -> str:
    text = "" if value is None else str(value)
    return "'" + text if text.startswith(_FORMULA) else text


def to_csv(entries: Sequence[AuditEntryRead]) -> str:
    out = io.StringIO()
    writer = csv.writer(out)
    writer.writerow(_COLUMNS)
    for entry in entries:
        dumped = entry.model_dump(mode="json")
        writer.writerow([_safe(dumped[c]) for c in _COLUMNS])
    return out.getvalue()


def to_json(entries: Sequence[AuditEntryRead]) -> str:
    return json.dumps([e.model_dump(mode="json") for e in entries], indent=2)
```

In `audit_service.py` add:

```python
async def export_entries(db: AsyncSession, project_id: UUID, *, cap: int) -> tuple[list[AuditEntryRead], bool]:
    items, total = await entries(db, project_id, limit=cap, offset=0)
    return items, total > cap
```

In `endpoints/audit.py` add (needs `from typing import Literal`, `Response`):

```python
@router.get(
    "/projects/{project_id}/audit/export",
    dependencies=[Depends(require_project_manager)],
    responses={403: {"description": "Only project managers export the audit log"}},
)
@limiter.limit("10/minute")
async def export_audit(
    request: Request,
    project_id: UUID,
    db: DbSession,
    format: Literal["csv", "json"] = "csv",
) -> Response:
    items, truncated = await audit_service.export_entries(db, project_id, cap=AUDIT_EXPORT_CAP)
    body = to_csv(items) if format == "csv" else to_json(items)
    media = "text/csv; charset=utf-8" if format == "csv" else "application/json"
    headers = {"Content-Disposition": f'attachment; filename="audit-{project_id}.{format}"'}
    if truncated:
        headers["X-Audit-Truncated"] = "true"
    return Response(content=body, media_type=media, headers=headers)
```

Mirror how `articles_export.py` declares an attachment route (it has no `response_model`; keep that).

- [ ] **Step 4: Verify and commit**

```
cd "$WT/backend" && uv run ruff check --fix . && uv run ruff format .
uv run pytest tests/unit/test_audit_export.py tests/integration/test_audit_endpoint.py -q -p no:randomly
```
Expected: pass; then `npm run generate:api-types`, vulture, file-size gates.

```
git add backend frontend/types/api
git commit -m "feat(audit): CSV and JSON audit export

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

### Task 5: Methods facts service and endpoint

**seat:** backend. Seam `outputs-methods`.

**Files:**
- Create: `backend/app/schemas/reporting_methods.py`, `backend/app/services/reporting_methods_service.py`, `backend/app/api/v1/endpoints/reporting_methods.py`, `backend/tests/integration/test_reporting_methods.py`
- Modify: `backend/app/api/v1/router.py`
- Regenerate: `frontend/types/api/*`

`GET /api/v1/projects/{project_id}/reporting/methods` (member). `MethodsFactsRead` (all required): `sources: list[MethodsSource]` (`{source: str, count: int, first_imported: datetime, last_imported: datetime}`), `dedup_bases: list[MethodsDedupBasis]` (`{basis: str, count: int}`, removed duplicates by decision basis), `title_abstract_reviewers: int | None`, `full_text_reviewers: int | None` (`None` means not recorded or full text off), `arbitrators: int` (members who resolve disagreements: manager and consensus roles), `full_text_in_progress: bool | None`, `reports_not_retrieved: int | None`, `external_groups: list[MethodsExternalGroup]` (`{source: str, selected_on: date, count: int}`), `counts: PrismaCountsRead` (the one `prisma_counts` call, so numbers equal the diagram). Conflict handling is stated only as process (arbitrator count); conflict existence is never exposed.

- [ ] **Step 1: Write the failing test**

```python
# backend/tests/integration/test_reporting_methods.py
from __future__ import annotations

from uuid import UUID

import pytest

from tests.integration.conftest import SEED
from tests.integration.fixtures.review_scope import build_review_scope, turn_full_text_off
from tests.integration.helpers.engine_setup import client_as
from tests.integration.helpers.screening_fixtures import add_member
from tests.integration.helpers.shared_fixtures import make_project

MANAGER = SEED.primary_profile


async def _facts(db, project_id: UUID, profile: UUID = MANAGER) -> tuple[int, dict]:
    async with client_as(str(profile), db) as client:
        resp = await client.get(f"/api/v1/projects/{project_id}/reporting/methods")
    return resp.status_code, resp.json()


@pytest.mark.asyncio
async def test_facts_report_reviewers_sources_and_the_same_counts_as_prisma(db_session):
    scope = await build_review_scope(db_session)
    status, body = await _facts(db_session, scope.project_id)
    assert status == 200
    facts = body["data"]
    assert facts["title_abstract_reviewers"] == 1
    assert facts["full_text_reviewers"] == 2
    assert facts["arbitrators"] >= 1
    assert sum(s["count"] for s in facts["sources"]) == facts["counts"]["identified_total"]
    async with client_as(str(MANAGER), db_session) as client:
        prisma = (await client.get(f"/api/v1/projects/{scope.project_id}/prisma")).json()["data"]
    assert facts["counts"] == prisma


@pytest.mark.asyncio
async def test_full_text_off_is_not_recorded(db_session):
    scope = await build_review_scope(db_session)
    await turn_full_text_off(db_session, scope.project_id)
    _, body = await _facts(db_session, scope.project_id)
    facts = body["data"]
    assert facts["full_text_reviewers"] is None
    assert facts["reports_not_retrieved"] is None
    assert facts["full_text_in_progress"] is None


@pytest.mark.asyncio
async def test_empty_project_has_empty_facts(db_session):
    project_id = await make_project(db_session)
    _, body = await _facts(db_session, project_id)
    facts = body["data"]
    assert facts["sources"] == [] and facts["dedup_bases"] == []
    assert facts["title_abstract_reviewers"] is None


@pytest.mark.asyncio
async def test_viewer_reads_the_same_facts_as_the_manager(db_session):
    scope = await build_review_scope(db_session)
    viewer_status, viewer = await _facts(db_session, scope.project_id, scope.viewer)
    _, manager = await _facts(db_session, scope.project_id)
    assert viewer_status == 200 and viewer == manager


@pytest.mark.asyncio
async def test_non_member_is_refused(db_session):
    project_id = await make_project(db_session)
    status, _ = await _facts(db_session, project_id, SEED.outsider_profile)
    assert status in (403, 404)
```

`scope.viewer` is a profile id in `build_review_scope` (it is listed on `ReviewScope`); `add_member` is imported only if a later edit needs it (remove the import if unused).

- [ ] **Step 2: Run, see it fail**

Run: `cd "$WT/backend" && uv run pytest tests/integration/test_reporting_methods.py -q -p no:randomly`
Expected: 404 on every request (route missing).

- [ ] **Step 3: Implement**

`backend/app/schemas/reporting_methods.py`: the Pydantic models above (`MethodsSource`, `MethodsDedupBasis`, `MethodsExternalGroup`, `MethodsFactsRead`), `counts: PrismaCountsRead` imported from `app.schemas.prisma`.

`backend/app/services/reporting_methods_service.py`:

```python
"""Facts for the Methods paragraph, read from stored rows only.

``prisma_counts`` is called once and returned whole, so every number in the
paragraph is the diagram's number. A fact with no stored row is ``None`` or an
empty list and the client prints "not recorded".
"""

from __future__ import annotations

from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.article import Article
from app.models.article_duplicate import ArticleDuplicateVerdict
from app.models.project import ProjectMember, ProjectMemberRole
from app.repositories.project_repository import ProjectRepository
from app.schemas.reporting_methods import (
    MethodsDedupBasis,
    MethodsExternalGroup,
    MethodsFactsRead,
    MethodsSource,
)
from app.services.prisma_service import prisma_counts
from app.services.screening_settings import FULL_TEXT, TITLE_ABSTRACT, reviewer_count_of


async def _sources(db: AsyncSession, project_id: UUID) -> list[MethodsSource]:
    source = func.lower(func.coalesce(Article.ingestion_source, "manual"))
    stmt = (
        select(
            source.label("source"),
            func.count().label("n"),
            func.min(Article.created_at).label("first"),
            func.max(Article.created_at).label("last"),
        )
        .where(Article.project_id == project_id)
        .group_by(source)
        .order_by(source)
    )
    return [
        MethodsSource(source=r.source, count=r.n, first_imported=r.first, last_imported=r.last)
        for r in (await db.execute(stmt)).all()
    ]


async def _dedup_bases(db: AsyncSession, project_id: UUID) -> list[MethodsDedupBasis]:
    stmt = (
        select(ArticleDuplicateVerdict.basis, func.count(func.distinct(ArticleDuplicateVerdict.article_id)))
        .where(ArticleDuplicateVerdict.project_id == project_id, ArticleDuplicateVerdict.verdict == "duplicate")
        .group_by(ArticleDuplicateVerdict.basis)
        .order_by(ArticleDuplicateVerdict.basis)
    )
    return [MethodsDedupBasis(basis=b, count=n) for b, n in (await db.execute(stmt)).all()]


async def _arbitrators(db: AsyncSession, project_id: UUID) -> int:
    stmt = select(func.count()).select_from(ProjectMember).where(
        ProjectMember.project_id == project_id,
        ProjectMember.role.in_([ProjectMemberRole.MANAGER, ProjectMemberRole.CONSENSUS]),
    )
    return int((await db.execute(stmt)).scalar_one())


async def methods_facts(db: AsyncSession, project_id: UUID) -> MethodsFactsRead:
    counts = await prisma_counts(db, project_id)
    project = await ProjectRepository(db).get_by_id(project_id)
    settings = project.settings if project else None
    return MethodsFactsRead(
        sources=await _sources(db, project_id),
        dedup_bases=await _dedup_bases(db, project_id),
        title_abstract_reviewers=reviewer_count_of(settings, TITLE_ABSTRACT),
        full_text_reviewers=reviewer_count_of(settings, FULL_TEXT),
        arbitrators=await _arbitrators(db, project_id),
        full_text_in_progress=counts.full_text_in_progress,
        reports_not_retrieved=counts.reports_not_retrieved,
        external_groups=[
            MethodsExternalGroup(source=g.source, selected_on=g.selected_on, count=g.count)
            for g in counts.externally_selected_groups
        ],
        counts=counts,
    )
```

Check the real import paths for `reviewer_count_of`, `FULL_TEXT`, `TITLE_ABSTRACT` and `ArticleDuplicateVerdict` in `prisma_service.py` imports and copy them verbatim. `ProjectMemberRole` values are stored as strings; if the column is a PG enum type decorator, compare with the enum members as above.

Endpoint `reporting_methods.py`: same shape as Task 2's, `require_project_scope`, `@limiter.limit("60/minute")`, `responses={403: {"description": "Not a member of this project"}}`, `response_model=ApiResponse[MethodsFactsRead]`; register in `router.py`.

- [ ] **Step 4: Verify and commit**

```
cd "$WT/backend" && uv run ruff check --fix . && uv run ruff format .
uv run pytest tests/integration/test_reporting_methods.py tests/integration/test_prisma_counts.py -q -p no:randomly
```
Expected: pass. Then `npm run generate:api-types`, vulture and file-size gates.

```
git add backend frontend/types/api
git commit -m "feat(reporting): methods facts read from stored rows

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

## Frontend tasks

Shared frontend conventions for tasks 6 to 12: tests live beside the code in `__tests__/` folders (Vitest + Testing Library + MSW from `@/test/mocks/server`); authenticated requests mock the session with `vi.mock('@/integrations/supabase/client', ...)` exactly as `PrismaCountsPanel.test.tsx` does; the API envelope is `{ok: true, data}`; `ErrorResult` is `{ok: true, data} | {ok: false, error}`. Every new view mounts under `QueryClientProvider` with `new QueryClient({defaultOptions: {queries: {retry: false, gcTime: 0}}})`.

### Task 6: Reporting section, navigation relabel and tab shell

**seat:** frontend. Seam `outputs-diagram`.

**Files:**
- Create: `frontend/lib/copy/reporting.ts`, `frontend/components/reporting/ReportingTab.tsx`, `frontend/components/reporting/__tests__/ReportingTab.test.tsx`, `frontend/components/layout/__tests__/sectionViews.reporting.test.ts`
- Modify: `frontend/lib/copy/index.ts` (register `reporting`), `frontend/lib/copy/layout.ts` (`navPrismaReport` renamed `navReporting: 'Reporting'`), `frontend/lib/copy/navigation.ts` (add `viewsReportingAria: 'Reporting views'`, `sectionDescriptionReporting: 'Report the review: flow diagram, methods text and audit log'`), `frontend/components/layout/sectionViews.ts`, `frontend/components/layout/sidebarConfig.ts` (lines 60 and 76: `t('layout', 'navReporting')`, including `tabIdToLabel`), `frontend/components/navigation/SectionViewSwitcher.tsx` (aria label), `frontend/pages/ProjectView.tsx` (`case 'prisma'`), `frontend/test/sidebar-screening-tabs.test.ts`, `frontend/test/pages/ProjectView.screeningTabs.test.tsx`, `scripts/fitness/check_copy_keys.baseline` (only if a key leaves the baseline)

Requests gained: none (the shell renders the existing Counts panel).

- [ ] **Step 1: Write the failing tests**

```ts
// frontend/components/layout/__tests__/sectionViews.reporting.test.ts
import {describe, expect, it} from 'vitest';

import {defaultSectionView, getSectionViews, sectionDescriptionKey} from '@/components/layout/sectionViews';
import {sidebarItems} from '@/components/layout/sidebarConfig';

describe('Reporting section registry', () => {
  it('registers Counts as the default subview under reportingTab', () => {
    const views = getSectionViews('prisma');
    expect(views.length).toBeGreaterThan(0);
    expect(views.every((v) => v.urlParam === 'reportingTab')).toBe(true);
    expect(defaultSectionView(views).value).toBe('counts');
  });

  it('describes the section in the breadcrumb', () => {
    expect(sectionDescriptionKey.prisma).toBe('sectionDescriptionReporting');
  });

  it('relabels the prisma sidebar item Reporting and keeps its id and shortcut', () => {
    const item = sidebarItems.find((i) => i.id === 'prisma');
    expect(item?.label).toBe('Reporting');
    expect(item?.shortcut).toBe('R');
  });
});
```

```tsx
// frontend/components/reporting/__tests__/ReportingTab.test.tsx
import {render, screen} from '@testing-library/react';
import {MemoryRouter} from 'react-router';
import {describe, expect, it, vi} from 'vitest';

vi.mock('@/components/prisma/PrismaCountsPanel', () => ({
  PrismaCountsPanel: ({projectId}: {projectId: string}) => <div data-testid="prisma-panel" data-project-id={projectId} />,
}));

import {ReportingTab} from '@/components/reporting/ReportingTab';

function renderAt(search: string) {
  return render(
    <MemoryRouter initialEntries={[`/projects/p1${search}`]}>
      <ReportingTab projectId="p1" />
    </MemoryRouter>,
  );
}

describe('ReportingTab', () => {
  it('shows the counts panel by default', () => {
    renderAt('?tab=prisma');
    expect(screen.getByTestId('prisma-panel')).toHaveAttribute('data-project-id', 'p1');
  });

  it('falls back to counts for an unknown reportingTab', () => {
    renderAt('?tab=prisma&reportingTab=nope');
    expect(screen.getByTestId('prisma-panel')).toBeInTheDocument();
  });
});
```

Update `frontend/test/sidebar-screening-tabs.test.ts`: add `expect(item?.label).toBe('Reporting')` to the PRISMA test (rename its title to "Reporting is not a coming-soon placeholder"). `ProjectView.screeningTabs.test.tsx` keeps mocking `PrismaCountsPanel`; its `?tab=prisma` test still passes because `ReportingTab` renders that panel by default (rename the test title to "renders the Reporting counts for ?tab=prisma").

- [ ] **Step 2: Run, see them fail**

Run: `npx vitest run frontend/components/layout/__tests__/sectionViews.reporting.test.ts frontend/components/reporting/__tests__/ReportingTab.test.tsx`
Expected: FAIL (no `prisma` registry entry; module `ReportingTab` not found).

- [ ] **Step 3: Implement**

`frontend/lib/copy/reporting.ts`:

```ts
/** Copy for Reporting: counts, flow diagram, methods text and audit log (roadmap spec 5.10). */
export const reporting = {
  tabCounts: 'Counts',
} as const;
```

Register `reporting` in `lib/copy/index.ts` next to `external` (import line and the object entry). Later tasks add their keys to this file in the task that first reads them.

`sectionViews.ts`: add to the registry (after `screening`)

```ts
  prisma: [
    { value: 'counts', label: t('reporting', 'tabCounts'), urlParam: 'reportingTab', isDefault: true },
  ],
```

and widen `sectionDescriptionKey`'s value union with `'sectionDescriptionReporting'` plus `prisma: 'sectionDescriptionReporting'`.

`SectionViewSwitcher.tsx`: replace the nested ternary with a lookup so three sections plus Reporting read cleanly:

```ts
  const ariaLabel =
    section === 'quality'
      ? t('navigation', 'viewsQualityAria')
      : section === 'screening'
        ? t('navigation', 'viewsScreeningAria')
        : section === 'prisma'
          ? t('navigation', 'viewsReportingAria')
          : t('navigation', 'viewsExtractionAria');
```

`frontend/components/reporting/ReportingTab.tsx`:

```tsx
/**
 * The project's Reporting tab (the `prisma` section, relabelled; decision 12).
 * Subviews sync to `?reportingTab=`: Counts (default), then the ones later tasks
 * add. An unknown value shows Counts, so `?tab=prisma` links keep working.
 */
import {useSearchParams} from 'react-router';

import {PrismaCountsPanel} from '@/components/prisma/PrismaCountsPanel';

export const REPORTING_TAB_PARAM = 'reportingTab';

export function ReportingTab({projectId}: {projectId: string}) {
  const [searchParams] = useSearchParams();
  const view = searchParams.get(REPORTING_TAB_PARAM);
  switch (view) {
    default:
      return <PrismaCountsPanel projectId={projectId} />;
  }
}
```

(The single-case `switch` is deliberate: tasks 7, 10 and 11 each add one case. If lint rejects a lone `default`, use the plain `return` and let those tasks introduce the `switch`.)

`ProjectView.tsx`: replace `case 'prisma': return <PrismaCountsPanel .../>` with `return <ReportingTab projectId={projectId || ''} />;` and swap the import (remove the now-unused `PrismaCountsPanel` import there).

Rename the copy key everywhere: `grep -rn "navPrismaReport" frontend` must return nothing after the edit; update `layout.ts` and both lines of `sidebarConfig.ts`.

- [ ] **Step 4: Verify**

```
npx vitest run frontend/components/layout frontend/components/reporting frontend/test/sidebar-screening-tabs.test.ts frontend/test/pages/ProjectView.screeningTabs.test.tsx frontend/components/navigation
python3 scripts/fitness/check_copy_keys.py
npx knip --no-tag-hints && npx knip --no-tag-hints --production
npx tsc --noEmit -p frontend
```
Expected: tests pass; copy-key check green with no baseline growth; knip zero; tsc clean. Also run `npx vitest run frontend/components/navigation/__tests__` if a Breadcrumb or switcher test asserts the old label.

- [ ] **Step 5: Commit**

```
git add frontend scripts/fitness
git commit -m "feat(reporting): relabel PRISMA report as Reporting with a subview shell

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

### Task 7: Flow model and `PrismaFlowDiagram`

**seat:** frontend. Seam `outputs-diagram`. Needs Task 1 merged.

**Files:**
- Create: `frontend/lib/reporting/flow.ts`, `frontend/lib/reporting/__tests__/flow.test.ts`, `frontend/components/reporting/PrismaFlowDiagram.tsx`, `frontend/components/reporting/PrismaDiagramView.tsx`, `frontend/components/reporting/__tests__/PrismaDiagramView.test.tsx`
- Modify: `frontend/lib/copy/reporting.ts`, `frontend/components/layout/sectionViews.ts` (Diagram entry), `frontend/components/reporting/ReportingTab.tsx` (`case 'diagram'`)

Requests gained: `ReportingTab` suites that open `?reportingTab=diagram` mock `GET */api/v1/projects/:projectId/prisma` (this suite only).

Layout (SVG user units, `viewBox="0 0 760 H"`): left column x=20 w=300, right column x=400 w=340. Boxes in order, each `{id, title, lines}`: `identification` (title "Identification", lines: per-source `Source: N`, total), `removed` (right, "Removed before screening": duplicates, other reasons, records not found), `screened` ("Records screened", lines: `Screened: N`, `With an outcome: M`), `excluded` (right, "Records excluded", lines: per reason), `sought` ("Reports sought for retrieval"), `not_retrieved` (right, only when full text is on), `assessed` ("Reports assessed for eligibility"), `reports_excluded` (right, reasons), `included` ("Studies included", lines: `Studies: N` or `Not verified`, `Reports: R`), `external` (right, "Selected outside prumo": count, `Screened before selection: Not recorded`). When `full_text_in_progress` a note box line "Full-text screening is in progress". Arrows run down the left column and sideways to the right-column box of the same row.

- [ ] **Step 1: Write the failing tests**

```ts
// frontend/lib/reporting/__tests__/flow.test.ts
import {describe, expect, it} from 'vitest';

import {buildFlow} from '@/lib/reporting/flow';
import type {PrismaCountsRead} from '@/services/screeningService';

const BASE: PrismaCountsRead = {
  identified: [{source: 'pubmed', count: 12}],
  identified_total: 12,
  duplicates_removed: 1,
  records_not_found: 0,
  other_removed: 1,
  externally_selected: 2,
  externally_selected_groups: [{source: 'Registry', selected_on: '2026-12-01', count: 2}],
  screened: 8,
  screened_decided: 7,
  excluded: 3,
  excluded_by_reason: [{reason: 'wrong population', count: 3}],
  excluded_reasons_differ: 0,
  excluded_without_reason: 0,
  sought_for_retrieval: 4,
  ta_included: 3,
  ta_maybe: 1,
  reports_not_retrieved: 1,
  reports_assessed: 3,
  reports_excluded_by_reason: [{reason: 'wrong outcome', count: 1}],
  reports_included: 2,
  full_text_in_progress: false,
  studies_included: null,
  studies_reconciled_at: null,
  invariant_violations: [],
} as PrismaCountsRead;

const byId = (c: PrismaCountsRead) => Object.fromEntries(buildFlow(c).boxes.map((b) => [b.id, b]));

describe('buildFlow', () => {
  it('prints the same numbers as the counts it was given', () => {
    const boxes = byId(BASE);
    expect(boxes.identification.lines.join(' ')).toContain('12');
    expect(boxes.screened.lines.join(' ')).toContain('8');
    expect(boxes.screened.lines.join(' ')).toContain('7');
    expect(boxes.excluded.lines.join(' ')).toContain('wrong population: 3');
    expect(boxes.assessed.lines.join(' ')).toContain('3');
    expect(boxes.included.lines.join(' ')).toContain('Reports: 2');
  });

  it('renders studies as Not verified when the studies slice has not verified them', () => {
    expect(byId(BASE).included.lines.join(' ')).toContain('Not verified');
    const verified = {...BASE, studies_included: 2, studies_reconciled_at: '2026-12-10T00:00:00Z'} as PrismaCountsRead;
    expect(byId(verified).included.lines.join(' ')).toContain('Studies: 2');
  });

  it('draws the external selection as a side box, not part of included', () => {
    const boxes = byId(BASE);
    expect(boxes.external.lines.join(' ')).toContain('Screened before selection: Not recorded');
    expect(boxes.included.lines.join(' ')).not.toContain('Registry');
  });

  it('omits the retrieval box when full text is off', () => {
    const off = {...BASE, reports_not_retrieved: null, reports_assessed: null, reports_excluded_by_reason: null, reports_included: null, full_text_in_progress: null} as PrismaCountsRead;
    const ids = buildFlow(off).boxes.map((b) => b.id);
    expect(ids).not.toContain('not_retrieved');
    expect(ids).not.toContain('assessed');
  });

  it('gives every box a line in the text alternative', () => {
    const flow = buildFlow(BASE);
    expect(flow.alt.length).toBe(flow.boxes.length);
  });
});
```

```tsx
// frontend/components/reporting/__tests__/PrismaDiagramView.test.tsx
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen} from '@testing-library/react';
import {http, HttpResponse} from 'msw';
import {describe, expect, it, vi} from 'vitest';

import {server} from '@/test/mocks/server';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: vi.fn().mockResolvedValue({data: {session: {access_token: 't'}}})}},
}));

import {PrismaDiagramView} from '@/components/reporting/PrismaDiagramView';

const PRISMA_URL = '*/api/v1/projects/:projectId/prisma';
const COUNTS = {
  identified: [{source: 'pubmed', count: 5}], identified_total: 5, duplicates_removed: 0,
  records_not_found: 0, other_removed: 0, externally_selected: 0, externally_selected_groups: [],
  screened: 5, screened_decided: 3, excluded: 1, excluded_by_reason: [{reason: 'x', count: 1}],
  excluded_reasons_differ: 0, excluded_without_reason: 0, sought_for_retrieval: 2, ta_included: 2,
  ta_maybe: 0, reports_not_retrieved: null, reports_assessed: null, reports_excluded_by_reason: null,
  reports_included: null, full_text_in_progress: null, studies_included: null,
  studies_reconciled_at: null, invariant_violations: [],
};

function view() {
  const client = new QueryClient({defaultOptions: {queries: {retry: false, gcTime: 0}}});
  return render(
    <QueryClientProvider client={client}>
      <PrismaDiagramView projectId="p1" />
    </QueryClientProvider>,
  );
}

describe('PrismaDiagramView', () => {
  it('renders an accessible figure with a text alternative', async () => {
    server.use(http.get(PRISMA_URL, () => HttpResponse.json({ok: true, data: COUNTS})));
    view();
    const figure = await screen.findByRole('img', {name: /PRISMA 2020 flow diagram/i});
    expect(figure.querySelector('title')).not.toBeNull();
    expect(screen.getByText(/Records screened/)).toBeInTheDocument();
  });

  it('shows a warning instead of a diagram when an invariant is broken', async () => {
    server.use(http.get(PRISMA_URL, () => HttpResponse.json({ok: true, data: {...COUNTS, invariant_violations: ['identified_total']}})));
    view();
    expect(await screen.findByRole('alert')).toHaveTextContent(/cannot be drawn/i);
    expect(screen.queryByRole('img', {name: /PRISMA 2020 flow diagram/i})).toBeNull();
  });

  it('shows a loading state then an error with retry', async () => {
    server.use(http.get(PRISMA_URL, () => HttpResponse.json({ok: false, error: {code: 'INTERNAL', message: 'boom'}}, {status: 500})));
    view();
    expect(await screen.findByRole('button', {name: /try again|retry/i})).toBeInTheDocument();
  });
});
```

- [ ] **Step 2: Run, see them fail**

Run: `npx vitest run frontend/lib/reporting/__tests__/flow.test.ts frontend/components/reporting/__tests__/PrismaDiagramView.test.tsx`
Expected: FAIL: modules `@/lib/reporting/flow` and `PrismaDiagramView` not found.

- [ ] **Step 3: Implement**

Copy keys added to `reporting.ts` (all read in this task): `tabDiagram: 'Diagram'`, `diagramTitle: 'PRISMA 2020 flow diagram'`, `diagramDesc: 'Flow of records and reports through identification, screening and inclusion.'`, `boxIdentification: 'Identification'`, `boxRemoved: 'Removed before screening'`, `boxScreened: 'Records screened'`, `boxExcluded: 'Records excluded'`, `boxSought: 'Reports sought for retrieval'`, `boxNotRetrieved: 'Reports not retrieved'`, `boxAssessed: 'Reports assessed for eligibility'`, `boxReportsExcluded: 'Reports excluded'`, `boxIncluded: 'Studies included'`, `boxExternal: 'Selected outside prumo'`, `lineScreened: 'Screened: {{n}}'`, `lineDecided: 'With an outcome: {{n}}'`, `lineDuplicates: 'Duplicates: {{n}}'`, `lineOther: 'Other reasons: {{n}}'`, `lineNotFound: 'Not found: {{n}}'`, `lineTotal: 'Total: {{n}}'`, `lineReasonCount: '{{reason}}: {{n}}'`, `lineStudies: 'Studies: {{n}}'`, `lineStudiesUnverified: 'Studies: Not verified'`, `lineReports: 'Reports: {{n}}'`, `lineBeforeSelection: 'Screened before selection: Not recorded'`, `lineInProgress: 'Full-text screening is in progress'`, `lineSource: '{{source}}: {{n}}'`, `lineCount: 'Reports: {{n}}'`, `diagramLoading: 'Loading the flow diagram'`, `diagramError: 'Could not load the flow diagram'`, `diagramBrokenTitle: 'The diagram cannot be drawn'`, `diagramBrokenBody: 'These counts do not add up, so no figure is shown: {{names}}. The Counts view lists the numbers.'`.

`frontend/lib/reporting/flow.ts`:

```ts
/** PRISMA 2020 flow model: pure layout over the server's counts. No arithmetic beyond printing. */
import {t} from '@/lib/copy';
import type {PrismaCountsRead} from '@/services/screeningService';

export interface FlowBox {
  id: string;
  title: string;
  lines: string[];
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface FlowArrow {
  from: string;
  to: string;
}
export interface FlowModel {
  boxes: FlowBox[];
  arrows: FlowArrow[];
  width: number;
  height: number;
  /** One sentence per box, for the text alternative. */
  alt: string[];
}

const LEFT = {x: 20, w: 300};
const RIGHT = {x: 400, w: 340};
const LINE = 16;
const PAD = 12;
const GAP = 28;

function fill(template: string, vars: Record<string, string | number>): string {
  return Object.entries(vars).reduce((s, [k, v]) => s.replaceAll(`{{${k}}}`, String(v)), template);
}

type Spec = {id: string; title: string; lines: string[]; col: 'left' | 'right'; row: number};

function reasonLines(items: {reason: string; count: number}[]): string[] {
  return items.map((i) => fill(t('reporting', 'lineReasonCount'), {reason: i.reason, n: i.count}));
}

function specs(c: PrismaCountsRead): Spec[] {
  const ftOn = c.reports_assessed !== null;
  const out: Spec[] = [
    {
      id: 'identification', title: t('reporting', 'boxIdentification'), col: 'left', row: 0,
      lines: [
        ...c.identified.map((s) => fill(t('reporting', 'lineSource'), {source: s.source, n: s.count})),
        fill(t('reporting', 'lineTotal'), {n: c.identified_total}),
      ],
    },
    {
      id: 'removed', title: t('reporting', 'boxRemoved'), col: 'right', row: 0,
      lines: [
        fill(t('reporting', 'lineDuplicates'), {n: c.duplicates_removed}),
        fill(t('reporting', 'lineOther'), {n: c.other_removed}),
        fill(t('reporting', 'lineNotFound'), {n: c.records_not_found}),
      ],
    },
    {
      id: 'screened', title: t('reporting', 'boxScreened'), col: 'left', row: 1,
      lines: [
        fill(t('reporting', 'lineScreened'), {n: c.screened}),
        fill(t('reporting', 'lineDecided'), {n: c.screened_decided}),
      ],
    },
    {id: 'excluded', title: t('reporting', 'boxExcluded'), col: 'right', row: 1,
      lines: [fill(t('reporting', 'lineCount'), {n: c.excluded}), ...reasonLines(c.excluded_by_reason)]},
    {id: 'sought', title: t('reporting', 'boxSought'), col: 'left', row: 2,
      lines: [fill(t('reporting', 'lineCount'), {n: c.sought_for_retrieval})]},
  ];
  if (ftOn) {
    out.push(
      {id: 'not_retrieved', title: t('reporting', 'boxNotRetrieved'), col: 'right', row: 2,
        lines: [fill(t('reporting', 'lineCount'), {n: c.reports_not_retrieved ?? 0})]},
      {id: 'assessed', title: t('reporting', 'boxAssessed'), col: 'left', row: 3,
        lines: [
          fill(t('reporting', 'lineCount'), {n: c.reports_assessed ?? 0}),
          ...(c.full_text_in_progress ? [t('reporting', 'lineInProgress')] : []),
        ]},
      {id: 'reports_excluded', title: t('reporting', 'boxReportsExcluded'), col: 'right', row: 3,
        lines: reasonLines(c.reports_excluded_by_reason ?? [])},
    );
  }
  const includedRow = ftOn ? 4 : 3;
  const reports = ftOn ? c.reports_included : c.ta_included;
  out.push({
    id: 'included', title: t('reporting', 'boxIncluded'), col: 'left', row: includedRow,
    lines: [
      c.studies_included === null
        ? t('reporting', 'lineStudiesUnverified')
        : fill(t('reporting', 'lineStudies'), {n: c.studies_included}),
      fill(t('reporting', 'lineReports'), {n: reports ?? 0}),
    ],
  });
  if (c.externally_selected > 0) {
    out.push({
      id: 'external', title: t('reporting', 'boxExternal'), col: 'right', row: includedRow,
      lines: [fill(t('reporting', 'lineCount'), {n: c.externally_selected}), t('reporting', 'lineBeforeSelection')],
    });
  }
  return out;
}

export function buildFlow(c: PrismaCountsRead): FlowModel {
  const list = specs(c);
  const rows = Math.max(...list.map((s) => s.row)) + 1;
  const heights: number[] = Array.from({length: rows}, (_, r) =>
    Math.max(...list.filter((s) => s.row === r).map((s) => PAD * 2 + LINE * (1 + s.lines.length))),
  );
  const tops: number[] = [];
  heights.reduce((y, h, r) => {
    tops[r] = y;
    return y + h + GAP;
  }, 20);
  const boxes: FlowBox[] = list.map((s) => ({
    id: s.id, title: s.title, lines: s.lines,
    x: s.col === 'left' ? LEFT.x : RIGHT.x,
    y: tops[s.row],
    w: s.col === 'left' ? LEFT.w : RIGHT.w,
    h: heights[s.row],
  }));
  const left = boxes.filter((b) => b.x === LEFT.x);
  const arrows: FlowArrow[] = [
    ...left.slice(1).map((b, i) => ({from: left[i].id, to: b.id})),
    ...boxes.filter((b) => b.x === RIGHT.x).map((b) => ({from: left.find((l) => l.y === b.y)?.id ?? left[0].id, to: b.id})),
  ];
  return {
    boxes, arrows, width: 760,
    height: tops[rows - 1] + heights[rows - 1] + 20,
    alt: boxes.map((b) => `${b.title}. ${b.lines.join('. ')}.`),
  };
}
```

`PrismaFlowDiagram.tsx` renders the model in fixed colors (white background rect, `#111827` text, `#374151` strokes, boxes `#F9FAFB`; the warning/in-progress line is plain text):

```tsx
import {t} from '@/lib/copy';
import type {FlowModel} from '@/lib/reporting/flow';

export function PrismaFlowDiagram({flow}: {flow: FlowModel}) {
  const titleId = 'prisma-flow-title';
  const descId = 'prisma-flow-desc';
  return (
    <svg
      role="img"
      aria-labelledby={`${titleId} ${descId}`}
      viewBox={`0 0 ${flow.width} ${flow.height}`}
      width={flow.width}
      height={flow.height}
      xmlns="http://www.w3.org/2000/svg"
      fontFamily="Arial, Helvetica, sans-serif"
    >
      <title id={titleId}>{t('reporting', 'diagramTitle')}</title>
      <desc id={descId}>{t('reporting', 'diagramDesc')}</desc>
      <defs>
        <marker id="prisma-arrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
          <path d="M0,0 L8,4 L0,8 z" fill="#374151" />
        </marker>
      </defs>
      <rect width={flow.width} height={flow.height} fill="#FFFFFF" />
      {flow.arrows.map((a) => {
        const from = flow.boxes.find((b) => b.id === a.from);
        const to = flow.boxes.find((b) => b.id === a.to);
        if (!from || !to) return null;
        const sideways = from.y === to.y;
        const x1 = sideways ? from.x + from.w : from.x + from.w / 2;
        const y1 = sideways ? from.y + from.h / 2 : from.y + from.h;
        const x2 = sideways ? to.x : to.x + to.w / 2;
        const y2 = sideways ? to.y + to.h / 2 : to.y;
        return <line key={`${a.from}-${a.to}`} x1={x1} y1={y1} x2={x2} y2={y2} stroke="#374151" strokeWidth={1.5} markerEnd="url(#prisma-arrow)" />;
      })}
      {flow.boxes.map((b) => (
        <g key={b.id}>
          <rect x={b.x} y={b.y} width={b.w} height={b.h} rx={4} fill="#F9FAFB" stroke="#374151" strokeWidth={1.5} />
          <text x={b.x + 12} y={b.y + 22} fontSize={13} fontWeight={700} fill="#111827">{b.title}</text>
          {b.lines.map((line, i) => (
            <text key={line} x={b.x + 12} y={b.y + 22 + 16 * (i + 1)} fontSize={12} fill="#111827">{line}</text>
          ))}
        </g>
      ))}
    </svg>
  );
}
```

`PrismaDiagramView.tsx`: calls `usePrismaCounts(projectId)`; pending renders a `Skeleton` inside `<section aria-busy="true" aria-label={t('reporting','diagramLoading')}>`; error renders `<ErrorState message={t('reporting','diagramError')} onRetry={() => void refetch()} />`; `invariant_violations.length > 0` renders `<div role="alert">` with `diagramBrokenTitle` and the filled `diagramBrokenBody` (names joined by `, `); otherwise a white card (`bg-white p-3 rounded-md border`) containing `<PrismaFlowDiagram flow={buildFlow(data)} />` and an `sr-only` `<ul>` of `flow.alt` (text alternative; sr-only, never hidden). Use `useMemo`-free code: the Compiler memoizes `buildFlow(data)`.

`sectionViews.ts`: add `{ value: 'diagram', label: t('reporting', 'tabDiagram'), urlParam: 'reportingTab' }` after Counts. `ReportingTab.tsx`: `case 'diagram': return <PrismaDiagramView projectId={projectId} />;`.

- [ ] **Step 4: Verify**

```
npx vitest run frontend/lib/reporting frontend/components/reporting frontend/components/layout
python3 scripts/fitness/check_copy_keys.py
npx knip --no-tag-hints && npx knip --no-tag-hints --production
npx tsc --noEmit -p frontend
```
Expected: pass. `buildFlow` text wrapping: box titles up to 40 characters fit 300 units at 12 to 13 px; long exclusion reasons overflow, so cap each line at 48 characters with an ellipsis if the test for a long reason in your review shows clipping (add a `clip(line, 48)` helper in `flow.ts` and a test).

- [ ] **Step 5: Commit**

```
git add frontend
git commit -m "feat(reporting): accessible PRISMA 2020 flow diagram with invariant warning

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

### Task 8: SVG and PNG export of the diagram

**seat:** frontend. Seam `outputs-diagram`.

**Files:**
- Create: `frontend/lib/reporting/exportFigure.ts`, `frontend/lib/reporting/__tests__/exportFigure.test.ts`
- Modify: `frontend/components/reporting/PrismaDiagramView.tsx`, `frontend/components/reporting/__tests__/PrismaDiagramView.test.tsx`, `frontend/lib/copy/reporting.ts`

Requests gained: none.

- [ ] **Step 1: Write the failing tests**

```ts
// frontend/lib/reporting/__tests__/exportFigure.test.ts
import {afterEach, describe, expect, it, vi} from 'vitest';

import {rasterizePng, serializeSvg} from '@/lib/reporting/exportFigure';

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50" width="100" height="50"><title>t</title><rect width="100" height="50" fill="#FFFFFF"/><text x="1" y="10">Records screened</text></svg>`;

function svgElement(): SVGSVGElement {
  const doc = new DOMParser().parseFromString(SVG, 'image/svg+xml');
  return doc.documentElement as unknown as SVGSVGElement;
}

describe('serializeSvg', () => {
  it('round-trips: the output parses back to the same text and shapes', () => {
    const text = serializeSvg(svgElement());
    const back = new DOMParser().parseFromString(text, 'image/svg+xml');
    expect(back.querySelector('parsererror')).toBeNull();
    expect(back.querySelector('text')?.textContent).toBe('Records screened');
    expect(back.querySelectorAll('rect')).toHaveLength(1);
    expect(back.documentElement.getAttribute('xmlns')).toBe('http://www.w3.org/2000/svg');
  });

  it('declares an XML header so editors open the file', () => {
    expect(serializeSvg(svgElement()).startsWith('<?xml')).toBe(true);
  });
});

describe('rasterizePng', () => {
  const realImage = globalThis.Image;
  afterEach(() => {
    globalThis.Image = realImage;
    vi.restoreAllMocks();
  });

  it('draws the svg at 2x and resolves a PNG blob', async () => {
    const drawImage = vi.fn();
    const canvas = {width: 0, height: 0, getContext: () => ({drawImage, fillStyle: '', fillRect: vi.fn()}),
      toBlob: (cb: (b: Blob | null) => void) => cb(new Blob(['png'], {type: 'image/png'}))};
    vi.spyOn(document, 'createElement').mockImplementation(((tag: string) =>
      tag === 'canvas' ? (canvas as unknown as HTMLCanvasElement) : Document.prototype.createElement.call(document, tag)) as typeof document.createElement);
    globalThis.Image = class {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_: string) { queueMicrotask(() => this.onload?.()); }
    } as unknown as typeof Image;
    URL.createObjectURL = vi.fn(() => 'blob:x');
    URL.revokeObjectURL = vi.fn();

    const blob = await rasterizePng(serializeSvg(svgElement()), 100, 50);

    expect(blob.type).toBe('image/png');
    expect(canvas.width).toBe(200);
    expect(canvas.height).toBe(100);
    expect(drawImage).toHaveBeenCalled();
  });

  it('rejects when the image fails to load', async () => {
    globalThis.Image = class {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_: string) { queueMicrotask(() => this.onerror?.()); }
    } as unknown as typeof Image;
    URL.createObjectURL = vi.fn(() => 'blob:x');
    URL.revokeObjectURL = vi.fn();
    await expect(rasterizePng(SVG, 100, 50)).rejects.toThrow();
  });
});
```

Append to `PrismaDiagramView.test.tsx`: a test that, with the ready fixture, clicking `getByRole('button', {name: 'Download SVG'})` calls the `triggerDownload` mock (`vi.mock('@/lib/download', () => ({triggerDownload: vi.fn()}))`) once with a `Blob` of `image/svg+xml` and filename `prisma-flow-p1.svg`; and `'Download PNG'` calls it with `prisma-flow-p1.png` after `rasterizePng` is mocked (`vi.mock('@/lib/reporting/exportFigure', async (orig) => ({...(await orig()), rasterizePng: vi.fn().mockResolvedValue(new Blob(['x'], {type: 'image/png'}))}))`).

- [ ] **Step 2: Run, see them fail**

Run: `npx vitest run frontend/lib/reporting/__tests__/exportFigure.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement**

`frontend/lib/reporting/exportFigure.ts`:

```ts
/** SVG serialization and PNG rasterization for the report figures (no dependency). */

const XMLNS = 'http://www.w3.org/2000/svg';

export function serializeSvg(svg: SVGSVGElement): string {
  const clone = svg.cloneNode(true) as SVGSVGElement;
  clone.setAttribute('xmlns', XMLNS);
  const body = new XMLSerializer().serializeToString(clone);
  return `<?xml version="1.0" encoding="UTF-8"?>\n${body}`;
}

export function svgBlob(text: string): Blob {
  return new Blob([text], {type: 'image/svg+xml;charset=utf-8'});
}

export function rasterizePng(svgText: string, width: number, height: number, scale = 2): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(svgBlob(svgText));
    const image = new Image();
    image.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = width * scale;
      canvas.height = height * scale;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        URL.revokeObjectURL(url);
        reject(new Error('Canvas is not available'));
        return;
      }
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('PNG encoding failed'))), 'image/png');
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('The figure could not be rendered'));
    };
    image.src = url;
  });
}
```

(The `reject` inside a promise executor callback is not a component body, so the React Compiler rule does not apply.)

In `PrismaDiagramView.tsx` add `const figureRef = useRef<HTMLDivElement>(null)` on the card wrapper and two outline `Button size="sm"` controls "Download SVG" and "Download PNG" (copy keys `downloadSvg`, `downloadPng`, `downloadError: 'Could not export the diagram'`):

```tsx
const exportSvg = () => {
  const svg = figureRef.current?.querySelector('svg');
  if (!svg) return;
  triggerDownload(svgBlob(serializeSvg(svg)), `prisma-flow-${projectId}.svg`);
};
const exportPng = () => {
  const svg = figureRef.current?.querySelector('svg');
  if (!svg || !data) return;
  const flow = buildFlow(data);
  void rasterizePng(serializeSvg(svg), flow.width, flow.height).then(
    (blob) => triggerDownload(blob, `prisma-flow-${projectId}.png`),
    () => toast.error(t('reporting', 'downloadError')),
  );
};
```

Both buttons render only in the ready, valid branch (a broken invariant exports nothing). Import `toast` from `sonner` as the other views do and `triggerDownload` from `@/lib/download`.

- [ ] **Step 4: Verify and commit**

```
npx vitest run frontend/lib/reporting frontend/components/reporting
python3 scripts/fitness/check_copy_keys.py
npx knip --no-tag-hints && npx knip --no-tag-hints --production
```
Expected: pass; `rasterizePng` and `svgBlob` each have a production caller (the view).

```
git add frontend
git commit -m "feat(reporting): export the PRISMA flow diagram as SVG and PNG

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

### Task 9: Quality Summary subview

**seat:** frontend. Seam `outputs-quality`. Needs Task 2 merged.

**Files:**
- Create: `frontend/services/qualitySummaryService.ts`, `frontend/hooks/quality/useQualitySummary.ts`, `frontend/components/quality/QualitySummaryTab.tsx`, `frontend/components/quality/TrafficLightPlot.tsx`, `frontend/components/quality/__tests__/QualitySummaryTab.test.tsx`
- Modify: `frontend/lib/query-keys/screening.ts` (+ `screening.test.ts`), `frontend/lib/copy/qa.ts`, `frontend/components/layout/sectionViews.ts`, `frontend/components/quality/QualityAssessmentInterface.tsx`

Requests gained: suites that render the Quality Summary mock `GET */api/v1/projects/:projectId/quality/summary`; `QualityAssessmentInterface` tests that open `?qaTab=summary` add it, others are unchanged.

- [ ] **Step 1: Write the failing tests**

```tsx
// frontend/components/quality/__tests__/QualitySummaryTab.test.tsx
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, within} from '@testing-library/react';
import {http, HttpResponse} from 'msw';
import {MemoryRouter} from 'react-router';
import {describe, expect, it, vi} from 'vitest';

import {server} from '@/test/mocks/server';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: vi.fn().mockResolvedValue({data: {session: {access_token: 't'}}})}},
}));

import {QualitySummaryBody} from '@/components/quality/QualitySummaryTab';

const URL_ = '*/api/v1/projects/:projectId/quality/summary';
const READY = {
  template_id: 'tpl', template_name: 'PROBAST', instrument: 'probast', status: 'ready',
  scope: 'included', in_scope: 3, not_finalized: 1,
  domains: ['Participants', 'Analysis'], overall_labels: ['High'],
  rows: [{article_id: 'a1', label: 'Smith 2024',
    cells: [{label: 'Low', tone: 'low'}, {label: 'High', tone: 'high'}],
    overall: {label: 'High', tone: 'high'}}],
};

function view(data: object, isManager = true) {
  server.use(http.get(URL_, () => HttpResponse.json({ok: true, data})));
  const client = new QueryClient({defaultOptions: {queries: {retry: false, gcTime: 0}}});
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <QualitySummaryBody projectId="p1" scope="included" templateId="tpl" isManager={isManager} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('QualitySummaryBody', () => {
  it('renders the domain by report matrix with the overall judgment', async () => {
    view(READY);
    const table = await screen.findByRole('table');
    expect(within(table).getByRole('columnheader', {name: 'Participants'})).toBeInTheDocument();
    expect(within(table).getByRole('rowheader', {name: 'Smith 2024'})).toBeInTheDocument();
    expect(within(table).getAllByText('High').length).toBeGreaterThan(0);
  });

  it('draws the traffic light with letters, not color alone', async () => {
    view(READY);
    const plot = await screen.findByRole('img', {name: /risk of bias traffic light/i});
    expect(within(plot as unknown as HTMLElement).getAllByText(/^[LUH]$/)).toHaveLength(3);
  });

  it('says how many reports are not finalized', async () => {
    view(READY);
    expect(await screen.findByText(/1 of 3 reports are not finalized/i)).toBeInTheDocument();
  });

  it('points a manager without a template to Configuration, and a member to a plain note', async () => {
    const none = {...READY, status: 'no_template', template_id: null, rows: [], domains: []};
    view(none);
    expect(await screen.findByRole('link', {name: /configuration/i})).toHaveAttribute('href', expect.stringContaining('qaTab=configuration'));
  });

  it('has a plain note for a member when there is no template', async () => {
    view({...READY, status: 'no_template', template_id: null, rows: [], domains: []}, false);
    expect(await screen.findByText(/no assessment template/i)).toBeInTheDocument();
    expect(screen.queryByRole('link', {name: /configuration/i})).toBeNull();
  });

  it('explains an unsupported instrument and a scope with no report', async () => {
    view({...READY, status: 'unsupported_instrument', rows: [], domains: []});
    expect(await screen.findByText(/traffic light is available for PROBAST/i)).toBeInTheDocument();
  });

  it('shows a no-report notice', async () => {
    view({...READY, status: 'no_reports', rows: [], domains: []});
    expect(await screen.findByText(/no reports with finalized assessments/i)).toBeInTheDocument();
  });
});
```

Add to `lib/query-keys/screening.test.ts`: `qualitySummary('p1','included','t')` starts with `screeningKeys.project('p1')` and differs by scope and template.

- [ ] **Step 2: Run, see them fail**

Run: `npx vitest run frontend/components/quality/__tests__/QualitySummaryTab.test.tsx frontend/lib/query-keys/screening.test.ts`
Expected: FAIL (module not found, `qualitySummary` missing).

- [ ] **Step 3: Implement**

`screeningKeys` gains `qualitySummary: (projectId: string, scope: ListScope, templateId: string | null) => [...screeningKeys.project(projectId), 'quality-summary', scope, templateId] as const`, so a screening write or an external-selection write refreshes it.

`qualitySummaryService.ts`:

```ts
import {apiClient} from '@/integrations/api/client';
import {toResult, type ErrorResult} from '@/lib/error-utils';
import type {ListScope} from '@/lib/scope';
import type {components} from '@/types/api/schema';

export type QualitySummaryRead = components['schemas']['QualitySummaryRead'];

export function fetchQualitySummary(
  projectId: string,
  scope: ListScope,
  templateId: string | null,
): Promise<ErrorResult<QualitySummaryRead>> {
  const query = new URLSearchParams({scope});
  if (templateId) query.set('template_id', templateId);
  return toResult(
    () => apiClient<QualitySummaryRead>(`/api/v1/projects/${projectId}/quality/summary?${query.toString()}`),
    'qualitySummaryService.fetchQualitySummary',
  );
}
```

`useQualitySummary(projectId, scope, templateId)`: `useQuery` with `screeningKeys.qualitySummary`, `enabled: Boolean(projectId)`, `queryFn` throwing `result.error` like `usePrismaCounts`.

Copy keys in `qa.ts` (read in this task): `tabSummary: 'Summary'`, `summaryLoading`, `summaryError: 'Could not load the quality summary'`, `summaryNoTemplate: 'No assessment template is active for this project.'`, `summaryNoTemplateManager: 'No assessment template is active. Enable one in Configuration.'`, `summaryOpenConfiguration: 'Open Configuration'`, `summaryUnsupported: 'The traffic light is available for PROBAST, PROBAST+AI and QUADAS-2 only.'`, `summaryNoReports: 'No reports with finalized assessments are in this scope.'`, `summaryNotFinalized: '{{n}} of {{total}} reports are not finalized and are left out.'`, `summaryOverall: 'Overall'`, `summaryReport: 'Report'`, `plotTitle: 'Risk of bias traffic light plot'`, `toneHigh: 'High'`, `toneUnclear: 'Unclear'`, `toneLow: 'Low'`, `summaryDownloadSvg: 'Download SVG'`.

`TrafficLightPlot.tsx`: SVG (`role="img"`, `<title>` = `plotTitle`), a grid of circles, one row per report and one column per domain plus Overall; circle fills `#B42318` (high), `#B54708` (unclear), `#067647` (low), `#D0D5DD` (none); the centered letter in each circle is `H`, `U`, `L` or an empty string for `none` (`aria`: each circle has a `<title>` with the full label), white letter on filled circles. Row labels to the left, domain labels along the top (rotated -45 deg). White background rect so export rasterizes. `buildPlotLayout(summary)` is not needed: compute coordinates inline.

`QualitySummaryTab.tsx` exports `QualitySummaryBody({projectId, scope, templateId, isManager})` and `QualitySummaryTab({projectId, selection, templateId, isManager})` (wraps `ScopedView` and passes `scope`). The body renders per `status`: `no_template` (manager: Notice with `<Link to={`?qaTab=configuration`}>`; member: plain note), `unsupported_instrument`, `no_reports`, `ready`. `ready` renders the not-finalized note when `not_finalized > 0` (`summaryNotFinalized` filled with `n` and `total=in_scope`), the matrix `<table>` (`<th scope="col">` per domain and Overall, `<th scope="row">` per report, each cell showing the label and a small tone letter), the plot, and a "Download SVG" button reusing `serializeSvg` and `svgBlob` from Task 8 (`quality-summary-<projectId>.svg`). Loading is a Skeleton with `aria-busy`, error is `ErrorState` with retry.

`QualityAssessmentInterface.tsx`: `type QaTab = "assessment" | "dashboard" | "summary" | "configuration"`, add `"summary"` to the allow-list array, and add before the `// assessment tab` branch:

```tsx
  if (activeTab === "summary") {
    return (
      <div className="flex h-full min-h-0 flex-col" data-testid="hitl-quality_assessment-interface">
        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          <QualitySummaryTab
            projectId={projectId}
            selection={selection}
            templateId={activeTemplate?.id ?? null}
            isManager={isManager}
          />
        </div>
      </div>
    );
  }
```

`sectionViews.ts`: add `{ value: 'summary', label: t('qa', 'tabSummary'), urlParam: 'qaTab' }` between Dashboard and Configuration. Update the file header comment to "Four tabs".

- [ ] **Step 4: Verify and commit**

```
npx vitest run frontend/components/quality frontend/lib/query-keys frontend/components/layout frontend/test
python3 scripts/fitness/check_copy_keys.py
npx knip --no-tag-hints && npx knip --no-tag-hints --production
npx tsc --noEmit -p frontend
```
Expected: pass. Existing `QualityAssessmentInterface` suites keep passing (they never open `summary`). The client no longer imports `JUDGMENT_LABELS` for this view; confirm with `grep -n "judgmentFields" frontend/components/quality/QualitySummaryTab.tsx frontend/components/quality/TrafficLightPlot.tsx` (no match).

```
git add frontend
git commit -m "feat(quality): Summary subview with matrix, traffic light and SVG export

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

### Task 10: Audit log view and export

**seat:** frontend. Seam `outputs-audit`. Needs Tasks 3 and 4 merged.

**Files:**
- Create: `frontend/services/reportingService.ts`, `frontend/lib/query-keys/reporting.ts`, `frontend/lib/query-keys/reporting.test.ts`, `frontend/hooks/reporting/useAuditPage.ts`, `frontend/components/reporting/AuditLogView.tsx`, `frontend/lib/reporting/attribution.ts`, `frontend/components/reporting/__tests__/AuditLogView.test.tsx`
- Modify: `frontend/lib/copy/reporting.ts`, `frontend/components/layout/sectionViews.ts` (Audit log entry, `managerOnly: true`), `frontend/components/reporting/ReportingTab.tsx`, `frontend/components/reporting/__tests__/ReportingTab.test.tsx`

Requests gained: `AuditLogView.test.tsx` mocks `GET */api/v1/projects/:projectId/audit` and `*/audit/export`; `ReportingTab.test.tsx` mocks `AuditLogView` (no request).

`reportingKeys` (not added to `lib/query-keys/index.ts`, same as `screeningKeys`): `all: ['reporting']`, `project(projectId)`, `audit(projectId, page)`, `methods(projectId)` is NOT here (Task 11 uses `screeningKeys.methods`).

- [ ] **Step 1: Write the failing tests**

```ts
// frontend/lib/query-keys/reporting.test.ts
import {describe, expect, it} from 'vitest';

import {reportingKeys} from '@/lib/query-keys/reporting';

describe('reportingKeys', () => {
  it('nests audit pages under the project and distinguishes pages', () => {
    expect(reportingKeys.audit('p1', 0)).toEqual([...reportingKeys.project('p1'), 'audit', 0]);
    expect(reportingKeys.audit('p1', 1)).not.toEqual(reportingKeys.audit('p1', 0));
  });
});
```

```tsx
// frontend/components/reporting/__tests__/AuditLogView.test.tsx
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {describe, expect, it, vi} from 'vitest';

import {server} from '@/test/mocks/server';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: vi.fn().mockResolvedValue({data: {session: {access_token: 't'}}})}},
}));
const triggerDownload = vi.fn();
vi.mock('@/lib/download', () => ({triggerDownload: (...a: unknown[]) => triggerDownload(...a)}));

import {AuditLogView} from '@/components/reporting/AuditLogView';
import {attribution} from '@/lib/reporting/attribution';

const AUDIT_URL = '*/api/v1/projects/:projectId/audit';
const ENTRY = {
  id: 'e1', occurred_at: '2026-12-01T10:00:00Z', source: 'agent', actor_name: 'Ana Silva',
  via: 'Claude', action: 'propose_extraction', outcome: 'applied', error_code: null,
  target_label: 'PROBAST', provider: null, model: null, prompt_tokens: null, completion_tokens: null,
};
const page = (items: object[], total: number, offset = 0) => ({items, total, limit: 50, offset});

function view() {
  const client = new QueryClient({defaultOptions: {queries: {retry: false, gcTime: 0}}});
  return render(
    <QueryClientProvider client={client}>
      <AuditLogView projectId="p1" />
    </QueryClientProvider>,
  );
}

describe('attribution', () => {
  it('reads "Ana Silva via Claude"', () => {
    expect(attribution({actor_name: 'Ana Silva', via: 'Claude'})).toBe('Ana Silva via Claude');
    expect(attribution({actor_name: 'Ana Silva', via: null})).toBe('Ana Silva');
    expect(attribution({actor_name: null, via: null})).toBe('Unknown member');
  });
});

describe('AuditLogView', () => {
  it('lists attributed rows with tool, outcome and target', async () => {
    server.use(http.get(AUDIT_URL, () => HttpResponse.json({ok: true, data: page([ENTRY], 1)})));
    view();
    expect(await screen.findByText('Ana Silva via Claude')).toBeInTheDocument();
    expect(screen.getByText('propose_extraction')).toBeInTheDocument();
    expect(screen.getByText('PROBAST')).toBeInTheDocument();
  });

  it('shows an empty state with no rows', async () => {
    server.use(http.get(AUDIT_URL, () => HttpResponse.json({ok: true, data: page([], 0)})));
    view();
    expect(await screen.findByText(/no recorded activity/i)).toBeInTheDocument();
  });

  it('pages forward and back', async () => {
    const seen: string[] = [];
    server.use(http.get(AUDIT_URL, ({request}) => {
      const offset = new URL(request.url).searchParams.get('offset') ?? '0';
      seen.push(offset);
      return HttpResponse.json({ok: true, data: page([{...ENTRY, id: `e${offset}`}], 120, Number(offset))});
    }));
    const user = userEvent.setup();
    view();
    await screen.findByText('Ana Silva via Claude');
    await user.click(screen.getByRole('button', {name: 'Next page'}));
    await waitFor(() => expect(seen).toContain('50'));
    await user.click(screen.getByRole('button', {name: 'Previous page'}));
    await waitFor(() => expect(seen.filter((o) => o === '0').length).toBeGreaterThan(0));
  });

  it('downloads the CSV through the export endpoint', async () => {
    server.use(
      http.get(AUDIT_URL, () => HttpResponse.json({ok: true, data: page([ENTRY], 1)})),
      http.get(`${AUDIT_URL}/export`, ({request}) => {
        expect(new URL(request.url).searchParams.get('format')).toBe('csv');
        return new HttpResponse('id,action\ne1,propose_extraction\n', {
          headers: {'Content-Type': 'text/csv', 'Content-Disposition': 'attachment; filename="audit-p1.csv"'},
        });
      }),
    );
    const user = userEvent.setup();
    view();
    await screen.findByText('Ana Silva via Claude');
    await user.click(screen.getByRole('button', {name: 'Export CSV'}));
    await waitFor(() => expect(triggerDownload).toHaveBeenCalledTimes(1));
    expect(triggerDownload.mock.calls[0][1]).toBe('audit-p1.csv');
  });

  it('shows an error state with retry', async () => {
    server.use(http.get(AUDIT_URL, () => HttpResponse.json({ok: false, error: {code: 'INTERNAL', message: 'x'}}, {status: 500})));
    view();
    expect(await screen.findByRole('button', {name: /try again|retry/i})).toBeInTheDocument();
  });
});
```

Add to `ReportingTab.test.tsx` a test mocking `@/components/reporting/AuditLogView` and `@/hooks/useProjectMemberRole`: a manager at `?reportingTab=audit` sees the audit view; a non-manager sees the counts panel instead (redirected silently by falling back, no toast).

- [ ] **Step 2: Run, see them fail**

Run: `npx vitest run frontend/lib/query-keys/reporting.test.ts frontend/components/reporting/__tests__/AuditLogView.test.tsx`
Expected: FAIL (modules not found).

- [ ] **Step 3: Implement**

`lib/query-keys/reporting.ts`:

```ts
/** TanStack Query keys for the Reporting section's own reads. */
export const reportingKeys = {
  all: ['reporting'] as const,
  project: (projectId: string) => [...reportingKeys.all, 'project', projectId] as const,
  audit: (projectId: string, page: number) => [...reportingKeys.project(projectId), 'audit', page] as const,
};
```

`reportingService.ts`: `AuditPageRead` and `AuditEntryRead` type aliases from `components['schemas']`; `fetchAuditPage(projectId, limit, offset)` with `apiClient<AuditPageRead>(`/api/v1/projects/${projectId}/audit?limit=${limit}&offset=${offset}`)` wrapped in `toResult(..., 'reportingService.fetchAuditPage')`; `exportAudit(projectId, format: 'csv' | 'json')` wrapping `apiBlobClient(`/api/v1/projects/${projectId}/audit/export?format=${format}`, {method: 'GET'}, `audit-${projectId}.${format}`)` in `toResult`, returning `{blob, filename}` from the `kind: 'sync'` result (any other kind is an `ApiError`-style failure: map it to `new Error('Unexpected export response')`).

`lib/reporting/attribution.ts`:

```ts
export function attribution(e: {actor_name: string | null; via: string | null}): string {
  const who = e.actor_name ?? 'Unknown member';
  return e.via ? `${who} via ${e.via}` : who;
}
```

(Replace the literal with `t('reporting','unknownMember')` and the `via` word with `t('reporting','viaClient')` template `'{{who}} via {{client}}'` so copy lives in `lib/copy`.)

Copy keys: `tabAudit: 'Audit log'`, `auditTitle: 'Audit log'`, `auditEmpty: 'No recorded activity yet.'`, `auditEmptyHint: 'Actions from connected clients and AI passes appear here.'`, `auditError: 'Could not load the audit log'`, `auditExportError: 'Could not export the audit log'`, `columnWhen: 'When'`, `columnWho: 'Who'`, `columnAction: 'Action'`, `columnOutcome: 'Outcome'`, `columnTarget: 'Target'`, `columnUsage: 'Usage'`, `usageTokens: '{{prompt}} in, {{completion}} out'`, `unknownMember: 'Unknown member'`, `viaClient: '{{who}} via {{client}}'`, `previousPage: 'Previous page'`, `nextPage: 'Next page'`, `pageRange: '{{from}} to {{to}} of {{total}}'`, `exportCsv: 'Export CSV'`, `exportJson: 'Export JSON'`.

`AuditLogView.tsx`: local `const [page, setPage] = useState(0)`; `useAuditPage(projectId, page)` (`useQuery`, `queryKey: reportingKeys.audit(projectId, page)`, `placeholderData: keepPreviousData`); states: Skeleton, `ErrorState` with retry, empty `Notice`-style block (`auditEmpty` plus hint), table (`<th scope="col">` columns When, Who, Action, Outcome, Target, Usage; the Who cell is `attribution(entry)`; the Usage cell shows tokens only for `source === 'ai'`); Previous and Next `Button`s (`size="sm" variant="outline"`, labelled "Previous page" and "Next page", disabled at the ends: `offset + limit >= total`); `Export CSV` and `Export JSON` buttons calling `exportAudit` then `triggerDownload(blob, filename)`, with `toast.error(t('reporting','auditExportError'))` on a failed result. Never render `error_code` as raw text without the outcome label (show it in a `title` attribute only).

`ReportingTab.tsx`: add `const {isManager} = useProjectMemberRole(projectId)` above the `switch` (hooks above any branch) and `case 'audit': return isManager ? <AuditLogView projectId={projectId} /> : <PrismaCountsPanel projectId={projectId} />;`. `sectionViews.ts`: `{ value: 'audit', label: t('reporting', 'tabAudit'), urlParam: 'reportingTab', managerOnly: true }`.

- [ ] **Step 4: Verify and commit**

```
npx vitest run frontend/components/reporting frontend/lib/query-keys frontend/lib/reporting frontend/components/layout
python3 scripts/fitness/check_copy_keys.py
python3 scripts/fitness/check_react_query_keys.py
npx knip --no-tag-hints && npx knip --no-tag-hints --production
npx tsc --noEmit -p frontend
```
Expected: pass.

```
git add frontend
git commit -m "feat(audit): manager audit log view with paging and CSV/JSON export

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

### Task 11: Methods view

**seat:** frontend. Seam `outputs-methods`. Needs Task 5 merged and the `ai_prescreen` slice present.

**Files:**
- Create: `frontend/lib/reporting/methodsText.ts`, `frontend/lib/reporting/__tests__/methodsText.test.ts`, `frontend/hooks/reporting/useMethodsFacts.ts`, `frontend/components/reporting/MethodsView.tsx`, `frontend/components/reporting/__tests__/MethodsView.test.tsx`
- Modify: `frontend/services/reportingService.ts` (`fetchMethodsFacts`), `frontend/lib/query-keys/screening.ts` (+ test: `methods(projectId)` under project), `frontend/lib/copy/reporting.ts`, `frontend/components/layout/sectionViews.ts`, `frontend/components/reporting/ReportingTab.tsx`

Requests gained: `MethodsView.test.tsx` mocks `GET */api/v1/projects/:projectId/reporting/methods` and the AI reads through `vi.mock('@/hooks/screening/useScreeningAi')`; the ReportingTab suite mocks `MethodsView`.

Before writing `MethodsView`, open the `ai_prescreen` mount of `AiUseStatement` in `PrismaCountsPanel.tsx` and copy its exact derivation of the `buildAiUseStatement({reviewerCount, aiVisible, keys})` arguments from `useAiState` and `useCalibration` (that slice's amendment says the purpose sentence will use `ai_visible_since`, so re-read the current signature). The Methods view must call that same function and never carry its own AI wording.

- [ ] **Step 1: Write the failing tests**

```ts
// frontend/lib/reporting/__tests__/methodsText.test.ts
import {describe, expect, it} from 'vitest';

import {buildMethodsText, type MethodsFacts} from '@/lib/reporting/methodsText';

const FACTS = {
  sources: [{source: 'pubmed', count: 10, first_imported: '2026-11-01T00:00:00Z', last_imported: '2026-11-03T00:00:00Z'}],
  dedup_bases: [{basis: 'doi', count: 2}],
  title_abstract_reviewers: 2,
  full_text_reviewers: 2,
  arbitrators: 1,
  full_text_in_progress: false,
  reports_not_retrieved: 1,
  external_groups: [{source: 'Registry', selected_on: '2026-12-01', count: 2}],
  counts: {identified_total: 10, duplicates_removed: 2, screened: 8, reports_assessed: 3, reports_included: 2},
} as unknown as MethodsFacts;

describe('buildMethodsText', () => {
  it('states sources with import dates, deduplication, reviewers and retrieval', () => {
    const text = buildMethodsText(FACTS, 'No AI pre-screening is recorded.');
    expect(text).toContain('pubmed');
    expect(text).toContain('2026-11-01');
    expect(text).toContain('doi');
    expect(text).toContain('Each title and abstract was screened by 2 reviewers');
    expect(text).toContain('1 report could not be retrieved');
    expect(text).toContain('Registry');
    expect(text).toContain('No AI pre-screening is recorded.');
  });

  it('prints "not recorded" for every fact with no stored row', () => {
    const empty = {...FACTS, sources: [], dedup_bases: [], title_abstract_reviewers: null,
      full_text_reviewers: null, reports_not_retrieved: null, external_groups: []} as unknown as MethodsFacts;
    const text = buildMethodsText(empty, null);
    expect(text).toMatch(/Sources and import dates: not recorded/);
    expect(text).toMatch(/Deduplication: not recorded/);
    expect(text).toMatch(/Reviewers per record: not recorded/);
    expect(text).toMatch(/Full-text retrieval: not recorded/);
    expect(text).toMatch(/AI use: not recorded/);
  });

  it('never mentions pending, conflict or disagreement counts', () => {
    const text = buildMethodsText(FACTS, null);
    expect(text).not.toMatch(/pending|in conflict|\d+ conflicts?/i);
  });
});
```

```tsx
// frontend/components/reporting/__tests__/MethodsView.test.tsx
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {describe, expect, it, vi} from 'vitest';

import {server} from '@/test/mocks/server';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: vi.fn().mockResolvedValue({data: {session: {access_token: 't'}}})}},
}));
vi.mock('@/hooks/screening/useScreeningAi', () => ({
  useAiState: () => ({data: undefined, isPending: false}),
  useCalibration: () => ({data: undefined, isPending: false}),
}));
const copy = vi.fn();
vi.mock('@/hooks/useCopyToClipboard', () => ({
  useCopyToClipboard: () => ({copied: false, copy}),
}));

import {MethodsView} from '@/components/reporting/MethodsView';

const URL_ = '*/api/v1/projects/:projectId/reporting/methods';
const FACTS = {
  sources: [{source: 'pubmed', count: 10, first_imported: '2026-11-01T00:00:00Z', last_imported: '2026-11-03T00:00:00Z'}],
  dedup_bases: [], title_abstract_reviewers: 2, full_text_reviewers: null, arbitrators: 1,
  full_text_in_progress: null, reports_not_retrieved: null, external_groups: [],
  counts: {identified_total: 10, duplicates_removed: 0, screened: 10, reports_assessed: null, reports_included: null},
};

function view() {
  const client = new QueryClient({defaultOptions: {queries: {retry: false, gcTime: 0}}});
  return render(
    <QueryClientProvider client={client}>
      <MethodsView projectId="p1" />
    </QueryClientProvider>,
  );
}

describe('MethodsView', () => {
  it('renders the paragraph from stored facts and copies it', async () => {
    server.use(http.get(URL_, () => HttpResponse.json({ok: true, data: FACTS})));
    const user = userEvent.setup();
    view();
    expect(await screen.findByText(/Each title and abstract was screened by 2 reviewers/)).toBeInTheDocument();
    expect(screen.getByText(/Full-text retrieval: not recorded/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', {name: 'Copy methods text'}));
    await waitFor(() => expect(copy).toHaveBeenCalledWith(expect.stringContaining('pubmed')));
  });

  it('shows an error state with retry', async () => {
    server.use(http.get(URL_, () => HttpResponse.json({ok: false, error: {code: 'INTERNAL', message: 'x'}}, {status: 500})));
    view();
    expect(await screen.findByRole('button', {name: /try again|retry/i})).toBeInTheDocument();
  });
});
```

- [ ] **Step 2: Run, see them fail**

Run: `npx vitest run frontend/lib/reporting/__tests__/methodsText.test.ts frontend/components/reporting/__tests__/MethodsView.test.tsx`
Expected: FAIL (modules not found).

- [ ] **Step 3: Implement**

Copy keys: `tabMethods: 'Methods'`, `methodsTitle: 'Methods text'`, `methodsIntro: 'Built from what prumo stored for this project. A fact with no stored row reads "not recorded".'`, `methodsCopy: 'Copy methods text'`, `methodsCopied: 'Copied'`, `methodsError: 'Could not load the methods facts'`, and the sentence templates used by `buildMethodsText`: `mSources: 'Sources and import dates: {{list}}.'`, `mSourceItem: '{{source}} ({{n}} records, imported {{from}} to {{to}})'`, `mDedup: 'Deduplication: {{n}} duplicates were removed (by {{bases}}).'`, `mReviewersTa: 'Each title and abstract was screened by {{n}} reviewers.'`, `mReviewersTaOne: 'Each title and abstract was screened by 1 reviewer.'`, `mReviewersFt: 'Each full text was assessed by {{n}} reviewers.'`, `mReviewersLine: 'Reviewers per record: {{list}}'`, `mConflict: 'Disagreements were resolved by one of {{n}} arbitrators.'`, `mRetrieval: 'Full-text retrieval: {{n}} reports could not be retrieved.'`, `mRetrievalOne: 'Full-text retrieval: 1 report could not be retrieved.'`, `mExternal: 'External selection: {{n}} reports were selected outside prumo ({{list}}).'`, `mAi: 'AI use: {{text}}'`, `mNotRecorded: 'not recorded'`, `mNoAi: 'No AI pre-screening is recorded.'`.

The tests expect the line labels "Sources and import dates:", "Deduplication:", "Reviewers per record:", "Full-text retrieval:", "AI use:" for the not-recorded case, and the sentence "Each title and abstract was screened by 2 reviewers" plus "1 report could not be retrieved" for the recorded case: so when the fact exists the reviewer line is the two sentences and when missing it is `Reviewers per record: not recorded.`; the retrieval sentence for one report is `Full-text retrieval: 1 report could not be retrieved.` (adjust the templates so the substring `1 report could not be retrieved` appears exactly).

`frontend/lib/reporting/methodsText.ts` exports `type MethodsFacts = components['schemas']['MethodsFactsRead']` and `buildMethodsText(facts: MethodsFacts, aiText: string | null): string`: pure, joins the lines with a blank-free space, uses `fill` (extract the `fill` helper from `flow.ts` into `lib/reporting/fill.ts` and import it in both so there is one copy), formats dates with `slice(0, 10)`, never reads `counts` fields other than numbers it prints (identified, removed, screened, assessed, included are allowed; there is no pending or conflict field to read). The AI line is `mAi` filled with `aiText`, or `AI use: not recorded` when `aiText` is `null` and the AI reads themselves failed, or `mNoAi` text when the AI reads succeeded with no AI state.

`MethodsView.tsx`: `useMethodsFacts(projectId)` (key `screeningKeys.methods(projectId)`, queryFn like the others), the AI sentence from `useAiState` and `useCalibration` through the same `buildAiUseStatement` call the Counts panel makes (see the note above); pending renders a Skeleton, error an `ErrorState` with retry; ready renders the paragraph in a `<p className="whitespace-pre-wrap">` plus a `Button size="sm" variant="outline"` "Copy methods text" calling `copy(text)` from `useCopyToClipboard` (shows `methodsCopied` while `copied`).

`sectionViews.ts`: `{ value: 'methods', label: t('reporting', 'tabMethods'), urlParam: 'reportingTab' }` between Diagram and Audit log; `ReportingTab.tsx`: `case 'methods': return <MethodsView projectId={projectId} />;`.

- [ ] **Step 4: Verify and commit**

```
npx vitest run frontend/components/reporting frontend/lib/reporting frontend/lib/query-keys frontend/components/layout
python3 scripts/fitness/check_copy_keys.py
python3 scripts/fitness/check_react_query_keys.py
npx knip --no-tag-hints && npx knip --no-tag-hints --production
npx tsc --noEmit -p frontend
```
Expected: pass.

```
git add frontend
git commit -m "feat(reporting): copyable methods text from stored facts

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

### Task 12: End-to-end block and final gates

**seat:** frontend. All seams.

**Files:**
- Modify: `frontend/e2e/flows/screening.ui.e2e.ts` (trailing serial block; the `ai_prescreen` slice also appends one: add yours after it)
- Modify: `.github/cspell-words.txt` (any new word the spell check reports)
- Modify (only if stale): `docs/` pages that name the "PRISMA report" label: `grep -rn "PRISMA report" docs frontend --include=*.md --include=*.ts --include=*.tsx`

Requests: Playwright uses the real backend; no Celery worker is needed (reads only).

- [ ] **Step 1: Write the failing e2e block**

Append to `screening.ui.e2e.ts` (reuse the file's existing imports and helpers: `test`, `expect`, `loginViaUiAs`, `resetScreeningProject`, `SCREENING_PROJECT_ID`, `OWNER_EMAIL`, `REVIEWER_B_EMAIL`, `FIXTURE_PASSWORD`, the local `apiGet<T>(path, token)` and `PRISMA_URL`; if a name differs, use the file's real one):

```ts
test.describe.serial('Reporting outputs', () => {
  test.beforeAll(async () => {
    await resetScreeningProject();
  });

  test('Counts stays the default and the section is labelled Reporting', async ({page}) => {
    await loginViaUiAs(page, OWNER_EMAIL, FIXTURE_PASSWORD);
    await page.goto(`/projects/${SCREENING_PROJECT_ID}?tab=prisma`);
    await expect(page.getByRole('heading', {name: 'PRISMA counts', exact: true})).toBeVisible();
    await expect(page.getByRole('tab', {name: 'Counts', exact: true})).toHaveAttribute('aria-selected', 'true');
  });

  test('Diagram renders an accessible figure and exports SVG', async ({page}) => {
    await loginViaUiAs(page, OWNER_EMAIL, FIXTURE_PASSWORD);
    await page.goto(`/projects/${SCREENING_PROJECT_ID}?tab=prisma&reportingTab=diagram`);
    await expect(page.getByRole('img', {name: /PRISMA 2020 flow diagram/i})).toBeVisible();
    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', {name: 'Download SVG', exact: true}).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe(`prisma-flow-${SCREENING_PROJECT_ID}.svg`);
  });

  test('Methods shows a copyable paragraph with not-recorded facts', async ({page}) => {
    await loginViaUiAs(page, OWNER_EMAIL, FIXTURE_PASSWORD);
    await page.goto(`/projects/${SCREENING_PROJECT_ID}?tab=prisma&reportingTab=methods`);
    await expect(page.getByRole('button', {name: 'Copy methods text', exact: true})).toBeVisible();
    await expect(page.getByText(/not recorded/i).first()).toBeVisible();
  });

  test('Audit log is a manager view and exports CSV', async ({page}) => {
    await loginViaUiAs(page, OWNER_EMAIL, FIXTURE_PASSWORD);
    await page.goto(`/projects/${SCREENING_PROJECT_ID}?tab=prisma&reportingTab=audit`);
    await expect(page.getByRole('heading', {name: 'Audit log', exact: true})).toBeVisible();
    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', {name: 'Export CSV', exact: true}).click();
    expect((await downloadPromise).suggestedFilename()).toBe(`audit-${SCREENING_PROJECT_ID}.csv`);
  });

  test('a reviewer cannot read the audit log (403) and sees no Audit log tab', async ({page, request}) => {
    await loginViaUiAs(page, REVIEWER_B_EMAIL, FIXTURE_PASSWORD);
    await page.goto(`/projects/${SCREENING_PROJECT_ID}?tab=prisma`);
    await expect(page.getByRole('tab', {name: 'Audit log', exact: true})).toHaveCount(0);
    const token = await page.evaluate(() => {
      const key = Object.keys(localStorage).find((k) => k.includes('auth-token'));
      return key ? (JSON.parse(localStorage.getItem(key) ?? '{}').access_token as string) : '';
    });
    const resp = await request.get(`/api/v1/projects/${SCREENING_PROJECT_ID}/audit`, {
      headers: {Authorization: `Bearer ${token}`},
    });
    expect(resp.status()).toBe(403);
  });

  test('Quality Summary is reachable after Dashboard', async ({page}) => {
    await loginViaUiAs(page, OWNER_EMAIL, FIXTURE_PASSWORD);
    await page.goto(`/projects/${SCREENING_PROJECT_ID}?tab=quality&qaTab=summary`);
    await expect(page.getByRole('tab', {name: 'Summary', exact: true})).toHaveAttribute('aria-selected', 'true');
  });
});
```

If the file's existing helpers already expose the bearer token (for example an `authHeaders(token)` from `e2e/_fixtures`), use that instead of reading `localStorage`, and use the API request context's configured `baseURL` convention of the neighbouring tests for the audit request (the precedent in this file is the local `apiGet`). Run the block before the implementation on a fresh checkout to see it fail (`npx playwright test frontend/e2e/flows/screening.ui.e2e.ts -g "Reporting outputs"`): expected failures on the missing tabs.

- [ ] **Step 2: Run the block after tasks 1 to 11 and fix real failures**

Run: `npx playwright test frontend/e2e/flows/screening.ui.e2e.ts -g "Reporting outputs"` per the repo's e2e command (check `package.json` scripts: `grep -n '"e2e' package.json`).
Expected: the six tests pass. Diagram on the clean reset state (4 articles, none enrolled: `screened 0`, `other_removed 4`) must draw (invariants hold) with `Records screened` showing 0.

- [ ] **Step 3: Final gates**

```
npx vitest run
python3 scripts/fitness/check_copy_keys.py
python3 scripts/fitness/check_react_query_keys.py
npx knip --no-tag-hints && npx knip --no-tag-hints --production
npx tsc --noEmit -p frontend
cd "$WT/backend" && uv run ruff check . && uv run pytest tests/unit tests/integration/test_prisma_counts.py tests/integration/test_audit_endpoint.py tests/integration/test_quality_summary_endpoint.py tests/integration/test_reporting_methods.py -q -p no:randomly
cd "$WT" && PATH="$PWD/backend/.venv/bin:$PATH" bash scripts/fitness/run_all.sh
```
Expected: everything green; `git diff --stat dev -- backend/alembic frontend/types/api/schema.d.ts` shows no file under `backend/alembic`.

- [ ] **Step 4: Commit**

```
git add frontend .github docs
git commit -m "test(reporting): end-to-end block for diagram, methods, audit and quality summary

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

## Acceptance map

| Spec 5.10 acceptance item | Where it is proven |
|---|---|
| Fixtures for pending, conflict, full text off, not retrieved, external selection, two reports of one study | `build_review_scope` (pending, FT conflict, not retrieved, full-text exclusion) in Tasks 1 and 5; `turn_full_text_off` in Task 5; external groups in Tasks 5 and 7 (`flow.test.ts` side box); two reports of one study is the `studies` slice's `studies_included < reports_included` case, rendered in Task 7 (`Studies: 2` beside `Reports: 3` test input) |
| Diagram numbers equal the table | Task 7 `flow.test.ts` prints the same fields the Counts table reads; Task 5 `counts == /prisma` equality; Task 1 `screened_decided == excluded + sought` |
| Non-manager 403 on audit | Task 3 `test_non_member_is_refused`/`test_non_manager_member_gets_403`, Task 4 export, Task 12 e2e |
| No audit row leaks another project | Task 3 `test_rows_of_another_project_never_appear` (project scope in both UNION arms and the template join) |
| SVG/PNG export round-trips | Task 8 `serializeSvg` round-trip and `rasterizePng` tests; Task 12 download event |
| Broken-invariant fixture renders the warning | Task 1 `test_prisma_invariants.py` (server) and Task 7 `PrismaDiagramView` alert test |
| Audit CSV/JSON export | Task 4 (backend) and Task 10 (client) |
| Serializer proves no `input`/`before`/`after` | Task 3 `test_entry_model_has_no_payload_fields` plus the seeded-secret response test; Task 4 export test |
| States: diagram loading/error; audit empty + paginated; quality summary no template (Configuration link for a manager) and no report in scope | Tasks 7, 10 and 9 respectively |
| Blind review: no pending, conflict or peer decision | Task 1 (`no pending/conflict field`), Task 5 `test_viewer_reads_the_same_facts_as_the_manager`, Task 11 `methodsText` test (never prints pending or conflict), Task 2 aggregate `not_finalized` only |
| Navigation: prisma relabelled Reporting, `R` unchanged, Quality Summary after Dashboard | Tasks 6 and 9 |

## Migration checklist

No migration. Proof: (1) every new table read is an existing model (`Article`, `ArticleDuplicateVerdict`, `AgentAction`, `AiUsageLedger`, `PersonalAccessToken`, `ProjectMember`, `ProjectExtractionTemplate`, extraction runs through the export layout) and no task adds a column, constraint, index or function; (2) the only schema changes are Pydantic read models, which change `openapi.json` and `schema.d.ts` but not the database; (3) at the end `cd "$WT/backend" && uv run alembic heads` must still print the head left by the `studies` slice (`0100_related_publications`) and `git diff dev --stat -- backend/alembic` must be empty; (4) if review finds the audit UNION too slow, the fix is an index in a new migration `0101_audit_indexes` (down_revision `0100_related_publications`, plus the head pin in `test_migration_roundtrip.py`), added as a separate task and not assumed here (`agent_actions` already indexes `project_id`, and `ai_usage_ledger` indexes `project_id, created_at`).

## Assumptions about earlier slices

Symbols this plan relies on. If any is named differently when the slice lands, change only the call site named in the task.

- **`studies`:** `PrismaCountsRead.studies_included: int | None` and `studies_reconciled_at: str | None` (Tasks 1 and 7; Task 1's `studies_included` invariant and the fixture sweeps include them). The `StudiesReconciliation` block in `PrismaCountsPanel` stays untouched.
- **`ai_prescreen`:** `useAiState(projectId)` and `useCalibration(projectId)` from `frontend/hooks/screening/useScreeningAi.ts`; `buildAiUseStatement({reviewerCount, aiVisible, keys}) -> string | null` in `frontend/lib/screening/aiStatement.ts`; the `AiUseStatement` mount in `PrismaCountsPanel` (Task 11 copies its argument derivation). Its trailing serial block in `screening.ui.e2e.ts` precedes ours.
- **`overview`:** `screeningKeys` still exports `prisma`, `project`, `scope`; the shell `ProjectView.tsx` no longer has the `comingSoon` branch for `prisma`.
- **`external` (merged):** `externally_selected`, `externally_selected_groups` on `PrismaCountsRead`; `ArticleScopeName` `external`.
- **`routing`, `scope_api`, `entry`, `scope_ui`, `fulltext` (merged):** `article_scope_service.resolve_scope`, `useScopeSelection`, `ScopedView`, `reviewer_count_of`, `full_text_in_progress`, `HITLActiveTemplateBar`.
- **Platform (existing, unchanged):** `ExtractionExportService.resolve_layout(... mode=ExportMode.CONSENSUS ...)` and `ExportLayout.appraisal`; `display_value`; `owned_template`; `profile_names`; `triggerDownload`; `apiBlobClient`; `useCopyToClipboard`; `usePrismaCounts`; test helpers `build_review_scope`, `turn_full_text_off`, `make_project`, `add_member`, `client_as`, `_seed_finalized_qa_run`.

## Panel amendments

(Reserved for the plan panel.)

## Panel amendments (2026-12-20) — binding, they override the task text

Where a snippet and the tree disagree, the tree wins; open every helper first.

### Blocking

1. **T4** `export_audit`: `response_model=None`, annotation
   `-> Response | ApiResponse[T]` (precedent `articles_export.py:80-93`).
2. **T4/T10** JSON export is served as `application/octet-stream`
   (`apiBlobClient` treats 200 `application/json` as an error); add a JSON
   download test in T10.
3. **T4/T10** no `X-Audit-Truncated` header. Over the cap the export answers
   `422 AUDIT_EXPORT_TOO_LARGE` (precedent `ExportTooLargeError`); the UI says
   so. Never a silently incomplete file.
4. **T3** delete `AuditRepository.all_rows` (no production caller). Add an
   `ai_usage_ledger` seed test and a cross-project ledger test (INSERT pattern
   of `test_ai_usage_ledger.py`). In the UNION use `null()` /
   `cast(null(), <type>)`, never `literal(None)`.
5. **T2** when the template's `derived_labels` is non-empty, emit those
   columns as the overalls (as the Excel export does), not `row.overall`.
   `ExtractionExportService(db, str(user_id))`. The cross-project 404 test
   uses `make_project`; skip when the QA fixture returns `None`. A template
   with no active version maps to `no_template`, not a 404. `judgment_tone`
   derives from `_SEVERITY_RANK` / `_DISPOSITION_LABELS_CF`
   (`appraisal_summary.py`), so "No information" is tone `none`.
6. **T9/T10/T11** `refetchOnMount: 'always'` on `useQualitySummary`,
   `useMethodsFacts`, `useAuditPage` (precedent `usePrismaCounts.ts:16`), with
   rows in `screeningQueries.remount.test.tsx`.
7. **T10** the role hook mounts only inside an `AuditGate` child used by the
   audit sub-view (a top-level `useProjectMemberRole` in `ReportingTab` breaks
   `ProjectView.screeningTabs.test.tsx`, which has no `AuthProvider`).
8. **T9** link to `/projects/${projectId}?tab=quality&qaTab=configuration`;
   assert the full href.
9. **T11** a failed or loading AI read never becomes a publication claim:
   show `ErrorState` and disable Copy until `useAiState` and `useCalibration`
   resolve; "No AI pre-screening is recorded" only after a successful read.
   Use the amended `buildAiUseStatement` (`ai_visible_since`). **Default:**
   the Methods AI sentence is provenance and purpose only for EVERY role (one
   publication text per project); calibration figures stay in the manager's
   Counts statement. Never emit "no blind sample" when figures are merely
   hidden. Add a non-manager test. T11 waits for `ai_prescreen` in dev.
10. **T5/T1** facts must equal the diagram:
    - source counts come from `counts.identified`; query only the date range;
    - dedup counts join the live predicate
      (`duplicate_predicates.removed_duplicate`), the remainder stated as
      "matched at import";
    - extend `test_reviewer_prisma_is_blind_to_a_peer_decision`
      (`test_prisma_counts.py:245`) with `screened_decided`, and add a
      two-project pending-versus-conflict parity test (`build_review_scope`
      has T/A reviewer count 1, so build the T/A conflict explicitly);
    - `_counts()` fixture: no phantom `externally_selected`, include
      `studies_included`; `ScreeningBox(` constructors at
      `test_prisma_screening_box.py:30,41` and `test_prisma_endpoint_unit.py`
      gain `decided=`; `_get_prisma` returns a Response.

### Real signatures

11. `FULL_TEXT`, `TITLE_ABSTRACT` from `app.models.screening`;
    `reviewer_count_of(settings, phase)` from `app.services.screening_settings`;
    `ArticleDuplicateVerdict` in `app.models.article_duplicate`;
    `ProjectMember`/`ProjectMemberRole` in `app.models.project`; arbitrators
    via `public.is_project_arbitrator` semantics (manager or consensus);
    `owned_template(db, *, project_id, template_id, kind=None,
    for_update=False)`; `_seed_finalized_qa_run` is private to
    `test_extraction_export_appraisal_summary.py:105` and always uses
    `SEED.primary_project` (move it to a shared helper in the task that first
    reuses it); PAT rows via `helpers/pat_rows.insert_pat_row`;
    `profile_names` returns full names only (no email);
    endpoints return `ApiResponse.success(data, trace_id=...)` as `prisma.py`.

### Defaults, cuts, advisories

12. **Default:** Quality Summary shows the table for EVERY instrument and the
    traffic-light plot only for PROBAST, PROBAST+AI and QUADAS-2 (spec §5.10).
13. Cut `not_finalized` and its note (duplicates the scope bar's exportable
    count), the invariants that hold by construction (keep `identified_total`,
    the negative checks and the `reports_assessed` identity; verify
    `identified_total` against `count_enrolled` before shipping it, since a
    false positive hides a correct diagram), and `attribution.ts` (inline).
14. `ReportingTab` resolves its view through `getSectionViews` /
    `defaultSectionView`, no second switch. Clip long exclusion reasons
    unconditionally. Scope the T7 text query to the list or the SVG. The
    external-selection arrow flows INTO "included". "Disagreements were
    resolved by…" only when reviewers > 1; no sentence duplicated between the
    AI statement and the methods text.
15. T12 E2E uses the file's `apiGet`/`login`/`authHeaders` helpers; adds a PNG
    download check on the magic bytes only if an existing spec already asserts
    downloads, else asserts through the API. T5 compares `body["data"]`.
16. Before the PR: `check_file_size.py` without `--warn-only`,
    `uv run pytest tests/unit/scripts -q`, fitness scripts individually.
