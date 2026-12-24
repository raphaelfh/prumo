"""
Project Models.

Models for systematic review projects and members.
"""

from datetime import datetime
from enum import Enum as PyEnum
from typing import TYPE_CHECKING, Any
from uuid import UUID

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import BaseModel, PostgreSQLEnumType

if TYPE_CHECKING:
    from app.models.article import Article
    from app.models.user import Profile


class ReviewType(str, PyEnum):
    """
    Type of systematic review.

    Values aligned with PostgreSQL 'review_type' enum.
    """

    INTERVENTIONAL = "interventional"
    PREDICTIVE_MODEL = "predictive_model"
    DIAGNOSTIC = "diagnostic"
    PROGNOSTIC = "prognostic"
    QUALITATIVE = "qualitative"
    OTHER = "other"
    SCOPING = "scoping"


class ProjectMemberRole(str, PyEnum):
    """
    Role of the member in the project.

    Values aligned with PostgreSQL 'project_member_role' enum.
    """

    MANAGER = "manager"
    REVIEWER = "reviewer"
    VIEWER = "viewer"
    CONSENSUS = "consensus"


class Project(BaseModel):
    """
    Systematic review project.
    Contains settings, members and associated articles.
    """

    __tablename__ = "projects"

    name: Mapped[str] = mapped_column(String, nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)

    created_by_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("public.profiles.id", ondelete="RESTRICT"),
        nullable=False,
    )

    settings: Mapped[dict[str, Any]] = mapped_column(
        JSONB,
        nullable=False,
        default=lambda: {
            "managers_see_reviewers": {"extraction": False, "quality_assessment": False}
        },
    )

    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)

    # Review fields
    review_title: Mapped[str | None] = mapped_column(Text, nullable=True)
    condition_studied: Mapped[str | None] = mapped_column(String, nullable=True)
    review_rationale: Mapped[str | None] = mapped_column(Text, nullable=True)
    review_keywords: Mapped[list[str]] = mapped_column(JSONB, default=list, nullable=False)
    eligibility_criteria: Mapped[dict[str, Any]] = mapped_column(
        JSONB, default=dict, nullable=False
    )
    study_design: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict, nullable=False)
    protocol_metadata: Mapped[dict[str, Any]] = mapped_column(
        JSONB, default=dict, server_default=text("'{}'::jsonb"), nullable=False
    )
    review_context: Mapped[str | None] = mapped_column(Text, nullable=True)
    search_strategy: Mapped[str | None] = mapped_column(Text, nullable=True)

    # The review question the AI is given (rendered by ``project_ai_context``).
    # Six slots, each ``{description, inclusion[], exclusion[]}``; ``timing`` was
    # nested one level deeper until 0063 flattened it.
    #
    # NO default, deliberately. The column has no server default either, and no
    # backend code constructs a ``Project`` — rows are created by the
    # ``create_project_with_member`` RPC, which never sets this column, so every
    # row starts NULL. The declared default that used to sit here had therefore
    # never once fired, and it described a shape (six empty STRINGS) that no
    # writer produced and the reader had to tolerate anyway. Keeping an
    # unreachable default in sync with reality is a standing invitation to plan
    # against it, which is exactly what happened.
    picots_config_ai_review: Mapped[dict[str, Any] | None] = mapped_column(
        JSONB,
        nullable=True,
    )

    review_type: Mapped[str | None] = mapped_column(
        PostgreSQLEnumType("review_type"),
        default="interventional",
        nullable=True,
    )

    # Counts changes to the review protocol; bumped only by
    # ``services/project_protocol.write_project_columns`` (0088).
    protocol_revision: Mapped[int] = mapped_column(
        Integer, nullable=False, server_default=text("1")
    )

    # Relationships
    created_by: Mapped["Profile"] = relationship(
        "Profile",
        back_populates="projects_created",
        foreign_keys=[created_by_id],
    )
    members: Mapped[list["ProjectMember"]] = relationship(
        "ProjectMember",
        back_populates="project",
        cascade="all, delete-orphan",
        # Defer member deletion to the DB-level ON DELETE CASCADE. Without this,
        # an ORM session.delete(project) would DELETE member rows first, while
        # the project row still exists — tripping the min-one-manager trigger's
        # cascade carve-out (0043) and raising PM001 mid-delete. No ORM path
        # deletes a project today; this keeps the future one from bricking.
        passive_deletes=True,
    )
    articles: Mapped[list["Article"]] = relationship(
        "Article",
        back_populates="project",
        cascade="all, delete-orphan",
    )
    # Indexes defined via __table_args__
    __table_args__ = (
        # GIN indexes for JSONB fields (efficient search with @>, ?, etc.)
        Index("idx_projects_settings_gin", "settings", postgresql_using="gin"),
        Index("idx_projects_review_keywords_gin", "review_keywords", postgresql_using="gin"),
        Index(
            "idx_projects_eligibility_criteria_gin", "eligibility_criteria", postgresql_using="gin"
        ),
        Index("idx_projects_study_design_gin", "study_design", postgresql_using="gin"),
        CheckConstraint("protocol_revision >= 1", name="protocol_revision"),
        {"schema": "public"},
    )

    def __repr__(self) -> str:
        return f"<Project {self.name}>"


class ProjectMember(BaseModel):
    """
    Project member with role and permissions.

    Indexes:
    - project_id, user_id: indexed FKs
    - (project_id, user_id): unique constraint
    """

    __tablename__ = "project_members"

    project_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("public.projects.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )

    user_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("public.profiles.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )

    role: Mapped[str] = mapped_column(
        PostgreSQLEnumType("project_member_role"),
        default="reviewer",
        nullable=False,
    )

    permissions: Mapped[dict[str, Any]] = mapped_column(
        JSONB,
        default=lambda: {"can_export": False},
        nullable=False,
    )

    # Invitation fields
    invitation_email: Mapped[str | None] = mapped_column(Text, nullable=True)
    invitation_token: Mapped[str | None] = mapped_column(Text, nullable=True)
    invitation_sent_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )
    invitation_accepted_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )

    created_by_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("public.profiles.id", ondelete="SET NULL"),
        nullable=True,
    )

    # Relationships
    project: Mapped["Project"] = relationship(
        "Project",
        back_populates="members",
    )
    user: Mapped["Profile"] = relationship(
        "Profile",
        back_populates="project_memberships",
        foreign_keys=[user_id],
    )

    # Indexes defined via __table_args__
    __table_args__ = (
        # Unique constraint to avoid duplicates
        UniqueConstraint("project_id", "user_id", name="uq_project_user"),
        {"schema": "public"},
    )

    def __repr__(self) -> str:
        return f"<ProjectMember project={self.project_id} user={self.user_id}>"
