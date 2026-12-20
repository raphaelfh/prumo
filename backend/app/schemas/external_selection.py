"""External selection contracts (spec 5.6): reports chosen outside prumo."""

from __future__ import annotations

from datetime import UTC, date, datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator

MAX_SELECTION_IDS = 5000

ExternalPreviewStatus = Literal["will_enter", "overlap", "already_selected", "removed_duplicate"]


class ExternalPreviewRequest(BaseModel):
    """The reports a manager is about to select."""

    model_config = ConfigDict(extra="forbid")

    article_ids: list[UUID] = Field(min_length=1, max_length=MAX_SELECTION_IDS)


class ExternalSelectionWrite(ExternalPreviewRequest):
    """Select reports as chosen outside prumo: one source, one optional date, one optional note."""

    source: str = Field(min_length=1, max_length=200, description="Where the reports were chosen.")
    selected_on: date | None = Field(default=None, description="When they were chosen.")
    note: str | None = Field(default=None, max_length=2000)

    @field_validator("source")
    @classmethod
    def _strip_source(cls, value: str) -> str:
        stripped = value.strip()
        if not stripped:
            raise ValueError("source must not be blank")
        return stripped

    @field_validator("note")
    @classmethod
    def _blank_note_is_none(cls, value: str | None) -> str | None:
        return value.strip() or None if value is not None else None

    @field_validator("selected_on")
    @classmethod
    def _not_in_the_future(cls, value: date | None) -> date | None:
        if value is not None and value > datetime.now(UTC).date():
            raise ValueError("selected_on must not be in the future")
        return value


class ExternalPreviewItem(BaseModel):
    article_id: UUID
    title: str | None
    status: ExternalPreviewStatus = Field(
        description="`overlap` enters but is left out of the scope until resolved; "
        "`removed_duplicate` is refused."
    )


class ExternalPreviewRead(BaseModel):
    """Exactly which reports a selection would add. Advisory: the write recomputes it."""

    items: list[ExternalPreviewItem]
    entering: int = Field(description="`will_enter` plus `overlap`.")
    overlapping: int = Field(description="The part of `entering` that is internally excluded.")
    already_selected: int
    refused: int


class ExternalSkipped(BaseModel):
    article_id: UUID
    reason: Literal["removed_duplicate"]


class ExternalSelectionResult(BaseModel):
    selected: int = Field(description="Rows written, re-selections included.")
    already_selected: int
    overlapping: int = Field(description="The part of `selected` that is internally excluded.")
    skipped: list[ExternalSkipped]


class ExternalSelectionItem(BaseModel):
    article_id: UUID
    title: str | None
    source: str
    selected_on: date | None
    note: str | None
    selected_at: datetime
    overlap: bool | None = Field(
        description="Internally excluded, so out of the external scope. Managers only; null otherwise."
    )


class ExternalSelectionRead(BaseModel):
    """The project's active external selection, newest first."""

    items: list[ExternalSelectionItem]
    count: int
    overlap_count: int | None = Field(description="Managers only; null otherwise.")


class ExternalSelectionRemove(ExternalPreviewRequest):
    """The reports whose active selection a manager removes; every id must be actively selected."""


class ExternalSelectionRemoved(BaseModel):
    removed: int = Field(description="Selections removed, one per distinct article.")
