"""POST /api/v1/projects/{id}/articles/import/ris — gate order, envelope, dedupe, isolation.

Non-member and missing project answer one 404 (no existence oracle); a member
who is not reviewer-capable (a viewer) gets 403; nothing is written by a
refused call.
"""

from __future__ import annotations

from collections.abc import AsyncGenerator, Callable
from datetime import UTC, datetime, timedelta
from typing import Any
from unittest.mock import MagicMock
from uuid import UUID, uuid4

import pytest
import pytest_asyncio
from httpx import AsyncClient, Response
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from structlog.testing import capture_logs

from app.main import app
from app.models.article import Article
from app.models.article_author import ArticleSyncRun
from app.worker.tasks import duplicate_tasks
from tests.integration.conftest import SEED
from tests.integration.helpers import engine_setup
from tests.integration.helpers.screening_fixtures import add_member

client_as_manager = engine_setup.client_as_manager
client_as_reviewer = engine_setup.client_as_reviewer
client_as_outsider = engine_setup.client_as_outsider

_URL = "/api/v1/projects/{pid}/articles/import/ris"


@pytest.fixture(autouse=True)
def _no_broker(monkeypatch: pytest.MonkeyPatch) -> None:
    """An import asks for a duplicate check; these tests queue nothing."""
    monkeypatch.setattr(duplicate_tasks, "kick_duplicate_check", MagicMock())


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


def _body(*records: dict[str, object], **extra: object) -> dict[str, object]:
    """The first batch of a file."""
    file = {
        "name": "search.ris",
        "sha256": "a" * 64,
        "total_records": max(len(records), 1),
        "import_id": str(uuid4()),
    }
    return {"records": list(records), "first_index": 0, "file": file, **extra}


def _result(response: Response) -> dict[str, object]:
    """The answer without the run id, which is new on every import; no body here names a search."""
    data = response.json()["data"]
    assert (data["search"], data["search_existed"]) == (None, False)
    skipped_keys = ("sync_run_id", "search", "search_existed")
    return {key: value for key, value in data.items() if key not in skipped_keys}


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
    assert _result(response) == {"created": 2, "skipped": 0, "failed": [], "left_out": []}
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
    assert _result(response) == {
        "created": 1,
        "skipped": 2,
        "failed": [{"index": 1, "title": "", "reason": "MISSING_TITLE", "fields": []}],
        "left_out": [],
    }
    assert await _ris_count(db_session) == 1


async def test_a_field_over_its_cap_is_left_out_and_named(
    db_session: AsyncSession, client_as_manager: AsyncClient
) -> None:
    response = await client_as_manager.post(
        _URL.format(pid=SEED.primary_project),
        json=_body(
            _record("fine one", doi="10.1/one"),
            _record("long abstract", abstract="x" * 100_001, journal_title="y" * 2_001),
            _record("z" * 5_001),
        ),
    )

    assert response.status_code == 200, response.text
    assert _result(response) == {
        "created": 2,
        "skipped": 0,
        "failed": [
            {"index": 2, "title": "z" * 200, "reason": "FIELD_TOO_LONG", "fields": ["title"]}
        ],
        "left_out": [
            {"index": 1, "title": "long abstract", "fields": ["abstract", "journal_title"]}
        ],
    }
    stored = (
        await db_session.execute(select(Article.title).where(Article.ingestion_source == "RIS"))
    ).scalars()
    assert sorted(stored) == ["fine one", "long abstract"]


