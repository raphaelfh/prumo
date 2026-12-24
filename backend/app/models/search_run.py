"""One search of one source for a project's review.

Backend-written (RLS: member read, no client write). ``article_sync_runs.search_run_id``
links an import to the search whose records it brought.
"""

from __future__ import annotations

from datetime import date, datetime
from typing import Any
from uuid import UUID

from sqlalchemy import (
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    Text,
    UniqueConstraint,
)
from sqlalchemy import text as sql_text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import BaseModel


class SearchRun(BaseModel):
    """What was searched, where, when and with which query."""

    __tablename__ = "search_runs"

    project_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("public.projects.id", ondelete="CASCADE"), nullable=False
    )
    created_by: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("public.profiles.id", ondelete="RESTRICT"), nullable=False
    )
    source: Mapped[str] = mapped_column(Text, nullable=False)
    kind: Mapped[str] = mapped_column(Text, nullable=False)
    source_label: Mapped[str | None] = mapped_column(Text)
    platform: Mapped[str | None] = mapped_column(Text)
    limits_note: Mapped[str | None] = mapped_column(Text)
    not_imported_reason: Mapped[str | None] = mapped_column(Text)
    query_text: Mapped[str | None] = mapped_column(Text)
    searched_on: Mapped[date] = mapped_column(Date, nullable=False)
    query_origin: Mapped[str] = mapped_column(Text, nullable=False)
    reported_count: Mapped[int | None] = mapped_column(Integer)
    source_detail: Mapped[dict[str, Any] | None] = mapped_column(JSONB(none_as_null=True))
    strategy_snapshot: Mapped[dict[str, Any] | None] = mapped_column(JSONB(none_as_null=True))
    found_ids: Mapped[list[str] | None] = mapped_column(JSONB(none_as_null=True))
    corrections: Mapped[list[dict[str, Any]]] = mapped_column(
        JSONB, nullable=False, default=list, server_default=sql_text("'[]'::jsonb")
    )
    withdrawn_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    withdrawn_by: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("public.profiles.id", ondelete="RESTRICT")
    )

    # SHORT CHECK names: the "ck" convention expands them to ck_<table>_<name>.
    __table_args__ = (
        CheckConstraint(
            "source IN ('pubmed','embase','central','scopus','wos','lilacs','ictrp',"
            "'clinicaltrials','other')",
            name="source",
        ),
        CheckConstraint(
            "(source = 'other' AND kind IN ('database','register')) "
            "OR (source IN ('ictrp','clinicaltrials') AND kind = 'register') "
            "OR (source NOT IN ('other','ictrp','clinicaltrials') AND kind = 'database')",
            name="kind",
        ),
        CheckConstraint("(source = 'other') = (source_label IS NOT NULL)", name="label_with_other"),
        CheckConstraint(
            "source_label IS NULL OR char_length(btrim(source_label)) BETWEEN 1 AND 200",
            name="label_len",
        ),
        CheckConstraint(
            "query_origin IN ('run_here','as_copied','changed','pasted','not_recorded')",
            name="query_origin",
        ),
        CheckConstraint(
            "query_origin NOT IN ('changed','pasted','run_here') "
            "OR char_length(btrim(coalesce(query_text, ''))) > 0",
            name="query_text",
        ),
        CheckConstraint("reported_count IS NULL OR reported_count >= 0", name="reported_count"),
        CheckConstraint("jsonb_typeof(corrections) = 'array'", name="corrections"),
        CheckConstraint("(withdrawn_at IS NULL) = (withdrawn_by IS NULL)", name="withdrawn_pair"),
        # Also the index on project_id, and what the sync runs' foreign key points to.
        UniqueConstraint("project_id", "id", name="uq_search_runs_project_id_id"),
        Index("ix_search_runs_created_by", "created_by"),
        Index(
            "ix_search_runs_withdrawn_by",
            "withdrawn_by",
            postgresql_where=sql_text("withdrawn_by IS NOT NULL"),
        ),
        {"schema": "public"},
    )
