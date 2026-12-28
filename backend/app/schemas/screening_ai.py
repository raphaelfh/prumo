"""Wire and storage shapes of the AI in screening: the AI match, and what the old pre-screen
left (its runs, suggestions and calibration)."""

from __future__ import annotations

from datetime import datetime
from typing import Literal, Self
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.schemas.screening_match import CriterionKind, MatchCriterion

CriterionVerdict = Literal["met", "not_met", "unclear"]
AiSuggestionValue = Literal["include", "exclude", "maybe"]
KeyOwner = Literal["user", "project"]
ReadingState = Literal["off", "reading", "stopped", "done"]
StoppedWhy = Literal["no_progress", "criteria_changed", "limit_met", "key_lost", "not_manager"]


class CriterionSnapshot(BaseModel):
    """One protocol criterion as frozen in a run: ``n`` counts 1..N, inclusion then exclusion."""

    model_config = ConfigDict(extra="forbid")

    n: int = Field(ge=1)
    kind: CriterionKind
    text: str = Field(min_length=1)


class RunPrompt(BaseModel):
    """``screening_ai_runs.prompt`` of the old pre-screen: what the model was told, frozen."""

    model_config = ConfigDict(extra="forbid")

    name: str
    version: str
    protocol_revision: int = Field(ge=1)
    review_question: str = Field(min_length=1)
    criteria: list[CriterionSnapshot] = Field(min_length=1)
    system_prompt: str = Field(min_length=1)

    @model_validator(mode="after")
    def _numbered_inclusion_then_exclusion(self) -> Self:
        if [c.n for c in self.criteria] != list(range(1, len(self.criteria) + 1)):
            raise ValueError("criteria must be numbered 1..N in order")
        kinds = [c.kind for c in self.criteria]
        if kinds != sorted(kinds, key=lambda k: k != "inclusion"):
            raise ValueError("inclusion criteria come before exclusion criteria")
        return self


class ReadingPrompt(BaseModel):
    """What a run of the AI match told the model, frozen. A server from before it reads the
    first three of every run."""

    model_config = ConfigDict(extra="forbid")

    name: str
    version: str
    protocol_revision: int = Field(ge=1)
    question: str | None
    criteria: list[MatchCriterion] = Field(min_length=1)
    system_prompt: str = Field(min_length=1)


class RunKey(BaseModel):
    """What makes two runs of the old pre-screen the same."""

    model_config = ConfigDict(frozen=True)

    provider: str
    model: str
    prompt_version: str
    protocol_revision: int


class StoredCriterion(BaseModel):
    """One element of ``screening_ai_suggestions.criteria``."""

    model_config = ConfigDict(extra="forbid")

    n: int
    verdict: CriterionVerdict
    quote: str | None
    quote_verified: bool


class ScreeningAiEngineRead(BaseModel):
    """The engine a run was pinned to (never the connection or the key)."""

    provider: str
    model: str


class ScreeningAiPromptRead(BaseModel):
    name: str
    version: str
    protocol_revision: int


class ScreeningAiCountsRead(BaseModel):
    """Always zero: the counts of the old pre-screen."""

    total: int
    ok: int
    failed: int
    no_abstract: int
    unprocessed: int


class ScreeningAiRunRead(BaseModel):
    """The latest run, never active. ``created_by`` is deliberately absent."""

    id: UUID
    created_at: datetime
    cancelled_at: datetime | None
    active: bool
    engine: ScreeningAiEngineRead
    prompt: ScreeningAiPromptRead
    counts: ScreeningAiCountsRead


class ScreeningAiStateRead(BaseModel):
    """What a page from before the AI match still asks for: that a run exists, and no more."""

    run: ScreeningAiRunRead | None
    ai_visible: bool
    ai_visible_since: datetime | None


class ScreeningAiVisibilityUpdate(BaseModel):
    """Turn the switch on. Turning it off again is refused once it was on."""

    model_config = ConfigDict(extra="forbid")

    ai_visible: bool


class ScreeningAiOffer(BaseModel):
    """What a manager agrees to when the AI reads a phase. The save sends it back as it was
    shown, and it is refused when anything but the tokens has changed."""

    model_config = ConfigDict(extra="forbid")

    model: str
    key_owner: KeyOwner = Field(description="Whose key pays: the manager's or the project's.")
    price_level: Literal["$", "$$", "$$$"] | None = Field(
        description="Null for a model of a person's own host."
    )
    records: int = Field(ge=0, description="Records to read now.")
    no_abstract: int = Field(ge=0, description="Records without an abstract, which are not read.")
    record_limit: int = Field(
        gt=0, description="The most records that may be sent under this consent, failed ones too."
    )
    tokens_in: int = Field(ge=0, description="An estimate for the records to read now.")
    tokens_out: int = Field(ge=0, description="An estimate for the records to read now.")
    identity: str = Field(description="Names the model and what it is asked, without telling them.")


