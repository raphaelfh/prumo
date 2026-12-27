"""Key terms of screening: what a person sees, and what they may ask."""

from __future__ import annotations

from typing import Annotated, Any, Literal, Self
from uuid import UUID

from pydantic import BaseModel, Field, model_validator

from app.schemas.common import KnownKeysOnly, refuse_nul
from app.schemas.project_protocol import PicotsSlotKey

CriterionSide = Literal["include", "exclude"]


class KeyTermCriterion(BaseModel):
    id: str = Field(description="Two criteria that differ only in case or spacing share it.")
    side: CriterionSide
    text: str
    element: PicotsSlotKey | None = Field(description="Null for a general criterion.")


class KeyTermElement(BaseModel):
    key: PicotsSlotKey
    label: str


class KeyTermRead(BaseModel):
    id: UUID | None = Field(
        description="What a removal names: null for a term of the protocol or of a colleague."
    )
    text: str
    origin: Literal["protocol", "person", "ai"]
    criterion_id: str | None
    criterion_text: str | None = Field(
        description="The criterion's words when the term was added, or the element's name. "
        "They stay when the criterion leaves the protocol."
    )
    element: PicotsSlotKey | None
    mine: bool
    added_by: str | None = Field(description="A colleague's name, when known.")


class HiddenKeyTerm(BaseModel):
    text: str
    criterion_id: str | None
    criterion_text: str | None
    element: PicotsSlotKey | None


class KeyTermsRead(BaseModel):
    criteria: list[KeyTermCriterion] = Field(description="Inclusion first, each exact text once.")
    elements: list[KeyTermElement] = Field(
        description="Elements of the question with a description and no criterion."
    )
    terms: list[KeyTermRead]
    hidden: list[HiddenKeyTerm] = Field(description="What the caller hid for themselves.")
    can_add: bool
    own_until_answered: bool = Field(
        description="Two people decide, or nobody chose yet: a person's terms show to a "
        "colleague only beside a record that both have answered."
    )


class _Request(KnownKeysOnly):
    @model_validator(mode="before")
    @classmethod
    def _no_nul(cls, data: Any) -> Any:
        return refuse_nul(data)


class _WordOfOneTarget(_Request):
    text: str = Field(min_length=1, max_length=1000)
    criterion_id: str | None = Field(default=None, max_length=100)
    element: PicotsSlotKey | None = None

    @model_validator(mode="after")
    def _one_target(self) -> Self:
        if self.criterion_id is not None and self.element is not None:
            raise ValueError("Name a criterion or an element, not both.")
        return self


class KeyTermAdd(_WordOfOneTarget):
    """A word of the caller's own, for a criterion, an element or neither."""


class KeyTermUse(_Request):
    """Take one of the caller's own terms out of use, or put it back."""

    kind: Literal["removed", "restored"]
    term_id: UUID


class KeyTermHide(_WordOfOneTarget):
    """Hide a term of the protocol or of a colleague for the caller only, or show it again."""

    kind: Literal["hidden", "shown"]


KeyTermChange = Annotated[KeyTermUse | KeyTermHide, Field(discriminator="kind")]


MAX_CANDIDATES = 15

TermSuggestionErrorCode = Literal[
    "MISSING_API_KEY",
    "ENGINE_RETIRED",
    "LLM_ENDPOINT_UNAVAILABLE",
    "INVALID_OUTPUT",
    "TIMEOUT",
    "STOPPED",
    "ACCESS_LOST",
    "NO_CRITERIA",
    "PROTOCOL_NOT_SHARED",
    "SUGGEST_FAILED",
]


class TermSuggestionStart(_Request):
    """Ask for suggested key terms. The criteria, the keywords and the caller's own terms go
    to the model."""

    request_id: UUID = Field(description="Made by the browser: the same id never runs twice.")
    engine_token: str = Field(
        min_length=1,
        max_length=64,
        description="The engine the page named, as the state gave it. Another one now: 409.",
    )


class TermSuggestionChoice(_Request):
    """What the caller does with one candidate."""

    candidate: int = Field(ge=0, lt=MAX_CANDIDATES)
    choice: Literal["used", "dismissed", "undismissed"]


class SuggestedKeyTerm(BaseModel):
    index: int = Field(description="What a choice names.")
    text: str
    criterion_id: str
    criterion_text: str = Field(description="The criterion's words when the AI was asked.")
    side: CriterionSide
    reason: str
    count: int = Field(description="Records at title and abstract that hold it, by our own count.")


class TermSuggestionRunRead(BaseModel):
    id: UUID
    request_id: UUID
    status: Literal["running", "done", "nothing", "failed"]
    error_code: TermSuggestionErrorCode | None
    model: str | None = Field(description="The label of the model that made these candidates.")
    candidates: list[SuggestedKeyTerm] = Field(description="Without those used or dismissed.")


class TermSuggestionsRead(BaseModel):
    """The caller's newest request, and what the next one would use.

    Beside a record the caller has not answered, ``answer_first`` is all it tells.
    """

    answer_first: bool = False
    model: str | None = Field(
        default=None, description="The label of the model the caller's next request uses."
    )
    engine_token: str | None = Field(
        default=None, description="Names that engine. A start sends it back."
    )
    engine_problem: (
        Literal[
            "MISSING_API_KEY", "ENGINE_RETIRED", "OWN_ENGINE_RETIRED", "LLM_ENDPOINT_UNAVAILABLE"
        ]
        | None
    ) = None
    missing: Literal["criteria", "ai_switch"] | None = Field(
        default=None, description="What the protocol lacks before anybody can ask."
    )
    run: TermSuggestionRunRead | None = None
