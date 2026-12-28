"""Shapes of the AI match at title and abstract: what is sent, answered and stored."""

from __future__ import annotations

from typing import Annotated, Any, Literal

from pydantic import BaseModel, BeforeValidator, ConfigDict, Field

CriterionKind = Literal["inclusion", "exclusion"]
FindingVerdict = Literal["met", "not_met", "unclear", "not_mentioned"]
MatchSide = Literal["include", "exclude", "unsure"]
MatchRule = Literal["overall", "mean"]
QuoteSource = Literal["title", "abstract", "publication_year", "language", "article_type"]


class MatchCriterion(BaseModel):
    """One criterion of the protocol. The model sees its place in the list, never the id."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    id: str = Field(min_length=1)
    kind: CriterionKind
    text: str = Field(min_length=1)


class MatchRecord(BaseModel):
    """All of a record that may be sent, as stored. Nothing else about it is ever sent."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    title: str
    abstract: str | None
    publication_year: int | None = None
    language: str | None = None
    article_type: str | None = None


def _without_nul(value: Any) -> Any:
    # Postgres stores no NUL, and a reply that cannot be stored was paid for in vain.
    return value.replace("\x00", "") if isinstance(value, str) else value


# The docstrings and descriptions of the next two classes reach the model with the shape
# of the reply; they are part of the prompt's version.


class MatchFinding(BaseModel):
    """What the record says about one criterion."""

    model_config = ConfigDict(extra="forbid")

    n: int = Field(ge=1, description="The number of the criterion in the list.")
    quotes: list[str] = Field(
        description="Words copied from the record that show the verdict, each from one place. "
        "Empty when the verdict is unclear or not_mentioned."
    )
    verdict: FindingVerdict = Field(
        description="met, not_met, unclear, or not_mentioned for an exclusion criterion the "
        "record says nothing about."
    )


class MatchOutput(BaseModel):
    """The reply for one record: the evidence first, then the rating that follows from it."""

    model_config = ConfigDict(extra="forbid")

    findings: list[MatchFinding] = Field(
        description="One finding for each criterion, in the order of the list."
    )
    rating: int = Field(ge=0, le=100, description="How well the record fits all the criteria.")
    side: MatchSide = Field(description="include, exclude, or unsure when the text cannot tell.")
    sentence: Annotated[str, BeforeValidator(_without_nul)] = Field(
        min_length=1, max_length=1000, description="The main reason, in one short sentence."
    )


class FoundQuote(BaseModel):
    """A quote that is in the text, with its place counted as JavaScript counts (UTF-16)."""

    model_config = ConfigDict(extra="forbid")

    source: QuoteSource
    start: int = Field(ge=0, description="In the stored title or abstract, or in the line.")
    end: int = Field(ge=0)
    text: str = Field(
        description="The words as they stand in the text, not as the model wrote them."
    )


class CheckedFinding(BaseModel):
    """One finding after the check of its quotes."""

    model_config = ConfigDict(extra="forbid")

    id: str
    verdict: FindingVerdict
    quotes: list[FoundQuote]
    lost: bool = Field(description="The verdict needed a quote and none was found.")
    said: FindingVerdict | None = Field(description="The verdict the model gave, when it was lost.")


class MatchScores(BaseModel):
    """The match, the rule that chose it, and both numbers it could have been."""

    model_config = ConfigDict(extra="forbid")

    rule: MatchRule
    match: int = Field(ge=0, le=100)
    overall: int = Field(ge=0, le=100)
    mean: int = Field(ge=0, le=100)
