"""The picked concepts of a strategy as a ClinicalTrials.gov expression. Pure.

Every term is one quoted phrase: inside quotes the service runs no operator, and it
adds the synonyms itself. So no field tag, descriptor, ``narrower`` flag or limit is
sent. An empty expression would return every study, and is never printed.
"""

from collections.abc import Collection
from dataclasses import dataclass
from typing import Literal
from urllib.parse import quote

from fastapi import status

from app.core.error_handler import AppError
from app.schemas.common import ApiErrorCode
from app.schemas.search_strategy import (
    BlocksStrategy,
    Concept,
    MeshTerm,
    NearbyTerm,
    StrategyDocument,
    TextStrategy,
)

#: The percent-encoded form; the service refuses an address above about 8,000 characters.
_MAX_ENCODED_CHARS = 6_500
_STRAIGHT_APOSTROPHE = str.maketrans("’‘ʼ", "'''")  # a curly one finds nothing
# Straight, curly, low, reversed, double prime and full width: the service may fold any to
# a straight one, which ends the phrase.
_DOUBLE_QUOTES = '"“”\u201e\u201f\u2033\uff02'

Reason = Literal[
    "text_strategy",
    "unknown_concept",
    "empty_concept",
    "double_quote",
    "backslash",
    "too_long",
    "unsendable",
]
_MESSAGES: dict[Reason, str] = {
    "text_strategy": "A strategy written as text cannot be sent to ClinicalTrials.gov",
    "unknown_concept": "A picked concept is not in the strategy",
    "empty_concept": "A picked concept has nothing to send",
    "double_quote": "A term has a double quotation mark",
    "backslash": "A term has a backslash",
    "too_long": "The search is too long to send",
    "unsendable": "A term has a character that cannot be sent",
}

#: ``(concept id, term as sent)``
Words = tuple[tuple[str, str], ...]


class RegisterExpressionError(AppError):
    """No expression can be printed. It points to a term by its place, never by its text."""

    def __init__(
        self, reason: Reason, concept_id: str | None = None, term_index: int | None = None
    ) -> None:
        super().__init__(
            code=ApiErrorCode.REGISTER_EXPRESSION_REFUSED.value,
            message=_MESSAGES[reason],
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            details={"reason": reason, "concept_id": concept_id, "term_index": term_index},
        )
        self.reason = reason
        self.concept_id = concept_id
        self.term_index = term_index


@dataclass(frozen=True)
class RegisterExpression:
    text: str
    words: Words  # sent, in the order of the expression
    left_out: Words  # terms with ``*``: the service drops the star and does not truncate
    as_phrase: Words  # nearby-words terms, searched as a phrase
    concepts: tuple[tuple[str, str], ...]  # ``(id, name)``, in the order of the strategy


def _sendable(text: str, concept_id: str | None = None, term_index: int | None = None) -> str:
    """``text`` as it goes between quotes: one space between words, straight apostrophes."""
    reason: Reason | None = None
    # Looked for, not caught: an encoding error holds the whole text.
    if any("\ud800" <= char <= "\udfff" for char in text):
        reason = "unsendable"
    elif any(char in _DOUBLE_QUOTES for char in text):
        reason = "double_quote"
    elif "\\" in text:
        reason = "backslash"
    if reason:
        raise RegisterExpressionError(reason, concept_id, term_index)
    return " ".join(text.split()).translate(_STRAIGHT_APOSTROPHE)


def _has_word(text: str) -> bool:
    return any(char.isalnum() for char in text)


def _quoted(text: str) -> str:
    return f'"{text}"'


def phrase(text: str) -> str:
    """``text`` alone as one quoted phrase."""
    sent = _sendable(text)
    if not _has_word(sent):
        raise RegisterExpressionError("empty_concept")
    return _quoted(sent)


def _terms_of(concept: Concept) -> list[tuple[str, bool]]:
    """``(text, nearby)`` of each distinct term; the first of a repeat, whatever its case."""
    found: dict[str, tuple[str, bool]] = {}
    for index, term in enumerate(concept.terms):
        raw = term.heading if isinstance(term, MeshTerm) else term.text
        text = _sendable(raw, concept.id, index)
        if _has_word(text):
            found.setdefault(text.casefold(), (text, isinstance(term, NearbyTerm)))
    return list(found.values())


def _picked(document: BlocksStrategy, concept_ids: Collection[str]) -> list[Concept]:
    wanted = set(concept_ids)
    if unknown := wanted - {concept.id for concept in document.concepts}:
        raise RegisterExpressionError("unknown_concept", min(unknown))
    if not wanted:
        raise RegisterExpressionError("empty_concept")
    return [concept for concept in document.concepts if concept.id in wanted]


def render_expression(
    document: StrategyDocument, concept_ids: Collection[str]
) -> RegisterExpression:
    """The picked concepts joined by AND, the terms of each by OR."""
    if isinstance(document, TextStrategy):
        raise RegisterExpressionError("text_strategy")
    concepts = _picked(document, concept_ids)
    blocks: list[str] = []
    words: list[tuple[str, str]] = []
    left_out: list[tuple[str, str]] = []
    as_phrase: list[tuple[str, str]] = []
    for concept in concepts:
        sent: list[str] = []
        for text, nearby in _terms_of(concept):
            if "*" in text:
                left_out.append((concept.id, text))
                continue
            sent.append(_quoted(text))
            words.append((concept.id, text))
            if nearby:
                as_phrase.append((concept.id, text))
        if not sent:
            raise RegisterExpressionError("empty_concept", concept.id)
        blocks.append(f"({' OR '.join(sent)})")
    expression = " AND ".join(blocks)
    if len(quote(expression, safe="")) > _MAX_ENCODED_CHARS:
        raise RegisterExpressionError("too_long")
    return RegisterExpression(
        text=expression,
        words=tuple(words),
        left_out=tuple(left_out),
        as_phrase=tuple(as_phrase),
        concepts=tuple((concept.id, concept.name) for concept in concepts),
    )
