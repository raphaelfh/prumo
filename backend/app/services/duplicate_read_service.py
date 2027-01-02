"""The duplicates reads: the state of the check, the groups that wait, the removed records.

Each answers one page and compares no titles: what the last check stored is grouped again on
every read, by the rulings that stand now.
"""

from __future__ import annotations

from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_handler import ValidationError
from app.models.screening import FULL_TEXT, TITLE_ABSTRACT
from app.repositories.duplicate_repository import (
    CandidateSource,
    DuplicateRepository,
    LatestVerdict,
)
from app.repositories.screening_repository import ScreeningRepository
from app.schemas.common import ApiErrorCode
from app.schemas.duplicates import (
    CHOSEN_MIN,
    DuplicateCopyRead,
    DuplicateGroupRead,
    DuplicateGroupsRead,
    DuplicateRemovedIdsRead,
    DuplicateRemovedItem,
    DuplicateRemovedRead,
    DuplicateStatusRead,
)
from app.schemas.screening import ScreeningPhase
from app.services.article_read_service import owned_articles
from app.services.duplicate_check_service import (
    CLOSING,
    DuplicateCheckService,
    stored_moved_pairs,
)
from app.services.duplicate_groups import (
    Group,
    group_count,
    group_of,
    groups,
    held_for,
    stored_finding,
)
from app.services.duplicate_rules import (
    Finding,
    FoundPair,
    WaitingPair,
    live_record,
    standing_pairs,
    waiting_pairs,
)
from app.services.profile_names import profile_names
from app.services.screening_assignment_states import load_assignments
from app.services.screening_errors import ScreeningStateError
from app.services.screening_outcome import by_people
from app.services.screening_policy import load_policy

# What one group sends, and what one page does; the first group is always sent.
_GROUP_COPIES = 20
_PAGE_COPIES = 60

_SCREENED = ("full_text", "title_abstract")


async def waiting_groups(db: AsyncSession, project_id: UUID) -> list[Group]:
    """The groups that wait for a person now, in the order they are asked. The one reader."""
    return groups(*await _waiting(db, project_id))


async def chosen_group(db: AsyncSession, project_id: UUID, article_ids: Sequence[UUID]) -> Group:
    """The records a person chose to compare, whether or not a check paired them.

    Nothing of the choice is stored, so the records wait for nobody and none is held: only the
    answer writes. Raises when one is not in the project, or is removed as a duplicate already.
    """
    chosen = await owned_articles(db, project_id=project_id, article_ids=article_ids)
    if len(chosen) < CHOSEN_MIN:
        raise ValidationError("Choose different articles to compare")
    if await ScreeningRepository(db).removed_among(project_id=project_id, article_ids=chosen):
        raise ScreeningStateError(
            ApiErrorCode.ARTICLE_REMOVED_DUPLICATE,
            "One of these articles was already removed as a duplicate.",
        )
    repo = DuplicateRepository(db)
    return group_of(
        await repo.article_sources(project_id=project_id, article_ids=chosen),
        await stored_findings(db, project_id),
        await repo.latest_verdicts(project_id=project_id),
    )


async def stored_findings(db: AsyncSession, project_id: UUID) -> dict[frozenset[UUID], Finding]:
    """What the last check found between two records, of each pair it stored."""
    stored = await DuplicateRepository(db).stored_pairs(project_id=project_id)
    return {frozenset({p.article_id, p.kept_article_id}): stored_finding(p) for p in stored}


async def waiting_group_count(db: AsyncSession, project_id: UUID) -> int:
    """How many :func:`waiting_groups` there are, without reading what the records say."""
    at = await _standing(db, project_id)
    known = at.paired
    if keepers := at.live - at.paired:
        repo = DuplicateRepository(db)
        known = known | await repo.present(project_id=project_id, article_ids=list(keepers))
    standing = standing_pairs(known, at.found, removed_into=at.removed_into, closed=at.closed)
    return group_count((a, b) for _, a, b in standing)


async def held_copies(db: AsyncSession, project_id: UUID) -> dict[UUID, UUID]:
    """The possible duplicates that may wait outside the queue -> the record each waits for.

    THE hold-out rule, with ``held_in_phase``, which every reader asks per phase. It says nothing
    of any answer, so whoever screens may be told. It blocks nothing: a held record can still be
    opened and answered. Nothing is held on pairs that were stored already moved, as version 1
    did: the copy may share nothing with the kept record. The pairs of any later version hold,
    else a deploy that raises the version would put every waiting copy back in the queues.
    """
    by_id, waiting, _ = await _waiting(db, project_id)
    if waiting and stored_moved_pairs(await DuplicateRepository(db).check(project_id=project_id)):
        return {}
    return held_for(by_id, waiting)


