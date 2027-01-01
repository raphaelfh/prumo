"""The parses a Zotero import asks for: each after its file is committed, and none after the
queue failed once. On real rows; only Zotero, the storage and the publish are replaced."""

from __future__ import annotations

from collections.abc import AsyncIterator
from typing import Any
from unittest.mock import AsyncMock, MagicMock
from uuid import UUID

import pytest
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.models.article import Article, ArticleFile
from app.services import article_file_ingest_service
from app.services.article_file_service import PARSE_NOT_QUEUED_ERROR
from app.services.zotero_import_service import ZoteroImportResult, ZoteroImportService
from app.worker.off_loop import QueueNotAnsweringError
from tests.integration.conftest import SEED
from tests.integration.helpers.shared_fixtures import throwaway_project

Factory = async_sessionmaker[AsyncSession]
KEYS = ("AAAA1111", "BBBB2222", "CCCC3333")


@pytest.fixture
async def project_id(session_factory: Factory) -> AsyncIterator[UUID]:
    async with throwaway_project(session_factory) as project_id:
        yield project_id


@pytest.fixture
def publish(monkeypatch: pytest.MonkeyPatch) -> AsyncMock:
    publish = AsyncMock()
    monkeypatch.setattr(article_file_ingest_service, "publish", publish)
    return publish


async def _import(db: AsyncSession, project_id: UUID, **replaced: Any) -> ZoteroImportResult:
    """Import one record with a PDF for each of ``KEYS``."""
    storage = MagicMock(upload=AsyncMock())
    service = ZoteroImportService(
        db=db, user_id=str(SEED.primary_profile), storage=storage, trace_id="t"
    )
    pdf = {"contentType": "application/pdf", "filename": "paper.pdf"}
    zotero = MagicMock(
        fetch_attachments=AsyncMock(return_value={"attachments": [{"key": "ATT", "data": pdf}]}),
        download_attachment=AsyncMock(
            return_value={"base64": "JVBERi0xLjc=", "filename": "paper.pdf"}
        ),
    )
    service._zotero = zotero
    for name, value in replaced.items():
        setattr(service, name, value)
    return await service.import_collection(
        project_id=project_id,
        collection_key="COLL",
        predefined_items=[
            {"key": key, "data": {"itemType": "journalArticle", "title": f"Paper {key}"}}
            for key in KEYS
        ],
    )


async def _files(factory: Factory, project_id: UUID) -> list[ArticleFile]:
    async with factory() as db:
        stmt = select(ArticleFile).where(ArticleFile.project_id == project_id)
        return list((await db.execute(stmt)).scalars())


def _asked_for(publish: AsyncMock) -> list[str]:
    return [call.kwargs["kwargs"]["article_file_id"] for call in publish.await_args_list]


async def test_a_parse_is_asked_for_once_its_file_can_be_read(
    session_factory: Factory, project_id: UUID, publish: AsyncMock
) -> None:
    async def worker_reads_it(_task: object, *, kwargs: dict[str, str]) -> str:
        async with session_factory() as db:
            assert await db.get(ArticleFile, UUID(kwargs["article_file_id"])) is not None
        return "job"

    publish.side_effect = worker_reads_it
    async with session_factory() as db:
        result = await _import(db, project_id)

    files = await _files(session_factory, project_id)
    assert result.imported == len(files) == len(KEYS)
    assert sorted(_asked_for(publish)) == sorted(str(file.id) for file in files)
    assert {file.extraction_status for file in files} == {"pending"}


async def test_after_one_failure_the_rest_of_the_run_does_not_wait_for_the_queue(
    session_factory: Factory, project_id: UUID, publish: AsyncMock
) -> None:
    publish.side_effect = QueueNotAnsweringError
    async with session_factory() as db:
        result = await _import(db, project_id)

    publish.assert_awaited_once()
    assert (result.imported, result.failed) == (len(KEYS), 0)
    files = await _files(session_factory, project_id)
    assert [(file.extraction_status, file.extraction_error) for file in files] == [
        ("parse_failed", PARSE_NOT_QUEUED_ERROR)
    ] * len(KEYS)


async def test_an_article_deleted_while_the_queue_is_away_does_not_end_the_import(
    session_factory: Factory, project_id: UUID, publish: AsyncMock
) -> None:
    async def deleted_meanwhile(_task: object, *, kwargs: dict[str, str]) -> str:
        async with session_factory() as db:
            file = await db.get(ArticleFile, UUID(kwargs["article_file_id"]))
            assert file is not None
            await db.execute(delete(Article).where(Article.id == file.article_id))
            await db.commit()
        raise QueueNotAnsweringError

    publish.side_effect = deleted_meanwhile
    async with session_factory() as db:
        result = await _import(db, project_id)

    publish.assert_awaited_once()
    assert result.imported == len(KEYS)
    files = await _files(session_factory, project_id)
    assert [file.extraction_status for file in files] == ["parse_failed"] * (len(KEYS) - 1)


async def test_a_file_stored_before_its_item_failed_is_parsed_too(
    session_factory: Factory, project_id: UUID, publish: AsyncMock
) -> None:
    authors = AsyncMock(side_effect=[RuntimeError("a bad creator"), None, None])
    async with session_factory() as db:
        result = await _import(db, project_id, _sync_author_links=authors)

    assert (result.imported, result.failed) == (len(KEYS) - 1, 1)
    files = await _files(session_factory, project_id)
    assert sorted(_asked_for(publish)) == sorted(str(file.id) for file in files)
    assert len(files) == len(KEYS)
