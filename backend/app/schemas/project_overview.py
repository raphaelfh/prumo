"""The project Overview read: stage cards built only from caller-visible data (roadmap spec 5.7).

Outcomes only. Personal work (``personal``) and team progress (``team``) are separate
objects and are never summed. No reviewer, decision, rationale or exclusion reason is here.
"""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

OverviewActionKey = Literal[
    "import_references",
    "plan_eligibility",
    "set_up_screening",
    "enroll_references",
    "screen_title_abstract",
    "screen_full_text",
    "resolve_conflicts",
    "send_to_full_text",
    "attach_missing_pdfs",
    "set_up_extraction",
    "open_included_reports",
]


class OverviewNextAction(BaseModel):
    label_key: OverviewActionKey = Field(description="Copy key the client maps to a label.")
    href: str = Field(description="App-relative query string, e.g. ``?tab=articles``.")


class OverviewProtocol(BaseModel):
    inclusion_criteria: int = Field(description="Distinct inclusion criteria in the protocol.")
    exclusion_reasons: int = Field(description="Distinct exclusion reasons in the protocol.")
    needed_missing: int = Field(
        description="Needed protocol fields still short, registration left out."
    )
    needed_total: int = Field(
        description="Protocol fields the project needs, registration left out."
    )
    to_register: int = Field(
        description="Fields needed only to register the review and still short."
    )


class OverviewReferences(BaseModel):
    total: int = Field(description="Every article of the project, removed duplicates included.")
    removed_duplicates: int


class OverviewTeamProgress(BaseModel):
    enrolled: int = Field(
        description="Live records in the phase; at title/abstract, not those selected outside "
        "prumo that have no outcome."
    )
    decided: int = Field(
        description="Records with an outcome; pending and conflict count as not decided."
    )


class OverviewPersonalWork(BaseModel):
    to_screen: int = Field(description="Records waiting for the caller's decision.")
    conflicts_for_you: int = Field(
        description="Conflicts the caller may settle: all for a manager or consensus member, "
        "else those the caller answered."
    )


class OverviewPhase(BaseModel):
    team: OverviewTeamProgress
    personal: OverviewPersonalWork | None = Field(
        description="Null for a caller with no review or arbitration role."
    )


class OverviewScreening(BaseModel):
    configured: bool
    not_enrolled: int = Field(description="Live references not yet enrolled in title/abstract.")
    title_abstract: OverviewPhase | None = Field(description="Null while screening is not set up.")


class OverviewFullText(BaseModel):
    enabled: bool
    awaiting_send: int = Field(
        description="Title/abstract includes and maybes not yet in full text."
    )
    missing_pdfs: int | None = Field(
        description="Full-text reports without a MAIN file; null when off."
    )
    progress: OverviewPhase | None = Field(description="Null when full text is off.")


class OverviewStage(BaseModel):
    active_templates: int
    in_scope: int = Field(description="Included reports (the Included reports scope).")
    published: int = Field(
        description="Included reports with a finalized run on an active template."
    )


class ProjectOverviewRead(BaseModel):
    can_manage: bool
    can_review: bool
    can_arbitrate: bool
    protocol: OverviewProtocol
    references: OverviewReferences
    screening: OverviewScreening
    full_text: OverviewFullText
    extraction: OverviewStage
    quality: OverviewStage
    next_action: OverviewNextAction | None
