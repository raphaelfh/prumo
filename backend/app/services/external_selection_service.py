"""External selections (spec 5.6): the guard, the write, the preview, the read and the scope rule.

``owned_selections`` is THE selection-in-project guard (`backend/AGENTS.md` § Ownership
guards): the ACTIVE selections of articles in their project, scope in the WHERE clause;
if any id is missing, foreign or removed the whole call raises the same error. ``external_scope_ids`` is THE
external scope rule: the active selection of live articles minus the internally
excluded (``screening_review_service.excluded_article_ids``). ``selected_outside`` is the part of
it that screening did not include: THE figure of the Overview, the PRISMA counts and Methods.
Nothing re-derives any of them.
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Collection, Sequence
from dataclasses import dataclass
from datetime import date
from typing import Any
from uuid import UUID

from sqlalchemy import Select, func, select, true, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.article import Article
from app.models.external_selection import ExternalSelection
from app.models.screening import TITLE_ABSTRACT, ScreeningAssignment
from app.repositories.duplicate_predicates import article_of, removed_duplicate
from app.repositories.in_use_predicates import ACTIVE_SELECTION
from app.repositories.project_repository import ProjectRepository
from app.repositories.row_lookup import by_index
from app.repositories.screening_repository import (
    ScreeningRepository,
    answered_or_ruled,
    any_of,
    live_assignments,
)
from app.schemas.external_selection import (
    ExternalPreviewItem,
    ExternalPreviewRead,
    ExternalPreviewStatus,
    ExternalSelectionItem,
    ExternalSelectionRead,
    ExternalSelectionResult,
    ExternalSelectionWrite,
    ExternalSkipped,
)
from app.services.article_read_service import owned_articles
from app.services.screening_review_service import excluded_article_ids

_INSERT_CHUNK = 1000


class ExternalSelectionNotFoundError(Exception):
    """No ACTIVE selection of that article in this project (missing, foreign or removed)."""


def _owned_selection_where(project_id: UUID, article_ids: Collection[UUID]) -> tuple[Any, ...]:
    """The one predicate of the guard; the read below and the removal's UPDATE both use it."""
    return (
        ExternalSelection.project_id == project_id,
        ExternalSelection.article_id.in_(article_ids),
        ACTIVE_SELECTION,
    )


async def owned_selections(
    db: AsyncSession, *, project_id: UUID, article_ids: Collection[UUID]
) -> list[ExternalSelection]:
    wanted = set(article_ids)
    stmt = select(ExternalSelection).where(*_owned_selection_where(project_id, wanted))
    rows = list((await db.execute(stmt)).scalars().all())
    if len(rows) != len(wanted):
        raise ExternalSelectionNotFoundError("External selection not found")
    return rows


_SELECTED_ARTICLE = article_of(ExternalSelection.article_id)


def _active_live(project_id: UUID) -> Select[tuple[ExternalSelection]]:
    """Active selections whose article is still in the project and is not a removed duplicate."""
    return (
        select(ExternalSelection)
        .select_from(ExternalSelection)
        .join(_SELECTED_ARTICLE, true())
        .where(
            ExternalSelection.project_id == project_id,
            _SELECTED_ARTICLE.project_id == project_id,
            ACTIVE_SELECTION,
            ~removed_duplicate(_SELECTED_ARTICLE),
        )
    )


async def active_ids(db: AsyncSession, project_id: UUID) -> list[UUID]:
    stmt = _active_live(project_id).with_only_columns(ExternalSelection.article_id)
    async with by_index(db):
        return sorted((await db.execute(stmt)).scalars().all())


async def active_count(db: AsyncSession, project_id: UUID) -> int:
    stmt = _active_live(project_id).with_only_columns(func.count())
    async with by_index(db):
        return int((await db.execute(stmt)).scalar_one())


