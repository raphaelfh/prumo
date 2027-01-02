"""The search an import belongs to: named by the user, or the one its file already has.

One file has one source. An import of a file that the project already has under a live
search joins that search, whatever source it names; one that names the first search of a
file gives it to the file's earlier runs too. A withdrawn search is never joined.

Lock order: the project's import lock (``IMPORT_LOCK``), the import's own run, the
search row, the file's other runs, the articles' keys, their events. The callers take the
first two (a correction imports nothing and has no run). Every writer of a search row, of a
file's runs or of a strong record id holds the import lock, so past it they never meet; a
deletion of articles does not take it, and locks the articles before their events too.
Nothing here commits.
"""

from __future__ import annotations

from collections.abc import Sequence
from uuid import UUID

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_handler import NotFoundError, ValidationError
from app.models.article_author import ArticleSyncRun
from app.models.search_run import SearchRun
from app.repositories.record_id_repository import RecordIdRepository
from app.schemas.search_run import ImportSearch, RisFileSeen, SearchRunRef
from app.services.search.record_ids import renamed_ids

_REGISTERS = ("ictrp", "clinicaltrials")


def kind_of(source: str | None) -> str:
    """The kind of a known source."""
    return "register" if source in _REGISTERS else "database"


async def find_search_run(
    db: AsyncSession, project_id: UUID, search_run_id: UUID, *, for_update: bool = False
) -> SearchRun | None:
    """The search run, only when it belongs to ``project_id``; the one predicate of that pair.

    ``for_update`` locks the row and refreshes any stale copy.
    """
    query = select(SearchRun).where(
        SearchRun.id == search_run_id, SearchRun.project_id == project_id
    )
    if for_update:
        query = query.with_for_update().execution_options(populate_existing=True)
    return (await db.execute(query)).scalar_one_or_none()


async def owned_search_run(
    db: AsyncSession, project_id: UUID, search_run_id: UUID, *, for_update: bool = False
) -> SearchRun:
    """The same, where missing and foreign ones raise one ``NotFoundError``."""
    search = await find_search_run(db, project_id, search_run_id, for_update=for_update)
    if search is None:
        raise NotFoundError(resource="search_run")
    return search


async def _joined(
    db: AsyncSession,
    project_id: UUID,
    search_id: UUID,
    source: str | None,
    *,
    is_own: bool = False,
) -> SearchRun:
    """The search an import asks to join, locked; refused when it cannot take records.

    ``is_own``: the import has it already, so a withdrawal since does not refuse it.
    """
    search = await owned_search_run(db, project_id, search_id, for_update=True)
    if search.withdrawn_at is not None and not is_own:
        raise ValidationError("This search was withdrawn", field="search.id")
    if search.query_origin == "run_here":
        raise ValidationError(
            "This search was run in prumo and takes no other records", field="search.id"
        )
    if search.not_imported_reason is not None:
        raise ValidationError(
            "This search was logged without its records. Withdraw it and log it again with"
            " its file.",
            field="search.id",
        )
    if source is not None and source != search.source:
        raise ValidationError("This search is of another source", field="search.source")
    return search


async def search_for_import(
    db: AsyncSession, *, project_id: UUID, user_id: UUID, requested: ImportSearch
) -> SearchRun:
    """The search the import names: the one it joins, or a new row."""
    if requested.id is not None:
        return await _joined(db, project_id, requested.id, requested.source)
    search = SearchRun(
        project_id=project_id,
        created_by=user_id,
        source=requested.source,
        source_label=requested.source_label,
        kind=requested.kind or kind_of(requested.source),
        searched_on=requested.searched_on,
        query_text=requested.query_text,
        query_origin="not_recorded" if requested.query_text is None else "pasted",
        reported_count=requested.reported_count,
    )
    db.add(search)
    await db.flush()
    return search


