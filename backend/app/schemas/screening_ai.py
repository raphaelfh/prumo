"""Wire and storage shapes of the AI pre-screen."""

from __future__ import annotations

from typing import Literal, Self

from pydantic import BaseModel, ConfigDict, Field, model_validator

CriterionKind = Literal["inclusion", "exclusion"]
CriterionVerdict = Literal["met", "not_met", "unclear"]
AiSuggestionValue = Literal["include", "exclude", "maybe"]
AiOutcome = Literal["ok", "no_abstract", "failed"]


class CriterionSnapshot(BaseModel):
    """One protocol criterion as frozen in a run: ``n`` counts 1..N, inclusion then exclusion."""

    model_config = ConfigDict(extra="forbid")

    n: int = Field(ge=1)
    kind: CriterionKind
    text: str = Field(min_length=1)


class RunPrompt(BaseModel):
    """THE validator of ``screening_ai_runs.prompt``: what the model was told, frozen."""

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


class StepCriterion(BaseModel):
    model_config = ConfigDict(extra="forbid")

    n: int = Field(ge=1, description="The criterion's number, as listed in the prompt.")
    verdict: CriterionVerdict = Field(
        description=(
            "met: the text states it holds; not_met: the text states it does not; "
            "unclear: the text does not say."
        )
    )
    quote: str | None = Field(
        default=None,
        max_length=600,
        description=(
            "A verbatim span of the title or abstract that supports the verdict; null when unclear."
        ),
    )


class StepOutput(BaseModel):
    """The model's answer for one record: a verdict per criterion and one overall suggestion."""

    model_config = ConfigDict(extra="forbid")

    criteria: list[StepCriterion]
    suggestion: AiSuggestionValue
    confidence: float = Field(ge=0, le=1)
    reason: str = Field(min_length=1, max_length=1000)


class StoredCriterion(BaseModel):
    """One element of ``screening_ai_suggestions.criteria``."""

    model_config = ConfigDict(extra="forbid")

    n: int
    verdict: CriterionVerdict
    quote: str | None
    quote_verified: bool
