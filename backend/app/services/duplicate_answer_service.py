"""What a manager writes on duplicates: the answer to a group, its Undo, a restored record.

Each write holds the project row for update, then the articles it names, and only then reads the
groups or the verdicts it is judged on: a check, an answer, a selection and new extraction work
wait for it, or it sees them. Verdicts are append-only: an Undo appends the ruling that stood
before. Flush only; a refusal raises before anything is written.
"""

from __future__ import annotations

from collections.abc import Sequence
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_handler import NotFoundError, ValidationError
from app.repositories.duplicate_repository import DuplicateRepository, LatestVerdict, StoredPair
from app.repositories.project_repository import ProjectRepository
from app.repositories.screening_repository import ScreeningRepository
from app.schemas.common import ApiErrorCode
from app.schemas.duplicates import (
    DuplicateAnswerCreate,
    DuplicateAnswerResult,
    DuplicateConfirmCopy,
    DuplicateConfirmNeeded,
    DuplicateRestoreResult,
    DuplicateUndoResult,
)
from app.services.article_read_service import owned_article, owned_articles
from app.services.duplicate_check_service import wait_again
from app.services.duplicate_groups import Group
from app.services.duplicate_read_service import (
    DuplicateReadService,
    chosen_group,
    stored_findings,
    waiting_groups,
)
from app.services.duplicate_rules import BASIS, live_record
from app.services.project_ai_context import ProjectNotFoundError
from app.services.screening_errors import ScreeningStateError
from app.services.screening_review_service import included_article_ids


async def owned_verdicts(
    db: AsyncSession, *, project_id: UUID, user_id: UUID, verdict_ids: Sequence[UUID]
) -> list[UUID]:
    """THE verdict-of-its-author guard: the ids, deduplicated, in input order.

    Only when every one is a ruling this person wrote in this project; one that is missing,
    foreign, another person's or itself an Undo raises the same error.
    """
    wanted = list(dict.fromkeys(verdict_ids))
    found = await DuplicateRepository(db).rulings_of(
        project_id=project_id, user_id=user_id, verdict_ids=wanted
    )
    if len(found) != len(wanted):
        raise NotFoundError("Duplicate ruling")
    return wanted


def _ends(pair: LatestVerdict | StoredPair) -> frozenset[UUID]:
    return frozenset({pair.article_id, pair.kept_article_id})


def _group_changed() -> ScreeningStateError:
    return ScreeningStateError(
        ApiErrorCode.DUPLICATE_GROUP_CHANGED,
        "These copies changed since you opened them. Look again.",
    )


def _undo_closed() -> ScreeningStateError:
    return ScreeningStateError(
        ApiErrorCode.DUPLICATE_UNDO_CLOSED,
        "These articles changed since, so this can no longer be undone.",
    )


