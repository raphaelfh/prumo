"""Invitations to join a project: sent and listed by its managers, answered by the person.

An invitation names an email address and holds no secret: prumo sends no e-mail, and the
only key is the address itself, confirmed by Supabase Auth, of whoever is signed in
(``owned_by_person``). Nothing a manager is told says whether an address has an account.

``_state`` is the one rule of where an invitation stands; only a ``waiting`` one can be
accepted, and that is read again under the row lock. Flush only.
"""

from __future__ import annotations

from collections.abc import Sequence
from datetime import timedelta
from uuid import UUID

from fastapi import status
from limits import parse
from sqlalchemy import ColumnElement, ScalarSelect, case, column, func, select, table
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_handler import AppError, NotFoundError, RateLimitError
from app.models.project import Project, ProjectMember
from app.models.project_invitation import ProjectInvitation
from app.models.user import Profile
from app.repositories.project_repository import ProjectMemberRepository
from app.schemas.common import ApiErrorCode
from app.schemas.project_team import InvitationRead, MyInvitationRead
from app.services.project_member_service import join_project
from app.utils.rate_limiter import hit_shared, retry_after

VALID_FOR = timedelta(days=14)
#: Per manager and project, whatever browser or token they use.
_INVITATIONS = parse("30/hour")

# Supabase's `auth.users`, which the app does not map.
_auth_users = table(
    "users", column("id"), column("email"), column("email_confirmed_at"), schema="auth"
)


class InvitationClosedError(AppError):
    """The invitation can no longer be answered or cancelled."""

    def __init__(self) -> None:
        super().__init__(
            code=ApiErrorCode.INVITATION_CLOSED,
            message="This invitation is no longer open.",
            status_code=status.HTTP_409_CONFLICT,
        )


class AlreadyMemberError(AppError):
    """The address belongs to a member, whom the manager already sees in the team."""

    def __init__(self) -> None:
        super().__init__(
            code=ApiErrorCode.ALREADY_MEMBER,
            message="This person is already in the project.",
            status_code=status.HTTP_409_CONFLICT,
        )


def _state() -> ColumnElement[str]:
    """Where an invitation stands now. Whoever sent it must still be a manager."""
    return case(
        (ProjectInvitation.accepted_at.is_not(None), "accepted"),
        (ProjectInvitation.cancelled_at.is_not(None), "cancelled"),
        (ProjectInvitation.declined_at.is_not(None), "declined"),
        (
            ~func.public.is_project_manager(
                ProjectInvitation.project_id, ProjectInvitation.invited_by
            ),
            "inviter_left",
        ),
        (ProjectInvitation.expires_at <= func.now(), "expired"),
        else_="waiting",
    )


def _confirmed_email(user_id: UUID) -> ScalarSelect[str]:
    """The person's address, null until they confirmed it."""
    return (
        select(func.lower(_auth_users.c.email))
        .where(_auth_users.c.id == user_id, _auth_users.c.email_confirmed_at.is_not(None))
        .scalar_subquery()
    )


async def owned_invitation(
    db: AsyncSession, project_id: UUID, invitation_id: UUID
) -> ProjectInvitation:
    """THE guard of an invitation in its project, locked; missing and foreign are one 404."""
    return await _locked(
        db, ProjectInvitation.id == invitation_id, ProjectInvitation.project_id == project_id
    )


async def owned_by_person(
    db: AsyncSession, invitation_id: UUID, user_id: UUID
) -> ProjectInvitation:
    """THE guard of an invitation in the person it names, locked; missing and somebody
    else's are one 404."""
    return await _locked(
        db,
        ProjectInvitation.id == invitation_id,
        ProjectInvitation.email == _confirmed_email(user_id),
    )


