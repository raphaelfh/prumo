"""Screening: assignments, reviewer decisions, arbitrations, who decides.

Backend-only tables (RLS deny-all, no PostgREST read path): blind review needs
the API to decide what each reviewer sees. Decisions, arbitrations and policies
are append-only; the current one is the latest row per coordinate, ordered by a
``created_at`` that defaults to ``clock_timestamp()`` (the INSERT), not ``now()``
(the transaction start, which a writer waiting on the assignment lock predates).
"""

from __future__ import annotations

from datetime import datetime
from typing import Final
from uuid import UUID

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Text,
    UniqueConstraint,
    false,
    func,
)
from sqlalchemy import text as sql_text
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, UUIDMixin

# ``Final`` keeps the literal type, so the constants satisfy ``ScreeningPhase``.
TITLE_ABSTRACT: Final = "title_abstract"
FULL_TEXT: Final = "full_text"

# SHORT CHECK names: the "ck" convention expands them to ck_<table>_<name>.
_RULING_CHECK = "decision IN ('include', 'exclude', 'maybe', 'not_retrieved')"
# A reviewer may also take an answer back; an arbitrator may not.
_DECISION_CHECK = "decision IN ('include', 'exclude', 'maybe', 'not_retrieved', 'withdrawn')"
_REASON_CHECK = "exclusion_reason IS NULL OR decision = 'exclude'"
_AI_FLAG_CHECK = "ai_visible_at_decision = (ai_suggestion_id IS NOT NULL)"


class ScreeningAssignment(Base, UUIDMixin):
    """One article in one screening phase of its project. The database triggers
    ``enter_title_abstract`` and ``enter_full_text`` create it: never insert one."""

    __tablename__ = "screening_assignments"

    project_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("public.projects.id", ondelete="CASCADE"), nullable=False
    )
    article_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("public.articles.id", ondelete="CASCADE"), nullable=False
    )
    phase: Mapped[str] = mapped_column(
        Text, nullable=False, default=TITLE_ABSTRACT, server_default=TITLE_ABSTRACT
    )
    enrolled_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    enrolled_by: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("public.profiles.id", ondelete="SET NULL")
    )

    __table_args__ = (
        CheckConstraint("phase IN ('title_abstract', 'full_text')", name="phase"),
        UniqueConstraint(
            "project_id", "article_id", "phase", name="uq_screening_assignments_article_phase"
        ),
        Index("ix_screening_assignments_article_id", "article_id"),
        Index(
            "ix_screening_assignments_enrolled_by",
            "enrolled_by",
            postgresql_where=sql_text("enrolled_by IS NOT NULL"),
        ),
        {"schema": "public"},
    )


class ScreeningDecision(Base, UUIDMixin):
    """One reviewer's decision on one assignment. Never updated."""

    __tablename__ = "screening_decisions"

    assignment_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("public.screening_assignments.id", ondelete="CASCADE"),
        nullable=False,
    )
    reviewer_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("public.profiles.id", ondelete="RESTRICT"), nullable=False
    )
    decision: Mapped[str] = mapped_column(Text, nullable=False)
    exclusion_reason: Mapped[str | None] = mapped_column(Text)
    rationale: Mapped[str | None] = mapped_column(Text)
    # Set on a ``withdrawn`` row only: the decision of this assignment it takes back.
    withdraws_id: Mapped[UUID | None] = mapped_column(PG_UUID(as_uuid=True))
    # Which AI suggestion was on screen when this was recorded; the flag is derived,
    # never client-supplied (screening_ai_service.visible_suggestion).
    ai_suggestion_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(
            "public.screening_ai_suggestions.id", name="fk_screening_decisions_ai_suggestion_id"
        ),
    )
    ai_visible_at_decision: Mapped[bool] = mapped_column(
        Boolean, nullable=False, server_default=false()
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.clock_timestamp()
    )

    __table_args__ = (
        CheckConstraint(_DECISION_CHECK, name="decision"),
        CheckConstraint(_REASON_CHECK, name="reason_on_exclude"),
        CheckConstraint(_AI_FLAG_CHECK, name="ai_flag"),
        CheckConstraint(
            "(decision = 'withdrawn') = (withdraws_id IS NOT NULL)", name="withdrawn_names_one"
        ),
        # Target of the composite FKs: a selection or withdrawal stays in its assignment.
        UniqueConstraint("assignment_id", "id", name="uq_screening_decisions_assignment_id_id"),
        ForeignKeyConstraint(
            ["assignment_id", "withdraws_id"],
            ["public.screening_decisions.assignment_id", "public.screening_decisions.id"],
            name="fk_screening_decisions_withdraws_match",
            # Deferred NO ACTION, as the arbitrations' selection below.
            deferrable=True,
            initially="DEFERRED",
        ),
        # One withdrawal per decision; it also leads the FK above.
        Index(
            "uq_screening_decisions_withdraws",
            "assignment_id",
            "withdraws_id",
            unique=True,
            postgresql_where=sql_text("withdraws_id IS NOT NULL"),
        ),
        Index("ix_screening_decisions_reviewer_id", "reviewer_id"),
        Index(
            "ix_screening_decisions_ai_suggestion",
            "ai_suggestion_id",
            postgresql_where=sql_text("ai_suggestion_id IS NOT NULL"),
        ),
        {"schema": "public"},
    )


