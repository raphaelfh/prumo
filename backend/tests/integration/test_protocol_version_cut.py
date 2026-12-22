"""One version per protocol write, cut by ``versioned_write`` and nowhere else.

The writers run here; the two MCP tools' versions are asserted in
``mcp/test_mcp_review_question.py`` and ``mcp/test_mcp_update_project_details.py``,
whose fixtures hold the credential and the in-process client.
"""

from __future__ import annotations

import json
from typing import Any
from uuid import UUID

import pytest
from httpx import AsyncClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.schemas.project_details import ProjectDetailsExpected as E
from app.schemas.project_details import ProjectDetailsFields as F
from app.services.project_ai_context import (
    StaleProtocolRevisionError,
    build_review_question,
    set_ai_context,
)
from app.services.project_details_service import update_details
from app.services.protocol_version_service import VersionActor, versioned_write
from tests.integration.conftest import SEED
from tests.integration.helpers import committed_project, engine_setup
from tests.integration.helpers.committed_project import race
from tests.integration.helpers.protocol_versions import versions_of
from tests.integration.helpers.shared_fixtures import make_project

client_as_manager = engine_setup.client_as_manager
session_factory = committed_project.session_factory
project_id = committed_project.project_id

_DETAILS = "/api/v1/projects/{pid}/details"
_SLOT = {"description": "Adults", "inclusion": [], "exclusion": []}


async def _project(db: AsyncSession, pid: UUID, *columns: str) -> dict[str, Any]:
    row = await db.execute(
        text(f"SELECT {', '.join(columns)} FROM public.projects WHERE id = :p"), {"p": str(pid)}
    )
    return dict(row.mappings().one())


async def _raw(db: AsyncSession, pid: UUID, **columns: Any) -> None:
    """Write protocol columns with raw SQL: no counter, no version."""
    assignments = ", ".join(f"{name} = CAST(:{name} AS jsonb)" for name in columns)
    await db.execute(
        text(f"UPDATE public.projects SET {assignments} WHERE id = :p"),
        {"p": str(pid), **{name: json.dumps(value) for name, value in columns.items()}},
    )
    await db.flush()
    db.expire_all()


async def _text_column(db: AsyncSession, pid: UUID, column: str, value: str) -> None:
    await db.execute(
        text(f"UPDATE public.projects SET {column} = :v WHERE id = :p"),
        {"v": value, "p": str(pid)},
    )
    await db.flush()
    db.expire_all()


async def _put(
    db: AsyncSession,
    pid: UUID,
    *,
    slots: dict[str, dict[str, Any]] | None = None,
    picots_enabled: bool | None = None,
    revision_offset: int = 0,
) -> Any:
    """The question writer as the page's manager runs it: one version per call."""
    revision = (await _project(db, pid, "protocol_revision"))["protocol_revision"]
    return await versioned_write(
        db,
        pid,
        actor=VersionActor(user_id=SEED.primary_profile),
        write=lambda: set_ai_context(
            db,
            pid,
            slot_updates=slots,
            picots_enabled=picots_enabled,
            expected_revision=revision + revision_offset,
        ),
    )


async def _patch(client: AsyncClient, pid: UUID, fields: dict, expected: dict) -> Any:
    res = await client.patch(
        _DETAILS.format(pid=pid), json={"fields": fields, "expected": expected}
    )
    assert res.status_code == 200, res.text
    return res.json()["data"]


async def test_first_change_keeps_the_stored_protocol_as_the_starting_point(
    db_session: AsyncSession, client_as_manager: AsyncClient
) -> None:
    pid = await make_project(db_session)
    await _raw(db_session, pid, eligibility_criteria={"inclusion": ["old"], "exclusion": ["x"]})

    await _patch(
        client_as_manager,
        pid,
        {"eligibility_criteria": {"inclusion": ["new"], "exclusion": ["x"]}},
        {"eligibility_criteria": {"inclusion": ["old"], "exclusion": ["x"]}},
    )

    versions = await versions_of(db_session, pid)
    assert [v["origin"] for v in versions] == ["baseline", "edit"]
    assert [v["number"] for v in versions] == [1, 2]
    assert versions[0]["snapshot"]["eligibility_criteria"] == {
        "inclusion": ["old"],
        "exclusion": ["x"],
    }
    assert versions[0]["author_id"] is None
    assert versions[0]["changed_fields"] == []
    assert versions[1]["author_id"] == SEED.primary_profile
    assert versions[1]["changed_fields"] == ["eligibility_criteria.inclusion"]


@pytest.mark.parametrize("surface", ["set_ai_context", "patch_details"])
async def test_each_writer_makes_one_version(
    surface: str, db_session: AsyncSession, client_as_manager: AsyncClient
) -> None:
    pid = await make_project(db_session)
    await _put(db_session, pid, slots={"population": _SLOT})
    before = len(await versions_of(db_session, pid))

    if surface == "set_ai_context":
        await _put(db_session, pid, slots={"population": {**_SLOT, "description": "Kids"}})
    else:
        await _patch(client_as_manager, pid, {"review_title": "T"}, {"review_title": None})

    versions = await versions_of(db_session, pid)
    assert len(versions) == before + 1
    assert versions[-1]["origin"] == "edit"
    assert versions[-1]["author_id"] == SEED.primary_profile
    assert versions[-1]["agent_connection_id"] is None
    assert versions[-1]["agent_name"] is None


