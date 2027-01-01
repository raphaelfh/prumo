"""An invitation to join a project: an email address and a role, no secret.

Backend-only table (RLS on, no policy, no client privilege). Who may see or answer a row is
decided in ``project_invitation_service``: a manager of its project, or the signed-in person
whose confirmed email it names. At most one row per project and address is neither accepted
nor cancelled; a declined or expired one stays there, for the managers to see and renew.
"""

from __future__ import annotations

from datetime import datetime
from uuid import UUID

from sqlalchemy import CheckConstraint, DateTime, ForeignKey, Index, Text, func
from sqlalchemy import text as sql_text
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, PostgreSQLEnumType, UUIDMixin


class ProjectInvitation(Base, UUIDMixin):
    __tablename__ = "project_invitations"

    project_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("public.projects.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    email: Mapped[str] = mapped_column(Text, nullable=False, index=True)
    role: Mapped[str] = mapped_column(PostgreSQLEnumType("project_member_role"), nullable=False)
    invited_by: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("public.profiles.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    accepted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    declined_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    cancelled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    __table_args__ = (
        CheckConstraint("email = lower(email)", name="email_lowercase"),
        CheckConstraint("num_nonnulls(accepted_at, cancelled_at) <= 1", name="one_end"),
        Index(
            "uq_project_invitations_open",
            "project_id",
            "email",
            unique=True,
            postgresql_where=sql_text("accepted_at IS NULL AND cancelled_at IS NULL"),
        ),
        {"schema": "public"},
    )
