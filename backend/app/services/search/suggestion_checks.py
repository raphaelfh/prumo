"""What of a model's reply may be offered to a person, each term with its count.

A string passes the validators of a typed term, or goes. A heading is offered only when
MeSH has it. The caller's session is not used: the role is read in sessions of their own,
closed before MeSH and PubMed are asked. No text of a term goes into a log or an error.
"""

from __future__ import annotations

import asyncio
import unicodedata
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from uuid import UUID

from pydantic import TypeAdapter
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_handler import ExternalServiceError, RateLimitError
from app.core.logging import get_logger
from app.llm.prompts.search_terms import SuggestionReply
from app.schemas.search_strategy import Concept, MeshTerm, TermCount, TermText, WordTerm
from app.services.mesh_client import MeshClient
from app.services.pubmed_import_service import NcbiEmailMissingError
from app.services.search.day_cache import DayCache
from app.services.search.mesh import exact_heading
from app.services.search.preview import OpenPubMed
from app.services.search.term_counts import count_terms

logger = get_logger(__name__)

#: The longest MeSH is asked for all the headings of one reply.
HEADINGS_SECONDS = 30

_TERM_TEXT: TypeAdapter[str] = TypeAdapter(TermText)


@dataclass(frozen=True, slots=True)
class Candidate:
    term: MeshTerm | WordTerm
    count: TermCount


@dataclass(frozen=True, slots=True)
class Checked:
    candidates: list[Candidate]
    unknown_headings: int  # MeSH has no such heading
    unchecked_headings: int  # MeSH did not answer, or was not asked


def _hides(text: str) -> bool:
    """It has an invisible or direction-changing character: it would not read as it is
    searched, or look like a term already held."""
    return any(unicodedata.category(char) == "Cf" for char in text)


def _new_texts(suggested: Iterable[str], held: Iterable[str]) -> list[str]:
    """The valid texts, each once, without those ``held``; case and spacing do not count."""
    seen = {text.casefold() for text in held}
    fresh = []
    for raw in suggested:
        if _hides(raw):
            continue
        try:
            text = _TERM_TEXT.validate_python(raw)
        except ValueError:
            continue
        if text.casefold() not in seen:
            seen.add(text.casefold())
            fresh.append(text)
    return fresh


async def _known_headings(
    db: AsyncSession,
    names: Sequence[str],
    held: Iterable[str],
    *,
    project_id: UUID,
    user_id: UUID,
    mesh: MeshClient,
) -> tuple[list[MeshTerm], int, int]:
    """MeSH's own headings for ``names``, how many it lacks, and how many went unchecked.

    ``held``: the descriptors the concept has. After the first failure, a spent quota or
    ``HEADINGS_SECONDS``, MeSH is not asked again.
    """
    descriptors = set(held)
    found: list[MeshTerm] = []
    unknown = 0
    deadline = asyncio.get_running_loop().time() + HEADINGS_SECONDS
    for place, name in enumerate(names):
        try:
            async with asyncio.timeout_at(deadline):
                heading = await exact_heading(
                    db, project_id=project_id, user_id=user_id, heading=name, client=mesh
                )
        except (ExternalServiceError, RateLimitError, TimeoutError) as error:
            unchecked = len(names) - place
            logger.warning(
                "search_suggestion.headings_unchecked",
                project_id=str(project_id),
                error_type=type(error).__name__,
                unchecked=unchecked,
            )
            return found, unknown, unchecked
        if heading is None:
            unknown += 1
        elif heading.descriptor not in descriptors:
            descriptors.add(heading.descriptor)
            found.append(
                MeshTerm(kind="mesh", heading=heading.heading, descriptor=heading.descriptor)
            )
    return found, unknown, 0


async def check_candidates(
    db: AsyncSession,
    *,
    project_id: UUID,
    user_id: UUID,
    reply: SuggestionReply,
    concept: Concept,
    mesh: MeshClient,
    open_client: OpenPubMed,
    cache: DayCache,
) -> Checked:
    """The headings, then the words, that ``concept`` does not have.

    Raises ``NotFoundError`` or ``AuthorizationError`` when the person may not search the
    project, also for an empty reply.
    """
    held = [term for term in concept.terms if isinstance(term, MeshTerm)]
    words = _new_texts(
        reply.words, [term.text for term in concept.terms if not isinstance(term, MeshTerm)]
    )
    headings, unknown, unchecked = await _known_headings(
        db,
        _new_texts(reply.headings, [term.heading for term in held]),
        [term.descriptor for term in held],
        project_id=project_id,
        user_id=user_id,
        mesh=mesh,
    )
    terms: list[MeshTerm | WordTerm] = [
        *headings,
        *(WordTerm(kind="word", text=word) for word in words),
    ]
    try:
        counts = await count_terms(
            db,
            project_id=project_id,
            user_id=user_id,
            terms=terms,
            open_client=open_client,
            cache=cache,
        )
    except NcbiEmailMissingError:
        counts = [TermCount(status="not_counted", count=None, skipped=False) for _ in terms]
    return Checked(
        candidates=[Candidate(*pair) for pair in zip(terms, counts, strict=True)],
        unknown_headings=unknown,
        unchecked_headings=unchecked,
    )
