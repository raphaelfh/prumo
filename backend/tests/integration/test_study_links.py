"""Link a report to a study and reverse the link: guards, conflicts, history, atomicity."""

from __future__ import annotations

from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient, Response
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.study import StudyReport
from app.services import study_service
from tests.integration.conftest import SEED
from tests.integration.helpers.engine_setup import client_as
from tests.integration.helpers.screening_fixtures import (
    add_member,
    make_screening_article,
    remove_duplicate,
)
from tests.integration.helpers.shared_fixtures import make_project
from tests.integration.helpers.study_fixtures import add_report, add_study

pytestmark = [pytest.mark.asyncio, pytest.mark.integration]

MANAGER = SEED.primary_profile
OUTSIDER = SEED.outsider_profile


def _url(project_id: UUID, study_id: UUID, suffix: str = "") -> str:
    return f"/api/v1/projects/{project_id}/studies/{study_id}/reports{suffix}"


async def _link(
    client: AsyncClient, project_id: UUID, study_id: UUID, article_id: UUID, **fields: object
) -> Response:
    body = {"article_id": str(article_id), "justification": "Same trial", **fields}
    return await client.post(_url(project_id, study_id), json=body)


async def _rows(db: AsyncSession, project_id: UUID) -> list[StudyReport]:
    stmt = select(StudyReport).where(StudyReport.project_id == project_id)
    return list((await db.execute(stmt.order_by(StudyReport.created_at))).scalars())


async def _setup(db: AsyncSession) -> tuple[UUID, UUID, list[UUID]]:
    project_id = await make_project(db)
    articles = [await make_screening_article(db, project_id, title=f"ACME {i}") for i in range(3)]
    study = await add_study(db, project_id)
    return project_id, study, articles


# ----------------------------- link -----------------------------


async def test_a_manager_links_a_report(db_session: AsyncSession) -> None:
    project_id, study, (abstract, paper, _) = await _setup(db_session)
    await add_report(db_session, project_id, study, paper, role="primary")
    async with client_as(str(MANAGER), db_session) as client:
        response = await _link(client, project_id, study, abstract, justification="Abstract")
    assert response.status_code == 200, response.text
    reports = response.json()["data"]["reports"]
    assert {(r["article_id"], r["role"]) for r in reports} == {
        (str(paper), "primary"),
        (str(abstract), "secondary"),
    }


@pytest.mark.parametrize("role", ["reviewer", "viewer"])
async def test_a_non_manager_cannot_link_or_reverse(db_session: AsyncSession, role: str) -> None:
    project_id, study, (abstract, paper, _) = await _setup(db_session)
    await add_report(db_session, project_id, study, paper)
    member = await add_member(db_session, project_id, role)
    async with client_as(str(member), db_session) as client:
        linked = await _link(client, project_id, study, abstract)
        reversed_ = await client.delete(_url(project_id, study, f"/{paper}"))
    assert linked.status_code == 403
    assert reversed_.status_code == 403
    assert [row.removed_at for row in await _rows(db_session, project_id)] == [None]


async def test_an_outsider_cannot_link_or_reverse(db_session: AsyncSession) -> None:
    project_id, study, (abstract, paper, _) = await _setup(db_session)
    await add_report(db_session, project_id, study, paper)
    async with client_as(str(OUTSIDER), db_session) as client:
        linked = await _link(client, project_id, study, abstract)
        reversed_ = await client.delete(_url(project_id, study, f"/{paper}"))
    assert (linked.status_code, reversed_.status_code) == (403, 403)


async def test_a_second_live_link_for_one_article_is_a_409(db_session: AsyncSession) -> None:
    project_id, study, (abstract, *_) = await _setup(db_session)
    other = await add_study(db_session, project_id, "Other")
    await add_report(db_session, project_id, other, abstract)
    async with client_as(str(MANAGER), db_session) as client:
        response = await _link(client, project_id, study, abstract)
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "STUDY_ARTICLE_ALREADY_LINKED"
    assert len(await _rows(db_session, project_id)) == 1


async def test_a_second_primary_is_a_409(db_session: AsyncSession) -> None:
    project_id, study, (abstract, paper, _) = await _setup(db_session)
    await add_report(db_session, project_id, study, paper, role="primary")
    async with client_as(str(MANAGER), db_session) as client:
        response = await _link(client, project_id, study, abstract, role="primary")
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "STUDY_PRIMARY_EXISTS"
    assert len(await _rows(db_session, project_id)) == 1


async def test_a_foreign_study_and_a_foreign_article_are_404(db_session: AsyncSession) -> None:
    project_id, study, (abstract, *_) = await _setup(db_session)
    other_project = await make_project(db_session)
    foreign_study = await add_study(db_session, other_project, "Elsewhere")
    foreign_article = await make_screening_article(db_session, other_project, title="Foreign")
    async with client_as(str(MANAGER), db_session) as client:
        wrong_study = await _link(client, project_id, foreign_study, abstract)
        missing_study = await _link(client, project_id, uuid4(), abstract)
        wrong_article = await _link(client, project_id, study, foreign_article)
    assert (wrong_study.status_code, missing_study.status_code, wrong_article.status_code) == (
        404,
        404,
        404,
    )
    assert wrong_study.json()["error"]["message"] == missing_study.json()["error"]["message"]
    assert await _rows(db_session, project_id) == []


