"""Log a search that brings no records, and what an import says of the count its site showed."""

from __future__ import annotations

import logging
from collections.abc import AsyncGenerator
from datetime import date
from typing import Any
from uuid import UUID, uuid4

import pytest
import pytest_asyncio
from httpx import AsyncClient, Response
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from structlog.testing import capture_logs

from app.core.error_handler import ValidationError
from app.main import app
from app.models.search_run import SearchRun
from app.schemas.search_run import ImportSearch, SearchLog
from app.services.prisma_service import prisma_counts
from app.services.search.log import log_search
from tests.integration.conftest import SEED
from tests.integration.helpers import engine_setup
from tests.integration.helpers.ris_import import (
    Factory,
    embase_record,
    import_file,
)
from tests.integration.helpers.shared_fixtures import make_project, throwaway_project

_DAY = date(2026, 3, 1)
_REASON = "ICTRP exports no format prumo reads"
_NEW: dict[str, Any] = {"source": "ictrp", "searched_on": "2026-03-01"}
_MARKER = "zz-marker-log"


@pytest_asyncio.fixture
async def project(db_session: AsyncSession) -> AsyncGenerator[tuple[UUID, AsyncClient], None]:
    pid = await make_project(db_session)
    async with engine_setup.client_as(str(SEED.primary_profile), db_session) as client:
        yield pid, client
    app.dependency_overrides.clear()


async def _post(project: tuple[UUID, AsyncClient], body: dict[str, Any]) -> Response:
    pid, client = project
    return await client.post(f"/api/v1/projects/{pid}/searches", json=body)


@pytest.mark.parametrize(
    ("body", "status"),
    [
        ({}, 422),
        ({"reported_count": 0, "not_imported_reason": _REASON}, 422),
        ({"reported_count": 0, "not_imported_reason": None}, 201),
        ({"reported_count": 5}, 422),
        ({"reported_count": 37, "not_imported_reason": _REASON}, 201),
        ({"not_imported_reason": _REASON}, 201),
        ({"not_imported_reason": "  "}, 422),
        ({"reported_count": -1, "not_imported_reason": _REASON}, 422),
        ({"reported_count": 2_147_483_648, "not_imported_reason": _REASON}, 422),
    ],
)
async def test_a_logged_search_needs_zero_results_or_a_reason(
    project: tuple[UUID, AsyncClient], body: dict[str, Any], status: int
) -> None:
    response = await _post(project, _NEW | body)

    assert response.status_code == status, response.text


async def test_a_search_sent_again_after_a_lost_answer_is_stored_once(
    project: tuple[UUID, AsyncClient], db_session: AsyncSession
) -> None:
    pid, client = project
    body = _NEW | {"reported_count": 0, "request_id": str(uuid4())}
    first, again = await _post(project, body), await _post(project, body)
    other = await _post(project, body | {"request_id": str(uuid4())})
    unnamed = await _post(project, body | {"request_id": None})
    elsewhere = await _post((await make_project(db_session), client), body)

    assert {r.status_code for r in (first, again, other, unnamed, elsewhere)} == {201}
    assert again.json()["data"] == first.json()["data"]
    assert len({r.json()["data"]["id"] for r in (first, other, unnamed, elsewhere)}) == 4
    stored = await db_session.scalar(
        select(func.count()).select_from(SearchRun).where(SearchRun.project_id == pid)
    )
    assert stored == 3


async def test_what_a_logged_search_stores(project: tuple[UUID, AsyncClient]) -> None:
    pasted = await _post(project, _NEW | {"reported_count": 0, "query_text": " asthma\n"})
    unkept = await _post(project, _NEW | {"not_imported_reason": _REASON, "reported_count": 37})

    first, second = pasted.json()["data"], unkept.json()["data"]
    assert (first["query_origin"], first["query_text"]) == ("pasted", " asthma\n")
    assert (first["kind"], first["reported_count"]) == ("register", 0)
    assert (second["query_origin"], second["query_text"]) == ("not_recorded", None)
    assert (second["created_by"], second["corrections"]) == (str(SEED.primary_profile), [])
    assert (second["withdrawn_at"], second["withdrawn_by"]) == (None, None)


