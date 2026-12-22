"""The protocol page read: auth and envelope only; the read lives in ``protocol_page_service``.

Members of any role read it. Both guards answer 403 for an outsider AND for a
project that does not exist, as ``/ai-context`` does, so the route is no existence oracle.
"""

from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Depends, Request, status

from app.api.deps.security import is_project_manager, require_project_scope
from app.core.deps import DbSession
from app.schemas.common import ApiResponse
from app.schemas.protocol import ProtocolRead
from app.services.protocol_page_service import read_protocol
from app.utils.rate_limiter import limiter

router = APIRouter()


@router.get(
    "/{project_id}/protocol",
    response_model=ApiResponse[ProtocolRead],
    responses={
        status.HTTP_403_FORBIDDEN: {
            "description": "Not a member of the project, or no such project"
        }
    },
)
@limiter.limit("60/minute")
async def read_project_protocol(
    project_id: UUID,
    request: Request,
    db: DbSession,
    viewer: UUID = Depends(require_project_scope),
) -> ApiResponse[ProtocolRead]:
    """The protocol text, its version numbers, the AI marks, and whether the caller may edit."""
    can_edit = await is_project_manager(db, project_id, viewer)
    page = await read_protocol(db, project_id, can_edit=can_edit)
    return ApiResponse.success(page, trace_id=getattr(request.state, "trace_id", None))