async def unanswered_count(db: AsyncSession, project_id: UUID, *, but: Sequence[UUID] = ()) -> int:
    """Active live selections of reports with no title/abstract answer or ruling: those that the
    sum of the identified records counts nowhere else. ``but``: the articles counted as screened
    because the AI alone decided them."""
    answered = (
        live_assignments(project_id, TITLE_ABSTRACT)
        .with_only_columns(ScreeningAssignment.article_id)
        .where(answered_or_ruled())
    )
    stmt = (
        _active_live(project_id)
        .where(
            ExternalSelection.article_id.notin_(answered),
            ~any_of(ExternalSelection.article_id, but),
        )
        .with_only_columns(func.count())
    )
    async with by_index(db):
        return int((await db.execute(stmt)).scalar_one())


async def _external_scope(
    db: AsyncSession, project_id: UUID
) -> dict[UUID, tuple[str, date | None]]:
    """Each report of the external scope with its ``(source, selected_on)``."""
    stmt = (
        _active_live(project_id)
        .with_only_columns(
            ExternalSelection.article_id, ExternalSelection.source, ExternalSelection.selected_on
        )
        .order_by(ExternalSelection.article_id)
    )
    async with by_index(db):
        selected = (await db.execute(stmt)).tuples().all()
    if not selected:
        return {}
    excluded = await excluded_article_ids(db, project_id)
    return {article: (source, on) for article, source, on in selected if article not in excluded}


async def external_scope_ids(db: AsyncSession, project_id: UUID) -> list[UUID]:
    return list(await _external_scope(db, project_id))


@dataclass(frozen=True, slots=True)
class SelectedOutside:
    """The reports that are in the review only because they were selected outside prumo."""

    ids: frozenset[UUID] = frozenset()
    #: ``(source, selected_on, reports)``, the earliest date first and those without one last.
    groups: tuple[tuple[str, date | None, int], ...] = ()


async def selected_outside(
    db: AsyncSession, project_id: UUID, *, included: Collection[UUID]
) -> SelectedOutside:
    """The external scope without those that screening ``included``
    (``screening_review_service.included_article_ids``)."""
    scope = await _external_scope(db, project_id)
    ids = frozenset(scope).difference(included)
    groups = Counter(scope[article_id] for article_id in ids)
    return SelectedOutside(
        ids,
        tuple(
            (source, on, n)
            for (source, on), n in sorted(
                groups.items(), key=lambda g: (g[0][1] or date.max, g[0][0])
            )
        ),
    )


async def preview(
    db: AsyncSession, project_id: UUID, article_ids: Sequence[UUID]
) -> ExternalPreviewRead:
    ids = await owned_articles(db, project_id=project_id, article_ids=article_ids)
    titles = dict(
        (
            await db.execute(
                select(Article.id, Article.title).where(
                    Article.id.in_(ids), Article.project_id == project_id
                )
            )
        )
        .tuples()
        .all()
    )
    removed = await ScreeningRepository(db).removed_among(project_id=project_id, article_ids=ids)
    active = set(await active_ids(db, project_id))
    excluded = await excluded_article_ids(db, project_id)
    items: list[ExternalPreviewItem] = []
    for article_id in ids:
        status: ExternalPreviewStatus
        if article_id in removed:
            status = "removed_duplicate"
        elif article_id in active:
            status = "already_selected"
        elif article_id in excluded:
            status = "overlap"
        else:
            status = "will_enter"
        items.append(
            ExternalPreviewItem(article_id=article_id, title=titles.get(article_id), status=status)
        )
    overlapping = sum(1 for item in items if item.status == "overlap")
    will_enter = sum(1 for item in items if item.status == "will_enter")
    return ExternalPreviewRead(
        items=items,
        entering=will_enter + overlapping,
        overlapping=overlapping,
        already_selected=sum(1 for item in items if item.status == "already_selected"),
        refused=sum(1 for item in items if item.status == "removed_duplicate"),
    )


