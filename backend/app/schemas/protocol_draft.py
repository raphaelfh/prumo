"""Wire shapes of the AI draft of a protocol."""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Any, Literal
from uuid import UUID

from pydantic import (
    BaseModel,
    BeforeValidator,
    ConfigDict,
    Field,
    StringConstraints,
    model_validator,
)

from app.schemas.project_details import ReviewTypeValue

DRAFT_MAX_CHARS = 60_000
#: A text this long is a pasted protocol; a shorter one is an idea.
PROTOCOL_MIN_CHARS = 1_000
CANDIDATE_KEYWORDS = 8

DraftErrorCode = Literal[
    "MISSING_API_KEY",
    "ENGINE_RETIRED",
    "LLM_ENDPOINT_UNAVAILABLE",
    "INVALID_OUTPUT",
    "TIMEOUT",
    "STOPPED",
    "ACCESS_LOST",
    "DRAFT_FAILED",
    "DRAFTED_AGAIN",
    "QUESTION_CHANGED",
    "SCREENING_BEGUN",
    "PROTOCOL_FINAL",
    "PROTOCOL_QUESTION_LIMIT",
]
DraftKind = Literal["ask", "draft", "suggest"]
UseKind = Literal["draft", "question"]
DraftOutcome = Literal["done", "nothing", "failed", "asked"]
SkipReason = Literal["too_long", "invalid", "not_in_text"]
EngineProblem = Literal[
    "MISSING_API_KEY",
    "ENGINE_RETIRED",
    "OWN_ENGINE_RETIRED",
    "LLM_ENDPOINT_UNAVAILABLE",
    "PROTOCOL_DRAFT_LIMIT",
]


def _without_nul(value: Any) -> Any:
    # Text copied from a PDF often carries NULs, which Postgres cannot store.
    return value.replace("\x00", "") if isinstance(value, str) else value


# NUL, the zero-width space and the bidi controls: nobody sees them, and the controls
# reorder what is read. The joiners U+200C and U+200D stay: some languages need them.
_UNSEEN = dict.fromkeys([0x00, 0x200B, *range(0x202A, 0x202F), *range(0x2066, 0x206A)])


def _one_line(value: Any) -> Any:
    return " ".join(value.translate(_UNSEEN).split()) if isinstance(value, str) else value


_Line = BeforeValidator(_one_line)
CandidateCondition = Annotated[str, StringConstraints(max_length=120), _Line]
CandidateKeyword = Annotated[str, StringConstraints(min_length=1, max_length=80), _Line]


class ProtocolDraftCandidate(BaseModel):
    """A question offered to choose from. It carries no claim, score or rank."""

    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)

    question: Annotated[str, StringConstraints(min_length=1, max_length=400), _Line]
    review_type: ReviewTypeValue
    choose_if: Annotated[str, StringConstraints(min_length=1, max_length=200), _Line]
    assumes: Annotated[str, StringConstraints(min_length=1, max_length=300), _Line]
    condition: CandidateCondition
    keywords: list[CandidateKeyword] = Field(max_length=CANDIDATE_KEYWORDS)


class ProtocolDraftChoice(BaseModel):
    """One of the questions a draft ended with."""

    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)

    draft_id: UUID = Field(description="The draft that asked.")
    index: int = Field(ge=0, le=2, description="Which of its questions, from 0.")


class ProtocolDraftStart(BaseModel):
    """What to draft from: a text (a question, an idea or a protocol), or the question
    chosen from those an earlier idea was asked. Exactly one of the two.

    ``request_id`` is made by the client, one per text or choice: a repeated start with the
    same id answers with the draft it already made and never runs another.
    """

    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)

    text: (
        Annotated[
            str,
            StringConstraints(strip_whitespace=True, min_length=1, max_length=DRAFT_MAX_CHARS),
            BeforeValidator(_without_nul),
        ]
        | None
    ) = None
    request_id: UUID
    # A factory: a published default makes the generated client type require the key, and
    # the page must not send it to an API that does not know it.
    kind: DraftKind = Field(
        default_factory=lambda: "draft",
        description="``ask``: an idea that is vague may end with questions to choose from "
        "instead of a draft. ``suggest``: other questions than the protocol's, never a "
        "draft; takes a ``text`` and ``again``. Left out: ``draft``.",
    )
    choice: ProtocolDraftChoice | None = None
    again: UUID | None = Field(
        default_factory=lambda: None,
        description="The caller's own idea draft this start reconsiders: the new draft may "
        "replace text idea drafts wrote. Not with ``ask``, nor with a text as long as a "
        "protocol.",
    )

    @model_validator(mode="after")
    def _one_source(self) -> ProtocolDraftStart:
        if (self.text is None) == (self.choice is None):
            raise ValueError("Send either a text or a choice.")
        if self.choice is not None and self.kind != "draft":
            raise ValueError("A choice is always drafted.")
        if self.kind == "suggest" and self.again is None:
            raise ValueError("A suggestion names the draft it reconsiders.")
        if self.again is not None:
            if self.kind == "ask":
                raise ValueError("Drafting again never asks.")
            if self.text is not None and len(self.text) >= PROTOCOL_MIN_CHARS:
                raise ValueError("Drafting again takes an idea, not a protocol.")
        return self


