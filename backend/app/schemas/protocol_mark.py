"""The marks on a protocol: the request that makes one, and where they stand."""

from __future__ import annotations

from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.schemas.common import refuse_nul

ProtocolMarkKind = Literal["final", "amendment", "withdrawn"]


class ProtocolMarkRequest(BaseModel):
    """One step on the marks, with what the caller saw when asking for it."""

    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)

    kind: ProtocolMarkKind
    base_version: int = Field(
        ge=1, description="The ``base_version`` of the read the step was chosen from."
    )
    last_mark: int | None = Field(
        ge=1, description="``marks.last`` of that read; null when it had none."
    )
    reason: str | None = Field(
        default=None,
        max_length=2000,
        description="Why, for an amendment only; blank is no reason.",
    )

    @model_validator(mode="before")
    @classmethod
    def _no_nul(cls, data: Any) -> Any:
        return refuse_nul(data)

    @field_validator("reason")
    @classmethod
    def _blank_is_none(cls, value: str | None) -> str | None:
        return value if value and value.strip() else None

    @model_validator(mode="after")
    def _reason_only_for_an_amendment(self) -> ProtocolMarkRequest:
        if self.reason is not None and self.kind != "amendment":
            raise ValueError("Only an amendment takes a reason.")
        return self


class ProtocolFinalMark(BaseModel):
    """The mark in force."""

    version: int = Field(description="The version marked, by the mark or its newest amendment.")
    date: datetime
    amendment: int | None = Field(description="1 for the first amendment; null for the first mark.")
    changed: list[str] = Field(
        description="Fields whose text differs from the marked one, in document order; "
        "registration details and the AI switch are left out."
    )
    screening_begun: bool = Field(description="Whether screening had begun when it was marked.")


class ProtocolMarks(BaseModel):
    """Where the marks of a protocol stand."""

    last: int | None = Field(description="The newest mark: send it back as ``last_mark``.")
    final: ProtocolFinalMark | None = Field(
        description="Null when never marked, or when the mark was withdrawn."
    )
    can_withdraw: bool = Field(
        description="The mark can be taken back: no amendment and screening has not begun. "
        "About the project, not the caller; see also ``can_edit``."
    )
