"""One person's own order of the title/abstract records: likely relevant first.

An answer that makes it due asks for it (``ask_if_due``); a worker learns it (``learn``).
Everything here comes from the caller's own answers and the records' texts: never from a
colleague's answers, and no response gives one person's order or state to another.
"""

from __future__ import annotations

from collections.abc import Sequence
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.repositories.screening_order_repository import (
    MyAnswer,
    RecordText,
    ScreeningOrderRepository,
)
from app.services.screening_sorting import (
    AGAIN_EVERY,
    MIN_EACH,
    SORTING_VERSION,
    learn_weights,
    likely_first,
    score,
    words,
)


def _words(record: RecordText) -> frozenset[str]:
    return words(record.title, record.abstract, record.keywords, record.mesh_terms)


def _enough(answers: Sequence[MyAnswer]) -> bool:
    """Every order needs both groups, a later one too: without them the starting order would
    pass for sorted."""
    kept = sum(answer.kept for answer in answers)
    return min(kept, len(answers) - kept) >= MIN_EACH


class ScreeningOrderService:
    def __init__(self, db: AsyncSession) -> None:
        self.repo = ScreeningOrderRepository(db)

    async def stored_version(self, project_id: UUID, person_id: UUID) -> int:
        """The version that sorted the person's stored order, on or off now; 0 without one."""
        state = await self.repo.state(project_id=project_id, person_id=person_id)
        return 0 if state is None or state.version is None else state.version

    async def ask_if_due(self, project_id: UUID, person_id: UUID) -> bool:
        """Ask for a learning when one is due; flush only. True: the caller must kick after
        its commit."""
        state = await self.repo.state(project_id=project_id, person_id=person_id)
        if state is not None and not state.is_on:
            return False
        since = None if state is None else state.learned_through
        if since is not None:
            at_most = await self.repo.count_rows_since(person_id=person_id, since=since)
            if at_most < AGAIN_EVERY:
                return False
        answers = await self.repo.my_answers(project_id=project_id, person_id=person_id)
        due = _enough(answers) and (
            since is None or sum(answer.created_at > since for answer in answers) >= AGAIN_EVERY
        )
        return due and await self.repo.request(project_id=project_id, person_id=person_id)

    async def learn(self, project_id: UUID, person_id: UUID) -> None:
        """Learn and store the order, or leave the one there is; either way end the request.

        Flush only. A failure leaves the request open: past its time an answer asks again.
        """
        if not await self._learn(project_id, person_id):
            await self.repo.end_request(project_id=project_id, person_id=person_id)

    async def _learn(self, project_id: UUID, person_id: UUID) -> bool:
        """Whether an order was stored. The state may have changed since it was asked for."""
        state = await self.repo.state(project_id=project_id, person_id=person_id)
        if state is None or not state.is_on:
            return False
        answers = await self.repo.my_answers(project_id=project_id, person_id=person_id)
        if not _enough(answers):
            return False
        learned_through = max(answer.created_at for answer in answers)
        if state.learned_through is not None and learned_through <= state.learned_through:
            return False

        kept_ids = {answer.assignment_id for answer in answers if answer.kept}
        kept: list[tuple[str, ...]] = []
        excluded: list[tuple[str, ...]] = []
        # One string for each word, however many records have it.
        known: dict[str, str] = {}
        answered_ids = [answer.assignment_id for answer in answers]
        async for record in self.repo.texts(project_id=project_id, assignment_ids=answered_ids):
            group = kept if record.assignment_id in kept_ids else excluded
            group.append(tuple(known.setdefault(word, word) for word in _words(record)))
        weights = learn_weights(kept, excluded)

        live_ids = await self.repo.live_ids(project_id=project_id)
        scored = [
            (record.assignment_id, score(weights, _words(record)))
            async for record in self.repo.texts(project_id=project_id, assignment_ids=live_ids)
        ]
        return await self.repo.save(
            project_id=project_id,
            person_id=person_id,
            assignment_ids=likely_first(scored),
            learned_through=learned_through,
            learned_from=len(answers),
            version=SORTING_VERSION,
        )
