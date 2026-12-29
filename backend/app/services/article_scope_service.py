"""One entry point for "which articles is this consumer working on" (spec 5.3)."""

from __future__ import annotations

from typing import Literal
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.repositories.screening_repository import ScreeningRepository
from app.schemas.article_scope import ArticleScopeName, ArticleScopeRead
from app.services import external_selection_service
from app.services.screening_review_service import excluded_article_ids, included_article_ids

AiRunBasis = Literal["included", "not_excluded", "all"]


async def resolve_scope(
    db: AsyncSession, project_id: UUID, scope: ArticleScopeName
) -> ArticleScopeRead:
    """``included`` = ``included_article_ids``; ``all`` = every non-removed article;
    ``external`` = the active external selection minus the internally excluded."""
    resolution = await included_article_ids(db, project_id)
    if scope == "included":
        ids = list(resolution.ids)
    elif scope == "external":
        ids = await external_selection_service.external_scope_ids(db, project_id)
    else:
        ids = await ScreeningRepository(db).live_article_ids(project_id=project_id)
    return ArticleScopeRead(
        scope=scope,
        ids=ids,
        count=len(ids),
        screening=resolution.screening,
        awaiting_full_text=resolution.awaiting_full_text,
        external_selected=await external_selection_service.active_count(db, project_id),
    )


async def ai_run_scope(db: AsyncSession, project_id: UUID) -> tuple[AiRunBasis, frozenset[UUID]]:
    """What an AI run covers when nobody names the articles, and why.

    ``included`` once an article is included; before that, every non-removed article
    not excluded (``not_excluded``), or every one when screening is not set up (``all``).
    The page falls back to ``all`` because a person then picks the rows; here nobody
    does, and each article costs money.
    """
    included = await resolve_scope(db, project_id, "included")
    if included.ids:
        return "included", frozenset(included.ids)
    live = frozenset(await ScreeningRepository(db).live_article_ids(project_id=project_id))
    if included.screening == "unconfigured":
        return "all", live
    return "not_excluded", live - await excluded_article_ids(db, project_id)
