"""RIS import: the parsed records the browser sends and what became of them. snake_case on the wire."""

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

MAX_RIS_RECORDS = 5_000

MAX_LIST_ITEMS = 200
MAX_ITEM_LENGTH = 500
MAX_RIS_TAGS = 100
MAX_RIS_VALUE_LENGTH = 5_000

RisImportFailureReason = Literal["MISSING_TITLE", "INSERT_FAILED"]

_ListItem = Annotated[str, StringConstraints(max_length=MAX_ITEM_LENGTH)]
_RisValue = Annotated[str, StringConstraints(max_length=MAX_RIS_VALUE_LENGTH)]


class RisArticleRecord(BaseModel):
    """One parsed RIS reference. The server adds the project, the provenance and the identity key."""

    model_config = ConfigDict(extra="forbid")

    title: str = Field(max_length=5_000)
    abstract: str | None = Field(default=None, max_length=100_000)
    language: str | None = Field(default=None, max_length=100)
    publication_year: int | None = None
    publication_month: int | None = None
    publication_day: int | None = None
    journal_title: str | None = Field(default=None, max_length=2_000)
    journal_issn: str | None = Field(default=None, max_length=100)
    journal_publisher: str | None = Field(default=None, max_length=2_000)
    volume: str | None = Field(default=None, max_length=100)
    issue: str | None = Field(default=None, max_length=100)
    pages: str | None = Field(default=None, max_length=100)
    article_type: str | None = Field(default=None, max_length=100)
    doi: str | None = Field(default=None, max_length=500)
    pmid: str | None = Field(default=None, max_length=50)
    url_landing: str | None = Field(default=None, max_length=2_000)
    url_pdf: str | None = Field(default=None, max_length=2_000)
    keywords: list[_ListItem] | None = Field(default=None, max_length=MAX_LIST_ITEMS)
    authors: list[_ListItem] | None = Field(default=None, max_length=MAX_LIST_ITEMS)
    ris_fields: dict[str, list[_RisValue]] = Field(
        description="The record's RIS tags as parsed, kept as the article's source payload.",
        max_length=MAX_RIS_TAGS,
    )


class RisImportRequest(BaseModel):
    """The parsed records of one RIS file; at most ``MAX_RIS_RECORDS`` per request."""

    model_config = ConfigDict(extra="forbid")

    records: list[RisArticleRecord] = Field(min_length=1, max_length=MAX_RIS_RECORDS)


class RisImportFailure(BaseModel):
    """A record that was not imported."""

    index: int = Field(ge=0, description="Zero-based position of the record in the request.")
    reason: RisImportFailureReason


class RisImportResult(BaseModel):
    """What an RIS import did: ``skipped`` records already match an article of the project."""

    created: int
    skipped: int
    failed: list[RisImportFailure]
