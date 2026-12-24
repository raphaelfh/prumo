"""External selection endpoints: roles, 404-class foreign ids, validation, and the writes."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.external_selection import ExternalSelection
from tests.integration.conftest import SEED
from tests.integration.fixtures.review_scope import ReviewScope, build_review_scope
from tests.integration.helpers.engine_setup import client_as
from tests.integration.helpers.screening_fixtures import make_screening_article

pytestmark = [pytest.mark.asyncio, pytest.mark.integration]

MANAGER = SEED.primary_profile
OUTSIDER = SEED.outsider_profile


def _url(project_id: UUID, suffix: str = "") -> str:
    return f"/api/v1/projects/{project_id}/external-selection{suffix}"


async def _scope_with_reviewer(db: AsyncSession) -> ReviewScope:
    return await build_review_scope(db)


async def _row_count(db: AsyncSession, project_id: UUID) -> int:
    stmt = (
        select(func.count())
        .select_from(ExternalSelection)
        .where(ExternalSelection.project_id == project_id)
    )
    return int((await db.execute(stmt)).scalar_one())


def _body(ids: list[UUID], **fields: object) -> dict[str, object]:
    return {"article_ids": [str(i) for i in ids], "source": "Hand search", **fields}


async def _put(client: AsyncClient, project_id: UUID, ids: list[UUID], **fields: object):
    return await client.put(_url(project_id), json=_body(ids, **fields))


async def _delete(client: AsyncClient, project_id: UUID, ids: list[UUID]):
    return await client.request(
        "DELETE", _url(project_id), json={"article_ids": [str(i) for i in ids]}
    )


# ----------------------------- writes: manager only -----------------------------


async def test_a_manager_selects_then_reads_the_provenance(db_session: AsyncSession) -> None:
    scope = await _scope_with_reviewer(db_session)
    async with client_as(str(MANAGER), db_session) as client:
        put = await _put(client, scope.project_id, [scope.never_enrolled], selected_on="2026-03-12")
        assert put.status_code == 200
        assert put.json()["data"] == {
            "selected": 1,
            "already_selected": 0,
            "overlapping": 0,
            "skipped": [],
        }
        got = await client.get(_url(scope.project_id))
    [item] = got.json()["data"]["items"]
    assert (item["article_id"], item["source"], item["selected_on"]) == (
        str(scope.never_enrolled),
        "Hand search",
        "2026-03-12",
    )
    assert got.json()["data"]["overlap_count"] == 0


@pytest.mark.parametrize("role", ["reviewer", "viewer", "outsider"])
async def test_only_a_manager_may_write_or_preview(db_session: AsyncSession, role: str) -> None:
    scope = await _scope_with_reviewer(db_session)
    who = {
        "reviewer": scope.reviewer_1,
        "viewer": scope.viewer,
        "outsider": OUTSIDER,
    }[role]
    # a member who is not a manager is refused (403); a non-member learns nothing (404)
    expected = 404 if role == "outsider" else 403
    async with client_as(str(MANAGER), db_session) as client:
        await _put(client, scope.project_id, [scope.never_enrolled])
    async with client_as(str(who), db_session) as client:
        put = await _put(client, scope.project_id, [scope.inclusion_a])
        preview = await client.post(
            _url(scope.project_id, "/preview"), json={"article_ids": [str(scope.inclusion_a)]}
        )
        delete = await _delete(client, scope.project_id, [scope.never_enrolled])
    assert (put.status_code, preview.status_code, delete.status_code) == (expected,) * 3
    assert await _row_count(db_session, scope.project_id) == 1  # nothing written, nothing removed


async def test_a_foreign_article_is_a_404_and_writes_nothing(db_session: AsyncSession) -> None:
    scope = await _scope_with_reviewer(db_session)
    foreign = await make_screening_article(db_session, SEED.secondary_project, title="FOREIGN")
    async with client_as(str(MANAGER), db_session) as client:
        put = await _put(client, scope.project_id, [scope.never_enrolled, foreign])
        preview = await client.post(
            _url(scope.project_id, "/preview"), json={"article_ids": [str(foreign)]}
        )
        unknown = await _put(client, scope.project_id, [uuid4()])
    assert (put.status_code, preview.status_code, unknown.status_code) == (404, 404, 404)
    assert put.json()["error"]["code"] == unknown.json()["error"]["code"]  # no existence oracle
    assert await _row_count(db_session, scope.project_id) == 0


@pytest.mark.parametrize(
    "fields",
    [
        {"source": "   "},
        {"source": "x" * 201},
        # Two days: this is read at collection, and a suite can run past midnight UTC.
        {"selected_on": (datetime.now(UTC).date() + timedelta(days=2)).isoformat()},
        {"note": "n" * 2001},
        {"unexpected": True},
    ],
    ids=["blank_source", "long_source", "future_date", "long_note", "extra_field"],
)
async def test_invalid_bodies_are_422(db_session: AsyncSession, fields: dict[str, object]) -> None:
    scope = await _scope_with_reviewer(db_session)
    async with client_as(str(MANAGER), db_session) as client:
        response = await _put(client, scope.project_id, [scope.never_enrolled], **fields)
    assert response.status_code == 422
    assert await _row_count(db_session, scope.project_id) == 0


async def test_an_empty_or_oversized_id_list_is_422(db_session: AsyncSession) -> None:
    scope = await _scope_with_reviewer(db_session)
    async with client_as(str(MANAGER), db_session) as client:
        empty = await _put(client, scope.project_id, [])
        huge = await _put(client, scope.project_id, [uuid4() for _ in range(5001)])
    assert (empty.status_code, huge.status_code) == (422, 422)


async def test_the_preview_counts_what_the_write_will_do(db_session: AsyncSession) -> None:
    scope = await _scope_with_reviewer(db_session)
    ids = [scope.never_enrolled, scope.full_text_exclusion, scope.removed_duplicate]
    async with client_as(str(MANAGER), db_session) as client:
        preview = await client.post(
            _url(scope.project_id, "/preview"),
            json={"article_ids": [str(i) for i in ids]},
        )
        assert await _row_count(db_session, scope.project_id) == 0
        put = await _put(client, scope.project_id, ids)
    data = preview.json()["data"]
    assert (data["entering"], data["overlapping"], data["refused"]) == (2, 1, 1)
    assert put.json()["data"]["selected"] == data["entering"]
    assert put.json()["data"]["overlapping"] == data["overlapping"]
    assert [s["reason"] for s in put.json()["data"]["skipped"]] == ["removed_duplicate"]


# ----------------------------- delete -----------------------------


async def test_a_manager_removes_many_in_one_call_and_a_repeat_is_404(
    db_session: AsyncSession,
) -> None:
    scope = await _scope_with_reviewer(db_session)
    ids = [scope.never_enrolled, scope.inclusion_a, scope.full_text_exclusion]
    async with client_as(str(MANAGER), db_session) as client:
        await _put(client, scope.project_id, ids)
        first = await _delete(client, scope.project_id, [*ids, ids[0]])
        second = await _delete(client, scope.project_id, ids)
        got = await client.get(_url(scope.project_id))
    assert first.status_code == 200
    assert first.json()["data"] == {"removed": 3}
    assert second.status_code == 404
    assert got.json()["data"]["items"] == []


async def test_a_remove_with_a_foreign_unknown_or_unselected_id_is_404_and_removes_nothing(
    db_session: AsyncSession,
) -> None:
    scope = await _scope_with_reviewer(db_session)
    other_article = await make_screening_article(db_session, SEED.secondary_project, title="Other")
    db_session.add(
        ExternalSelection(
            project_id=SEED.secondary_project,
            article_id=other_article,
            source="Elsewhere",
            created_by=MANAGER,
        )
    )
    await db_session.flush()
    async with client_as(str(MANAGER), db_session) as client:
        await _put(client, scope.project_id, [scope.never_enrolled])
        foreign = await _delete(client, scope.project_id, [scope.never_enrolled, other_article])
        unknown = await _delete(client, scope.project_id, [scope.never_enrolled, uuid4()])
        unselected = await _delete(
            client, scope.project_id, [scope.never_enrolled, scope.inclusion_a]
        )
    assert (foreign.status_code, unknown.status_code, unselected.status_code) == (404, 404, 404)
    assert foreign.json()["error"] == unknown.json()["error"] == unselected.json()["error"]
    assert await _row_count(db_session, SEED.secondary_project) == 1
    async with client_as(str(MANAGER), db_session) as client:
        got = await client.get(_url(scope.project_id))
    assert [i["article_id"] for i in got.json()["data"]["items"]] == [str(scope.never_enrolled)]


async def test_an_empty_or_oversized_remove_is_422(db_session: AsyncSession) -> None:
    scope = await _scope_with_reviewer(db_session)
    async with client_as(str(MANAGER), db_session) as client:
        empty = await _delete(client, scope.project_id, [])
        huge = await _delete(client, scope.project_id, [uuid4() for _ in range(5001)])
    assert (empty.status_code, huge.status_code) == (422, 422)


# ----------------------------- read -----------------------------


async def test_a_reviewer_reads_source_and_date_but_never_the_overlap_flag(
    db_session: AsyncSession,
) -> None:
    scope = await _scope_with_reviewer(db_session)
    async with client_as(str(MANAGER), db_session) as client:
        await _put(
            client,
            scope.project_id,
            [scope.never_enrolled, scope.full_text_exclusion],
            selected_on="2026-01-05",
        )
        manager_view = (await client.get(_url(scope.project_id))).json()["data"]
    async with client_as(str(scope.reviewer_1), db_session) as client:
        response = await client.get(_url(scope.project_id))
    member_view = response.json()["data"]
    assert response.status_code == 200
    assert manager_view["overlap_count"] == 1
    assert member_view["overlap_count"] is None
    assert {i["overlap"] for i in member_view["items"]} == {None}
    assert {(i["source"], i["selected_on"]) for i in member_view["items"]} == {
        ("Hand search", "2026-01-05")
    }
    assert set(member_view["items"][0]) == {
        "article_id",
        "title",
        "source",
        "selected_on",
        "note",
        "selected_at",
        "overlap",
    }  # outcomes only: no reviewer, decision or conflict field


async def test_an_outsider_cannot_read_the_selection(db_session: AsyncSession) -> None:
    scope = await _scope_with_reviewer(db_session)
    async with client_as(str(OUTSIDER), db_session) as client:
        response = await client.get(_url(scope.project_id))
    assert response.status_code == 404


async def test_an_unknown_project_is_a_404_even_for_a_manager(db_session: AsyncSession) -> None:
    async with client_as(str(MANAGER), db_session) as client:
        read = await client.get(_url(uuid4()))
        put = await client.put(_url(uuid4()), json=_body([uuid4()]))
    assert (read.status_code, put.status_code) == (404, 404)
