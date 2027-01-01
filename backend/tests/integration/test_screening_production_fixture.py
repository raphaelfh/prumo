"""What production reads today must read the same after who-decides is derived from dated rows.

The production fixture: one project, one reviewer per record, twelve title/abstract
assignments, one include and one exclude. The expected values were captured from the code
that derived outcomes from the reviewer counts, except PRISMA's screened (then 12, every
assignment) and not yet screened, and the queue's order (then the oldest enrollment first).
The fixture holds the choice rows the 0111 upgrade writes for such a project.
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.main import app
from app.models.screening import FULL_TEXT, TITLE_ABSTRACT, ScreeningPolicy
from tests.integration.conftest import SEED
from tests.integration.helpers.engine_setup import client_as
from tests.integration.helpers.screening_fixtures import (
    add_decision,
    add_member,
    enroll_articles,
    make_screening_article,
    queue_order,
)
from tests.integration.helpers.shared_fixtures import make_project

MANAGER = SEED.primary_profile
ENROLLED = datetime(2026, 1, 2, 3, 0, tzinfo=UTC)
_UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")


@dataclass
class Fixture:
    project_id: UUID
    answerer: UUID
    assignments: list[UUID]
    names: dict[str, str]  # every id of the fixture -> a stable label


async def _production(db: AsyncSession) -> Fixture:
    project_id = await make_project(db)
    await db.execute(
        text("UPDATE public.projects SET eligibility_criteria = CAST(:c AS jsonb) WHERE id = :p"),
        {"c": '{"inclusion": ["Adults"], "exclusion": ["Wrong population"]}', "p": str(project_id)},
    )
    answerer = await add_member(db, project_id, "reviewer")
    names = {str(project_id): "project", str(answerer): "answerer", str(MANAGER): "manager"}
    assignments: list[UUID] = []
    for n in range(1, 13):
        at = ENROLLED + timedelta(minutes=n)
        article = await make_screening_article(
            db, project_id, title=f"Record {n:02d}", created_at=at
        )
        [assignment] = await enroll_articles(db, project_id, [article], by=MANAGER, enrolled_at=at)
        assignments.append(assignment)
        names |= {str(article): f"article {n}", str(assignment): f"assignment {n}"}
    for n, decision, reason in ((0, "include", None), (1, "exclude", "Wrong population")):
        row = await add_decision(
            db,
            assignments[n],
            answerer,
            decision,
            reason=reason,
            created_at=ENROLLED + timedelta(hours=n + 1),
        )
        names[str(row)] = f"decision {n + 1}"
    db.add_all(
        ScreeningPolicy(
            project_id=project_id,
            phase=phase,
            decides=decides,
            created_at=ENROLLED + timedelta(minutes=1),
        )
        for phase, decides in ((TITLE_ABSTRACT, "one_person"), (FULL_TEXT, "none"))
    )
    await db.flush()
    return Fixture(project_id, answerer, assignments, names)


async def _untouched(db: AsyncSession) -> Fixture:
    """No choice and no assignment."""
    project_id = await make_project(db)
    names = {str(project_id): "project", str(MANAGER): "manager"}
    for n in range(1, 4):
        article = await make_screening_article(
            db, project_id, title=f"Record {n:02d}", created_at=ENROLLED + timedelta(minutes=n)
        )
        names[str(article)] = f"article {n}"
    return Fixture(project_id, MANAGER, [], names)


async def _get(db: AsyncSession, fixture: Fixture, user: UUID, path: str) -> Any:
    """The data of one GET, its ids replaced by the fixture's labels."""
    try:
        async with client_as(str(user), db) as client:
            response = await client.get(f"/api/v1{path}")
    finally:
        app.dependency_overrides.clear()
    assert response.status_code == 200, response.text
    raw = json.dumps(response.json()["data"])
    return json.loads(_UUID.sub(lambda m: fixture.names.get(m[0], m[0]), raw))


_NO_REPORTS = dict.fromkeys(
    (
        "reports_not_retrieved",
        "reports_assessed",
        "reports_excluded_by_reason",
        "reports_included",
        "full_text_in_progress",
        "studies_included",
        "studies_reconciled_at",
        "studies_reconciled_reports",
        "studies_current_reports",
    )
)


