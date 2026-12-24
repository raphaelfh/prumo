"""The search an import belongs to: what a client may say of it, and what it reads back."""

from datetime import UTC, date, datetime, timedelta
from typing import Annotated, Literal, Self
from uuid import UUID

from pydantic import BaseModel, Field, StringConstraints, model_validator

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

_Label = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=200, pattern=r"^[^\x00]*$"),
]
# Kept as it was pasted; only a text with nothing in it is refused.
_Query = Annotated[
    str,
    StringConstraints(min_length=1, max_length=50_000, pattern=r"^[^\x00]*[^\x00\s][^\x00]*$"),
]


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
    kind: Literal["database", "register"] | None = Field(
        default=None, description="Only and always with ``other``."
    )
    searched_on: date | None = Field(
        default=None, description="Required without ``id``; at most tomorrow in UTC."
    )
    query_text: _Query | None = None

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
        # A day of margin: the date is the user's own, wherever they are.
        if self.searched_on > datetime.now(UTC).date() + timedelta(days=1):
            raise ValueError("searched_on is in the future")
        return self


class SearchRunRef(BaseModel):
    """The search an import belongs to."""

    id: UUID
    source: SearchSource
    source_label: str | None
    searched_on: date


class RisFileSeen(BaseModel):
    """The last finished import of a file in the project; all null when there is none."""

    imported_at: datetime | None
    file_name: str | None
    search: SearchRunRef | None = Field(
        description="The search a new import of the file would join; null when it would join none."
    )