class DuplicateAnswerService:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db
        self.repo = DuplicateRepository(db)

    async def _hold_project(self, project_id: UUID) -> None:
        if await ProjectRepository(self.db).lock_for_update(project_id) is None:
            raise ProjectNotFoundError

    # --- answer ---

    async def answer(
        self, project_id: UUID, user_id: UUID, body: DuplicateAnswerCreate
    ) -> DuplicateAnswerResult:
        """Settle the copies named in ``body``, each against the kept one."""
        await self._hold_project(project_id)
        kept, named = body.kept_article_id, [*body.same, *body.different]
        # Held, so none is deleted between here and the verdict that points at it.
        await self.repo.lock_articles(
            project_id=project_id, article_ids=[kept, *named, *body.chosen]
        )
        await owned_articles(self.db, project_id=project_id, article_ids=[kept, *named])
        group = await self._group(project_id, body)
        copies = {copy.article_id: copy for copy in group.copies[1:]}
        if not copies.keys() >= set(named):
            raise ValidationError("An article is not a copy of this group")
        await self._check_confirmed(project_id, body)

        found = await stored_findings(self.db, project_id)
        rulings = [(copy, "duplicate") for copy in body.same]
        rulings += [(c, "distinct") for c in body.different if copies[c].told_apart is None]
        verdict_ids = []
        for copy, verdict in rulings:
            finding = found.get(frozenset({copy, kept}))
            verdict_ids.append(
                await self.repo.add_verdict(
                    project_id=project_id,
                    article_id=copy,
                    kept_article_id=kept,
                    verdict=verdict,
                    basis="manual" if finding is None else BASIS.get(finding.label, "manual"),
                    decided_by=user_id,
                )
            )
        return DuplicateAnswerResult(
            verdict_ids=verdict_ids,
            removed=len(body.same),
            # Nothing waits of records a person chose: what the check found among them stays in
            # its own group.
            remaining=[]
            if body.chosen
            else await DuplicateReadService(self.db).groups_among(
                project_id, {copy.article_id for copy in group.copies}
            ),
        )

    async def _group(self, project_id: UUID, body: DuplicateAnswerCreate) -> Group:
        if body.chosen:
            asked = [await chosen_group(self.db, project_id, body.chosen)]
        else:
            asked = await waiting_groups(self.db, project_id)
        for group in asked:
            if group.version == body.version and group.copies[0].article_id == body.kept_article_id:
                return group
        raise _group_changed()

    async def _check_confirmed(self, project_id: UUID, body: DuplicateAnswerCreate) -> None:
        """Raises unless ``confirmed`` is exactly the records whose data this answer touches."""
        kept = body.kept_article_id
        rows = await self.repo.group_fields(project_id=project_id, article_ids=[kept, *body.same])
        fields = {i: DuplicateConfirmCopy.model_validate(row) for i, row in rows.items()}
        stays = fields[kept]
        kept_may_leave = stays.work == "extraction" and await self._kept_may_leave(
            project_id, kept, set(body.same)
        )
        asked = [stays] if kept_may_leave else []
        for copy in (fields[i] for i in body.same):
            if (
                copy.work in ("extraction", "full_text")
                or (copy.selected and not stays.selected)
                or (copy.in_study and not stays.in_study)
            ):
                asked.append(copy)
        if {copy.article_id for copy in asked} != set(body.confirmed):
            raise ScreeningStateError(
                ApiErrorCode.DUPLICATE_CONFIRM_NEEDED,
                "Some of these articles hold data. Confirm the change.",
                details=DuplicateConfirmNeeded(
                    copies=asked, kept_may_leave=kept_may_leave
                ).model_dump(mode="json"),
            )

    async def _kept_may_leave(self, project_id: UUID, kept: UUID, same: set[UUID]) -> bool:
        """The kept record is included now, and an answer that is not its own comes to it.

        Whatever that answer says: "may" tells a manager nothing of it.
        """
        into = await self.repo.removed_into(project_id=project_id)
        coming = same | {record for record in into if live_record(record, into) in same}
        if not await self.repo.any_answered(project_id=project_id, article_ids=list(coming)):
            return False
        return kept in (await included_article_ids(self.db, project_id)).ids

    # --- undo ---

    async def undo(
        self, project_id: UUID, user_id: UUID, verdict_ids: Sequence[UUID]
    ) -> DuplicateUndoResult:
        """Append, for each ruling, the one that stood before it on its pair, else ``cleared``."""
        await self._hold_project(project_id)
        ids = await owned_verdicts(
            self.db, project_id=project_id, user_id=user_id, verdict_ids=verdict_ids
        )
        latest = {v.id: v for v in await self.repo.latest_verdicts(project_id=project_id)}
        if not latest.keys() >= set(ids):
            raise _undo_closed()
        undone = [latest[i] for i in ids]
        articles = list({end for verdict in undone for end in _ends(verdict)})
        await self.repo.lock_articles(project_id=project_id, article_ids=articles)
        sources = {
            s.article_id: s
            for s in await self.repo.article_sources(project_id=project_id, article_ids=articles)
        }
        if len(sources) != len(articles):  # deleted before it could be held
            raise _undo_closed()
        steps = [
            (verdict, await self.repo.pair_verdict_before(project_id=project_id, verdict=verdict))
            for verdict in undone
        ]
        for verdict, before in steps:
            if before is not None and before.verdict == "duplicate":
                if any(
                    v.verdict == "duplicate"
                    and v.article_id == before.article_id
                    and v.created_at > verdict.created_at
                    for v in latest.values()
                ):  # removed into another record since: it would be removed twice
                    raise _undo_closed()
                await self._check_removable_again(project_id, before)

        stored = {_ends(pair) for pair in await self.repo.stored_pairs(project_id=project_id)}
        for verdict, before in steps:
            if before is not None and before.verdict != "cleared":
                await self._put_back(project_id, user_id, before)
                continue
            copy, kept = verdict.article_id, verdict.kept_article_id
            await self.repo.add_verdict(
                project_id=project_id,
                article_id=copy,
                kept_article_id=kept,
                verdict="cleared",
                basis=verdict.basis,
                decided_by=user_id,
            )
            if _ends(verdict) not in stored:
                await wait_again(self.db, project_id=project_id, a=sources[copy], b=sources[kept])
        return DuplicateUndoResult(written=len(steps))

    async def _check_removable_again(self, project_id: UUID, removal: LatestVerdict) -> None:
        """A Restore is taken back only while its two records are as the removal left them.

        "Since" counts from the removal, not from the Restore: a removed record gains nothing
        but more extraction data, and a row dated by the start of its transaction may be older
        than the Restore it waited for.
        """
        kept_is_removed = await ScreeningRepository(self.db).removed_among(
            project_id=project_id, article_ids=[removal.kept_article_id]
        )
        if kept_is_removed or await self.repo.gained_work_since(
            project_id=project_id, article_id=removal.article_id, since=removal.created_at
        ):
            raise _undo_closed()

    async def _put_back(self, project_id: UUID, user_id: UUID, before: LatestVerdict) -> None:
        """The ruling again, today; a rule's stays the rule's, with no person."""
        await self.repo.add_verdict(
            project_id=project_id,
            article_id=before.article_id,
            kept_article_id=before.kept_article_id,
            verdict=before.verdict,
            basis=before.basis,
            decided_by=None if before.rule else user_id,
            rule=before.rule,
            rule_version=before.rule_version,
            score=before.score,
        )

    # --- restore ---

    async def restore(
        self, project_id: UUID, user_id: UUID, article_id: UUID
    ) -> DuplicateRestoreResult:
        """Bring a removed record back: it and the one it was removed into are different."""
        await self._hold_project(project_id)
        await owned_article(self.db, project_id=project_id, article_id=article_id)
        kept = (await self.repo.removed_into(project_id=project_id)).get(article_id)
        removal = None
        if kept is not None:
            await self.repo.lock_articles(project_id=project_id, article_ids=[article_id, kept])
            removal = await self.repo.latest_pair_verdict(
                project_id=project_id, article_id=article_id, other_article_id=kept
            )
        if removal is None:
            raise ScreeningStateError(
                ApiErrorCode.DUPLICATE_NOT_REMOVED, "This article is not removed as a duplicate."
            )
        return DuplicateRestoreResult(
            verdict_id=await self.repo.add_verdict(
                project_id=project_id,
                article_id=removal.article_id,
                kept_article_id=removal.kept_article_id,
                verdict="distinct",
                basis=removal.basis,
                decided_by=user_id,
            )
        )
