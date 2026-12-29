"""Wire shapes of the random check of the AI match."""

from __future__ import annotations

from datetime import datetime
from typing import Literal, Self
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator

CheckState = Literal["none", "open", "paused", "ready", "result", "closed"]
CheckEndedHow = Literal["finished", "given_up", "too_few"]
#: Why no check can start now.
CheckWhyNot = Literal["check_open", "ai_off", "no_full_text", "no_criteria", "not_read", "too_few"]


class ScreeningAiCheckWrite(BaseModel):
    """Start a random check, or end the one named."""

    model_config = ConfigDict(extra="forbid")

    phase: Literal["title_abstract"] = "title_abstract"
    action: Literal["start", "finish", "give_up"]
    check_id: UUID | None = Field(
        default=None, description="The check to finish or give up; none for a start."
    )

    @model_validator(mode="after")
    def _names_its_check(self) -> Self:
        if (self.check_id is None) != (self.action == "start"):
            raise ValueError("check_id goes with finish and give_up, and only with them")
        return self


class ScreeningAiCheckResult(BaseModel):
    """What a finished check found; stored once and never changed."""

    answered: int
    kept: int
    dropped: int = Field(description="How many of the kept records the AI would have dropped.")
    shown_percent: int = Field(
        description="With 95% confidence, the AI could drop up to so many in a hundred of the "
        "records people would keep; rounded up."
    )
    placed_before: int = Field(
        description="Answers on records that the AI match had given a place in somebody's list."
    )
    seen_before: int = Field(
        description="Answers on records of which somebody had been shown an AI result."
    )
    at: datetime


class ScreeningAiEarlierCheck(BaseModel):
    """An ended check beside the start of another one."""

    check_id: UUID
    number: int
    started_at: datetime
    ended_at: datetime
    ended_how: CheckEndedHow
    drawn: int
    answered: int
    kept: int
    dropped: int | None = Field(description="Of a finished check only.")
    shown_percent: int | None = Field(description="Of a finished check only.")


class ScreeningAiCheckRead(BaseModel):
    """The open random check, else the newest. Nothing here tells what the AI found before the
    check is finished."""

    state: CheckState = Field(
        description="paused: the AI would be asked something else now. ready: 10 records are "
        "kept, or none is left to answer. closed: given up, or fewer than 10 kept."
    )
    check_id: UUID | None = None
    number: int | None = None
    ended_how: CheckEndedHow | None = None
    answered: int = Field(
        default=0,
        description="Records with an outcome, from the first drawn one to the first that waits.",
    )
    kept: int = 0
    left_the_review: int = 0
    waits_for_others: bool = Field(
        default=False,
        description="Some records before the caller's last answer still wait for an outcome, and "
        "none of them for the caller.",
    )
    result: ScreeningAiCheckResult | None = None
    waiting_for_me: list[UUID] = Field(
        default_factory=list, description="The drawn records the caller passed."
    )
    next: list[UUID] = Field(
        default_factory=list,
        description="The next records the caller may answer, in the order of the draw.",
    )
    can_start: bool | None = Field(default=None, description="For managers.")
    why_not: CheckWhyNot | None = None
    pool: int | None = Field(
        default=None,
        description="For managers: the records drawn, or that a check would draw; none while "
        "something else is missing first.",
    )
    earlier: list[ScreeningAiEarlierCheck] = Field(
        default_factory=list, description="For managers, while no check is open; newest first."
    )


class ScreeningAiMissedAsk(BaseModel):
    """Which finished check to show the missed records of."""

    model_config = ConfigDict(extra="forbid")

    check_id: UUID


class ScreeningAiMissedRead(BaseModel):
    """A record people kept and the AI would have dropped, with what spoke against it."""

    assignment_id: UUID
    title: str
    criterion: str
    quote: str
