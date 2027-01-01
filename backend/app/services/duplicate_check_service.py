"""The duplicate check of a whole project (spec 3.3, R11 and R12), and the only one
who decides a rule's removals.

To ask for a check: ``request``, commit, then ``kick_duplicate_check`` when it answered True.
``run`` compares every record with no lock held, then applies under the project row lock: every
writer of a verdict takes that row for update, and an answer, an external selection, a study link
and an overlap flag take it for share, so what is read again there is what stands when the
removals commit. So does opening a form, and the first answer, proposal or final answer written in
one (``article_read_service.hold_for_extraction``, ``hold_run_for_work``). Each of them takes the
project row before any other row lock.
"""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import replace
from datetime import datetime, timedelta
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.models.article_duplicate import (
    ArticleDuplicateCheck,
    ArticleDuplicatePair,
    ArticleDuplicateVerdict,
)
from app.repositories.duplicate_repository import CandidateSource, DuplicateRepository
from app.repositories.project_repository import ProjectRepository
from app.repositories.screening_repository import ScreeningRepository
from app.schemas.duplicates import DuplicateCheckRead
from app.services.duplicate_rules import (
    BASIS,
    FIRST_UNMOVED_VERSION,
    RULE_VERSION,
    FoundPair,
    Plan,
    classify,
    find_pairs,
    found_again,
    plan,
)

# The verdicts that settle a pair; ``cleared`` opens it again.
CLOSING = ("duplicate", "distinct")
# Past this a pending or running check is taken for lost: it reads failed and may be asked again.
_LOST_AFTER = timedelta(minutes=30)


def _pair_row(project_id: UUID, pair: FoundPair) -> ArticleDuplicatePair:
    return ArticleDuplicatePair(
        project_id=project_id,
        article_id=pair.article_id,
        kept_article_id=pair.kept_article_id,
        certain=pair.finding.certain,
        label=pair.finding.label,
        score=pair.finding.score,
    )


async def wait_again(
    db: AsyncSession, *, project_id: UUID, a: CandidateSource, b: CandidateSource
) -> None:
    """Store a pair whose ruling is taken back, unless its two records were never alike.

    Only for a pair that is not stored. The caller holds the project lock.
    """
    repo = DuplicateRepository(db)
    rule_removal = await repo.latest_rule_removal(
        project_id=project_id, article_id=a.article_id, other_article_id=b.article_id
    )
    pair = found_again(a, b, rule_removal)
    if pair is not None:
        await repo.add_waiting(_pair_row(project_id, pair))


def made_by_other_rules(check: ArticleDuplicateCheck | None) -> bool:
    """The pairs stored now come from a check on other rules than today's."""
    return check is not None and check.rule_version not in (None, RULE_VERSION)


def stored_moved_pairs(check: ArticleDuplicateCheck | None) -> bool:
    """The pairs stored now were moved first: the two may share nothing, and nothing says so."""
    version = None if check is None else check.rule_version
    return version is not None and version < FIRST_UNMOVED_VERSION


def _on_its_way(check: ArticleDuplicateCheck, now: datetime) -> bool:
    """Pending or running, and not lost."""
    since = {"pending": check.requested_at, "running": check.started_at}.get(check.status)
    return since is not None and now - since < _LOST_AFTER


def _is_run(check: ArticleDuplicateCheck | None, started_at: datetime) -> bool:
    """The check still belongs to the run that started then: no later one replaced it."""
    return check is not None and check.started_at == started_at


