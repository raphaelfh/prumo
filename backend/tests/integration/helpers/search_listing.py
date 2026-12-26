"""The list of a project's searches, read in a session of its own, and a PubMed search run here."""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from uuid import UUID

from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.article_author import ArticleSyncRun
from app.models.search_run import SearchRun
from app.schemas.search_run import SearchListRead, SearchRow
from app.services.search.listing import list_searches
from tests.integration.conftest import SEED
from tests.integration.helpers.ris_import import Factory
from tests.integration.helpers.search_events import add_event, add_run, add_search


async def list_of(
    factory: Factory,
    project_id: UUID,
    *,
    user_id: UUID = SEED.primary_profile,
    can_review: bool = True,
    is_manager: bool = True,
) -> SearchListRead:
    async with factory() as session:
        return await list_searches(
            session,
            project_id=project_id,
            user_id=user_id,
            can_review=can_review,
            is_manager=is_manager,
        )


async def only_search(factory: Factory, project_id: UUID) -> SearchRow:
    [row] = (await list_of(factory, project_id)).searches
    return row


@asynccontextmanager
async def writing(factory: Factory) -> AsyncIterator[AsyncSession]:
    async with factory() as session:
        yield session
        await session.commit()


@dataclass
class RunHere:
    search_id: UUID
    run_id: UUID


async def run_here(
    factory: Factory,
    project_id: UUID,
    *,
    ids: tuple[str, ...] = ("1", "2", "3"),
    status: str = "completed",
    events: dict[str, str] | None = None,
    error_code: str | None = None,
    age: timedelta = timedelta(),
) -> RunHere:
    """A search run in prumo with one run in ``status`` and an event per id of ``events``."""
    async with writing(factory) as session:
        sid = await add_search(session, project_id, "pubmed")
        await session.execute(
            update(SearchRun)
            .where(SearchRun.id == sid)
            .values(
                query_origin="run_here",
                query_text="asthma",
                found_ids=list(ids),
                reported_count=len(ids),
            )
        )
        run = await add_run(session, project_id, "pubmed", search=sid)
        await session.execute(
            update(ArticleSyncRun)
            .where(ArticleSyncRun.id == run)
            .values(
                status=status,
                created_at=datetime.now(UTC) - age,
                failure_summary={"error_code": error_code} if error_code else None,
            )
        )
        for pmid, event_status in (events or {}).items():
            await add_event(session, run, None, event_status, rid=pmid, pmid=pmid)
    return RunHere(sid, run)
