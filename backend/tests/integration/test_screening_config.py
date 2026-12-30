"""Screening config (what the screen reads) over HTTP, on real Postgres."""

from __future__ import annotations

from uuid import UUID

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.security import get_current_user
from app.main import app
from app.services.project_ai_context import ProjectNotFoundError
from tests.integration.conftest import SEED
from tests.integration.helpers.engine_setup import client_as
from tests.integration.helpers.screening_fixtures import (
    add_decision,
    add_member,
    enroll_articles,
    make_screening_article,
    set_policy,
)
from tests.integration.helpers.shared_fixtures import make_project

MANAGER = SEED.primary_profile


def _config_path(project_id: UUID) -> str:
    return f"/api/v1/projects/{project_id}/screening/config"


async def _project_with_articles(db: AsyncSession, count: int) -> tuple[UUID, list[UUID]]:
    project_id = await make_project(db)
    return project_id, [await make_screening_article(db, project_id) for _ in range(count)]


async def _get_as(db: AsyncSession, user: UUID, path: str):
    try:
        async with client_as(str(user), db) as client:
            return await client.get(path)
    finally:
        app.dependency_overrides.pop(get_current_user, None)


async def test_config_read_unconfigured(db_session: AsyncSession) -> None:
    project_id, _ = await _project_with_articles(db_session, 2)
    reviewer = await add_member(db_session, project_id, "reviewer")
    viewer = await add_member(db_session, project_id, "viewer")
    outsider = await add_member(db_session, await make_project(db_session), "reviewer")

    as_manager = await _get_as(db_session, MANAGER, _config_path(project_id))
    assert as_manager.status_code == 200
    assert as_manager.json()["data"] == {
        "ai": {
            "title_abstract": {
                "match": False,
                "shows": "after",
                "checking": False,
                "accepted": False,
            }
        },
        "reviewer_count": None,
        "full_text_reviewer_count": None,
        "full_text_enrolled": 0,
        "reviewer_capable": 2,
        "enrolled": 2,
        "can_manage": True,
        "can_review": True,
        "can_arbitrate": True,
        "exclusion_reasons": [],
        "title_abstract_decides": None,
        "full_text_decides": None,
    }

    roles = ("can_manage", "can_review", "can_arbitrate")
    as_reviewer = (await _get_as(db_session, reviewer, _config_path(project_id))).json()["data"]
    assert tuple(as_reviewer[k] for k in roles) == (False, True, False)
    as_viewer = (await _get_as(db_session, viewer, _config_path(project_id))).json()["data"]
    assert tuple(as_viewer[k] for k in roles) == (False, False, False)

    assert (await _get_as(db_session, outsider, _config_path(project_id))).status_code == 403


@pytest.mark.parametrize(
    ("title_abstract", "full_text", "counts"),
    [("one_person", "none", (1, None)), ("two_people", "one_person", (2, 1))],
)
async def test_config_counts_come_from_the_choices(
    db_session: AsyncSession,
    title_abstract: str,
    full_text: str,
    counts: tuple[int, int | None],
) -> None:
    project_id = await make_project(db_session)
    await set_policy(db_session, project_id, title_abstract=title_abstract, full_text=full_text)

    data = (await _get_as(db_session, MANAGER, _config_path(project_id))).json()["data"]

    assert (data["reviewer_count"], data["full_text_reviewer_count"]) == counts


async def test_config_says_who_decides_to_every_member(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    members = [await add_member(db_session, project_id, r) for r in ("reviewer", "viewer")]
    choices = [("two_people", "one_person"), ("one_person", "none")]
    for title_abstract, full_text in choices:
        await set_policy(db_session, project_id, title_abstract=title_abstract, full_text=full_text)

        for user in (MANAGER, *members):
            data = (await _get_as(db_session, user, _config_path(project_id))).json()["data"]
            assert (data["title_abstract_decides"], data["full_text_decides"]) == (
                title_abstract,
                full_text,
            )


async def test_a_moved_article_leaves_the_count(db_session: AsyncSession) -> None:
    project_id, articles = await _project_with_articles(db_session, 2)
    other_project = await make_project(db_session)
    await enroll_articles(db_session, project_id, articles, by=MANAGER)
    await db_session.execute(
        text("UPDATE public.articles SET project_id = :other WHERE id = :aid"),
        {"other": str(other_project), "aid": str(articles[0])},
    )

    read = await _get_as(db_session, MANAGER, _config_path(project_id))

    data = read.json()["data"]
    assert data["enrolled"] == 1


async def test_config_carries_the_protocol_exclusion_reasons(db_session: AsyncSession) -> None:
    with_reasons, without = await make_project(db_session), await make_project(db_session)
    await db_session.execute(
        text("UPDATE public.projects SET eligibility_criteria = CAST(:e AS jsonb) WHERE id = :p"),
        {
            "e": '{"inclusion": ["Adults"], "exclusion": ["Wrong population", "Not ML"]}',
            "p": str(with_reasons),
        },
    )

    config = (await _get_as(db_session, MANAGER, _config_path(with_reasons))).json()["data"]
    empty = (await _get_as(db_session, MANAGER, _config_path(without))).json()["data"]

    assert config["exclusion_reasons"] == ["Wrong population", "Not ML"]
    assert empty["exclusion_reasons"] == []


async def _ft_project(db: AsyncSession) -> UUID:
    """TA rc 2, five enrolled articles: r1 include/include, r2 maybe/maybe, r3 exclude/exclude,
    r4 pending, r5 include/exclude (conflict)."""
    project_id, articles = await _project_with_articles(db, 5)
    reviewers = [await add_member(db, project_id, "reviewer") for _ in range(2)]
    await set_policy(db, project_id, title_abstract="two_people", full_text="one_person")
    assignments = await enroll_articles(db, project_id, articles, by=MANAGER)
    votes = [
        ("include", "include"),
        ("maybe", "maybe"),
        ("exclude", "exclude"),
        None,
        ("include", "exclude"),
    ]
    for assignment, pair in zip(assignments, votes, strict=True):
        if pair is None:
            continue
        for reviewer, value in zip(reviewers, pair, strict=True):
            await add_decision(
                db,
                assignment,
                reviewer,
                value,
                reason="Wrong population" if value == "exclude" else None,
            )
    return project_id


async def test_config_counts_the_kept_records_in_full_text(db_session: AsyncSession) -> None:
    project_id = await _ft_project(db_session)

    data = (await _get_as(db_session, MANAGER, _config_path(project_id))).json()["data"]

    assert (data["enrolled"], data["full_text_enrolled"]) == (5, 2)


async def test_a_project_deleted_while_its_config_is_read_answers_404(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    project_id, _ = await _project_with_articles(db_session, 0)

    async def deleted(*_args: object) -> list[str]:
        raise ProjectNotFoundError

    monkeypatch.setattr("app.services.screening_config_service.load_exclusion_reasons", deleted)
    response = await _get_as(db_session, MANAGER, _config_path(project_id))
    assert response.status_code == 404
    assert response.json()["error"]["message"] == "Project not found"
