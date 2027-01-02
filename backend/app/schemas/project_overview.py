"""The project Overview read: stage cards built only from caller-visible data (roadmap spec 5.7).

Outcomes only. Personal work (``personal``) and team progress (``team``) are separate
objects and are never summed. No reviewer, decision, rationale or exclusion reason is here.
"""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

from app.schemas.project_details import ReviewTypeValue

OverviewActionKey = Literal[
    "import_references",
    "plan_eligibility",
    "compare_duplicates",
    "set_up_screening",
    "screen_title_abstract",
    "screen_full_text",
    "resolve_conflicts",
    "attach_missing_pdfs",
    "set_up_extraction",
    "publish_form",
    "extract_reports",
    "publish_extraction",
    "choose_quality_tool",
    "assess_reports",
    "publish_quality",
    "open_reporting",
]


class OverviewNextAction(BaseModel):
    label_key: OverviewActionKey = Field(description="Copy key the client maps to a label.")
    href: str = Field(description="App-relative query string, e.g. ``?tab=articles``.")
    count: int | None = Field(
        default=None, description="What the action is about, as a number; null when it has none."
    )
    # Always sent; the factory only makes it optional in the generated type, for an older API.
    outside: bool = Field(
        default_factory=lambda: False,
        description="The action is about the articles selected outside prumo that screening did "
        "not include.",
    )


class OverviewProtocol(BaseModel):
    inclusion_criteria: int = Field(description="Distinct inclusion criteria in the protocol.")
    exclusion_reasons: int = Field(description="Distinct exclusion reasons in the protocol.")
    # Always sent; the factory only makes it optional in the generated type, for an older API.
    question_written: bool = Field(
        default_factory=lambda: False,
        description="Whether an element of the question has a text.",
    )
    needed_missing: int = Field(
        description="Needed protocol fields still short, registration left out."
    )
    needed_total: int = Field(
        description="Protocol fields the project needs, registration left out."
    )
    to_register: int = Field(
        description="Fields needed only to register the review and still short."
    )
    # Always sent; the factory only makes it optional in the generated type, for an older API.
    review_type: ReviewTypeValue | None = Field(
        default_factory=lambda: None, description="Null until somebody chose one."
    )


class OverviewReferences(BaseModel):
    total: int = Field(description="Every article of the project, removed duplicates included.")
    # Always sent; the defaults only make them optional in the generated type, for an older API.
    identified: int = Field(
        default_factory=lambda: 0,
        description="What every search and import found: the PRISMA identification figure.",
    )
    removed_duplicates: int = Field(
        description="Of `identified`, the copies: merged on import or removed later. The PRISMA "
        "figure."
    )
    unique: int = Field(
        default_factory=lambda: 0,
        description="`identified` without the copies: the records to review.",
    )
    duplicate_groups: int | None = Field(
        default=None,
        description="Groups of possible copies that wait for an answer; null for who may not "
        "answer them.",
    )
    checking_duplicates: bool = Field(
        default_factory=lambda: False,
        description="A duplicate check is on its way, so the figures may still change and nobody "
        "is sent to screening yet.",
    )


class OverviewTeamProgress(BaseModel):
    enrolled: int = Field(
        description="Live records in the phase; at title/abstract, not those selected outside "
        "prumo that have no outcome."
    )
    decided: int = Field(
        description="Records with an outcome; pending and conflict count as not decided."
    )
    # Always sent; the factory only makes it optional in the generated type, for an older API.
    decided_by_ai: int = Field(
        default_factory=lambda: 0,
        description="Of `decided`, those that the AI alone decided: no person answered them.",
    )


class OverviewPersonalWork(BaseModel):
    to_screen: int = Field(description="Records waiting for the caller's decision.")
    conflicts_for_you: int = Field(
        description="Conflicts the caller may settle: all for a manager or consensus member, "
        "else those the caller answered."
    )
    # Always sent; the factory only makes it optional in the generated type, for an older API.
    answered_by_you: int = Field(
        default_factory=lambda: 0,
        description="Records the caller answered: their own count, which says nothing of a "
        "colleague's answer.",
    )


class OverviewPhase(BaseModel):
    team: OverviewTeamProgress
    personal: OverviewPersonalWork | None = Field(
        description="Null for a caller with no review or arbitration role."
    )


class OverviewScreening(BaseModel):
    configured: bool
    title_abstract: OverviewPhase | None = Field(
        description="Null while nobody chose who decides, but for a reviewer whose first answer "
        "may start it."
    )


class OverviewFullText(BaseModel):
    enabled: bool
    missing_pdfs: int | None = Field(
        description="Full-text reports with no outcome yet and no MAIN file; null when off."
    )
    progress: OverviewPhase | None = Field(description="Null when full text is off.")


class OverviewStage(BaseModel):
    active_templates: int
    in_scope: int = Field(description="Included reports (the Included reports scope).")
    published: int = Field(
        description="Included reports with a finalized run on an active template."
    )
    # Always sent; the factories only make them optional in the generated type, for an older API.
    external_in_scope: int = Field(
        default_factory=lambda: 0,
        description="Reports selected outside prumo that screening did not include: counted here, "
        "never in `in_scope`.",
    )
    external_published: int = Field(
        default_factory=lambda: 0, description="Of `external_in_scope`, those published."
    )
    incomplete: int = Field(
        default_factory=lambda: 0,
        description="Of `published` and `external_published`, the quality assessments in which a "
        "required question has no answer. Always 0 for extraction, which is not published with one.",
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
    # Always sent; the factory only makes it optional in the generated type, for an older API.
    quality_tool_fits: bool | None = Field(
        default_factory=lambda: None,
        description="Whether prumo offers a quality tool made for the type of review; null until "
        "somebody chose a type. Without one, no quality tool is asked for.",
    )
    next_action: OverviewNextAction | None
