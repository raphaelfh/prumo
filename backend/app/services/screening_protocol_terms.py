"""The key terms a protocol gives by itself, worked out at each read and never stored.

Few on purpose: a wrong word is underlined for the whole team on the first record, and each
person must hide it. So a sentence gives nothing: only a text of at most four words does, or
a plain list of such parts.
"""

from __future__ import annotations

import re
from collections.abc import Iterator
from dataclasses import dataclass

from app.schemas.project_protocol import PicotsSlotKey
from app.schemas.protocol_facts import ProtocolElement, ProtocolFacts, ProtocolGeneralCriteria
from app.services.protocol_facts_service import Side
from app.services.screening_term_match import fits_limits, shape_of, term_key

#: Of one part of a list, or of the whole text.
_MAX_WORDS = 4
#: Of a script written without spaces, where words cannot be counted.
_MAX_LETTERS = 8

_BETWEEN_PARTS = re.compile(r"[,;\u3001\uff0c\uff1b\u060c\u061b]")
_LEADING_JOIN = re.compile(r"^\s*(?:and|or|e|ou|y|o|u)\s+", re.IGNORECASE)


def _word_set(words: str) -> frozenset[str]:
    return frozenset(words.split())


#: In English, Portuguese and Spanish: one of these makes a part more than a name.
_NOT_A_NAME = _word_set(
    # and, or
    "and or e ou y o u "
    # comparisons
    "older younger more less least most over under above below than minimum maximum "
    "mais menos maior menor maiores menores minimo maximo acima abaixo "
    "mas mayor mayores minima maxima "
    # negations
    "no not non without nor never nao nem sem sin ni nunca"
)
#: Words of most records: a part made only of these marks everything.
_GENERAL = _word_set(
    "study studies trial trials patient patients participant participants human humans "
    "people person persons subject subjects paper papers article articles research review "
    "reviews treatment treatments "
    "estudo estudos ensaio ensaios paciente pacientes participante participantes humano "
    "humanos humana humanas pessoa pessoas artigo artigos pesquisa pesquisas revisao "
    "revisoes tratamento tratamentos "
    "estudio estudios ensayo ensayos persona personas articulo articulos investigacion "
    "tratamiento tratamientos"
)


@dataclass(frozen=True, slots=True)
class CriterionLine:
    id: str
    side: Side
    text: str
    element: PicotsSlotKey | None


@dataclass(frozen=True, slots=True)
class ProtocolTerm:
    text: str
    criterion_id: str | None = None
    criterion_text: str | None = None  # of an element, its label
    side: Side | None = None
    element: PicotsSlotKey | None = None


def protocol_criteria(facts: ProtocolFacts) -> list[CriterionLine]:
    """Each side's exact texts once, inclusion first, in the order the records show them.

    Two texts that differ only in case or spacing share one id.
    """
    groups: tuple[ProtocolElement | ProtocolGeneralCriteria, ...] = (*facts.elements, facts.general)
    lines: dict[tuple[Side, str], CriterionLine] = {}
    sides: tuple[Side, Side] = ("include", "exclude")
    for side in sides:
        for group in groups:
            element = group.key if isinstance(group, ProtocolElement) else None
            for criterion in group.include if side == "include" else group.exclude:
                line = CriterionLine(criterion.id, side, criterion.text, element)
                lines.setdefault((side, criterion.text), line)
    return list(lines.values())


def protocol_elements(facts: ProtocolFacts) -> list[ProtocolElement]:
    """The described elements without a criterion, which a person's term can name instead."""
    return [
        element
        for element in facts.elements
        if element.description and not element.include and not element.exclude
    ]


def protocol_terms(facts: ProtocolFacts) -> list[ProtocolTerm]:
    """The terms of the criteria, then of the descriptions, then the keywords as written."""
    found: dict[tuple[str, str | None, str | None], ProtocolTerm] = {}

    def add(term: ProtocolTerm) -> None:
        found.setdefault((term_key(term.text), term.criterion_id, term.element), term)

    for line in protocol_criteria(facts):
        for text in _names(line.text):
            add(ProtocolTerm(text, criterion_id=line.id, criterion_text=line.text, side=line.side))
    for element in facts.elements:
        for text in _names(element.description or ""):
            add(ProtocolTerm(text, criterion_text=element.label, element=element.key))
    for keyword in facts.keywords:
        if fits_limits(keyword):
            add(ProtocolTerm(keyword))
    return list(found.values())


def _names(text: str) -> Iterator[str]:
    """The names a text is made of: itself, or each part of a plain list; else nothing."""
    parts = [
        (_LEADING_JOIN.sub("", part, count=1) if at else part).strip(" \t\r\n.:")
        for at, part in enumerate(_BETWEEN_PARTS.split(text))
    ]
    shapes = [shape_of(part) for part in parts]
    if any(shape.words > _MAX_WORDS or shape.letters > _MAX_LETTERS for shape in shapes):
        return
    for part, shape in zip(parts, shapes, strict=True):
        words = term_key(part).lower().split()
        if (
            fits_limits(part)
            and shape.whole
            and not any(char.isnumeric() for char in part)
            and _NOT_A_NAME.isdisjoint(words)
            and not _GENERAL.issuperset(words)
        ):
            yield part
