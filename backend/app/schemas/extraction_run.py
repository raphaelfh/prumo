"""Schemas for /v1/runs endpoints (extraction-centric HITL)."""

from datetime import datetime
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.llm.claim_value import normalize_options
from app.schemas.analysis_roles import AnalysisRole
from app.schemas.template_structure import OptionItem

# ----- Request schemas -----


def _reject_client_verification(field_name: str, v: dict[str, Any] | None) -> dict[str, Any] | None:
    # The Verified-mode verdict is server-written provenance (the
    # ``source_user_id`` precedent): a client-sent copy is a loud 422,
    # never a silently-stored forgery. Guarded on BOTH remaining write bags
    # (decision / consensus) so the key cannot be smuggled into the agreement
    # mechanism from any side; the proposal bag went with the /proposals route
    # (ADR-0019). Known residual: a reviewer can
    # still UPDATE a stored row's value bag directly via PostgREST under the
    # baseline RLS policies — tracked as a follow-up; this gate covers the
    # API surface.
    if v is not None and "verification" in v:
        raise ValueError(
            f"{field_name}.verification is server-written provenance and cannot be client-supplied"
        )
    return v


class CreateRunRequest(BaseModel):
    project_id: UUID
    article_id: UUID
    project_template_id: UUID
    parameters: dict[str, Any] | None = None


class CreateDecisionRequest(BaseModel):
    expected_current_decision_id: UUID | None = Field(
        default=None,
        description=(
            "The caller's latest decision on this question as they know it, null when they know "
            "of none. Another one refuses with `DECISION_CONFLICT`, unless it holds this same "
            "answer. Leave the field out to write whatever is there."
        ),
    )
    instance_id: UUID
    field_id: UUID
    decision: str = Field(pattern="^(accept_proposal|reject|edit)$")
    proposal_record_id: UUID | None = None
    value: dict[str, Any] | None = None
    rationale: str | None = None

    @field_validator("value")
    @classmethod
    def _reject_server_owned_verification(cls, v: dict[str, Any] | None) -> dict[str, Any] | None:
        return _reject_client_verification("value", v)


class RunCoordinate(BaseModel):
    """One question of one entry on a run's form."""

    instance_id: UUID
    field_id: UUID


class KeepPublishedRequest(BaseModel):
    """The questions whose previously published value the caller keeps as their own answer."""

    coordinates: list[RunCoordinate] = Field(min_length=1, max_length=2000)


class CreateConsensusRequest(BaseModel):
    instance_id: UUID
    field_id: UUID
    mode: str = Field(pattern="^(select_existing|manual_override)$")
    selected_decision_id: UUID | None = None
    value: dict[str, Any] | None = None
    rationale: str | None = None
    seen_consensus_id: UUID | None = Field(
        None,
        description=(
            "The consensus decision the client showed for this question, null when it showed "
            "none. Another one made since is not overridden: 409 (CONSENSUS_SETTLED_MEANWHILE). "
            "Left out, nothing is checked."
        ),
    )

    @field_validator("value")
    @classmethod
    def _reject_server_owned_verification(cls, v: dict[str, Any] | None) -> dict[str, Any] | None:
        return _reject_client_verification("value", v)


class AdvanceStageRequest(BaseModel):
    target_stage: str = Field(
        pattern="^(pending|extract|consensus|finalized|cancelled)$",
    )


class PublishRequest(BaseModel):
    """What the person knows when they publish a reopened article."""

    drop_published: int = Field(
        default=0,
        ge=0,
        description=(
            "How many answers of the published version this one leaves out. Publishing refuses "
            "with `PUBLISHED_VALUES_DROPPED` and the count in `details.count` when there are more."
        ),
    )


class MarkReadyRequest(BaseModel):
    """Toggle the caller's per-reviewer "I'm done extracting" flag for a run."""

    ready: bool = True


# ----- Response schemas -----


class ProposalRecordResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    run_id: UUID
    instance_id: UUID
    field_id: UUID
    source: str
    source_user_id: UUID | None
    proposed_value: dict[str, Any]
    confidence_score: float | None
    rationale: str | None
    created_at: datetime

    provenance: dict[str, Any] | None = None
    extraction_attempt_id: UUID | None = None
    generation_snapshot: dict[str, Any] | None = None


class ReviewerDecisionResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    run_id: UUID
    instance_id: UUID
    field_id: UUID
    reviewer_id: UUID
    decision: str
    proposal_record_id: UUID | None
    value: dict[str, Any] | None
    rationale: str | None
    created_at: datetime


