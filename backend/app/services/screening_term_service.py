"""Key terms: which ones a person may see, and what they may do with them.

``visible_terms`` is THE only reader. While two people decide in any phase, or nobody has
chosen, a colleague's term leaves this module only for a read beside a record that
``reveals_peers`` opens to the caller, and only by what was done beside no record or beside
another record open to them. Nothing else tells that there is more: no count, no name, no
other error, and the same queries run in both cases.

A row is one thing a person did; the newest that counts for the reader says whether the term
is in use. Nobody changes what a colleague sees: taking a term out of use is for its author
(``owned_term``), and anybody else hides the word for themselves.
"""

from __future__ import annotations

import unicodedata
from collections.abc import Callable, Iterable, Sequence
from dataclasses import dataclass
from typing import Any, cast
from uuid import UUID, uuid4

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_handler import NotFoundError, ValidationError
from app.models.screening import FULL_TEXT, TITLE_ABSTRACT
from app.models.screening_term import ScreeningTerm
from app.repositories.screening_term_repository import ScreeningTermRepository
from app.schemas.common import ApiErrorCode
from app.schemas.project_protocol import PicotsSlotKey
from app.schemas.protocol_facts import ProtocolFacts
from app.schemas.screening import ScreeningAssignmentRef, ScreeningPhase
from app.schemas.screening_terms import (
    HiddenKeyTerm,
    KeyTermAdd,
    KeyTermChange,
    KeyTermCriterion,
    KeyTermElement,
    KeyTermHide,
    KeyTermRead,
    KeyTermsRead,
    KeyTermUse,
)
from app.services.advisory_locks import take_advisory_xact_lock
from app.services.profile_names import profile_names
from app.services.protocol_facts_service import Side, protocol_facts
from app.services.screening_assignment_states import (
    AssignmentSnapshot,
    assignment_states,
    load_assignments,
)
from app.services.screening_errors import ScreeningStateError
from app.services.screening_outcome import reveals_peers
from app.services.screening_policy import ProjectPolicy, load_policy
from app.services.screening_protocol_terms import (
    protocol_criteria,
    protocol_elements,
    protocol_terms,
)
from app.services.screening_review_service import AssignmentNotFoundError
from app.services.screening_settings import ScreeningRoles, screening_roles
from app.services.screening_term_match import fits_limits, term_key

#: Of one person in one project, in use.
MAX_TERMS = 200

_IN_USE = ("added", "restored", "used")
_PHASES: tuple[ScreeningPhase, ScreeningPhase] = (TITLE_ABSTRACT, FULL_TEXT)
#: The joiners of some scripts: unseen, but part of how a word is written.
_JOINERS = "\u200c\u200d"


@dataclass(frozen=True, slots=True)
class Word:
    """A word with what it is a word of: one criterion, one element, or neither."""

    text: str
    criterion_id: str | None = None
    criterion_text: str | None = None
    side: Side | None = None
    element: PicotsSlotKey | None = None

    @property
    def same(self) -> tuple[str, str | None, str | None]:
        """Equal for two words that are one term."""
        return term_key(self.text), self.criterion_id, self.element

    def columns(self) -> dict[str, Any]:
        return {
            "term": self.text,
            "term_key": term_key(self.text),
            "criterion_id": self.criterion_id,
            "criterion_text": self.criterion_text,
            "side": self.side,
            "element": self.element,
        }


@dataclass(frozen=True, slots=True)
class Term:
    id: UUID
    person_id: UUID | None
    word: Word
    in_use: bool
    from_ai: bool


def _word_of(row: ScreeningTerm) -> Word:
    return Word(
        cast(str, row.term),  # the CHECK "shape" gives every such row its word
        row.criterion_id,
        row.criterion_text,
        cast("Side | None", row.side),
        cast("PicotsSlotKey | None", row.element),
    )


def _terms(rows: Iterable[ScreeningTerm]) -> list[Term]:
    """What the rows say of each term, in the order the terms first appear."""
    by_id: dict[UUID, list[ScreeningTerm]] = {}
    for row in rows:
        if row.term_id is not None:
            by_id.setdefault(row.term_id, []).append(row)
    terms = []
    for term_id, done in by_id.items():
        named = [row for row in done if row.kind in _IN_USE]
        if named:  # a removal can count for a reader while the add does not
            terms.append(
                Term(
                    id=term_id,
                    person_id=done[0].person_id,
                    word=_word_of(named[-1]),
                    in_use=done[-1].kind in _IN_USE,
                    from_ai=named[0].kind == "used",
                )
            )
    return terms


def _protocol_words(facts: ProtocolFacts) -> list[Word]:
    return [
        Word(term.text, term.criterion_id, term.criterion_text, term.side, term.element)
        for term in protocol_terms(facts)
    ]


