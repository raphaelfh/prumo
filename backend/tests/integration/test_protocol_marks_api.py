"""POST /api/v1/projects/{id}/protocol/marks, and the marks on the page's read."""

from __future__ import annotations

from typing import Any
from uuid import UUID, uuid4

import pytest
from httpx import ASGITransport, AsyncClient, Response
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession
from structlog.testing import capture_logs

from app.core.deps import get_db
from tests.integration.conftest import SEED
from tests.integration.helpers import engine_setup
from tests.integration.helpers.screening_fixtures import (
    add_decision,
    add_member,
    enroll_articles,
    make_screening_article,
    set_policy,
)
from tests.integration.helpers.shared_fixtures import make_project

_SECRET = "zebra-reason"


async def _request(
    db: AsyncSession,
    method: str,
    path: str,
    *,
    profile: UUID = SEED.primary_profile,
    **kwargs: Any,
) -> Response:
    try:
        async with engine_setup.client_as(str(profile), db) as client:
            return await client.request(method, f"/api/v1/projects/{path}", **kwargs)
    finally:
        engine_setup.app.dependency_overrides.clear()


async def _read(
    db: AsyncSession, pid: UUID, profile: UUID = SEED.primary_profile
) -> dict[str, Any]:
    response = await _request(db, "GET", f"{pid}/protocol", profile=profile)
    assert response.status_code == 200, response.text
    return response.json()["data"]


async def _edit(db: AsyncSession, pid: UUID, title: str) -> None:
    base = (await _read(db, pid))["base_version"]
    response = await _request(
        db,
        "PATCH",
        f"{pid}/protocol",
        json={"base_version": base, "fields": {"review_title": title}},
    )
    assert response.status_code == 200, response.text


async def _post(
    db: AsyncSession, pid: UUID, body: dict[str, Any], profile: UUID = SEED.primary_profile
) -> Response:
    return await _request(db, "POST", f"{pid}/protocol/marks", profile=profile, json=body)


async def _body(db: AsyncSession, pid: UUID, kind: str, **over: Any) -> dict[str, Any]:
    page = await _read(db, pid)
    return {
        "kind": kind,
        "base_version": page["base_version"],
        "last_mark": page["marks"]["last"],
        **over,
    }


async def _mark(db: AsyncSession, pid: UUID, kind: str, **over: Any) -> dict[str, Any]:
    response = await _post(db, pid, await _body(db, pid, kind, **over))
    assert response.status_code == 200, response.text
    return response.json()["data"]


async def _count(db: AsyncSession, pid: UUID) -> int:
    return (
        await db.execute(
            text("SELECT count(*) FROM public.protocol_marks WHERE project_id = :p"),
            {"p": str(pid)},
        )
    ).scalar_one()


async def _saved_project(db: AsyncSession) -> UUID:
    pid = await make_project(db)
    await _edit(db, pid, "A")
    return pid


@pytest.mark.asyncio
async def test_a_manager_marks_and_gets_the_page(db_session: AsyncSession) -> None:
    pid = await _saved_project(db_session)

    page = await _mark(db_session, pid, "final")

    assert page["marks"]["last"] == 1
    assert page["marks"]["final"] == {
        "version": 2,
        "date": page["marks"]["final"]["date"],
        "amendment": None,
        "changed": [],
        "screening_begun": False,
    }
    assert page["document"]["review_title"] == "A"
    assert page["can_edit"] is True
    assert page == await _read(db_session, pid)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("state", "expected"),
    [
        ("final", True),
        ("never_marked", False),
        ("withdrawn", False),
        ("amended", False),
        ("choice", False),
        ("answer", False),
    ],
)
async def test_can_withdraw_on_the_read(
    db_session: AsyncSession, state: str, expected: bool
) -> None:
    pid = await _saved_project(db_session)
    if state != "never_marked":
        await _mark(db_session, pid, "final")
    if state == "withdrawn":
        await _mark(db_session, pid, "withdrawn")
    if state == "amended":
        await _edit(db_session, pid, "B")
        await _mark(db_session, pid, "amendment")
    if state == "choice":
        await set_policy(db_session, pid, title_abstract="one_person")
    if state == "answer":
        article = await make_screening_article(db_session, pid)
        [assignment] = await enroll_articles(db_session, pid, [article], by=SEED.primary_profile)
        await add_decision(db_session, assignment, SEED.primary_profile, "include")

    assert (await _read(db_session, pid))["marks"]["can_withdraw"] is expected


