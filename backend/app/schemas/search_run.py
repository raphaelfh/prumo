"""The search an import belongs to: what a client may say of it, and what it reads back."""

from datetime import UTC, date, datetime, timedelta
from typing import Annotated, Literal, Self
from uuid import UUID

from pydantic import (
    AfterValidator,
    BaseModel,
    Field,
    StringConstraints,
    ValidationInfo,
    model_validator,
)

from app.schemas.common import KnownKeysOnly, RequestId

SearchSource = Literal[
    "pubmed",
    "embase",
    "central",
    "scopus",
    "wos",
    "lilacs",
    "ictrp",
    "clinicaltrials",
    "other",
]
SearchKind = Literal["database", "register"]
QueryOrigin = Literal["run_here", "as_copied", "changed", "pasted", "not_recorded"]
ImportRunStatus = Literal["pending", "running", "completed", "failed"]
# Why a run failed, when known: NCBI or ClinicalTrials.gov kept failing, the task
# hit its time limit, or the run stayed live past the stale cutoff.
ImportRunErrorCode = Literal[
    "NCBI_UNAVAILABLE", "REGISTER_UNAVAILABLE", "IMPORT_TIME_LIMIT", "IMPORT_STALE"
]
CorrectableField = Literal[
    "source",
    "source_label",
    "kind",
    "platform",
    "searched_on",
    "query_text",
    "limits_note",
    "reported_count",
]

Label = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=200, pattern=r"^[^\x00]*$"),
]
MAX_QUERY_CHARS = 50_000
# Kept as it was pasted; only a text with nothing in it is refused.
QueryText = Annotated[
    str,
    StringConstraints(
        min_length=1, max_length=MAX_QUERY_CHARS, pattern=r"^[^\x00]*[^\x00\s][^\x00]*$"
    ),
]
Note = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=2_000, pattern=r"^[^\x00]*$"),
]


def not_after_tomorrow(value: date, info: ValidationInfo) -> date:
    # A day of margin: the date is the user's own, wherever they are.
    if value > datetime.now(UTC).date() + timedelta(days=1):
        raise ValueError(f"{info.field_name} is in the future")
    return value


SearchedOn = Annotated[date, AfterValidator(not_after_tomorrow)]


class ImportSearch(KnownKeysOnly):
    """The search whose records are imported: a new one, or by ``id`` one the project has."""

    id: UUID | None = Field(
        default=None,
        description="Join this search. Only ``source`` may come with it, to check that it is the one meant.",
    )
    source: SearchSource | None = Field(default=None, description="Required without ``id``.")
    source_label: Label | None = Field(
        default=None, description="The source's name; only and always with ``other``."
    )
    kind: SearchKind | None = Field(default=None, description="Only and always with ``other``.")
    searched_on: SearchedOn | None = Field(
        default=None, description="Required without ``id``; at most tomorrow in UTC."
    )
    query_text: QueryText | None = None
    reported_count: int | None = Field(
        default=None,
        ge=1,
        le=2_147_483_647,
        description="How many records the site showed for the search.",
    )

    @model_validator(mode="after")
    def _one_to_join_or_a_new_one(self) -> Self:
        if self.id is not None:
            if self.model_fields_set - {"id", "source"}:
                raise ValueError("With id, only source may be sent")
            return self
        if self.source is None or self.searched_on is None:
            raise ValueError("Send id, or source and searched_on")
        _check_named(self.source, self.source_label, self.kind)
        return self


def _check_named(source: str, label: str | None, kind: str | None) -> None:
    named = (label is not None, kind is not None)
    if named != ((True, True) if source == "other" else (False, False)):
        raise ValueError("source_label and kind come with source other, and only with it")


class SearchLog(KnownKeysOnly):
    """A search that brings no records: one with zero results, or one whose records stay out."""

    source: SearchSource
    source_label: Label | None = Field(
        default=None, description="The source's name; only and always with ``other``."
    )
    kind: SearchKind | None = Field(default=None, description="Only and always with ``other``.")
    searched_on: SearchedOn = Field(description="At most tomorrow in UTC.")
    query_text: QueryText | None = None
    reported_count: int | None = Field(
        default=None,
        ge=0,
        le=2_147_483_647,
        description="0 for zero results; beside a reason, null or at least 1.",
    )
    not_imported_reason: Note | None = Field(
        default=None, description="Required unless ``reported_count`` is 0."
    )
    request_id: RequestId = None

    @model_validator(mode="after")
    def _zero_results_or_a_reason(self) -> Self:
        _check_named(self.source, self.source_label, self.kind)
        if (self.reported_count == 0) == (self.not_imported_reason is not None):
            raise ValueError("Send reported_count 0, or not_imported_reason without a count of 0")
        return self


class SearchRunRef(BaseModel):
    """The search an import belongs to."""

    id: UUID
    source: SearchSource
    source_label: str | None
    searched_on: date


