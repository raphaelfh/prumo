"""POST /api/v1/projects/{id}/articles/import/ris — gate order, envelope, dedupe, isolation.

Non-member and missing project answer one 404 (no existence oracle); a member
who is not reviewer-capable (a viewer) gets 403; nothing is written by a
refused call.
"""

from __future__ import annotations

from collections.abc import AsyncGenerator
from uuid import UUID, uuid4

import pytest_asyncio
from httpx import AsyncClient
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.main import app
from app.models.article import Article
from tests.integration.conftest import SEED
from tests.integration.helpers import engine_setup
from tests.integration.helpers.screening_fixtures import add_member

client_as_manager = engine_setup.client_as_manager
client_as_reviewer = engine_setup.client_as_reviewer
client_as_outsider = engine_setup.client_as_outsider

_URL = "/api/v1/projects/{pid}/articles/import/ris"


@pytest_asyncio.fixture
async def client_as_viewer(db_session: AsyncSession) -> AsyncGenerator[AsyncClient, None]:
    viewer = await add_member(db_session, SEED.primary_project, "viewer")
    try:
        async with engine_setup.client_as(str(viewer), db_session) as ac:
            yield ac
    finally:
        app.dependency_overrides.clear()


def _record(title: str, **fields: object) -> dict[str, object]:
    return {"title": title, "ris_fields": {"TI": [title]}, **fields}


def _body(*records: dict[str, object]) -> dict[str, object]:
    return {"records": list(records)}


async def _ris_count(db: AsyncSession, project_id: UUID = SEED.primary_project) -> int:
    return (
        await db.execute(
            select(func.count())
            .select_from(Article)
            .where(Article.project_id == project_id, Article.ingestion_source == "RIS")
        )
    ).scalar_one()


async def test_gate_order_and_nothing_written_when_refused(
    db_session: AsyncSession,
    client_as_viewer: AsyncClient,
    client_as_outsider: AsyncClient,
    client_as_manager: AsyncClient,
) -> None:
    url = _URL.format(pid=SEED.primary_project)

    viewer = await client_as_viewer.post(url, json=_body(_record("x")))
    outsider = await client_as_outsider.post(url, json=_body(_record("x")))
    missing = await client_as_manager.post(_URL.format(pid=uuid4()), json=_body(_record("x")))

    assert viewer.status_code == 403, viewer.text
    assert outsider.status_code == 404, outsider.text
    assert missing.status_code == 404, missing.text
    assert missing.json()["error"] == outsider.json()["error"]
    assert await _ris_count(db_session) == 0


async def _assert_imports(client: AsyncClient, db_session: AsyncSession) -> None:
    response = await client.post(
        _URL.format(pid=SEED.primary_project),
        json=_body(_record("One", doi="10.1/one"), _record("Two", pmid="4242")),
    )

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["ok"] is True
    assert body["data"] == {"created": 2, "skipped": 0, "failed": []}
    assert await _ris_count(db_session) == 2


async def test_manager_imports(db_session: AsyncSession, client_as_manager: AsyncClient) -> None:
    await _assert_imports(client_as_manager, db_session)


async def test_reviewer_imports(db_session: AsyncSession, client_as_reviewer: AsyncClient) -> None:
    await _assert_imports(client_as_reviewer, db_session)


async def test_duplicates_and_partial_failure_are_reported(
    db_session: AsyncSession, client_as_manager: AsyncClient
) -> None:
    db_session.add(Article(project_id=SEED.primary_project, title="Existing", doi="10.1/dup"))
    await db_session.flush()

    response = await client_as_manager.post(
        _URL.format(pid=SEED.primary_project),
        json=_body(
            _record("dup of stored", doi="10.1/DUP"),
            _record("  "),
            _record("fresh", doi="10.1/fresh"),
            _record("fresh again", doi="10.1/fresh"),
        ),
    )

    assert response.status_code == 200, response.text
    assert response.json()["data"] == {
        "created": 1,
        "skipped": 2,
        "failed": [{"index": 1, "title": "", "reason": "MISSING_TITLE", "fields": []}],
    }
    assert await _ris_count(db_session) == 1


