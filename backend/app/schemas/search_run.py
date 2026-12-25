"""The search an import belongs to: what a client may say of it, and what it reads back."""

from datetime import UTC, date, datetime, timedelta
from typing import Annotated, Literal, Self
from uuid import UUID

from pydantic import AfterValidator, BaseModel, Field, StringConstraints, model_validator

from app.schemas.common import KnownKeysOnly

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

_Label = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=200, pattern=r"^[^\x00]*$"),
]
# Kept as it was pasted; only a text with nothing in it is refused.
QueryText = Annotated[
    str,
    StringConstraints(min_length=1, max_length=50_000, pattern=r"^[^\x00]*[^\x00\s][^\x00]*$"),
]
_Note = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=2_000, pattern=r"^[^\x00]*$"),
]


def _not_after_tomorrow(value: date) -> date:
    # A day of margin: the date is the user's own, wherever they are.
    if value > datetime.now(UTC).date() + timedelta(days=1):
        raise ValueError("searched_on is in the future")
    return value


_SearchedOn = Annotated[date, AfterValidator(_not_after_tomorrow)]


class ImportSearch(KnownKeysOnly):
    """The search whose records are imported: a new one, or by ``id`` one the project has."""

    id: UUID | None = Field(
        default=None,
        description="Join this search. Only ``source`` may come with it, to check that it is the one meant.",
    )
    source: SearchSource | None = Field(default=None, description="Required without ``id``.")
    source_label: _Label | None = Field(
        default=None, description="The source's name; only and always with ``other``."
    )
    kind: SearchKind | None = Field(default=None, description="Only and always with ``other``.")
    searched_on: _SearchedOn | None = Field(
        default=None, description="Required without ``id``; at most tomorrow in UTC."
    )
    query_text: QueryText | None = None

    @model_validator(mode="after")
    def _one_to_join_or_a_new_one(self) -> Self:
        if self.id is not None:
            if self.model_fields_set - {"id", "source"}:
                raise ValueError("With id, only source may be sent")
            return self
        if self.source is None or self.searched_on is None:
            raise ValueError("Send id, or source and searched_on")
        named = (self.source_label is not None, self.kind is not None)
        if named != ((True, True) if self.source == "other" else (False, False)):
            raise ValueError("source_label and kind come with source other, and only with it")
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
    source_label: _Label | None = Field(
        default=None, description="The source's name; only with ``other``, which needs it."
    )
    kind: SearchKind | None = Field(
        default=None,
        description="Only with ``other``, which needs it; a known source has its own kind.",
    )
    platform: _Label | None = None
    searched_on: _SearchedOn | None = Field(
        default=None, description="Never null; at most tomorrow in UTC."
    )
    query_text: QueryText | None = None
    limits_note: _Note | None = None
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


class RisFileSeen(BaseModel):
    """The last finished import of a file in the project; all null when there is none."""

    imported_at: datetime | None
    file_name: str | None
    search: SearchRunRef | None = Field(
        description="The search a new import of the file would join; null when it would join none."
    )