async def test_ai_context_with_question_and_switch_is_one_version_and_one_count(
    db_session: AsyncSession,
) -> None:
    pid = await make_project(db_session)
    start = (await _project(db_session, pid, "protocol_revision"))["protocol_revision"]

    await _put(
        db_session, pid, slots={"population": {"description": "Adults"}}, picots_enabled=False
    )

    versions = await versions_of(db_session, pid)
    assert versions[-1]["changed_fields"] == ["picots.population.description", "picots_enabled"]
    assert (await _project(db_session, pid, "protocol_revision"))["protocol_revision"] == start + 1
    assert versions[-1]["protocol_revision"] == start + 1
    assert versions[0]["protocol_revision"] == start


@pytest.mark.parametrize("field", ["name", "description", "review_title"])
async def test_no_version_when_the_protocol_did_not_change(
    field: str, db_session: AsyncSession, client_as_manager: AsyncClient
) -> None:
    pid = await make_project(db_session)
    await _text_column(db_session, pid, "review_title", "Same")
    current = (await _project(db_session, pid, field))[field]
    new = current if field == "review_title" else "New"

    await _patch(client_as_manager, pid, {field: new}, {field: current})

    assert await versions_of(db_session, pid) == []


_LEGACY = {
    "population": "Adults",
    "timing": {"prediction_moment": "at admission", "prediction_horizon": "30 days"},
}


async def test_resaving_a_legacy_row_in_canonical_form_makes_no_version(
    db_session: AsyncSession,
) -> None:
    pid = await make_project(db_session)
    await _raw(db_session, pid, picots_config_ai_review=_LEGACY)

    await _put(
        db_session,
        pid,
        slots={
            "population": {"description": "Adults"},
            "timing": {"description": "at admission; 30 days"},
        },
    )

    assert await versions_of(db_session, pid) == []


async def test_a_real_change_on_a_legacy_row_is_not_lost(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    await _raw(db_session, pid, picots_config_ai_review=_LEGACY)

    await _put(db_session, pid, slots={"population": {"description": "Children"}})

    versions = await versions_of(db_session, pid)
    assert [v["origin"] for v in versions] == ["baseline", "edit"]
    assert versions[0]["snapshot"]["picots_config_ai_review"] == _LEGACY


async def test_a_change_made_outside_is_kept_first(
    db_session: AsyncSession, client_as_manager: AsyncClient
) -> None:
    pid = await make_project(db_session)
    await _put(db_session, pid, slots={"population": _SLOT})
    assert len(await versions_of(db_session, pid)) == 2
    await _text_column(db_session, pid, "review_rationale", "Changed outside")

    await _patch(
        client_as_manager,
        pid,
        {"protocol_metadata": {"funding": "NIH"}},
        {
            "protocol_metadata": (await _project(db_session, pid, "protocol_metadata"))[
                "protocol_metadata"
            ]
        },
    )

    versions = await versions_of(db_session, pid)
    assert [v["origin"] for v in versions[2:]] == ["external", "edit"]
    external, edit = versions[2], versions[3]
    assert external["author_id"] is None
    assert external["changed_fields"] == ["review_rationale"]
    assert external["snapshot"]["review_rationale"] == "Changed outside"
    assert edit["changed_fields"] == ["protocol_metadata.funding"]


async def test_a_funding_edit_leaves_the_counter_and_the_prompt(
    db_session: AsyncSession, client_as_manager: AsyncClient
) -> None:
    pid = await make_project(db_session)
    await _put(
        db_session,
        pid,
        slots={"population": {"description": "Adults", "inclusion": ["ICU"], "exclusion": []}},
    )
    expected_text = "- Population: Adults\n  Include: ICU"
    question = await build_review_question(db_session, pid)
    assert question is not None and question.text == expected_text
    count = len(await versions_of(db_session, pid))
    revision = (await _project(db_session, pid, "protocol_revision"))["protocol_revision"]

    await _patch(
        client_as_manager,
        pid,
        {"protocol_metadata": {"funding": "NIH"}},
        {
            "protocol_metadata": (await _project(db_session, pid, "protocol_metadata"))[
                "protocol_metadata"
            ]
        },
    )

    versions = await versions_of(db_session, pid)
    assert len(versions) == count + 1
    assert versions[-1]["protocol_revision"] == revision
    assert (await _project(db_session, pid, "protocol_revision"))["protocol_revision"] == revision
    after = await build_review_question(db_session, pid)
    assert after is not None and after.text == expected_text


async def test_a_refused_write_leaves_no_version(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    revision = (await _project(db_session, pid, "protocol_revision"))["protocol_revision"]

    with pytest.raises(StaleProtocolRevisionError):
        await _put(db_session, pid, slots={"population": _SLOT}, revision_offset=5)

    assert await versions_of(db_session, pid) == []
    assert (await _project(db_session, pid, "protocol_revision"))["protocol_revision"] == revision


async def test_two_writers_get_consecutive_numbers(
    session_factory: async_sessionmaker[AsyncSession], project_id: UUID
) -> None:
    actor = VersionActor(user_id=SEED.primary_profile)
    async with session_factory() as db:
        revision = (await _project(db, project_id, "protocol_revision"))["protocol_revision"]

    def details(db: AsyncSession) -> Any:
        return versioned_write(
            db,
            project_id,
            actor=actor,
            write=lambda: update_details(
                db, project_id=project_id, fields=F(review_title="T"), expected=E(review_title=None)
            ),
        )

    def question(db: AsyncSession) -> Any:
        return versioned_write(
            db,
            project_id,
            actor=actor,
            write=lambda: set_ai_context(
                db,
                project_id,
                slot_updates={"population": _SLOT},
                picots_enabled=None,
                expected_revision=revision,
            ),
        )

    await race(session_factory, details, question)

    async with session_factory() as db:
        versions = await versions_of(db, project_id)
    assert [v["number"] for v in versions] == [1, 2, 3]
    assert [v["origin"] for v in versions] == ["baseline", "edit", "edit"]
