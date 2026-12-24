"""Duplicates between two articles of one project: verdicts, waiting pairs, checks.

Backend-only (RLS deny-all, like the screening tables). A verdict is never
updated: the current one for a pair is the latest row, ordered by a
``created_at`` that defaults to ``clock_timestamp()`` (the INSERT). Its author
is a person or a matching rule, never both.
"""

from __future__ import annotations

from datetime import datetime
from typing import get_args
from uuid import UUID

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    DateTime,
    Double,
    ForeignKey,
    Index,
    Integer,
    Text,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, UUIDMixin
from app.schemas.duplicates import (
    DuplicateBasis,
    DuplicateCheckStatus,
    DuplicateRule,
    DuplicateVerdictValue,
    MatchLabel,
)


def _in_list(column: str, values: tuple[str, ...]) -> str:
    return f"{column} IN ({', '.join(repr(v) for v in values)})"


class ArticleDuplicateVerdict(Base, UUIDMixin):
    """One ruling, by a manager or a rule: ``article_id`` is removed / judged distinct,
    ``kept_article_id`` stays."""

    __tablename__ = "article_duplicate_verdicts"

    project_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("public.projects.id", ondelete="CASCADE"), nullable=False
    )
    article_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("public.articles.id", ondelete="CASCADE"), nullable=False
    )
    kept_article_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("public.articles.id", ondelete="CASCADE"), nullable=False
    )
    verdict: Mapped[str] = mapped_column(Text, nullable=False)
    basis: Mapped[str] = mapped_column(Text, nullable=False)
    decided_by: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("public.profiles.id", ondelete="RESTRICT")
    )
    rule: Mapped[str | None] = mapped_column(Text)
    rule_version: Mapped[int | None] = mapped_column(Integer)
    score: Mapped[float | None] = mapped_column(Double)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.clock_timestamp()
    )

    # SHORT CHECK names: the "ck" convention expands them to ck_<table>_<name>.
    __table_args__ = (
        CheckConstraint(_in_list("verdict", get_args(DuplicateVerdictValue)), name="verdict"),
        CheckConstraint(_in_list("basis", get_args(DuplicateBasis)), name="basis"),
        CheckConstraint("article_id <> kept_article_id", name="not_self"),
        CheckConstraint("num_nonnulls(decided_by, rule) = 1", name="one_author"),
        CheckConstraint(
            "rule IS NULL OR (verdict = 'duplicate' AND rule_version IS NOT NULL "
            "AND score IS NOT NULL)",
            name="rule_shape",
        ),
        CheckConstraint(_in_list("rule", get_args(DuplicateRule)), name="rule_value"),
        Index("ix_article_duplicate_verdicts_project_id", "project_id"),
        Index("ix_article_duplicate_verdicts_article_id", "article_id"),
        Index("ix_article_duplicate_verdicts_kept_article_id", "kept_article_id"),
        Index("ix_article_duplicate_verdicts_decided_by", "decided_by"),
        {"schema": "public"},
    )


class ArticleDuplicatePair(Base, UUIDMixin):
    """A pair that waits for a person, stored once whichever side is the suggested keeper."""

    __tablename__ = "article_duplicate_pairs"

    project_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("public.projects.id", ondelete="CASCADE"), nullable=False
    )
    article_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("public.articles.id", ondelete="CASCADE"), nullable=False
    )
    kept_article_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("public.articles.id", ondelete="CASCADE"), nullable=False
    )
    certain: Mapped[bool] = mapped_column(Boolean, nullable=False)
    label: Mapped[str] = mapped_column(Text, nullable=False)
    score: Mapped[float] = mapped_column(Double, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.clock_timestamp()
    )

    __table_args__ = (
        CheckConstraint(_in_list("label", get_args(MatchLabel)), name="label"),
        CheckConstraint("article_id <> kept_article_id", name="not_self"),
        Index(
            "uq_article_duplicate_pairs_pair",
            "project_id",
            text("least(article_id, kept_article_id)"),
            text("greatest(article_id, kept_article_id)"),
            unique=True,
        ),
        Index("ix_article_duplicate_pairs_article_id", "article_id"),
        Index("ix_article_duplicate_pairs_kept_article_id", "kept_article_id"),
        {"schema": "public"},
    )


class ArticleDuplicateCheck(Base):
    """The state of one project's latest duplicate check."""

    __tablename__ = "article_duplicate_checks"

    project_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("public.projects.id", ondelete="CASCADE"),
        primary_key=True,
    )
    status: Mapped[str] = mapped_column(Text, nullable=False)
    requested_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    rule_version: Mapped[int | None] = mapped_column(Integer)

    __table_args__ = (
        CheckConstraint(_in_list("status", get_args(DuplicateCheckStatus)), name="status"),
        {"schema": "public"},
    )
