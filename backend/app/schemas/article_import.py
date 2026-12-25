"""RIS import: the parsed records the browser sends and what became of them. snake_case on the wire."""

from typing import Annotated, Any, Literal, Self
from uuid import UUID

from pydantic import (
    BaseModel,
    BeforeValidator,
    Field,
    PrivateAttr,
    StringConstraints,
    ValidationError,
    ValidatorFunctionWrapHandler,
    model_validator,
)
from pydantic_core import PydanticKnownError

from app.schemas.common import KnownKeysOnly
from app.schemas.search_run import ImportSearch, SearchRunRef

MAX_RIS_RECORDS = 500  # per request
MAX_RIS_FILE_RECORDS = 25_000
MAX_RIS_BODY_BYTES = 16_000_000  # checked before the body is parsed

MAX_LIST_ITEMS = 5_000
MAX_ITEM_LENGTH = 500
MAX_RIS_TAGS = 200
MAX_RIS_VALUE_LENGTH = 100_000

RisImportFailureReason = Literal["MISSING_TITLE", "FIELD_TOO_LONG", "INSERT_FAILED"]

FAILURE_TITLE_LENGTH = 200
_CAP_ERRORS = frozenset({"string_too_long", "too_long"})

_ListItem = Annotated[str, StringConstraints(max_length=MAX_ITEM_LENGTH)]
_RisValue = Annotated[str, StringConstraints(max_length=MAX_RIS_VALUE_LENGTH)]
_Items = Annotated[list[_ListItem], Field(max_length=MAX_LIST_ITEMS, fail_fast=True)]
_RisValues = Annotated[list[_RisValue], Field(max_length=MAX_LIST_ITEMS, fail_fast=True)]


# A body is validated before the role check and the rate limit, and pydantic keeps
# one error per bad item or key. So lists stop at their first fault, and an object
# with too many keys is refused before its keys are read.


def _at_most_max_tags(value: Any) -> Any:
    if isinstance(value, dict) and len(value) > MAX_RIS_TAGS:
        raise PydanticKnownError(
            "too_long",
            {"field_type": "Dictionary", "max_length": MAX_RIS_TAGS, "actual_length": len(value)},
        )
    return value


class RisArticleRecord(KnownKeysOnly):
    """One parsed RIS reference. The server adds the project, the provenance and the identity key."""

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
    keywords: _Items | None = None
    authors: _Items | None = None
    ris_fields: Annotated[dict[str, _RisValues], BeforeValidator(_at_most_max_tags)] = Field(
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
                title=title[:FAILURE_TITLE_LENGTH] if isinstance(title, str) else "",
                ris_fields={},
            )
            flagged._over_cap = sorted({str(e["loc"][0]) for e in errors})
            return flagged
        return record

    @property
    def over_cap_fields(self) -> list[str]:
        """Names of the fields that exceeded their cap; empty for a record that will be imported."""
        return self._over_cap


class RisImportFile(KnownKeysOnly):
    """The file a run imports, sent with its first batch."""

    name: str = Field(min_length=1, max_length=255, pattern=r"^[^\x00]*$")
    sha256: str = Field(pattern=r"^[0-9a-f]{64}$", description="Hash of the file's bytes.")
    total_records: int = Field(
        ge=1, le=MAX_RIS_FILE_RECORDS, description="The records the client will send."
    )
    import_id: UUID = Field(
        description="Made by the browser at each press of Import; Continue sends the same one."
    )


class RisImportRequest(KnownKeysOnly):
    """One batch of a file: the first one names the ``file``, the others the ``sync_run_id``."""

    records: list[RisArticleRecord] = Field(
        min_length=1, max_length=MAX_RIS_RECORDS, fail_fast=True
    )
    first_index: int = Field(
        ge=0, lt=MAX_RIS_FILE_RECORDS, description="Position in the file of records[0]."
    )
    sync_run_id: UUID | None = None
    file: RisImportFile | None = None
    search: ImportSearch | None = Field(
        default=None,
        description="The search that found the file's records; only with ``file``. A file that the project has under a search keeps that one.",
    )

    @model_validator(mode="after")
    def _first_batch_or_later_one(self) -> Self:
        if (self.sync_run_id is None) == (self.file is None):
            raise ValueError("Send exactly one of sync_run_id and file")
        if self.search is not None and self.file is None:
            raise ValueError("The search is sent with the file")
        if self.file is not None:
            if self.first_index != 0:
                raise ValueError("The batch that names the file starts at first_index 0")
            if len(self.records) > self.file.total_records:
                raise ValueError("More records than the file's total_records")
        return self


class RisImportFailure(BaseModel):
    """A record that was not imported."""

    index: int = Field(ge=0, description="Zero-based position of the record in the file.")
    title: str = Field(
        description="The record's title, cut to 200 characters; empty when it has none."
    )
    reason: RisImportFailureReason
    fields: list[str] = Field(
        description="With FIELD_TOO_LONG, the fields over their cap (nothing is truncated); else empty."
    )


class RisImportResult(BaseModel):
    """What became of the records of this request: ``skipped`` ones match an article of the project."""

    sync_run_id: UUID
    created: int
    skipped: int
    failed: list[RisImportFailure]
    search: SearchRunRef | None = Field(
        default=None, description="The search the import belongs to; not always the one it named."
    )
    search_existed: bool = Field(
        default=False,
        description="True when ``search`` was there before this import; false when this import made it, or there is none.",
    )
