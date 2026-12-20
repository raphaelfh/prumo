"""Related-publication endpoints: roles, 404-class foreign ids, conflicts, validation, reads."""

from __future__ import annotations

from typing import Any
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient, Response
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.study import Study, StudyReport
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


def _url(project_id: UUID, suffix: str = "") -> str:
    return f"/api/v1/projects/{project_id}/studies{suffix}"


def _report(article_id: UUID, **fields: object) -> dict[str, object]:
    return {"article_id": str(article_id), "justification": "Same trial", **fields}


def _create(label: str = "ACME trial", *reports: dict[str, object]) -> dict[str, object]:
    return {"label": label, "reports": list(reports)}


async def _post(client: AsyncClient, project_id: UUID, body: dict[str, object]) -> Response:
    return await client.post(_url(project_id), json=body)


async def _counts(db: AsyncSession, project_id: UUID) -> tuple[int, int]:
    studies = select(func.count()).select_from(Study).where(Study.project_id == project_id)
    reports = (
        select(func.count()).select_from(StudyReport).where(StudyReport.project_id == project_id)
    )
    return (
        int((await db.execute(studies)).scalar_one()),
        int((await db.execute(reports)).scalar_one()),
    )


async def _project_with_articles(db: AsyncSession, n: int = 3) -> tuple[UUID, list[UUID]]:
    project_id = await make_project(db)
    ids = [await make_screening_article(db, project_id, title=f"ACME report {i}") for i in range(n)]
    return project_id, ids


# ----------------------------- create -----------------------------


async def test_a_manager_creates_a_study_with_its_first_reports(db_session: AsyncSession) -> None:
    project_id, (abstract, paper, _) = await _project_with_articles(db_session)
    async with client_as(str(MANAGER), db_session) as client:
        response = await _post(
            client,
            project_id,
            _create(
                "ACME trial",
                _report(paper, role="primary", justification="Full results"),
                _report(abstract, justification="Conference abstract of the same trial"),
            ),
        )
    assert response.status_code == 200, response.text
    study = response.json()["data"]
    assert study["label"] == "ACME trial"
    assert {(r["article_id"], r["role"]) for r in study["reports"]} == {
        (str(paper), "primary"),
        (str(abstract), "secondary"),
    }
    primary = next(r for r in study["reports"] if r["role"] == "primary")
    assert primary["justification"] == "Full results"
    assert primary["title"] == "ACME report 1"
    assert primary["removed_at"] is None
    assert await _counts(db_session, project_id) == (1, 2)


async def test_role_defaults_to_secondary(db_session: AsyncSession) -> None:
    project_id, (abstract, *_) = await _project_with_articles(db_session)
    async with client_as(str(MANAGER), db_session) as client:
        response = await _post(client, project_id, _create("ACME", _report(abstract)))
    assert response.json()["data"]["reports"][0]["role"] == "secondary"


@pytest.mark.parametrize("role", ["reviewer", "viewer"])
async def test_a_non_manager_member_cannot_create(db_session: AsyncSession, role: str) -> None:
    project_id, (abstract, *_) = await _project_with_articles(db_session)
    member = await add_member(db_session, project_id, role)
    async with client_as(str(member), db_session) as client:
        response = await _post(client, project_id, _create("ACME", _report(abstract)))
    assert response.status_code == 403
    assert await _counts(db_session, project_id) == (0, 0)


async def test_an_outsider_cannot_create_or_read(db_session: AsyncSession) -> None:
    project_id, (abstract, *_) = await _project_with_articles(db_session)
    async with client_as(str(OUTSIDER), db_session) as client:
        created = await _post(client, project_id, _create("ACME", _report(abstract)))
        read = await client.get(_url(project_id))
    assert created.status_code == 403
    assert read.status_code == 403
    assert await _counts(db_session, project_id) == (0, 0)


async def test_a_foreign_or_missing_article_is_one_404_and_writes_nothing(
    db_session: AsyncSession,
) -> None:
    project_id, (abstract, *_) = await _project_with_articles(db_session)
    other_project = await make_project(db_session)
    foreign = await make_screening_article(db_session, other_project, title="Foreign")
    async with client_as(str(MANAGER), db_session) as client:
        foreign_response = await _post(
            client, project_id, _create("ACME", _report(abstract), _report(foreign))
        )
        missing_response = await _post(
            client, project_id, _create("ACME", _report(abstract), _report(uuid4()))
        )
    assert foreign_response.status_code == 404
    assert missing_response.status_code == 404
    # one answer for "foreign" and "missing": same status, same message shape
    assert (
        foreign_response.json()["error"]["message"].split()[0]
        == missing_response.json()["error"]["message"].split()[0]
    )
    assert await _counts(db_session, project_id) == (0, 0)


async def test_an_article_already_in_a_study_is_a_409_and_writes_nothing(
    db_session: AsyncSession,
) -> None:
    project_id, (abstract, paper, _) = await _project_with_articles(db_session)
    first = await add_study(db_session, project_id, "First")
    await add_report(db_session, project_id, first, abstract)
    async with client_as(str(MANAGER), db_session) as client:
        response = await _post(
            client, project_id, _create("Second", _report(paper), _report(abstract))
        )
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "STUDY_ARTICLE_ALREADY_LINKED"
    assert await _counts(db_session, project_id) == (1, 1)


async def test_a_reversed_link_does_not_block_a_new_study(db_session: AsyncSession) -> None:
    project_id, (abstract, *_) = await _project_with_articles(db_session)
    first = await add_study(db_session, project_id, "First")
    await add_report(db_session, project_id, first, abstract, removed=True)
    async with client_as(str(MANAGER), db_session) as client:
        response = await _post(client, project_id, _create("Second", _report(abstract)))
    assert response.status_code == 200, response.text


