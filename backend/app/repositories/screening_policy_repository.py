"""The stored choices of who decides, and the screening work they are checked against."""

from __future__ import annotations

from collections.abc import Sequence
from datetime import datetime
from uuid import UUID

from sqlalchemy import func, select, true
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.article import Article
from app.models.screening import FULL_TEXT, ScreeningAssignment, ScreeningPolicy
from app.repositories.duplicate_predicates import removed_duplicate
from app.repositories.duplicate_repository import extraction_work
from app.repositories.row_lookup import by_index
from app.repositories.screening_repository import (
    ANSWER,
    answered_or_ruled,
    any_of,
    selected_elsewhere,
)
from app.schemas.screening import Decides, ScreeningPhase
from app.schemas.screening_ai import MatchShows

_WITHDRAWN = "withdrawn"


class ScreeningPolicyRepository:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    async def rows(self, *, project_id: UUID) -> Sequence[ScreeningPolicy]:
        """Every choice of the project, oldest first."""
        stmt = (
            select(ScreeningPolicy)
            .where(ScreeningPolicy.project_id == project_id)
            .order_by(ScreeningPolicy.created_at, ScreeningPolicy.id)
        )
        return (await self.db.execute(stmt)).scalars().all()

    async def add(
        self,
        *,
        project_id: UUID,
        phase: ScreeningPhase,
        decides: Decides,
        set_by: UUID,
        ai_match: bool = False,
        line: int | None = None,
        match_shows: MatchShows = "after",
    ) -> None:
        """One INSERT: a choice is never updated."""
        self.db.add(
            ScreeningPolicy(
                project_id=project_id,
                phase=phase,
                decides=decides,
                set_by=set_by,
                ai_match=ai_match,
                line=line,
                match_shows=match_shows,
            )
        )
        await self.db.flush()

    async def first_answer_at(self, *, project_id: UUID) -> datetime | None:
        """The oldest answer of the project, one withdrawn later included."""
        stmt = (
            select(func.min(ANSWER.created_at))
            .select_from(ScreeningAssignment)
            .join(ANSWER, true())
            .where(ScreeningAssignment.project_id == project_id, ANSWER.decision != _WITHDRAWN)
        )
        return (await self.db.execute(stmt)).scalar_one()

    async def has_full_text_work(self, *, project_id: UUID) -> bool:
        """A counted answer or a ruling at full text."""
        stmt = (
            select(ScreeningAssignment.id)
            .where(
                ScreeningAssignment.project_id == project_id,
                ScreeningAssignment.phase == FULL_TEXT,
                answered_or_ruled(),
            )
            .limit(1)
        )
        return (await self.db.execute(stmt)).first() is not None

    async def titles_with_extraction(
        self, *, project_id: UUID, article_ids: Sequence[UUID]
    ) -> list[str]:
        """Titles of the listed project articles that have :func:`extraction_work`, by title."""
        stmt = (
            select(Article.title)
            .where(
                Article.project_id == project_id,
                any_of(Article.id, article_ids),
                extraction_work(Article),
            )
            .order_by(Article.title, Article.id)
        )
        return list((await self.db.execute(stmt)).scalars().all())

    async def leaving_at_start(self, *, project_id: UUID) -> list[tuple[UUID, str]]:
        """Id and title of the articles that leave the scope of extraction and quality when
        screening starts, by title: those with :func:`extraction_work`, not removed as a
        duplicate and not selected elsewhere."""
        stmt = (
            select(Article.id, Article.title)
            .where(
                Article.project_id == project_id,
                extraction_work(Article),
                ~removed_duplicate(Article),
                ~selected_elsewhere(Article),
            )
            .order_by(Article.title, Article.id)
        )
        async with by_index(self.db):
            return [(row.id, row.title) for row in await self.db.execute(stmt)]
