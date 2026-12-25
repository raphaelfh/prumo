"""Log a search that brings no records: zero results, or records that stay out.

No import links to it, so it adds nothing to the figures. The query goes to its column and
never to a log.
"""

from __future__ import annotations

from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.models.search_run import SearchRun
from app.schemas.search_run import SearchLog, SearchRunRead
from app.services.advisory_locks import take_advisory_xact_lock
from app.services.pubmed_import_service import PUBMED_IMPORT_LOCK
from app.services.search.runs import kind_of


async def log_search(
    db: AsyncSession, *, project_id: UUID, user_id: UUID, body: SearchLog
) -> SearchRunRead:
    """Store the search and commit."""
    await take_advisory_xact_lock(db, project_id, PUBMED_IMPORT_LOCK)
    search = SearchRun(
        project_id=project_id,
        created_by=user_id,
        source=body.source,
        source_label=body.source_label,
        kind=body.kind or kind_of(body.source),
        searched_on=body.searched_on,
        query_text=body.query_text,
        query_origin="not_recorded" if body.query_text is None else "pasted",
        reported_count=body.reported_count,
        not_imported_reason=body.not_imported_reason,
    )
    db.add(search)
    await db.flush()
    read = SearchRunRead.model_validate(search, from_attributes=True)
    await db.commit()
    return read
