"""The entries of a repeating section change only while the article takes answers.

Adding and renaming follow the answers: refused once the run is being compared, published or
cancelled, for everybody, with one 409 that says what to do. Comparing adds no entry (its
screen has no such control), so whoever settles differences has no exception.
"""

from __future__ import annotations

from collections.abc import AsyncGenerator
from uuid import UUID

import pytest
import pytest_asyncio
from httpx import AsyncClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.services.entry_hierarchy_service import EntryHierarchyService
from app.services.extraction_run_write import EntriesClosedError
from app.services.instance_identity_service import update_instance_identity
from tests.integration.conftest import SEED
from tests.integration.test_entry_group_extraction import (
    _coord,
    _group,
    _instance,
    _run_in_extract,
)
from tests.integration.test_instance_identity import _authenticated, _body

pytestmark = pytest.mark.asyncio

_REOPEN = "This article is closed for answers. Reopen it to change its entries."
_COMPARING = (
    "The answers of this article are being compared. Once they are published, "
    "reopen the article to change its entries."
)


async def _stage(db: AsyncSession, stage: str) -> None:
    run = await _run_in_extract(db)
    await db.execute(
        text("UPDATE public.extraction_runs SET stage = :stage WHERE id = :id"),
        {"stage": stage, "id": str(run.id)},
    )


async def _add(db: AsyncSession, group: UUID) -> None:
    await EntryHierarchyService(db).create_entry(
        **_coord(),
        entity_type_id=group,
        parent_instance_id=None,
        label="Second",
        entity_key="external",
        user_id=SEED.primary_profile,
    )


async def _rename(db: AsyncSession, entry: UUID) -> None:
    await update_instance_identity(
        db,
        instance_id=entry,
        **_coord(),
        actor_id=SEED.primary_profile,
        label="Renamed",
        entity_key=None,
    )


async def _labels(db: AsyncSession, group: UUID) -> list[str]:
    rows = await db.execute(
        text("SELECT label FROM public.extraction_instances WHERE entity_type_id = :g ORDER BY 1"),
        {"g": str(group)},
    )
    return list(rows.scalars())


@pytest.mark.parametrize(
    ("stage", "message"),
    [("consensus", _COMPARING), ("finalized", _REOPEN), ("cancelled", _REOPEN)],
)
async def test_a_closed_article_takes_no_new_entry_and_no_new_name(
    db_session: AsyncSession, stage: str, message: str
) -> None:
    group, _key, _value = await _group(db_session)
    entry = await _instance(db_session, group, "apparent")
    await _stage(db_session, stage)

    for write in (_add(db_session, group), _rename(db_session, entry)):
        with pytest.raises(EntriesClosedError) as refused:
            await write
        assert (refused.value.code, refused.value.message) == ("ENTRIES_CLOSED", message)
    assert await _labels(db_session, group) == ["apparent"]


@pytest.mark.parametrize("before", [None, "finalized", "cancelled"])
async def test_an_article_open_for_answers_takes_both(
    db_session: AsyncSession, before: str | None
) -> None:
    """``before`` is the run a reopened article keeps beside its new one."""
    group, _key, _value = await _group(db_session)
    entry = await _instance(db_session, group, "apparent")
    if before is not None:
        await _stage(db_session, before)
    await _run_in_extract(db_session)

    await _add(db_session, group)
    await _rename(db_session, entry)

    assert await _labels(db_session, group) == ["Renamed", "Second"]


@pytest_asyncio.fixture
async def as_manager(db_session: AsyncSession) -> AsyncGenerator[UUID, None]:
    del db_session
    async for user_id in _authenticated(SEED.primary_profile):
        yield user_id


@pytest.mark.parametrize("write", ["add", "rename"])
async def test_the_api_answers_one_409_to_a_manager_too(
    db_session: AsyncSession, db_client: AsyncClient, as_manager: UUID, write: str
) -> None:
    del as_manager
    group, _key, _value = await _group(db_session)
    entry = await _instance(db_session, group, "apparent")
    await _stage(db_session, "finalized")

    path = "/api/v1/extraction/instances"
    if write == "add":
        res = await db_client.post(
            path, json=_body(entityTypeId=str(group), label="Second", entityKey="external")
        )
    else:
        res = await db_client.patch(f"{path}/{entry}", json=_body(label="Renamed"))

    assert res.status_code == 409, res.text
    assert res.json()["error"]["code"] == "ENTRIES_CLOSED"
    assert res.json()["error"]["message"] == _REOPEN
