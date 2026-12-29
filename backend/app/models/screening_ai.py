"""The AI in screening: consents, runs, results, who was shown which result, random checks
and what the AI decided.

Backend-only tables (RLS deny-all, no PostgREST read path): a result shown to a
person before their team's choice allows it would defeat blind screening, so the
API alone decides who may read one (``screening_ai_results.may_see``).
A consent changes once, when it ends; a run only through ``cancelled_at``; a random check when
it ends, when its result is accepted and when it stops deciding; a drawn record when the check
ends and when the AI is done with it. Results, views and the decisions of the AI are INSERT-only
(``refuse_append_only_change``, constitution §IX): "no information" is a recorded ``outcome``, never a missing row. A scored result
carries its generation snapshot (provider/model, prompt, sampling parameters,
token usage), as every other AI value does.

``ok`` rows are the old pre-screen's (``suggestion``, ``confidence``); the AI match
stores ``read`` rows (``side``, ``match``, ``input_hash``).
"""

from __future__ import annotations

from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    DateTime,
    Float,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    SmallInteger,
    Text,
    UniqueConstraint,
    false,
    func,
)
from sqlalchemy import text as sql_text
from sqlalchemy.dialects.postgresql import ARRAY, JSONB
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, UUIDMixin

# SHORT CHECK names: the "ck" convention expands them to ck_<table>_<name>.
_PHASE = "phase IN ('title_abstract', 'full_text')"
_OUTCOMES = "outcome IN ('ok', 'read', 'failed', 'no_abstract', 'no_pdf', 'unreadable', 'too_long')"
_NO_RESULT = (
    "suggestion IS NULL AND criteria IS NULL AND confidence IS NULL AND reason IS NULL "
    "AND side IS NULL AND match IS NULL"
)
_SHAPE = (
    "(outcome = 'ok' AND suggestion IS NOT NULL AND criteria IS NOT NULL "
    "AND confidence IS NOT NULL AND reason IS NOT NULL AND error_code IS NULL "
    "AND generation_snapshot IS NOT NULL "
    "AND side IS NULL AND match IS NULL AND input_hash IS NULL) "
    "OR (outcome = 'read' AND criteria IS NOT NULL AND reason IS NOT NULL "
    "AND side IS NOT NULL AND match IS NOT NULL AND input_hash IS NOT NULL "
    "AND generation_snapshot IS NOT NULL "
    "AND suggestion IS NULL AND confidence IS NULL AND error_code IS NULL) "
    f"OR (outcome = 'failed' AND {_NO_RESULT} AND error_code IS NOT NULL) "
    "OR (outcome IN ('no_abstract', 'no_pdf', 'unreadable', 'too_long') "
    f"AND {_NO_RESULT} AND error_code IS NULL "
    "AND input_text IS NULL AND generation_snapshot IS NULL)"
)
# What each end of a random check stores. A CHECK passes on NULL, so every column is named.
_CHECK_RESULT = (
    "(ended_how IS NULL AND num_nonnulls(answered, kept, left_review, dropped, placed_before, "
    "seen_before) = 0) "
    "OR (ended_how IS NOT NULL AND num_nulls(answered, kept, left_review) = 0 "
    "AND 0 <= kept AND kept <= answered AND left_review >= 0 AND ("
    "(ended_how = 'given_up' AND num_nonnulls(dropped, placed_before, seen_before) = 0) "
    "OR (num_nulls(dropped, placed_before, seen_before) = 0 "
    "AND dropped BETWEEN 0 AND kept AND placed_before BETWEEN 0 AND answered "
    "AND seen_before BETWEEN 0 AND answered "
    "AND ((ended_how = 'finished' AND kept = 10) OR (ended_how = 'too_few' AND kept < 10)))))"
)


class ScreeningAiConsent(Base, UUIDMixin):
    """A manager let the AI read one phase: with which engine, on whose key, how many records."""

    __tablename__ = "screening_ai_consents"

    project_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("public.projects.id", ondelete="CASCADE"), nullable=False
    )
    phase: Mapped[str] = mapped_column(Text, nullable=False)
    created_by: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("public.profiles.id", ondelete="RESTRICT"), nullable=False
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.clock_timestamp()
    )
    # ``LlmTarget`` as pinned when the manager consented.
    engine: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)
    key_owner: Mapped[str] = mapped_column(Text, nullable=False)
    # ``screening_ai_checks.reading_identity``: the engine and what it is asked.
    identity: Mapped[str] = mapped_column(Text, nullable=False)
    # How many records may be sent in all, failed ones too.
    record_limit: Mapped[int] = mapped_column(Integer, nullable=False)
    ended_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    ended_why: Mapped[str | None] = mapped_column(Text)

    __table_args__ = (
        CheckConstraint(_PHASE, name="phase"),
        CheckConstraint("key_owner IN ('user', 'project')", name="key_owner"),
        CheckConstraint("record_limit > 0", name="record_limit"),
        CheckConstraint(
            "ended_why IN ('turned_off', 'not_manager', 'key_lost', 'replaced')", name="ended_why"
        ),
        CheckConstraint("(ended_at IS NULL) = (ended_why IS NULL)", name="ended_together"),
        Index(
            "uq_screening_ai_consents_open",
            "project_id",
            "phase",
            unique=True,
            postgresql_where=sql_text("ended_at IS NULL"),
        ),
        Index("ix_screening_ai_consents_created_by", "created_by"),
        {"schema": "public"},
    )


