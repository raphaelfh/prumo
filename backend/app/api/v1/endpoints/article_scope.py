"""The article scope resolver: which articles Extraction, Quality and export work on."""

from __future__ import annotations

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request

from app.api.deps.security import require_project_scope
from app.core.deps import DbSession
from app.schemas.article_scope import ArticleScopeName, ArticleScopeRead
from app.schemas.common import ApiResponse
from app.services.article_scope_service import resolve_scope
from app.utils.rate_limiter import limiter

router = APIRouter()


@router.get(
    "/projects/{project_id}/articles/scope",
    responses={409: {"description": "The scope is not available yet (scope=external)"}},
)
@limiter.limit("120/minute")
async def get_article_scope(
    request: Request,
    project_id: UUID,
    db: DbSession,
    _user_sub: UUID = Depends(require_project_scope),
    scope: Annotated[ArticleScopeName, Query(description="included, all or external")] = "included",
) -> ApiResponse[ArticleScopeRead]:
    """Article ids in a scope: the included reports, every non-removed article, or externally selected."""
    read = await resolve_scope(db, project_id, scope)
    return ApiResponse.success(read, trace_id=getattr(request.state, "trace_id", None))