@dataclass(frozen=True)
class _Standing:
    """The stored pairs, and what was ruled since."""

    found: list[FoundPair]
    paired: set[UUID]
    """The records of ``found``, all in the project."""
    latest: list[LatestVerdict]
    removed_into: dict[UUID, UUID]

    @property
    def live(self) -> set[UUID]:
        """What stands for them today; the keeper of a removed record may be in no stored pair."""
        return {r for end in self.paired if (r := live_record(end, self.removed_into))}

    @property
    def closed(self) -> set[frozenset[UUID]]:
        return {
            frozenset({v.article_id, v.kept_article_id})
            for v in self.latest
            if v.verdict in CLOSING
        }


async def _standing(db: AsyncSession, project_id: UUID) -> _Standing:
    repo = DuplicateRepository(db)
    stored = await repo.stored_pairs(project_id=project_id)
    if not stored:
        return _Standing([], set(), [], {})
    return _Standing(
        found=[FoundPair(p.article_id, p.kept_article_id, stored_finding(p)) for p in stored],
        paired={end for p in stored for end in (p.article_id, p.kept_article_id)},
        latest=await repo.latest_verdicts(project_id=project_id),
        removed_into=await repo.removed_into(project_id=project_id),
    )


async def _waiting(
    db: AsyncSession, project_id: UUID
) -> tuple[dict[UUID, CandidateSource], list[WaitingPair], list[LatestVerdict]]:
    """The live records of the stored pairs, the pairs that wait and every latest verdict."""
    at = await _standing(db, project_id)
    if not at.found:
        return {}, [], []
    sources = await DuplicateRepository(db).article_sources(
        project_id=project_id, article_ids=list(at.live)
    )
    by_id = {s.article_id: s for s in sources}
    waiting = waiting_pairs(by_id, at.found, removed_into=at.removed_into, closed=at.closed)
    return by_id, waiting, at.latest