def _prisma(total: int, **counts: Any) -> dict[str, Any]:
    source = {
        "source": "manual",
        "count": total,
        "label": None,
        "kind": None,
        "first_searched_on": None,
        "last_searched_on": None,
        "first_imported": "2026-01-02T03:01:00Z",
        "last_imported": f"2026-01-02T03:{total:02d}:00Z",
        "unsearched_count": total,
        "first_unsearched_import": "2026-01-02T03:01:00Z",
        "last_unsearched_import": f"2026-01-02T03:{total:02d}:00Z",
    }
    nothing = dict.fromkeys(
        (
            "duplicates_removed",
            "records_not_found",
            "other_removed",
            "externally_selected",
            "screened",
            "not_yet_screened",
            "screened_decided",
            "excluded",
            "excluded_reasons_differ",
            "excluded_without_reason",
            "sought_for_retrieval",
            "ta_included",
            "ta_maybe",
        ),
        0,
    )
    return {
        "identified": [source],
        "identified_total": total,
        "externally_selected_groups": [],
        "excluded_by_reason": [],
        "invariant_violations": [],
        **_NO_REPORTS,
        **nothing,
        **counts,
    }


_PRODUCTION_PRISMA = _prisma(
    12,
    screened=2,
    not_yet_screened=10,
    screened_decided=2,
    excluded=1,
    excluded_by_reason=[{"reason": "Wrong population", "count": 1}],
    sought_for_retrieval=1,
    ta_included=1,
)
_UNTOUCHED_PRISMA = _prisma(3, other_removed=3)


def _methods(prisma: dict[str, Any], **facts: Any) -> dict[str, Any]:
    return {
        "sources": prisma["identified"],
        "dedup_bases": [],
        "duplicates_by_rule": 0,
        "duplicates_by_person": 0,
        "duplicate_rule_version": None,
        "full_text_in_progress": None,
        "reports_not_retrieved": None,
        "external_groups": [],
        "counts": prisma,
        **facts,
    }


def _scope(ids: list[str], screening: str) -> dict[str, Any]:
    return {
        "scope": "included",
        "ids": ids,
        "count": len(ids),
        "screening": screening,
        "awaiting_full_text": 0,
        "external_selected": 0,
    }


def _overview(
    *,
    roles: tuple[bool, bool, bool],
    protocol: tuple[int, int],
    total: int,
    screening: dict[str, Any],
    in_scope: int,
    action: tuple[str, str],
) -> dict[str, Any]:
    stage = {"active_templates": 0, "in_scope": in_scope, "published": 0}
    return {
        **dict(zip(("can_manage", "can_review", "can_arbitrate"), roles, strict=True)),
        "protocol": {
            "inclusion_criteria": protocol[0],
            "exclusion_reasons": protocol[1],
            "needed_missing": 16,
            "needed_total": 16,
            "to_register": 7,
        },
        "references": {"total": total, "removed_duplicates": 0},
        "screening": screening,
        "full_text": {
            "enabled": False,
            "missing_pdfs": None,
            "progress": None,
        },
        "extraction": stage,
        "quality": stage,
        "next_action": {"label_key": action[0], "href": action[1]},
    }


def _production_overview(roles: tuple[bool, bool, bool]) -> dict[str, Any]:
    return _overview(
        roles=roles,
        protocol=(1, 1),
        total=12,
        screening={
            "configured": True,
            "title_abstract": {
                "team": {"enrolled": 12, "decided": 2},
                "personal": {"to_screen": 10, "conflicts_for_you": 0},
            },
        },
        in_scope=1,
        action=("screen_title_abstract", "?tab=screening&screeningTab=title_abstract"),
    )


# (article number) -> (decision, exclusion reason, answered at)
_ANSWERS = {
    1: ("include", None, "2026-01-02T04:00:00Z"),
    2: ("exclude", "Wrong population", "2026-01-02T05:00:00Z"),
}
_STATUS = {"include": "included", "exclude": "excluded"}


def _row(n: int, rank: int, *, mine: bool) -> dict[str, Any]:
    decision, reason, _ = _ANSWERS.get(n, (None, None, None))
    return {
        "article_id": f"article {n}",
        "assignment_id": f"assignment {n}",
        "phase": "title_abstract",
        "queue_rank": rank,
        "title": f"Record {n:02d}",
        "first_author": None,
        "publication_year": None,
        "journal_title": None,
        "pmid": None,
        "doi": None,
        "ingestion_source": None,
        "has_pdf": False,
        "status": _STATUS[decision] if decision else "to_screen",
        "my_decision": decision if mine else None,
        "my_exclusion_reason": reason if mine else None,
        "outcome": decision,
        "outcome_exclusion_reason": reason,
        "outcome_kind": "solo" if decision else None,
        "ta_outcome": None,
        "ta_outcome_kind": None,
        "ta_reviewer_count": None,
    }


