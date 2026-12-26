"""What the protocol says, for the rest of prumo: frozen, and never the stored columns.

Each description names the field that feeds the fact, by its path in ``ProtocolDocument``.
A text nobody wrote is null, a list nobody filled is empty.

``ProtocolCriteriaWrite`` is the one write another module has: the first general criteria.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.schemas.common import refuse_nul
from app.schemas.project_protocol import CriteriaList, PicotsSlotKey


class _Fact(BaseModel):
    model_config = ConfigDict(frozen=True)


class ProtocolCriterion(_Fact):
    """One criterion. The id survives a move, a change of case and a change of spacing."""

    id: str = Field(
        description="``<rule>-<hash>`` of include or exclude plus the text, without the element. "
        "The same text in two elements has one id; a rewording makes a new one."
    )
    text: str = Field(description="The criterion as stored, trimmed.")


class ProtocolElement(_Fact):
    """One element of the question that says something; an empty one is left out."""

    key: PicotsSlotKey
    label: str = Field(description="The element's name for the review type.")
    description: str | None = Field(description="From ``picots.<key>.description``.")
    include: tuple[ProtocolCriterion, ...] = Field(description="From ``picots.<key>.inclusion``.")
    exclude: tuple[ProtocolCriterion, ...] = Field(description="From ``picots.<key>.exclusion``.")


class ProtocolGeneralCriteria(_Fact):
    """The criteria that belong to no element."""

    include: tuple[ProtocolCriterion, ...] = Field(
        description="From ``eligibility_criteria.inclusion``."
    )
    exclude: tuple[ProtocolCriterion, ...] = Field(
        description="From ``eligibility_criteria.exclusion``."
    )
    notes: str | None = Field(description="From ``eligibility_criteria.notes``.")


class ProtocolSearchDates(_Fact):
    """Free text, as stored: not necessarily a date."""

    start: str | None = Field(description="From ``protocol_metadata.search_date_from``.")
    end: str | None = Field(description="From ``protocol_metadata.search_date_to``.")


class ProtocolFinal(_Fact):
    """The protocol's mark in force, whichever version the facts were read from."""

    version: int = Field(
        description="The version marked, by the mark or its newest amendment; it never changes."
    )
    date: datetime = Field(description="When that mark was made.")
    amendment: int | None = Field(description="1 for the first amendment; null for the first mark.")
    changed_since: int = Field(
        description="How many fields of the live text differ from the marked one; "
        "registration details and the AI switch are left out."
    )


class ProtocolFacts(_Fact):
    """What the protocol says, live or at one saved version."""

    version: int | None = Field(
        description="The version read. For the live text, the latest saved number, or null before "
        "the first change; the text is newer than that number when a save lands during the read "
        "or the project was changed outside the versions. Reading that number gives its own text."
    )
    revision: int = Field(
        description="The counter that moves with the elements, the general criteria, the study "
        "designs, the review type and the switch that sends them to the AI."
    )
    final: ProtocolFinal | None = Field(
        default=None,
        description="What is final now, also when an older version is read; null when the "
        "protocol was never marked or the mark was withdrawn.",
    )
    review_type: str | None = Field(
        description="From ``review_type``; null while nobody chose it, whatever is stored."
    )
    title: str | None = Field(description="From ``review_title``.")
    question: str | None = Field(description="From ``protocol_metadata.review_question``.")
    condition: str | None = Field(description="From ``condition_studied``.")
    keywords: tuple[str, ...] = Field(description="From ``review_keywords``.")
    elements: tuple[ProtocolElement, ...] = Field(
        description="From ``picots``, in the order of the document."
    )
    general: ProtocolGeneralCriteria
    study_designs: tuple[str, ...] = Field(description="From ``study_design.types``.")
    date_restrictions: str | None = Field(
        description="From ``protocol_metadata.study_date_restrictions``."
    )
    search_dates: ProtocolSearchDates
    languages: str | None = Field(
        description="From ``protocol_metadata.language_restrictions``: free text, as stored."
    )
    databases: tuple[str, ...] = Field(description="From ``protocol_metadata.databases``.")
    strategy: str | None = Field(description="From ``search_strategy``.")
    other_sources: str | None = Field(description="From ``protocol_metadata.other_id_methods``.")
    criteria_hash: str | None = Field(
        description="``<rule>-<hash>`` of the sorted unique criterion ids; null without criteria. "
        "A move or a new description leaves it alone; ``revision`` covers those."
    )
    has_criteria: bool = Field(
        description="Whether any element or the general criteria hold a criterion."
    )


class ProtocolCriteriaWrite(BaseModel):
    """The first general criteria of a protocol, bounded as the protocol page bounds them."""

    model_config = ConfigDict(extra="forbid")

    include: CriteriaList = Field(default_factory=list)
    exclude: CriteriaList = Field(default_factory=list)

    @model_validator(mode="before")
    @classmethod
    def _no_nul(cls, data: Any) -> Any:
        return refuse_nul(data)

    @model_validator(mode="after")
    def _at_least_one(self) -> ProtocolCriteriaWrite:
        if not any(item.strip() for item in (*self.include, *self.exclude)):
            raise ValueError("Send at least one criterion.")
        return self