@pytest.mark.parametrize(
    "body",
    [
        {"label": "", "reports": [{"article_id": str(uuid4()), "justification": "x"}]},
        {"label": "ACME", "reports": []},
        {"label": "ACME", "reports": [{"article_id": str(uuid4()), "justification": "   "}]},
        {"label": "ACME", "reports": [{"article_id": str(uuid4()), "justification": "x" * 2001}]},
        {
            "label": "ACME",
            "reports": [{"article_id": str(uuid4()), "justification": "x", "role": "owner"}],
        },
    ],
)
async def test_invalid_bodies_are_422(db_session: AsyncSession, body: dict[str, Any]) -> None:
    project_id, _ = await _project_with_articles(db_session)
    async with client_as(str(MANAGER), db_session) as client:
        response = await _post(client, project_id, body)
    assert response.status_code == 422
    assert await _counts(db_session, project_id) == (0, 0)


async def test_the_same_article_twice_or_two_primaries_is_422(db_session: AsyncSession) -> None:
    project_id, (abstract, paper, _) = await _project_with_articles(db_session)
    async with client_as(str(MANAGER), db_session) as client:
        twice = await _post(
            client, project_id, _create("ACME", _report(abstract), _report(abstract))
        )
        two_primaries = await _post(
            client,
            project_id,
            _create("ACME", _report(abstract, role="primary"), _report(paper, role="primary")),
        )
    assert twice.status_code == 422
    assert two_primaries.status_code == 422
    assert await _counts(db_session, project_id) == (0, 0)


# ----------------------------- read -----------------------------


async def test_every_member_reads_the_studies_with_history(db_session: AsyncSession) -> None:
    project_id, (abstract, paper, _) = await _project_with_articles(db_session)
    study = await add_study(db_session, project_id, "ACME trial")
    await add_report(db_session, project_id, study, paper, role="primary")
    await add_report(db_session, project_id, study, abstract, removed=True)
    reviewer = await add_member(db_session, project_id, "reviewer")
    viewer = await add_member(db_session, project_id, "viewer")
    for user in (MANAGER, reviewer, viewer):
        async with client_as(str(user), db_session) as client:
            response = await client.get(_url(project_id))
        assert response.status_code == 200, response.text
        studies = response.json()["data"]["studies"]
        assert [s["label"] for s in studies] == ["ACME trial"]
        reports = studies[0]["reports"]
        assert {(r["article_id"], r["role"], r["removed_at"] is None) for r in reports} == {
            (str(paper), "primary", True),
            (str(abstract), "secondary", False),
        }
        assert {r["created_by"] for r in reports} == {str(MANAGER)}


async def test_the_read_carries_no_screening_state(db_session: AsyncSession) -> None:
    """Blind review: a study read names reports and links, never a decision or a reviewer."""
    project_id, (abstract, *_) = await _project_with_articles(db_session)
    study = await add_study(db_session, project_id)
    await add_report(db_session, project_id, study, abstract)
    async with client_as(str(MANAGER), db_session) as client:
        report = (await client.get(_url(project_id))).json()["data"]["studies"][0]["reports"][0]
    assert set(report) == {
        "article_id",
        "title",
        "doi",
        "pmid",
        "publication_year",
        "journal_title",
        "role",
        "justification",
        "created_by",
        "created_by_name",
        "created_at",
        "removed_at",
        "removed_by",
        "removed_by_name",
    }


async def test_another_projects_studies_are_never_listed(db_session: AsyncSession) -> None:
    project_id, (abstract, *_) = await _project_with_articles(db_session)
    other_project, (other_article, *_) = await _project_with_articles(db_session)
    other_study = await add_study(db_session, other_project, "Elsewhere")
    await add_report(db_session, other_project, other_study, other_article)
    async with client_as(str(MANAGER), db_session) as client:
        data = (await client.get(_url(project_id))).json()["data"]
    assert data["studies"] == []


async def test_a_removed_duplicate_is_hidden_from_the_read_and_its_row_stays(
    db_session: AsyncSession,
) -> None:
    project_id, (abstract, paper, kept) = await _project_with_articles(db_session)
    study = await add_study(db_session, project_id)
    await add_report(db_session, project_id, study, paper, role="primary")
    await add_report(db_session, project_id, study, abstract)
    await remove_duplicate(db_session, project_id, abstract, kept)
    async with client_as(str(MANAGER), db_session) as client:
        reports = (await client.get(_url(project_id))).json()["data"]["studies"][0]["reports"]
    assert [r["article_id"] for r in reports] == [str(paper)]
    assert await _counts(db_session, project_id) == (1, 2)


async def test_a_removed_duplicate_cannot_be_linked_and_writes_nothing(
    db_session: AsyncSession,
) -> None:
    """A removed duplicate is not part of the live review: one 404, never an untraceable 409."""
    project_id, (abstract, paper, kept) = await _project_with_articles(db_session)
    first = await add_study(db_session, project_id, "First")
    await add_report(db_session, project_id, first, abstract)
    await remove_duplicate(db_session, project_id, abstract, kept)
    async with client_as(str(MANAGER), db_session) as client:
        response = await _post(
            client, project_id, _create("Second", _report(paper), _report(abstract))
        )
    assert response.status_code == 404
    assert await _counts(db_session, project_id) == (1, 1)


async def test_the_read_has_exactly_studies_and_overlap_flags(db_session: AsyncSession) -> None:
    project_id, _ = await _project_with_articles(db_session)
    async with client_as(str(MANAGER), db_session) as client:
        data = (await client.get(_url(project_id))).json()["data"]
    assert set(data) == {"studies", "overlap_flags"}
    assert data == {"studies": [], "overlap_flags": []}