Index(
    "ix_screening_ai_consents_newest",
    ScreeningAiConsent.project_id,
    ScreeningAiConsent.phase,
    ScreeningAiConsent.created_at.desc(),
    ScreeningAiConsent.id.desc(),
)


class ScreeningAiRun(Base, UUIDMixin):
    """One run: the engine and prompt it ran with, frozen, and the assignments it covers.
    ``identity`` and ``consent_id`` are null on the runs of the old pre-screen only."""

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
    phase: Mapped[str] = mapped_column(Text, nullable=False, server_default="title_abstract")
    identity: Mapped[str | None] = mapped_column(Text)
    consent_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        # Deferred NO ACTION: a project delete takes both tables in an order of its own.
        ForeignKey(
            "public.screening_ai_consents.id",
            name="fk_screening_ai_runs_consent_id",
            deferrable=True,
            initially="DEFERRED",
        ),
    )

    __table_args__ = (
        CheckConstraint(_PHASE, name="phase"),
        CheckConstraint("(consent_id IS NULL) = (identity IS NULL)", name="consented"),
        Index(
            "ix_screening_ai_runs_consent_id",
            "consent_id",
            postgresql_where=sql_text("consent_id IS NOT NULL"),
        ),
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
    # ``CheckedFinding`` rows (by criterion ``id``) when outcome = 'read'; in 'ok' rows
    # [{n, verdict, quote, quote_verified}]; else NULL.
    # ``none_as_null``: Python None is SQL NULL (the ``shape`` CHECK), not the JSON value null.
    criteria: Mapped[list[dict[str, Any]] | None] = mapped_column(JSONB(none_as_null=True))
    confidence: Mapped[float | None] = mapped_column(Float)
    reason: Mapped[str | None] = mapped_column(Text)
    error_code: Mapped[str | None] = mapped_column(Text)
    # The side the model named; served under "AI first" only.
    side: Mapped[str | None] = mapped_column(Text)
    match: Mapped[int | None] = mapped_column(SmallInteger)
    # ``screening_ai_checks.input_hash`` of the record; NULL in the old pre-screen's rows.
    input_hash: Mapped[str | None] = mapped_column(Text)
    # The record's text exactly as sent; NULL when nothing was sent.
    input_text: Mapped[str | None] = mapped_column(Text)
    request_id: Mapped[str | None] = mapped_column(Text)
    # Constitution §IX: provider/model, prompt, sampling params, token usage of THIS call.
    generation_snapshot: Mapped[dict[str, Any] | None] = mapped_column(JSONB(none_as_null=True))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.clock_timestamp()
    )

    __table_args__ = (
        CheckConstraint(_OUTCOMES, name="outcome"),
        CheckConstraint(
            "suggestion IS NULL OR suggestion IN ('include', 'exclude', 'maybe')",
            name="suggestion_value",
        ),
        CheckConstraint(
            "confidence IS NULL OR confidence BETWEEN 0 AND 1", name="confidence_range"
        ),
        CheckConstraint("side IN ('include', 'exclude', 'unsure')", name="side_value"),
        CheckConstraint("match BETWEEN 0 AND 100", name="match_range"),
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


class ScreeningAiView(Base, UUIDMixin):
    """What the AI showed to one person, and when first. Never updated."""

    __tablename__ = "screening_ai_views"

    assignment_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("public.screening_assignments.id", ondelete="CASCADE"),
        nullable=False,
    )
    person_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("public.profiles.id", ondelete="RESTRICT"), nullable=False
    )
    suggestion_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("public.screening_ai_suggestions.id", ondelete="CASCADE"),
        nullable=False,
    )
    # ``earlier``: copied by 0121 from an answer given beside an old suggestion. ``order``: the
    # match gave the record its place in the person's list; nothing of it was shown.
    # ``suggestion``: the findings came with the side the AI suggests.
    what: Mapped[str] = mapped_column(Text, nullable=False)
    # The person asked for it before answering.
    show_now: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default=false())
    first_seen_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.clock_timestamp()
    )

    __table_args__ = (
        CheckConstraint(
            "what IN ('match', 'findings', 'second_look', 'earlier', 'order', 'suggestion')",
            name="what",
        ),
        UniqueConstraint(
            "suggestion_id", "person_id", "what", name="uq_screening_ai_views_person_result_what"
        ),
        Index("ix_screening_ai_views_assignment_id", "assignment_id"),
        Index("ix_screening_ai_views_person_id", "person_id"),
        {"schema": "public"},
    )


