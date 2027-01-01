"""The invitations of the signed-in person.

No project is checked: every row is found by the person's own confirmed email
(``project_invitation_service.owned_by_person``), and somebody else's answers 404.
"""

from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Depends, Request

from app.api.deps.security import get_current_user_sub
from app.core.deps import DbSession
from app.schemas.common import ApiResponse
from app.schemas.project_team import (
    InvitationAcceptedRead,
    InvitationDeclinedRead,
    MyInvitationRead,
)
from app.services import project_invitation_service
from app.utils.rate_limiter import limiter

router = APIRouter()


@router.get("")
async def my_invitations(
    request: Request, db: DbSession, user_sub: UUID = Depends(get_current_user_sub)
) -> ApiResponse[list[MyInvitationRead]]:
    """The invitations the caller can accept now."""
    return ApiResponse.success(
        list(await project_invitation_service.my_invitations(db, user_sub)),
        trace_id=getattr(request.state, "trace_id", None),
    )


@router.post("/{invitation_id}/accept")
@limiter.limit("30/minute")
async def accept_invitation(
    invitation_id: UUID,
    request: Request,
    db: DbSession,
    user_sub: UUID = Depends(get_current_user_sub),
) -> ApiResponse[InvitationAcceptedRead]:
    """Join the project. 409 `INVITATION_CLOSED` once it expired, was answered or taken back,
    or its sender stopped being a manager."""
    project_id = await project_invitation_service.accept(db, invitation_id, user_sub)
    await db.commit()
    return ApiResponse.success(
        InvitationAcceptedRead(project_id=project_id),
        trace_id=getattr(request.state, "trace_id", None),
    )


@router.post("/{invitation_id}/decline")
@limiter.limit("30/minute")
async def decline_invitation(
    invitation_id: UUID,
    request: Request,
    db: DbSession,
    user_sub: UUID = Depends(get_current_user_sub),
) -> ApiResponse[InvitationDeclinedRead]:
    """Say no to the invitation."""
    await project_invitation_service.decline(db, invitation_id, user_sub)
    await db.commit()
    return ApiResponse.success(
        InvitationDeclinedRead(id=invitation_id),
        trace_id=getattr(request.state, "trace_id", None),
    )
