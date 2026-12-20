"""Suspected-overlap flags: create, decide, read, and the proof that a flag counts nothing."""

from __future__ import annotations

from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient, Response
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.study import Study, StudyOverlapFlag, StudyReport
from tests.integration.conftest import SEED
from tests.integration.helpers.engine_setup import client_as
from tests.integration.helpers.screening_fixtures import (
    add_member,
    make_screening_article,
    remove_duplicate,
)
from tests.integration.helpers.shared_fixtures import make_project
from tests.integration.helpers.study_fixtures import add_flag

pytestmark = [pytest.mark.asyncio, pytest.mark.integration]

MANAGER = SEED.primary_profile
OUTSIDER = SEED.outsider_profile


def _flags(project_id: UUID, suffix: str = "") -> str:
    return f"/api/v1/projects/{project_id}/study-overlap-flags{suffix}"


async def _create(
    client: AsyncClient, project_id: UUID, a: UUID, b: UUID, reason: str = "Shared cohort"
) -> Response:
    return await client.post(
        _flags(project_id), json={"article_a": str(a), "article_b": str(b), "reason": reason}
    )


async def _setup(db: AsyncSession) -> tuple[UUID, UUID, UUID, UUID]:
    project_id = await make_project(db)
    first = await make_screening_article(db, project_id, title="Cohort paper one")
    second = await make_screening_article(db, project_id, title="Cohort paper two")
    third = await make_screening_article(db, project_id, title="Cohort paper three")
    return project_id, first, second, third


async def _count(db: AsyncSession, model: type, project_id: UUID) -> int:
    stmt = select(func.count()).select_from(model).where(model.project_id == project_id)  # type: ignore[attr-defined]
    return int((await db.execute(stmt)).scalar_one())


async def test_a_manager_flags_a_pair_in_either_order(db_session: AsyncSession) -> None:
    project_id, first, second, _ = await _setup(db_session)
    async with client_as(str(MANAGER), db_session) as client:
        response = await _create(client, project_id, max(first, second), min(first, second))
    assert response.status_code == 200, response.text
    flag = response.json()["data"]
    assert (flag["article_a"], flag["article_b"]) == tuple(sorted((str(first), str(second))))
    assert flag["status"] == "open"
    assert flag["decided_by"] is None and flag["decided_at"] is None
    assert flag["created_by"] == str(MANAGER)
    assert {flag["title_a"], flag["title_b"]} == {"Cohort paper one", "Cohort paper two"}


@pytest.mark.parametrize("role", ["reviewer", "viewer"])
async def test_a_non_manager_cannot_flag_or_decide(db_session: AsyncSession, role: str) -> None:
    project_id, first, second, _ = await _setup(db_session)
    flag_id = await add_flag(db_session, project_id, first, second)
    member = await add_member(db_session, project_id, role)
    async with client_as(str(member), db_session) as client:
        created = await _create(client, project_id, first, second)
        decided = await client.patch(
            _flags(project_id, f"/{flag_id}"), json={"status": "confirmed"}
        )
    assert (created.status_code, decided.status_code) == (403, 403)


async def test_an_outsider_cannot_flag_or_decide(db_session: AsyncSession) -> None:
    project_id, first, second, _ = await _setup(db_session)
    flag_id = await add_flag(db_session, project_id, first, second)
    async with client_as(str(OUTSIDER), db_session) as client:
        created = await _create(client, project_id, first, second)
        decided = await client.patch(
            _flags(project_id, f"/{flag_id}"), json={"status": "dismissed"}
        )
    assert (created.status_code, decided.status_code) == (403, 403)


async def test_the_same_pair_twice_is_a_409(db_session: AsyncSession) -> None:
    project_id, first, second, _ = await _setup(db_session)
    await add_flag(db_session, project_id, first, second)
    async with client_as(str(MANAGER), db_session) as client:
        response = await _create(client, project_id, second, first)
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "STUDY_FLAG_EXISTS"
    assert await _count(db_session, StudyOverlapFlag, project_id) == 1


async def test_one_article_twice_or_a_foreign_article_is_rejected(db_session: AsyncSession) -> None:
    project_id, first, _, _ = await _setup(db_session)
    other_project = await make_project(db_session)
    foreign = await make_screening_article(db_session, other_project, title="Foreign")
    async with client_as(str(MANAGER), db_session) as client:
        same = await _create(client, project_id, first, first)
        foreign_response = await _create(client, project_id, first, foreign)
        missing = await _create(client, project_id, first, uuid4())
        blank = await _create(client, project_id, first, uuid4(), reason="   ")
    assert same.status_code == 422
    assert (foreign_response.status_code, missing.status_code) == (404, 404)
    assert blank.status_code == 422
    assert await _count(db_session, StudyOverlapFlag, project_id) == 0