async def test_a_field_over_its_cap_skips_that_row_only(
    db_session: AsyncSession, client_as_manager: AsyncClient
) -> None:
    response = await client_as_manager.post(
        _URL.format(pid=SEED.primary_project),
        json=_body(
            _record("fine one", doi="10.1/one"),
            _record("long abstract", abstract="x" * 100_001, journal_title="y" * 2_001),
            _record("fine two", doi="10.1/two"),
        ),
    )

    assert response.status_code == 200, response.text
    assert response.json()["data"] == {
        "created": 2,
        "skipped": 0,
        "failed": [
            {
                "index": 1,
                "title": "long abstract",
                "reason": "FIELD_TOO_LONG",
                "fields": ["abstract", "journal_title"],
            }
        ],
    }
    assert await _ris_count(db_session) == 2
    stored = (
        await db_session.execute(select(Article.title).where(Article.ingestion_source == "RIS"))
    ).scalars()
    assert sorted(stored) == ["fine one", "fine two"]


async def test_a_batch_with_every_record_refused_is_a_result(
    db_session: AsyncSession, client_as_manager: AsyncClient
) -> None:
    response = await client_as_manager.post(
        _URL.format(pid=SEED.primary_project),
        json=_body(_record("a", abstract="x" * 100_001), _record("  ")),
    )

    assert response.status_code == 200, response.text
    assert response.json()["data"] == {
        "created": 0,
        "skipped": 0,
        "failed": [
            {"index": 0, "title": "a", "reason": "FIELD_TOO_LONG", "fields": ["abstract"]},
            {"index": 1, "title": "", "reason": "MISSING_TITLE", "fields": []},
        ],
    }
    assert await _ris_count(db_session) == 0


async def test_a_large_record_is_stored_whole(
    db_session: AsyncSession, client_as_manager: AsyncClient
) -> None:
    abstract = "a" * 5_200
    authors = [f"Author, {n}" for n in range(3_000)]
    keywords = [f"keyword {n}" for n in range(1_000)]
    ris_fields = {"TI": ["large"], "AB": [abstract]}

    response = await client_as_manager.post(
        _URL.format(pid=SEED.primary_project),
        json=_body(
            {
                "title": "large",
                "abstract": abstract,
                "authors": authors,
                "keywords": keywords,
                "ris_fields": ris_fields,
            }
        ),
    )

    assert response.status_code == 200, response.text
    assert response.json()["data"] == {"created": 1, "skipped": 0, "failed": []}
    row = (
        await db_session.execute(select(Article).where(Article.ingestion_source == "RIS"))
    ).scalar_one()
    assert (row.abstract, row.authors, row.keywords) == (abstract, authors, keywords)
    assert row.source_payload == {"ris_fields": ris_fields}


async def test_a_link_that_is_not_http_is_not_stored(
    db_session: AsyncSession, client_as_manager: AsyncClient
) -> None:
    link = "javascript:alert(1)"

    response = await client_as_manager.post(
        _URL.format(pid=SEED.primary_project),
        json=_body(
            {
                "title": "linked",
                "url_landing": link,
                "url_pdf": "ftp://x.org/a.pdf",
                "ris_fields": {"UR": [link]},
            }
        ),
    )

    assert response.status_code == 200, response.text
    assert response.json()["data"]["created"] == 1
    row = (
        await db_session.execute(select(Article).where(Article.ingestion_source == "RIS"))
    ).scalar_one()
    assert (row.url_landing, row.url_pdf) == (None, None)
    assert row.source_payload["ris_fields"]["UR"] == [link]


async def test_the_body_cannot_name_another_project(
    db_session: AsyncSession, client_as_manager: AsyncClient
) -> None:
    response = await client_as_manager.post(
        _URL.format(pid=SEED.primary_project),
        json=_body(_record("smuggled", project_id=str(SEED.secondary_project))),
    )

    assert response.status_code == 422, response.text
    assert await _ris_count(db_session, SEED.secondary_project) == 0
    assert await _ris_count(db_session) == 0


async def test_every_row_lands_in_the_path_project(
    db_session: AsyncSession, client_as_manager: AsyncClient
) -> None:
    await client_as_manager.post(
        _URL.format(pid=SEED.secondary_project), json=_body(_record("belongs to secondary"))
    )

    assert await _ris_count(db_session, SEED.secondary_project) == 1
    assert await _ris_count(db_session, SEED.primary_project) == 0


async def test_shape_errors_are_422(client_as_manager: AsyncClient) -> None:
    url = _URL.format(pid=SEED.primary_project)

    empty = await client_as_manager.post(url, json={"records": []})
    too_many = await client_as_manager.post(
        url, json=_body(*[_record(f"r{n}") for n in range(5_001)])
    )

    assert empty.status_code == 422
    assert too_many.status_code == 422