async def test_a_batch_with_every_record_refused_is_a_result(
    db_session: AsyncSession, client_as_manager: AsyncClient
) -> None:
    response = await client_as_manager.post(
        _URL.format(pid=SEED.primary_project),
        json=_body(_record("a" * 5_001), _record("  ")),
    )

    assert response.status_code == 200, response.text
    assert _result(response) == {
        "created": 0,
        "skipped": 0,
        "failed": [
            {"index": 0, "title": "a" * 200, "reason": "FIELD_TOO_LONG", "fields": ["title"]},
            {"index": 1, "title": "", "reason": "MISSING_TITLE", "fields": []},
        ],
        "left_out": [],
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
    assert _result(response) == {"created": 1, "skipped": 0, "failed": [], "left_out": []}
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
    assert _result(response)["created"] == 1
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


async def test_the_first_batch_answers_its_run(client_as_manager: AsyncClient) -> None:
    response = await client_as_manager.post(
        _URL.format(pid=SEED.primary_project), json=_body(_record("x"))
    )

    data = response.json()["data"]
    assert set(data) == {
        "sync_run_id",
        "created",
        "skipped",
        "failed",
        "left_out",
        "search",
        "search_existed",
    }
    assert UUID(data["sync_run_id"])


async def test_shape_errors_are_422(
    db_session: AsyncSession, client_as_manager: AsyncClient
) -> None:
    url = _URL.format(pid=SEED.primary_project)
    one = _record("x")
    file = _body(one)["file"]
    assert isinstance(file, dict)
    bodies = [
        _body(),
        _body(*[_record(f"r{n}") for n in range(501)]),
        {"records": [one], "first_index": 0},
        _body(one, sync_run_id=str(uuid4())),
        _body(one, first_index=1),
        _body(one, extra="no"),
        _body(one, file={**file, "sha256": "A" * 64}),
        _body(one, file={**file, "name": "a\x00.ris"}),
        _body(one, file={**file, "total_records": 25_001}),
        {"records": [one], "file": file},
    ]

    for body in bodies:
        response = await client_as_manager.post(url, json=body)
        assert response.status_code == 422, (response.text, str(body)[:200])
    assert await _ris_count(db_session) == 0


@pytest.mark.parametrize(
    "faulty",
    [
        lambda body, _: body["records"][0]["ris_fields"].update(TI=[1] * 4_000),
        lambda body, many: body["records"][0]["ris_fields"].update(TI=[1] * many),
        lambda body, _: body["records"][0].update(authors=[1] * 4_000),
        lambda body, _: body["records"][0].update(keywords=[1] * 4_000),
        lambda body, many: body["records"][0].update(
            ris_fields={"TI": 1, **{f"k{n}": 1 for n in range(many)}}
        ),
        lambda body, many: body["records"][0].update({f"k{n}": 1 for n in range(many)}),
        lambda body, many: body["file"].update({f"k{n}": 1 for n in range(many)}),
        lambda body, many: body.update({f"k{n}": 1 for n in range(many)}),
        lambda body, _: body.update(records=[{}] * 500),
    ],
    ids=[
        "values",
        "values_over_cap",
        "authors",
        "keywords",
        "tags",
        "record",
        "file",
        "body",
        "records",
    ],
)
async def test_a_large_invalid_body_gets_a_small_answer(
    db_session: AsyncSession,
    client_as_manager: AsyncClient,
    faulty: Callable[[dict[str, Any], int], None],
) -> None:
    body: dict[str, Any] = _body(_record("x"))
    faulty(body, 200_000)

    with capture_logs() as logs:
        response = await client_as_manager.post(_URL.format(pid=SEED.primary_project), json=body)

    if response.status_code == 200:  # a field over its cap refuses the record, not the request
        assert _result(response)["failed"][0]["reason"] == "FIELD_TOO_LONG"
    else:
        assert response.status_code == 422, response.text[:200]
        # Fewer than the handler's own cut: the errors were never built.
        assert len(response.json()["error"]["details"]["errors"]) <= 2
    assert len(response.content) < 2_000
    assert len(repr(logs)) < 5_000
    assert await _ris_count(db_session) == 0


async def test_sixty_calls_a_minute(client_as_outsider: AsyncClient) -> None:
    url = _URL.format(pid=SEED.primary_project)
    body = _body(_record("x"))

    answers = [(await client_as_outsider.post(url, json=body)).status_code for _ in range(61)]

    assert answers == [404] * 60 + [429]


async def test_a_body_over_the_cap_is_413(client_as_manager: AsyncClient) -> None:
    response = await client_as_manager.post(
        _URL.format(pid=SEED.primary_project),
        content=b" " * 16_000_001,
        headers={"content-type": "application/json"},
    )

    assert response.status_code == 413, response.text
    assert response.json()["error"]["code"] == "PAYLOAD_TOO_LARGE"


async def test_the_poll_route_reads_a_ris_run(client_as_manager: AsyncClient) -> None:
    imported = await client_as_manager.post(
        _URL.format(pid=SEED.primary_project), json=_body(_record("x"))
    )
    run_id = imported.json()["data"]["sync_run_id"]

    response = await client_as_manager.get(
        f"/api/v1/projects/{SEED.primary_project}/imports/{run_id}"
    )

    assert response.status_code == 200, response.text
    assert response.json()["data"]["source"] == "ris"


async def test_the_poll_route_keeps_an_old_ris_run_open_and_its_refusals_apart(
    db_session: AsyncSession, client_as_manager: AsyncClient
) -> None:
    body = _body(_record("x"), _record("  "))
    file = body["file"]
    assert isinstance(file, dict)
    file["total_records"] = 3
    imported = await client_as_manager.post(_URL.format(pid=SEED.primary_project), json=body)
    run_id = imported.json()["data"]["sync_run_id"]
    await db_session.execute(
        update(ArticleSyncRun)
        .where(ArticleSyncRun.id == UUID(run_id))
        .values(created_at=datetime.now(UTC) - timedelta(hours=2))
        .execution_options(synchronize_session=False)
    )
    db_session.expire_all()

    response = await client_as_manager.get(
        f"/api/v1/projects/{SEED.primary_project}/imports/{run_id}"
    )

    data = response.json()["data"]
    assert (data["status"], data["error_code"]) == ("running", None)
    assert (data["failed"], data["fetch_failed"]) == (1, 0)
