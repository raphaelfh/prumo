"""Insert-only history of a project's protocol (migration 0105).

Backend-only table: RLS deny-all, no PostgREST path, and a trigger that refuses every
UPDATE and DELETE except the cascade of a project delete.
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
    Integer,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import ARRAY, JSONB
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, UUIDMixin


class ProtocolVersion(Base, UUIDMixin):
    """One saved state of a project's protocol. Never updated, never deleted on its own."""

    __tablename__ = "protocol_versions"

    project_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(
            "public.projects.id", ondelete="CASCADE", name="protocol_versions_project_id_fkey"
        ),
        nullable=False,
    )
    number: Mapped[int] = mapped_column(Integer, nullable=False)
    origin: Mapped[str] = mapped_column(Text, nullable=False)
    # RESTRICT, not SET NULL: SET NULL is an UPDATE, which the trigger refuses.
    author_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(
            "public.profiles.id", ondelete="RESTRICT", name="protocol_versions_author_id_fkey"
        ),
    )
    note: Mapped[str | None] = mapped_column(Text)
    # Copies, no FK: the connection may be deleted later. ``agent_name`` is untrusted text.
    agent_connection_id: Mapped[UUID | None] = mapped_column(PG_UUID(as_uuid=True))
    agent_name: Mapped[str | None] = mapped_column(Text)
    restored_from: Mapped[int | None] = mapped_column(Integer)
    protocol_revision: Mapped[int] = mapped_column(Integer, nullable=False)
    snapshot: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)
    changed_fields: Mapped[list[str]] = mapped_column(ARRAY(Text), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("clock_timestamp()")
    )

    __table_args__ = (
        UniqueConstraint("project_id", "number", name="uq_protocol_versions_project_number"),
        # SHORT names: the "ck" convention expands them to ck_protocol_versions_<name>.
        CheckConstraint("number >= 1", name="number_positive"),
        CheckConstraint(
            "origin IN ('edit', 'ai_draft', 'agent', 'restore', 'baseline', 'external')",
            name="origin",
        ),
        CheckConstraint("char_length(note) BETWEEN 1 AND 500", name="note_len"),
        CheckConstraint("(origin = 'baseline') = (number = 1)", name="baseline_first"),
        CheckConstraint(
            "(origin IN ('baseline', 'external')) = (author_id IS NULL)", name="author_shape"
        ),
        CheckConstraint(
            "((origin = 'agent') = (agent_connection_id IS NOT NULL)) "
            "AND (agent_name IS NULL OR origin = 'agent')",
            name="agent_shape",
        ),
        CheckConstraint(
            "((origin = 'restore') = (restored_from IS NOT NULL)) "
            "AND (restored_from IS NULL OR restored_from < number)",
            name="restored_shape",
        ),
        # FK index: a profile delete checks this column.
        Index("ix_protocol_versions_author_id", "author_id"),
        {"schema": "public"},
    )
