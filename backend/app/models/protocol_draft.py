"""AI drafts of a project's protocol (migration 0106).

Backend-only tables: RLS deny-all, no PostgREST path. ``input_text`` is private to its
author and never reaches a log line or an error message.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    Text,
    false,
    text,
)
from sqlalchemy.dialects.postgresql import ARRAY, JSONB
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, UUIDMixin


class ProtocolDraft(Base, UUIDMixin):
    """One draft: open until ``outcome`` is set; a project has at most one open."""

    __tablename__ = "protocol_drafts"

    project_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(
            "public.projects.id", ondelete="CASCADE", name="protocol_drafts_project_id_fkey"
        ),
        nullable=False,
    )
    created_by: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(
            "public.profiles.id", ondelete="RESTRICT", name="protocol_drafts_created_by_fkey"
        ),
        nullable=False,
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("clock_timestamp()")
    )
    # Made by the page, one per text it sends: a repeated POST finds its draft by it.
    request_id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), nullable=False)
    source: Mapped[str] = mapped_column(Text, nullable=False)
    input_text: Mapped[str] = mapped_column(Text, nullable=False)
    engine: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)
    prompt: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)
    # Whether the run may use the deployment's key. False: only the person's or the project's.
    deployment_key: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default=false())
    # The latest protocol version number (0 for none) at the start, and again at the end.
    seen_version: Mapped[int] = mapped_column(Integer, nullable=False)
    deadline: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    claimed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    kind: Mapped[str] = mapped_column(Text, nullable=False, server_default=text("'draft'"))
    may_replace: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default=false())
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    outcome: Mapped[str | None] = mapped_column(Text)
    error_code: Mapped[str | None] = mapped_column(Text)
    filled: Mapped[list[str]] = mapped_column(
        ARRAY(Text), nullable=False, server_default=text("'{}'")
    )
    # ``{"values": {key: value}, "skipped": [{"key", "reason"}]}``. ``none_as_null``: a
    # JSON ``null`` would pass the ``trace_shape`` CHECK.
    result: Mapped[dict[str, Any] | None] = mapped_column(JSONB(none_as_null=True))
    generation_snapshot: Mapped[dict[str, Any] | None] = mapped_column(JSONB(none_as_null=True))
    # Private to the author, as the text is.
    question: Mapped[dict[str, Any] | None] = mapped_column(JSONB(none_as_null=True))
    choice: Mapped[dict[str, Any] | None] = mapped_column(JSONB(none_as_null=True))

    __table_args__ = (
        # SHORT names: the "ck" convention expands them to ck_protocol_drafts_<name>.
        CheckConstraint("source IN ('idea', 'protocol')", name="source"),
        CheckConstraint("char_length(input_text) BETWEEN 1 AND 60000", name="input_len"),
        CheckConstraint("outcome IN ('done', 'nothing', 'failed', 'asked')", name="outcome"),
        CheckConstraint("(finished_at IS NULL) = (outcome IS NULL)", name="finished_shape"),
        CheckConstraint(
            "(outcome IS NOT DISTINCT FROM 'failed') = (error_code IS NOT NULL)",
            name="error_shape",
        ),
        CheckConstraint(
            "outcome IS NULL OR outcome = 'failed' "
            "OR (outcome = 'asked' AND question IS NOT NULL) "
            "OR (outcome <> 'asked' AND result IS NOT NULL AND generation_snapshot IS NOT NULL)",
            name="trace_shape",
        ),
        CheckConstraint("kind IN ('ask', 'draft', 'suggest')", name="kind"),
        CheckConstraint("choice IS NULL OR kind = 'draft'", name="choice_shape"),
        CheckConstraint(
            "outcome IS DISTINCT FROM 'asked' OR kind IN ('ask', 'suggest')", name="ask_shape"
        ),
        Index(
            "uq_protocol_drafts_one_open",
            "project_id",
            unique=True,
            postgresql_where=text("finished_at IS NULL"),
        ),
        Index("uq_protocol_drafts_request", "project_id", "created_by", "request_id", unique=True),
        Index("ix_protocol_drafts_project_created", "project_id", "created_at"),
        # FK index: a profile delete checks this column.
        Index("ix_protocol_drafts_created_by", "created_by"),
        {"schema": "public"},
    )


class ProtocolDraftUse(Base):
    """One use of the deployment's key by a draft, for the limit per person.

    ``draft_id`` is no foreign key: the use outlives the draft and its project.
    """

    __tablename__ = "protocol_draft_uses"

    draft_id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True)
    kind: Mapped[str] = mapped_column(Text, primary_key=True, server_default=text("'draft'"))
    user_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(
            "public.profiles.id", ondelete="CASCADE", name="protocol_draft_uses_user_id_fkey"
        ),
        nullable=False,
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("clock_timestamp()")
    )

    __table_args__ = (
        CheckConstraint("kind IN ('draft', 'question')", name="kind"),
        Index("ix_protocol_draft_uses_user_created", "user_id", "kind", "created_at"),
        {"schema": "public"},
    )