class ScreeningAiCheck(Base, UUIDMixin):
    """One random check: people answer records drawn at random with the AI hidden, and its end
    counts how many of those they kept the AI would have dropped."""

    __tablename__ = "screening_ai_checks"

    project_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("public.projects.id", ondelete="CASCADE"), nullable=False
    )
    phase: Mapped[str] = mapped_column(Text, nullable=False, server_default="title_abstract")
    # 1, 2, 3 in the project: each new check makes it likelier that one looks good by chance.
    number: Mapped[int] = mapped_column(Integer, nullable=False)
    # ``screening_ai_checks.reading_identity`` at the start: another one pauses the check.
    identity: Mapped[str] = mapped_column(Text, nullable=False)
    # How many people answered each record under the choice in force at the start.
    needed: Mapped[int] = mapped_column(SmallInteger, nullable=False)
    # How many records were drawn: a deleted article takes its row along.
    drawn: Mapped[int] = mapped_column(Integer, nullable=False)
    started_by: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("public.profiles.id", ondelete="RESTRICT"), nullable=False
    )
    started_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.clock_timestamp()
    )
    ended_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    ended_by: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("public.profiles.id", ondelete="RESTRICT")
    )
    ended_how: Mapped[str | None] = mapped_column(Text)
    # Written once, at the end, over the unbroken run from position 1. A check that was given
    # up holds the first three: what the AI would have dropped is not told of it.
    answered: Mapped[int | None] = mapped_column(Integer)
    kept: Mapped[int | None] = mapped_column(Integer)
    left_review: Mapped[int | None] = mapped_column(Integer)
    dropped: Mapped[int | None] = mapped_column(Integer)
    placed_before: Mapped[int | None] = mapped_column(Integer)
    seen_before: Mapped[int | None] = mapped_column(Integer)
    # Empty until a manager lets the AI decide on the strength of this result.
    accepted_by: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("public.profiles.id", ondelete="RESTRICT")
    )
    accepted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # The AI decides nothing more on the strength of this check: another choice, or a take-back.
    stopped_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    stopped_why: Mapped[str | None] = mapped_column(Text)

    __table_args__ = (
        CheckConstraint("phase = 'title_abstract'", name="phase"),
        CheckConstraint("number > 0", name="number"),
        CheckConstraint("needed IN (1, 2)", name="needed"),
        CheckConstraint("drawn > 0", name="drawn"),
        CheckConstraint("ended_how IN ('finished', 'given_up', 'too_few')", name="ended_how"),
        CheckConstraint(
            "(ended_at IS NULL) = (ended_how IS NULL) AND (ended_at IS NULL) = (ended_by IS NULL)",
            name="ended_together",
        ),
        CheckConstraint(_CHECK_RESULT, name="result"),
        CheckConstraint(
            "(accepted_at IS NULL) = (accepted_by IS NULL) "
            "AND (accepted_at IS NULL OR ended_how IS NOT DISTINCT FROM 'finished')",
            name="accepted",
        ),
        CheckConstraint(
            "(stopped_at IS NULL) = (stopped_why IS NULL) "
            "AND (stopped_at IS NULL OR accepted_at IS NOT NULL)",
            name="stopped",
        ),
        CheckConstraint("stopped_why IN ('choice', 'taken_back')", name="stopped_why"),
        Index(
            "uq_screening_ai_checks_open",
            "project_id",
            unique=True,
            postgresql_where=sql_text("ended_at IS NULL"),
        ),
        UniqueConstraint("project_id", "number", name="uq_screening_ai_checks_number"),
        Index("ix_screening_ai_checks_started_by", "started_by"),
        Index("ix_screening_ai_checks_ended_by", "ended_by"),
        Index("ix_screening_ai_checks_accepted_by", "accepted_by"),
        {"schema": "public"},
    )


