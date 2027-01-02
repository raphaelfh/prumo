"""Bounded write shapes for the review protocol.

Eligibility criteria, study design and the PICOTS slots are JSONB columns. These
models bound what a writer may store; reads stay loose, because rows written
before the bounds existed can hold anything (see ``project_ai_context``).

Every field has a default, so a partial shape such as ``{"inclusion": []}``
validates. The ``notes`` fields are for the people configuring the review and
never reach prompts.
"""

from __future__ import annotations

from typing import Annotated, Literal

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, StringConstraints

Criterion = Annotated[str, StringConstraints(min_length=1, max_length=500)]
CriteriaList = Annotated[list[Criterion], Field(max_length=50)]
_SlotCriterion = Annotated[str, StringConstraints(max_length=500)]
_DesignType = Annotated[str, StringConstraints(max_length=100)]

PicotsSlotKey = Literal[
    "population",
    "index_models",
    "comparator_models",
    "outcomes",
    "timing",
    "setting_and_intended_use",
]


class EligibilityCriteria(BaseModel):
    model_config = ConfigDict(extra="forbid")

    inclusion: CriteriaList = Field(default_factory=list)
    exclusion: CriteriaList = Field(default_factory=list)
    notes: str = Field(default="", max_length=2000)


class StudyDesign(BaseModel):
    model_config = ConfigDict(extra="forbid")

    types: list[_DesignType] = Field(default_factory=list, max_length=30)
    notes: str = Field(default="", max_length=2000)


class PicotsSlotWrite(BaseModel):
    """One PICOTS slot as written. The read model (``PicotsSlot``) stays unbounded."""

    model_config = ConfigDict(extra="forbid")

    description: str = Field(default="", max_length=2000)
    inclusion: list[_SlotCriterion] = Field(default_factory=list, max_length=50)
    exclusion: list[_SlotCriterion] = Field(default_factory=list, max_length=50)


class PicotsSlotsWrite(BaseModel):
    """The six slots as written; an omitted slot is written empty."""

    model_config = ConfigDict(extra="forbid")

    population: PicotsSlotWrite = Field(default_factory=PicotsSlotWrite)
    index_models: PicotsSlotWrite = Field(default_factory=PicotsSlotWrite)
    comparator_models: PicotsSlotWrite = Field(default_factory=PicotsSlotWrite)
    outcomes: PicotsSlotWrite = Field(default_factory=PicotsSlotWrite)
    timing: PicotsSlotWrite = Field(default_factory=PicotsSlotWrite)
    setting_and_intended_use: PicotsSlotWrite = Field(default_factory=PicotsSlotWrite)


ReviewStageState = Literal["not_started", "started", "completed"]
ReviewStatusValue = Literal[
    "ongoing",
    "completed_not_published",
    "completed_published",
    "completed_published_being_updated",
    "discontinued",
]
_DatabaseName = Annotated[str, StringConstraints(min_length=1, max_length=120)]


class ReviewStage(BaseModel):
    """PROSPERO 2025/2026 review stage progress matrix (6 stages)."""

    model_config = ConfigDict(extra="forbid")

    pilot: ReviewStageState = "not_started"
    searching: ReviewStageState = "not_started"
    screening: ReviewStageState = "not_started"
    extraction: ReviewStageState = "not_started"
    rob: ReviewStageState = "not_started"
    synthesis: ReviewStageState = "not_started"


DatabaseQueryState = Literal["written", "converted", "edited"]
_QUERIES_MAX_CHARS = 200_000


class DatabaseQuery(BaseModel):
    """The search query of one database other than PubMed."""

    model_config = ConfigDict(extra="forbid")

    query: str = Field(min_length=1, max_length=50_000)
    state: DatabaseQueryState = Field(
        default="written",
        description="Written by hand, converted from the PubMed strategy, or converted and then "
        "changed by a person.",
    )
    base: str = Field(
        default="",
        max_length=32,
        description="Fingerprint of the PubMed strategy it was converted from; empty when written.",
    )


def _bounded_in_all(queries: dict[str, DatabaseQuery]) -> dict[str, DatabaseQuery]:
    if sum(len(entry.query) for entry in queries.values()) > _QUERIES_MAX_CHARS:
        raise ValueError(f"The queries hold at most {_QUERIES_MAX_CHARS:,} characters in all")
    return queries


DatabaseQueries = Annotated[
    dict[_DatabaseName, DatabaseQuery], Field(max_length=20), AfterValidator(_bounded_in_all)
]


class ProtocolMetadata(BaseModel):
    """PROSPERO 2025/2026 registration metadata (human-only; never sent to AI, ADR 0023)."""

    model_config = ConfigDict(extra="forbid")

    # 1. Overview / Background
    original_language_title: str = Field(default="", max_length=1000)
    review_question: str = Field(default="", max_length=4000)
    is_living_review: bool = False
    check_similar: str = Field(default="", max_length=4000)

    # 2. Eligibility extras (beyond PICOTS + eligibility_criteria + study_design)
    additional_outcomes: str = Field(default="", max_length=4000)
    study_date_restrictions: str = Field(default="", max_length=1000)

    # 3. Searches
    databases: list[_DatabaseName] = Field(default_factory=list, max_length=50)
    search_date_from: str = Field(default="", max_length=50)
    search_date_to: str = Field(default="", max_length=50)
    language_restrictions: str = Field(default="", max_length=1000)
    database_queries: DatabaseQueries = Field(
        default_factory=dict,
        description="The query of each database other than PubMed, by database name. One value: "
        "a write replaces every entry.",
    )
    other_id_methods: str = Field(default="", max_length=4000)
    unpublished_studies: str = Field(default="", max_length=2000)
    published_search_url: str = Field(default="", max_length=1000)

    # 4. Methods
    screening_plan: str = Field(default="", max_length=4000)
    data_extraction_plan: str = Field(default="", max_length=4000)
    rob_plan: str = Field(default="", max_length=4000)
    data_synthesis_strategy: str = Field(default="", max_length=6000)
    subgroups: str = Field(default="", max_length=4000)
    reporting_bias: str = Field(default="", max_length=2000)
    certainty: str = Field(default="", max_length=2000)
    planned_ai_use: str = Field(default="", max_length=4000)

    # 5. Timeline & Stage
    start_date: str = Field(default="", max_length=50)
    completion_date: str = Field(default="", max_length=50)
    review_stage: ReviewStage = Field(default_factory=ReviewStage)
    review_status: ReviewStatusValue | Literal[""] = ""
    publication_plans: str = Field(default="", max_length=2000)

    # 6. Team, Funding & Admin
    named_contact: str = Field(default="", max_length=300)
    named_contact_email: str = Field(default="", max_length=300)
    organisational_affiliation: str = Field(default="", max_length=500)
    funding: str = Field(default="", max_length=2000)
    conflicts_of_interest: str = Field(default="", max_length=4000)
    country: str = Field(default="", max_length=300)
    registration_id: str = Field(default="", max_length=200)
    published_protocol_url: str = Field(default="", max_length=1000)
    other_registration_details: str = Field(default="", max_length=2000)
    same_author_existing_review: str = Field(default="", max_length=2000)
    additional_info: str = Field(default="", max_length=4000)
