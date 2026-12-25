"""A query checked on PubMed, and what each source answers to a preview."""

from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field

from app.schemas.common import KnownKeysOnly
from app.schemas.search_run import QueryText, SearchSource


class PubmedQuery(KnownKeysOnly):
    """A PubMed query, as it was typed or pasted."""

    query_text: QueryText


class QueryWarning(BaseModel):
    """What prumo sees wrong in a query without asking PubMed."""

    code: Literal[
        "SHORT_WILDCARD", "UNBALANCED_QUOTES", "UNBALANCED_BRACKETS", "OPERATOR_IN_PHRASE"
    ]
    text: str | None = Field(description="The term; null for quotes and brackets.")


class SourcePreview(BaseModel):
    """What one source answers to a query; counts of different sources are never added."""

    source: SearchSource
    status: Literal["ok", "failed", "not_available"]
    count: int | None
    record_ids: list[str]
    reading: str | None
    skipped: list[str]
    warnings: list[QueryWarning]


class PubmedCheckRead(BaseModel):
    """PubMed's count and reading of a query; nothing is saved."""

    count: int
    reading: str
    skipped: list[str]
    warnings: list[QueryWarning]
    limit: int = Field(description="The most records one search run can import.")


class PubmedSearchStarted(BaseModel):
    """A saved PubMed search and the state of its import."""

    search_id: UUID
    sync_run_id: UUID | None = Field(description="Null when there is nothing to import.")
    count: int = Field(description="The records PubMed found; for a retry, those asked again.")
    import_status: Literal["pending", "failed"] | None = Field(
        description="``failed``: saved, but not queued; null without a run."
    )