Index(
    "ix_screening_decisions_current",
    ScreeningDecision.assignment_id,
    ScreeningDecision.reviewer_id,
    ScreeningDecision.created_at.desc(),
    ScreeningDecision.id.desc(),
)


class ScreeningArbitration(Base, UUIDMixin):
    """One arbitrator's ruling on one assignment. Never updated."""

    __tablename__ = "screening_arbitrations"

    assignment_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("public.screening_assignments.id", ondelete="CASCADE"),
        nullable=False,
    )
    decision: Mapped[str] = mapped_column(Text, nullable=False)
    exclusion_reason: Mapped[str | None] = mapped_column(Text)
    selected_decision_id: Mapped[UUID | None] = mapped_column(PG_UUID(as_uuid=True))
    rationale: Mapped[str | None] = mapped_column(Text)
    decided_by: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("public.profiles.id", ondelete="RESTRICT"), nullable=False
    )
    ai_suggestion_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(
            "public.screening_ai_suggestions.id", name="fk_screening_arbitrations_ai_suggestion_id"
        ),
    )
    ai_visible_at_decision: Mapped[bool] = mapped_column(
        Boolean, nullable=False, server_default=false()
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.clock_timestamp()
    )

    __table_args__ = (
        CheckConstraint(_RULING_CHECK, name="decision"),
        CheckConstraint(_REASON_CHECK, name="reason_on_exclude"),
        CheckConstraint(_AI_FLAG_CHECK, name="ai_flag"),
        ForeignKeyConstraint(
            ["assignment_id", "selected_decision_id"],
            ["public.screening_decisions.assignment_id", "public.screening_decisions.id"],
            name="fk_screening_arbitrations_selected_decision_match",
            # Never SET NULL: a composite SET NULL would null the NOT NULL
            # assignment_id too (the 0024 bug). Deferred NO ACTION lets the
            # assignment cascade remove decision and ruling in one statement.
            deferrable=True,
            initially="DEFERRED",
        ),
        Index(
            "ix_screening_arbitrations_selected_decision",
            "assignment_id",
            "selected_decision_id",
            postgresql_where=sql_text("selected_decision_id IS NOT NULL"),
        ),
        Index("ix_screening_arbitrations_decided_by", "decided_by"),
        Index(
            "ix_screening_arbitrations_ai_suggestion",
            "ai_suggestion_id",
            postgresql_where=sql_text("ai_suggestion_id IS NOT NULL"),
        ),
        {"schema": "public"},
    )


Index(
    "ix_screening_arbitrations_current",
    ScreeningArbitration.assignment_id,
    ScreeningArbitration.created_at.desc(),
    ScreeningArbitration.id.desc(),
)


class ScreeningPolicy(Base, UUIDMixin):
    """One choice of who decides in one phase of a project. Never updated."""

    __tablename__ = "screening_policies"

    project_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("public.projects.id", ondelete="CASCADE"), nullable=False
    )
    phase: Mapped[str] = mapped_column(Text, nullable=False)
    decides: Mapped[str] = mapped_column(Text, nullable=False)
    set_by: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("public.profiles.id", ondelete="SET NULL")
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.clock_timestamp()
    )

    __table_args__ = (
        CheckConstraint("phase IN ('title_abstract', 'full_text')", name="phase"),
        CheckConstraint("decides IN ('one_person', 'two_people', 'none')", name="decides"),
        CheckConstraint("decides <> 'none' OR phase = 'full_text'", name="none_is_full_text"),
        Index(
            "ix_screening_policies_set_by",
            "set_by",
            postgresql_where=sql_text("set_by IS NOT NULL"),
        ),
        {"schema": "public"},
    )


Index(
    "ix_screening_policies_current",
    ScreeningPolicy.project_id,
    ScreeningPolicy.phase,
    ScreeningPolicy.created_at.desc(),
    ScreeningPolicy.id.desc(),
)
