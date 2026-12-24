"""RIS import driven at the service: a file's records, its batches, and what they left behind."""

from __future__ import annotations

from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.models.article_author import ArticleSyncEvent
from app.schemas.article_import import (
    RisArticleRecord,
    RisImportFile,
    RisImportRequest,
    RisImportResult,
)
from app.services.article_ris_import_service import ArticleRisImportService
from tests.integration.conftest import SEED

SHA = "a" * 64

Factory = async_sessionmaker[AsyncSession]


def ris_record(
    title: str = "A RIS study", *, tags: dict[str, list[str]] | None = None, **fields: Any
) -> RisArticleRecord:
    """A parsed record; ``tags`` are its site's own tags, beside the title."""
    return RisArticleRecord(title=title, ris_fields={"TI": [title], **(tags or {})}, **fields)


def ris_batch(
    records: list[RisArticleRecord],
    *,
    first: int = 0,
    run_id: UUID | None = None,
    total: int | None = None,
    import_id: UUID | None = None,
    sha: str = SHA,
) -> RisImportRequest:
    """The first batch of a file, or with ``run_id`` a later one."""
    file = None
    if run_id is None:
        file = RisImportFile(
            name="search.ris",
            sha256=sha,
            total_records=total or len(records),
            import_id=import_id or uuid4(),
        )
    return RisImportRequest(records=records, first_index=first, sync_run_id=run_id, file=file)


async def send_batch(
    factory: Factory,
    project_id: UUID,
    body: RisImportRequest,
    *,
    requester: UUID = SEED.primary_profile,
) -> RisImportResult:
    """One request: a session of its own."""
    async with factory() as session:
        return await ArticleRisImportService(session).import_batch(project_id, requester, body)


async def count_rows(factory: Factory, model: type, project_id: UUID) -> int:
    async with factory() as session:
        query = select(func.count()).select_from(model).where(model.project_id == project_id)
        return (await session.execute(query)).scalar_one()


async def ris_events(factory: Factory, project_id: UUID) -> list[ArticleSyncEvent]:
    async with factory() as session:
        query = select(ArticleSyncEvent).where(ArticleSyncEvent.project_id == project_id)
        return list((await session.execute(query)).scalars())