async def _locked(db: AsyncSession, *scope: ColumnElement[bool]) -> ProjectInvitation:
    row = (
        await db.execute(
            select(ProjectInvitation)
            .where(*scope)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()
    if row is None:
        raise NotFoundError("Invitation")
    return row


# =================== The managers ===================


async def invite(
    db: AsyncSession, project_id: UUID, *, email: str, role: str, by: UUID
) -> InvitationRead:
    """Invite the address, or renew its invitation with this role and this sender.

    The answer is the same whether or not the address has an account. Only somebody who is in
    the team, which the manager sees, is refused.
    """
    spent = ("invitation", str(by), str(project_id))
    if not hit_shared(_INVITATIONS, *spent):
        raise RateLimitError(
            "Too many invitations. Try again later.", retry_after=retry_after(_INVITATIONS, *spent)
        )
    if await _is_in_team(db, project_id, email):
        raise AlreadyMemberError
    renewed = {
        "role": role,
        "invited_by": by,
        "expires_at": func.now() + VALID_FOR,
        "declined_at": None,
    }
    invitation_id = (
        await db.execute(
            insert(ProjectInvitation)
            .values(project_id=project_id, email=email, **renewed)
            .on_conflict_do_update(
                index_elements=["project_id", "email"],
                index_where=(
                    ProjectInvitation.accepted_at.is_(None)
                    & ProjectInvitation.cancelled_at.is_(None)
                ),
                set_=renewed,
            )
            .returning(ProjectInvitation.id)
        )
    ).scalar_one()
    # The write may have waited for the person's accept. Asked again, this sees them in the team,
    # and the refusal takes back a second invitation that could let them in after a removal.
    if await _is_in_team(db, project_id, email):
        raise AlreadyMemberError
    return (await _listed(db, ProjectInvitation.id == invitation_id))[0]


async def _is_in_team(db: AsyncSession, project_id: UUID, email: str) -> bool:
    member = (
        select(ProjectMember.id)
        .join(_auth_users, _auth_users.c.id == ProjectMember.user_id)
        .where(ProjectMember.project_id == project_id, func.lower(_auth_users.c.email) == email)
        .exists()
    )
    return bool((await db.execute(select(member))).scalar_one())


async def project_invitations(db: AsyncSession, project_id: UUID) -> Sequence[InvitationRead]:
    """Every invitation nobody accepted or cancelled, oldest first."""
    return await _listed(
        db,
        ProjectInvitation.project_id == project_id,
        ProjectInvitation.accepted_at.is_(None),
        ProjectInvitation.cancelled_at.is_(None),
    )


async def _listed(db: AsyncSession, *where: ColumnElement[bool]) -> Sequence[InvitationRead]:
    rows = await db.execute(
        select(
            ProjectInvitation.id,
            ProjectInvitation.email,
            ProjectInvitation.role,
            _state().label("status"),
            ProjectInvitation.expires_at,
        )
        .where(*where)
        .order_by(ProjectInvitation.created_at, ProjectInvitation.id)
    )
    return [InvitationRead.model_validate(row, from_attributes=True) for row in rows]


async def cancel(db: AsyncSession, project_id: UUID, invitation_id: UUID) -> None:
    """Take the invitation back. Cancelling again changes nothing."""
    invitation = await owned_invitation(db, project_id, invitation_id)
    if invitation.accepted_at is not None:
        raise InvitationClosedError
    if invitation.cancelled_at is None:
        invitation.cancelled_at = func.now()
        await db.flush()


# =================== The person ===================


async def my_invitations(db: AsyncSession, user_id: UUID) -> Sequence[MyInvitationRead]:
    """What the person can accept now, oldest first."""
    rows = await db.execute(
        select(
            ProjectInvitation.id,
            Project.name.label("project_name"),
            ProjectInvitation.role,
            Profile.full_name.label("invited_by_name"),
            Profile.email.label("invited_by_email"),
            ProjectInvitation.expires_at,
        )
        .join(Project, Project.id == ProjectInvitation.project_id)
        .join(Profile, Profile.id == ProjectInvitation.invited_by)
        .where(ProjectInvitation.email == _confirmed_email(user_id), _state() == "waiting")
        .order_by(ProjectInvitation.created_at, ProjectInvitation.id)
    )
    return [MyInvitationRead.model_validate(row, from_attributes=True) for row in rows]


async def accept(db: AsyncSession, invitation_id: UUID, user_id: UUID) -> UUID:
    """Join the project and return its id.

    Accepting twice answers the same while the person is a member: an accepted invitation
    never lets somebody back in who left or was removed.
    """
    invitation = await owned_by_person(db, invitation_id, user_id)
    project_id = invitation.project_id
    if invitation.accepted_at is not None:
        if await ProjectMemberRepository(db).is_member(project_id, user_id):
            return project_id
        raise InvitationClosedError
    state = select(_state()).where(ProjectInvitation.id == invitation_id)
    if (await db.execute(state)).scalar_one() != "waiting":
        raise InvitationClosedError
    await join_project(
        db, project_id, user_id, role=invitation.role, added_by=invitation.invited_by
    )
    invitation.accepted_at = func.now()
    await db.flush()
    return project_id


async def decline(db: AsyncSession, invitation_id: UUID, user_id: UUID) -> None:
    """Say no. Declining again changes nothing."""
    invitation = await owned_by_person(db, invitation_id, user_id)
    if invitation.accepted_at is not None or invitation.cancelled_at is not None:
        raise InvitationClosedError
    if invitation.declined_at is None:
        invitation.declined_at = func.now()
        await db.flush()
