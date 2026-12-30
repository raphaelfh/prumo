"""Wire shapes of the random check of the AI match."""

from __future__ import annotations

from datetime import datetime
from typing import Literal, Self
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator

CheckState = Literal["none", "open", "paused", "ready", "result", "closed"]
CheckEndedHow = Literal["finished", "given_up", "too_few"]
#: Why no check can start now.
CheckWhyNot = Literal[
    "check_open", "ai_off", "no_full_text", "no_criteria", "deciding", "not_read", "too_few"
]
#: Why a result cannot be accepted now.
AcceptWhyNot = Literal["check_open", "ai_off", "no_full_text", "criteria_changed", "few_left"]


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


class ScreeningAiAcceptance(BaseModel):
    """What letting the AI decide would do now. Null figures while it cannot be accepted."""

    can_accept: bool
    why_not: AcceptWhyNot | None = Field(
        description="criteria_changed: the AI would be asked something else than in the check. "
        "few_left: so few of its records are left that the figures would tell what the AI found."
    )
    exclude: int | None = Field(
        default=None,
        description="Records the AI would exclude, and nobody would read. While two people "
        "decide, also those they answered without an outcome yet: the answers then stand instead.",
    )
    include: int | None = Field(
        default=None, description="Records it would keep for full text; counted likewise."
    )
    person: int | None = Field(
        default=None, description="Records of the check that it would leave to people."
    )
    not_covered: int | None = Field(
        default=None,
        description="Records that wait and were not in the check: without an abstract, imported "
        "later or touched before it. People answer them.",
    )
    stop_waiting: int | None = Field(
        default=None,
        description="Records that one of two people answered: one answer would be enough.",
    )
    affected: int | None = Field(
        default=None,
        description="Articles with extraction or quality data that may enter or leave the "
        "included list.",
    )


class ScreeningAiAccepted(BaseModel):
    by: str | None = Field(description="The name of the person; null when they gave none.")
    at: datetime
    stopped_at: datetime | None = Field(
        description="Since when the AI decides nothing more on the strength of this check: "
        "somebody chose otherwise, or took its decisions back."
    )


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
    accepted: ScreeningAiAccepted | None = Field(
        default=None, description="Who let the AI decide on the strength of this result."
    )
    in_force: ScreeningAiAccepted | None = Field(
        default=None,
        description="Who let the AI decide, while it does; also beside a later check that nobody "
        "accepted.",
    )
    acceptance: ScreeningAiAcceptance | None = Field(
        default=None, description="For managers, beside a result nobody accepted."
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


class ScreeningAiExpected(BaseModel):
    """The figures the person read before they accept."""

    model_config = ConfigDict(extra="forbid")

    dropped: int
    exclude: int
    include: int
    person: int
    affected: int


class ScreeningAiAccept(BaseModel):
    """Let the AI decide alone, on the strength of the result of this check."""

    model_config = ConfigDict(extra="forbid")

    check_id: UUID
    expected: ScreeningAiExpected


class ScreeningAiTakeBack(BaseModel):
    """What taking the decisions of the AI back does with the records."""

    model_config = ConfigDict(extra="forbid")

    returned: int = Field(description="They wait for a person again.")
    answered: int = Field(description="A person answered them since; that answer stays.")
    read_at_full_text: int = Field(
        description="They keep the decision of the AI: their full text has an answer."
    )


class ScreeningAiDecisionsRead(BaseModel):
    """For managers: what the AI decides alone."""

    to_go: int = Field(
        description="Records of the accepted check that the AI has not handled yet. While it is "
        "paused, those that still wait."
    )
    paused: bool = Field(
        description="Some are to go, but none can be handled now: the AI would be asked "
        "something else than in the check, or a later random check is open."
    )
    stalled: bool = Field(
        description="Some are to go and none was handled for 10 minutes: ask it to continue."
    )
    excluded: int = Field(description="Records whose outcome is an exclusion by the AI.")
    kept: int = Field(description="Records whose outcome is an inclusion by the AI.")
    left_to_people: int = Field(description="Records of the checks that it left to a person.")
    not_covered: int = Field(
        description="Records that wait and that no accepted check drew. People answer them."
    )
    take_back: ScreeningAiTakeBack


class ScreeningAiDecisionsWrite(BaseModel):
    """Go on deciding, or take everything back."""

    model_config = ConfigDict(extra="forbid")

    action: Literal["continue", "take_back"]
    expected: ScreeningAiTakeBack | None = Field(
        default=None, description="With take_back: the figures the person read."
    )

    @model_validator(mode="after")
    def _says_what_it_takes_back(self) -> Self:
        if (self.expected is None) == (self.action == "take_back"):
            raise ValueError("expected goes with take_back, and only with it")
        return self
