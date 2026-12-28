"""Key terms of screening: what people did with a word, and the AI runs that suggested some.

Backend-only tables (RLS on, no policy, no client privilege): a colleague's term could tell
how they read a record, so the API alone decides who sees one
(``screening_term_service.visible_terms``). ``screening_terms`` is append-only
(``refuse_append_only_change``): the newest row says how things stand. Both tables outlive
the person they name, and a term outlives the record it was added beside (``ON DELETE SET
NULL``). The protocol's own terms are derived at each read and never stored.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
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

_NO_WORD = (
    "term IS NULL AND term_key IS NULL AND criterion_id IS NULL "
    "AND criterion_text IS NULL AND side IS NULL AND element IS NULL"
)
_SHAPE = (
    "CASE "
    "WHEN kind IN ('added', 'restored') THEN term_id IS NOT NULL AND term IS NOT NULL "
    "AND term_key IS NOT NULL AND run_id IS NULL AND candidate IS NULL "
    "WHEN kind = 'used' THEN term_id IS NOT NULL AND term IS NOT NULL "
    "AND term_key IS NOT NULL AND run_id IS NOT NULL AND candidate IS NOT NULL "
    "WHEN kind = 'removed' THEN term_id IS NOT NULL AND run_id IS NULL AND candidate IS NULL "
    f"AND {_NO_WORD} "
    "WHEN kind IN ('hidden', 'shown') THEN term_id IS NULL AND term IS NOT NULL "
    "AND term_key IS NOT NULL AND run_id IS NULL AND candidate IS NULL "
    "WHEN kind IN ('dismissed', 'undismissed') THEN term_id IS NULL AND run_id IS NOT NULL "
    f"AND candidate IS NOT NULL AND {_NO_WORD} "
    "ELSE true END"
)
_TARGET = (
    "(criterion_id IS NULL OR element IS NULL) "
    "AND (criterion_id IS NULL) = (side IS NULL) "
    "AND (criterion_text IS NULL) = (criterion_id IS NULL AND element IS NULL)"
)


class ScreeningTermRun(Base, UUIDMixin):
    """One person's request for suggested key terms. Open until ``finished_at``."""

    __tablename__ = "screening_term_runs"

    project_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("public.projects.id", ondelete="CASCADE"), nullable=False
    )
    created_by: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("public.profiles.id", ondelete="SET NULL")
    )
    request_id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), nullable=False)
    # The protocol's criteria when it was asked (``ProtocolFacts.criteria_hash``).
    criteria_hash: Mapped[str] = mapped_column(Text, nullable=False)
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
    # Term, criterion as it was, reason and count each; a candidate's place is its index.
    candidates: Mapped[list[dict[str, Any]]] = mapped_column(
        JSONB, nullable=False, server_default=sql_text("'[]'")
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
            "THEN jsonb_array_length(candidates) <= 15 ELSE false END",
            name="candidates",
        ),
        # A deleted account leaves NULL, and two NULLs are not equal: neither key refuses it.
        UniqueConstraint(
            "project_id", "created_by", "request_id", name="uq_screening_term_runs_request"
        ),
        Index(
            "uq_screening_term_runs_open",
            "project_id",
            "created_by",
            unique=True,
            postgresql_where=sql_text("finished_at IS NULL"),
        ),
        Index("ix_screening_term_runs_created_by", "created_by"),
        {"schema": "public"},
    )


class ScreeningTerm(Base, UUIDMixin):
    """One thing a person did with a key term. Never updated.

    ``added``, ``restored`` and ``used`` put ``term_id`` in use; ``removed`` takes it out of
    use. ``hidden`` and ``shown`` name a word under a criterion or an element, for that person
    only; ``dismissed`` and ``undismissed`` a candidate of a run. ``assignment_id`` is the
    record it was done beside.
    """

    __tablename__ = "screening_terms"

    project_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("public.projects.id", ondelete="CASCADE"), nullable=False
    )
    person_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("public.profiles.id", ondelete="SET NULL")
    )
    kind: Mapped[str] = mapped_column(Text, nullable=False)
    term_id: Mapped[UUID | None] = mapped_column(PG_UUID(as_uuid=True))
    term: Mapped[str | None] = mapped_column(Text)
    term_key: Mapped[str | None] = mapped_column(Text)
    criterion_id: Mapped[str | None] = mapped_column(Text)
    # The criterion's words of that day, or the element's label.
    criterion_text: Mapped[str | None] = mapped_column(Text)
    side: Mapped[str | None] = mapped_column(Text)
    element: Mapped[str | None] = mapped_column(Text)
    assignment_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("public.screening_assignments.id", ondelete="SET NULL")
    )
    run_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("public.screening_term_runs.id", ondelete="CASCADE")
    )
    candidate: Mapped[int | None] = mapped_column(SmallInteger)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.clock_timestamp()
    )

    __table_args__ = (
        CheckConstraint(
            "kind IN ('added', 'restored', 'used', 'removed', 'hidden', 'shown', "
            "'dismissed', 'undismissed')",
            name="kind",
        ),
        CheckConstraint(_SHAPE, name="shape"),
        CheckConstraint(_TARGET, name="target"),
        CheckConstraint("side IN ('include', 'exclude')", name="side"),
        CheckConstraint("char_length(term) BETWEEN 2 AND 80", name="term"),
        CheckConstraint("candidate BETWEEN 0 AND 14", name="candidate"),
        Index("ix_screening_terms_project_created", "project_id", "created_at"),
        Index("ix_screening_terms_person_id", "person_id"),
        Index("ix_screening_terms_assignment_id", "assignment_id"),
        Index("ix_screening_terms_run_id", "run_id"),
        {"schema": "public"},
    )
