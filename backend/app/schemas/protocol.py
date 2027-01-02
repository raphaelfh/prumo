"""The review protocol as one document, and the shapes that read and write it.

``ProtocolDocument`` is the tolerant read: stored rows can hold shapes written
before any bound existed, so nothing here is length-limited. ``ProtocolFieldsWrite``
is the bounded write: it reuses the bounds of ``project_protocol``.
"""

from __future__ import annotations

from datetime import datetime
from enum import StrEnum
from typing import Any, Literal, Self
from uuid import UUID

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    ModelWrapValidatorHandler,
    model_validator,
)
from pydantic import ValidationError as PydanticValidationError
from pydantic_core import InitErrorDetails

from app.core.redaction import schema_names
from app.schemas.common import refuse_nul
from app.schemas.project_ai_context import EligibilityCriteriaRead, PicotsSlots, StudyDesignRead
from app.schemas.project_details import ReviewTypeValue
from app.schemas.project_protocol import (
    EligibilityCriteria,
    PicotsSlotKey,
    PicotsSlotsWrite,
    ProtocolMetadata,
    StudyDesign,
)
from app.schemas.protocol_mark import ProtocolMarkRead, ProtocolMarks
from app.utils.nul import nul_path
from app.utils.opaque_cursor import INT4_MAX

ProtocolSection = Literal["question", "eligibility", "searches", "methods", "registration"]
ProtocolFieldKind = Literal["text", "list", "choice", "bool", "stage", "switch", "queries"]
ProtocolOrigin = Literal["edit", "ai_draft", "agent", "restore", "baseline", "external"]
ProtocolFieldValue = str | bool | list[str] | dict[str, str] | dict[str, dict[str, str]] | None

REVIEW_STAGE_PHASES = ("pilot", "searching", "screening", "extraction", "rob", "synthesis")
REVIEW_STAGE_STATES = ("not_started", "started", "completed")


def _not_started() -> dict[str, str]:
    return dict.fromkeys(REVIEW_STAGE_PHASES, "not_started")


class ProtocolMetadataRead(BaseModel):
    """``ProtocolMetadata`` without its bounds: the same 38 keys and defaults."""

    original_language_title: str = ""
    review_question: str = ""
    is_living_review: bool = False
    check_similar: str = ""
    additional_outcomes: str = ""
    study_date_restrictions: str = ""
    databases: list[str] = Field(default_factory=list)
    search_date_from: str = ""
    search_date_to: str = ""
    language_restrictions: str = ""
    database_queries: dict[str, dict[str, str]] = Field(default_factory=dict)
    other_id_methods: str = ""
    unpublished_studies: str = ""
    published_search_url: str = ""
    screening_plan: str = ""
    data_extraction_plan: str = ""
    rob_plan: str = ""
    data_synthesis_strategy: str = ""
    subgroups: str = ""
    reporting_bias: str = ""
    certainty: str = ""
    planned_ai_use: str = ""
    start_date: str = ""
    completion_date: str = ""
    review_stage: dict[str, str] = Field(default_factory=_not_started)
    review_status: str = ""
    publication_plans: str = ""
    named_contact: str = ""
    named_contact_email: str = ""
    organisational_affiliation: str = ""
    funding: str = ""
    conflicts_of_interest: str = ""
    country: str = ""
    registration_id: str = ""
    published_protocol_url: str = ""
    other_registration_details: str = ""
    same_author_existing_review: str = ""
    additional_info: str = ""


class ProtocolDocument(BaseModel):
    """Every protocol field, each in canonical form."""

    review_title: str = ""
    condition_studied: str = ""
    review_rationale: str = ""
    review_context: str = ""
    search_strategy: str = ""
    review_type: str | None = None
    review_keywords: list[str] = Field(default_factory=list)
    picots: PicotsSlots = Field(default_factory=PicotsSlots)
    eligibility_criteria: EligibilityCriteriaRead = Field(default_factory=EligibilityCriteriaRead)
    study_design: StudyDesignRead = Field(default_factory=StudyDesignRead)
    protocol_metadata: ProtocolMetadataRead = Field(default_factory=ProtocolMetadataRead)
    picots_enabled: bool = True