class DuplicateReadService:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db
        self.repo = DuplicateRepository(db)
        self.screening = ScreeningRepository(db)

    async def status(self, project_id: UUID) -> DuplicateStatusRead:
        # The check first: once it reads done, the groups read after it are the ones it left.
        check = await DuplicateCheckService(self.db).read(project_id)
        return DuplicateStatusRead(
            check=check,
            groups=await waiting_group_count(self.db, project_id),
            removed=await self.screening.count_removed(project_id=project_id),
        )

    async def groups_page(
        self, project_id: UUID, *, offset: int, limit: int, article_id: UUID | None = None
    ) -> DuplicateGroupsRead:
        """The groups from ``offset``, or from the one that holds ``article_id`` (none: the first)."""
        waiting = await waiting_groups(self.db, project_id)
        if article_id is not None:
            holding = (
                n
                for n, g in enumerate(waiting)
                if any(c.article_id == article_id for c in g.copies)
            )
            offset = next(holding, 0)
        return DuplicateGroupsRead(
            total=len(waiting),
            offset=offset,
            groups=await self._group_reads(project_id, waiting[offset : offset + limit]),
        )

    async def chosen(
        self, project_id: UUID, user_id: UUID, article_ids: Sequence[UUID]
    ) -> DuplicateGroupsRead:
        """:func:`chosen_group`, as a page of one.

        Any record can be asked about here, so a screening answer is told only where ``user_id``
        may know of it (:meth:`_answers_known`).
        """
        group = await chosen_group(self.db, project_id, article_ids)
        reads = await self._group_reads(project_id, [group])
        # Asked always: one more query would tell, by its time, that there is an answer to hide.
        known = await self._answers_known(project_id, user_id, [c.article_id for c in group.copies])
        for copy in (c for read in reads for c in read.copies if c.work in _SCREENED):
            copy.work = known.get(copy.article_id)
        return DuplicateGroupsRead(total=1, offset=0, groups=reads)

    async def _answers_known(
        self, project_id: UUID, user_id: UUID, article_ids: Sequence[UUID]
    ) -> dict[UUID, ScreeningPhase]:
        """The last phase of each article where people reached an outcome or ``user_id`` answered.

        The same statements run whatever stands on the articles: that one is in full text already
        tells that somebody kept it.
        """
        policy = await load_policy(self.db, project_id)
        known: dict[UUID, ScreeningPhase] = {}
        for phase in (TITLE_ABSTRACT, FULL_TEXT):
            ids = await self.screening.live_assignment_ids_by_article(
                project_id=project_id, phase=phase, article_ids=article_ids
            )
            loaded = await load_assignments(
                self.db,
                project_id=project_id,
                phase=phase,
                assignment_ids=list(ids.values()),
                every_phase=True,
            )
            known |= {
                snap.article_id: phase
                for snap in loaded.states(phase, policy).values()
                if by_people(snap.state) or snap.seats(user_id)
            }
        return known

    async def groups_among(
        self, project_id: UUID, article_ids: set[UUID]
    ) -> list[DuplicateGroupRead]:
        """The groups that hold any of the articles, as many as a page sends."""
        waiting = await waiting_groups(self.db, project_id)
        return await self._group_reads(
            project_id,
            [g for g in waiting if any(c.article_id in article_ids for c in g.copies)],
        )

    async def _group_reads(
        self, project_id: UUID, asked: Sequence[Group]
    ) -> list[DuplicateGroupRead]:
        """The first groups of ``asked``, as many as a page has room for."""
        page: list[Group] = []
        room = _PAGE_COPIES
        for group in asked:
            room -= min(len(group.copies), _GROUP_COPIES)
            if room < 0:
                break
            page.append(group)
        sent = [copy for group in page for copy in group.copies[:_GROUP_COPIES]]
        shown = {c.article_id for c in sent} | {c.joined_through for c in sent if c.joined_through}
        fields = await self.repo.group_fields(project_id=project_id, article_ids=list(shown))
        names = await self._names(c.told_apart.decided_by for c in sent if c.told_apart)

        reads: list[DuplicateGroupRead] = []
        for group in page:
            members = {copy.article_id for copy in group.copies}
            # A record deleted since the groups were read has no fields.
            here = [c for c in group.copies[:_GROUP_COPIES] if c.article_id in fields]
            if len(here) < 2 or here[0] is not group.copies[0]:
                continue
            copies: list[DuplicateCopyRead] = []
            for copy in here:
                through, apart = copy.joined_through, copy.told_apart
                copies.append(
                    DuplicateCopyRead.model_validate(
                        {
                            **fields[copy.article_id],
                            "direct": copy.direct,
                            "match_label": copy.label,
                            "joined_through": {
                                "article_id": through,
                                "title": fields[through]["title"],
                                "removed": through not in members,
                            }
                            if through in fields
                            else None,
                            "told_apart": apart
                            and {
                                "at": apart.created_at,
                                "by_name": apart.decided_by and names.get(apart.decided_by),
                            },
                        }
                    )
                )
            reads.append(
                DuplicateGroupRead(
                    version=group.version,
                    copies=copies,
                    more=max(len(group.copies) - _GROUP_COPIES, 0),
                )
            )
        return reads

    async def removed_page(
        self, project_id: UUID, *, offset: int, limit: int
    ) -> DuplicateRemovedRead:
        rows = await self.repo.removed_page(project_id=project_id, offset=offset, limit=limit)
        names = await self._names(row.decided_by for row in rows)
        return DuplicateRemovedRead(
            total=await self.screening.count_removed(project_id=project_id),
            items=[
                DuplicateRemovedItem(
                    article_id=row.article_id,
                    title=row.title,
                    ingestion_source=row.ingestion_source,
                    kept_article_id=row.kept_article_id,
                    kept_title=row.kept_title,
                    rule=row.rule,
                    removed_by_name=names.get(row.decided_by) if row.decided_by else None,
                    removed_at=row.created_at,
                )
                for row in rows
            ],
        )

    async def _names(self, authors: Iterable[UUID | None]) -> dict[UUID, str | None]:
        people = {author for author in authors if author}
        return await profile_names(self.db, people) if people else {}

    async def removed_ids(self, project_id: UUID) -> DuplicateRemovedIdsRead:
        ids = await self.screening.removed_duplicate_ids(project_id=project_id)
        return DuplicateRemovedIdsRead(article_ids=ids)
