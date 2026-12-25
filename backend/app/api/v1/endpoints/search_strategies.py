"""Read and save the search strategy of a project, and look up MeSH headings for it.

Auth, gate order and envelope only; the work lives in ``app.services.search.strategy``
and ``app.services.search.mesh``.
A non-member and a missing project both get 404. Every member reads; a viewer gets 403
on a write. A body over ``MAX_STRATEGY_BODY_BYTES`` is refused before it is parsed, for
every route of this router.
"""

from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Depends, Request, status

from app.api.deps.mesh import mesh_client
from app.api.deps.security import get_current_user_sub, is_project_member
from app.core.deps import DbSession
from app.core.error_handler import NotFoundError
from app.schemas.common import ApiResponse
from app.schemas.search_strategy import (
    MAX_STRATEGY_BODY_BYTES,
    MeshHeadingHit,
    MeshHeadingQuery,
    MeshHeadingRead,
    MeshHeadingsRead,
    MeshSearch,
    StrategyPageRead,
    StrategyRead,
    StrategySave,
)
from app.services.mesh_client import MeshClient
from app.services.search.mesh import find_headings, known_heading
from app.services.search.preview import ensure_can_search
from app.services.search.strategy import read_page, save_strategy
from app.utils.rate_limiter import limiter
from app.utils.request_body import capped_route

router = APIRouter(route_class=capped_route(MAX_STRATEGY_BODY_BYTES))


@router.get(
    "/{project_id}/search-strategy",
    response_model=ApiResponse[StrategyPageRead],
    responses={
        status.HTTP_404_NOT_FOUND: {
            "description": "Not a member of the project, or no such project"
        },
        status.HTTP_503_SERVICE_UNAVAILABLE: {
            "description": "The strategy was saved by a newer version of prumo"
        },
    },
)
@limiter.limit("120/minute")
async def read_search_strategy(
    project_id: UUID,
    request: Request,
    db: DbSession,
    user_sub: UUID = Depends(get_current_user_sub),
) -> ApiResponse[StrategyPageRead]:
    """The saved strategy, the concepts and keywords the protocol proposes."""
    if not await is_project_member(db, project_id, user_sub):
        raise NotFoundError(resource="project", message="Project not found")
    page = await read_page(db, project_id=project_id, user_id=user_sub)
    return ApiResponse.success(page, trace_id=getattr(request.state, "trace_id", None))


@router.put(
    "/{project_id}/search-strategy",
    response_model=ApiResponse[StrategyRead],
    responses={
        status.HTTP_403_FORBIDDEN: {"description": "A member without a reviewer role"},
        status.HTTP_404_NOT_FOUND: {
            "description": "Not a member of the project, or no such project"
        },
        status.HTTP_409_CONFLICT: {
            "description": "Another version is stored (STRATEGY_CHANGED); the details hold it, "
            "and are null when no strategy is stored"
        },
        status.HTTP_413_CONTENT_TOO_LARGE: {"description": "A request body over 2,000,000 bytes"},
        status.HTTP_422_UNPROCESSABLE_CONTENT: {
            "description": "An unknown or invalid field, or a query longer than 50,000 characters"
        },
        status.HTTP_503_SERVICE_UNAVAILABLE: {
            "description": "The strategy was saved by a newer version of prumo"
        },
    },
)
@limiter.limit("120/minute")
async def save_search_strategy(
    project_id: UUID,
    body: StrategySave,
    request: Request,
    db: DbSession,
    user_sub: UUID = Depends(get_current_user_sub),
) -> ApiResponse[StrategyRead]:
    """Save the whole document over the version it started from."""
    await ensure_can_search(db, project_id, user_sub)
    saved = await save_strategy(
        db,
        project_id=project_id,
        user_id=user_sub,
        row_version=body.row_version,
        document=body.document,
    )
    return ApiResponse.success(saved, trace_id=getattr(request.state, "trace_id", None))


@router.post(
    "/{project_id}/search-strategy/mesh/search",
    response_model=ApiResponse[MeshHeadingsRead],
    responses={
        status.HTTP_403_FORBIDDEN: {"description": "A member without a reviewer role"},
        status.HTTP_404_NOT_FOUND: {
            "description": "Not a member of the project, or no such project"
        },
        status.HTTP_413_CONTENT_TOO_LARGE: {"description": "A request body over 2,000,000 bytes"},
        status.HTTP_429_TOO_MANY_REQUESTS: {"description": "Over 30 MeSH lookups a minute"},
        status.HTTP_502_BAD_GATEWAY: {"description": "MeSH did not answer"},
        status.HTTP_422_UNPROCESSABLE_CONTENT: {
            "description": "A text under 3 or over 200 characters, with quotation marks or "
            "square brackets, or an unknown field"
        },
    },
)
@limiter.limit("60/minute")
async def search_mesh_headings(
    project_id: UUID,
    body: MeshSearch,
    request: Request,
    db: DbSession,
    user_sub: UUID = Depends(get_current_user_sub),
    client: MeshClient = Depends(mesh_client),
) -> ApiResponse[MeshHeadingsRead]:
    """The MeSH headings that contain a text. The text goes to NLM and is not stored."""
    found = await find_headings(
        db, project_id=project_id, user_id=user_sub, text=body.text, client=client
    )
    read = MeshHeadingsRead(headings=[MeshHeadingHit.model_validate(hit) for hit in found])
    return ApiResponse.success(read, trace_id=getattr(request.state, "trace_id", None))


@router.post(
    "/{project_id}/search-strategy/mesh/heading",
    response_model=ApiResponse[MeshHeadingRead],
    responses={
        status.HTTP_403_FORBIDDEN: {"description": "A member without a reviewer role"},
        status.HTTP_404_NOT_FOUND: {
            "description": "Not a member of the project, or no such project"
        },
        status.HTTP_413_CONTENT_TOO_LARGE: {"description": "A request body over 2,000,000 bytes"},
        status.HTTP_429_TOO_MANY_REQUESTS: {"description": "Over 30 MeSH lookups a minute"},
        status.HTTP_502_BAD_GATEWAY: {"description": "MeSH did not answer"},
        status.HTTP_422_UNPROCESSABLE_CONTENT: {
            "description": "No heading with this name (MESH_HEADING_UNKNOWN), an invalid name, "
            "or an unknown field"
        },
    },
)
@limiter.limit("60/minute")
async def read_mesh_heading(
    project_id: UUID,
    body: MeshHeadingQuery,
    request: Request,
    db: DbSession,
    user_sub: UUID = Depends(get_current_user_sub),
    client: MeshClient = Depends(mesh_client),
) -> ApiResponse[MeshHeadingRead]:
    """One heading by its name, with its synonyms."""
    read = await known_heading(
        db, project_id=project_id, user_id=user_sub, heading=body.heading, client=client
    )
    return ApiResponse.success(read, trace_id=getattr(request.state, "trace_id", None))