class KeepPublishedResponse(BaseModel):
    """The decisions recorded. A question the caller had answered meanwhile is not among them."""

    decisions: list[ReviewerDecisionResponse]


class ConsensusDecisionResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    run_id: UUID
    instance_id: UUID
    field_id: UUID
    consensus_user_id: UUID
    mode: str
    selected_decision_id: UUID | None
    value: dict[str, Any] | None
    rationale: str | None
    created_at: datetime


class PublishedStateResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    run_id: UUID
    instance_id: UUID
    field_id: UUID
    value: dict[str, Any]
    published_at: datetime
    published_by: UUID
    version: int


class ConsensusResultResponse(BaseModel):
    consensus: ConsensusDecisionResponse
    published: PublishedStateResponse


OthersOnRun = Literal["none", "left", "team"]
OTHERS_DESCRIPTION = (
    "Who else has to do with the article. `none`: nobody else can answer, and nobody else did, "
    "so the caller finishes and publishes in one step. `left`: nobody else can answer any more, "
    "and somebody did, so the answers are compared first. `team`: somebody else can answer. "
    "Told only to whoever may start consensus; null for everybody else."
)


class RunReadyStateResponse(BaseModel):
    """Who has finished, of the people this run waits for. Advisory: it gates nothing.

    Expected (``reviewer_count``) are the members whose role is to review, and a
    manager who answered or finished here; with no reviewer, the managers.
    ``ready_count`` counts those of them who finished. That a manager did is told
    only to themselves and to a caller who sees the others' work (ADR-0012), and
    ``reviewers_ready`` holds only the caller's own entry for everybody else.
    ``answered_count`` counts those of them who answered, null for a caller who does
    not see the others' work."""

    ready_count: int
    answered_count: int | None
    reviewer_count: int
    reviewers_ready: list[UUID]


class RunSummaryResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    project_id: UUID
    article_id: UUID
    template_id: UUID
    kind: str
    version_id: UUID
    stage: str
    status: str
    hitl_config_snapshot: dict[str, Any]
    parameters: dict[str, Any]
    results: dict[str, Any]
    created_at: datetime


class ApproveFinalizeResponse(BaseModel):
    """Result of POST /runs/{id}/approve-finalize and /finish-and-publish: the finalized
    run + how many coords the approve-all step published."""

    run: RunSummaryResponse
    published_count: int


class RunDetailResponse(BaseModel):
    run: RunSummaryResponse
    proposals: list[ProposalRecordResponse]
    decisions: list[ReviewerDecisionResponse]
    consensus_decisions: list[ConsensusDecisionResponse]
    published_states: list[PublishedStateResponse]
    # Effective unblind for this caller on this run: can_see_peers OR finalized
    # OR (consensus AND arbitrator). The client shows the compare/evaluate-all
    # surface from this rather than re-deriving visibility. Set by
    # get_run_with_workflow_history from the same `unblinded` local that drives
    # the row filter, so it cannot drift from the actual filtering.
    peers_revealed: bool = False


class RunViewField(BaseModel):
    """A field in the frozen template snapshot, widened to every column the
    run-open form renders from. Sourced from the version snapshot (or the live
    table when the snapshot is a pre-0026 narrow one)."""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    name: str
    label: str
    description: str | None = None
    field_type: str
    is_required: bool
    validation_schema: Any | None = None
    # Canonical on read: a frozen snapshot keeps whatever option shape it was
    # published with, so every stored shape is normalized here.
    allowed_values: list[OptionItem] | None = None
    unit: str | None = None
    allowed_units: Any | None = None
    sort_order: int
    llm_description: str | None = None
    allow_other: bool = False
    other_label: str | None = None
    other_placeholder: str | None = None
    # ADR-0016 disposition flags; default False for pre-0038 snapshots.
    allows_not_applicable: bool = False
    allows_not_evaluated: bool = False
    # 0062, and the default is deliberately the OTHER way: a pre-0062 snapshot
    # carries no key and the marker was universal in that era, so absent means
    # available. False here would retro-disable it on every frozen snapshot.
    allows_no_information: bool = True
    # 0059 — the field whose value identifies an entry of a repeating group.
    # Read off THIS pinned shape by ``entity_key.key_field_of`` (the AI re-run
    # gate) and by the run form (the add-entry dialog labels its key input
    # with it). 0067 wrote the live flag into every earlier snapshot, so a
    # missing key here means false, not "unknown".
    is_entity_key: bool = False
    # 0101: the analysis mapping. The snapshot emits both keys only when set, so a
    # pre-0101 or unmapped field reads as None.
    analysis_role: AnalysisRole | None = None
    measure: str | None = None

    @field_validator("allowed_values", mode="before")
    @classmethod
    def _canonical_options(cls, raw: Any) -> list[dict[str, str]] | None:
        if raw is None:
            return None
        return normalize_options(raw) or None


