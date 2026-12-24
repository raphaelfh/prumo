"""RIS import: the parsed records the browser sends and what became of them. snake_case on the wire."""

from typing import Annotated, Any, Literal, Self

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    PrivateAttr,
    StringConstraints,
    ValidationError,
    ValidatorFunctionWrapHandler,
    model_validator,
)

MAX_RIS_RECORDS = 5_000

MAX_LIST_ITEMS = 5_000
MAX_ITEM_LENGTH = 500
MAX_RIS_TAGS = 200
MAX_RIS_VALUE_LENGTH = 100_000

RisImportFailureReason = Literal["MISSING_TITLE", "FIELD_TOO_LONG", "INSERT_FAILED"]

_FAILURE_TITLE_LENGTH = 200
_CAP_ERRORS = frozenset({"string_too_long", "too_long"})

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

    _over_cap: list[str] = PrivateAttr(default_factory=list)

    @model_validator(mode="wrap")
    @classmethod
    def _keep_a_record_over_its_caps(cls, data: Any, handler: ValidatorFunctionWrapHandler) -> Self:
        """A record whose only faults are fields over their cap is kept, flagged, not rejected.

        One oversize field must not fail the whole file with a 422; the import reports
        that row (``over_cap_fields``) and writes the others. Any other fault (unknown
        field, wrong type) is a client bug and stays a 422 for the request.
        """
        try:
            record: Self = handler(data)
        except ValidationError as exc:
            errors = exc.errors()
            if not isinstance(data, dict) or any(e["type"] not in _CAP_ERRORS for e in errors):
                raise
            title = data.get("title")
            flagged = cls.model_construct(
                title=title[:_FAILURE_TITLE_LENGTH] if isinstance(title, str) else "",
                ris_fields={},
            )
            flagged._over_cap = sorted({str(e["loc"][0]) for e in errors})
            return flagged
        return record

    @property
    def over_cap_fields(self) -> list[str]:
        """Names of the fields that exceeded their cap; empty for a record that will be imported."""
        return self._over_cap


class RisImportRequest(BaseModel):
    """The parsed records of one RIS file; at most ``MAX_RIS_RECORDS`` per request."""

    model_config = ConfigDict(extra="forbid")

    records: list[RisArticleRecord] = Field(min_length=1, max_length=MAX_RIS_RECORDS)


class RisImportFailure(BaseModel):
    """A record that was not imported."""

    index: int = Field(ge=0, description="Zero-based position of the record in the request.")
    title: str = Field(
        description="The record's title, cut to 200 characters; empty when it has none."
    )
    reason: RisImportFailureReason
    fields: list[str] = Field(
        description="With FIELD_TOO_LONG, the fields over their cap (nothing is truncated); else empty."
    )


class RisImportResult(BaseModel):
    """What an RIS import did: ``skipped`` records already match an article of the project."""

    created: int
    skipped: int
    failed: list[RisImportFailure]
