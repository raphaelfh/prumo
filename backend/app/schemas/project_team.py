"""Wire shapes of a project's team: its members' roles and the invitations to join it."""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, StringConstraints

MemberRole = Literal["manager", "reviewer", "viewer", "consensus"]

#: The characters a browser takes in an email field, so no "<a@b.org>" from a mail program.
#: ASCII only, as Supabase Auth stores it: Python and Postgres lowercase it alike.
InvitationEmail = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True,
        to_lower=True,
        max_length=254,
        pattern=r"^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9-]+(\.[a-zA-Z0-9-]+)+$",
    ),
]


class MemberRoleUpdate(BaseModel):
    """The role a member gets."""

    model_config = ConfigDict(extra="forbid")

    role: MemberRole


class MemberRoleRead(BaseModel):
    """The membership as stored."""

    id: UUID
    role: MemberRole


class MemberRemovedRead(BaseModel):
    """The membership that ended."""

    id: UUID


class InvitationCreate(BaseModel):
    """Whom to invite, and as what. Inviting an address again renews its invitation."""

    model_config = ConfigDict(extra="forbid")

    email: InvitationEmail
    role: MemberRole


class InvitationRead(BaseModel):
    """An invitation as the managers of its project see it. It never says whether the address
    has an account. `inviter_left`: whoever sent it is not a manager any more."""

    id: UUID
    email: str
    role: MemberRole
    status: Literal["waiting", "expired", "declined", "inviter_left"]
    expires_at: datetime


class InvitationCancelledRead(BaseModel):
    """The invitation that was cancelled."""

    id: UUID


class MyInvitationRead(BaseModel):
    """An invitation the signed-in person can answer now."""

    id: UUID
    project_name: str
    role: MemberRole
    invited_by_name: str | None
    invited_by_email: str | None
    expires_at: datetime


class InvitationAcceptedRead(BaseModel):
    """The project the person joined."""

    project_id: UUID


class InvitationDeclinedRead(BaseModel):
    """The invitation that was declined."""

    id: UUID
