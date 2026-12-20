"""Related publications (spec 5.8): studies, their reports and suspected overlaps.

Backend-written (RLS: member read, no client write). ``study_reports`` is the
membership history: a reversal stamps ``removed_at``/``removed_by`` on the row and a
re-link inserts a NEW row (the partial unique indexes allow one LIVE row per article
and one LIVE primary per study), so a row is never deleted or rewritten otherwise.
``study_overlap_flags`` never feeds a count. A related publication is NOT a duplicate:
nothing here reads ``article_duplicate_verdicts``.
"""

from __future__ import annotations

from datetime import datetime
from uuid import UUID

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Text,
    UniqueConstraint,
    func,
)
from sqlalchemy import text as sql_text
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, UUIDMixin


def _project() -> Mapped[UUID]:
    return mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("public.projects.id", ondelete="CASCADE"), nullable=False
    )


def _profile(*, nullable: bool = False) -> Mapped[UUID]:
    return mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("public.profiles.id", ondelete="RESTRICT"),
        nullable=nullable,
    )


def _article() -> Mapped[UUID]:
    return mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("public.articles.id", ondelete="CASCADE"), nullable=False
    )


class Study(Base, UUIDMixin):
    """One study of the project; its reports are the rows of ``study_reports``."""

    __tablename__ = "studies"

    project_id: Mapped[UUID] = _project()
    label: Mapped[str] = mapped_column(Text, nullable=False)
    created_by: Mapped[UUID] = _profile()
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.clock_timestamp()
    )

    # SHORT CHECK names: the "ck" convention expands them to ck_<table>_<name>.
    __table_args__ = (
        CheckConstraint("char_length(btrim(label)) BETWEEN 1 AND 200", name="label_len"),
        UniqueConstraint("id", "project_id", name="uq_studies_id_project"),
        Index("ix_studies_project_id", "project_id"),
        Index("ix_studies_created_by", "created_by"),
        {"schema": "public"},
    )


class StudyReport(Base, UUIDMixin):
    """One report's membership of a study, with the justification given when it was linked."""

    __tablename__ = "study_reports"

    project_id: Mapped[UUID] = _project()
    study_id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), nullable=False)
    article_id: Mapped[UUID] = _article()
    role: Mapped[str] = mapped_column(Text, nullable=False)
    justification: Mapped[str] = mapped_column(Text, nullable=False)
    created_by: Mapped[UUID] = _profile()
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.clock_timestamp()
    )
    removed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    removed_by: Mapped[UUID | None] = _profile(nullable=True)

    __table_args__ = (
        ForeignKeyConstraint(
            ["study_id", "project_id"],
            ["public.studies.id", "public.studies.project_id"],
            ondelete="CASCADE",
            name="study_reports_study_id_fkey",
        ),
        CheckConstraint("role IN ('primary', 'secondary')", name="role"),
        CheckConstraint(
            "char_length(btrim(justification)) BETWEEN 1 AND 2000", name="justification_len"
        ),
        CheckConstraint("(removed_at IS NULL) = (removed_by IS NULL)", name="removed_pair"),
        Index(
            "uq_study_reports_live_article",
            "project_id",
            "article_id",
            unique=True,
            postgresql_where=sql_text("removed_at IS NULL"),
        ),
        Index(
            "uq_study_reports_live_primary",
            "study_id",
            unique=True,
            postgresql_where=sql_text("role = 'primary' AND removed_at IS NULL"),
        ),
        Index("ix_study_reports_project_id", "project_id"),
        Index("ix_study_reports_study_id", "study_id"),
        Index("ix_study_reports_article_id", "article_id"),
        Index("ix_study_reports_created_by", "created_by"),
        Index(
            "ix_study_reports_removed_by",
            "removed_by",
            postgresql_where=sql_text("removed_by IS NOT NULL"),
        ),
        {"schema": "public"},
    )


class StudyOverlapFlag(Base, UUIDMixin):
    """A suspected shared dataset between two reports; it never merges or counts anything."""

    __tablename__ = "study_overlap_flags"

    project_id: Mapped[UUID] = _project()
    article_a: Mapped[UUID] = _article()
    article_b: Mapped[UUID] = _article()
    reason: Mapped[str] = mapped_column(Text, nullable=False)
    status: Mapped[str] = mapped_column(Text, nullable=False, server_default="open")
    created_by: Mapped[UUID] = _profile()
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.clock_timestamp()
    )
    decided_by: Mapped[UUID | None] = _profile(nullable=True)
    decided_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    __table_args__ = (
        CheckConstraint("article_a < article_b", name="pair_order"),
        CheckConstraint("char_length(btrim(reason)) BETWEEN 1 AND 1000", name="reason_len"),
        CheckConstraint("status IN ('open', 'dismissed', 'confirmed')", name="status"),
        CheckConstraint("(decided_at IS NULL) = (decided_by IS NULL)", name="decided_pair"),
        CheckConstraint("(status = 'open') = (decided_by IS NULL)", name="decided_matches_status"),
        UniqueConstraint(
            "project_id", "article_a", "article_b", name="uq_study_overlap_flags_pair"
        ),
        Index("ix_study_overlap_flags_article_a", "article_a"),
        Index("ix_study_overlap_flags_article_b", "article_b"),
        Index("ix_study_overlap_flags_created_by", "created_by"),
        Index(
            "ix_study_overlap_flags_decided_by",
            "decided_by",
            postgresql_where=sql_text("decided_by IS NOT NULL"),
        ),
        {"schema": "public"},
    )