async def select_articles(
    db: AsyncSession, project_id: UUID, user_id: UUID, body: ExternalSelectionWrite
) -> ExternalSelectionResult:
    """Select the reports; an ACTIVE selection is left alone, a removed one is re-selected.

    One ``INSERT ... ON CONFLICT DO UPDATE ... WHERE removed_at IS NOT NULL``: the
    returned ids are exactly the rows written. A foreign or unknown id raises
    ``ArticleNotFoundError`` for the whole request before anything is written.
    The project row is held ``FOR SHARE`` from before the duplicates are read, so no
    record is removed between that read and the commit.
    """
    await ProjectRepository(db).settings_for_share(project_id)
    ids = await owned_articles(db, project_id=project_id, article_ids=body.article_ids)
    removed = await ScreeningRepository(db).removed_among(project_id=project_id, article_ids=ids)
    enterable = [article_id for article_id in ids if article_id not in removed]
    skipped = [
        ExternalSkipped(article_id=article_id, reason="removed_duplicate")
        for article_id in ids
        if article_id in removed
    ]
    written: list[UUID] = []
    # Chunked: 5,000 ids x 6 columns nears asyncpg's 32,767 bind-parameter limit.
    for start in range(0, len(enterable), _INSERT_CHUNK):
        insertion = insert(ExternalSelection).values(
            [
                {
                    "project_id": project_id,
                    "article_id": article_id,
                    "source": body.source,
                    "selected_on": body.selected_on,
                    "note": body.note,
                    "created_by": user_id,
                }
                for article_id in enterable[start : start + _INSERT_CHUNK]
            ]
        )
        stmt = insertion.on_conflict_do_update(
            index_elements=["project_id", "article_id"],
            set_={
                "source": insertion.excluded.source,
                "selected_on": insertion.excluded.selected_on,
                "note": insertion.excluded.note,
                "created_by": insertion.excluded.created_by,
                "created_at": func.now(),
                "removed_at": None,
                "removed_by": None,
            },
            where=ExternalSelection.removed_at.is_not(None),
        ).returning(ExternalSelection.article_id)
        written.extend((await db.execute(stmt)).scalars().all())
    excluded = await excluded_article_ids(db, project_id) if written else frozenset()
    return ExternalSelectionResult(
        selected=len(written),
        already_selected=len(enterable) - len(written),
        overlapping=sum(1 for article_id in written if article_id in excluded),
        skipped=skipped,
    )


async def remove(
    db: AsyncSession, project_id: UUID, article_ids: Sequence[UUID], user_id: UUID
) -> int:
    """Soft-remove the selections in one UPDATE; any id that is not actively selected here is
    ``ExternalSelectionNotFoundError`` for the whole request, before anything is written.
    The project row is held ``FOR SHARE``, so a start of screening that marks articles as
    selected finds the same ones when it counts them and when it writes them."""
    await ProjectRepository(db).settings_for_share(project_id)
    wanted = set(article_ids)
    await owned_selections(db, project_id=project_id, article_ids=wanted)
    stmt = (
        update(ExternalSelection)
        .where(*_owned_selection_where(project_id, wanted))
        .values(removed_at=func.now(), removed_by=user_id)
        .returning(ExternalSelection.article_id)
        .execution_options(synchronize_session="fetch")
    )
    return len((await db.execute(stmt)).scalars().all())


async def read(
    db: AsyncSession, project_id: UUID, *, include_overlap: bool
) -> ExternalSelectionRead:
    stmt = (
        _active_live(project_id)
        .with_only_columns(
            ExternalSelection.article_id,
            _SELECTED_ARTICLE.title,
            ExternalSelection.source,
            ExternalSelection.selected_on,
            ExternalSelection.note,
            ExternalSelection.created_at,
        )
        .order_by(ExternalSelection.created_at.desc(), ExternalSelection.article_id)
    )
    async with by_index(db):
        rows = (await db.execute(stmt)).all()
    excluded = await excluded_article_ids(db, project_id) if include_overlap else None
    items = [
        ExternalSelectionItem(
            article_id=row.article_id,
            title=row.title,
            source=row.source,
            selected_on=row.selected_on,
            note=row.note,
            selected_at=row.created_at,
            overlap=None if excluded is None else row.article_id in excluded,
        )
        for row in rows
    ]
    return ExternalSelectionRead(
        items=items,
        count=len(items),
        overlap_count=None if excluded is None else sum(1 for item in items if item.overlap),
    )
