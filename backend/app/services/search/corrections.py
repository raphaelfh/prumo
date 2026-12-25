"""Correct and withdraw a logged search; the old values are kept.

Both take the project's import lock and then the search's row, and read it only after
that: two writers at once keep both entries, and an import under way sees one state.
Who may is the search's creator or a manager; the caller has passed the reviewer gate.
"""

from __future__ import annotations

from datetime import UTC, date, datetime
from uuid import UUID

from sqlalchemy import exists, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_handler import AuthorizationError, ValidationError
from app.models.article_author import ArticleSyncEvent, ArticleSyncRun
from app.models.search_run import SearchRun
from app.schemas.search_run import SearchCorrection, SearchRunRead
from app.services.advisory_locks import take_advisory_xact_lock
from app.services.pubmed_import_service import PUBMED_IMPORT_LOCK
from app.services.search.identified import FOUND_STATUSES
from app.services.search.runs import kind_of, owned_search_run, relabel_runs

#: The most entries a search's history keeps: each can hold a whole old query, and every read
#: of the search returns them all.
MAX_CORRECTIONS = 200


async def _locked_search(
    db: AsyncSession, *, project_id: UUID, search_run_id: UUID, user_id: UUID, is_manager: bool
) -> SearchRun:
    await take_advisory_xact_lock(db, project_id, PUBMED_IMPORT_LOCK)
    search = await owned_search_run(db, project_id, search_run_id, for_update=True)
    if not is_manager and search.created_by != user_id:
        raise AuthorizationError("Only the search's creator or a manager may change it")
    return search


def _merged(search: SearchRun, body: SearchCorrection) -> dict[str, object]:
    """The fields sent, with what the source decides; refused when the row would not hold."""
    values = body.model_dump(exclude_unset=True)
    source = values.get("source", search.source)
    if source == "other":
        label = values.get("source_label", search.source_label)
        # The kind a known source had was never chosen.
        kind = values.get("kind", search.kind if search.source == "other" else None)
        if label is None:
            raise ValidationError("Another source needs its name", field="source_label")
        if kind is None:
            raise ValidationError("Another source needs its kind", field="kind")
    else:
        for name in ("source_label", "kind"):
            if values.get(name) is not None:
                raise ValidationError(f"{name} comes only with source other", field=name)
        label, kind = None, kind_of(source)
    values.update(source_label=label, kind=kind)
    return values


async def _holds_records(db: AsyncSession, search: SearchRun) -> bool:
    return bool(
        await db.scalar(
            select(
                exists()
                .where(ArticleSyncRun.project_id == search.project_id)
                .where(ArticleSyncRun.search_run_id == search.id)
                .where(ArticleSyncEvent.sync_run_id == ArticleSyncRun.id)
                .where(ArticleSyncEvent.article_id.is_not(None))
            )
        )
    )


async def _found_records(db: AsyncSession, search: SearchRun) -> bool:
    """Whether an import of the search ever found a record, its article deleted or not."""
    return bool(
        await db.scalar(
            select(
                exists()
                .where(ArticleSyncRun.project_id == search.project_id)
                .where(ArticleSyncRun.search_run_id == search.id)
                .where(ArticleSyncEvent.sync_run_id == ArticleSyncRun.id)
                .where(ArticleSyncEvent.status.in_(FOUND_STATUSES))
            )
        )
    )


async def _check_count(db: AsyncSession, search: SearchRun, count: object) -> None:
    """The rule of the log: a search without records says zero results, or why they stay out."""
    if search.not_imported_reason is not None:
        if count == 0:
            raise ValidationError(
                "This search says why its records are not imported, so its count cannot be 0.",
                field="reported_count",
            )
    elif count != 0 and not await _found_records(db, search):
        raise ValidationError(
            "This search has no records. Its count must be 0, or withdraw it and log it again"
            " with a reason.",
            field="reported_count",
        )


async def correct_search(
    db: AsyncSession,
    *,
    project_id: UUID,
    search_run_id: UUID,
    user_id: UUID,
    is_manager: bool,
    body: SearchCorrection,
) -> SearchRunRead:
    """Change the fields sent, one history entry for each value that changes."""
    search = await _locked_search(
        db,
        project_id=project_id,
        search_run_id=search_run_id,
        user_id=user_id,
        is_manager=is_manager,
    )
    if search.withdrawn_at is not None:
        raise ValidationError("This search was withdrawn")
    if search.query_origin == "run_here":
        raise ValidationError("This search was run in prumo and cannot be corrected")

    values = _merged(search, body)
    count = values.get("reported_count", search.reported_count)
    if count != search.reported_count:
        await _check_count(db, search, count)
    source = values.get("source", search.source)
    # PubMed numbers a record by its PMID, any other source by its own number.
    if (
        source != search.source
        and "pubmed" in (source, search.source)
        and await _holds_records(db, search)
    ):
        raise ValidationError(
            "Withdraw this search and import the file again under the right source",
            field="source",
        )

    at = datetime.now(UTC).isoformat()
    entries = []
    changed = set()
    for name, value in values.items():
        old = getattr(search, name)
        if value == old:
            continue
        entries.append(
            {
                "at": at,
                "by": str(user_id),
                "field": name,
                "old": old.isoformat() if isinstance(old, date) else old,
            }
        )
        setattr(search, name, value)
        changed.add(name)

    if entries and len(search.corrections) + len(entries) > MAX_CORRECTIONS:
        raise ValidationError(
            "This search has been corrected too many times. Withdraw it and log it again."
        )
    if "query_text" in changed:
        search.query_origin = "not_recorded" if search.query_text is None else "pasted"
    if entries:
        # A new list: a change inside the stored one is not seen.
        search.corrections = [*search.corrections, *entries]
    if changed & {"source", "source_label"}:
        run_ids = await db.scalars(
            select(ArticleSyncRun.id).where(
                ArticleSyncRun.project_id == project_id,
                ArticleSyncRun.search_run_id == search.id,
            )
        )
        await relabel_runs(
            db,
            project_id=project_id,
            run_ids=list(run_ids),
            source=search.source,
            label=search.source_label,
        )
    read = SearchRunRead.model_validate(search, from_attributes=True)
    await db.commit()
    return read


async def withdraw_search(
    db: AsyncSession, *, project_id: UUID, search_run_id: UUID, user_id: UUID, is_manager: bool
) -> SearchRunRead:
    """Take the search out of the figures; its articles stay. The first withdrawal is kept."""
    search = await _locked_search(
        db,
        project_id=project_id,
        search_run_id=search_run_id,
        user_id=user_id,
        is_manager=is_manager,
    )
    # The two columns are set together, by a CHECK.
    if search.withdrawn_by is None:
        search.withdrawn_at = datetime.now(UTC)
        search.withdrawn_by = user_id
        await db.flush()
    read = SearchRunRead.model_validate(search, from_attributes=True)
    await db.commit()
    return read
