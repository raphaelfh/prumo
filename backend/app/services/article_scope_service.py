"""One entry point for "which articles is this consumer working on" (spec 5.3)."""

from __future__ import annotations

from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_handler import AppError
from app.repositories.screening_repository import ScreeningRepository
from app.schemas.article_scope import ArticleScopeName, ArticleScopeRead
from app.schemas.common import ApiErrorCode
from app.services.screening_review_service import included_article_ids


class ScopeUnavailableError(AppError):
    """A 409: the scope exists in the contract but cannot be resolved yet."""

    def __init__(self, scope: ArticleScopeName) -> None:
        super().__init__(
            code=ApiErrorCode.SCOPE_UNAVAILABLE.value,
            message=f"The '{scope}' article scope is not available for this project.",
            status_code=409,
        )


async def resolve_scope(
    db: AsyncSession, project_id: UUID, scope: ArticleScopeName
) -> ArticleScopeRead:
    """``included`` = ``included_article_ids``; ``all`` = every non-removed article."""
    if scope == "external":
        raise ScopeUnavailableError(scope)
    resolution = await included_article_ids(db, project_id)
    ids = (
        list(resolution.ids)
        if scope == "included"
        else await ScreeningRepository(db).live_article_ids(project_id=project_id)
    )
    return ArticleScopeRead(
        scope=scope,
        ids=ids,
        count=len(ids),
        screening=resolution.screening,
        awaiting_full_text=resolution.awaiting_full_text,
    )
