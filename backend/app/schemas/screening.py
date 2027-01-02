"""Title/abstract and full-text screening: config, records, decisions and arbitration. snake_case on the wire."""

from datetime import datetime
from typing import Literal, Self
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.schemas.screening_ai import (
    MatchShows,
    ScreeningAiChoiceWrite,
    ScreeningAiConfigRead,
)

ScreeningDecisionValue = Literal["include", "exclude", "maybe", "not_retrieved"]
ScreeningOutcomeKind = Literal["solo", "consensus", "arbitrated", "ai"]
ScreeningCallerStatus = Literal["awaiting_me", "awaiting_others", "conflict", "decided"]
ScreeningPhase = Literal["title_abstract", "full_text"]
ScreeningRecordStatus = Literal[
    "to_screen",
    "waiting",
    "in_review",
    "conflict",
    "included",
    "excluded",
    "maybe",
    "not_retrieved",
]

ScreeningSecondLookReason = Literal["people_differ", "maybe", "copies_differ"]

Decides = Literal["one_person", "two_people", "none", "ai_only"]


class ScreeningConfigRead(BaseModel):
    """Screening setup of a project plus the caller's roles in it."""

    reviewer_count: int | None  # from who decides now; None = no choice yet
    full_text_reviewer_count: int | None  # None = title/abstract only
    full_text_enrolled: int
    reviewer_capable: int
    enrolled: int
    can_manage: bool
    can_review: bool
    can_arbitrate: bool
    exclusion_reasons: list[str]
    title_abstract_decides: Decides | None = None  # None = no choice yet
    full_text_decides: Decides | None = None
    ai: ScreeningAiConfigRead | None = None


class ScreeningPolicyChange(BaseModel):
    """Who decides in each phase; ``none`` (no full-text step) is a full-text choice only, and
    ``ai_only`` (the AI decides alone) a title/abstract one."""

    model_config = ConfigDict(extra="forbid")

    title_abstract: Decides
    full_text: Decides

    @model_validator(mode="after")
    def _each_in_its_phase(self) -> Self:
        if self.title_abstract == "none":
            raise ValueError("title_abstract cannot be 'none'")
        if self.full_text == "ai_only":
            raise ValueError("full_text cannot be 'ai_only'")
        return self


class ScreeningPolicyWrite(ScreeningPolicyChange):
    """A new choice, with the choices the person saw (null: there was none)."""

    expected_title_abstract_id: UUID | None
    expected_full_text_id: UUID | None
    confirmed_affected: int | None = None
    mark_selected: bool = Field(
        default=False,
        description="First save only: also select the affected articles outside prumo.",
    )
    title_abstract_ai: ScreeningAiChoiceWrite | None = Field(
        default=None, description="Left out: what is stored about the AI stays."
    )

    @model_validator(mode="after")
    def _before_is_for_one_person(self) -> Self:
        ai = self.title_abstract_ai
        if ai is not None and ai.shows == "before" and self.title_abstract != "one_person":
            raise ValueError("the match shows before the answer only while one person decides")
        return self


class ScreeningPhaseChoice(BaseModel):
    id: UUID
    decides: Decides
    ai_match: bool = False
    line: int | None = Field(
        default=None,
        description="Set by hand; null: the suggested one. It stops counting when what the AI "
        "is asked changes.",
    )
    match_shows: MatchShows = "after"


class ScreeningPolicyRead(BaseModel):
    """The current choices; a phase is null until the first save."""

    title_abstract: ScreeningPhaseChoice | None
    full_text: ScreeningPhaseChoice | None
    reviewer_capable: int
    can_remove_full_text: bool
    ai_needs_full_text: bool = Field(
        default=False,
        description="The full-text step stays, answered or not, because the AI decides alone or "
        "something it kept is not taken back.",
    )


class ScreeningPhasePreview(BaseModel):
    """What a change of who decides does to one phase's records."""

    decided_stay: int  # decided before and after
    reopen: int  # decided before, not after
    stop_waiting: int  # two people to one: answered records that no longer wait


class ScreeningPolicyPreview(BaseModel):
    title_abstract: ScreeningPhasePreview
    full_text: ScreeningPhasePreview
    affected: int  # articles with extraction or quality data that may enter or leave
    affected_titles: list[str]  # the first 50 of them


class ScreeningArticle(BaseModel):
    """The bibliographic record a reviewer screens."""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    title: str
    abstract: str | None
    authors: list[str] | None
    journal_title: str | None
    publication_year: int | None
    pmid: str | None
    doi: str | None
    mesh_terms: list[str] | None
    keywords: list[str] | None
    article_type: str | None
    language: str | None


class ScreeningUndoable(BaseModel):
    """The caller's newest answer of a phase, while it can be taken back."""

    decision_id: UUID
    assignment_id: UUID
    leaves_included: bool = Field(
        description="Taking this answer back takes the article out of the included ones, and data "
        "extraction or quality assessment holds answers of it, which are kept."
    )


