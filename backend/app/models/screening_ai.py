"""AI pre-screening: runs and their suggestions.

Backend-only tables (RLS deny-all, no PostgREST read path): a suggestion shown
to a reviewer before they decide would defeat the hidden-AI protocol, so the
API alone decides who may read one (``screening_ai_service.visible_suggestion``).
A run is mutable only through ``cancelled_at``; a suggestion is INSERT-only
(``refuse_append_only_change``, constitution §IX): "no information" is a recorded
``outcome`` (``no_abstract`` | ``failed``), never a missing row. An ``ok``
suggestion carries its generation snapshot (provider/model, prompt, sampling
parameters, token usage), as every other AI value does.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Text,
    UniqueConstraint,
    func,
)
from sqlalchemy.dialects.postgresql import ARRAY, JSONB
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, UUIDMixin

# SHORT CHECK names: the "ck" convention expands them to ck_<table>_<name>.
_SHAPE = (
    "(outcome = 'ok' AND suggestion IS NOT NULL AND criteria IS NOT NULL "
    "AND confidence IS NOT NULL AND reason IS NOT NULL AND error_code IS NULL "
    "AND generation_snapshot IS NOT NULL) "
    "OR (outcome = 'failed' AND suggestion IS NULL AND criteria IS NULL "
    "AND confidence IS NULL AND reason IS NULL AND error_code IS NOT NULL) "
    "OR (outcome = 'no_abstract' AND suggestion IS NULL AND criteria IS NULL "
    "AND confidence IS NULL AND reason IS NULL AND error_code IS NULL "
    "AND input_text IS NULL AND generation_snapshot IS NULL)"
)


class ScreeningAiRun(Base, UUIDMixin):
    """One pre-screen: the engine and prompt it ran with, frozen, and the assignments it covers."""

    __tablename__ = "screening_ai_runs"

    project_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("public.projects.id", ondelete="CASCADE"), nullable=False
    )
    created_by: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("public.profiles.id", ondelete="RESTRICT"), nullable=False
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    cancelled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # ``LlmTarget`` as pinned at start (provider, model, mode_requested, connection_id, deviation).
    engine: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)
    # ``RunPrompt``: name, version, protocol_revision, review_question, criteria, system_prompt.
    prompt: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)
    assignment_ids: Mapped[list[UUID]] = mapped_column(ARRAY(PG_UUID(as_uuid=True)), nullable=False)

    __table_args__ = (
        CheckConstraint("cardinality(assignment_ids) > 0", name="ids_nonempty"),
        Index("ix_screening_ai_runs_project_created", "project_id", "created_at"),
        Index("ix_screening_ai_runs_created_by", "created_by"),
        {"schema": "public"},
    )


class ScreeningAiSuggestion(Base, UUIDMixin):
    """The model's answer for one assignment in one run. Never updated."""

    __tablename__ = "screening_ai_suggestions"

    run_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("public.screening_ai_runs.id", ondelete="CASCADE"),
        nullable=False,
    )
    assignment_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("public.screening_assignments.id", ondelete="CASCADE"),
        nullable=False,
    )
    outcome: Mapped[str] = mapped_column(Text, nullable=False)
    suggestion: Mapped[str | None] = mapped_column(Text)
    # [{n, verdict, quote, quote_verified}]: NOT NULL exactly when outcome = 'ok'.
    # ``none_as_null``: Python None is SQL NULL (the ``shape`` CHECK), not the JSON value null.
    criteria: Mapped[list[dict[str, Any]] | None] = mapped_column(JSONB(none_as_null=True))
    confidence: Mapped[float | None] = mapped_column(Float)
    reason: Mapped[str | None] = mapped_column(Text)
    error_code: Mapped[str | None] = mapped_column(Text)
    # Title + abstract exactly as sent; NULL for no_abstract.
    input_text: Mapped[str | None] = mapped_column(Text)
    request_id: Mapped[str | None] = mapped_column(Text)
    # Constitution §IX: provider/model, prompt, sampling params, token usage of THIS call.
    generation_snapshot: Mapped[dict[str, Any] | None] = mapped_column(JSONB(none_as_null=True))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.clock_timestamp()
    )

    __table_args__ = (
        CheckConstraint("outcome IN ('ok', 'failed', 'no_abstract')", name="outcome"),
        CheckConstraint(
            "suggestion IS NULL OR suggestion IN ('include', 'exclude', 'maybe')",
            name="suggestion_value",
        ),
        CheckConstraint(
            "confidence IS NULL OR confidence BETWEEN 0 AND 1", name="confidence_range"
        ),
        CheckConstraint(_SHAPE, name="shape"),
        UniqueConstraint(
            "run_id", "assignment_id", name="uq_screening_ai_suggestions_run_assignment"
        ),
        {"schema": "public"},
    )


Index(
    "ix_screening_ai_suggestions_current",
    ScreeningAiSuggestion.assignment_id,
    ScreeningAiSuggestion.created_at.desc(),
    ScreeningAiSuggestion.id.desc(),
)