async def test_a_manager_decides_and_can_reopen_a_flag(db_session: AsyncSession) -> None:
    project_id, first, second, _ = await _setup(db_session)
    flag_id = await add_flag(db_session, project_id, first, second)
    async with client_as(str(MANAGER), db_session) as client:
        confirmed = await client.patch(
            _flags(project_id, f"/{flag_id}"), json={"status": "confirmed"}
        )
        dismissed = await client.patch(
            _flags(project_id, f"/{flag_id}"), json={"status": "dismissed"}
        )
        reopened = await client.patch(_flags(project_id, f"/{flag_id}"), json={"status": "open"})
        invalid = await client.patch(_flags(project_id, f"/{flag_id}"), json={"status": "merged"})
    data = confirmed.json()["data"]
    assert data["status"] == "confirmed" and data["decided_by"] == str(MANAGER)
    assert data["decided_at"] is not None
    assert dismissed.json()["data"]["status"] == "dismissed"
    reopen = reopened.json()["data"]
    assert (
        reopen["status"] == "open" and reopen["decided_by"] is None and reopen["decided_at"] is None
    )
    assert invalid.status_code == 422


async def test_a_foreign_or_unknown_flag_is_one_404(db_session: AsyncSession) -> None:
    project_id, first, second, _ = await _setup(db_session)
    other_project = await make_project(db_session)
    other_a = await make_screening_article(db_session, other_project, title="O1")
    other_b = await make_screening_article(db_session, other_project, title="O2")
    foreign_flag = await add_flag(db_session, other_project, other_a, other_b)
    async with client_as(str(MANAGER), db_session) as client:
        foreign = await client.patch(
            _flags(project_id, f"/{foreign_flag}"), json={"status": "dismissed"}
        )
        unknown = await client.patch(
            _flags(project_id, f"/{uuid4()}"), json={"status": "dismissed"}
        )
    assert (foreign.status_code, unknown.status_code) == (404, 404)
    assert foreign.json()["error"]["message"] == unknown.json()["error"]["message"]


async def test_every_member_reads_the_flags_with_the_studies(db_session: AsyncSession) -> None:
    project_id, first, second, _ = await _setup(db_session)
    await add_flag(db_session, project_id, first, second, status="confirmed")
    viewer = await add_member(db_session, project_id, "viewer")
    async with client_as(str(viewer), db_session) as client:
        response = await client.get(f"/api/v1/projects/{project_id}/studies")
    flags = response.json()["data"]["overlap_flags"]
    assert [(f["status"], f["reason"]) for f in flags] == [("confirmed", "Shared cohort")]
    assert set(flags[0]) == {
        "id", "article_a", "article_b", "title_a", "title_b", "reason", "status",
        "created_by", "created_by_name", "created_at", "decided_by", "decided_by_name", "decided_at",
    }  # fmt: skip


async def test_a_flag_of_a_removed_duplicate_is_hidden(db_session: AsyncSession) -> None:
    project_id, first, second, kept = await _setup(db_session)
    await add_flag(db_session, project_id, first, second)
    await remove_duplicate(db_session, project_id, second, kept)
    async with client_as(str(MANAGER), db_session) as client:
        flags = (await client.get(f"/api/v1/projects/{project_id}/studies")).json()["data"][
            "overlap_flags"
        ]
    assert flags == []
    assert await _count(db_session, StudyOverlapFlag, project_id) == 1


async def test_a_flag_never_creates_or_links_anything(db_session: AsyncSession) -> None:
    project_id, first, second, _ = await _setup(db_session)
    async with client_as(str(MANAGER), db_session) as client:
        created = await _create(client, project_id, first, second)
        flag_id = created.json()["data"]["id"]
        confirmed = await client.patch(
            _flags(project_id, f"/{flag_id}"), json={"status": "confirmed"}
        )
        studies = (await client.get(f"/api/v1/projects/{project_id}/studies")).json()["data"][
            "studies"
        ]
    assert confirmed.status_code == 200
    assert studies == []
    assert await _count(db_session, Study, project_id) == 0
    assert await _count(db_session, StudyReport, project_id) == 0


async def test_a_removed_duplicate_cannot_be_flagged(db_session: AsyncSession) -> None:
    project_id, first, second, kept = await _setup(db_session)
    await remove_duplicate(db_session, project_id, second, kept)
    async with client_as(str(MANAGER), db_session) as client:
        response = await _create(client, project_id, first, second)
    assert response.status_code == 404
    assert await _count(db_session, StudyOverlapFlag, project_id) == 0


async def test_a_hidden_flag_is_404_before_any_write(db_session: AsyncSession) -> None:
    """The check precedes the mutation: the row is unchanged in this same session."""
    project_id, first, second, kept = await _setup(db_session)
    flag_id = await add_flag(db_session, project_id, first, second)
    await remove_duplicate(db_session, project_id, second, kept)
    async with client_as(str(MANAGER), db_session) as client:
        response = await client.patch(
            _flags(project_id, f"/{flag_id}"), json={"status": "confirmed"}
        )
    assert response.status_code == 404
    row = await db_session.get(StudyOverlapFlag, flag_id)
    assert (row.status, row.decided_by, row.decided_at) == ("open", None, None)
    assert not db_session.is_modified(row)
