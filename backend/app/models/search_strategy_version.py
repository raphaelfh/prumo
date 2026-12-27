"""Insert-only copies of the search strategy saved to the protocol (migration 0116).

Backend-only table: RLS deny-all, no PostgREST path, and a trigger that refuses every
UPDATE and DELETE except the cascade of a project delete.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy import BigInteger, CheckConstraint, DateTime, ForeignKey, Index, Text, text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, UUIDMixin


class SearchStrategyVersion(Base, UUIDMixin):
    """A strategy as it was saved to the protocol. Never updated, never deleted on its own."""

    __tablename__ = "search_strategy_versions"

    project_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(
            "public.projects.id",
            ondelete="CASCADE",
            name="search_strategy_versions_project_id_fkey",
        ),
        nullable=False,
    )
    # The ``search_strategies.row_version`` this copy was taken from.
    strategy_version: Mapped[int] = mapped_column(BigInteger, nullable=False)
    document: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)
    # The query as printed then; a later renderer may print the document differently.
    query_text: Mapped[str] = mapped_column(Text, nullable=False)
    created_by: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(
            "public.profiles.id",
            ondelete="RESTRICT",
            name="search_strategy_versions_created_by_fkey",
        ),
        nullable=False,
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("clock_timestamp()")
    )

    # SHORT CHECK names: the "ck" convention expands them to ck_<table>_<name>.
    __table_args__ = (
        CheckConstraint("strategy_version >= 1", name="strategy_version"),
        CheckConstraint("jsonb_typeof(document) = 'object'", name="document"),
        CheckConstraint(r"query_text ~ '\S'", name="query_text"),
        Index("ix_search_strategy_versions_project_created", "project_id", "created_at"),
        # FK index: a profile delete checks this column.
        Index("ix_search_strategy_versions_created_by", "created_by"),
        {"schema": "public"},
    )