@pytest.mark.parametrize("justification", ["", "   ", "x" * 2001])
async def test_an_invalid_justification_is_422(
    db_session: AsyncSession, justification: str
) -> None:
    project_id, study, (abstract, *_) = await _setup(db_session)
    async with client_as(str(MANAGER), db_session) as client:
        response = await _link(client, project_id, study, abstract, justification=justification)
    assert response.status_code == 422
    assert await _rows(db_session, project_id) == []


# ----------------------------- reverse -----------------------------


async def test_a_reversal_keeps_the_row_with_who_and_when(db_session: AsyncSession) -> None:
    project_id, study, (abstract, *_) = await _setup(db_session)
    await add_report(db_session, project_id, study, abstract, role="primary")
    async with client_as(str(MANAGER), db_session) as client:
        reversed_ = await client.delete(_url(project_id, study, f"/{abstract}"))
        assert reversed_.status_code == 200, reversed_.text
        listed = (await client.get(f"/api/v1/projects/{project_id}/studies")).json()["data"]
    link = listed["studies"][0]["reports"][0]
    assert link["removed_at"] is not None and link["removed_by"] == str(MANAGER)
    assert link["justification"] == "Same trial"
    rows = await _rows(db_session, project_id)
    assert [(row.removed_at is None, row.removed_by) for row in rows] == [(False, MANAGER)]


async def test_a_relink_after_a_reversal_adds_a_new_row(db_session: AsyncSession) -> None:
    # The reversed row is inserted directly: the shared test session cannot open a second
    # savepoint after an endpoint commit (the fixture restarts it under a closed parent).
    project_id, study, (abstract, *_) = await _setup(db_session)
    await add_report(db_session, project_id, study, abstract, role="primary", removed=True)
    async with client_as(str(MANAGER), db_session) as client:
        relinked = await _link(client, project_id, study, abstract, role="primary")
    assert relinked.status_code == 200, relinked.text
    rows = await _rows(db_session, project_id)
    assert sorted(row.removed_at is None for row in rows) == [False, True]


async def test_reversing_a_link_that_is_not_live_is_404(db_session: AsyncSession) -> None:
    project_id, study, (abstract, paper, _) = await _setup(db_session)
    await add_report(db_session, project_id, study, abstract, removed=True)
    other = await add_study(db_session, project_id, "Other")
    await add_report(db_session, project_id, other, paper)
    async with client_as(str(MANAGER), db_session) as client:
        already = await client.delete(_url(project_id, study, f"/{abstract}"))
        wrong_study = await client.delete(_url(project_id, study, f"/{paper}"))
        unknown = await client.delete(_url(project_id, study, f"/{uuid4()}"))
    assert (already.status_code, wrong_study.status_code, unknown.status_code) == (404, 404, 404)
    assert already.json()["error"]["message"] == unknown.json()["error"]["message"]


async def test_a_reversal_in_another_project_is_404(db_session: AsyncSession) -> None:
    project_id, study, (abstract, *_) = await _setup(db_session)
    await add_report(db_session, project_id, study, abstract)
    other_project = await make_project(db_session)
    async with client_as(str(MANAGER), db_session) as client:
        response = await client.delete(_url(other_project, study, f"/{abstract}"))
    assert response.status_code == 404
    assert [row.removed_at for row in await _rows(db_session, project_id)] == [None]


async def test_a_removed_duplicate_cannot_be_linked(db_session: AsyncSession) -> None:
    """Not part of the live review: one 404, never a 409 about a link the manager cannot see."""
    project_id, study, (abstract, paper, kept) = await _setup(db_session)
    await remove_duplicate(db_session, project_id, abstract, kept)
    async with client_as(str(MANAGER), db_session) as client:
        response = await _link(client, project_id, study, abstract)
    assert response.status_code == 404
    assert await _rows(db_session, project_id) == []


async def test_a_lost_race_on_the_live_index_is_a_409_and_the_session_stays_usable(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The pre-check misses (a concurrent writer committed first): the unique index answers."""
    project_id, study, (abstract, paper, _) = await _setup(db_session)
    other = await add_study(db_session, project_id, "Other")
    await add_report(db_session, project_id, other, abstract)

    async def blind(*_args: object) -> set[UUID]:
        return set()

    monkeypatch.setattr(study_service, "_linked_article_ids", blind)
    async with client_as(str(MANAGER), db_session) as client:
        raced = await _link(client, project_id, study, abstract)
        after = await _link(client, project_id, study, paper)
    assert raced.status_code == 409
    assert raced.json()["error"]["code"] == "STUDY_ARTICLE_ALREADY_LINKED"
    assert after.status_code == 200, after.text
    assert len(await _rows(db_session, project_id)) == 2
