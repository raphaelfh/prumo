"""The one search strategy a project's review is building.

Backend-written (RLS: member read, no client write). ``row_version`` is what a save
compares, so two people cannot overwrite each other.
"""

from __future__ import annotations

from typing import Any
from uuid import UUID

from sqlalchemy import BigInteger, CheckConstraint, ForeignKey, Index, UniqueConstraint
from sqlalchemy import text as sql_text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import BaseModel


class SearchStrategy(BaseModel):
    """A project's strategy document and who last saved it."""

    __tablename__ = "search_strategies"

    project_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("public.projects.id", ondelete="CASCADE"), nullable=False
    )
    document: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)
    row_version: Mapped[int] = mapped_column(
        BigInteger, nullable=False, default=1, server_default=sql_text("1")
    )
    created_by: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("public.profiles.id", ondelete="RESTRICT"), nullable=False
    )
    updated_by: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("public.profiles.id", ondelete="RESTRICT"), nullable=False
    )

    # SHORT CHECK names: the "ck" convention expands them to ck_<table>_<name>.
    __table_args__ = (
        CheckConstraint("row_version >= 1", name="row_version"),
        CheckConstraint("jsonb_typeof(document) = 'object'", name="document"),
        UniqueConstraint("project_id", name="search_strategies_project_id_key"),
        Index("ix_search_strategies_created_by", "created_by"),
        Index("ix_search_strategies_updated_by", "updated_by"),
        {"schema": "public"},
    )