class ScreeningSecondLookAnswer(BaseModel):
    reviewer_name: str | None
    mine: bool
    decision: ScreeningDecisionValue
    exclusion_reason: str | None = None


class ScreeningSecondLook(BaseModel):
    """Why a record needs a second look, and the answers it has.

    ``copies_differ``: a removed copy was answered differently; what that answer was is
    never said, and ``answers`` holds only this record's own.
    """

    why: ScreeningSecondLookReason
    answers: list[ScreeningSecondLookAnswer]


class ScreeningAiDecisionRead(BaseModel):
    """What the AI decided alone about a record that no person answered."""

    decision: Literal["include", "exclude"]
    criterion: str | None = Field(
        description="What the record failed, of an exclusion. Null too while a random check is "
        "open, which hides everything the AI found."
    )


class ScreeningRecordRow(BaseModel):
    """One record of a screening phase as the caller may see it.

    No abstract: the panel reads the assignment. The ``outcome*`` fields are set only once
    the record has an outcome; the ``ta_*`` fields are the title/abstract outcome
    of a full-text row. ``phase`` is the phase the row's status and decisions
    come from. ``queue_rank`` is the 0-based position in the returned list: the
    phase's queue order, or the merged list's order on a read without ``phase``.
    ``my_place`` is the record's place in the caller's own sorted list, on a title/abstract
    read only: set on every row or on none. The places are not consecutive.
    ``held_as_duplicate`` is a ``to_screen`` record that may be a copy of another one, so
    it waits outside the queue until a manager settles it; it can still be answered.
    ``selected_elsewhere`` is a title/abstract record without an outcome that is selected
    outside prumo, so nobody is asked about it; it can still be answered.
    ``my_answered_at`` is the time of the caller's own counted answer. ``second_look`` is
    set only while the caller's ``status`` is ``conflict``.
    """

    article_id: UUID
    assignment_id: UUID
    phase: ScreeningPhase
    queue_rank: int
    my_place: int | None = None
    title: str
    first_author: str | None
    publication_year: int | None
    journal_title: str | None
    pmid: str | None
    doi: str | None
    ingestion_source: str | None
    has_pdf: bool
    status: ScreeningRecordStatus
    my_decision: ScreeningDecisionValue | None
    my_exclusion_reason: str | None
    outcome: ScreeningDecisionValue | None
    outcome_exclusion_reason: str | None
    outcome_kind: ScreeningOutcomeKind | None
    # The title/abstract outcome; full-text rows only (null at title/abstract).
    ta_outcome: ScreeningDecisionValue | None
    ta_outcome_kind: ScreeningOutcomeKind | None
    ta_reviewer_count: int | None
    held_as_duplicate: bool = False
    selected_elsewhere: bool = False
    my_answered_at: datetime | None = None
    second_look: ScreeningSecondLook | None = None
    ai_decision: ScreeningAiDecisionRead | None = Field(
        default=None, description="Set exactly while ``outcome_kind`` is ``ai``."
    )
    form_answers: bool = Field(
        default=False,
        description="The caller can take this included article out by an answer or a ruling "
        "now, and data extraction or quality assessment holds answers of it: that they exist, "
        "never whose or what. Always false to anybody else. A value that only the AI proposed is "
        "no answer.",
    )


class ScreeningRecordsRead(BaseModel):
    """Every article of the project in one phase, in queue order, with the protocol criteria.

    Without ``phase`` (``phase is None``): one row per article in title/abstract
    order, the full-text row replacing the title/abstract one once the article is
    in full text; ``reviewer_count`` is the title/abstract count (null while nobody has
    chosen who decides), and the removed duplicates are listed by id only in ``removed_duplicate_ids`` (empty on a
    phased read). ``undoable`` belongs to a phase: null without one. ``my_order_at`` is when
    the caller's own sorted list, which the rows' ``my_place`` belong to, was learned; null
    when the rows have no place.
    """

    phase: ScreeningPhase | None
    reviewer_count: int | None
    inclusion_criteria: list[str]
    exclusion_reasons: list[str]
    rows: list[ScreeningRecordRow]
    removed_duplicate_ids: list[UUID] = []
    undoable: ScreeningUndoable | None = None
    my_order_at: datetime | None = None


class ScreeningOrderRead(BaseModel):
    """The caller's own sorting of the title/abstract records, likely relevant first.

    ``kept`` and ``excluded`` count the caller's answers as they are now; ``learned_from`` is
    the number of answers the stored order learned from. ``learned_at`` and ``learned_from``
    are null until the first order.
    """

    is_on: bool
    learned_at: datetime | None
    learned_from: int | None
    kept: int
    excluded: int


class ScreeningOrderWrite(BaseModel):
    """Turn the caller's own sorting on or off."""

    model_config = ConfigDict(extra="forbid")

    is_on: bool


