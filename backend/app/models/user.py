"""
User Models.

Model for user profiles.
Synchronized with the profiles table created by Supabase Auth.
"""

from uuid import UUID

from sqlalchemy import Text
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base, TimestampMixin


class Profile(Base, TimestampMixin):
    """
    System user profile.

    This table is synchronized with the Supabase auth.users.
    The id is the same as the user's id in Supabase Auth.
    """

    __tablename__ = "profiles"

    # Primary key is the same as auth.users (do not use UUIDMixin)
    id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        primary_key=True,
    )

    email: Mapped[str | None] = mapped_column(Text, nullable=True)
    full_name: Mapped[str | None] = mapped_column(Text, nullable=True)
    avatar_url: Mapped[str | None] = mapped_column(Text, nullable=True)

    # Relationships
    projects_created: Mapped[list["Project"]] = relationship(  # type: ignore  # noqa: F821
        "Project",
        back_populates="created_by",
        foreign_keys="Project.created_by_id",
    )
    project_memberships: Mapped[list["ProjectMember"]] = relationship(  # type: ignore  # noqa: F821
        "ProjectMember",
        back_populates="user",
        foreign_keys="ProjectMember.user_id",
    )

    # Zotero integration
    zotero_integration: Mapped["ZoteroIntegration | None"] = relationship(  # type: ignore  # noqa: F821
        "ZoteroIntegration",
        back_populates="user",
        uselist=False,
    )

    def __repr__(self) -> str:
        return f"<Profile {self.email}>"