def one_person_decides(policy: ProjectPolicy) -> bool:
    """One person in every phase in use; ``False`` while nobody has chosen."""
    chosen = [policy.phase(phase).current for phase in _PHASES]
    in_use = [decides for decides in chosen if decides not in (None, "none")]
    return bool(in_use) and all(decides == "one_person" for decides in in_use)


@dataclass(frozen=True, slots=True)
class _View:
    """One person's reading of a project's terms, at home or beside a record."""

    facts: ProtocolFacts
    roles: ScreeningRoles
    blind: bool
    own: list[Term]  # every one, in use or not
    protocol: list[Word]
    colleagues: list[Term]  # in use, by what counts for the person
    hidden: dict[tuple[str, str | None, str | None], Word]
    shown_again: set[tuple[str, str | None, str | None]]
    names: dict[UUID, str | None]

    @property
    def not_mine(self) -> dict[tuple[str, str | None, str | None], Word]:
        """The words the person may hide: the protocol's, then the colleagues' in sight."""
        found: dict[tuple[str, str | None, str | None], Word] = {}
        for word in (*self.protocol, *(term.word for term in self.colleagues)):
            found.setdefault(word.same, word)
        return found


async def _states(
    db: AsyncSession, project_id: UUID, policy: ProjectPolicy, ids: Sequence[UUID]
) -> dict[UUID, AssignmentSnapshot]:
    """The live ones of the given records, of either phase; the same queries for any ``ids``."""
    states: dict[UUID, AssignmentSnapshot] = {}
    for phase in _PHASES:
        loaded = await load_assignments(
            db, project_id=project_id, phase=phase, assignment_ids=ids, every_phase=True
        )
        states |= {
            assignment_id: snapshot
            for assignment_id, snapshot in loaded.states(phase, policy).items()
            if assignment_id in ids
        }
    return states


def _what_counts(
    states: dict[UUID, AssignmentSnapshot],
    open_to_me: Callable[[AssignmentSnapshot | None], bool],
    *,
    blind: bool,
) -> Callable[[ScreeningTerm], bool]:
    """Whether a colleague's row counts for the reader."""

    def counts(row: ScreeningTerm) -> bool:
        if row.assignment_id is None:
            return True
        beside = states.get(row.assignment_id)
        if blind:
            return open_to_me(beside)
        # One person decides: an answer that may still be taken back holds what was done with it.
        return beside is None or beside.state.phase != "held"

    return counts


async def _view(
    db: AsyncSession, *, project_id: UUID, person_id: UUID, ref: ScreeningAssignmentRef | None
) -> _View:
    """Raises ``AssignmentNotFoundError`` when the record has no live state."""
    facts = await protocol_facts(db, project_id)
    policy = await load_policy(db, project_id)
    roles = await screening_roles(db, project_id, person_id)
    rows = await ScreeningTermRepository(db).rows(project_id)
    beside = {row.assignment_id for row in rows if row.assignment_id is not None}
    if ref is not None:
        beside.add(ref.id)
    states = await _states(db, project_id, policy, sorted(beside))
    # Of every author, seen or not: the names asked for tell nothing.
    names = await profile_names(db, {row.person_id for row in rows if row.person_id is not None})
    if ref is not None and ref.id not in states:
        raise AssignmentNotFoundError

    def open_to_me(snapshot: AssignmentSnapshot | None) -> bool:
        return snapshot is not None and reveals_peers(
            snapshot.state,
            seated=snapshot.seats(person_id),
            is_arbitrator=roles.can_arbitrate,
            can_review=roles.can_review,
        )

    mine = [row for row in rows if row.person_id == person_id]
    blind = not one_person_decides(policy)
    colleagues: list[Term] = []
    if not blind or (ref is not None and open_to_me(states[ref.id])):
        counts = _what_counts(states, open_to_me, blind=blind)
        theirs = [row for row in rows if row.person_id != person_id and counts(row)]
        colleagues = [term for term in _terms(theirs) if term.in_use]
    hiding = {_word_of(row).same: row for row in mine if row.kind in ("hidden", "shown")}
    return _View(
        facts=facts,
        roles=roles,
        blind=blind,
        own=_terms(mine),
        protocol=_protocol_words(facts),
        colleagues=colleagues,
        hidden={same: _word_of(row) for same, row in hiding.items() if row.kind == "hidden"},
        shown_again={same for same, row in hiding.items() if row.kind == "shown"},
        names=names,
    )