@pytest.mark.parametrize(
    ("body", "status"),
    [
        ({"source": "other", "source_label": "CINAHL", "kind": "database"}, 201),
        ({"source": "other", "source_label": "CINAHL"}, 422),
        ({"source": "other", "kind": "database"}, 422),
        ({"source": "embase", "source_label": "CINAHL"}, 422),
        ({"source": "embase", "kind": "database"}, 422),
    ],
)
async def test_only_another_source_is_named(
    project: tuple[UUID, AsyncClient], body: dict[str, Any], status: int
) -> None:
    response = await _post(project, _NEW | {"reported_count": 0} | body)

    assert response.status_code == status, response.text


@pytest.mark.parametrize(
    "field", ["run_here", "created_by", "found_ids", "withdrawn_at", "query_origin"]
)
async def test_the_server_fields_are_refused(project: tuple[UUID, AsyncClient], field: str) -> None:
    response = await _post(project, _NEW | {"reported_count": 0, field: None})

    assert response.status_code == 422, response.text


async def test_the_query_and_the_reason_are_not_logged(
    project: tuple[UUID, AsyncClient], caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.DEBUG)
    body = _NEW | {"query_text": _MARKER, "not_imported_reason": _MARKER}
    with capture_logs() as logs:
        saved = await _post(project, body)
        refused = await _post(project, body | {"reported_count": 0})

    assert (saved.status_code, refused.status_code) == (201, 422)
    assert logs
    assert _MARKER not in repr(logs)
    assert _MARKER not in caplog.text + repr([record.__dict__ for record in caplog.records])
    assert _MARKER not in refused.text


def _import(**fields: Any) -> ImportSearch:
    return ImportSearch.model_validate({"source": "embase", "searched_on": _DAY, **fields})


async def _stored(factory: Factory, project_id: UUID) -> list[SearchRun]:
    async with factory() as session:
        query = select(SearchRun).where(SearchRun.project_id == project_id)
        return list(await session.scalars(query))


async def test_the_first_batch_carries_the_count(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as pid:
        await import_file(
            session_factory, pid, [embase_record("L1")], search=_import(reported_count=812)
        )

        [search] = await _stored(session_factory, pid)
        assert search.reported_count == 812


async def test_an_old_body_has_no_count(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as pid:
        await import_file(session_factory, pid, [embase_record("L1")], search=_import())

        [search] = await _stored(session_factory, pid)
        assert search.reported_count is None


async def _log(factory: Factory, project_id: UUID, **body: Any) -> UUID:
    async with factory() as session:
        read = await log_search(
            session,
            project_id=project_id,
            user_id=SEED.primary_profile,
            body=SearchLog.model_validate({"source": "embase", "searched_on": _DAY, **body}),
        )
    return read.id


async def test_a_search_logged_without_records_takes_no_file(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as pid:
        left_out = await _log(session_factory, pid, not_imported_reason=_REASON)
        empty = await _log(session_factory, pid, reported_count=0)

        with pytest.raises(ValidationError) as refused:
            await import_file(
                session_factory, pid, [embase_record("L1")], search=ImportSearch(id=left_out)
            )

        assert refused.value.status_code == 422
        assert refused.value.message == (
            "This search was logged without its records. Withdraw it and log it again"
            " with its file."
        )
        assert refused.value.details == {"field": "search.id"}
        [answer] = await import_file(
            session_factory, pid, [embase_record("L1")], search=ImportSearch(id=empty)
        )
        assert answer.search is not None and answer.search.id == empty


async def test_prisma_does_not_move_for_a_search_without_records(
    session_factory: Factory,
) -> None:
    async def counts(pid: UUID) -> Any:
        async with session_factory() as session:
            return await prisma_counts(session, pid)

    async with throwaway_project(session_factory) as pid:
        await import_file(session_factory, pid, [embase_record("L1")], search=_import())
        before = await counts(pid)

        await _log(session_factory, pid, source="scopus", reported_count=0)
        await _log(session_factory, pid, source="wos", not_imported_reason=_REASON)
        await _log(
            session_factory, pid, source="ictrp", not_imported_reason=_REASON, reported_count=37
        )

        assert await counts(pid) == before
