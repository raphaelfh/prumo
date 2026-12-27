"""A query checked on PubMed, ten of its records, a preview of each source, and a search started."""

from datetime import UTC, date, datetime, timedelta
from typing import Annotated, Literal
from uuid import UUID

from pydantic import AfterValidator, BaseModel, Field

from app.schemas.common import KnownKeysOnly
from app.schemas.search_run import QueryText, SearchedOn, SearchSource
from app.utils.opaque_cursor import INT4_MAX


class PubmedQuery(KnownKeysOnly):
    """A PubMed query, as it was typed or pasted."""

    query_text: QueryText


def _not_before_yesterday(value: date) -> date:
    # The other side of ``SearchedOn``: it is today somewhere, or it is not the day of a run.
    if value < datetime.now(UTC).date() - timedelta(days=1):
        raise ValueError("searched_on is not today")
    return value


#: The day of a run, where the person runs it.
RunDay = Annotated[SearchedOn, AfterValidator(_not_before_yesterday)]


class PubmedRunQuery(PubmedQuery):
    """A PubMed query to run now, and the day it is where the person runs it."""

    searched_on: RunDay | None = Field(
        default=None,
        description="The person's own date, at most a day from the UTC date; the UTC date without it.",
    )
    strategy_version: int | None = Field(
        default=None,
        ge=1,
        le=INT4_MAX,
        description="The version of the strategy this query is the text of, saved or frozen "
        "for the protocol.",
    )


class PubmedRecordsQuery(PubmedQuery):
    """A PubMed query and the ten of its records to read."""

    order: Literal["best", "random"] = Field(
        description="PubMed's relevance, or one random order that is fixed for each query."
    )
    page: int = Field(ge=0, le=99, description="Which ten of that order; 0 is the first.")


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


class PubmedRecord(BaseModel):
    """One record as PubMed holds it."""

    pmid: str
    title: str
    journal: str | None
    year: int | None
    abstract: str | None
    mesh: list[str]
    doi: str | None


class PubmedRecordsRead(BaseModel):
    """At most ten records of a query, in the order asked; nothing is saved to the project."""

    count: int = Field(description="Every record PubMed has for the query.")
    records: list[PubmedRecord]
    not_shown: int = Field(
        description="Records of this page left out: a book, or one without details."
    )


class SearchStarted(BaseModel):
    """A saved search and the state of its import."""

    search_id: UUID
    sync_run_id: UUID | None = Field(description="Null when there is nothing to import.")
    count: int = Field(description="The records the source found; for a retry, those asked again.")
    import_status: Literal["pending", "failed"] | None = Field(
        description="``failed``: saved, but not queued; null without a run."
    )