class RunViewEntityType(BaseModel):
    """An entity type in the frozen template snapshot, with its fields embedded.

    Structure is ``parent_entity_type_id`` + ``cardinality`` (trees B5): a
    repeating section is an entry group and may own children at any depth.
    The array is flat, ordered by ``sort_order``.

    ``role`` is gone. Dropping only the frontend's mapping would have been
    SILENT — the backend would keep sending a key nobody read — so the field
    leaves the wire in the same change."""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    name: str
    label: str
    description: str | None = None
    # Entry noun of a repeating section (B-8, entry-group train); pre-B-8
    # snapshots lack the key -> None and consumers fall back to
    # DEFAULT_ENTRY_LABEL ("entry").
    entry_label: str | None = None
    parent_entity_type_id: UUID | None = None
    cardinality: str
    sort_order: int
    is_required: bool
    fields: list[RunViewField]


class RunViewCurrentValue(BaseModel):
    """The caller's current value for one (instance, field) coordinate, resolved
    server-side for review/consensus/finalized. ``value`` is the raw jsonb
    envelope (``{value, unit}`` or scalar) — the client unwraps it exactly as it
    did for ``loadValuesForUser``. Empty list for proposal/pending/cancelled."""

    instance_id: UUID
    field_id: UUID
    value: dict[str, Any] | None
    decision: str


class RunViewInstance(BaseModel):
    """A single extraction instance, sourced from extraction_instances and scoped
    to the run's (article_id, template_id) pair. The ``metadata`` ORM column maps
    to ``metadata_`` on the ORM object; ``validation_alias`` ensures
    ``model_validate(orm_obj)`` reads the right attribute while the JSON output
    key stays ``metadata``."""

    model_config = ConfigDict(from_attributes=True, populate_by_name=True)

    id: UUID
    entity_type_id: UUID
    parent_instance_id: UUID | None
    label: str
    sort_order: int
    metadata: dict[str, Any] = Field(validation_alias="metadata_")
    project_id: UUID
    article_id: UUID | None
    template_id: UUID
    created_by: UUID
    created_at: datetime
    updated_at: datetime


class RunViewDerivedInput(BaseModel):
    """One input feeding a derived judgment, as the rule consumed it.

    ``value`` is the display value: the judgment for a ``worst_domain`` row,
    the reviewer's RAW answer ("PN", a marker label) for a ``signaling_worst``
    row, None when unjudged/unanswered — which is exactly why the derived
    value shows a dash, so the client can name the blocking input instead of
    leaving the reviewer to hunt for it. ``contribution`` is uniformly the
    Low/High/Unclear the rule consumed from this row (None when it
    contributed nothing) — clients highlight and color by it with zero
    answer-mapping knowledge.

    ``state`` is set on a row that contributed nothing, and is the complement
    of ``contribution`` (never both). On a collapse-group row it is
    ``"unreported"`` when the study did not report that performance type — a
    legitimate outcome, not a gap — and ``"in-progress"`` when the group is
    only half-answered. A group has no stored answer, so ``value`` is always
    None there and this is the only thing telling the two apart: render them
    with different copy and tone, or a complete assessment looks unfinished.

    ``"out-of-scope"`` is the third value and the only one a PLAIN row carries:
    the template's scope rules took that section out of play for this study
    type, so there is nothing to answer and nothing to chase. It outranks the
    other two — render it as "Not applicable", never as unfinished work.
    """

    label: str
    value: str | None = None
    contribution: str | None = None
    state: str | None = None


class RunViewDerivedJudgment(BaseModel):
    """One computed judgment (never stored, never entered).

    Present only for templates whose ``schema`` JSONB declares a
    ``derived_judgments`` spec. Entries WITH ``target_field_id`` are
    RECOMMENDATIONS: the derived default for the assessor-owned stored field
    the ids point at (resolved against the run's frozen tree; None when the
    spec coordinate does not resolve). Entries without one are computed
    OVERALLS, whose paired Step-4 narrative field is ``summary_field_id``.
    ``value`` is None when the inputs are incomplete — the client renders
    that as an em dash, never as the most favourable judgment.

    ``rationale_required`` is True when the STORED judgment at
    ``target_field_id`` overrides ``value`` and ``rationale_field_id`` is
    still empty — the same rule, from the same code, that refuses the
    finalize (``DivergenceRationaleError``). It is computed over whatever
    value set the caller derived from, so on the reviewer's form it means
    "your answer owes an explanation" and at consensus "this run cannot
    finalize yet". The client must never recompute it: a second
    implementation is how the screen and the refusal come to disagree.
    """

    id: str
    label: str
    value: str | None = None
    rationale_required: bool = False
    inputs: list[RunViewDerivedInput] = Field(default_factory=list)
    target_entity_type_id: UUID | None = None
    target_field_id: UUID | None = None
    rationale_field_id: UUID | None = None
    summary_field_id: UUID | None = None


