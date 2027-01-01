"""A project's team: roles, removal, leaving, and the invitations its managers send.

Auth, limits and envelope only. The reads and writes live in ``project_member_service`` and
``project_invitation_service``. A manager's route answers 403 alike to a member, an outsider
and for a project that does not exist (``require_project_manager``).
"""

from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Depends, Request, status

from app.api.deps.security import require_project_manager, require_project_scope
from app.core.deps import DbSession
from app.schemas.common import ApiResponse
from app.schemas.project_team import (
    InvitationCancelledRead,
    InvitationCreate,
    InvitationRead,
    MemberRemovedRead,
    MemberRoleRead,
    MemberRoleUpdate,
)
from app.services import project_invitation_service, project_member_service
from app.utils.rate_limiter import limiter

router = APIRouter()


@router.patch("/{project_id}/members/{member_id}")
@limiter.limit("30/minute")
async def change_member_role(
    project_id: UUID,
    member_id: UUID,
    body: MemberRoleUpdate,
    request: Request,
    db: DbSession,
    _manager: UUID = Depends(require_project_manager),
) -> ApiResponse[MemberRoleRead]:
    """Give a member another role. 409 `LAST_MANAGER` when no manager would be left."""
    member = await project_member_service.change_role(db, project_id, member_id, body.role)
    await db.commit()
    return ApiResponse.success(
        MemberRoleRead(id=member.id, role=body.role),
        trace_id=getattr(request.state, "trace_id", None),
    )


# Before the route of a member by id, which would read "me" as one.
@router.delete("/{project_id}/members/me")
@limiter.limit("30/minute")
async def leave_project(
    project_id: UUID,
    request: Request,
    db: DbSession,
    user_sub: UUID = Depends(require_project_scope),
) -> ApiResponse[MemberRemovedRead]:
    """End the caller's own membership. 409 `LAST_MANAGER` for the only manager."""
    member_id = await project_member_service.leave_project(db, project_id, user_sub)
    await db.commit()
    return ApiResponse.success(
        MemberRemovedRead(id=member_id), trace_id=getattr(request.state, "trace_id", None)
    )


@router.delete("/{project_id}/members/{member_id}")
@limiter.limit("30/minute")
async def remove_member(
    project_id: UUID,
    member_id: UUID,
    request: Request,
    db: DbSession,
    _manager: UUID = Depends(require_project_manager),
) -> ApiResponse[MemberRemovedRead]:
    """Take a member out of the project. 409 `LAST_MANAGER` when no manager would be left."""
    await project_member_service.remove_member(db, project_id, member_id)
    await db.commit()
    return ApiResponse.success(
        MemberRemovedRead(id=member_id), trace_id=getattr(request.state, "trace_id", None)
    )


@router.get("/{project_id}/invitations")
async def list_invitations(
    project_id: UUID,
    request: Request,
    db: DbSession,
    _manager: UUID = Depends(require_project_manager),
) -> ApiResponse[list[InvitationRead]]:
    """The invitations nobody accepted or cancelled yet."""
    return ApiResponse.success(
        list(await project_invitation_service.project_invitations(db, project_id)),
        trace_id=getattr(request.state, "trace_id", None),
    )


@router.post("/{project_id}/invitations", status_code=status.HTTP_201_CREATED)
@limiter.limit("20/minute")
async def invite(
    project_id: UUID,
    body: InvitationCreate,
    request: Request,
    db: DbSession,
    user_sub: UUID = Depends(require_project_manager),
) -> ApiResponse[InvitationRead]:
    """Invite an email address, or renew its invitation. prumo sends no e-mail, and the answer
    never says whether the address has an account. 409 `ALREADY_MEMBER` for a present member."""
    invitation = await project_invitation_service.invite(
        db, project_id, email=body.email, role=body.role, by=user_sub
    )
    await db.commit()
    return ApiResponse.success(invitation, trace_id=getattr(request.state, "trace_id", None))


@router.delete("/{project_id}/invitations/{invitation_id}")
@limiter.limit("30/minute")
async def cancel_invitation(
    project_id: UUID,
    invitation_id: UUID,
    request: Request,
    db: DbSession,
    _manager: UUID = Depends(require_project_manager),
) -> ApiResponse[InvitationCancelledRead]:
    """Take an invitation back. 409 `INVITATION_CLOSED` once it was accepted."""
    await project_invitation_service.cancel(db, project_id, invitation_id)
    await db.commit()
    return ApiResponse.success(
        InvitationCancelledRead(id=invitation_id),
        trace_id=getattr(request.state, "trace_id", None),
    )