def _assignment(n: int, *, mine: bool) -> dict[str, Any]:
    decision, reason, at = _ANSWERS.get(n, (None, None, None))
    answer = {
        "id": f"decision {n}",
        "decision": decision,
        "exclusion_reason": reason,
        "rationale": None,
        "created_at": at,
    }
    peer = {**answer, "reviewer_id": "answerer", "reviewer_name": "Screening Test User"}
    return {
        "id": f"assignment {n}",
        "project_id": "project",
        "article": {
            "id": f"article {n}",
            "title": f"Record {n:02d}",
            **dict.fromkeys(
                (
                    "abstract",
                    "authors",
                    "journal_title",
                    "publication_year",
                    "pmid",
                    "doi",
                    "mesh_terms",
                    "keywords",
                    "article_type",
                    "language",
                )
            ),
        },
        "status": "decided" if decision else "awaiting_me",
        "my_decision": answer if decision and mine else None,
        "outcome": {
            "kind": "solo",
            "decision": decision,
            "exclusion_reason": reason,
            "reasons_differ": False,
            "settled_by_me": False,
        }
        if decision
        else None,
        "peer_decisions": [peer] if decision and not mine else [],
        "exclusion_reasons": ["Wrong population"],
    }


def _pinned(got: Any, expected: Any) -> Any:
    """``got`` cut down to the keys ``expected`` names: a later, additive field is no change."""
    if isinstance(expected, dict) and isinstance(got, dict):
        return {k: _pinned(got.get(k, "<absent>"), v) for k, v in expected.items()}
    if isinstance(expected, list) and isinstance(got, list) and len(got) == len(expected):
        return [_pinned(g, e) for g, e in zip(got, expected, strict=True)]
    return got


async def _check(
    db: AsyncSession, fixture: Fixture, user: UUID, path: str, expected: dict[str, Any]
) -> None:
    assert _pinned(await _get(db, fixture, user, path), expected) == expected, path


async def test_production_reads_the_same_rows_assignments_scope_and_overview(
    db_session: AsyncSession,
) -> None:
    f = await _production(db_session)
    base = f"/projects/{f.project_id}"
    for user, mine in ((MANAGER, False), (f.answerer, True)):
        records = {
            "phase": "title_abstract",
            "reviewer_count": 1,
            "inclusion_criteria": ["Adults"],
            "exclusion_reasons": ["Wrong population"],
            "rows": [
                _row(f.assignments.index(assignment) + 1, rank, mine=mine)
                for rank, assignment in enumerate(queue_order(f.assignments))
            ],
            "removed_duplicate_ids": [],
        }
        path = f"{base}/screening/records?phase=title_abstract"
        await _check(db_session, f, user, path, records)
        for n in (1, 2, 3):
            path = f"/screening/assignments/{f.assignments[n - 1]}"
            await _check(db_session, f, user, path, _assignment(n, mine=mine))
    scope = _scope(["article 1"], "configured")
    await _check(db_session, f, MANAGER, f"{base}/articles/scope", scope)
    manager_view = _production_overview((True, True, True))
    await _check(db_session, f, MANAGER, f"{base}/overview", manager_view)
    reviewer_view = _production_overview((False, True, False))
    await _check(db_session, f, f.answerer, f"{base}/overview", reviewer_view)


async def test_production_reads_the_same_prisma_protocol_page_and_methods(
    db_session: AsyncSession,
) -> None:
    f = await _production(db_session)
    base = f"/projects/{f.project_id}"
    await _check(db_session, f, MANAGER, f"{base}/prisma", _PRODUCTION_PRISMA)
    began = {"screening_began_at": "2026-01-02T03:01:00Z"}
    await _check(db_session, f, MANAGER, f"{base}/protocol", began)
    methods = _methods(
        _PRODUCTION_PRISMA,
        eligibility_changes_after_screening={"count": 0, "dates": [], "recorded_from": None},
    )
    await _check(db_session, f, MANAGER, f"{base}/reporting/methods", methods)


async def test_an_untouched_project_reads_the_same(db_session: AsyncSession) -> None:
    f = await _untouched(db_session)
    base = f"/projects/{f.project_id}"
    await _check(db_session, f, MANAGER, f"{base}/articles/scope", _scope([], "unconfigured"))
    overview = _overview(
        roles=(True, True, True),
        protocol=(0, 0),
        total=3,
        # A first answer may start screening: the records wait for whoever can review.
        screening={
            "configured": False,
            "title_abstract": {
                "team": {"enrolled": 3, "decided": 0},
                "personal": {"to_screen": 3, "conflicts_for_you": 0},
            },
        },
        in_scope=0,
        action=("plan_eligibility", "?tab=protocol&section=eligibility"),
    )
    await _check(db_session, f, MANAGER, f"{base}/overview", overview)
    await _check(db_session, f, MANAGER, f"{base}/prisma", _UNTOUCHED_PRISMA)
    await _check(db_session, f, MANAGER, f"{base}/protocol", {"screening_began_at": None})
    methods = _methods(
        _UNTOUCHED_PRISMA,
        eligibility_changes_after_screening=None,
    )
    await _check(db_session, f, MANAGER, f"{base}/reporting/methods", methods)
