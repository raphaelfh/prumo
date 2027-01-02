"""Groups of copies a person settles together, derived from the waiting pairs.

Pure: no I/O. A group is a connected part of the graph of :func:`waiting_pairs`; it is never
stored, so an Undo of a verdict brings the group back by itself.
"""

from __future__ import annotations

import hashlib
from collections import defaultdict
from collections.abc import Collection, Iterable, Mapping, Sequence
from dataclasses import dataclass
from typing import cast
from uuid import UUID

from app.repositories.duplicate_repository import CandidateSource, LatestVerdict, StoredPair
from app.schemas.duplicates import MatchLabel
from app.services.duplicate_rules import (
    Finding,
    WaitingPair,
    keep_rank,
    keep_rank_without_answers,
)

# For each record, the ones it waits with.
_Edges = Mapping[UUID, Mapping[UUID, WaitingPair]]


@dataclass(frozen=True)
class GroupCopy:
    article_id: UUID
    direct: bool
    """A pair of its own two records joins it to the kept one, or a person chose to compare
    them; true of the kept one itself."""
    joined_through: UUID | None
    """Of a copy that is not direct: the lowest-numbered copy it matches, or the removed record
    it looked like when it matches that one only through it."""
    label: str | None
    """How its own record matches the kept one, never how a record removed into either did; none
    of the kept one and of one not direct. As stored: a worker on newer rules may have written
    one this process does not know."""
    told_apart: LatestVerdict | None
    """The ruling that this copy and the kept one are different records, while it stands."""


@dataclass(frozen=True)
class Group:
    copies: tuple[GroupCopy, ...]
    """The first one is kept."""
    version: str
    """Equal while the group means the same to the person who answers it."""


def stored_finding(pair: StoredPair) -> Finding:
    """What the check found between the two records of a stored pair."""
    return Finding(pair.certain, cast(MatchLabel, pair.label), pair.score)


def groups(
    by_id: Mapping[UUID, CandidateSource],
    waiting: Sequence[WaitingPair],
    latest: Sequence[LatestVerdict],
) -> list[Group]:
    """The groups of the waiting pairs: the one with a certain pair first, then the most similar.

    ``by_id`` holds every record of ``waiting``; ``latest`` the latest verdict of each pair.
    """
    edges = _joined(waiting)
    distinct = _told_apart(latest)

    def order(members: set[UUID]) -> tuple[bool, float, UUID]:
        findings = [edge.pair.finding for member in members for edge in edges[member].values()]
        certain, score = max((f.certain, f.score) for f in findings)
        return not certain, -score, min(members)

    return [_group(by_id, members, edges, distinct) for members in sorted(_parts(edges), key=order)]


def group_of(
    chosen: Sequence[CandidateSource],
    found: Mapping[frozenset[UUID], Finding],
    latest: Sequence[LatestVerdict],
) -> Group:
    """The records a person chose to compare, as one group: each against the one that is kept.

    The kept one is chosen as in :func:`groups`. ``found`` is what the check stored of two records.
    """
    by_id = {source.article_id: source for source in chosen}
    kept = min(by_id, key=lambda member: keep_rank(by_id[member]))
    distinct = _told_apart(latest)

    def copy(member: UUID) -> GroupCopy:
        pair = frozenset({member, kept})
        finding = found.get(pair)
        return GroupCopy(
            article_id=member,
            direct=True,
            joined_through=None,
            label=finding.label if finding else None,
            told_apart=distinct.get(pair),
        )

    ordered = sorted(
        map(copy, by_id),
        key=lambda c: (
            c.article_id != kept,
            c.told_apart is not None,
            keep_rank(by_id[c.article_id]),
        ),
    )
    return Group(tuple(ordered), _version(tuple(ordered)))


def _told_apart(latest: Iterable[LatestVerdict]) -> dict[frozenset[UUID], LatestVerdict]:
    """The pairs that are ruled different records now."""
    return {
        frozenset({v.article_id, v.kept_article_id}): v for v in latest if v.verdict == "distinct"
    }