class SearchCorrection(KnownKeysOnly):
    """What to change in a logged search: only the fields sent change."""

    source: SearchSource | None = Field(default=None, description="Never null.")
    source_label: Label | None = Field(
        default=None, description="The source's name; only with ``other``, which needs it."
    )
    kind: SearchKind | None = Field(
        default=None,
        description="Only with ``other``, which needs it; a known source has its own kind.",
    )
    platform: Label | None = None
    searched_on: SearchedOn | None = Field(
        default=None, description="Never null; at most tomorrow in UTC."
    )
    query_text: QueryText | None = None
    limits_note: Note | None = None
    reported_count: int | None = Field(default=None, ge=0, le=2_147_483_647)

    @model_validator(mode="after")
    def _something_to_change(self) -> Self:
        sent = self.model_fields_set
        if not sent:
            raise ValueError("Send at least one field")
        if ("source" in sent and self.source is None) or (
            "searched_on" in sent and self.searched_on is None
        ):
            raise ValueError("source and searched_on cannot be emptied")
        return self


class SearchCorrectionEntry(BaseModel):
    """One changed field of a search, with the value it had."""

    at: datetime
    by: UUID
    field: CorrectableField
    old: str | int | None


class SearchRunRead(SearchRunRef):
    """A logged search with everything kept about it."""

    kind: SearchKind
    platform: str | None
    query_text: str | None
    query_origin: QueryOrigin
    limits_note: str | None
    reported_count: int | None
    created_by: UUID
    corrections: list[SearchCorrectionEntry]
    withdrawn_at: datetime | None
    withdrawn_by: UUID | None


class SearchFileRead(BaseModel):
    """One file of a search, over every time it was imported."""

    file_name: str | None
    imported: int
    repeated: int = Field(
        default_factory=lambda: 0,
        description="Of `imported`, further copies of a record of the same file: counted there, and "
        "only once among the records identified.",
    )
    refused: int
    complete: bool
    last_import: datetime


class UnnamedFileRead(BaseModel):
    """A file with records that no search stands for."""

    file_name: str | None
    records: int = Field(description="Of its records, those with no search recorded.")
    last_import: datetime


class SearchImportRead(BaseModel):
    """The last import of a search run in prumo."""

    sync_run_id: UUID
    status: ImportRunStatus
    error_code: ImportRunErrorCode | None
    done: int = Field(description="Records of the search that got an answer.")
    total: int = Field(description="Records the search found.")
    can_retry: bool = Field(
        description="Whether the caller may import the rest again, and it may still come."
    )


class RegisterRunRead(BaseModel):
    """What a search run on ClinicalTrials.gov sent, and the data it read."""

    concepts: list[str] = Field(description="Names of the picked concepts.")
    left_out: list[str] = Field(description="Terms with * that were not sent.")
    api_version: str
    data_timestamp: str


class SearchRow(SearchRunRef):
    """A search in the list, with what it brought in."""

    kind: SearchKind
    platform: str | None
    query_text: str | None
    query_origin: QueryOrigin
    limits_note: str | None
    reported_count: int | None
    not_imported_reason: str | None
    reading: str | None
    skipped: list[str]
    imported: int
    repeated: int = Field(
        default_factory=lambda: 0,
        description="Of `imported`, further copies of a record of the same file: counted there, and "
        "only once among the records identified.",
    )
    refused: int
    files: list[SearchFileRead]
    import_run: SearchImportRead | None = Field(description="Only for a search run in prumo.")
    register_run: RegisterRunRead | None = Field(
        description="Only for a search run on ClinicalTrials.gov."
    )
    not_found_count: int
    not_found: list[str] = Field(
        description="PMIDs or NCT numbers the source did not return; the first 200."
    )
    unreadable_count: int = Field(
        description="Records of a search run in prumo that came back and could not be read."
    )
    unreadable: list[str] = Field(description="Their PMIDs or NCT numbers; the first 200.")
    created_at: datetime
    created_by_name: str | None
    corrected_at: datetime | None
    withdrawn_at: datetime | None
    withdrawn_by_name: str | None
    strategy: Literal["current", "earlier"] | None = Field(
        description=(
            "Whether what it ran is still the query it is compared with (compared_with); null "
            "for a search made without a strategy, or when that cannot be read."
        )
    )
    can_change: bool = Field(description="Whether the caller may correct or withdraw it.")


class SearchListRead(BaseModel):
    """The searches of a project, newest first."""

    searches: list[SearchRow]
    can_review: bool = Field(
        description="Whether the caller may paste, log, run again and add files."
    )
    # Always sent; the default only makes it optional in the generated type, for an older API.
    compared_with: Literal["protocol", "working"] | None = Field(
        default_factory=lambda: None,
        description=(
            "What each row's strategy is compared with: the query in the protocol's text, or "
            "the working strategy; null when neither can be told."
        ),
    )
    unnamed_files: list[UnnamedFileRead] = Field(
        default_factory=list,
        description="Files with records that no search stands for: imported with no source named, "
        "or under a search since withdrawn. Each one leaves the list once the same file is "
        "imported again with its source. A record is counted in one file only.",
    )
    unnamed_records: int = Field(
        default_factory=lambda: 0,
        description="The other records with no search recorded: from Zotero or a list of PubMed "
        "IDs, or from a file imported before prumo kept what tells a file again. With those of "
        "the files they are all the records the counts have with no search recorded.",
    )


class RisFileSeen(BaseModel):
    """The last finished import of a file in the project; all null when there is none."""

    imported_at: datetime | None
    file_name: str | None
    search: SearchRunRef | None = Field(
        description="The search a new import of the file would join; null when it would join none."
    )
