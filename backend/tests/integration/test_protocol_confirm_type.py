"""POST /api/v1/projects/{id}/protocol/review-type/confirm: a type nobody chose becomes chosen.

The text does not change, so the version names the review type and leaves the counter
as it was. The decision is taken under the project row lock.
"""

from __future__ import annotations

from uuid import UUID, uuid4

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.repositories.protocol_version_repository import ProtocolVersionRepository
from app.schemas.project_details import ProjectDetailsExpected as E
from app.schemas.project_details import ProjectDetailsFields as F
from app.schemas.protocol import ProtocolFieldsWrite
from app.services.project_details_service import update_details
from app.services.protocol_page_service import confirm_review_type, read_protocol, save_protocol
from app.services.protocol_version_service import (
    VersionActor,
    owned_protocol_version,
    versioned_write,
)
from tests.integration.conftest import SEED
from tests.integration.helpers import committed_project, engine_setup
from tests.integration.helpers.screening_fixtures import add_member
from tests.integration.helpers.shared_fixtures import make_project

session_factory = committed_project.session_factory
project_id = committed_project.project_id

_URL = "/api/v1/projects/{pid}/protocol"
_CONFIRM = _URL + "/review-type/confirm"
_PERSON = VersionActor(user_id=SEED.primary_profile)
_AGENT = VersionActor(
    user_id=SEED.primary_profile,
    origin="agent",
    agent_connection_id=uuid4(),
    agent_name="pytest-agent",
)


async def _call(
    db: AsyncSession,
    method: str,
    url: str,
    *,
    profile: UUID = SEED.primary_profile,
    json: dict | None = None,
):
    try:
        async with engine_setup.client_as(str(profile), db) as client:
            return await client.request(method, url, json=json)
    finally:
        engine_setup.app.dependency_overrides.clear()


async def _confirm(db: AsyncSession, pid: UUID, seen: str = "interventional") -> dict:
    response = await _call(db, "POST", _CONFIRM.format(pid=pid), json={"review_type": seen})
    assert response.status_code == 200, response.text
    return response.json()["data"]


async def _read(db: AsyncSession, pid: UUID) -> dict:
    response = await _call(db, "GET", _URL.format(pid=pid))
    assert response.status_code == 200, response.text
    return response.json()["data"]


async def _versions(db: AsyncSession, pid: UUID) -> list[tuple[int, str, list[str]]]:
    rows = await ProtocolVersionRepository(db).page(pid, before=None, limit=20)
    return [(v.number, v.origin, list(v.changed_fields)) for v in reversed(rows)]


async def _sql(db: AsyncSession, pid: UUID, assignment: str) -> None:
    """A change made outside prumo."""
    await db.execute(
        text(f"UPDATE public.projects SET {assignment} WHERE id = :pid"), {"pid": str(pid)}
    )
    await db.flush()


async def _write(db: AsyncSession, pid: UUID, fields: F, expected: E, actor=_PERSON) -> None:
    await versioned_write(
        db,
        pid,
        actor=actor,
        write=lambda: update_details(db, project_id=pid, fields=fields, expected=expected),
    )