@pytest.mark.asyncio
async def test_a_reviewer_reads_the_mark_and_cannot_make_one(db_session: AsyncSession) -> None:
    pid = await _saved_project(db_session)
    await _mark(db_session, pid, "final")
    reviewer = await add_member(db_session, pid, "reviewer")

    marks = (await _read(db_session, pid, profile=reviewer))["marks"]
    response = await _post(
        db_session, pid, await _body(db_session, pid, "withdrawn"), profile=reviewer
    )

    assert (marks["last"], marks["final"]["version"], marks["can_withdraw"]) == (1, 2, True)
    assert response.status_code == 403, response.text
    assert await _count(db_session, pid) == 1


@pytest.mark.asyncio
async def test_an_outsider_and_a_missing_project_are_one_answer(
    db_session: AsyncSession,
) -> None:
    pid = await _saved_project(db_session)
    body = {"kind": "final", "base_version": 2, "last_mark": None}

    outsider = await _post(db_session, pid, body, profile=SEED.outsider_profile)
    missing = await _post(db_session, uuid4(), body, profile=SEED.outsider_profile)

    async def override_get_db():  # noqa: ANN202
        yield db_session

    engine_setup.app.dependency_overrides[get_db] = override_get_db
    try:
        async with AsyncClient(
            transport=ASGITransport(app=engine_setup.app), base_url="http://test"
        ) as client:
            anonymous = await client.post(f"/api/v1/projects/{pid}/protocol/marks", json=body)
    finally:
        engine_setup.app.dependency_overrides.clear()

    assert (outsider.status_code, missing.status_code) == (403, 403)
    assert outsider.json()["error"] == missing.json()["error"]
    assert anonymous.status_code == 401, anonymous.text
    assert await _count(db_session, pid) == 0


@pytest.mark.asyncio
async def test_a_refusal_has_its_code_and_no_details(db_session: AsyncSession) -> None:
    pid = await _saved_project(db_session)

    response = await _post(db_session, pid, await _body(db_session, pid, "withdrawn"))

    assert response.status_code == 409, response.text
    error = response.json()["error"]
    assert (error["code"], error["details"]) == ("PROTOCOL_MARK_NOT_POSSIBLE", None)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "body",
    [
        {"kind": "final", "reason": _SECRET},
        {"kind": "withdrawn", "reason": _SECRET},
        {"kind": "amendment", "reason": _SECRET + "x" * (2001 - len(_SECRET))},
        {"kind": "amendment", "reason": _SECRET + "\x00"},
        {"kind": "amendment", "reason": _SECRET, "version": 2},
        {"kind": "approved", "reason": _SECRET},
    ],
    ids=["final_reason", "withdrawn_reason", "too_long", "nul", "unknown_key", "unknown_kind"],
)
async def test_what_the_request_refuses(db_session: AsyncSession, body: dict[str, Any]) -> None:
    pid = await _saved_project(db_session)

    with capture_logs() as logs:
        response = await _post(db_session, pid, {"base_version": 2, "last_mark": None, **body})

    assert response.status_code == 422, response.text
    assert response.json()["error"]["code"] == "VALIDATION_ERROR"
    assert [log["event"] for log in logs if log["event"] == "request_validation_error"]
    assert _SECRET not in str(logs)
    assert _SECRET not in response.text
    assert await _count(db_session, pid) == 0


@pytest.mark.asyncio
async def test_a_reason_of_2000_is_stored_and_not_logged(db_session: AsyncSession) -> None:
    pid = await _saved_project(db_session)
    await _mark(db_session, pid, "final")
    await _edit(db_session, pid, "B")
    reason = _SECRET + "x" * (2000 - len(_SECRET))

    with capture_logs() as logs:
        await _mark(db_session, pid, "amendment", reason=reason)

    [marked] = [log for log in logs if log["event"] == "protocol_marked"]
    assert (marked["kind"], marked["number"], marked["version"]) == ("amendment", 2, 3)
    assert _SECRET not in str(logs)
    assert await _count(db_session, pid) == 2