class ProtocolDraftSkipped(BaseModel):
    """A field the AI answered and the draft left empty. It never quotes the answer."""

    key: str
    reason: SkipReason | None = Field(
        description="``too_long`` or ``invalid``: the field cannot hold the answer. "
        "``not_in_text``: the fact is not in the text sent. Null when none was stored."
    )


class ProtocolDraftAsk(BaseModel):
    """The questions an idea was asked, for its author to choose from."""

    draft_id: UUID = Field(description="The draft that asked: what a choice names.")
    candidates: list[ProtocolDraftCandidate]
    version: int = Field(
        description="The latest protocol version the questions still stand at; for "
        "suggestions (``again.ask``), the version they were made at. 0: none."
    )


class ProtocolDraftAgain(BaseModel):
    """What the caller may reconsider: only for the author of the last idea draft."""

    draft_id: UUID = Field(description="What a start sends as ``again``.")
    version: int = Field(description="The protocol version this was read at.")
    idea: str = Field(description="The idea as the caller last used it.")
    ask: ProtocolDraftAsk | None = Field(description="The newest suggestions; null: none.")
    questions_until: datetime | None = Field(
        description="No question use is left on the deployment's key until then; null: one "
        "is, the key is the caller's own or the project's, or no engine is usable."
    )


class ProtocolDraftRead(BaseModel):
    """One AI draft of the protocol, as one caller sees it."""

    id: UUID
    request_id: UUID | None = Field(description="The id its author sent; null for anybody else.")
    status: Literal["running", "done", "nothing", "failed", "asked"]
    # A factory, here and below: the previous API sends none of these keys, so the generated
    # client type must not require them.
    kind: DraftKind = Field(default_factory=lambda: "draft")
    reading: bool = Field(
        default_factory=lambda: False,
        description="The caller's own draft is still deciding whether to ask which question "
        "is meant. False for anybody else's.",
    )
    source: Literal["idea", "protocol"]
    mine: bool
    author_name: str | None
    created_at: datetime
    error_code: DraftErrorCode | None
    version: int | None
    filled: list[str]
    skipped: list[ProtocolDraftSkipped]
    input_text: str | None = Field(
        description="The caller's own unused text. Null for a suggestion or a redraw while "
        "``again`` is set (the idea is there) and while a draft runs."
    )
    ask: ProtocolDraftAsk | None = Field(
        default_factory=lambda: None,
        description="The caller's own questions, while nothing was saved since they were "
        "made; also on a draft chosen from them that gave back nothing. Never suggestions: "
        "those are in ``again``.",
    )
    replaces: bool = Field(
        default_factory=lambda: False,
        description="It draws again, from a chosen question or from the caller's own words, and "
        "may replace text idea drafts wrote. False for a suggestion.",
    )
    kept_fields: list[str] = Field(
        default_factory=list,
        description="On the caller's own redraw that wrote: the fields it left because a "
        "person wrote them. Empty for anybody else.",
    )


class ProtocolDraftEngine(BaseModel):
    """What the caller's next draft runs on."""

    model: str = Field(description="The model's name as people read it.")
    daily_limit: int | None = Field(
        description="On the deployment's key: how many drafts one person may start in 24 "
        "hours. Null on a key of the caller's own or of the project."
    )


class ProtocolDraftState(BaseModel):
    """Whether the caller can start a draft, the latest one, and their own unused text."""

    asks: bool = Field(
        default_factory=lambda: True,
        description="This API can ask which question is meant: a start may send ``kind`` and "
        "``choice``. Always true.",
    )
    engine_problem: EngineProblem | None = Field(
        description="Why the caller cannot start a draft now. ``PROTOCOL_DRAFT_LIMIT``: they "
        "used all of theirs on the deployment's key; ``limit_until`` says when the next is free. "
        "``OWN_ENGINE_RETIRED``: their own choice for the project is gone, not the project's."
    )
    engine: ProtocolDraftEngine | None = Field(
        description="Null while a problem with the engine stops a draft."
    )
    limit_until: datetime | None = Field(description="Set only with ``PROTOCOL_DRAFT_LIMIT``.")
    draft: ProtocolDraftRead | None
    kept: ProtocolDraftRead | None = Field(
        description="The caller's own draft that gave back nothing, or their suggestion, "
        "when another person's draft is the latest; ``input_text`` says when its text comes "
        "with it. In the answer to a start: the draft of "
        "that request, when it is not ``draft``."
    )
    again: ProtocolDraftAgain | None = Field(
        default_factory=lambda: None,
        description="Set while the caller may try another question; null while a draft runs, "
        "their own suggestion aside.",
    )