class DuplicateCheckService:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db
        self.repo = DuplicateRepository(db)

    async def request(self, project_id: UUID) -> bool:
        """Ask for a check; flush only. True: the caller must kick after its commit.

        A pending check has not read the records yet, so it covers this request as it is:
        its ``requested_at`` stays the time it has been waiting since. A running one may
        have read them already, so the new time makes ``run`` answer True.
        """
        if await self.repo.add_check(project_id=project_id):
            return True
        check = await self.repo.check(project_id=project_id, for_update=True)
        if check is None:  # the project went away meanwhile
            return False
        now = await self.repo.clock()
        joins = _on_its_way(check, now)
        if joins and check.status == "pending":
            return False
        check.requested_at = now
        if not joins:
            check.status = "pending"
        await self.db.flush()
        return not joins

    async def run(self, project_id: UUID) -> bool:
        """Check the project and commit. True: requested again while running, kick once more.

        Ends at once when nothing was requested since the last start, or the project is gone.
        A run that breaks undoes what it wrote, reads failed, and raises.
        """
        started_at = await self._start(project_id)
        if started_at is None:
            return False
        try:
            return await self._check(project_id, started_at)
        except Exception:
            await self.db.rollback()
            await self.fail(project_id, started_at)
            await self.db.commit()
            raise

    async def _check(self, project_id: UUID, started_at: datetime) -> bool:
        pairs = await self._find(project_id)
        if await ProjectRepository(self.db).lock_for_update(project_id) is None:
            return False
        # The newer run applies under this same lock, so what it wrote is never overwritten.
        if not _is_run(await self.repo.check(project_id=project_id), started_at):
            await self.db.commit()  # lets the project go
            return False
        await self._apply(project_id, pairs)
        again = await self._finish(project_id, started_at)
        await self.db.commit()
        return again

    async def fail(self, project_id: UUID, started_at: datetime) -> None:
        """Mark the run that started then failed, unless a later one replaced it; flush only."""
        check = await self.repo.check(project_id=project_id, for_update=True)
        if check is not None and check.status == "running" and _is_run(check, started_at):
            check.status = "failed"
            await self.db.flush()

    async def read(self, project_id: UUID) -> DuplicateCheckRead:
        """The state of the project's latest check."""
        check = await self.repo.check(project_id=project_id)
        on_its_way = await self._reads_on_its_way(check)
        records = await ScreeningRepository(self.db).count_project_articles(project_id=project_id)
        if check is None:
            return DuplicateCheckRead(
                status="never", finished_at=None, records=records, outdated=False
            )
        lost = check.status in ("pending", "running") and not on_its_way
        return DuplicateCheckRead.model_validate(
            {
                "status": "failed" if lost else check.status,
                "finished_at": check.finished_at,
                "records": records,
                "outdated": made_by_other_rules(check),
            }
        )

    async def on_its_way(self, project_id: UUID) -> bool:
        """A check was asked for and has not ended."""
        return await self._reads_on_its_way(await self.repo.check(project_id=project_id))

    async def _reads_on_its_way(self, check: ArticleDuplicateCheck | None) -> bool:
        if check is None or check.status not in ("pending", "running"):
            return False
        return _on_its_way(check, await self.repo.clock())

    async def _start(self, project_id: UUID) -> datetime | None:
        """Set the check running and commit; ``None`` when there is nothing to do."""
        check = await self.repo.check(project_id=project_id, for_update=True)
        if check is None or (
            check.started_at is not None and check.requested_at <= check.started_at
        ):
            await self.db.commit()  # lets the row go
            return None
        started_at = await self.repo.clock()
        check.status = "running"
        check.started_at = started_at
        await self.db.commit()
        return started_at

    async def _find(self, project_id: UUID) -> list[FoundPair]:
        """Compare every record of the project, with no lock and no transaction held."""
        sources = await self.repo.article_sources(project_id=project_id)
        await self.db.commit()
        return find_pairs(sources)

    async def _apply(self, project_id: UUID, pairs: Iterable[FoundPair]) -> None:
        """Remove what a rule may and store what waits. The caller holds the project lock."""
        await self.repo.lock_articles(project_id=project_id)
        decided = await self._plan(project_id, pairs)
        await self.repo.add_rule_verdicts(
            [
                ArticleDuplicateVerdict(
                    project_id=project_id,
                    article_id=p.article_id,
                    kept_article_id=p.kept_article_id,
                    verdict="duplicate",
                    basis=BASIS[p.finding.label],
                    rule=p.finding.label,
                    rule_version=RULE_VERSION,
                    score=p.finding.score,
                )
                for p in decided.removals
            ]
        )
        await self.repo.replace_waiting(
            project_id=project_id,
            pairs=[_pair_row(project_id, p) for p in decided.waiting],
        )

    async def _plan(self, project_id: UUID, pairs: Iterable[FoundPair]) -> Plan:
        """Judge the found pairs again on the records and verdicts as they are now."""
        sources = await self.repo.article_sources(project_id=project_id)
        latest = await self.repo.latest_verdicts(project_id=project_id)
        return plan(
            sources,
            _judged_again(pairs, {s.article_id: s for s in sources}),
            removed_into=await self.repo.removed_into(project_id=project_id),
            closed={
                frozenset({v.article_id, v.kept_article_id}) for v in latest if v.verdict in CLOSING
            },
            apart=await self.repo.ruled_apart(project_id=project_id),
        )

    async def _finish(self, project_id: UUID, started_at: datetime) -> bool:
        """Close this run; True when a request came after it started.

        That request joined without a kick, so the check goes back to pending for the next
        run. A run that replaced this one (it was taken for lost) keeps the row.
        """
        check = await self.repo.check(project_id=project_id, for_update=True)
        if check is None or not _is_run(check, started_at):
            return False
        again = check.requested_at > started_at
        check.status = "pending" if again else "done"
        check.finished_at = await self.repo.clock()
        check.rule_version = RULE_VERSION
        await self.db.flush()
        return again


def _judged_again(
    pairs: Iterable[FoundPair], by_id: dict[UUID, CandidateSource]
) -> list[FoundPair]:
    judged: list[FoundPair] = []
    for pair in pairs:
        a, b = by_id.get(pair.article_id), by_id.get(pair.kept_article_id)
        finding = classify(a, b) if a is not None and b is not None else None
        if finding is not None:
            judged.append(replace(pair, finding=finding))
    return judged