class ScreeningDecisionCreate(BaseModel):
    """One reviewer decision; an exclusion reason only on ``exclude``."""

    model_config = ConfigDict(extra="forbid")

    decision: ScreeningDecisionValue
    exclusion_reason: str | None = Field(None, max_length=1000)
    rationale: str | None = Field(None, max_length=2000)
    confirms_decision_id: UUID | None = Field(
        None,
        description=(
            "Keeps the caller's answer of this id on a record of Second look: the same answer "
            "is stored again. Without effect anywhere else."
        ),
    )
    from_sorted_list: bool = Field(
        default=False,
        description=(
            "The caller's own sorted list brought this record. Only the caller's first answer on "
            "a record counts for it; without effect at full text."
        ),
    )

    @model_validator(mode="after")
    def _reason_only_on_exclude(self) -> Self:
        if self.exclusion_reason is not None and self.decision != "exclude":
            raise ValueError("exclusion_reason is only allowed when decision is 'exclude'")
        return self


class ScreeningDecisionRead(BaseModel):
    id: UUID
    decision: ScreeningDecisionValue
    exclusion_reason: str | None
    rationale: str | None
    created_at: datetime


class PeerDecisionRead(ScreeningDecisionRead):
    """Another reviewer's current decision, shown only once the review is unblinded."""

    reviewer_id: UUID
    reviewer_name: str | None


class ScreeningOutcomeRead(BaseModel):
    kind: ScreeningOutcomeKind
    decision: ScreeningDecisionValue
    exclusion_reason: str | None
    reasons_differ: bool
    settled_by_me: bool = Field(
        default=False,
        description="The caller recorded what was agreed; false when somebody else did, or nobody.",
    )
    settled_by_name: str | None = Field(
        default=None,
        description="Who recorded what was agreed, for a caller who sees the answers of the record. "
        "Null when nobody did, or their profile has no name.",
    )


class ScreeningAssignmentRead(BaseModel):
    """One record as the caller may see it: peers stay hidden until there is an outcome."""

    id: UUID
    project_id: UUID
    article: ScreeningArticle
    status: ScreeningCallerStatus
    my_decision: ScreeningDecisionRead | None
    outcome: ScreeningOutcomeRead | None
    peer_decisions: list[PeerDecisionRead]
    exclusion_reasons: list[str]
    can_answer: bool = Field(
        description="The caller may give an answer now: a first one, also over an outcome of the "
        "AI, or another one instead of theirs."
    )
    can_change: bool = Field(description="The caller may answer again, replacing their answer.")
    can_resolve: bool = Field(description="The caller may record what was agreed.")
    ruling_id: UUID | None = Field(
        default=None,
        description="The ruling that stands, for a caller with `can_resolve`: send it back as "
        "`seen_ruling_id`. Null when there is none.",
    )
    copies_differ: bool = Field(
        description="A removed copy of this record was answered differently, so it needs a second "
        "look. True only for a caller whose status is `conflict`; it never says what the copy's "
        "answer was."
    )


class ScreeningUndo(BaseModel):
    """Take back the caller's newest answer of ``phase``; ``decision_id`` names it."""

    model_config = ConfigDict(extra="forbid")

    phase: ScreeningPhase
    decision_id: UUID


class ScreeningUndoResult(BaseModel):
    assignment: ScreeningAssignmentRead
    undoable: ScreeningUndoable | None


class ScreeningArbitrationCreate(BaseModel):
    """A ruling on the decisions its author saw: select one of them, or override.

    A new ruling is always a new row; the latest one stands.
    """

    model_config = ConfigDict(extra="forbid")

    ruled_on_decision_ids: list[UUID] = Field(min_length=1, max_length=3)
    seen_ruling_id: UUID | None = Field(
        None,
        description=(
            "The `ruling_id` the client showed, null when it showed none. Another ruling made "
            "since is not overridden: 409 (SCREENING_STALE_DECISIONS). Left out, nothing is checked."
        ),
    )
    selected_decision_id: UUID | None = None
    decision: ScreeningDecisionValue | None = None
    exclusion_reason: str | None = Field(None, max_length=1000)
    rationale: str | None = Field(None, max_length=2000)

    @model_validator(mode="after")
    def _select_or_override(self) -> Self:
        if (self.selected_decision_id is None) == (self.decision is None):
            raise ValueError("Give exactly one of selected_decision_id or decision")
        if (
            self.selected_decision_id is not None
            and self.selected_decision_id not in self.ruled_on_decision_ids
        ):
            raise ValueError("selected_decision_id must be one of ruled_on_decision_ids")
        if self.exclusion_reason is not None and self.decision != "exclude":
            raise ValueError("exclusion_reason is only allowed when decision is 'exclude'")
        return self


class ScreeningAssignmentRef(BaseModel):
    """An assignment resolved by id: what the guard hands to the route."""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    project_id: UUID
    article_id: UUID
    phase: ScreeningPhase