class ScreeningAiOfferRead(BaseModel):
    """The offer of a new consent, and what the readings there are leave open."""

    offer: ScreeningAiOffer
    outdated: int = Field(description="Records read with earlier criteria, text or model only.")
    not_read: int = Field(
        description="What Read them would read now under the open consent, failed ones included."
    )


class ScreeningAiChoiceWrite(BaseModel):
    """Whether the AI also reads every record. Turning it on needs the consent."""

    model_config = ConfigDict(extra="forbid")

    match: bool
    consent: ScreeningAiOffer | None = None

    @model_validator(mode="after")
    def _consent_is_for_on(self) -> Self:
        if self.consent is not None and not self.match:
            raise ValueError("a consent goes with match only")
        return self


class ScreeningAiReadingWrite(BaseModel):
    """``read``: read what is not read, failed records too, under the consent there is or the
    one sent. ``continue``: go on with a reading that stopped by itself."""

    model_config = ConfigDict(extra="forbid")

    action: Literal["read", "continue"]
    phase: Literal["title_abstract", "full_text"] = "title_abstract"
    consent: ScreeningAiOffer | None = None

    @model_validator(mode="after")
    def _consent_is_for_read(self) -> Self:
        if self.consent is not None and self.action != "read":
            raise ValueError("a consent goes with read only")
        return self


class ScreeningAiProgressRead(BaseModel):
    """How far the AI is in a phase, and never what it found."""

    state: ReadingState = Field(
        description="done: nothing is being read, though a later record may still be unread."
    )
    why: StoppedWhy | None = Field(
        description="Why it stopped; null for a caller who does not manage the project."
    )
    model: str | None = Field(description="The model of the newest consent.")
    total: int
    read: int
    no_abstract: int
    failed: int
    last_read_at: datetime | None


class ScreeningAiPhaseConfigRead(BaseModel):
    match: bool = Field(description="The AI also reads every record of the phase.")


class ScreeningAiConfigRead(BaseModel):
    title_abstract: ScreeningAiPhaseConfigRead


class ScreeningAiCriterionRead(BaseModel):
    """One criterion's verdict, with its text from the run's frozen snapshot."""

    n: int
    kind: CriterionKind
    text: str
    verdict: CriterionVerdict
    quote: str | None
    quote_verified: bool


class ScreeningAiSuggestionRead(BaseModel):
    """The AI's suggestion for one record, as a reviewer who may see it reads it."""

    id: UUID
    suggestion: AiSuggestionValue
    confidence: float
    reason: str
    created_at: datetime
    engine: ScreeningAiEngineRead
    prompt_version: str
    criteria: list[ScreeningAiCriterionRead]


class CalibrationFigure(BaseModel):
    """A proportion with its 95% Wilson interval; ``n`` is the denominator."""

    value: float
    low: float
    high: float
    n: int


class DisagreementRead(BaseModel):
    """A prefix record where the human outcome and the AI suggestion differ (managers only).

    Listed only once nobody can still change the outcome."""

    assignment_id: UUID
    article_id: UUID
    title: str
    human_decision: str
    human_reasons: list[str]
    ai_suggestion: str
    ai_reason: str


class CalibrationKeyRead(BaseModel):
    """One run key (engine, prompt version, protocol revision).

    Provenance is visible to every member. Every other field is ``None`` unless the caller
    is a project manager: the prefix boundary would reveal which queue position is pending,
    in conflict or AI-exposed.
    """

    engine: ScreeningAiEngineRead
    prompt: ScreeningAiPromptRead
    first_run_at: datetime
    last_run_at: datetime
    tp: int | None
    fn: int | None
    fp: int | None
    tn: int | None
    human_positive: int | None
    recall: CalibrationFigure | None
    specificity: CalibrationFigure | None
    no_abstract: int | None
    failed: int | None
    not_run: int | None
    disagreements: list[DisagreementRead] | None
    disagreements_withheld: int | None = Field(
        description=(
            "Disagreements not listed because the record can still be changed "
            "(a solo decision, or a ruling that can be redone)."
        )
    )


class ScreeningCalibrationRead(BaseModel):
    """Calibration of the AI against the human outcome of the blind prefix of the queue.

    A report only: nothing here writes a decision. ``prefix_size`` is
    ``None`` unless the caller is a project manager.
    """

    prefix_size: int | None
    keys: list[CalibrationKeyRead]
