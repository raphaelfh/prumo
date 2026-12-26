"""A search of the saved strategy on ClinicalTrials.gov: what is picked and what is sent.

The browser picks concepts of the saved strategy; the server alone prints the expression.
"""

from typing import Annotated

from pydantic import AfterValidator, BaseModel, Field

from app.schemas.common import KnownKeysOnly
from app.schemas.pubmed_search import RunDay
from app.schemas.search_strategy import ConceptId
from app.utils.opaque_cursor import INT4_MAX


def _each_once(values: list[str]) -> list[str]:
    if len(set(values)) != len(values):
        raise ValueError("Each value may be listed once")
    return values


class RegisterPick(KnownKeysOnly):
    """Concepts of the saved strategy; their order does not matter."""

    strategy_version: int = Field(
        ge=1, le=INT4_MAX, description="The saved strategy the concepts are of."
    )
    concept_ids: Annotated[list[ConceptId], AfterValidator(_each_once)] = Field(
        min_length=1, max_length=10
    )


class RegisterRunQuery(RegisterPick):
    """The picked concepts to run now, and the day it is where the person runs them."""

    searched_on: RunDay | None = Field(
        default=None,
        description="The person's own date, at most a day from the UTC date; the UTC date without it.",
    )


class RegisterWord(BaseModel):
    """A term of a concept, as it is or would be sent."""

    concept_id: str
    text: str


class RegisterCheck(BaseModel):
    """What would be sent and how many studies it finds; nothing is saved."""

    expression: str
    count: int
    words: list[RegisterWord] = Field(description="Sent, in the order of the expression.")
    left_out: list[RegisterWord] = Field(description="Terms with *, which are not sent.")
    as_phrase: list[RegisterWord] = Field(description="Nearby-words terms, sent as a phrase.")