def _read(
    word: Word,
    *,
    own: Term | None = None,
    colleague: Term | None = None,
    names: dict[UUID, str | None] | None = None,
) -> KeyTermRead:
    term = own or colleague
    author = colleague.person_id if colleague else None
    return KeyTermRead(
        id=own.id if own else None,
        text=word.text,
        origin="protocol" if term is None else "ai" if term.from_ai else "person",
        criterion_id=word.criterion_id,
        criterion_text=word.criterion_text,
        element=word.element,
        mine=own is not None,
        added_by=(names or {}).get(author) if author else None,
    )


async def visible_terms(
    db: AsyncSession, *, project_id: UUID, person_id: UUID, ref: ScreeningAssignmentRef | None
) -> KeyTermsRead:
    """THE terms the person may see now: at home, or beside the record ``ref``.

    Their own, the protocol's and the colleagues' in sight, each word of a criterion once,
    in that order; what they hid is left out. No membership is checked here.
    """
    view = await _view(db, project_id=project_id, person_id=person_id, ref=ref)
    terms = {t.word.same: _read(t.word, own=t) for t in view.own if t.in_use}
    others = [
        *((word, None) for word in view.protocol),
        *((term.word, term) for term in view.colleagues),
    ]
    for word, term in others:
        if word.same not in view.hidden:
            terms.setdefault(word.same, _read(word, colleague=term, names=view.names))
    return KeyTermsRead(
        criteria=[
            KeyTermCriterion(id=line.id, side=line.side, text=line.text, element=line.element)
            for line in protocol_criteria(view.facts)
        ],
        elements=[
            KeyTermElement(key=element.key, label=element.label)
            for element in protocol_elements(view.facts)
        ],
        terms=list(terms.values()),
        hidden=[
            HiddenKeyTerm(
                text=word.text,
                criterion_id=word.criterion_id,
                criterion_text=word.criterion_text,
                element=word.element,
            )
            for word in view.hidden.values()
        ],
        can_add=view.roles.can_review,
        own_until_answered=view.blind,
    )


async def own_words(db: AsyncSession, *, project_id: UUID, person_id: UUID) -> list[Word]:
    """The person's own terms in use, whatever they were added beside."""
    rows = await ScreeningTermRepository(db).rows(project_id)
    own = _terms(row for row in rows if row.person_id == person_id)
    return [term.word for term in own if term.in_use]


async def words_in_use(db: AsyncSession, *, project_id: UUID, person_id: UUID) -> list[Word]:
    """Their own and the protocol's: what is "already a key term" for them."""
    own = await own_words(db, project_id=project_id, person_id=person_id)
    return [*own, *_protocol_words(await protocol_facts(db, project_id))]


async def live_record(db: AsyncSession, ref: ScreeningAssignmentRef) -> AssignmentSnapshot:
    """The record's state, or ``AssignmentNotFoundError`` when it has none now."""
    states = await assignment_states(
        db,
        project_id=ref.project_id,
        phase=ref.phase,
        policy=await load_policy(db, ref.project_id),
        assignment_ids=[ref.id],
    )
    if ref.id not in states:
        raise AssignmentNotFoundError
    return states[ref.id]


def clean_word(text: str) -> str:
    """The word as it reads: no unseen characters, single spaces, bare ends."""
    seen = "".join(
        " " if unicodedata.category(char) == "Cc" else char
        for char in text
        if unicodedata.category(char) != "Cf" or char in _JOINERS
    )
    words = " ".join(seen.split())
    at = [place for place, char in enumerate(words) if unicodedata.category(char)[0] in "LMN"]
    return words[at[0] : at[-1] + 1] if at else ""


def _in_protocol(facts: ProtocolFacts, body: KeyTermAdd, text: str) -> Word:
    """The word with the words of today of what it names."""
    if body.criterion_id is not None:
        for line in protocol_criteria(facts):
            if line.id == body.criterion_id:
                return Word(text, line.id, line.text, line.side)
    elif body.element is not None:
        for element in facts.elements:
            if element.key == body.element:
                return Word(text, criterion_text=element.label, element=element.key)
    else:
        return Word(text)
    raise ScreeningStateError(
        ApiErrorCode.CRITERION_CHANGED, "The protocol's criteria changed. Pick again."
    )


def _room_for_one(own: Iterable[Term]) -> None:
    if sum(term.in_use for term in own) >= MAX_TERMS:
        raise ValidationError(
            f"You have {MAX_TERMS} key terms in this project. Remove one to add another."
        )


