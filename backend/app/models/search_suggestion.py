"""AI-suggested search terms: the runs, and what people did with their candidates.

Only the API reads and writes it (RLS on, no policy, no client privilege). Both tables outlive the person they
name (``ON DELETE SET NULL``). Decisions are append-only.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    SmallInteger,
    Text,
    UniqueConstraint,
    func,
)
from sqlalchemy import text as sql_text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, UUIDMixin


class SearchSuggestionRun(Base, UUIDMixin):
    """One request for suggested terms for one concept. Open until ``finished_at``."""

    __tablename__ = "search_suggestion_runs"

    project_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("public.projects.id", ondelete="CASCADE"), nullable=False
    )
    created_by: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("public.profiles.id", ondelete="SET NULL")
    )
    request_id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), nullable=False)
    concept_id: Mapped[str] = mapped_column(Text, nullable=False)
    strategy_version: Mapped[int] = mapped_column(BigInteger, nullable=False)
    # What the page said is sent; it can only withhold the question.
    sends_question: Mapped[bool] = mapped_column(Boolean, nullable=False)
    engine: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)
    prompt: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)  # name and version
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.clock_timestamp()
    )
    deadline: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    claimed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    outcome: Mapped[str | None] = mapped_column(Text)
    error_code: Mapped[str | None] = mapped_column(Text)
    # ``{"term": ..., "count": ...}`` each; a candidate's place is its index.
    candidates: Mapped[list[dict[str, Any]]] = mapped_column(
        JSONB, nullable=False, server_default=sql_text("'[]'")
    )
    unknown_headings: Mapped[int] = mapped_column(
        Integer, nullable=False, server_default=sql_text("0")
    )
    unchecked_headings: Mapped[int] = mapped_column(
        Integer, nullable=False, server_default=sql_text("0")
    )
    # Set just before the model call: a run that has one may have sent its text.
    generation_snapshot: Mapped[dict[str, Any] | None] = mapped_column(JSONB(none_as_null=True))

    # SHORT CHECK names: the "ck" convention expands them to ck_<table>_<name>.
    __table_args__ = (
        CheckConstraint("outcome IN ('done', 'nothing', 'failed')", name="outcome"),
        CheckConstraint("(finished_at IS NULL) = (outcome IS NULL)", name="finished_shape"),
        CheckConstraint(
            "(error_code IS NOT NULL) = (outcome IS NOT DISTINCT FROM 'failed')",
            name="error_shape",
        ),
        CheckConstraint(
            "CASE WHEN jsonb_typeof(candidates) = 'array' "
            "THEN jsonb_array_length(candidates) <= 20 ELSE false END",
            name="candidates",
        ),
        CheckConstraint("char_length(concept_id) BETWEEN 1 AND 36", name="concept_id"),
        UniqueConstraint("project_id", "request_id", name="uq_search_suggestion_runs_request"),
        Index(
            "uq_search_suggestion_runs_open",
            "project_id",
            "concept_id",
            unique=True,
            postgresql_where=sql_text("finished_at IS NULL"),
        ),
        Index(
            "ix_search_suggestion_runs_concept_created",
            "project_id",
            "concept_id",
            sql_text("created_at DESC"),
        ),
        Index("ix_search_suggestion_runs_created_by", "created_by"),
        {"schema": "public"},
    )


class SearchSuggestionDecision(Base, UUIDMixin):
    """One person's verdict on one candidate of a run. Never updated."""

    __tablename__ = "search_suggestion_decisions"

    project_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("public.projects.id", ondelete="CASCADE"), nullable=False
    )
    run_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("public.search_suggestion_runs.id", ondelete="CASCADE"),
        nullable=False,
    )
    candidate: Mapped[int] = mapped_column(SmallInteger, nullable=False)
    verdict: Mapped[str] = mapped_column(Text, nullable=False)
    decided_by: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("public.profiles.id", ondelete="SET NULL")
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.clock_timestamp()
    )

    __table_args__ = (
        CheckConstraint("candidate BETWEEN 0 AND 19", name="candidate"),
        CheckConstraint("verdict IN ('accepted', 'dismissed')", name="verdict"),
        UniqueConstraint(
            "run_id", "candidate", "verdict", name="uq_search_suggestion_decisions_verdict"
        ),
        Index("ix_search_suggestion_decisions_project_id", "project_id"),
        Index("ix_search_suggestion_decisions_decided_by", "decided_by"),
        {"schema": "public"},
    )
