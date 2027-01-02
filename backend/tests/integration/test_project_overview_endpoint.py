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
    make_screening_article,
)
from tests.integration.helpers.shared_fixtures import make_project

pytestmark = [pytest.mark.asyncio, pytest.mark.integration]

_FT_CONFLICT = {
    "label_key": "resolve_conflicts",
    "href": "?tab=screening&screeningTab=second_look",
    "count": 1,
    "outside": False,
}
_TITLES = {
    "label_key": "screen_title_abstract",
    "href": "?tab=screening&screeningTab=title_abstract",
    "count": 1,
    "outside": False,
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
    # One of the pair is sent to their own conflict.
    assert (await _data(db_session, scope.reviewer_1, scope.project_id))[
        "next_action"
    ] == _FT_CONFLICT
    # A reviewer who answered nothing gets the title nobody read, before the full texts.
    outsider = await add_member(db_session, scope.project_id, "reviewer")
    assert (await _data(db_session, outsider, scope.project_id))["next_action"] == _TITLES


async def test_a_manager_of_a_new_project_is_sent_to_import_then_to_eligibility(
    db_session: AsyncSession,
) -> None:
    project_id = await make_project(db_session)
    empty = await _data(db_session, MANAGER, project_id)
    assert empty["references"] == {
        "total": 0,
        "identified": 0,
        "removed_duplicates": 0,
        "unique": 0,
        "duplicate_groups": 0,
        "checking_duplicates": False,
    }
    assert empty["next_action"] == {
        "label_key": "import_references",
        "href": "?tab=articles",
        "count": None,
        "outside": False,
    }

    await make_screening_article(db_session, project_id, title="First")
    after_import = await _data(db_session, MANAGER, project_id)
    assert after_import["next_action"] == {
        "label_key": "plan_eligibility",
        "href": "?tab=protocol&section=eligibility",
        "count": None,
        "outside": False,
    }


async def test_a_reviewer_is_told_of_their_own_conflict_and_nobody_elses(
    db_session: AsyncSession,
) -> None:
    scope = await build_review_scope(db_session)  # one full-text record is in conflict
    outsider = await add_member(db_session, scope.project_id, "reviewer")

    for user, mine in ((scope.reviewer_1, 1), (outsider, 0)):
        data = await _data(db_session, user, scope.project_id)
        assert data["full_text"]["progress"]["personal"]["conflicts_for_you"] == mine
        assert data["screening"]["title_abstract"]["personal"]["conflicts_for_you"] == 0
        # All the team figure says: four of six decided.
        assert data["full_text"]["progress"]["team"] == {
            "enrolled": 6,
            "decided": 4,
            "decided_by_ai": 0,
        }
    assert data["next_action"]["label_key"] != "resolve_conflicts"


async def test_the_arbitrator_sees_only_the_conflicts_she_may_resolve(
    db_session: AsyncSession,
) -> None:
    scope = await build_review_scope(db_session)
    manager = (await _data(db_session, MANAGER, scope.project_id))["full_text"]["progress"][
        "personal"
    ]
    assert manager == {"to_screen": 1, "conflicts_for_you": 1, "answered_by_you": 0}


async def test_response_shape_is_pinned(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    data = await _data(db_session, scope.reviewer_1, scope.project_id)

    assert set(data) == {
        "can_manage", "can_review", "can_arbitrate", "protocol", "references", "screening",
        "full_text", "extraction", "quality", "quality_tool_fits", "next_action",
    }  # fmt: skip
    assert set(data["protocol"]) == {
        "inclusion_criteria", "exclusion_reasons", "needed_missing", "needed_total",
        "to_register",
        "question_written",
        "review_type",
    }  # fmt: skip
    assert set(data["screening"]) == {"configured", "title_abstract"}
    assert set(data["screening"]["title_abstract"]) == {"team", "personal"}
    assert set(data["screening"]["title_abstract"]["team"]) == {
        "enrolled",
        "decided",
        "decided_by_ai",
    }
    assert set(data["screening"]["title_abstract"]["personal"]) == {
        "to_screen",
        "conflicts_for_you",
        "answered_by_you",
    }
    assert set(data["full_text"]) == {"enabled", "missing_pdfs", "progress"}
    assert set(data["extraction"]) == {
        "active_templates",
        "in_scope",
        "published",
        "external_in_scope",
        "external_published",
        "incomplete",
    }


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


async def test_the_read_fails_whole(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    scope = await build_review_scope(db_session)

    async def boom(*_args: object, **_kwargs: object) -> None:
        raise NotFoundError("Project", str(scope.project_id))

    monkeypatch.setattr("app.services.project_overview_service.included_article_ids", boom)
    response = await _get(db_session, MANAGER, scope.project_id)

    assert response.status_code == 404
    assert response.json()["ok"] is False
    assert response.json().get("data") is None