class ProtocolFieldsWrite(BaseModel):
    """The fields a caller may set; an omitted field is left as stored."""

    model_config = ConfigDict(extra="forbid")

    review_title: str = ""
    condition_studied: str = ""
    review_rationale: str = ""
    review_context: str = ""
    search_strategy: str = ""
    review_type: ReviewTypeValue | None = None
    review_keywords: list[str] = Field(default_factory=list)
    picots: PicotsSlotsWrite = Field(default_factory=PicotsSlotsWrite)
    eligibility_criteria: EligibilityCriteria = Field(default_factory=EligibilityCriteria)
    study_design: StudyDesign = Field(default_factory=StudyDesign)
    protocol_metadata: ProtocolMetadata = Field(default_factory=ProtocolMetadata)
    picots_enabled: bool = True

    @model_validator(mode="after")
    def _stage_is_whole(self) -> ProtocolFieldsWrite:
        if "review_stage" in self.protocol_metadata.model_fields_set and (
            self.protocol_metadata.review_stage.model_fields_set != set(REVIEW_STAGE_PHASES)
        ):
            raise ValueError("Send all six review stages.")
        return self


class ProtocolNeed(BaseModel):
    """One field the protocol needs, or one with a blank to fill, and whether it falls short."""

    key: str
    section: ProtocolSection
    minimum: int = Field(
        description="Non-blank items the field needs: 1 for a text, 0 for a field that is listed only "
        "because a starting text in it still has a [blank]."
    )
    missing: bool = Field(
        description="Too few items, or a [blank] of a starting text is still in the field."
    )


class ProtocolRead(BaseModel):
    """The protocol page in one read: the text, and what the page needs to draw it."""

    document: ProtocolDocument
    version: int | None = Field(description="The latest saved version, or null before any.")
    base_version: int = Field(
        description="The number a save made now is checked against and cut as: the latest "
        "version when the stored text equals it, the next one when it was changed outside."
    )
    revision: int = Field(description="The counter the AI context is checked against.")
    can_edit: bool
    is_empty: bool = Field(description="Nothing has been written to the protocol yet.")
    # Always sent; the default only makes it optional in the generated type, for an older API.
    is_unstarted: bool | None = Field(
        default_factory=lambda: None,
        description="Nothing but the search part has been written to the protocol.",
    )
    ai_fields: list[str] = Field(
        description="Fields whose text still comes from an AI and nobody has changed since."
    )
    labels: dict[str, str] = Field(description="The PICOTS slot labels for the review type.")
    preview: str | None = Field(description="The review question the AI is given, or null.")
    needs: list[ProtocolNeed] = Field(
        description="Every needed field, in document order, with whether it still falls short."
    )
    screening_began_at: datetime | None = Field(
        description="The first choice of who decides or the first screening answer, "
        "the earlier; null before."
    )
    review_type_chosen: bool = Field(
        description="Somebody chose the stored review type; false also when there is none."
    )
    more_slots: list[PicotsSlotKey] = Field(
        description="Slots that wait behind More details for this review type."
    )
    # Always sent; the default only makes it optional in the generated type, for an older API.
    marks: ProtocolMarks | None = Field(
        default_factory=lambda: None, description="Where the protocol stands: final or not."
    )
    word: bool = Field(
        default_factory=lambda: False,
        description="Whether this API can make the Word file of the saved protocol now.",
    )


class ProtocolTypeConfirm(BaseModel):
    """The review type the caller saw, to be recorded as chosen."""

    model_config = ConfigDict(extra="forbid")

    review_type: ReviewTypeValue


class ProtocolClash(BaseModel):
    """A field changed by somebody else since the caller read it, with its stored value."""

    key: str
    current: ProtocolFieldValue


class ProtocolSave(BaseModel):
    """One save of the page: the fields it sets, checked against the version it was read at."""

    model_config = ConfigDict(extra="forbid")

    base_version: int = Field(
        ge=1, description="The ``base_version`` of the read the fields were edited from."
    )
    fields: ProtocolFieldsWrite
    note: str | None = Field(
        default=None, max_length=500, description="Said in the history; blank is no note."
    )
    keep: list[ProtocolClash] = Field(
        default_factory=list,
        max_length=69,
        description='"Keep mine": the clashes a refusal showed, sent with the same fields and '
        "the same ``base_version``. A kept field is written only while its stored value is still "
        "the ``current`` shown; otherwise it clashes again. An entry for a field that does not "
        "clash does nothing.",
    )

    @model_validator(mode="before")
    @classmethod
    def _no_nul(cls, data: Any) -> Any:
        return refuse_nul(data)

    @model_validator(mode="after")
    def _keep_once(self) -> ProtocolSave:
        keys = [clash.key for clash in self.keep]
        if len(set(keys)) != len(keys):
            raise ValueError("keep names a field more than once.")
        return self


