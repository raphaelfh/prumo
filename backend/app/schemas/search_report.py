"""What a review searched, where, when and how, for the report that goes with the paper.

Three figures stand beside each other and are never compared or summed: *found* is what the
source reported for one search, *imported* what came in, *identified* PRISMA's per source.
Nothing here names who searched, asked the AI or decided on a term.
"""

from datetime import date
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field

from app.schemas.prisma import PrismaSourceCount
from app.schemas.search_run import QueryOrigin, RegisterRunRead, SearchKind, SearchSource
from app.schemas.search_strategy import Limits, ReusedSource

LimitsState = Literal[
    "listed", "none", "note", "not_sent", "in_query", "not_recorded", "unreadable"
]


class SearchReportRun(BaseModel):
    """One live search, with the limits it kept: never those of today's strategy."""

    id: UUID
    source: SearchSource
    source_label: str | None = Field(description="The name of an `other` source; else null.")
    kind: SearchKind
    platform: str | None
    searched_on: date
    query_text: str | None
    query_origin: QueryOrigin
    reading: str | None = Field(description="How PubMed read the query.")
    skipped: list[str] = Field(description="Parts of the query that PubMed left out.")
    register_run: RegisterRunRead | None = Field(
        description="Only for a search run on ClinicalTrials.gov."
    )
    found: int | None = Field(description="What the source reported; null when not recorded.")
    imported: int
    repeated: int = Field(
        default_factory=lambda: 0,
        description="Of `imported`, further copies of a record of the same file: counted there, and "
        "only once among the records identified.",
    )
    refused: int = Field(description="Records of its files that could not be imported.")
    not_found: int = Field(description="Records asked for that the source did not return.")
    unreadable: int = Field(
        description="Records that came back and could not be read; no retry brings them."
    )
    not_imported_reason: str | None
    unfinished: bool = Field(description="Whether records of it may still come in.")
    limits_state: LimitsState = Field(
        description="`listed`: in `limits`; `none`: its strategy had none; `note`: in "
        "`limits_note`; `not_sent`: the source got no limit; `in_query`: any limits are part of "
        "the query; `not_recorded`: made outside prumo, without a note; `unreadable`: kept by a "
        "newer prumo."
    )
    limits: Limits | None = Field(description="Only with `listed`.")
    limits_note: str | None = Field(description="Only with `note`.")
    protocol_version: int | None = Field(
        description="The protocol version whose query it ran. A ClinicalTrials.gov search sends an "
        "expression of its own: there, the version whose strategy its concepts were taken from. "
        "Null when it is another query or strategy."
    )


class SearchReportPeerReview(BaseModel):
    """Who reviewed the PubMed query, and when."""

    name: str
    reviewed_on: date
    ran_in: list[UUID] = Field(
        description="The live PubMed searches that ran exactly the reviewed query."
    )


class SearchReportStrategy(BaseModel):
    """What is kept about the strategy beside its query."""

    known_articles: int = Field(description="Articles listed to test the search.")
    reused: list[ReusedSource]
    reused_from: Literal["protocol", "working"] = Field(
        description="Whose strategy `reused` is of: the protocol's or the working one."
    )
    peer_review: SearchReportPeerReview | None


class SearchAiUse(BaseModel):
    """The search terms that one model offered, over all its runs in the project."""

    model: str
    question_sent: bool = Field(description="Whether the review question went with the request.")
    offered: int = Field(
        description="Terms left after prumo's checks, not all that the model wrote."
    )
    accepted: int = Field(description="Terms that somebody accepted.")
    dismissed: int = Field(description="Terms that somebody dismissed and nobody accepted.")
    undecided: int


class SearchReportRead(BaseModel):
    """The facts of the search report."""

    title: str = Field(description="The review title, else the project's name.")
    identified: list[PrismaSourceCount] = Field(
        description="The rows of the PRISMA diagram, by the same count."
    )
    identified_total: int
    searches: list[SearchReportRun] = Field(description="Without the withdrawn, oldest first.")
    strategy: SearchReportStrategy | None = Field(
        description="Null without a strategy, and when it cannot be read."
    )
    strategy_unreadable: bool = Field(description="A newer prumo saved the strategy.")
    databases: list[str] = Field(description="The databases the protocol names, as written.")
    other_methods: str | None = Field(description="The protocol's Other sources, as written.")
    unpublished_studies: str | None = Field(
        description="The protocol's Unpublished studies, as written."
    )
    ai_use: list[SearchAiUse]
