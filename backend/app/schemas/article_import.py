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
#: Over its cap, one of these refuses the record; any other field is left out.
_NEVER_LEFT_OUT = frozenset({"title", "ris_fields"})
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


def _within_caps(value: Any) -> list[Any] | None:
    """What is kept of a field over its cap: of a list that is not too long, the items within theirs."""
    if not isinstance(value, list) or len(value) > MAX_LIST_ITEMS:
        return None
    kept = [one for one in value if not (isinstance(one, str) and len(one) > MAX_ITEM_LENGTH)]
    return kept or None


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

    _refused: list[str] = PrivateAttr(default_factory=list)
    _left_out: list[str] = PrivateAttr(default_factory=list)

    @model_validator(mode="wrap")
    @classmethod
    def _keep_a_record_over_its_caps(cls, data: Any, handler: ValidatorFunctionWrapHandler) -> Self:
        """A field over its cap fails neither the file nor, unless it is the title, the study.

        The field is left out, or of a list only its items over their cap, and named
        (``left_out_fields``); ``ris_fields`` keeps the file's text. Over the title's cap or
        those of ``ris_fields`` the record is kept only to be reported (``refused_fields``).
        Any other fault (unknown field, wrong type) is a client bug and stays a 422 for the
        request.
        """
        try:
            record: Self = handler(data)
        except ValidationError as exc:
            errors = exc.errors()
            if not isinstance(data, dict) or any(e["type"] not in _CAP_ERRORS for e in errors):
                raise
            over_cap = sorted({str(e["loc"][0]) for e in errors})
            refused = [name for name in over_cap if name in _NEVER_LEFT_OUT]
            if refused:
                title = data.get("title")
                flagged = cls.model_construct(
                    title=title[:FAILURE_TITLE_LENGTH] if isinstance(title, str) else "",
                    ris_fields={},
                )
                flagged._refused = refused
                return flagged
            # Validated again: a list stops at its first fault, which can hide another one.
            record = handler({**data, **{name: _within_caps(data[name]) for name in over_cap}})
            record._left_out = over_cap
        return record

    @property
    def refused_fields(self) -> list[str]:
        """The fields over their cap that refuse the record; empty for one to import."""
        return self._refused

    @property
    def left_out_fields(self) -> list[str]:
        """The fields over their cap that the record is imported without, whole or in part."""
        return self._left_out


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
        description="With FIELD_TOO_LONG, what is over its cap: the title or the raw tags; else empty."
    )


class RisImportLeftOut(BaseModel):
    """A record imported without a field, or without some of its keywords or authors."""

    index: int = Field(ge=0, description="Zero-based position of the record in the file.")
    title: str = Field(description="The record's title, cut to 200 characters.")
    fields: list[str] = Field(
        description="The fields over their cap; the article's RIS tags keep their text."
    )


class RisImportResult(BaseModel):
    """What became of the records of this request: ``skipped`` ones match an article of the project."""

    sync_run_id: UUID
    created: int
    skipped: int
    failed: list[RisImportFailure]
    left_out: list[RisImportLeftOut] = Field(
        default_factory=list, description="The created ones that have a field left out."
    )
    search: SearchRunRef | None = Field(
        default=None, description="The search the import belongs to; not always the one it named."
    )
    search_existed: bool = Field(
        default=False,
        description="True when ``search`` was there before this import; false when this import made it, or there is none.",
    )
