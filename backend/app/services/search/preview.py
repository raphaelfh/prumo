"""Count a query in its sources without saving anything (``docs/reference/search-preview.md``).

Read-only. It never commits, flushes or rolls back the caller's session: the role is read in
a session of its own, closed before a source is called, and the quota is not in the database.
The query goes to PubMed and nowhere else: never to a log or an error message.
"""

from __future__ import annotations

from collections.abc import AsyncIterator, Callable, Sequence
from contextlib import AbstractAsyncContextManager, asynccontextmanager
from uuid import UUID

from redis.asyncio import Redis
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.error_handler import AuthorizationError, NotFoundError
from app.schemas.pubmed_search import SourcePreview
from app.schemas.search_run import SearchSource
from app.services.pubmed_client import PubMedClient, PubMedFetchError, RedisIntervalGate
from app.services.pubmed_import_service import NcbiEmailMissingError
from app.services.search.query_warnings import query_warnings
from app.services.search.quotas import CHECKS, spend

_MAX_PREVIEW_IDS = 100
_REDIS_TIMEOUT_S = 5
#: The longest a person waits for PubMed, with the gate, the retries and the waits between.
_WEB_DEADLINE_S = 30

OpenPubMed = Callable[[], AbstractAsyncContextManager[PubMedClient]]


async def may_search(db: AsyncSession, project_id: UUID, user_id: UUID) -> bool:
    """Whether the person holds a reviewer role: may write a search and spend its quotas."""
    params = {"pid": str(project_id), "uid": str(user_id)}
    reviewer = await db.execute(text("SELECT public.is_project_reviewer(:pid, :uid)"), params)
    return bool(reviewer.scalar_one())


async def ensure_can_search(db: AsyncSession, project_id: UUID, user_id: UUID) -> None:
    """404 for who is not a member (or no such project), then 403 without a reviewer role."""
    params = {"pid": str(project_id), "uid": str(user_id)}
    member = await db.execute(text("SELECT public.is_project_member(:pid, :uid)"), params)
    if not member.scalar_one():
        raise NotFoundError(resource="project", message="Project not found")
    if not await may_search(db, project_id, user_id):
        raise AuthorizationError("Reviewer role required")


@asynccontextmanager
async def web_pubmed_client() -> AsyncIterator[PubMedClient]:
    """The web process's PubMed client: a call ends within ``_WEB_DEADLINE_S``, whatever
    PubMed or Redis does, and passes the gate it shares with the worker.

    Entering it sends nothing; without ``NCBI_EMAIL`` it is a 503.
    """
    email = (settings.NCBI_EMAIL or "").strip()
    if not email:
        raise NcbiEmailMissingError()
    redis = Redis.from_url(
        settings.REDIS_URL,
        socket_timeout=_REDIS_TIMEOUT_S,
        socket_connect_timeout=_REDIS_TIMEOUT_S,
    )
    try:
        yield PubMedClient(
            email=email,
            gate=RedisIntervalGate(redis, blocking_timeout_s=5),
            timeout_s=10,
            max_attempts=2,
            deadline_s=_WEB_DEADLINE_S,
        )
    finally:
        await redis.aclose()


async def _pubmed(client: PubMedClient, query: str, limit: int) -> SourcePreview:
    warnings = query_warnings(query)
    try:
        found = await client.esearch(query, limit=limit)
    except PubMedFetchError:
        return SourcePreview(
            source="pubmed",
            status="failed",
            count=None,
            record_ids=[],
            reading=None,
            skipped=[],
            warnings=warnings,
        )
    return SourcePreview(
        source="pubmed",
        status="ok",
        count=found.count,
        record_ids=list(found.ids[:limit]),
        reading=found.reading,
        skipped=list(found.skipped),
        warnings=warnings,
    )


def _not_available(source: SearchSource) -> SourcePreview:
    return SourcePreview(
        source=source,
        status="not_available",
        count=None,
        record_ids=[],
        reading=None,
        skipped=[],
        warnings=[],
    )


async def preview_search(
    db: AsyncSession,
    query: str,
    sources: Sequence[SearchSource],
    limit: int,
    *,
    project_id: UUID,
    user_id: UUID,
    open_client: OpenPubMed = web_pubmed_client,
) -> list[SourcePreview]:
    """One answer per source, in the order asked, for a reviewer of the project.

    ``limit`` (0 to 100) bounds ``record_ids``, never ``count``. A source that does not
    answer is ``failed``; one prumo cannot query yet is ``not_available``.
    """
    if not 0 <= limit <= _MAX_PREVIEW_IDS:
        raise ValueError(f"limit must be from 0 to {_MAX_PREVIEW_IDS}")
    async with AsyncSession(bind=db.bind) as own:
        await ensure_can_search(own, project_id, user_id)
    asked = list(dict.fromkeys(sources))
    previews = {source: _not_available(source) for source in asked}
    if "pubmed" in previews:
        async with open_client() as client:
            spend(CHECKS, "check", user_id)
            previews["pubmed"] = await _pubmed(client, query, limit)
    return list(previews.values())
