"""What the question step asks the model for, and which candidates are usable.

The reply schema bounds nothing: each candidate is checked alone afterwards, and a
wrongly typed value is read as left out, so one bad value never costs the rest of a
paid call. A validation error here would carry the author's text, so it hides it.
"""

from __future__ import annotations

from typing import Any, Literal

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    TypeAdapter,
    ValidationError,
    field_validator,
)

from app.schemas.protocol_draft import (
    CANDIDATE_KEYWORDS,
    CandidateCondition,
    CandidateKeyword,
    ProtocolDraftCandidate,
)

_OFFERED_MAX = 3
_OFFERED_MIN = 2

_CONDITION: TypeAdapter[str] = TypeAdapter(CandidateCondition)
_KEYWORD: TypeAdapter[str] = TypeAdapter(CandidateKeyword)


class RawCandidate(BaseModel):
    """One candidate as the model wrote it. A field it left out drops only this one."""

    model_config = ConfigDict(extra="ignore", hide_input_in_errors=True)

    question: str = ""
    review_type: str = ""
    choose_if: str = ""
    assumes: str = ""
    condition: str = ""
    keywords: list[str] = Field(default_factory=list)

    @field_validator("question", "review_type", "choose_if", "assumes", "condition", mode="before")
    @classmethod
    def _text_or_nothing(cls, value: Any) -> str:
        return value if isinstance(value, str) else ""

    @field_validator("keywords", mode="before")
    @classmethod
    def _the_words_among(cls, value: Any) -> list[str]:
        return [word for word in value if isinstance(word, str)] if isinstance(value, list) else []


class QuestionReply(BaseModel):
    model_config = ConfigDict(extra="ignore", hide_input_in_errors=True)

    # Strict: it decides the ending, so only a boolean says it.
    answerable: bool = Field(strict=True)
    candidates: list[RawCandidate] = Field(default_factory=list)

    @field_validator("candidates", mode="before")
    @classmethod
    def _the_objects_among(cls, value: Any) -> list[Any]:
        if not isinstance(value, list | tuple):
            return []
        return [item for item in value if isinstance(item, dict | RawCandidate)]


def _passes(adapter: TypeAdapter[str], value: str) -> str | None:
    try:
        return adapter.validate_python(value)
    except ValidationError:
        return None


def _checked(raw: RawCandidate) -> ProtocolDraftCandidate | None:
    """``raw`` as it may be offered; a bad condition or keyword goes alone."""
    keywords = [word for item in raw.keywords if (word := _passes(_KEYWORD, item))]
    try:
        return ProtocolDraftCandidate.model_validate(
            {
                "question": raw.question,
                "review_type": raw.review_type,
                "choose_if": raw.choose_if,
                "assumes": raw.assumes,
                "condition": _passes(_CONDITION, raw.condition) or "",
                "keywords": keywords[:CANDIDATE_KEYWORDS],
            }
        )
    except ValidationError:
        return None


def usable_candidates(reply: QuestionReply) -> list[ProtocolDraftCandidate]:
    """The first three candidates that pass the checks, each question once."""
    kept: dict[str, ProtocolDraftCandidate] = {}
    for raw in reply.candidates:
        if candidate := _checked(raw):
            kept.setdefault(candidate.question.casefold(), candidate)
    return list(kept.values())[:_OFFERED_MAX]


def read_reply(
    reply: QuestionReply,
) -> tuple[Literal["clear", "vague", "unusable"], list[ProtocolDraftCandidate]]:
    """How the reply ends the step; candidates are offered only when the idea is vague."""
    if reply.answerable:
        return "clear", []
    candidates = usable_candidates(reply)
    if len(candidates) < _OFFERED_MIN:
        return "unusable", []
    return "vague", candidates
