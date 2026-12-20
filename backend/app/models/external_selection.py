"""Reports chosen outside prumo (spec 5.6): one row per article, soft-removed.

Backend-written (RLS: member read, no client write). A row is never updated in
place except to remove it, or to re-select it after a removal (the unique
``(project_id, article_id)`` leaves no room for a second row).
"""

from __future__ import annotations

from datetime import date, datetime
from uuid import UUID

from sqlalchemy import (
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Index,
    Text,
    UniqueConstraint,
    func,
)
from sqlalchemy import text as sql_text
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, UUIDMixin


class ExternalSelection(Base, UUIDMixin):
    """One report a manager recorded as selected outside prumo."""

    __tablename__ = "external_selections"

    project_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("public.projects.id", ondelete="CASCADE"), nullable=False
    )
    article_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("public.articles.id", ondelete="CASCADE"), nullable=False
    )
    source: Mapped[str] = mapped_column(Text, nullable=False)
    selected_on: Mapped[date | None] = mapped_column(Date)
    note: Mapped[str | None] = mapped_column(Text)
    created_by: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("public.profiles.id", ondelete="RESTRICT"), nullable=False
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    removed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    removed_by: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("public.profiles.id", ondelete="RESTRICT")
    )

    # SHORT CHECK names: the "ck" convention expands them to ck_<table>_<name>.
    __table_args__ = (
        CheckConstraint("char_length(btrim(source)) BETWEEN 1 AND 200", name="source_len"),
        CheckConstraint("note IS NULL OR char_length(note) <= 2000", name="note_len"),
        CheckConstraint("(removed_at IS NULL) = (removed_by IS NULL)", name="removed_pair"),
        UniqueConstraint("project_id", "article_id", name="uq_external_selections_article"),
        Index("ix_external_selections_article_id", "article_id"),
        Index("ix_external_selections_created_by", "created_by"),
        Index(
            "ix_external_selections_removed_by",
            "removed_by",
            postgresql_where=sql_text("removed_by IS NOT NULL"),
        ),
        {"schema": "public"},
    )