def group_count(ends: Iterable[tuple[UUID, UUID]]) -> int:
    """How many :func:`groups` the pairs between these records make."""
    edges: defaultdict[UUID, set[UUID]] = defaultdict(set)
    for a, b in ends:
        edges[a].add(b)
        edges[b].add(a)
    return len(_parts(edges))


def held_for(
    by_id: Mapping[UUID, CandidateSource], waiting: Sequence[WaitingPair]
) -> dict[UUID, UUID]:
    """Each copy that matches the kept one of its group directly -> that kept one.

    The kept one is chosen here without looking at answers. Else a colleague's answer would move
    a record into or out of somebody's queue, and tell them of it.
    """
    edges = _joined(waiting)
    copies: dict[UUID, UUID] = {}
    for members in _parts(edges):
        kept = min(members, key=lambda member: keep_rank_without_answers(by_id[member]))
        copies |= {member: kept for member, edge in edges[kept].items() if edge.through is None}
    return copies


def held_in_phase(held: Mapping[UUID, UUID], in_phase: Collection[UUID]) -> set[UUID]:
    """The copies of :func:`held_for` that wait outside the queue of a phase whose live records
    are ``in_phase``: only while the kept one is there too, else nobody is asked about either.
    """
    return {copy for copy, kept in held.items() if kept in in_phase}


def _joined(waiting: Sequence[WaitingPair]) -> _Edges:
    edges: defaultdict[UUID, dict[UUID, WaitingPair]] = defaultdict(dict)
    for edge in waiting:
        a, b = edge.pair.article_id, edge.pair.kept_article_id
        edges[a][b] = edges[b][a] = edge
    return edges


def _parts(edges: Mapping[UUID, Collection[UUID]]) -> list[set[UUID]]:
    """The connected parts, without recursion: a chain may be thousands long."""
    seen: set[UUID] = set()
    parts: list[set[UUID]] = []
    for start in edges:
        if start in seen:
            continue
        part, reached = {start}, [start]
        while reached:
            new = set(edges[reached.pop()]) - part
            part |= new
            reached.extend(new)
        seen |= part
        parts.append(part)
    return parts


def _group(
    by_id: Mapping[UUID, CandidateSource],
    members: set[UUID],
    edges: _Edges,
    distinct: Mapping[frozenset[UUID], LatestVerdict],
) -> Group:
    kept = min(members, key=lambda member: keep_rank(by_id[member]))
    told_apart = {member: distinct.get(frozenset({member, kept})) for member in members}

    def is_direct(member: UUID) -> bool:
        edge = edges[kept].get(member)
        return member == kept or (edge is not None and edge.through is None)

    # Told apart last: a group is sent up to a limit, and those need no new answer.
    ordered = sorted(
        members,
        key=lambda m: (
            m != kept,
            told_apart[m] is not None,
            not is_direct(m),
            keep_rank(by_id[m]),
        ),
    )
    number = {member: n for n, member in enumerate(ordered)}

    def joined_through(member: UUID) -> UUID:
        neighbour = min(edges[member], key=number.__getitem__)
        return edges[member][neighbour].through or neighbour

    copies = tuple(
        GroupCopy(
            article_id=member,
            direct=is_direct(member),
            joined_through=None if is_direct(member) else joined_through(member),
            label=edges[kept][member].own_label if member in edges[kept] else None,
            told_apart=told_apart[member],
        )
        for member in ordered
    )
    return Group(copies, _version(copies))


def _version(copies: tuple[GroupCopy, ...]) -> str:
    """A hash of the kept copy, the members, who is direct and who is told apart.

    Not of the label, which changes nothing about the answer.
    Never of a verdict's id or date: a ruling taken back gives the old version again.
    """
    kept, *others = copies
    lines = sorted(f"{c.article_id} {c.direct} {c.told_apart is not None}" for c in others)
    return hashlib.sha256("\n".join([str(kept.article_id), *lines]).encode()).hexdigest()
