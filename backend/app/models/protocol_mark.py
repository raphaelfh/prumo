"""Insert-only marks on a project's protocol (migration 0113).

Backend-only table: RLS deny-all, no PostgREST path, and a trigger that refuses every
UPDATE and DELETE except the cascade of a project delete.
"""

from __future__ import annotations

from datetime import datetime
from uuid import UUID

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, UUIDMixin


class ProtocolMark(Base, UUIDMixin):
    """A protocol version marked final, amended or withdrawn. Never updated, never deleted
    on its own."""

    __tablename__ = "protocol_marks"

    project_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("public.projects.id", ondelete="CASCADE", name="protocol_marks_project_id_fkey"),
        nullable=False,
    )
    # Counts every mark of the project: "the last mark the person saw".
    number: Mapped[int] = mapped_column(Integer, nullable=False)
    kind: Mapped[str] = mapped_column(Text, nullable=False)
    # A version number of this project; for ``withdrawn``, that of the mark taken back.
    version: Mapped[int] = mapped_column(Integer, nullable=False)
    reason: Mapped[str | None] = mapped_column(Text)
    author_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("public.profiles.id", ondelete="RESTRICT", name="protocol_marks_author_id_fkey"),
        nullable=False,
    )
    # Both stored as they were when the mark was made, not derived.
    screening_begun: Mapped[bool] = mapped_column(Boolean, nullable=False)
    open_fields: Mapped[list[str]] = mapped_column(ARRAY(Text), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("clock_timestamp()")
    )

    __table_args__ = (
        ForeignKeyConstraint(
            ["project_id", "version"],
            ["public.protocol_versions.project_id", "public.protocol_versions.number"],
            ondelete="CASCADE",
            name="protocol_marks_version_fkey",
        ),
        UniqueConstraint("project_id", "number", name="uq_protocol_marks_project_number"),
        # SHORT names: the "ck" convention expands them to ck_protocol_marks_<name>.
        CheckConstraint("kind IN ('final', 'amendment', 'withdrawn')", name="kind"),
        CheckConstraint("number >= 1", name="number_positive"),
        CheckConstraint("number <> 1 OR kind = 'final'", name="first_final"),
        CheckConstraint("reason IS NULL OR kind = 'amendment'", name="reason_kind"),
        CheckConstraint("char_length(reason) BETWEEN 1 AND 2000", name="reason_len"),
        CheckConstraint(
            "kind <> 'withdrawn' OR (cardinality(open_fields) = 0 AND NOT screening_begun)",
            name="withdrawn_shape",
        ),
        # FK index: a profile delete checks this column.
        Index("ix_protocol_marks_author_id", "author_id"),
        {"schema": "public"},
    )