async def put_in_use(
    db: AsyncSession,
    word: Word,
    *,
    project_id: UUID,
    person_id: UUID,
    ref: ScreeningAssignmentRef | None,
    candidate: tuple[UUID, int] | None = None,
) -> KeyTermRead:
    """Make ``word`` a term of the person's, once: one already in use is answered as it is.

    ``candidate`` names the run and place of a suggestion; its use is always recorded. The
    person's writes in the project queue here, so two at one moment make one term.
    """
    await take_advisory_xact_lock(db, project_id, person_id)
    repository = ScreeningTermRepository(db)
    rows = [row for row in await repository.rows(project_id) if row.person_id == person_id]
    own = _terms(rows)
    there = next((term for term in own if term.word.same == word.same), None)
    if there is None or not there.in_use:
        _room_for_one(own)
    if there is None or not there.in_use or candidate is not None:
        run_id, place = candidate or (None, None)
        kind = "used" if candidate else "restored" if there else "added"
        there = Term(
            id=there.id if there else uuid4(),
            person_id=person_id,
            word=there.word if there and there.in_use else word,
            in_use=True,
            from_ai=there.from_ai if there else candidate is not None,
        )
        await repository.add(
            project_id=project_id,
            person_id=person_id,
            kind=kind,
            term_id=there.id,
            assignment_id=ref.id if ref else None,
            run_id=run_id,
            candidate=place,
            **there.word.columns(),
        )
    return _read(there.word, own=there)


async def add_term(
    db: AsyncSession,
    *,
    project_id: UUID,
    person_id: UUID,
    ref: ScreeningAssignmentRef | None,
    body: KeyTermAdd,
) -> KeyTermRead:
    """Add a word of the person's own (flush only). The caller has checked the reviewer role."""
    if ref is not None:
        await live_record(db, ref)
    text = clean_word(body.text)
    if not fits_limits(text):
        raise ValidationError("A key term has 2 to 80 characters and at most 8 words.")
    word = _in_protocol(await protocol_facts(db, project_id), body, text)
    return await put_in_use(db, word, project_id=project_id, person_id=person_id, ref=ref)


def _no_such_term() -> NotFoundError:
    return NotFoundError(resource="key term", message="Key term not found")


async def owned_term(db: AsyncSession, *, project_id: UUID, person_id: UUID, term_id: UUID) -> Term:
    """THE term-in-its-author-and-project guard: one 404 for a missing, a foreign and a
    colleague's term."""
    rows = await ScreeningTermRepository(db).owned(project_id, person_id, term_id)
    if not rows:
        raise _no_such_term()
    return _terms(rows)[0]


async def change_term(
    db: AsyncSession,
    *,
    project_id: UUID,
    person_id: UUID,
    ref: ScreeningAssignmentRef | None,
    change: KeyTermChange,
) -> KeyTermsRead:
    """Remove or restore the person's own term, or hide or show another's word for them (flush
    only). What is so already stores nothing. The caller has checked the reviewer role."""
    if ref is not None:
        await live_record(db, ref)
    await take_advisory_xact_lock(db, project_id, person_id)
    if isinstance(change, KeyTermUse):
        await _change_use(db, project_id=project_id, person_id=person_id, ref=ref, change=change)
    else:
        await _change_hiding(db, project_id=project_id, person_id=person_id, ref=ref, change=change)
    return await visible_terms(db, project_id=project_id, person_id=person_id, ref=ref)


async def _change_use(
    db: AsyncSession,
    *,
    project_id: UUID,
    person_id: UUID,
    ref: ScreeningAssignmentRef | None,
    change: KeyTermUse,
) -> None:
    term = await owned_term(db, project_id=project_id, person_id=person_id, term_id=change.term_id)
    restoring = change.kind == "restored"
    if term.in_use == restoring:
        return
    repository = ScreeningTermRepository(db)
    if restoring:
        rows = await repository.rows(project_id)
        _room_for_one(_terms(row for row in rows if row.person_id == person_id))
    await repository.add(
        project_id=project_id,
        person_id=person_id,
        kind=change.kind,
        term_id=term.id,
        assignment_id=ref.id if ref else None,
        **(term.word.columns() if restoring else {}),
    )


async def _change_hiding(
    db: AsyncSession,
    *,
    project_id: UUID,
    person_id: UUID,
    ref: ScreeningAssignmentRef | None,
    change: KeyTermHide,
) -> None:
    view = await _view(db, project_id=project_id, person_id=person_id, ref=ref)
    same = Word(change.text, change.criterion_id, element=change.element).same
    is_hidden = same in view.hidden
    if change.kind == "hidden":
        # Only a word in sight: any other answer would tell that a colleague has it.
        word = view.hidden.get(same) or view.not_mine.get(same)
        settled = is_hidden
    else:
        word = view.hidden.get(same)
        settled = same in view.shown_again
    if settled:
        return
    if word is None:
        raise _no_such_term()
    await ScreeningTermRepository(db).add(
        project_id=project_id,
        person_id=person_id,
        kind=change.kind,
        assignment_id=ref.id if ref else None,
        **word.columns(),
    )