async def _search_of_file(
    db: AsyncSession, project_id: UUID, sha256: str, *, for_update: bool = False
) -> SearchRun | None:
    """The live search a run of this file has, the oldest run's first."""
    query = (
        select(SearchRun)
        .join(ArticleSyncRun, ArticleSyncRun.search_run_id == SearchRun.id)
        .where(
            ArticleSyncRun.project_id == project_id,
            ArticleSyncRun.file_sha256 == sha256,
            SearchRun.withdrawn_at.is_(None),
        )
        .order_by(ArticleSyncRun.created_at, ArticleSyncRun.id)
        .limit(1)
    )
    if for_update:
        query = query.with_for_update(of=SearchRun).execution_options(populate_existing=True)
    return (await db.execute(query)).scalar_one_or_none()


async def search_for_file(
    db: AsyncSession,
    *,
    project_id: UUID,
    user_id: UUID,
    run: ArticleSyncRun,
    requested: ImportSearch | None,
) -> tuple[SearchRun | None, bool]:
    """The search of the file ``run`` imports, given to every run of the file without one.

    With it, whether this call made it.

    The run's own; else the live one of an earlier run of the file, whatever ``requested``
    names; else the requested one. An ``id`` is checked even when it is not used. The run's own
    may be withdrawn: the first batch sent again must be answered then too.
    """
    asked = None
    if requested is not None and requested.id is not None:
        asked = await _joined(
            db,
            project_id,
            requested.id,
            requested.source,
            is_own=requested.id == run.search_run_id,
        )
    if run.search_run_id is not None:
        return await owned_search_run(db, project_id, run.search_run_id), False
    sha256 = run.file_sha256
    if sha256 is None:
        raise ValueError("The run of a file has its hash")
    search = await _search_of_file(db, project_id, sha256, for_update=True) or asked
    made = False
    if search is None:
        if requested is None:
            return None, False
        made = requested.id is None
        search = await search_for_import(
            db, project_id=project_id, user_id=user_id, requested=requested
        )

    earlier = await db.scalars(
        update(ArticleSyncRun)
        .where(
            ArticleSyncRun.project_id == project_id,
            ArticleSyncRun.id != run.id,
            ArticleSyncRun.file_sha256 == sha256,
            ArticleSyncRun.search_run_id.is_(None),
        )
        .values(search_run_id=search.id)
        .returning(ArticleSyncRun.id)
        .execution_options(synchronize_session=False)
    )
    run_ids = list(earlier)
    if run.persisted + run.skipped + run.failed:
        run_ids.append(run.id)
    run.search_run_id = search.id
    # The batch's reads must see it: the app's sessions do not autoflush.
    await db.flush()
    await relabel_runs(
        db,
        project_id=project_id,
        run_ids=run_ids,
        source=search.source,
        label=search.source_label,
    )
    return search, made


async def relabel_runs(
    db: AsyncSession,
    *,
    project_id: UUID,
    run_ids: Sequence[UUID],
    source: str,
    label: str | None,
) -> None:
    """Give the runs' strong ids the suffixes they need in the source the runs now have.

    An event without an id stays without one: the file's new run carries it.
    """
    if not run_ids:
        return
    record_ids = RecordIdRepository(db)
    held = await record_ids.strong_ids(
        project_id=project_id, run_ids=run_ids, source=source, label=label or ""
    )
    await record_ids.rename(project_id, renamed_ids(held))


async def seen_file(db: AsyncSession, *, project_id: UUID, sha256: str) -> RisFileSeen:
    """When this file was last imported to the end, and the search importing it again joins."""
    row = (
        await db.execute(
            select(ArticleSyncRun.completed_at, ArticleSyncRun.file_name)
            .where(
                ArticleSyncRun.project_id == project_id,
                ArticleSyncRun.file_sha256 == sha256,
                ArticleSyncRun.status == "completed",
            )
            .order_by(ArticleSyncRun.completed_at.desc(), ArticleSyncRun.id)
            .limit(1)
        )
    ).one_or_none()
    if row is None:
        return RisFileSeen(imported_at=None, file_name=None, search=None)
    search = await _search_of_file(db, project_id, sha256)
    return RisFileSeen(
        imported_at=row[0],
        file_name=row[1],
        search=None
        if search is None
        else SearchRunRef.model_validate(search, from_attributes=True),
    )
