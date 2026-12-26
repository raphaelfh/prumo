"""Wire shapes of the AI-suggested search terms."""

from __future__ import annotations

from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, Field

from app.schemas.common import KnownKeysOnly
from app.schemas.search_strategy import ConceptId, MeshTerm, TermCount, WordTerm

MAX_WORDS, MAX_HEADINGS = 15, 5
MAX_CANDIDATES = MAX_WORDS + MAX_HEADINGS

Verdict = Literal["accepted", "dismissed"]
SuggestionStatus = Literal["running", "done", "nothing", "failed"]
SuggestionErrorCode = Literal[
    "MISSING_API_KEY",
    "ENGINE_RETIRED",
    "LLM_ENDPOINT_UNAVAILABLE",
    "INVALID_OUTPUT",
    "TIMEOUT",
    "STOPPED",
    "ACCESS_LOST",
    "CONCEPT_GONE",
    "SUGGEST_FAILED",
]


class SuggestionStart(KnownKeysOnly):
    """Ask for suggested terms for one concept of the saved strategy."""

    request_id: UUID = Field(description="Made by the browser: the same id never runs twice.")
    concept_id: ConceptId
    strategy_version: int = Field(ge=1)
    sends_question: bool = Field(
        description="Whether the page said that the review question is sent. It can only withhold."
    )
    engine: str = Field(
        min_length=1,
        max_length=64,
        description="The engine the page named, as the state gave it. Another one now: 409.",
    )


class SuggestionDecision(KnownKeysOnly):
    """What a person did with one candidate."""

    candidate: int = Field(ge=0, lt=MAX_CANDIDATES)
    verdict: Verdict


class SuggestionDecisions(KnownKeysOnly):
    """What a person did with some candidates of a run."""

    decisions: list[SuggestionDecision] = Field(min_length=1, max_length=MAX_CANDIDATES)


class SuggestedTerm(BaseModel):
    """A candidate: a term, how many records it finds, and what was decided."""

    index: int
    term: Annotated[MeshTerm | WordTerm, Field(discriminator="kind")]
    count: TermCount
    decision: Verdict | None


class SuggestionRunRead(BaseModel):
    """One request for suggested terms, and its candidates."""

    id: UUID
    request_id: UUID
    concept_id: str
    status: SuggestionStatus
    error_code: SuggestionErrorCode | None
    model: str | None = Field(description="The label of the model that made these candidates.")
    candidates: list[SuggestedTerm]
    unknown_headings: int = Field(description="Suggested headings that MeSH does not have.")
    unchecked_headings: int = Field(description="Suggested headings MeSH did not answer for.")


class SuggestionsRead(BaseModel):
    """The newest run of each concept, and what the caller's next one would use."""

    model: str | None = Field(description="The label of the model the caller's next run uses.")
    engine: str | None = Field(
        description="Names that engine (provider, model and connection). A start sends it back."
    )
    engine_problem: (
        Literal[
            "MISSING_API_KEY", "ENGINE_RETIRED", "OWN_ENGINE_RETIRED", "LLM_ENDPOINT_UNAVAILABLE"
        ]
        | None
    )
    sends_question: bool
    runs: list[SuggestionRunRead]