class RunViewRemovedDuplicate(BaseModel):
    """The article was removed as a duplicate: the review goes on in the article that stays.

    `takes_answers` is false when nobody had worked on it: every write is then refused with 409
    `ARTICLE_REMOVED_DUPLICATE`. Finishing, starting consensus and publishing always are.
    """

    title: str | None = Field(
        description="The title of this article, which no list shows any more."
    )
    kept_article_id: UUID
    kept_title: str | None
    takes_answers: bool


class RunViewResponse(RunDetailResponse):
    """``RunDetailResponse`` (run + blind-filtered workflow rows) plus the three
    pieces the run-open form needs server-side: the frozen entity_types tree,
    the caller's current_values, and the instances for the run's
    (article_id, template_id) scope."""

    entity_types: list[RunViewEntityType]
    current_values: list[RunViewCurrentValue]
    instances: list[RunViewInstance]
    # See RunReadyStateResponse; 0 in a run that is pending or cancelled.
    ready_count: int = 0
    answered_count: int | None = None
    reviewer_count: int = 0
    reviewers_ready: list[UUID] = Field(default_factory=list)
    others: OthersOnRun | None = Field(default=None, description=OTHERS_DESCRIPTION)
    removed_duplicate: RunViewRemovedDuplicate | None = None
    # Computed overalls (worst-domain over the domain judgments). Empty for
    # templates that declare no derivation spec — i.e. everything except
    # PROBAST+AI today.
    derived_judgments: list[RunViewDerivedJudgment] = Field(default_factory=list)
    # A plain dict on purpose: the rules shape is declared seed data with no
    # Pydantic model yet (backend readers go through derived_judgment_service,
    # the frontend through lib/qa/studyTypeScope.ts); modelling it is its own change.
    scope_rules: dict[str, Any] | None = Field(
        default=None,
        description="Scope rules frozen in the run's pinned template version (QA runs only).",
    )
    # The template-level instruction this run is PINNED to — read through the
    # same helper the AI prompts call, so the screen can never show a text the
    # model did not get. Kind-neutral (extraction runs carry the pin too);
    # None when the pinned version declares none.
    general_instructions: str | None = None
    # The project's review question this run is PINNED to. Its sibling above
    # exists so the screen can never show a text the model did not get — and
    # both blocks reach every prompt, so shipping only one of them would make
    # this response lie by omission. None when no AI call has run yet, or when
    # the review says nothing.
    review_question: str | None = None
    review_question_revision: int | None = Field(
        default=None,
        description=(
            "Protocol revision the pinned review question was built from; null when "
            "nothing is pinned yet or the pin predates revisions."
        ),
    )
    project_protocol_revision: int | None = Field(
        default=None, description="The project's protocol revision now."
    )
    review_question_drift: bool = Field(
        default=False,
        description=(
            "True when the project's protocol changed since this run pinned its review "
            "question; new runs use the current one."
        ),
    )


class RunReviewerProfile(BaseModel):
    """Display profile for a reviewer who participated in a run."""

    id: UUID
    full_name: str | None = None
    avatar_url: str | None = None


class RunReviewersResponse(BaseModel):
    """Who took part in a run, with their names.

    The distinct people behind its human proposals, reviewer decisions and
    consensus decisions. Only the caller while the others' work is hidden from
    them: a name here would tell that a colleague has begun.
    """

    reviewers: list[RunReviewerProfile]


# ----- Article-scoped run-resolution schemas -----


class ArticleRunRef(BaseModel):
    """Per-article run reference returned by POST /articles/form-runs.

    ``run_id`` is None when the article has no matching run.
    """

    article_id: UUID
    run_id: UUID | None


class FormRunsRequest(BaseModel):
    """Request body for POST /api/v1/articles/form-runs.

    Resolves the latest relevant run for each article_id in the batch.
    ``project_id`` is used for BOLA enforcement.
    """

    article_ids: list[UUID]
    template_id: UUID
    project_id: UUID