@pytest.mark.asyncio
async def test_confirm_records_one_version_naming_the_type(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    before = await _read(db_session, pid)

    data = await _confirm(db_session, pid)

    assert await _versions(db_session, pid) == [(1, "baseline", []), (2, "edit", ["review_type"])]
    baseline, confirmed = [
        await owned_protocol_version(db_session, project_id=pid, number=n) for n in (1, 2)
    ]
    assert baseline.snapshot == confirmed.snapshot
    assert confirmed.author_id == SEED.primary_profile
    assert data["revision"] == before["revision"] == confirmed.protocol_revision
    assert data["review_type_chosen"] is True
    assert data["version"] == data["base_version"] == 2
    assert data["can_edit"] is True
    (need,) = [n for n in data["needs"] if n["key"] == "review_type"]
    assert need["missing"] is False


@pytest.mark.asyncio
async def test_confirm_makes_an_empty_protocol_not_empty(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    assert (await _read(db_session, pid))["is_empty"] is True

    assert (await _confirm(db_session, pid))["is_empty"] is False
    assert (await _read(db_session, pid))["is_empty"] is False

    saved = await make_project(db_session)
    response = await _call(
        db_session,
        "PATCH",
        _URL.format(pid=saved),
        json={"base_version": 1, "fields": {"review_type": "diagnostic"}},
    )
    assert response.status_code == 200, response.text
    assert response.json()["data"]["is_empty"] is False
    assert (await _read(db_session, saved))["is_empty"] is False


@pytest.mark.asyncio
async def test_confirm_keeps_an_outside_change_first(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    await _write(db_session, pid, F(review_title="A"), E(review_title=None))
    await _sql(db_session, pid, "review_title = 'B'")

    data = await _confirm(db_session, pid)

    assert (await _versions(db_session, pid))[2:] == [
        (3, "external", ["review_title"]),
        (4, "edit", ["review_type"]),
    ]
    external = await owned_protocol_version(db_session, project_id=pid, number=3)
    assert external.author_id is None
    assert data["version"] == 4
    assert data["document"]["review_title"] == "B"


@pytest.mark.asyncio
@pytest.mark.parametrize("chooser", ["edit", "agent", "sql"])
async def test_confirm_records_nothing_when_it_was_chosen(
    chooser: str, db_session: AsyncSession
) -> None:
    pid = await make_project(db_session)
    if chooser == "sql":
        # "other" is a value a project can start with: only the change itself shows the choice.
        await _write(db_session, pid, F(review_title="A"), E(review_title=None))
        await _sql(db_session, pid, "review_type = 'other'")
    else:
        await _write(
            db_session,
            pid,
            F(review_type="other"),
            E(review_type="interventional"),
            actor=_AGENT if chooser == "agent" else _PERSON,
        )
    before = await _versions(db_session, pid)

    data = await _confirm(db_session, pid, "other")

    assert await _versions(db_session, pid) == before
    assert data["review_type_chosen"] is True
    assert data["document"]["review_type"] == "other"


@pytest.mark.asyncio
@pytest.mark.parametrize("stored", ["diagnostic", None])
async def test_confirm_records_nothing_for_another_type(
    stored: str | None, db_session: AsyncSession
) -> None:
    pid = await make_project(db_session)
    await _sql(
        db_session, pid, "review_type = NULL" if stored is None else f"review_type = '{stored}'"
    )

    data = await _confirm(db_session, pid, "other")

    assert await _versions(db_session, pid) == []
    assert data["document"]["review_type"] == stored
    assert data["review_type_chosen"] is (stored is not None)


@pytest.mark.asyncio
async def test_two_confirms_at_once_make_one_version(
    session_factory: async_sessionmaker[AsyncSession], project_id: UUID
) -> None:
    def confirm(db: AsyncSession):
        return confirm_review_type(
            db, project_id, user_id=SEED.primary_profile, seen="interventional"
        )

    await committed_project.race(session_factory, confirm, confirm)

    async with session_factory() as db:
        assert await _versions(db, project_id) == [
            (1, "baseline", []),
            (2, "edit", ["review_type"]),
        ]


@pytest.mark.asyncio
@pytest.mark.parametrize("confirm_first", [True, False])
async def test_a_confirm_and_a_new_type_at_once(
    confirm_first: bool, session_factory: async_sessionmaker[AsyncSession], project_id: UUID
) -> None:
    def confirm(db: AsyncSession):
        return confirm_review_type(
            db, project_id, user_id=SEED.primary_profile, seen="interventional"
        )

    def save(db: AsyncSession):
        return save_protocol(
            db,
            project_id,
            user_id=SEED.primary_profile,
            base_version=1,
            fields=ProtocolFieldsWrite(review_type="diagnostic"),
            note=None,
            keep=[],
        )

    first, second = (confirm, save) if confirm_first else (save, confirm)
    await committed_project.race(session_factory, first, second)

    async with session_factory() as db:
        versions = await _versions(db, project_id)
        read = await read_protocol(db, project_id, can_edit=True)
        latest = await ProtocolVersionRepository(db).latest(project_id)
    assert read.document.review_type == "diagnostic"
    # The confirm either came first, or found another type and recorded nothing.
    assert [number for number, _, _ in versions] == ([1, 2, 3] if confirm_first else [1, 2])
    assert latest is not None and latest.snapshot["review_type"] == "diagnostic"
    assert read.version == latest.number


@pytest.mark.asyncio
@pytest.mark.parametrize("role", ["reviewer", "viewer", "outsider", "missing project"])
async def test_who_may_not_confirm(role: str, db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    profile = SEED.primary_profile
    if role in ("reviewer", "viewer"):
        profile = await add_member(db_session, pid, role)
    elif role == "outsider":
        profile = SEED.outsider_profile
    target = uuid4() if role == "missing project" else pid

    response = await _call(
        db_session,
        "POST",
        _CONFIRM.format(pid=target),
        profile=profile,
        json={"review_type": "interventional"},
    )

    assert response.status_code == 403, response.text
    assert await _versions(db_session, pid) == []


@pytest.mark.asyncio
async def test_an_outsider_cannot_tell_a_project_from_a_missing_one(
    db_session: AsyncSession,
) -> None:
    pid = await make_project(db_session)

    async def answer(target: UUID) -> tuple[int, str, str]:
        response = await _call(
            db_session,
            "POST",
            _CONFIRM.format(pid=target),
            profile=SEED.outsider_profile,
            json={"review_type": "interventional"},
        )
        error = response.json()["error"]
        return response.status_code, error["code"], error["message"]

    there = await answer(pid)

    assert there[0] == 403
    assert await answer(uuid4()) == there


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "body",
    [{"review_type": "mapping"}, {"review_type": None}, {}, {"review_type": "other", "x": 1}],
)
async def test_an_unknown_review_type_is_refused(body: dict, db_session: AsyncSession) -> None:
    pid = await make_project(db_session)

    response = await _call(db_session, "POST", _CONFIRM.format(pid=pid), json=body)

    assert response.status_code == 422, response.text
    assert await _versions(db_session, pid) == []
