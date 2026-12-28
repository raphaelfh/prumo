"""One person's own order of the title/abstract records: likely relevant first.

An answer that makes it due asks for it (``ask_if_due``); a worker learns it (``learn``).
Everything here comes from the caller's own answers and the records' texts: never from a
colleague's answers, and no response gives one person's order or state to another.
"""

from __future__ import annotations

from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.repositories.screening_order_repository import RecordText, ScreeningOrderRepository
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


class ScreeningOrderService:
    def __init__(self, db: AsyncSession) -> None:
        self.repo = ScreeningOrderRepository(db)

    async def ask_if_due(self, project_id: UUID, person_id: UUID) -> bool:
        """Ask for a learning when one is due; flush only. True: the caller must kick after
        its commit."""
        state = await self.repo.state(project_id=project_id, person_id=person_id)
        if state is not None and not state.is_on:
            return False
        since = None if state is None else state.learned_through
        counts = await self.repo.counts(project_id=project_id, person_id=person_id, since=since)
        # A later order needs both groups too: without them the starting order would pass for sorted.
        enough = min(counts.kept, counts.excluded) >= MIN_EACH
        due = enough and (since is None or counts.newer >= AGAIN_EVERY)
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
        answers = await self.repo.answers(project_id=project_id, person_id=person_id)
        kept_ids = {answer.assignment_id for answer in answers if answer.kept}
        if min(len(kept_ids), len(answers) - len(kept_ids)) < MIN_EACH:
            return False
        if state.learned_through is not None and not any(
            answer.created_at > state.learned_through for answer in answers
        ):
            return False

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
            learned_through=max(answer.created_at for answer in answers),
            learned_from=len(answers),
            version=SORTING_VERSION,
        )
