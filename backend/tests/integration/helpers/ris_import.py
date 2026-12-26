"""RIS import driven at the service: a file's records, its batches, and what they left behind."""

from __future__ import annotations

from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.models.article_author import ArticleSyncEvent
from app.schemas.article_import import (
    RisArticleRecord,
    RisImportFile,
    RisImportRequest,
    RisImportResult,
)
from app.schemas.search_run import ImportSearch
from app.services.article_ris_import_service import ArticleRisImportService
from tests.integration.conftest import SEED

SHA = "a" * 64
OTHER_SHA = "b" * 64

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
    search: ImportSearch | None = None,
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
    return RisImportRequest(
        records=records, first_index=first, sync_run_id=run_id, file=file, search=search
    )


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


def embase_record(number: str, title: str = "An Embase study", **fields: Any) -> RisArticleRecord:
    tags = {"UR": ["https://www.embase.com/record"], "U2": [number]}
    return ris_record(title, tags=tags, **fields)


def lilacs_record(number: str, title: str, **fields: Any) -> RisArticleRecord:
    return ris_record(title, tags={"DP": ["http://bvsalud.org"], "ID": [number]}, **fields)


def bvs_medline_record(pmid: str, title: str) -> RisArticleRecord:
    """As the parser sends it: the site's number is ``mdl-`` and the PMID."""
    tags = {"DP": ["http://bvsalud.org"], "DB": ["MEDLINE"], "ID": [f"mdl-{pmid}"]}
    return ris_record(title, tags=tags, pmid=pmid)


def ebsco_medline_record(pmid: str, title: str) -> RisArticleRecord:
    tags = {"DP": ["EBSCOhost"], "DB": ["mdc"], "AN": [f"9{pmid}"]}
    return ris_record(title, tags=tags, pmid=pmid)


async def import_file(
    factory: Factory,
    project_id: UUID,
    records: list[RisArticleRecord],
    *,
    sha: str = SHA,
    total: int | None = None,
    size: int = 500,
    import_id: UUID | None = None,
    search: ImportSearch | None = None,
) -> list[RisImportResult]:
    """A whole file, under a new import unless named, in batches of ``size``: one answer per batch."""
    body = ris_batch(
        records[:size],
        total=total or len(records),
        sha=sha,
        import_id=import_id,
        search=search,
    )
    answers = [await send_batch(factory, project_id, body)]
    for first in range(size, len(records), size):
        later = ris_batch(records[first : first + size], first=first, run_id=answers[0].sync_run_id)
        answers.append(await send_batch(factory, project_id, later))
    return answers


async def record_ids_of(factory: Factory, project_id: UUID, run_id: UUID) -> list[str | None]:
    """The run's record ids in the order of the file."""
    events = [e for e in await ris_events(factory, project_id) if e.sync_run_id == run_id]
    return [
        e.source_record_id
        for e in sorted(events, key=lambda e: (e.event_payload or {})["position"])
    ]


async def run_sql(factory: Factory, *statements: Any) -> None:
    async with factory() as session:
        for statement in statements:
            await session.execute(statement)
        await session.commit()


def forget_ids(project_id: UUID) -> Any:
    """The events as slice `ris` wrote them: no record id, no title key."""
    return (
        update(ArticleSyncEvent)
        .where(ArticleSyncEvent.project_id == project_id)
        .values(
            source_record_id=None,
            event_payload=ArticleSyncEvent.event_payload.op("-")("title_key"),
        )
    )
