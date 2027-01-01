"""An answer sent for an entry that is gone is told so, in words a person can use."""

from __future__ import annotations

import re
from collections.abc import AsyncGenerator
from uuid import UUID, uuid4

import pytest
import pytest_asyncio
from httpx import AsyncClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from tests.integration.conftest import SEED
from tests.integration.test_entry_group_extraction import _group, _instance, _run_in_extract
from tests.integration.test_instance_identity import _authenticated

pytestmark = pytest.mark.asyncio

_UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}", re.IGNORECASE)


@pytest_asyncio.fixture
async def as_manager(db_session: AsyncSession) -> AsyncGenerator[UUID, None]:
    """A manager may also settle differences, so both doors are theirs."""
    del db_session
    async for user_id in _authenticated(SEED.primary_profile):
        yield user_id


def _answer(instance_id: UUID, field_id: UUID, path: str) -> dict[str, object]:
    shared = {"instance_id": str(instance_id), "field_id": str(field_id)}
    if path == "decisions":
        return {**shared, "decision": "edit", "value": {"value": "x"}}
    return {**shared, "mode": "manual_override", "value": {"value": "x"}}


@pytest.mark.parametrize("path", ["decisions", "consensus"])
async def test_an_answer_in_a_removed_entry_answers_entry_removed(
    db_session: AsyncSession, db_client: AsyncClient, as_manager: UUID, path: str
) -> None:
    del as_manager
    group, _key, value = await _group(db_session)
    entry = await _instance(db_session, group, "apparent")
    run = await _run_in_extract(db_session)
    await db_session.execute(
        text("DELETE FROM public.extraction_instances WHERE id = :id"), {"id": str(entry)}
    )
    if path == "consensus":
        await db_session.execute(
            text("UPDATE public.extraction_runs SET stage = 'consensus' WHERE id = :id"),
            {"id": str(run.id)},
        )

    res = await db_client.post(f"/api/v1/runs/{run.id}/{path}", json=_answer(entry, value, path))

    assert res.status_code == 409, res.text
    error = res.json()["error"]
    assert error["code"] == "ENTRY_REMOVED"
    assert error["message"] == (
        "This entry was removed by someone in your team. Your answer in it was not saved."
    )


async def test_an_entry_of_another_article_is_answered_as_a_removed_one(
    db_session: AsyncSession, db_client: AsyncClient, as_manager: UUID
) -> None:
    """The reply never tells that the id exists elsewhere."""
    del as_manager
    group, _key, value = await _group(db_session)
    elsewhere = await _instance(db_session, group, "apparent")
    other = uuid4()
    await db_session.execute(
        text("INSERT INTO public.articles (id, project_id, title) VALUES (:id, :pid, 'Other')"),
        {"id": str(other), "pid": str(SEED.primary_project)},
    )
    await db_session.execute(
        text("UPDATE public.extraction_instances SET article_id = :a WHERE id = :id"),
        {"a": str(other), "id": str(elsewhere)},
    )
    run = await _run_in_extract(db_session)

    replies = [
        await db_client.post(
            f"/api/v1/runs/{run.id}/decisions", json=_answer(entry, value, "decisions")
        )
        for entry in (elsewhere, uuid4())
    ]

    assert [r.status_code for r in replies] == [409, 409]
    assert replies[0].json()["error"] == replies[1].json()["error"]


async def test_a_question_of_another_section_keeps_its_422_and_prints_no_id(
    db_session: AsyncSession, db_client: AsyncClient, as_manager: UUID
) -> None:
    del as_manager
    group, _key, _value = await _group(db_session)
    _other, _key2, foreign = await _group(db_session, label="Another")
    entry = await _instance(db_session, group, "apparent")
    run = await _run_in_extract(db_session)

    res = await db_client.post(
        f"/api/v1/runs/{run.id}/decisions", json=_answer(entry, foreign, "decisions")
    )

    assert res.status_code == 422, res.text
    assert not _UUID.search(res.json()["error"]["message"])