class ProtocolSearchSave(ProtocolSave):
    """One save of the search part of the protocol, with the query of the saved strategy.

    ``fields`` and ``keep`` hold fields of the searches section only. The query and, for a
    strategy of concepts, the dates and languages come from the strategy.
    """

    strategy_version: int = Field(
        ge=1, le=INT4_MAX, description="The saved version of the strategy that is on screen."
    )
    placement: Literal["replace", "append"] | None = Field(
        default=None,
        description="What to do with a text somebody typed: write the query in its place, or "
        "after it. Null: refuse it (STRATEGY_TEXT_TYPED).",
    )

    @model_validator(mode="before")
    @classmethod
    def _no_nul(cls, data: Any) -> Any:
        # Replaces the inherited one, whose message names the place: a key the caller made up.
        if nul_path(data) is not None:
            raise ValueError("Strings must not contain the NUL character (U+0000)")
        return data

    @model_validator(mode="wrap")
    @classmethod
    def _repeats_no_key(cls, data: Any, handler: ModelWrapValidatorHandler[Self]) -> Self:
        """The errors as they are, with ``*`` in their place for a key the caller made up."""
        try:
            return handler(data)
        except PydanticValidationError as refused:
            declared = schema_names(cls.model_json_schema())
            raise PydanticValidationError.from_exception_data(
                cls.__name__,
                [
                    InitErrorDetails(
                        type=error["type"],
                        loc=tuple(
                            part if isinstance(part, int) or part in declared else "*"
                            for part in error["loc"]
                        ),
                        input=None,
                        ctx=error.get("ctx", {}),
                    )
                    for error in refused.errors()
                ],
            ) from None


class ProtocolRefusalCode(StrEnum):
    """Why a protocol write returned 409.

    Slice-local, like ``ProjectDetailsRefusalCode``: one surface's outcome, not
    part of the cross-cutting ``ApiErrorCode`` vocabulary."""

    FIELD_CLASH = "FIELD_CLASH"
    STALE_VERSION = "STALE_VERSION"
    STRATEGY_TEXT_TYPED = "STRATEGY_TEXT_TYPED"


class ProtocolRefusalDetails(BaseModel):
    base_version: int = Field(
        description="The number the stored protocol has now. It tells the client its view is "
        "old, and a restore is sent with it. Never resend a refused save with it: that would "
        "overwrite what others saved; use ``keep`` instead."
    )
    clashes: list[ProtocolClash]


class ProtocolRefusalError(BaseModel):
    code: ProtocolRefusalCode
    message: str
    details: ProtocolRefusalDetails


class ProtocolRefusalResponse(BaseModel):
    """The 409 body, declared so the generated client types ``details.clashes``."""

    ok: bool = False
    error: ProtocolRefusalError
    trace_id: str | None = None


class ProtocolStrategyChangedError(BaseModel):
    code: Literal["STRATEGY_CHANGED"]
    message: str
    details: None = None


class ProtocolStrategyChangedResponse(BaseModel):
    """The 409 body when the strategy is not the version sent: there is nothing to compare."""

    ok: bool = False
    error: ProtocolStrategyChangedError
    trace_id: str | None = None


class ProtocolRestore(BaseModel):
    """Restore an old version: checked against the version the caller read."""

    model_config = ConfigDict(extra="forbid")

    base_version: int = Field(
        ge=1, description="The ``base_version`` of the read the restore was chosen from."
    )


class ProtocolVersionRead(BaseModel):
    """What one version says about itself, without its text."""

    number: int
    origin: ProtocolOrigin
    author_id: UUID | None
    author_name: str | None = Field(description="The author's name; kept after they left.")
    author_is_member: bool = Field(description="The author is still a member of the project.")
    agent_connection_id: UUID | None
    agent_name: str | None = Field(description="Untrusted text the agent gave itself.")
    note: str | None
    restored_from: int | None
    protocol_revision: int = Field(description="The counter as this version left it.")
    changed_fields: list[str]
    created_at: datetime


class ProtocolVersionPage(BaseModel):
    """A page of versions, newest first."""

    items: list[ProtocolVersionRead]
    next_before: int | None = Field(
        description="Pass as ``before`` for the next page; null on the last."
    )
    screening_began_at: datetime | None = Field(
        description="The first choice of who decides or the first screening answer, "
        "the earlier; null before."
    )
    marks: list[ProtocolMarkRead] = Field(
        default_factory=list,
        description="The marks on the versions of this page, oldest first.",
    )


class ProtocolFieldChange(BaseModel):
    key: str
    before: ProtocolFieldValue
    after: ProtocolFieldValue


class ProtocolVersionDetail(BaseModel):
    """One version: its text as it stood, and what it changed from the one before."""

    version: ProtocolVersionRead
    document: ProtocolDocument
    changes: list[ProtocolFieldChange]