class ScreeningAiCheckRecord(Base, UUIDMixin):
    """One drawn record: its place in the order, stored before the first answer, and the reading
    the check judges it by. The people's outcome is written once, at the end; what became of the
    record once the result was accepted, once too."""

    __tablename__ = "screening_ai_check_records"

    check_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("public.screening_ai_checks.id", ondelete="CASCADE"),
        nullable=False,
    )
    position: Mapped[int] = mapped_column(Integer, nullable=False)
    assignment_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("public.screening_assignments.id", ondelete="CASCADE"),
        nullable=False,
    )
    # NULL when the reading failed: the AI leaves such a record to a person.
    suggestion_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        # Deferred NO ACTION: a delete takes the reading and this row in an order of its own.
        ForeignKey(
            "public.screening_ai_suggestions.id",
            name="fk_screening_ai_check_records_suggestion_id",
            deferrable=True,
            initially="DEFERRED",
        ),
    )
    person_outcome: Mapped[str | None] = mapped_column(Text)
    would_drop: Mapped[bool | None] = mapped_column(Boolean)
    # When the AI was done with the record, and why it made no decision here; no reason: it made
    # one (``ScreeningAiDecision``). ``decided``: one made after another check stands.
    handled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    left_because: Mapped[str | None] = mapped_column(Text)

    __table_args__ = (
        CheckConstraint("position > 0", name="position"),
        CheckConstraint("person_outcome IN ('include', 'exclude', 'maybe')", name="person_outcome"),
        CheckConstraint("(person_outcome IS NULL) = (would_drop IS NULL)", name="judged"),
        CheckConstraint(
            "left_because IN ('rule', 'answered', 'seen', 'text', 'selected', 'duplicate', "
            "'work', 'gone', 'decided')",
            name="left_because",
        ),
        CheckConstraint("left_because IS NULL OR handled_at IS NOT NULL", name="left_is_handled"),
        UniqueConstraint("check_id", "position", name="uq_screening_ai_check_records_position"),
        UniqueConstraint(
            "check_id", "assignment_id", name="uq_screening_ai_check_records_assignment"
        ),
        Index("ix_screening_ai_check_records_assignment_id", "assignment_id"),
        Index("ix_screening_ai_check_records_suggestion_id", "suggestion_id"),
        {"schema": "public"},
    )


class ScreeningAiDecision(Base, UUIDMixin):
    """What the AI decided about a record on the strength of an accepted check, or, as
    ``withdrawn``, that a person took such a decision back. Never updated."""

    __tablename__ = "screening_ai_decisions"

    check_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("public.screening_ai_checks.id", ondelete="CASCADE"),
        nullable=False,
    )
    assignment_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("public.screening_assignments.id", ondelete="CASCADE"),
        nullable=False,
    )
    suggestion_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        # Deferred NO ACTION: a delete takes the reading and this row in an order of its own.
        ForeignKey(
            "public.screening_ai_suggestions.id",
            name="fk_screening_ai_decisions_suggestion_id",
            deferrable=True,
            initially="DEFERRED",
        ),
        nullable=False,
    )
    decision: Mapped[str] = mapped_column(Text, nullable=False)
    # Of an exclusion: the criterion that speaks against the record and the words found for it.
    criterion: Mapped[str | None] = mapped_column(Text)
    quote: Mapped[str | None] = mapped_column(Text)
    withdraws_id: Mapped[UUID | None] = mapped_column(PG_UUID(as_uuid=True))
    withdrawn_by: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("public.profiles.id", ondelete="RESTRICT")
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.clock_timestamp()
    )

    __table_args__ = (
        CheckConstraint("decision IN ('include', 'exclude', 'withdrawn')", name="decision"),
        CheckConstraint(
            "(decision = 'exclude') = (criterion IS NOT NULL) "
            "AND (decision = 'exclude') = (quote IS NOT NULL)",
            name="exclude_has_grounds",
        ),
        CheckConstraint(
            "(decision = 'withdrawn') = (withdraws_id IS NOT NULL) "
            "AND (decision = 'withdrawn') = (withdrawn_by IS NOT NULL)",
            name="withdrawn_names_one",
        ),
        UniqueConstraint("assignment_id", "check_id", "id", name="uq_screening_ai_decisions_place"),
        ForeignKeyConstraint(
            ["assignment_id", "check_id", "withdraws_id"],
            [
                "public.screening_ai_decisions.assignment_id",
                "public.screening_ai_decisions.check_id",
                "public.screening_ai_decisions.id",
            ],
            name="fk_screening_ai_decisions_withdraws_match",
        ),
        Index(
            "uq_screening_ai_decisions_check_record",
            "check_id",
            "assignment_id",
            unique=True,
            postgresql_where=sql_text("decision <> 'withdrawn'"),
        ),
        Index(
            "uq_screening_ai_decisions_withdraws",
            "withdraws_id",
            unique=True,
            postgresql_where=sql_text("withdraws_id IS NOT NULL"),
        ),
        Index(
            "ix_screening_ai_decisions_withdrawn_by",
            "withdrawn_by",
            postgresql_where=sql_text("withdrawn_by IS NOT NULL"),
        ),
        Index("ix_screening_ai_decisions_check_id", "check_id"),
        Index("ix_screening_ai_decisions_suggestion_id", "suggestion_id"),
        {"schema": "public"},
    )
